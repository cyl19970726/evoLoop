# evoLoop 领域合同

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[项目数据](project-data.md) ｜ 下一页：[存储](storage.md)

这一页是各合同的参考：TaskStore、DocumentStore、RoleRegistry、SessionRuntime、Coordinator、ScheduleStore 等对外承诺什么——有哪些对象和状态，谁能改什么，命令和查询返回什么，失败时保证什么。要查“某个对象的某条规则”，先在[合同怎样配合](#合同怎样配合)里找到它属于哪个合同，再进对应的一节。每节按同一顺序写：负责什么 → 对象与状态 → 命令与查询 → 不变量与失败保证 → 代码位置。

字段、状态、错误码以 `packages/contracts`、`packages/core` 和 `packages/adapter-postgres/schema/` 的迁移为准。表结构与事务实现见[存储设计](storage.md)，对象之间的关系和文档沉淀见[项目数据](project-data.md)，系统整体见[架构总览](overview.md)，用户行为见[产品定义](../product/definition.md)，各项能力验证到哪一步见[阶段路线](../roadmap.md#当前基线)。工作台与项目业务 skill＋CLI 经同一套 API 使用这些合同。

## 合同怎样配合

一项工作先有观察或要求，明确有界动作和验收后成为 Task。入口只经共同的命令与查询；PostgreSQL 里的各个 Store 各管自己的对象；Coordinator 只把已开始的 Task 交给承接的 Session，由 SessionRuntime 驱动运行时。

[![入口经命令与查询写入 TaskStore 和 ScheduleStore；TaskStore 固定 DocumentStore 的修订，原件在文件存储和 Git；Coordinator 读已开始的 Task 和 RoleRegistry，经 SessionRuntime 驱动 Codex 或 Claude](../assets/contracts-objects.png)](../assets/contracts-objects.html)

[打开交互图](../assets/contracts-objects.html) · [Archify 图源](../assets/contracts-objects.architecture.json)

| 合同 | 负责什么 | 见 |
| --- | --- | --- |
| 身份、命令与事务 | 谁能读写什么；命令怎样去重、在一个事务里提交；结果怎样表达 | [共同规则](#共同规则) |
| TaskStore | Task 的责任、验收、固定主正文和四态进度 | [TaskStore](#taskstore行动状态的唯一权威) |
| DocumentStore、关系表 | 过程文档及修订；按种类分表的任务、文档与来源关系，过程文档到 Git 正式文档的回链 | [文档与来源](#文档与来源) |
| BlobStore、DocumentSource；证据与上下文装配 | 原件、Git 来源、证据和执行上下文 | [文档与来源](#文档与来源) |
| RoleRegistry、SessionRuntime | 逻辑职责；Session 怎样被创建、驱动、停止和承接任务 | [职责与 Session](#职责与-session) |
| Coordinator | 派发、Session 队伍、调度板、Leader 通知、对账与恢复 | [调度与恢复](#调度与恢复) |
| ScheduleStore 与 Task 定时 | 何时触发工作；到点怎样生成 Task 并分发 | [日程](#日程) |
| 受管循环与分工 | 自动循环的来源、恢复与预算；分工智能体的意图与交接 | [受管循环与分工](#受管循环与分工) |
| StageReview、外部 Connector | 阶段回看；外部来源的权限边界 | [阶段回看与外部 Connector](#阶段回看与外部-connector) |

发送通知、Run 结束、任务交付、正式文档合入和实际使用各有自己的证据，不能互相代替。所有跨系统读取都保留固定引用和当前可达性观察：原件与提取文本、投影视图分开，不可变载荷与可变的权限、有效性分开。

## 共同规则

### 身份与对象权限

**负责什么。** 回答一条凭据能进入哪个项目、能写哪类对象、能不能作决定。

**对象与状态。** 身份文件的一条凭据绑定若干项目，并为每个项目给出下列字段：

| 字段 | 含义与边界 |
| --- | --- |
| `permissions` | 可写的对象类别：`task`、`document`、`session`、`management`。省略或空数组只表示项目成员读取，不能写。 |
| `decisions` | 决定权。智能体身份必须显式写 `true`；`identityKind: "human"` 的人类身份随所属类别自动获得决定权。它只叠加在所属类别上，不代替类别。 |
| `sessionIds` | Session 范围。省略或空数组表示本项目全部 Session；非空数组限定该身份可写的 Session，以及可读的完整原生记录、Item、工具输入和轨迹。项目成员仍能看到受限 Session 的存在与状态。 |
| `identityKind` | `agent`（缺省）或 `human`。同一 actor 在同一项目的多条凭据不得混用两种类型。 |
| `senderClass` | `requirements`、`leader` 或 `session`，供需要区分发送类别的既有流程使用；不授予或收窄对象权限。同一 actor 在同一项目的多条凭据须写同一个值。 |
| `extraCommands` | 只可列出 `document.archive`、`document.restore`，写别的命令则服务启动读文件时即拒绝。见下。 |

进入项目就是项目成员，可以读取普通 Task、Document、Session 目录与状态、一般对话和项目只读视图；没有单独的 `read` 类别。

**命令与查询。** 写操作由服务端按命令只归属一个类别，再核该类别与决定权，清单见[逐命令权限](#逐命令权限)。`extraCommands` 与 `permissions` 分开存放：持有清单项的身份在本项目有 `document` 类别时，只对清单里那一条命令免去决定权，每条命令各自生效（归档不含恢复）；`document.publish` 以及任务开工、关闭等仍须各自的决定权。

**不变量与失败保证。**

- 跨系统引用使用稳定的项目、任务、日程、文档、文档修订、关系、来源、逻辑 Role、Session、操作和成果标识。外部平台 ID 保留在各自的链接表（任务投影的 `collaboration_binding`、消息 Connector 的 `connector_message_link`），不能把可变化的标题或会话窗口名当唯一身份。
- 每条可追溯变更至少记录行为者与承载 Session、发生时间、所读基线、写入意图、操作 ID 与结果依据；可见范围跟随来源权限，不因被摘要引用而自动公开。
- 服务启动时读一次身份文件，普通请求按那一份认，改了要重启服务才生效。开终端、实时更新、核对发送人这些地方每次现读：改了马上生效，写成这一版不认得的样子，也马上出错。
- 身份文件的一条，`token` 和 `tokenFingerprint` 正好写一个，都写、都不写，整份拒绝。指纹是 `sha256("decision-recipient-v1\0" + 钥匙)` 的 64 位小写十六进制，和“要你决定”记收件人用的是同一个数，所以同一把钥匙从原文换成指纹，开着的问题照样认得他；换一把新钥匙就不认得了。同一把钥匙不能给两条用，一条写原文、一条写它的指纹也不行。报错和日志里不带钥匙，也不带指纹。换法见[本机运行](../development/local-run.md#环境与启动)。
- 服务启动时只接受新格式；含 `read`/`write`/`review` 的旧文件被明确拒绝并给出迁移提示，不会静默解释。`evoloop identity migrate` 先输出逐身份的转换前后表，再写新的 0600 文件：`read` 变为项目成员读取（不再出现在 `permissions`），`write` 变为 `task`、`document`、`session`，`review` 只有在显式 `--confirm-review-as-management` 后才变为 `management` 加决定权。因此旧的 `review` 不会静默扩大成项目管理，旧 `read` + `write` 的身份也不会自动获得开工、关闭或阶段决定。逐条规则和私有配置步骤见[本机运行](../development/local-run.md#环境与启动)。

**代码位置。** 类型 `packages/contracts/src/identity.ts`；逐命令策略 `packages/core/src/command-policy.ts`。

### 逐命令权限

**负责什么。** `commandPermissionPolicy` 以 `Record<Command["type"], …>` 静态覆盖全部命令，每个命令恰好出现一次。新增命令若没有登记，类型检查和该命令的运行时授权都会失败；运行时查不到的命令直接拒绝，不从名称猜测或放宽。

**不变量与失败保证。**

- “决定权”为“是”时，除了对象类别还须 `decisions: true`（或人类身份）。团队文件里的组长对本组任务的那几条除外，见“组写进 `team.yml` 的 `squads`”。
- 派发入口按**原命令的实际发起者**检查决定权：`line.*`、`queue.*` 与 `schedule.dispatch.*`、`schedule.directList.*`、`schedule.directEntry.*` 都是决定类。队伍泵、直派分发器或排队泵之后可以用已具决定权的控制器主体执行推进，但不会把该权利借给只有 `management` 的发起者；拒绝发生在前置授权阶段，因而不会先写入队伍条目、确认请求、assignment 或 Run。
- 定时直派仍须具决定权的日程授权与控制器凭据，直派分发到 Session 队伍时再次核验实际分发主体。
- 一次成功的 `queue.claim` 在同一事务内打开该 Run 的 Task 协作通道；这个内部步骤沿用已核的 `management` 决定权，不要求控制者另持 `task` 类别，也不改变 `task.start` 自身的决定类门控。

下表是完整清单；`evaluation.*` 四条命令（DEC-065）不在本页列出。

| 命令 | 对象类别 | 决定权 |
| --- | --- | --- |
| `decision.request.create` | `task` | 否 |
| `delivery.record` | `task` | 否 |
| `discussion.action.request` | `task` | 否 |
| `discussion.handoff.record` | `task` | 否 |
| `discussion.message.post` | `task` | 否 |
| `discussion.prepare` | `task` | 否 |
| `discussion.receipt.record` | `task` | 否 |
| `goal.create` | `task` | 否 |
| `goal.revise` | `task` | 否 |
| `goal.measure.set` | `task` | 是 |
| `goal.reading.record` | `task` | 是 |
| `observation.record` | `task` | 否 |
| `stage.propose` | `task` | 否 |
| `stage.milestone.set` | `task` | 否（改已接受阶段的到期日、检查办法另需 Task 决定权） |
| `task.assignment.acknowledge` | `task` | 否 |
| `task.create` | `task` | 否 |
| `task.timing.set` | `task` | 否 |
| `task.update` | `task` | 否 |
| `task.stage.set` | `task` | 否 |
| `decision.request.answer` | `task` | 是 |
| `decision.request.brief.set` | `task` | 否 |
| `decision.request.withdraw` | `task` | 否 |
| `decision.request.recipient.resolve` | `task` | 是 |
| `discussion.action.decide` | `task` | 是 |
| `discussion.action.execute` | `task` | 是 |
| `discussion.action.link` | `task` | 是 |
| `discussion.decision.record` | `task` | 是 |
| `discussion.openTask` | `task` | 是 |
| `stage.accept` | `task` | 是 |
| `stage.phaseKey.set` | `task` | 是 |
| `stage.review` | `task` | 是 |
| `stage.review.correct` | `task` | 是 |
| `task.acceptancePrecondition.mark` | `task` | 是 |
| `task.acceptancePrecondition.void` | `task` | 是 |
| `task.assignment.observeAcceptance` | `task` | 是 |
| `task.assignment.release` | `task` | 是 |
| `task.assignment.set` | `task` | 是 |
| `task.cancel` | `task` | 是 |
| `task.close` | `task` | 是 |
| `task.reopen` | `task` | 是 |
| `task.reviewBasis` | `task` | 是 |
| `task.start` | `task` | 是 |
| `task.timing.stop` | `task` | 是 |
| `document.create` | `document` | 否 |
| `document.revise` | `document` | 否 |
| `document.adopt` | `document` | 是 |
| `document.archive` | `document` | 是 |
| `document.publish` | `document` | 是 |
| `document.reportDay.set` | `document` | 是 |
| `document.restore` | `document` | 是 |
| `document.returnTo` | `document` | 是 |
| `runtime.handoff.record` | `session` | 否 |
| `session.input.reply` | `session` | 否 |
| `session.message.cancel` | `session` | 否 |
| `session.message.confirmSuperseded` | `session` | 否 |
| `session.message.post` | `session` | 否 |
| `session.message.receipt` | `session` | 否 |
| `runtime.providerHold.release` | `session` | 是 |
| `runtime.run.abandonReadOnly` | `session` | 是 |
| `runtime.run.interrupt` | `session` | 是 |
| `runtime.run.reserve` | `session` | 是 |
| `runtime.run.stop` | `session` | 是 |
| `runtime.session.close` | `session` | 是 |
| `runtime.session.executionProfile.revise` | `session` | 是 |
| `runtime.session.recovery.resume` | `session` | 是 |
| `runtime.session.reserve` | `session` | 是 |
| `session.identity.set` | `session` | 是 |
| `session.message.interrupt` | `session` | 是 |
| `session.message.manualStop` | `session` | 是 |
| `session.message.reconcile` | `session` | 是 |
| `session.profile.set` | `session` | 是 |
| `domain.create` | `management` | 否 |
| `domain.update` | `management` | 否 |
| `host.register` | `management` | 否 |
| `host.verify` | `management` | 否 |
| `leader.notice.handle` | `task` | 是 |
| `leader.noticePacket.build` | `task` | 否 |
| `leader.noticePacket.observe` | `task` | 否 |
| `leader.noticePacket.recover` | `task` | 是 |
| `leader.noticePacket.sent` | `task` | 否 |
| `line.advance` | `management` | 是 |
| `line.append` | `management` | 是 |
| `line.begin` | `management` | 是 |
| `line.move` | `management` | 是 |
| `line.remove` | `management` | 是 |
| `line.resume` | `management` | 是 |
| `line.retry` | `management` | 是 |
| `line.runEnded` | `management` | 是 |
| `line.started` | `management` | 是 |
| `line.suspend` | `management` | 是 |
| `line.withdrawReturned` | `management` | 是 |
| `message.group.health.report` | `task` | 否 |
| `message.group.register` | `management` | 是 |
| `message.group.update` | `management` | 是 |
| `project.create` | `management` | 否 |
| `project.member.name.set` | `management` | 否 |
| `queue.adopt` | `management` | 是 |
| `queue.amend` | `management` | 是 |
| `queue.claim` | `management` | 是 |
| `queue.continue` | `management` | 是 |
| `queue.create` | `management` | 是 |
| `queue.extendBudget` | `management` | 是 |
| `queue.hold` | `management` | 是 |
| `queue.release` | `management` | 是 |
| `queue.reorder` | `management` | 是 |
| `queue.retryFailed` | `management` | 是 |
| `queue.stop` | `management` | 是 |
| `queue.unhold` | `management` | 是 |
| `role.ackHandoff` | `management` | 否 |
| `role.bindSession` | `management` | 否 |
| `role.classify` | `management` | 否 |
| `role.handoff` | `management` | 否 |
| `role.propose` | `management` | 否 |
| `role.revise` | `management` | 否 |
| `role.runtime.set` | `management` | 否 |
| `schedule.create` | `management` | 否 |
| `schedule.directEntry.withdraw` | `management` | 是 |
| `schedule.directList.set` | `management` | 是 |
| `schedule.dispatch.set` | `management` | 是 |
| `schedule.revise` | `management` | 否 |
| `task.attention.followUp.set` | `management` | 否 |
| `task.attention.publication.record` | `management` | 否 |
| `task.attention.thresholds.set` | `management` | 否 |
| `host.revoke` | `management` | 是 |
| `role.bootstrap` | `management` | 是 |
| `role.decide` | `management` | 是 |
| `role.retire` | `management` | 是 |
| `role.review` | `management` | 是 |
| `task.attention.resolve` | `management` | 是 |

**代码位置。** `packages/core/src/command-policy.ts`。

### 操作结果与状态

**负责什么。** 每个动作的结果怎样表达，几类状态各自回答什么，不合用一列。

**对象与状态。** 结果分四种：

| 结果 | 含义 |
| --- | --- |
| `applied` | 已回读证实目标效果生效 |
| `rejected` | 已证实目标效果未发生并拒绝该动作 |
| `pending` | 已接收，仍有异步处理或恢复待完成 |
| `unknown` | 是否生效未明 |

共同 API 的命令回执 `CommandResult` 只有 `applied`（带操作 ID、对象 ID 和版本）和 `rejected`（带错误码、说明和可选的当前版本）；`pending`、`unknown` 出现在有异步或外部效果的对象上，例如运行时派发、即时输入、提交封存和外部投递。

| 状态域 | 判断依据与边界 |
| --- | --- |
| Task 业务状态 | 按所接受目标和验收推进，四态 `todo`/`in_progress`/`done`/`cancelled`（见 [TaskStore](#taskstore行动状态的唯一权威)）；等待、检查及受阻在原任务中说明原因和下一步，旧八态只作历史。 |
| Document 采纳与 Review 决定 | 候选修订、决定和已采纳指针分别记录；草稿保存不等于采纳，审阅结案不等于正文已发布。 |
| Run | 运行时实际承接、等待、停止和终态；Turn 结束不代替任务验收。 |
| 操作结果 | 对应动作及效果范围的 `applied`/`rejected`/`pending`/`unknown`；不与 Run 终态或 Task 状态合用一列。 |
| Sync | 外部投影与本体分别核对到哪版；同步失败不抹掉已提交主数据。 |
| 效果 Review | 目标消费者实际使用与预期差距；未观察保持未知，不能由 Task 或 Turn 完成自动填为通过。 |

**不变量与失败保证。**

- 结果须绑定操作和效果范围：PostgreSQL 主数据提交为 `applied` 时，外部投影仍可是 `pending`/`unknown`。一次多步操作保留各副作用的结果与证据；部分文件写成、索引失败或发布指针未核实，不能汇总为“全部成功”，也不能用一个 `rejected` 声称外部完全没有变化。
- 已知待恢复记 `pending`，是否发生仍未明记 `unknown`。`unknown` 是持久待对账状态，不能映射为失败后盲重试。
- 后端没有强制条件写能力时必须报告“不支持”，不能用“先读后写”冒充原子操作。

**代码位置。** `packages/contracts/src/index.ts`（`CommandResult`、`Operation`、`OutboxEvent`）。

### 命令、查询与同库事务

**负责什么。** 工作台、CLI、Agent 工具和 connector 共用同一套领域命令和查询；一条命令在 PostgreSQL 的一个事务里核验并提交。

**对象与状态。** Command 包含 `operationId`、行为者、项目、预期版本和变更意图。Journal 保存这些字段的规范化命令摘要。`UnitOfWork.transaction` 和 `read` 是中立事务端口，由 PostgreSQL 适配器提供一组绑定同一连接的 Task、Document、Relation、Schedule Store、操作去重记录与 outbox 访问入口；`read` 使用一致的只读快照。

**命令与查询。**

- QueryService 只装配已授权的对象和关系，返回固定修订、当前版本、分源状态与缺项，不把搜索摘要当权威正文。
- 权限、状态和基线由服务端 core 在提交时核验。core 先核 operation ID 与摘要，再在写事务内重验对象版本、当前权限和采纳状态，一并提交相应对象、关系和待发意图。
- 浏览器保存新草稿不自动采纳它；已采纳的版本指针由显式决定和条件更新改变。UI 分别呈现业务、运行、同步和效果状态。刷新提示只要求回读，不能直接推进状态。前端结构见[前端架构](../frontend/architecture.md)。

**不变量与失败保证。**

- 操作 ID 与命令摘要一起去重：同一 ID 带不同命令必须拒绝；一致时重新核当前授权后回读原结果，不以当前较新对象版本重新执行旧命令。
- 冲突时保留输入并返回可复核的当前版本；结果未知按 operationId 查询同库事务结果，而不是换 ID 重发。CLI 也按原 ID 查询回执。
- 不暴露 SQL 或 `pg.Client` 给 core，也不允许各 Store 单独提交。身份或命令结构校验失败可直接拒绝而不建 Journal。合法命令因旧基线或领域规则被拒时，用事务内 savepoint 回滚业务写，再由外层事务只提交 `rejected` 与摘要，不生成 outbox；PostgreSQL 提交结果不明须按 operation ID 回读，不能伪造已拒绝。
- 事务内只处理本库状态；网络读写、模型调用和外部发布放在提交前准备或提交后执行。同库去重不证明外部副作用恰好一次。

**锁的顺序。** 凡是持有一把锁再去等另一把锁的写入，都要在事务开头先取原始 projectId 锁，再取行锁、项目行锁、会话槽锁或 `leader-work:<projectId>`。

- 修改已有行、且其触发器还要再取锁的单条语句也算：它先锁住这一行，再由触发器取 `leader-work` 或会话槽锁，或由触发器插入的行的外键对项目行等被引用行加 key share；被修改的行本身，只有改了键列才会重新检查外键。
- 插入新行的语句也算：另一事务插入相同唯一键时要等它提交或回滚，所以插入后再等别的锁的语句同样可能成环。只锁一行、不再等其他锁的单行写入不受此限。
- Leader 的 plan、dependency、review 事务按“原始 projectId 锁 → operation 锁 → `leader-work:<projectId>` → Task 行”取锁，与 Workflow 插入 TaskRevision 时先锁项目、再取父 Task 外键锁、最后由触发器取 Leader 锁的顺序相容，避免外键隐式锁形成 `40P01`。
- 已按此执行的写入：Task 定时物化、旧 Schedule 物化、直接输入、验收安排、验收 relay tick 的写入、会话压缩，以及消息连接器的路由写入、接入与未处理事件记录。
- 会话压缩在项目锁之后只取恢复闸门和 Session 行，不取会话槽锁。直接输入和核心消息开始先锁 Session 行，再经插入处理记录取槽锁和闸门；连接器接入先共享锁住 Session 行，再在插入排队消息时取槽锁；队列认领在核心事务里。这些写入都先取项目锁，与压缩串行；压缩不取槽锁，作为防御。

以下三处持有一把锁后再取另一把锁，没有先取项目锁；已核对不成环：

| 写入 | 取锁顺序 | 为什么不成环 |
| --- | --- | --- |
| 被拒通知的恢复（`recoverRejectedLeaderNotice`） | 先锁被拒的通知行，再插入带项目外键的替代通知 | 持项目锁的写入者都不碰通知行，项目行上的 key share 等待不会绕回它锁住的通知行。 |
| 外部投递完成（`PgOutboxDeliveryStore.finish`） | 先锁 `outbox_delivery`，再锁 `collaboration_binding` | 持项目锁的写入者都不锁这两张表的行。 |
| 验收观察关联（`linkObservation`） | 先锁验收安排行，再插入引用 `consumer_observation` 的关联记录，对观察行加 key share | 观察记录从不被更新或删除，这把 key share 不会等待。 |

**代码位置。** `packages/contracts/src/ports.ts`（`UnitOfWork`、`Transaction`、`Reader`）；`packages/core/src/`；表与事务实现见[存储设计](storage.md)。

### 项目配置只读：仓库、能力与成员

**负责什么。** 让工作台和 Agent 读到本项目实际生效的配置结论，而不读配置文件本身。

**命令与查询。** `GET /api/projects/:projectId/repositories`、`.../capabilities` 与 `.../members` 只读本项目的配置，要求调用者有该项目的读取权限（无权 403，项目不存在 404）；读取不启动运行时、不改授权。三者都返回 `{projectId,status}`：`available` 带 `items`；服务没有相应来源（`reason: "not_provided"`）或来源读取失败（`read_failed`）时为 `unavailable`，不用空列表冒充“没有”。

- **仓库**：取服务启动时载入的集成配置 `repositories` 里本项目的条目，只给 `repositoryId` 与 `allowedPaths`。Git 来源不接受的条目（允许路径是绝对路径或越出仓库，或同一仓库登记两次）不返回。任一项目有这样的条目时，Git 来源拒绝整份登记，所有项目都读不了：此时返回 `status: "unavailable"`、`reason: "registration_invalid"`，`items` 仍列出本项目的条目，但它们当前读不了；`/api/session` 的 `sourceConfiguration.git` 也按同一规则为 false。服务器检出路径 `root` 不返回；配置里没有仓库网址，也不补造。
- **能力**：每项为 `{key,scope,readAt,state,reason,pending}`，`state` 是 `configured`、`not_configured` 或 `unknown`，`scope` 标出只看本项目（`project`）还是全服务一项设置（`service`，文档原件与 HTML）。
- **成员**：每人给出 `identityKind`、对象类别、决定权、Session 范围与三项结论（见下）。`displayName`、`nameVersion` 来自本项目的身份名字修订，首次登记前分别是 `null`、0；明确关联职责时带 `roleTitle`。管理者用 `project.member.name.set` 按预期版本登记、改名或清除，每版保留操作者、原因和时间。

能力按哪处检查：

| 能力 | 判断依据 |
| --- | --- |
| Git 来源 | 整份仓库登记被 Git 来源接受；任一条不合法则所有项目都读不了（`repository_registration_invalid`）；`repositories` 这一段本身写错、关着，是 `unknown`。 |
| 日程 | 本项目的日程授权，持有者要有 `management` 类别与决定权。 |
| 任务定时与每日复制 | 只认后缀是 UUID 的 `task-timing:` 授权和每日复制授权，持有者此刻须为项目成员并有 `task` 类别与决定权。 |
| 自动循环与编排 | 控制者身份是项目成员、有相应对象类别与决定权、含本项目，并在本项目某个职责下恰有一条运行授权且目录被接受。 |
| 运行时 | 本项目的运行授权（目录须被接受），或在编排启用时控制者自己的、未过期的委派模板。 |
| 协作 connector（`feishu`） | 有持该项目授权且能写 `task` 的身份。 |
| 微信 | 只认已启用的 `standard` 接收授权；`restricted` 不能激活，不计入。 |

能力的 `reason` 取值：

| 原因码 | 含义 |
| --- | --- |
| `repository_registration_invalid` | 服务的仓库登记里有 Git 来源拒绝的条目，所有项目都读不了固定 Git 来源。 |
| `knowledge_disabled`、`scheduling_disabled`、`orchestration_disabled`、`runtime_disabled`、`feishu_disabled`、`message_connectors_disabled`、`session_messages_disabled`、`documents_disabled` | 对应的开关没开。 |
| `gateway_not_configured` | 服务启动时没有配置微信网关。 |
| `project_not_configured` | 服务有这项能力，本项目没有配置。 |
| `grant_holder_not_authorized` | 本项目有授权，但没有持有者具备服务要求的权限。 |
| `grant_directory_unavailable` | 本项目的运行授权写了服务不接受的工作目录。 |
| `controller_not_in_project` | 受管循环的控制者身份不含本项目。 |
| `controller_not_authorized` | 控制者缺 task、document、session 类别或决定权，受管循环不启动。 |
| `controller_grants_ambiguous` | 控制者对本项目某个 Role 有多条运行授权；它只经恰好一条为该 Role 行事。 |
| `runtime_unavailable` | 已配置，但读取时运行时不可用。 |
| `configuration_unreadable`、`identities_unreadable` | 集成文件或身份文件此刻读不了，依赖它的部分记 `unknown`。 |

- **调用者**：日程、任务定时、运行时、协作 connector 按身份授权，`state` 说本项目有没有可用授权，`callerGranted` 说当前调用者能不能用。调用者既要持有授权，所用令牌也要有请求需要的对象类别和决定权：新建日程要 `management` 类别与决定权，预留运行会话要 `session` 类别与决定权，每日复制要 `task` 类别与决定权，协作 connector 操作要 `task` 类别与决定权，每日复制还要身份文件此刻认它可写该类对象。不能用时 `callerReason` 说明原因：`caller_has_no_grant`、`caller_lacks_write`、`caller_lacks_review`、`caller_lacks_write_and_review`、`caller_not_current_writer`。任务定时的授权按职责给，`callerGranted` 不区分职责：给某个任务设每日复制，仍要有该任务所属职责的授权。
- **何时生效**：`readAt` 标明服务端是启动时读（`start`：仓库、编排、协作 connector、文档原件），还是部分在启动时读、其余在使用时重读（`start_and_use`：日程、任务定时、运行时、微信）。日程的每次执行都重读集成文件，并在它启用日程时重读身份文件，读不了时整次执行失败，所以文件读不了时日程记 `unknown`。返回的是当前实际生效的结论；磁盘上的集成文件或身份文件重启后会得出另一结论时，`pending` 给出那个结论，否则为 null。
- **成员的三项结论**：`canRead` 是 HTTP 认证（启动时的身份快照）接受的某一条凭据是本项目成员；`canWrite` 要两边都成立：写请求用的令牌来自启动时的快照，业务写者检查每次重读身份文件，两边都要有某一条凭据可写某类对象，只在文件里加了类别的人在重启前仍不能写；`canReview` 是 `hasCurrentStudyReviewer`（启动时的快照，该身份在本项目的每条凭据都有 `management` 类别与决定权，几条不完整的授权不拼成完整权限）。`identityFile: "changed"` 表示本项目的身份条目自启动后被改过（只比对身份、类型、类别、决定权与 Session 范围，不比对令牌）；此时 `pending` 给出重启后的登录、写与决定结论。本机 coordinator 用本机身份文件，`source: "local_identities"`；Hub 模式由 Hub 账户经同一注入接口提供。

**不变量与失败保证。** 每个结论都调用服务实际执行时的同一处检查，对同一份配置得出同一结论。只报告配置状态，不返回路径、令牌、密钥、网址、其中的凭据或控制者身份，也不返回令牌的任何派生值；不列别的项目的成员，也不列成员能访问的其他项目。项目成员能看到同项目其他成员的身份与权限，用于选择验收人。

**代码位置。** 类型 `packages/contracts/src/project-configuration.ts`；检查与结论的对应写在 `apps/coordinator/src/project-configuration/local.ts` 各项旁，测试逐项对照服务端的函数。

## 任务

### TaskStore：行动状态的唯一权威

**负责什么。** TaskStore 管理 Task 的责任、验收、固定主正文和四态进度，主数据在 PostgreSQL。每个受管项目维持独立的任务命名空间，evoLoop 不接管业务项目的代码与 Git 正式文档。所有入口经同一合同，外部投影的同步滞后不使已提交的任务失效。对象之间的关系见[项目数据](project-data.md)，写作和业务含义见[任务与过程文档](../product/tasks-and-documents.md)。

**对象与状态。**

[![Task 四态：待处理经明确承接进入进行中，完成条件满足后已完成；待处理和进行中可以决定不做而取消；已完成和已取消可以重开并留理由](../assets/task-states.png)](../assets/task-states.html)

[打开交互图](../assets/task-states.html) · [Archify 图源](../assets/task-states.lifecycle.json)

| 对象 | 字段与语义 |
| --- | --- |
| Task | 四态 `todo`/`in_progress`/`done`/`cancelled`，所有类型共用。`kind` 可为空或 `implementation`、`research`、`validation`、`defect`、`documentation`、`operation`。可选 `domainId` 与 `kind` 独立。 |
| TaskRevision | 从创建时就固定主正文 DocumentRevision；`content` 是固定主正文的读取投影，不另存正文。`method` 可为空、`new` 或一份方法 skill 的名字。历史 TaskRevision 可以保留旧八态，当前 Task 仅四态。 |
| BasisSet | 开始执行时形成的完整、封存的依据集合，固定目标、判据及实际使用的 DocumentRevision 或 GitSourceRef；封存后不改成员。 |
| Delivery | 指向交付登记产生的固定任务修订、产物、技术检查与证据；可带 `runId`。 |
| 旧 TaskProposal、TaskJudgement | 可读取历史，不是新任务的必经工作流。 |

方法 skill 是 `.agents/skills/<名字>/SKILL.md` 且头部 `metadata.kind` 为 `task-method`、`metadata.maturity` 为 `trial` 或 `approved`。

**命令与查询。**

- `task.create` 接收 title、content、acceptance（或 `acceptanceItems`）、owner 和按需元数据，一次创建 Task 与主 DocumentRevision。验收相关字段（`acceptanceTarget`、`acceptancePurpose`、`acceptancePrecondition`、`completionBoundary`）和界面申报见[验收](#验收声明接力与关闭条件)。
- `task.create`、`task.update` 写 `method` 时，由服务按当前源码提交核对（存成文档的那几页，照[规矩当文档存](#规矩当文档存)读），读不到返回 `TASK_METHOD_UNKNOWN`；省略则沿用上一修订，只在 todo 时可改。任务输入签名只在写了方法时包含它。`GET /api/projects/:projectId/task-methods` 列出可用方法及固定引用。派单首包（两种协议）带固定提交、固定哈希的读取命令，经读者自己 Role 的固定 skill 路由读取；给的是哪一版，记在那一轮的运行记录里（`run.methodPages`），验收交接照它带同一版；`work acceptance mine` 的直接验收项带 `method` 与 `methodGuidance`；没写方法、有画稿的界面任务，这里的 `method` 是 `method-prototype-ui`。
- 申报改变界面（`affectsInterface: true`）的任务，要么方法是 `method-prototype-ui`（照原型改界面），要么[要交的几样](#一件任务交几样)里有画稿。改前截图和目标图两种都要。创建、把任务改成界面任务、改方法、改 `parts` 这四种时候检查，两样都没有就拒绝，错误码 `TASK_INTERFACE_METHOD_REQUIRED`。创建被拒时任务没有建出来，提示是在原创建命令里补上方法、换新的 operation ID 重提；另两种提示用 `task.update` 补，已开工的先 `task.reopen`。规则之前建的、没有方法的界面任务，不碰这两项的修订（工作台改标题、改验收、统筹转交负责人）照常通过；给已开工的这种任务补方法和别的换方法一样，要先退回待办。工作台新建任务选“改界面”时自动带上它。
- `task.start` 校验当前版本、实际授权和固定原件，原子发布主正文、封存 BasisSet 并进入 `in_progress`；外部材料可显式加入，主正文自动加入，无需另建或采纳其他 Document。`task.start` 保留明确的 Task 决定权核验；状态简化不把旧提议自动变成已获准运行。
- 执行中改变正文或验收，须先核清在途运行，再显式 `task.reopen` → `task.update` → `task.start`。
- `delivery.record` 登记后 Task 仍是 `in_progress`。`delivery.record.runId` 可显式关联同项目、同 Task 的确定终态 Run；登记前核对当前完整业务输入与该 Run 的固定执行修订一致（不一致为 `DELIVERY_INPUT_CHANGED`）。约定了验收的 Task 还要核来源：提交者取自该 Run 已封存的签名提交（`ordinary.submit` 或受管 `worker.submit`）；Run 已 `completed`、没被叫停、不是受管 Run、也没有任何签名提交时，只认这个 Run 的固定接收者本人登记，提交者记为他；其余一律 `DELIVERY_ORIGIN_UNVERIFIED`。这样“Run 已完成、还没有交付记录”的 Task 由原承担者自己补记，不用开新 Run。
  - **这条补记的来源保证比签名提交弱。** 签名提交在 Run 有效时就把整份交付意图（产物引用、修订、hash、技术结果、证据）固定下来，每个 Run 一次，终态后由封存器原样登记。补记只证明三件事：登记的是固定接收者本人，Run 已完成且没被叫停，业务输入没变。产物和结果是 Run 之后才声明的，不和 Run 的输出绑定。
  - 所以补记有这些限制：每个 Run 只能补记一次：这个 Run 已有任何 Delivery（包括被退回的那份）就拒为 `DELIVERY_RUN_ALREADY_RECORDED`，再交要按返工开新 Run（不带 `runId` 的 `delivery.record` 不在这条规则里，照旧不核来源，本规则管不到它）；评价尝试的 Run 不能补记（`DELIVERY_EVALUATION_RUN_UNSIGNED`）；产物是 Document 时，那个修订必须写于 Run 结束之前，结束时间取 Turn 落定时写下的最后一个终态 `run.status` 事件（不是 `updatedAt`，复核会改它），否则拒为 `DELIVERY_ARTIFACT_AFTER_RUN`；仓库提交、外部地址这类产物没有时间核对；登记出的 Delivery 读回带 `recordedAfterRun: true`，自动验收的派送消息会写明这一点。存储列是 `recorded_after_run`（迁移 213，数据库另有每个 Run 至多一条补记的唯一索引）。
- `task.close` 要求当前有效的最新技术通过交付、验收达标及必要证据；只有约定了验收的任务（存储里的 `use_required`，除“只需决定”的认知研究任务外都是）才检查指定消费者实际使用。具体关闭条件见[验收](#验收声明接力与关闭条件)。
- 方法为 `new` 或 `trial` 的 Task 关闭时，在同一事务里向私有配置 `methodResultReviewers` 为该项目指定的身份写一条决定请求；关闭者本人是该身份、方法已认可、未写方法或未配置时不写。

**验收条目和真用。** `acceptance` 也可以写成条目 `acceptanceItems`，完成条件多一档 `used`，见[真用过和验收条目](#真用过和验收条目)。

**交几样。** 一件任务要交的不止一样，写 `parts`，见[一件任务交几样](#一件任务交几样)。只交一样的，什么都不用写。

**不变量与失败保证。**

- Task 与 Document 的普通链接只帮助导航，不能说明任务已经接受哪版内容；任务按 BasisSet 固定的修订执行。变更依据产生新的任务修订与集合。派发只能使用已封存集合；后续来源更新只触发影响复核，不重写旧 Run 的依据。
- Task 接受和 Run 派发固定到不可变 TaskRevision 及依据集合；更新当前任务不改旧 Run 的依据。派发前复核权限、业务接受状态和重要来源有效性，已撤回或待复核的依据不得因后台扫描尚未完成而继续无条件使用。无法核对外置修订时报告缺项；跨系统检查后仍可能变化，不能宣称跨系统线性一致。
- Runtime 只从已开始的 `in_progress` Task 派发。
- 任务主文档不能通过通用 `document.revise`、`document.publish` 旁路修改。旧 Run、封存集合与操作回执保持原义；新写命令不继续保留旧八态流程。
- 执行修订沿 Run 读取，不能把登记修订当成执行修订。旧的无归因交付保留 `runId: null`；有署名的 Run 归因也不等于系统证明模型生成了产物字节。
- 不默认增加验收状态、独立验证任务或真人审批。未通过继续处理；取消和重开保留旧结果，旧交付不能自动满足新一轮验收。
- 未决定的问题可保存在 issue、spec 或讨论中，普通工作不必先制造额外材料；创建记录不扩大实际授权。
- 项目 Goal 与 `Role.goal` 不改变含义。Schedule 的新 TaskTemplate 使用 `content`，旧模板仅在读取时兼容。

**代码位置。** `packages/contracts/src/index.ts`（`task.create`/`task.update` 结构、`taskKindSchema`）、`packages/contracts/src/delivery.ts`；迁移 095（`kind` 扩到六种，旧数据不变）、127（`method`，DEC-060）。

### 验收：声明、接力与关闭条件

**负责什么。** 验收由谁做由 Task 声明，不默认交给 Leader（DEC-038、DEC-042、DEC-046）。作者 Session 与安排者不能充当独立验收（DEC-038）；执行者自检、CI 与 Run 终态是交付证据，不是验收。

[![作者 Session 登记交付，Leader 安排验收接力，服务开始前再核修订与交付后把验收消息送到验收 Session；验收者记观察并关联到接力，服务通知 Leader；Leader 关闭 Task，再为临时 Session 提交退役决定，服务核对没有未结束的分派和验收安排后才让它进入 closing](../assets/contracts-acceptance-relay.png)](../assets/contracts-acceptance-relay.html)

[打开交互图](../assets/contracts-acceptance-relay.html) · [Archify 图源](../assets/contracts-acceptance-relay.sequence.json)

**对象与状态。**

| 声明 | 取值与规则 |
| --- | --- |
| `acceptanceTarget`（存为 `acceptance_target`） | `human`、`leader`、`business_session`、`named_agent`；输入另可写 `decision`。`task.create`、`task.update` 只接受这一个字段，不再接受 `acceptanceMode` 和 `useRequired`。 |
| 存储的 `acceptance_mode`、`use_required` | 由服务按对象推出：`human` 存为 `human_required`（须有 `consumer`）；`leader`、`business_session`、`named_agent` 或不写存为 `independent_agent`；`decision` 只允许认知职责在阶段内、`consumer` 等于 `owner` 的研究任务并需 Task 决定权限，存为无验收方式、无对象、`use_required` 为假，不满足条件返回 `ACCEPTANCE_POLICY`。 |
| `completionBoundary` | `delivered`（交付通过技术检查并被使用即可关闭）、`merged`（还要求交付里写明的 PR 已合并进主干）或 `used`（再要一条好的真用记录），见[真用过和验收条目](#真用过和验收条目)。 |
| `acceptancePurpose` | `opinion`（征求意见）或 `acceptance`（本人实际验收），要求验收对象为 `human` 和具名本人。 |
| `acceptancePrecondition` | 前置不是 `none` 时须显式标记已满足；标记前投影的 `acceptanceConvention.readiness` 为 `waiting_precondition`。 |
| `affectsInterface` | 布尔值，是否改动使用者可见的页面、组件或交互；任务类型 `kind` 单独保留。 |
| 验收接力 `task_acceptance_relay` | 五种状态，见下。 |

验收接力的状态：

| 状态 | 含义 |
| --- | --- |
| `pending` | 已安排，消息还没保存 |
| `linked` | 安排的那条消息已保存并与安排绑定；**不是**“已有人回复”。回复是 `task_acceptance_observation_link` 里的一行，写入它不改接力状态。 |
| `blocked` | 消息失败或绑定变了，可重试 |
| `superseded` | 被重新安排取代 |
| `released` | 被明确释放 |

**命令与查询。**

- **验收目标。** `acceptance_target` 声明为人、Leader、Leader 指派的独立业务 Session，或 `named_agent`（由声明的 `consumer` 业务身份直接验收，不经验收接力；`task.timing.set` 与每日复制保留该目标和验收前置）。`leader` 值保留，但只在使用者为某项 Task 明确要求时使用，不是常规验收选项。常规验收交 Leader 指派的受管验收 Session；较难的交承担难验收的那个验收身份，以 `named_agent` 方式验收，样本、反例和判据在 Task 正文中先设计好。消费者写受管验收身份；需求 Session 不做验收者，只照验收结论合并与发布，并事后抽查（DEC-046，试行）。`named_agent` 下 `acceptance.assign` 以 `ACCEPTANCE_NAMED_AGENT` 明确拒绝。
- **改目标。** `task.update` 省略则不变；写对象或 `null` 时按同一规则重新推出（`null` 清除对象并等同不写），可把目标改成 `named_agent` 或用 `null` 清空；已有验收方式的任务不能改成 `decision`。方式因此改变时沿用原来的门：Task 决定权限、Task 在 todo、原为本人验收的须由该本人改。日程模板的 `acceptanceMode` 仍按原字段保存。
- **完成边界。** `task.create` 必须声明边界（决定型的认知 Task 除外），缺失返回 `COMPLETION_BOUNDARY_REQUIRED`；早于这条规则的 Task 不追溯，不声明时按 `delivered`。`merged` 只认系统读到的事实：最新交付的 `artifactRef` 写 PR 地址（`…/pull/N`）、`artifactRevision` 写完整头提交，`task.close` 在已有的交付与使用检查之后，经 coordinator 对项目登记仓库的 `git` 读取判断。`GET /tasks/:id` 在边界非空时带 `completion`：`{boundary, met, pullRequest, head, reason}`，`met` 对 `merged` 是 true/false，读不到是 null。
- **验收前置。** 有 Task 决定权者用 `task.acceptancePrecondition.mark` 按交付显式标记已满足（不从部署版本推断：仓库还没有可核的只读部署版本）。标记必须写 `satisfiedAt`（它引用的发布、刷新、迁移或重启发生的时间）。标错了用 `task.acceptancePrecondition.void`（写 `reason`）作废当前标记，之后可以重新标记（下一代标记生效）。发布记录本身（`task.attention.publication.record`，决定正式接力是否停在 `PUBLICATION_PENDING`）是另一条路径。
- **本人请求用途。** `task.create` 和有 Task 决定权限的 `task.update` 通过 `acceptancePurpose` 声明用途。它随固定 Task 约定保存，和正文中的问题区分别读取。更新省略用途时继承；对象还是 `human` 时不能用 `null` 清空（见下一条）。旧修订照其原约定读取。征求意见的交付只走该交付的意见入口，作者没有提供具体问题时等待负责人补充。
- **没人能签的写法不收。** 两种写法登记时就拒，返回 `ACCEPTANCE_UNSIGNABLE`，话里带两行能照抄的字段，只想问意见的，还带正文开头要写的那一段：`consumer` 是真人、验收对象却不是 `human`（交付以后真人签不了，别人也签不了）；对象是 `human`、没写 `acceptancePurpose`。第一种要先认得出是真人，看本机身份文件的 `identityKind`，文件里没有的身份（例如 Hub 账号）不拦；第二种谁都拦。`task.create` 和别的缺项一起报；`task.update` 只在 `consumer`、对象或用途有变化时才查，旧任务照样能改别的。被 Flow 接管的不拦。日程（`schedule.create`、`schedule.revise`）也拦第一种，照抄的是模板里的 `"acceptanceMode": "human_required"`；`schedule.revise` 只在 `consumer` 或 `acceptanceMode` 变了才查，写错的旧日程照样能暂停、停用、改时间。日程模板没有用途这一格，日程建出来的真人验任务，用途一律写 `acceptance`。服务自己建的任务（缺陷卡、试行回看）不拦：被拒了没有人看见，任务就丢了。
- **界面影响与对照图。** 申报为真时，从 `documentIds` 中固定已发布的同项目修订，`current/` 与 `target/` 下的 PNG、JPEG、WebP、GIF 对应现在和目标；入口为 `target.html` 或位于 `target/` 下的 HTML 静态原型也可作为目标。任务修订的 `visualEvidence.documents` 保存所用文档及修订。普通更新省略申报与材料时继承，显式更换材料或开启界面影响时重新校验。派工时，执行者也能看到这些图：只限申报改变界面的任务，只取任务修订固定的对照文档里的图片（`current/` 在前，`target/` 其次，其他最后，最多 6 张，每张 ≤ 10 MB）；依据集里报告、原型等文档的图片不随消息发。图从实例存储按内容哈希校验后放到 `<实例数据目录>/task-images/<project_id>/<内容哈希>.<扩展名>`（同一张图只存一份，只本用户可读，30 天没用到就清理）。任务文本末尾的“附图”一节写明每张图的来源文档、修订、哈希和本地路径：运行时声明 `delivery.imageInput` 时写“附上了”，这些路径还作为 `localImage` 跟在文本后面交给本次 Turn；不收图的运行时写“请按路径打开”，只发文本。取图出任何错（文档读不到、存储出错、磁盘满）都不拒绝派工：这次只发文字，“附图”一节换成固定的一句“图没能随消息带上”，并记一条 `task_images` 故障。“附图”一节始终说的是这条消息实际带了什么：附上几张就写几张，没带就写没带和原因，不收图就只列路径。经审核的续跑（第一次 `thread/resume` 被拒、审核批准后沿用原操作再发）重新准备这一节，照这次的实际情况写、照实带图；任务正文必须与批准时一字不差，否则不发。为此预检证明除整段输入的哈希外还记 `inputParts`：正文的哈希，和“附图”一节的哈希、种类（附上、只列路径、取图出错、没有图）与张数；没有 `inputParts` 的旧证明按整段即正文核对。续跑时只有“附图”一节变了，认领续跑的同一事务记一条 `run.continuationInput` 事件，写明批准时的输入哈希、实际发出的输入哈希、“附图”一节的哈希与种类，以及两边各是什么；续跑仍只发一次、只用一次批准。
- **接力记录。** Leader 用 `task_acceptance_relay` 安排验收：固定 Task 修订、当前 Delivery、阶段（候选 `candidate` 或正式 `formal`）、验收范围、入口与收件人。非人工方式同时固定一条发给收件 Session 的消息。改派以原安排和版本为前提（`supersedesRelayId` 只能取代没有被读、没有链接观察的接力）。
- **验收证据。** 人的阅读记入 `task_acceptance_human_read`；验收者本人的 Observation 经 `task_acceptance_observation_link` 关联到安排，并标明证据级别。原接收者仍为项目成员时可以确认已读。
- **逐条完成条件。** `observation.record` 可填 `conditionResults`，按固定交付所用 Task 修订提交从 1 起顺序编号的全部条目。每项写 `number` 和 `result`（`passed`、`failed` 或 `notChecked`），只有 `failed` 加一行 `reason`。显式列表按顶层条目编号，旧版整段算一条。系统从固定修订取每条原文，与判定共同保存为 Observation 的 `conditionReview`。整体结果仍由验收者填写。整体 `used`（不带 `verdict`、不是征求意见）必须带全部条目，缺列表拒绝 `CONDITION_RESULTS_REQUIRED`；不是用人类凭证记的 `used` 里有 `failed` 条目拒绝 `CONDITION_RESULT_CONTRADICTS`。`used` 可以带合并后才能核的 `notChecked` 条目，合并闸门照常据此合并；但 `task.close` 所依据的最新观察还有 `notChecked` 时，关闭拒绝 `TASK_CONDITIONS_UNCHECKED`，要对同一份交付再记一次全部通过的 `used`。固定了流转的 Task 看每个按普通使用通过的必需检查步的决定性观察，只要架构结论、别的什么都不要的条目除外（见下文“验收条件里写了架构结论”）。只有人用自己的人类凭证记的验收按其整体结论、不受这条限制：判断看记录时的凭证，保存在 `conditionReview.recordedBy`，不看自报的 `observerKind`，所以有决定权的智能体记“人使用”也照样受限，使用者在旧式表单里没改“使用者类型”也照样算本人。没有 `recordedBy` 的旧记录按 `observerKind` 判断。整体 `failed` 而逐条里没有一条 `failed`、却有 `notChecked` 时拒绝 `CONDITION_RESULT_CONTRADICTS`，除非带 `outsideConditions: true`（带 `verdict` 的审核观察和固定了流转的 Task 不受此限）。
- **要改的问题在条件之外。** `outsideConditions: true` 与 `conditionResults` 以及 `failed` 或 `notUsed` 一起用，表示作者要改的事不在验收条件里，写进 `reason`，存入 `conditionReview.outsideConditions`。有条目没核到时也照常建返工项。
- **只是没核到不算返工。** 声明消费者的最新结论是 `notUsed`，逐条里没有 `failed` 且至少一条 `notChecked`，又没有 `outsideConditions` 或 `verdict` 时，没有东西要作者改：不建返工项，任务修订不变，Task 仍是待验收，`nextAction` 写明安排缺的证据后由同一验收者对同一份交付重新登记。等待有期限：待验收的计时从交付登记起算，再记“没核到”不重置，满 8 小时提醒 Leader，满 16 小时升级再提醒（关注项，阈值可按项目调整，已登记的下次检查点优先）。关闭条件不变，最新结论变成 `used` 之前仍不能关闭。固定了流转的 Task 按流转的步骤算，检查步骤答 `notUsed` 仍是退回并返工。
- **释放接力。** `acceptance.release`（Task 类别与决定权，`POST …/tasks/:taskId/acceptance-relay/:relayId/release`，CLI `request acceptance.release`）把不再可能满足的接力置为 `released`，理由、操作者和原状态进不可改的 `task_acceptance_relay_release`。
- **两个读数。** “待验收”（`work board` 的 `counts.pendingAcceptance`、动态页的“待验收”站）是工作索引里 `awaiting_acceptance` 的 Task 数，与 Task 列表同源，不分页、不设上限，不看接力。“接力未回复”（`counts.acceptanceRelaysUnanswered`，动态页在“待验收”下另行显示）是状态为 `pending`/`linked`、Task 仍未关闭且还没有观察回链的接力数；`inFlight` 里的验收项也按它列（列表截断到 100 条，计数不截断）。

**不变量与失败保证。**

- 收件人须与 Task 声明的消费者和验收模式一致。选 Leader 方式时，收件 Session 必须是项目当前的 Leader Session；选业务 Session 方式时，它不能是 Leader Session，也不能是当前 Delivery 的作者 Run 所在的 Session；安排者须有 Task 类别与决定权，并且就是那条验收消息的发送者。
- 同一 Delivery、阶段和范围同时只有一条现行安排；旧安排保留为 `superseded` 或 `released`。
- **开始前再核。** 验收消息真正开始处理前，触发器再次核对 Task 未结束、当前修订和最新 Delivery 仍是安排时那一份；不符就拒绝开始，避免验收旧版本。安排无法开始时生成 `acceptance_blocked` 通知交给 Leader。
- **Task 关闭不会结束接力。** 没有任何一步在 Task 变 `done`/`cancelled` 时改接力状态，所以已关闭 Task 的接力一直停在 `linked`；历史接力行不改写。这就是“待验收”不按接力计数的原因。
- **关闭闸门。** 存在现行安排时，Task 关闭要求 Task 当前交付上、governing 阶段（有正式接力就看正式，否则看候选）的每一条有效接力都有已链接、接收者匹配的 `used` 观察。同一 Delivery 的候选与正式安排可以并存；存在现行正式安排时，关闭只按正式安排核对，候选的 `used` 不能代替它；候选安排保留为历史证据，不因没有关联观察而阻塞正式收口。
- **释放的规则。** 同一交付同一阶段必须还剩另一条有效接力，否则 `LAST_ARRANGEMENT`（阶段里最后一条没有 `used` 时仍拒绝关闭）；接收者已记 `used` 的不释放（`ARRANGEMENT_SATISFIED`，那是证据）；消息已在运行时的拒绝。被阻塞的接力（如 `MESSAGE_BINDING_CHANGED`）、接收者当时记了 `notUsed` 后又有新接力记了 `used` 的旧接力，都用释放移出；哪些旧接力过时由 Leader 判断并留理由。
- **合并判断。** 合并绑定的是头提交，不是 PR 号：头提交已在主干（`refs/remotes/origin/main` 或 `refs/heads/main`）上才算已合并，不论是合并提交、快进还是变基带来的；头提交在仓库里但不在主干上时，只有主干上一个以 `(#N)` 结尾的 squash 提交带着与头提交完全一致的改动（`git patch-id` 相同）才算已合并；头提交不在仓库里时读不到，不凭 PR 号判断。关闭者的“已合并”不被读取。读取不联网、不 fetch：刚合并但仓库还没同步时关闭会被拒，同步后再关。被拒时错误码写明缺什么：`MERGE_NOT_VERIFIED`（读到了、没合并）、`MERGE_FACT_UNREADABLE`（项目没登记仓库、仓库里没有头提交或没有主干等读不到的情况）、`MERGE_NOT_VERIFIABLE`（交付没写 PR 与头提交）。合并队列只合并、不关闭 Task；Leader 在读到合并事实后关闭；发布后才能验的正式条件另建正式核验 Task（DEC-050）。
- **前置标记的核对。** `satisfiedAt` 早于该交付的记录时间返回 `PRECONDITION_BEFORE_DELIVERY`（说明需要不早于哪个时间的发布），晚于当前时间超过 1 分钟返回 `PRECONDITION_IN_FUTURE`。这只能证明“不是更早的发布”，不能证明“该发布含这个交付”，后者仍是标记人在 `evidence` 里的陈述。作废不能静默覆盖：原标记、依据、作废人、时间和原因都保留，并在 `acceptanceConvention.preconditionVoided` 读回，交付回到 `waiting_precondition`。没有标记时作废返回 `NOT_MARKED`，已作废再作废返回 `ALREADY_VOIDED`。较早的标记没有 `satisfiedAt`，不回填。
- **界面申报。** 未申报 `affectsInterface` 的新建返回 `TASK_INTERFACE_DECLARATION_REQUIRED`；申报为真而缺一侧对照图返回 `TASK_VISUAL_EVIDENCE_REQUIRED` 并列明缺项。较早的修订没有申报记录。
- **逐条条件。** 漏项、重号或错序以 `CONDITION_RESULTS_MISMATCH` 拒绝。原来的授权、接力和关闭仍按整体结果核对；旧观察和未传逐条结果的客户端保留原整体结果。
- **证据的权限。** 新关联要求当前凭据持有该项目的 Task 写权限。本地凭据按当前配置再次核对同一访问令牌，并受本次请求已认证的权限约束；Hub 凭据按本次验签结果核对。权限撤去后，原接收者仍可读已有历史，也可用原操作回读已经登记的关联。
- **用途为空的旧记录。** 普通入口按交付、原要求和负责职责展示，保留授权使用观察；个人提醒只取明确用途或已登记的验收接力。
- **在途 Task 的直接验收。** 新建 Task 不再把需求 Session 写成消费者。消费者一时改不了的在途 Task，以及需求 Session 自己的 PR，由 Leader 另建“合并前验收”或“正式验证”Task 交验收 Session 完成，需求 Session 只照报告结论签字（DEC-046，试行）。

**代码位置。** `packages/contracts/src/index.ts`（`acceptanceTarget`、`completionBoundarySchema`）、`packages/contracts/src/acceptance-relay.ts`、`acceptance-convention.ts`、`acceptance-conditions.ts`、`task-opinion.ts`；迁移 062（验收安排）、070（关闭闸门）、095（`named_agent`）、109（释放）、116（`satisfiedAt`）、117（`task_proposal.completion_boundary`）、131（逐条条件）。

### 一件任务交几样

一次交付仍然只有一个主件（`artifactRef`、`artifactRevision`、`contentHash`）。任务要的不止一样时，另外几样放在交付的 `parts` 里。零件的种类和说法在 `packages/contracts/src/task-parts.ts`，规则在 `packages/core/src/task-parts.ts`，两列是迁移 216。**没写 `parts` 的任务和交付，和以前一模一样**：读回来没有这个字段，发给做的人的输入一个字节也不变。

| 零件（`kind`） | 怎么算交了 | 谁来验 | 怎么放出去 | 什么时候问使用者 |
| --- | --- | --- | --- | --- |
| PR（`pull_request`） | PR 网址，加 40 位完整提交 | 没参与的人照每一条点一遍 | 试过、检查过，就能合 | 碰钱、退不回去、放松检查 |
| 画稿（`prototype`） | 任务上已经关联了改前截图和画稿就算交了；没有的，交一份系统里的文档 | 使用者看一眼 | 开发照着做 | 新页面都问 |
| 文档（`document`） | 系统里的文档，指到哪一版 | 没参与的人照着做一遍 | 放进手册 | 改定过的规矩 |
| 链接（`link`） | 一个网址，加一个版本或日期 | 点得开，内容对 | 已经在外面 | 不用问 |

后两列是写给人和智能体看的，系统不照着动。要不要问使用者，看的是改动碰了什么，不看有没有写哪一样零件。

**任务上写要哪几样。** `task.create`、`task.update` 的 `parts` 是 `[{kind, name?, without?}]`，最多 8 样。`name` 不写就用这一种的中文名，不能重名；`without` 写“为什么不要这一样”，留在约定里读得到，交的时候不要它。它存在任务的约定里（`proposal.parts`），不进任务输入签名。`task.update` 不写就不动，写了就是全部，写空数组等于不要零件；方法页默认要的除外：那几样要同时换掉方法，或者写上 `without`。

```json
"parts": [{ "kind": "pull_request" }, { "kind": "document", "name": "装法说明" }]
```

**交付里带另外几样。** `delivery.record` 的 `parts`，和签名提交 `ordinary.submit` 的 `deliveryIntent.parts`，都是 `[{kind, name, artifactRef, artifactRevision, contentHash?}]`，1 到 8 样。`name` 照抄任务上的名字。文档和画稿必须写 `contentHash`。做的人想多交一样，直接带上，不用改任务。

- **PR 只能当主件，一件任务只能有一个。** 交付的 `parts` 里写了 PR，或者哪一样的网址其实是 PR（检查那一页、`.diff` 也算），都拒（`DELIVERY_PARTS_INVALID`）；主件写成 PR 里的某一页，也拒。不然没合的 PR 放在旁边，系统看不见，照样算交了。
- **哪一样是主件由服务认。** 任务要的几样，去掉不要的、任务上已经有的画稿、`parts` 里名字对得上的，剩下的里头和主件同一种的那样就是主件，别的就是缺。同一份东西（地址和版本都一样）算不了两样，写两次就拒。
- **说做成了（`passed`）的交付，缺一样就拒**（`DELIVERY_PARTS_MISSING`），写明缺哪几样、怎么补。说没做成（`failed`）的不查缺。系统只核有没有交、是不是这一种、文档指得到哪一版；写得好不好是试的人的事。
- **另外几样和主件核得一样多**：文档在不在、哈希对不对、Run 结束以后才写的不能放进补记、报告里有没有“下次同类工作先要知道的事”那一行。
- **被退回的又交一次**，要连另外几样一起比：只换了文档能交；都没换，或者只换了先后、名字、哪一样当主件，照旧是 `RESUBMIT_REJECTED_ARTIFACT`。链接没写 `contentHash` 的，地址和版本一样就算同一份，后来补上也一样；链接里的内容改了，`artifactRevision` 要跟着换。
- **签过字的原样存、原样比。** 地址只在签字以前规整一次。数据库在登记时再比一次签字的和登记的，不一样就不收。

**谁看得到。** 做的人的任务输入里有“要交的几样”。试的人在 `work acceptance mine` 的 `parts` 里看到每一样的地址和谁来验，接力消息的入口也列出来。流转自动派试的那条消息不变。

**改要哪几样。** 待办时随便改。开工以后能多要，不能少要：少一样要先退回待办（`REOPEN_REQUIRED`）。多要了一样，已经交的那次就不是当前交付了，要重交；现在没有通知告诉做的人，由改的人说一声。已经签字、还没记成交付时先等一等（`TASK_BUSY`）。每天重复的任务，第二天那一件照抄开头登记的那几样；后来改的，要带 `repeatScope: "this_and_future"`（连同 `expectedTimingVersion`）才管以后的，不带只改当天这一件。

**这几种任务不能写零件**，登记、改或派的时候就拒：

| 哪一种 | 拒绝码 | 为什么 |
| --- | --- | --- |
| 流转接走的 | `TASK_PARTS_UNSUPPORTED` | 流转只看提交号，只换文档再交会马上又被退回 |
| 派给个人的 | `TASK_PARTS_UNSUPPORTED` | 交接审过以后系统自己建一篇文档去交，没地方放别的 |
| 只做决定的 | `TASK_PARTS_UNSUPPORTED` | 没有交付 |
| 完成条件是 `merged`，又没要 PR 的 | `TASK_PARTS_INVALID` | 永远交不成 |

改界面的任务，画稿那一样不能写 `without`（`TASK_PARTS_INVALID`）。

**默认要哪几样，写在方法页里。** 方法 skill 头部的 `metadata.parts` 写零件的中文名，几个用顿号隔开，例如 `parts: PR`。有这一行的：

- 登记时没写 `parts`，照这一行带上；改界面的任务再带上画稿。流转接走的和只做决定的不带。
- 自己写了 `parts`，写的就是全部。默认的哪一样不要，也要写上并带 `without`，不然拒（`TASK_PARTS_INVALID`），提示里有能照抄的写法。
- 从方法页来的那一样，服务记 `fromMethod: true`，每一种最多记一样：原来记着的那一样还在就还是它，不然是这一种里头一个不是以前自己写的。方法页还没要的时候就自己写好的那一样，一直算自己写的，换掉方法也留着；换方法时连着重写 `parts` 的，照新登记算。命令里不收这个字段；自己写的、方法页没要的，没有这个记号。不改界面的任务，画稿不记。
- **只有换方法、改 `parts`、“是不是改界面”变了，才重算。** 别的改动原样照抄，老任务改个标题不会多出一样；改了方法页，已经登记的任务也不跟着变。换方法时，旧方法带来的去掉，自己写的留着。从改界面改成不改，自动带的画稿去掉。
- 写了不认得的名字，用这一页登记就拒（`TASK_METHOD_PARTS_UNKNOWN`），说明是哪个词。仓库里有一条测试核每一页都认得。

有画稿、方法又不是 `method-prototype-ui` 的界面任务（没写方法的也算），做的人的任务输入里多一段“改页面照的那一页”，试的人的方法说明里也有这一句，指到同一份 `method-prototype-ui` 的固定版本。知道试的人是哪个职责时，给的是能直接读的命令；不知道时，写明 skill 名、提交和哈希。

**还没有的。** 按另外几样反查任务。

### 真用过和验收条目

依据 [DEC-073](../decisions.md#用户已确定的方向)，业务含义见[完成分三层](../product/tasks-and-documents.md#完成分三层)。接口类型在 `packages/contracts/src/live-use.ts`，规则在 `packages/core/src/live-use.ts`、`live-use-commands.ts`，表结构是迁移 200。试行：条目和 `used` 都要写任务的人选用，不写的任务照上两节办；实例要发布含迁移 200 的版本才有。

**完成条件加一档 `used`。** 三档是包含关系。`used` 还不是默认，也不要求调用方为不选它写理由：理由字段等设为默认时和检查一起加。

| 档 | 要满足什么 |
| --- | --- |
| `delivered` | 现有的关闭条件：当前修订最新交付通过技术检查，独立验收和逐条条件按现有规则通过 |
| `merged` | `delivered`，加上交付写明的 PR 已在主干 |
| `used` | `delivered`；本轮交过 PR 的，最新交付须是本轮那一个 PR 且已在主干；再加当前交付上一条好的真用记录 |

**一轮一个 PR。** `merged` 的任务始终绑一个 PR。`used` 的任务“交了”以后被退回（记“不好”，或验收者又记没做到）结束这一轮：那个 PR 已经合并，修复可以开新 PR；同一轮里换 PR 在交付时拒绝（`TASK_PR_MISMATCH`）。限制：PR 已合并、“交了”还没记下时验收者记 `failed`，这一轮不算结束，仍不能换新 PR（`merged` 档原来就是如此）。`used` 的任务也可以只交不是 PR 的成果。

`used` 和 `merged` 一样，不能配验收前置 `release`（`ACCEPTANCE_PRECONDITION_CONFLICT`）：真用本来就在发布之后。`task.update` 可以改 `completionBoundary`，只限待处理并要任务决定权。`used` 的任务不能凭决定关闭，也不能用于“只需决定”的任务。

**“交了”由服务记下。** 合并事实只有协调器读仓库才知道，工作索引和队列的 SQL 读不到，所以要落一行 `task_handover`（任务、任务修订、交付、PR、头提交、主干提交、时间）。条件就是 `used` 档去掉真用记录那一条，再加现有的验收接力闸门。协调器的一个定时检查负责记；记真用时还没这一行，就当场查一次。不新增命令，不新增任务状态。定时检查先看验收，验收够了才读仓库。只对 `used` 档记。

**“交了”还算不算数只有一个判断。** 这一行的交付仍是当前修订的最新交付，且没有被退回。退回指：有一条 `bad` 记录；或按记录先后（`sequence`，不看时间）最新一条“说了话”的验收观察不是 `used`。说了话的观察是 `used`、`failed`，和要作者改的 `notUsed`；只是没核到的 `notUsed`、“要使用者定”的结论不算说话。工作索引、下游放行、队列、关闭规则和返工用同一个判断：`deliverySentBack`（`packages/core/src/live-use.ts`）和 SQL 函数 `task_delivery_sent_back`（迁移 200），有一条测试逐个情形对照。

**验收条目。** `task.create`、`task.update` 加可选字段：

| 字段 | 含义 |
| --- | --- |
| `acceptanceItems` | `[{how, expect}]`，1 到 20 条：怎么试、应该看到什么。两样可以先缺一样 |
| `notPass` | 什么不算过 |
| `taskSize` | `small`（小事）、`normal`（平常，默认）、`hard`（难的） |
| `needs` | 这份活需要的能力，从固定五项里选，和职责的 `needs` 合起来算；`task.update` 不写就不动，`null` 清空。派活前按它查，缺了不派，见[开工前试能力](session-runtime.md#开工前试能力) |

- `task.create` 写 `acceptance` 或 `acceptanceItems`，二选一（`ACCEPTANCE_ITEMS_CONFLICT`）。
- 服务把条目排成编号列表存进 `acceptance`：`1. 怎么试：…；应该看到：…`，缺的写“（没写）”，`什么不算过：…` 放在列表后。现有的逐条编号和 `conditionResults` 照旧。
- 服务同时在任务正文末尾生成一张“怎么试 / 应该看到”的表和“什么不算过”。前后标记用 Markdown 链接定义 `[//]: # (evoloop:acceptance)`：任务页关着 HTML，注释式标记会原样露出来。每次修订整段重写。服务改写和任务页去掉它用同一条规则（`@evoloop/contracts/acceptance-block`）：开始标记后紧跟“## 怎样算完成”、到结束标记之间没有第二个开始标记、不在代码块里，才算这一段；正文里手写的标记和示例原样保留。
- 有条目的任务，`task.update` 传回原样的 `acceptance` 照常通过；传别的文字拒绝（`ACCEPTANCE_ITEMS_OWNED`），要改就改条目，`acceptanceItems: null` 退回一段文字。
- **缺项拦在开工前，不拦登记。** `task.start`、派给本人或会话队伍、`task.assignment.set`、`runtime.run.reserve`、队列领取前都核一次：缺“怎么试”或“应该看到”返回 `ACCEPTANCE_ITEM_INCOMPLETE`，逐条说第几条缺哪样；`normal`、`hard` 缺 `notPass` 返回 `NOT_PASS_REQUIRED`。没用条目的旧任务不核。

**实际看到什么。** `observation.record` 的 `conditionResults[]` 加 `seen`。有条目的任务，`passed`、`failed` 都要写。去掉“通过 / 好 / OK / pass / 已验证 / 见上 / 没有任何问题 / 功能测试全部完成”这类套话和标点以后，只剩空的或一个字才不收（宁可放过，也不误拒短句），返回 `CONDITION_SEEN_REQUIRED`；真用记录的 `seen` 用同一个判断（同样不要求本人记的）。`notChecked` 和旧任务不要求。用本人身份（`identityKind: human`）记的观察不要求：网页的登记框还没有这一格，要求了本人就记不进去。

**真用约定和记录。** 两张单独的表，都只追加，不复用验收的使用观察。

- 约定 `{by, dueAt, where}`：建任务时写 `liveUsePlan`，之后用 `task.liveUse.plan` 改（任务决定权，带理由）。最新一版算数。经这两条命令约的，`by` 必须是项目里现有的身份（大小写要一致），`dueAt` 要在以后，否则返回 `LIVE_USE_NOT_ALLOWED`。每日复制的那一份由服务写入，沿用 `by`、`where`，`dueAt` 是它自己的执行时间加上来源任务执行前最后一次约定的时间减执行时间（这个间隔不是正数时加一天）。
- 记录：`task.liveUse.record` 写 `taskId`、`deliveryId`、`usedAt`、`where`、`seen`、`result`（`good`、`bad`）。谁用的取认证身份。
- 能记的：约定里的 `by`；使用者本人。使用者本人指项目配置的 `projectOwners`，配了就只认它；没配时认带任务决定权的人类凭据。智能体凭据不算使用者本人。读 `projectOwners` 出错时拒绝（`PROJECT_OWNER_UNREADABLE`），不退回按决定权认人。
- 只记当前修订最新的交付（`STALE_DELIVERY`）；任务改过、这份交付属于旧修订时，拒绝里说明要重新交付、重新验收；`usedAt` 不早于该交付、不晚于现在一分钟。定时检查还没跑到时，记录当场判定“交了”。
- 不能记的：给这项任务交过任何一次交付的身份（`LIVE_USE_BY_AUTHOR`）；`task.liveUse.plan` 约到这样的身份当场拒绝。
- **交了以后不能改任务。** “交了”此刻算数时，`task.update` 一律拒绝（`REOPEN_REQUIRED`）：任何更新都出新修订，会让“交了”悄悄作废。要改先 `task.reopen`，或等真用记完。记了 `bad`、“交了”撤掉以后可以改。
- `bad`：任务仍是 `in_progress`，阶段回到返工；同一事务里给作者的会话队伍追加返工项（`session_line_entry.rework_live_use_id`）。同一产物、任务没改又交一次，按现有的 `RESUBMIT_REJECTED_ARTIFACT` 拒绝。这次“交了”不再算数。

**等真用期间。** 任务是 `in_progress`，工作阶段 `awaiting_live_use`，显示“交了，等真用”，轮到的人是约定的 `by`。不按阶段停留时长催办。还没约定时（选了 `used` 可以先不写约定）轮到安排的人，下一步写“约谁、什么时候、在哪真用”。

| 哪里 | 改成 |
| --- | --- |
| 依赖、`waiting_task.open` | 前置任务有算数的“交了”即放行；交了的前置不再算“等前置” |
| 驻留队列 `releaseRule: accepted` | 有算数的“交了”即放行，记 `release_kind: handed_over` |
| 每日系列等上一份 | 上一份“交了”即算结束 |
| Session 队伍 | 本来就按 `run_end` 放行，不改 |

**到日子。** `GET /api/projects/:projectId/live-use`（`work live-use [--due]`）一次读出全部“交了、还没有好记录”的任务：约定、交了的时间、`due`（约定时间已到）、`forYou`（约定的人是调用者）；到日子早的在前，没约定的在后。`work inbox` 的 `liveUses` 只列自己到日子的。约定时间一到，约定的人有受管会话的，系统发一条消息（每份交付、每版约定一次）；使用者本人没有受管会话，看这份清单。过期照样列着，不自动算过，也不自动关闭。今天页还没有接这份清单。

**交了又被退回时的下游。** 按下游自己有没有开工分，和前置现在的状态无关。“已开工”指下游在这个前置第一次“交了”以后，有过一次预留成功的 Run。更早的 Run（比如加依赖之前跑的）不算。开过工的不再拦，不管前置后来返工、记 `failed` 还是改标题出了新修订；没开过工的（待办，或 `task.start` 了但没有这样的 Run）重新等前置“交了”。工作索引里依赖它的任务带 `dependencies[].liveUseFailed`，下一步写“前一件又没过”，开过工的另写“照做，由安排的人核对”。

**队列和恢复闸。** `handed_over` 放行认领和 `accepted` 一样清掉会话的恢复闸。闸还在处理别的事（不是开着，也不是正等这个认领）时，认领先留着，下一轮再放；“交了”和验收照记。

**“还放不了”不记账。** `queue.release` 此刻放不了（没验收通过、交了此刻不算数、闸在忙）时抛 `QUEUE_RELEASE_NOT_YET`，和 `PROVIDER_HELD` 一样不写操作日志，同一个操作号以后重新判断；水泵不当错误，下一轮再问。`accepted` 放行走同一规则（此前闸忙时记成 `STORAGE_REJECTED`，同号一直读回它）。

**前置交了又被退回。** 队列里下一项挂成 `handover_withdrawn`，给人看的原因是“前一件交了又被退回：它重新交了以后，这一项自动接着走”。决定能不能自动接着走的是这个码，不是这句话。这种挂起不用 Lead 解：水泵每轮再问，前置重新交了、闸开着就接着领；还不行时抛 `QUEUE_DEPENDENCY_NOT_YET`，不记账。`dependency` 挂起仍要解挂。任务工作索引的 `queueHold` 把两者都报成 `dependency`。

**领取碰上闸忙。** `queue.claim` 的别的条件都过了、只是会话的恢复闸不是开着时，抛 `QUEUE_CLAIM_NOT_YET`，不记账；条目仍是 `queued`，闸开了水泵接着领。版本、采纳、条目状态、挂起这些拒绝照记，即使闸同时在忙。`queue.continue` 碰上闸仍记 `SESSION_RECOVERY_REQUIRED`。此前版本把闸忙记成了拒绝：水泵读回它时换一个操作号再问一次，卡住的条目升级后自己接上。

**改任务不动没改的验收。** `task.update` 没带 `acceptanceItems`、`notPass` 时，存着的验收文字和正文原样保留，系统追加的行（每日复制的迟启规则）不丢。

**读回。** `GET /tasks/:id` 的 `completion` 加 `handedOver` 和 `liveUse: {plan, records}`；工作索引的任务行加 `liveUse: {by, dueAt, where}`。

**其他拒绝码。** `LIVE_USE_NOT_EXPECTED`（任务不是 `used` 档）、`LIVE_USE_NOT_HANDED_OVER`（还没交了）、`LIVE_USE_NOT_ALLOWED`、`LIVE_USE_MISSING`（关闭时没有好的记录）、`STALE_DELIVERY`（记在旧交付上）、`ACCEPTANCE_ITEMS_TOO_LONG`（排出来的 `acceptance` 超过 4000 字或正文超过上限）。

**协调器的检查。** 每 30 秒按项目看一批还没“交了”的 `used` 任务（`recordHandovers`）。合并事实读不到时保持不变，下一轮再看，原因写在任务详情的 `completion.reason`（条件都齐了、这一行还没记上时写“验收过了，正在登记“交了””）；重复检查不会记第二行，某一件出错不挡其他任务；它只记“交了”，不关闭任务。

**迁移 200 和旧数据。** 加三张表、`task_proposal` 四个可空列、`session_line_entry` 一个可空列；把四条 CHECK 换成更宽的（完成条件、变化种类、返工来源、队列放行种类）。不改旧行、不回填。旧任务没有条目，`acceptance` 原样读；完成条件为空或 `delivered`、`merged` 照原来关闭；两张真用表对它们是空的。迁移按号顺序执行，199 必须先于 200 合入。

### 规矩当文档存

一类活的手册页，平常从服务自己那份代码里读，改一句要合一个 PR、装一版。项目可以把其中一页存成一份普通文档：存一版、点一下头，下一次派的活就照新的做，不发版、不重启。

**哪份文档算规矩，写在私有配置 `workRules` 里**：页名 `name`、文档 `documentId`、给谁用 `members`（现在只收 `"all"`，不写也是它）、最低归谁点头 `asks`（`leader` 或 `user`，不写就是使用者）。一页、一份文档各只写一次；以后改内容不动配置。没配的页照旧读代码。`members` 写名字的整段不收：谁领到这一类活都读得到这一页，写了名字也挡不住别人读，要等“先给一支队伍试”做好再放开。

**读哪一版。** 读点过头的那一版（`adoptedRevisionId`）；文档、版本、内容的指纹三样对得上才给。

| 文档现在 | 读到的是 |
| --- | --- |
| 有点过头的一版 | 那一版；后来存的、没点头的不算 |
| 还没有人点过头，或者撤下了（归档） | 代码里那份，跟没配以前一样 |
| 文档不在、正文对不上指纹、不是手册页的写法 | 读不到，照实说；**不换成代码里那份** |
| `workRules` 这一段写错 | 不知道哪几页存成了文档：带方法的任务登记不了、派不出去，过程文档也都点不了头、归不了档，回 503 `CONFIGURATION_SECTION_CLOSED`；要带这一页的验收消息先不发，原因记在验收安排上。改好自己接着走。整份私有配置不收时一样，代码是 `CONFIGURATION_REFUSED` |

任务正文、讨论、网页格式的文档不能当规矩。`GET /api/projects/:projectId/task-methods` 里，这样的一页带 `document`（文档、版本、谁点的头、哪天），不带 `path`、`commit`；项目配了规矩时另有一列 `rules`，写每一份现在是 `in_force`、`not_agreed`、`taken_down` 还是 `unreadable`（带 `why`）。源码里的方法一时读不到（服务自己的目录不是源码检出时也是），`items` 是空的，另带 `itemsUnread: true`，`rules` 照给；规矩自己读不到仍返回 `FIXED_SOURCE_UNAVAILABLE`。

**谁能点头、谁能拿掉。** `document.adopt`、`document.publish`、`document.archive`、`document.restore`、`document.returnTo` 都走同一个 `assertRuleChange`。不是规矩的文档不受影响。错误码是 `RULE_NOT_AGREED`，说明写清差哪一样。

- 使用者（`projectOwners`）都能点，自己写的也能。别人里只有统筹能点；身份上单开的 `extraCommands` 在这里不算数。
- 统筹点头，下面几样都要成立，差一样就归使用者：配置里 `asks` 写了 `leader`；这一版不是统筹自己写的；这一版理由的第一行写着“改进任务：编号”，那件是改进任务、正在做；照 `whoAgrees` 算也归统筹。“改到谁”按配置里的 `members` 算，任务里写得窄不算数；现在 `members` 只有所有人，改到所有人的归使用者，所以**眼下每一版都要使用者点头**，统筹这几条到能只给一支队伍时才用得上。项目没开 `improvementTasks` 的，全归使用者。
- **拿掉一版，要和让它生效的人一样够格。** 退回、撤下、恢复，都看生效的那一版是谁点的头：统筹点的，统筹或使用者都行；不是统筹点的，只有使用者行。恢复按重新点一次头算，另记一条谁点的头。
- 统筹在使用者那一版前面盖了自己的一版，也不能借它绕过去：最远退到最后那一版不是统筹点头的，再往前归使用者；只要有过一版不是统筹点头的，撤下归使用者；不是统筹撤下的，恢复归使用者。把旧的原文手抄一遍再点头算退回，多几个空格、空行也算。改了字的是新的一版，照新的一版判。
- 不是手册页写法的一版，或者 `parts` 写了不认得的零件，点不了头（`RULE_TEXT_INVALID`），免得一点头大家都读不到、这一类任务都登记不了。

**退回** `document.returnTo`：`documentId`、`expectedVersion`、`revisionId`（以前点过头的一版）、`reason`。那一版的原文存成新的一版，同时生效，一个事务。中间那几版还在历史里；最新一版没点过头的，回话的 `notices` 写“另有一版没点头的，没有带上”。没点过头的版本退不过去（`NOT_AGREED_BEFORE`），原文和现在一样的不用退（`INVALID_STATE`），不是规矩的文档不能这样退（`NOT_A_RULE`）。**撤下**就是归档：没有上一版可退的时候用，理由记在这条操作的回话里。

**做的人和验的人读同一版。** 派活那一刻，把页名、从哪来、哪一版、指纹记进那一轮的运行记录，种类 `run.methodPages`，代码里的页也记。说明两行：第一行给人看；第二行固定写法，一页一段，用“分号加空格”隔开，写和读都在 `packages/contracts/src/work-rules.ts`：

```text
method-sample code 提交 指纹; method-other document 文档 版本 指纹
```

只认第二行，读不出就当不知道，不猜。同一轮重发照它取，所以中间换了规矩，正文还是一字不差；验收照交付的那一轮（`delivery.runId`）取。没有受管一轮的交付，读现在生效的那一版，存成文档的页另写一句“不知道做的人读的是哪一版”。

### 改进任务：开工前的一道门

一件改进任务只改队伍的一处做法、检查、工具、规矩、本事或人手，装上以后到约好的日子回来看有没有用（[DEC-074、DEC-083](../decisions.md)）。它就是一件 `used` 任务，靠 `method: method-improve-one-thing` 认出来，没有自己的表、列和命令。写法和怎么验见项目 skill `method-improve-one-thing`。

**默认关着。** 私有配置 `improvementTasks` 没列的项目，这个方法名就是一页普通手册，什么都不拦。列了的，登记照样不拦，开工前拦。这一段写错，或者它要用的 `leaderResultNotices` 写错，不当成关着：这一类任务派不出去，回 503 `CONFIGURATION_SECTION_CLOSED`，写明是哪一段、请实例管理员改；队伍里轮到的先等着，改好自己接着走，同一支队伍里排在它后面的也跟着等。这时不知道哪个项目开了，所以没开的项目里这一类任务也派不出去。别的方法的任务不读这一段。

**在哪拦。** 任务还是待处理时：`line.append`（`team.dispatch` 派给有会话的成员也走这里）、`task.assignment.set`、`team.dispatch` 派给没有会话的个人、`task.start`，都调同一个 `assertImprovementAgreed`。队伍轮到它时再查一遍。没有会话的个人其实接不了这一类任务：那条路带不了 `parts`，而这一类要交一份文档。已经开工的不查，所以打开开关不影响正在做的。按顺序查三样：

| 查什么 | 拒绝码 | 说明 |
| --- | --- | --- |
| 写齐了没有 | `IMPROVEMENT_INCOMPLETE` | 一次说全缺哪几处：正文的五个小标题、`liveUsePlan`（日子要在哪天装以后，按 `projectTimeZones` 的日历天算，没配按北京）、`completionBoundary: used`、`parts` 里有一份文档。交的是“装在哪、什么时候装的、到哪看得出来”，不是 PR |
| 该点头的人点了没有 | `IMPROVEMENT_NOT_AGREED` | 谁排进队伍、谁点开工，就是谁点头。归使用者点头的，使用者在“待我决定”里答过“可以改”，统筹也派得出去（见下一节）。只分派给会话不算：分派时查一遍，开工时还要再查开工的人 |
| 有没有别的还在试 | `IMPROVEMENT_ON_TRIAL` | 同一个群同时只试一处，见下面“占哪里”。开了工、当前这份“交了”还没有好的真用记录的，占着位置；排在队伍里等的也占，拿出队伍就让出来。记成不好的，取消或退回待办才让出来；先把改动换回原样再这样做，系统不核 |

**占哪里**也只在一处算（`placeOf`、`meets`），开工的门、催人、“轮到了”都用它。看“改到谁”：写的全是群，就占那几个群，几个群可以同时各试一处；别的都占全部，要等在试的都试完，它试的时候别的都等。占全部的有：写了所有人；带着统筹、复盘或别的岗位；名字不在团队文件里；没写清（打开以前就开了工的才会有）。是不是群，看团队文件里那个名字绑的会话在不在群名册上，群退役了、暂停了也算。每次现算，不存：试到一半那个名字从团队文件里拿掉了，它就变成占全部；群换会话，团队文件先改、名册还没跟上的那一会儿也是。

**要等几个群一起空出来的，不会一直被挤。** 一件写齐了（验收也写全了）、“哪天装”到了，只是被在试的挡着，那登记得比它晚、又跟它撞的先不放进来，也是 `IMPROVEMENT_ON_TRIAL`。归使用者点头的，还要使用者答过“可以改”；归统筹的，派出去才算点头，没派看不出来，所以不看。比它早登记的、已经排进队伍的照走。要先派后面的，把前面那件的“哪天装”往后挪，或者取消它。

**谁点头**只在一处算（`whoAgrees`）。改到的人里有统筹或复盘、写的是“所有人”、名字不在团队文件里；改的是规矩、本事、人手；碰到 [DEC-080](../decisions.md) 那六样里除花钱以外的，或者没写清（本来就在花的归统筹，先写清为什么；新买东西、新开开销、改付款的代码写“新开销或改付款”，归使用者，见 DEC-083）；统筹自己提的，或者没写全谁提的、原话在哪：都只有 `projectOwners` 写的使用者能派。别的，统筹或使用者能派。认不出的一律归使用者。统筹和复盘按团队文件里那个成员的岗位认：`templateKey` 是 `lead`、`cognition`，或者岗位收 Leader 通知。模板看这项职责最近一次被接受的那一版：待定的修订不算，从没被接受过的、正在退役或已经退役的认不出；收 Leader 通知的岗位不看这些。

- **服务认不出“谁提的”是真是假**，只看写没写。核的人要打开原话对一遍。
- **队伍里排着的，认排它的人，不认发命令的人。** 到点自动排进去的没有人点过头，轮到它时停住，告诉统筹。
- **程序代发的命令不算点头**，哪怕用的是统筹的身份：只认从命令入口来的（`execute` 的 `written`）。受管循环、服务代办开工都会被拒。
- **派了以后正文又改过，要重新派。** 只改“哪天装”那一行日期不算。开工以后正文本来就不能改，改日子也先 `task.reopen`。

### 改进任务：过了日子没动，系统来催

`improvementTasks` 里那一项写了 `senderActorId`，才有这一节的事；没写，只有开工前那道门，和判了不好以后“换回原样”的话。服务用这个身份发消息、发请求。它不能是统筹自己，也不能是使用者本人，不然等于没写。它要有 `task` 和 `session` 两类权限，进得了统筹和各个会话，但不用决定权。身份文件里没有它，或者权限不够，也等于没写，`/health` 的配置里会列出 `improvementTasks`。

**问使用者。** 归使用者点头的，正文一写齐，服务就替统筹发一条决定请求：选项是“可以改”“先不改”，卡片上先写毛病（“什么毛病”的头一句）和“改成”那一行，点开是为什么要问和正文，不带默认答案，也没有期限，没答就一直等着。答复送回统筹的会话；会话没开，就等它开了再送。开工前那道门只认同时满足这几样的“可以改”：请求是 `senderActorId` 发的，问的是这件任务、这份正文，答的人是 `projectOwners`，请求发出以后没被人改过（别人改得了使用者先看到的那段简述，改过的不算，重新问）。正文连同里面的验收，除“哪天装”那一行外一改，旧的撤回，重新问。

**判了不好又退回待办的，重新问，正文没改也问。** 以前那次“可以改”只算到判不好为止。请求里带上次的结果：哪天说装上了（交东西那天）、谁判的不好、真用记录里写的坏在哪、换回去没有；正文跟上次一字不差的（“哪天装”那行不算），写“跟上次一样”。那以后又试过、判了好的，就不提上次没试好。最后一样没有字段记，读的是最近一次退回待办的理由：有一行“换回去没有：……”就用那一行，没有就写“没单独写”，把理由原话放上，不替它下结论。判了不好以后又开过工、没下结论的，也写出来。还在手上、没退回的不受影响，去撤掉不用问。归统筹点头的也不问。

**催谁。** 每 5 分钟从库里重算一遍，走到该走的那一步：

| 停在哪 | 先叫谁 | 从什么时候算 |
| --- | --- | --- |
| 没装上 | 手上有它的人，排在队伍里的是排着它的会话；交了没核的，叫核的人；没派的、只分派了没开工的，直接叫统筹，因为只有统筹和使用者点得了开工 | “哪天装”第二天早上 9 点（按项目时区）；刚接手、刚交、刚退回的，至少先等一个间隔 |
| 到日子没结论 | `liveUsePlan` 约的人 | `dueAt` |
| 判了不好还没收掉 | 手上有它的人；退回过待办的不算，那是再试一次，重新开工以后照“没装上”催 | 记“不好”以后一个间隔 |

先叫的人没动，隔一个间隔告诉统筹；还没动，再隔一个，使用者的“待我决定”里多一条，标题说是哪一种：没装上、没装好、没人核对、没人看结果、没撤掉。选项跟着走：没装上的是“换个人装”“先不做了”“再等几天”；装上以后没人核、没人看的，是“换个人核”或者“换个人看”、“先撤掉”“再等几天”，不给“先不做了”，因为它还装在那里；核过说没装对的，也给“换个人装”“先撤掉”“再等几天”，退回重派、换人以后也一样，直到再说一次装上了；说装上过、没人说不对、现在又不算数的（退回待办、任务又改动过，或者后来又交了一次没装成的），标题是“没装好”，写明哪天说装上过、东西可能还装在那里，也给这三个，没派出去的也一样；没撤掉的只有“换个人撤”“再等几天”。说装上过、还没重交的，和上次判了不好、退回再试又没动的，告诉统筹的那条和答复带过去的问话全文里，都写一句“取消以前先看一眼装的地方，还在就先换回去”。再试的那种，没装上的卡第一行前面还写“上次没试好，这回”；那以后又判了好的，就不写。

**使用者看到的名字。** 先用席位名，跟客户端左边那一列一样；不在席位上的，用会话名，同一个岗位有几个会话就靠它分（左边那列这时只写岗位名）；没起名字的，用岗位名；记录上只有身份、团队里几个成员共用它的，分不出是哪一个，也用岗位名；都没有，写“动手的人”“核对的人”“约好的人”。团队文件里的短名和编号不给使用者看：照团队文件登记的席位，名字就是短名，跳过它，接着用会话名。统筹一律写“统筹”。正文里“改到谁”和“谁提的”那两行，整个写的就是一个短名，给使用者看时也换；写了几个、旁边还有别的话的，原样放，不去猜。“改到谁”里团队没有的名字，后面写明“（团队里没有）”，不然点头的人看不出写错了谁。任务里存的字不动，发给智能体的话照旧用短名。会话后来改了名，已经问出去的不跟着变，下一次问才是新名字。

**使用者那条的全文**，先是卡上那三行，再是该写的“取消以前先看一眼”，最后是任务正文，跟问“可以改”时用的是同一段。答完以后统筹收到的只有这一段，所以前面几句不能少；放不下就从正文尾巴截，写明没放完。

间隔是 `remindEveryMinutes`，默认一天，最短 5 分钟，和重算的间隔一样。写得再短，每人也只说一次，使用者那条也只问一次。

- **叫不到的当场走下一步。** 没有会话、会话没就绪、发进去被拒，都算叫不到；等叫得到了，再补上那一条。前后是同一个人的，只说一次。
- **不重发、不漏发。** 不记走到了哪步。消息和请求的编号由“哪一件、停在哪、哪一版和哪份交付、谁手上、第几步”算出来，库里有这个编号就是说过了。间隔从上一步真发出去算，所以服务停了几天，回来也只先走一步。
- **改了日子、换了人、排进队伍又拿出来、交了东西、被核的人退回，从第一步重来。** 前面挂在使用者那里的请求自己撤回；撤回过的不算说过，又停下来了会再问，撤回多少次都一样。
- **换了 `senderActorId`、把它拿掉、整个关掉，或者任务换了方法**，服务以前挂在使用者那里的请求下一轮撤回。用的是当初发起的那个身份，这也是服务用旧身份做的唯一一件事；收了几条、用谁收的，日志写一行。是不是服务自己发的，看操作记录：发起那一步的操作编号由请求的内容算得出来，算得出来的才收，同一个身份另外发的不动。旧身份不在身份文件里、没有 `task` 权限了，或者换过令牌，就收不了：`/health` 列出 `improvementTasks`，由统筹或使用者撤回。
- **不催的**：排在别的后面等着的；让别的先走的，让到那一件派出去（在试的那件是退回待办，或者从队伍里拿出来，才让出位置的，不算空出来：要先走的和让它的那时候一起算晚）；那一件空出来满三个间隔（该叫的都叫过了）还没派，就不再让，接着催；那一件取消了、改了正文或者日子，再过一个间隔才接着催；在等使用者点头、或者使用者答了“先不改”的。前一件试完，跟它撞、等着的里面最早登记的那件，告诉统筹一声轮到它了；占全部的试完，互不相撞的各说一声；说了这一件，照它派了就会挡住的，先不说。别的群试完，不叫它，催到哪一步也不变。已经试完的占过哪里，按让出那时候的团队文件认，那时候还没有团队文件的算占全部；所以哪个群后来换一次会话、或者退出团队，不会让别的群从头催；换过一次又换第二次，名册还没跟上的那一会儿会重来一次。
- **约好看结果的那一下**，用的是真用提醒原来的消息编号，只是换成改进任务自己的话，所以两边不会各叫一次。团队设置读不懂的时候，认不出哪些该由这边叫，真用提醒就照旧全发，日志写一行 `Live use reminders: …`，读得懂以前不再写。
- 判了不好，排回队伍的返工写的是“换回原样，不用再交付”，不是“改好再交”。
- 写错的日子、没写“哪天装”的，没有日子可算，不催。

### 改前改后的数

装了一处改进，想知道有没有用，就看同一件坏事改前改后各出了几次。用一条只读命令问：`evoloop numbers <数哪种> --project P --installed 装上的时间 --checked 有人核过真装上了的时间`，走 `GET /api/projects/:projectId/numbers/:measure`。它只读已经有的表，自己不存东西；两段在同一个快照里数。

**两段怎么分。** 后一段从 `checked` 到现在，最多数从 `checked` 起的头 90 天；前一段到 `installed` 为止，跟后一段一样长；两个时间中间的不算。

**数哪几种。** 分子一定是分母里的一部分，两段都按分母那件事发生的时间分。早先交的、后来才被打回，算在早先那段。

| 数哪种 | 出了几次（`hit`） | 一共几回（`of`） | 按什么时间分 | 旁边另写 |
| --- | --- | --- | --- | --- |
| `platform-rejections`（要 `--code`） | 几轮里退过这个码 | 群助手真跟平台打过交道的几轮；只有开着“群里的事”记录的群会话才有 | 那一轮开始 | 一共退了几次（一轮里同一个单子算一次）、读不出来的、没看过的 |
| `deliveries-sent-back` | 几份被打回；一份被几个人各判一次算一份，打回以后又有人记了用上也算 | 交了几份 | 交付 | 还没判的 |
| `work-stalled` | 几件在手上时停下来满 10 分钟；停过几次还是一件，另写共几回 | 派给会话几件，一轮没跑起来的也算 | 派出去 | 按原因各几件、还没解开的、没能开工的几件（`unstarted`）、人按停的几件、没挂在活上的几回、派给真人或外面的几件 |
| `bad-use` | 几次记了不好 | 真用记了几次 | 真用 | 交了还没人用的 |
| `group-first-reply` | 该回的几段里，群助手第一句超过 10 分钟的，加上没回的 | 该回几段：回了的都算；没回的，只有里面有一句像在问的才算 | 那一段对方的第一句 | 没回几段、一半在几分钟以内、来话时助手正忙的和闲着的各多少（`replies`）、其中几段是我方的人起的、几段说不准慢没慢、刚问的、没回也不像在问的、没带时间的几句、接手以前的几句、几个群一句发话都没记到、几个群没存下来话 |
| `pull-requests` | | | | 只答“库里没有，看账”：开到合、合到装上、改几回、红几版，库里没有存全，由开发自己在库外记的账数 |

- **打回**跟别处是同一条规矩（`sendsBack`）：还没核的、等使用者定的不算。`scripts/duty-ledger.mjs` 把没通过、没用上的都算，两边的数对不上是正常的。
- **派出去**：手上没有这件活，或者换了人，才算又派一次；排进会话的队伍、分派、确认接手、开 Run 都是同一次。只排着队、还没轮到的也算，时间是排进去的那一刻；没有分派、直接开 Run 的也算。后来拿出队伍的、取消的，照样留在分母里。交了就不在手上；被打回，又回到原来那个会话手上，还是那一次派的，自动排回队伍也一样。还没建起 Run 就被拒的，手上没人时算派出去一次。派给真人或外面的，停没停住这里看不见，不进分母，只写几件没算。
- **停住**：做它的会话停在原地满 10 分钟，前后两段用同一把尺。会话一直在干活、只是有消息排在后面等，不算。该看哪一段时间，照服务记下的停住记录（见[会话长时间卡住时](../development/runtime-operations.md#会话长时间卡住时)）：同一个会话的几条合在一起，去掉有轮次在跑的，剩下的空档再分成两种，恢复闸门关着的一截，和闸门开着、下一件却没开始的一截；满 10 分钟的各算一回。`sessionStallMinutes` 设得比 10 分钟长时，闸门关着、消息排着都要到那个数才有记录，短的这里数不到；会话空着、队里有东西等的不受它管。使用者自己开的会话不算，也不提。
- **没能开工**：这件活开工失败，10 分钟里也没开起来；只认 Run，改用普通消息做起来的看不出来。单独一个数，跟停住用同一个分母、同一把尺，写在 `unstarted` 里，不进 `hit`。同一件可能两边都有，不能相加。
- **一次停住只算到一件活上**：闸门关着的，算关上它的那一轮或那个 Run 的那件。闸门开着、下一件没开始的，算接下来的那件，依次看：订了没开跑的 Run，后来先开跑的那件，轮到的消息或队伍里那件；头一个等满 10 分钟的就是它，刚到就开跑的不算等过。后面排着的不跟着算，几条都在等也只算一件一回。看不出是哪件的，或者那件不在它手上的，写进“没挂在活上的几回”，不猜。
- **人按停的不算停住**：使用者或统筹叫停的那一轮，不进分子，另写几件；闸门打开以后，接下来那件要是没开始，照算。那一轮自己先出了错（额度用完、登录失效），照算；整个服务商因此停着、别的会话跟着开始不了的，原因也写它。看不出是谁停的，算停住，原因写“原因没读到”；别的智能体叫停的也算，原因单写。
- **看不见的**：一轮一直开着、不出结果，库里看着是在干活；停停走走、每段不满 10 分钟的；订了 Run 没开跑、后面又没有消息在等的；队伍里挂起的一项（`suspended`），恢复那一下偶尔会被记成一直在等；叫停一个结果不明的 Run，查清以后闸门自己打开、下一件又没开始的，下一件漏算，那一段多半算到那个 Run 的那件上；消息被限流放回队列、接着订的 Run 又没开跑的，算在那条消息头上。早派出去的活，出事的时间也长，前一段会比后一段略高。
- **分不开的**：一条消息自己送不出去（等授权、等发布），会话空着的时候算它停着；发版收尾时会话按规矩不开新活，这时等满 10 分钟的也算。

- **群里的一段**（`group-first-reply`）：从群助手上次说话以后对方的第一句起，到群助手下一次说话为止；对方隔了 60 分钟没说话，另起一段。对方最后一句过了 60 分钟才说的，多半是例行通知，算没回。谁说的都起一段，我方的人也一样，答案里单写其中几段是我方的人起的（`ours`）：那几句可能本来就不是叫它回的。群助手接手以前的来话不起段，只写有几句：它第一次读群会把旧话也读回来，那时候是谁回的，库里没有。接手的时间，取群登记的时间和它第一轮被看过的时间往前一小时，两个里晚的。
- **像在问**：带问号，或者有一行以“吗”“么”结尾，跟发送闸同一条规矩，或者 @ 了人，点的不是我方的人；网址里的问号和 @ 都不算。我方的人（私有配置 `groupHarness[].groups[].owners`）光带问号不算，那多半是在问对方。助手在群里叫什么，库里没有，所以我方的人 @ 对方也会算进来。
- **第一句几点说的**：经发送闸发的，用发出去的时间；发没发成没有回音的，当发了，用判定的时间。绕过发送闸直接发的，用库里存的发出时间（`bypass_sent_at`，迁移 225）。没存下准的时间，就按最早和最晚夹着算：没存时间的，是那一轮的开始和结束；发送结果比判定晚 3 分钟以上才写回来的，是判定和写回来。旁边另有一句是准的，也要看没准的那句是不是可能更早。最早也过了 10 分钟，是慢；最晚也没过，不慢；落在中间的、可能回过也可能没回的，都说不准，单写几段（`unsure`），不进慢的，“一半在几分钟以内”按最晚的算。没存下准时间的那句，要是在对方说话以前就发了，会当成回过。它要是盖住好几段，几段都算说不准，哪怕它只能回其中一段。
- **正忙**：对方说第一句的那一刻，这个群的会话有没有一轮在跑。
- **要先核的一样**（`group-first-reply`）：私有配置 `groupHarness[].wechat.sendCommand` 要认得出群助手自己用的发送脚本。认不出，绕过发送闸直接发的就全当没发，会数成“大半没回”。有该回的段、有看过的轮次，却一句发话都没记到的群，答案里写有几个：先核这条命令，再信前面的数。核过认得，就是真的没发出去：一句没说，或者被发送闸拦下、没发成。没写这一句，不等于命令都认得：有一句走了发送闸，就不写。
- **群里来话看不见的**：只有配了负责人的群才存来话，默认只留 14 天，前后要一样长，所以装上以后一周左右数最好，更早的不全。群助手没去读的来话也没有，一直没人叫醒它的那种慢，这里数不到。真人接管、暂停的那一段，交还以后助手把来话读回来，会算没回：库里没有接管的起止。没回的那段，写的是这个群现在的会话，中间换过会话的，不一定是当时那个。消息原文只用来看像不像在问，不进回答。

**数不出来的，不写 0。** `state` 分开写，`hit` 是空：

| `state` | 意思 |
| --- | --- |
| `notMet` | 还没碰上：这段里一回也没有，没法比。不是“坏事没再出” |
| `unjudged` | 没人看过：交了，一份也没人判，或者没人用 |
| `unread` | 读不到：轮次读不出来、没看过，那时候还没有这种记录，或者记录已经清掉了 |

后一段不满 7 天，数照给，写上“才几天”。前一段里有一部分时间还没开始记，也写出来。一条查询超过 5 秒就停，整个答“太慢，没数完”，不给一半。

**谁能问。** 使用者（`projectOwners`）、统筹，和私有配置 `numbers` 里点了名的人。这一段没列的项目，谁问都没有。别的人得到的回答，跟问一个不存在的地址一样。几个群共用的身份，点了名也不行：按群会话里签名的那个身份算，认不出是谁签名的群会话，当作可能是他；经 Hub 来的一律不行。这一段写错了，只告诉使用者和统筹，别人问还是 404，不是 503；`/health` 照别的段一样会写出 `numbers` 关着。点了名却用不了的（名字不在这个项目的身份里，或者因为几个群共用被挡），`/health` 写 `numbers` `partly`，日志写第几个、为什么，不写名字；谁给哪个群签名，跟[按词找](group-assistant-harness.md)的名单用同一次查，每半分钟一次。

**能看见多少。** 几次、几回，能问的人都看得到。是哪一件，一条一条再过原来的门：任务要能打开那件任务，轮次要能看那个会话；过不了的只写“有几件你看不了”。打回原因只给第一行，也只给能打开那件任务的人，所以总数不按原因分。群名、账号、单号、消息原文都不给。只列最近 50 件。

**代码位置。** `apps/coordinator/src/numbers/`、`packages/adapter-postgres/src/numbers.ts`、`apps/cli/src/numbers.ts`。

### 常做的活

`GET /api/projects/:projectId/kinds-of-work`：这个项目反复在做的几类活，谁做谁验，最近几次对不对，一般多久。项目读权限即可，只读，服务自己算，没有自己的表。合同在 `@evoloop/contracts/kinds-of-work`。

- **一类活就是手册的一页**，看任务现在这一版写的 `method`。交过东西的才算，取消的不算。写 `new` 或没写的只在 `unsorted` 里计数。手册有页、还没人做过的也列，`done` 是 0；页拿掉了、做过的照样列，`title` 用短名。`method-improve-one-thing` 不列，改进任务不是一类反复做的活。
- **一次对不对**（`recent`，最近八件，旧的在前）：被退回过、真用以后说不好、或者交的人自己写了没做成（`technicalResult: failed`），是 `back`；没有这些，有人用过说好，或者关掉了，是 `right`；其余是 `unjudged`，审核通过、等使用者定都不算判过。退过一次就是 `back`；有没有人说好只看最后交的那份，在最后一次退回以后说的；退回指验的人或用的人记下来的；只重开任务，写了理由也不算。一句话算退回还是算用过，和组的一天用同一个 `answerSays`。
- `tookMs` 从头一次开工到最后一次判好，中间等人验、返工、合并以后再验一遍的时间都在里面；约好日子的真用不算进去，除非没有别人试过（只有审核通过不算试过）。还没判好、不知道哪天开工的（没有记录，或者交的时候才补记）是 `null`。`usualMs` 是这八件里的中间那个。
- **熟不熟**（`standing`）：交过不到 5 件是 `exploring`。只看做的时候读的就是手册现在这一版的（比 `run.methodPages` 记的指纹，看头一次交的那一轮），最近 6 件判过的都一次做对，是 `steady`；其余是 `trying`。手册这一页拿掉了、现在读不到，没有可比的，是 `null`。不是受管的一轮交的，不知道读的是哪一版，不算进这 6 件。
- `pageChangedAt`：存成文档的页是点头的时间，代码里的页是最后改它的那次提交的时间，不是装上的时间；源码没有完整历史时是 `null`。
- `squads`：最近八件归哪几个组，用 `squadOfPlace`，按现在的团队文件和现在是谁在做算。不止一个就是几个组都做，空的是认不出。
- `people`：最近判过的那件是谁交的、谁判的；替人记交付的，写真交的人。只有审核通过就关掉的，写审核的人；没有人记过、直接关掉的，`checked` 是 `null`。`standing` 和 `people` 都只看每一类最近交的 30 件。别人自己开的会话，不给出 `sessionId`。
- 读不到代码里的手册时带 `pagesUnread: true`，存成文档的页照样有；读文档出错就整个报错。`workRules` 写错了回 503，团队文件读不懂回 `TEAM_UNREADABLE`，都不说成没有。一条查询最多 5 秒，超了整个失败。

### 待我决定与决定请求

**负责什么。** 把等当前身份决定的事项集中读出，并给“Leader 请你确认”这类请求一个结构化来源。

**对象与状态。** `decision_request`：被请求的身份、可选 `taskId`、至多 10 个选项、版本，以及可选的面向答复人的短稿 `readerBrief`。`readerBrief.question` 是 1–96 字的单行问题，`facts` 最多三条，每条 1–100 字且单行；较早的记录为 null。请求另记发起的会话 `sessionId` 和那一轮 `turnId`（原生轮次编号，页面据此打开对话的那一处）、可选的 `expiresAt` 与 `defaultAnswer`（成对出现，有选项时默认必须是选项之一；只有标了 `routine` 的能带，别的类别和没标的带了就拒绝为 `DEFAULT_ONLY_FOR_ROUTINE`）、可选的 `category`（`spend`/`outbound`/`irreversible`/`routine`，页面显示标记；`routine` 是普通事项，标了它又写了金额的在发起时拒绝为 `ROUTINE_MENTIONS_MONEY`）。状态为 `pending_recipient`/`open`/`answered`/`withdrawn`/`expired`；到期后为 `expired`，`expiryNote` 写“按默认：…”；不是 `routine` 的老请求（那时还收默认）写“没人答，不要做；还要办就重新问”，`defaultAnswer` 留着原来的不改。答复的 `reason` 可以不填，存空，读的地方显示“没有写理由”。

**命令与查询。**

- `GET /api/projects/:projectId/decisions-for-me` 读出：职责提案（`role_definition` 为 candidate）、阶段提案（`project_stage` 为 proposed）——这两类只对有 `management` 类别与决定权的身份列出——、Task 讨论里 `recipientActorId` 指名当前身份的 `question` 消息（当前身份的回复或“已采纳/已解决”回执前一直在），以及发给当前身份的未答复决定请求（带 `sessionId`、`turnId`、`expiresAt`、`defaultAnswer`、`category`；已过 `expiresAt` 的不再列入）。每项有类型、标题、说明、提出者、时间和决定位置所需的 ID。另有三组不计入件数：`recentlyAnswered`、`recentlyExpired`（最近 24 小时内答复或到期的请求，带答案和 `delivery`；`at` 是答复或到期的时刻，`askedAt` 是提出的时刻），以及 `sessionQuestions`（会话在一轮中间提的选择题，那一轮停着等；只给有权回复的身份，回答用 `session.input.reply`，`inputRequestId` 即其 `id`）。项目的使用者本人另有 `outsideTroubles`，也不计入件数：服务外面定时的活里要紧的、满一小时还没好的，见[服务外面定时的活](outside-schedules.md#要紧的一小时还没好告诉使用者)。
- `GET /api/projects/:projectId/decision-requests/:requestId` 读单条请求和它的 `delivery`：`state`（`pending`/`posted`/`blocked`/`skipped`）、`deliveredAt`（系统消息已进入会话的队列）、`readAt`（会话开始处理这条消息的那一轮开始了，取自该消息的处理记录）、`targetSessionId` 和 `reachedOrigin`（为 false 表示原会话已关闭，消息送给了接替它的会话或统筹）、`reason`。只有请求人、被请求人和有 Task 决定权的身份读得到。
- `GET /api/projects/:projectId/decision-requests/waiting-at` 沿用单条请求的读取权限，按保存的收发身份和截止时间提供已核待答件数、最长等待、覆盖范围和分页回执。复核命令见[按晨间截点复核还在等的决定](../development/agent-cli.md#按晨间截点复核还在等的决定)。
- **答复后送回发起的会话。** 一条请求答复或到期后，协调服务给发起它的会话投一条普通排队的系统消息（发送人是 Leader 通知配置里的 `senderActorId`；内容有请求编号、问题、答案、理由、答复人和时间；到期的写“没等到答复，按默认处理”，不是 `routine` 的写“没等到答复，不要做”）。消息编号和操作编号在第一次尝试前固定在 `decision_request_delivery`，重启后用同一个操作重试，所以只投一次。原会话已关闭时投给同职责里最新的就绪会话，没有就投给 Leader 通知配置里的 Leader 会话，并记 `reachedOrigin=false`；发起时没有会话的请求不投（`skipped`，原因 `NO_ORIGIN_SESSION`）。升级前已答复的请求不补投。答复命令成功后立刻叫醒投递，不等下一次轮询。
- 有本项目 Task 写权限即可发起请求。被点名者须持有本项目可答复的身份凭据（Task 权限，加上人类身份或显式决定权）。答复由被点名者本人提交，带当前版本，选项非空时须从中选择。
- **群里作答（代录）。** `POST /api/projects/:projectId/group-harness/decision-answers`（`groupId`，`cursor` 或 `outboundId` 二选一，可选 `requestRef`，要有 8 位以上十六进制）由该群群助手会话的身份或有 `management` 的项目成员提交，只指出一条群消息。服务从群记录读发言人、正文和发送时间。来信只认 `verified` 的（单纯的读群命令、整段输出一页 JSON；先被别的读群读到的，后来一次单纯读群会把它补成 verified，此后不再改；因此被拒的 `MESSAGE_NOT_VERIFIED` 可以再报同一条，`attempt` 加一），按 `groupHarness.groups[].owners[]` 里带 `actorId` 的发言人标识精确对上身份；发送闸记录按其 `actor_id`。候选是这个身份、在消息发送时间之前发起、仍开放未过期、且该身份当前持有其本机收件主体的请求（不像 `decision.request.create` 那样接受 Hub 证明，比它严）。整条消息必须恰好拆成认得的几块，什么都不先去掉：至多一个短号（开头或结尾）；没有选项时表里的一个词（同意的词可以连着两个，不同意的词只能一个）；有选项时选项字母或选项原文（有选项本身是单个字母时只认原文）；块之间只能有空白和 ， , 。 . ！ ! ～ ~，句末只能有空白和至多一个 。 . ！ ! ～ ~，开头不能有分隔；空白只认空格、制表、换行、回车和全角空格。比任何答复都长得多的消息（没有选项时超过 200 字，或超过最长选项加一个完整编号再留一点余量）不解析，直接拒绝。对不上的拒绝为 `NOT_AN_ANSWER`（有选项时为 `ANSWER_NOT_AN_OPTION`），把一句给群里的提示写在上报的 `question` 上，响应里放在 `send`，操作号为上报编号，至多发一次：有选项时提示回“短号加选项字母”，否则回“可以”或“不行”。看起来像问话的拒绝为 `QUESTION_NOT_ANSWER`，不带提示；这个人待答的请求都不能在群里答时拒绝为 `NOT_ANSWERABLE_IN_GROUP`，不带提示；同一个人、同一条请求一天至多一句提示。正文带短号就按短号；数字串只要是本项目任一请求的前缀就不当普通文字。不带短号时，只有一条候选、并且本群发送闸记录在消息之前发过它的短号，才是它；否则记 `clarify`，返回一句“是指哪一条”（每群每人同时只有一句，24 小时作废；新发起的请求不并进旧问句）。只回短号而等着的答案不止一种时拒绝（`PENDING_ANSWERS_DIFFER`）。没有发送时间的消息不点名就拒绝（`MESSAGE_TIME_UNKNOWN`）。只有标了 `routine` 的请求能在群里答；`spend`、`outbound`、`irreversible`、没标类别的请求和加群批准请求拒绝（`NOT_ANSWERABLE_IN_GROUP`，请本人在 evoLoop 答）。来信还要是这个群自己会话的读群读到的（`--id` 等于 `message_group.conversation_id`）；没 verified 的上报留在 `waiting`（`waitingFor: plain_read`），等一次单纯读群，满 24 小时才拒绝为 `MESSAGE_NOT_VERIFIED`；被拒后可再报，最多 5 次（`attempt`）。选项非空时答案须是选项字母或原文，选项为空时单个字母不算答复。关闭时 `answered_by` 为被问的身份，另写 `answer_relay`（群、消息、上报编号、代录人、时间），单条请求、`recentlyAnswered` 和送回会话的消息都带出它。消息还没存进群记录时上报为 `waiting`。harness 每轮、以及存下一轮来信后结算等待中的上报，每条单独结算，一条出错不挡别的；结算后给群助手发一条结果消息，消息号由上报编号定，只发一次。群助手再报同一条拿到结果时，欠着的通知作废（`RETURNED_TO_CALLER`）。24 小时仍没有就拒绝。`GET` 同一路径按群、状态、时间读上报记录，里头有群里的原话，所以跟群里发出去的话同一条管：这个群的群助手读自己群的，有 `management` 的项目成员都能读，不写群就是读所有的群，只给后一种。表 `decision_group_answer`、列 `decision_request.answer_relay`、`group_incoming_message.sent_at` 与 `verified`（迁移 215）。
- 持有 Task 权限的发起人可凭当前版本修改开放请求的短稿或撤回请求。服务核对原发起主体，本机凭据和 Hub 账号或服务登记即使同名也分别核验。本项目有 Task 决定权的人可代办，缺少发起主体的旧请求也由其处理。修改短稿只更新短稿、版本和更新时间。
- 新方法及试行方法在 Task 关闭时产生一次回看。收件资格暂不可核实时，关闭回执照常保存，回看以 `pending_recipient` 记录。另有 Task 决定权的人可依据原收件人的身份延续和当前项目资格，登记核验理由并恢复原回看；已固定主体时仍需匹配原主体。恢复沿用原请求和版本链，资格复核在项目写锁外完成。无需回看的关闭跳过远端资格查询。
- 每日卡片从当前身份的开放请求投影读取短稿，缺稿时提示发起人补充；链接定位到保留全文和答复入口的原请求。
- **用量告警按项目时区计日。** 预算的“今天”由服务按私有配置里的项目时区算（`UsageService`），读用量概览的窗口必须包含这一天；UTC 与项目时区最多差一个日历日，所以待我处理读“UTC 日前一天到后一天”（`usageWindow`），告警本身取服务回答的预算状态，不在页面里再按 UTC 日期自己算。

**不变量与失败保证。** 已答复或撤回的请求离开列表；答复保留在 `decision_request` 行里。关联任务的状态不决定该请求是否开放。

**发起会话怎么定。** `decision.request.create` 可以带 `sessionId`（须在调用者的 Session 范围内）和 `turnId`；不带时取调用者唯一的 `sessionIds` 项，再不然取以该身份为接收人、正在跑一轮的那个唯一会话，并取它正在跑的轮次。都得不到时 `sessionId` 为空。

**到期。** 协调服务每两秒检查一次，到期的开放请求置为 `expired`，结果投给会话：`routine` 的默认答案生效；别的（只剩以前带着默认提的）不按默认，结果是不要做，会话还要办就重新问。升级前已经按默认关掉、还没投出去的，投之前也改成不要做；已经投出去的留着当时的话。到期之后再提交答复会被拒（`DECISION_EXPIRED`）：使用者想改主意，就给那个会话发一条普通消息。

**代码位置。** `packages/contracts/src/decision-requests.ts`；`packages/adapter-postgres/src/decision-delivery.ts`；`apps/coordinator/src/decision-delivery/pump.ts`；迁移 102（`decision_request`）、126（`readerBrief`）、170（会话与轮次、到期、标记、投递）、215（群里作答）；群里作答的规则在 `packages/core/src/decision-requests/group-answer.ts`，存储在 `packages/adapter-postgres/src/decision-group-answers.ts`，入口在 `apps/coordinator/src/group-harness/decision-answers.ts`。

### 群名册（message group）

**负责什么。** 记下每个外部聊天群（或私聊）由哪个会话服务、谁是本群负责人、服务对象是谁，以及上报者看到的当天健康。渠道和服务对象是会话上的标记，不是职责：每个群一个会话，都在同一项“群助手”职责下（[消息路由](message-connectors.md)仍只按连接、会话、发送者把消息送到这个会话）。

**对象与状态。** `message_group`：来源（`provider`、`connectionId`、`conversationId`）、名字、群或私聊、服务对象（`agency`、`customer`、`internal`）、本群负责人、服务它的会话、唤醒方式（`doorbell` 门铃或 `connector`）、上报者身份、响应时限（分钟，默认 10）、连接说明、状态（`trial`、`active`、`human` 真人接管、`paused`、`retired`）、试运行到哪天、接管前的状态（`heldFrom`）、最近一次改动的说明和改动者、版本。健康是一张快照：当天客户消息数、回了多少、没回几条和最早一条没回的时间、最慢一次回复、最后一条客户消息与回复的时间、一句问题；只有计数，消息正文留在渠道里。“等你”（没回超过响应时限）和“停住了”（有问题，或上报者超过 15 分钟没报）由工作台从健康读出来，不存。

**命令与查询。**

- `message.group.register`（分工或负责人，`management` 决定）：一个来源、一个会话各只能登记一个未退役的群；会话必须存在。
- `message.group.update`（同上，带 `expectedVersion` 和必填的 `note`）：改状态（接管、暂停、交还、退役）或任何设置；什么都没改时拒绝。进接管或暂停时记下原状态 `trial` 或 `active`（两者互换时保持），回到这两个状态或退役时清空。
- `message.group.health.report`（`task`）：只有登记的上报者或真人能报；健康不推进版本，所以上报永远不会和人的改动冲突。
- `GET /api/projects/:projectId/message-groups` 读出未退役的群，按登记先后；项目成员可读。

**不变量与失败保证。** 退役的群不再占用来源和会话，可以重新登记。登记、改动都写进操作记录；健康上报覆盖上一张快照，不留历史。

**代码位置。** `packages/contracts/src/message-groups.ts`、`packages/core/src/message-groups/`、`packages/adapter-postgres/src/message-groups.ts`；迁移 140（`message_group`）、221（`held_from`）。

## 文档与来源

[![evoLoop 的 PostgreSQL 管 Task、过程 Document、固定依据、Role Session Run 记录和操作记录；文件存储、Git 仓库和运行时只被引用](../assets/arch-authority.png)](../assets/arch-authority.html)

[打开交互图](../assets/arch-authority.html) · [Archify 图源](../assets/arch-authority.architecture.json)

### DocumentStore：过程文档与修订

**负责什么。** DocumentStore 只管理可关联任务的过程文档及正文修订，包括需求、任务详述、技术讨论、方案和评审记录；文档完成或归档后仍保留固定历史。仓库 `docs/` 下的产品、架构、接口与开发规范不进入 DocumentStore，由 Git 独立维护，见[原件与来源](#原件与来源blobstoredocumentsource-与-evidencestore)。

**对象与状态。**

| 对象 | 字段与语义 |
| --- | --- |
| Document | 可空的用途 `kind`；状态 `draft`/`published`/`archived`；发布指针沿用 `adoptedRevisionId`，允许已发布版与新草稿共存；`version` 在发布、归档时也会增加。 |
| DocumentRevision | PostgreSQL 中不可变的正文修订，含作者、创建时间、内容校验、格式、创建时的权限范围与所读基线；格式可为 Markdown、HTML 等。 |
| `revisionNumber` | 每个修订保存时得到的文档内序号：从 1 起按保存顺序加 1，没有空号，写入后不变。它不是 Document `version`。 |

**命令与查询。**

- Document 目录列表返回 ID、标题、类型、状态、当前修订和内容格式等摘要；点行后按授权读取所选不可变 DocumentRevision 的完整载荷，不依赖 Task 描述字段或外链再取内容。详情层解析 Markdown，HTML 报告可保留原件并预览。
- 单修订读取（含文档详情里的 `current`、`adopted`，以及 `/original` 返回的 `revision`）都带 `revisionNumber`。
- `GET /api/projects/:projectId/documents/:id/revisions` 按序号倒序列出一份文档的全部修订，`limit` 默认 50、上限 100。每项只有元数据：单修订读取已公开的全部字段去掉 `body`（修订 ID、序号、作者、创建时间、理由、内容 hash、格式、媒体类型、原件名、载荷引用、入口、资源清单、上一修订、组织复盘元数据），另加两个布尔值 `current`（当前修订）、`published`（`adoptedRevisionId` 所指的修订）和合成的 `state`：当前修订为 `current`（同时已发布时 `published` 仍为 true），其次 `published`，其余 `historical`。正文仍从单修订的 `body`、`original` 读取并核验 hash。
- 修订列表同时带同一只读快照里的文档头 `document`（`title`、`kind`、`version`、`currentRevisionId`、`adoptedRevisionId`、`status`）和修订总数 `revisionCount`。`nextCursor` 不透明，只记本页最后一条的序号，并绑定项目和文档。

**不变量与失败保证。**

- task 类型的主正文由 Task 命令原子维护，通用文档修改不得旁路；正文与附件的固定修订、完整性和当前授权仍需核对。
- 新增修订须按预期基线提交，旧基线冲突须显式返回。
- 序号由数据库在插入时分配，调用方显式给出序号会被拒绝，与创建时间无关：同一毫秒保存的两次修订、或服务器时钟回拨后保存的修订，仍按实际保存先后编号。较早已有的修订沿 `previousRevisionId` 链补号；修订不成一条链（分叉、多个起点或断链）的旧文档改按创建时间、修订 ID 补号。按链编号的文档当前修订的序号就是总修订数，可直接显示“第 N 版 / 共 M 版”；按时间补号的旧文档在下一次修订之前不一定如此，“共 M 版”应取 `revisionCount`（最大序号）。
- 换文档、换项目或无法解码的游标都返回 `INVALID_CURSOR`（409），从第一页重读。序号只增不改，翻页期间新增的修订排在已读位置之前：后续页不重复、不漏项，已读到的序号不变。状态只对该页读到的文档头成立；载入多页时，用最新一页的 `document` 重算所有已载入项的状态，`document.version` 与首页不同时提示回到首页查看新修订。
- 归档不清除发布指针，所以归档文档的那一版仍是 `published: true`，是否还算“已发布”看文档头的 `status`。
- 修订列表的权限与单修订读取相同：要本项目读取权限，文档不在本项目时返回 404；受管 worker 只能按固定修订读取，修订列表由 worker 守卫拒绝（见 [Agent CLI](../development/agent-cli.md)）。本页和总数都走 `(project_id, document_id, revision_number)` 唯一索引，不读正文，扫描量也不随翻页深度增加。
- 不可变的是原始载荷、资源清单和形成修订时的事实；当前权限、可达性、完整性核验结果和采纳状态另记带时间的观察或决定，不回写旧正文。历史修订不能沿用过去权限绕过当前授权。补齐缺失资源或修复原件要创建新修订；原件未变而只是恢复访问，则追加核验记录。
- 固定修订的 hash 在读取时核验，缺失资源或无权读取时明确显示不完整/不可达，不用旧摘要伪装完整正文。
- **HTML 原件。** 保存为数据，不直接执行。默认阅读策略是静态预览：在隔离 sandbox 或独立来源中禁用脚本和同源权限；不得用 `dangerouslySetInnerHTML` 或等价方式把不可信正文注入应用 DOM。交互式预览只有在独立隔离渲染环境中另行通过安全检查后才启用，且不与 evoLoop 应用共享来源或权限。HTML、CSS、图片等本地资源必须由随修订保存并校验的 assets manifest 追溯；自包含 HTML 可单独保存，但依赖资源缺失时不能声称报告完整。外链按外部引用显示，不自动复制未知网站内容、用户私人目录或未授权资源。
- **文本提取。** 原始修订与文本提取结果分开：从 HTML 提取的纯文本只供检索索引，不替代原件，也不能执行报告 JS。提取记录输入源 hash、extractor 版本、状态及缺失资源与内容清单；源 hash 改变时旧提取失效，提取失败或不完整时如实返回缺项。

**代码位置。** `packages/contracts/src/index.ts`（`documentStatusSchema`）、`packages/contracts/src/process-documents.ts`；迁移 069（`revisionNumber`）。

### 关系与文档沉淀

**负责什么。** 记下对象之间有来源的关系，以及过程文档整理进 Git 正式文档后的回链。没有一张通用关系表，每种关系有自己的表和命令；关系怎样连、文档怎样沉淀的整体说明见[项目数据](project-data.md#3-关系与认知读取)，这里只写合同条款。

**对象与状态。**

| 关系 | 表 | 字段与语义 |
| --- | --- | --- |
| Task–Document 导航链接 | `task_document_link` | 多对多，只指向稳定 `documentId`，跟着最新版走；`(task_id, document_id)` 唯一，建立后不能删除，身份和建立者不可改。任务引用某需求不意味着其他关联任务自动采用它。 |
| 本轮固定依据 | `basis_set`、`basis_member` | 某个 TaskRevision 按哪几份过程 DocumentRevision 执行；封存后不能补写成员。 |
| 外部固定来源 | `task_external_ref_decision`、`_head`、`_snapshot` | 按槽记 Git、Wiki、Run 来源的 `adopt`、`retain`、`replace` 决定；每个 TaskRevision 快照当时用到的槽版本。 |
| 依据改版的复核 | `impact_review`、`basis_decision` | 上游出了新修订，引用旧修订的任务记一条待复核；决定是 `adopt` 或 `retain`，每条复核至多一个，不可变。 |
| issue / report 的来源任务 | `process_document` 的 `origin_*` 列 | 固定的 Task、TaskRevision 和可空的 Run，创建后不改。 |
| 过程文档与 Git 正式文档 | `git_source_ref`、`formal_source_decision` | 先登记目标的固定提交（仓库、路径、commit、内容 hash），再在来源 DocumentRevision 上记 `adopted`、`rejected` 或 `incorporated` 决定；登记和决定都不可变。 |

**命令与查询。** Git 来源用请求 `reference.git-register` 登记，回链决定用 `reference.formal-decide` 记录（[CLI 用法](../development/agent-cli.md#回链过程文档纳入了哪一页)）；外部固定来源的槽决定、依据的重选和复核决定分别走各自的 Task 命令。

**不变量与失败保证。**

- 导航链接只固定对象身份；任务开始或执行时，由 BasisSet 固定实际采用的 DocumentRevision。
- 关系只表达一项有来源的事实，不证明任务已实现、验收已通过或权限可继承。建立关系要核两端同项目、身份和权限。
- 依据改版先生成复核，不自动改写已采纳的需求或关闭任务；复核项从 `pending` 只能离开一次。
- 记 `incorporated` 时读一次固定原件，读不到拒绝 `BASIS_UNAVAILABLE`；只有文档当前已采纳的修订能记，否则拒绝 `BASIS_CHANGED`。回链说明内容被整理纳入，不证明来源里的所有主张都成立。
- 来源过程文档与 Git 目标的身份、正文和生命周期分别保留，Git 目标不成为 Document 行。原仓库写入由授权任务完成，DocumentSource 不因此获得写权限；本库记录不能与远端 PR、merge、build 组成单个事务。

**代码位置。** `packages/contracts/src/references.ts`（`formalSourceDecisionSchema`、`taskExternalReferenceSchema`）、`packages/core/src/references/`、`packages/adapter-postgres/src/references.ts`；依据与复核在 `packages/core/src/workflow.ts`、`packages/core/src/runtime/basis.ts`；迁移 001（`task_document_link`、`basis_set`、`basis_member`、`impact_review`、`basis_decision`）、005（`git_source_ref`）、008（`formal_source_decision`、`task_external_ref_*`）、017（`origin_*`）。

### 原件与来源：BlobStore、DocumentSource 与 EvidenceStore

**负责什么。** BlobStore 管仓库外的受控原件，DocumentSource 管 Git 正式文档的固定读取，这两个是代码里的端口。EvidenceStore 是证据登记与定位这一职责的逻辑名，代码里没有同名端口：证据随交付、使用观察等各自的记录保存，原件走 BlobStore 或留在成果位置。正文页里的引文和搜索索引都不是原件。

**对象与状态。**

| 端口或职责 | 对象与字段 |
| --- | --- |
| BlobStore | Blob 身份使用稳定 ID，附内容 hash、大小、媒体类型和资源 manifest；本机路径、bucket/key 与短期访问 URL 是适配层定位，不是业务身份。读取结果 `available` 或 `unavailable`（原因 `permission`、`unregistered`、`missing`、`hash_mismatch`、`too_large`）。 |
| DocumentSource | Git 来源读取端口。`GitSourceRef` 保存项目、稳定仓库身份、path、commit 和原始字节 hash；读取结果 `available` 或 `unavailable`（原因 `repository`、`commit`、`path`、`permission`、`hash_mismatch`），带观察时间。 |
| 证据（EvidenceStore，逻辑名） | 交付 `delivery` 记成果地址与修订、内容 hash、技术检查结果和证据；使用观察 `consumer_observation` 记观察者、结果和证据；界面类任务的对照图固定在 TaskRevision 的 `visualEvidence`。 |

**命令与查询。**

- BlobStore 的端口是 `prepare`、`verify`、`publish`、`read` 和 `inspectOrphans`。较大的 Markdown/HTML 报告和资源 bundle 都走它；原始小型 Markdown 或小型自包含 HTML 可内联存 PostgreSQL。blob 先 prepare、校验 hash 与完整 assets manifest，再由 PostgreSQL 事务登记不可变 DocumentRevision 及唯一 canonical `payloadRef`；只有 PostgreSQL 提交成功后修订才可读。
- DocumentSource 按仓库稳定身份、白名单路径及固定 commit 读取原始字节，返回独立 GitSourceRef、内容校验、权限与可达性。观察指定分支变化只产生新的候选来源引用，不自动采纳。

**不变量与失败保证。**

- PostgreSQL 只登记 blob 引用，事务不覆盖文件系统或对象存储。未准备完成的 blob 不可见；资源不全的修订最多标记 incomplete，不能标为完整可读。`body` 与 `payloadRef` 必须互斥且恰有一个；`payloadRef` 指向该修订唯一的不可变载荷，不是另一份可编辑正文。读写都再次核权限、有效性与 hash；撤回或权限收紧时停止新读取，保留历史状态及缺项记录。
- 端口的 prepare/verify/publish 表达完整性及业务可读状态，不要求底层提供多对象原子改名；实现必须验证未完成上传不可读、缺资源拒绝发布、PostgreSQL 登记失败后对账及旧修订回读。迁移存储实现保留原 ID、hash 与 DocumentRevision，只切换经核验的物理绑定。发布顺序、恢复边界和何时接入对象存储见[存储设计](storage.md)。
- Git 文档不创建 Document 行；Git 正文及 commit 仍由对应仓库维护，发布的 HTML 是只读派生视图，不另作独立来源。Git 路径移动保留旧 GitSourceRef 并登记新的 repo/path/commit/hash；无需也不得强制映射到 Document ID。GitSourceRef 的固定身份与版本，和当前可达、撤回、待复核的观察分开保存。Git 端口不代替原仓库的修改与审阅流程。
- 证据原件可以仍在原始归档或受控材料存储。取不到原件时返回“依据不可访问/已撤回”，不能从旧摘要补造证据。

**代码位置。** `packages/contracts/src/sources.ts`（`BlobStore`、`DocumentSource`、`GitSourceRef`）；`packages/adapter-local-blobs`、`packages/adapter-git-documents`；表 `document_blob_ref`、`git_source_ref`（迁移 005）。证据：`packages/contracts/src/delivery.ts`、`packages/core/src/delivery/`、`packages/core/src/task-visual-evidence.ts`；表 `delivery`、`consumer_observation`（见[存储设计](storage.md#run交付与验收证据)）。

### ContextQuery：为人和 Session 装配上下文

**负责什么。** 为人或 Session 装配有限的上下文：Task 的过程文档导航链接、BasisSet 固定的过程 DocumentRevision 与外部固定来源、当前变化与反例、真实使用结果及缺项。ContextQuery 是这一职责的逻辑名，代码里没有同名端口：派给 Session 的首包、Run 指令的分页读取和受管 worker 的守卫各自装配，人看到的上下文由工作台各页的读取接口组合。

**不变量与失败保证。**

- 返回每项的权限、读取时间、修订与校验，区分普通导航和历史依据；不得把未固定的 Document 最新版冒充执行基线，也不得补造无法读取的来源。
- 跨系统没有共同快照事务，精确引用的组合不等于全局同时一致。
- 上下文送达只证明传递，使用或采用由后续产物证据判断。

**代码位置。** 首包 `apps/coordinator/src/runtime/lightweight-input.ts`（`buildLightweightInput`，按 Run 固定的 TaskRevision 与 BasisSet 列材料目录，不内嵌原件）；固定修订的材料核验 `apps/coordinator/src/runtime/materials.ts`；Run 指令按 `inputHash` 分页读取 `apps/coordinator/src/runtime/input-read.ts`；受管 worker 只读固定修订的守卫 `apps/coordinator/src/workers/guard.ts`。

## 职责与 Session

### RoleRegistry：职责、分类与修订

**负责什么。** 记录逻辑责任的稳定 ID、目标、范围、主要输入、可写资产、交付、触发条件、与其他 Role 的交接、试行状态和修订。这描述职责约定，不是 Session 的运行状态。一个 Role 可有先后多个 Session，或依编制决定增加并行实例（DEC-038、DEC-059）；会话换窗、上下文压缩、模型替换都不自动变成新 Role。

**对象与状态。**

| 对象 | 字段与语义 |
| --- | --- |
| Role | 状态 `candidate`、`trial`、`active`、`retirement-pending`、`retired`、`rejected`、`deferred`。可选 `roleClass` 区分 `system`/`business`，旧的未分类 Role 仍可读取。 |
| Role 分类模板 | Lead、认知、分工、产品、架构、开发流程、功能开发是分类模板，不自动生成七个 Role；模板键须与分类一致。 |
| BusinessDomain | 稳定 ID、标题、修订、Role 映射、路由选择理由和授权证据。Task 的可选 `domainId` 与 `kind` 独立并固定于 TaskRevision。 |

**命令与查询。**

- 分类沿 Role 的不可变修订与 reviewer CAS 决定更新。持续的新责任走 `role.propose` 与试行审阅；业务 Role 走普通的 `role.propose` / `role.decide`。
- **空项目的第一个 Role** 用 `role.bootstrap`：项目已有 `project.create` 操作，但尚无任何 Role（连 candidate、retired 也算已有）时，具备 `management` 类别与决定权的身份可提交不含 `firstTaskId`、但保留其余 proposal 规则与四条备选的同一个 system `lead` 提案，并给出 `projectCreateOperationId` 与理由。服务端校验该操作确为同项目已应用的 `project.create`，原子创建版本 1 的 trial Lead、该修订及 `accept-trial` 决定；proposal 至少一条依据须引用 `project:<projectId>`。
- **修订既有职责**用 `role.revise`（`roleId`、`expectedVersion`、同 `role.propose` 的 `proposal`、可选 `reason`）：只给同一 Role 追加一条不可变修订（版本加一、新修订 ID，不新建 Role 行；旧修订、旧决定、Task owner 与 Session 都不动），要求 `management` 类别、决定权与版本 CAS，Role 须是 candidate、trial 或 active；proposal 与 `role.propose` 一样校验分类与模板、受限的试行期和仍未完成的首 Task。例外是项目引导出的第一个 Role（Lead）：它现行的 proposal 本来没有 `firstTaskId`，修订也可以不写，只校验分类、模板和试行期，而且必须仍是 `templateKey: lead`、`roleClass: system`，否则拒绝 `INVALID_BOOTSTRAP_ROLE`（不能借这条路把统筹改成业务职责）；别的 Role 的修订不写首 Task 时拒绝 `FIRST_TASK_REQUIRED`。新修订的状态是 candidate，须再经 `role.decide` 才回到 trial。
- **待定的修订不生效。** 修订被接受之前（candidate 或 deferred），已绑定的 Session 仍按此前接受的文本工作：职责说明通知、每个消息 Turn 的 Role 指针和受管 Run 首包都指向该 Session 生效的修订（`session_effective_role_description`），不指向 Role 的当前修订；从未被接受的 Role（首个提案待定）没有生效修订，消息指针、队列首包和非队列首包都写明尚无生效职责（只保留已固定的 skill 读取），不回退到候选。`role.decide` 对修订作 `defer` 时修订仍待定；作 `reject` 时，曾被接受过的 Role（已记试行开始时间）回到最近一条 trial/active 修订的状态、文本、回看日与合并目标（追加一条新修订，拒绝决定记在其上），不关闭 Role，也不发新的职责说明；从未接受过的首个提案被拒仍关闭为 rejected。派活和日程也按它：修订待定时，看最近一条 trial/active 修订，有就照常新建 Task、新建日程、设定时、指给它的 Session，日程与每日复制到点照常建 Task，照常自动排进会话的队伍，没人开工的旧份照常收掉，配给它的业务身份照常在 Task 频道里说话，它的 Session 照常从队列领活、收外部连接器的消息、按授权看网页（自动编排派出的除外），开工前检查也过（还没绑上的 Session 要等修订定下来才能绑，检查照旧挡住），也照常能被点名派活；结果通知按最近一条 trial/active 修订的模板认 Lead，待定的修订既不会把 Lead 认丢，也不会多认出一个；从未被接受的、retirement-pending、retired 和 rejected 的 Role 都不行（`takesNewWork`；只有一处例外：首个提案还是 candidate 时，仍可把 Task 指给它的 Session）。日程的直派是批给一条修订的，提了新修订就退回 Leader，不受这条影响。
- **职责现状**：`GET /api/projects/:projectId/roles/:roleId/standing?days=1..90`（默认 7）返回生效文本（被接受、经回看保留或由绑定固定的最新 trial/active 修订，及其之前最近一次接受或保留的决定人、理由和时间）、待定修订（提出人、理由、暂缓决定）、每个绑定 Session 的生效版本、送达版本、是否与生效文本相同、最近一次工作（只算真正开始的工作：消息须已绑定原生 Turn，且未被原生历史证实从未启动——这类结算保留原 Turn 编号但不算工作，开始后失败的仍算；Run 须已开始。消息按其记录的 Role 指针取确切版本；Run 按派发时对该 Session 已生效的版本推算）以及窗口内的工作证据：首项任务、Role 拥有的任务按状态计数、Role 的 Session 的 Run 按状态计数、这些 Run 的交付数、涉及任务数、多次交付的任务数和被使用的交付数。只能访问部分 Session 的身份只看到这些 Session 及其工作。实现 `apps/coordinator/src/session-preparation/role-standing.ts`。
  `sessions` 是可见的当前承担会话，`closedSessions` 保留可见的已关闭会话送达记录。关闭会话不删除窗口内的工作证据。`sessionScope` 为 `project` 或 `restricted`。受限视角只返回获准会话，不披露其他会话的数量。
- 只读领域路由仅对接得了新工作的 Role 给出承载状态，判断同上（修订待定不影响）。
- **全队配了哪些 Skill**：`GET /api/projects/:projectId/role-skills`，项目读者可读，一次给出每个没退役的 Role 点名配的 Skill（运行设定写的，没写的算默认那一个 `evoloop-workflow`；和运行时选择里 `add` 的，跑 Codex 的职责不算只在 `.claude/skills` 里的）：名字、来源、说明、内容哈希，以及点了名却找不到的 `missing`。只看文件，不问引擎，不给目录。`add` 里没写来源又找不到的可能是引擎自带的，不算找不到。`mentioned` 把设定里提到过的每个 Skill 都列出来，`state` 分四样：`there` 配了，在；`missing` 配了，找不到；`unsure` 配了，说不准有没有（可能随引擎来，或者还没有会话，不知道工作目录在哪）；`off` 写了不用。不在里面的就是没提过；旧版服务没有这一格。`commit` 是业务 Skill 现在这一版，配上哈希就能用 `GET …/roles/:roleId/skills/:name` 读全文；说不准时为空。
- **职责的运行设定**用 `role.settings.configure`（`roleId`、`expectedVersion`、`spec`、`reason`），由 `role.yml` 顶层的 `skills`、`can`、`runtime`、`needs` 写出，管理决定权，和 `team.configure`、`flow.configure` 一样经 `manifestCommandSchema` 核对、不进共享 `commandSchema`。它和职责文字分开：改设定不追加职责修订，也不用重新决定。每个 Role 一条追加历史（迁移 180，`role_settings_revision`，视图 `role_settings_current`），`spec: null` 清空，私有文件重新生效。读回 `GET /api/projects/:projectId/role-settings`。
  - `skills`：业务 skill 名，对应源码检出里的 `.agents/skills/<名>/SKILL.md`，代替私有 `runtime.roleSkills` 的这一条。
  - `can`：这个职责的成员可以被授予的工程动作类别（`worktree.write`、`git.commit`、`git.push`、`pr.create`、`pr.review`、`pr.merge`、`deployment`）。只收窄不放宽：私有 `residentQueue.actionGrants` 里给某成员的授权，类别不在他所有职责的 `can` 里就不用；具体授权（身份、仓库、工作树）仍只在私有文件。
  - `runtime.provider`：第一次给这个职责开 Session 时绑定的运行时；已绑定别的运行时，开 Session 被拒（`ROLE_RUNTIME_MISMATCH`）。`runtime.models`：这个职责的 Session 可用的模型，代替私有 `runtime.grants` 里本职责授权的模型列表。
  - `needs`：这个职责的活需要的能力，见[开工前试能力](session-runtime.md#开工前试能力)。
  - 身份、令牌、工作目录、仓库不进 YAML：开身份仍是单独一步，仍要人点头。协调器和团队清单一起每 5 秒重读，日志写明哪些职责的设定来自 `role.yml`。
  - **这个版本读不懂的设定**，多半是更新的版本写的：`skills` 和模型用私有文件里的；写了 `can` 的，当成一条都没列，这个职责带来的动作授权先不算；没写 `can` 的，动作授权不变。不拿前一版顶上，日志写明是哪个项目、哪个职责、第几版、哪一段。这时整个项目的设定都读不回来，改这项职责的设定、给它开 Session 也会出错，装回读得懂它的版本才恢复。

**不变量与失败保证。**

- 项目只要已有 Role，`role.bootstrap` 就返回 `ROLE_BOOTSTRAP_NOT_EMPTY`；`role.propose` 仍必须引用仍未完成的首 Task，不能用引导路径跳过正常证据。操作日志、Role 的 `proposedBy`、不可变修订与决定记录同一执行者。
- `role.revise` 之后、`role.decide` 之前，曾被接受过的 Role 照常能被指为新建 Task 的 owner（见上文“待定的修订不生效”）；首个提案还待定的不能。相同操作 ID 且正文相同的重放返回原结果，正文不同则拒绝。
- 不能凭显示名、领域或模板取得执行权。
- 每个新 Session 引用当前职责说明或临时任务约定，补充实例目标、输入修订、首项任务、操作范围和交接、退出条件。新 Role 另附缺口证据、替代办法、独立责任与工作流程、试行基线和回看条件；换窗口仅更新实例关联。撤回 Role 时交接未完任务与知识、停止相应触发并核对在途实例，不能仅更改登记状态。流程见[动态多 Session](../product/definition.md#两个维度四个组成部分)。

**代码位置。** `packages/contracts/src/roles.ts`（`RoleState`）；迁移 006。

### 团队通信和点名交接

1. **中枢。** Leader、项目所有者、需求身份可双向联系项目会话。项目内有效的调度、每日任务、定时直派和结果通知身份可向项目会话发起通信。服务按项目身份文件的 `senderClass`、私有配置的 `projectOwners` 及启用的调度、通知登记识别身份。所有者登记须匹配本项目的人类身份。
2. **任务内。** 两个业务会话可随普通消息提交共同参与的开放任务 ID 和固定修订。服务读当前分派的派单人和接收身份、在途队伍项的派单人和固定接收人、声明或有效安排的验收人，以及当前个人交接的交接双方。发送和派发均核对，任务完成或取消后该通道关闭。消息详情保留 `context.taskId` 和 `context.taskRevisionId`。
3. **其余走任务。** 跨任务协作请建任务，由 Leader 排序、派单及安排验收；组长只对本组的任务派单、收回（见“组写进 `team.yml` 的 `squads`”）。拒绝信息提示补充哪项任务依据或交 Leader 安排。具名的 `sessionMessages.grants` 继续补充普通消息通路并保留次数限制。Hub 身份必须匹配该目标的显式 Hub 授权。

常驻队列领取生效期间，任务讨论固定的收件身份、经办会话和派单方属于该任务。直接预留的 Run 在进行期间按目标会话的业务签署身份认定经办人。同职责的其他会话和预留操作人不能据此取得经办资格。显式会话职责优先于通知收件登记；两者冲突时按显式职责判定，规则三拒绝时说明冲突。

即时输入和验收转交从准入到发送前复查都使用同一任务及固定修订。即时输入转为普通排队消息时，回执与消息保留原依据，领取时复核当前参与关系。

团队成员名用于点名交接。成员名和 Session 在成员表里各唯一；一个身份可以出现在几个成员上，条件是它们职责相同、各绑一个自己的 Session，这就是一个身份的几个席位（例如两个验收 Session 都签同一个验收身份）。`to` 写某一席的成员名，就只通到那一席的 Session。`routes`、`roleRoutes` 已废弃，历史表保留。三条规则适用于普通消息、即时输入和派单入口。项目权限、会话范围、即时输入启动或插入授权及运行授权仍分别核对。决定请求的发起、简报和撤回按各自命令权限处理。[YAML 和派单命令](../development/agent-cli.md#用-yaml-定义职责并点名派单)

**通道和通知写进 `team.yml`。** 团队清单可以再写两项，写了就由它决定这个项目的通路，私有 integrations 里同一项目的对应条目不再生效；没写的项目照旧用私有文件。

- `channels`：谁能直接给谁发消息。`{between: [成员名…], within: task}` 表示这些成员只在共同参与的开放 Task 里互相发（规则二仍要求两边都是参与者，`channels` 再收窄到写出的组合）；`within: project` 表示随时可发（每个方向一条显式授权）。`{from: [成员名或身份…], to: 成员名, steer: true}` 表示这些发送者随时可给该成员的 Session 发消息，`steer` 再允许插入正在跑的 Turn，`start` 允许直接开 Turn。它代替 `sessionMessages.grants` 和 `directInputs.grants`。写了 `channels` 的项目，Flow 检查发送者自动能给每个成员的 Session 发检查项。
- `notices`：`{to: 成员名, sender: 身份, level: all|immediate}`。结果通知包发给这个成员的 Session，由 `sender` 发出。`immediate` 只送立即级通知，汇总级留给每日汇总。它代替 `leaderResultNotices.targets`。
- 写了其中任一项，职责到身份的映射（常驻队列的 `residentQueue.roleActors`）也由成员表给出，但只替换团队能定的职责：只有一个成员身份的职责，或几个成员共用、其中一位标了 `primary: true` 的职责。几个身份共用又没标 `primary` 的职责，保留私有文件里的那一条。启动日志逐个职责写明来自 `team.yml` 还是私有文件。
- `enabled`、轮询间隔、通知包开关这些实例级开关仍在私有文件。协调器每 5 秒重读各项目最新的团队版本；启动和每次来源变化时，日志逐个项目写明消息、通知和职责身份来自 `team.yml` 还是私有文件。成员的 Session 关闭后，指向它的授权随之失效。

**组写进 `team.yml` 的 `squads`。** 一段写清谁和谁是一组、谁带。没写这一段的项目，什么都不变。

```yaml
  squads:
    - name: dev
      title: 开发组
      lead: architecture                 # 可以不写
      members: [impl, impl-hard]         # 组长不用再写一遍
      decides: [assign, rework, close]   # 不写就是这三样
      up: { stuck: 1h, again: daily, done: daily }   # 不写就是这样
```

- **没有组长的组只是归在一起看。** 不带来任何通路，通知照旧，也不要求写 `channels`、`notices`；不能写 `decides`、`up`。
- **本组任务上的事先到组长**，只有组长定不了的、没人管的才到统筹（`notices.to`）。每种通知先到谁只有一张表（`packages/core/src/squads.ts` 的 `noticeClass`），新加一种通知不归类就编译不过：
  - 派活、交活（`task_todo`、`delivery`、`observation`、`close_ready`）：组长 4 小时没管，告诉统筹。
  - 卡住（`run_without_submission`、`run_submission_blocked`、`task_blocker`、`task_question`、`line_confirmation_returned`、`task_attention`、`check_not_started`、`check_not_recorded`）：超过 `up.stuck` 没管，告诉统筹。
  - 又没过（`observation_failed`、`condition_failed_repeatedly`、`rework_not_converging`）：写了时长就按时长，`daily` 是 4 小时没管才说。
  - 真用过（`observation_used`）：`daily` 不催，`now` 马上也告诉统筹。
  - 其余的组长修不了，或要使用者定，直接到统筹。组长自己手里的活、说不上归哪个组的任务，也直接到统筹。
- **告诉统筹是另写一条 `squad_raised`**，不拿走组长那一条；写明哪个组、什么事、过了多久、组长写过什么。同一条通知只写一次。`source_ref` 是 `squad:组名:原因`，原因是 `unhandled`（没人管）、`raised`（组长交上来）、`unreachable`（组长收不到）、`used`（真用过，`done: now`）。
- **算“管了”的只有两样**：组长对那一条写了处理、延后或交上去；组长自己派、收回过这件任务，或让它换了状态。别人动了不算。延后的从到点那一刻重新算。任务已经结束、通知已经过时的不报；“没人管”“收不到”已经写了、还没送到统筹，这时有人管了或任务结束了，就撤回；组长交上来的不撤回，已经撤回的也重新送，都带上组长的话。
- **会话停着、又不是哪件任务的事**（队伍里的事不开始、消息一直在排队）：先告诉这个会话所在组的组长；送到组长以后过了 `up.stuck` 还没好，统筹也收到一份，写明组长先收到了，还是组长还没看到；给组长那份没发成，统筹马上收到。恢复门关着、原生连接不可用、处理结果不明、Codex 执行连接断了，组长动不了，直接到统筹；这几样每一轮按当时看，先告诉了组长、后来门才关的，统筹那时马上收到。Codex 重启以后一直没动过的会话，要是开单时消息已经排过了时限，照旧直接到统筹。组长自己的会话停着、组长收不到（没就绪、没授权、恢复门关着、Codex 没连上）、没开通知包，也直接到统筹。有受管需求会话的项目照旧只到需求会话。
- **组长收不到**（Session 没了或没就绪、没授权、恢复门没开）满 10 分钟，压着没送到的卡住类告诉统筹；组长好了，压着的照样送到组长。
- **只管这个组有组长以后发生的事**，以前的照旧归统筹。组撤掉以后，没送到的回到统筹，组长手里还没管的到时候照样报。
- **一天一份**：`GET /api/projects/:projectId/squads/day?day=2026-12-26`（`evoloop work squads --day`），项目读权限即可，只读，服务自己算，不叫醒谁。一天按项目自己的时区，没写就是 UTC。每个组给出：
  - `done`：当天关掉的，和当天有人用过、当天后来没说不行、当天没关的；审核通过不算用过。`failed`：当天被退回的，各几次，试的人、审的人和真用以后说不好的都算；只是没核到的、等使用者定的不算。
  - `stuck`：读的这一刻还停着的，一件一行，停得最久的在前，写明从何时起、最后一条是什么、在谁手里、统筹知不知道。处理过、重新派过、收回过、换了状态、又交了、或正有人在做的，不算停着；通知说的那一项自己过去了也不算：关注项解决了，指名去试的那个人开始试了（说没记结论的，记了），要使用者定的，同一个版本有了别的审核结论，受阻的那次交接接上了。别人试过不算。通知没送出去也照样列着。
  - `raised`：当天报给统筹、统筹真收到的那几条（消息还排在统筹那里不算），为什么，组长写的话。写了又撤回的、还没送到的不列。
  - `notices`：当天的通知，停在组长那里的（`kept`）、到了统筹的（`coordinator`）、还没送出去的（`waiting`）。`askedOwner`：当天为本组任务问了使用者几次；没配使用者是谁，写 `null`。
  - 组和任务的归属按现在的团队文件和现在是谁在做算，不还原当天的样子；只有 `raised` 和发给过组长的通知，算在当时那个组，那个组没了才按现在的算；直接到统筹的、还没送出去的，也按现在的算。团队文件读不懂就拒绝（`TEAM_UNREADABLE`），不说成没有组。
- **要开着通知包**（`leaderResultNotices.packets`）。没开的时候通知照旧都到统筹，`project plan` 和 `team apply` 的回执都会说。
- **组长能定的，只对本组的任务**：`assign` 是 `task.start`、`task.assignment.set`（只能派给本组绑了会话的人）、`task.assignment.release`；`rework` 是 `task.reopen`，取消了的除外；`close` 是 `task.close`，关闭的条件一条不少，自己交的那一份不能自己关。`leader.notice.handle` 和 `leader.notice.raise`（交给统筹）不看 `decides`，但要带 `packetId`，只许处理发到自己会话的那一包。这份权只从团队文件来：身份仍要有 `task` 类，不给它决定权，别的命令和入口照旧拒绝；团队文件一换就跟着变。先核一次再做准备（派活可能引出一次试能力，那是真的一轮），执行时在项目锁里按当时的团队和任务再核一次，以这次为准。不能定的回 `FORBIDDEN`，写明为什么，不记成这个操作的结果，条件变了可以用原来的操作 ID 再发。
- **一件任务归哪个组**只有一处判断（`squadOfTask`）：现在做它的会话在哪个组就归哪个组，这个人后来换了会话也还是他的；没派人，看它的职责，这个职责的人都在同一个组就归它；都说不上，归统筹。组长自己手里的活也由统筹定。有组长的组，组长和组员没有决定权的，都不能用 `task.update` 把别处的任务改成自己组的职责。
- **组带来的线**由 `squadChannels` 算成等价的 `channels`：组长和每个组员、和 `notices.to`、和别的组长随时能互相发消息；组员之间在同一任务里；`notices.sender` 能发给组长。都不能插话、不能开 Turn。`teamChannels` 是写出来的加上组带来的，授权、`project plan` 的“谁都找不到这个成员”、加微信群时说的那几行，都读它。加微信群时，新助手跟着模板进同一个组。
- **写错了整份拒绝，原因写在拒绝里**：组员或组长不是成员，一个人在两个组，两个组同名，组长没绑 Session、和别的成员共用一个身份、就是 `notices.to` 或 `notices.sender`，有组长却没写 `notices` 或 `channels`。
- 不写的几项不填进库里，存的就是写的那份，用的时候再算（`squadDecides`、`squadUp`）。`GET /team` 的 `spec.squads` 给出每个组的 `name`、`title`、`lead`、`members`。

**这个版本读不懂的团队版本。** 更新的版本可能写了这个版本不认得的一段。`GET /team`、点名派单、写 Flow、席位换会话和加群清单都拒绝（`TEAM_UNREADABLE`），写明是第几版、哪一段，不当成“没有团队”，也不拿前一版顶上。消息、通知和职责身份这时用私有文件，日志写明；只写在 `team.yml` 里的授权这时不算。它写的收紧读不出来，这两样就照紧的算：成员之间不能在同一件任务里直接发消息，检查人和作者那一对、私有文件里有显式授权的照旧；这个项目只要有职责写了 `can`，私有文件里没写明职责的身份（不在团队里的也算），动作授权先不算，写明了的照旧按 `can` 算。统筹和调度照旧能发，前提是私有文件的通知收件人或身份文件里认得出统筹；只写在 `team.yml` 里的统筹，这时按成员算。席位的话不因为读不懂团队就停，送不送得到看私有文件里有没有授权和收话身份，没有的留在席位，读得懂了再接着送。照这个版本认得的写法再写一版，用 `team apply` 写进去，就恢复（`project plan` 要先读现在这版，这时用不了）。

| 命令或查询 | 合同 |
| --- | --- |
| `team.configure` | 管理决定权。整份替换并追加版本。只绑定试行或启用中的职责。会话须 ready 且签署身份匹配。传当前版本、理由和 `spec: null` 可清空点名目录。合同在 `@evoloop/contracts/team-spec`，经 `manifestCommandSchema` 核对，见下面流转一节 |
| `team.dispatch` | 管理决定权。核团队和 Task 版本、责任角色、现有分派和在途占用。已有没释放的分派就拒绝（`TASK_ASSIGNED_ELSEWHERE`），重新打开的任务也一样：旧的 `accepted` 还留着（老数据里也可能是没确认的 `assigned`），先 `task.assignment.release` 再派。有 Session 时还核 Session 范围，进入原有队伍并固定接收人。个人交接另需 Task 决定权，收件人须有 Task 权限 |
| `task.handoff.respond` | 指定身份按交接版本接手、退回或提交。仅已接手者能提交。原 Task 改版后只能退回，不能沿用旧范围提交 |
| `task.handoff.release` | 原派单人凭 Task 决定权撤销进行中的个人交接。进行中的个人交接挡住重复指派、排队、启动与预留运行 |
| `task.handoff.approve` | 原派单人凭 Task 决定权复核当前待核对的回应。以接收人签署的交接版本为原件登记交付，交接进入 reviewed，可在交接记录上读到 deliveryId。接收人提交的证据记为 passed，接收人退回的说明记为 failed。使用观察仍由任务指定的消费者签署 |
| `task.handoff.sendBack` | 原派单人按固定任务的判据编号退回。写入前检查当前派单授权，并确认原具名收件人可接收个人交接、仍属 Task 责任角色且有本项目 Task 权限。任一检查失败时保留原回应和交接版本。通过时原因和原判据随新交接版本回到原收件人待办 |
| 项目下的 `GET /team`、`GET /handoffs/inbox`、`GET /tasks/:id/handoffs` | 分别返回当前规则、本人待办、项目内该任务的交接历史。注明接手、退回或提交的证据，业务验收另按原合同 |

常驻队列创建、采纳与恢复时复核派单权限。排队中、已暂停或已认领的条目释放前不能重复点名。前置条件受阻时仍由派单人核对当前个人回应，工作板和工作安排共用同一回流判断。

个人交接有独立版本。工作台同时核 Task 与交接版本，当前个人接手只计入接收人的“我的承接”。本人提交或退回后，工作安排以 `personalHandoff.reviewBy` 标识待核对的派单人，工作板在 `awaitingLeader` 列出 `personal_handoff`，不把这条回应当作无人接手或已验收。重新安排、改版或关闭后查看历史。任务关闭或取消时，进行中的个人交接追加 released 版本，重新打开任务时仍保留撤回记录。

这是一组通信和派单约束。项目成员的读权限、讨论区、独立的外部连接授权和已在运行的工作分别由原合同管理。需要租户间保密时应分项目隔离数据与凭据。

合同见 `packages/contracts/src/team.ts`，执行见 `packages/core/src/team.ts` 和 `apps/coordinator/src/direct-input/integration.ts`，派发复查见 `packages/core/src/session-messages/index.ts` 与 `apps/coordinator/src/session-line/pump.ts`。个人交接不伪造 Session、Run、交付或验收。

### 流转 Flow

Flow 是第三种项目清单，和职责 `role.yml`、团队 `team.yml` 并列。一种工作写一份：这类任务交付以后排给谁检查、检查没通过回给谁、多久没人接就找统筹。每一步写**团队成员名**，不写职责：同一职责的几个席位靠成员名区分。

| 字段 | 规则 |
| --- | --- |
| `name` | 项目内唯一，`^[a-z][a-z0-9-]{0,62}$`，按名字各自追加版本 |
| `spec.for.taskKind` | 至少一种 Task 类型（`kind`）；同一项目两份现行 Flow 不能认领同一种 |
| `spec.checks[]` | 1 到 10 步，`id` 在 Flow 内唯一；`to` 是 1 到 10 个当前团队成员名，成员须绑定 Session；`required` 默认 `true`；至少一步是必需且没写 `when` 的（每份交付都有人查） |
| `spec.checks[].when` | 可选，只收 `nominated`：这一步只对被点名要架构审核的 Task 存在（迁移 184） |
| `spec.checks[].accept` | 可选，只收 `verdict`：这一步按具名结论（通过／要改／不通过／要使用者定）判，不按“使用”判（迁移 184） |
| `spec.onNotUsed` | 第一版只收 `author` |
| `spec.escalate.notStarted` | 可选，`5m` 到 `24h` |
| `spec.escalate.sameConditionFailed` | 可选，2 到 10：同一条编号判据（措辞相同）在一个 Task 上被打回这么多次 |
| `spec.escalate.roundTrips` | 可选，2 到 10：一个 Task 有这么多个交付被检查人退回 |

| 命令或查询 | 合同 |
| --- | --- |
| `flow.configure` | 管理决定权。按 `name` 和 `expectedVersion` 追加一版；`spec: null` 退役这个名字，历史保留。写入时核对当前团队版本里每个成员名都存在且绑定了 Session，并记下所核的团队版本；再核对没有别的现行 Flow 认领同一种任务。拒绝码 `FLOW_MEMBER_INVALID`、`FLOW_KIND_CLAIMED`、`VERSION_CONFLICT`、`FLOW_NOT_FOUND`。它照常经 `POST /api/commands` 提交，但和 `team.configure` 一样不在共享的 `commandSchema` 里：工作台用那份合同核对自己发的每条命令，而工作台不写团队也不写 Flow。服务、协调器和 CLI 按 `type` 改用 `manifestCommandSchema`（`@evoloop/contracts/manifests`） |
| 项目下的 `GET /flows` | 每个名字的最新一版，退役的 `spec` 为 `null` |

存储是只追加的 `flow_revision`（迁移 160），视图 `flow_current` 取每个名字的最新一版。

**引擎怎么用它（迁移 161）。**

- **登记时固定。** `task.create` 带了 `kind`、没写 `consumer` 也没写 `acceptanceTarget` 时，找认领这种 `kind` 的现行 Flow：消费者填第一个必需检查步选中的成员，验收对象写 `named_agent`，并把 Flow 名和版本记在这一版 `task_proposal`（`flow_name`、`flow_version`）。写了消费者、验收对象是 `named_agent`、`business_session` 或没写，而这个消费者正是第一个必需检查步里某个成员的身份时，也固定（迁移 185）：先选这个身份的席位，验收对象改写成 `named_agent`，原来写的消费者和验收对象记在 `task_proposal.flow_adopted_from`（Task 详情的 `proposal.flowAdoptedFrom`），后续修订沿用固定时一起带上。验收对象是人、Leader 或 `decision`，或者消费者不在那一步里的，从不固定，照旧规则走；消费者在那一步里、但当前团队里它没有一个席位绑定 Session 的，也不固定（不换成别的身份），照旧手工安排。`task.update` 不改验收三项时沿用原固定；再写一次 `flowAdoptedFrom` 里记的原值（统筹照老写法写 `consumer` 和 `acceptanceTarget: business_session`）算没改，固定照旧；写了别的值就不再固定，这一版 proposal 记 `flowReleasedFrom`（离开的 Flow 名和版本，Task 详情可见），以后的修订不再带。`task.update` 从不补固定，所以 Flow 启用或改版前登记的 Task 永远照旧。
- **选谁（迁移 183 起按席位选）。** 数据库函数 `flow_pick_seat` 在一步的成员名单里选一个席位（身份和它的 Session）：同一 Task 同一步上次选过的席位优先，但只在那一席 Session 就绪、恢复门打开时（返工回到看过的人；那一席关了或恢复门没开，就给同一身份的其他席位）；第一个必需步再优先登记时补上的验收人；再按 Session 就绪、恢复门打开、这一席手上没做完的项少（待派、已预留，或已发出、属于 Task 当前交付、本身份还没记观察的；交付被替换或 Task 已关闭的不算）、名单顺序；作者本人排最后。不同身份的成员之间也按这套顺序挑，所以和第一版的挑法不完全相同。名单里没人绑定 Session 时，排队项记 Flow 版本所核团队里第一个成员的身份、不记席位，团队修好后这个身份的路由就派它。排队项记下选中的席位 `seat_session_id`，只有这一席 Session 的路由派它；当前团队里这个身份已经没有这一席（换了 Session 或删了成员）时，算没记席位，这个身份的任何一席路由都接手；发出去以后，接手的 Session 记成这一项的新席位（以后返工回这里，手上项数也算在这里）。只预留、后来被退回待派的，席位不改，仍算没记席位，别的席也能接。Session 编号按 uuid 比较，`team.yml` 里大小写不同也是同一席。没记席位的旧项和声明验收人项照旧按身份派。`flow_pick_member` 保留，只返回身份，登记任务补验收人时用。
- **并行排队。** 技术检查通过的交付，按固定的 Flow 版本每个检查步排一项，同时进各自检查人的队伍。待派队列 `delivery_acceptance_queue` 多了 `check_id`（旧 Task 是空串），主键是 `(project_id, delivery_id, check_id)`；派发、预留、回执核对和旧的自动验收共用同一套代码，每项按自己的 `message_id` 推进。
- **谁能检查、谁收返工。** 这个交付上排过项的检查人都能记观察，不报 `CONSUMER_MISMATCH`。任何一位记 `failed` 或 `notUsed`，都按原规则给作者建一条内部返工项（每个交付最多一条；逐条里没有失败、只有没核到的 `notUsed` 不建）。
- **关闭。** 固定了 Flow 的 Task，每个必需检查步的检查人在当前交付上最新的一条观察都须是本人以智能体身份记的 `used`，否则 `task.close` 拒绝 `FLOW_CHECKS_INCOMPLETE`，原因里写出缺哪一步、谁。读不到所固定的 Flow 版本时拒绝 `FLOW_UNAVAILABLE`。消费者照旧可以人工验收。没固定的 Task 关闭规则不变。
- **没人开工。** 写了 `escalate.notStarted` 的 Flow，检查项排队超过这个时长还没有开始回执、检查人也没记观察，就给 Leader 加一条立即级 `check_not_started`（来源是这一项的消息编号，每项一次）。协调服务每分钟查一次，函数是 `escalate_flow_checks`。
- **看过没登记（迁移 191）。** 检查人处理过这一项、那一轮结束满 5 分钟、仍没有记观察，就给 Leader 加一条立即级 `check_not_recorded`（每项一次）。不需要在 Flow 里配置。检查人正在处理同一任务的另一条消息时先不发；结论步已经有结论（包括写在成员自己交付里的结论行）时不发。和 `check_not_started` 同一个函数、同一个每分钟的检查。
- **反复打回、来回不收敛（迁移 171）。** 写了 `sameConditionFailed: N` 的，检查人的 `failed` 或 `notUsed` 让同一条编号判据（措辞相同；返工会让 Task 换修订，所以按编号和措辞认，不按修订）在这个 Task 上第 N 次被判失败时，给 Leader 加一条立即级 `condition_failed_repeatedly`。写了 `roundTrips: N` 的，第 N 个被检查人退回的交付出现时，加一条立即级 `rework_not_converging`。两条都在记观察的同一事务里由触发器判断，各只在恰好达到 N 时发一次，来源是这条观察；返工照旧直接回作者，Leader 只收通知。“超出这项任务”和“要人定”不在 Flow 里：照旧是新登记 Task 和决定请求。
- **按风险决定要不要架构、按结论判（迁移 184）。** 写了 `when: nominated` 的一步，只在 Task 被点名（统筹或需求发的消息带着这个 Task、有单独一行 `要求架构审核 <仓库>#<PR>`，表 `session_message_review_nomination`；186 起这一行之外可以有别的内容，所点的 PR 存在 `review_ref`，写得像点名却不成立时拒收 `INVALID_REVIEW_NOMINATION`；只认从命令入口进来的消息，系统自己拼的队伍、派单和通知消息引用了别人写的点名行，既不算点名也不拒收），或这一步的成员已经对它下过结论时才存在；没点名的交付不排这一步，关闭也不等它。写了 `accept: verdict` 的一步，结论跟交付的提交绑定（交付的 `artifact_revision`）：
  - **排不排。** 被点名的 Task 每登记一份技术通过的交付，如果这份交付的提交还没有这一步成员的结论，就给这一步排一项；已经有结论的提交不再排。点名在交付之后到的，点名那一刻给当前交付补排。点名消息本身不算任何一份交付的派单。作者本人不算这一步的成员（作者取交付的 `submitted_by_actor_id`，空时取 `actor_id`，各处一样）。
  - **显示和关闭同一个答案（迁移 188）。** 一份交付走到流转的哪一步，只由数据库函数 `flow_delivery_steps` 算：每个适用的步骤是已通过、在等谁、没过、判要改／不通过，还是要使用者定。`task.close` 和工作索引都读它。检查人记 `notUsed`、逐条里没有失败只有没核到的，又没有因此排出返工项时，这一步还是在等他（`flowSteps` 里 `unchecked` 为真），不算没过；排出了返工项就算没过。必需步骤没全过时，索引的 `phase` 是 `awaiting_acceptance`（有人判没过则是 `rework`），不会是 `awaiting_close`；`nextAction`、`responsible` 写明等哪一步、等谁；`flowSteps` 逐步列出。统筹收到“独立使用观察：已使用”时，同一条里写明流转还差哪步，或可以关闭。`work acceptance mine` 的 `direct` 也列出等本人给架构结论的交付，`flowStep.verdict` 为真时，登记观察要带 verdict。
  - **要使用者定进负责人待办。** 记 `verdict: owner` 时，同一事务里向项目负责人（私有配置 `projectOwners`）开一条决定请求：编号就是这条观察的编号，问题是观察的 `reason`，发起会话是审核人的席位。负责人在“待我决定”里答复，答案送回审核人的会话，由他在同一份交付上重新记结论。先有了新结论，没答的请求自动撤回。没配负责人、负责人没有任务决定权或就是审核人本人时不开请求，仍只有统筹的 `review_needs_owner` 通知。
  - **派单怎么写。** 这一步的派单消息写“请审核任务……并给出结论”，说明带 verdict 的观察就是审核结论、不是替验收者签收；普通检查步仍写“请独立验收……”。检查项的整段文字由数据库函数 `flow_dispatch_content` 给出（迁移 187），派单和回执核对（视图 `automatic_acceptance_reservation_outcome`）用的是同一份。这个人在这份交付上还有没撤下（不是 superseded、cancelled、withdrawn）、自己还没给过结论的结论步项时，记观察不带 `verdict` 拒绝 `VERDICT_REQUIRED`，哪怕他同时还有普通检查项；带结论的一条观察同时算他的普通检查项。
  - **验收条件里写了架构结论（迁移 187）。** 像“架构席对新头具名复审通过”这样的条件，验收席判不了，由 `accept: verdict` 且必需的那一步保证。登记或修改固定了这种流转的 Task 时，按措辞认出这些条目，编号存进 `task_proposal.flow_review_conditions`，结果的 `notices` 说明是哪几条。有这样的条目时，审核步不用点名就存在，没有“通过”关不了；改掉条目，这条要求就没了。验收席的派单消息写明这几条里的架构结论不由他判。架构结论没到不影响他的整体结果：别的条目都通过就整体记 `used`。他把其中一条记 failed、理由只说架构结论还没到时，拒绝 `CONDITION_OF_REVIEW_STEP` 并给出填法，不产生返工；这条别的部分没过，照常记 failed，理由里提到架构文档、架构意见也照收。已有 Task 和没有流转的 Task 不变。合并闸门不看这一列。
    - **只要架构结论的条目和混合条目分开。** 关闭时，检查步可以留 `notChecked` 的只有“只要架构结论”的条目（如“由同头具名架构复审确认”）。判断用白名单：去掉“架构席、架构复审”这类说法后，剩下的字只能是由、经、须、需、要、待、对、新头、同头、本头、该头、具名、复审、审核、评审、审查、通过、确认、认可、结论、签、签字、给出；剩下任何别的字，包括字母、数字、空格、括号、斜杠、加号、第二个分句，都算混合。同一条里还有别的事要核的（如“验收席对新头复验通过，架构席对新头具名复审通过”“架构席复审通过后由验收席确认”）是混合条目：架构结论照旧由审核步给，检查步仍要对这一条记结果，留 `notChecked` 关闭拒绝 `TASK_CONDITIONS_UNCHECKED` 并点名编号。拿不准的一律算混合。`notices` 分别说出哪几条只要架构结论、哪几条检查步仍要记结果。
    - **旧提案。** `flow_review_conditions` 仍存“要架构结论”的全部编号（两种都在内，和以前一样）。关闭时不直接信这一列，而是用交付对应修订的原文按上面的规则重算，只免掉两边都认的条目，所以 2026-12-22 之前登记的 Task 也不能借旧编号绕过混合条目。
  - **同一提交又交付一次。** 不再排这一步。提交上最新结论是交付上记的“要改”或“不通过”时，给作者建返工项（沿用那条结论的观察）；是“要使用者定”时，给 Leader 再加一条 `review_needs_owner`；关闭照旧被拒，直到这个提交得到“通过”。
  - **结论从哪来。** 两处都认：一是成员在被审交付上记观察时带 `verdict`（`pass` 记 `used`，`changes`／`reject` 记 `failed`，`owner` 记 `notUsed`，对不上拒绝 `VERDICT_RESULT_MISMATCH`；不是这一步成员或是作者本人拒绝 `VERDICT_NOT_REVIEWER`；`pass` 而交付技术结果不是 passed 拒绝 `TECHNICAL_CHECK_FAILED`），这样复审不需要另登记审核任务；二是合并闸门已经在读的结论行——成员自己封存的交付里写 `架构审核 <仓库>#<PR> <Task> <提交> <结论>`。视图 `flow_review_verdicts` 合并两处；同一提交以最新一条为准，同一时刻并列时取不通过的那条。
  - **关不关。** 这一步存在时，只有当前交付的提交上最新结论是“通过”才算满足；旧提交的“通过”不带到新提交。缺了 `task.close` 拒绝 `FLOW_CHECKS_INCOMPLETE`，原因里写出这一步现在的结论和提交前缀。
  - **要改、不通过** 照常给作者建返工项；**要使用者定** 不建返工，给 Leader 加一条立即级 `review_needs_owner`（不再另加 `observation_failed`，也不算 `sameConditionFailed` 和 `roundTrips` 的次数），Task 等人决定后同一提交再记“通过”。
  - **两种来源的差别。** 返工和通知只由交付上的观察触发。结论行（成员自己交付里写的那行）只决定排不排、关不关：结论行给的“要改”“不通过”不给作者建返工，“要使用者定”不通知 Leader。所以启用流转当天，架构职责文字要同步改成“在被审交付上记 verdict”。
  - 合并闸门的结论读取（`apps/coordinator/src/merge-review.ts`）照旧读结论行，另加读观察上的结论：交付的 `artifact_ref` 指向这个 PR，提交取交付的 `artifact_revision`；观察人的资格和结论行一样核：观察时生效的团队版本里，这个身份的某一席 Session 已绑定审核职责（绑定记录里的 `actor_id` 是做绑定的人，不拿它认人），当时生效的修订是 trial 或 active，职责在那之前没有被合并或退役。
- **检查人和作者直接说话。** 当前交付上有还开着的 Flow 检查项（待派、已预留或已发出，检查人还没在这份交付上记观察）时，这些检查人（含排给的席位 Session）和交付作者（含交付那次 Run 的 Session）算这个 Task 的参与者，标 `flowRole`（`checker`／`author`）。检查人和作者之间在这个 Task 内互发消息不受 `team.yml` 的 `channels` 限制；其余成员之间照旧按团队通道。
- **不重复派。** 固定了 Flow 的 Task，交付由 Flow 派给检查席位；对同一份交付再人工安排验收（验收接力 `arrange`）拒绝 `ACCEPTANCE_FLOW_DISPATCHED`，原因里列出 Flow 名和每一步派给的身份与会话。
- **派到哪个 Session。** 检查人是当前团队成员，消息发到成员绑定的 Session，不用另配路由。发件身份按顺序取：私有配置 `flowCheckSenders` 里这个项目的发件人、这个项目 `automaticAcceptance` 的发件人、Leader 通知的发件人。Flow 建出的路由只派检查项（`check_id` 非空）。没固定 Flow 的 Task，声明验收人在当前团队里有 Session 时，也由系统按同样的发件人顺序派到那个 Session（一个身份有几席时派 `primary` 那一席，没写就派第一席），与有没有启用 Flow 无关；`business_session` 和 `leader` 两种项要求发件人有 Task 决定权，没有就留在队列里写 `FORBIDDEN`。私有 `automaticAcceptance` 写了同一验收人或同一 Session 时以它为准。私有路由与 Flow 路由的接收身份或 Session 相同时各派各的项，启动和改动时日志各记一行；两种特别情况：
  - 私有路由和某个 Flow 路由完全相同（同一接收身份、同一 Session、同一发件人，常见于私有路由正好写的是成员自己的 Session、又没配 `flowCheckSenders`，发件人回落成私有路由的）时，两条合成一条，两种项都派。
  - 有 Flow 时，私有路由与成员路由的身份或 Session 有一项相同，第一版会丢掉私有路由；现在保留它，只派声明验收人项。也就是说第一版启用 Flow 时停掉的私有路由，这一版恢复派声明验收人项。

合同见 `packages/contracts/src/flow.ts`，执行见 `packages/core/src/flow.ts`，命令见[用 YAML 写流转](../development/agent-cli.md#用-yaml-写流转)。

### 项目目录

一个团队的 `role.yml`、`team.yml`、`flow.yml` 可以放进一个目录一起核对和写入（CLI `project plan`、`project apply`，`apps/cli/src/project-manifest.ts`）。这不是新命令：目录按依赖顺序展开成已有命令，`role.bootstrap`、`role.propose` 或 `role.revise`、`role.settings.configure`、`team.configure`、`flow.configure`，服务对每条照常核对。计划时的检查和服务的检查是同一套规则（Flow 引用用同一个 `flowProblems`），另加文件之间的：成员的职责要在目录或项目里，写了 `channels` 时每个有 Session 的成员要能被找到。一个 `hash` 覆盖文件字节和项目现有版本，计划之后任何一方变了都要重新计划。身份、令牌和 Session 不在目录里，成员引用已存在的 Session。见[用一个目录组成团队](../development/agent-cli.md#用一个目录组成团队)。

### 同职责容量与职责增减

**负责什么。** 决定同一 Role 增减 Session，以及新增或撤回长期职责（DEC-038、DEC-059）。

- 试行中的分工智能体在授权内决定同一 Role 增减 Session。未设置分工智能体的项目由 Leader 的每日评估承担。
- Leader 读取未完成、未分派、阻塞、待验收和待发布的工作，结合依赖、Session 能力、占用、健康与预算，提供可并行范围、合适的最大并行度及在途事实。分工用这些事实判断是否增减，一次一个。上次增加的实例有被接受的交付、变动有成效证据后，再考虑下一次。
- 增加实例时划清工作树、文件与整合责任；负担下降或任务结束时评估复用、释放或退役。退役由 Leader 核业务责任，引擎核运行状态，见[临时 Session 退役与容量视图](#临时-session-退役与容量视图)。
- Evocation 对照任务负荷、结果、User Session 亲用，提出方法与工具的改进，回看分工对编制和技能配置的决定。分工带证据提出新增长期职责或撤回职责，交使用者决定（DEC-001、DEC-003、DEC-059）。提案进入 TaskStore，试行含目标、成本、效果观察和退出条件。任何 Session 都可提供问题和证据。见[产品职责](../product/division-core-flow.md#共同前提谁负责信息在哪里)。

服务按记录执行“一次增减一处”的检查见下一节。

### 分工检查与加人规则

**负责什么。** 两层 Session（DEC-055）里，系统层随项目存在，业务层凭此前的真实工作一次增减一处。下面几项让服务按记录执行这条。默认关闭；启用和配置见[运行接线手册](../development/runtime-operations.md#8-加人规则与试行回看任务)。

**命令与查询。**

- **分工检查读取。** `GET /api/projects/:projectId/staffing-check`（项目成员只读，契约 `@evoloop/contracts/staffing`）返回：`gateEnabled`（当前项目是否执行加人规则：有 `staffing` 配置、已启用且项目在 `projectIds` 内时为 `true`）、两层队伍 `team`、已过回看日的试行职责 `trialsDue`、最近加入的业务 Session 是否已有被接受的交付或被采用的验收结论 `lastAddition`、连续多天没有 Run 的就绪业务 Session `idle`（建议收回），以及此刻新加业务 Session 会被拒绝的原因 `blockers`。由 `PgStaffing` 和 `buildStaffingCheck` 从同一只读快照推算，不落库。
- **口径。** 系统层是 `roleClass` 为 `system` 的职责；没有记录类别的职责和没有对应 Role 记录的 Session 都算业务层。“被接受”指这个 Session 的 Run 所产生的交付有一条 `used` 观察。已关闭和关闭中的 Session 不参与；受管循环自己创建的 Session 不参与。
- **`lastAddition`。** `acceptedDeliveries` 和 `adoptedReviews` 分别计自己的已接受交付和被采用的独立验收观察。前者优先决定 `proofSource=ownDelivery`，后者可单独证明（`adoptedReview`）。`proofStatus` 为 `proven`、`noAdoption` 或 `insufficientEvidence`，后两者的 `proven` 均为 `false`。`acceptedDeliveryIds` 给出最多五个交付样本。`reviewEvidence` 按 `scope`（`session` 或 `projectUnattributed`）和 `finding` 返回完整 `count` 和最多五个 `examples`，以固定业务对象编号核对。
- **加人规则（DEC-038、DEC-055）。** 私有配置 `staffing` 对某个项目启用后，`POST /api/commands` 收到非受管循环的 `runtime.session.reserve`，在授权核对之后按同一份分工检查判断。请求带 `staffingException`（1 至 4000 字的原因）时可按例外放行，`session.reserved` 事件记下原因和本次越过的全部阻拦代码。
- **试行回看任务。** 同一配置里的 `reviewTasks` 为项目指定创建者、负责职责和验收身份后，协调服务每轮读分工检查，为每个到期的试行职责用真实的 `task.create` 建一个回看任务。

**不变量与失败保证。**

- 目标职责属于业务层且 `blockers` 不为空时拒绝预留，错误码取第一条（`TRIAL_REVIEW_OVERDUE` 或 `LAST_ADDITION_UNPROVEN`），不写入任何记录。检查读全且目标为系统层职责时直接通过。规则关闭、检查未阻拦或目标免检时，即使请求填了原因，预留事件也只记录正常预留。已入日志的原操作重放沿用第一次的结果。
- 项目的职责或未关闭 Session 任一类超过 2000 条时，检查接口返回 HTTP 409 和 `STAFFING_CHECK_LIMIT_EXCEEDED`。启用规则的预留遇到同一错误时，缺少例外理由则返回相同错误；给出理由则放行，预留事件记下检查未读全、按例外放行、该错误码和理由。
- **证据的发现（`finding`）。** `closed` 要求同一任务、交付和适用验收安排的关联 `used` 观察与关闭记录相符，正式安排优先于候选安排。`reworked` 要求返工队列项同时引用该交付和该失败或不用观察，且由该项的 Run 产出同任务的新交付，按观察计一次。两者均要求安排关联记录固定签署身份与收件 Session，并检查实现 Session 和提交身份。`ownDelivery`、`ineffectiveStage`、`noDecision` 是排除原因。`missingSignerSession`（项目内、签署会话未知）、`signerMismatch`、`unknownAuthor`、`missingReworkSource`、`missingReplacement` 表示证据不足。只是没核到、因此没有返工项的 `notUsed` 观察归入 `noDecision`，不算缺返工来源。当前会话配置、名称及时间接近均不能补足历史签署或采用事实。
- 回看任务的编号由项目、职责和回看日推出，所以重启或多轮只会有一个；继续试行到新的回看日后，到期时会有新的一个。操作编号每次尝试都换新：core 会把被拒的结果按操作编号记下并原样重放，固定的操作编号会让一次被拒变成永远被拒，改了配置还会得到 `OPERATION_REUSED`。

**代码位置。** `packages/contracts/src/staffing.ts`（`@evoloop/contracts/staffing`）；无新增迁移。

### SessionRuntime：运行时端口

**负责什么。** SessionRuntime 合同不绑定具体运行时。协调服务只经中立的 `RuntimePort` 调用运行时：创建与继续、查询状态、发送已授权任务、读取回复与产物、请求停止、恢复关联。各运行时的生命周期见 [Session 运行时](session-runtime.md)。

**对象与状态。**

- 每个适配器用 `capabilities()` 逐项声明进程模型、执行中补入、压缩、历史、命名、归档、模型修订、用量与费用等能力；未声明的能力返回 unsupported，不由协调服务模拟。
- 当前有 Codex App Server 与 Claude Agent SDK 两个适配器，一个协调服务可同时驱动两者。Role 第一次预留 Session 时绑定一种运行时，之后不能更换；Session 在预留时固定运行时（DEC-035）。
- 运行时身份映射保留 `roleId ↔ sessionId ↔ taskId` 的时间范围和来源；同一任务因续做换 Session 时保留交接链。

**命令与查询：发给 owned Session 的即时输入。**

- 请求 `{ inputId, operationId, content, expectedTurnId }`：`expectedTurnId` 为当前 Turn 表示插入（steer），为 `null` 表示 Session 空闲时开一轮（start）。
- 回执 `DirectInputReceipt` 带 `state`（`pending`、`attempted`、`accepted`、`rejected`、`unknown`）、`mode`、`reason`，以及可选的 `queuedMessageId`：非空表示这条输入没有送入运行时，而是存成了一条普通排队消息，其 ID 等于输入 ID；`state` 此时为 `rejected`，`reason` 说明原因（以 `TURN_CHANGED:` 或 `NOT_BOUND:` 开头表示人看到的 Turn 在提交时已换、主回合尚未绑定，或不可补入的回合；转排队的直启行 `mode=start`、没有处理槽位）。
- 能力响应 `DirectInputCapability` 有可选 `detail`，在授权缺失时写出缺哪一项。
- 排队这条路的请求就是 `session.message.post`（`messageId` 即输入 ID），没有另外的命令类型。CLI 为两条路提供 `session input send|show`。能否插入取决于运行时，见 [Session 运行时](session-runtime.md#3-即时输入执行中收到的消息怎样处理)。

**命令与查询：执行配置修订。**

- `runtime.session.executionProfile.revise` 只登记新的不可变执行配置修订，本次可改已授权的 model；它不是运行时观测到的实际模型，也不直接调用原生宿主或解除恢复门槛。已确认完整权限的 Session 可在新修订固定原生目录所列的模型和思考强度。
- 新配置需要在同一原生 Thread 以显式配置恢复并取得肯定回读后才可启动。即使只读对账确认配置已 active，有权者仍须显式作 `runtime.session.recovery.resume`，不会因回读成功自动启动后续工作。
- 换模型、改思考强度的修订（沙箱、审批不变）有两种生效办法，看运行时声明的 `executionProfileActivation`：声明了的（Codex `0.166.0-alpha.6`）先在原 Thread 上激活并读回；没有声明的（其他 Codex 版本、Claude）保存就生效，从下一轮起每一轮都带上，正在跑的一轮不变。

**不变量与失败保证。**

- 发送消息或唤醒不等于接收、执行、完成。不能凭“创建请求已发出”就登记为已运行。
- 运行时专有的版本锁定由适配器负责，不进入共同合同。Codex 的 App Server 协议版本由运行配置显式固定，服务按选中版本精确核对二进制与 schema 指纹，不自动升级或放宽协议锁；`model/list` 返回某模型也不能证明新 Turn 会被接受或其实际运行模型。见 [Codex 接入](codex-integration.md#协议版本与可选能力)。
- 每个 Run 固定其启动时的执行配置修订快照，旧 Run 不随 Session 后续换模改写；已确认运行的旧 Turn 继续使用原不可变快照，目标修订 pending 时不启动新业务。重试必须明确匹配受审的 `expectedExecutionProfileRevisionId`，不能在读入后悄悄换用另一配置。激活回执未知时只对原 Thread 只读对账，不重复调用激活。
- 激活用原 Thread 的模型与强度读回证明配置，后续 `turn/start` 仍同时显式携带固定的两个参数；原生请求入队回包和启动回包均不能证明 provider 的真实执行参数。显示配置、激活状态与逐 Turn 实际模型时必须区分；没有可靠的原生实际模型遥测时仍为未知。

**代码位置。** `packages/contracts/src/runtime.ts`（`RuntimePort`）、`packages/contracts/src/direct-input.ts`；`packages/adapter-codex-app-server`（`protocol-surface.ts` 的版本能力表）、`packages/adapter-claude-agent-sdk`；迁移 067、068（运行时固定）、096（即时输入转排队）。

### 请求停止一个 Run

**负责什么。** 让有权者叫停一个尚未结束的 Run，并保证它之后不能再产生提交或交付。

**对象与状态。** Run 上的停止标记 `stopRequestedAt`、`stopReason`、`stopRequestedBy`，不可改、不可撤。**没有新的 Run 状态**：被停止的 Run 仍经原有状态走到终态。

**命令与查询。** `runtime.run.stop`（`runId`、`expectedVersion`、`reason`）：`session` 类别加决定权，加上该 Session 精确的执行授权（与普通消息恢复同一检查；重放已入账的原操作不再核对授权）；不要求原生运行时在线。按 Run 当前状态处理：

| Run 当前 | 停止后 |
| --- | --- |
| `requested`（还没派发） | 立即以 `failed` 结束，不能再开始 |
| 已绑定原生 Turn | 走原有中断路径结束这个 Turn，终态取运行时观察到的结果 |
| `dispatching` 且还没有 Turn | 原生启动可能在途，不记失败；Turn 一绑定就中断 |
| `unknown` | 有已知 Turn 时中断并读回结束；没有时保持 `unknown`，直到读回结束 |

**不变量与失败保证。**

- 拒绝码：`VERSION_CONFLICT`、`STOP_ALREADY_REQUESTED`、`RUN_TERMINAL`（只有 `requested`、`dispatching`、`running`、`unknown` 的 Run 能停）。
- 停止之后 `ordinary.submit` 对该 Run 返回 `RUN_STOPPED`，已签未封存的意图变为 `rejected`（原因 `RUN_STOPPED`）；派发返回 `RUN_STOPPED`；数据库拒绝引用该 Run 的 Delivery，同一 Task 有已停止却未结束的 Run 时，不带 Run 的 Delivery 也要等它结束。
- 已停止且停在 `unknown`、预检证明未审的 Run 不会自动结束；审阅者沿用预检续接的批准命令，对已停止的 Run 其含义是“证据属实，Run 以 `failed` 结束”，不继续执行，被它关闭的恢复门随之打开。
- “Run 已按请求停止”是只记录事件，不唤醒 Leader，见 [Leader 通知层](#leader-通知层)；它同时出现在 `work changes` 的 run 变更里。细节见 [Session 运行时](session-runtime.md)。

**代码位置。** `packages/contracts/src/runtime.ts`、`packages/core/src/runtime/reserve.ts`、`packages/core/src/ordinary-run-submission.ts`；迁移 078、079、136。

### 具体承接与职责分开

**负责什么。** Role 拥有某任务只表示职责；具体哪个 Session 承接、谁亲自接手，由分派单独记录。

**对象与状态。**

| 对象 | 字段与语义 |
| --- | --- |
| TaskSessionAssignment | 固定 Task 修订、具体 owned Session 或 external HostLink、指定接手 actor 和版本。 |
| 执行确认 `task_assignment_confirmation` | 按分派版本记录，不可改。 |
| HostLink | 独立记录 Role、owned Session 或外部 Codex Desktop 引用及历史；核实能力、证据、观察者和时间分开保存。 |

**命令与查询。**

- reviewer 通过 `task.assignment.set` / `task.assignment.release` 安排与交接，不自动创建 Run。接手由指定 actor 用 `task.assignment.acknowledge` 亲签；Lead 只有人工通信观察时使用 `task.assignment.observeAcceptance`，记录 observer、来源及 `lead-observed`，实际接手 actor 留空。
- **派活会通知到人。** `task.assignment.set` 在同一事务里给 owned Session 多写一条普通会话消息（分派通知），`operationId` 就是这条派活命令的，`context` 是任务和当前修订，排在这个会话已有消息后面。消息里写派的人、为什么派、怎样读任务、一条能照抄的 `task.assignment.acknowledge`（带当前分派版本和 Task 版本），任务已开始时让对方确认后在这一轮里做、做完交付；任务还是 todo 时只让对方确认。回执 `notices` 写通知了哪个会话、哪条消息。不发通知、只在回执里写原因的情况：派给自己、在常驻队列里、接手方在外部、没写 `recipientActorId`；会话没有原生对话、没启用会话消息、通信规则不让、派的人没有这个会话的权限、保存失败时，分派照样成功，回执写原因和下一步。任务在 Session 队伍里有没走完的一项时不发也不写（队伍自己发确认请求）。会话不是 ready 时整条分派照旧被拒。
- **没送到的通知会作废。** 分派写出新的一版（改派、重派、释放、确认、退回、代记确认、开 Run、队伍移除），或任务写出新修订（改任务、开始、重开、复核依据、开 Run、结束），这张任务还在 `queued` 的分派通知改成 `cancelled`，原因以 `ASSIGNMENT_NOTICE_STALE` 开头。只有一种不撤：同一会话在那一轮里确认了，那一轮又被模型限流退回等重发（有 `retryAt`），新的一版是这个会话的 `accepted`。任务改版那一次不看 `retryAt`，一律撤。`task.update`、`task.start`、`task.reopen`、`task.reviewBasis` 撤了通知时，回执在 `notices` 末尾加一句“已作废，要重新派”和当前分派版本；别的命令不说。已在处理的通知不撤。送出前消息泵再核一次（任务已结束、分派释放或换了会话、分派的修订不是当前修订、任务进了 Session 队伍、分派版本不是通知那一版），过时的取消、不送。
- **任务结束时收掉没确认的分派。** `done`、`cancelled` 都经同一个写修订的函数；分派还是 `assigned` 时先存一版 `released`（原因“任务已结束”），再写任务修订。`accepted` 的不动，它记的是谁做的。已结束的任务再派被拒（`TASK_NOT_OPEN`），要先 `task.reopen`。这条规则之前留下的老数据（任务已结束、分派还是 `assigned`）表里不改，读出来一律是 `released`、“任务已结束”；`--history` 照原样给。
- **读得出对方知不知道。** `evoloop task`、`work assignment` 和工作索引里，没释放的分派带 `notice`：`{ state, words, by, messageId, reason }`。`words` 是 `state` 的中文，给人看的：没有通知到、没确定送到、已送到、对方确认接手了；程序认 `state`。它是读的时候按事实算的，不存。`by` 是靠什么告诉的：分派通知（`message`）、队伍的确认请求（`line`）、Run（`run`）。

  | `state` | 意思 | `reason` |
  | --- | --- | --- |
  | `confirmed` | 对方确认接手了，之后交付没被退回 | 空 |
  | `delivered` | 已送到、这一版分派还没记下确认（Run 已经开了的不用催）：带着消息的那一轮已经开始或做完了（开始以后结果不明的也算），消息插进了正在跑的一轮，或者这张任务的 Run 已经在原生会话里开始 | 空。只有两种情况写：队伍停住了，写为什么停；那一轮开始了、结果还不清楚，写明先核对那一轮 |
  | `undelivered` | 没送到：还在排队、正在送、没送进去、那一轮没跑完、不知道那一轮开没开始，或者 Run 还没开始、开没开起来还不清楚 | 消息的阻塞原因，或者左边这些话加上失败原因。直接派的通知失败了，写明不会自动再送，要重新派；不清楚的写明先核对。后来证实那一轮从没开始的，写“没送进去”，不写“对方可能读过”。队伍的请求失败后停住的，先写为什么停，再写请求怎么了 |
  | `none` | 没人告诉过：任务改过要重新派、交付被退回了没有自动通知的记录（可能有人手工说过）、排在队伍里还没轮到、在队伍里停住了、Run 没开起来、在常驻队列里、接手方在外部、没写接手人、派给自己、通知被取消，或没有自动通知的记录（可能有人手工说过） | 就是左边这些话 |

  “任务改过”只指分派以后有人改了任务。开 Run 和登记交付也各写一版修订，确认过的分派停在前一版上，那是活在往下走，不算改过。任务在 Session 队伍里时不提示重新派，由队伍自己派。还没确认的、或者交付被退回了的分派，队伍里有没走完的一项时先看队伍：排着的就是还没通知，哪怕上一个 Run 跑过；轮到时只认这一次的确认请求；恢复以后还没轮到又停住的，上一次的请求不算。

  **交付被退回以后重新算。** 看最新一份交付，和工作索引的“返工”用同一套：有一条真用记成不好；跟着 Flow 走的任务，有一个必需步骤判了没通过、要改或驳回（别的步骤记了用上也不抵消，同一个提交再交一次也照旧算）；别的任务按 `task_delivery_sent_back`，最后一条算数的观察是没通过或没用上。只是还没核到、在等使用者定的不算退回，也不算退回的起点。退回以前的确认和通知都不算数了。退回以后重新派的（人派的，或者队伍轮到时派的），照旧看这一次的通知和确认；没重新派的，退回以后开始的 Run 才算告诉了对方。话里一定带着退回理由的，只有队伍里返工那一项的确认请求和它的 Run；别的 Run 只说明对方又开始做了，不保证说了为什么退。返工的确认请求送到了就是“已送到”，后来 Run 没开起来、这一项撤下了队伍、任务重开了还没开始，都不改这句；撤下以后人手重新派的是另一次，只看它自己的通知。中间没有通过，又说了一次要改，不算又退回一次。改判通过，或者交了新的一份，就回到原来的读法。

  工作索引的阶段是 `awaiting_assignment`、又没送到时，`nextAction` 写“还没通知到：原因”（派给自己的除外）；送到了、队伍却停住的，写“已通知到，在队伍里停住了：原因”。
- `task.assignment.acknowledge` 可带 `verdict`：`confirm`（要 `plan` 与 `expectedRevisionId`）或 `return`（要至少一条 `missing`）。`confirm` 同时照常把分派记为已确认，`return` 把分派置为已释放。不带 `verdict` 的签收行为不变。Session 队伍用它做“轮到时”的执行确认，见 [Session 队伍](#session-队伍)。
- owned 登记要求同项目、同 Role、ready、真实原生 Thread 与正式绑定；external 只可声称并经 reviewer 核实 open/read/manual-claim。

**不变量与失败保证。**

- `expectedRevisionId` 必须是 Task 当前修订，否则 `BASELINE_CHANGED`。
- 不能冒称执行者签名或原生送达。人工承接窗口只用于筛选关联任务记录；其中的交付仍保留原登记者和产物来源，不据时间窗口推定该会话独立制作了成果。
- 建议先完成 `task.start` 固定依据再分派。开始、范围变化或其他修订使旧分派过时后，旧 ack 保持原修订，不自动沿用。新队列和直接 Run 必须匹配当前具体 owned 分派；external 人工任务不能被任意同 Role ready 会话抢走。没有显式分派的旧工作维持原授权规则；已建立的合法 queue claim 按其独立封存的业务输入接续，真实 claim、Run 与旧人工 ack 分别显示。
- HostLink 未核实的能力显示未知。撤销、Role 退出或承载失效时不能沿旧验证继续派发。Desktop link 不是 RuntimeSession，也不提供 start/send/interrupt 自动控制；路由查询本身永不启动模型。登记、已核能力、队列执行及页面展示分别取证，不能由一个链接推定 Desktop 自动控制。

**代码位置。** `packages/contracts/src/session-assignments.ts`、`packages/contracts/src/resident-hosts.ts`；迁移 032。

### 临时 Session 退役与容量视图

**负责什么。** 临时 Session 只在业务责任和运行状态都核清后关闭；容量视图给排程和编制判断提供占用事实。

**不变量与失败保证。**

- 标为临时的 Session 进入 `closing` 前，必须有一条匹配的 `session_retirement_decision`（理由、交接证据、所见版本、Role 与原 Thread）；它名下若还有未释放的未结束 Task 分派或未结束的验收安排，数据库拒绝关闭。Leader 核业务责任，引擎核运行状态。一来一回见[验收](#验收声明接力与关闭条件)一节的时序图。
- 只读的容量视图按 Session 汇总在途 Run、排队消息、队列条目、未结束分派和验收安排，是 Leader 提供排程事实、分工判断编制的输入；它只反映数据库里的持久占用，不证明原生写入权。

**代码位置。** 迁移 062。

### Session 工作观察：有界读取同一份事实

**负责什么。** 会话目录、单会话快照、变化和活动都从同一份项目事实有界地读取，不启动模型、不制造事实。

**对象与状态。**

- 会话目录统一读取 owned RuntimeSession 和已登记的 external HostLink。同一真实会话去重，同一 Role 的不同实例保留；可选绑定表不能代替完整目录。
- 项目内的展示名、用途和当前或历史归类由 `SessionProfileRecord` 版本化维护，不改原生聊天标题或运行权限。没有明确归类的旧 ready 会话保持 unclassified；外部实时状态未同步时为未知。

**命令与查询。**

- `session-work` 提供目录、单会话快照、变化和分页活动，分别返回生成时间、来源观察时间、部分结果及缺项，区分项目记录、Session 自述与独立使用。引擎认不出型号、在原地打转时，会话多一个 `troubles`，见[引擎跑歪了](codex-integration.md#引擎跑歪了)。
- 单 Session 恢复读取返回配置档案、当前 gate、最多 20 条正式决定、关联队列的版本与累计预算，以及可解释的下一动作。
- `session.message.receipt` 由持久处理记录中的实际接收 actor 自署：同项目、原消息及原 Session 一致且已绑定原生 Turn 后，可在 message=processing、processing=running 时登记，不必等 Turn 结束；原有终态消息仍可补记。
- 目录与活动默认每页 50，变化最多 100；服务端限制 UTF-8 响应字节，超限显式分页或标注遗漏及详情入口。项目 attention 聚合独立于当前目录页。

**不变量与失败保证。**

- 当前工作依据具体分派、claim 或 Run；Role 拥有某任务只表示职责，不能推定同 Role 每个 Session 都已接手。成果归属按真实 Run 或人工接手的有效时间范围核对，不把转交后新承接者的交付算给旧会话。
- attempts 未读到或额度字段缺失时为未知，不得显示成零。gate 决定与普通 activity 不混为一类；分别保留 cause、操作者、理由、原 Run/inputHash、指定 retry Run 或 pin 消息及记录时间，只有同项目有权限的读取才可见。
- PostgreSQL 在源写入的同一事务追加只含引用、状态与短预览的观察变化；每项目事务计数器锁持有到提交，避免普通 identity sequence 的晚提交越过游标。读取在一个 repeatable-read 事务中取得事实和边界。变化返回有稳定身份的 invalidate，客户端合并去重后重读相关范围；不重发写入或启动模型。游标绑定项目、调用者与用途、筛选；分页期间继续保留首个观察位置，目录失效后从第一页重建，避免漏掉并发新增项。
- 活动保留正式事件的真实 `actorId` 与源讨论入口；讨论事件属于项目记录，关联到 Session 的任务上下文不能证明由该 Session 本人发言或执行。分工、方向讨论与任务沟通分别标明，讨论链接其他目标仍是关联背景，不扩展本会话的接受或执行归属。Discussion 聚合头保留变化失效记录，但不作为第二条活动重复显示同一动作；历史和首屏快照都带出这个范围说明。范围说明本身不表示数据缺失，实际截断或不可读仍以 `partial` 和具体限制标注。
- 普通消息的阻塞原因表示最近一次确认的阻塞，不随每次轮询先清空再写回。调度检查通过不代表原生资格、权限和执行槽全部通过；消息真正进入 processing 时，由 `beginDispatch` 与处理记录在同一事务清理原因。相同原因保持版本、更新时间和观察水位不变；真实阻塞变化仍正常更新。排队、原生处理与显式已读分开，观察刷新不制造接收或运行事实。
- 已读回执只证明该身份声明已读，不证明物理调用进程、处理完成或 Delivery；它不改消息与处理的状态和版本，不释放占用或预算，重复操作沿原 operation journal 恢复。排队、未绑定、`unknown` 或其他身份不能据此登记。
- 原生深度历史不进入页面轮询；token、费用和进程内存没有可靠采集时返回 null 与原因，不填 0。

**代码位置。** `packages/contracts/src/session-work.ts`、`session-observation.ts`、`session-recovery.ts`、`session-messages.ts`。

## 调度与恢复

人的消息、新 Task 和到点的日程先到 Leader；Leader 看调度板，把工作排进各业务 Session 的队伍；交付、问题和阻塞登记成通知，打包回到 Leader（DEC-045）。

[![人的消息、新 Task 和日程进入 Leader 排程，排进 Session 队伍后轮到并运行，交付验收关闭后登记通知，通知包回到 Leader](../assets/arch-scheduling.png)](../assets/arch-scheduling.html)

[打开交互图](../assets/arch-scheduling.html) · [Archify 图源](../assets/arch-scheduling.workflow.json)

### Coordinator：派发、对账与恢复

**负责什么。** 协调者消费 PostgreSQL 中 TaskStore 的当前状态和 RoleRegistry 的约定，按已授权规则选责任者，再调用 SessionRuntime；它不作知识真值或产品价值的最终裁决。

**对象与状态。** 最小运行记录保留：任务、Role、Session、派发操作 ID、预期动作、请求时间、运行时回执、最近已知状态、检查水位与下一次核对时间。业务 Task、外部同步 Sync、运行 Run 和效果 Review 各有状态，不合并成一个“完成”；各对象显示当前读回的状态、观察时间与下一责任。

**命令与查询。**

- 普通受管执行者的 `ordinary.submit` 先绑定当前 Run、Task 修订和固定结果意图；终态封存核对后才生成本轮唯一固定交付。业务操作见 [Agent CLI](../development/agent-cli.md#普通-run-本人提交与终态封存)，完整用户接力见[核心场景](../product/core-scenarios.md#场景-2业务-session-怎样接任务提交结果并带回问题)。
- 声明消费者对当前交付的 Observation 与有权者的 Task close 各自独立；返工后的旧交付或旧 `used` 不验收新修订。

**不变量与失败保证。**

- 单个协调者串行派发，租约、并发条件和失去独占后的停写行为由 PostgreSQL 约束。数据库条件更新能约束内部抢占，却不提供跨 Codex 等外部系统的恰好一次副作用。
- Run 的终态不能代替任务验收或消费者使用。原 Run 未知或仍在途时不伪造 Delivery。
- **派发超时的恢复顺序**：按操作 ID 回读 PostgreSQL 中的任务、Journal 与 outbox → 查运行时是否有对应 Session 或动作 → 需要外部协作投影时另查 connector 绑定和同步结果 → 能证实已派发则继续跟踪，能证实未派发才重发，仍不明则保留 `unknown` 并暂停重复执行。

[![派发超时后保留原操作并按层回读，查到 Run 就跟踪原 Run，确认没有就用原操作 ID 重发，查不清就保持 unknown 并交责任者](../assets/arch-unknown-recovery.png)](../assets/arch-unknown-recovery.html)

[打开交互图](../assets/arch-unknown-recovery.html) · [Archify 图源](../assets/arch-unknown-recovery.workflow.json)

- 外部投影同步成功不是默认的派发前置条件；只有任务目标明确要求远端可见或远端协作时才按判据等待。重复创建、通知和外部副作用各自需要可查询的去重依据；TaskStore 的幂等键不能替代运行时幂等。
- 重启先对账未结束动作、未复核交付和未决外部同步，之后才派发新任务。
- **通知的层次。** 通知最少区分“已请求发送、平台已接受、接收者已读或可处理、处理完成”；运行时只提供到哪一层就记录哪一层。没有投递或消费回执时保持未知，不能把请求 200 解释为受托人已醒来。对方完成后，责任者核对成果修订、检查结果和是否满足验收，再更新任务。阶段亲用另行记录，不能被技术检查通过自动替代。
- **Session 可用性。** 启动前检查必然失败的 Session（没有绑定业务身份、绑定的身份不是项目写入者、没有原生线程记录、状态不是 ready）由协调服务判为不可用；Session 存的状态仍是 ready，判断另加。所有面向派活的读取都带同一个判断：`work board`（`usable`/`unusable`）、`list sessions`（`usable`/`unusable`）、Session 目录与快照（`dispatch`）、`work acceptance` 的容量（`missingCapabilities` 里写原因码）、工作台的状态行与统筹安排的空闲统计（写“不可用 · 原因”，不算空闲）。判断本身出错或没有结果时按不可用处理（`USABILITY_UNKNOWN`），预留也拒绝（`SESSION_USABILITY_UNKNOWN`）。向不可用 Session 预留 Run 在预留时以 `SESSION_UNUSABLE` 拒绝，不产生 Run；每个需要执行的 Task 都一样（每个 Run 都启动模型），没有 Task 类型被豁免。
- **同因连续失败。** 预检失败的 Run 与被拒的预留同属一个按序的启动结果序列，同一 Session 连续三个以同一原因失败时产生一条关注项：给 Leader 一条立即级的 `session_repeated_failure`，并由协调服务给每个需求 Session（身份文件里 `senderClass` 为 `requirements` 的身份所对应的受管 Session）发一条真实的 `session.message.post`。项目里没有受管的需求 Session 时不静默丢弃：留一条 `NO_REQUIREMENTS_SESSION` 的未投递记录（`GET /session-attention` 可读，投递失败的带原因），Leader 的通知照常，用 Leader 通知的发送者发出。其间有成功的 Run 或别的原因就重新计，第四个及以后不重复。每个失败的 Run 原有的 `run_without_submission` 通知不变。

**代码位置。** `apps/coordinator/src/`；`packages/contracts/src/ordinary-run-submission.ts`；迁移 111（启动结果序列）。

### Session 队伍

**负责什么。** 每个常驻业务 Session 一条队伍，新工作追加到队尾，Leader 可以重排、插队、撤下；队伍泵推进队首一项，轮到时做执行确认。行为见 [Session 运行时](session-runtime.md#session-队伍)。

**对象与状态。**

| 对象 | 字段与语义 |
| --- | --- |
| 队伍条目 | 状态 `queued`、`suspended`、`starting`、`started`、`withdrawn`；步骤 `assign`、`confirm`、`start`；来源 `leader`、`schedule`、`rework`、`task_timing`；释放规则 `run_end`。返工条目引用产生它的失败或不用观察及 Delivery。 |
| `session_line_event` | 队伍每一步都写一条不可改的事件。 |

**命令与查询。** `line.append`（来源 `leader`、`schedule` 或 `task_timing`）、`line.move`（前移或后移一步）、`line.remove`、`line.resume` 由 Leader 发出；`line.begin`、`line.retry`、`line.advance`、`line.started`、`line.runEnded`、`line.suspend`、`line.withdrawReturned` 是队伍泵对队首的步骤，操作 ID 由条目和尝试固定，每步都能安全重放。`line.begin` 只收排在最前的一项；正在等再试能力的项不挡后面的（见[开工前试能力](session-runtime.md#开工前试能力)），其余回 `NOT_AT_HEAD`。缺能力的项在排队时就由 `line.suspend` 挂起，原因代码 `CAPABILITY_LACKING`；已经开始、换了引擎后试不成的项也挂起，原因代码 `CAPABILITY_UNTRIED`。

**不变量与失败保证。**

- 排队中的 Task 在 `task.start`、`runtime.run.reserve`、`task.assignment.set` / `release` 被拒为 `QUEUED_IN_SESSION_LINE`（队伍自己登记的操作 ID 例外）；同一 Task 重复排队为 `TASK_ALREADY_QUEUED`。
- 轮到的一项因依据待复核、依赖未满足或授权缺失而不能开始时挂起，并立即通知 Leader（`line_entry_suspended`），后面的项照常往前走。只表示“等一下”的拒绝按其操作 ID 入账；重试时为同一步登记新的 ID。
- 触发器把两种队伍事件变成通知：`entry.suspended` 挂起（立即级 `line_entry_suspended`）、`entry.returned` 执行确认被退回（汇总级 `line_confirmation_returned`）；通知的来源编号是由项目和事件序号算出的稳定 uuid，来源写成 `line:<序号>:<事件种类>`。追加、开始、结束（`entry.appended`、`entry.started`、`entry.runEnded`）是只记录事件 `line_entry_appended`、`line_entry_started`、`line_entry_ended`，见 [Leader 通知层](#leader-通知层)。

**代码位置。** `packages/contracts/src/session-line.ts`；迁移 087（队伍）、106（队伍事件通知）。

### 调度板与调度事件流

**负责什么。** 给 Leader、页面和每日评估一份调度现状的快照和按序的变化（DEC-045）。

**命令与查询。** 四个读取接口都只要项目读权限，只返回元数据（没有消息正文，也不返回 Task、Run 的正文）：

| 接口 | 返回 |
| --- | --- |
| `GET /api/projects/{id}/work-board[?brief=true]` | 快照：每个 Session 的当前工作、队伍项、能力与健康（恢复门阶段、模型服务暂停、可用与否）、就绪但没进任何队伍的 Task（归哪个组长派的写明 `squad`）、等 Leader 决定的事项、给页面用的 `graph`（节点：Leader、通知包、各 Session；在途对象；各步数量）和 `eventSeq`。有组长的组另列在 `squads`：组长是谁、等组长决定的通知有几条、是哪几条（每组最多列 30 条，条数是全的），不混进等 Leader 的里面；组长那边受阻的包，和送给以前的组长、还没处理的通知，仍列在等 Leader 的里面，写明是哪个组，因为只有 Leader 能定。简要输出不超过 6 KB。 |
| `GET .../work-board/events` | 按序号（`after`）或按时间段（`from`、`to`）读事件，可按 `category` 筛，返回 `{items, cursor, head, resetRequired, more}`；`wait` 为长轮询。 |
| `GET .../work-board/stream` | SSE。帧：`sched`（每条事件带 `id: 序号`）、`ready`、`reset`、`closed`、保活注释；用 `Last-Event-ID` 或 `after` 续传。`closed` 是服务停止时的最后一帧（`code: SHUTTING_DOWN`、`retry: true`），客户端照旧从自己的序号重连。 |
| `GET .../work-board/metrics` | 按事件计算 Task 队列等待、普通消息队列等待、Session 空转与通知纳入时间。普通消息返回各组样本数和最长样本的原事件引用，见[工作板统计的读法](../development/agent-cli.md#调度板与调度事件流)。 |

事件 `SchedEvent` 的字段：序号、时间、`category`（`notice`、`task`、`message`、`acceptance`）、`kind`、`from`、`to`、`sessionId`、`taskId`、`subject`（种类、编号、Task 标题、可打开的接口路径）、`prior`、`next`。

**不变量与失败保证。**

- 序号递增，同一项目内两个序号之间有空洞是正常的。
- `resetRequired` 表示游标早于保留期（30 天）已清理的范围，或超前于项目最新序号；调用方重读快照后从它的 `eventSeq` 继续。
- 调度事件本身不带 `level`；通知级别记在 `leader_result_notice.level`，需要分级时读通知或通知包，不从通用事件字段推断。

**代码位置。** `packages/contracts/src/work-board.ts`、`apps/coordinator/src/work-board/`；迁移 105。

### Leader 通知层

**负责什么。** 需要 Leader 处理的业务事实，由服务端引擎送到受管 Leader Session，不依赖插件、Stop Hook 或 Agent 自己记得去查（DEC-038、DEC-045）。通知以普通 Session 消息送达，所以 Leader 用 Codex 还是 Claude 运行时都走同一条路径。

**对象与状态。**

| 对象 | 字段与语义 |
| --- | --- |
| `leader_result_notice` | 每条通知固定来源事件、Task 修订和预先分配的消息与操作 ID；状态 `pending`、`linked`、`blocked`；`level` 是种类的生成列；`via_packet` 标出是否走通知包。 |
| `leader_notice_packet` | 目标 Session、项数与字节数、内容哈希、内容、状态与各时间点。包状态：`building`、`sent`、`delivered`、`seen`、`blocked`、`unknown`、`returned`、`withdrawn`、`recovered`。 |
| `leader_notice_packet_attempt` | 每次送达一行：方式 `new_turn` 或 `steer`，消息 ID 与补入账本的输入 ID 恰有其一。 |
| `leader_notice_packet_item` | 逐项状态与版本：待发 `pending`、已送入 `delivered`（读到这包的那一轮已开始）、已看到 `seen`（那一轮正常结束，只算看到）、已处理 `handled`、已撤回 `withdrawn`、未知 `unknown`。 |
| `leader_notice_packet_mode` | 每个项目的通知包开关。 |
| `leader_event_record` | 只读视图，只记录事件；每行都是别的表里不可改的事实，无新存储。 |

通知分级（`noticeLevelOf` 与数据库的生成列是同一张表，测试逐种类核对两者一致）：

| 级别 | 送达 | 种类 |
| --- | --- | --- |
| 立即 `immediate` | Leader 下一个能接收的时点就送，不等 60 秒，排在汇总项前面，同一包里也带上此刻在等的汇总项 | `acceptance_blocked`（验收安排受阻）、`run_submission_blocked`（提交受阻）、`run_without_submission`（Run 结束未提交，被叫停的 Run 除外）、`task_question`、`task_blocker`、`observation_failed`（验收观察记了失败，也包括“未使用”）、`line_entry_suspended`（Session 队伍项挂起）、`direct_dispatch_blocked`（定时直派受阻或等待过久）、`direct_circuit_open`（定时直派熔断）、`session_repeated_failure`（同一 Session 连续三次以同一预检原因失败）、`check_not_started`（流转检查项排队超时没开工）、`condition_failed_repeatedly`（同一判据反复打回）、`rework_not_converging`（来回返工没有收敛）、`review_needs_owner`（流转审核结论要使用者定）、`check_not_recorded`（检查人看过一项但没记观察）、`squad_raised`（组里报上来的，迁移 229） |
| 汇总 `digest` | 等满 60 秒进下一包 | `delivery`、`observation_used`（验收观察记了使用）、`task_todo`、`task_attention`、`line_confirmation_returned`（Session 退回执行确认）、`schedule_skips_escalated`（定时任务连续跳过），`close_ready`（关闭条件已全部满足、Task 还开着），以及较早的种类 `observation` |
| 只记录 | 不是通知，不唤醒 Leader | `run_stopped`、`attention_resolved`、`notice_withdrawn`、`line_entry_appended`、`line_entry_started`、`line_entry_ended`、`direct_dispatched`、`direct_dispatch_skipped` |

**命令与查询。**

- **入库。** 数据库触发器在源写入的同一事务里登记通知：待编排的 Task（`task_todo`）、封存的 Delivery、独立使用 Observation（按结论拆开：`used` 是 `observation_used`，`failed`、`notUsed` 是 `observation_failed`）、Task 通道里的问题与阻塞、终态却缺少本人提交的 Run、提交被封存阻断的 Run、阶段关注（`task_attention`）、验收安排受阻（`acceptance_blocked`），以及上表其余种类。普通进度、阅读、审阅和计划变化不进入。同一来源只登记一次。
- **可以关闭了（`close_ready`，迁移 189）。** 验收者往往先签 `used`、PR 后合并，合并在库里不留事件。协调服务每分钟找出“当前修订最新交付已通过、最新观察是 `used` 且已过 30 分钟、没有未结的 Run、验收接力都已满足、还开着”的 Task，先看工作索引是不是“待关闭”（在等发布或等另一个未关闭任务的不提醒），再用 `task.close` 自己的判定（含合并事实，只读，不占项目写锁）核一遍，能关的给 Leader 登记一条汇总级通知，每份交付只一条；每轮最多核 20 件，按顺序轮转，一直被拒的不会挡住别的；Task 关闭或换了修订后没送出的撤回（`CLOSE_READY_SUPERSEDED`）。系统不代关：没核的条目能否接受、“关闭后下一步”怎么安排由 Leader 判断。关闭规则不变。
- **投递。** 协调服务的通知泵（私有配置 `leaderResultNotices`，每个项目至多一个目标）把待投递通知发给 Leader。团队文件里有组长的组，本组任务上的事改发给组长：每个收件人各排各的队，谁忙都不挡别人；`level: immediate` 只管 Leader 那一份。组长的资格按当前团队文件核（Session 就绪、有 `task` 类权限、有执行和消息授权），不要决定权。包记着是哪个组的（`leader_notice_packet.squad`，Leader 的为空）。投递前逐次核对：目标已配置；技术通知者与 Leader 接收者是不同 actor，前者可写 `session`、后者另有 `session` 决定权；项目里恰有一个试行或活跃的 system Lead Role 且与配置一致；该 Role 恰有一个就绪 Session 且与配置一致；Session 执行授权与精确消息授权都在。
- **通知包开关。** 私有配置 `leaderResultNotices.packets` 默认关闭：关闭时一条通知一条消息（`via_packet` 为 false）。打开后，之后新产生的通知走通知包：通知泵每轮把开关抄进 `leader_notice_packet_mode`，由插入触发器给新通知打标；打开前已有的通知和旧通知的恢复替换件永远走旧路径。再关闭时，还没有进过任何包的通知回到旧路径；已经进过包的项仍按包处理完。出问题时改配置即可退回，不必重新发布。
- **合包条件。** 一个包把等待中的通知合成一条消息：最早一项等满 60 秒（数据库时间）、Leader 空闲（没有 Run 或消息回合在进行）、没有“可以开始”的人的消息在排队、恢复门打开时才合成。判断“有人的消息在等”与消息泵用同一个条件：缺发送者授权而受阻的消息、被 Run 停止取代而未确认的消息，消息泵自己会跳过，不算在等。每包最多 20 项、8 KB（`PACKET_BYTE_BUDGET`，数据库也限 8192 字节）：先尽量写完整行，放不下的降为摘要行，再放不下只写通知 ID；前两种都带任务现在的名字（引号里，最多 40 个字，换行并成空格），“上一轮已读到过”标记在各种写法里都保留。包里的立即项在行首标“立即·”。每包送出前沿用对通知消息的开始前检查，达到阈值或预算就不开始，交接后再继续。
- **处置。** Leader 用 `leader.notice.handle`（带通知 ID、当前版本、`handled` 或 `deferred` 与原因；延后要写“不早于”时间）处置。同一条通知进过几包的，`packetId` 说明是哪一包，不写就是最近那一包。处理后才算“已处理”；延后的项到时间后进下一包。组长定不了的用 `leader.notice.raise`（通知 ID、`packetId`、当前版本、一句话）：自己那一条记成处理了，统筹马上收到一条 `squad_raised`，带着这句话；统筹早就收到过的不写第二条，回执里说明。只有组长能用，有决定权的身份也不行。
- **读取。** `GET /api/projects/:projectId/leader-notice-packets/:packetId` 读包、各次送达和各项版本；通知读回（`work leader notices`）里每条包通知带 `viaPacket` 与 `packet`（包状态、项状态、是否读到过、处置、版本）。只记录事件读 `GET /api/projects/:projectId/leader-records?taskId=&kind=&limit=&cursor=`，`kind` 取上表任一种，按时间从旧到新续页，项目读权限即可；调度板与每日评估读这个接口。
- **按包恢复。** 恢复门关闭时受阻的包出现在 Leader 工作索引（`work-management/index?view=tasks` 的 `blockedNoticePackets`，含包编号和该做什么）。恢复要两步：先按 Session 恢复流程恢复恢复门，再执行 `request leader.notice.recover --id 包编号`（body 只写 `reason`）。之后其中的项进下一包，用新的包和新的 ID 重送并带“上一轮已读到过”标记。
- **按通知恢复。** `leader.notice.recover` 的旧形式（body 带 `expectedOperationId`、`newNoticeId`、`newMessageId`、`newOperationId` 四个不同的 ID 和 `reason`）按通知恢复被拒绝的一条一消息的通知，建立带全新 ID 的新通知，并关联原通知与原拒绝；供通知包之前已有的通知使用。

**不变量与失败保证。**

- **状态只说明到哪一步。** `linked` 只表示已保存一条受管 Session 消息；原生 Turn、Leader 是否读到、后续安排和 Task 关闭各看自己的记录。投递前核对任一不满足时通知保持 `pending` 并记下原因，不改投别处。收件人一旦固定就不自动改投；原消息操作被明确拒绝时转为 `blocked`，不以原 ID 自动重试。
- **立即级的约束。** 立即级仍受恢复门、“人的消息在排队”、Leader 正在执行（不打断）、每包 20 项与 8 KB 的约束；多于一包的立即通知排在前面、连续成包，汇总项的积压不会挡住它们。Leader 正在执行时通知先攒着。
- **至少送达一次。** 读到包的那一轮失败时，项回到待发并标“上一轮已读到过”；恢复门关闭时该包标为 `blocked`，项保持原位、不自动重试。结果未知的只读对账，不重发。
- **谁能运行包的步骤。** `leader.noticePacket.build`、`.sent`、`.observe` 只允许配置里的通知发送身份（`targets[].senderActorId`，且仍是持 `task` 类的项目成员）运行；Leader 自己、其他有 `management` 类别与决定权的身份和没配置时都被拒绝（`FORBIDDEN`），不能不经回合就把项改成已送达或已看到。`leader.notice.handle` 需要 `task` 类与决定权；组长没有决定权，也能处理、交上去发到自己会话的那一包（带 `packetId`）。按包恢复的 HTTP 入口要 `management` 类别与决定权，它执行的 `leader.noticePacket.recover` 命令还要 `task` 类与决定权；按通知恢复的入口同样要 `management` 决定权。版本过期被拒，同一操作 ID 重放不重复生效。
- **过时判断在打包事务里做。** 选入的待办通知在 `leader.noticePacket.build` 的事务内按 Task 行锁重新判断，已过时则整次打包被拒、下一轮重来；被撤回的待办必须真的已过时，并在同一事务里为 Task 的当前修订补一条新通知，每个修订最多一条。当前修订 Leader 已经复核过的不补；复核以后 Task 自己又变了，或者直接前置变了（任务、关闭、队列、交了、真用的约定或记录），那次复核就不算，照样补。页面要不要重看，按同一份名单判断。前置变了这件事本身不另发通知，只在撤回旧通知时这样判断。过时项即使这一批没有可送的也会撤回（只记“已撤回”，不建消息）；读候选时分页向后读，排在前面的过时或来源不明的项不会挡住后面的新通知。
- **人的消息先于通知包，让路要真的取消。** 包的消息还没开始而有人的消息在等，或 Leader Session 已换、通知被关闭、接收者失去资格时，通知泵用消息发送者的身份取消这条包消息；只有取消成功才把包记为“已撤回”，项回到下一包。取消被拒绝（消息版本变了、已经开始）时不记撤回，下一轮按消息的实际状态对账：已开始则记为已送入，之后失败则项带“已读到过”标记。消息泵在启动包消息前问同样的问题（Leader Session 仍是目标、通知仍开着、没有人的消息在等），所以包消息与人的消息不会互相等住。
- **对账覆盖项目所有未结束的包。** Leader 换 Session 后，旧 Session 上的包按它自己的消息状态收尾：没开始的取消并撤回，项回到候选；已读到的一轮失败则带“已读到过”标记回到候选（旧 Session 的恢复门不再拦这些项）。
- 通知由数据库触发器生成，所以批量导入业务历史同样会生成通知；迁移后的处置见[部署与迁移](deployment.md#5-迁移之后重新接入)。接线、诊断与恢复步骤见[运行接线手册](../development/runtime-operations.md#1-leader-结果通知)。

**代码位置。** `packages/contracts/src/leader-notices.ts`（`@evoloop/contracts/leader-notices`）、`leader-notice-packets.ts`；`apps/coordinator/src/leader-results/pump.ts`、`apps/coordinator/src/work-management/leader-notice-routes.ts`；迁移 046、047（通知与恢复）、054（`task_attention`）、062（`acceptance_blocked`）、089（通知包）、104（分级）、106（队伍事件）、108（定时直派）、229（组）。

### 驻留队列：领取、预算、重试与返工

**负责什么。** 本机受限的 ResidentQueue 让 Lead 明示条目顺序、依赖、理由、固定 Task 输入、owned Session、消费者、释放规则与累计 Run 预算，并采纳一个可执行版本。

**对象与状态。**

| 对象 | 字段与语义 |
| --- | --- |
| 队列 | 版本、已采纳版本、累计 Run 上限 `maxRuns`、理由、控制者。 |
| 条目 | 状态 `queued`、`held`、`claimed`、`released`；释放规则 `accepted` 或 `bounded_decision`；hold 原因 `not_adopted`、`task_changed`、`task_unavailable`、`dependency`、`session_unready`、`binding_changed`、`grant_revoked`、`occupied`、`run_in_flight`、`unknown`、`awaiting_acceptance`、`budget_exhausted`、`manual_review`。 |
| Session 恢复阶段 | `open`、`blocked`、`retrying`、`reworking`、`message_pending`、`awaiting_acceptance`。 |

**命令与查询。**

- 未领取的重排、Task 改版后的队列修订和重新采纳使用 CAS；不能只改正文便沿旧条目启动。
- `queue.claim` 在同项目事务内核当前 Task、正式绑定、精确 grant、Session ready 与原生 Thread、Task 和 Session 无在途或未知 Run，并原子记录 claim、Run 预留意图、Journal 与 outbox。
- 默认核当前通过的 Delivery、Task 关闭及要求的消费者 `used` 后释放；条目预先允许有界释放时，有权 Lead 可对无依赖后项给出释放决定，保留未完任务的下一责任。
- `queue.extendBudget` 是受控恢复中有边界的显式追加：当前登记控制者以队列版本和旧上限做 CAS，记录新上限、理由与依据，保留累计 attempts、claim 及历史决定；变更后的队列版本须重新采纳。
- `queue.retryFailed` 只针对原 claim 最新、已确认 `failed` 或 `interrupted` 的 Run，固定原失败 Run、Run 版本与 inputHash、Task 修订、Session gate 和原 claim。
- `queue.continue.rework`：已完成 retry 且原 claim 仍等待验收时，独立复核可要求同 Task 返工。依据是业务输入变更时，控制者先修订并重新封存 Task 业务输入、amend 并 readopt 队列；依据是合法问答时，固定前一 Task 通道的真实问答。随后以 `queue.continue.rework` 固定 gate 版本、最近 completed Run 的 ID、version、inputHash、active 执行配置及依据。
- `queue.release` 此刻放不了时拒绝（`QUEUE_RELEASE_NOT_YET`）且不记账；`queue.claim` 只差恢复闸时同样不记账（`QUEUE_CLAIM_NOT_YET`）。
- `queue.unhold` 只处理仍可解除的普通 hold，不越过预算耗尽或 Session recovery gate。

**不变量与失败保证。**

- 同一 Session 的后项等前项释放，另一个领取不能抢占。所有后续尝试计入同一预算；终态只结束一次 Run，不释放 Task claim。
- 已释放的有界条目不会自动开放 Session gate；有权者仍须另作 `runtime.session.recovery.resume`，记录保留该有界释放来源。依赖该条目的后项仍须真实验收并取得 `accepted` release；有界释放不能满足依赖，也不能改写原 claim 的 accepted 规则。
- 未知的原生启动或封存按原操作与 Run 对账，不能重试造成第二次外部执行。已领取或 Run 结束不能推定 Task 被消费者使用。
- **启动失败阻断。** 受管 Session 的启动失败或结果未知，会在项目事务内阻断该 Session 后续的 Run 与普通消息启动，保留失败来源、原 Task claim 和最早已排队的消息；结果未知先沿原 Run 或消息 ID 只读对账，不自动重发，也不清除失败事实。
- **重试。** retry 不改写来源 Run 的终态，也不把 `interrupted` 重新命名为 `failed`，并仍禁止 `unknown`、`completed`。业务 Task 输入未变时，新 Run 的输入仍包含原 Run 的固定输入，但会创建新的沟通通道和执行封套，因此保存并区分来源 Run/inputHash 与新 Run 实际 inputHash，不能把字节不同的两个输入称为同一 hash。每次 retry 都要求控制者复核影响、固定输入与原 claim，消耗同队列累计预算，且不自动重试。不能用继续运行、重排或新建队列擦除失败或重置用量；只有精确授权且剩余额度足够时才可形成唯一 successor；失败或未知保留原记录并再次阻断。
- retry 成功后只允许恢复原来 pin 的那条 queued 消息一次；消息完成后保持 `awaiting_acceptance`，直到原 claim 的交付、消费者使用、Task 验收与 accepted release 满足既有条件，才开放下一个启动。任何后续失败或未知都会重新阻断。
- **返工。** 项目事务只为此原 claim 的一个新 Run 进入 `reworking`，PostgreSQL 启动栅栏和 attempt 追加只认该 Run；旧失败来源、retry 决定、消息 pin 和累计预算不变。完成后回 `awaiting_acceptance`，失败或未知重回 `blocked`；其他 Task、claim、Run 或普通消息均不因返工许可开放。业务输入未改且无合法问答，或来源、身份、权限、预算、配置、采纳版本不符时，事务拒绝且不留下许可。
- 追加额度不自动解除 held 条目或派发 Run。

**代码位置。** `packages/contracts/src/queues.ts`、`packages/contracts/src/session-recovery.ts`；迁移 034（Session 恢复）。

### Task 协作通道

**负责什么。** 把执行中的问答、进度、阻塞、交接和结果固定到具体的 Task 修订与 Run 上。

**对象与状态。** 事件类型 `question`、`answer`、`progress`、`blocker`、`handoff`、`result`，固定到同项目的 TaskRevision、Run、Session 与 DocumentRevision；回执 `received`、`read`、`adopted`、`resolved` 与事件分开。受限工程动作另有请求、review 决定和实际 executor 执行回执。

**命令与查询。**

- 原 Run 已知终态后，控制者经显式 `queue.continue` 引用此前同一通道的问答，固定答复正文与 hash 进入同一 Session 的新 Run 输入。实际收件者可在新 Run 已绑定原生 Turn、正在运行或已完成时签采用回执。
- 受限工程动作的请求固定原 Run 输入 hash、精确的 repo/worktree/路径/commit/PR 范围、授权证据和到期。
- 问题、阻塞等需要 Leader 处理的事实经 [Leader 通知层](#leader-通知层)送到受管 Leader Session。

**不变量与失败保证。**

- 发出不等于读到或采用。答复若改变范围，应先按 Task 版本规则修订；原 Turn 的输入不静默 steering。
- 采用回执仍须同 Task 和 Session、完整业务输入一致且包含精确答复，不能以采用代替交付或验收。
- 批准不等于外部动作已发生；执行时再核真实 actor 与现行精确 grant，`unknown` 沿原外部操作 ID 对账。缺配置或权限即阻断，不借 controller 身份代业务执行。答复、采用、请求、批准和实际执行各有独立记录。
- 通知送到 Leader Session 不表示 Desktop 自动唤醒已实现。

**代码位置。** `packages/contracts/src/discussions.ts`（Task 消息类型与回执阶段，命令 `discussion.message.post`、`discussion.receipt.record`、`discussion.action.*`）。

### Leader 工作索引与组织元数据

**负责什么。** 给 Leader 一份按事实派生的当前 Task 与 Document 视图，以及不改 Task 四态的组织元数据（计划、依赖、处理决定）。

**对象与状态。**

- Task 投影保留四态，并从 assignment、当前 Run、当前修订的 Delivery 与使用观察、pending impact、跨 Task dependency 与 queue hold 派生阶段：`unassigned`（未分派）、`awaiting_assignment`（待接手）、`ready`（可开始）、`running`（运行中）、`awaiting_delivery`（待交付）、`awaiting_acceptance`（待验收）、`awaiting_close`、`awaiting_release`、`awaiting_prerequisite`、`awaiting_live_use`（交了，等真用）、`rework`（返工）、`blocked`（受阻）、`unknown`（未知）、`closed`、`cancelled`。
- `leader_work_change` 为 Task、Document、assignment、Run、Delivery、observation、closure、impact、queue、plan、dependency 和 Leader review 的实际变化记录持久递增序号；UUID 只保留对象身份，不作为顺序或时间水位。
- 可选的计划开始、截止、优先级和依赖来自独立元数据，不改变 Task 四态，优先级也不冒充模型排期。

**命令与查询。**

- `GET /api/projects/:projectId/work-management/index` 提供 Leader 的当前 Task 或 Document 读取，`GET .../work-management/tasks/:taskId` 以同一投影精确读取已列出的单个 Task，`GET .../work-management/changes` 以变化序号继续读取变化。
- `GET /api/projects/:projectId/orchestration/work-status` 为已分页 Task 列表补充最多 50 项的工作事实，只依赖项目读取权限和已迁移数据库，不依赖自动 Loop、controller 或原生运行时启用。普通启动和受管模式各只注册一次同一读取入口。
- 团队页的 `GET .../orchestration/status` 和 `GET .../orchestration/loops` 在自动 Loop 未配置时也保持注册，只要求项目读取权限：状态明确返回 `state: "disabled"`，循环列表返回空页，不以 404 表示未配置。任务详情每次打开都会读的 `GET .../orchestration/tasks/:id/context` 同样在未配置时返回空页（只要求项目读取权限，不检查任务是否存在）；已配置时仍由受管路由回答，任务不存在才是 404。
- `PUT /api/projects/:projectId/work-management/tasks/:taskId/plan`、`/dependencies` 和 `/review` 由具有 Task 类别与决定权者更新可选组织元数据或 Leader 处理决定，分别 CAS 当前 Task version、独立 plan/dependency version 或当前 TaskRevision。处理决定还携带调用者从 Leader index 实际读到的该 Task 变化序号；决定只记 `acknowledged` 或 `deferred`、理由、actor、operation、固定版本和该确认位置。

**不变量与失败保证。**

- 这些读取都不启动模型、泵、controller 或派发，不创建 Task、预约 Run 或改变 assignment、queue；后续安排仍走既有命令与稳定 operation ID。无派发的普通 Task 保持普通工作标签，存储读取失败明确报错，不伪装为没有工作；受管 worker 的读取范围仍由原鉴权限制。不把“没有配置”与路由缺失混为一谈。
- **待验收。** 只含声明消费者尚未对当前 Delivery 给出结论的 Task。声明的消费者已对当前 Delivery 记 `used` 后，Task 仍是进行中（结论不等于关闭），但转入互斥的三类之一：`awaiting_release`（当前修订的跟进有发布交接，或在等发布者）、`awaiting_prerequisite`（跟进在等另一个仍未关闭、未取消的 Task，投影的 `waitingTask` 给出它的 ID 与当前状态）、`awaiting_close`（其余，由跟进写明的关闭责任者，没写则项目 Leader）。它所等的前置 Task 一旦已关闭或取消，就不再是下一责任，归入 `awaiting_close`。交付的技术结果记为 `failed`、但声明的消费者已对这份交付记 `used` 的，同样按上面三类分，不算 `rework`：消费者的结论已定了验收，不欠作者返工；`nextAction` 另写这份交付的技术结果是 failed、关不掉（`task.close` 拒绝技术结果为 failed 的当前交付），要作者重新登记一份通过的交付、使用方再重签。没人签 `used`、别人签 `used`、或消费者判 `notUsed`／`failed` 的 failed 交付仍是 `rework`。
- **返工。** 声明消费者对当前 Delivery 的最新结论是 `notUsed` 或 `failed` 时，Task 是返工（`rework`），不是待验收：下一步是作者返工并重新交付，下一责任是作者 Role，`nextAction` 与投影的 `consumerAnswer`（`notUsed`/`failed`，其他情况为 null）说明这是验收者的结论，时间线的阶段同为返工。以**最新**结论为准（`used` 之后又 `notUsed` 按 `notUsed`，反之按 `used`）；作者重新交付后，新的当前 Delivery 还没有结论，Task 回到待验收。别人而非声明消费者签的结论不算。
- 阶段计数与列表是同一个分类，类别互斥且合计等于总数。时间线的阶段区间仍按事实记录，不改写。
- **等真用。** `used` 档的 Task 有算数的“交了”、还没有好的真用记录时是 `awaiting_live_use`，下一责任是约定的真用人，没约定是项目 Leader（去约定）；有 `bad` 记录是 `rework`。见[真用过和验收条目](#真用过和验收条目)。
- 声明了完成边界（`delivered` 或 `merged`）的 Task 签过 `used` 后不等发布：跟进里有发布交接或在等发布者，也归入 `awaiting_close`，由 Leader 关闭，发布后的正式核验另建 Task（DEC-050）。
- 投影同时给出当前 Task version/revision 与该 Task 自己的 `workChangeSequence`。创建与当前业务变化分别取首个和当前 TaskRevision 时间；“最近进展”另取该 Task 直接关联的持久 `leader_work_change` 事件，返回事件类别、名称、对象、序号和发生时间，没有可靠事件时为空，不能把 `businessChangedAt` 改名冒充业务事件。实际开始取首个 `run.bound` 事件，完成只取当前 TaskRevision 的 closure 时间。闭包或正常交付推进 TaskRevision 时，当前有效 Delivery 的 `runId` 仍保留其来源 Run；重新打开后的旧 closure、Delivery 和 Run 不会挂到新轮次。
- 依赖只有在前置 Task 的当前 revision 已 closure，或同一 revision 的队列 claim 已 accepted release 时满足。依赖替换在同项目事务内拒绝不存在对象、自依赖和 cycle；计划拒绝截止早于计划开始。
- 相关写入在同一项目事务锁下分配并提交序号，后来的序号不能越过更早的未提交写入先行提交。Task 与 Document 的派生阶段、状态排序和 `LIMIT/OFFSET` 在 PostgreSQL 内完成，只返回当前页；总数和分类计数在同快照内单独聚合。分页位置绑定当前变化序号与数字偏移，期间出现新变化即 `WORK_INDEX_CHANGED`，必须从首页重读。
- 处理决定的变化序号在同一项目事务锁内与最新同 Task 序号比较，不匹配返回 `WORK_INDEX_CHANGED`，不能用写入时的最新值替调用者补确认。暂缓不写成 Task 取消；之后出现的 plan、dependency、assignment、Run、Delivery、观察、impact、queue 或 Task 修订变化会使旧决定退出当前摘要，需要重新核对。
- plan、dependencies、review 三项都写 operation journal 与单调变化记录，同 operation、actor、正文重放返回已提交结果，改变正文则冲突。该元数据不改 Task 四态、依据、Run 或验收事实，也不产生外部 outbox 投影。
- Document 列表投影分别保留 current、adopted、draft/published/archived 和来源 Task 关系，旧记录没有可核历史时间时显示未知。

**代码位置。** `packages/contracts/src/work-index.ts`、`packages/contracts/src/orchestration.ts`；`apps/coordinator/src/work-management/`；迁移 042（Leader 工作索引）。

### 阶段等待由事实推导

**负责什么。** 一项进行中的 Task 现在停在哪个阶段、在等谁，不另设一个可编辑的状态，而由已有事实推导：Task 修订、assignment 与接手、Run 预留与原生活动、本人提交、Delivery、Observation、closure 和明确的发布交接。

**对象与状态。** 各段从哪条记录取时间：

| 业务含义 | 原记录 | 计算和缺口 |
| --- | --- | --- |
| 创建、进入待办 | 首个 Task 修订的 `created_at` | 当前无独立发布动作；此时间显示为“创建/进入待办”，不能称为代码上线。旧记录缺首修订则未知。 |
| 下发、接手 | Task assignment 历史的 `updated_at` 与 `ack.at` | 每次分派单独成段；待接手从本次分派算至本人确认，尚未确认以观察时间作临时终点。旧 assignment 被替代时结束原段。 |
| Run 预留、执行和结束 | 同一 Task 的 runtime Run `created_at`、终态事件和原生 Turn 观察 | 预留不等于原生开始。仅精确绑定该 Task/Run 的活动可显示为执行活动；Session 上其他 Task 的工具和消息不可归属。缺原生开始证据时显示预留，不补造执行起点。 |
| 作者提交、封存 | ordinary submission 的 `created_at_utc`，Delivery 的 `created_at` 与 `run_id` | 提交后等待封存从 submission 开始；Delivery 必须属于同一 Task 和正确修订，候选交付不等于使用。失败的旧提交和 Delivery 留在原轮。 |
| 独立使用、验收 | Observation 的 `created_at`、结果、消费者及所指 Delivery | 当前 Delivery 后等待验收，失败/未使用进入返工或待决定。重复暂缓评审无新依据时只记审计，不重置有效推进。 |
| 成果发布 | 明确的发布交接与外部固定证据 | 代码合并、服务部署、研究报告发布分别记其实际来源；没有结构化记录就显示未知，不根据 PR 文字或 Task 更新时间猜。 |
| 关闭、重开 | closure `created_at` 与后续 Task 修订 | 首次和每轮保留；关闭总历时从首修订算到该次 closure，重开再形成新轮。并行等待区间不能相加冒充总历时。 |
| 最近有效推进 | 精确 Task 的 assignment 接手、固定里程碑、提交、Delivery、独立使用结果变化、解除阻塞或阶段交接 | 展示事件类型、原对象和时间。 |
| 最近执行活动与观测新鲜度 | 当前 Task/Run 的原生公开活动与运行观察时间 | 两者与业务进展分开。原生数据不可读时为未知/过期；传输存活不能证明进展。 |

各阶段有试行的关注门槛。它们是核查用的初值，不是从少量样本推断的正常工期：

| 阶段或信号 | 初始检查门槛 | 避免误报的条件 |
| --- | --- | --- |
| 就绪未派（待开始且没有分派） | 2 小时 | 依赖未完成（阶段为“阻断”）、被明确标为等待某条件且检查点未到、已分派的 Task 不提醒；被依赖阻断过的 Task 从最后一个依赖被满足的时刻起算（依赖经验收关闭的取关闭时间，经驻留队列验收释放的取该释放的 `released_at`，两者都有取先到的），创建时间和被阻断的时长不计入；夜里同样提醒；派出后该项结案，再次回到未分派后从新的起点重新计时。 |
| 返工待重交 | 2 小时 | 失败的 Run、未使用或失败的观察要求原作者重交；有明确的等待检查点时不催。 |
| 已下发待确认 | 4 小时 | assignment 被替换或 Task 已结束时结案。 |
| 已确认待启动 | 2 小时 | 有对应 Run 预留但原生未开始时显示“核启动”，不称挂死。 |
| 执行中无有效推进 | 8 小时 | 若有当前 Run 的新活动，提示“有活动、成果待核”，不称停止；里程碑须有新依据。 |
| 当前 Run 观察中断 | 30 分钟 | 仅对在途 Run；短暂传播和服务暂时不可读单列，先核原操作。 |
| 提交待封存 | 1 小时 | 已知封存阻塞和结果未知分别展示原原因，不重发。 |
| Delivery 待独立验收 | 8 小时 | 明确的合理等待且下次检查点未到时不催促。 |
| 已具发布责任且待发布 | 24 小时 | 只在有明确交接记录及发布责任时启用，不以普通 Delivery 自动推断。 |
| 依赖或等待输入 | 下次检查点 | 记录责任、原因与时刻；超过检查点只提示核查，不自动解除依赖。 |

**命令与查询。** 项目默认值和单 Task 检查点都经正式命令修订并留历史：`task.attention.thresholds.set`、`task.attention.followUp.set`（表 `task_attention_threshold`、`task_attention_follow_up` 及其修订表）；关注项用 `task.attention.resolve` 处置。读取命令、跟进命令与截图见[运行接线手册](../development/runtime-operations.md#5-阶段关注)。

**不变量与失败保证。**

- 每段的起止都带来源；无法从事实确定的段落或等待方（执行 Session、消费者、Leader、发布维护者、用户或依赖 Task）显示为未知，不补造。
- “最近有效推进”只认真实的业务进展：接手、固定里程碑、提交、Delivery、独立使用结果、解除阻塞或阶段交接。心跳、页面刷新、重复读取、无新依据的延期和工具噪声不重置计时；原生执行活动与观测新鲜度另列，不冒充业务进展。
- 发布交接改指另一产物或责任人时，当前等待取交接的最新修订；新交接追认的就绪时间早于旧记录时，当前责任从新修订的保存时间起算，旧交接留在历史。
- 同一 Task、阶段、来源和检查窗口只形成一条持久关注项（`task_attention_item`，同一信号同时只开一项），冷却后仍未处理可沿同一项升级，变化记入不可变的 `task_attention_item_event`。阶段变化或新的有证进展可以解决旧项，历史不删除。
- **约好的复查时间过了。** 跟进记录写了等待方和下次检查时间（`nextCheckAt`），到时间还没有新的跟进时：
  - 给等的那一方的 Session 发一条普通消息，写明任务、约定时间和当时的记录。每个跟进版本只发一次，消息编号由任务和跟进版本算出。等待方写的是会话编号时发给那个会话；写的是身份时，先找当前团队里它的 `primary` 席（没写就第一席），再找需求身份的受管会话。
  - 送不到或不该送时不发，原因记在关注项 `evidence.reminder` 里：`NO_MANAGED_SESSION`（没有受管会话）、`SESSION_NOT_READY`、`LEADER_NOTICE`（等的就是 Leader）、`USER_OUTSIDE`、`TASK_WAIT`。
  - Leader 在到点时照旧收到关注项通知；再过 4 小时仍没有新的跟进或阶段变化，同一项升为 `urgent`（`NEXT_CHECKPOINT_MISSED`），Leader 再收到一条。之后不再重复，直到 Leader 记下新的跟进。
  - 关注项关闭时，还没开始处理的提醒消息一起撤回。
- 关注项的升级只通知原 Leader（通知类型 `task_attention`），从不自动取消、重试或关闭 Run，也不重置预算。当前 Run 的原生观测暂时未知时，关注项保持打开，待发通知和已排队未开始的消息暂缓；同一来源恢复为触发状态后，沿原通知、消息和操作继续。Task 修订、阶段、来源改变或门槛明确关闭等确证失效后，才处置未开始的提醒；原生启动事务内会再核一次当前性，已开始的消息保留原处理历史。

**代码位置。** `packages/contracts/src/task-attention.ts`、`packages/contracts/src/stage-projection.ts`；迁移 054。

## 日程

### ScheduleStore 与触发实例

**负责什么。** 日程回答“何时、为何检查或做事”，具体工作仍进入同一 TaskStore，不由定时器另建一套执行权威。日程定义及触发实例以 PostgreSQL 为权威。

**对象与状态。**

| 对象 | 身份与语义 |
| --- | --- |
| Schedule | 稳定 `scheduleId`、项目、责任 Role、目标或任务模板、一次性时点或重复规则、IANA 时区、有效期、启停状态、修订、授权与资源范围、错过策略、重叠策略与再看或结束条件。 |
| Occurrence | 一次计划时点的触发实例，关联 `scheduleId`、定义修订、计划 UTC 时点、实际观察时间及任务 ID。相同 `scheduleId + plannedAt` 对应同一稳定触发键，修订号作为被观察基线，避免仅改描述就重复执行相同时点。 |
| 运行记录 | 到期水位、创建任务意图及回执、是否跳过或汇总、关联 Run、`unknown` 与对账结果；保存在 PostgreSQL Journal，仅用于恢复，不替代 Task、Schedule 主数据。 |

**命令与查询。** 触发流程：读现行有效日程 → 按时区计算到期 → 核定义修订、授权、积压和在途实例 → 记录稳定触发意图 → 创建或关联独立任务 → 按同一接受和派发规则推进。已授权的重复常规工作可沿用模板判据；运行中发现的新功能需求仍走提议判断。

**不变量与失败保证。**

- 触发本身不授权开始 Task；定时器响起不等于 `SessionRuntime.run`。周期完成不能反复覆盖同一任务行，每次的产物和成本可查。
- 错过规则明确选择跳过、只补最近一次、汇总或有上限地补跑；禁止停机很久后无限补发。重叠规则明确选择等待、合并或已验证可并行，默认同一逻辑任务串行。没有新事实时，轻量检查只记录检查水位和“无需动作”；真正派发了检查工作就保留相应任务与运行记录，不能删掉无发现或失败的运行来美化成本。
- 日程变更先核对旧修订尚未派发的实例；暂停默认只禁止后续触发，已运行任务按各自合同处理。要停止在途工作需显式产生停止操作并核实际结果。恢复或改时间后重算下一时点；重复事件、时钟回拨和重启不得仅凭触发次数新建工作。
- 创建任务结果未知时先按稳定操作键查 PostgreSQL 事务记录；外部投影不明时再查 connector 绑定并对账，无法排除已有外部副作用就保留 `unknown`；没有跨系统恰好一次保证。
- 计划触发和 Codex 桌面产品自动化分别有宿主。只有一个自动调度权威，不同时为同一日程注册两套定时器。见[定时产品行为](../product/core-scenarios.md)和 [Codex 映射](codex-integration.md)。

**代码位置。** `packages/contracts/src/scheduling.ts`（`ScheduleStore`）。

### 可选的受管目标

**负责什么。** 让日程到点产生的 todo 成为指定受管循环的认知来源。

**命令与查询。** 新日程修订的 `template.managedTarget` 可显式指定 `{loopId, stageId}`。不设置时仍只产生普通 todo；已有日程和修订不被自动绑定或回填。

**不变量与失败保证。**

- 目标必须是同项目的既有 Loop 和 active Stage；Stage 须属于 Loop 的 Goal，且 Loop 已明确限定同一个 Stage；受管 runner 不执行未限定 Stage 的 Goal 级 Loop。模板责任者须匹配已授权的业务职责。显式 Loop 避免同一 Goal/Stage 的多个循环重复消费。目标引用不授予新的运行权限。
- 物化事务重新核对目标，将该修订的 Stage 写入所创建 Task 的提议记录，保留原 UTC 实例键、Task、操作和事件身份。失效不能退化为无 Stage 待办或换一个 Loop；原因须可查。
- `schedule.task.todo` 只有在 created occurrence、不可变日程修订、applied occurrence 操作、固定 Task 修订及目标范围一致时才成为该 Loop 的认知来源。裸 outbox 标签或同范围另一 Loop 不能获得派发权。
- 认知先核当前状态，需要执行时复用该业务 todo，沿现有同源 next_action、child 请求、预算、版本和 runtime grant 推进。周期来源不属于独立消费者观察，无须伪造另一作者；来源可信来自实例与操作证明，实际使用仍单独观察。

| 变化 | 既有工作与后续触发 |
| --- | --- |
| Schedule pause/stop | 不再物化新实例；已创建 Task、在途 Run 和原操作保留，不自动取消。 |
| Loop paused | Schedule 可继续产生 todo，持久来源待恢复后处理；不启动新的 child。 |
| Loop stopped、Stage 不再 active 或授权失效 | 不自动换目标或放宽职责；保留任务及可核原因，修订配置后按原身份核对。 |
| 同修订排队、随后修订日程 | 同修订在前次结束后按原 UTC 键处理；旧 queued 不自动套用新目标，仍保留待复核限制。 |
| 重复 tick、重启或结果未知 | 复用原 occurrence/操作并去重；`unknown` 先按原 Run/Dispatch 对账，下一次到期不是重跑许可。 |

**代码位置。** `packages/contracts/src/scheduling.ts`。

### 定时直派

**负责什么。** 日程到点生成的 Task 默认交 Leader（进汇总的“待分诊”）。给日程设**分发策略**后可以直接进某个常驻 Session 的队伍，不经 Leader 排期（DEC-045）。

**对象与状态。**

| 对象 | 字段与语义 |
| --- | --- |
| 分发策略 | `mode`=`leader`/`direct`；状态 `active`、`paused`、`revoked`、`circuit_open`；等待上限分钟数（默认 120）；每日运行预算（可空）；设为 `direct` 时记下此刻日程的 Task 模板，和 Role 上次点过头的那一版修订（没有就记当前修订）。 |
| 直派名单 | 某个 Role 的最多 20 个该 Role 的 Session，按偏好顺序。 |
| 派发意图 `schedule_dispatch_log` | 状态 `pending`、`dispatched`、`fell_back`、`skipped`；记模板哈希、Role 修订、等待上限、原因和各时间点。 |

**命令与查询。**

- 命令都要 `management` 类别与决定权：`schedule.dispatch.set`（设分发策略）、`schedule.directList.set`（按偏好顺序整体替换某个 Role 的直派名单）、`schedule.directEntry.withdraw`（把一个定时项从队伍撤下，必须选 `cancel` 取消 Task 或 `to_leader` 交 Leader，这时才补上它没发过的“待分诊”）。
- **到点。** 同一事务里生成 occurrence、Task 和一行 `pending` 派发意图，并关掉这一个 Task 的待分诊通知（`schedule_direct_intent`）。之后服务进程内的派发主体（`ScheduleDirectDispatcher`，随日程泵运行；重启后也会做完所有 `pending`）选 Session：**先空闲的，再队伍最短的，一样长按名单顺序**，另可由 `sessionAuthorized` 再核私有配置里的执行授权；选定后用 `line.append`（来源 `schedule`）追加到队尾。
- **只读观测。** 项目读权限可读三块事实：`GET /api/projects/:projectId/schedules/:id/dispatch` 返回当前策略，尚未配置时明确为 `null`；`GET /api/projects/:projectId/roles/:id/direct-list` 返回 Role 的有序 Session 名单与版本；`GET /api/projects/:projectId/schedules/:id/dispatches?limit=&cursor=` 按 `plannedAtUtc` 从旧到新分页返回 `plannedAtUtc`、`state`、`reason`、`taskId`、`sessionId`、`entryId`、`decidedAt`、`dispatchedAt`、`escalatedAt`。`plannedAtUtc` 与同日程 occurrence 的时间相同；分页游标只属于发出它的项目与日程。CLI 对应 `read schedule --dispatch|--dispatches` 与 `read role --direct-list`。
- **例行健康读取。** `GET /api/projects/:projectId/routine-health`（项目成员只读，契约 `@evoloop/contracts/routine-health`）一次返回全部日程与定时任务系列的上次触发、连续跳过、下次时间、逾期标记，由 `PgRoutineHealth` 的一条查询和 `buildRoutineHealth` 推算，不落库；逾期是核对水位落后一个周期加 30 分钟且没有触发记录。每个日程另给 `recent`：最近 7 次触发记录，旧的在前，各带计划时刻、观察时刻、结果（`created`／`queued`／`skipped`）和它开出的任务现在的状态；一次都没有是空的。定时任务系列不带这一格：它最近开出的 100 次在 `GET …/tasks/:taskId/timing` 的 `occurrences`，漏过的只有总数 `skippedTotal`。更早的读 `GET …/schedules/:scheduleId/occurrences`，超过 1000 条会报 `RESULT_TOO_LARGE`。旁边的 `outside` 是电脑自己定时跑的那些，见[服务外面定时的活](outside-schedules.md)。

**不变量与失败保证。**

- **候选必须通过同一套预检。** 派发主体对候选 Session 核：就绪、恢复门打开、执行配置没有被拒或未知、队首没有挂起的项、不是控制者自己的 Session，以及**签名身份**（与队伍泵用同一个 `resolveLineRecipient`：同一 Role 有多个在线 Session 时必须有该 Session 自己的 `runtime.materialCli`，身份须是当前项目成员且至少可写一类对象）。“控制者自己的 Session”也用这个业务身份判断，不能使用创建 Session 的 `runtime_session.actor_id`。
- **执行授权每次重读。** 每次到点，派发主体对每个候选 Session 重新读一次私有配置（`sessionDenial`），确认它就绪，且配置里有它的 Role 在其授权范围、工作目录与沙箱下的运行时执行授权（`runtime.run.reserve` 随后要用的那份），工作目录被允许；没有授权的 Session 被跳过。直派授权 = 日程原有的授权范围 + 分发策略的状态，撤权 = 把策略设为 `revoked`；没有单独的直派配置段。
- **都不通过就退回 Leader。** 没有任何候选通过或追加被拒时，Task 回到 Leader：补发待分诊，并发立即级 `direct_dispatch_blocked`，不会只留下一个挂起的队伍项。原因取名单里第一个被拒的 Session 的，写在日志和通知的来源里：`NOT_AVAILABLE:<SESSION_NOT_READY|RECOVERY_GATE_CLOSED|EXECUTION_PROFILE_UNAVAILABLE|HEAD_SUSPENDED|CONTROLLER_SESSION>`、`NOT_AUTHORIZED:<NO_EXECUTION_GRANT|…>`（另有 `RUNTIME_NOT_ENABLED`、`CWD_NOT_ALLOWED`、`SESSION_NOT_READY`）、`RECIPIENT_UNAVAILABLE:<…>`、`DIRECT_LIST_EMPTY`。
- **退回交 Leader 的情形。** 日程模板改了（修订时触发器立刻把策略改成 `leader`，原因 `TEMPLATE_CHANGED`）、Role 照着做的文字变了（下一次到点时 `ROLE_BINDING_CHANGED`）、策略被设为暂停或撤权，到点的 Task 都走 Leader 的待分诊。Role 比的是上次点过头的那版写了什么，不比版本号：还没点头的修订（待定、先放着）、绑一个新会话、继续试行，都照旧直派；批准直派时记的也是点过头的那一版。正在退场、或者从没点过头的 Role，到点不生成 Task，日程泵报错，走不到这一步。已经退回的不会自己变回直派，要再批准一次。
- **防失控。** 每日运行预算按日程时区的日历日计，用完则本次跳过并记录（`DAILY_BUDGET`，只记录事件 `direct_dispatch_skipped`，不发通知）；上一次还没关闭则本次跳过（`PREVIOUS_STILL_OPEN`），连续 2 次跳过发汇总级的 `schedule_skips_escalated`；直派队伍项的 Run 连续 2 次失败（`failed`/`interrupted`；被请求停止的和完成的不计，完成会清零）熔断：策略改成 `leader`、状态 `circuit_open`，发立即级的 `direct_circuit_open`，重新批准（再设 `direct`）才清除；已进队伍的 Task 在队伍里等过等待上限，发一次 `direct_dispatch_blocked`。
- **Leader 知情。** 直派的 Task 不发待分诊；`direct_dispatched`（已直派）和 `direct_dispatch_skipped`（本次跳过）是只记录事件，读 `/leader-records`。
- **定时项的撤下。** 普通的 `line.remove` 对定时项一律拒绝（`SCHEDULE_CHOICE_REQUIRED`）。
- **清理过期占位。** 已取消或已关闭的定时 Task 的队伍项（挂起或已开始的队首会让该 Session 永远不能再直派）由 `schedule.directEntry.withdraw` 清理（Task 已关闭时只清条目，不再取消 Task），派发主体每轮也自动清理，并且选 Session 时不把这类条目算作队伍长度或挂起的队首。已开始且 Run 已结束的队伍项是做完的工作：不算队伍长度，也不会被当作过期占位去清理（按现行约束它本来就不能被移除）。清理按（追加时间、条目编号）分页读完所有过期占位，不会被固定的第一页挡住真正的挂起队首；清理被拒绝时不静默：带条目、原因、操作报错，并在队伍事件里记一条 `entry.cleanupFailed`（同一失败只记一次，每轮重试不重复刷屏）。清理不会让已发生的直派不再计入每日预算。
- **现有边界。** `line.append` 仍按 `management` 类别与决定权的服务端检查，不限定只有派发主体能追加；分发策略只支持日程。执行授权按 Session 自己的授权范围检查，日程的授权范围由日程泵既有的 grant 检查负责，两者没有合成一次检查。
- **一条出错不耽误别的。** 一条日程出错（例如它的职责正在退场，生成不了 Task），同一轮里别的日程、已经生成的 Task 的直派、每日任务和后面的授权都照旧做完，这一轮最后仍报出错（[状态怎么写](../development/local-run.md)）。

**代码位置。** `packages/contracts/src/schedule-dispatch.ts`、`packages/contracts/src/routine-health.ts`；`apps/coordinator/src/scheduling/direct-dispatch.ts`；迁移 108、223。

### 普通 Task 的一次与每日复制

**负责什么。** 用户可以直接给一条普通 Task 设一个执行时点，并可选每天重复。它复用 Schedule 的时区计算与去重算法，但系列本身有自己的单一权威，Task 详情和总览都读它，不要求用户另外维护一份 Schedule 模板。

**对象与状态。**

| 记录 | 回答什么 |
| --- | --- |
| `task_timing_series` 与 `task_timing_series_revision` | 一个系列以首个 Task 为根；修订保存时区、`none`/`daily`、执行时点、未来有效的要求模板、启停状态与修订理由。同一系列只有一个当前修订。 |
| `task_timing_occurrence` 与其修订 | 每个有效时点以 `(project, series, plannedAtUtc)` 唯一，关联本次生成的 Task 和前一份 Task。尚未生成的时点改期时先记旧新两个时点；已生成或已开始的工作不改写。 |
| `task_timing` | 每份 Task 属于哪个系列的哪个时点。 |

**命令与查询。**

- `task.create` 的 `timing` 与 `task.timing.set` 设置时点；`task.timing.stop` 停止系列。`executeAtUtc` 是以 Z 结尾的 UTC 时间；不带毫秒的写法（如 `2026-11-12T04:00:00Z`）在命令入口被接受，并按规范形式 `2026-11-12T04:00:00.000Z` 保存。
- `GET /api/projects/:projectId/task-timings?limit=&cursor=` 按最近变更倒序、分页返回本项目的系列摘要：系列名、一次或每日、时区、约定时点、下一未物化时点、系列状态（含已停止）、已产生份数与漏过数，以及最近产生的 Task 及其状态。没有执行时间的 Task 不在其中；它只读，不创建、修改或停止任何系列。日程页的“定时任务”一栏读它，单个 Task 读 `tasks/:id/timing`。

**不变量与失败保证。**

- 格式或时区、重复规则不合法时返回 `INVALID_TASK_TIMING`（不是冲突），信息给出示例。
- **首个时点只释放原 Task。** 后续每个时点新建一条普通 todo Task，有自己的 ID、主正文修订和历史；复制的是系列当前的“未来有效要求”，不从旧副本递归取正文。分派、Run、Delivery、观察、关闭和成本都不复制，每份 Task 独立产生。
- **复制前重核资格。** 物化在同一事务里重核授权、owner Role、Stage、消费者与验收要求、可读材料和系列版本；任一失效就保留原记录并给出原因，交 Leader 处理，不降级成无 Stage、无消费者或弱验收的 Task。
- **与核心写入同一锁序。** 每次物化只处理一个项目，事务开头先取核心写入用的项目锁，再锁系列行、共享锁住要重核的关联对象、插入新 Task；否则它与修订同一份关联 Document 的核心写入会互相等待，出现 `40P01`。代价是物化与该项目的核心写入串行。
- **漏时与串行。** 只补最近一个漏掉的时点并记下漏掉的数量；除 Leader 自己的定时外，每份每日任务到点都登记派发意图。后台按系列授权人的管理决定权把它排进负责会话的队伍，沿用队首确认和 Run 预留流程。会话忙时等待；上一份 Run 结束后即可开工，上一份的交付和关闭各自办理。
- **停止只停未来。** 停止系列后不再生成新的时点，已生成和在途的 Task 不受影响，下一时点显示为空。
- **授权。** 私有配置 `scheduling.taskTimingGrants` 按项目、业务 actor 和 owner Role 授权每日重复；它不能创建旧 Schedule，也不授予 Session 或 Run 的执行资格。一次性时点和停止系列不需要这项授权。授权配置与时间读取见[运行接线手册](../development/runtime-operations.md#4-普通-task-的每日复制)；逐字段的复制、重建与阻断分析见[实施前分析](../references/task-timing-copy-design.md)。

**代码位置。** `packages/contracts/src/task-timing.ts`、`packages/adapter-postgres/src/task-timing.ts`；迁移 057（系列与时点）、134（`task_timing_dispatch`，每日时点的派发意图）、219（待定修订时照旧自动排队）。

## 受管循环与分工

### 受管循环：缺口、恢复与预算

**负责什么。** 受管自动循环（Loop）在范围、预算和暂停条件内，把终态的运行结果变成下一轮认知工作，并在出错时留下可核的来源。

**对象与状态。** Loop 有 `paused`、`active`、`stopped` 状态和版本；累计 `dispatchCount`、策略与事件历史。`dispatch.gap` 是已确认终态、却没有 worker 署名提交或决定的运行。

**命令与查询。**

- `loop.enroll` 可选以 paused 状态登记，再由原有声明命令以 Loop CAS 固定材料，最后通过原有 `loop.state active` 开始，用于后台 runner 已运行时给首次认知固定 trace。省略初态仍为 active，历史操作摘要与预算不变。
- `loop.resumeWaiting` 将解除阻塞作为有权控制者的新意图，以当前 Loop 版本 CAS 追加 `waiting.resumed`。固定 Issue、bootstrap 同 Task 研究与普通业务结果返工是互斥的来源模式。业务模式携 `businessRecovery.expectedTaskVersion` 和 `basisSetId`，只接受同 Loop 中已正式结算且原生结果确定的业务 `worker.outcome`，其原认知父派发和随后 waiting 认知的来源链须可核。
- `loop.extendBudget`：原登记控制者须有 `management` 类别与决定权，按当前 Loop 版本及旧上限 CAS、只增加一个 Run，并提供依据与理由；仅 paused、无未结派发和在途或未知 Run 时允许。同项目事务保持原累计 `dispatchCount`、策略与历史，追加 `loop.budgetExtended`。

**不变量与失败保证。**

- 暂停中的 runner 不建立新的 Task、Dispatch 或 Run。
- `dispatch.gap` 是新的调查来源：在原 Loop 的范围、预算、暂停和来源去重条件内生成一轮新的认知工作；若恢复认知自己又缺提交，则保留新缺口，停止连续自动恢复，待核因后显式处理。旧 Run、失败与缺少交付的事实保留，不由控制者补签。未知 Run、未知封存副作用仍按原身份对账，不能走新运行重试分支。独立消费者观察可证明使用效果，但不是每个认知行动的全局审批门槛。
- 原 waiting Decision、终态 Run 与失败历史不改写。操作签名摘要、Dispatch、Run 和来源投影相互匹配，不能仅凭事件文字构造新来源。
- 业务恢复固定同 Goal/active Stage 下原责任者的当前 todo Task 和 sealed basis，且无后续派发或在途、未知 Run；现行动态 binding/policy/template 或既有精确静态授权仍须有效，不借历史 binding 回退到静态授权。来源接纳、派发请求和开始前重验这些条件；后来改版不会悄悄替换已登记的修订。
- 原 Task 需补输入时先经普通依据重选保存新修订，执行者仍按新 Run 的固定原件权限亲自读取，恢复事件不携正文来绕过读取围栏。恢复本身不增加原件权限；新认知沿既有规则读取同 Goal/Stage 内获准 Task 的当前固定主正文、依据及获准规划候选，每次须指向明确修订并通过当前授权检查。这不等于材料已成为认知 Run 自身的执行依据，也不证明实际读取或采用。
- 同 Task 研究或业务恢复可在 paused 状态登记但不派发，stopped 拒绝；每个 Decision 最多解除一次。恢复命令不扩预算，后续各新 Dispatch 独立计数，实际返工、独立使用与结束仍另行验收。
- 追加预算不产生来源派发或自动恢复。原操作去重，异载荷冲突；这项有限命令不授予 worker 自行增额或跨 Loop 转移预算的权限，实际成本决定仍须在相应授权范围内。
- 请求派发时的 TaskVersion 与实际 Run 的固定 TaskRevision 分别保存：自动准备、正文固定和开始会推进版本，不能假定两者相等。恢复读取须核对原请求范围与实际 Run 输入；新认知只因自身已接收的有效缺口获得原 Run、实际固定 Task 修订及其必要原件的读取权限，不借此获得原任务后来的正文或所有历史运行。旧格式缺口从不可变操作结果及原 Dispatch/Run 绑定还原，证据缺失时不猜测。

**代码位置。** `packages/contracts/src/orchestration.ts`；`apps/coordinator/src/`。

### 认知研究的 trace 材料

**负责什么。** 让受管认知研究按声明好的固定材料读取以往的运行。

**对象与状态。** 非 worker reviewer 显式声明在当前 active Loop 的 trace 材料：单个来源 Task 的固定修订、最多十个当前正式 Run decision。Loop 只持有当前声明指针，事件和操作记录保持不可变。正式 reference decision 有可空的结构化出处，旧行保持 NULL、不回填，因为原固定列及不可变触发器不能安全承载后来软件继承的授权依据。

**不变量与失败保证。**

- 服务端解析终态 Run 的固定输入、Task 修订与 slot，核当前来源 grant。
- controller 创建真实认知 Task 后，以软件创建回执和确定 ID 证明目标来源，在同一 PostgreSQL 引用事务内经窄权限 resolver 把逐项 Run 复制成正式引用，并随 Task 修订递进。
- 完整快照、当前声明及原声明者实时的 `management` 类别与决定权凭据在派发时重验，复制与 worker 新的 trace GET 同样重验；同项目其他 owner 不代替原声明者。worker 的 trace GET 再核其自身 Run 的固定 Task 修订、声明当前性、来源 slot、Session 类别与范围及 grant。
- 直接由 reviewer 正式采纳、没有自动继承出处的既有 Run 引用维持原权限语义。撤销只去掉未来的读取与派发权，不删历史引用，也不恢复预算。

**代码位置。** `packages/contracts/src/references.ts`；迁移 025（`025_trace_study_provenance`）。

### 分工意图、交接与新职责试行

**负责什么。** 受限分工先持久化意图、执行绑定和不可变 Loop 策略修订，再把首项 Task 交给新承接者。

**对象与状态。**

- 意图：认知在自己的活跃 Run、最终决定之前签署，固定来源、诊断 Document 修订与首项 Task 的已观察版本。
- 外置模板：必须精确授权本 Loop 的认知 Role 或指定决定者、既有 Role 或一个有界的新 Role 名额，以及 actor、目录、模型、沙箱、网络、审批和期限。
- 新职责试行许可在 `newRoleAllocation.creation`，缺省无创建权；只有精确模板授权 `allowProposeAndAcceptTrial: true`、限定最多 90 天的 `maxTrialDays` 时才有。

**命令与查询。**

- 认知 worker 可在自己 Loop 的窄入口读取当前未过期模板及所列既有 Role 的状态，随后读取自己父派发的 binding 和固定诊断原件。`waiting` 必须显式引用此前唯一意图，其他最终决定不执行它。
- 父 Run 确认完成且派发结算为 `waiting` 后，controller 在同 project 锁下仅消费该绑定一次：先核当前策略、模板、正式 Role、预算与并发、父子因果与首项 Task 原版本，持久预留 child 并累计预算；再按普通 `task.update` CAS 转移 todo Task，固定操作与 Task 修订的桥接由 `division.confirmTransfer` 核实。
- 接收 worker 在自己的 Run 已建立后读取固定交接包、核 Document hash，并以真实 broker 身份签 `division.ackHandoff`。
- 有新职责试行许可时，研究者随 `division.decide` 提交完整 Role 提案及首 Task 当前 owner。

**不变量与失败保证。**

- worker 对诊断原件的读取权必须在签意图前独立存在，不能靠新 binding 反过来授权该原件。同一父派发的意图与普通 child 请求互斥。原单 Role 执行 grant 不隐含委托权。这些读取权限不能扩成全项目 Role 与模板浏览。
- 首项 Task 若已 `in_progress`，返回 `TASK_HANDOFF_REQUIRES_REOPEN`，不能直写、默默 reopen 或复制 Task。未确认转移的 child 在 claim、恢复与启动入口都被拒绝。
- 转移后若撤权或过期，可凭原操作确认已发生的交接并保留历史收束权，但新 Session、Run、Turn 仍须当前 policy 与模板；动态绑定失效不可回退到同 Role 的静态 grant。
- controller 不能代签交接。签收前不得提交或签最终决定，签收也不证明交付、独立使用或试行收益。旧派发以派发时的政策证明历史，撤回不改旧记录、不返预算。自动执行路径覆盖已合法接受的 trial/active Role。
- 新职责试行：首 Task 须为同 Goal/Stage 下观察版本一致的 todo、无在途或未知执行，固定诊断 Document 原文须由研究者实际有权读回。原 Role 提案与接受规则在同一项目锁和 PostgreSQL 事务内运行，两次正式 Role 操作及 role effect 与一次 binding 名额、策略、分工事件和操作一起提交；失败整体回滚，成功后撤回不返名额。同一操作重试回读，异正文拒绝。研究者的提案署名、控制者按模板接受的署名分别保留；创建许可不代表永久激活、延长期限、增额或扩大运行目录。真正接收、执行、独立使用和成本回看仍分别取证，未知成本保持未知。

**代码位置。** `packages/contracts/src/division.ts`。

### 分工讨论的可信关系反查

**负责什么。** 角色探索复用 allocation Discussion、固定 Document、Role 与 Task 的正式记录，从 Role、Session 或讨论反查可信的关系路径。

**命令与查询。** `GET /api/projects/:projectId/allocation-relations` 恰选 `roleId`、`sessionKey`、`discussionId` 一个过滤器；`GET .../discussions?kind=allocation` 可发现未决或尚无正式关联的讨论。它们都是读取，不创建角色、分派、Run 或权限。写入继续通过既有讨论决定与 `discussion.action.link`、Role 决定与回看和具体任务分派命令。

返回按关系路径分页：默认 20、最大 50、单响应不超过 256 KiB。每页含来源、当前决定、目标修订、分派关系的独立状态；讨论当前正文与决议当时的固定 Document 修订分别提供。Task 目标的 `taskAcceptanceGap` 说明精确修订的接受缺口：

| 值 | 含义 |
| --- | --- |
| `null` | 已有相符的接受历史（其路径可能在后页） |
| `no-assignment` | 未登记分派 |
| `not-accepted` | 该修订尚无接受 |
| `different-task-revision` | 仅登记了其他修订 |
| `unavailable` | 固定对象不可读 |

其他目标不带该字段；这不是新增的 Task 状态。

**不变量与失败保证。**

- 可信路径是决议的不可变 action event → Role/Task 的固定修订；具体接手者另须匹配同项目、同 Task ID、同 Task 修订的 `accepted` 分派历史。同 Role 的其他会话、仅 assigned、文本 sourceRef 或另一 Task 修订不能补足这条路径。Role 反查只展示该正式关联 Role 及其固定 Task owner 匹配的路径；Session 反查只取精确身份与真实别名，不扩展整个职责。
- 直接接收者亲签与 Lead 人工观察保留各自身份，转交、释放和被新决定取代的路径仍可追溯。关联、接受、Run、交付与独立使用是不同证据；不由一条边推定试行成功。试行期限、条件和回看继续读原 Role 权威。只有 Role 链接而没有 Task 链接时保留 Role 来源，讨论未读全前不推断不存在后续任务。
- 游标签名并绑定项目、调用身份与权限、过滤范围、规范会话及关系代次。复用既有 observation journal，使独立 Document、Stage 和 Discussion 头变化也推进关系代次；关系页通过项目级变化入口失效。代次改变时返回 `resetRequired` 并要求重读，不能伪装跨页固定快照；无变化时按不可变路径键继续，不能在一万项处截断。签名仅在当前协调进程内有效，重启或无效签名要求重新从首屏读取。
- 缺少正式路径是空页；不存在或越权、服务未安装与读取失败仍为错误，前端不能把错误显示成“没有讨论”。更完整的对象正文和版本从原入口读取。Document 来源指向固定原件；Stage 保留固定版本，入口为当前阶段页，核历史仍用既有修订读取。

**代码位置。** `packages/contracts/src/allocation-relations.ts`、`packages/contracts/src/discussions.ts`。

## 阶段回看与外部 Connector

### StageReview：从交付到下一阶段

**负责什么。** 观察成果是否被目标消费者实际使用、效果与偏差，并决定继续、补证或提出新工作。交付由约定的验收者判断是否满足判据；StageReview 另看实际效果。

**对象与状态。** 每个阶段记录目标、交付判据、预期使用效果、必须弄清的未知、责任者和读入的正式文档修订。阶段结束关联实际交付、真实使用过程、用户反馈、失败与反例、成本、改变或保留的认识、下一阶段任务与 Role 试行建议。

**命令与查询。** 阶段回看由交付、使用反馈、来源变化或约定周期触发（`stage.review`、`stage.review.correct`）。回看结果形成继续、补证、修订、暂缓、结束或请求具体取舍的选择，关联目标、依据修订、预期观察、责任和资源范围。

**不变量与失败保证。**

- 只有产物没有亲用或效果证据时，结果是“交付已完成、效果未知”；不填零或成功。
- 下一阶段工作应能追到上一阶段的判断及其来源。已授权且有明确正文、责任和验收的行动进入 TaskStore；没有新证据或有价值动作时允许等待或结束。
- 触发成功不等于认知已完成，任务创建也不等于已执行。

**代码位置。** `packages/contracts/src/workflow.ts`（`StageReview`）、`packages/contracts/src/stage-projection.ts`。

### 外部 Connector

消息平台怎样路由到 Session、怎样回复与恢复，见[消息 Connector](message-connectors.md)。各类 Connector 共同遵守一条规则：外部来源不因投影或路由获得使用者或内部 Agent 的权限（DEC-040）。

**代码位置。** `packages/contracts/src/collaboration.ts`（`CollaborationBinding`、`ProjectionIntent`）、`packages/contracts/src/message-connectors.ts`；表 `collaboration_binding`、`outbox_delivery`（迁移 007）；原因码 `feishu_disabled`、`message_connectors_disabled` 见[项目配置只读](#项目配置只读仓库能力与成员)。

## 已决定、还没做

- **端到端合同验收。** 第一条端到端试点至少贯穿：来源入库 → 两个 Session 的相反解释 → PostgreSQL 任务引用固定修订并执行 → 交付后的实际亲用 → 依据效果形成下一任务或职责试行。随后演练文档旧基线写、任务出站成功但丢响应、来源撤回、协调者重启及新 Session 独立消费。每项报告分开记录“原生能力、官方 Skill/模型行为、项目适配、人工操作、尚未观察”。任何实现只能在验证后的边界内向上暴露能力；升级后重新跑相应案例。已验证的是 PostgreSQL 内部事务、同基线竞争与固定依据（实测报告），不能外推到未接入的合同。测试与代码约定见[开发规范](../development/standards.md)。
- **尚未承诺的保证。** 跨平台恰好一次执行、外部投影立即一致、可靠的通知送达、多个协调进程同时写与自动接管，现在都没有证据可承诺。
- **通知包送入 Leader 正在进行的一轮。** 现在通知包只在 Leader 空闲时开新的一轮（DEC-045）。

## 对话里的图片、附件、改动、PR 与页面（只加字段）

这些合同只给已有对象加可选字段，旧读取方不受影响；规则与限制见[对话里的图片、附件、改动、PR 与页面](chat-media-diff-preview.md)。

- 时间线条目（`WorkspaceEntry`）新增 `media[]`：`mediaId, kind, state(stored|skipped), name, width, height, byteSize, reason`；字节经 `GET …/sessions/:sessionId/media/:mediaId?variant=thumb|original` 读取。
- 时间线 Turn（`WorkspaceTurn`）新增 `diffSummary`：`filesChanged, added, removed, truncated`；每文件补丁经 `GET …/sessions/:sessionId/turns/:turnId/diff` 读取，不可用时返回 `available:false` 与原因。
- 时间线记录（`WorkspaceRecord`，`notice`、标签 `Page`）新增 `page`：`id, title, height, createdAt`。
- 即时输入命令新增 `attachmentIds`（≤ 8）；上传 `POST …/sessions/:sessionId/attachments`。运行时能力 `delivery.imageInput` 为假时，带图片的输入以 `IMAGE_INPUT_UNSUPPORTED` 拒绝。
- 文件读取 `GET …/sessions/:sessionId/files?path=`，返回 `text|html|image|binary`；工作目录之外一律拒绝并说明原因。
- PR 状态 `GET …/tasks/:taskId/pull-requests`、`GET …/sessions/:sessionId/pull-requests`、`GET …/pull-requests/:number`。
- 发布页面 `POST …/sessions/:sessionId/pages`。
