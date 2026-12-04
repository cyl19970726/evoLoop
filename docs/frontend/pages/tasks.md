# 任务：找到工作，读懂约定，核对承接与结果

这一页帮人找到要看的那项工作，读懂它要做什么、做到哪里、谁在接、交出了什么。

## 这一页回答什么

- 哪些工作和我有关，现在该看哪一项？
- 这项工作要做什么，怎样算完成？
- 谁具体接住了它，现在是否在运行？
- 交出了什么，有没有人实际用过？

## 布局

| 位置 | 放什么（目标） |
| --- | --- |
| 左栏 | 紧凑任务列表：每行是状态图标、标题（日程产生的例行 Task 用循环箭头代替图标，但只在没有更具体状态可说时——即图标本应是通用的空心圆，如待办、可开始；运行中、待验收、受阻等已有自己形状的状态保留各自图标，不被循环箭头盖掉，“例行”仍在下面一行的标签里说），下面一行是一枚标签（“等你验收”等需要你的状态，“等你验收”和行首的盾牌都是青绿，标签里不放图标；否则所属里程碑的到期日 `MM-DD`；不属于里程碑的用文字说明；归属没登记的不写）和职责名称。按画稿，列表紧接在分区下面：上方只有一行工具（条数、搜索、筛选与排序、重新读取）、范围（未关闭 / 全部，分段控件，按画稿）和里程碑筛选（带可见的小标题）。搜索框和状态、类型、排序（优先级、截止时间、最近进展、创建时间、对账阶段）、我的承接（分段控件之外的一个勾选项，有多少项一直写在名字后面，不等选中才显示）由工具行的两个图标按钮打开；其中任何一项不在默认值时一直显示（从带着搜索词或筛选的地址打开时就是展开的，手动清空或改回默认后控件留在原处，不抢也不丢焦点），收起时按钮写明“清除…并收起”并把它改回默认，不会有看不见的筛选在起作用；从别的状态清回“未关闭”时，地址里留着的阶段和里程碑一并清掉。内层栏“任务”分区后面写未完成任务的个数：没读全写“N+”，没读到不写 |
| 中间 | 页头按画稿 `WorkE`（见下表“任务页按画稿”）：一行标签、标题、“现在”和关系条（见下表“标题下的两行”）、步骤条；再是选中任务的正文：目标（只在有明确的阶段目标时显示，不再摘正文第一段重复一遍，行内代码按代码样式）→ 完成条件（按 Markdown 显示：加粗、列表、行内代码、链接，编号保持编号，`<script>` 之类只当文字，不执行）→ 正文 → 进展与讨论时间线。可切换到“表格视图”，用六列表格给 Leader 对账、批量扫读。手机上 `/work` 默认是紧凑列表（每行是标题、进展、类型、承接和最近进展），“任务视图”里选“表格”后，这个浏览器记住选择；选了“表格”六列照给，各列不低于各自的下限，这时容器放不下就在表格自己的区域里横向滑动查看，不会退回紧凑列表。任务记录本身读回的形状不全（缺关键字段）时按读取失败处理，写“任务读取失败”（首次读）或“当前任务回读失败……不能视为当前状态”（重读），不把它当成一项空任务显示 |
| 右栏 | 一张张卡片：承接（头像、名字、状态标签，显示并可设置绑定）；里程碑；状态与对账阶段；关联文档（主正文、需求总图、Leader 编排总览、固定依据、交付物，每行一个图标块，一行加行尾一词）；交付与使用；版本（不是卡片，收成一行，点开才展开）；可收起 |

现状（#229 PR7、PR7b）：三处和五个页签已按新设计实现。`/work` 是表格视图，`/tasks/{ID}` 读一项任务；筛选与排序写在地址里。需求总图和 Leader 总览没有单独标记，作为关联文档列出。1440px 以下右栏默认收起，窄屏用“任务信息”打开。

| 页签 | 放什么 |
| --- | --- |
| 当前工作 | 目标、完成条件（清单）、关闭后下一步、正文、进展与讨论（时间线、定时任务、协作、当前关注、阶段区间与计划、负责职责）；旧的“现在：”一句已移到标题下 |
| 依据与影响 | 开始时固定的依据和各文档现状；每项依据变化单独读两版、决定采用或保留 |
| 交付与使用 | 每次交付的固定成果、技术检查、来源运行和这次的使用观察；验收接力；验收与关闭 |
| 运行与关联 | 分派与确认（含分派记录）、执行队列、运行记录（可按链接定位）；被叫停的运行显示“已请求停止”和理由、自动循环、协作入口、Git 与外部来源登记（三种登记都是共同的提交表单；“复核此依据”直接展开采用表单并在表单里说明载入了什么；采用决定按打开表单时的任务版本和修订提交；记录正式关系时按标题选过程文档、按时间和作者选修订，Git 字段当场校验，见[仓库规范](repository.md)） |
| 历史 | 状态变化、修订时间线、依据复核决定、验收约定；固定修订只读，只给“返回当前任务” |
| 任务操作 | 当前身份在当前状态下能做的写入；定时任务（与新建任务相同，按任务时区填当地日期和时间；约定时间后的时区写名称，如“（上海）”，与日程页相同）；做不了的只计数。指定验收身份按本项目成员名称选：必须本人验收和独立智能体验收只列此刻能写入、类型符合的成员（必须本人验收不能不指定）；保留旧约定时人的使用由复核者代登记，人列出全部成员，智能体仍要能写入。身份文件改过时写明重启后的变化；成员读取中、列不出或要填服务身份时按完整标识填写 |

