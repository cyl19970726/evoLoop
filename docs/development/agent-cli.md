# Agent CLI：按固定依据工作与恢复

位置：开发 evoLoop 用的手册，不在[全图](../product/core-model.md)的某一层 ｜ 上一页：[组织复盘观察期修复](organization-review-period-repair.md) ｜ 下一页：[调度质量指标](scheduling-metrics.md)

默认路径是：人先在工作台看进展、变化和依据，在现有 Agent 会话中沟通目标、授权范围或需要自己的取舍；Agent 通过项目内的 `evoloop-workflow` 业务技能和 CLI 读取固定证据、执行大多数常规修改；人再从同一项目查询看结果，必要时亲用并反馈。工作台主要给人观察、阅读、追溯和反馈，直接人工操作可按需保留，不要求人替 Agent 点击或批准每个常规步骤。CLI 使用与工作台相同的 coordinator API、权限及领域规则；沟通中的意图不能让技能自行增权。CLI 不接管现有 Codex Desktop 聊天，也不创建新的永久职责。开始前需有已授权的项目身份、可访问的服务和 Node.js 24；本机服务准备见[本机运行](local-run.md)。业务对象、固定修订及消费者反馈的含义见[项目数据](../architecture/project-data.md)和[日常闭环](../product/core-scenarios.md)。

## 把算出来的结果画成页面（预览与发布）

Agent 可以把一页自己写的 HTML 画进对话：先在本机预览，确认没问题再发布。预览只在 Agent 本机运行，需要本机有 Chrome（用 `EVOLOOP_CHROME` 指定可执行文件，默认是 macOS 的 Google Chrome）；发布走协调服务，需要 Session 权限。

```bash
evoloop page preview week.html --out week.png --width 720 --theme dark
evoloop page publish week.html --project "$EVOLOOP_PROJECT" --session OWNED_SESSION_UUID --title "本周数字"
```

发布的页面**默认 7 天后过期**（`--expires-days 1..30` 可改），每个 Session 最多 20 个有效页面；过期或被撤回后，页面内容与链接都清除。需要的话重新发布。

预览返回内容高度、控制台输出、没加载出来的图片、没能打包的本地文件，以及（给了 `--out` 时）截图路径；这些只回给调用的 Agent。发布时 CLI 先把本地图片（同目录下的 png、jpg、gif、webp、svg、woff2）内嵌成 `data:`，再上传；服务端存下页面，并在 Session 的时间线里加一条“它画了这个”（标题与高度）。

**写页面的规范**

| 项 | 要求 |
| --- | --- |
| 大小 | 整页（含内嵌的图）≤ 512 KB |
| 宽度 | 内容宽度由嵌入方决定，约 640–760 px；用自适应布局，不要写死宽度，不要横向滚动 |
| 高度 | 内容高度 ≤ 1200 px，超出的部分不显示；不要自带滚动条；不要用 `vh` 单位或 `height:100%` 撑满（预览用很矮的窗口量内容高度，撑满的页面会量成窗口高度） |
| 颜色 | 用页面自带的变量，随明暗主题自动变：`--bg --fg --muted --accent --border --surface --good --warn --bad`；不要写死白底黑字 |
| 联网 | 页面没有网络：不能引用 http/https 地址，不能 `fetch`；图片要内嵌，样式和脚本写在页面里 |
| 禁止 | `<iframe>`、`<object>`、`<embed>`、`<base>`、`<form>`、`<meta http-equiv=refresh>` |
| 数据 | 页面是静态快照：把算好的数字直接写进页面，不要指望它再去读任何接口 |

页面在不同于工作台的来源里、不透明沙箱中运行，脚本能执行，但读不到工作台的任何数据，也不能调用工作台接口。

## 打开正在做的页面（席位浏览器）

`page preview` 只画一页静态 HTML。要打开正在做的应用本身（本机工作台、隔离测试实例、本地原型）、点一点、看截图、读控制台报错，用项目技能 `seat-browser`（`.agents/skills/seat-browser/SKILL.md`）：

```bash
node .agents/skills/seat-browser/seat-browser.mjs guide   # 先读用法
node .agents/skills/seat-browser/seat-browser.mjs open http://127.0.0.1:4318/
node .agents/skills/seat-browser/seat-browser.mjs shot    # 打印 PNG 路径，再用看图工具（Codex 的 view_image）看它
```

它不加依赖：用本机的 Chrome（`SEAT_BROWSER_CHROME` 或 `EVOLOOP_CHROME` 可指定），经 DevTools 协议驱动无头浏览器。每个工作区一份自己的浏览器档案（`<工作区>/.local/seat-browser/`），从不用使用者的浏览器和登录：档案不能放在 `~/Library/Application Support`、`~/Library/Containers`、`~/.config` 下，也不能是链接（大小写、链接绕不过去）。只开本机地址，页面往外发的请求也会失败（本机地址以外一律走一个不通的代理，Chrome 默认对链路本地地址的直连也关掉了）。闲置 30 分钟自己关，状态文件丢了也会关；关的时候先核对进程的命令行确是这份档案的 Chrome，进程号已被别的程序用了就只清记录、不动它。登录工作台用 `login --token-file`，令牌只输进页面，不打印。`attach <端口>` 改为看本机一个开着调试端口的桌面客户端，只连桌面应用、不连浏览器，`close` 只放开它（怎么开见 [local-run.md](local-run.md)“看一个 PR 那一版的网页”）。这是防走偏的围栏，不是安全沙箱：席位自己的 shell 仍能联网。职责要不要带它，在职责设置的 `skills` 里写 `seat-browser`。

## 画给人看（画布）

要把一件事画出来、并排几个方案、做能点的界面原型，用画布。它是独立的程序，在 `apps/canvas`，画法和命令写在 `apps/canvas/SKILL.md`；席位从项目技能 `evoloop-canvas` 用它，那里另写了放在哪、怎么存成文档、怎么挂任务。一张画布是一个文件夹，每块画板是一个 HTML 文件；人在网页里拖、改字、圈着说话，智能体改文件，两边的改动合到一起：

```bash
C=apps/canvas/bin/canvas.mjs    # 人和智能体都用这一条
D=.local/canvas/refund    # 画布目录：git 不收，会话结束跟着工作目录没
node $C new $D --title "退款改版"
node $C add $D Main.dc.html --title "退款要走三步"
node $C open $D           # 打印本机地址；进程开在画布目录里，客户端的网页预览会列出它
node $C check $D          # 裁掉、叠住、太小、看不清、被盖住的线
node $C list $D 退款      # 有哪几片、哪几块；给了字，就说在哪几块里
node $C said $D           # 人在墙上说的话
```

它不加依赖，只听 `127.0.0.1`；别的网站、画板自己的脚本都写不进画布。截图和自查用本机的 Chrome（`CANVAS_CHROME` 可指定）。定稿用技能里的 `pack.mjs` 做成一份 HTML 文档，入口是 `target.html`，任务会把它认作目标画稿；用 `original` 取回后能再打开。

## 先发现能力，再读任务

### 排空模式（发布前）

