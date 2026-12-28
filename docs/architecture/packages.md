# 包架构：实现边界与运行装配

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[存储](storage.md) ｜ 下一页：[技术选型](technology-selection.md)

这一页回答要加代码的人先要知道的事：仓库里有哪些工作区，每个负责什么、不负责什么；哪些工作区会成为进程，每个进程持有哪份数据；源码之间允许怎样依赖。读完应该能判断一段新逻辑该放进哪个包，以及它能导入谁、不能导入谁。

依据是根 `package.json` 的工作区声明、各工作区的 `package.json` 和 `src/` 目录；本页和代码不一致时以代码为准。系统由什么组成、责任怎样划分见[架构总览](overview.md)，状态与失败语义见[领域合同](contracts.md)，表和迁移见[存储设计](storage.md)，部署在哪台主机见[部署与迁移](deployment.md)，为什么选这些技术见[技术选型](technology-selection.md)。

包是代码边界，进程是部署单位，Role 与 Session 是职责与承载关系，三者不逐一对应。下图是代码包怎样装配成进程、每个进程持有哪份数据。

[![代码包装配成进程：Mac 客户端是一个应用，工作台在浏览器里运行，CLI 每条命令一个进程，三者都向协调服务发查询与命令，客户端另收事件流；协调服务一个进程里装配 core 和边界包，经 adapter-postgres 读写项目 PostgreSQL，经 adapter-local-blobs 读写 Blob 目录，按固定 commit 只读项目 Git，启动并驱动运行时进程，调用消息平台网关；Hub 是另一个进程，有自己的 PostgreSQL，协调服务主动连上 Hub 接收转发的请求](../assets/packages-processes.png)](../assets/packages-processes.html)

[打开交互图](../assets/packages-processes.html) · [Archify 图源](../assets/packages-processes.architecture.json)

## 1. 有哪些工作区

根 `package.json` 声明 `packages/*` 和 `apps/*` 两组工作区，实有 **18 个**：`packages/` 下 12 个，`apps/` 下 6 个。项目本地的业务 skill（`.agents/skills/`）是工作约定，不是 npm 包；`scripts/` 下的文档、发布和运维脚本也不是工作区。