## 任务页按画稿（实现顺序第 7 步）

| 位置（设计图 `tools/design-canvas/project/WorkE.dc.html`） | 画法与来源（每个图形都对应读到的记录，没读到的照实写） |
| --- | --- |
| 标签行 | 状态（未完成的任务写对账阶段，其余写任务状态，各有图标）、负责职责（职责的颜色，`shared/duties.ts`）、里程碑（旗子图标，短名和到期日写成一句“短名，MM-DD”，按画稿，链到里程碑详情；明确不属于写“不属于里程碑”） |
| 承接 → 验收 | 标题下面一行，照画稿：承接的智能体（28px 头像，职责颜色、图形和层的形状，名字，点进去是它的对话；只分派还没确认的写“待确认”），20px 的灰箭头，验收人（任务指定的验收身份；是使用者自己时头像写“你”）。“进行中”一类状态标签里的弧在转。没有承接或没有指定验收人的一侧画虚线位置并照实写，不编人 |
| 步骤条 | 承接 → 进行 → 交付 → 验收，位置取对账阶段（`shared/taskSteps.ts`，与智能体页同一张对照表），颜色是负责职责的颜色。每步下面一行取自记录：承接写分派（已接受 / 已分派 / 未分派 / 未读到），交付写第几份，验收写最新一份交付的使用结论或“待验收”“等交付”；已关闭的任务不再写“等”：没有交付写“没有交付记录”，没有使用结论写“已关闭”；进行中的一步写“现在”并发光。已关闭四步全完成；已取消不画并写明；工作安排读取中、读取失败、未登记或结果未知时一步也不点亮，下面写原因 |
| 完成条件 | 标题后写“N 条”（只在条件是一张清单时数）；清单每条前是虚线方框，不打勾：没有记录说哪一条已满足，也不写“0 / N”。下面一行写已记录的：关闭时记录验收已满足、最新一份交付的验收结论（没有就写待验收或还没有交付）、完成边界 |
| 关闭后下一步 | 前置任务里列了这项任务的未完成任务，取自左栏读过的工作索引（本页不另读）；按索引的顺序列出并写明“先后没有记录”，不编第几步。没有、索引读全、且最近一次没有重读失败时整段才不出现；索引没读全或读取失败时照实说；索引曾读全但最近一次重读失败、沿用的是上次读回时，就算当时没有前置任务也不会悄悄消失，写明“当前待核对” |
| 进展与讨论 | 纵向时间线（`Timeline`），从旧到新：新建、状态变化（修订历史）、每次分派与接受（分派记录）、每份交付、每次验收结论、关闭（关闭时同时写下的那条“改为已完成”不另列；凭决定关闭、没有交付的照实写），各带头像（人是首字，自动执行方和日程是方形，未登记名称的身份是虚线）；最后一条是现在这一步（阶段 · 等谁 · 已多久）。只列最近 8 条，更早的写条数并链到“历史”。修订或分派读取失败时写明缺哪部分并可重新读取。时间线下面照旧是定时任务、协作、当前关注、阶段区间与计划、负责职责 |
| 右栏 · 承接 | 36px 智能体头像取职责颜色、图形和层的形状，不画状态点（画稿如此，状态由旁边的标签说），名字，状态标签（与团队空间同一判断：`agentLook`、`useAgentStatusOf`）；已关闭的任务不画现在的状态。分派、接受、运行三项和绑定照旧 |
| 右栏 · 里程碑 | 名称单独一行（链到详情），一条从定下那天（里程碑记录的创建时间）到到期日的进度条，填充到今天；下面一行写定下日、还有几天（过期写已过几天）和到期日（窄体数字，排在行尾，按画稿）；没有到期日或定下日没读到时进度条画虚线并写明 |
| 不在画稿上、仍然保留的 | 返回链接、正文 / 表格切换、读取时间与重新读取、“任务信息”按钮、“现在”与关系条、下一责任、旧判断与回读失败提示、正文、五个页签及其表单、状态与对账阶段卡、交付与使用。页头多了步骤条，正文在时间线之上，1440 宽首屏到完成条件为止。版本收成画稿那一行“当前修订，点开看历史”，点开才是这张卡的内容（当前版本、固定依据、历史修订与依据与影响等链接、完整标识）；关联文档改成画稿的一行加行尾一词，第二行的说明（职责、种类、是否任务固定旧版）挪进悬停提示 |

