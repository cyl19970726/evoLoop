# evoLoop 架构总览

这一页回答四个问题：系统由什么组成，一轮工作怎样从判断走到下一次判断，每类内容的正文在哪里，出错或改版时怎样继续。读完应该能画出主要责任和数据归属，并知道细节去哪一页查。各项能力在正式实例上配置、用到和验收到哪一步，不在本页维护，见[阶段路线的当前基线](../roadmap.md#当前基线)。

## 1. 架构要接住什么

evoLoop 要把真实工作中的认识持续带进下一次行动。一个 Session 可以判断和完成眼前的任务，但项目还需要在换会话、目标变化、成果交接和使用者纠正之后，继续知道：为什么做、谁负责、依据哪一版、实际效果怎样，以及接下来为什么值得做。

这给架构带来三项要求：

- **判断能够继续。** 新 Session 能找到当前目标、依据与反例，分清曾经的判断和后来的修订。
- **工作能够接续。** 任务和责任不随聊天窗口消失；运行中断、消息丢失或请求结果未知时，仍能查清发生了什么。
- **反馈能够改变后续。** 交付之后的实际使用要能影响认识、需求、下一项任务和分工；完成数量不能自动代表项目成长。

产品层面的演员和交接见[产品卫星图](../product/definition.md#四张产品卫星图)。本页解释共同的服务怎样承载它们。

## 2. 系统由什么组成

人类负责人给出目标、成功条件、授权与关键取舍。各领域 Session 理解自己负责的问题，提出并完成授权内的工作。协调服务不作判断，只负责权限、版本、顺序、派发、记录和对账。PostgreSQL、Git 和运行时各自保管自己的内容。

[![人和 Session 经工作台与 CLI 进入协调服务；协调服务内有共同 API、调度、消息 Connector、Leader 通知和 Session 消息泵；外部是 PostgreSQL、Git 仓库和两种运行时](../assets/arch-system.png)](../assets/arch-system.html)

[打开交互图](../assets/arch-system.html) · [Archify 图源](../assets/arch-system.architecture.json)

日常使用有两个入口：

| 使用者 | 默认入口 | 在工作中的作用 |
| --- | --- | --- |
| 人类负责人 | 工作台，以及与现有 Agent 会话沟通 | 观察进展、阅读依据与变化、作必要取舍、核对结果并反馈；人工直接操作按需保留。 |
| 承接工作的 Agent | 项目内业务 skill → CLI → 共同 API | 按工作约定读取固定依据，在授权内执行业务命令，再回读对象与操作结果。 |

业务 skill 规定怎样开展工作，CLI 是机器操作的入口；权限、版本和状态规则只在共同 API 与 core 里校验一次。具体命令见[业务技能与 CLI](../development/agent-cli.md)。

围绕人和 Session，有三部分支撑：

| 部分 | 承担的责任 | 与其他部分怎样配合 |
| --- | --- | --- |
| **① 认知循环** | 各 Agent 在职责内比较目标、来源、相反解释和反馈；Human Requirement 按需澄清使用者的方向，Evocation 综合方法与组织问题。 | 有依据的行动进入共同的 Task，真实效果再检验判断。 |
| **② 动态多 Session** | Leader 排程并提供任务事实。试行中的分工智能体决定一次增减一个同职责 Session、规划职责与技能（DEC-059）。Evocation 对照 User Session 的亲用回看排程、分工和方法。 | 改进任务与业务任务共用排期；后续亲用、成果和成本决定保留或撤回。 |
| **③ Task 与状态机** | 软件持有任务、接受条件、责任、交付和接续记录，并核对真实运行。 | 把已授权、已接受的选择变成可恢复的工作；运行结束不自动通过验收。 |

**Role 是持续的逻辑职责，Session 是承载它的一次实例。** 同一职责可以续开窗口、换承载，或按分工决定增减并行实例。所以三部分不等于三个固定岗位、三个包或三个进程。

### 消息和工作在协调服务里怎样流转

人的消息、新 Task 和到点的日程先到 Leader。Leader 看调度板，把工作排进各业务 Session 的队伍；每个 Session 做完一项接下一项。交付、问题和阻塞登记成通知，打包回到 Leader（DEC-045）。

[![人的消息、新 Task 和日程进入 Leader 排程，排进 Session 队伍后轮到并运行，交付验收关闭后登记通知，通知包回到 Leader](../assets/arch-scheduling.png)](../assets/arch-scheduling.html)

[打开交互图](../assets/arch-scheduling.html) · [Archify 图源](../assets/arch-scheduling.workflow.json)

- **Session 队伍。** 每个常驻业务 Session 一条，新工作追加到队尾，Leader 可以重排、插队、撤下。轮到的一项因依据待复核、依赖未满足或授权缺失而不能开始时挂起并立即通知 Leader，后面的项照常往前走。
- **日程。** 到点生成 Task 后默认交 Leader 安排，也可以按 Leader 的直派名单直接进入某个 Session 的队伍。只分发，不立即开始，也不新建 Session。
- **Leader 通知。** 需要 Leader 处理的事实在写入的同一事务里登记为通知，由服务端打包投给 Leader Session，不依赖插件或 Stop Hook（DEC-038）。通知分立即和汇总两级。Leader 空闲时为通知包开一轮。
- **人的消息。** 使用者从工作台、需求 Session 从 CLI 可以选择插入 Session 正在进行的一轮，或者排队。能否插入取决于运行时，见 [Session 运行时](session-runtime.md#3-即时输入执行中收到的消息怎样处理)。
- **外部消息。** 消息 Connector 按精确的会话路由，把平台消息写成目标 Session 的普通消息；外部来源不因此获得使用者或内部 Agent 的权限（DEC-040）。合同见[消息 Connector](message-connectors.md)。
- **两种运行时。** 每个 Role 只绑定 Codex 或 Claude 之一，Session 创建时固定，之后不换（DEC-035）。

逐项的合入、配置和使用状态见 [Session 运行时 · 调度架构的落地状态](session-runtime.md#调度架构的落地状态dec-045)。

## 3. 沿一轮工作理解系统

用“交付通知已送达，但接续的 Session 没有核对成果”这个例子贯穿说明。

[![判断与责任提出有依据的判断，协调软件接受任务并固定依据，运行时运行，协调软件封存交付，目标消费者实际使用，再回到复核并决定下一步](../assets/arch-work-loop.png)](../assets/arch-work-loop.html)

[打开交互图](../assets/arch-work-loop.html) · [Archify 图源](../assets/arch-work-loop.workflow.json)

图把三件事分开：Run 结束、Task 通过验收、成果被实际使用。具体演员与失败返工见[核心场景](../product/core-scenarios.md)。

### 从观察到有依据的任务

领域 Session 保留实际的通知、成果和未接续的观察，比较“接收者没有醒来”“读到消息但没取成果”“成果不可达”几种解释。Leader 对账待接的工作，领域责任者修复本领域的缺口。只有交接问题反复出现时，Evocation 才结合 User Session 的体验研究方法问题，例如先补成果使用的核验，而不是增加通知次数。

需求或技术讨论先成为一份**过程 Document**，保存目标、讨论与验收。准备执行的 **Task** 指定责任者、接受范围和验收，并固定所采用的需求修订。创建一条任务不代表已接受执行。

### 从任务到执行与交付

协调服务读取已接受的任务、当前授权和责任约定，把任务追加到承接 Session 的队伍，轮到时准备固定版本的上下文并开始。**Run** 表示一次实际运行；一个 Task 可以因续做或返工经历多次 Run，旧的运行仍保留当时的依据。

领域 Session 提交具体成果和技术检查。受管的执行者可以在活跃的 Run 里本人署名提交，协调服务等运行时的终态确定后才封存固定的交付。请求停止建在现有的中断上：同一事务作废已签未封存的提交，并拒绝其后的提交与交付，核实后打开恢复门。

消息已送达、Turn 已结束、产物存在，都只是各自的观察。任务的验收如果要求接续方实际读取并核对成果，就需要相应的使用证据才能完成。

### 从实际使用到认识与下一步

新的消费者沿真实路径使用成果，报告核对是否发生、是否仍需要人提醒。

接受“必须核对成果”的需求新修订后，关联的旧任务逐项复核：有的换基线，有的保留旧版并说明理由。领域责任者和 Leader 按任务结果选择继续、补证或停止；没有有价值的动作时可以等待。交接负担持续暴露方法或职责缺口时，Evocation 才提出有试行和退出条件的调整。

这条链的关键是**判断、行动和反馈之间都有可查的连接**：谁选择了什么，任务采用哪一版，谁实际承接，交付怎样被使用，哪些认识与后续动作因此改变。完整的行为与接受规则见[支撑机制](../product/definition.md#两个维度四个组成部分)和[核心场景](../product/core-scenarios.md)。

## 4. 为什么要有这些对象和权威边界

一轮工作跨越聊天、任务、文档和代码。标题、窗口名或“完成”标记不足以复现当时发生的事，所以对象身份、固定修订和各自的状态要分开。

[![evoLoop 的 PostgreSQL 管 Task、过程 Document、固定依据、Role Session Run 记录和操作记录；文件存储、Git 仓库和运行时只被引用](../assets/arch-authority.png)](../assets/arch-authority.html)

[打开交互图](../assets/arch-authority.html) · [Archify 图源](../assets/arch-authority.architecture.json)

| 对象 | 为什么单独存在 | 正文或主记录在哪 |
| --- | --- | --- |
| Task 与过程 Document | Task 表达接受的工作、责任与验收；Document 保留较完整的需求、详述和讨论。一份文档可以关联多个任务。 | PostgreSQL 管主数据与修订；较大的原件通过受控的载荷引用保存在文件存储。 |
| Role、Session 与 Run | 职责可以延续，实例会更换，每次运行有独立的结果；分开后才能交接和恢复。 | PostgreSQL 保存约定、实例映射和运行记录；真实的聊天与运行历史仍在运行时里。 |
| Git 正式文档 | 表达仓库当前采纳的产品、架构和开发约定，按仓库自己的流程审阅。 | 各项目的 Git 仓库；**不进入 Document 表**。任务用路径与固定 commit 引用。 |
| 关系与固定依据 | 关系回答“相关对象在哪”，固定依据回答“当时按哪一版做”。 | PostgreSQL。 |
| 操作记录和外部绑定 | 记录一次请求与远端对象的对应，区分本库已提交、外部已生效和结果未知。 | PostgreSQL。 |

例如，Task 链接 `DOC-1` 表示“这里有相关文档”；本次任务的依据固定为 `DOC-1 r2`，才表示“这次按 r2 执行”。文档出现 r3 后，链接可以带人去看新版，本次 Run 的 r2 依据仍保留，是否改用 r3 另作复核。

Task 的正文只存一份：从固定的主 DocumentRevision 读取，Task 自己保存责任、进度与验收（见[单一正文和四态](../product/tasks-and-documents.md)）。成立的过程结论可以经审阅整理进 Git 正式文档，原来的过程文档保留为历史；任务完成、PR 合入、文档构建和部署分别记录。

对象细节以[项目数据](project-data.md)为准，再按需查[合同](contracts.md)与[存储约束](storage.md)。

## 5. 变化和失败如何处理

这些边界还用来处理真实工作中的变化：既要能解释“原来发生了什么”，也要能说明“现在允许怎样继续”。

### 派发结果未知：先对账再决定

派发超时后，保留原操作，按已知的运行 ID 和历史回读。不能排除已经执行时，保持 `unknown` 并暂停重复派发。

[![派发超时后保留原操作并按层回读，查到 Run 就跟踪原 Run，确认没有就用原操作 ID 重发，查不清就保持 unknown 并交责任者](../assets/arch-unknown-recovery.png)](../assets/arch-unknown-recovery.html)

[打开交互图](../assets/arch-unknown-recovery.html) · [Archify 图源](../assets/arch-unknown-recovery.workflow.json)

本库的去重不能代替运行时的去重。回执与事务约束见[领域合同](contracts.md#5-coordinator派发交接与恢复)和[存储](storage.md#事务幂等和读取)。

### 依据改版：保留旧基线并复核后续

需求或来源被纠正时，先找出受影响的对象：未执行的任务复核基线，执行中的由责任者判断是否停止，已完成的保留原验收并在必要时补救。

[![过程文档产生新修订后，协调软件找出引用旧版的任务，责任者逐项决定基线，再按决定继续；旧 Run 仍指向当时的依据](../assets/arch-revision-impact.png)](../assets/arch-revision-impact.html)

[打开交互图](../assets/arch-revision-impact.html) · [Archify 图源](../assets/arch-revision-impact.workflow.json)

固定依据保护历史，当前有效性和影响记录约束后续动作；通知成功不代表已采用。

其他变化按各自的权威边界处理：

| 变化或失败 | 系统怎样继续 | 为什么需要前面的设计 |
| --- | --- | --- |
| 日程暂停或进程重启 | 暂停禁止后续触发，在途工作另发停止并核对；重启先对账，再开始新工作。 | 日程定义、触发实例、Task 与 Run 有独立的身份。 |

PostgreSQL 事务能约束本库的变更与待发意图，无法与 Codex 等外部系统组成一个跨系统事务。通用规则在[合同](contracts.md)，原件与跨系统恢复在[存储](storage.md)。

## 6. 从逻辑责任到运行装配

装配是一个协调进程，加上它管理的运行时进程、PostgreSQL 和按需配置的外部网关。

- **协调进程只有一个在写。** 它装配数据库、Git 和运行时适配器，用一条专用数据库连接持有锁；拿不到锁或连接丢失就停止写入。
- **两种运行时。** 协调进程经中立的 `RuntimePort` 同时驱动 Codex App Server（所有 Session 共用一个子进程）和 Claude Agent SDK（每个 Turn 一个 Claude Code 进程）。生命周期、恢复、即时输入与压缩的差别见 [Session 运行时](session-runtime.md)。
- **部署在哪里。** 协调进程、运行时进程和 PostgreSQL 部署在一台常驻主机上，经唯一的 HTTPS 入口访问（DEC-041）；协调服务只监听本机回环，数据库、模型控制和存储不开公共端口。迁移主机只搬业务历史，不搬 Session、Thread 和令牌。见[部署与迁移](deployment.md)。
- **账号与成员。** 多人账号、邀请、项目成员和机器接入由独立的 Hub 进程和它自己的数据库承担，项目内容仍在协调服务的 PostgreSQL。见 [Hub](hub.md)。

工作台组合各权威的授权视图和操作结果，不接管 Codex 或 Claude 桌面客户端里的聊天。evoLoop 启动的 Session 只驱动运行时本身，桌面应用自带的浏览器面板、电脑操作等宿主功能不在其中，差别见 [Session 运行时](session-runtime.md#8-与原生桌面客户端的差别)。

接下来读[包架构](packages.md)可以把责任映射到源码和进程，读[技术选型](technology-selection.md)可以判断为什么这样选。

## 7. 当前做到哪里，怎样继续实现

当前能力与证据不在总览另存一份：[阶段路线](../roadmap.md#当前基线)维护实际基线，Agent 业务 CLI 的可用范围按 [CLI 帮助与验证边界](../development/agent-cli.md)核实。受限实跑、合成测试、固定来源和真人长期使用仍是不同范围的证据。

实现顺序在[包架构的切片与验证](packages.md#切片与验证)集中维护。[决定记录](../decisions.md)保留已确认的方向、提案和取代链；文档写完不代表已采纳或已部署。

## 8. 按问题深入专题

形成整体模型后，按当前的问题选一条往下读，不必全读。

| 阅读路径 | 读者应能作出的判断 | 细节参考 |
| --- | --- | --- |
| 对象与权威：[项目数据](project-data.md) | 一条工作关系应连谁，正文在哪里，何时固定修订 | [领域合同](contracts.md)、[存储设计](storage.md) |
| 实现怎样装配：[包架构](packages.md) → [技术选型](technology-selection.md) | 一项能力属于哪个模块或进程，为什么选它、采用前缺什么 | [Codex 接入](codex-integration.md)与具体适配合同 |
| Session 怎样运行：[Session 运行时](session-runtime.md) → [Codex 接入](codex-integration.md) | 一个 Session 从创建到关闭系统各做什么；执行中来的消息怎样处理；Codex 与 Claude 有什么不同 | [接口合同](contracts.md#4-roleregistry-与-sessionruntime)、[存储](storage.md#迁移-054-到-087-新增的表和列) |
| 实际跑在哪：[部署与迁移](deployment.md) | 服务部署成什么样；发布怎样保护数据；换主机搬什么、不搬什么 | [存储](storage.md)、[本机运行](../development/local-run.md) |
| 账号和成员：[Hub](hub.md) | 谁是账号，谁能看哪些项目和 Session，机器怎样接入 | [接口合同](contracts.md#1-通用身份与结果) |
| 外部消息怎样进来：[消息 Connector](message-connectors.md) | 平台消息怎样路由到 Session、怎样回复与恢复 | [接口合同](contracts.md#7a-connector-与-externalbinding) |
| 人怎样阅读与决定：[前端架构](../frontend/architecture.md) | 使用者从哪里找依据、作取舍、核对后果，哪些只是界面视图 | [工作台产品](../product/workbench.md) |

检验自己是否理解：解释上面的通知例子，画出主要责任与数据归属，再推演“需求改版且协调进程重启”会改变哪些记录、保留哪些历史、阻止哪些动作。找不到答案时，应该能定位到具体的专题和缺项。

## 已决定、还没做

- **通知包送入 Leader 正在进行的一轮。** 现在通知包只在 Leader 空闲时开新的一轮（DEC-045）。
- **Claude 一侧的运行中补入。** 运行中插入目前只在部分 Codex 协议版本可用。
- **多个协调进程同时写、自动接管、对外部系统恰好一次执行。** 现在是单个协调进程；这几项都需要另外的证据。
- **MCP 入口。** 可选扩展，没有建；Agent 的日常工作不依赖它。