| 工作区 | 负责什么 | 不负责什么 | 主要依赖 |
| --- | --- | --- | --- |
| `packages/contracts` | 跨包共用的语义：Zod 命令 schema、中立的对象与结果类型、端口接口（`UnitOfWork`、`ScheduleStore`、`RoleReader`/`RoleTransaction`、`RuntimePort`、`CollaborationConnector`、`DocumentSource`、`BlobStore`，以及各领域的 `*Reader`/`*Transaction`）；按子路径导出（`./ports`、`./runtime`、`./scheduling` 等），浏览器和服务端都能导入 | Codex 生成类型、数据库 schema、运行时业务判断（唯一例外见表下） | `zod` |
| `packages/core` | 业务规则：`WorkflowService` 与各领域用例，处理任务与过程文档、职责、执行预留、调度、Session 队伍与消息、投影入站审核、来源引用；目录见[第 4 节](#core-里的目录)。经 contracts 的端口读写，不知道端口背后是什么 | 平台 SDK；直接调用 HTTP 或 PostgreSQL；把模型的回答当作已批准的决定 | `contracts`、`zod` |
| `packages/ui` | 工作台设计体系：设计 token 的唯一来源、Tailwind 主题、Logo、字体与共享组件（DEC-036、DEC-037）；组件只显示调用方传来的文字，不认识业务对象 | 依赖 `contracts`；发请求；持有业务状态 | Radix 组件、`lucide-react`、`class-variance-authority` 等；React 为同伴依赖 |
| `packages/adapter-postgres` | `UnitOfWork`、日程存储与各领域读写的 PostgreSQL 实现；保存 Task、过程文档修订、负责人讨论、职责历史、运行、触发、外部绑定、操作 journal、outbox 与水位，一次命令的变更与出站意图在同一个事务里提交；包内维护全部迁移（见[迁移文件](storage.md#10-迁移文件)） | 复制 Git 正式文档正文 | `contracts`、`core`、`pg`、`node-pg-migrate` |
| `packages/adapter-codex-app-server` | `RuntimePort` 的 Codex 实现：所有 Session 共用一个自管的 App Server stdio 子进程，负责握手、Thread/Turn 请求与事件、断线回读、协议版本与 schema 指纹锁定，以及按版本开启的可选能力（[协议特性表](codex-integration.md#协议版本与可选能力)） | 任务验收；调度权威；推断 Codex Desktop 里已有的聊天受 evoLoop 控制 | `contracts`；协议类型留在包内 |
| `packages/adapter-claude-agent-sdk` | `RuntimePort` 的 Claude 实现：每个 Turn 启动一个 Claude Code 进程；适配器自管 Turn 账本、专用配置目录、子进程环境白名单、禁用工具与 Role skill 插件。和 Codex 的差别见[能力对照](session-runtime.md#7-codex-与-claude-能力对照) | 读取使用者个人的 Claude 设置、记忆或账号连接器；跨 Session 的原生消息；任务验收 | `contracts`、`@anthropic-ai/claude-agent-sdk` |
| `packages/adapter-git-documents` | `DocumentSource` 实现：按项目登记的仓库、白名单路径和固定 commit 读取原文与 hash，报告不可达；引用的登记与审核由协调服务和 PostgreSQL 承担 | 自动采纳 PR；读取未授权的目录；把 HTML 当作第二份正式正文；修改源仓库 | `contracts`；受控的 Git 子进程 |
| `packages/adapter-local-blobs` | `BlobStore` 的本机目录实现：受控目录、临时写入与 hash 核验、发布、孤儿对账（见[原件文件](storage.md#8-原件文件)） | 绕过权限暴露文件路径；假定文件写入和 PostgreSQL 在同一个事务里 | `contracts`；受限的文件 I/O |
| `packages/connector-wechat` | 消息平台网关的命令封装：只允许固定的一组网关命令，逐项校验会话 ID、投递 ID、文本长度和请求 ID 后调用本机网关；路由合同由协调服务按[消息 Connector](message-connectors.md)执行 | 决定路由或授权；持有平台凭据；直接写库 | 只有 `zod`，不依赖 `contracts` |
| `packages/connector-feishu` | `CollaborationConnector` 的一个实现，配置打开才启用（DEC-066） | 持有 Task 或日程主数据；绕过 core 写库 | `contracts` |
| `packages/adapter-wiki-openviking` | 外置知识后端的适配包，配置了知识后端才启用；功能不在文档里描述（DEC-065） | — | `contracts` |
| `packages/trace-files` | 轨迹库里收桌面记录的那一半：按一件活、一个人或一段时间，答出 Claude 桌面的原始记录在哪个文件、哪一段；打开时先遮密钥。只记位置，不另存正文；默认关着，只读私有配置点了名的文件夹。收记录的这一半只有本机命令 `scripts/traces.mjs` 用，用法见 `packages/trace-files/README.md`；遮密钥的那一半（`./mask`）协调服务也用 | 读 evoLoop 席位自己的记录（走会话时间线的权限）；连数据库、协调服务或网络；用模型；判断谁对谁错 | 没有依赖 |
| `apps/coordinator` | 协调服务进程：Fastify 查询与命令 API，同源提供工作台静态资源；装配身份、凭据、数据库连接与全部边界包；入站命令、到期计算、outbox 与周期对账、健康状态；按运行配置同时驱动一种或两种运行时；运行 Leader 通知、普通消息和消息 Connector 的泵，以及即时输入、验收接力等入口；向 Hub 发起机器长连接并接收转发；`npm run db:migrate` 的入口 | 绕过 core 的快速写入路径 | `core`、`contracts`、全部 8 个边界包、`trace-files` 的 `./mask`、`fastify`、`@fastify/static`、`pg` |
| `apps/workbench` | 工作台前端：任务、过程文档、职责、运行、日程、协作与复核等页面，按权限调用共同 API；构建产物由协调服务或 Hub 提供（见[前端架构](../frontend/architecture.md)） | 导入 core 或平台 SDK；持有服务凭据；直接写库；嵌入或假定控制桌面客户端里的会话 | `contracts`（浏览器安全的子路径）、`ui`、React、TanStack Router 与 Query、Tailwind、Vite |
| `apps/desktop` | Mac 客户端（第一批在做，见[数据层](desktop-data-layer.md)）：主进程管登录、推送连接和本机一份，页面只经一个受校验的口子取数和发命令 | 导入 core 或平台 SDK；在页面里拿到令牌或联网；在本机改业务状态 | `contracts`、`ui`、Electron、React、Vite |
| `apps/cli` | Agent 的机器操作入口：按权限读固定依据，查询命令 schema（由 Zod 生成 JSON Schema），提交请求、恢复结果未知的写入，经同一 API 调用用例；`machine join`/`status`/`leave` 让一台机器加入 Hub。可用范围以[实际帮助](../development/agent-cli.md)为准 | 另起一个写入的协调者；自己实现业务状态机；让 skill 绕过服务端的授权和版本规则 | `contracts`、`yaml`（本地清单）；不导入 `apps/coordinator` |
| `apps/hub` | Hub 进程：独立的 PostgreSQL 数据库与迁移目录；人类账号、邀请、登录会话、个人令牌哈希、服务身份、项目元数据、成员权限与审计；机器加入、长连接、按项目转发与 Hub 签名身份（见 [Hub 第 6 节](hub.md#6-一台机器怎样加入并经-hub-转发请求)）；可托管工作台的构建产物 | 保存 Task、Document 正文或 Session 的原生记录；和协调服务共用数据库；因为是 Hub 管理员就自动获得项目权限 | `fastify`、`pg`；不依赖任何工作区包 |
| `apps/canvas` | 画布：一面和智能体共用的墙，每块画板是一个 HTML 文件（DEC-078）。自己是一个完整的程序，也是一个 skill：把这个文件夹单独拷走，有 Node 和浏览器就能用 | 认识 evoLoop：除了 README 里的下载地址，哪里都不出现它；不依赖任何工作区包，也没有工作区依赖它。放在哪、怎么存成文档、怎么挂任务，写在 `.agents/skills/evoloop-canvas`；人和智能体用的是同一条命令 `apps/canvas/bin/canvas.mjs` | 没有依赖；截图和自查用本机的 Chrome |

**contracts 里唯一允许的计算。** 服务端和浏览器必须得出同一个结果、又不依赖任何平台的纯计算，放在 contracts 里由两边共用，免得各写一份后结论不一致。这类函数只读入参，不读时钟、存储或网络，新加的要在 `packages/contracts/test/` 里配单测。现有的是：`role-skills.ts` 的 `decideSkill`（技能是否被选中及理由）、`task-attention.ts` 的 `taskAttentionSource`（任务关注的来源），以及 `scheduling.ts` 的每日规则推算 `scheduleZoneFormat`、`scheduleWallClock`、`dailyRuleInstant`（core 的到期计算和工作台的“下次时间”预览共用）。新增前先确认它确实需要两边一致，否则放在 core。

**平台依赖留在边界上。** `pg` 和迁移工具在 `adapter-postgres`，Claude Agent SDK 在它的适配包，Fastify 在两个服务进程，React 在浏览器一侧；core 不导入任何平台包。

## 2. 进程与权威边界

| 进程 | 由谁启动 | 装配哪些工作区 | 持有什么 |
| --- | --- | --- | --- |
| 协调服务 | `apps/coordinator` | core、contracts、全部边界包 | 项目 PostgreSQL 的唯一写者（用一条专用连接持有咨询锁，拿不到或断开就停止写入）；Blob 目录 |
| Hub | `apps/hub` | 不装配工作区包 | Hub 自己的 PostgreSQL；和项目数据库不共享 |
| 工作台 | 浏览器加载 `apps/workbench` 的构建产物 | contracts、ui | 不持有数据；每次读写都经共同 API |
| Mac 客户端 | 使用者打开应用 | contracts、ui | 本机 SQLite 里的一份副本和没发出去的草稿；令牌加密存放，钥匙在系统钥匙串 |
| CLI | `apps/cli`，每条命令一个进程 | contracts | 不持有项目数据；`machine join` 在本机保存机器凭据；协调服务只在设置了 `EVOLOOP_MACHINE_DIR` 时从那个目录读取，没有默认位置 |
| 画布 | 智能体或人运行 `apps/canvas/bin/canvas.mjs open`，每张打开的画布一个，没人看 8 小时后自己关 | 不装配工作区包 | 那张画布的文件夹；只听 `127.0.0.1` |
| Codex App Server | 协调服务经 Codex 适配包启动，所有 Session 共用一个 | — | Thread 与 Turn 的原生历史 |
| Claude Code | 协调服务经 Claude 适配包启动，每个 Turn 一个 | — | 原生会话；适配器在协调服务一侧另记 Turn 账本 |
| 消息平台网关 | 配置后才有的本机进程，不在本仓库 | — | 平台凭据和原始事件 |

一个协调进程可以同时驱动 Codex 与 Claude 两种运行时；每个 Role 绑定一种运行时，Session 由创建它的运行时驱动（见[一个 Role 只绑定一种运行时](session-runtime.md#6-一个-role-只绑定一种运行时)）。Git 正式正文不迁入 PostgreSQL，PostgreSQL 只记录固定引用和跨对象关系。这些进程部署在哪、谁能访问谁，见[部署形态](deployment.md#1-部署形态)。

### 一次写入怎样到达主数据

人在工作台观察进展、变化和依据，与现有的 Agent 会话沟通目标或取舍；Agent 按业务 skill 经 CLI 承担大多数常规写入；人工直接写入按需保留。三条路都走同一个 API：

1. 调用方提交操作 ID、行为者与 Session、对象 ID、读入时的基线和证据。
2. 协调服务的 API 校验输入与身份。
3. core 读取 PostgreSQL 里的当前版本，检查授权、接受与文档审核状态和冲突。
4. `adapter-postgres` 在同一个事务里提交 Task、Document、Relation 的变更和出站 outbox。
5. 调用方从共同查询回读后果。

业务 skill 不提供旁路写入、另一个状态机或额外授权；CLI 负责机器调用和结果未知时的恢复，不要求 Agent 模拟人在界面上点击。Task、文档审核、运行和实际效果的状态分别维护。事务与幂等的细节见[一次命令的事务与幂等](storage.md#6-一次命令的事务与幂等)。

PostgreSQL 事务能原子提交本库的 Task 和 outbox，不能把 App Server 等外部系统的副作用变成跨系统的原子操作；外部副作用靠 outbox、对账和结果未知时的恢复来接续（见[合同的调度与恢复](contracts.md#调度与恢复)）。

### 调度为什么不需要另一个服务

调度在协调服务里按确定性的状态表进行：从 PostgreSQL 当前的 `ScheduleStore` 计算到期的 UTC 实例，用稳定的触发键记录意图，按错过与重叠策略创建或关联独立的 Task；重启时先对账 `unknown`、outbox 和水位，周期对账补外部事件的遗漏。定时器响起本身不接受新需求，也不证明任务完成。没有配置受管目标的日程，到期只产生一条待处理的 Task。

受管日程的接续复用 `ScheduleStore` 和现有的 Loop：日程的新修订可以选定固定的 Loop 与 Stage，物化时保存同一业务 Task 的 Stage；PostgreSQL 的来源查询与 core 共同核验触发实例、原操作和固定修订，再交认知选择现有的子任务派发。不向同范围的所有 Loop 广播，也不新增调度服务。暂停、结果未知和旧排队的边界见[可选的受管目标](contracts.md#可选的受管目标)。

同一时间只有一个活动的协调者，不额外引入 Redis 或 Temporal；工作台是这个协调服务的客户端。

## 3. 源码依赖规则

箭头 A → B 只表示 A 的 `package.json` 声明了 B、源码里可以导入 B；不表示运行时的请求、数据复制或权威转移。

[![源码依赖分三层：上面是五个应用，coordinator 依赖 core、adapter-postgres、其他六个边界包、connector-wechat 和 trace-files 里遮密钥的那一半，workbench 和 desktop 依赖 ui 和 contracts，cli 只依赖 contracts，hub 不依赖任何工作区包；左下是 canvas，它不依赖谁，也没有谁依赖它；中间是 core 和边界包，adapter-postgres 另依赖 core；最下是 contracts，core 和边界包都依赖它；ui、connector-wechat 和 trace-files 不依赖 contracts](../assets/packages-dependencies.png)](../assets/packages-dependencies.html)

[打开交互图](../assets/packages-dependencies.html) · [Archify 图源](../assets/packages-dependencies.architecture.json)

`trace-files` 有两半。读这台机器上记录文件的那一半，只有本机命令 `scripts/traces.mjs` 用。遮密钥和密码的那一半单开一个入口 `@evoloop/trace-files/mask`，它不碰文件，协调服务按词找群里的话时用它。

| 规则 | 说明 |
| --- | --- |
| contracts 在最底层 | 只依赖 `zod`，不导入任何工作区包 |
| core 只朝下看 | 只依赖 contracts；端口的实现由应用装配进来，core 不导入边界包或平台包 |
| 边界包各管一个外部系统 | 依赖 contracts 和自己的平台 SDK；只有 `adapter-postgres` 另依赖 core（复用到期计算、任务关注评估和规范 JSON 等纯函数）。边界包之间不互相依赖 |
| 三个包不依赖 contracts | `ui` 只认调用方传来的文字；`connector-wechat` 只依赖 `zod`，由协调服务把它接到消息合同上；`trace-files` 只用 Node 自带的 |
| 只有 coordinator 装配 | 它是唯一依赖 core 和边界包的应用；`workbench` 和 `desktop` 只依赖 contracts 与 ui，`cli` 只依赖 contracts，`hub` 不依赖任何工作区包 |
| 协调服务只用 trace-files 遮密钥的那一半 | 只许导入 `@evoloop/trace-files/mask`，它连着的几个文件不许导入别的包，也不许读文件：服务不该读到这台机器上的桌面记录 |
| canvas 不和谁相连 | 它不依赖任何工作区包，也没有工作区依赖它，图上它没有线。evoLoop 认识它，它不认识 evoLoop：接法只在 `.agents/skills/evoloop-canvas`，经命令行用它；`scripts/skills/evoloop-canvas.test.mjs` 检查这个方向 |

这些规则由 `scripts/dependency-boundaries.test.mjs` 检查，随 `npm run test:unit` 和 CI 运行。npm 工作区会把依赖提升到根目录，没声明的包也能被导入，所以要靠这项检查拦住。它读每个工作区的源码，下面几种情况会失败：

| 检查 | 失败时怎么办 |
| --- | --- |
| `src/` 导入了本工作区 `package.json` 没有声明的包 | 在本工作区声明这个依赖 |
| `src/` 用相对路径导入了工作区目录以外的文件 | 改用对方的包名导入 |
| 工作区之间出现了上表以外的依赖 | 这是架构变化：改脚本里的 `ALLOWED_WORKSPACE_DEPENDENCIES`，同时改本节的规则表和依赖图 |
| 协调服务从 `trace-files` 导入了 `./mask` 以外的东西，或者 `./mask` 连到了别的文件 | 拿掉；要放宽先问架构 |
| 协调服务里出现了直接写库的文件 | 把写入放进 `adapter-postgres` 导出的函数，协调服务调用它 |
| `test/` 出现了新的未声明导入，或伸进了新的目录 | 声明为开发依赖或改用包名导入；已有的例外登记在 `TEST_EXCEPTIONS` |

**协调服务的写入。** INSERT、UPDATE、DELETE 语句只写在 `adapter-postgres` 里。协调服务里只有 `lease.ts` 自己写库：单活写者的咨询锁和 `coordinator_lease_epoch` 在它自己的专用连接上，按设计留在那里。事务仍由协调服务里的调用方开启和提交，存储函数接收调用方的连接，在同一个事务里执行。协调服务另有十几个模块直接执行只读查询，这项检查不管。

**测试里登记的例外。** 测试遵守同样的两条导入规则，但有三个工作区的测试有意越界，登记在脚本的 `TEST_EXCEPTIONS` 里，只能减少，新增会失败：

| 工作区的测试 | 例外 |
| --- | --- |
| `packages/adapter-postgres` | 用相对路径启动协调服务和 CLI、引用 core 源码和 `scripts/`；导入未声明的 `fastify` 和 `@evoloop/adapter-codex-app-server` |
| `apps/coordinator` | 用相对路径引用 CLI、`adapter-codex-app-server` 源码和 `scripts/` |
| `apps/workbench` | 用相对路径启动协调服务、引用 `scripts/`；导入未声明的 `@evoloop/core`、`fastify` 和 Playwright |

这些只发生在测试里，不进生产依赖。

## 4. 一段逻辑该放在哪

| 要加的是 | 放在 |
| --- | --- |
| 新命令或新对象的 schema、端口接口、跨包共用的类型 | `packages/contracts` |
| 服务端和浏览器必须一致的纯计算 | `packages/contracts`，条件见[第 1 节](#1-有哪些工作区)表下 |
| 状态转换、权限与版本判断、业务用例 | `packages/core` |
| SQL、迁移、事务里的读写 | `packages/adapter-postgres` |
| 接一个新的运行时、存储或外部平台 | 新的边界包，实现 contracts 里的端口，由协调服务装配 |
| HTTP 路由、泵、运行配置、把端口实现接到 core 上 | `apps/coordinator` |
| 页面和页面的数据读取 | `apps/workbench`；共享组件和 token 放 `packages/ui` |
| Agent 用的命令 | `apps/cli` |
| 账号、邀请、成员、机器加入 | `apps/hub` |

### core 里的目录

core 是一个包。产品的三部分（见[总览](overview.md#2-系统由什么组成)）在 core 里没有各自的包或进程，按目录分：

| 产品部分 | `packages/core/src/` 里的目录和文件 |
| --- | --- |
| ① 认知循环 | `evaluation/`、`decision-requests/` |
| ② 动态多 Session | `roles/`、`staffing/`、`runtime/`、`session-assignments/`、`session-line/`、`session-messages/`、`session-observation/`、`session-recovery.ts`、`native-input/`、`native-observation/`、`resident-hosts.ts`、`provider-hold.ts`、`usage.ts`、`context-budget.ts` |
| ③ Task 与状态机 | 根目录的 `index.ts`、`workflow.ts`、`discussions.ts` 与 `task-*.ts`、`task-input.ts`、`command-policy.ts`、`required-lines.ts`、`resubmission-guard.ts`、`ordinary-run-submission.ts` 等单文件用例；`documents/`、`references/`、`delivery/`、`scheduling/`、`orchestration/`、`queues/`、`allocation-relations/`、`leader-notice-packets/` |

模块之间经包内清晰的接口协作。只有出现实际的独立发布、团队边界或依赖冲突时，才考虑把 core 拆成多个包。

### coordinator 里的装配目录

`apps/coordinator/src/` 按入口和泵分目录：`main.ts` 开库、读配置，按次序造每一块、起、停，`server.ts` 是 Fastify 服务，`lease.ts` 持有咨询锁，`migrate.ts` 执行迁移。其余目录各管一类路由或后台循环，例如 `runtime/`（含双运行时路由与托管压缩）、`scheduling/`、`outside-schedules/`（只读电脑自己定时跑的活）、`subscriptions/`（只读网关的账）、`session-messages/`、`session-preparation/`、`direct-input/`、`leader-results/`、`acceptance-relay/`、`task-attention/`、`message-connectors/`、`orchestration/`、`documents/`、`references/`、`knowledge/`、`hub/`（机器长连接与转发）、`drain/`（发布排空）、`ops-alerts/`。

`parts/` 一块一个文件。循环怎么造、给网页接口哪几格，写进它那一块的文件；新循环还要在 `main.ts` 登记、起、停各加一处：漏了起，它从来不跑；漏了登记，`/health` 里看不到它；漏了停，停服务时它还在跑。编译都不报。两块别给同一格：后展开的会盖住先展开的，编译不报。几块共用的东西叫什么、是什么类型，在 `parts/shared.ts`。现在搬过来的有微信群（`groups.ts`、`group-add.ts`），自己开的会话和席位（`own-sessions.ts`），终端（`terminals.ts`），往上报的通知、提醒和告警（`notices.ts`），其余的还在 `main.ts`。

### 什么时候新建一个包

- 不为凑齐目标图而建空包；有了第一个实际实现再建。
- 接一个新的外部系统时新建边界包，SDK、鉴权和协议细节只留在这个包里，不渗进 core、前端或业务 ID。
- 跨适配器的故障测试出现重复夹具时，才新增 `packages/testkit`（可控时钟、故障注入、合同测试）；它不进生产依赖。

## 已决定、还没做

- **MCP 工具包 `packages/agent-tools`。** 可选扩展：确实需要 MCP 时，提供调用协调 API 的窄工具，依赖 contracts、API 客户端和 MCP SDK，经共同 API 写入。它不做常驻的自动协调进程，不直接写适配器，不假定独立的守护进程能调用桌面宿主的工具，也不自动唤醒或监听桌面客户端。Agent 的日常工作不依赖它，不为与工作台平行而强制建包。
- **对象存储适配包。** 接入对象存储时新增实现同一 `BlobStore` 的包（拟名 `adapter-object-storage`），由协调服务装配；SDK、上传方式、物理 key 和访问 URL 只留在这个包里。时机和迁移条件见[存储设计的已决定事项](storage.md#已决定还没做)。
- **多个协调进程。** 现在只有一个活动协调者；多个协调者同时写需要另外验证资格和副作用恢复。