## 标题下的两行（Task 0b60a377）

| 位置 | 写法与来源 |
| --- | --- |
| “现在”（正文字号，无底色，1440 宽不超过 2 行） | `现在：〈阶段〉 · 等〈谁〉 · 已 〈多久〉 · 〈为什么或下一步〉 · 最新验收：〈已使用 / 使用失败 / 未使用〉 · 〈谁〉 · 〈时间〉`。阶段、等待对象、历时、下一步沿用已有判断（`currentStageText`、`waitingParty`、`timingDuration`、`workItemNextStep`），不另立一套；“最新验收”只取当前（最新）交付的观察，新交付还没结论就写“还没有验收结论”，不借上一份的结果；点它落到“交付与使用”；没有验收结论写“还没有验收结论”。已关闭写“已关闭 · 时间”，已取消写“已取消 · 时间”，不再写“现在” |
| 关系条（小字一行，项目之间用“·”，不做卡片或胶囊，390 宽折行不横向滚动） | 固定五项、固定顺序，每项“名称 + 链接”，没有就写“未登记”，不省略：里程碑（短名链到“目标与里程碑”那一行；“不属于里程碑”带原因，服务写的“不属于阶段（日程例行）”显示为“不属于里程碑（日程例行）”；“未归属”）、来源（“日程 〈名称〉”链到该日程；每日重复系列写“系列的上一份”链到上一份任务；其余“未登记”）、承接（承接的智能体名称链到它的页面）、交付（“第 N 份交付 · 时间 · 待验收 / 已使用 / 使用失败 / 未使用”链到“交付与使用”；没有写“还没有交付”）、依据（“固定依据 N 份”链到“依据与影响”）。原来单独一行的阶段并入这里 |
| 来源的读取 | `GET /api/projects/{id}/tasks/{taskId}/origin` 从 `schedule_occurrence.task_id` 读出生成它的日程和那一次触发（`scheduleId`、`scheduleName`、`scheduleRevisionId`、`plannedAtUtc`），没有则为 `null`；不再靠修订里的文字猜。不新增迁移。每日重复的上一份来自 `…/tasks/{id}/timing` 的 `previousTaskId`。不做“上级任务”“来自消息”，这两种写“未登记” |
| “阶段区间、计划与来源”里去掉的重复项 | 去掉：“下一步”框、阶段名与已历时（都在“现在”）、“当前交付”（在关系条的交付）、“来源”里的“阶段：”一句；“来源”改名“创建依据”。保留：本阶段起点、计划、时间、责任、创建依据、验收与使用者、完成边界、当前执行、Leader 决定、结果回程、前置任务；右栏不变 |

截图（流程为返工、等智能体两天、最新验收使用失败）：[1440 浅色](../../assets/frontend-pages/task-now-light-1440.png)、[1440 深色](../../assets/frontend-pages/task-now-dark-1440.png)、[390 浅色](../../assets/frontend-pages/task-now-light-390.png)、[390 深色](../../assets/frontend-pages/task-now-dark-390.png)。

### 打开任务后先看什么

| 当前情况 | 任务首页的写法 |
| --- | --- |
| 轮到本人给意见 | 标题下先显示作者明确写出的具体问题、来由和固定成果链接，以及收到意见后负责的职责。点“给意见”才打开编辑区并聚焦，普通阅读时没有输入框。 |
| 轮到本人验收固定成果 | 标题下显示验收条件并链接到“交付与使用”。打开固定成果，按实际结果在“任务操作”登记使用观察。若有验收接力，先在“交付与使用”确认已读，再登记并关联该次使用观察。作者未征求意见时，沿正式验收路径。 |
| 轮到他人或条件未满足 | 说明等待谁或哪项前置、交付，以及可核对的责任。明确指定本人且已具备交付条件时，正文开头用了“请你给意见”但缺具体问题，便等待任务负责人补充。旧任务的正文开头和固定验收条件均明确要求本人给意见、且均要求负责人先补具体问题时，即使整个区块缺失也使用这一状态。实际核对成果和登记验收仍使用验收入口。正文的其他问句不作为问题。历史修订和只读账号没有提交动作，列表也不会提示只读账号“轮到你”。 |
| 已给过意见 | 本人可读回当次意见、固定记录与接续职责。提交意见、采纳和关闭分别记录。 |
| 已转到后续工作 | 读取当前任务修订的“已采取行动”跟进，核对后续任务和固定任务依据。独立的实施依据须为已关闭修订。标题下呈现实际结果。回看开放时显示回看任务和时间，完成时给结果入口，取消时显示负责职责待跟进。新交付按自己的固定修订和验收责任读取。 |
| 工作安排与旧记录 | 有明确意见事项或核实过的跟进时，技术阶段、步骤和验收线索可从“工作安排与验收记录”展开，原正文可单独展开。普通任务继续显示“现在”与关系条。右栏、列表和今天的交付提醒取同一份工作索引。 |
| 提交和读回 | 核对当前任务修订及交付。明确失败保留草稿，未知按原操作 ID 核对，新交付先核对再决定是否沿用草稿。 |
| 本人验收样本 | [1440](../../assets/frontend-pages/task-human-acceptance-1440.png) · [390](../../assets/frontend-pages/task-human-acceptance-390.png) |
| 意见样本 | [1440 浅色](../../assets/frontend-pages/task-opinion-light-1440.png) · [1440 深色](../../assets/frontend-pages/task-opinion-dark-1440.png) · [390 浅色](../../assets/frontend-pages/task-opinion-light-390.png) · [390 深色](../../assets/frontend-pages/task-opinion-dark-390.png) |

