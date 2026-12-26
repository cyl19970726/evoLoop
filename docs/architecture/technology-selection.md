# 技术选型

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[包架构](packages.md) ｜ 下一页：[项目事件流](project-events.md)

这一页回答要引入新依赖、或者怀疑某项现有选择时要先知道的事：evoLoop 现在用了哪些技术（语言、运行时、数据库、驱动、迁移工具、前端栈、运行时接入方式），各自为什么选它，明确不用什么，什么条件下才升级或更换。读完应该能判断一个新依赖该不该进、该进哪个包，以及一项替换要先拿出什么证据。

依据是根目录和各工作区的 `package.json`、根目录的 `package-lock.json`、`tsconfig.base.json` 和 CI 配置（`.github/workflows/app.yml`、`.github/actions/test-postgres`）；本页和它们不一致时以它们为准。包之间怎样依赖、每个包负责什么见[包架构](packages.md)；系统整体由什么组成见[架构总览](overview.md)。

## 1. 现在用什么

具体版本只在“版本从哪里读”一列指向的文件里维护，正文只写作为约束的主版本。除 `@types/*` 和 `packages/ui` 对 React 的对等依赖外，各工作区的直接依赖都写精确版本，根锁文件再固定整棵依赖树。

| 技术 | 用在哪 | 版本从哪里读 | 为什么选它 | 明确不用 | 决定 |
| --- | --- | --- | --- | --- | --- |
| **TypeScript**（strict，ES modules） | 全部包和应用 | 根 `package.json`；编译选项在 `tsconfig.base.json`（`strict`、`NodeNext`） | 多个包共享任务、运行和合同的类型与状态分支，一处改动处处检查（[第 2 节](#2-为什么主语言选-typescript)） | Python、Go 做核心语言 | DEC-028 |
| **Node.js 24.x** | 协调服务、Hub、CLI、构建、文档站、CI | 根 `package.json` 的 `engines`（`>=24.2 <25`，脚本用的 `import.meta.main` 从 24.2 起才有）；CI 的 `node-version: 24` | 适合进程、事件和 HTTP 协调；采用受支持的 LTS 主版本，应用、文档构建和 CI 同一主版本 | 同时支持多个 Node 主版本 | DEC-028 |
| **npm workspaces + `tsc -b`** | 仓库组织：`packages/*`、`apps/*` | 根 `package.json` 的 `workspaces`、`build:packages` | 沿用 npm 锁文件和现有工具习惯；包边界靠目录和项目引用表达 | 另加 monorepo 调度平台 | DEC-028 |
| **Fastify 5**、`@fastify/static` | 协调服务的 Query/Command API 和同源工作台静态资源；Hub 的 API | `apps/coordinator`、`apps/hub` 的 `package.json` | 统一工作台、CLI 的身份、授权、输入和状态检查；支持 TS | — | DEC-028 |
| **Zod 4** | 边界合同（`packages/contracts`）、core 的输入校验、微信 Connector；CLI 用它导出请求的 JSON Schema | `packages/contracts`、`packages/core`、`packages/connector-wechat` 的 `package.json` | 同一份 schema 既给 TS 类型又给外部合同（[第 3 节](#合同zod-与-json-schema)） | 另外手写一套协议定义 | DEC-028 |
| **PostgreSQL 18** | 项目主数据与运行记录；Hub 用另一个独立库 | CI 的 `.github/actions/test-postgres`（镜像版本）；正式实例见[部署与迁移](deployment.md) | 主数据、修订、关系、操作记录和 outbox 能在一个事务里提交（[第 5 节](#5-数据与部署边界)） | SQLite 过渡库或测试替身；ORM；另一种数据库引擎 | DEC-017、DEC-018 |
| **pg**（node-postgres） | `packages/adapter-postgres`、协调服务、Hub | 各自的 `package.json` | 显式 SQL、参数化查询和连接池，事务边界清楚 | ORM | DEC-028 |
| **node-pg-migrate** | 迁移执行器：`packages/adapter-postgres/migrations/*.mjs` 包装同号 SQL | `packages/adapter-postgres/package.json` | 编号顺序执行、记账在 `pgmigrations`；SQL 本身仍是手写文件 | 自动回退（`down`） | DEC-028 |
| **Codex App Server**（stdio JSONL） | `packages/adapter-codex-app-server`；协调服务启动一个 `codex app-server --stdio` 子进程 | 不是 npm 依赖：运行配置 `runtime.protocolVersion` 选已核版本，启动前核 schema 指纹（[Codex 接入](codex-integration.md#协议版本与可选能力)） | 有创建、续接、历史恢复的证据 | 让协调服务接管 Codex Desktop 的聊天 | DEC-035 |
| **Claude Agent SDK** | `packages/adapter-claude-agent-sdk`；每个 Turn 一个 Claude Code 进程 | `packages/adapter-claude-agent-sdk/package.json` | 第二种会话运行时；适配器自管 Turn 账本 | — | DEC-035 |
| **微信消息 Connector**（经本机网关） | `packages/connector-wechat` | 网关不是 npm 依赖，见[消息 Connector](message-connectors.md) | 通道合同不绑定平台，平台凭据和原始事件留在网关 | 把平台 SDK 放进协调服务或 core | DEC-040 |
| **本机 Blob 目录** | `packages/adapter-local-blobs`，经 `BlobStore` 端口 | 无第三方依赖 | 较大原件不塞进业务表（[第 5 节](#存储分层)） | 第二套文件管理产品 | — |
| **React 19 + Vite** 单页应用 | `apps/workbench` | `apps/workbench/package.json` | 登录后的工具界面，同源部署，和 CLI 共用 API | Next.js（理由见[前端架构](../frontend/architecture.md#5-推荐前端技术与取舍)） | DEC-028、DEC-036 |
| **TanStack Router + TanStack Query** | 工作台的路径 URL 路由和读取缓存 | `apps/workbench/package.json` | 路由、深链和读取失效统一处理 | 自写 hash 路由（旧 `#/p/…` 链接仍被接受） | DEC-036 |
| **Tailwind v4 + shadcn/ui**（Radix 组件、`class-variance-authority`、`clsx`、`tailwind-merge`、`lucide-react`、`tw-animate-css`） | `packages/ui` 设计体系和工作台页面 | `packages/ui`、`apps/workbench` 的 `package.json`；组件来源与许可证在 `apps/workbench/THIRD_PARTY.md` | 唯一组件体系，token 单一来源 | 第二套组件库或页面自写 CSS 规则 | DEC-036 |
| **markdown-it、Mermaid** | 工作台的文档完整阅读（按需加载）；文档站 | `apps/workbench/package.json`、根 `package.json` | 同一套 Markdown 渲染和图 | — | — |
| **esbuild** | 文档站构建（`scripts/docs/site.js`） | 根 `package.json` | — | — | — |
| **node:test + tsx** | 单元、集成、数据库和浏览器测试 | `tsx` 在根 `package.json` | 用 Node 自带的测试运行器，`tsx` 直接跑 TS | 另加测试框架 | DEC-028 |
| **oxlint** | 工作台和 `packages/ui` 的 hooks 规则检查（`npm run lint:hooks`） | 根 `package.json` | — | — | — |
| **`Intl.DateTimeFormat`**（无第三方库） | 日程到期计算（`packages/core/src/scheduling/due.ts`、`packages/contracts/src/scheduling.ts`） | Node 内置 | 规则只有一次、固定间隔、每日本地时刻三种，按 IANA 时区自己算 | cron 解析库 | — |
| **Python 标准库脚本** | 只在 `scripts/research/codex-app-server/`：Codex 协议的研究与故障注入夹具 | — | 做实验方便 | 用于产品代码 | — |

## 2. 为什么主语言选 TypeScript

| 候选 | 对本项目有利的部分 | 代价与取舍 |
| --- | --- | --- |
| **TypeScript / Node** | 状态分支和多包接口容易统一检查；沿用仓库现有工具；进程、HTTP 接入有直接入口 | 协议客户端要自己写薄的一层，仍需真实故障测试。采用为核心语言 |
| **Python** | 已有可运行的标准库协议夹具，做实验和故障注入方便 | 同样能写出正确的协调器，但要另建核心类型、运行校验和服务工程约定。只保留研究脚本用途 |
| **Go** | 单二进制、并发和部署方式明确，适合以运行控制为主要负担的服务 | 没有 CPU 或部署瓶颈，也没有可复用的成熟 Go 业务代码；还要另建协议、schema 和工具链。不为未来规模引入第三种语言 |

这不是语言能力排名。决定因素是要长期维护哪一层：evoLoop 核心主要维护跨角色、跨平台的合同与行动规则。选 TS 不是因为文档站碰巧用 Node，也不是因为有网页。Python 研究夹具跑通过受限的 Codex 闭环，但它不证明 TS 适配器，也不能替代 TS 或正式实例上的验收；TS 适配器的本机证据范围见[本机运行](../development/local-run.md)。

TypeScript 的代价是要编译和维护类型；类型不能替代业务校验，外部输入在运行时仍要校验。

## 3. 服务、合同与运行时怎样接入

**核心是一个模块化单体。** 显式的状态转换、注入的端口；`core` 不导入任何平台 SDK，平台依赖都在对应的适配包里。业务状态、运行结果和消费验收分别建模，不用通用的 Agent 编排框架。包与依赖方向见[包架构](packages.md)。

### 协调 API：Fastify

协调服务用 Fastify 提供 Query/Command API，并托管同源的工作台静态资源；它只监听本机回环（`127.0.0.1`），对外经唯一的 HTTPS 入口（[部署与迁移](deployment.md#1-部署形态)）。工作台、CLI 都走这一个入口，身份、授权、输入检查和状态检查只有一套。本机 API 同样要求身份和可操作的项目范围，凭据由运行配置提供，不信任模型自报的 Role；网络鉴权、密钥和私有日志不进公开仓库。

Hub 是另一个 Fastify 进程，用自己的 PostgreSQL 库（[Hub](hub.md)）。

### 合同：Zod 与 JSON Schema

边界合同用 Zod 定义，同一份 schema 生成 TS 类型和外部 JSON Schema（CLI 的请求 schema 由 `z.toJSONSchema` 导出）。业务状态守卫仍在 `core`，schema 只管结构。

为了能等价导出，合同里的时间用字符串、数据是普通 JSON，不用无法导出的 `transform`、`date` 等结构；导出失败就报错，不降成任意类型。

### 会话运行时：Codex 与 Claude

一个协调服务同时驱动两种运行时，每个 Role 只绑定一种（DEC-035）：

| 运行时 | 怎样接入 | 版本怎样固定 |
| --- | --- | --- |
| Codex App Server | 一个 `codex app-server --stdio` 子进程，JSONL 协议 | 运行配置选已核的协议版本，启动前核 `codex --version` 和生成的 schema 指纹，不匹配就拒绝接入 |
| Claude Agent SDK | 每个 Turn 一个 Claude Code 进程 | SDK 版本由包的 `package.json` 和锁文件固定 |

两者经同一个 `RuntimePort` 声明能力。生命周期、恢复和能力差别见 [Session 运行时](session-runtime.md#7-codex-与-claude-能力对照)和 [Codex 接入](codex-integration.md)。

### 外部消息：统一 Connector

外部消息平台经统一的消息 Connector 接入，微信是第一个，经本机网关（DEC-040）。平台凭据和原始事件留在网关，evoLoop 只保存路由、平台消息和来源关联；现在只有标准模式。见[消息 Connector](message-connectors.md)。

### Agent 工具：CLI

Agent 的日常业务写入用项目业务 skill 配合 CLI（`apps/cli`），CLI 调用同一个协调 API，不是第二个协调者，也没有另一套权限。用法见[业务技能与 CLI](../development/agent-cli.md)。

### 日程计算

日程规则只有三种：一次性 UTC 时点、固定分钟间隔、每日本地时刻（`HH:mm`，带 IANA 时区）。到期计算是 `core` 里的纯函数，时区换算用 Node 内置的 `Intl.DateTimeFormat`，调度器和工作台预览共用同一个函数，夏令时跳过的本地时刻当天不触发。计算只给出时点，持久化的触发实例和周期对账保证不重复，见[存储 · 调度](storage.md#调度日程队伍与派发)。

### 检查与日志

- **测试。** Node 自带的 `node:test`，经 `tsx` 直接跑 TS；数据库行为用真实 PostgreSQL 测（CI 的 `test-postgres`）。另有合同用例和受限真实切片。
- **日志。** 协调服务把运行日志写成 stderr 上的文本行，同类错误按时间窗节流；Fastify 自带的请求日志关闭。

## 4. 工作台前端栈

工作台是 React + TypeScript + Vite 的单页应用，和协调服务同源部署：

- **路由与读取。** TanStack Router 管路径 URL 和历史，TanStack Query 管读取缓存；旧的 `#/p/…` 链接仍被接受（DEC-036）。
- **设计体系。** Tailwind v4 + shadcn/ui 是唯一的组件体系，放在 `packages/ui`，token 只在那里定义（DEC-036）。
- **文档阅读。** markdown-it 渲染正文，Mermaid 按需加载。

为什么不用 Next.js、构建预算和样式规则见[前端架构](../frontend/architecture.md#5-推荐前端技术与取舍)。

## 5. 数据与部署边界

### 存储分层

**一套业务数据库，加上各自持有权威的正文存储和可重建的索引。** 每类数据只有一个可改写的权威，详细分布见[存储 · 数据放在哪里](storage.md#1-数据放在哪里)。

| 层 | 现在怎样做 | 为什么，避免了什么 |
| --- | --- | --- |
| 字段与正文 | 身份、状态、版本、权限和关系用有类型的列；小型过程文档正文（Markdown、自包含 HTML）内联在 PostgreSQL，保存源字节；较大的报告和资源包走 BlobStore | 不把外置载荷当成第二份可改的正文 |
| 附件与不可重建的原件 | 仓库外的受控目录，经 `BlobStore` 端口访问；PostgreSQL 只登记 Blob 元数据（[存储 · 原件文件](storage.md#8-原件文件)） | 大型原件不塞进业务表，也不另装文件管理产品 |
| 检索与关系展示 | PostgreSQL 按 ID、标题和结构化条件过滤；工作台的关系图是有权限、有界的关系视图 | 不加 Elasticsearch、Neo4j、Redis 或第二个向量库；关系可视化不需要图数据库。中文全文效果和跨来源排序没有验证 |
| 正式文档 | 各项目 Git 仓库的 `docs/`；需要引用时登记固定 commit 的 `git_source_ref` | 不进过程文档表，正文和修订由 Git 维护 |

**JSONB 的用法。** JSONB 只放经 schema 校验的结构化载荷，例如资源清单、操作结果和结构化的复核内容；身份、状态、版本、权限和关系都用有类型的列；JSON 与带索引的列并存时（例如编排循环表的 `data`），两者必须描述同一事实。表的具体字段见[存储](storage.md)。

### 为什么主数据用 PostgreSQL

Task、Schedule、过程 Document 及其修订、关系、外部绑定与同步状态、操作记录和 outbox 都放在协调服务的 PostgreSQL 里（DEC-017、DEC-018）。从第一版就用 PostgreSQL，避免从 SQLite 过渡再迁移；同一个库能把对象变更、操作去重和待发意图在一个事务里提交。代价是要维护数据库服务、迁移、连接、备份和文档正文权限。

- **版本。** 主版本 18。开发、CI 和正式实例用同一引擎、同一主版本，不用 SQLite 替身证明数据库行为。PostgreSQL 与协调服务在同一台常驻主机上，不开公共端口（DEC-041）。
- **独立的库。** evoLoop 用独立的数据库，数据和备份在开发仓库之外；表按项目范围隔离。迁移文件进 Git，运行数据和连接凭据不进 Git。

### 数据库访问与迁移

- **显式 SQL，不用 ORM。** `packages/adapter-postgres` 持有 SQL、参数化查询、连接池和迁移，`core` 只调用端口。以后要加 ORM，必须说清它对迁移和合同维护的实际收益。
- **一次事务一个连接。** 适配器经中立的 `UnitOfWork` 借出一个连接，对象更新、操作去重和 outbox 在同一事务里提交，完成或失败后归还；不能用独立的 `pool.query` 拼事务，`core` 不直接使用驱动的 client。步骤见[存储 · 一次命令的事务与幂等](storage.md#6-一次命令的事务与幂等)。
- **不重复登记。** 稳定的对象、operation、occurrence 键，版本列和数据库唯一约束一起防重；Task、文档审核、运行、同步和实际效果分开建状态，一个“完成”不替代其余判断。
- **明细读取有上限。** 适配器的明细列表最多读 10,000 行，超出报 `RESULT_TOO_LARGE`，要改用有界查询。
- **迁移。** node-pg-migrate 按编号在一个事务里执行，由单一部署步骤触发，协调服务启动时不自动改 schema；空库建立、旧版升级和备份恢复都用真实 PostgreSQL 验证。需要非事务 DDL 的迁移要单独设计恢复。规则见[存储 · 迁移文件](storage.md#10-迁移文件)。

### 外部副作用不在事务里

PostgreSQL 事务覆盖不了 Codex 等外部系统的网络副作用。外部请求在提交之后才发，不放进长事务；回执丢失时记 `unknown`，按操作 ID 和外部状态对账，不盲目重发。

### 只有一个活动的协调者

同一份数据只有一个协调进程在写。它用一条专用的长连接持有会话级咨询锁（`apps/coordinator/src/lease.ts`），这把锁不能放在会归还连接池的连接上。拿不到锁、数据库不可用或连接断开时，立即停止所有新的外部变更和重试，包括 CLI 写入、派发和 outbox 重试；已发出的请求保留未知结果，重新取得资格、核对库里写的人的编号还是自己的，才恢复写入；编号换过了就退出，不再写。

连接断开会丢锁，而旧进程已发出的外部请求可能仍在执行，所以不据此做自动双机接管：切换时要确认旧写者已停、在途操作已核对。多个协调者同时写需要另外验证 fencing 和副作用恢复，用 PostgreSQL 本身不等于支持安全的并行派发。

### 部署单位

部署单位是一个协调服务、它管理的运行时进程、PostgreSQL，以及配置后的消息 Connector 网关和 Hub，都在一台常驻主机上，经单一 HTTPS 入口访问（DEC-041）。每个业务 Session 不是独立的后端服务，每个 npm 包也不是进程。部署形态、发布和换主机搬什么见[部署与迁移](deployment.md)；数据库连接、备份和监控是运维责任，备份周期与保留期限还没定。

### 持久卷与对象存储

`BlobStore` 是必需的边界，现在的实现是本机受控目录。多端访问经统一的 API 实现，不因此要求对象存储；单机持久卷也可行，代价是要承担这台主机的容量、备份和搬迁。正式托管时对象存储是优先评估的实现，接入方式见[存储 · 已决定、还没做](storage.md#已决定还没做)。存储端口归[领域合同](contracts.md)，供应商 SDK 只放在实现该端口的适配包里，不为没部署的服务预建空包。

## 6. 什么时候升级或更换

**没有测量依据，不加新的存储引擎，也不提前堆技术。** 先测量，再迁移。

| 真实触发条件 | 再考虑的技术变化 |
| --- | --- |
| 多台机器需要并行调度、一个写者管不过来，且有单机瓶颈的证据 | 在现有 PostgreSQL 上评估多协调者的租约或队列；重新验证 fencing、抢占和副作用幂等 |
| 跨天流程、补偿和人工等待多到现有状态表难以可靠维护 | 评估 Temporal 等持久工作流；它不能替代外部 API 的幂等和项目价值判断 |
| 工作台使用记录显示确实需要复杂协同编辑、大规模表格或公网渲染 | 在现有页面合同上评估富文本协作、虚拟化或全栈渲染 |
| 部署和运行成本成为主要负担 | 比较打包、容器、常驻服务或 Go 的收益 |

引入一个新依赖时：

- **放进对应的适配包或应用。** `core` 不导入平台包；新的平台 SDK 只出现在实现某个端口的包里（[包架构](packages.md)）。
- **写精确版本，提交锁文件。** 工作台引入的第三方组件同时登记来源与许可证（`apps/workbench/THIRD_PARTY.md`）。
- **库只提供原语。** 时间计算、传输、驱动都只解决各自那一层，业务规则仍要遵守项目合同；选一个库不会自动带来业务保证。

## 已决定、还没做

- **MCP 入口。** Agent 业务入口可以在 CLI 之外加一个 MCP 工具传输，调用同一个协调 API；它只是工具传输，不是第二个协调者或另一套权限。现在没有建，日常工作不依赖它。
- **对象存储。** 正式托管、保存真实 HTML 资源包、图片和 PDF 等不可重建原件前，要定下持久存储、备份和恢复方案；对象存储是优先评估的实现，供应商没选。见[存储 · 已决定、还没做](storage.md#已决定还没做)。