`drain status` 读实例状态：`active`、`draining`（还有在途）或 `drained`（可以停服），谁、何时、为什么开启，已排队的消息与 Run 数，以及仍在途的 Run 和消息 Turn（清单只给实例维护者，其他人只看到数量）。`drain start --reason TEXT` / `drain release --reason TEXT` 开启或解除，只有实例维护者（在本实例每个项目都有任务、文档、Session 与项目管理四类权限并有决定权）能用，普通业务 Session 会被拒绝；`drain history` 列出每次开启与解除的操作者、时间和原因。排空期间新消息、新 Run 照常保存排队，只是**不再启动**新的 Run 和消息 Turn，已经开始的照常完成；解除后排队工作按原顺序继续。发布步骤见[部署](../architecture/deployment.md#2-发布新版本)。

### 准备或复用受管 Session

项目审阅者可在私有 JSON 文件中指定 `projectId`、`sessionId`、`operationId`、`roleId` 和 `mode`（`create` 或 `reuse`），调用 `session prepare --file /PRIVATE/PATH.json`。新建还须写 `cwd`、`authorizationScope`、`displayName` 和从 `models --project` 查到的精确 `model` slug；`purpose` 可选。新建时可用 `reasoningEffort` 指定首轮强度，已建会话须先完成第一轮再修订模型或强度。未配置 `model` 或 `models` 的旧授权环境须先配置精确授权，不能用原生默认模型创建新会话；复用既有 Session 可省略 `model`。升级前已冻结的无 `model` 创建意图只按原准备文件、回执及 operation ID 对账：已记录的同 ID 操作须核 actor/命令 hash 后回读；原 operation 未找到时保持 pending/unknown，由项目审阅者核原操作与 Session，不自动重放或补模型改写原正文。先用 `session` 核本人身份。此入口依次使用现有 `runtime.session.reserve`、`session.profile.set`、`role.bindSession`，返回真实 Session 状态、配置缺项、固定职责和 skill 引用；它不分配 Task，也不生成新的执行授权或凭据。完整准备规格在首次调用时以私有文件固定到该 `operationId`，包括模式、名称和用途；改动输入须用新操作 ID，旧操作未知仍先按原回执恢复。`waiting_for_native_thread` 表示预留已保存、原生 Thread 仍待核；`recovery_required` 表示原操作或 Session 状态未知，须按原回执对账。不可改用新 Session ID 绕过未知。显示资料已保存不证明原生 Thread 名称同步完成。

**加业务 Session 之前先读分工检查。** `staffing check --project PROJECT` 返回两层队伍、已过回看日的试行职责、最近加入的业务 Session 是否已有被接受的交付、连续多天没有 Run 的就绪 Session，以及此刻新加业务 Session 会被拒绝的原因（`blockers`）。响应中的 `gateEnabled` 仅在配置了 `staffing`、启用规则且当前项目列入 `projectIds` 时为 `true`。规则生效且 `blockers` 不为空时，新建业务 Session 会被拒绝（`TRIAL_REVIEW_OVERDUE`：先用 `role.review` 记下回看；`LAST_ADDITION_UNPROVEN`：等上一个加入的 Session 有被使用的交付，或先收回它）。确有必要现在就加时，在 `session prepare` 的 JSON 里写 `staffingException`（原因，会随这次创建留档），或在 `runtime.session.reserve` 命令里带同名字段。实际按例外放行时，预留事件列出越过的全部阻拦代码和理由。检查读全时，系统层职责（Leader、复盘、按需的需求 Session）直接通过。职责或未关闭 Session 任一类超过 2000 条时，检查返回 `STAFFING_CHECK_LIMIT_EXCEEDED`；受检查的预留也返回该码，填写例外理由后可放行，事件会记下检查未读全。规则见[分工检查与加人规则](../architecture/contracts.md#分工检查与加人规则)，配置见[运行接线手册](runtime-operations.md#8-加人规则与试行回看任务)。

**编制时用哪条路径建 Session。** 两条都有效，进智能体目录的结果一样：
- **推荐：`session prepare`。** 一次完成预留、命名（`displayName`、`purpose`）和 `role.bindSession`，并核对配置缺项；之后在目录里就是有名字的“业务智能体”或“系统智能体”。
- **`runtime.session.reserve` + `role.bindSession`。** 也可以。目录按**职责绑定**归类：Session 一旦绑定到某个职责，就归入该职责的类别（业务或系统），**不会**因为没有显示资料而落进“待归类”；没有绑定的 ready Session 仍不被猜测，留在“待归类”。区别只在名字：没人命名时，目录显示“<职责> · Claude/Codex”，同名的再加“标识 <8 位>”，并在第二行写运行时和模型（例如“Claude · sonnet”“Codex · 默认模型”）。想要“功能开发 · 验收”这样的名字，用 `session profile set`（显示名）补上；这是命名，不是归类的前提。
- 归类规则在服务端的目录读取里（`packages/adapter-postgres/src/session-observation.ts`），不是给某个 Session 补显示资料；有测试：`session-directory-binding.test.ts`。

配置中的 `runtime.materialCli` 可按原 `sessionId` 精确绑定，或为同一项目、Role 和 Session 发起者设置 `roleId` 备用绑定；精确 Task/Session 绑定优先。`runtime.roleSkills` 按项目和 Role 列出 `.agents/skills/<name>/SKILL.md`，未列时默认项目业务 skill。受管首包给出职责修订和 skill 的服务源码 commit/hash 固定读取入口；首次承接、版本变化或上下文不可用时读取，普通接续只核引用，不重复加载全文。首包和每个消息 Turn 的职责修订都是该 Session 生效的版本：修订待定（candidate、deferred）期间仍指向此前接受的那一版。职责说明通知（“职责说明 · 第 N 版”）带职责、目标、负责范围、什么时候做、用到的输入、可以改的、做法、交付、交接边界和回看日，末行给出本版固定原文的读取命令；依据、备选、基线与退出条件留在修订里，供决定和回看用。准备状态会报告当前服务是否有对应 grant、可信 CLI、Role actor、项目工作目录及 skill。新增 grant 或 CLI 绑定仍须按[本机运行](local-run.md)部署配置，旧的 Session 专用绑定继续有效。原生联系 Lead 的能力须在实际宿主验证；Task discussion 可留问题，保存消息不证明 Lead 已收到。

#### 编制所需私有配置清单（`session prepare` 缺项时）

给一个 Role 新建受管 Session，除了 Role 已接受试行，还要这些私有配置同时到位。缺哪一项，`session prepare` 返回 `status=blocked`，`missing` 里是代码，**`missingDetails` 逐项写明要设的配置项、可复制的修法和何时生效**（旧服务只给代码时，CLI 用同一份提示在本地补出）。

| 配置项（私有 integrations 文件，除注明外） | 作用 | `missing` 里的代码 | 改动何时生效 |
| --- | --- | --- | --- |
| auth 身份文件 | 该 Role 的业务身份存在，并至少有一类本项目的任务、文档或 Session 写权限 | `role_actor`（身份无写权限时） | `session prepare` 每次重读；新增 HTTP 令牌仍须重启才被服务认可 |
| `runtime.enabled` | 服务启动时已启用运行时 | `runtime_unavailable` | 只在服务启动时读，改后重启 |
| `runtime.grants` | 该 Session 的执行授权：项目、Session 身份、Role、授权范围、工作目录；全权限、never | `runtime_grant`、`model_not_authorized` | 授权匹配每次重读；新增的工作目录与模型只在服务启动时登记，要重启（见[运行接线手册 §6](runtime-operations.md#6-受管-session-编制所需配置)） |
| `runtime.grants[].cwd` | 工作区：须是规范绝对路径（与 realpath 一致），请求的 cwd 与之相同 | `cwd` | 启动时登记，新增目录要重启 |
| `runtime.materialCli` | Role 级 CLI 绑定：`{projectId, roleId, sessionActorId, cliActorId, command}`；`sessionActorId` 是调用 `session prepare` 的身份，`command` 是该业务身份 CLI 包装脚本的绝对路径，**只能含字母、数字和 `_ . / -`**（可再带一个以空格分隔的绝对路径参数）；含 `@`、`+`、空格等其他字符的路径会在预检里被直接判为不可用（`material_cli_incompatible`，不会去运行它），看起来像“CLI 太旧”，换到符合的路径即可 | `material_cli`、`material_cli_incompatible` | 每次重读 |
| `residentQueue.roleActors` | Role → 业务身份映射：`{projectId, roleId, actorId}`；`actorId` 必须等于上一行**Role 级**条目的 `cliActorId`；Session 有自己按 `sessionId` 精确的 `materialCli` 条目时，`session prepare` 按那一条判断，不要求等于这里（见下） | **`role_actor`**（没有这一项）、`material_cli_actor_mismatch`（Session 没有自己的精确绑定，Role 级条目与这里不一致） | 每次重读，**不需要重启** |
| `residentQueue.enabled` | 为 `true`，上一行才被采用 | `role_actor` | 每次重读 |
| `sessionMessages.enabled` | 启用普通消息。服务根据项目中枢身份和未关闭任务的参与关系核对通路 | 发送时检查 | 每次重读 |
| `sessionMessages.grants` | 为具体发送者和目标会话补充消息授权。Hub 身份须登记该目标的 `senderKind: "hub"`。项目现行 `team.yml` 写了 `channels` 时改由它给出，这里同项目的条目不生效（`directInputs.grants` 同理；`leaderResultNotices.targets` 由 `notices` 给出；`residentQueue.roleActors` 只替换成员表能定的职责：一个成员身份的，或共用职责里标了 `primary: true` 的那位） | 发送和派发时检查 | 每次重读；`team.yml` 改动 5 秒内生效 |
| `runtime.roleSkills` | Role 的业务 skill 路径；缺省为项目业务 skill。职责的 `role.yml` 写了 `skills` 时改由它给出（`runtime.grants` 的模型列表同理由 `runtime.models` 给出） | `role_skill` | 每次重读；`role.yml` 设定 5 秒内生效 |

`role_actor` 一个代码对应三种情形，`missingDetails` 会说清是哪一种：`residentQueue` 未启用；已启用但没有这个 Role 的映射（要加 `{"projectId":"<项目>","roleId":"<Role>","actorId":"<业务身份>"}`）；有映射但该 `actorId` 在身份文件里对本项目没有任务、文档或 Session 写权限。以上“每次重读”按代码核对（`apps/coordinator/src/parts/roles.ts` 的 `sessionPreparation` 每次调用都重读 integrations 与身份文件），未在运行中的实例上逐项验证；仍以所连服务的实际回读为准。

Leader、需求身份和项目所有者可以双向联系项目会话。系统调度、定时和结果通知身份可以向项目会话发消息。私有 integrations 的 `projectOwners` 按 `projectId` 指定一名已登记的本地人类 `actorId`。

**“就绪”不能只看准备检查。** 新 Session 必须成功处理过一条真实消息，并把约定的唯一标记回给 Leader；两个方向都用 `work message` 与 `work status ... --message` 读回 processing、原生 Turn 和回复后才可报告。准备检查通过、配置缺项为空、`runtime_session.state=ready`、发送返回 `applied` 或消息已保存都不算。最小演练步骤见[运行接线手册](runtime-operations.md#6-受管-session-编制所需配置)。

**换路径后先实跑一次。** 换 Role、换验收者或换 Session 后，新的路径必须先实际跑通一次才算落地：第一次派单要真的开出 Run，或新 Session 真的处理过一条消息。换验收者时，新的验收安排也要真正送达并由接收 Session 处理；只改配置、只换绑定、只保存一条分派记录或只在文档里写计划，都不算。保留 Run 或消息 ID、实际处理结果与读回证据，作为新路径可用的对照记录。

身份文件里凭据的 `extraCommands` 只用来开放 `document.archive` 与 `document.restore`，与 `permissions` 分开：有它的身份在本项目有 write 即可对应归档或恢复，不能 `task.start`、`task.close`。存成文档的规矩除外：单有它撤不下、也恢复不了，见[规矩当文档存](../architecture/contracts.md#规矩当文档存)。改身份文件后须重启服务。

**为什么 `runtime.materialCli` 与 `residentQueue.roleActors` 都要写。** 评估结论：现在不合并。两处不是同一个取值：`roleActors` 是“项目 × Role → 业务身份”，常驻队列、协作授权、消息连接器和队列绑定都读它；`materialCli` 是“项目 ×（Session 或 Role）× Session 身份 → CLI 身份 + 命令路径”，可细到 Session 或 Task，只有启用运行时才有意义。Role 级条目里二者的身份必须相同，服务用 `material_cli_actor_mismatch` 检查，所以重复的是书写成本，不是两个可以不同的事实。**同一 Role 下用独立身份签字的 Session**（如验收 Session）写一条按 `sessionId` 精确的 `materialCli`（`sessionActorId` 是调用 `session prepare` 的身份，`cliActorId` 是它自己的业务身份）：`session prepare` 这时按这条精确绑定判断，不再要求等于 `roleActors`，读回的 `config.materialCli.actorId` 就是它签字的身份，与 Session 队伍解析收件人的规则一致（精确绑定优先，Role 级只在 Role 只有一个 Session 时使用）。精确绑定指向的身份必须是本项目当前可写至少一类任务、文档或 Session 对象，否则报 `material_cli_actor_not_writer`；没有精确绑定时仍按 Role 级检查。`roleActors` 仍须有这个 Role 的项（`role_actor`）。合并的风险：要迁移私有配置；Session/Task 级覆盖会丢；只走队列、没有 `materialCli` 的 Role 仍需要 `roleActors`；由一处推导另一处，会让“谁能以这个 Role 行事”的授权隐含进 CLI 配置。较小的后续做法（本轮未做）：加载配置时二者不一致就一次性报错，或 Role 级 `materialCli.cliActorId` 缺省取 `roleActors` 的 `actorId`（向后兼容）。

Role 的运行时与 skill 用 `role runtime show ROLE_UUID --project UUID` 实时读取。结果包括绑定修订（未绑定时为将采用的默认运行时）、按来源分组的 skill 与是否加载、加载方式（运行时原生、Role 上下文或不加载）、单独加入却没找到的名称、插件、MCP，以及这些内容由运行时列出、最近一次 Claude Turn 报告还是按文件推断。项目审阅者用 `role runtime set ROLE_UUID --project UUID --reason TEXT` 修改，可选 `--provider codex|claude`（只在首次绑定时有意义）、`--project-skills on|off`、`--personal on|off`、`--builtin on|off`、`--add NAMES|none` 与 `--remove NAMES|none`；未给的项沿用当前值。CLI 先读当前修订，以带回执的 `role.runtime.set` CAS 命令提交，再返回回读；冲突时重新读取，结果未知时按原 operation 对账。Role 首次绑定后不能换成另一种运行时；另一运行时仍有未关闭 Session 时不能绑定。未绑定的 Role 在首个 Session 预留时按服务默认运行时自动绑定。选择在下一个 Turn 生效，只决定模型上下文，不是安全边界。配置与发现规则见[本机运行](local-run.md)。

准备状态须同时核实际 Session 的 full/never 配置、执行配置激活、恢复门及业务 CLI actor 与队列 Role actor 一致；仅有新 grant 不代表旧 Session 已可接任务。状态响应列出缺项和原恢复状态，不会静默修订旧执行配置。固定版 skill 的响应也列出它直接引用的 `references/*.md` 和仓库 `docs/**/*.md` 的同提交 hash 与按需读取命令；读取其中一份时再返回它的直接子引用。需要这些方法时沿返回的命令逐层读取，避免从 Session 的旧工作区取得另一版本。路径必须从该 skill 出发逐层链接，深度和单层数量有界，循环引用不继续展开。项目业务 skill 的 `references/writing.md`、`ordinary-handoff.md`、`results.md` 分别供 Lead 写任务、普通 Session 接手和成果写作；这些方法入口不替代本节的身份、固定版本和恢复合同。

从仓库运行 `npm run --silent cli -- help` 查看**当前构建实际支持**的语法；`command types`、`command schema TYPE` 列出通用命令及其校验结构；`request types`、`request schema NAME` 列出专用请求、嵌套必填字段和枚举。不要按文档中的例子猜一个服务器不存在的命令。`--help`、`id`、schema/type 查询无需凭据；业务读取与写入需要 `EVOLOOP_API_URL`、`EVOLOOP_TOKEN`，可用 `EVOLOOP_PROJECT` 指定默认项目。**经 Hub 使用项目（H1 PR3，本 PR 合入后才算已合入）：** 把 `EVOLOOP_API_URL` 指向 Hub，`EVOLOOP_TOKEN` 换成该账号的个人令牌或服务身份令牌，其余用法不变——CLI 读 `/api/session`（Hub 自己回答，带可到达的 `projectIds`）绑定意图，其余请求由 Hub 按项目转发到项目所在的机器；结果与直连一致，权限由 Hub 的成员权限（三类、Session 列表）与机器上的 coordinator 共同决定，操作记录的 `actor` 是该账号或服务身份。Hub 不转发流式事件接口。机器自己的 Agent 团队仍用本机令牌走 `127.0.0.1`，不经 Hub。`evoloop machine join|status|leave` 是这台机器与 Hub 之间的命令，不需要 coordinator 令牌，见[本机运行](local-run.md#hub-与机器加入)。令牌通过私有环境变量提供，不写入命令行参数、JSON 请求文件或公开日志；承载配置的本机文件应在仓库外或明确被 Git 忽略。

```sh
npm run --silent cli -- help
npm run --silent cli -- session
npm run --silent cli -- list tasks --project "$PROJECT_ID" --limit 20
npm run --silent cli -- list documents --project "$PROJECT_ID" --kind brief --search "每日简报" --limit 20
npm run --silent cli -- task "$TASK_ID" --project "$PROJECT_ID"
npm run --silent cli -- context "$TASK_ID" --project "$PROJECT_ID"
npm run --silent cli -- command schema task.create
```

`list documents` 按当前修订时间倒序返回（`daily_report` 例外，见下）（每行带 `updatedAt`），翻页用返回的不透明 `nextCursor`（不是文档编号，原样传回 `--cursor`）。`--kind` 取 `task`、`issue`、`spec`、`discussion`、`report`、`organization_review`、`brief`（简报），或四个不是类型的筛选：`daily_report`（写了是哪一天的日报，按那一天从新到旧）、`delivery_report`（被某项任务的交付当作产物，写了日期的日报除外）、`other_report`（类型为 report，两样都不是）、`unkinded`（保存时没写种类，也不是哪项任务的交付）；`--status` 取 `draft`、`published`、`archived`、`active`（未归档）；`--search` 是标题包含的文字，覆盖全部文档。写日报：`document.create` 的 `kind` 填 `report`，`reportDay` 填那一天，比如 `"2026-12-25"`；已有的用 `document.reportDay.set` 补。用新类型保存：`document.create` 的 `kind` 填 `brief`；不存在的类型在本地和服务端都被拒绝。

`task UUID --history` 展示已保存的真实修订及当时状态；`document UUID --revision UUID`、`original DOCUMENT_UUID --revision UUID [--out NEW_DIRECTORY]` 指向固定原件。`context` 应带回 Task 的封存依据及可读来源，并明确 `complete` 或逐项 `partial`；总读取预算为 16 MiB，超限时列出未读固定 ID，可按其修订逐项调用 `original`。来源失败时不可把最近版本猜作任务依据。HTML 与资源包导出只进入调用者指定的私有**新目录**，其父目录须已存在；可放在仓库外，或明确被 Git 忽略的本机目录，不公开原件。对于运行、负责人讨论、日程等，按 `list`/`read` 的实际帮助读取。普通 `get /api/...` 保留为同源只读兼容入口。

新队列 Run 使用 `evoloop-run-v2` 固定 input：只记录 Task/Basis 修订、当前 Task 通道、续接回答的 Document 修订及旧 Run 的 ID/hash。实际原生首包是 `evoloop-markdown-v2` Markdown，含标题、Lead 正文开头的短目的、唯一带 hash 的 `handoff RUN_UUID --project UUID --hash SHA256` 命令、本轮变化与 Task 通道。先用同一配置的 CLI 核 `session` 身份，再执行该命令；它核完整 Run input hash、收件 actor、固定 Task/Basis，返回有界正文开头、完整验收、范围/边界摘录和材料目录。较长 Task 正文仍以目录中的固定主 Document 按 UTF-8 页读取，回答正文、HTML、图片按固定修订和 hash 单独取用。首读若标 `contentComplete:false`、`introductionTruncated:true` 或 `boundarySectionsTruncated:true`，按 `fullContentCommand` 读取尚未覆盖的原文，不能把摘录或目录冒称已读完整 Task。目录里示意性的 `evoloop` 前缀须替换成首包中绑定的 CLI 命令。`run-input` 仍可精确读取 v2 原始结构用于恢复与核账，不必作为新 Run 的第二次强制全文读取。

接续与失败重试只在固定业务输入相同的情况下自动继承 `change.answeredQuestions` 回答引用；Task 改版后旧回答留在历史，新 Run 只带本轮明确选用的回答。`previousRun` 的 ID、Task 修订和 inputHash 均来自同一个实际 Run。若链条起于旧 v1 指令，`change.requiredLegacyInput` 给出原 Run 的精确 ID/hash 和 `readSubcommand`；把它接在原生首包绑定的同一个绝对 CLI 命令后执行，导出到新私有文件并核原文，再行动。当前 Task 固定修订的后续变更仍决定本轮范围。没有旧来源时，新 v2 不强制读上一 Run 全文。

升级运行服务前，先在**拟发布的配置和构建**上执行 `npm run build:packages`。本机已核的私有 wrapper 由各自 manifest 固定 CLI checkout/head、文件哈希与原 auth 文件哈希；发布者须为每个绑定准备指向合并后新构建的 manifest，重新核文件哈希，保留原 `authPath`/`authSha256`、actor、收据目录和其他授权配置，不改正在服务的 manifest。拟发布的 integrations 配置须保留全部现有 `runtime.materialCli`、grants 和 roleActors，不能只从旧模板复制部分绑定。然后执行 `node scripts/check-material-cli-capability.mjs /ABSOLUTE/PATH/TO/successor-integrations.json`；脚本逐一执行配置中的实际命令，核 `help` 支持 `handoff`，并核 `session` 返回的 actor、项目和读取权限，不打印令牌。全部显示 ready 后才开放新派发。不要仅因新服务源码含 `handoff` 就认为私有 wrapper 已升级。运行时对每个新 v2 Run 还会在原生 Turn 启动前重复能力与身份预检；不兼容记 `CLI_HANDOFF_UNAVAILABLE`、`modelStarted:false`，保留原 Run，按正式恢复流程处理。旧 v1 Run 继续走原读取路径。

旧 Run 的 `evoloop-lightweight-v1` 首包只含固定 ID、短预览、资料摘要与目录路径；不会复制 HTML 原文或图片。**行动前总要读取并核验本 Run 完整的授权指令**：短指令原样放在 `runInstructionExactInline`；若首包给出 `runInstructionRead.command`，它已带精确配置的 Session CLI 入口，可直接执行并导出完整原文。它保留队列续做时的已答问题、重试说明与当前 Task 沟通通道，清洗过的预览不能替代原文。需要逐页读取时用 `cliBootstrap.command` 接 `run-input RUN_UUID --project PROJECT_UUID --hash INPUT_SHA256 --cursor BYTE --limit 1..8192`，整份导出时 CLI 核完整 SHA-256。CLI 入口由运行配置的 `runtime.materialCli` 精确绑定项目、Session、Session 发起者与该 Run 沟通通道的真实接收者；同一 Session 可复用入口，`taskId` 仅用于需要独立 CLI 的任务覆盖（受管 worker 则使用 broker 的原身份）；先用 CLI `session` 核 `cliBootstrap.actorId`。命令使用绝对可执行文件路径（脚本也使用绝对路径），派发前核文件存在与可执行位；Task／Run 正文里的路径不会成为授权入口。需要按需读取资料却没有绑定入口时，派发前保存 `CLI_ENTRY_UNAVAILABLE`，不要求执行者搜磁盘或找令牌。随后用已配置 CLI 执行 `materials TASK_UUID --project PROJECT_UUID --revision TASK_REVISION_UUID` 读取固定目录；目录里示意性的 `evoloop` 前缀须替换为 `cliBootstrap.command`，再按 `nextCursor` 分页读取正文并单件核验、导出所需图片。目录列出固定外部引用及原有读取命令；仍须按读取结果核对修订与 hash。短预览若标记截断，另读确切 Task 修订的完整验收。`Run.inputHash` 仍是原 Run 指令的 hash；派发事件另记录实际原生首包的协议、SHA-256 和字节数。派发前检查失败会以 `evoloop-preflight-v1` 记录安全错误代码、来源、大小（适用时）、`modelStarted:false` 和下一步；按原 Run 与事件核对，未知派发不得自行重发。

当前 todo Task 尚无 basis 时，`context` 另列 `observedPlanningCandidates`：关联过程文档当时已发布、已采纳的修订、hash、来源 Task 修订与固定原件路径。`planningObservedAtUtc` 记录观察时间；这些指针尚未封存，也不表示本次命令读过候选正文。按指针读取精确 `original`；采纳版改变后旧候选可能失效，应重新观察并说明变化。未发布、归档、超限或不可发现的关联材料会明确列为 partial。历史 `--revision` 与已封存 context 沿用自己的依据，不混入当前候选。此只读发现不启动 Task，也不要求启用自动执行；受管 worker 中仅认知职责可在已授权 Goal/Stage 范围查询。

创建任务时，`task.create.affectsInterface` 填 `true` 或 `false`，并照常选择任务类型。`task.create.method` 写这一类事的方法 skill 名（`get /api/projects/PROJECT/task-methods` 可列出），没做过写 `new`；写了读不到的名字返回 `TASK_METHOD_UNKNOWN`。申报改变界面时，先导入并发布含 `current/` 当前截图与 `target/` 目标图的文档（目标也可以是入口为 `target.html` 的静态原型），把文档放入 `documentIds`。看到 `TASK_VISUAL_EVIDENCE_REQUIRED` 时按消息补齐相应一侧；普通修订省略材料即可保留当时的固定图。申报改变界面的任务，`method` 写 `method-prototype-ui`；写别的方法，`parts` 里要有画稿（`method-change-software` 会自动带上，由流转接走的任务除外，那种只能写 `method-prototype-ui`）。创建时、把任务改成界面任务时、改方法或 `parts` 时都会检查，两样都没有返回 `TASK_INTERFACE_METHOD_REQUIRED`。创建时被拒，任务没有建出来，不能对它 `task.update`：在原 `task.create` 文件里补上 `method: method-prototype-ui`，换一个新的 `operationId` 重新提交。改成界面任务或换方法时被拒，用 `task.update` 写上这个方法，已开工的先 `task.reopen`。规则之前建的、还没有方法的界面任务，不碰方法和界面申报的修订照常通过；要给它补方法，和别的换方法一样先退回待办（方法属于任务输入，已开工的 Run 换了输入就交不上）。

## 试一试会不会

看一个职责或会话有没有这份活需要的能力，没有就看怎么补；判断不对可以手动再试。规则见[开工前试能力](../architecture/session-runtime.md#开工前试能力)。

```bash
evoloop capability show --project "$PROJECT" --session "$SESSION" --task "$TASK"
evoloop capability try --project "$PROJECT" --session "$SESSION" --task "$TASK" --until-done
evoloop capability try see-images,open-pages --project "$PROJECT" --role "$ROLE"
evoloop capability history --project "$PROJECT" --role "$ROLE"
```

- `show`：`items` 里每项的 `state` 是 `has`（试出来有）、`lacks`（试出来没有；`result.countsUntil` 是算到什么时候，过后回到 `untried`，有活要它就自动再试）、`unsure`（暂时试不了，原因在 `result.reason`）、`untried`（没试过，或上次的“没有”过期了）、`trying`。缺东西时 `waysOut` 是最多四条路，`others` 是试出来都有的别的会话。
- `try`：要 `management` 决定权，会真的开一个 Turn、花额度。不写试哪几项，就试职责和任务写的那些。加 `--until-done` 等到结束，不加就立刻返回，之后用 `capability trial 编号` 看。`waitingFor` 写着它在等什么。`note` 写着这里看不出的一件事：“有”也可能是网关换上的替身模型试出来的，活会照派。
- 任务要什么写在 `task.create`、`task.update` 的 `needs`，职责要什么写在 `role.yml` 的 `needs`，可选 `edit-code`、`run-commands`、`see-images`、`open-pages`、`ask-in-turn`。写了就会查：缺了不派（`CAPABILITY_LACKING`），没试过不能直接派（`CAPABILITY_UNTRIED`），但可以排进会话队伍，轮到时自己试。
- 只给 `--task` 时，看这项任务现在在谁手里。`retry` 是试不成几次、下次什么时候试。

## 用 YAML 定义职责并点名派单

把分工放进版本控制时，先区分两份文件。Role 写清谁长期负责什么，Team 把已获批的职责落实到具体账号、会话和有方向的通信规则。两个群可以共享一个职责，各用自己的签署账号与 Session。

[![职责文件先经过离线校验和试行决定，再把已核实的成员编入团队，最后按固定版本派单](../assets/team-manifests.png)](../assets/team-manifests.html)

[打开交互图](../assets/team-manifests.html) · [Archify 图源](../assets/team-manifests.workflow.json)

### 先预览，再提交

在仓库根目录构建后可以直接试前两条，无需登录。示例里的标识、证据和日期都是演练数据。真实文件放在私有位置，换成自己的项目、首个未结束的 Task、已核实的证据及试行期内的未来回看日。

```sh
node apps/cli/dist/main.js role plan examples/agency/role.yml
node apps/cli/dist/main.js team plan examples/agency/team.yml
```

两条都返回 `intent` 和原文件字节的 `hash`。只接受一个不超过 256 KiB 的普通 YAML 文档，拒绝重名键、锚点、别名、标签、未知字段和重复的成员身份。预览只做本地校验，不查询当前角色、日期、版本或权限。文件内容会进入预览和写入回执，不能放口令或群聊原文。

1. 用 `role plan "$ROLE_FILE"` 阅读实际意图。新职责填 `expectedVersion: 0`，对应 `role.propose`。改版填当前正整数版本和 `reason`，对应 `role.revise`，仍须重新决定。完整字段见 `command schema role.propose`。工作台职责页“原文 → YAML”导出的就是这种文件：内容是现在生效的一版，`expectedVersion` 是职责的当前版本，`reason` 留空待填。页里“用 YAML 提修订”按同样的规则读文件，再核对版本、修订理由、首项任务未关、回看日在试行期内，然后发 `role.revise`；接受仍是另一次 `role.decide`，页面不执行 `team apply`。
   同一份 `role.yml` 可以在顶层再写 `skills`（业务 skill 名）、`can`（工程动作类别）、`runtime`（`provider`、`models`）、`needs`（这个职责的活需要的能力）和 `settingsVersion`（这些设定的当前版本，新写为 0）。写了它们，`role plan` 另返回 `settingsIntent`（`role.settings.configure`），`role apply` 在职责命令之后再提交它；职责文字没改、只改设定时用 `role apply --settings-only`，不追加职责修订。`evoloop role settings --project "$PROJECT"` 读回每个职责的现行设定。身份和令牌不写在这里。
2. 核对项目和摘要后用下列第一条提交。有决定权的人另用 `role.decide` 决定试行。已有可用职责只需复用。准备受管会话见[准备或复用受管 Session](#准备或复用受管-session)。
3. 用 `team show` 读现行版本，无记录时从 0 开始。为点名交接填写成员名、职责和实际业务签署者。用 `team plan "$TEAM_FILE"` 预览后执行第二条，再读回。更新替换点名目录。旧成员路由和职责路由均已废弃。要用清单代替私有文件里的消息授权和通知收件人，再写 `channels`（谁能直接发给谁、能不能插话）和 `notices`（通知包发给谁、只送立即级还是全部），示例见 `examples/agency/team.yml`。见[团队通信和点名交接](../architecture/contracts.md#团队通信和点名交接)。

```sh
evoloop role apply "$ROLE_FILE" --project "$PROJECT" --hash "$ROLE_HASH"
evoloop team apply "$TEAM_FILE" --project "$PROJECT" --hash "$TEAM_HASH"
evoloop team show --project "$PROJECT"
```

### 用 YAML 写流转

Flow 写一种工作交付后排给谁检查、没通过回给谁、多久没人开工找统筹。步骤里写团队成员名，所以先 `team apply`，再写 Flow。示例在 `examples/flows/`，格式和校验规则见[流转合同](../architecture/contracts.md#流转-flow)。

```sh
node apps/cli/dist/main.js flow plan examples/flows/dev-team.flow.yml
evoloop flow plan "$FLOW_FILE" --project "$PROJECT"
evoloop flow apply "$FLOW_FILE" --project "$PROJECT" --hash "$FLOW_HASH"
evoloop flow show --project "$PROJECT"
```

1. 不带 `--project` 的 `flow plan` 只做本地校验，和 role、team 同一套：一个普通 YAML 文档，拒绝重名键、锚点、别名、标签和未知字段，返回 `flow.configure` 意图和原文件的 `hash`。
2. 带 `--project` 时还读当前团队和现行 Flow，指出步骤引用了不存在或没绑会话的成员、和别的 Flow 认领了同一种任务。有问题时以退出码 2 列出，不写入。
3. `expectedVersion` 填这个名字的当前版本，新名字填 0。`flow apply` 核对项目和摘要后提交，服务再按同样规则核一遍。改版后用 `flow show` 读回。

写好以后，带 `kind`、不写验收人的新 Task 会固定这份 Flow；写了验收人、而验收人正是第一个检查步里某个成员的身份（验收对象 `named_agent`、`business_session` 或不写）的新 Task 也固定，原来写的记在 Task 详情的 `proposal.flowAdoptedFrom`；那个身份在团队里没有绑定 Session 的席位时不接管。以后 `task update` 再写同样的原值不会解除固定；写了别的验收人或验收对象才解除，那一版的 `proposal.flowReleasedFrom` 写着离开的流转。固定后的交付不能再人工安排验收（`ACCEPTANCE_FLOW_DISPATCHED`）。交付后每个检查步同时排一项，进检查人自己的 Session；任何一位记了没用上，作者队伍里多一条返工；每一步都记了用上才能关闭；超过 `escalate.notStarted` 没开工、同一条判据被打回 `sameConditionFailed` 次、来回 `roundTrips` 轮，Leader 各收到一条立即通知，活本身不经过它。发件身份在协调器私有配置里按项目写一次：

```json
{ "flowCheckSenders": [{ "projectId": "00000000-0000-4000-8000-000000000001", "sender": "acceptance-dispatcher" }] }
```

不写时用这个项目 `automaticAcceptance` 的发件人，再没有就用 Leader 通知的发件人。发件身份的授权要求和[交付自动排入独立验收](#交付自动排入独立验收)相同。

架构这一步可以只对点名的任务存在、按结论判：

```yaml
checks:
  - { id: check, to: [check, check-2], required: true }
  - { id: review, to: [architecture], required: true, when: nominated, accept: verdict }
```

统筹或需求发一条带 Task 的消息，里面单独一行写 `要求架构审核 <仓库>#<PR>`，就是点名，点名前后交付都行；说明写在别的行。这一行写错或没带 Task 会被拒收 `INVALID_REVIEW_NOMINATION`，照错误里的写法重发。架构在被审交付上记观察时加 `verdict`：`pass`（`result: used`）、`changes` 或 `reject`（`result: failed`，返工回作者）、`owner`（`result: notUsed`，不返工，统筹收一条立即通知）。命令是 `command run FILE`，文件写 `type: observation.record`、`projectId`、新 `operationId`、`taskId`、`deliveryId`、`observer`（架构席自己的身份）、`observerKind: agent`、`result`、`verdict`、`evidence`、`reason`；`work acceptance` 只给声明的验收人出模板，架构席照这个格式自己写，完整示例见[合并前架构审核](merge-architecture-review.md#在被审交付上记结论迁移-184-起推荐)。结论跟交付的提交走：返工以后的新提交要重新给结论，已经有结论的提交不再排。以前在自己交付里写结论行（`架构审核 <仓库>#<PR> <Task> <提交> <结论>`）的做法照样算数。规则见[流转合同](../architecture/contracts.md#流转-flow)。

### 用一个目录组成团队

一个团队的全部 YAML 放进一个目录：`roles/*.role.yml`（职责文字和 `skills`、`can`、`runtime`、`needs`）、`team.yml`（成员、`channels`、`notices`）、`flows/*.flow.yml`。两份完整示例在 `examples/teams/`：`evoloop-dev`（开发团队的席位）和 `tokentoearn-ops`（运营团队，群助手只在自己的任务里说话，Leader 只收立即通知、其余进每日汇总）。

```sh
evoloop project plan "$DIR" --project "$PROJECT" [--create-operation "$CREATE_OP"]
evoloop project apply "$DIR" --project "$PROJECT" --hash "$PROJECT_HASH" [--create-operation "$CREATE_OP"]
```

1. `project plan` 逐个读文件（同 role、team、flow 的单文件规则，目录里只能有这三种文件和 `.md`），再读项目现状，核对文件之间和文件与项目之间：每个成员的职责在目录或项目里；每个 Flow 步骤是绑了 Session 的成员；没有两份 Flow 认领同一种任务；通知收件人是成员；写了 `channels` 时每个有 Session 的成员都能被找到（在某条通道、组带来的线、某个 Flow 步骤或是通知收件人）。有问题以退出码 2 列出，不写入。
2. 没问题时返回一份合并的对照（每个职责、职责设定、团队、每份 Flow 是新建、修改还是不变，改了哪些字段）、要执行的步骤和一个 `hash`。团队文件写了 `squads` 时多一项 `squads`，用平常话写出谁带谁、组长能定什么、什么事到谁那里（`team plan` 也有）。`hash` 覆盖所有文件的字节和项目现有的版本：文件改了，或计划之后项目里有人改了职责、设定、团队或 Flow，`apply` 就拒绝，重新 `plan`。
3. 文件里的 `expectedVersion` 在目录模式下不用：版本取计划时读到的现状。职责已存在且文字有变就 `role.revise`（用文件的 `reason`，没有就写“从项目目录应用”），没变就跳过；设定、团队、Flow 同理，没变不写。Lead 是引导出来的，没有 `firstTaskId`，它的文字改了也照样 `role.revise`，不用补首 Task；单文件 `role plan` 时写当前版本和 `reason` 即可。这种不写 `firstTaskId` 的修订必须保持 `templateKey: lead`、`roleClass: system`，计划时就拒绝。
4. `project apply` 按依赖顺序执行：职责和它的设定，然后团队，然后 Flow；遇到第一个被拒的步骤就停，告诉你已执行了哪些、停在哪一步、为什么。
5. 空项目要分几轮，中间几步故意不在 YAML 里：
   - 第一轮：没有 `firstTaskId` 的职责是项目的第一个职责（Lead），用 `role.bootstrap`，要 `--create-operation` 传 `project.create` 的操作 ID，并在证据里引用 `project:<项目>`。其他职责要引用一个未完成的首个 Task，而 Task 要有负责职责，所以这一轮停在第一个 `role.propose`。
   - 建首个 Task（负责职责为 Lead，ID 用文件里的 `firstTaskId`），再 `plan`、`apply`：其余职责提出并写好设定，停在 `team.configure`。
   - 有决定权的人对新职责 `role.decide`；为每个成员开身份、预留 Session（身份和令牌不进 YAML）。
   - 再一轮写入团队和 Flow。之后再 `plan`，所有项都是“不变”，没有步骤。

### 交给某个人或某个会话

以下命令使用已配置的 `EVOLOOP_PROJECT`。调度人先从 `team show` 取当前版本和确切名称，从 `task "$TASK"` 取 Task 版本。交给另一职责时，先为对方登记范围清晰的 Task，在正文中写回原案引用、允许使用的材料、交付证据和验收人。原案仍由原负责人跟进。

```sh
evoloop work assign "$TASK" --to "$NAME" --task-version "$TASK_VERSION" --team-version "$TEAM_VERSION" --reason "按授权范围复核，回填结果和依据"
evoloop work task "$TASK" --brief
```

- 有 Session 的成员进入该会话队伍。用 `work assignment "$TASK"` 和 `work board --brief` 核对排队、确认与运行。签署身份变化会挂起，先核对身份再安排。
- 没有 Session 的成员可在工作台“我的承接”打开任务，或用本人身份读待办，先看原 Task，再按下列路径回应。版本取最新交接的 `version`，每次动作后重读。无法执行时用 `return` 并写清缺项。原派单人撤回用 `release`，需要 Task 决定权。

```sh
evoloop work inbox
evoloop task "$TASK"
evoloop work handoff accept "$TASK" --version "$HANDOFF_VERSION" --reason "已核对范围和期限"
evoloop work handoffs "$TASK"
evoloop work handoff submit "$TASK" --version "$ACCEPTED_VERSION" --reason "$EVIDENCE"
```

接收人提交或退回后，原派单人用有 Task 决定权的身份读取 `work handoffs "$TASK"`，取最新交接版本并选择一个动作。

```sh
evoloop work handoff approve "$TASK" --version "$RESPONSE_VERSION" --reason "已核对原件"
evoloop work handoff send-back "$TASK" --version "$RESPONSE_VERSION" --condition 2 --reason "缺少第二项要求的回读记录"
```

接受后，在 Task 详情按交接的 `deliveryId` 回读交付。`technicalEvidence` 是接收人的原文，交付地址指向这段原文的固定文档修订，文档记录原任务修订及交接版本。若任务尚待开始，接受命令在同一事务中按原有开工条件启动它。接受接收人的退回说明会产生技术结果为 failed 的交付。退回重办被拒时，先用 `work handoffs "$TASK"` 回读原回应，再按[个人交接合同](../architecture/contracts.md#团队通信和点名交接)核对当前派单授权和原收件人资格。资格恢复后可重新提交。退回成功时，原收件人可在待办中读原判据和原因，再次接手并提交。

`work inbox` 列当前身份所有等着它动手的事：`items` 是未处理完的交接（形状同以前，历史按新到旧，`--limit` 和 `--cursor` 只管这一页）；`decisionRequests` 是发给本人、等本人答复的决定请求（含任务讨论里点名问本人的问题和等本人决定的职责、阶段提案）；`deliveriesToUse` 是本人作为声明消费者、还没签的交付，`acceptanceRelays` 是安排给本人的人工验收；`waiting` 给各项件数。哪一项读不到，那一项写 `state: "unread"` 和原因、件数为 `null`，不会用空列表冒充没有。合并请求和决定请求发给需求席或任何被点名答复的身份后，都在这里列出，不用再查库。交接的历史仍用 `work handoffs`。提交证据不会自动签署 Delivery 或关闭 Task。失败后按[未知结果与本地回执](#未知结果与本地回执)回查。写操作可给 `--operation UUID`，未知时保留原 ID，不能换 ID 重发。

### 示例场景中谁来跟到底

[![群助手先办当前请求并保留回告责任，调度人分出双端体验任务，常见障碍每日归并交开发，复测失败继续返工](../assets/agency-service.png)](../assets/agency-service.html)

[打开交互图](../assets/agency-service.html) · [Archify 图源](../assets/agency-service.workflow.json)

仓库 `examples/agency/README.md` 给出了从群内协助到开发复测的操作方案。图中群接入、平台读写、每日运行和对外发送需要项目另行接线与授权。导入职责和团队文件只改变职责候选及通信、交接规则。

## 登记成员显示名

接入项目时，先登记人或智能体的身份，再由有项目管理权限的成员用 `get /api/projects/PROJECT/members` 读回成员和 `nameVersion`。用 `command schema project.member.name.set` 核对输入，通过 `command run JSON_FILE` 提交 `memberId`、`displayName`、读到的版本（首次为 0）、`reason`、`projectId` 和新的 `operationId`。改名走同一个命令，传 `null` 可清除名字。每次成功写入都会留下操作者、时间、原因和修订版本。

刷新工作台即可读到新名字。未登记的成员显示其职责名和“（未登记名字）”，没有绑定职责时用身份类别。原项目在迁移时一次性登记旧工作台已有的名字。其他项目可独立为同一身份编号取名。

## 提交与核对

拿到当前版本、真实依据和权限后，用 schema 制作 JSON 文件。通用命令经 `command run JSON_FILE`（旧式 `command JSON_FILE` 兼容）提交；同一 `operationId`、行为者及同一内容可重读原回执，不同内容复用 ID 会被拒绝。修改已有对象时使用刚读到的 `expectedVersion`，遇版本冲突重读并重新判断，不能把旧意图直接改个版本重发。专用操作先看 `request types` 和 `request schema NAME`，再用 `request NAME --project UUID --file JSON_FILE [--id TARGET_UUID] [--receipt LOCAL_UUID]`；目标 ID 和是否另需本地回执 ID 由该类型帮助说明。它只分派已实现的具名 API，不是任意 POST 通道。

```sh
npm run --silent cli -- command types
npm run --silent cli -- command schema task.create
npm run --silent cli -- command run "$PRIVATE_REQUEST_FILE"
npm run --silent cli -- operation "$OPERATION_ID" --project "$PROJECT_ID"
```

工作起点可以是目标、Task、过程文档或现有材料，不要求先创建 Role 或讨论。用 `task.create` 提供清楚的 title/content/acceptance/owner，系统一次保存 Task 与主正文；`context` 即使在 todo 时也读取固定主正文。

**建任务必须选阶段。** `task.create` 要写 `stageId`，或不写 `stageId` 只写 `noStageReason`（不属于任何阶段的理由）；两样都缺或都写会被拒，信息同时写明两种选法。带阶段的 Task 仍要 `consumer`、`evidence`、`stopCondition`（缺则 `INCOMPLETE_PROPOSAL`）。日程与系列自动建的 Task 不被拒，记为“不属于阶段（日程例行）”。已有 Task 改归属用 `task.stage.set`（`taskId`、`stageId` 或 `null` 加 `noStageReason`、`reason`）：要 Task 写权限，不带 Task 版本，不增 Task 修订，待办、进行中、已交付可改，已关闭拒绝；`command schema task.stage.set` 可看字段。

普通 Task 的 `task.create.timing` 可写 UTC 约定执行时点、IANA 时区和 `none`/`daily`。也可读 `tasks/TASK_ID/timing` 后以 `task.timing.set` 的当前 Task 版本和 timing 版本设置或改时；`task.timing.stop` 只停止以后复制。`task.update.repeatScope` 默认仅本次，显式 `this_and_future` 才把本次正文修订同步为以后模板；已开始或结束的任务可通过 `task.timing.set.scope=future` 单独改以后要求。每日复制要求已打开 `scheduling.enabled`，且私有配置 `scheduling.taskTimingGrants` 里有与项目、actor 和 owner Role 匹配的授权，不必为每个 Task ID 预设范围；此前按 `task-timing:<首次Task ID>` 精确授权的系列仍可继续管理。不会借用另一日程的 grant。CLI 以当前 `command schema task.create`、`task.timing.set`、`task.timing.stop` 的实际字段为准；复制规则见[接口合同](../architecture/contracts.md#普通-task-的一次与每日复制)，授权配置与时间读取见[运行接线手册](runtime-operations.md#4-普通-task-的每日复制)。

若声明 `consumer`，须填精确匹配的消费者标识；Agent 消费者应在启动前通过 `session` 核实实际 `principal.actorId`，并确认它会亲自使用当前 Delivery、签署观察。不要填 roleId、显示名或身份解释；解释写入 `evidence` 或 `reason`。没有验收方式的旧任务，外部 human 的使用仍由有 Task 决定权限的人代签；有验收方式的，只能由真人本人签。普通业务 Task 都要求实际使用：谁验收只写 `acceptanceTarget`（`human` 指定真人本人并须写 `consumer`；`leader`、`business_session`、`named_agent` 或不写是不同于作者的智能体；`decision` 只给认知职责的研究任务，不经验收），知道具体验收者时声明 `consumer`；`consumer` 是真人就写 `"acceptanceTarget": "human"` 和 `"acceptancePurpose": "acceptance"`；只问意见写 `"opinion"`，正文最前面再写“## 请你给意见”那一段（决定、问题各一行，中间空一行，和后面的正文之间也空一行），不写他看不到在等他。本机身份文件认得出是真人的，少一样会被拒（`ACCEPTANCE_UNSIGNABLE`），照返回里的补；`task.close` 要求当前 Delivery 最新的声明消费者观察结果为 `used`，worker 完成、仅有 Delivery 或其他 actor 使用都不能替代。`command schema task.create` 和 `command schema task.update` 会显示这些字段说明。

`task.start` 校验版本与实际授权，发布主正文并封存本轮依据，进入 in_progress；没有额外规格文档也能工作。服务自动把主 Document 加入依据，显式 `basis` 只列额外固定来源，不重复主 Document。省略 `basis` 会继承并校验原有固定来源；显式 `basis: []` 才表示移除其他来源、仅保留主正文。来源已经改版时须记录适用的保留决定，或明确选择所需固定修订，不能自动换成最新版。新写入口不再使用 task.propose/judge/accept/block/defer/resume/revise；以实际 schema 为准。

若旧 Run 的封存输入缺少后来已采纳的关联报告，具 Task 决定权的身份先核清旧 Run 和当前 Task；进行中须待 Run 确定终态，再 `task.reopen`。在 todo 状态用 `command schema task.update` 读取格式，以当前版本、完整 Task 字段和理由提交显式 `basis`（仅列额外 `documentId/revisionId`），可同次新增 `documentIds` 链接；只有链接不授 worker 原件读取。重选要求 `task` 写权限和 Task 决定权，不能由受管 worker 用普通更新白名单代签。保留已被新版取代的修订时，随本次显式 `basis` 提供逐项 `retentions` 的观察采纳版和理由；单独传 retentions 会拒绝。回读新 Task 修订和 sealed Basis，再正常启动。旧 Run 仍按旧固定集合读取；已受理派发若版本过期会在启动时拒绝，不可借重选复活。

**阶段的里程碑字段（迁移 118）。** `stage.propose` 必须带 `shortName`（≤ 40 字，里程碑表里一行的名称）和 `checkMethod`（怎样算到了：谁来查、用什么样本、什么算没到），可带 `dueOn`（`YYYY-MM-DD`，省略即未定）和 `ladderKeys`（验证阶梯级别，如 `["M1","M0.5"]`）；缺必填项在入口被拒，信息写明字段名。已有阶段改这四项用 `command schema stage.milestone.set` 读格式：整组覆盖、必须写 `reason`、`expectedVersion` 是里程碑行自己的版本（从没登记过为 0，其余读 `GET /api/projects/PROJECT/stages/STAGE/milestone`，同时返回每次改动的历史）。权限分两档：阶段还是 `proposed` 时有 `task` 权限即可；阶段已接受或已回看后，改 `dueOn` 或 `checkMethod` 还要 Task 决定权，改 `shortName`、`ladderKeys` 不要；已回看的阶段不允许改 `dueOn`。`task.create` 带 `stageId` 和 todo 任务的 `task.update` 改 `stageId`（含 `null` 解除）会同时写任务归属旁表，读回用 `GET /api/projects/PROJECT/tasks/TASK/stage`（没有行即未归属）；带阶段的新任务仍要 consumer、evidence、stopCondition。

**验证阶梯。** 读回用 HTTP 的 `GET /api/projects/PROJECT/ladder`（项目读权限）：`{ available, source:{commit}, levels:[{ key, name, status, evidenceStages:[{id, shortName}] }] }`。路线图读的是**该项目登记的仓库**，不是协调器部署目录：对登记仓库用只读 `git`（不联网、不 fetch）读 `refs/remotes/origin/main`，没有就取 `refs/heads/main`，上面的 `docs/roadmap.md`，`source.commit` 写读到的提交；登记了多个仓库时按登记顺序取第一个读得到且有“阶段／要交付什么”表头的。每级的 `status` 是路线图“各阶段现在在哪”表里同级“现在的状态”的第一句；`evidenceStages` 是 `ladder_keys` 含这一级的阶段，按到期日排（没有到期日的在后），没有短名的写 deliverable 首行。没有登记仓库、仓库里没有这份文件、或没有表头，返回 `available:false, levels:[]`，这是“没有”，不是错误；仓库没有 main 分支引用或读文件出错回 409 `LADDER_UNREADABLE`（“阶梯读不到”）。路线图提交到仓库后下一次读就跟上，不用重启；裸仓库由同步更新，所以到页面的延迟等于仓库同步间隔。旧的 `/milestones` 不变。

**阶段的里程碑投影。** 读回用 HTTP 的 `GET /api/projects/PROJECT/stages/milestones`，可加 `?timeZone=Asia/Tashkent`（IANA 名；不带就用[项目的时区](runtime-operations.md#项目的时区)，项目没写用 UTC；未知名字回 400 INVALID_INPUT）；返回 `stages`（每个阶段的 `status`、`statusLabel`、`dueOn`、`tasks` 个数、`latestReview`、`inMainTable`）、`tasksNoStage`（`unowned`、`declared`）、`currentStageId` 与 `currentNote`。这是只读接口，改阶段仍用 `stage.*` 命令；旧的 `/milestones` 不变。

原 Task 关联的阶段已经回看时，`task.start` 会明确拒绝。需要同一任务承接新一轮工作，先读取 Task/阶段与 `command schema task.update`，核对正文、验收和权限，再以当前 expectedVersion、完整任务字段和理由提交 `task.update`：省略 `stageId` 保留原关联，显式 `stageId: null` 解除关联，或指定本项目的 active 阶段。显式调整要求 write＋review；实际变更限 todo，无在途或结果未知运行，新非空关联须有 consumer/evidence/stopCondition。旧阶段与旧关联保留。已确认 rejected 的启动记录不改写；范围或关联调整后的新启动是新意图，使用新 operationId，不能把它当作未知结果重试。

任务类型可选实施、调研、验证，四态为 todo/in_progress/done/cancelled。交付与约定检查默认留在进行中的原任务内，标准通过后才 close；只有明确要求的消费者或真人使用才等待对应证据。受阻或暂缓说明原因、责任与下一步，不另开状态或默认验收子 Task。需要改变执行中的正文或验收时先核清在途，再 reopen→update→start；旧交付不可自动算新一轮通过。Task 主正文不能从通用 Document 编辑入口旁路改变。Document 用途、格式、发布/归档及正文写作见[任务与过程文档](../product/tasks-and-documents.md)。

受管认知签署 waiting 且原 Run 已确认终态后，仅恢复 Loop 不会重新消费已处置来源。阻塞确已解除时，有项目 `management` 权限和决定权的控制者先查看 `command schema loop.resumeWaiting`，以当前 `expectedLoopVersion`、原 `decisionId`/`dispatchId`、解除证据 `evidenceRef` 和理由提交新意图。worker 不能自行解除；以下恢复模式只选一种。

- **固定 Issue**：同时省略 `continuation` 与 `businessRecovery`，保持原合同，要求 active Loop/Stage、无 child 或同源未知/在途派发及剩余预算；不把任意文档当作 Issue。
- **同 Task 研究接续**：原来源为本 Loop bootstrap 或已核实的同 Task 恢复链时，提供 `continuation: { kind: "same-task-study", declarationId, expectedTaskVersion }`。从当前 Task 回读版本，同时核当前有效的完整 Run 声明、原固定材料、来源授权和 reviewer；原 Task 仍为同 Goal/active Stage/认知 Role 的 in_progress，原 waiting 是该 Task 最新派发，且无 child/division/未知或在途 Run。它复用原研究 Task。
- **业务结果后的返工回看**：原 waiting 认知直接承接同 Loop 已确认终态的业务 `worker.outcome` 时，提供 `businessRecovery: { expectedTaskVersion, basisSetId }`。先通过正常任务规则把原业务 Task 准备为 todo；需要新原件时，由有权者显式重选依据并回读当前版本和 sealed basis。服务核原业务派发及其认知父派发、同 Goal/active Stage、原责任者、无后续派发或在途/未知 Run、当前业务授权及固定依据。成功只为这项原业务工作追加一次新的认知回看来源，不重用旧业务 Run，也不自动代做返工。恢复事件本身不增加原件权限；新认知按既有规则读取同 Goal/Stage 内获准 Task 的当前固定主正文、依据及获准规划候选，仍须指定明确修订并通过当前授权检查。后续业务执行者须按自己新 Run 的固定依据亲自读取，不能把认知可读当作业务执行者已经读过。

同 Task 研究与业务返工恢复可在 paused Loop 登记，仍须由有权者显式激活后才派发；stopped 拒绝。来源接纳、派发请求与开始前会再次核任务版本、依据和现行授权；登记后材料改变时先核拒绝与新状态，不偷换为新版。一个 waiting Decision 只能解除一次；同 operationId、同身份同正文仍按既有操作账回读。

成功只追加 `waiting.resumed` 因果事件并递增 Loop 版本，不改旧 Decision、拒绝记录、403 或预算。后续认知、业务返工及独立反馈按实际新 Dispatch 消耗原剩余额度；暂停、恢复登记和记录使用本身不增加额度。新 Session/Run 使用自己的 worker 身份读取固定原件，旧凭证、旧 Run 或把原文复制进提示都不能替代合法读取。恢复成功不证明返工、消费者使用或 Task 验收已经完成。

若经明确的范围与成本决定仍需增加额度，由原登记控制者先读 Loop 和 `command schema loop.extendBudget`，以当前 `expectedLoopVersion`、`expectedMaxRuns`、只比原值多 1 的 `maxRuns`、批准依据 `evidenceRef` 和理由提交。该命令要求项目 `management` 权限和决定权、Loop paused 且无未结派发或在途/未知 Run；旧上限或版本不符、跨控制者、一次加多次、减额、active/stopped 都拒绝。成功追加预算变更事件并更新 Loop 版本，原 `dispatchCount`、策略、全部失败与其他 Loop 不变，也不会激活 Loop。原 operationId 同正文回读，不自动反复增额；worker 不能自行申请或通过新 Loop 重置计数。

专用上传和引用仍用 request schema；命令只证明服务回执，不证明长期效果。当前能力见[阶段路线的当前基线](../roadmap.md#当前基线)；Task 与 Document 模型简化当时的实测见路线图历史 C5。

负责人讨论的决定使用 `discussion.decision.record`，由核心同事务追加讨论事件和所属 Document 正文；通用 `document.revise` 不会同步讨论指针。若另行编辑后返回 `DOCUMENT_CHANGED`，先核对原操作的确定拒绝，再完整回读讨论登记版与文档当前版、哈希及最新决定。经实际判断后，以新意图/新操作 ID、当前 Discussion `expectedVersion`、真实当前 `documentRevisionId` 及最新决定的 supersede 引用提交，并显式增加 `documentRecovery: { expectedDocumentVersion, reason }`。核心仅在确有失配、版本匹配且原件可核时，从当前正文追加恢复依据和本次决定；旧修订、拒绝记录及冻结输入不变。不失配时不提供恢复字段，不能直接改数据库指针。操作未知仍先按原 ID 对账，讨论及文档权威见[项目数据](../architecture/project-data.md#7-负责人讨论)；实际操作也应读取项目内业务技能的讨论指引。

外置 Wiki 相关内容 2026-12-09 暂时移出文档（DEC-065）。

## 仓库工程任务与动作交接

收到代码或正式文档任务，先以实际 `session` 身份、Task 当前版本、固定 `context` 和必要原件确认问题、预期结果、边界、验收及消费者；核对仓库当前基线和已有修改。形成与复杂度相称的方案，在隔离 worktree 完成变更与必要回归，审阅集成差异，再按[贡献流程](../../CONTRIBUTING.md#提出与完成变更)完成聚焦 PR、自审、当前 head 必要检查、独立审阅和正常合并。报告型任务没有仓库改动时说明不适用，不制造空 PR。`session`、Task owner、承载 Role、broker 身份、仓库提交者和合并者须分别核实；业务 CLI 身份不能代替 Git 或外部平台授权。

若 skill 目录、Git common dir、PR 或合并等动作超出当前执行环境/授权，留下持久的精确动作请求或现有受控交接：关联 Task/固定修订和 Run、请求者、预期有权执行者、具体动作及 repo/worktree/path/commit/PR 范围、理由、输入版本、截止/验收与当前阻塞。记录批准或拒绝、实际执行 actor、操作 ID、结果及证据；请求本身不是批准。若尚无对应业务命令，先核 `help`、`command types`、`request types` 和 schema，使用当前已授权的交接路径并明确待接续，不编造命令或声称消息已自动送达。自动审批拒绝后不换身份、借 owner 凭据、放大沙箱或关闭检查重试；结果未知先以原 ID 对账。收到实际动作回执后，原执行者须在自己的后续运行中读取，核对固定输入、产物和未完成项。

通过当前 Task 协作通道提交 `discussion.action.request` 时，`inputHash` 逐字取该通道原 Run 的 `inputHash`；补丁、正文或产物的 hash 应固定在 `detail` 报告中，不能替代 Run 输入 hash。先回读 Run、通道、报告的固定修订和 `command schema discussion.action.request`；JSON 形状通过只说明结构有效，仍须核 Run 状态、参与者、版本和来源语义。原 Run 确认终态后，若仍需工程动作，先形成新的真实 Run 与自己的通道、Run 输入 hash 和同 Run 来源的报告，再在新答复指导下形成新意图；保留旧拒绝，不由 Lead 代造 worker 签名。具体命令和动作回执仍按本节的正式工程入口处理。

`read run RUN_UUID --project UUID` 在 Run 记录旁给出 `actualView`：这一轮运行时实际报告的模型（`model`）、思考强度（`reasoningEffort`）和子代理模型（`subagentModels`），以及配置的 `configuredModel`、`configuredEffort`；没有观察到的写“未记录”，配置值不会冒充实际值。

工程回执让下一位可以复核：问题与实际改动、Task/Run/Session 及固定输入版本、commit/PR/merge commit、当前 head 的检查和失败项、固定产物链接与修订/hash、各动作真实执行者、部署状态与使用入口、已知限制及下一责任。没有发生的 PR、合并、部署或使用写为待办/未验，不能填占位符充完成。普通静态及队列 Run 的执行者按下文在运行中签 `ordinary.submit`，系统核终态后封存匹配 Delivery；broker worker 仍走下文的独立提交路径。独立消费者沿实际入口使用当前 Delivery，由声明消费者亲签观察；失败保留原观察并回原 Task 修复、重新交付和复测，新发现的独立问题才另建有来源 Task。Run 终态、Delivery、合并、部署、消费者使用和 Task close 是不同证据。同一 owned Session 的受限常驻队列见[Lead 分派、返工与再次承接](#lead-分派返工与再次承接)；本节的 `runtime.run.reserve` 是显式手动路径。以所连服务、CLI schema、现行授权和队列读回核可用范围；任意 Desktop 自动唤醒仍未验证。

### 回链：过程文档纳入了哪一页

过程 Document 的结论合入仓库正文后，在来源修订上记下它进了哪一页、哪个提交。规则见[项目数据 §5](../architecture/project-data.md#5-工作文档怎样沉淀为仓库正式文档)；文档维护中的吸收检查见[文档维护](documentation.md#吸收检查)。

1. **登记目标正文。** 用 `request reference.git-register --project PROJECT_UUID --file BODY.json`，正文含 `operationId`、`referenceId`、`repositoryId`、`path`、完整的 `commit` 和正文的 SHA-256 `contentHash`。仓库与路径须在私有配置 `repositories` 登记的只读范围内，这份登记只在服务启动时读，新增后要重启。服务从登记的根目录读出该提交的正文并核哈希，读不到就拒绝；根目录里的克隆不会自己更新，登记较新的提交前先在其中 `git fetch`。需要项目 `write`。
2. **记录决定。** 用 `request reference.formal-decide --project PROJECT_UUID --file BODY.json`，正文含 `operationId`、`decisionId`、`gitReferenceId`、来源的 `documentId` 与 `documentRevisionId`、`decision` 和 `reason`。`gitReferenceId` 填第一步的 `referenceId`。回链用 `decision: "incorporated"`，表示该修订的结论已纳入这份正文；服务要求 `documentRevisionId` 是该 Document 当前采纳的修订，否则拒绝。另两个取值 `adopted`、`rejected` 记录审阅者对这份正文的其他判断，服务只核来源与正文都存在，不判断判断本身。需要项目 `review`。

两条都先用 `request schema NAME` 核字段，回执不明时按原 operation ID 对账。回链只说明内容被整理进了哪一页，不证明来源里的每条主张都成立；来源原件保留不动。

### 普通 Run 本人提交与终态封存

先用本 Run 配置的 CLI `session` 核身份，读取固定输入和产物原件。`request schema ordinary.submit` 给出精确正文：`projectId`、原 `operationId`、独立 `submissionId`、`runId`、`taskId`、`sessionId`、`taskRevisionId`、`runInputHash`、预留的 `deliveryOperationId`，以及 `deliveryIntent` 中产物引用、修订、内容 hash、`technicalResult`、检查证据和原因。在 Run 仍有效时用 `request ordinary.submit --project UUID --file PRIVATE_JSON` 署名提交；服务从该 Run 的固定接收者校验作者，不能用请求字段指定作者，队列预留者或 Session 创建者也不能代签。旧 direct Run 若没有固定 assignment／recipient 事实，本路径明确拒绝首次提交；须由有权者核旧产物并按旧合同登记，后续新 Run 再固定接收者，不能从可变的 Session actor 猜作者。`failed`／`interrupted` 的部分成果若提交，技术结果须为 `failed`。

**Run 已完成、还没有交付记录（`RUN_COMPLETED_UNDELIVERED`）。** 本轮结束前没存下 `ordinary.submit`（例如提交被拒后没有重签），Run 进入 `completed` 后就没有封存可等。这时 `ordinary.submit`、`runtime.run.reserve`、`line.append`、`task.assignment.set` 都返回这个码，消息写明 Run 编号和原承担者。不要再开 Run、排队伍或改派：由原承担者本人用 `command schema delivery.record` 的正文补记，带 `runId`（这个 Run）、Task 当前版本 `expectedVersion`，产物引用写到修订（Document 写 `document:文档UUID@修订UUID`），`artifactRevision`、`contentHash` 与该修订一致。只有这个 Run 的固定接收者本人能这样登记，且 Run 没被叫停、没有任何签名提交；别人带这个 `runId` 登记会得到 `DELIVERY_ORIGIN_UNVERIFIED`。这样补记的来源保证比签名提交弱：它只证明登记者是固定接收者、Run 已完成、输入没变，产物和结果是 Run 之后声明的，不和 Run 的输出绑定。所以补记有这些限制：每个 Run 只能补记一次：这个 Run 已有任何 Delivery（包括被退回的那份）就拒为 `DELIVERY_RUN_ALREADY_RECORDED`，再交要按返工开新 Run（不带 `runId` 的 `delivery.record` 不在这条规则里，照旧不核来源，本规则管不到它）；评价尝试的 Run 不能补记（`DELIVERY_EVALUATION_RUN_UNSIGNED`）；产物是 Document 时，那个修订必须写于 Run 结束之前，结束时间取 Turn 落定时写下的最后一个终态 `run.status` 事件（不是 `updatedAt`，复核会改它），否则拒为 `DELIVERY_ARTIFACT_AFTER_RUN`；仓库提交、外部地址这类产物没有时间核对；登记出的 Delivery 读回带 `recordedAfterRun: true`，自动验收的派送消息会写明这一点。Task 的业务输入在这个 Run 之后改过，得到 `DELIVERY_INPUT_CHANGED`，要按新输入重新做。`TASK_ALREADY_DELIVERED` 只表示当前修订已有 Delivery，或 Run 还在进行。

**被退回的产物不能原样再交（`RESUBMIT_REJECTED_ARTIFACT`）。** `ordinary.submit` 和 `delivery.record` 都会先看同一 Task 上最近一份带 `failed` 或 `notUsed` 观察的交付：这次要交的产物指纹（`artifactRevision` 加 `contentHash`，PR 交付就是头提交）与它相同，并且从那条观察之后任务的业务输入（标题、正文、验收条件、负责人、依据等）没有变，就以这个错误码拒绝，不留交付记录，Run 状态不变。错误信息写明被退回的观察编号、所属交付、退回原因的第一句和怎么继续：按原因改了再交；认为不用改，请需求 Session 改任务的验收条件。那条观察只是没核到时同样拒绝，但写明产物还在等验收、没有被退回，由验收者对同一份交付重新登记。不拦：产物变了；观察之后任务的业务输入变了（系统开 Run 生成的同内容新修订不算）；那条观察之后又有 `used` 观察；其他 Task。只读判断，不改观察和关闭规则，也不回头处理已有交付。

**要交几样的任务（`DELIVERY_PARTS_MISSING`）。** 任务的约定里有 `parts` 时，任务输入里会写“要交的几样”。一样当主件，有 PR 的，PR 当主件；别的写进 `ordinary.submit` 的 `deliveryIntent.parts` 或 `delivery.record` 的 `parts`，`name` 照抄任务上的名字。少一样交不上，拒绝里写着缺哪一样和要填的那一行。受管 worker 的 `worker.submit` 带不了 `parts`，要交两样以上的任务用普通 Run。每一种怎么算交了，见[一件任务交几样](../architecture/contracts.md#一件任务交几样)。

**签了 `used` 却关不掉时怎样走下去。** `task.close` 只认当前任务修订上最新的、技术结果为 `passed`、约定验收者最新结论为 `used` 的交付。两种拒绝各有走法，错误信息里也写着：

- `STALE_DELIVERY`：`used` 签在旧修订的交付上（例如退回后返工没有产出新交付）。作者用 `delivery.record` 在当前修订重新登记，可以不开新 Run；验收者在新交付上登记 `used`，再关闭。同一产物因曾被退回而报 `RESUBMIT_REJECTED_ARTIFACT` 时，作者改产物，或需求把验收条件写清，形成新修订后再交。
- `TECHNICAL_CHECK_FAILED`：作者交付时自己记了 `failed`，`used` 只表示用过。缺的条件已补齐，作者在当前修订重新登记一份 `passed` 的交付并写明补了什么，验收者再登记 `used`。条件补不回来（例如错过了时点），由需求改验收条件后按新修订交付，或写明理由取消。

产物只填一个位置。项目 Document 可填 `document:DOCUMENT_UUID@REVISION_UUID`，CLI 会规范化为 `#/p/PROJECT_UUID/documents/DOCUMENT_UUID?revision=REVISION_UUID`；也可直接填该固定工作台路由或本机工作台完整 URL。`artifactRevision` 单填同一个修订 UUID，`contentHash` 填回读该修订的 SHA-256。服务在普通与受管 worker 提交事务内核项目、确切修订与 hash，拒绝缺版本、错项目、错修订及错 hash。外部 PR／网页填单个 http(s) URL，修订单填 commit／标签等单个标识；不会联网证明外部内容。既有 `repo:`／`git:` 文件引用可追溯但工作台未必能直接打开，要求收件人点击时应改用固定网页链接。PR、Git 说明和其他位置写进 `technicalEvidence`，不要把多个位置拼进 `artifactRef` 或在 `artifactRevision` 拼说明。旧 Delivery 和已经签署、尚待封存的旧意图保留原值，不由新规则猜测或回写。

**两条必写行由代码检查（Task 3797cbdd）。** `delivery.record`、`ordinary.submit` 与受管 worker 的 `worker.submit`（提交时检查，不等封存）按交付的 `contentHash` 找本项目里同 hash 的报告 Document 修订，正文没有“下次同类工作先要知道的事”一行、空着或写“待定”就拒绝（`REPORT_NEXT_TIME_LINE_REQUIRED`，信息指向 results.md，写“无”可以）。原文不是报告 Document、找不到同 hash 的修订、或只有 HTML 原件（没有可读正文）的交付不检查，只检查读到的内容。`task.create`、`schedule.create` 和启用状态的 `schedule.revise` 拒绝没有“关闭后下一步”一行、空着或写“待定”的正文（`TASK_AFTER_CLOSE_LINE_REQUIRED`，指向 DEC-052，写“无”可以）。检查在 `/api/commands` 入口、普通提交和 `worker.submit` 里，不在核心 `execute`（封存器直接写交付，所以 worker 的报告要在提交时拦）：日程到点按已有模板生成的 Task 和系统自己建的 Task 不受影响，已有 Task、交付和模板不改；只查这一行在不在，不评内容好坏。两个标签都只认中文（工作台和 Leader 的技能按它读），冒号后可以写英文；两条拒绝信息末尾都带可直接照抄的一行（如 `关闭后下一步：无`）和带内容的写法，并附一句英文说明。

**交付要引用 CI 结果时，在本轮前台等完再提交。** Run 就是本轮对话：本轮结束，Run 也就结束了，放到后台的检查（后台命令、稍后再看的轮询）不会回到这个 Run，等不到的结果不能写进交付。用前台阻塞命令等到结果，例如 `gh pr checks PR号 --watch`，五项作业都出结果后再写报告、再 `ordinary.submit`；本机测试同理。

提交交付、签署验收观察或审核结论前，按[用完当场清理](standards.md#用完当场清理)固定证据并记录最后一行。没有临时产物时写 `清理：已清；本轮无新建、已删或保留项`。

**PR 与交付文字怎么写，合并门禁才能把它们对上。** PR 描述里写完整的 Task 编号（不写缩写）；交付的 `artifactRef` 写 PR 地址，`artifactRevision` 写 40 位头提交；交付文字（`technicalEvidence` 或 `reason`）里写“#PR 号 加头提交前 8 位”，例如 `#352 975b569d`，这个头必须是交付那一刻 PR 的头：推送之后原交付不再对得上，要按新头重新交付。合并脚本为兼容旧交付仍认 8 位的 Task 前缀和至少 7 位的头提交前缀，新写的一律写完整编号和 8 位。同样的规则在 `.agents/skills/evoloop-workflow/SKILL.md` 的“Delivering a repository PR”一条和 [标准](standards.md) 的“PR 与验收怎样对上”里，三处写法一致。

请求结果未知时保留私有 receipt 和原 JSON，用 `receipts show`／`receipts reconcile` 核原 operation；只有原意图满足 CLI 重试条件时才用 `receipts retry`，不换 ID、作者或正文。提交确认只证明意图保存。执行者在本轮回读 submission 与固定报告后结束 Turn，不等待或轮询自己的 Run 终态。封存器与 Lead 在终态后用 `get /api/projects/PROJECT_UUID/ordinary-runs/RUN_UUID/submission` 读取其状态，再核 `deliveryOperationId` 与 Task Delivery；执行者下次接续时也可读回。`sealed` 须匹配同一 Run、提交作者、产物和结果。`blocked`、`unknown`、`rejected` 或无提交时记录原因并交给责任者恢复，不让 Lead 代写或据聊天末句补造结果。封存者与提交作者分别留痕；Delivery 不代消费者签使用，也不自动关闭 Task。

## 观察会话、具体接手与普通消息

构建包含 `work` 的新版 CLI 后，可按真实会话键读取统一观察；升级服务不会自动升级其他工作树中的 CLI。`work list` 返回 owned 与已登记 external 的去重目录，不能拿原生 chat UUID 代替收件 Session。完整字段、分页和当前可用能力以响应及 `help` 为准。

```sh
npm run --silent cli -- work list --project "$PROJECT_ID" --membership all --limit 20
npm run --silent cli -- work snapshot "$SESSION_KEY" --project "$PROJECT_ID"
npm run --silent cli -- work status "$SESSION_KEY" --project "$PROJECT_ID" --message "$MESSAGE_ID"
npm run --silent cli -- work history "$SESSION_KEY" --project "$PROJECT_ID" --limit 20
npm run --silent cli -- work timeline "$SESSION_KEY" --project "$PROJECT_ID" --source both --limit 25
npm run --silent cli -- work timeline "$SESSION_KEY" --project "$PROJECT_ID" --source both --cursor "$NATIVE_CURSOR" --messages-cursor "$MESSAGES_CURSOR"
npm run --silent cli -- work timeline "$SESSION_KEY" --project "$PROJECT_ID" --turn-id "$NATIVE_TURN_ID"
npm run --silent cli -- work item "$SESSION_KEY" "$NATIVE_ITEM_ID" --project "$PROJECT_ID" --turn-id "$NATIVE_TURN_ID"
npm run --silent cli -- work updates "$SESSION_KEY" --project "$PROJECT_ID" --after "$LIVE_CURSOR"
npm run --silent cli -- work updates "$SESSION_KEY" --project "$PROJECT_ID" --after "$LIVE_CURSOR" --wait-ms 10000
npm run --silent cli -- work changes "$SESSION_KEY" --project "$PROJECT_ID" --cursor "$OBSERVATION_CURSOR"
npm run --silent cli -- work assignment "$TASK_ID" --project "$PROJECT_ID" --history
npm run --silent cli -- work messages "$SESSION_KEY" --project "$PROJECT_ID" --limit 20
npm run --silent cli -- work message "$MESSAGE_ID" --project "$PROJECT_ID"
npm run --silent cli -- work send "$SESSION_KEY" --project "$PROJECT_ID" --file "$PRIVATE_UTF8_BODY"
npm run --silent cli -- work send "$SESSION_KEY" --project "$PROJECT_ID" --stdin < "$PRIVATE_UTF8_BODY"
npm run --silent cli -- work leader --project "$PROJECT_ID" --limit 50
npm run --silent cli -- work leader --project "$PROJECT_ID" --limit 50 --brief
npm run --silent cli -- work leader --project "$PROJECT_ID" --documents
npm run --silent cli -- work leader changes --project "$PROJECT_ID"
npm run --silent cli -- work leader changes --project "$PROJECT_ID" --cursor "$WORK_CHANGE_CURSOR"
npm run --silent cli -- work task "$TASK_ID" --project "$PROJECT_ID"
npm run --silent cli -- work attention --project "$PROJECT_ID" --state open --limit 50
npm run --silent cli -- work attention --project "$PROJECT_ID" --phase awaiting_publication --signal stage_overdue --waiting-on-kind publisher
npm run --silent cli -- work attention task "$TASK_ID" --project "$PROJECT_ID"
npm run --silent cli -- work attention item "$ATTENTION_ITEM_ID" --project "$PROJECT_ID"
npm run --silent cli -- work attention thresholds --project "$PROJECT_ID"
npm run --silent cli -- request schema work.plan.set
npm run --silent cli -- request schema work.dependencies.set
npm run --silent cli -- request schema work.review.set
npm run --silent cli -- request work.plan.set --project "$PROJECT_ID" --id "$TASK_ID" --file "$PRIVATE_PLAN_JSON"
npm run --silent cli -- request work.dependencies.set --project "$PROJECT_ID" --id "$TASK_ID" --file "$PRIVATE_DEPENDENCIES_JSON"
npm run --silent cli -- request work.review.set --project "$PROJECT_ID" --id "$TASK_ID" --file "$PRIVATE_REVIEW_JSON"
```

除 `work send` 外，这些都是只读查询，不唤醒模型。目录、变化、活动和版本历史的游标不可混用；改变身份、项目或筛选后重建读取位置。消息列表是正文／阻塞／回执预览，完整内容和处理答复从消息详情读取。部分结果、来源未同步和缺失资源指标须原样表达，不把 null 改成 0 或把 roleTasks 当每个会话的当前任务。`currentWork` 的来源顺序：该 Session 上仍在进行（requested、dispatching、running、unknown）的业务 Run 所执行的 Task（`relation` 为 `run`），其次是 Session 承接中的 Task，再次是分派修订等于 Task 当前修订的已分派／已接受 Task。Task 在 Run 开始后修订过，不会让仍在执行的 Run 的 Task 掉出 `currentWork`，队伍里排队的已接受 Task 也不会顶替它；它在 `assignments` 里仍按 `stale` 标出。

业务会话在同一项未关闭任务里交谈，用 `work send KEY --stdin --context-task TASK --context-revision REVISION`。服务按该任务的派单人、经办会话、验收人和当前个人交接收件人核对双方。消息记录的 `context` 保留所依据的任务和修订，开始处理前再次核对。其余工作请建任务交 Leader 安排。即时输入还要目标会话的启动或插入授权。决定请求按原命令权限处理。[通信规则](../architecture/contracts.md#团队通信和点名交接)

Agent 间发送含中文、引号或换行的正文时，用 `work send` 从私有 UTF-8 文件或 stdin 读取，不把正文拼进 shell 参数，也不要用界面自动键入转交正文。CLI 按字节严格解码 UTF-8，按服务端同样规则去掉首尾空白，拒绝空正文、无效 UTF-8、替换字符、超过 16000 字符或没有字母／数字的疑似截断正文，再提交 `session.message.post`。提交后必须回读该消息；只有响应中的 `readbackVerified: true` 且 `message.content` 与发送正文逐字一致才算本命令成功。回读失败或内容不一致分别报 `MESSAGE_READBACK_FAILED`／`MESSAGE_CONTENT_MISMATCH`，保留原 `messageId`、`operationId` 和回执，不能按聊天末句推断已送达。保存仍不等于接收方处理或已读，后续按原消息 ID 核 processing、Turn 和本人 read。

`work timeline` 读取与工作台同一条受权 Session 时间线；`--source` 可选 `both`（默认）、`native` 或 `messages`。响应的 `nextCursor` 与 `messagesCursor` 分别续读原生历史和已保存消息；仅传回实际返回的游标，不把两者合为一个位置。`partial`、`limitations`、`unsupportedKinds`、每条记录的时间与来源都原样保留。`--turn-id` 只读那一轮的原生记录，配 `--cursor` 往下翻时要一起带上；轮次号从 `group find`、`group ledger --by turn`、`group takeovers` 或时间线里来。`work item` 用返回的 `nativeItemId` 和 `turnId` 选择单条原生记录；公开 Agent 正文和工具原始证据由服务分别按现行权限判断，CLI 不另开原生连接。`work updates` 的 `--after` 使用本服务返回的 `live.cursor`；默认带 `waitMs=0` 即时读取，可用 `--wait-ms 0..10000` 有界等待新更新，默认 CLI 请求期限 15 秒可覆盖最多 10 秒的服务等待与回包。`resetRequired` 表示应重新读时间线，更新流不是跨进程可重放的完整历史。服务拒绝或不可用时，CLI 将其错误正文放在 stderr 的 `error.data`，不改写为“空历史”。

`work leader` 是 Leader 的当前工作入口。它从 Task 四态、assignment、最近 Run、当前 TaskRevision 的 Delivery、声明消费者的使用观察、待复核依据、依赖和队列 hold 派生阶段与下一责任；返回值含当前 Task version/revision、创建／业务变化／实际开始／完成时间和可选的计划开始、截止、优先级。依赖只在其前置 Task 的当前修订有 Task closure 或同修订 accepted release 时视为满足，Run 结束不能替代。计划字段不决定实际排序，结果按风险阶段、截止、显式优先级和稳定对象次序读取。

**完成边界（`completionBoundary`）。** 发布后新建交付型 Task 的 `task.create` 要写 `"completionBoundary": "delivered"` 或 `"merged"`，缺了被拒（`COMPLETION_BOUNDARY_REQUIRED`）。`merged` 的 Task 交付时 `artifactRef` 写 PR 地址、`artifactRevision` 写完整头提交，PR 合并进主干前 `task.close` 被拒（`MERGE_NOT_VERIFIED`），说“已合并”没用；合并后先让项目登记的仓库同步，再关闭。`evoloop task TASK --project PROJECT` 的回读里 `proposal.completionBoundary` 是声明，`completion` 是现在是否满足（`met` 为 true/false，读不到为 null）。合并队列只合并、不关闭 Task，Leader 读到合并事实后关闭；发布后才能验的条件另建正式核验 Task。

对于 `merged` 任务，在 PR 描述里写 Task 编号。首次带 PR 地址和完整提交的交付确定仓库与 PR 号。以后作者推新提交，在同一进行中的 Task 登记新的 Delivery，保留同一 `artifactRef` 并更新 `artifactRevision`。需求正文只描述范围和 PR，验收者对新交付登记观察。闸门读取最新交付的完整提交，允许经核实只同步主干的更新链。开发任务登记 `merged` 时若同时要求先 `release` 才验收，服务返回 `ACCEPTANCE_PRECONDITION_CONFLICT`。发布后的正式核验可另建 `delivered` 任务。

**简要输出 `--brief`。** `work leader`（任务视图）、`work task TASK`、`work acceptance` 和 `work acceptance TASK` 都接受 `--brief`：服务的答案不变，CLI 只保留安排所需的字段再输出，不带 `--brief` 时输出与以前逐字节相同。一条 Task 简要保留：`taskId`、`version`、`revisionId`、`title`、`taskKind`（与完整视图同名；早先的短名 `kind` 保留）、`state`、`phase`、`nextAction`、`actionKey`、`responsible`、`assignment`、`run`（最近 Run 的 ID 与状态）、`delivery`（交付 ID、技术结果、声明的消费者与最新观察）、`waiting`（当前阶段、在等谁、从何时起）、`queueHold`、`pendingImpacts`、`blockedBy`（未满足的前置 Task）、`plan` 与 `acceptanceConvention`（与完整视图同名同形：`acceptanceTarget`、`acceptancePrecondition`、`readiness`、`namedAgent`，为空的值保留为 `null`——没有交付时 `readiness` 就是 `null`；Task 没声明验收约定时整项为 `null`；早先的短名 `acceptance` 保留，省略空值）。Leader 靠它区分“声明身份直接验收（`named_agent`）”和“要等发布后才能验收（`acceptancePrecondition: release`，`readiness: waiting_precondition`）”的 Task，不必再读完整视图；丢掉的是每个 Task 的计时历史（占大头）、日期、最近进展与依赖的完整记录。分页字段（`total`、`counts`、`changeSequence`、`nextCursor`、`partial`、`observedAt`）原样保留，输出里带 `"brief": true`。`work task --brief` 另读一次该 Task 的验收安排，只列仍有效的（未被取代、未释放）安排的 `relayId`、阶段、方式、状态、收件人、交付与观察结果，那次读取失败时 `acceptanceRelays` 为 `null` 而不是空数组。`work acceptance TASK --brief` 的每条安排保留 ID、版本、阶段、范围键、收件人、Session、交付、投递与处理状态、观察结果，去掉长说明。`work acceptance --brief` 的 Session 占用只留 ID、角色、状态、各项占用计数、`missingCapabilities` 与 `readyForAcceptance`。不适用的读取（`--documents`、`work acceptance mine`、`work leader changes|notices` 等）带 `--brief` 会在发请求前被拒绝。用简要输出定位要处理的 Task，要写命令或核对原件时再读不带 `--brief` 的完整输出或固定原件。


`work task` 给一项 Task 的时间投影：创建、各轮阶段起止、当前阶段停留、最新有据业务进展、仅属于当前 Task/Run 的原生活动和观测时间。缺失来源是未知，不把 Session 正在做另一项 Task 算作本项进展。`work attention` 列持久关注项，支持 `--task`、`--phase`、`--signal`、`--waiting-on-kind`、`--waiting-on-id`、`--state` 和有界续页；`work attention task` 读该 Task 的跟进/发布交接历史，`work attention item` 读一项关注的事件，`work attention thresholds` 读项目试行门槛及覆盖。时间门槛只要求核查，不代表 Run 失败，也不会自动取消、重试、封存或签消息已读。保存、原生送达、本人 read 和实际跟进分别核。来源口径与可调初值见[接口合同](../architecture/contracts.md#阶段等待由事实推导)。

已标记“验收前置已满足”的交付，`work task` / `work acceptance` 的 `acceptanceConvention.preconditionMark`（`--brief` 下是 `acceptance.preconditionMark`）给出标记人 `actorId`、依据 `evidence` 和时间 `markedAt`，未标记时完整输出为 null、`--brief` 下省略该字段；标记本身是一次工作变化，翻页读取的游标在标记之后会被拒绝（`WORK_INDEX_CHANGED`），读者从头再读就看到“可验收”。`GET /api/projects/:id/acceptance-relay/mine` 的 `direct` 取 `1`/`true` 才附带待本人验收的交付，`0`/`false`/不带都只返回人的接力列表，多余的查询参数被忽略；直接列表读取失败时响应带 `directComplete:false`、`directError` 和 `directMessage`，空列表不代表没有待验收的交付。

`work acceptance --project PROJECT [--limit N --cursor CURSOR]` 同屏返回现有 `work leader` 的分页阶段投影和各 Session 的持久占用。`persistedWorkIdle` 只说明数据库中的 Run、消息、队列、assignment 和未观察验收已清；`missingCapabilities` 给出当前执行配置、材料 CLI、业务身份或消息授权的具体缺项，`readyForAcceptance` 要求占用已清且缺项为空。仍须核原生 writer 和实际能力，缺项由有权的配置责任者补齐，模型不能自授权限。`work acceptance TASK --project PROJECT` 读每次安排、消息 processing/Turn、接收读取和本人观察；`work acceptance mine` 是具名人类的待验收列表，工作台收件页同源显示；对 Agent 身份它还在 `direct` 里列出“本人是声明的消费者、当前交付已到且技术检查通过、本人尚未记录已使用或使用失败”的 Task——与工作台“待我处理 › 等我使用的交付”用同一个判断函数（`judgeMyDelivery`）、同一份工作索引，未使用仍列出——并标明验收前置是否已满足（`readiness`：`ready` 或 `waiting_precondition`）。`direct` 只在请求带 `?direct=1` 时计算（CLI 默认带；工作台收件页不带，不为它扫描整个工作索引），翻页中遇工作索引变化会从第一页重读，仍失败时 `items` 照常返回、`directError` 给出原因。声明的消费者对当前交付签了“使用”或“失败”后，该 Task 的责任人与下一步回到普通阶段规则；`directComplete` 为 false 时表示没有读到工作索引的末尾。Task 的 `kind`（含 `defect`、`documentation`、`operation`）、`acceptancePrecondition` 与 `acceptanceTarget: named_agent`（由声明的业务身份直接验收，不经接力，`acceptance.assign` 明确拒绝）在 `task.create` / `task.update` 写入，在 `work task` 与 `work acceptance` 的 `acceptanceConvention` 里读取验收约定；前置满足后由复核者用 `task.acceptancePrecondition.mark`（`command schema` 取结构，必须写所引用发布的时间 `satisfiedAt`，早于交付记录时间会被拒）按交付标记；标错了用 `task.acceptancePrecondition.void` 作废后重标，原标记与原因仍可读。以 `request schema acceptance.assign` 读取完整私有请求字段，再用 `request acceptance.assign --project PROJECT --id TASK --file BODY.json` 保存当前 Delivery 的一个固定范围；Agent 分支的 `senderActorId` 必须是当前安排者的业务 actor。HTTP 成功回执含原 operation ID；回执不明时按原 ID 读取 `work acceptance TASK`，不另造消息 ID。Agent 分支的投递沿普通消息泵，记作使用要求：消息 processing 已完成并保存原生 Turn，本人已用 `session.message.receipt` 记录已读，且本人的观察晚于该已读回执——观察可以在被安排的这一轮内记录，processing 完成后再关联；早于已读回执的观察不能关联。拒绝时 `ACCEPTANCE_NOT_USED` 的信息指出缺哪一项。安排受阻会留下一次 Leader 通知；结果仍由现有观察通知回传。人类本人读取及观察分别用 `work acceptance read RELAY --project PROJECT --task TASK --file BODY.json` 和 `work acceptance observe RELAY --project PROJECT --task TASK --file BODY.json`，Agent 凭据不能冒充人类。


旧任务或从队列取得验收者的任务，如果本人签过“已使用”但同一交付后来由另一位观察者签了结果，具名验收者可在上述两个 CLI 查询的 `direct` 项中看到 `resignRequired: true`、待重签的 `deliveryId` 和操作提示。重新核对该交付并登记使用后，待办消失。

**智能体直接登记实际使用。** 以 Task 声明的消费者身份运行 `work acceptance mine --project PROJECT`，或运行不带 `--brief` 的 `work acceptance TASK --project PROJECT` 核对单项。对当前可验收、尚待本人登记且能核对独立性的交付，前者在 `direct` 条目内、后者在 `direct` 对象内返回 `observation`。按其中的 `type`、`observer` 和 `observerKind`，连同条目的 `projectId`、`taskId`、`deliveryId`，写入实际 `result`、`evidence`、`reason` 和本次 `operationId`。`conditionResults.count` 是交付固定修订的条件条数，按原顺序从 1 编号；`conditionResults.required` 为真时（普通检查）记 `used` 必须写全这些条目，条数为 0 时省略。条目带 `verdict` 时是流转的审核步：`verdict.required` 为真，必须带判词，`verdict.result` 给出每种判词配的整体结果；这时 `conditionResults.required` 为假，逐条结果可以不写，`note` 说明要写就写全。直接验收省略 `observation.omit` 列出的字段。两个 baseline 的适用范围可用 `command schema observation.record` 查阅。核对实际使用后以 `command run FILE` 提交。

模型服务鉴权失败会暂停同一提供方的新 Turn，额度用完只暂停同一个账号的（模型名斜杠前那一段，没有斜杠的都算一个；列表里的 `account` 和 `model`）。排队消息保留，不失败：用 `get /api/projects/PROJECT/runtime/provider-holds` 读取暂停中的提供方、受影响 Session 与排队消息数，工作台在所有页面顶部显示“运行受阻”。账户使用者处理后，复核者用 `command schema runtime.providerHold.release` 取结构，以读到的暂停编号 `id`（`holdId`）和 `version` 提交 `command run FILE`——暂停被放行后又新开的暂停编号不同，会被拒绝（`PROVIDER_HOLD_CHANGED`），不会放掉没人看过的新暂停——一次放行这一条并恢复被它关闭的各 Session 恢复门。额度类暂停到恢复时间后，服务会自己试调一次，通了就自动放行（列表里的 `nextProbeAt`、`probeAttempts`、`lastProbe` 说明试到哪一步）；不想等可以照上面的办法随时放行。见[提供方暂停](../architecture/session-runtime.md#提供方暂停)。

`work retirement SESSION --project PROJECT` 给临时实例的关闭阻塞项及原生归档读回。`request schema session.retirement.approve` 给出审阅决定所需字段；`request session.retirement.approve --project PROJECT --id SESSION --file BODY.json` 保存决定，`decisionId` 与 `operationId` 相同，`closeOperationId` 固定给后续 `runtime.session.close`。必须先核业务交接及所有阻塞，关闭后读回 `closed`、`closeVerifiedAt` 和精确 native archive；`closing` 或未知回执不能当完成。

有项目 `write` 和 `review` 权限的负责人可先读 `command schema task.attention.thresholds.set`、`task.attention.followUp.set`、`task.attention.publication.record`、`task.attention.resolve`，再用 `command run PRIVATE_JSON` 提交。跟进固定当前 Task version/revision 与跟进版本；发布准备的交接需写明责任方和固定产物，真正发布另记时间与来源。跟进动作 `checked`、`waiting`、`acted` 均保留审计历史，重复检查不刷新业务进展。响应不明时核原 operation 与同一正文，不换 ID 猜测执行结果。

Task 或 Document 列表使用不可伪造业务含义的 base64url 位置；它包含本次读取的持久变化序号和数字偏移，UUID 只作对象身份，不作为时间或变化水位。续页前若项目出现新的 Task/Document/assignment/Run/交付/观察/关闭/计划/依赖变化，接口返回 `WORK_INDEX_CHANGED`，不得拼接旧页并声称完整。`work leader changes` 以 `leader_work_change` 的递增序号读取变化，调用者保留最后处理的序号；该读取本身没有派发副作用，实际 Task 分派仍使用既有 assignment/queue 命令与稳定 operation ID，重读不会自动建 Task 或 Run。

`--documents` 返回 Process Document 的当前、已发布和归档状态及各自时间，并列出来源 Task 正文、关联或固定依据关系。`draft`、`published`、`archived` 描述生命周期；已发布修订仍须由 Task basis/retention 判断当前适用性。缺少创建或发布时间的旧数据保持未知。

计划、依赖与 Leader 处理决定分别使用 `request work.plan.set`、`request work.dependencies.set` 和 `request work.review.set`，要求 Task 写权限与 Task 决定权、当前 Task version；前两项还固定各自元数据 version，处理决定固定当前 TaskRevision，并必须携带刚读到的该 Task `workChangeSequence` 作为 `expectedWorkChangeSequence`。服务在同一项目锁内重新读取同 Task 位置，不一致返回 `WORK_INDEX_CHANGED`，不能把读取后新出现的计划或分派默默纳入确认。依赖写入拒绝不存在的 Task、自依赖和跨 Task cycle。写入保留 operation 与变化序号，同一 operation ID、actor 和正文原样重读返回原结果，改变正文则冲突。处理决定记 `acknowledged` 或 `deferred`、理由、actor 和固定位置；之后出现计划、依赖、assignment、Run、Delivery、观察、impact、queue 或 Task 修订变化时，旧决定不再算当前，但不改 Task 四态。优先级只供负责人排序参考，不产生外部 outbox 投影或直接触发 execution。共享 Task 创建/详情入口尚未开放该元数据编辑时，UI 只显示已存在计划、依赖和当前 Leader 决定，不伪造表单或默认值。

先从 snapshot 区分 `session.capabilities.send` 与 `ordinaryExecution`：前者表示身份可保存对话；后者是运行观察，不是消息专用工具或只读资格门。新 Session 固定 full/never/联网。只有原生 `thread/start` 或 `thread/resume` 明确确认 full/never 权限才标 active；`thread/read` 没有权限字段时仍是 `unverified`／`unknown`，不能把历史可读当作 active，也不能判成权限回执丢失。snapshot 查询本身不启动原生进程、不派发 Task 或消息，实际处理仍以消息详情的 native Turn 和结果为准。

新写入沿用 `command schema TYPE` 和 `command run FILE` 的幂等回执入口。`session.profile.set` 维护项目展示名与用途；`task.assignment.set` 指定同 Role 的实际会话，建议先 start 固定 Task 再分派。派给 owned 会话时系统自动发一条分派通知，派完不用再另发消息；回执的 `notices` 写通知了哪条消息，没通知到时写原因和下一步。对方确认后就在那一轮里做，不开 Run；要按 Run 做，改用 `line.append`。没有 Run 的交付被退回时要重新派。通知没送到前改了任务（`task.update`、`task.start`、`task.reopen`、`task.reviewBasis`），回执会说那条通知已作废、要重新派。已结束的任务不能再派（`TASK_NOT_OPEN`）。对方知不知道，看 `evoloop task TASK` 返回的 `assignment.notice`（`work assignment`、`work leader` 里也有）：`undelivered` 是没确定送到，`none` 是没人告诉过，`reason` 写原因；`delivered` 是送到了、这一版分派还没记下确认（Run 已经开了的不用催），`confirmed` 是确认了。旁边的 `words` 是给人看的中文。指定 actor 用 `task.assignment.acknowledge` 接手；Lead 的实际人工沟通记录另用 `observeAcceptance`，不能冒用执行者。新队列／直接 Run 不得绕过已有的具体分派；旧输入变更后明确重确认。

`session.message.post` 的 `applied` 只证明真实发送者、target、正文及可选固定 Task 上下文已保存。普通 Session 消息用 `work message MESSAGE_ID` 核原消息及处理；Task 问题、答复和结果用该 Run 的 Task discussion 与固定 Document，不拿 discussion 事件证明普通消息已处理。普通对话无需新 Task；新的独立工作仍须正式 Task 与 Lead 排序。保存、原生接受、处理结束、完整回复和显式 read 是不同事实；实际收件人按 `command schema session.message.receipt` 对原消息签 read，发送者看到回复不能代签。 原消息已在精确 Session 绑定真实 Turn 且正在处理时即可签 read，无需为补已读再启动一轮；排队、未绑定和 unknown 仍不可签。已读不改变消息处理状态、队列占用或交付验收，失败或超时仍先按原 operation ID 回读，不能把旧的 rejected 意图换内容重试。撤回只适用于未派发的 queued／manual_pending；unknown 保留原 ID 回查。普通消息与业务 Run 使用相同 Session、Thread、adapter、full/never 配置和常规工具；服务按项目通信规则核对发送人与目标；缺省不限累计消息次数，显式 `maxTurns` 正整数才限定该发送者和 Session 的处理次数。业务对象仍按各自项目和固定修订授权读取。external 继续人工转交。

普通消息启动回执丢失时，用 `work message MESSAGE_ID` 核对原消息。若处理记录为 `unknown`、尚未绑定原生回合，且派发已满 10 分钟，系统先检查原生线程最新一页，确认线程当前空闲后再重读这一页。只有该页非空、按运行时的时间精度能确认每一轮都在派发前结束，且同一线程的实时观察没有相反证据，服务端在事务中复核后才将原消息记为 `failed`，释放会话占用。线程仍活跃、状态读不到，或实时观察到的本轮尚未出现在历史里时，保留 `unknown`。从发起空闲检查起，若同线程又报告未加载或系统错误，须重新确认空闲并重读历史。Codex 只报完成所在的整秒。派发与完成落在同一秒时，系统查找原操作标记。只有在读完所有可能匹配的原生回合、确认标记只属于一个回合后，才沿该回合结算。线程活跃时，实时观察和历史目录须确认带唯一标记的是同一在途回合，才能绑定。若实时活动归属不明，或另一个可能匹配的回合尚未进入历史，保留未绑定的 `unknown`，等证据补齐后再核对。

有待复核或正在接续的 writer 拒绝凭据时，保留原处理记录供[精确核对并接续](#精确的原生-writer-拒绝后接续)。批准接续后再次丢回执，从记录本次回执丢失起再等满 10 分钟。自动核对沿用原消息和原操作，避免重发。恢复闸门仍关闭时，由有决定权的身份核对后恢复。详见[运行接线手册](runtime-operations.md)。

### 读取和回复原生提问

`read session SESSION_ID --inputs --project PROJECT_ID` 读取最多 20 条原生提问，待答优先；`read native-input INPUT_ID --project PROJECT_ID` 读取单条。Session snapshot 的 `nativeInputRequests` 使用相同观察，原生 RPC ID 和连接代号不对调用者开放。智能体身份读到的题只有编号、状态和时间，题干、选项和回答都不返回（`withheld` 写明原因）；题是给使用者答的。它不同于 Task 沟通通道，也不创建新的 Task。

回复前核对 `canReply`、精确来源、问题与版本，再用 `command schema session.input.reply` 和普通 `command run FILE` 提交 `inputRequestId`、`expectedVersion` 与 `answers`（问题 ID 对应字符串数组）。每题必须作答，未开放其他答案的选项须使用原标签；身份来自认证，不能替别人署名。仅原发起者或本项目复核者在当前授权与原连接仍有效时可答。命令 `applied` 只证明回复保存；继续回读 `response.outcome` 区分 pending、attempted、submitted 和 unknown。submitted 不证明原生采用，resolved 也可能是中断或清理。发送未知不重发旧请求，不以新 ID 换连接作答。首期没有原生提问取消命令；不支持的表单／认证／secret 问题显示原因。原生工具是否在当前运行模式可用须另核，不能用 fixture 接线成功代替真实可达性。

### 读取原生当前观察

`work snapshot owned:SESSION_ID --project PROJECT_ID` 的 `nativeObservation` 与 `read session SESSION_ID --observation --project PROJECT_ID` 返回同一有界观察。`null` 表示尚无该投影，不能推断从未运行。先核 `freshness`、`lastEventAt`、精确 Turn 和来源，再读工具／计划／diff 预览；旧连接或不可用 Session 的 `stale` 事实只供核对。该只读入口不唤醒模型，也不凭通知改变 Run、Task 或交付验收。

`work status` 将服务 Session 状态、原生连接／Turn 状态、最近原生活动和持久消息状态分列。`--message` 另读原消息与 processing；目标必须属于所选 Session 或已登记别名。两次只读查询不是原子快照，操作前仍须回读当前版本。缺少状态或时间时保持 null。`freshness: live` 只说明连接与绑定在观察时有效，`inProgress` 是宿主报告；两者均不证明最近仍有模型进展。状态冲突时保留各自来源与时间，不按耗时判终态。

### 发给 owned Session：插入当前这一轮，或排队

需求 Session 等智能体给 Leader 发消息时选一条路，两条路用同一个输入 ID：

```sh
npm run --silent cli -- session input send "$SESSION_UUID" --project "$PROJECT_ID" --mode insert --content "补充：先看 PR 346"
npm run --silent cli -- session input send "$SESSION_UUID" --project "$PROJECT_ID" --mode queue --file ./note.txt
# 按任务参与关系联系经办会话，两种 mode 都接受这对参数
npm run --silent cli -- session input send "$SESSION_UUID" --project "$PROJECT_ID" --mode insert --context-task "$TASK_ID" --context-revision "$TASK_REVISION_ID" --file ./note.txt
npm run --silent cli -- session input show "$SESSION_UUID" "$INPUT_UUID" --project "$PROJECT_ID"
```

- `--mode insert`：先读这个身份对该 Session 的能力。Session 正在执行时把消息送入**当前这一轮**；空闲时在原会话开一轮。请求正文沿用即时输入合同（`inputId`、`operationId`、`content`、`expectedTurnId`，见 `packages/contracts/src/direct-input.ts`）。需要**即时输入授权**（送入，以及空闲时开一轮）和**普通消息授权**；缺哪一项，命令在发出前拒绝并写明（`INSERT_NOT_AVAILABLE`），同时提示可改用 `--mode queue`。能力读数是 `NATIVE_TURN_NOT_ACTIVE`（这一轮刚结束）或 `SESSION_BUSY`（主回合还没绑定）时不算缺授权：命令照常发给服务，由服务在锁内判断，转成一条排队消息（原输入 ID，只有一条，`outcome=queued_after_change`），不再让人改用 `--mode queue`；运行时对插入回 -32600（回合刚结束的窗口：没有活动的 Turn）同样转成排队，因为它证明插入没有生效；-32603 或服务器自定义错误无法证明没有生效，输入记为 `unknown`，用 `session input reconcile` 核对，不会直接排队（否则同一段文字可能进 Leader 两次）。同一操作编号也算同一个意图：已有未被拒绝的即时输入时，用另一个消息编号、同一操作编号排队会被拒绝（`INPUT_ID_IS_DIRECT_INPUT`）。
- `--mode queue`：保存为一条普通排队消息（`session.message.post`，消息 ID 即输入 ID），这一轮结束后按顺序处理；只需要普通消息授权。
- `--input` 与 `--operation` 可指定输入 ID 和操作 ID；不给则生成，并在发送前把它们写到标准错误。结果未知时命令以退出码 3 结束（`RESULT_UNCONFIRMED`），不要换 ID 重发：用 `session input show` 读回，或带同样的 `--input`、`--operation` 重复该命令。带 `--input` 的重复命令**先读该 ID 已保存的结果并照它回答**（输出里 `repeated: true`），不再读能力、不再发送；已是未被拒绝的即时输入的 ID 不能再用 `--mode queue` 发（`INPUT_ID_IS_DIRECT_INPUT`）。被运行时明确拒绝、没有保存排队消息的输入（`outcome=rejected`）可以用同一个 ID 改成 `--mode queue`，文字只进一次。反过来，已是排队消息的 ID 不能再作为插入发出：存储层拒绝（`INPUT_ID_IS_MESSAGE`），不只在命令行里挡。`--file` 按严格 UTF-8 读取。`session input show` **只读**，不改已保存的状态：对尚未确认或没记录原生条目的输入，只报告现状并在 `next` 里写明下一条命令。要按原输入在有界的原生历史里查一次，用显式的 `session input reconcile SESSION INPUT`（不重发；没有匹配时输入会标为 `unknown`），输出里 `reconciled` 与 `receipt.nativeItemId` 给出结果。这样回执丢失后立刻跑 `show` 不会改动一个还在途中的请求。
- 读回的 `outcome`：`inserted`（已插入当前这一轮）、`started`（空闲，已开新一轮）、`queued`（已排队）、`queued_after_change`（插入时那一轮已经换了，自动转成一条排队消息，原因在 `reason`，仍只有一条）、`rejected`（运行时明确拒绝，什么也没送入）、`unknown`。`inserted` 与 `started` 只表示运行时接收，不表示智能体已阅读或采用。

### 叫停执行中的 Run

`command schema runtime.run.stop`，字段 `runId`、`expectedVersion`（先 `read run RUN` 取当前版本）、`reason`；`command run FILE` 提交，回读 Run 的 `stopRequestedAt`。它不新增 Run 状态；已签未封存的提交意图作废为 `RUN_STOPPED`，之后该 Run 的提交和交付都被拒绝。需要 Session 决定权、该身份可见的目标 Session 范围和该 Session 的精确执行授权。结果未知（`unknown`）的 Run 也可以叫停：停止标记立即生效（意图作废、之后的提交与交付被拒），有已知 Turn 的会被中断，但 Run 仍是 `unknown`，直到运行时读回它的终态（`interrupted`、`failed` 或 `completed`）；读回之后，被这个 Run 关闭的恢复门自动打开（队列认领持有的门除外，仍走队列的重试决定）。不要用普通消息去叫停业务 Run。被叫停而作废的排队消息带“被取代”标记，不会被送出，由发送人 `session.message.cancel` 取消，或用 `command schema session.message.confirmSuperseded` 确认后才重新可投递。

### 普通消息的精确核对与受控中断

项目复核者先核本人身份及当前精确 Session 执行授权，再读 `work status owned:SESSION_ID --project PROJECT_ID --message MESSAGE_ID`、`work message MESSAGE_ID`、`read session SESSION_ID --observation` 和原 Turn 历史。核对消息、processing、Session、Thread、Turn 的绑定，当前消息与 processing 版本、已执行操作及排队消息。使用当前构建的 `command schema session.message.reconcile`／`session.message.interrupt`。两者均以 `command run PRIVATE_JSON` 提交，固定 `operationId`、`projectId`、`messageId`、`sessionId`、`processingId`、`nativeTurnId`、`expectedMessageVersion`、`expectedProcessingVersion` 和 `reason`。保存原正文和操作 ID；回包不明时用 `operation`／`receipts reconcile` 按原 ID 核对。

先提交 `session.message.reconcile` 登记精确核对。owner pump 只读原 Turn，已明确终态时结算**原** processing 和消息；仍在执行则保留占用。命令成功仅表示核对意图已登记，须回读 `work message` 和原生历史确认实际结算。断连、状态冲突或历史暂不可读时保留 unknown，核原操作回执；不要重发原消息。

若宿主仍报执行中、审阅后确需中断，提交同一绑定和当前版本的 `session.message.interrupt`。pump 在调用前再次读取精确 Turn；发现终态便先结算。否则先持久记录一次尝试，再调用宿主中断，结果不明时不自动重试。原生协议没有附带 Turn 状态前提的原子中断；最后一次读与调用之间仍可能刚好终结，须以原 Turn 后续状态和原消息结算判定真实结果，不能仅凭调用回执声称中断成功。回读原 Turn、processing、消息和操作结果；仅当原消息终态明确、Session 恢复 gate 和队列允许时，才在原 Session／Thread 接续未完成工作。旧执行者回归或重复请求须按原操作账和版本处理。宿主重建不等于新聊天；替代 Leader 需原线程不可恢复与旧执行者隔离、唯一通知目标的独立证据。核对和中断本身不构成派工、Delivery、使用或 Task 关闭。

首次维护交接若精确原 Turn 始终没有 `completedAtUtc`，有 Session 类别与决定权者可考虑 `session.message.manualStop`。这只适用于旧正式 owner 已停止后仍无法取得原生终态的原消息；不能在旧 owner 存活时使用，也不能由候选版本强制停止生产进程。**旧 owner 尚存活时**，Root 在可重试的维护窗口先核正式数据库的 schema 版本；若仍为 047，依次应用 **048→049→050**，逐项确认迁移成功，并由发布 helper 核旧服务在 050 下仍可读写原记录，再采集停前证据；不可跳过 048。停前 collector 只接受目标数据库持有的 coordinator advisory lease，异库同 key 不计入。049 会为既有 processing 表加唯一约束，须核旧服务的数据库操作是否被短暂等待。然后用受控的本地数据库凭据运行 `node scripts/capture-session-message-preflight.mjs --listen-port PORT --project UUID --session UUID --message UUID --processing UUID --turn TURN_ID --out /PRIVATE/NEW.json`（环境变量 `PREFLIGHT_DATABASE_URL`、`PREFLIGHT_ROOT_TOKEN`、`PREFLIGHT_ROOT_ACTOR_ID`）。脚本通过旧服务 `/api/session` 核维护者 actor 的 Session 类别与决定权，并用该监听进程的数据库 socket 对照目标数据库中持有 coordinator advisory lease 的连接，再通过旧服务消息详情核原消息；实际提交 manual stop 的复核 actor 须与采集 actor 不同。输出目录须归当前用户、权限 `0700`、位于仓库外；脚本自动识别唯一监听 coordinator 和直接原生子进程，核原消息与 processing 仍未结算，写 `0600` 文件及不可变数据库停前锚点，并给出 `preflightId`、文件和哈希。命令不接收可自报的 PID；监听进程、子进程、数据库 lease 或原记录不明就拒绝。没有停前锚点时，后补 PID 清单不能证明旧 owner 身份，人工停止须拒绝。

停前锚点保存后，由 Root 停止旧 supervisor 的自动重启，保留停机前后的原始证据，确认锚定的两个**精确旧 PID** 均已退出，再启动持有 coordinator 独占写入 lease 的新 owner。Root 在 `~/.local/share/evoloop-pilot/` 下写入权限为 `0600` 的私有 JSON 退出清单，包含停前锚点的 `preflightId`、`preStopEvidenceHash`、`captureFileHash`、原 `host`／`projectId`／`sessionId`／`threadId`／`messageId`／`processingId`／`nativeTurnId`、两个旧进程的 `pid` 与 `startIdentity`、与锚点一致的 `preStopObservedAt`、`postStopObservedAt`、从采集文件原样复制的 `preStopEvidence` 对象、实际退出的 `postStopEvidence`。计算退出清单 SHA256，保留两份私有文件和哈希供新服务复核，不将进程或私有证据放进 Git。

新 owner 下先运行 `work manual-stop-preview MESSAGE_UUID --project UUID`，回读原 Session／Thread／Turn 和全部有界 Item 身份。预览必须给出精确 `nativeStatus`、`completedAtUtc: null`、`threadStatus: idle` 或 `notLoaded`、`itemCount`、`itemIdsHash`；同时回读消息与 processing 的当前版本。若 Turn 有带时间戳的终态，使用 `session.message.reconcile`；若 Thread 仍 active、原 Turn／Item 不可读、owner 身份不明或预览不匹配，则拒绝手工结算并保留未知。满足前提后读 `command schema session.message.manualStop`，用 `command run PRIVATE_JSON` 提交稳定的 `operationId` 和 `reason`，精确填写 `projectId`、`messageId`、`sessionId`、`processingId`、`preflightId`、`nativeTurnId`、`expectedMessageVersion`、`expectedProcessingVersion`、`oldCoordinatorPid`、`oldNativePid`、`oldCoordinatorStartIdentity`、`oldNativeStartIdentity`、`exitEvidenceRef`、`exitEvidenceHash`，以及预览对应的 `observedNativeStatus`、`observedThreadStatus`、`observedItemCount`、`observedItemIdsHash`。服务重验不可变停前锚点、清单哈希、旧 PID 缺席、coordinator 代次及原生预览后，才把**原消息**记为 `failed`，明确标注“manual stop／native completion unproven”；不可称原生 Turn 已失败或已完成。不可变审计保留此前 failure 和原 Item 历史，预算不重置，原消息不重放。回包不明按原操作 ID 回读。

人工停止后的原 Session recovery gate 会由消息失败触发器转为 `blocked`，此时不能直接发送下一条普通消息。复核者先用 `read session SESSION_UUID --recovery` 回读 `causeKind: message`、原消息 `causeId`、当前 gate `version` 和 `resumeMessageId`，并确认原消息与 processing 均已终态、旧 owner 仍不存在、原生 Thread 空闲及当前精确授权仍有效。再读 `command schema runtime.session.recovery.resume`，用新的稳定 operation ID 提交原 `sessionId`、当前 `expectedVersion`、原 `expectedCauseId`、原样 `resumeMessageId`、`evidenceRef` 与 `reason`。该命令在同一原 Session 上登记恢复决定；已结算的原消息 pin 只会由这次决定清除，不会重播。回读 gate 成为 `open`（若仍有原 claim 则按其实际状态复核），再按原授权与队列条件继续同一个原生 Thread。恢复决定、下一 Turn 的实际启动、Delivery、独立使用和 Task 关闭分别留证；候选版本的本机结果不等于正式 Leader 已恢复。

`runtime.session.recovery.resume` 只核持久 Session、Run／消息占用、cause 和 gate 版本，**不读取原生 Thread，也不证明旧 owner 已退出**；这些是上述停机取证、manual stop 的新 owner 原生预览和复核者在 resume 前后必须回读的事实。resume 后，已启用的消息 pump 才可能按原排队顺序尝试下一条：若是 Leader 结果通知，先核其唯一授权收件目标；普通消息还要核原队列优先权、Session ready、额度、数据库互斥和当前原生 full-profile Thread 的 `idle`／`notLoaded` 或下段已证终态的 `systemError`，原生 `turn/start` 前再次核同一 Thread 的相应准入条件。预检不通过会保留排队；已登记 dispatch 后若原生明确在启动前拒绝，消息会记为 `failed`，回执不明则记为 `unknown`，均须沿原 ID 处理。不能从 gate `open` 推断下一 Turn 已启动；以新 Turn 与 processing 的实际回读判定是否接续。

断网等明确失败后，原生 `thread/read` 也可能留下 `systemError`。普通消息准入仅在**同一已绑定 Thread** 的最新原生 Turn 为 `failed` 且有真实 `completedAt`、加载的原生模型与持久完整执行配置精确一致时，允许原排队消息进入一次持久 dispatch；随后仍须用原 Session／Thread 的固定配置执行 `thread/resume`。固定 Codex 0.166.0-alpha.5.1 的已加载 Thread 在 resume 后可能保持 `systemError`；此时再次核同一 Thread、同一失败 Turn 的 ID／完成时间及固定模型均未变化，才可提交唯一一次 `turn/start`，由原生下一 Turn 清除错误标志。普通 `idle`／`notLoaded` 路径仍要求 resume 后回读 `idle`。`active`、未知状态、无完成时间、无法读取的历史或模型不符继续阻断，不能把业务 `busy:false` 当作原生空闲。resume 回执不明保留该消息的 `unknown` 和原操作 ID，不自动重发失败的旧 Turn。此路径只为已证终态后的续接提供准入；实际启动、回复及独立使用仍要逐项回读。

`usage.total` 保留原生 Thread 累计快照，`usage.last` 保留原生范围；重复读数不累加，缓存和推理指标是子集。null 保持未知，不据此估价或把配置模型当逐 Turn 实际用模。投影、预览、分页历史及固定原件分别阅读，不把截断摘要当完整证据。

## 未知结果与本地回执

CLI 写入前保存私有本机意图回执；`receipts list`、`receipts show ID`、`receipts reconcile ID` 用于找回原始目标、请求和已知结果。`EVOLOOP_STATE_DIR` 可指定仓库外或明确被 Git 忽略的私有本机目录；本机实现按 0700 目录、0600 文件创建且不覆盖已有回执，但不会强制目录位于仓库外。回执不能进入公开 Git。服务端确认的同一 actor、项目权限与 API origin 允许合法令牌轮换后继续核对；旧回执若没有 actor 记录，只能用原令牌。不同 actor 不可据此换身份接管。`EVOLOOP_TIMEOUT_MS` 仅控制等待，不使写入失败变成未提交证明。CLI 将 JSON 结果写 stdout、诊断写 stderr，失败或冲突退出非零；它不自动重试 POST。

`read run RUN_UUID --trace` 的 `--cursor` 是 Item 分页游标，`--turn-cursor` 是独立的 Turn 元数据游标；返回的 `nextCursor` 与 `turnMetadata.nextTurnCursor` 分别续读。已绑定 Turn 的 Item 可在元数据仍为 `partial` 时读取，`turn: null` 不代表 Run 的原生终态。`request runtime.reconcile` 正文可加 `turnCursor`，未读到旧 Turn 且目录仍有后页时返回 `status: partial`、`changed: false`、`nextTurnCursor` 和原 Run／版本身份；这是确认无写入的回执，CLI 退出码为 4。以原版本和新游标准备下一次显式核对；原请求回包丢失时先核其本机回执，不推断它已写入，也不重启 Turn。

若回包丢失或状态未知，保留原操作 ID、请求正文和读入基线。先按同一 ID 查询 `operation ID --project PROJECT`；若操作涉及来源或 Runtime，按对应具名恢复/复核接口核对外部原件及本地记录，不能把普通操作查询当成外部发布证明。404 仅表示该次未查到，不能证明未执行；不能换 ID 盲重派。外部动作的状态仍不明时停止该动作并报告未知和需要的人工核对。

纯事务核心命令有显式恢复入口：`receipts retry RECEIPT_UUID`。它只接收保留的 `/api/commands` 意图，并要求回执记录的原 actor 与当前服务端核实的 actor 一致；缺少 actor 的旧回执只允许核对。先按原 ID 读回；找到结果就返回，不再次提交。若核心明确返回 OPERATION_NOT_FOUND，可按原 actor、项目、操作 ID、正文和 expectedVersion 原样回放一次，依赖服务端项目锁、命令摘要和同事务日志去重；404 仍不证明前次未执行。它不能改变正文、换 ID、自动提高版本或重放上传等外部操作，也不删除本机回执。已拒绝的原操作先重读拒绝原因和对象，不强套通过。恢复中的网络错误、权限变化或摘要不符继续保留 pending，不据此宣布原操作失败。

```sh
npm run --silent cli -- receipts reconcile "$RECEIPT_ID"
npm run --silent cli -- receipts retry "$RECEIPT_ID"
```

## 建立常驻业务职责与首个受管任务

以下是既有合同下的操作路径，不表示当前项目已登记目标 Role、配置所需授权或完成首次运行。缺少精确 grant 时保留待承接；不能套用其他职责的授权、替换原任务或绕过暂停与预算限制来启动新职责。

1. **空项目先引导第一个 Role。** 项目已执行 `project.create`、但还没有任何 Role 时，有项目管理权限和决定权的身份按 `command schema role.bootstrap` 提交一个不含 `firstTaskId` 的 system `lead` proposal、对应的 `projectCreateOperationId` 和理由；至少一条 evidence 的来源写 `project:<PROJECT>`。服务端只在项目仍为空且该操作确是同项目已应用的项目创建记录时，原子建立 trial Lead 和 `accept-trial` 决定。命令失败时不要把数据库引导当正常路径；项目已有任一条 Role 记录就按普通 `role.propose` 走。之后的业务 Role 仍须先有真实 todo Task。
2. **定职责和首项工作。** 现有负责人核清职责缺口、范围、替代办法、试行期限及回看条件。用 `task.create` 建 todo Task，写明真实工作、验收、首任 owner 和所需来源；第一个 Task 的 owner 可以就是刚引导的 trial Lead，已有正式 Role 时直接沿用。
3. **接受试行并交接。** 按 `command schema role.propose` 引用未完成的首 Task 提案；有项目管理决定权的身份按 `command schema role.decide` 作 `accept-trial` 决定。回读 Role 修订；修订既有 Role 用 `command schema role.revise`（有项目管理写权限，`expectedVersion` 取自刚读回的版本；追加的修订是 candidate，须再由 `role.decide` 决定，决定前该 Role 不能被指为新建 Task 的 owner）；若首任 owner 不同，在 todo 状态按正式 Task 更新与交接规则转给新 Role，并回读新版本。交接记录不代替 Task owner 变更。
4. **固定任务依据和授权。** 负责人读取 Task 正文与关联原件，按 `task.start` 封存本轮依据并进入 in_progress。另落实项目、Role、actor、scope 的当前精确 runtime grant，核目录、模型和业务对象访问范围；新 Session 的 OS 执行配置固定为 `danger-full-access`、`approvalPolicy: never`、正常网络。Role 文本和其他 Role 的 grant 不授业务对象访问权。
5. **建立并绑定承载。** 按 `command schema runtime.session.reserve` 预留 Session；schema 的新 Session 默认是 full/never，正常调用无需覆写该策略。runner 创建 owned Thread 后，只有收到 full/never 的原生权限确认并回读身份和实际目录，才将执行态标为 `active`；无确认或回执不完整保留 unknown。再按 `command schema role.bindSession` 绑定同项目、同 Role 的项目 `sessionId`；不能填 Desktop chat ID 或原生 session ID。
6. **派发并核启动。** 要按 Run 做，用 `line.append` 把任务排进会话队伍：系统先请对方确认，再开 Run。直接 `task.assignment.set` 会通知对方在那一轮里自己做，不开 Run；那时再 `runtime.run.reserve` 多半得到 `SESSION_BUSY`。手动预留前的顺序仍是 `task.start` → `task.assignment.set`（接收者写该 Session 实际签署交付的业务 CLI 身份，不是 `target-owner` 这类预约者身份）→ 接手确认；`task.start` 会使既有分派过期，须在其后重新分派。要求独立验收的 Task 缺分派、分派过期或接收者未固定时，`runtime.run.reserve` 当场拒绝并指出缺项，不新建 Run。这条检查的前置与边界：①新建的业务 Task 默认由独立智能体验收（`task.create` 不写 `acceptanceTarget`，或写 `human` 以外的对象），所以都受这条规则；只有没有记录验收方式的旧数据不受；做验收样本时先设验收方式，再分派，再接手。②先过授权再过接收者检查：没有该职责与范围的运行授权（或不是复核身份）的调用者先得到 `FORBIDDEN`（403），到不了这条检查，所以 403 不能证明接收者规则被走过。③检查在 HTTP 命令入口（`/api/commands`）；队列和 Session 队伍的自动派发走内部命令，不经这条检查（队伍先分派并等接手确认，见 [Session 运行时](../architecture/session-runtime.md)）。④动态（brokered）Session 的业务 CLI 身份到 Run 启动时才确定，预留时没有配置值可比，只要求分派已固定接收者；接收者与身份是否一致由启动预检把关。按 `command schema runtime.run.reserve` 提供当前 **Task** 版本（`expectedVersion` 不是 Session 版本）、ready Session 与固定工作输入，回读预留与启动状态；执行者须在 Run 仍有效时先完成第 7 步的本人提交，负责人随后核终态。Task 须 in_progress 且 owner 与 Session Role 一致，Task 和 Session 均无在途或 unknown Run；普通后续 Turn 可复用空闲 ready Session。结果不明时按[原操作恢复](#未知结果与本地回执)核对。
7. **核产物与交付。** 当前普通 Run 的固定收件人在 Run 有效时按[本人提交](#普通-run-本人提交与终态封存)以业务 CLI 身份签 `ordinary.submit`，固定真实产物引用、修订/hash 与检查证据；终态封存器核原 Run 后生成 Delivery。负责人亲验 submission、Run 终态、Delivery 与固定输入一致性；约定了验收时先由指定消费者对当前交付真实签 `used` 观察，再由有权者按原 Task 判据关闭。历史 direct Run 缺固定收件事实时，本人提交明确拒绝，有权者核旧产物后才按旧合同以 `delivery.record` 和 `runId` 登记。

普通 Run 不发 broker worker 身份，控制者不能代签 `ordinary.submit`、`worker.submit` 或冒充 Agent 消费者亲用；外部真人的使用由他本人签，只有没有验收方式的旧任务才由有 Task 决定权限的人代记。worker 自助报告须走[受管 Dispatch/broker 路径](#受管执行与自动接续)。自动 Loop 逐 Dispatch 新建 Session，绑定不触发复用；Desktop 自动桥接和侧栏注册没有已验证保证，普通业务长期自动巡检仍未实现。Role 与承载实例的合同见[职责与 Session](../architecture/contracts.md#职责与-session)。

## Lead 分派、返工与再次承接

下表是 Lead 显式预留 `runtime.run.reserve` 的手动 Run 路径；已采纳的 owned Session 队列仍须等前项满足验收放行条件，再按本节后文的 `queue.*` 路径自动派发；不能手动预留同一后项。Task 写清问题、希望改变的结果和唯一当前责任后，Lead 按实际职责选择承接者：规范负责人处理项目 skill、任务写法及工程方法，功能开发负责人处理业务能力，产品文档负责人处理产品模型。职责名称不表示已经建立 Role 或承载；先查正式记录。普通领域修复无需先经过规范负责人审批，跨域工作只需明确文件所有权和最终回收者。Lead 在这里是本项工作的协调责任，不新增平台权限或中心审批岗位。

| 交接时点 | 谁做什么 | 回读什么才能继续 |
| --- | --- | --- |
| 选择责任 | Lead 读现有 Role；适合就沿用。没有合适职责时先说明缺口与临时承接办法，需新持续职责再走试行。 | 正式 Role 承接时核对 Task owner；临时逻辑 owner 则写明实际执行者、权限和人工交接，不推定已绑定承载。consumer 是实际使用者身份，不拿 Role ID 代填。 |
| 选择承载 | 有执行授权者核 Role 绑定和 Session。已有空闲 ready owned Session 可供普通 Run 复用；无可用实例再按上节建立。 | 真实 project sessionId、roleId、原生 Thread 和 cwd，以及 Task/Session 上无在途或 unknown Run。ready 只表明可用，不证明正在工作。 |
| 固定并启动 | Lead 核正文、验收和所需固定来源，正常 start 后显式 reserve Run；执行者读自己的身份与固定 context。 | TaskRevision、basis 与 Run 输入一致；wrapper 仅是入口，不据此推定 worker 权限。普通静态 Run 不调用 worker.submit。 |
| 接收交付 | 普通 Run 执行者在本轮仍有效时以本人身份 `ordinary.submit` 固定产物与检查，终态封存器核 Run 后登记 Delivery；Lead 回读 submission、Run 和 Delivery。旧 direct Run 缺固定收件事实时按旧合同由有权者核实登记。 | 固定产物修订/hash、提交作者、实际检查与封存状态；Run 完成、Delivery、使用观察和 Task 关闭分别核对。要求使用时由声明消费者实际使用并记录。 |
| 返工 | Lead 把具体未满足的原判据、复现和下一责任留在原 Task 的反馈中。改正文或依据前先处理在途/未知，再按 reopen→update→start 建新修订。 | 保留原 Run/交付/失败观察，新 Run 只承接新固定输入；不因验收失败另造同工作的 Task。 |
| 下一项工作 | Lead 明确分派第二项真实 Task，核 owner、固定输入、当前授权及空闲状态后，显式在原 Session 预留新 Run。 | 两项 Task、两次 Run 对应同一项目 Session 和同一原生 Thread；新聊天、同名 Role 或相同 cwd 均不能代替。常驻承载不因首 Task 结束自动关闭。 |

普通显式路径可保留同 Session 连续承接，但下一项仍须 Lead 驱动。受限自动 Loop 只在自己的来源、职责、范围、预算及活动状态内接续，当前逐 Dispatch 新建 Session；`role.bindSession` 不让 Loop 自动选择原常驻承载。通用常驻路由、任意 Desktop 聊天挂载与自动唤醒不可据此宣称已实现。产品语义见[任务与过程文档](../product/tasks-and-documents.md)、[工作台](../product/workbench.md)及[Codex 承载关系](../architecture/codex-integration.md#任务职责与定时触发)。

本机受限服务已提供同一 owned Session 的常驻队列路径；每次操作仍先核实际 CLI 构建的 `help`、`command types` 和各 `command schema`，再以所连接服务的真实读回与现行授权确认可用的 `domain.*`、`role.classify`、`host.*`、`queue.*` 和 Task `discussion.*`，不凭仓库源码或旧帮助推断当前服务能力。帮助与 schema 来自当前 CLI 构建，升级服务不会自动升级已安装的 CLI。Task `context` 中固定的领域 ID 与按观察时间读取的当前路由元数据应分开理解，路由信息不复制正文、也不授启动权。Lead 先核 Role/domain 映射、owned Session 与当前精确授权，为已封存的进行中 Task 明示排序理由、依赖、消费者、总 Run 预算，再采纳队列版本。未领取时改序用所见版本 CAS；Task 正文或依据变化须修订条目并重新采纳。队列控制者领取时重验当前 grant、绑定、Task 输入、同 Session 占用和未知 Run；每次续跑计入同一预算。外部 Desktop link 即使已核人工领取，也不能填作 owned Session 自动派发。Loop broker、常驻队列控制者与业务 CLI actor 各按真实身份行事，不互相代签。

已取消 Task 的原 claim 若最后一次 Run 明确为失败或中断，队列控制者可用 `queue.stop` 记录原因与下一责任，并以原 claim、最后 Run 及条目、Run、恢复 gate 的所见版本作 CAS。命令在同一事务内重核当前控制者、Task 已取消、无在途或未知 Run/消息，保存不可变的停止决定，释放占用；`read resident-queue ID --attempts` 可回读 claim 的 `releaseKind`、停止决定、原尝试和预算。停止的 `release_kind=stopped` 不构成通过或消费者使用，也不满足依赖项的 accepted 条件。原恢复 gate 仍需 Lead 读取并另行作 `runtime.session.recovery.resume` 决定，随后才能承接新队列工作；未知结果先以原 operation 对账。

执行者用自己的业务身份读固定 context 与本 Run 的 Task 通道；问题、答复、进度和阻塞引用固定过程 Document 修订。发出、收到、已读、实际采用和解决各看独立事件/回执。在途 Turn 不接收静默改写；需要答复接续时，原 Run 已知终态后由当前有权控制者用 `queue.continue` 固定前一通道的真实问答，在原 Session 开新 Run，并核输入含精确答复；若答复改变 Task 范围，先按普通任务改版和队列重采纳处理。无问答的返工或动作结算先由 Lead 正常修订 Task、封存新的业务输入，再 `queue.amend` 并重新 `queue.adopt`；随后 `queue.continue` 可省略问答，仍固定理由和前次通道。只推进生命周期版本而未改变固定业务输入时拒绝续跑，也不消耗尝试预算。受限工程动作按[工程交接](#仓库工程任务与动作交接)保留请求、批准及实际执行回执，外部结果 unknown 沿原 ID 对账；`request` 不授执行权。普通 Run 的执行者按[本人提交](#普通-run-本人提交与终态封存)在终态前签署结果意图；封存器核已知终态并生成当前固定 Delivery，Lead 回读两者。声明消费者亲自对同一 Delivery 签 `used`（要求使用时），有权者再核判据并关闭 Task；服务据此自动登记队列 claim/entry 的 `releaseKind=accepted`，依赖的后项才可领取。`accepted` 不是 Delivery 状态，Run 完成或消息回复都不放行；条目预先允许有界释放时，无依赖后项的提前放行须 Lead 留有界决定及原 Task 下一责任，依赖项仍等验收。原 Session 的两项真实任务已按队列顺序完成问答接续、独立交付与消费者使用后放行；其他任务、失败分支及 external Desktop 自动启动未据此验收。结果 unknown 仍按原 Run/操作 ID 回读，答复发送不等于被采用，工程动作请求、批准和实际执行须各查自己的回执；操作者以实际 CLI 构建、所连服务的真实读回及现行授权为准，实跑范围统一见[当前基线](../roadmap.md#当前基线)。

### 受控 Session 故障恢复与配置变更

#### 受管宿主失联与原会话恢复

HTTP 健康仅证明 coordinator 可访问，不证明受管原生 runtime 在线。先核 `session` 身份及当前 `help`；用 `read session SESSION_UUID --recovery`、原 Run/Turn、消息与队列回读 Session/Thread/Role/profile、gate、原生终态和观察时间。PG 的 `owned`、`ready`、`busy`、`running` 是持久记录，不能单独证明当前 writer 或执行。Turn 空闲不证明锁已释放；`lsof` 显示锁文件被打开不能单独证明锁模式。Desktop 读历史、输入框可见和实际写入控制权分开核。现行已核原生版本有跨进程 writer 锁，`serviceName` 只是 metrics 标记。

优先用当前宿主的正常释放／交还合同。外部 writer 仍活动、原 Turn 或后代在途、结果 unknown、历史或完成时间缺失时，保留原 ID 与占用，按原操作对账；不重投、清额度或新建替代 Session。特定已核版本且用户明确授权、指定原聊天空闲并无在途业务时，一次 archive/unarchive 可作为有界应急释放：核同一 Thread ID、历史和 writer 实际释放，失败或结果含糊即停。它不关闭项目 Session，也不证明长期交还已修复；不默认退出整个 ChatGPT。影响其他活动聊天的停机先约定维护窗口，不删锁或强杀共享 Desktop。

冲突消除或新派发已正式隔离后，有权者读 `request schema runtime.recover`，以 `request runtime.recover --project UUID --file PRIVATE_JSON --receipt LOCAL_UUID` 请求恢复原生连接；正文为空，本地 receipt 用于原请求对账。随后读取精确原 Run 与 bound Turn 的原生历史、终态及 `completedAtUtc`。`request schema runtime.reconcile` 要求正文含原 Run 的 `expectedVersion` 和 `reason`，目标由 `--id RUN_UUID` 指定，可用 `turnCursor` 续读历史；只有 runtime 在线、PG Run 已是 `completed`／`failed`／`interrupted`，且原 Turn 有可核终态与完成时间，才用 `request runtime.reconcile --project UUID --id RUN_UUID --file PRIVATE_JSON --receipt LOCAL_UUID` 对账。它不能直接结算离线的 PG `running`。分页 `partial` 表示未写入，沿返回游标继续；回包未知先查原本地回执和原 Run/Turn，不换 ID 盲重试。

当前 preflight 可能在 `beginDispatch` 后才遇外部 writer 冲突，恢复前须排除冲突或正式隔离新派发；不能从一次 recover 请求推断队列消息安全等待。恢复后核原生 child、writer、原 Turn 结算、同 Thread 真实待办接续、执行 profile、后续 grant 额度及 `blockedReason`。预算耗尽与再次失联分开记录。此应急恢复的观察不证明所有版本、平台或根因修复；选择与停点见项目 Skill 的 `.agents/skills/evoloop-workflow/references/owned-runtime-recovery.md`。

### 精确的原生 writer 拒绝后接续

仅当原生 `thread/resume` 明确返回请求的同一 Thread 的 `-32600 active writer`，并且该操作尚未调用 `turn/start`，coordinator 才在原 Run 或消息 processing 保存 `preTurnProof`。普通超时、丢失回包、历史暂未找到 Turn、PG `owned` 或 Desktop 输入框均不是此凭证。先从原 Run 或消息详情读回 `operationId`、版本、`preTurnProof.status=observed`，从 Session recovery 读回 `blocked` gate 的版本及精确 cause，并核当前宿主已合法取得原 Thread 的写入控制权。单独的 HTTP 可用或 runtime `ready` 不证明控制权。

有本项目 `review` 和该 Session 精确运行授权的复核者，可分别调用 `POST /api/projects/:projectId/runtime/runs/:runId/pre-turn-continue` 或 `POST /api/projects/:projectId/session-messages/:messageId/pre-turn-continue`。正文为 `operationId`（本次复核 UUID）、`sessionId`、`originalOperationId`、`expectedVersion`（Run 或 processing）、`expectedGateVersion`、`evidenceRef`、`reason`；消息还要 `expectedMessageVersion`。服务端逐项比对原拒绝、同 Thread、当前 profile/grant 和 gate，持久绑定复核 ID、原请求和结果。完全相同的请求只读回首次结果，即使原生 owner 暂时离线；同 ID 改版本、对象、证据或理由会被拒绝，不能批准下一次拒绝。新决定仍要求 owner 可用及当前授权。回包未知时保留原正文与 ID 重试回读，并核原对象的 `preTurnProof.decisionOperationId`。`evidenceRef` 是复核者声明的交还依据；HTTP 成功不证明 Desktop writer 已实际交还。

泵只对 `approved` 的原对象按原输入哈希、原 operation 做一次持久 claim，再尝试原 Thread；claim 后回包丢失会回到对账，不能凭空再次取得许可。`attempting`、`consumed` 或无精确凭证的 `unknown` 不自动重投。再次遇到确证的 pre-turn writer 拒绝，须以新的 gate/版本和交还证据重新复核；任何已发 `turn/start` 的未知结果只能沿原 ID 查询终态。复核与接续均不新建 Run、消息或预算，也不代替正式的 Desktop 交还验证。

本次实现新增的命令先用 `command schema TYPE` 读取准确输入；纯事务决定使用 `command run FILE` 和唯一 operationId。需要复核时，`read session SESSION_UUID --recovery` 读取当前配置档案、激活状态、gate、最近正式决定、各关联队列额度与下一动作；`read session SESSION_UUID --events` 查看原生配置激活记录，`read resident-queue QUEUE_UUID --attempts` 对照 attempt 与Run状态，`read run RUN_UUID` 读Run绑定的 Task 修订、inputHash 和启动时配置快照。跨越写入回执未知时另用 `operation OPERATION_UUID` 或 `receipts reconcile` 回读原操作；回读缺字段、权限或存储错误必须保留为未知，不能显示为零或空成功。

Codex App Server 版本是协调服务的显式配置，不是 CLI 命令，也不会自动更新本机或全局 CLI。缺省为 `0.166.0-alpha.5.1`；`0.170.0`、`0.167.0-alpha.3.2`、`0.166.0-alpha.6`、`0.154.0` 与 `0.164.0-alpha.11.1` 须显式选择。启动前检查将要执行的二进制版本及对应标准／实验 schema 指纹。版本或 schema 不匹配时停止接入，不绕过固定校验。0.167 在目标隔离环境的无模型协议检查不证明正式模型 Turn。运行中补入对应 `turn/steer`，支持的版本见[Codex 协议能力表](../architecture/codex-integration.md#协议版本与可选能力)。执行配置切换对应 `thread/settings/update`，仅 `0.166.0-alpha.6` 启用。即时输入能力查询按 Session 实际运行时与版本回答，不再由全局默认运行时推断。现代协议的 `currentTime/read` 只返回精确绑定 owned Thread 的只读时间；`model/list` 能列出模型不能证明 Turn 接受了该模型或实际使用了它，模型确认仍由 Lead 和真实运行证据完成。旧配置的 `readOnlyProtocolVerified` 仅解析兼容保留，忽略其值，不再要求设置或作为新 Session 准入条件。

`runtime.session.executionProfile.revise`（已经有思考强度的 Session，`reasoningEffort` 必须写；写 `null` 是回到模型自己的默认，只有 Claude 收）需要 Session 写权限与 Session 决定权、目标 Session 在该身份可见范围内、当前有效执行授权、Session 与 executionProfile revision 的预期版本、Lead 已核的目标模型证据和理由。命令保留原字段并将 sandbox 固定为 `danger-full-access`、approval 固定为 `never`；模型与思考强度同改要求原 Session 的完整权限已确认。它只提交新的不可变 profile revision，不修改 Session ID、原 Thread 或旧 Run snapshot，也不伪造 Run。随后以单独 durable activation 在原 Thread 应用配置。旧配置的 full/never 权限仍按原生 resume/start 回执核；同时选择模型与思考强度时，未加载的原 Thread 先用最后确认配置加载，再在同一原 Thread 提交 `thread/settings/update`，其空回包只说明请求入队，只有精确 `thread/read` 的同 Thread、idle、model 与 reasoningEffort 读回才可标为 active。拒绝（包括发送前就拒绝）记 rejected，可以直接保存新目标；回执未知或读回不完整记 unknown，协调服务先只读对账，Thread 空着且仍是旧配置时自动把同一修订再应用一次，不需要命令，也不用改数据库（见[执行配置修订](../architecture/codex-integration.md)）。已加载的 Thread 若权限回显不符，保持 unknown。即使 profile 已 active，仍须有权者另行执行 `runtime.session.recovery.resume` 才能解除对应 gate；activation 本身不启动后续业务。`read session --recovery` 的 configured model、active revision 与 activation state 是不同字段；Run snapshot 记录启动配置，不证明 provider 实际使用模型。逐 Turn telemetry 未持久采集时保持未知。

同时选择模型与思考强度前，服务会只读核原 Thread 的 Turn 历史。零 Turn 且没有可读取 rollout 的 Session 会在保存前明确拒绝，旧配置与首派资格保留；先在原 Session 用旧配置完成一次已授权 Turn，再重试。已有 Turn 的未加载 Thread 可继续走原有恢复路径；运行中的旧 Turn 不会因保存新目标而被中断。

CLI 可用 `models --project UUID` 查看当前身份获授权的原生模型与各自 `supportedReasoningEfforts`，用 `session profile show SESSION_UUID --project UUID` 看目标、最后确认版本及恢复门，再用 `session profile set SESSION_UUID --project UUID --model gpt-6-astra --effort max --reason "..." --evidence-ref "..."` 保存下一轮目标。CLI 读取现行 Session/version 和 profile revision 后以一次有收据的 CAS 命令提交；冲突须重新读取，未知结果用原 operationId/receipt 对账。已确认运行的原 Turn 保持旧快照并完成；未开始、正在派发或未知的原生操作须先对账。新目标保存后显示 pending，空闲时再激活；下一条业务消息或 Run 须等待 active。active 仅确认原 Thread 当前配置和后续 `turn/start` 显式携带相同 model/effort，不能代替逐 Turn 的 provider 实际遥测。迁移须在新服务启动前依序应用 051。

**换模型、改思考强度。** 运行时不能在已加载的 Thread 上原生改强度时——未开启 `executionProfileSwitch` 的 Codex（例如 `0.167.0-alpha.3.2` 和 `0.170.0`），以及每次查询本来就带强度的 Claude——沙箱、审批不变的修订不走原生激活：保存后立即生效（`activationState` 为 `active`，恢复门保持打开），从下一轮起每一轮都带上这个模型和强度（Codex 的 `turn/start`、Claude 的 SDK 选项），正在跑的那一轮不变。最近几轮都失败的 Session（例如原模型没额度了）也可以改；一轮都没结束过的仍然拒绝（`EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED`）。这条捷径只对比**已确认生效的配置**：头部修订还是 `pending` 或被 `rejected`（例如刚改过模型、尚未经原生确认）时，只改强度被拒（`PROFILE_NOT_ACTIVE`），先对账。强度必须是已知的写法（`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，区分大小写；档案表存不下 `none`，网关即使列出也不能保存），否则 `REASONING_EFFORT_UNKNOWN`；再按这个 Session **自己运行时**的集合校验：Claude Session 只接受 `low`、`medium`、`high`、`xhigh`、`max`，`minimal` 被拒（`REASONING_EFFORT_UNSUPPORTED`），即使模型目录里没有该模型。模型须是当前身份获授权的；是不是这个 Session 自己的运行时能用的，这条命令不查，保存前先用 `models --project` 核一遍。沙箱、审批不能跟着这条路一起改。新模型开始下一轮以前，原生 Thread 报的仍是旧模型，见[下一轮起生效](../architecture/codex-integration.md)。`session profile set` 的 `--model` 可省略，省略时取**当前生效**配置的模型（`activeModel`），不是头部的。模型目录为空、读不到或没有列出该模型时不阻塞修订；目录列出该模型的强度时，所选强度必须在其中（`REASONING_EFFORT_UNSUPPORTED`）。**读回**：Codex 在 `turn/start` 之后读线程报告的强度，且只有该线程最新一轮就是这一轮时才算数，记入 `run.bound` 事件（Run）或 `turn.effortObserved` 事件（消息回合、直接输入）：`effort requested=… observed=…`，不一致标 `MISMATCH`，读不到或不是本回合记 `unread`；读回时 `thread/turns/list` 与列表读取用同一个有上限的重试（0.167 在 `turn/start` 之后约 50 ms 内会回 -32601），Run、消息回合、直接输入三条起点共用，所以不会一律记 `unread`；重试用尽仍读不到才记 `unread`。Claude 没有读回，记 `unread`。**消息回合没有配置快照**：消息回合派发时核对配置修订还是不是刚读到的那一个。中间换过，这一轮不开始，那句话留在队里，下一次按新的发；直接输入同样核对，换过就存成一条排队消息（`PROFILE_CHANGED`）。所以一轮发出去的模型和强度，就是它开始时生效的那一份；`turn.effortObserved` 的 `requested` 记的也是它。验收强度时用与全局默认不同的值（例如默认是 `max` 就验收 `low`）。有 `thread/settings/update` 的版本仍走原生激活。

Session 的视觉身份作为现有 `session_profile` 的属性按精确 `owned:UUID` 或 `external:UUID` 保存，与运行状态、模型和名称分开。应用 052 迁移后，旧 Session 会按稳定顺序获得默认颜色与图形，新建 Session 自动保存默认身份。用 `session identity show owned:UUID --project UUID` 读已保存身份；有 Session 类别与决定权者用 `session identity set owned:UUID --project UUID --color teal --mark brackets --reason "..."` 修改。CLI 先读当前版本，以 `session.identity.set` 的 CAS 命令保存并回读；冲突重读，结果未知按原 operationId/receipt 对账。前端目录与已证来源的对话只使用该 Session 的身份；actor、Task 关联或消息目标不证明发言来源。此变更依赖 schema 052，部署时在 051 后迁移，再启动候选服务。

`queue.extendBudget` 由登记该队列的当前控制者提出，须同时给 `expectedVersion`、`expectedMaxRuns`、严格更大的 `maxRuns`、`evidenceRef` 与理由。它保留旧 attempts 与 decisions，不自动 unhold、adopt 或启动；读取新队列 version 后须重新采纳。`queue.retryFailed` 只接受原 claim 最新且终态明确为 `failed` 或 `interrupted` 的 Run；保留来源 Run 状态，不把 `interrupted` 改写为 `failed`，禁止 `unknown`／`completed`。每次都由控制者显式复核影响、固定输入与原 claim，并要求 Run version/inputHash、当前 Task 修订、`expectedExecutionProfileRevisionId` 指定的受审目标配置、gate version、队列 version、原 claim、pin 消息、原因及依据全部精确匹配。输入检查比较原 Task 的固定业务签名，确保工作内容未变；新 Run 使用新沟通通道和执行封套，因此同时留存 sourceRun/sourceInputHash 和新 Run 的实际 inputHash，不伪称两份完整 Run 输入 hash 一致。retry 消耗同队列预算且最多为来源 Run 创建一个 successor，不自动重试。

当已知失败的同 claim retry 完成、原 pin 消息已结算且 gate 为 `awaiting_acceptance`，独立验收若要求同 Task 返工，Lead 可按普通规则 `task.reopen`、`task.update`、`task.start`、`queue.amend`、`queue.adopt` 固定修改后的业务输入；也可引用前一 Task 通道的真实问答。随后显式 `queue.continue`，并提供 `rework` 的 `expectedGateVersion`、最近 completed Run ID/version/inputHash、当前 active 的 executionProfile revision ID 与 `evidenceRef`。仅固定业务输入确实改变，或引用前一 Task 通道的真实问答，才能在原 Session、原 claim 下获得一次精确 Run 许可；自动问答调度不提供这项返工授权。新 Run 计入原队列预算，保留旧失败、retry 决定及消息 pin；返工 Run 完成后仍待验收，失败或未知则重新阻断。无关 Task 与普通消息不能借此启动。先用 `command schema queue.continue` 核实所连服务的实际字段。

若故障时已有原消息 M 排队，retry 成功前 M 不会启动；指定 A retry 确认 completed 后，仅该 pin M 获一次处理许可。M 成功后 gate 停在 awaiting acceptance；Lead 仍须按原规则核当前交付、由声明消费者签 used（如适用）、再关闭 Task；恢复 gate 与原 claim 的 accepted release 还须按本段故障路径的实际决定和回执核对，随后才可开放 B。若条目已按预先授权的有界规则正式释放，gate 也不会自动开放；有权者须再执行 `runtime.session.recovery.resume`，并保留有界释放来源。依赖该条目的 B 仍须看到 `accepted` release，有界释放不满足依赖，也不能改变 A 的原 accepted 规则。无 claim 的普通消息失败等其他可恢复情形，也由 `runtime.session.recovery.resume` 在 exact cause/gate version 和已对账结果下登记显式决定；未处理的原排队消息保持 pin；已终态或取消的原消息只可经正式 resume 清 pin，不可换成新消息或重播，也不接管尚未结算的 unknown。任何 failure/unknown 都保留并重新阻断，不清除、不自动重试；额度已获授权仅使有界命令可用，不构成无限执行授权。本段只说明故障后的 retry／恢复合同；这条故障恢复路径的真实原生模型接受、A→原 M→B 和 Lead 验收仍待验证，不否定上文已核的正常 owned 队列路径。

排查时沿原 Run／消息 operation 与 Thread 回读具体阶段。普通消息已保存 boundTurn、但 `thread/turns/list` 暂时未列出时，只有当前连接 NativeObservation 的 Thread、Turn ID 与 boundTurn 精确一致，且当前 Thread 不是 `idle`／`systemError`，才可能暂缓误记 unknown。`inProgress` 要求 Thread 当前为 `active`，不设静默时长；终态通知只等待最多 30 秒历史可见窗口，并以该 Turn 首次终态通知时间为固定锚点，后续状态/Item/usage/重复终态通知不得延长期限。超时仍记 unknown。其他缺失、过期或不匹配保持原停止规则。暂缓不等于消息完成或 gate 重启，仍须等待同一 Turn 的终态与 Item。启动、绑定或权限确认回执未知时保留 unknown，只对账原 ID；不得换消息、创建替代 Run 或将原失败事实改写为成功。普通消息不另有业务 profile restore 阶段。

核当前记录可从 `list roles`、`read role ROLE_ID --bindings`、`list sessions`、`list runs` 和 `task TASK_ID` 开始，均带实际 `--project`；详情按 `help` 使用 `read session` / `read run`。Role 列表可分页；Session/Run 列表当前不接受 `--limit` 或 `--cursor`。用绑定关联 Session，再用 Run 关联 Task，不从会话名称猜当前任务。私有 ID、地址与回执放过程报告，不放公开规范。普通工作台是否能直接找到同样关系，须另做实际阅读验证；API 可读不等于页面可见，列表或讨论区缺口不能用文档说明冒充前端已补齐。

## 配置周期工作的接续

先用 `command schema schedule.create` / `schedule.revise` 核对当前输入。需要自动承接时，在新修订模板显式设置 `managedTarget: {loopId, stageId}`，指向同项目、已授权且已限定该 Stage 的 Loop 和 active Stage，并核模板责任者、日程 grant 与该业务职责的 runtime profile。缺省仍只创建普通 todo，不借下一次 tick 偷改旧日程范围。

创建/修订后读回日程修订与 occurrence；到期产生的 Task、其固定 Stage、源事件、认知及实际 Run 分别核对。认知复用这项 todo，不另外创建同工作 Task。暂停日程停止后续物化，暂停 Loop 停止新执行，两者都不代替中断在途 Run。结果未知保留原操作/UTC 实例键，不凭下次触发重复启动；旧修订 queued 的处理仍须明确核对。完整状态边界见[日程合同](../architecture/contracts.md#可选的受管目标)。

## 受管执行与自动接续

自动循环使用同一 CLI、业务 core 和 App Server，另有独立的编排命令与回执。`command types/schema/run` 同时发现两类命令；编排命令发往 `/api/orchestration/commands`，原业务命令仍发往 `/api/commands`。用 `list loops`、`list inbox --loop ID`、`list dispatches --loop ID`、`read loop ID --events`、`read dispatch ID` 和 `read submission ID` 回读。编排操作在 `/api/projects/PROJECT_ID/orchestration/operations/OPERATION_ID` 核对原 actor 与命令摘要；CLI 不自动重发。显式 `receipts retry` 只支持其纯事务白名单，原生启动和封存等阶段先对账。

动态职责的首包可用 `command schema division.decide` / `division.revoke` / `worker.decision` 查看受限命令，以 `read policy UUID`、`read binding UUID`、`read loop UUID --events` 和原 operation 回读固定选择、授权及历史。`division.decide` 只能在认知父 Dispatch 已接受、其 Run 仍活跃且尚未签最终 worker Decision 时记录一个持久意图；它固定来源事件、父 Dispatch、Document 修订/hash、首 Task/version 与现有或试行 Role。非方法分支必须命中外置 `runtime.delegationTemplates` 的精确 project/Goal/Loop/首 Task、资源、期限及版本/hash。模板可通过 `decisionActorIds` 明示控制者，或通过默认空的 `cognitionRoleIds` 明示本 Loop 认知 Role；后者还要由服务端核真实 broker 的 parent/Run/Task/Loop 身份，不能仅凭角色文字。`waiting` 的 `worker.decision` 须引用同一父 Run 之前记录的唯一 `divisionDecisionId`；`no_action`、`stop`、`failed` 不消费意图。新增 Role 必须经原有 `role.propose` / `role.decide accept-trial` 正式规则，既可使用此前已接受的试行 Role，也可在明确创建许可下与分工决定原子提交；模板至多允许一次新职责分配，撤回不归还名额。旧单 Role runtime grant 不代表可委托。要在同一次 `division.decide` 内新提出并接受试行 Role，模板另须显式设置 `newRoleAllocation.creation: {allowProposeAndAcceptTrial: true, maxTrialDays: 1..90}` 并更新 revision/hash；命令携完整 `proposedRole` 与 `expectedFirstTaskOwner`。首 Task 必须仍为精确版本的 todo、同 Goal／Stage 且无在途或未知执行；试行回看不越模板到期。研究者需有权读回固定诊断 Document 原文，服务端按其身份核读；控制者以自身 reviewer 身份在同一项目事务内依正式 Role 规则接受试行，留下两条 Role 操作/效果记录并累计占用名额。原 operation 可回查和原样重放，异载荷拒绝。创建决定先固定 Role、binding 与不可变 Loop policy，不直接转移 Task 或启动 Session/Run。父 Run 已知完成且最终决定为 waiting 后，controller 才能在原预算内预留 child，经普通 Task 更新和 `division.confirmTransfer` 确认交接；目标 worker 之后需按自己的 Run 与固定原件签 `division.ackHandoff`。隔离测试覆盖该接续路径，真实 native 试行和实际收益尚未验证。既有静态 Loop 的预算、来源与历史派发保持原值，历史 child 按派发时 policy 核验，当前新启动仍需现行授权。

管理员一次配置项目职责、目录、scope 与预算，再 `loop.enroll` 固定 Goal/Stage、起始事件基线、认知职责及允许的业务职责。循环不扫描并启动历史 todo。认知先读取真实依据，核对可复用的 Stage 待办；合适且无在途或 unknown Run 的 todo Task 可按观察到的版本申请子派发，不同工作才新建 Task。`cognitive_review` 与 `next_action` 分别承载同一来源的认知与后续动作，正式子派发在父最终决定前提出，引用父认知 Dispatch；父 Run 已知终态且封存副作用已知后即可执行，无需父报告或 Delivery。每项 Task 不需要人重新开始或预留。业务结果经独立来源订阅去重回到认知。

后台 runner 已运行时，需研究首轮认知的正规顺序是 `loop.enroll` 指定可选 `initialState: "paused"` → 在该 Loop 当前 version 上 `loop.studyMaterial.declare` → 回读后以 `loop.state active` 启动。暂停期间后台轮询不会创建认知 Task、Dispatch 或 Run；声明只固定材料，不刷新预算。省略 `initialState` 仍按旧合同立即 active，原 operation 摘要和回执可原样重放。不能先 active enroll 再赶在下一轮扫描前抢声明。

真实执行轨迹的认知研究先由有项目管理权限和决定权、且对来源 Session 有读取权的非 worker 在当前 active Loop 上调用 `loop.studyMaterial.declare`。以 `command schema loop.studyMaterial.declare` 查看字段：声明一个来源 Task 的固定修订和最多十个已正式采纳的 Run decision ID，指定配置中的 controller actor，并用当前 Loop version 做 CAS。来源 Run 必须终态、Session ready，且当前执行 grant 仍允许读取；来源 Task 与被研究业务 Task 已正式完成并不妨碍声明。`read study DECLARATION_ID` 回读服务端解析出的 Run ID、目标 Task 修订和输入 hash，`read loop LOOP_ID --events` 回读声明与撤销。每个 Loop 同时只有一个当前声明；`loop.studyMaterial.revoke` 使用当前 version 撤销新读取权，保留历史 operation、decision 与固定引用。声明不重置执行预算。

controller 为新的认知 inbox 自动创建 Task 后，把声明中的每项 Run 作为正式外部引用复制到该 Task 的精确修订，再按更新后的 Task version 请求派发。复制中断以同一 operation ID 恢复，不提前开 Run；复制不全、来源 slot 被替换、Session 关闭、grant 撤销，或原声明者失去当前项目管理权限、决定权或来源 Session 读取权，都会阻断新复制、派发和 trace 读取。未声明时仍按普通认知流程推进，但不会自动得到轨迹权限。有 Task 决定权的身份直接执行 `reference.task` 正式采纳 Run 的既有语义保留；受管 worker 只能读自己 Run 固定 Task 修订实际包含、且仍有当前来源与自身执行权限的轨迹。新 slot、正文里的 UUID 和事后给自动 Task 补普通引用都不能扩大自动研究范围。

自动执行中，Task 的 `documentIds` 选择所需过程输入。首次开始会显式封存这些文档的 published/adopted 修订；已有关联但未发布或归档的输入会阻断，不被静默忽略。已有 basis 沿用固定来源及保留决定。过程报告交付使用 `#/p/PROJECT_ID/documents/DOCUMENT_ID?revision=REVISION_ID` 固定入口，`artifactRevision` 与 `contentHash` 要和保存后回读的原文一致，供后续认知精确读取。

受管 worker 使用原生输入提供的私有 wrapper，只带固定 Loop/Task/Run/Session 和职责的独立短期身份。运行期间读取 `context` 和固定原件，并在终态前通过 `worker.submit` 提交有署名的交付意图，或以 `worker.decision` 说明无动作、等待、失败或停止。终态回收者核对原身份、输入修订/hash、原 operation 与实际业务日志后封存 Delivery；提交人和封存人分别留证，final 摘要不代填交付。已终态或 unknown Run 不接受第一次补交；真正终态前已提交的同 ID 操作仍可回读。具体执行方式见仓库内 `.agents/skills/evoloop-workflow/references/managed-workers.md`。

worker 读 Document 一律指定修订：`document ID --revision REV` 或 `original ID --revision REV`；无版本详情和修订列表被拒绝，自己曾写过或任务曾关联也不能借此读取别人后来改写的正文。新建报告直接使用 `document.create` 回执里的 `revisionId` 核对原文，普通负责人身份的文档入口不受这项 worker 限制。

暂停/停止阻止新派发和原生启动，不撤销已经在途的有效凭据；既有运行可在原范围提交、回读和收尾。撤权或到期另行处理，结果不明保留原 ID。未署名、封存未知与缺少职责保留待处理证据，不凭 Run 完成自动 close Task。首片为每次派发建立独立 managed Session，尚未复用会话，也不自动创建永久 Role、桥接 Desktop 或完成长期分工研究。

独立消费者的 `observation.record` 会经真实操作回执与 actor 核对后进入认知来源，按 Delivery 当时的固定 Task 修订、Stage 和 Goal 去重归属；生产者自报和本 Loop 认知自己的观察不算独立使用。认知可据技术失败等其它新证据采取授权内行动，独立观察只用于证明实际消费和效果。

已确认终态却没有署名提交或决定的 Run 会留下 `dispatch.gap`，释放并发，并在原 Loop 的预算、暂停与来源去重约束内进入认知入站。自动恢复最多一跳：恢复认知自身再缺提交时保留新缺口，不自动反复创建恢复工作；有权者核清原因后的显式处理仍须校验原来源与剩余预算。新认知读取原 Dispatch、Run 和执行时的固定 Task 范围，决定调查、修复、等待或停止；不会复活旧凭据、重发旧原生运行、替旧 worker 补签或凭缺口登记交付。旧格式缺口通过原操作回执及原 Run 的不可变绑定还原依据，无法核对时保留缺口。未知 Run 或封存结果不明仍保持原身份与占用，不走此自动恢复分支。

worker 凭据的有限有效期由外部配置 `orchestration.credentialTtlMs` 决定，默认一小时，可在一分钟至一天内按实际运行时序校准。到期后不能首次提交；改配置只影响后来新签发的凭据，不延长旧文件。凭据校准与缺提交恢复是两项独立验证：不能靠重置 Loop 预算或重复失败来替代它们。

## 当前边界

具名读取、固定 context/原件、专用请求 schema、持久回执与服务端核对已实现；当前能力以 `help`、`command types`、`request types`、对应 schema 与实际读回为准。新上下文 Agent 已仅经业务 skill＋CLI 完成一项隔离静态归档任务：上游改版显式保留旧依据，交接引用错误产生的两次失败保留，修正版经另一 Agent 实际读取和字节核验后关闭；普通工作台独立只读 QA 可见相同固定原件、交付、观察和旧历史。整合检查与 C1—C4 当时的记录见仓库历史提交 `aefa81ee1` 的 `docs/references/roadmap-history.md`。这核验了机器入口与人的观察面能够接续，不能替代真人亲用或证明整体产品效果。生产可靠性与长期效果仍需独立验收。

C5 补充验证了新模型：一项 Task 无需预建主文档，经 CLI 一次创建后直接读取正文、开始并交付；首版错误深链的失败观察保留，修订时实际走 reopen→update→start，省略 basis 仍继承原归档修订。修正版经另一 Agent 重读固定 context、导出并核验 355 字节 HTML/CSS/SVG 后关闭，普通 GUI 独立回读相同正文、交付和历史。图在 390px 下保持可读字号并内部横向滚动；这些仍是隔离样本与 Agent 使用，未升级既有预览或证明真人体验。

## 读取分工讨论与具体承接路径

先用 `list discussions --project UUID --kind allocation` 找探索讨论，再用 `discussion UUID` / `discussion UUID --events` 及固定 Document 原件读问题、备选和决定。未决或暂不增员也可有讨论，不需要先创建 Role。关系较多时不要把全部事件下载到前端再筛：

```sh
npm run --silent cli -- allocations --project PROJECT_UUID --role ROLE_UUID --limit 20
npm run --silent cli -- allocations --project PROJECT_UUID --session external:HOST_LINK_UUID --limit 20
npm run --silent cli -- allocations --project PROJECT_UUID --discussion DISCUSSION_UUID --limit 20
```

三个过滤器恰选一个。用返回的原 `nextCursor` 取下一页；`resetRequired` 时重读首屏，换项目/身份/过滤器也重置。命令只发一次有界读取，不自动追完全部分页，不产生分派或模型运行。旧的无kind讨论列表保持原行为；kind筛选还支持direction和task_collaboration。

关系返回决议与目标固定修订、当前状态和来源；旧决定的固定正文不能被讨论最新 Document 偷换。同 Task 修订的 accepted 历史才能提供确切 Session，assigned 或同 Role 成员不算接受；direct与lead-observed的署名分开。正常未关联为空页；权限、对象不存在、未安装能力或存储故障按错误处理，不改成空成功。已有 Task 尚无分派时，`work assignment UUID` 正常返回null，供首次分派；未知Task仍拒绝。

要把新决定落实为可追溯事实，按当前 `command schema` 核字段，正常记录讨论决定，并用 `discussion.action.link` 固定当前 Role/Task 修订；Task先start后再固定分派和接收。写操作沿原operationId、版本和回查规则。链接本身不创建角色或授予执行许可；没有完整实际使用证据不得借此关闭任务。

### 普通消息累计用量与旧试用 grant 转换

普通消息 grant 省略 `maxTurns` 表示不限累计次数；显式正整数仍为上限。历史 `used` 继续累计。Session snapshot 的 `ordinaryExecution.messageBudget` 在精确 grant 和计数核实后给出 `used`、`limit`、`remaining`；无限时后两项为 `null`，未核计数时该字段缺失。账户模型额度、Task 和队列尝试上限须分别核对。

Root 可在私有静默维护窗口以 `node scripts/prepare-unlimited-message-grants.mjs PRIVATE_CONFIG PRIVATE_SELECTIONS NEW_PRIVATE_CANDIDATE` 生成权限 0600 的新候选。选择文件是精确 `{projectId,sessionId,senderActorId,receiverActorId,receiverRoleId,cwd,expectedMaxTurns}` 数组。脚本要求旧 grant 启用、限额匹配、输出文件不存在，只移除指定 grant 的 `maxTurns`。发布前后读回原 Session/Thread、grant、累计计数、原消息和处理状态；回退保留的旧私有配置并按正常发布流程执行，不清计数或重放 unknown。

## Session 队伍

Leader 用 `evoloop command run` 提交 `line.append`（sessionId、taskId、expectedTaskVersion、reason）、`line.move`（entryId、expectedVersion、direction=forward|back）、`line.remove`、`line.resume`。读取：`evoloop get /api/projects/PROJECT/session-lines` 与 `/session-lines/events`。排队中的 Task 不能直接 `task.start`、`runtime.run.reserve` 或改派（`QUEUED_IN_SESSION_LINE`），先 `line.remove`。控制者不能把 Task 排进自己的 Session；这时 `line.append` 返回 `SELF_SESSION_LINE_FORBIDDEN`，应直接执行该 Task，不经队伍。

业务 Session 收到“执行确认请求”消息后，只做确认，不开始改文件：读固定 Task 修订，然后提交 `task.assignment.acknowledge`，`verdict=confirm`（`plan` 简短计划、`expectedRevisionId`）或 `verdict=return`（`missing` 列出缺什么）。确认后系统自动开 Run；退回的 Task 退出队伍、保持未开始。需要的私有配置：队伍调度程序随运行时启用而运行，Session 的业务身份取自 `residentQueue.roleActors`（没有则该项挂起为 `RECIPIENT_UNAVAILABLE`）。

## 按标题或编号跳到对象（只读）

项目成员可以用 `evoloop get '/api/projects/P/jump/titles?q=关键词'` 按标题中的连续文字查找任务和文档。结果包含每组匹配总数和每组最多十个对象，含已关闭任务与草稿文档。任务及其同名正文只返回任务。同名的独立文档仍可找到。

`evoloop get '/api/projects/P/jump?q=<文字>'`（CLI 暂无专门命令，通用 `get` 即可）按完整编号、8 位以上十六进制前缀或 PR 号（`#527` / `527`）在本项目内找任务、文档、智能体（owned 会话）、阶段、日程和交付，最多返回 10 条 `{kind, id, title, href}`，超出时 `truncated: true`。不足 8 位且不是 PR 号、没有匹配、含引号或 `%`、`_`、`;` 的文字都返回空 `matches`，不报错；需要项目成员身份，否则 403/401。前缀按主键范围查（`id BETWEEN 前缀补0 AND 前缀补f ORDER BY id LIMIT 11`，走主键索引）；PR 号按交付地址里的 `/pull/N` 在本项目的交付行里匹配，不走索引，落到所属任务的“交付与使用”。外部（非 owned）智能体不在范围内。

`evoloop get '/api/projects/P/jump/refs?q=a,b,c'`（Task a910ee96）是同一个查找的批量读：`q` 是逗号分隔的 1–50 个候选（每个不超过 40 个字符，完整编号、8 位以上十六进制前缀或 `#PR号`），按候选逐个在本项目内找，返回 `{results: {<候选>: {matches, truncated}}}`，每个候选最多保留 2 条 `matches`（1 条直接成链接，2 条以上链到 `/go/` 选择页，0 条保持文字）。超过 50 个、空、过长返回 400；不是项目成员 403/401；别的项目的编号查不到。工作台一页的所有正文候选合并成一次这个请求，用来把正文里的编号做成链接。

## 调度板与调度事件流

`work board --project P [--brief]` 读调度板：每个 Session 现在做的（Run，或由消息、即时输入开的这一轮，带开始时间和已用时长）、队伍里排着的项（Session 队伍 `session_line_entry` 与旧的批量队伍合在一起；顺序、状态 queued / held（挂起）/ claimed（轮到、正在启动）、来源、追加时间、已等待多久；“就绪但不在任何队伍里”同样排除 Session 队伍里的 Task）、排队中的普通消息数（就绪会话没有在运行的工作且最早的消息已等超过 30 分钟时，`overdueMessage` 给出该消息编号和入队时间，简版也显示）、恢复门阶段和模型服务暂停；还有就绪但不在任何队伍里的 Task，有组长的组另列在 `squads`（等那个组长决定的通知），就绪的 Task 归组长派的写明 `squad`；以及等 Leader 决定的事项（已送入或已看到、尚未处置的通知项，受阻的通知包，开放的决定请求，处于 `blocked`、超过 30 分钟且后面有排队消息的恢复门——`kind` 为 `recovery_gate`，排在这个列表最前、`--brief` 里也不会被截掉，`waitingOn` 写最近决定过这个门的身份，没有则任一复核身份可以 `runtime.session.recovery.resume`）。`--brief` 只留安排工作用的字段，不超过 6 KB，通常不到完整输出的一半；ID 保持完整，标题截短，没有内容的字段省略；超出时从各列表尾部丢项并写明省略了几项。Leader 每轮先读 `--brief`，要看某一项的全部字段再读不带 `--brief` 的完整输出。两种输出都带 `eventSeq`：这份快照读取时事件流的最新序号。

`work board`、`list sessions`、`session-work` 目录与快照里每个 Session 都带可用性：`work board` 与 `list sessions` 是 `usable`（`false` 时 `unusable` 列出原因），目录与快照是 `dispatch: {usable, reasons}`；`work acceptance` 的容量把同样的原因码写进 `missingCapabilities`。原因：`BUSINESS_IDENTITY_UNBOUND` 没有绑定业务身份、`BUSINESS_IDENTITY_NOT_WRITER` 绑定的身份不是项目写入者、`NATIVE_THREAD_UNAVAILABLE` 没有原生线程记录、`SESSION_NOT_READY` 状态不是 ready、`USABILITY_UNKNOWN` 判断本身出错或没有结果（按不可用处理）；`--brief` 同样带，`counts.unusableSessions` 是不可用的 Session 数。**不可用的 Session 不要派活，Session 自己存的 `state` 仍是 `ready`，不能当作可派**：向它预留 Run 会被 `SESSION_UNUSABLE`（判断不出时 `SESSION_USABILITY_UNKNOWN`）拒绝，对每个需要执行的 Task 都一样，拒绝发生在预留时，不产生失败的 Run。条件补上（绑定身份、身份成为写入者、线程恢复）后下次读取就恢复为可用，不留标记。判断依据是私有配置和数据库里的事实（与 Session 队伍解析收件人同一条规则），不看失败历史，所以偶发一次启动失败不会让正常 Session 变成不可用。同一 Session 连续三次以同一原因没能开工（预检失败或预留被拒）时，Leader 收到一条 `session_repeated_failure`，需求 Session 也收到一条消息。`work events --project P [--after SEQ] [--limit 1..500] [--wait 0..30] [--category notice|task|message|acceptance]` 按序号读调度事件，`--from ISO --to ISO` 按时间段读（回放；与 `--after` 合用时只在这段时间内续页）。事件含递增序号、时间、种类、从谁到谁、Session、Task、主体（种类、编号、Task 标题、可打开的接口路径）、变化前后的状态，**不含消息正文**。空闲 Session 上的即时输入开一轮记 `message.started`（不会同时记成排队）。种类：通知 `notice.created|packet_built|packed|sent|delivered|seen|handled|deferred|withdrawn|blocked|returned`（`notice.sent` 的 `next` 是 `new_turn` 或 `steer`），任务 `task.created|confirmed|returned|queued|resumed|turn|held|removed|released|reordered|run_requested|run_started|run_ended|delivered|started|done|cancelled|todo`（Session 队伍项的追加、恢复、轮到、挂起、撤下、移动、Run 结束放行都是 `subject.kind` 为 `line_entry` 的 `task.*` 事件；`task.released` 对批量队伍是放行、对 Session 队伍是 Run 结束放行，撤下是 `task.removed`），消息 `message.queued|processing|replied|failed|cancelled|inserted|started|stopped`，验收 `acceptance.arranged|delivered|blocked|observed|closed|reviewed|precondition_marked`。`--wait N` 是长轮询：暂时没有新事件时最多等 N 秒，等待期间不额外查库。返回 `resetRequired:true` 表示游标早于保留期（30 天）已清理的范围或超前于最新序号，先重读 `work board` 再从它的 `eventSeq` 续。浏览器订阅是 `GET /api/projects/P/work-board/stream`（SSE；首次用 `?after=` 打开快照的 `eventSeq`，断线后浏览器带着同一个 URL 和 `Last-Event-ID` 重连，`Last-Event-ID` 优先，缺口时发 `event: reset`）。保留期清理掉某个项目的全部事件后，最新序号取清理水位，重读快照后从它的 `eventSeq` 续读不会再被要求重置。

`work metrics --project P [--from ISO --to ISO]`（窗口含起点、截至终点前，不超过 30 天，默认最近 24 小时）按事件计算 Task 进队等待（`task.queued` 到 `task.turn`，按追加者分开）、普通消息进队等待、Session 有工作等候时的空转时间，以及新情况纳入时间。空转计算中，Run、处理中的消息和即时输入开的一轮都算在运行，挂起或撤下的队伍项不算等候。新情况纳入时间从通知产生算到包的 `notice.delivered`，没有则用 `notice.seen`。不走包的通知算到自身的 `notice.sent`。

普通消息结果在 `messageQueueWait`。按消息编号配对本窗口的 `message.queued` 与首次从排队进入 `message.processing` 的事件。`count` 只数有完整起止的样本，`longest` 给出秒数及两条事件的序号和时点，时长相同取入队序号较早的样本。将其中任一个序号作为 `SEQ`，用 `work events --project P --after $((SEQ - 1)) --limit 1 --category message` 读回，并核返回的 `seq` 是否等于 `SEQ`。

`waitingAtEnd` 是截至窗末还待接收方处理的排队消息数，`longestWaitingAtEnd` 给出其中的最长等待。窗末前已被取代、截至窗末仍待发件人确认或取消的消息，计入 `awaitingSenderDispositionAtEnd`。统计配对窗末前的入队、处理和取消事件，并用原消息的取代及发件人确认时点复原当时的责任。处理、取消、取代或确认恰好发生在截止时点时，归之后的窗口。尚未到窗末时，截止时点取读取时刻。

`withoutQueueExitAtEnd` 单列原事件口径下的数量和最长值。该口径保留所有截至窗末未见处理或取消事件的入队消息。两种最长值都给出入队事件序号、时点和截止时点 `cutoffAt`，可用上面的命令回查入队，时长相同取入队序号较早的一条。入队可以早于窗首。

没有待接收方处理的样本时，`waitingAtEnd` 为 0，`longestWaitingAtEnd` 为 `null`。窗口尚未开始或事件读取截断时，窗末统计各项均为 `null`。事件读取截断时，`truncated` 为真，两端同窗最长样本来自已读事件。

`cancelledBeforeProcessing` 数窗内入队后先取消的消息。`withoutEnqueueInWindow` 另列窗内从排队进入处理或取消且窗内没有入队记录的数量，常见于等待跨越窗首。

`messageQueueWait.firstProcessedInWindow` 用保留的事件记录按消息找首次离队。首次从排队进入处理的时点落在本窗时，计入 `count`。其中 `queuedInWindow` 是本窗入队，`queuedBeforeWindow` 是窗前入队，`missingEnqueue` 是保留记录中未找到入队事件。只有可配对的样本参与 `longest`，可按上面的命令核两端事件。首次离队是取消的样本另列在这组的 `cancelledBeforeProcessing`。尚未离队的消息看 `waitingAtEnd`。这组从事件存储单独取数，计到 `observedThrough` 前。没有可计时的样本时 `longest` 为 `null`，窗口尚未开始时整组为 `null`。

恢复闸门在 `recoveryBlocking`。看 `longest` 可读最长的连续受阻时段和涉及的会话，`peakSessions` 是同一时刻最多受阻的席数。`sessions` 和 `sessionSeconds` 给各席时长与累计，`unionSeconds` 给至少一席受阻的实际经过时间。同一席重叠只计一次，跨窗只计交集，最多计到 `observedThrough`。

`intervals` 给出原起点、恢复决定、已关闭会话的 `closure` 及裁剪后的起止。起点带事件序号时，用 `work events --project P --after $((SEQ - 1)) --limit 1` 读回原件。持续受阻的闸门可提供原有受阻时间和版本。用 `get` 读取 `recovery.link` 核对恢复决定，读取 `closure.link` 核对确认关闭时刻（`closeVerifiedAt`），或沿 `closure.eventsLink` 与 `eventId` 核对已确认关闭的原事件。受阻计时在确认恢复或关闭的较早时刻结束，窗前已关闭的席不贡献本窗时长。关闭请求仍待确认时沿原闸门计时。`waitingAtEnd` 为真时，时长是截至统计截止点已等的时间。

缺可证起点的记录列在 `missingStarts`。已关闭但缺可证关闭时间和恢复决定的记录列在 `missingEnds`，时长未知。汇总只累加可证时段，存在缺项时应一起阅读，没有任何可证时段且有缺项时汇总为 `null`。超过 10,000 段时，本组单独标明 `truncated`。

## Leader 通知包

Leader 收到的是“Leader 通知包”消息：先 `get /api/projects/PROJECT/leader-notice-packets/PACKET` 读每一项的状态与版本，读当前 Task 和固定来源，再用 `command run` 提交 `leader.notice.handle`（`command schema leader.notice.handle` 取结构）：`noticeId`、`expectedVersion`、`disposition`（`handled` 或 `deferred`）、`reason`，延后要写 `notBefore`；`packetId` 写是哪一包，可以不写，组长要写。团队文件里有组长的组，本组任务上的事送到组长；组长定不了的提交 `leader.notice.raise`（`noticeId`、`packetId`、`expectedVersion`、`reason` 写一句要统筹定什么），马上到统筹，自己那一条同时记成处理了。重复提交同一操作安全；版本过期（`VERSION_CONFLICT`）要重新读。只读到这包不算处理，一轮正常结束只记“已看到”。

写日报时，用 `work squads --day 2026-12-26 --project UUID` 读每个组这一天：办成了什么、退回几次、现在还停着哪件、报上去什么、几条停在组长那里。

被阻塞的包（读到后那一轮失败且恢复门关闭）不会自动重发，它出现在 `work` 的 Leader 索引（`blockedNoticePackets`，带包编号和提示）。先按 Session 恢复流程恢复恢复门，再用 `request leader.notice.recover --project UUID --id 包编号 --file BODY.json --receipt UUID`（body 只写 `{"reason":"..."}`，需要项目管理决定权）恢复这一包，其中的项进入下一包。`leader.notice.recover` 带 `expectedOperationId` 等四个 ID 的旧形式仍用于迁移前已有的、消息被拒绝的通知。包的步骤（打包、已送、观察）只由配置里的通知发送身份运行，不是 Agent 的命令。

通知有级别（立即/汇总，见[接口合同](../architecture/contracts.md#leader-通知层)）：立即项在包里行首标“立即·”，不等 60 秒、排在前面，来源是验收安排受阻、提交受阻、Run 结束未提交、Task 提问与阻塞、验收观察失败；验收观察按结论拆成 `observation_used`（汇总）和 `observation_failed`（立即）。只记录事件（Run 已按请求停止、关注项已解决、通知撤回）不是通知，读 `get /api/projects/PROJECT/leader-records`（`taskId`、`kind`、`limit`、`cursor` 可选，从旧到新续页）。

定时直派的三条写命令（`command schema` 取结构，都要项目管理权限和决定权）：`schedule.directList.set`（某个 Role 的直派名单）、`schedule.dispatch.set`（某个日程交 Leader 还是直接进队伍，含等待上限与每日预算）、`schedule.directEntry.withdraw`（撤下一个定时项，必须选 `cancel` 或 `to_leader`；普通 `line.remove` 拒绝定时项）。直派的 Task 不发待分诊，直派与跳过读 `get /api/projects/PROJECT/leader-records?kind=direct_dispatched`（或 `direct_dispatch_skipped`）。

例行健康用一次只读请求读全部：`get /api/projects/PROJECT/routine-health`（项目成员读取）按“逾期、连续跳过两次及以上、上次任务还开着、其余按下次时间”的顺序返回每个日程和定时任务系列的上次触发（时间、创建或跳过及原因、任务及其状态）、连续跳过次数、下次时间和逾期标记，日程另有最近 7 次触发 `recent`（旧的在前）；只读，不新增迁移，`complete:false` 表示定时任务读到上限被截断。

直派事实的只读入口只要项目成员读取，不要项目管理权限：`read schedule SCHEDULE --project PROJECT --dispatch` 读当前策略（无策略时为 `null`）；`read role ROLE --project PROJECT --direct-list` 读该 Role 的名单；`read schedule SCHEDULE --project PROJECT --dispatches [--limit 1..100 --cursor CURSOR]` 从旧到新分页读每次触发，`plannedAtUtc` 与 `read schedule SCHEDULE --occurrences` 的同一时间对应。HTTP 路径分别是 `/api/projects/PROJECT/schedules/SCHEDULE/dispatch`、`/roles/ROLE/direct-list`、`/schedules/SCHEDULE/dispatches`；游标只属于原项目和日程，不能跨项目复用。

## 待我决定

需要某个身份（例如使用者）决定时，不要只在对话里问：用 `command run` 提交 `decision.request.create`（`command schema decision.request.create`：`requestId`、`requestedFrom`、`subject`、`question`、可选 `taskId` 与 `options`，需要 Task 写权限），它出现在对方“待我处理 › 待我决定”里，答复后消失；对方在命令行里用 `work inbox` 的 `decisionRequests` 读到它（同一份数据，`GET /api/projects/PROJECT/decisions-for-me`）。**提完请求就结束这一轮，去做手上别的事：** 答复（或到期）后协调服务会给提请求的会话投一条系统消息，里面有请求编号、问题、答案、理由；收到后从停下的地方接着做，把结果发回原来的对话，不必另等使用者再发消息。请求会自动记下发起的会话和那一轮（取你的身份唯一的 `sessionIds` 项，或以你为接收人、正在跑的那个会话）；也可以显式写 `sessionId`。普通事项（`category` 标 `routine`）要在对方睡着时不空等，加 `expiresAt`（ISO 时间）和 `defaultAnswer`（有选项时必须是其中之一）：到期没人答就按默认处理，并告诉你“没等到答复，按默认处理”。**别的事没人答就不能办：** 花钱、对外、收不回的，还有没标类别的，带了这两项会被拒（`DEFAULT_ONLY_FOR_ROUTINE`），去掉再提，等对方答。以前带着默认提的这类请求，到期后告诉你“没人答，不要做；还要办就重新问”。涉及付款、以使用者名义对外说话、删了找不回来的事，用 `category`（`spend`/`outbound`/`irreversible`）标出来；都不是的普通事项标 `routine`，只有它能在群里答。花钱、放宽一条规则、对外许下的承诺、做了就收不回的事，都不能标 `routine`；标了 `routine` 又写了金额（PHP 1,234、USD 77、66元这样货币挨着数字）会被拒（`ROUTINE_MENTIONS_MONEY`），改标 `spend`；事实按“标签：值”写（例如“对象：acct-17”“金额：550”“能否撤回：10 分钟内可撤”）。`get /api/projects/PROJECT/decisions-for-me` 以当前身份读自己待决定的事项。收件人须持有本项目 Task 权限，且是人类身份或具有决定权的智能体。发起人凭 Task 权限可用 `decision.request.brief.set` 更新自己的简报，或用 `decision.request.withdraw` 撤回自己的开放请求；本项目具有 Task 决定权的身份也可代办这两项操作。被点名的身份用 `decision.request.answer`（带 `expectedVersion`，选项非空时答案必须是其中之一，需要 Task 决定权；`reason` 可不填）答复。`get /api/projects/PROJECT/decision-requests/REQUEST` 读单条请求和它的送达情况（`delivery.deliveredAt`、`delivery.readAt`）。

发起人自行改简报或撤回时，沿用创建请求的身份来源。旧请求缺少发起主体时，由项目 Task 决定权持有者办理。方法回看暂缺收件资格时，决定权持有者从 `decisions-for-me` 的 `pendingMethodReviews` 读取请求编号和版本，核对原收件人及当前身份后，用 `command schema decision.request.recipient.resolve` 准备请求，填写当前 `expectedVersion` 及具体核验理由。恢复后由原收件人从自己的待决定事项回答。

**按词找群里的话。** `evoloop group find --project P --has 词 [--group G] [--since T] [--until T] [--limit N] [--after NEXT]` 在看得到的所有群里一起找，群助手发的和群里来的都找，单号也是词。只有私有配置点了名的身份能用，每次找都留一行记录。密钥和密码先遮再找。引擎会截长输出，一次少要几条、分几次翻：还有没给完的，照回答里的 `next`、`since`、`until` 接着找。[找什么、谁能找](../architecture/group-assistant-harness.md#55-发送闸)

**群里作答。** 被问的人在群里直接回了（“A”“可以”“确认”），群助手不要让对方去工作台：用 `evoloop group answer --project P --group G --cursor C` 报那条消息（游标照读群输出里的 `cursor`；Leader 自己经发送闸发进群的答复用 `--outbound OUTBOUND_UUID`）。读群只用单独一条 `wechat.py read`（`python3 -B …/wechat.py read --id … --after … --limit 50` 这样就行，可以加 `2>/dev/null`）：不接管道、不加 `;` 或 `&&`、不存文件、不写注释，`--id` 写这个群自己的会话号；否则读到的消息不能当答复。这时上报留在 `waiting`（`waitingFor: plain_read`）：在这一轮里从这条之前的游标起，用单独一条 `wechat.py read --id <本群会话号>` 再读一次群就行，这一轮结束后服务自己结算并给你发结果消息，不用再报。满 24 小时还没被单纯读到才拒绝为 `MESSAGE_NOT_VERIFIED`，那时按同样的办法重读后可以再报同一条，最多 5 次；重读也找不到这条，才请本人在工作台答复。可以加 `--request 短号` 说明你认为它答哪一条，服务只拿它核对，不拿它挑。服务自己从群记录读发言人、正文和发送时间：发言人要是这个群配置里绑了身份的发言人，按标识认，不按昵称。结果 `claim.state`：`answered` 已关闭（在群里回一句已记下）；`clarify` 对不上唯一一条（包括这个群没收到过那条请求的短号），返回的 `send.text` 是那句“是指哪一条”，命令会经发送闸替你发一次（`--no-send` 时自己用 `send.command` 发，操作号不变），等对方回短号后把那条回复也这样报上来；已经问过时不会再问；`waiting` 这一轮的读群记录还没存下，服务稍后结算并给你发结果消息（你再报同一条拿到结果，就不再另发）；`refused` 带 `refusal.code`，例如 `NOT_AN_ANSWER` / `ANSWER_NOT_AN_OPTION`（不是整句对得上的答复；返回的 `send.text` 是给群里的一句提示，命令替你经发送闸发一次；同一个人、同一条请求一天至多一句）、`QUESTION_NOT_ANSWER`（问话，不发提示）、`SPEAKER_NOT_REGISTERED`、`MESSAGE_TIME_UNKNOWN`（没有发送时间又没点名短号）、`PENDING_ANSWERS_DIFFER`（请对方回“短号 + 答案”）、`NOT_ANSWERABLE_IN_GROUP`（只有标了 `routine` 的请求能在群里答；`spend`、`outbound`、`irreversible`、没标类别的请求和加群批准，请本人在 evoLoop 答）、`ANSWER_NOT_AN_OPTION`、`LETTER_WITHOUT_OPTIONS`。只有请求带选项时，单个字母才算选项。整条消息要恰好是：至多一个短号（开头或结尾），加上没有选项时表里的一个词（可以、可以的、同意、确认、好、好的、行、没问题、就这样、照办，可以连着两个；不行、不可以、不同意、不用、不要、先别、算了，只能一个），或者有选项时的选项字母或原文；中间只能有空白和 ， , 。 . ！ ! ～ ~，句末只能有空白和至多一个 。 . ！ ! ～ ~（“可以……”“好～～～”不收）。称呼、括号、表情、语气字、重复都不认（“好的呢”“可以[OK]”“不用了”“Leader：可以”都不收）。同一条消息再报只读回原来的结果（例外：被拒为 `MESSAGE_NOT_VERIFIED` 的可以再报，见上）。`evoloop group answers --project P --group G [--state …]` 读这个群的上报记录；不写 `--group` 是读所有的群，只给管项目的人。请求上会记 `answerRelay`（哪个群、哪条消息、谁代录），不会像本人在工作台答的。

写给日报读者的短文可在创建时用 `readerBrief` 提交。把要决定的事写成一句 `question`（单行，最多 96 字），把影响及可选做法写入最多三个单行 `facts`（每条最多 100 字）。用普通文字写，技术依据和全文留在原 `question`。开放请求缺短稿时，发起人或持有本项目 Task 决定权的人可以用 `decision.request.brief.set` 提交 `requestId`、`expectedVersion` 和 `readerBrief`。读回短稿、原全文及新版本。旧请求缺稿时，日报提示待补并保留全文入口。

`request acceptance.release --project PROJECT --id RELAY --file BODY.json`（操作编号只在 body 的 `operationId`，不带 `--receipt`；body：`projectId`、`taskId`、`relayId`、`operationId`、`expectedVersion`、`reason`，需要 Task 决定权）把一条**不可能再被满足**的有效验收接力置为 `released`：被阻塞（如 `MESSAGE_BINDING_CHANGED`）的，或接收者记的不是 used 的旧接力。它只在同一交付、同一阶段还剩另一条有效接力时允许（最后一条拒绝 `LAST_ARRANGEMENT`，关闭规则不放松），已有 used 的接力拒绝（`ARRANGEMENT_SATISFIED`，那是证据），消息还没落定时拒绝（`ACCEPTANCE_IN_FLIGHT`：消息状态是 processing 或 unknown；replied、completed_without_reply、failed、cancelled 视为已落定，排队中的消息随释放撤下）。理由进 `task_acceptance_relay_release`，不可改。释放后 `task.close` 的闸门（迁移 070）只看剩下的有效接力。

### 按晨间截点复核还在等的决定

用实际发起、收件身份和带时区的截止时间读取历史。例如用 UTC 写北京时间 08:00，可以照下面的命令替换项目编号、身份和日期。

```sh
evoloop get '/api/projects/PROJECT/decision-requests/waiting-at?requestedBy=leader&requestedFrom=requirements&asOf=2026-12-17T00:00:00Z'
```

`waitingCount` 是已核仍在等的件数。`longest` 给最长一项的起点、等待秒数和原请求链接。该请求在截点前或当刻已答复、撤回或到期时，排除在本次读数外。等待核实收件人的请求从核实开放时开始计时。

`coverage.matchedRequests` 给出截至截点、符合两端身份的全部存档件数。`coverage.countKind` 为 `exact` 时可报这个范围内的确数。有主体或时间证据缺口时，它为 `lower_bound`，应说“至少”几项，最久一项限于已核样本。逐条回查 `items` 的 `link`，并用 `nextAfter` 作为 `after` 继续同一截点和身份的证据分页，直到它为空。件数和最长样本覆盖全部匹配记录。

入口沿用单条请求的读取权限，结果含事件时间与回执引用。沿原链接阅读正文仍需具备原有权限。

## 改前改后的数

装了一处改进，想知道有没有用，先问同一件坏事改前改后各出了几次：

```sh
evoloop numbers platform-rejections --code EXAMPLE_CODE --project PROJECT \
  --installed 2026-12-09T08:00:00+08:00 --checked 2026-12-12T08:00:00+08:00
```

`--installed` 是装上的时间，`--checked` 是没参与的人核过“真装上了”的时间，都要带时区。能数的还有 `deliveries-sent-back`、`work-stalled`、`bad-use`、`group-first-reply`（群里对方开口以后，群助手第一句几分钟）；`pull-requests` 只答“库里没有，看账”。先看 `words`，那几句就是结论；`before`、`after` 里有出了几次（`hit`）、一共几回（`of`）和是哪几件（`items`）。`work-stalled` 另有 `unstarted`，是没能开工的几件，跟 `hit` 可能有同一件，别相加。`hit` 是空，就是数不出来，原因在 `state`，别当成 0；“还没碰上”是这段里一回也没有，没法比，不是坏事没再出。

谁能问、每一种怎么数，见[合同](../architecture/contracts.md#改前改后的数)。没给你开的时候，回答跟问一个不存在的地址一样。

## 群名册

外部聊天群由哪个会话服务、谁是本群负责人，记在群名册里（合同见[群名册](../architecture/contracts.md#群名册message-group)）。登记和改动是决定：`command run` 提交 `message.group.register`（`command schema message.group.register`：`groupId`、`provider`、`connectionId`、`conversationId`、`label`、`audience`、`ownerActorId`、`sessionId`、`wake`，可选 `reporterActorId`、`replyLimitMinutes`、`connectionLabel`、`conversationKind`、`state`、`trialUntil`）或 `message.group.update`（带 `expectedVersion` 和 `note`，接管写 `state: "human"`，暂停写 `paused`，交还写接管前的状态（读回的 `heldFrom`），没记下的写 `trial`），都要项目管理的决定权。门铃或连接器用 `message.group.health.report` 报当天的计数（`groupId`、`health`），只有登记为上报者的身份能报，至少每 5 分钟一次，超过 15 分钟没报，工作台就把这个群写成“停住了”。读全部：`get /api/projects/PROJECT/message-groups`（项目成员读取）。状态是 `human` 或 `paused` 的群，群助手不在群里回话。

### 交付自动排入独立验收

技术检查通过后，交付登记事务按固定修订的验收约定，将需要独立使用的交付排入声明接收者的队列。先登记的先派。验收者已有运行或普通消息时，待派项留在队列中。旧交付换版或失效后退出待派队列。人工验收和征求意见继续使用各自的入口，迁移前的交付保留原安排。

验收者在当前团队名册里登记了会话时不用另外配置：系统用 `flowCheckSenders`、`automaticAcceptance`、Leader 通知的发件人（按这个顺序取第一个）把交付发到那个会话。没有路由可走的项每分钟核一次：已处理或已换版的退出队列；还有效的留在队列里，`reason` 写明 `NO_ROUTE`（验收者没有受管会话，由本人从交付记录领取）或 `NO_CONSUMER`（任务没写验收者）。

要指定别的发件身份或会话，在协调器的私有 integrations 配置中用 `automaticAcceptance`，它优先于团队名册。例如：

```json
{
  "automaticAcceptance": [{
    "projectId": "00000000-0000-4000-8000-000000000001",
    "sessionId": "00000000-0000-4000-8000-000000000002",
    "recipient": "dev-check",
    "sender": "acceptance-dispatcher"
  }]
}
```

每个项目内，一个接收身份对应一个会话。协调器用绑定的 CLI 向本服务核验具名智能体及其本项目 Task 权限。发件身份须有本项目 Session 权限、目标会话范围和普通消息授权，安排业务会话或统筹接力还需 Task 决定权。协调器每两秒检查待派队列。具名直送、业务会话和统筹接力都在开始领取时重核固定交付及有效前置标记。前置作废后，原消息等重新标记。接力回执带回另一消息编号时，协调器保留预留编号，按原操作核对实际消息的发件人、会话、任务和修订。核对期间暂停领取；关联成功后，按实际消息编号检查前置和当前发件资格。

用 `get /api/projects/PROJECT/runtime/sessions/SESSION/acceptance-queue` 读待派项的顺序、交付编号和版本。统筹用 `request acceptance.queue.change --project PROJECT --id DELIVERY --file BODY.json` 调整待派项。正文包含 `projectId`、`deliveryId`、`operationId`、`expectedVersion`、理由 `reason` 和动作 `action`。用 `first` 将等待项移到队首，用 `withdraw` 撤回。流转排的检查项一个交付有几项，正文另加 `checkId` 指定哪一项，查记录用 `get /api/projects/PROJECT/acceptance-queue/DELIVERY?checkId=CHECK`。回复丢失时沿用原操作编号，或用 `get /api/projects/PROJECT/acceptance-queue/DELIVERY` 查记录。已领取的项在发件身份轮换后按原操作、消息及接力编号核对。已提交则关联原件，确定尚未写入则可按当前版本撤回或重新排队，旧预留随即失效。回执矛盾时显示“原操作结果待核对”。

在任务的「交付与使用」查看逐次耗时。排队从交付登记计到原生开始回执或本人阅读，已证实从未启动的预留排除在外。签收计到符合当次身份和独立性约定的验收者首次亲自登记 `used`。历史代述保留原始观察，交付继续等待具名验收者。具名独立验收者本人以智能体身份签署的有效 used 或 failed 会让该交付退出待派队列。缺少开始或签收回执时，对应时长显示缺项。开发流程维护可以按这两个时长复量积压，是否增加验收席位由使用者决定。