## 完成边界（Task b5993311）

| 位置 | 内容 |
| --- | --- |
| 任务页“当前工作”里展开“阶段区间、计划与来源”后的“完成边界” | 声明为 `delivered`：写“交付并被使用即可关闭”，不要求 PR 合并；声明为 `merged`：写“已满足 / 未满足 / 读不到：PR #N …”和原因，来自仓库读到的合并事实（`completion`），关闭者自报“已合并”无效；没声明边界的旧 Task 不显示这一项。新建任务的表单有“完成边界”一栏（默认 `delivered`，可选 `merged`；只在需要使用成果的任务里出现，决定型任务不带），表单命令总会带上它，因为服务对新的交付型任务要求声明。截图：[未满足](../../assets/frontend-pages/task-completion-unmet-1440.png)、[已满足](../../assets/frontend-pages/task-completion-met-1440.png) |

## 内容与状态

共同规则见[设计原则](../principles.md)。本页要分清的事实：

| 要分清的 | 页面怎样显示 |
| --- | --- |
| 已分派 ≠ 已接受 ≠ 正在运行 | 三者分开写，不合成“已认领”；Run 已开始而接手回执未到时，承接列写“已开始执行，接手回执未到” |
| Run completed ≠ 已验收 | “运行中”“已发布”“已验收”各是一项事实 |
| 固定成果、技术检查、实际使用 | 分三项显示；没有本次交付的使用观察就写没有，旧记录不沿用 |
| 验收接力 | 逐项显示接收者、消息投递、运行处理、本人读取和使用观察；安排已保存或消息已排队时仍是“尚未使用”；旧交付被替代后，旧安排保留历史状态 |
| Leader 通知 | 一条一消息的旧通知写“已保存给 Leader 的消息，还没有核到接收”“Leader 已记录收阅”等；经通知包送出的通知（包括被撤回的）按自己在包里的位置写：等待并入通知包、已并入通知包、Leader 这一轮已开始读、已看到（还没有处置）、Leader 已处理或已延后到某时、已撤回并写原因（来源已过时，或有人的消息先送）、包受阻等恢复、这一轮没读完将重送；被重送的项写“上一轮可能已读到过”。已看到不等于已处理 |
| 当前承接与历史承接 | 已完成或已取消的任务显示“历史承接”；Session 现在忙碌不说明这项任务仍在运行 |
| 跨空间返回 | 右栏、运行与关联、表格里的“进入对话”等智能体链接带上来处（当前页签或表格所选行）和任务名，智能体页写“返回任务：<名称>”并回到原页签；从智能体、统筹安排、文档、日程或今天页“等你处理的”进入任务时，页首写“返回智能体：<名称>”“返回统筹安排”“返回文档：<名称>”“返回日程：<名称>”“返回今天”，切换页签也保留（第 5 步之前生成的链接写“返回待我处理”，仍然可用，落到今天页的清单）。从今天页待我决定的职责提案、里程碑提案进入职责页或目标与里程碑页时，页首同样写“返回今天”并回到今天页；直接打开这两页不显示。返回只认本项目的页面和链接生成时的当前身份 |
| 自动循环未配置 | 编排没配置时状态接口明确返回 `disabled`、循环列表返回空页，写“自动循环未配置或尚未启用”，不写“记录不存在或已被移除” |
| 固定依据与新版 | 任务保留开始时固定的版本，有新版时标“待复核” |
| 最近进展与时间 | 事件写成中文（如“任务内容或状态更新”），不显示内部事件名；时间都按全站格式显示读者本地时间 |
| 读取中、读取失败与未登记 | 读取中写“正在读取”，失败写“无法判断”并可重新读取；只有读到回答才写“未分派”“没有运行”“未登记”。绑定按钮在分派读回前不可用。迁移遗留的占位负责人（`migration-unassigned`）不是读不到名字的职责，写“尚未分派到职责（迁移遗留），请由 Leader 分派”；自动循环的目标、阶段和任务名称分三种写：读取中“待读取”、读取失败“暂不可读取”、读完仍没有“未找到” |
| 保存与读回 | 写入成功先写“已保存”；登记列表重新读回后才说“已是重新读取的登记” |
| 文字上限 | 多行字段按合同写上限（正文 65536 字，其余 4000 字，名称 240 字）；超出时在字段下写明现有字数，不截断、不提交 |
| 修订的作者与理由 | 人写的理由照原样显示，不认识的也照原样。服务端写给智能体的改成中文（`apps/workbench/src/shared/revisionPresentation.ts`，任务修订和文档修订共用）：首个修订写“新建任务”；派发写“派发执行时开始任务并固定依据”“自动循环派发并开始任务”；日程生成的写“按日程「名称」生成，计划时间 …”，每天重复生成的写“按每天重复生成，计划时间 …”。计划时间是那一次运行的计划时刻，不是修订时间（修订时间在“第 N 版”后面）；按日程（或重复）自己的时区写，和日程页一样，时区没读到时按读者时区写并注明。原始作者、原始理由、日程 / 重复序列 / 派发的 ID 和 UTC 计划时间在“完整标识”（右栏“版本”）或“原始记录”（历史页签）；文档修订的作者 `schedule:<ID>` 同样写成“日程「名称」” |
| 正文里的标题 | 页面只有一个一级标题（任务名）。正文 Markdown 的标题整体排在所在段落之下：“正文”段从三级起，右栏速览、两版对照和历史修订从四级起，各级之间的距离不变 |
| 下一步与下一责任 | 按阶段用工作台自己的话写下一步；受阻时写出卡住它的事实（几项依据待复核、哪项前置任务未通过验收、队列暂停原因），责任写类型和名称（如“职责 · 开发职责”）；智能体的名称和智能体页一致（`agentDisplayName`）：没登记名称的写“职责 · 外部接入的智能体”，不写服务端生成名称里的短标识，页首、表格“承接者”列、手机列表和右栏都一样；表格里两个智能体同名时，才像智能体目录那样在次要文字里加“标识 xxxxxxxx”；名称未读回写“（名称待读取）”，服务端写给智能体的文字和原始 ID 只在“完整标识”里 |

