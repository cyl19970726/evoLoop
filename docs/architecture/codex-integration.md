# Codex App Server 接入边界与最小切片

> 状态：**本机受限接入已运行，生产与 Desktop 自动桥接未验**。本页把[SessionRuntime 领域合同](contracts.md)映射到 Codex App Server；2026-10-20 的协议调查与隔离实测保留为当时证据，见[调查报告](../research/codex-app-server-20261019.md)和[隔离闭环实测](../research/codex-app-server-proof-20261019.md)。当前 owned Turn、重启回读和终态纠错的范围见[本机运行](../development/local-run.md)，目标与责任仍以[产品定义](../product/definition.md)和[架构总览](overview.md)为准。Codex 与 Claude 共同的 Session 生命周期、即时输入、托管压缩和两者的能力对照见[Session 运行时](session-runtime.md)；本页只放 Codex 专有的协议、版本与宿主细节。

## 位置与权威

Codex App Server 是对话执行边界，不是 evoLoop 任务数据库、知识 Wiki 或调度器。第一切片由 evoLoop 启动并管理一个本地 stdio 子进程，按 `initialize`／`initialized` 握手，与其自己创建的 Thread 通信。每个 Thread 包含多个 Turn；Item 和事件说明过程与运行结果。适配器保存外部 ID 与本地对账检查点，不能用 Codex 的“Turn 已完成”替代 PostgreSQL 任务验收。文档说明的 `thread.sessionId` 是 Codex 会话树根；项目的 `RoleId` 和承载 `SessionId` 另立稳定 ID。持续业务责任由 Role 的正式修订承担，owned RuntimeSession 是它的一次受管承载，Run 是该承载上的一次任务执行；Desktop 聊天不因新建或命名而成为上述任一对象。

人类日常讨论可以继续在 Codex Desktop 中的分工／认知聊天发生。Agent 现可使用项目内 `evoloop-workflow` 业务技能与 CLI 读取固定依据、提交授权内的常规修改；MCP 是按需增加的同类工具入口。CLI 或将来的 MCP 变更操作先进入统一协调服务，由 core 核对身份、授权、状态和基线，再调用 TaskStore／KnowledgeRepository；工具不得自行实例化适配器直写。飞书原生人工编辑是 connector 的设计入口，真实租户接入已延后；受支持字段将经回读、身份／基线／状态校验后成为 core command，出站由 outbox 投影并回读确认。自动承接任务的 worker 使用 evoLoop 管理的 App Server Thread。两种宿主以任务 ID、知识修订和交接说明显式衔接；同一 Role 可在不同宿主有先后承载实例，却不能靠映射复制桌面聊天历史或推断其运行状态。这样无需先造第二个聊天前端，也不会让 Desktop 成为第二个任务或知识权威。桌面聊天的自动唤醒、sidebar 注册、状态监听与统一控制留给独立的宿主适配验证。

自动认知回看和分工检查沿已登记、可派发的自管 App Server 承载实例运行；桌面宿主桥接作为另一路能力单独登记和验证，不能默认提供给独立 coordinator。Role 的 system/business 分类及七个初始模板只帮助辨认责任，模板不创建实例。BusinessDomain 的稳定 ID 可映射已试行或活跃的正式 Role；Task 的可选领域固定在其修订中，与实施/调研/验证类型独立。Role 的 HostLink 分开登记 owned Session 与 external Codex Desktop 引用：前者须有同项目真实 ready/bound Thread，后者只可核 open/read/manual-claim 及证据、观察者和时间。只读领域路由显示状态，不会自动启动模型；只有 Desktop 实例而无可用自动入口时，任务保留“待承接”及人工领取入口。为同一 Role 增设自动工作实例时，工作说明区分“后台证据准备/已授权回看”和“人类日常讨论/目标取舍”，每个任务有一个当前责任实例；重大结论更新仍走同一知识维护与任务接受入口。日常讨论产生的新决定有明确修订，受影响的自动任务重新核对，不能两端各自覆盖当前方向。

