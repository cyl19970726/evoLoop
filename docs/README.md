# 文档导航

本目录维护 evoLoop 的产品定义、目标架构、开发方法。第一次了解产品，沿下方理解路径阅读；已有具体工作，再用任务入口定位章节。产品页描述期望体验，当前实现程度另见[阶段路线](roadmap.md#当前基线)，不要把设计中的完整旅程当成已上线服务。

## 产品文档地图

整套东西按一张全图理解：**你 → 七层**，另有**谁说了算、两个圈、一直活着**三样贯着每一层（[DEC-079](decisions.md#用户已确定的方向)）。想清楚的和今天到哪，看[全图](product/core-model.md)。下面是同一张图，右边换成每个位置的主页。

[![文档地图，和全图同一张图同一套号：左边是谁说了算，中间从你往下七层，右边是每层的主页，下面是两个圈和一直活着](assets/product-docs-map.png)](assets/product-docs-map.html)

图里点不进去，进主页点下表。每一页开头写着它在哪一层、上一页下一页是谁。

[打开交互图](assets/product-docs-map.html) · [Archify 图源](assets/product-docs-map.architecture.json)

| 位置 | 主页 | 挂在下面的 |
| --- | --- | --- |
| 整张图 | [全图](product/core-model.md) | |
| 一 要什么结果 | [产品定义](product/definition.md) | [我的一天](product/my-day.md) |
| 二 用在哪些真事上 | [九件真事](product/core-model.md#二-用在哪些真事上) | [核心场景](product/core-scenarios.md)的八条接力 |
| 三 一件任务怎么走完 | [任务与过程文档](product/tasks-and-documents.md) | [核心场景](product/core-scenarios.md#人和-agent-怎样在两类入口间接力)里怎么接力的几节 |
| 四 谁来做，怎么配合 | [角色与分工](product/division-core-flow.md) | [Leader](product/leader.md) |
| 五 每个人要会什么 | [能力、怎么拼](product/core-model.md#五-每个人要会什么) | |
| 六 规矩和账 | [架构总览](architecture/overview.md) | [项目数据](architecture/project-data.md)、[接口合同](architecture/contracts.md)、[存储](architecture/storage.md) |
| 七 模型、电脑、渠道 | [Session 运行时](architecture/session-runtime.md) | [Codex 接入](architecture/codex-integration.md)、[消息 Connector](architecture/message-connectors.md)、[桌面客户端](architecture/desktop-client.md) |
| 两个圈 | [复盘](product/review.md)、[能力循环](product/core-model.md#能力循环) | [每天的需求从哪来](product/daily-requirements.md)、[方法沉淀](product/method.md) |
| 谁说了算 | [决定与授权](product/decisions-and-authority.md) | |
| 一直活着 | [全图 · 一直活着](product/core-model.md#一直活着) | [部署与迁移](architecture/deployment.md)、[运行值守](development/runtime-operations.md) |

进度只看[阶段路线](roadmap.md)；定过什么看[决定记录](decisions.md)；网页工作台的整体设计（不再加功能）在[项目工作台](product/workbench.md)。

## 先建立一条完整认识

evoLoop 面向一个人与多个 Agent 持续推进的软件项目。希望减少的是反复补背景、传话、遗漏和返工；记录齐全或运行完成本身不能证明价值。

[四张产品卫星图](product/definition.md#四张产品卫星图)各讲全图里的一段：经营交付讲第三层一件事怎么走完，分工讲第四层，组织改进和任务改进是两个圈。它们共用同一组任务、交付与反馈；Leader 负责跨任务组织，每个 Agent 保留本职责内的判断。

外置 Wiki 相关内容 2026-12-09 暂时移出文档（DEC-065）。

**旧三页已并入（2026-12-09）。** 功能场景、Agent loop、日常工作三页的各节搬到了上表对应的页：场景与接力在核心场景，Leader 的安排和每日评估在 Leader，职责与分工试行在角色与分工，联合改进在复盘，支撑机制在产品定义和任务页，发现到任务在每天的需求。搬过去的各节保留原文和原标题，旧链接已改到新位置。

## 第一次完整理解产品

先沿下面三步建立问题、完整经历和界面认识；已有具体工作可直接使用下一节的任务入口。每页都保留目标行为与实际证据的边界，当前能做什么另查[阶段路线](roadmap.md#当前基线)。

1. **[全图](product/core-model.md)和[产品定义](product/definition.md)**：先看全图认清一样东西在哪一层、哪个圈，再读价值理由和 J1—J6 短地图，要看接力细节时看四张卫星图。应能讲清谁受益、两个循环怎样共用 Task、哪一步才产生价值；P01—P12 保留验收索引。
2. **[核心场景](product/core-scenarios.md)**：先读八条场景的索引，再沿[需求到 Leader 安排](product/leader.md#场景-1从需求到-leader-安排)、[业务执行到独立使用](product/core-scenarios.md#场景-2业务-session-怎样接任务提交结果并带回问题)、[Evocation 与 User Session 联合改进](product/review.md#场景-3evocation-与-user-session-怎样改进组织与方法)读完整接力。它区分目标责任、局部实跑和未验的长期效果。
3. **[项目工作台](product/workbench.md)**：从人的当前问题理解产品职责与业务验收，再从[前端文档](frontend/README.md)进入信息架构、页面、交互和实现。应能设计一次“交付已产生、使用仍失败”的回看和接续；不同布局可以成立，不要求把每个实体做成顶级入口。

机制和操作在需要时下钻，不必再顺读一遍全部页面。改变角色、交接或两循环关系时，先核[卫星图与场景](product/core-scenarios.md#这八条怎样连起来)；节点内部能力则进入相应专题。每个事实先改其所属正文：产品定义管整体价值和判据，核心场景管完整接力，产品定义的三部分一节管支撑机制，每天的需求管眼前动作，工作台管人的信息与路径；架构总览管系统责任，专题管对象、端口和失败语义；开发入口管怎么实施、验证和交付。其余页链接并标明范围：

| 此刻还需要弄清什么 | 所属正文 |
| --- | --- |
| 两条循环各由谁接力、三部分怎样支撑 | [核心场景](product/core-scenarios.md#这八条怎样连起来) → [三部分支撑机制](product/definition.md#两个维度四个组成部分) |
| 眼前工作怎样开始、纠正与接续，Agent 具体怎样操作 | [核心场景](product/core-scenarios.md) → [业务 skill＋CLI](development/agent-cli.md) |
| Task 正文、验收、过程 Document 与固定修订的关系 | [任务与过程文档](product/tasks-and-documents.md) |
| 哪些是已定方向、实现、有限运行或未验效果 | [决定记录](decisions.md)与[阶段路线](roadmap.md)；实现合入和使用中的服务版本分别核对 |

读者可用自己的项目解释一轮工作，画出当前最需要处理的问题及下一入口，再说明什么观察会改变选择。若必须靠猜测补上责任、授权或接续方式，应标出具体缺口；配色、列宽或组件不同通常是设计空间。首次理解无需先读数据库或运行时细节。

## 按眼前任务进入

| 我现在要做什么 | 先读哪里 | 何时继续查 |
| --- | --- | --- |
| 判断产品是否适合、现在能体验什么 | [为什么做](product/definition.md#为什么要做) → [当前基线](roadmap.md#当前基线) | 想理解整体行为再读[一轮循环应留下什么](product/definition.md#一轮循环应留下什么)；不必先读接口。 |
| 阶段检查全绿，但使用者仍不会用；需要选下一步 | [当前阶段的一个小任务](roadmap.md#当前阶段的一个小任务) → [阶段回看](product/core-scenarios.md#阶段交付后怎样选择下一步) | 具体界面失败查[工作台使用路径](product/workbench.md#六条端到端使用路径)；先区分这一任务、阶段与整套工作台的完成。 |
| Agent 接手实际项目工作，读取固定依据并受控执行 | [日常接力](product/core-scenarios.md#人和-agent-怎样在两类入口间接力) → [业务技能与 CLI](development/agent-cli.md) | 使用项目内 `evoloop-workflow`，按当前状态与服务权限工作；无需通过 GUI。能力/命令以 CLI 帮助和实际回读为准。 |
| 发现缺陷或提出小功能，准备接受与执行 | [提议怎样成为任务](product/daily-requirements.md#一条提议怎样变成可做的任务) → [当前贡献流程](../CONTRIBUTING.md#提出与完成变更) | 跨目标、争议或超出授权再找适当判断者；常规领域修复可直接负责完成。 |
| 收到需求纠正，或把技术讨论结论纳入正式文档 | [纠正处理步骤](product/core-scenarios.md#需求纠正怎样处理) → [P11 的结果与验收](product/definition.md#p11--工作文档驱动任务并把成立结论沉淀为正式文档) | 需要精确版本/旧任务影响查[项目数据 §4](architecture/project-data.md#4-文档表怎样设计)；整理到 Git 查[§5](architecture/project-data.md#5-工作文档怎样沉淀为仓库正式文档)。 |
| 调整编制或安排验收 | [当前组织](roadmap.md#当前组织) → [决定记录 DEC-038、DEC-046、DEC-059](decisions.md) | 设分工智能体的项目由分工根据 Leader 提供的事实决定同职责容量，一次只增减一个 Session；未设置时由 Leader 的每日评估承担；验收按 Task 约定：常规交 Leader 指派的受管验收 Session，较难的交承担难验收的那个验收身份，消费者写受管验收身份；需求 Session 不做验收者，只照验收结论合并与发布并事后抽查（DEC-046，试行）。使用者亲用时写人，Leader 只在使用者明确要求时验收；作者与安排者除外。要新增长期 Role，才进入[分工诊断与试行](product/division-core-flow.md#②-动态多-session先诊断再改变分工)。 |
| 设计页面 | [工作台](product/workbench.md#工作台要帮助人完成什么) | 实现时再查下方架构合同与固定研究；页面模拟、独立 Agent 消费和真人效果分别记录。 |

本机业务服务已能承接部分真实工作，实际范围见[当前基线](roadmap.md#当前基线)。对尚未接入服务的仓库开发或隔离工作，在当前任务或 PR 保留目标、依据、范围、责任和验收，沿[贡献指南](../CONTRIBUTING.md#提出与完成变更)交付；不必为一次修复先建任务平台，也不另建需长期同步的任务状态表。

## 第一次理解整个架构

从[架构总览](architecture/overview.md)连续读完“问题 → 系统组成 → 一轮工作 → 对象/权威 → 变化/失败 → 实现/状态”，先建立整体模型。总览第 2 节的[结构图](architecture/overview.md#2-系统由什么组成)先回答人、session、协调软件与外部权威怎样配合；第 3 节的工作回路再解释一次行动如何走到真实使用和下一步。

随后按问题深入，架构页分四组：**整体**（总览、桌面客户端）、**对象与数据**（项目数据、接口合同、存储）、**运行**（Session 运行时、Codex 接入、消息 Connector、Hub、部署与迁移）、**实现**（包架构、技术选型）。每页开头都写明它回答什么问题；不要把所有技术参考当作首读前置条件。

需要先了解用户目标时读[产品定义](product/definition.md)；需要判断当前能做什么时读[阶段路线](roadmap.md)。理解系统后，贡献者仍按具体任务查所属正文。

## 当前正式文档

以下是完整目录，供查找所属正文；不是每次工作的必读清单。

### 产品、工作与阶段

| 文档 | 负责回答的问题 | 谁在变更时维护 |
| --- | --- | --- |
| [产品定义](product/definition.md) | 用户要去哪里，哪些场景值得做，什么体验算成功 | 负责该产品变化的 session |
| [全图](product/core-model.md) | 整套东西是什么关系：七层和三样，一样东西该放哪，今天各到哪 | 负责该产品变化的 session |
| [核心场景](product/core-scenarios.md) | 跨模块怎样接续、谁接下一棒、如何回到实际效果及原始问题 | 产品责任者与受影响模块责任者 |
| [三部分支撑机制](product/definition.md#两个维度四个组成部分) | 认知怎样推动下一步，分工怎样演进，任务怎样可靠接续 | 负责行为及协作变化的 session |
| [每天的需求从哪来](product/daily-requirements.md) | 发现如何进入任务、需求谁判断 | 对应领域与整体协调责任者 |
| [项目工作台](product/workbench.md) | 工作台的产品职责、业务关系与端到端验收 | 产品与前端责任者 |
| [阶段路线](roadmap.md) | 当前在哪，下一阶段交付什么、需要学到什么 | 当前阶段的整体验收负责人 |
| [决定记录](decisions.md) | 哪些是已确定方向，哪些是设计提议与待验证选择 | 作出或接收决定的责任者 |

### 前端文档

设计与实现工作台从[统一入口](frontend/README.md)开始：先读工作台是怎么设计出来的，再读设计原则和布局，然后读对应页面；颜色、字号与状态查设计基础，组件查组件清单，接线查前端架构。产品目标、完整业务场景与跨系统合同仍各有唯一正文。

| 文档 | 负责回答的问题 |
| --- | --- |
| [工作台是怎么设计出来的](frontend/design.md) | 所有者在哪八种时候打开工作台，所以是哪几页，每类信息用什么样子，人多了怎么办，页面上的话怎么写，改一页按什么顺序 |
| [设计原则](frontend/principles.md) | 界面怎样做到简约、阅读优先，各类事实与空、错、未知怎样分开表达 |
| [设计基础](frontend/foundations.md) | 颜色、文字、间距、断点、动效与状态的视觉表达 |
| [组件清单](frontend/components.md) | 用哪个组件、何时用，以及对话流、状态和布局组件 |
| [交互规则](frontend/scenarios.md) | 在一样东西里怎样看另一样，跳转、返回、筛选的规则，写操作放在哪 |
| [布局](frontend/layout.md) | 一条侧栏导航、中间内容、右侧信息，各页放什么，窄屏怎样变化 |
| [六类页面说明](frontend/README.md#页面说明) | 各页回答什么、三栏放什么、各种状态、截图和代码位置 |
| [前端架构](frontend/architecture.md) | 组件、路由、Query/Command、原件阅读与部署怎样承接页面目标 |

### 架构与实现依据

| 文档 | 负责回答的问题 | 谁在变更时维护 |
| --- | --- | --- |
| **整体** | | |
| [架构总览](architecture/overview.md) | 系统由什么组成，一轮工作怎样走，数据和责任归谁，变化和失败怎样处理 | 负责架构或接口变化的 session |
| [桌面客户端](architecture/desktop-client.md) | 新的主要入口怎样连服务：推送、本机一份、终端和文件谁能动、旧网页怎么停（第一版已合进主线，[做到哪了](roadmap.md#当前基线)） | 客户端与服务端开发者 |
| [席位和聊天](architecture/agent-seats.md) | 跟一个智能体聊天时服务记什么、给哪些接口，换主会话后怎样连着 | 客户端与服务端开发者 |
| [项目事件流](architecture/project-events.md) | 客户端怎样连项目事件流，每种帧怎么处理，断了怎样续，谁看得到什么，加新表时要做什么 | 写客户端的人，和在服务里加新表的人 |
| [桌面客户端的数据层](architecture/desktop-data-layer.md) | 在新客户端里写页面怎样取数、发话，断网时拿到什么，本机存什么（接口草案，部分实现） | 写客户端页面的人 |
| [目标与任务的汇总读取](architecture/goal-map.md) | “目标与任务”页一次读到什么，任务停在哪按什么次序判 | 写客户端页面和服务端的人 |
| [服务外面定时的活](architecture/outside-schedules.md) | 备份、清磁盘、叫醒的铃这些电脑自己定时跑的，清单怎么写，服务怎样看出跑没跑成 | 写日程页的人，和装实例的人 |
| [几家订阅今天用了多少](architecture/subscriptions-today.md) | ChatGPT、Claude、Kimi、DeepSeek 今天各用了多少，在用还是没额度，从哪本账读、怎么算 | 写能力页和团队页的人，和装实例的人 |
| **对象与数据** | | |
| [项目数据](architecture/project-data.md) | 有哪些核心对象，怎样形成闭环，正文和关系存在哪、谁是权威 | 产品、架构与集成责任者 |
| [接口与协作合同](architecture/contracts.md) | 各合同有哪些对象和状态，谁能改什么，命令返回什么，失败时保证什么 | 接口双方与整体验收负责人 |
| [存储逻辑](architecture/storage.md) | 数据在哪些表里，共同键、事务与幂等、原件文件、删除和恢复的边界 | 数据与架构责任者 |
| **运行** | | |
| [Session 运行时](architecture/session-runtime.md) | Session 怎样创建、停止和恢复，执行中收到的消息与压缩怎样处理，Codex 与 Claude 能力有何不同 | 运行时适配责任者 |
| [Codex 接入](architecture/codex-integration.md) | 一次派发怎样经 Codex App Server 启动、回读和对账，协议版本与历史读取 | 运行时适配责任者 |
| [消息 Connector](architecture/message-connectors.md) | 外部平台的一条消息怎样进来、路由到哪个 Session、怎样回复和恢复 | 消息集成与运行时责任者 |
| [群助手 harness](architecture/group-assistant-harness.md) | 群助手出错时哪些事由机器记下、交出去并在下一轮生效：问题卡、补位、做法本、单子提醒、发送闸、每轮账（设计） | 消息集成与运行时责任者 |
| [会话现场](architecture/session-scene.md) | 一个会话的工作目录改了什么、有哪些文件、开着什么端口、检查过没过，以及怎样撤销最近一轮 | 客户端与服务端开发者 |
| [对话里的图片、附件、改动、PR 与页面](architecture/chat-media-diff-preview.md) | Agent 看过的图和上传的文件存在哪，怎样读工作目录文件，每轮改了什么，PR 状态与 Agent 发布的页面怎样安全显示 | 运行时与页面责任者 |
| [终端和预览隧道](architecture/terminal-and-preview.md) | 所有者自己开的会话里的终端和预览、团队席位主会话的预览，怎样在服务那台机器上跑：谁能连、在哪一步被拒，环境、进程怎样收，隧道只转哪些端口 | 运行时与安全责任者 |
| [微信 Connector 接入与核验](development/wechat-standard-connector.md) | 精确配置、启停与原操作读回 | 运行维护者与测试者 |
| [Hub 账号、邀请与项目成员](architecture/hub.md) | Hub 怎样管理账号、登录、令牌与成员，机器怎样加入并经 Hub 转发，工作台怎样经 Hub 登录 | 账号、成员与多机器接入责任者 |
| [部署与迁移](architecture/deployment.md) | 常驻实例由什么组成，怎样发布新版本，迁移主机时搬什么、不搬什么 | 平台维护者 |
| **实现** | | |
| [包架构](architecture/packages.md) | 仓库里有哪些工作区，各负责什么，进程怎样装配，源码允许怎样依赖 | 架构及实现责任者 |
| [技术选型](architecture/technology-selection.md) | 现在用哪些技术、为什么、明确不用什么、什么条件下更换 | 架构及选型责任者 |
| [前端架构](frontend/architecture.md) | 工作台技术、路由、查询/命令、会话衔接与部署边界，正文位于前端目录 | 前端与核心接口责任者 |

### 开发与维护

| 文档 | 负责回答的问题 | 谁在变更时维护 |
| --- | --- | --- |
| [开发规范](development/standards.md) | 实际工作如何执行、验证、交接并改善 | 承担相应开发与方法维护工作的 session |
| [Agent skill 与 CLI](development/agent-cli.md) | Agent 根据人类沟通读取固定依据、执行业务变更、恢复并核对共同状态 | 使用 evoLoop 推进实际工作的 Agent；人类从工作台观察结果 |
| [运行接线手册](development/runtime-operations.md) | Leader 结果通知、即时输入、托管压缩、普通 Task 每日复制和阶段关注怎样配置、打开、核对和回退 | 运行服务的维护者 |
| [开发与测试用哪个数据库](development/database-isolation.md) | 开发和测试连哪个 PostgreSQL 实例，怎样确认不是线上，仓库的保护与维护者隔离步骤 | 运行服务的维护者与开发者 |
| [调度质量指标](development/scheduling-metrics.md) | 怎样用只读脚本按日窗口统计 Leader 回合、通知等待、就绪到 Run、Session 空转与防护线，并复算基线 | 调度与运行维护者 |
| [文档维护](development/documentation.md) | 文档如何保持一致、生成 HTML 并发布 | 修改正文或构建工具的贡献者 |

这里的维护责任是工作分配，不要求项目第一天就建立同名常设角色。专门产品、架构或开发规范 session 是否出现，由实际任务与职责演进决定。

## 依据与状态

- 旧材料（调研报告、外置 Wiki 归档、路线图历史）已从现行内容删掉（DEC-086），只留[接入 skill 的试跑记录](research/onboarding-skill-trials.md)。要看取仓库历史：提交 `aefa81ee1` 里的 `docs/research/`、`docs/archive/`、`docs/references/roadmap-history.md`。正文里提到的审阅报告和首片实测是 `design-review-20261020.md`，隔离闭环实测是 `codex-app-server-proof-20261019.md`，Codex 调查是 `codex-app-server-20261019.md`，原型审阅是 `workbench-prototype-review.md`。
- [Task 定时复制：实施前分析](references/task-timing-copy-design.md)：普通 Task 一次与每日复制在实施前的字段、授权与时间分析；现行规则见[接口与协作合同](architecture/contracts.md#普通-task-的一次与每日复制)。
- [来源与演进](references/lineage.md)：觉察、工作台协作经历与本轮方向之间的关系，以及哪些旧方案被替换。

**方向已定**表示用户已明确边界；**设计提议**表示当前有理由采用但尚未实现或验收的方案；**已验证**必须同时写出版本、样本与范围。具体能力阶段在阶段路线中汇总，其他文档引用它，避免多个当前状态相互矛盾。

## 怎样使用这套文档

首次了解产品按上面的完整理解路径；第一次建立架构理解按总览路径；已有上下文按任务选章节。使用产品推进工作时，Agent 从业务 skill＋CLI 接手，人从工作台观察和反馈；开发 evoLoop 本身时，Agent 先读根目录 [AGENTS](../AGENTS.md)，再按任务选择产品、架构或规范章节；需要依据时下钻引用，不必每轮加载全部历史。

Markdown 正文在 Git 中维护，`docs/site.json` 选择公开页面，`npm run docs:build` 生成同一份内容的 HTML。修改一个事实时先修改它的所属文档，再检查依赖它的内容。具体方法见[文档维护](development/documentation.md)。

原始 session 历史和运行数据位于本地资料区。公开摘要标明证据边界；读者无需拥有本机私有文件才能理解当前产品与架构。