**列表**

| 范围 | 行从哪里来 | 页脚写什么 |
| --- | --- | --- |
| 未关闭（默认） | 工作索引（`work-management/index?view=tasks`，最多读 500 行）；全部未关闭的任务都列出，没有“加载更多”。表头数字、表格行数、左栏条数是同一次读取 | 读全：“未关闭 N 项，已全部列出”；某页读失败或超过 500 行：“已读 X 项，未读全”，带“重试”或“继续读取”，不写“全部” |
| 全部、已关闭、已取消 | 任务分页接口，仍按编号顺序分页 | “已载入 N 项，后面还有，按编号顺序”；读完写“已全部载入”。表头数字仍是未关闭工作的阶段计数，表格上方注明“不是下面这张表的计数”，点数字回到“未关闭” |

| 规则 | 写法 |
| --- | --- |
| 搜索、类型筛选、排序 | 在“未关闭”里作用于全部未关闭任务；列表接口没有服务端排序，排序作用于当前列出的行并注明范围 |
| 表头数字 | 每个阶段数字和“Leader 已核对/已暂缓”是按钮：点一下只看这个阶段（`aria-pressed`，地址写 `phase=`，刷新、分享都保持；点数字写一条历史，后退回到未筛选，前进回到所选阶段；从任务返回仍是同一筛选，其他筛选写入地址不加历史），再点取消；数字为 0 的阶段不显示 |
| 按里程碑筛选 | 地址写 `milestone=<里程碑ID>`，只列这个里程碑名下的未关闭任务；`milestone=none` 列不属于任何里程碑的（明确不属于的和还没登记归属的）。总览里程碑表的任务个数和“N 项任务不属于里程碑”链到这里，列出的行数就是那个数。表格页顶上有一行说明“里程碑：〈名称〉 · 只列这个里程碑名下的未关闭任务 · 看全部任务”（只在表格页出现一次），名称和今天那一行一致（没有短名时取正文第一行）。左栏有“里程碑筛选”下拉：全部里程碑、各里程碑（短名 · 到期日）、不属于里程碑；选择写进 `milestone=`，选“全部”清除，状态范围不是“未关闭”时不可用。表格表头的对账阶段计数在未关闭工作读全时只算所选里程碑，没读全时仍是全部未关闭工作的计数并注明不是这张表的计数。表格每行有里程碑标签（名称和到期日）；左栏的行只写到期日，里程碑没有到期日时不写 |
| 阶段颜色 | 列表、详情和表格的阶段图形与[统筹安排](team.md)同色：运行中蓝、待验收青、受阻和待返工红，其余未关闭阶段为空闲灰。各阶段沿用原有图形 |
| 默认排序 | 按要紧程度，一个常量写全（`phaseOrder`，`apps/workbench/src/shared/taskStatus.ts`，表头顺序同它）：结果未知、待返工、受阻、待验收、等关闭、等发布、等前置、待交付、待接手、可开始、运行中、未分派；同阶段等得最久的在前；其他排序保留 |