本机受限常驻队列在一个已采纳顺序内复用同一 owned Session/Thread，逐项预留 Run；当前执行 grant、Role 绑定、Task 固定输入、Session 空闲及预算每次重核。领取保留 Task/Session 占用到独立验收或 Lead 明确有界释放，Run 结束不能自动放行下项；结果未知保留原 Run/操作 ID 等待回读。执行者与派出者的 Task 通道固定 question/answer 等消息及收件、阅读、实际采用回执；新答复只在原 Turn 已知终态后通过新 Run 的固定输入接续，不依赖 `turn/steer`。受限工程动作的请求、批准和实际有权者执行分别留证，CLI actor、队列控制者和原生执行者不互借身份。同 Session 的真实顺序、问答与交付实跑范围统一见[当前基线](../roadmap.md#当前基线)。Desktop external 仍只核 open/read/manual-claim，不支持自动唤醒或由 HostLink 代替 owned Session；工作台打开请求的环境限制见[工作台](../product/workbench.md#对象关系与能力职责)。隔离故障回归和真实原生 Turn 分别留证。

已实现的普通受管 Run 以固定 TaskRevision、Basis、收件 actor 和 input hash 形成首包；新协议用带 hash 的 handoff 先核身份与完整验收，再按材料目录读取长正文和所需原件。Session 准备报告当时的 Role 修订与项目 skill 来源；派发 Run 时重新读取当前引用并固定到该 Run 首包，准备本身不派 Task。执行者在有效 Run 内用自己的业务 CLI 身份提交 `ordinary.submit`，保存不可变产物和技术结果意图；终态封存器核原 Run、提交者及原意图后生成对应 Delivery，并记录封存者。Lead 回读 Run、submission、Delivery，声明消费者实际使用并签观察，有权者验收后关闭 Task；队列的 accepted release 才允许受依赖的后项领取。未提交、封存阻断、旧 direct Run 缺固定收件事实或原生结果未知都保留独立缺口和恢复入口。具体命令及例外见[Agent CLI](../development/agent-cli.md#普通-run-本人提交与终态封存)，Task 的验收合同见[任务与过程文档](../product/tasks-and-documents.md#验收留在原任务里)。这条链在本机有限任务中实际使用，不能由代码路径推定所有旧 Run、Desktop 聊天或真人体验均已覆盖。

下面的时序图专门回答：**已接受的 Task 如何进入一个 owned Thread、如何取得固定原件，以及 Run、本人提交、Delivery 和独立使用何时分别成立。** 它是[产品场景 2](../product/functional-scenarios.md#场景-2业务-session-怎样接任务提交结果并带回问题)的运行时下钻，非所有外部宿主的共同保证。飞书仅是拟议 connector，不作为本图的默认起点；其同步方向见[项目数据](project-data.md#5-飞书-connector-的职责)。

```mermaid
sequenceDiagram
  actor L as Lead／责任者
  participant P as evoLoop Task／协调器
  participant A as Codex App Server
  participant B as owned 业务 Session
  actor U as 声明消费者
  opt 首次准备或复用
    L->>P: session prepare：登记或复用 Session／Role
    P->>A: thread/start 或原 Thread resume
    A-->>P: Thread 身份、配置与实际状态
  end
  L->>P: 接受 Task；明确本次责任与顺序
  P->>P: 核 Task／Basis、授权、占用、预算
  P->>A: turn/start：本次 Run 的有界 Markdown 入口
  A-->>P: Turn ID 与过程事件
  P-->>B: 固定 Run／Task／材料目录
  B->>P: 用项目 CLI 核身份并按修订／hash 读取原件
  opt 需要 Lead 答复
    B->>P: 原 Task 通道记录问题
    L->>P: 答复或按权限修订任务
    P-->>B: 后续 Run 固定答复并继续
  end
  B->>P: ordinary.submit：本人签产物与检查意图
  A-->>P: 原生终态；未知时按原 ID 回读
  P->>P: 核终态与意图后封存唯一 Delivery
  P-->>U: 固定交付可读取
  U->>P: 实际使用并记录当前交付的 Observation
  L->>P: 核验收、关闭原 Task 或安排返工
  P->>P: 满足条件才检查下一项队列
```

`session prepare` 不分配 Task，Role 绑定不自动授予运行权限；Markdown 首包提供固定入口和目录，正文与资源由执行者按需读取。`ordinary.submit` 属普通受管业务身份，旧静态 Run 和 brokered worker 各按自己的合同交付。Turn 终态、Delivery、消费者 Observation、Task 关闭和下一 Run 是不同事件；失败或未知不能悄悄放行下一项。原生消息能在同一 Thread 排队，但 Task 问题的保存不证明 Lead 已获主动通知。当前本机有界实跑见[阶段路线](../roadmap.md#当前基线)；Desktop external 仍按人工领取和能力核实，不沿本图画成自动唤醒。故障恢复细则见[下文](#状态与恢复规则)，通用跨系统 `unknown` 见[总览恢复图](overview.md#派发结果未知先对账再决定)。

## 受管 worker 自动接续候选

第一条自动接续的代码使用独立的 Loop/Inbox/Dispatch/Submission 记录，Task 仍只有四态。Loop 明确项目 Goal/Stage、起始来源、认知与可用业务职责、运行与并发预算；独立入站从自己的订阅去重读取，不领取飞书投影的回执，也不自动开始历史 todo。认知评审与下一动作使用同一来源下不同 purpose 的入站，业务子派发显式引用父认知派发；正式 `dispatch.request` 是业务执行承诺。父认知 Run 确认进入 completed、failed 或 interrupted 后，且原封存效果没有未知项，才可在现有授权、Task 版本、Goal/Stage、预算和 Loop 活动状态下启动子工作；父认知无需额外交报告或 Delivery。未知 Run/封存沿原 ID 对账，暂停或停止的 Loop 不启动新工作；已请求子派发若需撤销，仍缺显式取消动作。业务终态结果通过一次来源事件进入下一认知，排除认知自己的完成事件，避免自唤醒。

独立消费者的使用观察也是来源。订阅校验真实 applied operation、签名 actor、Observation 和 Delivery；依 Delivery 固定 Task 修订的 Stage/Goal 路由，排除生产者自报和本 Loop 的认知自反馈，后移 Task 不转移旧交付归属。独立观察证明使用及效果，不是所有下一步的批准条件；技术故障和系统缺口仍可支持有据修复或补证。缺署名意图目前只形成持久缺口，尚不自动建立恢复任务；已确认终态释放并发占用，原生 unknown 继续占用并按原意图核对。

首次自动启动显式封存 Task 选定关联过程文档的已采纳修订；未发布、已归档或超过额外来源上限时阻断，已有 basis 则保留固定选择与适用决定。后续认知读取过程报告时，必须由正式 Delivery 的项目内固定 Document 路由、修订与真实原文哈希精确匹配，不能因此取得全项目文档访问权。

执行者得到绑定 Loop/Task/Run/Session 的独立短期身份，通过共同 API/CLI 读取固定材料、提交授权内修改。密钥留在外部私有注册目录，原生输入只给 wrapper 路径与业务 skill。每次 HTTP 请求核对项目、职责、固定输入及对象关系；本机目录权限不能宣称为同 Unix 用户恶意进程的隔离。网络能力来自原 Session 行为者的明确 profile，不借同职责其他身份的许可；CLI 回执留在获准写入的私有工作目录，令牌不进入回执或 prompt。

worker 文档路由仅接受显式修订及原件读取，拒绝无版本详情和修订列表。曾经创作、关联或交付某个版本，不授权读取别人后来修订的正文；这种限制也避免了先查当前指针、再取正文期间的版本竞态。普通负责人身份仍沿正常文档权限读取。

运行期间不能调用终态 Delivery 登记，因此执行者在 Run 活跃时提交不可变交付意图，固定实际 Run 修订/hash、产物、检查、原 actor 和稳定 operationId。终态回收者验证受托身份，在同一业务 core 下以原 actor/同意图封存，并核实际 journal 与 Delivery；封存身份单独记录，模型 final 不代写。无动作、等待、失败、停止也是有署名决定。暂停阻止新准入，既有 Run 可收尾；原生启动未知只回查，纯 PostgreSQL 封存命令按原 ID 幂等恢复，不能借此重发原生 Turn。缺少意图、撤权与未知结果保留可追责缺口。

这是受管自动接续的本机候选边界；真实运行和负责人验收以对应版本证据为准。当前仍逐派发新建受管 Session，正常关闭已支持显式意图、原生归档与身份回读；本次第三条已实际收束十三个临时 Session，常驻 Session 不随之关闭，具体结果与限制见[路线记录](../references/roadmap-history.md#2026-10-25-原路返工使用与前端回读缺口)。池化复用尚未实现；持续业务巡检、跨职责研究的一般化、试行成本/效果的长期回看与 Desktop 自动桥接仍待验证。配置与操作见[本机运行](../development/local-run.md#受管自动循环候选)和[Agent CLI](../development/agent-cli.md#受管执行与自动接续)。

## 业务 worker 的受限工作台阅读

工作台主要供人阅读和判断；Agent 的常规业务入口仍是 skill＋CLI。只有明确的 GUI 体验任务需要受管 worker 亲自观察界面时，才按独立授权启用本机只读浏览器桥。它使用固定版本 App Server 的实验动态工具，不接管负责人的浏览器，也不把负责人代查算作 worker 已使用。启用时额外核对实验协议 schema 与握手；未配置时沿原稳定协议，不加载浏览器依赖。

受信任的外部 scope 固定项目、原业务 Task、已批准的主正文修订、唯一 Session/Run/Run operation、职责、原 sandbox、只读 reader、入口和有限路由及截止时间。受管 Dispatch 的 Session/Run ID 可由明确预分配的 Dispatch ID 推导；这只是资源预留，不替认知决定派发，也不授权“第一个符合条件的 Run”。Task 开始会正常推进状态修订，因此每次调用既核已批准的主正文修订，也要求当前 Task 修订精确等于该 Run 固定的 TaskRevision、basis 相同；只比较正文未变不足以放行。native Thread/Turn、Run 状态、中断请求和现行执行授权也须逐次核验。

scope 须在目标 Thread 创建前就绪，创建后补文件不会为既有 Thread 增加工具。运行页依赖的 Loop、派发任务、判断及工作状态 GET 也须按实际记录逐项核定；预选 child ID 不能推出尚未产生的 Inbox 或 worker 判断 ID。需要等待首认知产物时，可沿已有暂停与结算流程，在实际 child 已请求且尚未创建线程时完成准备，再恢复承接；暂停前后的明确边界见[本机准备顺序](../development/local-run.md#受管-worker-只读浏览器候选)。这不增加通用 Loop 跟随权限，也不允许在 GUI 在途时静默替换 scope。

GUI 只读限制由独立浏览器上下文与网络/动作白名单落实；Session 本身维持 full/never/正常网络，宿主另用仅本项目 read 的 reader、精确路由和 Run scope 限定业务对象读取，令牌不交给模型。若 reader 被拒，应报告实际失败，不能借负责人令牌补查。浏览器没有持久用户资料，只接受本机明确 origin 的获准 GET，拒绝跨站、重定向、写方法、WebSocket、service worker 和下载。OS full access 不取消业务对象授权，也不宣称隔离恶意同用户进程。

工作列表会随新任务产生而变化，不能靠预先猜任务 ID 支撑完整页面。目标与阶段页从工作索引 `work-management/index?view=tasks&limit=50&includeClosed=true` 读取各任务的阶段、进展和下一责任，不读任务详情；白名单列明这个首页后，宿主只放行同一查询、恰好带一个游标的后续页，读不全时页面标“只读了一部分”。scope 可显式开启默认关闭的 `followTaskList`：仅从白名单内本项目的 `tasks?limit=50` 开始，宿主完整验证成功响应中的项目、任务 ID 和分页游标后，派生精确下一页、已见任务的根详情，以及该页按响应顺序组成的精确工作状态 GET。根详情含现有完整 TaskDetail，并非只有 ID 或状态。独立的 `followDocumentList` 同样默认关闭，只从明确批准的 `documents?limit=50` 追随实际游标读取文档列表页，不派生 Document 详情、修订或原件权限。

每个浏览器上下文对上述两种列表分别累计最多 10 页、500 个不同对象，刷新不清零；到上限须保留页面未完整读取的失败，不能声称已读全项目。分页不是冻结快照，途中新增对象时，只能证明实际返回页已读。派生许可与原 scope、reader、Run 一同失效，不增加模型可导航的路由，也不开放任务修订、trace、Document 原件或其他项目。目标及其他页面依赖仍逐项列入精确白名单。

动态工具只返回其实际观察到的页面内容、已观察且获准的导航与受限截图。隐藏缓存页、未展开正文和截断部分不能算已阅读；长材料须按工具返回的分页与 partial 状态继续，GUI 阅读本身不替代固定原件和哈希核验。scope 过期、移除或现行授权不符时拒绝后续调用并关闭上下文；超时中止工具并拒绝晚结果。当前实验只对本进程新建且登记了工具的 Thread 生效，重启后恢复 binding 不会恢复动态工具声明，应保持拒绝，不能以新 Session/Run 静默重试或称为透明恢复。重新授权与业务预算另按正常流程处理。

截图另存宿主私有的不可变 PNG 与来源回执，固定原生调用、Run、获准路由和文件哈希，供消费者核图；它不替代 worker 的业务交付。实现检查、隔离 Chromium 检查、真实 native 工具调用、worker 交付和独立消费者使用分别记录。前两者不能证明原 GUI Task 已经通过；本机配置与撤销方法见[受限浏览器阅读](../development/local-run.md#受管-worker-只读浏览器候选)。

## 任务、职责与定时触发

一条 PostgreSQL Task 可经历多个 Codex Turn、换 Thread 接续，甚至由多个业务 session 分工；一条 Thread 也可处理多个相关 Turn。关系通过 `taskId`、`roleId`、项目 `sessionId`、原生 `threadId`／`turnId`、操作 ID 和有效时间段串联，不能把任一外部 ID 当另一层的主键。新持续 Role 需要缺口证据、试行与回看；`thread/start` 和 `thread/fork` 只创建运行实例／历史分支。当前静态路径先将 Session 持久预留为 `reserved`，runner 从自己的 `thread/start` 回执保存原生 Thread、Session 与实际目录后才标为 `ready`；`role.bindSession` 仅能绑定同项目、同 Role、已有原生 Thread 的 ready owned Session，不接受任意 Desktop chat ID 或原生 session ID。绑定不会替自动 Loop 选用该 Session：当前自动派发按 Dispatch 创建新的受管 Session；普通 `runtime.run.reserve` 可在同一 ready Session 上另开 Turn，但仍须核在途／未知、Task 责任和固定输入与当前授权。评价尝试另有每次新建 Session 的要求。实际步骤见[Agent CLI 的首次业务任务路径](../development/agent-cli.md#建立常驻业务职责与首个受管任务)。

需求与 dogfood 缺陷先说明复现、预期、实际结果、影响范围和证据；尚未决定的问题可留在 issue/spec 或讨论，明确的授权工作创建 todo Task。开始时固定主正文和必要材料，再进入 in_progress；验收默认留原任务内。飞书可作为协作入口，但入站编辑先转为受验证的 command。责任 Session 可以自行修复所在领域问题、提交成果与知识候选；Leader 按 Role 范围组织跨任务承接与验收。Evocation 对照内部 trace 与 User Session 亲用诊断重复出现的方法和组织问题；Human Requirement 按需澄清用户方向。任务的交付状态、派发操作状态和实际使用效果分别记录。

定时器属于 evoLoop：日程定义、触发实例、去重与恢复水位存 PostgreSQL，具体归属以 [ScheduleStore 合同](contracts.md#7-schedulestore-与触发实例)为准；每次需要执行的到期工作形成独立 Task。飞书日程视图若需要则经 connector 投影，不成为另一权威。触发先回读 PostgreSQL 当前状态、知识固定修订和已登记在途 Turn，再决定是否派发；定时通知或 `turn/start` 回执不证明工作被采用。协调服务由事件加对账触发完成回收与认知下一步，不能等 worker 自己想起发消息。App Server 文档没有提供供此设计依赖的通用 cron 方法；宿主产品自身“计划任务”需要独立接入与验证，不隐式代替此调度器。无人值守任务碰到审批或权限不足时进入待人处理；可安全运行范围与 SDK 批处理选择留给试点决定。

### 原生提问与业务问答

原生 `item/tool/requestUserInput` 是当前连接上的 RPC。适配器为它分配内部请求句柄和连接代号，保留原生 request ID 的字符串／数字类型及精确 Thread、Turn、Item；业务服务只按已保存的 Turn 绑定 Run 或普通消息，绑定回执未到时显示归属待核，不猜测最近任务。Task 沟通通道的答复作为后续 Run 的固定输入，不能替代对当前 RPC 的回答，也不为普通消息伪造 Task。

首期桥接文字和选项，问题与答复均有数量和字节限制。`session.input.reply` 经现行身份、Session 类别与范围、发起者或复核者、Session 执行授权和活连接校验；先提交署名回复意图，再由现有 runner 周期在同一连接尝试一次发送。`response_saved` 表示已保存，`submitted` 只表示已写入本地原生连接；没有原生答复采用证明。发送结果未知不重发，重启不会向新连接重放旧 RPC。`serverRequest/resolved` 可由回复或原生清理触发，`resolved` 不能解释为采用、任务完成或验收。断线、旧连接及授权撤销使请求不可答，不另设宿主倒计时或默认选项。

原生 response 没有通用取消枚举，本期不提供伪造的取消答复；原生清理和已有运行中断沿原流程记录。MCP URL／设备认证／通用表单以及 secret 问题明确显示不支持，不保存其敏感载荷，也不默认同意。桥接能处理原生已发出的请求，不代表任意运行模式都会暴露提问工具；已固定的现代协议默认只在 Plan 模式开放该工具，且只允许 root Agent；Default 需要开发中的 `default_mode_request_user_input` 特性。`runtime.nativeUserInput` 默认关闭，启用只给本服务拥有的 App Server 子进程传配置，不修改用户全局文件或切换业务为 Plan。Default 提问的 `isBlocking=false` 必须原样显示，不能包装为执行审批闸。工具可达条件、部署版本、真实原生试验与使用者验收分别核对。[官方 App Server 说明](https://learn.chatgpt.com/docs/app-server)

| 能力 | 原生负责 | evoLoop 负责 | 本片边界 |
| --- | --- | --- | --- |
| 提问与选项 | 工具可达性、请求寿命、原 RPC 及清理 | 精确来源、身份、回复意图与人类入口 | 文字／选项；现代协议 Default 局部开关，非阻塞、root 限制 |
| Task 问答 | 在后续 Turn 消费固定输入 | Task／Document 修订、通道及后续 Run | 不回答旧的连接 RPC |
| 历史读取 | Turn／Item 分页与原件 | 已绑定身份、预算、续读和诚实的 partial | 不复制全量原生历史 |
| 状态、工具、计划与用量 | 原生事件事实 | 有界当前投影与精确来源／新鲜度 | 只读快照；非最终 Run 或业务验收权威 |

### 有界原生观察

适配器只给已登记的 owned Thread 事件附上项目与 Session 身份。现有 runner 接收状态、Turn、工具 Item 完成、计划、diff 与 Token 通知，按原生连接顺序归并当前观察，在既有周期写入 `session_native_observation`；每个 Session 一行，不另起业务队列或保存完整通知流。最多显示 10 个工具、20 个计划步骤、8 KiB diff，整个投影不超过 24 KiB；原生 reasoning、delta 和完整工具参数／输出不入投影；投影另存最近 24 个 Turn 的 Token 读数（见下段）。截断和未知值保留原意。

来源按精确 Turn 关联 Run 或普通消息，绑定回执未到时保持未绑定。旧 Turn 的 Item、计划及 diff 不替换当前 Turn；Item 完成不因晚到 started 倒退。有原生 `Turn.startedAt` 证据时拒绝更早 Turn 抢占当前观察，时间缺失或相同时不推测先后。投影不是可重放的全量事件审计；断线、重启或 Session 不可用时保留最后读数并标过期，等待新连接的实际事实。

Token `total` 是 Thread 累计绝对快照，重复通知直接覆盖，不能累加；`last` 保留原生提供的范围，不能用自行计算的相邻快照差值冒充。逐 Turn 用量单独记为 `turnUsage`：该 Turn 首个用量通知的 `total − last`（这一轮第一次请求之前的累计）与该 Turn 最新 `total`，两者之差才是这一轮的输出与推理 token；任一侧缺失或倒退即为未知。`total − last` 只有在同一连接先观察到该 Turn 的 `turn/started` 时才能证明是“这一轮第一次请求之前”的累计（同一连接上的通知有序），否则起点记为未知、整轮读数标为不完整。投影超限时先丢旧 Turn 的 `turnUsage`，再丢当前 Turn 的条目预览。只覆盖协调器在线观察到的 Turn，不回填更早历史。cached input 已包含在 input，reasoning output 已包含在 output；不再相加。缺失指标为未知，配置模型不当作实际逐 Turn 用模，没有原生费用时不推测货币成本。Session snapshot 与 CLI 读取相同当前投影和时间；5 秒前端查询与 runner 周期内合并不是实时推送或延迟保证。变化游标只触发刷新，进度刷新不刷进业务活动历史，也不增加 `runtime_record_event` 或修改 Run／Task 终态。

### Session 工作区的历史与实时读取

当前“处理中”只能由现有 owner 在确切 Thread 上观察到的 Turn 启动通知证明，读取历史中的 `running` 或全局连接 ready 均不能替代。`activeTurnId` 随匹配终态、断连和连接代次重置清除；已知终态不能被迟到的启动通知重新打开。

工作区用一个只读模型连接原生持久历史、现有 owner 连接的公开活动和 PostgreSQL 消息；它不新增聊天数据库，也不接管执行。`RuntimePort.readWorkspaceHistory` 返回有稳定键的消息、工具、公开计划和来源范围，`onWorkspaceUpdate` 更新同一 Item。协调层负责项目/Session/Thread 授权、发送者核对、独立分页和有限实时覆盖；CLI `work timeline` 与工作台读取同一服务，前端不解析 provider 原始事件。Run 起的回合与输入的 `origin.dispatch`（Task c58b83e2）说明队伍怎样接下这个 Run：来路（leader、schedule、rework）、排它的身份、该身份是否队伍控制者、日程及其标题、返工对应的观察与交付；取自 `session_line_entry` 按 Run 编号，没有队伍项记着它的旧数据为 null。Session 快照的 `latestBusinessRun.dispatch` 同源（只在单个 Session 的读取里给，目录批量读不给）。

```mermaid
flowchart LR
  H[原生持久 Turn / Item] --> A[薄适配器：公开类型与顺序]
  O[现有 owner 连接] --> A
  A --> R[Session 时间线读取模型]
  P[PG 消息、处理记录与 Run 来源] --> R
  R --> C[共同 API / CLI]
  C --> U[消息、公开进展、工具与回复]
```

标准读取使用 `thread/read` 核绑定，再从 `thread/items/list` 续读，Turn 元数据单独有界读取：普通 Thread 页保留最近一页；精确 Turn 最多续读 10 页、每页 100 项，超出范围仍保留未知和 limitation，不把较早 Turn 当作不存在。经实际能力核实的 legacy store 可回退完整 Turn；不支持的 store、归档差异和未读完范围须明示。实验 `thread/timeline/list`、`thread/items/read` 还需要明确启用、实际协商和对应 store/wire 验证，不能因本机 schema 含方法或其他工具已使用实验协议就自动采用。只读入口不调用 resume/start，也不因历史暂不可见而判断原 writer 已停止。

**时间线怎样认定原生输入的发送者。** 一条原生输入要同时满足两件事才显示为业务消息：它的客户端编号和文字标记与该 Turn 保存的业务来源（消息处理记录或 Run）一致；并且这一轮里只有这一条这样的输入（唯一绑定的证明）。证明优先取自已经读到的历史页：页里完整包含的、已结束的 Turn（页内按顺序连续，不是页首尾被翻页截断的那两轮）直接用页里的条目判定，不再为每个 Turn 单独读历史；页边缘的 Turn 才单独读（每次读取至多 10 次，超出不再读）。标记与处理记录一致、但这次没能证明唯一的（这一轮没结束、次数用尽、历史读不到），显示为“未核对的原生输入——这条输入的绑定本次未核对，可展开核对”，打开来源会用单独的预算核对这一条；这不是“未能核实发送者”。只有标记缺失、标记与客户端编号互相矛盾、或同一来源有多条输入（重复）时才提示来源问题。

每个 entry 保留 kind、Turn/Item、原生时间与观察时间、完整性和新鲜度。没有 Item ID 的边界/计划也有稳定键；顺序锚点保留原生 ordinal 或 Item 键，以及读取投影/连接代次。该代次和服务内更新位置不承诺原生通知重放。原生顺序优先；native history 与 PG 消息分别续读、分别耗尽，不能按观察时间把两者整体重排。

一个 native Turn 至多关联一个正式 Run 或普通消息处理；该关联说明业务归属，不能证明其中任意输入的发送者。仅当输入的 `clientId` 精确匹配派发 operation ID，或有明确协议 marker/已核 Item 绑定，且能核实唯一 Item，才用 PG 原消息替换派发封套。分页、单条详情和实时覆盖复用同一证明；完整已终结 Turn 有多个匹配时全部保持未关联，PG 原消息仍独立可读，不能以当前页或首次看到的 Item 选择正本。证明有界，超预算明确未知；Item 枚举完整性与正文预览截断分别表达。缺键的老输入保持未关联；不会按文本、Task 标题、时间接近或同 Turn 猜身份。Run actor 是发起者，公开 Agent 回复的作者仍是当前 Session。排队、人工转交和未绑定消息继续保留真实署名与状态；迟绑定按稳定来源键去重。

**普通消息开头的平台说明写明发送者。** 平台在普通消息（Session 间消息、直接输入的空闲启动）原文前加的说明按实际发送者生成：只有使用者本人（人类凭据）的消息写“在使用者的请求内行动”；Leader、需求 Session、其他受管 Session、系统通知、类别未记录的发送者，都写明“这是某某的请求，不等于使用者授权；超出你职责的权限交给有权者”，并带上发送者 ID 与类别。**类别只取自配置里明写的值，不从 Role 模板、Session 绑定或名字推断：** 服务私有身份文件里该身份项的 `senderClass`（`requirements`、`leader`、`session`，同一身份的各条凭据必须写同一个值；认证后随身份传下去）、人类凭据（`identityKind: human`）、Leader 结果通知配置里的发送身份（系统通知）与接收身份（Leader）。没写 `senderClass` 的智能体身份，说明里写“未记录类别的身份”，绝不写成使用者，也不为了显示而新建 Role。经 Hub 签名的发送者另走一条：类别只取自 Hub 授权上的 `senderClass`（`user` / `service`），没写就是“经 Hub 的身份”，见 [Hub](hub.md)。这只改说明文字，不新增或放宽任何授权。结果通知有自己的文字，不在此列；外部 Connector 消息保留 Connector 说明。已通过审查、等待续发的消息按原输入哈希匹配，旧说明下发出的消息按旧文字原样续发。真实原生 Session 读回各类发送者的原文仍待独立验收。

普通项目读取返回公开文本和结构化工具摘要；`reasoning` Item 只显示原生记录里可读的内容：有摘要用摘要，否则用可读的原生推理文字，都没有（加密或未返回）时作为“不可显示”条目保留，不从回复推测。推理条目只经项目读取的时间线返回，不进入 Run 结果、Leader 通知或通知包；Run 轨迹仍不含推理。命令名称、搜索/读取/列文件动作优先用原生解析字段，路径限制在项目范围；参数、stdout、补丁及其他原始工具证据另核该 Session 的 `session` 类别与 `sessionIds` 范围，或确切 worker Run 资格。项目普通成员只能看公开文本和结构化摘要，management-only 身份也不能读完整轨迹。公共长回复可按 Item 续读，不因此取得原始工具权限。权限拒绝、来源不可用和正文截断分别表达。 owner 的共享实时缓冲只保留安全概要和来源的原件可用性，不保留原始载荷，也不预先套用某个读者权限；history 与 live 每次响应都按当前读者统一投影。剥离内联原文不能把可按需读取的 Item 标成无权限；原件仍由精确 Item 路径独立核权。

实时覆盖只消费原 owner 的已核范围事件，不额外 resume 一个观察者。缓冲有界并带代次/更新位置；断连、进程重启或溢出要求重新校准持久历史。全局 App Server ready 不能证明某 Thread 有实时订阅；独立只读历史连接不宣称 live。external/Desktop 保留人工接入与实际已同步范围。此读取模型不改变下文的恢复 gate、首次终态观察或未知结果规则。

## 状态与恢复规则

受管 Session 的展示名由项目侧版本化 `session.profile.set` 拥有。协调器只在 ready 且有精确 owned Thread 绑定时，将最新 profile 名称与原生 `thread/read` 的 `name` 比较；不同才用已固定的现代协议 `thread/name/set` 写到该 Thread，再读回核对。命名不启动 Turn；外部链接和已关闭 Session 不参与。每个 profile 修订在一条原生连接上最多尝试一次，拒绝或结果未知留在 runner 的名称同步故障中；新修订或重连先读回再恢复，不靠空 RPC 回执宣称 Desktop 可见。业务保存成功、原生读回一致、Desktop 实际按名找到同一 Thread 是三个不同证据。

适配器至少区分 `requested`、`accepted`、`running`、`turn_completed`／`turn_failed`／`turn_interrupted`、`unknown`；任务层使用 PostgreSQL TaskStore 的状态机，飞书同步另有 Sync 状态。`turn/completed.status = completed` 只表示 Codex Turn 结束，随后仍需核对 Item 最终状态、文件／检查结果、交付物和使用反馈。`item/completed` 是 Item 的最终观察，增量 delta 不是最终文本。审批请求由客户端按既有授权及服务端策略路由，记录决定依据；需要人的判断时才转交授权人，不能擅自放宽权限或默认接受未知请求。[官方事件与审批说明](https://learn.chatgpt.com/docs/app-server#approvals)

断线或超时后按 `operationId` 回读 PostgreSQL Journal、Task 与 outbox → 对已知 `threadId` 用 `thread/read`／分页历史定位 Turn／Item → 将证据落到操作状态。能证实效果已发生则续跟踪；能证实未发生才考虑重发；没有足够 ID 或证据则保持 `unknown`，不盲重试。App Server 的请求 ID 仅用于连接上的请求／响应匹配；本机 schema 中可选的 `clientUserMessageId` 未经验证为跨重试的去重机制。重启先处理未知派发和待验收成果，再领取新任务。通知无已验证全局重放游标；持久历史分页与 PostgreSQL 本体对账是恢复依据；飞书绑定按需另行对账。

新 Session 一律固定为 `danger-full-access`、`approvalPolicy: never` 并启用正常网络。`thread/start` 与 `thread/resume` 都须显式传入当前完整配置并核对原生回执；Session 持久档案、Thread 历史可读或 `thread/read` 都不能代替执行权限回执。旧 Session、Run 与 profile snapshot 保留其原值，不因新默认值改写。恢复仍核 actor、项目、Role、scope、cwd、绑定和现行授权；授权校验不授予新 Task 或工程动作的对象权限。

第一版只管理该适配器自己创建、登记的 Thread。本页固定实验已观察到独立 App Server 可读桌面线程元数据、桌面可读新建线程历史及一次宿主通知的真实消费；UI 同步、自动控制、跨进程审批及多写行为仍**未验证**。`thread/list` 提供发现能力，但不授权扫描或接管用户全部历史。部署形态从本地 stdio 改为远程、需要修改账号认证或使用实验 API 时，先做版本固定、权限与协议验证，再扩大承诺。

### 受控 Session 恢复与执行配置

本次实现合同为每个 owned Session 维护持久 recovery gate，并把 Run 与普通消息启动都纳入同一 Session 槽位检查。Run 或消息失败（Run 在派发前的预检失败除外，见下）、interrupted／unknown 会保留其来源、原因和原 claim；unknown 必须先按原 ID 对账，失败事实不会被重写为成功，门槛也不会因回读而自动清除。仍有未释放 Task claim 的已知失败 Run 只能由登记队列控制者显式 `queue.retryFailed`；普通 `runtime.session.recovery.resume` 不能绕过该要求。恢复决定核原 gate version、原因 ID、原 claim、当前 Task/Session 和精确授权，并保留故障时已排队的最早普通消息，后到消息不能替换它。普通消息与业务 Run 共用完全相同的 Session 执行档案，不存在消息专用权限恢复阶段。

**预检失败不关门（迁移 083）。** Run 从 `requested` 直接 `failed`、没有原生 Turn（`run.preflightRejected`）时，模型从未启动，没有未决结果，不关恢复门：门原本是 `open` 且该 Run 不在登记队列 claim 内，就保持 `open`，排队消息照常继续，不需要人工 `runtime.session.recovery.resume`。以下仍照旧关门：派发后原生拒绝（`dispatchRejected`）、unknown、interrupted、已有原生 Turn 的失败、属于队列 claim 的 Run（队列靠门槛避免对同一失败无限重派），以及门已不是 `open` 的情形。取舍：预检失败的原因只留在 Run 的结果摘要与 `run.preflightRejected` 事件，不再由门显示，由调用方读 Run 终态。

`queue.retryFailed` 只允许原 claim 最新且终态明确为 `failed` 或 `interrupted` 的 Run；保留来源 Run 原状态，不把 `interrupted` 改写成 `failed`，并禁止 `unknown` 或 `completed`。每次都由控制者显式复核影响、固定业务输入与原 claim，核对 Run version/inputHash、Task 固定修订和完整业务输入签名、Session 空闲、当前绑定及精确 grant，并消耗队列同一累计预算。新 Run 固定来源 Run/inputHash，但开新 Task 沟通通道并使用新的执行封套，所以新 Run 的实际输入 hash 会独立计算；业务输入完全不变不等于两个完整输入字节相同。明确 retry 决定只许可这一个新 Run，不自动清除门槛或启动下一项。A retry 确认完成后才可启动原来 pin 的 M 一次；M 完成后进入等待验收，必须核通过交付、真实消费者使用（如要求）、Task close 与原 claim accepted release，才重新开放 Session 并允许 B。retry 或 M 再失败／未知则重新阻断。没有自动无限重试，也不靠新队列重置历史额度。

受控 `queue.extendBudget` 由原登记队列控制者在旧上限与当前队列版本上 CAS，明确提供新上限、理由和依据；只扩大额度并留下历史，不重置已用 attempts、不自动 unhold／adopt 或派发。新队列版本重新采纳后才具备后续执行资格。若条目预先允许的有界释放已正式记录，Session gate 仍不会自动开放；有权者须另作 `runtime.session.recovery.resume`，记录保留有界释放来源，且依赖该条目的后项仍要求 `accepted` release，有界释放不能满足依赖或改变原规则。`runtime.session.executionProfile.revise` 保留原字段合同并要求新目标为 `danger-full-access`／`never`；可修订配置，不改变 Session ID、原 Thread 或旧 Run snapshot，也不伪造 Run。它先提交不可变 profile revision，再用独立持久 activation 记录在原 Thread 上应用并核原生回执。原有两条常驻 Session profile 可各自正式修订到 full/never；即使 model 未变，也保存该策略变更为新 revision。只有收到精确 full/never 权限确认才标为 active；回执丢失或不完整为 unknown，不能因 `thread/read` 能读历史而推断权限丢失或修订成功。新 App Server 进程可对已卸载的旧 Thread 尝试 `thread/resume`；同进程仍加载且回显权限不符时保持 unknown，不报成功。每个 Run 保存启动时配置快照；这是 launch policy，不是 provider 对该 Turn 实际用模的遥测。

状态机、命令和读取字段属于本次代码实现合同；原生模型运行、失败恢复、原 M 单次执行、accepted 后开放 B 仍以后续真实原生验收为准，不能从代码或隔离测试宣称上线或通过。

## 端口合同（拟议）

| evoLoop 能力（跨运行时） | Codex 适配器内部方法与观察 | 项目侧必须保存／判断 |
| --- | --- | --- |
| `create(spec)` | `thread/start`；接 `thread/started`，保存返回 `thread.id`、`thread.sessionId`、`instructionSources` | `RoleId`、项目、任务、实例目标、输入修订、权限、交接／退出条件；仅实际回执后标“已建”。原生 ID 放在适配器的 `nativeIds`。 |
| `resume(sessionId)` | 从映射取 `threadId`，按当前完整执行 profile 调用 `thread/resume(excludeTurns: true)` | 不因续窗或恢复生成新 Role；核 actor、现行授权、绑定、配置降权与已知在途 Turn；只读历史可达不代表可恢复写入。 |
| `inspect(sessionId)` | `thread/read`、分页 `thread/turns/list` 与 `thread/items/list` | 授权读范围、历史锚点、去重 ID；若后端不支持分页或历史不可达，返回 `unsupported`／`unknown`。 |
| `run(sessionId, taskId, brief, operationId)` | `turn/start` 返回初始 `turn.id`；通知 `item/*`、`turn/completed` | 派发意图与唯一操作 ID、任务和知识基线、请求 ID／时间、返回的 Turn ID、实际终态；重复请求无强幂等保证。 |
| 即时输入（DEC-039，PR #216） | 运行中补入：`turn/steer(expectedTurnId)`；原 Thread 空闲：普通消息的 `turn/start` | 补入只针对数据库与原生都确认仍在运行的那个 Turn，不新建 Turn，不改原 Run 的固定输入；保存每条输入的 `inputId`、期望与实际 Turn 和状态（schema 059），回执丢失记 `unknown` 并只读核对。运行中补入与 `thread/settings/update` 是两个独立特性：`0.166.0-alpha.6` 与 `0.167.0-alpha.3.2` 支持补入，前者还支持执行配置切换。非补入回合明确拒绝后，内容转为一条普通排队消息。设计与两种运行时的差别见[Session 运行时](session-runtime.md#3-即时输入执行中收到的消息怎样处理)。 |
| `interrupt(sessionId, runId)` | 适配器把项目运行映射到原生 `threadId`／`turnId`，调用 `turn/interrupt` 并继续等最终 `turn/completed` | “请求已收”与“实际停止”分开；仍须核对已发生副作用。 |
| `observe`／`reconcile` | 消费通知；断线后分页回读 | 运行记录、水位、未知结果与下次对账时间；不能把通知当完整持久事件流。 |

### 协议版本与可选能力

运行配置 `runtime.protocolVersion` 可选 6 个已核版本：`0.154.0`、`0.164.0-alpha.11.1`、`0.166.0-alpha.5.1`、`0.166.0-alpha.6`、`0.167.0-alpha.3.2`、`0.170.0`；默认值以 `apps/coordinator/src/configuration.ts` 为准，当前为 `0.166.0-alpha.5.1`（与[本机运行](../development/local-run.md)一致）。默认的 `protocolCheck: "exact"` 下，适配器启动前核实安装二进制报告的版本，并生成对应标准或实验 v2 schema，与该版本登记的 SHA-256 指纹精确匹配；不匹配就拒绝接入，不能跳过指纹检查或更改全局 CLI。另有 `protocolCheck: "surface"`：接受不低于 `minimumVersion`、不在 `blockedVersions` 中、且生成的 schema 仍含 evoLoop 发送的全部方法与参数的版本，可选能力随该 schema 决定。

各版本可用的可选能力由协议特性表固定（`packages/adapter-codex-app-server/src/protocol-surface.ts`）；一项能力只在其全部方法都存在时开启：

| 版本 | 现代协议（命名、当前时间） | 工作区历史 | 托管压缩 | 运行中补入 | 空闲直启 | 执行配置切换 | 能力列表 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `0.154.0` | 否 | 否 | 否 | 否 | 否 | 否 | 否 |
| `0.164.0-alpha.11.1` | 是 | 否 | 否 | 否 | 是 | 否 | 否 |
| `0.166.0-alpha.5.1`（默认） | 是 | 是 | 否 | 否 | 是 | 否 | 是 |
| `0.166.0-alpha.6` | 是 | 是 | 是 | 是 | 是 | 是 | 是 |
| `0.167.0-alpha.3.2` | 是 | 是 | 否 | 是 | 是 | 否 | 是 |
| `0.170.0` | 是 | 是 | 否 | 是 | 是 | 否 | 是 |

托管压缩与执行配置切换仍只在 `0.166.0-alpha.6` 可用；`0.164.0-alpha.11.1`、`0.166.0-alpha.5.1`、`0.167.0-alpha.3.2` 和 `0.170.0` 的 `executionProfileActivation` 都是 `false`，只有 alpha.6 为 `true`。运行中补入在 alpha.6、`0.167.0-alpha.3.2` 和 `0.170.0` 可用。0.167 与 0.170.0 的标准 v2 schema 都有 `turn/steer`，`thread/settings/update` 则出现在实验 schema。两版固定能力表均开启补入、关闭执行配置切换。0.167 的 `CodexErrorInfo.activeTurnNotSteerable` 序列化为 `{"activeTurnNotSteerable":{"turnKind":"review"|"compact"}}`，适配器只按这个结构或精确文字判断不可补入，不按泛化的 `review`／`compaction` 文字匹配。0.167 在 `turn/start` 刚返回时会短暂拒绝 `thread/turns/list`，适配器对此做有界重试（PR #213）。

各版本的标准/实验指纹登记在 `packages/adapter-codex-app-server/src/index.ts` 的 `PINNED_PROTOCOLS`。例如 alpha.5.1 为 `3164e5e1b190371566a3c163f6f4e56ee75552b5652ece246149e028cbabf23d` 和 `ab788279bb5212b13701b505f7d8f119a71705d91f46e6e09c1e893e98c4a541`；alpha.6 为 `e025e54fb11354eb82767ea040b40efa17b34dfc706c9433a6115b5f4771c465` 和 `f72bb03a3f519cd19b37a030b42453128ff5b88abaad8c1264cf1ca197dbbed0`；0.167.0-alpha.3.2 为 `f2576ca5d46be4cfb159906264fbc173efcfcc917ea8fdc38323770e7b657b5a` 和 `b1e5d17224b9d9732b5976012438ba78e2cf7e418b67f8f8a5f5cffe301b875d`；0.170.0 为 `4ff1f902e0e4a7a6f343128b98cd38706094ca339e66010878584908c058a4a3` 和 `21ee4c3c04c96cfa0746fa6b8d826e4e73afee19ebba6944ddb2291cae225ace`。以下只是可选运行配置片段，不代表安装路径或凭据：

```json
{"runtime":{"enabled":true,"protocolVersion":"0.166.0-alpha.5.1"}}
```

现代协议提供 `currentTime/read`，适配器只对注册表中精确绑定的 owned Thread 响应当前 Unix 秒数；缺少绑定、Thread 不符或使用 0.154 时拒绝。它只是只读时间能力，不授予 Thread／Turn 控制，也不改变权限或启动策略。`capabilitiesFor` 只回答 owner 为 `evoloop-codex-app-server` 的绑定；其他运行时的绑定不会被它描述。`model/list` 显示模型仅代表协议可列出该选项，不能证明特定模型会被 Turn 接受或是实际运行模型；新模型仍须由 Lead 核实，实际结果以后续受控 Turn 证据为准。官方 [App Server 方法说明](https://learn.chatgpt.com/docs/app-server#api-overview)和[Turn 生命周期](https://learn.chatgpt.com/docs/app-server#turns)是外部合同；每次 CLI 升级仍须重新读取 schema 并核对所选功能对应的标准／实验指纹。

### 关闭与轨迹读取

正常结束已有 owned Session 时，有 Session 类别与决定权者可署名请求 `runtime.session.close`，无需取得该职责的启动执行 grant；这不授予 Session/Run reserve 权限。实际归档仍由 runner 核验原 `Session.actorId` 的精确项目、职责、scope、cwd、sandbox grant 和原生绑定，原授权缺失时保持 `closing`，不归档或假报 `closed`。关闭请求只接受已绑定且空闲的 `ready` Session；同项目事务把它改为 `closing`，立即阻止新 Run。受管执行器先保存关闭操作 ID 和归档尝试时间，再对显式选定、已通过对应版本与 schema 指纹核验的 `thread/archive` 发一次请求；空回包不是结束证据。只有受限分页的 `thread/list` 在 `archived:true`、原目录下核到相同 thread/session 身份才记为 `closed`。原生 `source` 是宿主分类，不是 owned 创建权威；本系统保存的 `thread/start` 回执与不可变绑定才是归属依据。丢回包、重启、查询不完整或身份不符时保留 `closing` 和原 ID，只读对账，不自动重发归档。原 Session、Run、事件及 Task/Knowledge 历史不删改；旧未知只读 Run 放弃仍是独立特例。适配器的 `close()` 仅关闭共享 App Server 子进程，不代表逐 Session 关闭。关闭后原生 trace 的历史读取尚未开放，须在关闭前固定需要的实际证据。隔离的单 Turn owned 样本已核到归档和同一身份回读；空 Thread 样本在重启后无法回读，保持 `closing`，不视为已关闭。

已绑定 Run 的答复和轨迹 Item 读取以原 Session/Thread 绑定和保存的 `nativeTurnId` 为范围，直接调用原生 `thread/items/list` 分页，不先扫描整个 Thread 的 Turn 目录。Turn 终态元数据另经 `thread/turns/list` 最多两页回读：命中即停，未读完返回独立的 `nextTurnCursor`；只有到达原生目录末尾才说明本次未找到。轨迹即使尚未找到 Turn 元数据，仍可返回已绑定 Turn 的 Item 和 `partial` 标记；不得用数据库 Run 状态伪造原生 Turn。显式终态对账在分页未完时返回无写入的 `partial`，续页命中后仍须核原生终态时间、现行授权和 Run 版本。Session 历史只展示最近 20 个 Turn，读满即停，未读完如实标记截断。`finalPhaseConfirmed` 只说明读到 `final_answer` Item，不代替 Turn 终态或 Task 验收；轨迹的终态元数据与人工复核仍须各自核对。

## 普通消息与业务执行共用原会话

普通消息使用独立的持久消息与回执记录，不复用带 Task／basis 关系的业务 Run，也不制造假任务；但消息和业务工作都沿同一个 Session、Thread、App Server adapter 与 full/never execution profile 运行，使用正常工具和网络配置。新 Session 固定 `danger-full-access`、`approvalPolicy: never`、网络开启；消息不再切换到消息专用进程、purpose、sandbox、工具集或只读准入门槛，也没有消息后的业务权限恢复状态机。精确的消息 sender/receiver grant 继续约束身份；普通消息默认不限累计轮数，grant 省略 `maxTurns` 即不限，只有明确写成正整数时才是有限额度（DEC-039，PR #195、#207），历史已用轮数与 Task／队列尝试上限照常保留。业务对象仍按各自 project/Task/Document 权限校验；OS 执行权限不会删除这些对象边界。

消息保存、原生接受、处理结束、完整回复和收件 actor 的显式 read 是不同事实。消息不需要创建 Task；独立工作仍须按正常规则 Task 化。Run 与消息共用 Session 槽位、公平调度、持久 recovery gate 与 unknown 对账；消息历史上的 grant 和预算继续保留，不代表另一权限档位。发送、处理和业务结果不得互相冒充。外部 Desktop HostLink 仍只有已核能力的人工转交，不自动唤醒或接管聊天。

`capabilities.send` 表示可保存对话，采用 `owned-conversation` 标识 owned 会话；`capabilities.ordinaryExecution` 是当前配置准入观察，条件通过仍为 `unverified`，不保证下一次回复。每次消息先持久记录原操作，再以同一 full/never profile 正常 `thread/resume` 原 Thread，核精确权限回执后启动 Turn；这也覆盖服务重启后的 `notLoaded` Thread，不增加消息专用进程。`thread/read` 没有权限字段，不能替代权限修订的 full/never 确认；消息 Turn 完成、配置 active 与业务 Task 验收各自记录。权限变更回执丢失或不完整时保留 unknown，并沿原操作核对。

已绑定普通消息 Turn 若暂时未出现在 `thread/turns/list`，协调器可读取当前连接的 NativeObservation。只有 Thread 与 Turn 精确一致、连接 live、当前 `thread/read` 不是 `systemError`／`notLoaded` 时才有资格暂缓：`inProgress` 还须当前 Thread 为 `active`，不按静默时长推定失败，避免误伤长思考；`completed`／`failed`／`interrupted` 只获得 30 秒的历史可见宽限，并以该 boundTurn 首次终态通知的固定时间锚定，后续 Thread/status、Item、usage 或重复终态事件都不能延长期限。暂缓只等待同一 Turn 的历史或终态，不开放 gate、不启动下一条消息，也不代替最终 Item 回读。观测缺失、过期、Thread/Turn 不符、状态 `unknown` 或 Thread `idle`／`systemError` 时仍按原停止规则处理；固定等待或重发都不能替代这项身份证据。

迁移 035 及更早存下的 Session、Run 与 profile 快照保持历史原值，不依赖冷切迁移或启动时重写。迁移 036 退役旧 cold 启动围栏，保留 035 控制行和原 epoch 不变；新建 Session 统一 full/never。不能把旧 readonly/workspace profile 重新解释成新权限。普通消息与业务共享这套新 Session 默认。GUI 阅读桥仍可按单个 Run 使用精确只读 reader、路由与证据范围；这只是业务对象读取范围，不能视为 OS sandbox，也不改变 Document iframe sandbox。

这套执行配置已在旧开发机上实际使用：升级到 alpha.6 后，原 Leader 与 QA 的常驻 Session 在各自原 Thread 上保持 full/never 完成了实际工作，Task `090a92b4` 按此验收后关闭。迁移到新主机时 Session 不随迁（DEC-041），新主机上的 Session 是重新建立的，其配置、使用与验收见[当前基线](../roadmap.md#当前基线)。历史 CLI 0.154.0 实验保留为当时证据，不代表当前默认。真实页面使用与消费者采用仍另行核验。

owned Thread 由 evoLoop 排他派发；不能同时用其他原生客户端向同一 Thread 发送输入。数据库占用只协调本系统的写者，原生空闲检查不能阻止外部客户端在检查后抢先启动；当前协议可能将后到输入转入已有 Turn，未提供跨客户端的原子“仅空闲时启动”保证。外部 Desktop 聊天继续走人工转交。

新消息、观察与分派源码的隔离检查、协议检查、合入、部署及真实模型／普通页面使用是不同结果。当前新消息实际运行仍需独立、有界的验收，不能沿用此前最小协作闭环的已耗尽额度。

### 在原工作台升级

本轮扩展原 coordinator 与工作台，继续使用原项目、Task／Document ID、固定修订及既有链接。030 只回填可重建的观察元数据并建立变化索引，031／032 添加消息、具体分派和展示记录；不搬迁或重写旧正文、运行记录、Blob 和知识内容。已有任务没有具体分派时仍沿用原规则，有明确分派时才增加匹配检查。

真实环境须按[停写备份与空目标恢复](../development/local-run.md#停写备份与空目标恢复)先备份 PostgreSQL、外部 Blob 和知识快照，再由维护者在同一入口协调迁移与前后端、CLI 升级。沿用原数据库和外部存储路径及身份配置；新 Session 使用完整常规执行配置，sender/receiver 授权和预算仍逐项核对。迁移不改旧 profile 快照或历史 Run，也不依赖冷切；启动新版本前须确认迁移完成，恢复备份也必须在独立空目标核对，不能以回退源码撤销升级后产生的数据。

## 隔离实测与生产能力分开

[独立 PR #2](https://github.com/cyl19970726/evoLoop/pull/2) 的隔离成果经本轮冲突协调后随本提交纳入；证据仍固定到原实验 `9c095fce`，见[实测报告](../research/codex-app-server-proof-20261019.md)。它补充了首次调查仅握手的范围，本轮仅重跑离线协议检查，没有重跑模型实验。实验未连接真实 Task/Document 主数据、飞书 connector 或生产 Wiki。

| 实际观察（CLI 0.154.0／本机隔离夹具） | 可据此采用的设计依据 | 仍未证明 |
| --- | --- | --- |
| 自管线程创建、两轮执行、重启后分页历史与第三轮续做；独立认知线程核算产物 | 按明确 Thread/Turn ID 保存映射并对账；交付后以可检查产物核消费 | 真实业务主数据、生产 SessionRuntime、长期无人值守和认知收益 |
| 忽略已收到完成事件后，以已知 Turn ID 修复本地状态；收据确认前重连后抑制重复派发 | 本地检查点可能落后于历史；回读与收据是恢复依据 | 网络断线漏事件、没有 Turn ID 的派发回执丢失、在途进程崩溃、跨驱动去重 |
| 独立协议读授权桌面线程元数据，桌面宿主读自建线程历史 | 两端有受限持久历史可见性；须明确 ID 和权限范围 | Desktop 实时状态、sidebar/UI 同步、接管既有聊天、双写和跨进程审批 |
| 一次桌面宿主通知后，接收会话实际读取、重算并给出限定收据 | 可在经授权且宿主提供工具时验证桌面消费 | 独立 daemon 自带同一消息入口、持续监听/唤醒或可靠投递保证 |

上方流程图包含本机已接通的受控 Turn 与尚待验证的自动承接、对账和生产恢复；2026-10-19 研究中的本地 outbox 与夹具本身不等于后来接入的 PostgreSQL 运行记录，也不能充作生产持久化证据。

## 进入实现的切片与验收

1. **协议薄适配。** 当时的 PR #2 只证明隔离 Thread、Turn 与恢复；后来 TS 接入已在本机运行受控 owned Turn，完成、重启回读与误判终态后的追加纠错有记录。进程退出、审批等待、断线和升级后的 schema 仍须按实际版本继续核验，不能把本机样本推成生产保证。
2. **一条主数据任务。** PostgreSQL Task 与 owned Turn 已有本机关联、交付及后续 Agent 消费观察；技术检查、目标消费者使用和 Task 关闭分别核对。向真实飞书测试表投影及受支持的入站编辑仍未实连，不能把 fake HTTP 测试算作租户验收。
3. **多 session 与 dogfood。** 外置 OpenViking 0.5.1 已受限写读、重启回读，并有知识候选审阅发布与 Task 显式采用；正式语义索引、长期恢复和知识净收益未验。继续测同职责续开、新职责试行，以及真实使用缺陷怎样改变知识与下一步。
4. **调度与失败恢复。** 测重复触发、派发成功但响应丢失、断线漏通知、停止请求、审批无人接手、协调者重启；每项保存任务与运行观察，不能以模拟事件代替真实宿主行为。

本机试用只覆盖已记录的任务链与恢复案例；生产接入、Desktop 自动控制和长期实际效果仍须单独验收。历史实验的门槛与当时证据见[研究报告的证据矩阵](../research/codex-app-server-20261019.md#最小验收设计与当前证据)。
