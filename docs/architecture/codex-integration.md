# Codex App Server 接入

位置：[全图第七层“模型、电脑、渠道”](../product/core-model.md#七-模型电脑渠道) ｜ 上一页：[Session 运行时](session-runtime.md) ｜ 下一页：[消息 Connector](message-connectors.md)

这一页回答：evoLoop 怎样经 Codex App Server 驱动一个原生 Thread 和 Turn——谁是权威，一次派发从预留 Run 到回读结果经过哪些消息，协议版本和可选能力怎样协商，状态不明时怎样恢复，历史和实时轨迹怎样读取。读者是要改 Codex 适配器或排查派发、回读问题的开发者或 Agent。读完应该能说出一次派发在 PostgreSQL 和 App Server 两边各留下什么，哪一步之后不能再重发，以及某个协议版本开不开某项能力。

依据是 `packages/adapter-codex-app-server/src/`（`index.ts` 是适配器，`protocol-surface.ts` 是版本与能力表，`workspace-read.ts` 是历史读取）、`packages/contracts/src/runtime.ts` 的 `RuntimePort`，以及 `apps/coordinator/src/runtime/runner.ts`；本页和代码不一致时以代码为准。Codex 与 Claude 共同的 Session 生命周期、恢复门、即时输入、托管压缩和两者的能力对照见 [Session 运行时](session-runtime.md)；端口合同见[领域合同](contracts.md#sessionruntime运行时端口)，表见[存储](storage.md#4-运行侧sessionrun证据调度与通知)。各能力在正式实例上配置、用到和验收到哪一步，见[阶段路线的当前基线](../roadmap.md#当前基线)。

[![一次派发的一来一回：协调服务在 PostgreSQL 预留 Run 并先记派发意图，经适配器 resume 原 Thread 后发 turn/start，绑定回执里的 Turn；运行中只转发已登记 Thread 的通知；终态靠按原 Turn 分页回读；回执丢失时 Run 记 unknown，只读找唯一带原操作标记的输入，找不到就不重发](../assets/codex-dispatch.png)](../assets/codex-dispatch.html)

[打开交互图](../assets/codex-dispatch.html) · [Archify 图源](../assets/codex-dispatch.sequence.json)

## 位置与权威

Codex App Server 是对话执行边界，不是任务数据库或调度器。协调进程启动并管理**一个**本地 stdio 子进程（`codex app-server --stdio`），所有 Codex Session 共用它；连接断开会影响所有在途 Turn。启动时按 `initialize`／`initialized` 握手，只和自己创建并登记的 Thread 通信。系统里各部分的位置见[架构总览的系统图](overview.md#2-系统由什么组成)，正文归属见[权威边界图](overview.md#4-为什么要有这些对象和权威边界)。

| 层 | 谁是权威 | 保存什么 |
| --- | --- | --- |
| Task、TaskRevision、验收 | PostgreSQL TaskStore | 业务状态机；Codex 的“Turn 已完成”不能代替任务验收 |
| Role、Session、Run、操作记录 | PostgreSQL | `RoleId`、项目 `SessionId` 另立稳定 ID；Run 是 Session 上的一次任务执行，持续业务责任由 Role 的正式修订承担 |
| Thread、Turn、Item 及其历史 | Codex App Server | 真实对话与运行历史；evoLoop 只保存外部 ID、对账检查点和有界投影 |
| 适配器绑定 `RuntimeBinding` | 适配器内存，来源于 PostgreSQL | 项目、Role、Session、授权范围、cwd、原生 `threadId` 和 `thread.sessionId`（Codex 会话树根）、执行配置；重启后只接受经可信项目库核对过的绑定（`verifyBinding`） |

一条 Task 可经历多个 Turn、换 Thread 接续，甚至由多个业务 Session 分工；一条 Thread 也可处理多个相关 Turn。关系通过 `taskId`、`roleId`、项目 `sessionId`、原生 `threadId`／`turnId`、操作 ID 和有效时间段串联，不能把任一外部 ID 当另一层的主键。`thread/start` 只创建运行实例，不创建 Role；新的持续 Role 需要缺口证据、试行与回看（见[领域合同的职责一节](contracts.md#roleregistry职责分类与修订)）。

**owned Thread 由 evoLoop 排他派发。** 不能同时用其他原生客户端向同一 Thread 发送输入。数据库占用只协调本系统的写者，原生空闲检查挡不住外部客户端在检查后抢先启动；当前协议可能把后到的输入并入已有 Turn，没有跨客户端的原子“仅空闲时启动”。Thread 被别的宿主占着时的处理见 [Session 运行时](session-runtime.md)。

### 与 Codex Desktop 的分工

人类日常讨论可以继续在 Codex Desktop 里进行；自动承接任务的 worker 使用 evoLoop 管理的 App Server Thread。两种宿主以任务 ID 和交接说明显式衔接，同一 Role 可以在不同宿主有先后承载实例，但不能靠映射复制桌面聊天历史或推断它的运行状态，Desktop 也不会成为第二个任务权威。

- **HostLink 分开登记两种承载。** owned Session 须有同项目真实 ready、已绑定的 Thread；external Codex Desktop 引用只可核 open、read、manual-claim 及其证据、观察者和时间（见[具体承接与职责分开](contracts.md#具体承接与职责分开)）。只有 Desktop 实例、没有可用自动入口时，任务保留“待承接”和人工领取入口；只读领域路由显示状态，不启动模型。
- **一个任务一个当前责任实例。** 同一 Role 增设自动工作实例时，工作说明区分“后台证据准备、已授权回看”和“人类日常讨论、目标取舍”；重大结论仍走同一任务接受入口。日常讨论产生的新决定有明确修订，受影响的自动任务重新核对，两端不各自覆盖当前方向。
- **桌面宿主桥接不默认提供给协调服务。** 自动认知回看和分工检查只沿已登记、可派发的 owned 承载运行；桌面聊天的自动唤醒、sidebar 注册、状态监听和统一控制都不在本适配器里，工作台打开请求的环境限制见[工作台](../product/workbench.md#对象关系与能力职责)。
- **已观察到的。** 2026-10-19 在 CLI 0.154.0 的隔离夹具上观察到：独立 App Server 可读授权的桌面线程元数据，桌面宿主可读自建线程的历史；一次桌面宿主通知后，接收会话实际读取、重算并给出限定收据（隔离闭环实测）。这说明两端有受限的持久历史可见性，须明确 ID 和权限范围；Desktop 实时状态、sidebar/UI 同步、接管既有聊天、双写、跨进程审批，以及独立 daemon 自带同一消息入口、持续监听或可靠投递都**没有验证**。
- `thread/list` 提供发现能力，但不授权扫描或接管用户的全部历史。部署形态从本地 stdio 改为远程、改账号认证或使用新的实验 API 时，先做版本固定、权限与协议验证，再扩大承诺。

Agent 的常规业务入口是项目内 `evoloop-workflow` 技能和 CLI；CLI 的变更操作先进入统一协调服务，由 core 核对身份、授权、状态和基线再调用 TaskStore，工具不自行实例化适配器直写（见[架构总览](overview.md#2-系统由什么组成)）。

## 一次派发怎样走

上面的总图是一次业务 Run 的一来一回。每一步留下的事实不同，不能互相代替：

| 步骤 | 谁做 | 留下什么 | 它不证明什么 |
| --- | --- | --- | --- |
| 预留 Session | 协调服务 | `runtime_session` 先记 `reserved`；runner 从自己的 `thread/start` 回执保存原生 Thread、Session 和实际目录后才标 `ready` | 回执丢失时 Thread 可能已存在，Session 记 `unknown` 等对账 |
| 预留 Run | `runtime.run.reserve` | `runtime_run` 记 `requested` 和唯一 `operation_id`；同一 Task、同一 Session 各至多一个未结束 Run。可在同一 ready Session 上另开 Turn，但仍要核在途或未知 Run、Task 责任、固定输入和当前授权 | Run 还没有开始；向不可用 Session 预留以 `SESSION_UNUSABLE` 拒绝 |
| 派发意图 | runner 预检后 `beginDispatch` | Run → `dispatching`，在调用原生之前落库 | 预检失败直接以 `failed` 结束（`run.preflightRejected`），没有原生 Turn |
| 恢复原 Thread | 适配器 `thread/resume` | 用当前完整执行配置（`excludeTurns: true`）恢复，回执须确认同一 Thread、cwd、`approvalPolicy: never` 和完全访问沙箱 | `thread/read` 能读历史不代表权限已生效；新建且未用过的 Thread 用本连接上的 `thread/start` 回执代替一次 resume |
| 先告诉模型一句（有才放） | 适配器 `thread/inject_items` | 自己开的会话上一轮停掉过命令时，在 `turn/start` 以前放一条 `developer` 消息，见[自己开会话](own-sessions.md) | 不进时间线和历史列表；最多等 5 秒，放不进去照样启动 |
| 启动 Turn | 适配器 `turn/start` | 首包输入以 `[evoloop-run-operation:<operationId>]` 标记开头；`clientUserMessageId` 也是 operationId；同时显式带模型、思考强度、`sandboxPolicy` 完全访问和 `approvalPolicy: never` | `clientUserMessageId` 不是跨重试的去重保证；启动回包不证明 provider 的实际执行参数 |
| 绑定 Turn | `bindTurn` | 保存原生 Turn ID，Run → `running`；另读回该 Turn 是 Thread 最新一轮时的实际模型和思考强度，读不到记“未记录”，不拿配置值填 | 读回只在这一轮仍是最新一轮时算数 |
| 运行中 | App Server 通知 | 只转发已登记 Thread 的事件；写有界观察投影（[见下](#有界原生观察)） | 通知没有可重放的全局游标，不是完整事件流 |
| 终态 | runner 轮询 | 按原 Turn ID 分页找到它，只有 `completed`、`failed`、`interrupted` 且带 `completedAt` 才算终态；读该 Turn 的 Item 后 `recordTurn`，失败或中断关恢复门 | `turn/completed.status = completed` 只表示 Turn 结束 |

业务链在 Run 之外继续：

- **首包与固定原件。** 普通受管 Run 以固定 TaskRevision、Basis、收件 actor 和 input hash 形成首包；首包是有界的 Markdown 入口，带一条带 hash 的 `handoff` 命令，先核身份与完整验收，再按材料目录读取长正文和所需原件。`session prepare` 报告当时的 Role 修订与项目 skill 来源；派发 Run 时重新读取当前引用并固定到这个 Run 的首包，准备本身不派 Task，Role 绑定也不授予运行权限。
- **本人提交与封存。** 执行者在有效 Run 内用自己的业务 CLI 身份提交 `ordinary.submit`，保存不可变产物和技术结果意图；终态封存器核原 Run、提交者和原意图后生成对应 Delivery，并记录封存者。`ordinary.submit` 属普通受管业务身份，旧静态 Run 和 brokered worker 各按自己的合同交付。
- **使用与关闭。** Lead 回读 Run、submission、Delivery；声明消费者实际使用并记 Observation，有权者验收后关闭 Task；队列的 accepted release 才允许受依赖的后项领取。Turn 终态、Delivery、消费者 Observation、Task 关闭和下一个 Run 是不同事件，失败或未知不能悄悄放行下一项。
- **问答。** 执行者与派出者的 Task 通道固定 question、answer 等消息及收件、阅读、实际采用回执；新答复只在原 Turn 已知终态后，通过新 Run 的固定输入接续，不依赖 `turn/steer`。原生消息能在同一 Thread 排队，但 Task 问题已保存不证明 Lead 已收到主动通知。受限工程动作的请求、批准和实际有权者执行分别留证，CLI actor、队列控制者和原生执行者不互借身份。
- **缺口不放行。** 未提交、封存阻断、旧 direct Run 缺固定收件事实或原生结果未知，都保留独立缺口和恢复入口。

这条链在本机有限的任务里实际用过；不能由代码路径推定所有旧 Run、Desktop 聊天或真人体验都已覆盖。

具体命令见 [Agent CLI](../development/agent-cli.md#普通-run-本人提交与终态封存)，用户视角的完整接力见[产品场景 2](../product/core-scenarios.md#场景-2业务-session-怎样接任务提交结果并带回问题)，Task 的验收合同见[任务与过程文档](../product/tasks-and-documents.md#验收留在原任务里)。同 Session 的顺序队列、领取和放行见[驻留队列](contracts.md#驻留队列领取预算重试与返工)和 [Session 运行时](session-runtime.md)。

## 端口合同

协调服务只经 `RuntimePort` 调用运行时（`packages/contracts/src/runtime.ts`），`CodexAppServerAdapter` 是它的 Codex 实现。下表按端口方法列出 Codex 一侧实际调用的原生方法。

| `RuntimePort` 方法 | 原生方法与观察 | 项目侧保存、判断什么 |
| --- | --- | --- |
| `create(spec)` | `thread/start`（cwd、model、sandbox、`approvalPolicy`、`serviceName: "evoloop"`、可信配置、可选动态工具）；回执须有 `thread.id`、`thread.sessionId`、相同 cwd、`approvalPolicy: never`、确认的沙箱、模型和提供方 | 只有完全访问的 Session（或 alpha.6 上精确的连接器接收只读范围）可以创建；`thread/start` 不带思考强度，创建时请求强度直接拒绝。回执不完整记 unknown（Thread 可能已存在）。原生 ID 放在绑定里 |
| `resume(binding, spec)` | `thread/resume(excludeTurns: true)`，带当前完整执行配置 | actor、Role、项目、范围、cwd、模型、强度、沙箱、审批和配置修订必须与登记的绑定完全一致；回执须确认同一 Thread 和权限。不因续接生成新 Role |
| `inspect(binding)` | `thread/read(includeTurns: false)` | 核 Thread ID、`sessionId`、cwd 与绑定一致 |
| `listTurns`、`listItems` | `thread/turns/list`（现代协议 `itemsView: "notLoaded"`，每页 100，倒序）、`thread/items/list`（每页 100） | Item 页里每项的 `turnId` 必须等于请求的 Turn；游标重复或不合法即报协议错误 |
| `startTurn(binding, input, operationId, executionProfile)` | `turn/start`；回执里的初始 `turn` | 调用前已持久保存 operationId；带配置修订的绑定要求 Run 携带完全一致的不可变配置快照；同一 operationId 在同一适配器实例里只尝试一次 |
| `interruptTurn(binding, turnId)` | `turn/interrupt`，之后继续等终态；这个 Thread 开的、正在干活的帮手（各是一个 Thread）也各发一次，不等。帮手停没停不影响这个调用的结果。`stopHelpers` 再发一次，等到都停了才说停了；主的那一轮在跑时它不发，带 `besideTurn` 才发，只给那一刻在干的。`helperCommands` 说它们的命令各是什么时候跑的，`helpersAtWork` 说现在有没有在干的，`helpers` 列出每个在干什么、成没成、主的看过没有，`onHelpers` 在有一个开工或停了时告诉一声 | 外部调用前先记一条 `unknown` 的中断结果；“请求已收”与“实际停止”分开，仍须核已发生的副作用 |
| `onEvent`、`onApprovalRequest` | 通知和服务端请求 | 只转发已登记 Thread；审批见[下文](#审批原生提问与动态工具) |
| `readWorkPage`、`readWorkspaceHistory`、`onWorkspaceUpdate` | `thread/items/list`（工作轨迹每页 50），实验的 `thread/timeline/list`、`thread/items/read` | 见[历史与轨迹](#历史与实时轨迹怎样读取) |
| `observeTurnEffort` | 该 Turn 是最新一轮时的 `thread/read` | 启动时没读到的实际模型和强度，终态前再读一次 |
| `setThreadName`、`readThreadName` | `thread/name/set`、`thread/read` 的 `name` | 命名不启动 Turn；空回包不算证据，见[命名](#命名关闭与-run-轨迹) |
| `archiveThread`、`isThreadArchived`、`isThreadListed` | `thread/archive`、`thread/list`（`archived`、cwd、`useStateDbOnly`，每页 100，最多 20 页） | 空回包不是归档证据；只有列表里核到同一身份才算 |
| `compactThread`、`observeCompaction` | `thread/compact/start`、`thread/turns/list(itemsView: "summary")`、`thread/items/list` 找 `contextCompaction` Item | 只在 alpha.6；托管压缩的规则见 [Session 运行时](session-runtime.md) |
| `listModels` | `model/list`（每页 100，最多 5 页，缓存 10 秒） | 只说明协议能列出该模型，不证明 Turn 会接受它或它就是实际运行的模型；新模型由 Lead 核实 |
| `listCapabilities(cwd)` | `skills/list`、`plugin/list`、`mcpServerStatus/list` | 在独立的只读探测子进程执行。技能列表失败时返回错误，插件和 MCP 列表尽力而为 |
| `respondToInput` 等原生提问方法 | 回答 `item/tool/requestUserInput` | 见[原生提问](#原生提问与业务问答) |
| `close()` | 结束执行子进程和能力探测子进程及各自进程组 | 关闭运行时连接，Session 的独立关闭仍沿自身流程 |

首次查询能力时，适配器用同一 CLI 版本和 Codex 配置启动探测子进程。它只接收能力查询，执行连接继续持有原 Thread、Turn 和操作凭据。探测失败只影响当前列表，下一次查询会等待原探测进程退出后再建连接。宿主私有诊断用 `codex-capability-probe-*.json` 区分探测和执行，`firstLossDetail` 记录适配器检测到的具体断开条件。执行子进程自身断开时按 [Session 恢复规程](session-runtime.md#宿主失联的三种情况) 对账。

即时输入在端口之外由适配器的专用方法提供：运行中补入用 `turn/steer(expectedTurnId)`，只针对数据库与原生都确认仍在运行的那个 Turn，回执的 `turnId` 必须等于期望值，回执只确认入队，不确认已被消费；原 Thread 空闲时用普通消息的 `turn/start` 直接开一轮（`startOwnedIdleTurn`）。补入不新建 Turn、不改原 Run 的固定输入；每条输入的 `inputId`、期望与实际 Turn 和状态保存在 `session_direct_input`，回执丢失记 `unknown` 只读核对；不可补入的回合被明确拒绝后，内容转为一条普通排队消息。哪些版本支持补入见[下表](#协议版本与可选能力)，设计和两种运行时的差别见 [Session 运行时](session-runtime.md)。

`capabilities()` 声明：进程模型 `shared`；`midTurnInput` 随版本；现代协议才有空闲直启、命名和原生提问；`callerAssignedTurnKey`、`callerAssignedSessionId` 都是 false；能区分“未发出”和“被拒绝”；会自动压缩，托管压缩只在 alpha.6；归档为原生；用量 `unavailable`，没有费用。`capabilitiesFor` 只回答 owner 为本适配器（`evoloop-codex-app-server`）的绑定，别的运行时的绑定不由它描述。

## 协议版本与可选能力

运行配置 `runtime.protocolVersion` 可选 6 个已核版本：`0.154.0`、`0.164.0-alpha.11.1`、`0.166.0-alpha.5.1`、`0.166.0-alpha.6`、`0.167.0-alpha.3.2`、`0.170.0`；默认值以 `apps/coordinator/src/configuration.ts` 为准，当前为 `0.166.0-alpha.5.1`（与[本机运行](../development/local-run.md)一致）。

| 检查方式 `runtime.protocolCheck` | 启动前核什么 | 可选能力从哪来 |
| --- | --- | --- |
| `exact`（默认） | `codex --version` 必须等于所选版本；用 `app-server generate-json-schema` 生成 v2 schema，SHA-256 必须等于该版本登记的指纹（启用实验能力时用实验 schema 及其指纹）。不匹配就拒绝接入，不跳过指纹检查，也不改全局 CLI | 版本能力表 |
| `surface` | 版本不低于 `minimumVersion`、不在 `blockedVersions` 里，生成的 schema 仍含 evoLoop 发送的全部方法和参数（`USED_REQUESTS`）以及依赖的四种通知；schema 新要求了 evoLoop 不发送的参数也拒绝。`minimumVersion` 和 `blockedVersions` 只在这种方式下可配 | 按 schema 里是否有对应方法逐项判断。这条检查是通用的结构比对，还没有对真实生成的 schema 核验过，缺结构时一律拒绝 |

各版本的能力固定在 `packages/adapter-codex-app-server/src/protocol-surface.ts`；一项能力只在它的全部方法都存在时开启：

| 版本 | 现代协议 `thread/name/set`、`currentTime/read` | 实验时间线 `thread/timeline/list` | 托管压缩 `thread/compact/start` | 运行中补入 `turn/steer` | 空闲直启 | 执行配置切换 `thread/settings/update` | 能力列表 `skills/list` 等 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `0.154.0` | 否 | 否 | 否 | 否 | 否 | 否 | 否 |
| `0.164.0-alpha.11.1` | 是 | 否 | 否 | 否 | 是 | 否 | 否 |
| `0.166.0-alpha.5.1`（默认） | 是 | 是 | 否 | 否 | 是 | 否 | 是 |
| `0.166.0-alpha.6` | 是 | 是 | 是 | 是 | 是 | 是 | 是 |
| `0.167.0-alpha.3.2` | 是 | 是 | 否 | 是 | 是 | 否 | 是 |
| `0.170.0` | 是 | 是 | 否 | 是 | 是 | 否 | 是 |

- **托管压缩和执行配置切换只在 alpha.6。** 运行时声明的 `executionProfileActivation` 只有 alpha.6 为 `true`，其余版本都是 `false`；关着的版本不能在已加载的 Thread 上改思考强度，所以换模型、改强度都随下一次 `turn/start` 生效，不激活；沙箱或审批也变的修订仍要激活，这时模型跟着一起改，连接以 `experimentalApi` 握手时能用 `thread/settings/update`。
- **0.167 和 0.170.0。** 标准 v2 schema 都有 `turn/steer`，`thread/settings/update` 只出现在实验 schema；两版的固定能力表都开补入、关执行配置切换。0.167 的 `CodexErrorInfo.activeTurnNotSteerable` 序列化为 `{"activeTurnNotSteerable":{"turnKind":"review"|"compact"}}`，适配器只按这个结构或精确文字判断不可补入，不按泛化的 `review`／`compaction` 文字匹配。0.167 在 `turn/start` 刚返回时会短暂以 `-32601` 拒绝 `thread/turns/list`（实测约 50 毫秒），适配器对这个读取做有界重试。0.170.0 另增加账号安全和模型提供方 RPC，以及实验的 `thread/prepareApprovedPlan`。
- **实验能力何时开。** 适配器在下面任一情况下以 `experimentalApi` 握手，并改核实验 schema 指纹：启用工作区实验时间线（协调服务只在所选版本为 alpha.6 时自动打开 `workspaceExperimental`）、配置了动态工具（浏览器阅读桥）、或现代协议下有原生提问的监听者。
- **`currentTime/read`。** 现代协议里，适配器只对注册表中精确绑定的 owned Thread 回答当前 Unix 秒数；缺少绑定、Thread 不符或使用 0.154 时拒绝。它只是只读时间能力，不授予 Thread／Turn 控制，也不改变权限或启动策略。

各版本的标准／实验指纹登记在 `packages/adapter-codex-app-server/src/index.ts` 的 `PINNED_PROTOCOLS`：

| 版本 | 标准 schema | 实验 schema |
| --- | --- | --- |
| `0.154.0` | `f3487938786b729cb6773dbc9e83a7efab9c78c845db7094e8f539f373cbacc9` | `7b9e7d385fffef8d428cc5490b56ce9c393bd3ed7bc7ccd730956387e723ec05` |
| `0.164.0-alpha.11.1` | `8fe0d6335768743b8388dfdbe95fef85303524093e2dffc301704555e73e718f` | `3b9df7cbe5659538e7162e1f8fdadcad42badc08bfeac2fe617ede44ca057b12` |
| `0.166.0-alpha.5.1` | `3164e5e1b190371566a3c163f6f4e56ee75552b5652ece246149e028cbabf23d` | `ab788279bb5212b13701b505f7d8f119a71705d91f46e6e09c1e893e98c4a541` |
| `0.166.0-alpha.6` | `e025e54fb11354eb82767ea040b40efa17b34dfc706c9433a6115b5f4771c465` | `f72bb03a3f519cd19b37a030b42453128ff5b88abaad8c1264cf1ca197dbbed0` |
| `0.167.0-alpha.3.2` | `f2576ca5d46be4cfb159906264fbc173efcfcc917ea8fdc38323770e7b657b5a` | `b1e5d17224b9d9732b5976012438ba78e2cf7e418b67f8f8a5f5cffe301b875d` |
| `0.170.0` | `4ff1f902e0e4a7a6f343128b98cd38706094ca339e66010878584908c058a4a3` | `21ee4c3c04c96cfa0746fa6b8d826e4e73afee19ebba6944ddb2291cae225ace` |

以下只是可选运行配置片段，不代表安装路径或凭据：

```json
{"runtime":{"enabled":true,"protocolVersion":"0.166.0-alpha.5.1"}}
```

官方 [App Server 方法说明](https://learn.chatgpt.com/docs/app-server#api-overview)和 [Turn 生命周期](https://learn.chatgpt.com/docs/app-server#turns)是外部合同；每次 CLI 升级都要重新生成 schema，核对所选能力对应的标准／实验指纹；再跑一遍 `npm run codex:troubles -- --bin <新版的绝对路径>`，看[引擎跑歪了](#引擎跑歪了)靠的那几条通知变没变：它们不在 schema 里。它用自己的空目录和本机的假模型，不登录，不花额度。子进程只继承白名单环境变量（不继承协调服务的凭据和 Node 执行参数），`runtime.codexHome` 可以给它单独的 Codex 状态目录，不配时与用户自己的 `~/.codex` 共用。

## 审批、原生提问与动态工具

App Server 发来的服务端请求由适配器按方法分流，不能被默认当成同意：

| 请求 | 适配器怎样回答 |
| --- | --- |
| 审批（`item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、旧的 `applyPatchApproval`、`execCommandApproval`） | 先把请求交给审批证据观察者落库，观察者失败就断开连接。默认拒绝；只有配置了逐请求的 `decideApproval` 且在超时内明确回答 accept 才接受，连接器接收范围的 Thread 一律拒绝；Thread 创建回执到达前的审批请求一律拒绝 |
| `currentTime/read` | 见[上文](#协议版本与可选能力) |
| `item/tool/requestUserInput`、`mcpServer/elicitation/request` | 见[原生提问](#原生提问与业务问答)；MCP elicitation 一律回答 decline |
| `item/tool/call`（动态工具） | 只接受本连接上为该 Thread 声明过的工具、同一 callId 只处理一次；超时中止并返回失败，原始浏览器、凭据或数据库错误不交给模型。见[受限工作台阅读](#业务-worker-的受限工作台阅读) |
| 其他服务端请求、未登记 Thread | `-32601` 或 `Unregistered thread`；不合法的请求只单独回错，不影响共享连接上别的 Session |

需要人判断的审批才转交授权人，不擅自放宽权限，也不默认接受未知请求（[官方事件与审批说明](https://learn.chatgpt.com/docs/app-server#approvals)）。

### 原生提问与业务问答

原生 `item/tool/requestUserInput` 是当前连接上的 RPC。适配器为它分配内部请求句柄和连接代号，保留原生 request ID 的字符串／数字类型及精确的 Thread、Turn、Item；业务服务只按已保存的 Turn 绑定 Run 或普通消息，绑定回执未到时显示归属待核，不猜最近的任务。Task 沟通通道的答复作为后续 Run 的固定输入，不能代替对当前 RPC 的回答，也不为普通消息伪造 Task。

- **只桥接文字和选项。** 每次 1 到 3 个问题，每题至多 8 个选项，问题和答复都有字节上限（整个请求不超过 32 KiB）；超限、secret 问题或形状不符时以原因码（`SECRET_INPUT_UNSUPPORTED`、`NATIVE_INPUT_TOO_LARGE` 等）明确显示不支持，不保存敏感载荷，也不默认同意。MCP URL、设备认证和通用表单同样不支持。
- **回答。** `session.input.reply` 经现行身份、Session 类别与范围、发起者或复核者、Session 执行授权和活连接校验；先提交署名回复意图，再由 runner 周期在同一连接尝试**一次**发送。`response_saved` 表示已保存，`submitted` 只表示已写入本地原生连接，没有原生采用的证明。JSON-RPC 回答没有回执，发送结果未知不重发，重启不向新连接重放旧 RPC。服务一时不能写，不算“不归你答”：问题照样列在能答的人那里，`canReply` 为假，原因写“现在只能看，不能写”；已经存下、还没发出的答复留着，能写了、那条连接还在，就发出去。
- **关闭。** `serverRequest/resolved` 可由回复或原生清理触发，`resolved` 不能解释为采用、任务完成或验收。断线、旧连接和授权撤销使请求不可答，不另设宿主倒计时或默认选项。原生 response 没有通用的取消枚举，不提供伪造的取消答复；原生清理和已有的运行中断沿原流程记录。
- **无人回答之后的迟答。** 问题按无人回答放行后再有人答，拒绝 `INPUT_NOT_REPLYABLE`，原因按已知的发送结果说：发送结果是 `submitted`，席位的说它已经按自己的判断接着做了，自己开的会话说已经让它停在这里等、要接着做就直接发消息；结果未确认（`unknown` 或还在发），但原生已报 `serverRequest/resolved`（状态 `resolved`），只说席位那边已确认这个问题结束、不再等回答；两样都没有，说已按无人回答处理、答复有没有送到席位还没确认、回合可能还停着、不要再答一次。会话详情里这道题的原因用同一句。放行仍只发一次，`unknown` 记录保留，不重发。
- **谁能读题。** 席位的提问是问使用者的：非真人身份读会话的原生提问（会话快照的 `nativeInputRequests`、`read session --inputs`、`read native-input`）时，每道题只留编号，题头写“等使用者回答”、题干写“有一个等使用者回答的问题”，没有选项；已有回答的，回答内容也不返回，只留状态和时间；视图带 `withheld`。真人身份照常读、照常答，智能体代答仍拒绝。会话动态只记状态和原因码，不含题干；今天页待办只列给能答的真人；Codex 0.170.0 的线程条目里没有提问工具这一类，原生历史带不出题干。
- **工具什么时候可达。** 桥接只能处理原生已发出的请求。已固定的现代协议默认只在 Plan 模式开放该工具，且只允许 root Agent；Default 模式需要开发中的 `default_mode_request_user_input` 特性。`runtime.nativeUserInput` 默认关闭，只能配在现代协议上；打开后只给本服务拥有的 App Server 子进程加 `-c features.default_mode_request_user_input=true`，不改用户全局文件，也不把业务切到 Plan。Default 下的提问 `isBlocking=false`，必须原样显示，不能包装成执行审批闸。它仍然是一个等答复的 RPC：Turn 停在这一步，直到有人回答、原生清理或连接断开；所以给使用者的“要你决定”列表收所有能答的待答提问，不按 `isBlocking` 过滤。协调服务重启时待答提问记为不可答（`disconnected`），所在的 Turn 随子进程结束，消息记失败、恢复门关上，要有权者 resume；重启前先答掉或等它结束。**只有人能答。** 回答以“使用者说的”交给席位，不带回答人，所以只有 `identityKind` 为 `human` 的身份能看到、能回答；派活的统筹、带决定权的智能体（需求、群助手）都不能代答。**最多等几个小时。** 提问挂着时 Turn 一直在运行，后面的消息排队；这段时间不算会话卡住（`SESSION_ASKING`），不通知统筹，免得它停掉这一回合把问题作废。过了 `runtime.nativeUserInputAnswerHours`（默认 6 小时）还没人答，协调服务替这个问题回一句“使用者 N 小时内没有回答，请按你的判断继续，并在交付或回复里写明”，记为 `answer_timeout`，回合接着走，发布、重启也不再被它挡住。使用者自己开的会话回的是“他还没回，先停在这里，等他回话再做。”，记为 `answer_timeout_stopped`；之后再答，拒绝里说它停着在等，请直接给这个会话发消息。发布、重启前仍先看“要你决定”里有没有席位的提问。**按职责允许。** 所有 Session 共用这一个 App Server 子进程，开关一开每个会话都拿到提问工具；所以只有 `runtime.nativeUserInputRoles`（按项目和职责 ID 列出，默认空）里的职责能真的停下来问。别的职责一问，协调服务当场回一句“这个席位不能停下来问使用者，没有人会回答，请按你的判断继续”，记为 `role_not_allowed`，问题不进“要你决定”。**没人答时怎么放开。** 这两种替答和使用者的回答走同一条路：先存成一条答复（`response.by` 记 `answer_timeout`、`answer_timeout_stopped` 或 `role_not_allowed`），存的时候按读到的版本条件更新，只有问题仍在待答才存得进。使用者先存了答案，替答就不存，席位收到的是使用者的答案；替答先存进，之后再答会被拒，拒绝里是一句人能读懂的话（“这个问题等了太久没人答，席位已经按自己的判断接着做了……”），两边同时提交时也一样。存好再发：发送前记“已尝试”，发不出去或结果不明记 `unknown`，不当作已放开，也不再发第二次。只许选预设项的题（`isOther=false`）不能回说明文字，也不替人挑一项，这一题回空列表。0.170.0 实测（假模型、隔离的 Codex 目录）：空列表、空答案表、JSON-RPC 错误都能让回合接着走，模型看到的分别是这一题答案为空、`{"answers":{}}`、`{"answers":{}}`，错误里的文字不会传给模型。协议的答复只有 `answers`，没有取消或拒绝字段，所以选了保留题目、答案为空的写法。可以填“其他”的题照旧回那句说明。0.170.0 里模型发起的提问都由 Codex 自动带上“其他”（`isOther=true`），限选项题是协议允许的情况，实际出现多少没测。接客户的群助手不要列进去。工具可达条件、部署版本、真实原生试验与使用者验收分别核对（[官方说明](https://learn.chatgpt.com/docs/app-server)）。

| 能力 | 原生负责 | evoLoop 负责 | 边界 |
| --- | --- | --- | --- |
| 提问与选项 | 工具可达性、请求寿命、原 RPC 及清理 | 精确来源、身份、回复意图与人类入口 | 文字和选项；现代协议 Default 局部开关，非阻塞，限 root |
| Task 问答 | 在后续 Turn 消费固定输入 | Task／Document 修订、通道及后续 Run | 不回答旧的连接 RPC |
| 历史读取 | Turn／Item 分页与原件 | 已绑定身份、预算、续读和诚实的 partial | 不复制全量原生历史 |
| 状态、工具、计划与用量 | 原生事件事实 | 有界当前投影与精确来源、新鲜度 | 只读快照；不是 Run 终态或业务验收的权威 |

## 状态与恢复规则

### Run 和 Turn 的状态

Run 状态是 `requested`、`dispatching`、`running`、`completed`、`failed`、`interrupted`、`unknown`（`runtime_run`）；原生 Turn 状态是 `inProgress`、`completed`、`failed`、`interrupted`。任务层用 PostgreSQL TaskStore 的状态机，外部同步另有 Sync 状态。`completed` 只表示 Codex Turn 结束，之后仍要核 Item 最终状态、文件和检查结果、交付物和使用反馈。`item/completed` 是 Item 的最终观察，增量 delta 不是最终文本。原生历史列表可能把仍在运行的 Turn 暂时投影成 `interrupted`，只有带结束时间的读回才算终态。

### 什么时候算“已发出”

适配器把每次请求的结局分成三类，协调服务据此决定能不能撤回：

| 适配器错误 | 含义 | 协调服务怎样处理 |
| --- | --- | --- |
| `RuntimeNotSentError` | 写入 stdin 之前就失败（连接未开、已断、消息不能序列化） | 只有这一种可以撤回：Run 回到 `requested`，同一操作稍后再派发 |
| `RuntimeServerError` | App Server 明确回了错误（带错误码和分类） | 按方法和错误码区分。例如 `thread/resume` 的 `-32600 active writer` 保存未发 Turn 的凭证，恢复门保持关闭；其他明确的 resume 拒绝记为派发前被拒 |
| `RuntimeUnknownError` | 已写出但没拿到可用回执：超时、断线、回包缺 `result`、回执不合法 | Run 记 `unknown`，保留原 operationId 与占用，只读对账，不再 `turn/start` |

超时后才到的回包会被丢弃，不会把一个未知的操作变成可以重试的操作。同一 operationId 在同一适配器实例上第二次 `startTurn` 直接被拒（“已经尝试过，先对账原结果”）。断线时所有在途请求都变成 unknown，适配器同时向时间线发 `reset`，要求重新校准。子进程退出后的自动恢复、Thread 被其他宿主占用、`thread/resume` 被拒的退避重试见 [Session 运行时](session-runtime.md)。

### 结果未知时怎样对账

[![派发超时后保留原操作并按层回读，查到 Run 就跟踪原 Run，确认没有就用原操作 ID 重发，查不清就保持 unknown 并交责任者](../assets/arch-unknown-recovery.png)](../assets/arch-unknown-recovery.html)

[打开交互图](../assets/arch-unknown-recovery.html) · [Archify 图源](../assets/arch-unknown-recovery.workflow.json)

1. 按 `operationId` 回读 PostgreSQL 的 Journal、Task 与 outbox。
2. 已有原生 Turn ID 的，按 ID 分页 `thread/turns/list` 定位（最多两页，命中即停）。还没有 Turn ID 的，读最近 20 个 Turn 的 Item，找以 `[evoloop-run-operation:<operationId>]` 开头的用户输入；**恰好一个**才按 `historyMarker` 绑定，零个或多个都不绑定。
3. 把证据落到操作状态：能证实效果已发生就继续跟踪；能证实未发生才考虑重发；没有足够 ID 或证据就保持 `unknown`，不盲目重试。

App Server 的请求 ID 只用于同一连接上的请求／响应匹配；`clientUserMessageId` 没有经验证为跨重试的去重机制。通知没有经验证的全局重放游标，持久历史分页与 PostgreSQL 本体对账才是恢复依据；外部绑定按需另行对账。重启先处理未知派发和待验收成果，再领取新任务。通用的跨系统规则见[领域合同](contracts.md#coordinator派发对账与恢复)。

**已观察到的。** 2026-10-19 在 CLI 0.154.0 的隔离夹具上（未连接真实 Task/Document 主数据）观察到：自管 Thread 创建、两轮执行、重启后分页历史与第三轮续做，独立认知线程核算产物；忽略已收到的完成事件后，以已知 Turn ID 修复了本地状态；收据确认前重连后抑制了重复派发（实测报告）。这支持“按明确 Thread/Turn ID 保存映射并对账、本地检查点可能落后于历史、回读与收据是恢复依据”。网络断线漏事件、没有 Turn ID 的派发回执丢失、在途进程崩溃、跨驱动去重都没有在这个夹具上证明；那次实验的本地 outbox 和夹具也不能当作 PostgreSQL 运行记录或生产持久化的证据。后来接入的 TypeScript 适配器在本机跑过受控 owned Turn，有完成、重启回读与误判终态后追加纠错的记录；进程退出、审批等待、断线和升级后的 schema 仍要按实际版本核验，本机样本不能推成生产保证。

### 受控 Session 恢复与执行配置

**新 Session 一律完全访问。** 固定 `danger-full-access`、`approvalPolicy: never`，并启用正常网络。`thread/start` 与 `thread/resume` 都显式传入当前完整配置并核原生回执；Session 持久档案、Thread 历史可读或 `thread/read` 都不能代替执行权限回执（`thread/read` 没有权限字段）。旧 Session、Run 与 profile 快照保留原值，不因新默认值改写。恢复仍核 actor、项目、Role、scope、cwd、绑定和现行授权；授权校验不授予新 Task 或工程动作的对象权限。

**恢复门。** 每个 owned Session 有一道持久恢复门，Run 和普通消息的启动共用同一 Session 槽位检查。Run 或消息失败、中断或 unknown 时，门保存来源、原因和原 claim；unknown 必须先按原 ID 对账，失败事实不改写成成功。门不因回读自动打开；哪几种门系统自己开，见[失败、恢复门与恢复](session-runtime.md#失败恢复门与恢复)。几条与 Codex 直接相关的规则：

- **预检失败不关门。** Run 从 `requested` 直接 `failed`、没有原生 Turn（`run.preflightRejected`）时，模型从未启动，门原本 `open` 且该 Run 不属于队列 claim，就保持 `open`，排队消息照常继续。派发后的原生拒绝（`dispatchRejected`）、unknown、interrupted、已有原生 Turn 的失败、属于队列 claim 的 Run，以及门已不是 `open` 的情形，仍然关门。预检失败的原因只留在 Run 的结果摘要和 `run.preflightRejected` 事件里，调用方读 Run 终态。
- **重试与有界释放。** 仍有未释放 Task claim 的已知失败 Run，只能由登记的队列控制者显式 `queue.retryFailed`，普通 `runtime.session.recovery.resume` 不能绕过；恢复决定核原门版本、原因 ID、原 claim、当前 Task/Session 和精确授权，保留故障时最早排队的普通消息，后到的消息不能替换它。retry 只许可一个新 Run，新 Run 固定来源 Run 和 inputHash，但开新的 Task 沟通通道和执行封套，所以实际输入 hash 独立计算；retry 完成后才可启动原来 pin 的消息一次，之后等原 claim 的交付、消费者使用、Task 关闭与 accepted release，才重新开放 Session。`queue.extendBudget` 只扩额度、不重置已用次数、不自动派发；有界释放不会自动开放门。完整规则见[驻留队列](contracts.md#驻留队列领取预算重试与返工)。
- **普通消息与业务 Run 用同一份执行配置**，没有消息专用的权限恢复阶段。

**执行配置修订。** `runtime.session.executionProfile.revise` 保留原字段合同，新目标必须是 `danger-full-access`／`never`；可以改配置，不改 Session ID、原 Thread 或旧 Run 快照，也不伪造 Run。它先提交不可变的配置修订，再由独立的持久 activation 记录在原 Thread 上应用并核原生回执。原有的常驻 Session 可以各自正式修订到 full/never；即使模型没变，这次策略变更也保存为新修订。

| 情况 | 适配器怎样激活 | 什么时候算 active |
| --- | --- | --- |
| 改模型、沙箱、审批（不改强度），Thread 未加载（例如 App Server 刚重启） | `thread/resume`（新配置） | 回执确认同一 Thread、模型、cwd、`never` 和完全访问 |
| 改模型、沙箱、审批（不改强度），Thread 已加载 | `thread/settings/update`。已加载的 Thread 收到 `thread/resume` 只回报原有配置、不改任何东西（0.170.0 实测），所以不能靠它换模型 | `thread/read` 读回的模型等于目标；沙箱或审批也变时，再用 `thread/resume` 的回执核权限，不符就是 unknown |
| 同时改思考强度（只在 alpha.6） | 未加载的先按原配置加载，再用 `thread/settings/update` 同时改模型和强度，空回包只表示已入队；最多 10 次 `thread/read` 读回 | 读回的模型、强度精确等于目标且 Thread 空闲；否则 unknown。从没跑过首个 Turn、没有 rollout 的 Thread 拒绝（`EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED`），先在原配置下跑完首个 Turn |
| 沙箱、审批不变，只换模型、改强度，或者两样一起（alpha.6 以外的版本，Claude 也一样） | 不激活，也不发送什么。之后每一次 `turn/start` 都带上新的模型和强度；正在跑的那一轮不变 | 保存就是 active，见下面“下一轮起生效” |
| 发送前就不成立：有一轮在跑、身份或许可不符、这条连接没有 `thread/settings/update` | 不发送 | 记 rejected，原配置继续有效，可以直接保存新目标 |
| 结果停在 unknown（或协调服务在激活途中停了） | 先只读 `thread/read` 对账；没生效、Thread 空着、模型仍是旧的（或重启前已存成新的），就把同一修订再应用一次。改配置可以重复，也不启动 Turn。有一轮在跑时只读不发；重复失败按 15 秒起翻倍、最长 10 分钟再试 | 模型和强度一致且空着才认，明确被拒转 rejected；`thread/read` 没有沙箱和审批字段，旧的非完全访问 Thread 不能凭模型读回认定已升到完全访问 |

**下一轮起生效。** 不看 Thread 有没有跑过回合：第一轮正跑着、一轮都没跑过，都能换，`thread/start` 留下的首次派发凭据照样有效（0.170.0、0.177.4 实测，没说过话的 Thread 第一次 `turn/start` 就带别的模型和强度，收下，发给模型服务的就是新的；0.170.0 第一轮跑着时 `thread/turns/list` 回“not supported yet”，所以不靠它判断）。保存以后、下一轮开始以前，原生 Thread 报的还是旧模型：已加载的收到 `thread/resume` 不会换，没加载的接上才换（0.170.0 实测）。所以这一段里新旧都认，别的模型照旧算不对：配置档案的 `earlierModels` 列出上一轮用的模型和那以后换过的，适配器核对接上、放行、补入时用它。它从数据库里的修订和各轮的开始时间算出来，协调服务或 App Server 重启以后还在；新模型开始过一轮（失败的也算）就空了，从此只认新的。alpha.6 不认旧模型：换过、还没开下一轮就把 App Server 退回 alpha.6，那个 Session 会报模型不符；先开一轮再退。目录、授权范围、权限或执行者有一样不同，仍然不走这条路。

两个模型在 App Server 的模型目录里 `comp_hash` 不同时，它会在换的那一轮先让**旧**模型把前面压成摘要；旧模型这时用不了，那一轮就失败，换不过去（0.170.0 实测，重启 App Server 也一样）。`comp_hash` 相同就原样交给新模型，不压缩。

所以同一份型号目录里，要让人来回换的型号写成同一个 `comp_hash`（一段随便什么文字）。不同的值每换一次都要先等旧模型压一遍，前面读过的细节也丢了。0.170.0 用真的 GPT 和 Kimi 来回换过，前文约 4 到 7 万 token：值不同，每换一次先压 6 到 15 秒；值相同，不压，换完两三秒到十秒就答，读过的文件还逐行答得出，跑命令、写补丁的记录也都接得上。新模型的窗口比旧的小、前面又超过了新模型自动压缩的那条线时，引擎不看这个值，照样先压再换。有一边没写这个值，引擎不当作不同。

“空着”指 `idle`，或 `systemError` 且最新一轮已确认失败结束：失败的一轮会让 Thread 停在 `systemError`，直到下一次 `turn/start`。激活或对账失败时，协调服务日志写一行 `Execution profile activation failed`，带阶段、会话、修订和已去密的原生报错；自动恢复成功写 `activation recovered`。

只有收到精确的 full/never 确认才标 active；回执丢失或不完整为 unknown，不能因 `thread/read` 能读历史就推断权限丢失或修订成功。active 之后仍要有权者显式 `runtime.session.recovery.resume`。每个 Run 保存启动时的配置快照，这是启动策略，不是 provider 对该 Turn 实际用模的遥测；实际回报的模型和强度另记在 Run 的 `actual` 里。

这套执行配置在 alpha.6 上用常驻的 Leader 与 QA Session 在各自原 Thread 上实际完成过工作，并按此验收；迁移到新主机时 Session 不随迁（DEC-041），新主机上的 Session 是重新建立的。CLI 0.154.0 的历史实验只是当时的证据，不代表当前默认。

## 历史与实时轨迹怎样读取

三种读取各有用途，都不启动或恢复模型：

| 读取 | 来源 | 给谁 |
| --- | --- | --- |
| 有界原生观察 | owner 连接上的通知 → `session_native_observation` | Session 快照、CLI、工作台的“当前在做什么” |
| Session 工作区时间线 | 原生持久历史＋owner 连接的公开活动＋PostgreSQL 消息 | CLI `work timeline` 和工作台的会话页 |
| Run 轨迹与终态回读 | 已绑定 Turn 的 `thread/items/list` 与 `thread/turns/list` | `read run --trace`、终态对账 |

### 有界原生观察

适配器只给已登记的 owned Thread 事件附上项目与 Session 身份。runner 接收状态、Turn、工具 Item 完成、计划、diff 与 Token 通知，按原生连接顺序归并当前观察，在既有周期写入 `session_native_observation`：每个 Session 一行，不另起业务队列，也不保存完整通知流。最多显示 10 个工具、20 个计划步骤、8 KiB diff，整个投影不超过 24 KiB；原生 reasoning、delta 和完整工具参数、输出不进投影；投影另存最近 24 个 Turn 的 Token 读数。截断和未知值保留原意。

- **来源与顺序。** 按精确 Turn 关联 Run 或普通消息，绑定回执未到时保持未绑定。旧 Turn 的 Item、计划和 diff 不替换当前 Turn；Item 完成不因晚到的 started 倒退。有原生 `Turn.startedAt` 证据时，拒绝更早的 Turn 抢占当前观察；时间缺失或相同时不推测先后。
- **不是审计。** 投影不是可重放的全量事件。断线、重启或 Session 不可用时保留最后读数并标过期，等新连接的实际事实。
- **Token。** `total` 是 Thread 累计的绝对快照，重复通知直接覆盖，不能累加；`last` 保留原生提供的范围，不能用相邻快照之差冒充。逐 Turn 用量单独记为 `turnUsage`：该 Turn 首个用量通知的 `total − last`（这一轮第一次请求之前的累计）与该 Turn 最新的 `total`，两者之差才是这一轮的输出与推理 token；任一侧缺失或倒退即为未知。`total − last` 只有在同一连接上先观察到该 Turn 的 `turn/started` 时，才能证明是“这一轮第一次请求之前”的累计（同一连接上的通知有序），否则起点记未知、整轮读数标不完整。投影超限时先丢旧 Turn 的 `turnUsage`，再丢当前 Turn 的条目预览。只覆盖协调服务在线时观察到的 Turn，不回填更早的历史。cached input 已含在 input 里，reasoning output 已含在 output 里，不再相加。缺失的指标是未知；配置的模型不当作实际逐 Turn 用模；没有原生费用时不推测货币成本。
- **刷新。** Session 快照与 CLI 读同一份投影和时间；前端 5 秒查询加 runner 周期内合并，不是实时推送或延迟保证。变化游标只触发刷新，进度刷新不写进业务活动历史，不增加 `runtime_record_event`，也不改 Run 或 Task 终态。

### 引擎跑歪了

引擎自己会说两件事，服务听着，记在会话上，给人看。只报，不替人停。代码在 `apps/coordinator/src/runtime/engine-troubles.ts`。

| `kind` | 什么时候有 | 什么时候没 |
| --- | --- | --- |
| `model_unknown` 认不出型号 | 引擎发了 `warning`，开头是 “Model metadata for ”，后面有 “not found”。它不认得这个型号，按默认的设置在跑 | 后来有一轮有人说话、从头到尾没再收到这句。叫停的一轮、只压缩的一轮不算 |
| `compacting_in_circles` 原地打转 | 同一轮里，连着两次压缩，压完第一次请求都还占窗口 75% 以上 | 有一次压完降到 75% 以下，或者这一轮结束 |

- **在哪看。** `session-work` 的目录和快照、席位、自己开的会话，都多一个 `troubles`（`SessionTrouble[]`），没事就没有这一项，两样都有时打转的在前。`words` 是给人看的一整句，照着显示，不自己拼。会话的状态不变。每次有变化，`session.state` 再发一次。`GET /health` 的 `sessionTroubles` 只有两个数，没配引擎的服务没有这一项。配了告警出口的，团队会话另发[告警](../development/runtime-operations.md#工作台之外的告警task-5da8b6d9迁移-110)。
- **通知的先后。** 认不出型号的那句，在 `turn/start` 的回答和 `turn/started` 之前就来，所以从上一轮结束算起。压缩用掉的、压之前的旧数，在压缩的 `item/started` 和 `item/completed` 之间来；`item/completed` 之前还有一个 0。所以从 `item/completed` 往后取第一条不是 0 的 `last.inputTokens`，除以 `modelContextWindow`。没有 `item/completed` 的压缩是没压成，不数。
- **管不到的。** 压缩正常、却一直在重读同样的东西，从这些数里看不出来。
- **只在内存里。** 引擎换了连接、服务重启，都从头记。只管 Codex，Claude 没有这两样通知。
- **别的 `warning`** 不上页面，按原话写进服务的日志（认得出的令牌遮掉），十分钟里重复的只记几次。
- **型号在不在清单里**是另一处：`GET /runtime/models` 的 `inUseNotListed` 是开着的 Codex 会话最近一轮实际用的、清单里又没有的型号。名字要整个对上：清单里有 `codex/x`，不等于引擎认得 `x`。引擎自己藏起来的型号（`model/list` 的 `hidden`）也不在清单里，所以会出现在这里，那不等于引擎不认得；认不认得只看 `troubles`。清单没读到时没有这一项。`authorizedModels` 里有，也不等于引擎认得。

### Session 工作区的历史与实时读取

当前“处理中”只能由现有 owner 在确切 Thread 上观察到的 Turn 启动通知证明；读取历史里的 `running`、时间线里持久化的启动边界或全局连接 ready 都不能代替。`activeTurnId` 随匹配的终态、断连和连接代次重置清除；已知终态不能被迟到的启动通知重新打开。

工作区用一个只读模型连接原生持久历史、现有 owner 连接的公开活动和 PostgreSQL 消息；不新增聊天数据库，也不接管执行。`RuntimePort.readWorkspaceHistory` 返回有稳定键的消息、工具、公开计划和来源范围，`onWorkspaceUpdate` 更新同一 Item。协调层负责项目/Session/Thread 授权、发送者核对、独立分页和有限的实时覆盖；CLI `work timeline` 与工作台读同一服务，前端不解析 provider 原始事件。

**原生历史怎样分页**（`workspace-read.ts`）：

| 路径 | 什么时候用 | 边界 |
| --- | --- | --- |
| 先 `thread/read(includeTurns: false)` | 每次 | Thread ID、`sessionId`、cwd 必须与绑定一致；取 `historyMode`（`paginated`、`legacy` 或未知） |
| 实验 `thread/timeline/list` | 适配器启用了工作区实验（目前只在 alpha.6）、`historyMode` 为 `paginated`、读整个 Thread 而非精确 Turn | 方法不支持（`-32601`）才回退到下一行；没有 Turn 归属的 `realtime` 条目只记限制，不伪造关联 |
| `thread/items/list`（倒序）＋ Turn 元数据 | 标准路径 | 每页 1–50 项。Turn 元数据另经 `thread/turns/list(itemsView: "notLoaded")` 有界读取：普通 Thread 页只读一页 100 个；精确 Turn 最多续读 10 页、每页 100。超出范围保留未知和 limitation，不把较早的 Turn 当作不存在 |
| `thread/turns/list(itemsView: "full")` | 仅 `legacy` 历史且 `thread/items/list` 不支持 | 一次一个完整 Turn，按偏移翻页 |
| 单条 Item | 实验 `thread/items/read`；否则在该 Turn 内扫描至多 10 页 `thread/items/list`；legacy 扫描至多 25 个 Turn | 单条结果不超过 1 MB；超出扫描范围明确标出 |

游标绑定项目、Session、Thread、授权范围、读取方式和所选 Turn/Item，换了范围就拒绝。实验方法要明确启用、实际协商并做对应 store/wire 验证，不能因为本机 schema 含有方法或其他工具已在用实验协议就自动采用。只读入口不调用 resume/start，也不因历史暂时不可见就判断原写入者已停止。

```mermaid
flowchart LR
  H[原生持久 Turn / Item] --> A[薄适配器：公开类型与顺序]
  O[现有 owner 连接] --> A
  A --> R[Session 时间线读取模型]
  P[PG 消息、处理记录与 Run 来源] --> R
  R --> C[共同 API / CLI]
  C --> U[消息、公开进展、工具与回复]
```

**条目与顺序。** 每个 entry 保留 kind、Turn/Item、原生时间与观察时间、完整性和新鲜度。没有 Item ID 的边界和计划也有稳定键；顺序锚点保留原生 ordinal 或 Item 键，以及读取投影/连接代次。代次和服务内更新位置不承诺原生通知可重放。原生顺序优先；原生历史与 PG 消息分别续读、分别耗尽，不能按观察时间把两者整体重排。

**Run 的来路。** Run 起的回合与输入带 `origin.dispatch`，说明队伍怎样接下这个 Run：来路（`leader`、`schedule`、`rework`）、排它的身份、该身份是否队伍控制者、日程及其标题、返工对应的观察与交付；取自 `session_line_entry` 按 Run 编号，没有队伍项记着它的旧数据为 null。Session 快照的 `latestBusinessRun.dispatch` 同源，只在单个 Session 的读取里给，目录批量读取不给。

**时间线怎样认定原生输入的发送者。** 一个原生 Turn 至多关联一个正式 Run 或普通消息处理；这说明业务归属，不能证明其中任意输入的发送者。一条原生输入要同时满足两件事才显示为业务消息：它的客户端编号（`clientId` 精确等于派发 operation ID，或有明确协议 marker/已核 Item 绑定）和文字标记与该 Turn 保存的业务来源一致；并且这一轮里只有这一条这样的输入。满足时用 PG 原消息替换派发封套。

- 唯一性的证明优先取自已读到的历史页：页里完整包含、已结束的 Turn（页内按顺序连续，不是页首尾被翻页截断的那两轮）直接用页里的条目判定；页边缘的 Turn 才单独读，每次读取至多 10 次。
- 标记与处理记录一致、但这次没能证明唯一（这一轮没结束、次数用尽、历史读不到）时，显示为“未核对的原生输入——这条输入的绑定本次未核对，可展开核对”，打开来源会用单独的预算核对这一条；这不等于“未能核实发送者”。
- 只有标记缺失、标记与客户端编号互相矛盾、或同一来源有多条输入（重复）时才提示来源问题。完整已终结的 Turn 有多个匹配时全部保持未关联，PG 原消息仍独立可读，不以当前页或首次看到的 Item 选正本。缺键的老输入保持未关联，不按文本、Task 标题或时间接近猜身份。
- 分页、单条详情和实时覆盖复用同一证明；证明有界，超预算明确未知；Item 枚举完整性与正文预览截断分别表达。Run actor 是发起者，公开 Agent 回复的作者仍是当前 Session。排队、人工转交和未绑定的消息保留真实署名与状态；迟绑定按稳定来源键去重。

**普通消息开头的平台说明写明发送者。** 平台在普通消息（Session 间消息、直接输入的空闲启动）原文前加的说明按实际发送者生成：只有使用者本人（人类凭据）的消息写“在使用者的请求内行动”；Leader、需求 Session、其他受管 Session、系统通知、类别未记录的发送者，都写明“这是某某的请求，不等于使用者授权；超出你职责的权限交给有权者”，并带上发送者 ID 与类别。

- 类别只取自配置里明写的值，不从 Role 模板、Session 绑定或名字推断：服务私有身份文件里该身份项的 `senderClass`（`requirements`、`leader`、`session`；同一身份的各条凭据必须写同一个值，认证后随身份传下去）、人类凭据（`identityKind: human`）、Leader 结果通知配置里的发送身份（系统通知）与接收身份（Leader）。没写 `senderClass` 的智能体身份写“未记录类别的身份”，绝不写成使用者，也不为显示而新建 Role。
- 经 Hub 签名的发送者另走一条：类别只取自 Hub 授权上的 `senderClass`（`user`／`service`），没写就是“经 Hub 的身份”，见 [Hub](hub.md)。
- 这只改说明文字，不新增或放宽任何授权。结果通知有自己的文字；外部 Connector 消息保留 Connector 说明。已通过审查、等待续发的消息按原输入哈希匹配，旧说明下发出的消息按旧文字原样续发。真实原生 Session 读回各类发送者的原文还没有独立验收。

**谁能看到什么。** 普通项目读取返回公开文本和结构化工具摘要。`reasoning` Item 只显示原生记录里可读的内容：有摘要用摘要，否则用可读的原生推理文字，都没有（加密或未返回）时作为“不可显示”条目保留，不从回复推测；推理条目只经项目读取的时间线返回，不进入 Run 结果、Leader 通知或通知包，Run 轨迹也不含推理。命令名称和搜索、读取、列文件动作优先用原生解析字段，路径限制在项目范围；参数、stdout、补丁等原始工具证据另核该 Session 的 `session` 类别与 `sessionIds` 范围，或确切的 worker Run 资格。项目普通成员只能看公开文本和结构化摘要，management-only 身份也不能读完整轨迹。公共长回复可以按 Item 续读，不因此取得原始工具权限。权限拒绝、来源不可用和正文截断分别表达。

**一个长文件正在写。** 引擎平时等补丁全写完才说一声，写长文件就是一两分钟没动静。0.170.0 有个开关 `apply_patch_streaming_events`，开了以后边写边报（`item/fileChange/patchUpdated`，写得快时约半秒一次，慢的模型两三秒一次）。服务起引擎时打开它，把每次报的变成同一步“改了文件”，状态是正在跑，带文件名和已经写了几行（`patch-writing.ts`）。写完以后引擎自己那一步编号相同，直接接上。

- 只有直接用专门的写文件工具写的才有。型号目录（`model_catalog_json`）里这个型号要写 `"apply_patch_tool_type": "freeform"`，并且不能是 `"tool_mode": "code_mode_only"`：GPT-6 是后一种，补丁包在脚本里写，引擎不报（0.170.0 用真 GPT 试过，32 秒没有一条）。没写 `freeform` 的，模型靠命令写文件，也不报。引擎不报，服务就没得说。
- 这一步带 `onlyWritten`：还只是在写，文件一个都没动。现场不拿这段时间算“智能体动过手”，不然这时使用者自己改的文件会被撤销一起退掉。引擎真动手的那一步不带它。
- 没写成的（补丁打不上、断线重来、整轮停了），引擎不再提它。那次回答完了、断了、停了，或者模型接着说话、想事情了，引擎还没动手，服务就把这一步收掉（带 `onlyWritten`，状态是中断），客户端哪也不显示：什么都没做过。

**命令里带着补丁。** 一条命令只有补丁时，Codex 报“改了文件”（`fileChange`）；补丁后面还接着别的（`apply_patch <<…` 换行 `npm test`），它只报这一条命令，改了什么不说。服务自己认（`command-patches.ts`）：

- 补丁用 `<<` 递给 `apply_patch` 的才认，写在引号里当参数的、放在 `if`、管道里的不认。
- 命令结束以后，输出里有这份补丁自己的 `Success. Updated the following files:`，下面列的跟它的文件一样，才算改成。这一步带上 `files` 和 `changeTotals`，种类还是命令，写的还是后面那条命令。同一个文件写了两遍的算一个，行数加在一起。命令后来没成，已经改了的照算。
- 没有那一句的，带 `patch`：只改一个文件的写 `failed`（补丁没打上，什么都没改）；几个文件或几份补丁的写 `incomplete`（没全打上，前面的可能已经改了，`apply_patch` 不说是哪几个）。退出码可能是后面那条的，不拿来判断补丁。
- 不知道的不说：还在跑、没让跑、没有输出、输出被截过或太长、`apply_patch` 的话送到别处去了、文件名要靠 shell 填（`<<` 后面没加引号，名字里有 `$`）。补丁以前换过目录又看不出换到哪、换成没换成的，文件只计数，不写名字。
- 现场拿这一份看在哪个工作目录干活；命令跑着的时候又报了别的文件的，不用它，说不准哪个在后。撤销不用这一份：命令结束才知道补丁打上了，中间使用者写的字会算成智能体的，所以照旧按这一步的起止时间算。
- 删掉的文件，补丁里没有原文，减了几行算 0。

**实时覆盖。** 只消费原 owner 的已核范围事件，不额外 resume 一个观察者。owner 的共享实时缓冲有界，带代次和更新位置，只保留安全概要和来源原件的可用性，不保留原始载荷，也不预先套用某个读者的权限；history 与 live 每次响应都按当前读者统一投影。剥离内联原文不能把可按需读取的 Item 标成无权限，原件仍由精确 Item 路径独立核权。断连、进程重启或溢出要求重新校准持久历史。全局 App Server ready 不能证明某个 Thread 有实时订阅；独立的只读历史连接不宣称 live；external/Desktop 保留人工接入与实际已同步的范围。这个读取模型不改变上文的恢复规则、首次终态观察或未知结果规则。

### 命名、关闭与 Run 轨迹

**Thread 命名。** 受管 Session 的展示名由项目侧版本化的 `session.profile.set` 拥有。协调服务只在 ready 且有精确 owned Thread 绑定时，把最新 profile 名称与原生 `thread/read` 的 `name` 比较；不同才用现代协议的 `thread/name/set` 写到该 Thread（不超过 240 个字符），再读回核对。命名不启动 Turn；外部链接和已关闭的 Session 不参与。每个 profile 修订在一条原生连接上最多尝试一次，拒绝或结果未知留在 runner 的名称同步故障里；新修订或重连先读回再恢复，不靠空回包宣称 Desktop 可见。业务保存成功、原生读回一致、Desktop 实际按名找到同一 Thread 是三个不同的证据。

**关闭。** 正常结束 owned Session 时，有 Session 类别与决定权的身份可署名请求 `runtime.session.close`，无需取得该职责的启动执行 grant；这不授予 Session/Run reserve 权限。

- 关闭请求只接受已绑定且空闲的 `ready` Session；同项目事务改为 `closing`，立即阻止新 Run。
- 实际归档由 runner 核验原 `Session.actorId` 的精确项目、职责、scope、cwd、sandbox grant 和原生绑定，原授权缺失时保持 `closing`，不归档也不假报 `closed`。
- runner 先保存关闭操作 ID 和归档尝试时间，再对已通过版本与 schema 指纹核验的 `thread/archive` 发**一次**请求；空回包不是结束证据。只有受限分页的 `thread/list` 在 `archived: true`、原目录下核到相同的 thread/session 身份，才记 `closed`。原生 `source` 是宿主分类，不是 owned 创建的权威；本系统保存的 `thread/start` 回执与不可变绑定才是归属依据。
- 丢回包、重启、查询不完整或身份不符时，保留 `closing` 和原 ID 只读对账，不自动重发归档。原 Session、Run、事件和 Task 历史不删改；旧的未知只读 Run 放弃仍是独立特例。原生端已没有这条线程时的处理见 [Session 运行时](session-runtime.md)。
- 关闭后原生 trace 的历史读取不开放，需要的实际证据要在关闭前固定。隔离的单 Turn owned 样本已核到归档和同一身份回读；空 Thread 样本在重启后无法回读，保持 `closing`，不视为已关闭。

**Run 轨迹。** 已绑定 Run 的答复和轨迹 Item 以原 Session/Thread 绑定和保存的 `nativeTurnId` 为范围，直接分页调用 `thread/items/list`，不先扫描整个 Thread 的 Turn 目录。Turn 终态元数据另经 `thread/turns/list` 最多两页回读：命中即停，没读完返回独立的 `nextTurnCursor`；只有到达原生目录末尾才说明本次没找到。轨迹即使还没找到 Turn 元数据，仍可返回已绑定 Turn 的 Item 和 `partial` 标记；不得用数据库 Run 状态伪造原生 Turn。显式终态对账在分页未完时返回不写入的 `partial`，续页命中后仍须核原生终态时间、现行授权和 Run 版本。Session 历史只展示最近 20 个 Turn，读满即停，未读完如实标截断。`finalPhaseConfirmed` 只说明读到了 `final_answer` Item，不代替 Turn 终态或 Task 验收。

## 普通消息与业务执行共用原会话

普通消息用独立的持久消息与回执记录，不复用带 Task/basis 关系的业务 Run，也不制造假任务；但消息和业务工作沿同一个 Session、Thread、App Server 适配器与 full/never 执行配置运行，使用正常的工具和网络。没有消息专用的进程、purpose、sandbox、工具集或只读准入门槛，也没有消息之后的业务权限恢复状态机。

- **授权。** 精确的消息 sender/receiver grant 继续约束身份；grant 省略 `maxTurns` 就不限累计轮数，只有明确写成正整数时才是有限额度（DEC-039），历史已用轮数与 Task、队列的尝试上限照常保留。业务对象仍按各自 project/Task/Document 权限校验，OS 执行权限不删除这些边界。
- **事实分开。** 消息保存、原生接受、处理结束、完整回复和收件 actor 的显式 read 是不同的事实。消息不需要创建 Task，独立的工作仍须按正常规则 Task 化。Run 与消息共用 Session 槽位、公平调度、持久恢复门与 unknown 对账；发送、处理和业务结果不得互相冒充。
- **能力标识。** `capabilities.send` 表示可以保存对话，用 `owned-conversation` 标识 owned 会话；`capabilities.ordinaryExecution` 是当前配置的准入观察，条件通过仍为 `unverified`，不保证下一次回复。
- **启动一轮消息。** 先持久记录原操作；准入时 `thread/read` 核同一 Thread、模型与 profile 一致、状态为 idle 或 notLoaded（或带已确认失败终态 Turn 的 `systemError`），算出准入指纹，5 秒内有效；然后以同一 full/never 配置正常 `thread/resume` 原 Thread，核精确权限回执，指纹不变才 `turn/start`。这也覆盖服务重启后的 `notLoaded` Thread，不增加消息专用进程。同一 Thread 同时只有一个消息启动在途；同一操作不会第二次启动。
- **历史暂不可见时的宽限。** 已绑定的普通消息 Turn 暂时没出现在 `thread/turns/list` 时，协调服务可读当前连接的原生观察。只有 Thread 与 Turn 精确一致、连接 live、当前 `thread/read` 不是 `systemError`／`notLoaded` 时才有资格暂缓：`inProgress` 还须 Thread 为 `active`，不按静默时长推定失败；`completed`／`failed`／`interrupted` 只得到 30 秒的历史可见宽限，以该 Turn 首次终态通知的固定时间锚定，之后的 Thread 状态、Item、用量或重复终态事件都不能延长。暂缓只等同一 Turn 的历史或终态，不开放门、不启动下一条消息，也不代替最终 Item 回读。观测缺失、过期、Thread/Turn 不符、状态 `unknown` 或 Thread `idle`／`systemError` 时按原停止规则处理；固定等待或重发都不能代替这项身份证据。
- **刚送出去的先等两分钟。** 上一条不够格暂缓、但这一轮开始还不到两分钟的，协调服务也只等下一次再读，不记 `unknown`，不关门。两分钟从库里存的开始时间算，服务重启不会重新计时。过了两分钟还读不到，照原停止规则处理。这段时间里消息仍是处理中，会话仍占着，不发下一条，也不重发。这跟上一条不冲突：等过了两分钟不当作任何证据，只是把“读不到”这个结论晚两分钟再下。
- **旧数据。** 迁移 035 及更早存下的 Session、Run 与 profile 快照保持历史原值，不依赖冷切迁移或启动时重写；迁移 036 退役旧的 cold 启动围栏，保留 035 的控制行和原 epoch 不变。不能把旧 readonly/workspace profile 重新解释成新权限。GUI 阅读桥仍可按单个 Run 使用精确只读 reader、路由与证据范围；这只是业务对象读取范围，不是 OS sandbox，也不改变 Document iframe sandbox。
- **连接器接收 Thread。** 消息 Connector 的接收 Session 在 alpha.6 上以只读、无网络的受限配置创建，不加宿主配置和动态工具；因为还不能核实原生内置 shell 已被关掉，这类 Thread 的 Turn 启动目前一律拒绝。见[消息 Connector](message-connectors.md)。

外部 Desktop HostLink 仍只有已核能力的人工转交，不自动唤醒或接管聊天。新消息的隔离检查、协议检查、合入、部署和真实模型/页面使用是不同结果；新消息的实际运行要单独、有界地验收，不沿用此前最小协作闭环的额度。

## 任务、职责与定时触发

- **Session 绑定。** `role.bindSession` 只能绑定同项目、同 Role、已有原生 Thread 的 ready owned Session，不接受任意 Desktop chat ID 或原生 session ID。绑定不会替自动循环选用该 Session。实际步骤见[Agent CLI 的首次业务任务路径](../development/agent-cli.md#建立常驻业务职责与首个受管任务)。
- **任务化。** 明确授权的工作创建 todo Task；开始时固定主正文和必要材料，再进入 `in_progress`，验收默认留在原任务里。任务的交付状态、派发操作状态和实际使用效果分别记录。
- **定时器属于 evoLoop。** 日程定义、触发实例、去重与恢复水位存在 PostgreSQL，归属以 [ScheduleStore 合同](contracts.md#schedulestore-与触发实例)为准；每次需要执行的到期工作形成独立 Task。触发先回读 PostgreSQL 当前状态和已登记的在途 Turn，再决定是否派发；定时通知或 `turn/start` 回执不证明工作被采用。协调服务由事件加对账触发完成回收与下一步，不等 worker 自己想起来发消息。App Server 没有可供此设计依赖的通用 cron 方法；宿主产品自身的“计划任务”需要独立接入与验证，不隐式代替这个调度器。无人值守的任务碰到审批或权限不足时进入待人处理。

## 受管自动循环的 worker

受管自动循环（Loop）用独立的 `orchestration_loop`、`_inbox`、`_dispatch`、`_submission` 等记录（迁移 016、021），Task 仍只有四态。Loop 的命令、状态、预算和缺口恢复见[受管循环](contracts.md#受管循环缺口恢复与预算)，配置与操作见[本机运行](../development/local-run.md#受管自动循环候选)和 [Agent CLI](../development/agent-cli.md#受管执行与自动接续)。这里只写它怎样用 Codex 承载：

- **每次派发一个新 Session。** 自动派发按 Dispatch 新建受管 Session（Session 与 Run 的 ID 由 Dispatch ID 推导），不复用已绑定的常驻 Session；正常关闭支持显式意图、原生归档与身份回读，常驻 Session 不随临时 Session 一起关闭。
- **来源与接续。** Loop 明确项目 Goal/Stage、起始来源、认知与可用业务职责、运行与并发预算；独立入站从自己的订阅去重读取，不自动开始历史 todo。认知评审与下一动作使用同一来源下不同 purpose 的入站，业务子派发显式引用父认知派发；正式 `dispatch.request` 是业务执行承诺。父认知 Run 进入 completed、failed 或 interrupted，且原封存效果没有未知项，才可在现有授权、Task 版本、Goal/Stage、预算和 Loop 活动状态下启动子工作；父认知不需要额外交报告或 Delivery。未知的 Run 或封存沿原 ID 对账；暂停或停止的 Loop 不启动新工作；已请求的子派发没有显式的取消动作。业务终态结果通过一次来源事件进入下一轮认知，排除认知自己的完成事件，避免自唤醒。
- **独立消费者的使用观察也是来源。** 订阅校验真实 applied operation、签名 actor、Observation 和 Delivery；按 Delivery 固定的 Task 修订里的 Stage/Goal 路由，排除生产者自报和本 Loop 的认知自反馈，后移 Task 不转移旧交付的归属。独立观察证明使用及效果，不是所有下一步的批准条件；技术故障和系统缺口仍可支持有据修复或补证。
- **缺少署名意图。** 已确认终态、却没有 worker 署名提交或决定的 Run 记为 `dispatch.gap`，作为同一 Loop 下一轮认知的恢复来源。已确认终态释放并发占用，原生 unknown 继续占用并按原意图核对。
- **首次启动的材料。** 首次自动启动显式封存 Task 选定的关联过程文档的已采纳修订；未发布、已归档或超过额外来源上限时阻断，已有 basis 则保留固定选择与适用决定。后续认知读取过程报告时，必须由正式 Delivery 的项目内固定 Document 路由、修订与真实原文哈希精确匹配，不能因此取得全项目文档访问权。
- **worker 身份。** 执行者得到绑定 Loop/Task/Run/Session 的独立短期身份（默认有效 1 小时，`orchestration.credentialTtlMs`），通过共同 API/CLI 读取固定材料、提交授权内修改。密钥留在外部私有注册目录，原生输入只给 wrapper 路径与业务 skill。每次 HTTP 请求核对项目、职责、固定输入及对象关系；本机目录权限不能宣称能隔离同一 Unix 用户的恶意进程。网络能力来自原 Session 行为者的明确 profile，不借同职责其他身份的许可；CLI 回执留在获准写入的私有工作目录，令牌不进入回执或 prompt。
- **文档读取。** worker 的文档路由只接受显式修订及原件读取，拒绝无版本的详情和修订列表。曾经创作、关联或交付某个版本，不授权读取别人后来修订的正文；这也避免了先查当前指针、再取正文期间的版本竞态。普通负责人身份仍按正常文档权限读取。
- **提交与封存。** 运行期间不能调用终态 Delivery 登记，所以执行者在 Run 活跃时提交不可变的交付意图，固定实际 Run 修订/hash、产物、检查、原 actor 和稳定 operationId。终态回收者验证受托身份，在同一业务 core 下以原 actor/同意图封存，并核实际 journal 与 Delivery；封存身份单独记录，模型的 final 不代写。无动作、等待、失败、停止也是有署名的决定。暂停阻止新准入，既有 Run 可以收尾；原生启动未知只回查，纯 PostgreSQL 的封存命令按原 ID 幂等恢复，不能借此重发原生 Turn。缺少意图、撤权与未知结果保留可追责的缺口。

## 业务 worker 的受限工作台阅读

工作台主要供人阅读和判断；Agent 的常规业务入口仍是 skill＋CLI。只有明确的 GUI 体验任务需要受管 worker 亲自观察界面时，才按独立授权启用本机只读浏览器桥（运行配置 `runtime.browserRead`，只对 Codex）。它用 App Server 的实验动态工具，不接管负责人的浏览器，也不把负责人代查算作 worker 已使用。启用时适配器以实验协议握手并核实验 schema 指纹；没配置时沿标准协议，不加载浏览器依赖。连接器接收范围的 Thread 不声明动态工具。

**scope。** 受信任的外部 scope 固定项目、原业务 Task、已批准的主正文修订、唯一的 Session/Run/Run operation、职责、原 sandbox、只读 reader、入口、有限路由和截止时间。

- 受管 Dispatch 的 Session/Run ID 可由明确预分配的 Dispatch ID 推导；这只是资源预留，不替认知决定派发，也不授权“第一个符合条件的 Run”。
- Task 开始会正常推进状态修订，所以每次调用既核已批准的主正文修订，也要求当前 Task 修订精确等于该 Run 固定的 TaskRevision、basis 相同；只比较正文未变不足以放行。原生 Thread/Turn、Run 状态、中断请求和现行执行授权也逐次核验。
- scope 必须在目标 Thread 创建前就绪：工具声明随 `thread/start` 一次给出，创建后补文件不会给已有 Thread 增加工具。运行页依赖的 Loop、派发任务、判断及工作状态 GET 也按实际记录逐项核定；预选的 child ID 不能推出尚未产生的 Inbox 或 worker 判断 ID。需要等首认知产物时，可沿已有的暂停与结算流程，在实际 child 已请求且尚未创建线程时完成准备，再恢复承接（暂停前后的边界见[本机准备顺序](../development/local-run.md#受管-worker-只读浏览器候选)）。这不增加通用的 Loop 跟随权限，也不允许在 GUI 在途时静默替换 scope。

**只读的落实。** GUI 只读由独立浏览器上下文与网络、动作白名单落实；Session 本身维持 full/never/正常网络，宿主另用仅本项目 read 的 reader、精确路由和 Run scope 限定业务对象读取，令牌不交给模型。reader 被拒时报告实际失败，不能借负责人令牌补查。浏览器没有持久用户资料，只接受本机明确 origin 的获准 GET，拒绝跨站、重定向、写方法、WebSocket、service worker 和下载。OS full access 不取消业务对象授权，也不宣称能隔离同用户的恶意进程。

**列表页的派生许可。** 工作列表随新任务产生而变化，不能靠预先猜任务 ID 支撑完整页面。

- 目标与阶段页从工作索引 `work-management/index?view=tasks&limit=50&includeClosed=true` 读取各任务的阶段、进展和下一责任，不读任务详情；白名单列明这个首页后，宿主只放行同一查询、恰好带一个游标的后续页，读不全时页面标“只读了一部分”。
- `followTaskList`（默认关闭）：只从白名单内本项目的 `tasks?limit=50` 开始，宿主完整验证成功响应中的项目、任务 ID 和分页游标后，派生精确的下一页、已见任务的根详情，以及该页按响应顺序组成的精确工作状态 GET。根详情含完整 TaskDetail，不只是 ID 或状态。
- `followDocumentList`（默认关闭）：只从明确批准的 `documents?limit=50` 追随实际游标读取文档列表页，不派生 Document 详情、修订或原件权限。
- 每个浏览器上下文对两种列表分别累计最多 10 页、500 个不同对象，刷新不清零；到上限时保留页面未完整读取的失败，不能声称已读全项目。分页不是冻结快照，途中新增对象时只能证明实际返回的页已读。派生许可与原 scope、reader、Run 一同失效，不增加模型可导航的路由，也不开放任务修订、trace、Document 原件或其他项目。目标及其他页面依赖仍逐项列入精确白名单。

**工具返回什么。** 动态工具只返回实际观察到的页面内容、已观察且获准的导航与受限截图。隐藏缓存页、未展开的正文和截断部分不算已阅读；长材料按工具返回的分页与 partial 状态继续，GUI 阅读本身不代替固定原件和哈希核验。scope 过期、移除或现行授权不符时拒绝后续调用并关闭上下文；超时中止工具并拒绝晚到的结果。工具声明只随本进程的 `thread/start` 给出；不能以新 Session/Run 静默重试或称为透明恢复，重新授权与业务预算按正常流程处理。

**重启后续接。** 续接已有 Thread 时，适配器先清空该 Thread 在宿主一侧的工具允许列表；续接被确认后，只按**当前**可信业务范围重新取工具声明并重建列表。取当前声明的提供方失败，或 `thread/resume` 失败、回执与登记不符，列表保持为空。原生一侧的 rollout 是否仍暴露旧声明没有验证；宿主一侧对不在当前列表里的工具调用一律拒绝（`item/tool/call` 返回失败）。

**截图证据。** 截图另存为宿主私有的不可变 PNG 与来源回执，固定原生调用、Run、获准路由和文件哈希，供消费者核图；它不代替 worker 的业务交付。实现检查、隔离 Chromium 检查、真实原生工具调用、worker 交付和独立消费者使用分别记录，前两者不能证明原 GUI Task 已经通过。本机配置与撤销方法见[受限浏览器阅读](../development/local-run.md#受管-worker-只读浏览器候选)。