- “我的承接”只按登录身份和分派的确切接收者判断，不从 Role 名称或当前聊天推断。
- “创建时间”取任务首个修订；“最近进展”取能归到这项任务的真实业务事件，没有就写“未记录”。
- 进度读不到的任务照常列出，标“待核对”。还有未读的后续页时，只说“已载入范围内没有匹配”。

**表格视图（Leader 对账）**

- 默认六列：任务、工作类型、当前进展、承接者、创建时间、最近进展。其余列从“列设置”加入；按表格区域宽分三档：够宽六列，中等收起创建时间，窄用紧凑列表。
- 对账摘要按阶段计数（待返工、受阻、待交付、待验收、待接手、可开始、运行中、未分派）并给下一责任。Leader 对确切任务版本记“已核对”或“暂缓”；相关事实变化后，旧决定退出摘要。
- “阶段与验收容量”列出各 Session 的持久占用、临时或常驻、能力缺项。空闲的 Session 不等于可接验收。

**正文与右栏**

- 首屏读目标、完成条件与正文；换任务清旧文档页签；运行、来源按需展开。
- Role 是持续职责，具体承接看分派和接受回执；同 Role 的其他实例收在次级。
- 查看固定历史修订时，只给“返回当前任务”，不放跳到当前交付的快捷按钮。
- 修改、取消、重开等写入放在“任务操作”层。
- 表单展开时记下所见的版本（任务、分派、队列、依据、交付、执行时间）。没改动的表单跟随最新内容；有改动的先提示，可只保留改过的部分或重填；版本冲突先重读再选。

**重开与重复**

- 重新打开的任务不沿用旧交付的通过或使用记录。
- 每日重复产生独立的任务 A、B、C，各有自己的结果。编辑默认只改本次，“本次及后续”另选；停止系列和取消某一次分开。

### 新建任务

- 入口：列表页和任务详情页的页头都有一个主按钮“新建任务”（`/tasks/new`，按画稿放在页头右端；一页只有一个，左栏不再重复）；从[目标与里程碑](journey.md)进入时，所属里程碑已选好。
- 分四块填：要做什么（名称、为什么要做、期望结果）、怎样算完成（独立验收、验收方式、按成员选使用者）、责任与归属（负责职责、所属里程碑、类型）、执行时间（本地时间加时区，可每日重复）。须选里程碑或“不属于里程碑”；选了里程碑要写来源证据与停止条件。
- 整页是提交表单，保存发出一次 `task.create`；缺项和超长写在各字段下，提示里列出字段名，隐藏的字段不算缺项。里程碑变了先请人看。每日重复要任务时间授权。“只作判断记录”的任务不问验收方式和使用者（使用者就是负责职责）。

