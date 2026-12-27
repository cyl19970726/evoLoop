# 项目数据：任务、文档与关系

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[架构总览](overview.md) ｜ 下一页：[接口合同](contracts.md)

这一页回答：项目里有哪些核心对象，它们怎样形成闭环，正文和关系存在哪里、谁是权威，过程文档怎样沉淀成仓库正式文档。读者是要改数据模型、或要判断“这件东西存在哪、以哪一份为准”的开发者和 Agent。读完应该能说出一次任务按哪一版依据执行、交付和使用记在哪里，以及新增一类对象时该放进哪张表、和谁建立什么关系。

本页落实 [DEC-018](../decisions.md)。表结构、事务和幂等见[存储设计](storage.md)，命令与状态合同见[领域合同](contracts.md)，代码责任见[包架构](packages.md)，能力用到哪一步见[阶段路线的当前基线](../roadmap.md#当前基线)。

[![执行与交付、任务、导航链接、依据成员、过程文档和 Git 正式文档六组表：Task 修订固定主正文修订，依据集合按固定修订列出成员，Run 按依据集合运行，交付和使用观察指向任务修订，Git 回链连接来源修订和固定提交](../assets/data-objects.png)](../assets/data-objects.html)

[打开交互图](../assets/data-objects.html) · [Archify 图源](../assets/data-objects.erd.json)

图里每张表只列和关系有关的列，表名就是 `packages/adapter-postgres/schema/` 里的表名。正文在哪改、什么只是引用，见总览的[权威边界图](overview.md#4-为什么要有这些对象和权威边界)。

## 1. 有哪些核心对象

领域责任者和 Leader 决定下一步、Evocation 研究跨任务的方法问题时，都要知道：希望达成什么、依据是什么、做了什么、实际效果如何、哪里仍有冲突。孤立的任务表只表达行动；缺少关系和版本，Agent 只能靠聊天历史猜它们怎样连接。所以 evoLoop 维护稳定的对象身份、修订和关系，统一的是项目范围、身份、版本、权限和读取入口，各类正文保留各自明确的维护位置。

**Role 是持续的职责，Session 是承载它的实例，Task 是工作承诺，Run 是一次执行。** 任何一个对象的“完成”都不能替其他对象签收。项目数据是三部分支撑共用的数据基础，不是一个新的固定 Agent 角色。

| 对象 | 回答的问题 | 存在哪里（表） |
| --- | --- | --- |
| Task / TaskRevision | 谁在什么依据、业务领域下做什么，怎样验收，四态到哪一步 | `task`、`task_revision` |
| Document / DocumentRevision | 任务主正文和 issue、spec、discussion、report 等过程文档的完整内容 | `process_document`、`document_revision`；较大原件经 `document_blob_ref` 引用受控 BlobStore |
| BasisSet | 这一轮按哪几份文档的哪一版执行 | `basis_set`、`basis_member`，以及外部来源的 `task_external_ref_*` |
| GitSourceRef | 仓库正式文档的哪个 repo、path、commit、内容 hash | `git_source_ref`；**不进 Document 表** |
| BusinessDomain / BusinessDomainRevision | 稳定的业务领域怎样命名、映射哪项职责、为何改变；领域不是 `Task.kind` | `business_domain`、`business_domain_revision`；Task 的 `domain_id` |
| Role / HostLink | 持续职责由哪个受管 Session 或经核实的外部承载承担 | `role_definition`、`role_revision`、`role_session_binding`、`role_host_link` |
| Session / Run | 哪个实例按哪一版 Task 和依据实际执行，原生结果与恢复状态 | `runtime_session`、`runtime_run`；Codex Thread/Turn 是外部运行历史，不代替 Task 状态 |
| Delivery / Observation / Closure | 谁提交了哪份固定产物，声明的消费者实际用了什么，有权者是否按当前修订验收关闭 | `delivery`、`consumer_observation`、`task_closure`，三者分开 |
| Discussion / DiscussionEvent | 负责人带什么固定依据讨论分工或方向，承接、决定和后续对象怎样追证 | `discussion`、`discussion_event`；交接和人工登记的正文只存在过程 DocumentRevision 里 |
| Evidence | 观察到什么，在哪里核对 | 原件在受控位置或成果位置；evoLoop 登记定位、修订和关联 |
| 关系 | 哪个任务依据哪份文档，什么结果触发了修订 | 按关系种类分表，见[第 3 节](#3-关系与认知读取) |
| 外部记录的对应 | 哪个外部记录对应哪个内部对象 | 任务投影用 `collaboration_binding`，外部消息用 `connector_message_link`；平台 ID 不代替内部业务 ID |

所有对象和不可变历史经同一个 PostgreSQL 主数据入口维护。观察日志只是源对象的可重建引用和状态摘要，Task、Document、Discussion、交付和使用记录各有权威，观察表不复制一套可编辑正文。

## 2. 对象怎样形成闭环

[总览的一轮工作](overview.md#3-沿一轮工作理解系统)画了从观察到下一步的顺序。落到对象上是：采纳的需求修订成为 Task 的固定依据，Run 按这组依据运行，交付和实际使用推动新的认识或需求修订，新修订再让相关任务进入复核。Git 正式规范按固定 commit 引用，正文仍由对应仓库维护。

例如“执行结束后指定消费者必须核对成果”是一份需求。最初的版本可能只要求发通知；真实使用发现接收者没有读成果，新版本加上“读取指定成果与修订、形成使用结论”的验收。两个实现任务都要知道自己依据哪一版；已按旧版完成的记录保留原验收，新的差距进入复核或新任务。

### 任务的正文和依据怎样固定

- **正文只有一份。** Task 主正文的唯一权威是 DocumentRevision。`task` 和每个 `task_revision` 保存 `content_document_id` / `content_revision_id`；读到的 `content` 是按固定修订读取的投影，数据库不另存可编辑的 goal 正文。验收 `acceptance` 仍由 Task 和它的修订保存。项目 Goal 不改名。
- **四态。** 工作状态只有 `todo`、`in_progress`、`done`、`cancelled`。`Task.kind` 表达工作类型（implementation、research、validation、defect、documentation、operation），不充当领域键。
- **创建。** `task.create` 在一个事务里创建 `todo` 的 Task、`task` 类型的主文档和固定正文。
- **开始。** `task.start` 原子地发布主正文、封存本轮依据并进入 `in_progress`，不需要单独的规格文档作前置。封存后的依据集合不能补写成员；依据改版只能产生新的 TaskRevision 和新的依据集合。
- **业务领域。** Task 可选一个稳定的业务领域 ID，并在 TaskRevision 中固定。换领域只能在 `todo` 且没有在途 Run 时经受控修订；历史修订不随领域或 Role 后来的变化改写。

**上游改版时保留旧修订。** 待处理的 Task 在上游改版时不会像进行中任务那样生成 Impact。`task.start.retentions` 为这条路径逐项提交旧文档修订、当前观察到的已采纳修订和保留理由；核心核对它们同项目、已关联、已发布，以服务端身份和时间写入新封存的 BasisSet。省略 basis 时可以继承仍然有效的保留记录；显式重选 basis 时必须同时写明所需的保留项。派发只接受与当前已采纳修订相符的记录，上游再次改版会让旧观察失效。封存约束保护保留记录，事后不能补写理由或改观察版本。进行中任务的 Impact / BasisDecision 路径独立工作。

**开始前重选依据。** 待处理的 Task 也可以在 `task.update` 里显式重选本轮的外部固定输入：

| 写法 | 含义 |
| --- | --- |
| 省略 `basis` | 沿用旧集合，只需普通 `task` 写权限 |
| `basis: []` | 只保留自动加入的主正文 |
| `basis: [...]` | 完整替换集合；`retentions` 只能随它一起给，校验同 `task.start` |

显式重选需要 `task` 类别和 Task 决定权，并核对当前 Task 版本、已发布且已关联的固定修订、没有在途或结果未知的 Run；进行中的任务先正常重开。核心核对 inline 原文 hash 或 Blob 的注册清单和 hash；Blob 的实际字节仍要经原件读取链核验，重选成功不证明字节已读。正文同时改变时用新的主修订封存，正文相同则沿用原修订。历史 Run 和旧集合不变。重选不会启动 Task，之后的 `task.start` 照常核对当前材料和派发权限；已受理但还没有 reserve 的派发只能按原 Task 版本失败，不能悄悄继承新输入。

### 任务怎样归属阶段

阶段归属有两处记录，用途不同：

| 记录 | 回答什么 | 谁读它 |
| --- | --- | --- |
| 任务提议里的阶段（随 TaskRevision 保存） | 创建当时固定的事实 | 范围检查和幂等比对 |
| 旁表 `task_stage` / `task_stage_history` | 现在归哪个阶段 | 任务页头、工作索引、里程碑投影 |

`task.update.stageId` 改的是前者：省略时沿用，显式 `null` 解除，指定 ID 则关联本项目 `active` 的阶段。显式给这个字段需要 `task` 类别和 Task 决定权；实际变更只允许 `todo` 且没有在途或结果未知的 Run。非空关联仍须有 consumer、evidence 和 stopCondition。操作核对 `expectedVersion`，原子追加 TaskRevision / TaskProposal；旧关联、已回看的阶段和已拒绝的启动操作保持原样。`task.start` 拒绝当前仍关联非 `active` 阶段的任务。

旁表只增不改，不动 `project_stage`、`stage_revision`、`stage_review`、`stage_phase_key` 和任务修订链：

| 表 | 一行是什么 | 规则 |
| --- | --- | --- |
| `stage_milestone` | 一个阶段的里程碑字段：`short_name`、`due_on`、`check_method`、`ladder_keys` | 行版本自己递增 |
| `stage_milestone_history` | 每次改动的完整状态、操作者和理由 | 只追加 |
| `task_stage` | 一个任务的归属 | `stage_id` 为空时必须写 `no_stage_reason`，表示明确不属于阶段；没有行表示未归属 |
| `task_stage_history` | 每次归属变化，包括行被删除 | 只追加 |

- **写入。** `task.create`、`task.update` 和提议在同一事务写旁表，两处不会各记各的。`task.create` 必须在 `stageId` 和 `noStageReason` 中二选一（选后者时 `stageId` 省略或写 `null`）；都缺或都给会被拒，错误信息写明两种选法。日程与系列自动建的任务不拒，记为“不属于阶段（日程例行）”，有目标或模板阶段时记该阶段。
- **改归属。** 已有任务用 `task.stage.set`（`taskId`、`stageId` 或 `null` 加 `noStageReason`、`reason`）。需要 Task 写权限，不带任务 `expectedVersion`，只写旁表和历史、不增任务修订；待办、进行中和已交付可以改，已关闭的拒绝；不要求消费者、依据和停止条件。
- **初始数据。** 旁表建立时一次性回填：`stage_phase_key.phase_key` 复制成 `ladder_keys`（短名、到期日、检查办法留空，不猜内容）；最新提议带阶段的任务（含已关闭）各得一行归属，历史注明来源。

**里程碑投影**是只读读回，不新增存储：`GET /api/projects/PROJECT/stages/milestones[?timeZone=IANA名]` 在服务端把阶段、旁表、回看记录和每个任务的工作索引阶段合成一张表。需要项目成员读权限，只返回本项目；旧的 `/milestones` 不变。

| 字段 | 规则 |
| --- | --- |
| 任务计数 | 按 `task_stage.stage_id` 数，分进行中、受阻、未开始、已关闭（取消算已关闭） |
| `tasksNoStage.unowned` / `declared` | 未关闭且没有归属行的计入 `unowned`，明确“不属于任何阶段”的计入 `declared`；已关闭任务两者都不计 |
| 状态 | 已接受还没有任务、进行中、已到期待回看、达成、部分达成、未达成、未接受，另有“已回看，记录缺失”（回看记录读不到时不猜结论）；回看的“采纳”为无时记未达成 |
| 今天 | 按 `timeZone` 取日历日；不带就用[项目的时区](../development/runtime-operations.md#项目的时区)，项目没写用 UTC；不认识的名字回 400。到期日早于今天即“已到期待回看” |
| `currentStageId` | 已接受、未回看、有到期日的阶段里到期日最早者（同日取先建的），不看今天；没有时 `currentNote` 说明原因 |
| `inMainTable` | 登记了短名，且阶段未回看或最近一次回看在 14 天内；其余归“已回看的阶段”折叠区 |

### 交付、使用和验收分开记录

Run 结束、交付、实际使用、验收关闭是四件事，各有记录：`runtime_run` 记一次运行，`delivery` 记署名提交的固定产物（产物位置、hash、技术检查结果），`consumer_observation` 记声明的消费者实际用了没有（`used`、`failed`、`notUsed`），`task_closure` 记有权者按当前 Task 修订的验收关闭，每个任务只关闭一次。消息已送达、Turn 已结束、产物存在都只是各自的观察，不互相代替。

## 3. 关系与认知读取

关系回答“相关对象在哪”，固定依据回答“当时按哪一版做”。现在的关系按种类分表保存，没有一张通用关系表：

| 关系 | 表 | 说明 |
| --- | --- | --- |
| 任务 ↔ 过程文档的导航链接 | `task_document_link` | 只指向稳定 `document_id`，跟着最新版走；建立后不能删除或改身份 |
| 任务这一轮的固定依据 | `basis_set`、`basis_member` | 指向固定的 DocumentRevision，封存后不可改 |
| 任务的外部固定来源 | `task_external_ref_decision`、`_head`、`_snapshot` | 每个 TaskRevision 自动快照当时的外部来源 |
| 依据改版后的复核 | `impact_review`、`basis_decision` | 复核项从 `pending` 只能离开一次；决定是 `adopt` 或 `retain` |
| issue / report 的来源任务 | `process_document` 的 `origin_*` 列 | 见[第 4 节](#4-文档表怎样设计) |
| 过程文档与 Git 正式文档 | `formal_source_decision` | `adopted`、`rejected`、`incorporated`，见[第 5 节](#5-工作文档怎样沉淀为仓库正式文档) |
| 分派和讨论的反查 | 各自的历史表加反查索引 | 见[第 6 节](#6-谁承接工作) 和[第 7 节](#7-负责人讨论) |

**关系不证明结论。** 关系存在不代表接收者已采用；记录“支持”不证明结论正确，还要读依据、相反解释和适用条件。跨项目关联必须显式授权，不能借关系遍历绕过源对象的权限。

**依据改了先复核，不自动改写。** 需求或来源变化时，关系帮助找到受影响的对象，先生成待复核事项。**模型不能因为发现相关关系就自动改写已采纳需求或关闭任务。** 复核决定继续、换基线、补证、拆新任务或暂缓，再按权限推进；业务状态的更新由各自的合同负责。

**任务的决定历史**读取每个真实 TaskRevision 的状态、理由、操作者、时间和当时封存的依据，不从当前状态或操作摘要倒推。纠正已回看的阶段时，必须指定最新的同阶段 Review 和当前版本，追加 `supersedesReviewId`、StageRevision 与 Review；旧判断不变，也不顺带改变 Task。

**认知读取**可以按任务生成一份有限的上下文：当前任务与实际基线 → 相关文档修订 → 与旧基线的差异和重要反例 → 真实结果和来源入口 → 待确认的冲突。每一项都返回它的权威位置、读取版本和时间；关系索引和同步缓存不能伪装成权威来源。关系用 PostgreSQL 表达，不要求引入图数据库。

搜索或展示可以组合这些对象，但不能把“需求已采纳”和“任务已完成”合成一个“完成”字段。正文存在不代表同意实施。

## 4. 文档表怎样设计

`process_document` 是过程文档目录，`document_revision` 是它的不可变修订。它只管需求、任务详述、技术讨论、方案比较、评审结论和报告等过程文档；文档可以已经采纳、完成或归档。仓库 `docs/` 下的产品、架构、接口与开发规范不在这张表里，由 Git 维护，按 GitSourceRef 引用。

过程文档可以先创建和讨论，再关联任务，不要求创建时已有 Task。一个 Task 可以关联多份过程文档，同一份需求也可以关联多个 Task。Task 保留标题、负责人、独立验收和固定主正文引用；完整说明在主 Document 中展开，其他讨论或规格按需独立引用。

| 部分 | 字段和规则 |
| --- | --- |
| 身份 | 稳定 `document_id`、`project_id`、标题；`version` 每次变化恰好加一，身份不可改 |
| 类型 `kind` | `task`、`issue`、`spec`、`discussion`、`report`、`organization_review`、`brief`；可为空（未分类）。类型和 `format` 分开 |
| 生命周期 `status` | `draft`、`published`、`archived`。已发布的 r3 和新草稿 r4 可以共存；归档不删历史，也不越过权限 |
| 当前与采纳 | `current_revision_id` 指最新修订，`adopted_revision_id` 指已采纳修订；采纳必须有一条 `document_decision`。新修订不自动替换已采纳修订，发布用条件更新 |
| 修订 | `revision_id`、文档内按保存顺序的 `revision_number`、`format`（`markdown` / `html`）、`media_type`、`original_name`、`content_hash`、作者、时间、`previous_revision_id`、变更理由；写入后不能改或删 |
| 正文 | `body`（内联）和 `payload_ref`（受控原件）二选一；HTML 原件可带 `entrypoint` 和 `assets_manifest`，资源逐项登记在 `document_blob_ref` 并核 hash |
| 来源 `origin_*` | 见下文 |

**阅读。** 文档目录以表格列出元数据，选中一行后按权限加载完整的固定修订。Markdown 按正文显示；HTML 保留不可变原件，默认用禁脚本的隔离静态预览。报告的本地 CSS、图片等资源随修订的 `assets_manifest` 一起保存并核 hash；自包含的 HTML 可以单独保存，需要资源却只取得入口文件时标记内容不完整。写作和使用语义见[任务与过程文档](../product/tasks-and-documents.md)。

**来源。** issue、report、organization_review 和 brief 可以带不可变的 `origin`：Task ID、可空的 Run ID，以及服务端派生的固定 TaskRevision。指定 Run 时采用它实际的输入修订，作者不能提交一个猜测的版本；Run 必须属于这个任务修订。早于这项能力的文档来源为空，不倒推。只有带来源的 issue 的正式首次创建操作和初稿 hash 进入认知来源，归到该固定任务修订当时的 Stage / Goal；不从标题或当前任务归属反推，也不自动订阅 report。读取和选作修复依据时仍要核固定修订和权限；来源关系不证明问题属实或已经修复。

**简报** 是类型 `brief` 的 Document；标题为“每日简报 日期”的旧 report 已归入这一类型，版本不变。文档列表按当前修订时间倒序，用（时间，编号）游标分页，标题搜索和类型筛选都在服务端。“交付报告”（`delivery_report`）不是存储类型，而是被某项任务的交付当作产物的 report，写了日期的日报除外；“其他报告”（`other_report`）是类型为 report、两样都不是的文档。保存时可以不写种类，这样的文档用 `unkinded` 列；交付过的不在里面，列在 `delivery_report`。

**日报** 还是 report，多记一格是哪一天的（`report_day`，读出来是 `reportDay`，`YYYY-MM-DD`；没写的没有这一格）。写了的列在 `daily_report`：按那一天从新到旧，同一天的几份都列，交付过的也在；`delivery_report` 和 `other_report` 里不再列它。`document.create` 可以带 `reportDay`，只收 report。已有的 report 用 `document.reportDay.set` 补上、改掉或去掉（`null`），要文档的决定权和理由；只递增文档版本，不产生新修订，正文和交付都不动。日报拿去交付时，照样查“下次同类工作先要知道的事”那一行；只存不交付的不查。不从标题猜：标题里带“日报”的，也可能是讲日报的记录；旧文档升级后这一格都是空的。

**组织复盘** 是类型 `organization_review` 的 Document，每轮一份。`document_revision.organization_review` 只保存观察起止、时区和可选的上一轮固定文档引用，随修订不可变。正文、HTML 和资源仍走普通原件合同，不把结论、团队图或改进方案拆成固定数据结构，也不在正文里注入机器分类标记。按类型查询的列表返回当前修订元数据；同一 `document_id` 能从文档库和组织复盘列表进入同一个阅读器。

- 新一轮新建文档；同轮勘误保留旧修订和理由。早期的 report 可以在有据修订时归为组织复盘，保留同一 ID 和历史。
- 选择性迁移可能留下指向未迁来文档的固定 `previous`。它是历史来源，不是可导航的现行依据；保留原值时读取不报错，新建或改指的 `previous` 仍须指向本项目可读的组织复盘修订。修复步骤见[组织复盘观察期修复](../development/organization-review-period-repair.md)。

## 5. 工作文档怎样沉淀为仓库正式文档

“沉淀到仓库文档”是两步：先把已经采纳、有依据的结论**整理成 Git 正式正文的变更**，再由仓库的构建工具渲染。第一步要选择、合并和解释内容；第二步才是确定性的构建。模型可以提出变更，不能用“文件已生成”代替内容审阅。任务完成可以触发检查，也可以在里程碑提前整理；不要求每份技术讨论都发布。

[![过程文档的固定修订和采纳决定由领域责任者择要整理成候选变更，经 Git 仓库审阅合入成正式正文，evoLoop 再按核实的提交登记回链；构建发布单独记录，原工作文档保留不改写](../assets/data-doc-promotion.png)](../assets/data-doc-promotion.html)

[打开交互图](../assets/data-doc-promotion.html) · [Archify 图源](../assets/data-doc-promotion.workflow.json)

来源和目标是多对多：几份需求或技术讨论可以共同改一份架构文档，一份需求也可以同时改产品、接口和规范。例如需求说“接续时要核对实际成果”，技术讨论比较两种交接办法，任务交付给出采用情况；责任 Session 从这些固定修订里提取成立的要求，修改仓库现有的产品验收和交接架构，而不是把整份讨论逐字搬进去。废弃方案留在工作文档；长期有价值、可公开的研究过程可以另整理到 `docs/research/`。

**回链怎样记。** 先登记目标 Git 正文的固定提交（`git_source_ref`：仓库、路径、commit、内容 hash），再在来源修订上记一条 `incorporated` 决定（`formal_source_decision`）。记决定时会读一次固定原件，读不到拒绝 `BASIS_UNAVAILABLE`；只有文档当前已采纳的修订能记 `incorporated`，否则拒绝 `BASIS_CHANGED`。命令见 [Agent CLI](../development/agent-cli.md#回链过程文档纳入了哪一页)。这条回链说明内容被整理纳入，不证明来源里的所有主张都成立；来源和目标保持各自的身份，目标不成为 Document 行。

整理时的规则：

- **先看目标现状。** 基于当时的 Git 正文生成差异；目标分支变化要重新核对，不覆盖后来的编辑。来源修订改变时保留旧候选的依据，明确是否重新整理，不悄悄换成最新版。
- **走原仓库的流程。** 领域责任者可以完成整理、改文、验证和审阅交接，不必另设固定的“出版 Session”。读取 Git 的适配器只读，写入由获授权的仓库任务完成。
- **结果分开记录。** 工作文档完成、任务验收、仓库审阅与合入、HTML 构建、公网部署各有状态。PR 已建不等于已合入；合入后构建失败只表示报告还没更新，不回写成“Git 未修改”。没有发布目标时部署记为不适用。
- **不丢历史，不双向同步。** 原工作文档保留或归档，旧 Task 仍读当时的修订；正式文档之后由 Git 演进。原件是历史依据，正式正文是现行约定，两者不自动互相覆盖。新的正式规范影响未完成的工作时，走正常的影响复核。公开的正式文档只纳入可发布的内容，不要求公开私有的工作原件。

## 6. 谁承接工作

### 职责、领域和承载

Role 的 `system` / `business` 分类和七种初始职责模板（lead、cognition、division、product、architecture、development-workflow、functional-development）有合同和查询入口。模板只是参考，不自动建 Role、绑定 Session 或分配任务。更新领域映射时核对所见的 Role 版本、理由和授权依据。

- **受管承载**以同项目、`ready`、原生 Thread 存在且正式绑定（`role_session_binding`）的 Session 为准。
- **外部 Desktop 承载**（HostLink）分别登记声称的能力、核实证据和撤销状态；已核实的人工领取能力不等于自动启动或 owned writer。未登记的 Desktop 聊天不构成 Role 的承载。
- **只读领域路由**返回承载状态和建议，`automaticStart` 为 false，不能代替当前 Run 的授权校验。领域映射不自动启动任务，登记记录也不证明某项任务已被承接或被消费者使用。

### 同一职责的多个实际承接者

同一 Role 开几个 Session 实例、什么时候增减，由试行中的分工智能体根据 Leader 的排程事实决定（DEC-059）：一次只增减一个，上一次增加的实例有被接受的交付后再加下一个，并划清各实例的工作树、文件和整合责任；新增长期职责（新 Role）由分工凭证据交使用者决定。规则见[领域合同](contracts.md)。

`Task.owner` 记负责的职责，`task_session_assignment` 补充这一轮究竟交给哪个 owned Session 或 external HostLink，并保留分派修订和接手来源（状态 `assigned`、`accepted`、`released`）。同一 Role 的两个外部聊天不能只靠正文说明或名字区分。接手确认有两种证据：指定执行者本人签收（`direct`），以及 Lead 记录的人工通信观察（`lead-observed`）；后者不是接手者签名，也不证明产品已自动投递。已存在的队列 claim 和 Run 承担实际运行的权威；改分派不得抢占在途或 `unknown` 的工作，旧来源不覆盖。

### 常驻队列

常驻队列给一组已封存的进行中 Task 记下次序、依赖、同项目的 owned Session 和总 Run 预算；采纳的队列版本才供领取。

- **各有身份。** 队列条目、领取（claim）和每次 Run 尝试各有持久身份。Run 仍是执行权威，TaskRevision 仍是正文和固定输入的权威；队列保留用于校验的固定输入快照，不维护另一份可编辑正文。
- **改序和改输入。** 排队未领取时可以按版本重排；正文或依据变化必须显式修订队列项并重新采纳，不能静默套用旧输入。
- **领取时核对**当前 Role 绑定、精确授权、Session 状态和 Task / Session 占用。结果未知时保留原操作和占用，不用新尝试抹掉。预算累计所有尝试，不因失败或改序清零。
- **上限。** 每个项目最多 200 个队列，每个队列最多 100 项，总 Run 预算 1 到 100；超额创建明确拒绝，不以列表截断遗漏调度对象。

**停止一项已知失败的工作。** 取消已知失败的 Task 后，队列控制者可以按原 claim、最后失败的 Run、条目和恢复门的所见版本记录 `queue.stop`。不可变的停止决定保存原因和下一责任人，原 attempt、Run 和累计预算都还在；claim 以 `stopped` 释放，腾出占用。它不产生 Delivery、使用观察或 Task 关闭，也不能满足依赖项要求的 `accepted` 释放。恢复门保留原失败原因，要另有显式的恢复决定，该 Session 才能承接新工作。

业务对象、命令记录和待发意图在同一项目事务中提交，原生 Turn 的实际启动和回读另行对账；机制见[存储设计](storage.md)。

### Session 资料与消息

- `session_profile` 只维护项目内的展示名、用途、当前或历史归类、常驻或临时说明；不改底层聊天的名字，也不授权启动。
- `session_message` 保存发送者、实际收件目标、固定上下文和回复链；`session_message_processing` 保存原生处理操作、Thread 内的 Turn、只读策略指纹和答复。
- 普通问一句话不需要制造 Task，消息答复也不等于交付或验收。

## 7. 负责人讨论

负责人讨论（`discussion`，类型 allocation、direction、task_collaboration）和其他写入一样经授权的命令接口提交。准备时固定 Goal / Stage 版本、所选的 Task 修订和已采用的过程文档；承接观察和讨论决定追加到交接文档的修订里，人工登记者和时间单独标明。修改要核对讨论版本和交接文档的现行修订，避免覆盖在文档入口另做的修改。后续对象只建立固定链接，执行和亲用仍按各对象的记录验证；纠正决定保留旧事件，并要求重新核对后续链接。目标会话标签或引用不构成原生会话归属、送达或自动回写的证明。

**文档被另外改过时。** 通用的文档修订推进了所属 Document、而 Discussion 仍登记旧版时，普通决定拒绝 `DOCUMENT_CHANGED`。`discussion.decision.record.documentRecovery` 提供显式的受控接续：

- 同时核对 Discussion 版本、最新决定、实际当前的 Document 修订和 `expectedDocumentVersion`，要求同项目、所属、非归档的 Markdown 原件和两版 hash 可核。
- 新修订以实际编辑的版本为 parent，追加旧和新的固定修订、hash、读入版本、确认者和时间、理由，再追加决定；Document 和 Discussion 在同一事务各推进一次。不改写旧版或已采纳指针。
- 没有失配、版本过期、范围或权限不符都拒绝。确定被拒后的重新判断属于新意图；回包未知时先用原操作 ID 对账。

**分工讨论到实际承接者的关系来源。** 分工探索不另建 Role 来源、试行或正文表。Discussion 的固定准备、决定和 action 事件，Role 的修订、决定和回看，Task 修订和具体分派历史各自保持权威；反查索引只是读取加速。`targetSessionRef`、Role 提议的 `sourceRef` 和手工交接文本不是可信的 Session 外键；RoleSessionBinding / HostLink 只证明成员或接入关系。

- 讨论连到具体会话，只经正式的 Task action link 和同修订的 `accepted` 分派历史。
- 历史分派必须保留：A 释放后转 B，不能抹掉 A，也不能拿 B 的回执改写 A。Task 启动或派发升修订后，旧的接受记录不自动证明新 Run 的输入；当前分派、目标版本、旧决定是否被取代分别读取。
- 没有路径就明确写未登记或未知，不按同职责推断，不为了页面造对象。
- 读取用同项目的只读事务和有界的路径分页；旧的语义索引和原生轨迹不因反查自动深读。Role 试行成本和效果引用的文本，与真实的 Run、交付、消费者观察分开展示；回看决定不代替实际使用。权限和更正规则见[领域合同](contracts.md)。

## 已决定、还没做

- **自动化整理。** 工作台的“整理到仓库文档”入口和自动生成候选变更都还没有。
- **无 Task 的直接 Session 关系**仍后置。
- **过程文档的完整富文本协作编辑**后置。
