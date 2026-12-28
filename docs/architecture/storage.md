# 存储逻辑：主数据、固定依据与外部引用

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[接口合同](contracts.md) ｜ 下一页：[包架构](packages.md)

这一页回答写迁移、查库或排查数据问题时要先知道的事：数据实际存在哪些表里，表之间怎样关联，哪些键是所有表共用的，一次命令怎样在一个事务里保持一致并且可以安全重试，较大的原件文件放在哪里，删除和恢复的边界在哪。读完应该能找到任何一类记录所在的表和它所属的迁移，判断一次写入会改动哪些行，并知道哪些问题不能只靠恢复数据库解决。

依据是 `packages/adapter-postgres/schema/` 下的迁移文件和 `packages/adapter-postgres/src/` 里的读写代码；本页和代码不一致时以代码为准。对象的语义和状态合同见[领域合同](contracts.md)，对象关系的概念模型和文档怎样沉淀见[项目数据](project-data.md)，部署、发布前备份和换主机见[部署与迁移](deployment.md)。

下图是项目主数据的骨架：任务、过程文档、固定依据和职责。运行侧的表见[第 4 节](#4-运行侧sessionrun证据调度与通知)。

[![项目主数据的表关系：task 与不可变的 task_revision、每个修订一套 basis_set 及其成员；过程文档头、不可变修订、批准决定和原件登记；导航链接和改版复核；职责与职责修订](../assets/storage-core.png)](../assets/storage-core.html)

[打开交互图](../assets/storage-core.html) · [Archify 图源](../assets/storage-core.erd.json)

## 1. 数据放在哪里

| 存放位置 | 保存什么 | 不保存什么 |
| --- | --- | --- |
| 协调服务的 PostgreSQL | 项目、Task 及修订、过程 Document 及修订、固定依据、导航链接、日程、职责、Session 与 Run 记录、交付与验收证据、队伍、通知、操作记录和 outbox、外部绑定 | Git 正式文档正文；运行时里的原生聊天历史 |
| Hub 的 PostgreSQL | 账号、邀请、登录会话、项目成员与权限、个人令牌、服务身份、机器接入和审计（[第 5 节](#5-hub-的数据库)） | 项目内容 |
| BlobStore（仓库外的受控目录） | 较大过程文档的主文件和资源文件，按内容 hash 存放（[第 8 节](#8-原件文件)） | 业务身份和权限：这些都在 PostgreSQL 登记 |
| 各项目的 Git 仓库 | 正式产品、架构、开发文档和配置约定 | 不进 `process_document` 表；需要引用时登记 `git_source_ref`，固定 repo、path、commit 和内容 hash |
| 运行时（Codex、Claude） | 真实的聊天和运行历史 | evoLoop 只保存 Thread、Turn 等标识和有界的观察投影 |

过程文档修订的载荷、内容 hash 和保存时的资源清单是历史事实，写入后不改；当前权限、原件能否读到、资源核验结果、是否采纳和同步进度是随时间变化的观察或决定，另行记录。原始 HTML、图片和 Markdown 与供检索的提取文本分开；HTML 构建视图和外部投影不能冒充权威原件。

## 2. 共同键和约束写法

**所有项目内的表都以 `project_id` 开头。** 主键是 `(project_id, 对象 ID)` 或以它开头的复合键，外键也带 `project_id`，所以即使 ID 是全局唯一的 UUID，错项目的关联也建不起来。复合外键只防误关联，不是访问授权：查询、命令和关系遍历都要在服务端按已验证的身份和项目成员范围检查权限，不信任模型自报的 Role。现在不能凭 `project_id` 字段宣称多租户隔离；数据库 RLS 等加固需要单独验证。

不以 `project_id` 开头的只有实例级的几张表：`native_execution_environment`、`coordinator_lease_epoch`、`instance_drain`（单行，主键 `singleton`）、`instance_drain_event`，以及用全局自增序号做主键的 `leader_work_change`、`sched_event`（它们仍有 `project_id` 列）。

对象 ID 不等于外部记录 ID、Git 路径或标题。外键都不带级联删除。

全库反复使用下面几种写法，读一张新表时先认出它属于哪一种：

| 写法 | 怎样实现 | 例子 |
| --- | --- | --- |
| **头表＋不可变修订** | 头表存当前指针和 `version`；每次更新 `version` 恰好加 1（触发器 `advance_head_version`）。修订表 `(…, version)` 唯一，写入后拒绝更新和删除 | `task`/`task_revision`、`process_document`/`document_revision`、`schedule_definition`/`schedule_revision`、`role_definition`/`role_revision` |
| **只追加** | 触发器 `deny_immutable_change()` 拒绝 UPDATE 和 DELETE，报 `23514` | 各类决定、回执、事件、`operation_journal`、`outbox_event` |
| **身份不可改** | 状态列可以推进，身份和来源列由触发器保护 | `runtime_session`、`runtime_run`、`task_document_link`、`impact_review` |
| **延迟约束** | 头表与修订互相引用的外键和跨行检查是 `DEFERRABLE INITIALLY DEFERRED`，在提交时才核对 | 先建 Document 头、再写首个修订、再记批准决定并设采纳指针，可以在同一事务里完成 |
| **部分唯一索引** | 用 `WHERE state IN (…)` 限定“同时只有一个进行中” | 同一 Task、同一 Session 各至多一个未结束的 Run；同一 Task 在队伍里只排一处 |
| **事务级咨询锁** | `pg_advisory_xact_lock`：每个命令事务按项目加锁；需要提交有序的日志用固定前缀的锁 | 命令事务；`leader_work_change` 与 `sched_event` 共用 `leader-work:<project>` 锁，项目内后取号的不会先提交 |

唯一键的列都应非空：普通 UNIQUE 不把多个 NULL 当冲突，确需把 NULL 当同值时用 `NULLS NOT DISTINCT`（例如 `task_attention_threshold_revision`）。

## 3. 项目主数据：任务、文档与依据

### 任务和固定依据

Task 头说明当前目标和状态；接受任务或改变执行语义（目标、判据、责任）时，插入一条不可变的 `task_revision` 和一整套 `basis_set`。**Run 的复合外键指向 `basis_set(project_id, task_id, task_revision_id, basis_set_id)`**，所以旧 Run 的目标、判据和依据都能回放，不随当前任务或文档改版而变。

- **正文只有一份。** Task 不存正文：头表和每个 TaskRevision 都固定引用一个主 DocumentRevision（`content_document_id`、`content_revision_id`），读取时联结得到正文。主正文文档的身份写定后不可改，每个 Task 一个。
- **依据集合封存后不能改。** `basis_set` 每个 TaskRevision 至多一套，`sealed` 只能从 false 改成 true 一次，空集合不能封存，集合不能删除；封存后 `basis_member` 不能增删改。改依据要新的 TaskRevision 和新的集合。
- **状态与依据。** 新 TaskRevision 只能是四态 `todo`、`in_progress`、`done`、`cancelled`；`in_progress`、`done` 必须带已封存的依据集合。旧修订保留迁移前的状态值（`proposed`、`ready`、`active`、`review`、`blocked`、`deferred`），只读。
- **旧数据怎样迁过来。** 迁移 012 把每个旧 Task 的 `goal` 原字节存成主文档的修订（每个历史 TaskRevision 一条），保留旧 TaskRevision 的 ID、状态、验收和 Run、依据、操作记录；只有当前状态映射到四态。已封存的依据集合没有补写成员，旧操作摘要没有改动。日程修订里历史的 `task_template` JSON 保留原样，读取时把旧的 `goal` 投影成正文，新模板写 `content`（`scheduling-rows.ts`）。
- **依据的唯一写入入口是 `basis_set`/`basis_member`。** 导航用的“任务依据”关系若要物化，必须由集合在同一事务里派生并且只读，不能从导航链接另编辑出第二份基线。

`basis_member` 只能指向过程 DocumentRevision。Git 正式文档等外部来源用 Task 的外部引用槽固定（`task_external_ref_*`，见下文）。

来源被撤回、过程文档被取代或 Git 来源不可达时，受影响的任务标为待复核；派发前还要再核一次固定引用是否仍有效，不能只靠后台影响扫描已经完成，无法确认时暂停派发。

### 过程文档和原件登记

`process_document` 只用于过程文档。头表有当前修订和已采纳修订两个指针；**已采纳指针必须对应一条批准决定**（`document_decision`），由提交时的约束触发器核对，不是单行 CHECK。批准另追加决定，不原位改修订。

`document_revision` 不可变，要点：

- `body` 与 `payload_ref` 恰有一个非空。Markdown 和小型自包含 HTML 内联在 `body`；较大的报告和资源包放进 BlobStore，`payload_ref` 指向 `document_blob_ref` 里该修订的主文件，每个 `payload_ref` 只属于一个修订。
- `format` 是 `markdown` 或 `html`，`media_type` 与之对应；`original_name` 保留上传名（不超过 240 字符、不含路径分隔符）；`entrypoint` 只用于外置的 HTML；`assets_manifest` 逐项记录资源的相对路径、媒体类型、大小和字节 hash。
- 提交时触发器核对：主文件已登记且 hash、媒体类型一致；清单中的每个资源都已登记并且一致，登记数与清单数相等。资源不齐就提交不了，不会出现“登记成完整可读但缺资源”的修订。
- `revision_number` 在每份文档内从 1 连续编号，`(project_id, document_id, revision_number)` 唯一，也是修订列表分页的索引。插入前触发器锁住文档行、取已有最大值加 1；调用方显式给出序号会被拒绝（`23514`），所以逐行导入历史时不会悄悄换掉源主机的序号，导入方式须另定。完整的 `pg_dump`/`pg_restore` 不受影响：触发器在 post-data 段、表数据载入之后才创建（已用 `pg_restore --list` 核对顺序）。迁移 069 沿 `previous_revision_id` 链回填，不是单链（分叉、多个根或断链）的文档按 `created_at, revision_id` 编号。发布前的检查与发布后的 `VACUUM` 见[发布新版本](deployment.md#2-发布新版本)。
- 缺失资源后补或原件修改要形成新修订；相同原件重新可达只追加观察，不改正文和 hash。历史下载也受当前权限约束。

文档的用途 `kind` 可空，取值 `task`、`issue`、`spec`、`discussion`、`report`、`organization_review`、`brief`；状态 `status` 是 `draft`、`published`、`archived`。`issue`、`report`、`organization_review`、`brief` 可以记下产生它的 Task 修订和 Run（`origin_*`，Task 两列要么都有要么都空）。迁移 119 只把标题恰为“每日简报 ＋日期”的 `report` 改成 `brief`，版本不变。`report_day` 是哪一天的日报，可空，只有 `report` 能写（迁移 218）。

### 关系：导航链接和固定依据分开

两种关系分开存：

| 关系 | 表 | 回答什么 |
| --- | --- | --- |
| 导航链接 | `task_document_link` | “这里有相关文档”。只指文档身份，`(task_id, document_id)` 唯一；不能删除，身份和建立者不可改；不隐含采用哪一版 |
| 固定依据 | `basis_set`/`basis_member` | “这次按哪一版执行” |
| 外部固定引用 | `task_external_ref_decision`/`_head`/`_snapshot` | 某个 TaskRevision 固定采用了哪个外部来源的哪一版 |
| 改版影响 | `impact_review`/`basis_decision` | 文档出了新修订，引用旧修订的任务由谁决定采用新版（`adopt`）还是保留旧版（`retain`） |

例如任务链接 `DOC-1` 只表示相关；依据固定为 `DOC-1 r2` 才表示这次按 r2 执行。出现 r3 后，`impact_review` 记一条 r2→r3 的待复核，责任者的决定写进 `basis_decision` 并产生新的 TaskRevision；旧 Run 仍指向 r2。其余关联（交付属于哪次 Run、观察针对哪个交付、通知来自哪个事实）都是各表里带 `project_id` 的类型化外键，没有通用的关系表。

### 外部来源

Git 正式文档用 `git_source_ref` 登记：repo 身份、不以 `/` 开头且不含 `..` 的路径、40 或 64 位 commit、内容的 SHA-256、状态 `reachable`/`unavailable`/`withdrawn` 和观察时间；`(repository_id, source_path, commit_hash, content_hash)` 唯一，登记后不可改。仓库 HEAD、同名路径或相同 hash 都不能代替固定 commit；路径移动要新登记一条，旧引用保留。

`formal_source_decision` 记录一个过程文档修订与一条 Git 来源之间的决定（`adopted`、`rejected`、`incorporated`），不可变。

Task 的外部引用按“槽”固定：`task_external_ref_decision` 每次决定（`adopt`、`retain`、`replace`）记下来源种类、引用 ID、来源修订、内容 hash 和当时观察到的现行版本，`(task, slot, slot_version)` 唯一且不可变；`_head` 指向每个槽的当前决定；`_snapshot` 把某个 TaskRevision 用到的槽版本固定下来。

### 主数据表清单

目标、阶段、计划和关注项这些表围绕 Task 记录方向和计划，不替代 Task 的状态。

| 表 | 迁移 | 记录什么，关键约束 |
| --- | --- | --- |
| `project` | 001 | 项目：只有 `project_id`、`title`、`created_at` |
| `project_member_name_revision` | 132 | 项目内成员的显示名修订；升级时保留已有标签，新项目从空目录开始，改名追加新修订 |
| `task` | 001、012、026 | Task 头：当前修订、`version`、标题、验收、负责人、四态 `state`、`kind`、主正文两列、`domain_id`；头必须与当前修订一致 |
| `task_revision` | 001、012、026、095、122、127 | 不可变快照，`(task, version)` 唯一；`kind` 取 `implementation`、`research`、`validation`、`defect`、`documentation`、`operation`；`visual_evidence`（jsonb）；`method` 是说明这类工作怎样做和验收的项目 skill 名，或 `new`，空表示没声明 |
| `basis_set` / `basis_member` | 001、013 | 见上；`basis_set.retentions`（jsonb 数组）记复核检查点，封存后不变 |
| `task_document_link` | 001 | 导航链接，见上 |
| `impact_review` / `basis_decision` | 001 | 改版复核：from 与 to 修订不同；`pending` 只能离开一次，变成 `resolved`（必须有决定）或 `superseded`；不能删除；每条复核至多一个决定，决定不可变 |
| `task_proposal` | 002、040、062、095、117、121、161、185、216 | 每个 TaskRevision 的提议：阶段、消费者、是否要求实际使用、证据、停止条件；`acceptance_mode`；`acceptance_target`（含由声明的业务身份直接验收的 `named_agent`）；`acceptance_precondition` 写明验收前要满足什么；`completion_boundary` 是 `delivered` 或 `merged`，空表示这一列出现前的 Task、按 `delivered` 关闭，新 Task 必须声明，由 coordinator 的 `requireCompletionBoundary` 强制、不在数据库里强制；`acceptance_purpose` 是 `opinion` 或 `acceptance`，只在 `human_required` 时可填，旧行未知；`flow_name`、`flow_version`（161）同空或同有，指向登记时固定的流转修订；`flow_adopted_from`（185，jsonb）是写了消费者的 Task 被流转接管时原来写的 `consumer` 和 `acceptanceTarget`，只和 `flow_name` 一起出现；`flow_released_from`（185，jsonb）只在解除固定的那一版上，记离开的 `flowName` 和 `flowVersion`，和 `flow_name` 互斥；`parts`（216，jsonb）是这件任务要交的几样，空表示只交一样，数据库只要求它是数组 |
| `task_judgement` | 002 | 对 TaskRevision 的判断：`approve`、`needsEvidence`、`defer`、`reject`，带理由、证据和复看条件 |
| `project_goal` / `goal_revision` | 002 | 项目目标及修订：结果、消费者、授权、范围、负责人 |
| `goal_measure` / `goal_reading` | 227 | 一个目标看哪个数、要到多少，和每次读到的。只加不改：登记以最新一条为准，读数写错了再写一条，`corrects` 指向写错的那条 |
| `project_stage` / `stage_revision` / `stage_review` | 002、010 | 阶段（`proposed`、`active`、`reviewed`）、修订与阶段复核；更正复核时新复核用 `supersedes_review_id` 指向旧复核，旧复核保留 |
| `stage_phase_key` | 101 | 阶段与路线阶段号（M0、M0.5、M1…）的链接，每个阶段至多一行。现在没有页面读它，新的关联记在 `stage_milestone.ladder_keys` |
| `stage_milestone` / `_history` | 118 | 阶段作为里程碑的四个字段：简称、截止日、怎样核对、为哪些验证层级提供证据 |
| `task_stage` / `_history` | 118 | Task 归属哪个阶段，或不归属的理由；与 Task 修订链分开存 |
| `task_work_plan` | 042 | 可选的计划开始、截止和优先级，不替代 Task 状态 |
| `task_dependency` / `task_dependency_head` | 042 | Task 之间的依赖，可跨队伍；应用层校验依赖图，派发前要求前置任务的当前修订已关闭或已放行 |
| `task_attention_threshold` / `_revision` | 054 | 项目或阶段的关注门槛，以修订留历史，修订不可变 |
| `task_attention_follow_up` / `_revision` | 054 | 单个 Task 的检查点：在等谁、决定、已采取的动作、下次检查时间，以修订留历史 |
| `task_attention_item` / `_event` | 054 | 同一 Task 的同一信号同时只有一条打开的关注项；变化逐条追加为不可变事件。语义见[阶段等待](contracts.md#阶段等待由事实推导) |
| `decision_request` | 102、126、170 | “请你确认”的结构化来源：请求人、被请求身份、可选 Task、主题、问题、选项、状态 `open`/`answered`/`withdrawn`/`expired`、答复与理由（可空）、发起会话与轮次、到期时间与默认答案、卡片标记、版本；只有被请求的身份能答复；`reader_brief` 是请求人给读者“今天”卡片写的可选说明。语义见[待我决定与决定请求](contracts.md#待我决定与决定请求) |
| `decision_request_delivery` | 170 | 答复或到期后送回发起会话的记录：每条请求一行，固定消息编号和操作编号，状态 `pending`/`posted`/`blocked`/`skipped`、目标会话、是否送到原会话、原因、尝试次数、投递时间。“会话已读”不存这里，取自该消息的处理记录 |
| `business_domain` / `_revision` | 026 | 业务领域及负责的 Role、路由理由和授权证据；`task.domain_id` 指向它，旧 Task 为空 |
| `discussion` / `discussion_event` | 011、028 | 讨论（`allocation`、`direction`）及其事件（`prepared`、`handoff`、`decision`、`action`）；任务协作沿用这套日志并加 `collaboration_*` 列，正文仍在 DocumentRevision |
| `process_document` | 001、012、017、119、218 | 见上 |
| `document_revision` | 001、005、045、069 | 见上；`organization_review`（jsonb）是组织复核文档的结构化内容 |
| `document_decision` | 001 | 文档修订的批准决定，不可变 |
| `document_blob_ref` | 005 | 修订的主文件（`main`）或资源（`asset`，带相对路径）登记：内容 SHA-256、大小（不超过 16 MiB）、媒体类型；每个修订一个主文件，资源路径在修订内唯一；不可变 |
| `git_source_ref` | 005 | 见上 |
| `formal_source_decision` | 008 | 见上 |
| `task_external_ref_decision` / `_head` / `_snapshot` | 008、009、024、025 | 见上；`study_provenance` 记研究来源 |

## 4. 运行侧：Session、Run、证据、调度与通知

[![运行侧的表关系：日程修订和触发生成 Task；Session 队伍项排 Task；Run 固定修订和依据集合并属于一个 Session；交付指向 TaskRevision 和来源 Run，使用观察和关闭指向交付；Session 的消息和处理；Leader 通知投给 Session](../assets/storage-runtime.png)](../assets/storage-runtime.html)

[打开交互图](../assets/storage-runtime.html) · [Archify 图源](../assets/storage-runtime.erd.json)

Run 结束、Task 通过验收、成果被实际使用是三条不同的记录：运行完成不改写 Task 的验收或实际效果，交付、使用观察和关闭各自追加。行为合同见 [Session 运行时](session-runtime.md)和[领域合同](contracts.md)。

### 职责与 Session

| 表 | 迁移 | 记录什么，关键约束 |
| --- | --- | --- |
| `role_definition` / `role_revision` | 006、022 | 职责头（`candidate`、`trial`、`active`、`retirement-pending`、`retired`、`rejected`、`deferred`）与修订；新修订必须写明有界的创建授权，旧授权原样保留 |
| `role_decision` / `role_trial_review` | 006 | 对职责修订的决定（`accept-trial`、`reject`、`defer`）；试行复核（`continue-trial`、`activate`、`merge`、`retire`）带效果和成本证据及基线对比 |
| `role_handoff` / `role_handoff_event` | 006 | 职责交接（`task`、`knowledge`、`session`），`prepared` → `acknowledged` |
| `role_session_binding` | 006 | Session 承担哪个 RoleRevision，每个 Session 一行；换窗口不新建 Role |
| `role_runtime_revision` | 068 | 只追加；第 1 个修订固定 Role 的运行时，之后只改 skill 选择，选择内容由校验函数约束；新 Session 插入时触发器拒绝与 Role 绑定不一致的运行时。迁移按已有 Session 回填首个绑定 |
| `role_host_link` / `_revision` | 026 | Role 与外部宿主的链接，声明的和核实过的能力分列 |
| `role_session_notice` | 124 | 给 Session 发职责说明时预留的普通消息 ID，每个 Session 每个修订一行；预留不是送达回执；绑定固定首次说明，后来的候选不替换最后一次被接受的说明 |
| `runtime_session` | 004、018、035、036、043、067 | Session：Role、工作目录、授权范围、模型、沙箱和审批策略、状态（`reserved`、`creating`、`ready`、`unknown`、`closing`、`closed`）、原生 Thread（全库唯一）；身份不可改、不能删除；关闭的操作与核实时间；原生环境 epoch；运行时确认的模型和提供方；`runtime_provider` 只能是 `codex` 或 `claude`，写定后不可改，已有行记为 `codex` |
| `runtime_session_actual_model` | 099 | Session 任一 Turn 最近回报的确切模型 |
| `session_profile` / `_revision` | 032、052 | Session 或宿主链接的显示名、用途、成员关系、任期，以及身份颜色和标记；不用原生聊天标题 |
| `session_execution_profile` / `_revision` | 034、036、051 | 启动配置（模型、沙箱、审批、目录、授权范围、推理强度）的版本和生效状态（`active`、`pending`、`attempting`、`unknown`、`rejected`）；保存的目标不等于已在原生侧生效 |
| `task_session_assignment` / `_revision` | 032 | Task 指派到哪个 Session：`assigned`、`accepted`、`released`，带确认方式和证据 |
| `task_assignment_confirmation` | 087 | 按分派版本记录执行确认：`verdict`、`plan`、`missing`、`expectedRevisionId`，不可变；`confirm` 必须有 plan，`return` 必须有 missing |
| `session_recovery_gate` / `session_recovery_decision` | 034、039、083 | 每个 Session 一道恢复门；决定是 `retry_failed` 或 `resume`，每个门版本至多一个。预检失败（`requested` → `failed`，没有原生 Turn、没有队伍占用）不再关门；派发后的原生拒绝、未知或中断结果和真实失败仍然关门 |
| `session_message` / `_processing` / `_read_receipt` / `_schedule` | 031、048、079、084、090、114、128 | 发给 Session 的消息、每条消息至多一条处理、读取回执和业务让行标记。处理记中断请求、失败类别 `failure_category`（原生错误类别，协调器据原生历史证实未启动时写的 `never_started`，或引擎在开始前就拒绝时写的 `refused_at_start`）、回复来源 `response_kind`（外部连接器只能发原生回复正文）；消息记被停止的 Run 取代的标记（只有发送者能撤销或确认）和 Hub 签名发送者的来源 `sender_origin`（空表示本机身份）；已绑定 Turn 仍在核对完成时，只在消息上记等待原因 |
| `session_message_review_nomination` | 181、186 | 统筹或需求点名架构审核的凭据，和那条消息在同一事务里写入，不可改：点名人的身份类别、收件会话、固定 Task 修订、消息全文；`review_ref`（186，由全文里的点名行算出）是所点的 `仓库#PR`，合并闸门和流转都读它 |
| `session_message_rate_limited_attempt` | 190 | 模型服务没有容量时被拒的那次处理，整行保存、只追加；有了这一行，原处理才能移走，消息才能带着 `retry_at` 回到队列 |
| `session_message_manual_stop_evidence` / `_preflight` | 049、050 | 外部核实停止原消息 Turn 的证据，只追加；新停止必须指向停止前抓取的身份锚点 |
| `session_native_input_request` | 037 | 原生运行时向人请求输入的记录 |
| `session_native_observation` | 038 | 每个 Session 一行有界的当前投影；原生历史不进这张表 |
| `session_observation_head` / `_change` | 030 | 每个项目一个计数器和按提交顺序的变化日志，只存元数据，可重建，不是正文的第二份权威 |
| `pre_turn_review_decision` | 056 | 把复核操作 ID 绑定到原始意图与结果，同一 ID 只读回首次结果。配套的 `runtime_run.pre_turn_proof`、`session_message_processing.pre_turn_proof`（055）是带来源的写者冲突凭证和一次性续接许可，由触发器保护；更早的未知操作没有凭证，不能重放 |
| `session_compaction` | 058 | 每个原生压缩请求一条持久意图；同一 Session 同时至多一条 `unknown` 或 `accepted`，同一恢复门版本至多一次；触发器保证压缩不打开恢复门 |
| `session_direct_input` | 059、096、172 | 不可删除、身份不可改的即时输入证据；`start` 必须对应一条消息处理，`steer` 必须有期望 Turn，`accepted` 必须有实际 Turn；原处理终态后只释放对应的恢复门。允许 `mode=start`、`rejected`、没有处理槽位、来源是同 ID 排队消息的一行：直启在预占时因可证明未送入的原因（主回合未绑定、已有运行中的 Turn）被拒，文字存成一条排队消息。迁移 171 增加可空的 `from_message_id`（同 Session 的排队消息，只能用于 `steer`，写入后不可改，一条消息至多一个未被拒绝的插话），见 [Session 运行时 · 把已排队的消息插进正在进行的这一轮](session-runtime.md#把已排队的消息插进正在进行的这一轮) |
| `session_retirement_decision` | 062 | 临时 Session 退役决定，不可变；`closing` 前由触发器核对 |
| `session_usage_daily` | 081、112 | 每个 `(project_id, session_id, day)` 一行，只累加运行时报告的输入、输出、缓存输入与成本；`cost_reported=false` 表示至少有一笔没报费用，读取时不能把该日成本显示为 0；`day` 是项目配置时区的日历日，不存原生正文。`cost_scope`：迁移 112 之前的行标 `runs_only`（费用只含 Run，token 含全部轮次），之后默认 `all_turns`；历史不重写，因为过去消息 Turn 的费用没有存进库里；这一列可以单独忽略 |
| `session_start_event` / `session_attention` / `_delivery` / `_skip` | 111 | Session 启动结果序列（预检失败的 Run、被拒的预留、完成的 Run），不可改。连续三个结果同一原因失败（`RECIPIENT_UNBOUND` 与 `BUSINESS_IDENTITY_UNBOUND` 算同因）时产生一条关注项，给 Leader 一条立即级通知，并给需求 Session 各发一条消息；中间有完成的 Run 或别的原因就重新计数，第四个起不重复。没有需求 Session 可投时记下原因，有了并投递后清除 |

### Run、交付与验收证据

| 表 | 迁移 | 记录什么，关键约束 |
| --- | --- | --- |
| `runtime_run` | 004、014、015、034、035、055、067、078、094、099 | 一次运行：复合外键到 `basis_set` 和 `runtime_session`；`operation_id` 唯一；输入和输入 hash；状态 `requested`、`dispatching`、`running`、`completed`、`failed`、`interrupted`、`unknown`；同一 Task、同一 Session 各至多一个未结束的 Run；原生 Turn 在项目内唯一；来源不可改、不能删除。另有评估归属列、执行配置快照、`usage` 与 `cost_usd`（空表示运行时没报）、`failure_category`（额度、鉴权、上下文超长等，额度和鉴权类失败据此开提供方暂停，并让该 Run 关闭的恢复门随暂停解除一起恢复）、`actual`（运行时实际回报的模型、推理强度和子代理模型，没观察到的字段留空，不从配置填） |
| `runtime_run` 停止标记 | 078、079、136 | `stop_requested_at`、`stop_reason`、`stop_requested_by` 要么全空要么全有，写入后不可改；不新增 Run 状态。同一事务把该 Run 已签未封存的提交（`submitted`、`blocked`）改为 `rejected: RUN_STOPPED`，并标记同一 Session 里同一 Task 的排队消息被取代。停止和消息被取代都记录原请求时刻。提交与消息各自的更新时间取原更新时间和请求时刻中较晚者，避免毫秒级请求覆盖同一毫秒内更晚的微秒级记录。触发器拒绝引用已停止 Run 的新提交和交付，以及 Task 上有未结束的已停止 Run 时不带 Run 的交付；已停止 Run 的失败或中断不关开着的恢复门，也不发 Leader 通知 |
| `runtime_record_event` | 004 | Run 或 Session 的事件，不可变 |
| `ordinary_run_submission` | 041 | 受管执行者在 Run 里本人署名的首个提交意图，每个 Run 一条：`submitted`、`blocked`、`sealing`、`unknown`、`sealed`、`rejected`；原命令和 Run 绑定不变，预留未来 Delivery 的操作 ID |
| `delivery` | 002、015、040、213、216 | 交付：TaskRevision、成果地址与修订、内容 hash、技术结果与证据；`run_id` 以同项目同 Task 的外键固定来源 Run（旧行为空）；提交者和来源 Run 版本；`recorded_after_run`：固定接收者在 Run 完成后、没有签名提交时补记的（必须带 `run_id`，每个项目每个 Run 至多一条，旧行为 false）；`parts`（216，jsonb）：主件以外的几样，没有就是空；用签名提交登记的，由触发器核它和签字的一样 |
| `consumer_observation` | 002、131、184 | 消费者实际使用的观察：观察者、结果、证据；`condition_review`（jsonb）是对条件的复核；`review_verdict`（184）是流转审核步的具名结论（`pass`／`changes`／`reject`／`owner`），与 `result` 一一对应 |
| `task_closure` | 002、019、029 | 关闭：依据交付或已定的认知决定，两者互斥；重开的 Task 可以关闭更晚的修订，每条关闭不可变 |
| `task_acceptance_relay` / `_human_read` / `_observation_link` | 062、070 | 验收接力：同一 Delivery、阶段与范围只有一条现行安排；验收消息开始前、Task 关闭前各有触发器核对；`session_message_processing.role_context` 派发后不可改。关闭规则：有现行正式安排时，只要求每条正式安排的指定收件人对该 Delivery 有已关联的 `used` 观察，候选安排保留历史、不阻塞；没有正式安排时逐条核对现行候选安排，不能用一条观察掩盖另一条未满足的安排。语义见[验收接力与退役](contracts.md#验收声明接力与关闭条件) |
| `task_acceptance_relay_release` | 109 | 谁、为何、从哪个状态释放一条不可能再满足的接力，让它退出关闭闸门；不可改 |
| `task_acceptance_precondition_mark` / `_void` | 095、103、116 | 复核者声明某交付的前置（发布、迁移、重启等）已满足，没有标记时显示等待而不是可验收；`satisfied_at` 记前置发生时间，服务拒绝早于交付的时间，旧标记为空。标记写入后不可改，撤回另记一行（谁、何时、为何），再标记是下一代 `generation`。标记也在 `leader_work_change` 里取号，读工作索引的人会看到 |
| `evaluation_head` / `_revision` / `_attempt` / `_assessment` / `_conclusion` | 014 | 评估定义按版本存；尝试、评估和结论只追加，用 `supersedes_id` 更正；尝试指向 Run，评估指向交付和观察 |

### 调度：日程、队伍与派发

日程到点生成 Task 后只分发，不立即开始，也不新建 Session；队伍轮到时才开 Run。Schedule 是定义，Task 是实际工作，两者的状态和 ID 不合并。

`schedule_occurrence` 以 `(project_id, schedule_id, planned_at_utc)` 为主键去重：修订号只是被观察的基线，不是同一时点再建一个 Task 的理由；改版改变某时点该不该触发时，先对账旧实例并记录重算决定。触发记录指向计算时实际用的 ScheduleRevision，定义改版不改写旧触发。

| 表 | 迁移 | 记录什么，关键约束 |
| --- | --- | --- |
| `schedule_definition` / `schedule_revision` / `schedule_decision` / `schedule_occurrence` | 003 | 日程头（`active`、`paused`、`stopped`，水位）；不可变修订固定时区、规则、错过和重叠策略、Task 模板与授权范围；决定（`create`、`revise`、`watermark`）；触发（`created`、`queued`、`skipped`），`operation_id` 和 `task_id` 各自唯一 |
| `schedule_dispatch_policy` / `direct_dispatch_list` / `schedule_dispatch_log` | 108、223 | 定时直派（223 起 Role 按上次点过头的文字比）：日程的分发模式、状态、等待上限、每日预算、批准时的模板与 Role 修订、连续失败和跳过数；Role 的直派名单；每次到点的派发决定。Task、派发意图和“不发待分诊”在触发的同一事务里，派发在事务外追加队伍，可重启恢复；待分诊触发器在直派意图下对这一次插入静默；函数 `schedule_direct_intent`、`schedule_direct_note_skip`、`schedule_direct_fall_back`；队伍事件上有熔断触发器，日程修订上有模板守卫 |
| `task_timing_series` / `_revision` / `task_timing_occurrence` / `_revision` / `task_timing` | 057 | 普通 Task 的一次与每日复制：系列以首个 Task 为根且唯一；每个时点 `(series, planned_at_utc)` 唯一并关联生成的 Task；系列修订和时点记录不可变，未生成的时点改期另记修订。语义见[一次与每日复制](contracts.md#普通-task-的一次与每日复制) |
| `task_timing_dispatch` | 134、219 | 新观察到的每日时点请求派发，升级不重放历史；视图 `task_timing_dispatch_target` 选目标 Session（219 起按 Role 最近一条被接受的修订，待定的修订不影响）：有直派名单就以名单为准（空名单也算），没有名单时 Role 恰有一个活的受管 Session 才确定；Session 忙不改变目的地 |
| `flow_revision` | 160、161、171、183、187、188 | 流转清单按 `(project_id, name)` 追加修订，不可改；每版记所核的团队版本；视图 `flow_current` 取每个名字的最新一版。161 加 `flow_pick_member`（选检查人）、`flow_duration`、视图 `flow_check_not_started` 和 `escalate_flow_checks`；171 加 `flow_of_delivery`（交付所固定的流转修订）；183 加 `flow_pick_seat` 和待派队列的 `seat_session_id`（一个身份几个席位时，检查项定到哪一席）；184 加 `when: nominated`／`accept: verdict` 两种步骤用的视图 `flow_review_verdicts`（观察结论和结论行合并）、`flow_review_state`、点名表上补排的触发器 `review_nomination_flow_enqueue`；185 给 `task_proposal` 加 `flow_adopted_from`。见[流转 Flow](contracts.md#流转-flow)；187 加 `task_proposal.flow_review_conditions`（由审核步保证的验收条件编号）和 `flow_dispatch_content`（检查项的派单文字）；188 加 `flow_delivery_steps`（一份交付在流转里每一步的状态，关闭和工作索引共用） |
| `role_settings_revision` | 180 | `role.yml` 顶层的 `skills`、`can`、`runtime`、`needs`，按 `(project_id, role_id)` 追加修订，不可改；`spec` 为空表示清空、私有文件重新生效。视图 `role_settings_current` 取每个职责的最新一版。改设定不追加职责修订。见 [RoleRegistry](contracts.md#roleregistry职责分类与修订) |
| `capability_trial` / `capability_result` | 203 | 开工前试能力：一次试固定职责、引擎和版本、实例版本、模型、配置摘要、要试的几项、谁要的、轮数和实际用量，同一组同时只有一次没试完的；每项一条结果（`has`、`lacks`、`unsure`、代码、原因），不可改。203 另给 `task_proposal` 加 `needs`。见[开工前试能力](session-runtime.md#开工前试能力) |
| `team_revision` / `task_handoff_revision` | 135 | 团队有向规则和个人交接分别追加修订。交接固定团队版本、任务修订和接收人，个人待办读本人在每项任务上的最新未结束记录。见[团队通信和点名交接](contracts.md#团队通信和点名交接) |
| `session_line` / `session_line_entry` / `session_line_event` | 087、113、134、135 | 点名派发的队伍项另存 `pinned_actor_id`，既有项保持空值。 Session 队伍：每个常驻 Session 一条（控制者与版本）；队伍项记 Task、位置、状态（`queued`、`suspended`、`starting`、`started`、`withdrawn`）、步骤、尝试次数与 `step_try`、四个登记的操作 ID、挂起或撤下原因、来源（`leader`、`schedule`、`rework`、`task_timing`）与来源身份、日程 ID、Run ID、`run_ended_at`；队伍事件有序、不可变。`(project_id, task_id)` 在 `queued`、`suspended`、`starting` 上部分唯一。返工项带 `rework_observation_id`、`rework_delivery_id`，每个 Delivery 至多一条；当前 Task 修订已有未取代的 Delivery 或完成或进行中的 Run 时，外部三个派发入口统一拒绝（有 Delivery 或 Run 进行中为 `TASK_ALREADY_DELIVERED`，只有完成的 Run、没有 Delivery 为 `RUN_COMPLETED_UNDELIVERED`），只有声明的消费者或流转为这个 Delivery 排过项的检查人，对最新 Delivery 的 `failed`/`notUsed` 观察可以建一条内部返工项；返工两列只扩队伍存储，不改正文、交付或历史数据。语义见 [Session 队伍](session-runtime.md#session-队伍) |
| `resident_queue` 及 `_revision`、`_entry`、`_unhold_decision`、`_entry_amendment`、`_claim`、`_attempt`、`_release_decision`、`_stop_decision`、`_budget_revision` | 027、034、044 | Session 队伍之前的批量常驻队伍：队伍项、占用、尝试、放行和停止决定、Run 数预算；Leader 和日程派发用的是 Session 队伍 |
| `orchestration_loop` / `_inbox` / `_dispatch` / `_operation` / `_submission` / `_decision` / `_event` | 016、021 | 编排循环及其收件箱、派发、操作回执、提交和决定；`data` JSON 必须与带索引的列描述同一事实 |
| `loop_policy_revision` / `runtime_role_binding` | 021 | 分工策略的修订（允许的业务 Role、按 Role 的绑定）和按 Role 的运行绑定（模板、首个 Task、文档修订） |
| `leader_work_change` / `leader_work_review` | 042、053、103、116 | Leader 工作索引的变化日志（全局自增序号，`leader-work` 锁保证提交顺序）和 Leader 的复核；种类覆盖 Task、文档、指派、交付、观察、关闭、Run、提交、影响、队伍、计划、依赖、复核和验收前置标记 |

### Leader 通知与调度事件

| 表 | 迁移 | 记录什么，关键约束 |
| --- | --- | --- |
| `leader_result_notice` | 046、047、054、062、089、104、106、108、111、161、171、184、189、191 | 需要 Leader 处理的事实，在来源事务里登记；`(kind, source_event_id)` 去重；`pending`、`linked`、`blocked`。被拒的投递是历史事实，人的处置另建一条新的通知意图（`recovery_*`）。`level`（立即或汇总）是由 `kind` 决定的生成列，不另存；观察触发器按结论分成 `observation_used`、`observation_failed`，`session_line_event` 上的触发器把队伍挂起和确认退回接成通知。种类包括 `task_attention`、`acceptance_blocked`、`observation_used`、`observation_failed`、`line_entry_suspended`（立即）、`line_confirmation_returned`、`direct_dispatch_blocked`、`direct_circuit_open`、`schedule_skips_escalated`、`session_repeated_failure`（立即）、`check_not_started`（立即，161）、`condition_failed_repeatedly` 和 `rework_not_converging`（立即，171，由 `consumer_observation` 上的触发器 `flow_escalate_from_observation` 登记）、`review_needs_owner`（立即，184，同一触发器，审核结论要使用者定）等。`via_packet` 默认 false，开关打开后由插入触发器按 `leader_notice_packet_mode` 置 true。语义见 [Leader 通知层](contracts.md#leader-通知层) |
| `leader_notice_packet` / `_attempt` / `_item` / `_mode` | 089 | 一个包合并多条通知，每包不超过 8192 字节；每项有独立状态与版本，同一通知同时只在一个未结束的包里；每次送达尝试一行，消息 ID 与即时输入 ID 恰有其一 |
| 视图 `leader_event_record` | 104、106、108 | 只记录、不是通知的事件：Run 已按请求停止、关注项已解决、通知撤回、队伍追加、开始、结束、直派记录 |
| `sched_event` / `sched_event_floor` | 105、107 | 调度事件：与引起它的状态变化在同一事务里写一小行，序号与 `leader_work_change` 共用项目锁；只有元数据（种类、从谁到谁、Session、Task、主体种类与编号、前后状态），没有正文列，标题和链接读取时从主体表取。触发器挂在通知、通知包、Task、队伍项（Session 队伍和旧的批量队伍 `resident_queue_entry`）、Run、交付、消息、即时输入、验收安排、观察、关闭、复核表上。Session 队伍项的追加（`task.queued`）、恢复（`task.resumed`）、轮到开始（`task.turn`）、挂起（`task.held`）、撤下（`task.removed`）、移动（`task.reordered`）、Run 结束放行（`task.released`）都写事件；空闲时的即时输入开一轮，只记 `message.started`，不再同时记 `message.queued`。`sched_event_floor` 记每个项目被清理过的最高序号，游标低于它即 `resetRequired`。保留 30 天：协调服务在持有写锁时，启动后 1 分钟和之后每 6 小时调用 `purge_sched_event(days, batch)` |
| `project_event` / `project_event_floor` | 199 | 项目事件：哪个对象变了、第几版，与变化在同一事务里写，没有标题和正文。序号在提交时才分配，用单独的 `project-event:<project>` 锁，所以项目内后取号的不会先提交。保留 7 天，见[项目事件流](project-events.md#7-服务这边) |

### 外部连接与出站

| 表 | 迁移 | 记录什么，关键约束 |
| --- | --- | --- |
| `operation_journal` / `outbox_event` | 001 | 见[第 6 节](#6-一次命令的事务与幂等) |
| `outbox_delivery` / `_attempt` | 007 | 每个出站事件对每个消费者一行：`pending`、`claimed`、`dispatching`、`applied`、`unknown`、`conflict`、`failed`，带 fence、租约和下次重试时间；每次尝试一条记录 |
| `collaboration_binding` | 007 | 飞书 connector 的 Task 与远端记录的对应：主键 `(project_id, consumer_id, task_id)`，`(project_id, consumer_id, remote_record_id)` 唯一 |
| `collaboration_incoming` / `_decision` | 007 | 外部来的变更：`pending`、`review-only`、`applied`、`rejected`、`conflict`、`unknown`，按来源事件和操作 ID 去重，再由人决定 |
| `connector_route` / `connector_route_operation` | 063、065 | 消息连接器的路由：路由身份字段不可改；同一来源会话、同一目标 Session 各至多一条启用或暂停的路由；`mode`、`send_targets`、`sender_ids`、`internal_targets`，只有标准模式的路由可以离开 `disabled`；操作回执不可变 |
| `connector_unhandled_event` / `connector_message_link` | 064 | 未处理事件只存不含正文的记录；来源与平台消息的关联写入前核对，之后不可变 |
| `connector_claim_attempt` / `connector_delivery_decision` / `connector_transport_attempt` | 066、137 | 每次外部写入前先保存首次尝试；发送前冻结请求 ID、内容和唯一尝试状态，结果未知时只按原请求查询。语义见[消息 Connector](message-connectors.md) |


### 实例运行状态

| 表 | 迁移 | 记录什么，关键约束 |
| --- | --- | --- |
| `coordinator_lease_epoch` | 049 | 单行：当前协调进程租约的 nonce 和取得时间。独占写入资格本身是协调进程用一条专用连接持有的会话级咨询锁（`apps/coordinator/src/lease.ts`），连接断开就失去资格；重新拿到锁以后，这一行还是自己的 nonce 才接着写 |
| `native_execution_environment` | 035、036 | 单行：显式采用的 App Server 环境；036 起不再用于新启动，行和原操作 epoch 作为历史保留 |
| `instance_drain` / `instance_drain_event` | 097 | 整个实例一行：`active` 或 `draining`，开启者、原因和时间，重启后仍有效；每次开启和解除另存一条不可变事件。“已排空”不存储，由在途 Run 与消息 Turn 数量推出。见[发布新版本](deployment.md#2-发布新版本) |
| `runtime_provider_hold` | 085、133、190、232 | 某个运行时提供方的暂停：由第一次额度或鉴权失败打开，期间它停住的 Session 都不开新的原生 Turn，一次决定解除，解除后保留谁解除和解除做了什么；`account` 是模型名斜杠前那一段，空的停整个提供方（登录失效，和 232 以前的），每个提供方的每个账号至多一条生效；`model` 是失败那一轮用的，自动试调用它；`quota_reset_at`、`quota_reset_text` 按额度回复的原文记恢复时间 |
| `session_provider_hold`（视图） | 232 | 哪条暂停停住（或停过）哪些 Session：按 Session 下一轮要用的模型算账号（函数 `model_account`），已经解除的按解除那一刻的算。凡是要问“这个 Session 停没停”的都读它 |
| `spent_quota_gate`（视图） | 232 | 因额度用完关着的恢复门：那一轮几点开始、算哪个账号的（函数 `turn_model`）、是不是停在让旧模型整理那一步、下一轮要用的模型、之后几点又换过。系统自己开门、暂停停住哪些 Session、告警都读它 |
| `runtime_provider_hold_probe` | 190 | 系统对额度类暂停的每次自动试调：第几次、用的模型、结果（通过、被拒、没问到）和提供方新给的恢复时间；没有结果的一行表示服务在试调中停了，也算一次 |
| `provider_recovery_start` | 190 | 一行：自动恢复装上的时间。因限流关上的恢复门，只有在这之后关的才自动打开 |
| `child_loss_recoverable_gate`（视图） | 214、232 | Codex 子进程断开打断了在途的那一轮、系统会自己打开的恢复门：只认断开时正在跑的那一次处理（消息的处理开始、Run 的派发都不晚于断开），断开原因可恢复（不是 `protocol_error`），原生读回是没人叫停的中断，没有队伍认领、模型设置已确认、提供方没暂停，30 分钟内系统没为它放行过。执行中断关注 `session_attention.loss_reason`、`loss_start_id`（214 起）记断开原因和哪个子进程，更早的没有，不在这里。`ops_alert` 的 `kind` 214 起多两种：`child_loss_block`、`child_loss` |
| `active_execution_loss_attention`（视图） | 152、214 | 还在核对或门还被它关着的执行中断关注。214 重定义：只认断开时正在跑的那一次处理，以原编号重发的消息后来的那一次不算 |
| `leader_recipient_alert_delivery` | 192 | 按项目、告警和需求会话固定原消息、操作与正文，记录送达或拒绝，用于重试对账。 |
| `ops_alert` | 110、120、192、211、214、217、230 | 工作台之外的告警，一行一次事件：提供方暂停按暂停编号、额度挡住的会话按会话和失败的那个 Turn（每个会话至多一条打开的）、Codex 子进程断开后没接回的会话按会话、被打断的那一轮和段（关门时刻或 `in-flight`，键 `child-loss:<会话>:<原轮次>:<段>`）、断开的子进程按 startId（只是记录，写入即结束）、引擎跑歪了的会话按种类和会话（每种每个会话至多一条打开的）、停摆按开始时刻、调度停滞（`state=error` 或调度器最近一次 tick 太久）每个项目至多一条打开的；开始与恢复消息各记尝试次数、送达时间和最后错误。结果通知泵按项目登记及解除统筹接收人并存告警，告警泵投递，工作台读当前状态。见[运行文档](../development/runtime-operations.md#工作台之外的告警task-5da8b6d9迁移-110) |
| `outside_schedule_run` | 230 | 服务外面定时的活，每次该跑的时刻一行：`due_at`、怎样（`ran`、`failed`、`missed`、`seen`、一直开着的写 `running`）、`seen_at`、`found_at`。`watched` 那一行说从什么时候开始看，每样一行，从清单上拿掉就删。漏了的、没跑成的，后来又跑了就改；漏了又没跑成的，`found_at` 还是头一次发现的时候；跑过的不改成漏了，见[服务外面定时的活](outside-schedules.md#记得住) |
| `client_render_error` | 115 | 工作台页面停止渲染时浏览器报上来的诊断：消息、组件名、路由、构建 commit、时间；服务端先脱敏、限长；每个项目保留最新 200 行，同一操作者一分钟内的同一错误只存一次 |
| `session_media` | 173 | 对话里的图片与附件：来源（Agent 看过、回复引用、上传、文件读取）、种类、`stored`/`skipped`、类型、大小、宽高、内容 hash、字节文件的键（缩略图另有键）、没存的原因、所属 Turn 与 Item、被哪条输入使用。`stored` 行必有文件键，`skipped` 行必有原因；字节在媒体根目录下，不在表里。详见[对话里的图片、附件、改动、PR 与页面](chat-media-diff-preview.md) |
| `turn_diffs` / `turn_diff_files` | 173 | 每个 Turn 自己的改动：文件数、增删行数、是否截断与完成；每个文件一行（路径、改动类型、增删行数、补丁，补丁过大时为空并标注） |
| `published_pages` | 173 | Agent 发布的页面：标题、内容高度、HTML 正文（≤ 512 KB；撤回或过期后清空）、发布者、过期时间（默认 7 天）、撤回时间与撤回者 |
| `published_page_links` | 173 | 打开页面的链接：只存令牌的哈希，种类（发布者的 / 登录读者按需生成的 15 分钟短链接）与过期时间；页面撤回时全部删除 |
| `direct_input_attachment` | 173 | 一句话所带的附件编号：即时输入、排队的消息、留在席位名下的话，都按这句话当时的编号记；同一编号带不同附件重试时据此判冲突 |
| `pull_request_status` | 174 | 项目里某个 PR 最近一次读到的快照与读取时间、最近一次失败原因；只是缓存，不是合并依据 |

## 5. Hub 的数据库

Hub 是独立进程，用自己的 PostgreSQL（`HUB_DATABASE_URL`），迁移在 `apps/hub/migrations/`，用 `npm run hub:migrate` 执行。它不存项目内容。职责和接口见 [Hub](hub.md)。

| 表 | 迁移 | 记录什么 |
| --- | --- | --- |
| `hub_account` | 001 | 账号：actor、邮箱、显示名、密码 hash、是否 Hub 管理员 |
| `hub_invite` | 001 | 邀请：邮箱、令牌 hash、过期与接受 |
| `hub_login_session` | 001 | 登录会话：令牌 hash、最近使用、过期与撤销 |
| `hub_login_throttle` | 001 | 按邮箱的登录失败计数和封禁时间 |
| `hub_project` | 001 | 项目登记：名称、所在机器 |
| `hub_project_member` | 001 | 项目成员与权限：能否操作 Task、Document、Session，可见的 Session 列表，是否项目管理员 |
| `hub_project_actor` | 001 | 项目内的 actor 及其种类 |
| `hub_personal_token` | 001 | 个人令牌：hash、可选限定项目、过期与撤销 |
| `hub_service_identity` / `hub_service_identity_project` | 001 | 服务身份及其可访问的项目 |
| `hub_audit` | 001 | 审计记录 |
| `hub_machine` / `hub_machine_join_code` | 002 | 接入的机器（公钥、状态、允许的根目录）和一次性接入码 |
| `hub_signing_key` | 002 | Hub 的签名密钥 |

## 6. 一次命令的事务与幂等

[![调用方带 operation_id 发命令；协调服务开事务并按项目加锁，先查操作记录，已有则比对后重放或拒绝；否则在 savepoint 里写对象，再写操作记录和 outbox 后提交；外部请求在提交后另行发出，回执或未知再用新事务记录](../assets/storage-transaction.png)](../assets/storage-transaction.html)

[打开交互图](../assets/storage-transaction.html) · [Archify 图源](../assets/storage-transaction.sequence.json)

一次主数据命令（`WorkflowService.execute`，`packages/core/src/index.ts`）的步骤：

1. **事务外。** 校验命令结构和调用者的授权；身份或结构不合格直接拒绝，不写操作记录。算出命令 hash（actor 与命令的规范化 JSON）。
2. **开事务。** `PostgresUnitOfWork.transaction` 借出一个连接，`BEGIN` 后按项目取事务级咨询锁，同一项目的命令依次执行。一次事务只用这一个连接，不能用独立的 `pool.query` 拼事务。
3. **幂等键检查。** 按 `(project_id, operation_id)` 读 `operation_journal`。已有记录时：命令 hash 和 actor 都一致就原样返回首次结果；不一致就拒绝 `OPERATION_REUSED`，不能把旧结果当作新命令的成功。
4. **在 savepoint 里执行。** 重新核对当前授权和读入版本，条件更新对象（版本冲突报 `VERSION_CONFLICT`）。领域规则拒绝时回滚到 savepoint，结果记为 `rejected` 和错误码；数据库数据或完整性约束拒绝（SQLSTATE 22、23 类）也是已知的回滚，记作 `STORAGE_REJECTED`，不当成未知提交或 503。文档导入也一样；拿用过的 `revisionId`、`payloadRef` 或 `blobId` 再导一次，记作 `ALREADY_EXISTS`，写明编号用过、要换新的；这次拒绝记了账，`operationId` 也要换。提供方暂停（`PROVIDER_HELD`）是例外：不写操作记录，同一 ID 在暂停解除后重新判断。
5. **记账并提交。** 写一条 `operation_journal`（结果是成功结果或拒绝），成功时为每个效果写一条 `outbox_event`，然后 `COMMIT`。拒绝的命令不留对象变更，也不产生 outbox。
6. **提交回执丢失。** 连接、事务状态或 `COMMIT` 回执不明时，是未知结果，不伪造 `rejected`；按 operation ID 回读。
7. **事务外的副作用。** 提交之后才向运行时或外部系统发请求。回执丢失时记 `unknown`，按操作 ID、外部绑定和远端回读对账，不盲目重发。

`operation_journal` 和 `outbox_event` 写入后都不可改：

| 表 | 键 | 内容 |
| --- | --- | --- |
| `operation_journal` | `(project_id, operation_id)` | actor、命令 hash、命令类型、结果（jsonb）、时间 |
| `outbox_event` | `(project_id, event_id)`；`(project_id, operation_id, effect_key, kind)` 唯一 | 目标对象 ID 和版本。`effect_key` 是命令内稳定的对象键（`项目:效果种类:对象 ID`）：一次操作改多个对象时各不相同，同一项重试时不变。outbox 不是长期的第二份正文 |

各消费者的投递状态在 `outbox_delivery`。worker 发出前要重验当前源对象的授权、目标可见范围和绑定状态，过期的意图暂停并记原因。

运行时、连接器、队伍等自己的写入也用同样的思路，各自有幂等键：`runtime_session`、`runtime_run`、`session_message` 等表的 `operation_id` 唯一，`session_line_entry` 登记四个操作 ID，`connector_delivery_decision` 发送前冻结请求 ID。PostgreSQL 能把本库对象、操作记录和待发意图原子提交，**不能和 Codex 等外部系统组成一个事务，也不保证外部恰好执行一次**；本库的去重不能代替运行时的去重。通用的恢复选择见[架构总览](overview.md#派发结果未知先对账再决定)和[领域合同](contracts.md)。

同一时间只有一个协调进程在写：它用一条专用数据库连接持有会话级咨询锁，拿不到锁或连接断开就停止新写入、派发和 outbox 重试。

## 7. 读取

读取用只读的 `REPEATABLE READ` 事务（`PostgresUnitOfWork.read`），从当前主数据和固定修订装配视图。认知上下文再按授权解析 Git 固定 commit/path 和原件，附读取时间、外部可达性与差异或缺项。检索索引只加速定位，不能把缓存摘要当正文。Task、文档审核、Run、同步、实际使用效果各自独立；跨项目查询逐项授权，关系遍历、搜索和导出沿用源对象的可见范围。

## 8. 原件文件

较大过程文档的主文件和资源、Evidence 原件等放在仓库外的受控目录，由 `BlobStore` 端口访问；现有实现是 `packages/adapter-local-blobs`。PostgreSQL 的 `document_blob_ref` 只登记稳定 ID、所属修订、角色、相对路径、字节 hash、大小和媒体类型。路径不是永久身份；读取前再授权并核 hash。

本机实现的目录和发布顺序：

| 步骤 | 做什么 |
| --- | --- |
| 准备 | 核对字节数和 SHA-256 与声明一致，写入 `temp/<随机 ID>` 并 fsync；单个文件不超过 16 MiB |
| 核验 | 重读临时文件，再核一次大小和 hash |
| 发布 | 硬链接到 `objects/<内容 hash>`（同样的字节只存一份），再把 ID→hash 的元数据硬链接到 `refs/<blob ID>`；同一 ID 只能发布一次同样的内容；同步目录后删临时文件 |
| 登记 | 在 PostgreSQL 的一个事务里写 `document_blob_ref`、`document_revision`（`payload_ref` 和资源清单）和文档指针 |
| 读取 | 检查权限和是否已登记，按 `refs` 找到对象，重算 hash；不一致、缺失或超限时返回不可读和原因 |

**对使用者的发布点是 PostgreSQL 登记成功**；多文件上传不是存储层的原子事务。PG 事务失败时载荷还不是可读文档；没登记的载荷不暴露给读取方。`inspectOrphans` 能列出未登记的 ID、残留的临时文件和没有被引用的对象，供对账使用。资源不齐时登记不了完整修订（[第 3 节](#过程文档和原件登记)的提交时检查）。

## 9. 删除、权限与恢复的边界

**删除。** 数据库里没有级联删除，大多数历史表拒绝 DELETE。业务上的“删除”是归档或标失效（例如文档 `status=archived`），已执行任务和旧修订的引用都保留。代码里真正删行的只有几类可重建或当前态的小表：调度事件的保留期清理（`purge_sched_event`）、`client_render_error` 只留最新 200 行、`task_dependency`、`stage_phase_key`、`task_stage` 的当前行（`task_stage` 的历史在 `_history` 里）、处理完的 `task_timing_dispatch` 和 `session_attention_skip`。

**权限收紧。** 先阻断新的读取和投影；outbox worker 发出前重验授权，过期意图暂停并记原因，再按连接器的能力撤销已有的可见副本。不能承诺收回已下载的内容。索引、outbox、日志、备份和导出都不能扩大源对象的权限。

**恢复要分别检验四样东西**：PostgreSQL 主数据和 outbox、受控 Blob、Git 固定 commit、外部投影。

- PostgreSQL 与 Blob 没有共同的事务或快照，一致性靠发布前停写再备份；备份清单固定已登记 Blob 的 ID 和 hash 与 PG 恢复点，恢复时核缺失和多余项。步骤见[部署与迁移](deployment.md#2-发布新版本)和[停写备份与空目标恢复](../development/local-run.md#停写备份与空目标恢复)。
- 数据库恢复点早于已经发生的外部副作用时，不能只恢复数据库就重新派发：先冻结写入，按操作记录、外部绑定和外部实际状态对账。
- Git 修订不可达时标依据缺失并安排复核，不能从旧摘要补造正文。
- 跨系统一致的恢复是验收用例，单一 PG 备份保证不了。

## 10. 迁移文件

| 事实 | 说明 |
| --- | --- |
| 位置 | `packages/adapter-postgres/schema/NNN_*.sql` 是 SQL；`packages/adapter-postgres/migrations/NNN_*.mjs` 是 node-pg-migrate 的包装，读入同号 SQL。`053_ordinary_submission_work_change` 只有 `.mjs`，SQL 写在包装里 |
| 执行 | `npm run db:migrate`（`apps/coordinator/src/migrate.ts`），所有待执行迁移在一个事务里按编号顺序执行，记录在 `pgmigrations` 表；发布脚本在停写备份之后执行这一步，协调服务启动时不自动改 schema |
| 编号 | 现在的最大号看 `schema/` 目录里编号最大的那个文件。中间有没用上的空号。分支上占用过的号合入时会改号；新迁移只能取已执行的最大号之后的号，不能插到更小的号 |
| 不回退 | 迁移不提供自动回退（`down = false` 或不定义 `down`）。要撤销就写一个新的向前迁移；`packages/adapter-postgres/rollback/` 放事先写好的撤销语句（例如 118），用时复制到下一个编号 |
| 旧代码能不能跑 | 名字以 `_older_code_runs` 结尾的，是说上一版代码在它跑过的库上照样能读能写；别的迁移跑过以后，切回去的旧版本只能看（[部署 · 发布脚本的边界](deployment.md#发布脚本的边界)） |
| 已执行的不改 | 已经执行过的迁移文件不编辑，变更追加新文件；数据不可逆时用向前修复或备份恢复 |
| 就地打补丁的函数 | 部分触发器函数由后来的迁移读出现行定义、替换片段再执行（例如 078、079、083、128 改恢复门和消息保护函数）。要知道现在实际运行的是什么，用 `pg_get_functiondef` 读库里的定义，不要只读最初那个文件 |
| 验证 | 约束和迁移用真实 PostgreSQL 测试（CI 的 `.github/actions/test-postgres`），不用 SQLite 等替身；空库建立、旧版升级都要能跑通 |

## 已决定、还没做

- **对象存储。** BlobStore 是必需的边界，现在用本机目录；正式托管、保存真实 HTML 资源包、图片、PDF 等不可重建原件时，要在接收第一份之前定下持久存储、备份和恢复方案，对象存储是优先评估的实现，供应商和部署都没选。接入时新增实现同一端口的适配包，由协调应用装配；SDK、上传方式、物理 key 和访问 URL 只留在这个包里。对象存储使用不可覆盖的对象键、完整清单和独立的内容校验，全部准备好再登记；不能假设它有文件系统式的原子改名，也不能把任意 ETag 当作本合同的内容 hash，搬移语义要按具体后端核验（例如 [S3 的复制、移动与改名](https://docs.aws.amazon.com/AmazonS3/latest/userguide/copy-object.html)）。从本机目录迁过去时保留 Blob 稳定 ID、字节 hash、资源清单和旧 DocumentRevision，只调整物理位置：先复制、核验、试读，再切换绑定，按保留策略处理旧副本；Task 的来源引用不跟着变。HTML 的隔离展示与资源授权仍由[前端读取边界](../frontend/architecture.md)处理，不能把公开 bucket 当作报告阅读器。
- **孤儿载荷清理和保留策略。** 失败留下的孤儿、未完成的上传和多余对象要按保留策略对账清理；现在只能列出（`inspectOrphans`），没有自动清理，保留策略没定。
- **真正删除的保留政策。** 删除前要查关系、投影、索引、Blob、备份和外部副本；政策没定。
- **备份周期、保留期限和恢复目标、容量。** 未定（DEC-041），发布前的停写备份是现在唯一固定的备份点；备份加密和恢复权限也要在部署前确定。