**等你处理的**（原“待我处理”收件页）已并进今天页，各类见[今天](overview.md#等你处理的每一类)；旧地址 `/inbox` 落到那张清单。

- 目标：按权限内待接、跨域或重大取舍、补证、外部编辑冲突、过期基线分组；每项能回到来源，权限不足时写明交给谁、何时再看。

## 截图

由 `npm run docs:screenshots` 用合成夹具生成，怎样重新生成见[页面截图](../architecture.md#页面截图)。

![表格视图，1440：右栏内嵌](../../assets/frontend-pages/tasks-1440.png)

![表格视图，1024：默认收起右栏，没有第二层栏](../../assets/frontend-pages/tasks-1024.png)

![表格视图，390：手机上默认的紧凑列表](../../assets/frontend-pages/tasks-390.png)

![任务正文，1440：右栏内嵌](../../assets/frontend-pages/task-1440.png)

![任务正文，1024：默认收起右栏](../../assets/frontend-pages/task-1024.png)

![任务正文，1024：点开后右栏以抽屉打开（1024 的代表示例，其余页面同样是抽屉，不逐一再拍）](../../assets/frontend-pages/task-drawer-1024.png)

![任务正文，390](../../assets/frontend-pages/task-390.png)

![390：任务信息从底部升起](../../assets/frontend-pages/task-facts-390.png)

![在右栏打开固定依据，任务留在中间](../../assets/frontend-pages/task-document-1440.png)

![依据与影响页签](../../assets/frontend-pages/task-basis-1440.png)

![交付与使用页签](../../assets/frontend-pages/task-delivery-1440.png)

![运行与关联页签](../../assets/frontend-pages/task-runtime-1440.png)

![历史页签](../../assets/frontend-pages/task-history-1440.png)

![任务操作页签](../../assets/frontend-pages/task-actions-1440.png)

![新建任务，1440](../../assets/frontend-pages/task-new-1440.png)

新建任务的其他宽度：[390](../../assets/frontend-pages/task-new-390.png)。

## 代码与测试

源码在 `apps/workbench/src/features/workflow/`，测试在 `apps/workbench/test/`。

| 部分 | 主要源码 | 相关测试 |
| --- | --- | --- |
| 页面组合与左栏列表 | `TaskWorkspace.tsx`、`TaskRail.tsx`、`useTaskList.ts`、`taskListModel.ts`、`taskExperience.ts`、`apps/workbench/src/shared/taskStatus.ts` | `task-list-model.test.ts`、`task-experience.test.ts`、`task-workspace-browser.test.ts`、`shell-browser.test.ts`（空间切换后保留筛选、手机紧凑列表）、`work-filter-pagination-browser.test.ts`、`work-status-recovery-browser.test.ts`、`work-status-retry-pagination-browser.test.ts`、`task-list-ci-browser.test.ts`（行、范围切换、里程碑筛选、我的承接的计数不等选中才显示）、`task-stage-colors-ci-browser.test.ts`（1440 与 390 逐阶段读取列表、详情、右栏和表格的计算颜色）、`task-draft-conformance-ci-browser.test.ts`（未选中行是次要色、例行循环箭头只代替通用圆形图标）、`task-selection-determinism-ci-browser.test.ts`（表格视图右栏选中哪个任务不随读取先后变化） |
| 表格视图与对账 | `TaskTable.tsx`、`TaskReconciliation.tsx`、`taskWorkspacePresentation.ts`、`apps/workbench/src/shared/workStatusPresentation.ts`、`apps/workbench/src/shared/leaderWorkLoad.ts` | `task-workspace-presentation.test.ts`、`work-status.test.ts`、`leader-work-load.test.ts`、`leader-work-overview-browser.test.ts`、`task-list-owner-browser.test.ts` |
| 右栏 | `TaskFacts.tsx`、`TaskAgentBlock.tsx`、`taskFactsPresentation.ts`、`apps/workbench/src/shared/revisionPresentation.ts`、`apps/workbench/src/shared/useRevisionOrigin.ts`（版本行的作者与理由）、`TaskDocumentPeek.tsx`、`apps/workbench/src/shared/workPresentation.ts`（下一步、责任、验收接力用语）、`apps/workbench/src/shared/ui/RecordName.tsx`（智能体名称读 `apps/workbench/src/shared/agentRead.ts`，叫法同 `apps/workbench/src/shared/agentNamePresentation.ts`） | `agent-name-task-side-browser.test.ts`（外部智能体在任务侧和智能体侧同名、正文没有短标识）、`revision-presentation.test.ts`、`task-wording-browser.test.ts`（`EVOLOOP_TASK_WORDING_SCREENSHOT_DIR`）、`task-list-model.test.ts`、`task-work-wording.test.ts`、`task-workspace-browser.test.ts`、`task-preview-current-responsibility-browser.test.ts`、`task-draft-conformance-ci-browser.test.ts`（当前修订默认收起到点开才展开、关联文档里任务固定的修订已有新版时在行内可见地警示，不止悬停标题） |
| 跨空间返回 | `taskOrigin.ts`（链接从哪个页签或表格行出发）、`apps/workbench/src/shared/returnLink.ts`（哪些页面可返回、怎样称呼）、`apps/workbench/src/shared/ui/ReturnLink.tsx`、`apps/workbench/src/shared/taskNavigation.ts` | `return-link.test.ts`、`cross-space-return-browser.test.ts`（`EVOLOOP_RETURNS_SCREENSHOT_DIR` 存三个宽度的截图）、`task-session-return-browser.test.ts` |
| 任务正文与进展 | `TaskPage.tsx`、`TaskHead.tsx`（标签行与步骤条）、`TaskProgressParts.tsx`（完成条件、关闭后下一步、进展时间线）、`taskPagePresentation.ts`、`apps/workbench/src/shared/taskSteps.ts`、`TaskNow.tsx`（现在与关系条）、`TaskArrangement.tsx`（当前关注、阶段区间与计划）、`TaskOwner.tsx`、`taskOwnerPresentation.ts`、`apps/workbench/src/features/discussions/TaskCollaborationThread.tsx`、`apps/workbench/src/shared/ui/MarkdownBody.tsx`（标题层级在 `apps/workbench/src/shared/ui/markdownContent.ts`） | `task-page-presentation.test.ts`、`task-page-ci-browser.test.ts`（页头、两种阶段的步骤条、完成条件、时间线、右栏，以及工作安排和修订读取失败时；左栏索引读全、无前置任务时本不出现，但索引重读失败、沿用上次读回时不会悄悄消失，照实说“当前待核对”）、`task-draft-conformance-ci-browser.test.ts`（完成条件/正文/进展与讨论三个标题是 15px/600、页面内容列边距 26/40/40）、`markdown-content.test.ts`、`task-workspace-presentation.test.ts`、`legacy-bits-browser.test.ts`、`task-edit-role-recovery.test.ts`、`task-owner-browser.test.ts`、`task-list-owner-browser.test.ts`、`task-session-return-browser.test.ts`、`discovery-browser.test.ts` |
| 给意见 | `TaskOpinion.tsx`、`packages/contracts/src/task-opinion.ts` | `task-opinion-ci-browser.test.ts`、`packages/contracts/test/task-opinion.test.ts` |
| 五个页签 | 记录者的叫法统一用 `apps/workbench/src/shared/actorPresentation.ts`（账号名照写，只有 UUID 的写“未登记名称的身份”，`worker-` 凭据写“自动执行方”，完整值在“完整标识”）；`TaskBasisTab.tsx`（两版对照里的非 Markdown 原件用 `apps/workbench/src/shared/ui/OriginalDocumentReader.tsx`）、`TaskDeliveryTab.tsx`、`TaskRuntimeTab.tsx`、`ResidentQueuePanel.tsx`（团队的运行与接入也用）、`apps/workbench/src/features/orchestration/`（自动循环）、`apps/workbench/src/features/references/`（Git 与外部来源登记，仓库规范也用；写入在 `referenceCommands.ts`）、`TaskHistoryTab.tsx`、`TaskActionsTab.tsx`、`EvidenceText.tsx` | `actor-presentation.test.ts`、`task-tabs-browser.test.ts`、`task-evidence-reading.test.ts`、`reference-commands.test.ts`、`legacy-bits-browser.test.ts`、`task-owner-presentation.test.ts`、`task-loop-browser.test.ts`（审计事件与交付页签的记录者不显示标识）、`schedule-run-session-path-browser.test.ts`、`document-original-reading-browser.test.ts` |
| 写入 | `apps/workbench/src/shared/command/`（唯一的提交表单：基线、回执与表单）、`TaskForms.tsx`（页签部件与读取状态）、`taskCommands.ts`（各命令） | `use-command.test.ts`、`task-commands.test.ts`、`task-list-model.test.ts` |
| 等你处理的读取与计数（清单本身在今天页，`features/overview/WaitingList.tsx`） | `inboxModel.ts`（等我使用的判断、计数、带返回参数的链接）、`inboxReads.ts`（各项读取，外壳计数共用；含运行受阻的读取）、`inboxDeliveries.ts`（逐页读工作索引） | `inbox-model.test.ts`、`overview-first-screen-ci-browser.test.ts`、`provider-hold-bar-browser.test.ts`（运行受阻一行与清单里“只有你能办的运行问题”，`EVOLOOP_HOLD_SCREENSHOT_DIR` 存截图）、`provider-hold-notice.test.ts`、`decision-return-browser.test.ts`（`EVOLOOP_DECISION_RETURN_SCREENSHOT_DIR` 存两种宽度的截图）、`leader-work-overview-browser.test.ts`、`legacy-bits-browser.test.ts` |
| 定时任务 | `TaskScheduleSection.tsx`、`taskTimingPresentation.ts`、`apps/workbench/src/shared/zonedTime.ts`、`apps/workbench/src/shared/ui/LocalTimeInput.ts` | `task-timing-ui.test.ts`、`task-commands.test.ts`、`zoned-time.test.ts`、`task-tabs-browser.test.ts` |
| 新建任务 | `CreateTaskPage.tsx`、`taskCreate.ts` | `task-create.test.ts`、`journey-browser.test.ts`、`work-status-recovery-browser.test.ts` |
| 按成员选验收身份（任务操作、新建任务，日程同用） | `apps/workbench/src/shared/ui/MemberChoice.tsx`、`apps/workbench/src/shared/memberPresentation.ts`、`apps/workbench/src/shared/projectConfiguration.ts` | `member-presentation.test.ts`（与手填时请求体相同）、`member-choice-browser.test.ts`（`EVOLOOP_MEMBERS_SCREENSHOT_DIR`） |

## 相关

- 产品：[任务与过程文档](../../product/tasks-and-documents.md)（四态、验收、改版）、[提议怎样变成任务](../../product/daily-loop.md#一条提议怎样变成可做的任务)
- 合同：[Leader 工作投影与处理决定](../../architecture/contracts.md#5-coordinator派发交接与恢复)、[具体承接与职责分开](../../architecture/contracts.md#具体承接与职责分开)
- 开发：[定时任务的编辑与历史](../../references/task-timing-copy-design.md#时间编辑与历史)、[验收安排的 CLI](../../development/agent-cli.md#观察会话具体接手与普通消息)
- 前端：[布局](../layout.md)、[设计原则](../principles.md)、[实景旅程](../journeys/current-work.md#1-在列表横向查看任务同时保留右侧摘要)
