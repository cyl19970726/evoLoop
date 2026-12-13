# 任务：找到工作，读懂约定，核对承接与结果

在任务页核对目标、接手人和交付结果。“为什么做”、来源说明、关闭结论、验收原因和完成条件里的链接显示作者写的文字。点开本项目的任务或文档会沿用当前工作台登录，文档链接指定的修订也会保留。

## 这一页回答什么

- 哪些工作和我有关，现在该看哪一项？
- 这项工作要做什么，怎样算完成？
- 谁具体接住了它，现在是否在运行？
- 交出了什么，有没有人实际用过？

## 布局

| 位置 | 放什么（目标） |
| --- | --- |
| 侧栏 | `/work` 上侧栏列出所有入口、“任务”高亮，不再列一遍任务。任务页 `/tasks/{ID}` 上入口下面是用来换任务的紧凑任务列表：每行是状态图标、标题（日程产生的例行 Task 用循环箭头代替图标，但只在没有更具体状态可说时——即图标本应是通用的空心圆，如待办、可开始；运行中、待验收、受阻等已有自己形状的状态保留各自图标，不被循环箭头盖掉，“例行”仍在下面一行的标签里说），下面一行是一枚标签（“等你验收”等需要你的状态，“等你验收”和行首的盾牌都是青绿，标签里不放图标；否则所属里程碑的到期日 `MM-DD`；不属于里程碑的用文字说明；归属没登记的不写）和职责名称。按画稿，列表紧接在分区下面：上方只有一行工具（条数、搜索、筛选与排序、重新读取）、范围（未关闭 / 全部，分段控件，按画稿）和里程碑筛选（带可见的小标题）。搜索框和状态、类型、排序（优先级、截止时间、最近进展、创建时间、对账阶段）、我的承接（分段控件之外的一个勾选项，有多少项一直写在名字后面，不等选中才显示）由工具行的两个图标按钮打开；其中任何一项不在默认值时一直显示（从带着搜索词或筛选的地址打开时就是展开的，手动清空或改回默认后控件留在原处，不抢也不丢焦点），收起时按钮写明“清除…并收起”并把它改回默认，不会有看不见的筛选在起作用；从别的状态清回“未关闭”时，地址里留着的阶段和里程碑一并清掉。内层栏“任务”分区后面写未完成任务的个数：没读全写“N+”，没读到不写 |
| 中间 | 按画稿 `Task.dc.html` 自上而下：面包屑（目标 › 里程碑 · 到期日 › 本任务）和标题；琥珀色“现在卡在谁手里”；“谁交给谁”五张接力卡；“为什么做 · 怎么来的 · 怎样算做成”一个面板；“现在和目标”两张图片卡；可单独展开的“接手记录”；页末一行“任务正文全文、停止条件和排查信息”，页签都在它后面。标题上方的“正文 / 列表”回到列表页（带着列表的筛选，并标出这一项）。任务记录本身读回的形状不全（缺关键字段）时按读取失败处理，写“任务读取失败”（首次读）或“当前任务回读失败……不能视为当前状态”（重读），不把它当成一项空任务显示 |
| 右栏 | 一张张卡片（按 12-08 右栏目标图）：谁在做（两句话：谁在做；在动还是没在动、为什么）；里程碑；文档（每行写它是什么：任务正文、当前图和目标图、第几次验收报告及结果，其余写文档自己的标题，每行一个图标块）；交付（这一轮交了没有，以前交过几次、各自结果）；历次修改（不是卡片，收成一行，点开才展开）；可收起 |

任务详情的四个常用页签收在页末“任务正文全文、停止条件和排查信息”后面，点开或从指向某个页签、修订、运行的链接进来时展开；运行与历史的入口在其中的“排查信息”内。`/work` 是列表页（没有右栏），`/tasks/{ID}` 读一项任务；筛选与排序写在地址里。右栏不出现记录的类型词。1440px 以下右栏默认收起，窄屏用“任务信息”打开。

| 页签 | 放什么 |
| --- | --- |
| 当前工作 | 目标、关闭后下一步、正文、进展与讨论（时间线、定时任务、协作、负责职责）；在页末展开“排查信息”核对跟进和阶段区间 |
| 依据与影响 | 开始时固定的依据和各文档现状；每项依据变化单独读两版、决定采用或保留 |
| 交付与使用 | 每次交付的固定成果、技术检查、来源运行和这次的使用观察；验收接力；验收与关闭。退回理由完整保留在对应观察的「验收原话」里，列表的「上次退回」只显示原因首句并直达该条观察 |
| 运行与关联 | 分派与确认（含分派记录）、执行队列、运行记录（可按链接定位）；被叫停的运行显示“已请求停止”和理由、自动循环、协作入口、Git 与外部来源登记（三种登记都是共同的提交表单；“复核此依据”直接展开采用表单并在表单里说明载入了什么；采用决定按打开表单时的任务版本和修订提交；记录正式关系时按标题选过程文档、按时间和作者选修订，Git 字段当场校验，见[仓库规范](repository.md)） |
| 历史 | 状态变化、修订时间线、依据复核决定、验收约定；固定修订只读，只给“返回当前任务” |
| 任务操作 | 当前身份在当前状态下能做的写入；定时任务（与新建任务相同，按任务时区填当地日期和时间；约定时间后的时区写名称，如“（上海）”，与日程页相同）；做不了的只计数。指定验收身份按本项目成员名称选：必须本人验收和独立智能体验收只列此刻能写入、类型符合的成员（必须本人验收不能不指定）；保留旧约定时人的使用由复核者代登记，人列出全部成员，智能体仍要能写入。身份文件改过时写明重启后的变化；成员读取中、列不出或要填服务身份时按完整标识填写 |

## 任务页按画稿（`Task.dc.html`）

| 位置 | 画法与来源（每个图形都对应读到的记录，没读到的照实写） |
| --- | --- |
| 面包屑 | “目标：…”取目标正文到第一个冒号或句号为止，全文在悬停提示，链到目标；“里程碑：短名 · MM-DD”链到里程碑详情；明确不属于里程碑写登记理由。状态、职责标签和“类型 · 第 N 版”挪进页末“排查信息” |
| 现在卡在谁手里 | 琥珀色块。责任句用 `TaskCurrentResponsibility`，与今天页、任务列表一字不差；下一行“上一步”取进展记录最后一条（返工中取把它退回的那次验收，带原因和“看验收报告”）；持有它的智能体没在动、且原因要你知道（模型服务暂停、被别的任务占着、旧版、没确认接手、队伍暂停、没有记录）时再加一行红字，与右栏“谁在做”同一判断（`useTaskWho`）。已关闭的任务换成平静的块，写关闭时间、关闭人和结论。当前修订有没处理的跟进事项（阶段逾期、有活动没进展、交付没人用）时，块下一行“N 项要跟进”和种类，点了展开页末两层折叠并滚到“当前关注” |
| 谁交给谁 | 提出 → 安排 → 执行 → 验收 → 关闭后五张卡，每张上一行写已完成（带时间）/ 现在在这 / 还没到（已取消的任务除“提出”外都写“已取消”），中间是谁，下面是做了什么或要做什么；现在这一张琥珀色。窄屏横向滚动，不挤压；滚动区可以用键盘聚焦（有焦点环），方向键滚动 |
| 为什么做 · 怎么来的 · 怎样算做成 | 一个面板三行。为什么做整段显示；怎么来的前面一枚来源标签（你提的 / 定时到点 / 会话发现，返工时再加“验收退回”），规则与今天页同源（`shared/taskSource.ts`）；怎样算做成按编号逐条列出，编号清单前后的说明另列，整段无编号的文字照旧作为一条。登记验收与任务页共用这套条目规则。清单上方同一行写上次验收的整体结论和逐条结果的数量，附原因和报告入口，并写明完成边界。逐条标记配合“过了 / 没过 / 还没核”，没过的条目带验收者写的原因。已有逐条验收时，「怎样算做成」提到接力前，每条先读结果再读原文。原文相同的条件保留标记，关闭任务也照常显示。当前交付已验收通过并已合并，任务仍开放时，才写“可以关闭”；验收退回写等返工后重新交付，已关闭的任务不显示关闭提示。已改或移除的条件与原判定收在“按上一版核的”。按整段记的旧记录写“这一次验收是按整段记的，没有逐条结果”。只有整体结果的旧验收写“这次验收没有逐条记录” |
| 现在和目标 | 两张 220px 高的图片卡并排（当前截图、目标图或目标原型），下面一行写是哪张、文件名和登记时间，点开是图所在的固定文档；没有图写“这项任务没有附图” |
| 接手记录 | 从右栏点入独立记录区。手机上再次点击也会收起抽屉并定位。按实际派出次数计数，默认展开最近一次。每次分派按北京时间到分钟列出派出、接手，以及同一会话在接手至下次分派之间开始的运行。读到结束才显示结束时间。运行记录未读全时写“开工记录暂时没读到”。交付已使用但检查没通过时，右栏和下一步都说明两项事实。原始编号和系统原句的中文说明在折叠的排查信息里。当版待接者从原入口本人确认。 |
| 页末一行 | 停止条件、四个页签（当前工作里有目标、关闭后下一步、正文、进展与讨论）和“排查信息”（类型与版本、状态标签、状态与对账阶段、承接 → 验收、下一责任、“现在”与关系条、步骤条、当前关注、阶段区间、运行与历史）都在这里，功能不变 |
| 右栏 · 谁在做 | 36px 智能体头像取职责颜色、图形和层的形状，名字（没派人时写负责的职责），下面一句写在动还是没在动及原因，只从现有记录读，按顺序取第一条：正在运行；已交付在等验收；在等前置任务；智能体所用模型服务暂停（额度用完或要重新授权，写暂停时刻，与团队空间同一判断 `useAgentStatusOf`）；正被另一项任务占着；派给它时任务是旧版；派了还没确认接手；还没派人。都读不出写“没在运行，原因没有记录”，不猜（`taskSidePresentation.ts`）。以当前任务的运行记录优先。读取同一版本、同一执行者的接手记录，重复登记的派单不会把已经确认的任务写成还在等确认。开过工停下且这轮没交付时，标题下和右栏用同一句话写接手、开工和停下的事实。读者有一项直接记在本任务下、还没答的决定请求时，显示“在等你决定”并直达请求。操作：进入对话、换人做（没派人时“派人做”）、当前版已派且仍待确认时打开“确认接手”（待办也有此入口；指定执行者可在“运行与关联”本人确认。已接手或在做时打开独立的“接手记录”），打开后按同一份事实显示当前状态，历次分派原样可查 |
| 右栏 · 里程碑 | 名称单独一行（链到详情），一条从定下那天（里程碑记录的创建时间）到到期日的进度条，填充到今天；下面一行写定下日、还有几天（过期写已过几天）和到期日（窄体数字，排在行尾，按画稿）；没有到期日或定下日没读到时进度条画虚线并写明 |
| 右栏 · 交付 | 第一句写这一轮交了没有（交了写第几次、时间和验收结果），第二句写以前交过几次、各自通过没有；验收报告按它验的那次交付编号，打开验收记录指向的固定版本。右栏的当前图和目标图打开任务登记的固定版本。下面是这一轮交付的成果、技术检查和验收，按钮“看每一次交付和验收”到“交付与使用”页签 |

## 标题下先读当前进展

| 你想知道 | 页面怎样回答 |
| --- | --- |
| 轮到谁 | 当前责任、下一步和这一步的历时。还未正式分派时，已入队的任务显示等哪个会话按顺序接手；队伍暂停时标明等待恢复。返工时说明上次验收的结论和理由，点链接读同项目的固定报告，未附报告可打开当次验收记录。新交付等待自己的结论。任务关闭后，有发布记录才显示上线日期。 |
| 点名交给个人 | [桌面](../../assets/frontend-pages/task-personal-1440.png)和[手机](../../assets/frontend-pages/task-personal-390.png)用个人交接替换接力条。里程碑、文档和任务详情区分“待交证据”“待派单人核对”和“受阻，待核对”。本人从“我的承接”打开，确认接手、退回或提交证据。改版后只能退回旧交接。结果交派单人核对，仍要单独验收。 |
| 为什么做、怎么来的 | 正文里写缘由的一段整段显示，全文在页末。日程产生的任务链接到日程并列出当次触发时间，系列任务可打开上一份。其他来源读登记依据首句和登记者。 |
| 在目标的哪一段、要改成什么样 | 面包屑写目标和里程碑；接力在三行面板上方，登记的图在它下方。成员按对应的会话或职责名称显示。 |
| 当前跟进 | 未关闭任务的当前修订有跟进安排时，在当前责任与下一步下方显示“最新跟进”、记录更新时间、等待方和下次复查时间，即使没有关注项也能看到。动作按原文顺序摘录多句，过长时以省略号标明截断。正文旁单独标出任务修订时间，区分当时的说明和跟进记录。点“查看跟进安排”展开本任务的两层折叠，定位到原文和历史入口。旧版安排、固定历史修订和已关闭的任务不显示这段摘要。切回任务或窗口时，重新核对当前任务的跟进，保留未提交的编辑。当前安排和历史首项不一致或读取失败时撤下摘要，提示重新读取。首屏或续页被拒绝时隐藏原记录、续页和表单，直到重新获准且读回当前记录。未明确指明本人责任时，不能据此推断需要补问题、给意见或登记使用结果。 |
| 怎样还原经过 | 页末展开“任务正文全文、停止条件和排查信息”，可读跟进安排、阶段区间、历次分派、运行与关联、历史修订。指向具体运行或修订的链接直接打开对应内容。 |

截图（流程为返工、等智能体两天、最新验收使用失败）：[1440 浅色](../../assets/frontend-pages/task-now-light-1440.png)、[1440 深色](../../assets/frontend-pages/task-now-dark-1440.png)、[390 浅色](../../assets/frontend-pages/task-now-light-390.png)、[390 深色](../../assets/frontend-pages/task-now-dark-390.png)。

### 打开任务后先看什么

| 当前情况 | 任务首页的写法 |
| --- | --- |
| 轮到本人给意见 | 标题下先显示作者明确写出的具体问题、来由和固定成果链接，以及收到意见后负责的职责。点“给意见”才打开编辑区并聚焦，普通阅读时没有输入框。 |
| 轮到本人验收固定成果 | 标题下显示验收条件并链接到“交付与使用”。打开固定成果，按实际结果在“任务操作”登记使用观察。若有验收接力，先在“交付与使用”确认已读，再登记并关联该次使用观察。作者未征求意见时，沿正式验收路径。 |
| 轮到他人或条件未满足 | 说明等待谁或哪项前置、交付，以及可核对的责任。作者随任务修订声明“征求意见”后，已具备交付条件但缺具体问题的交负责人补充，整段问题区缺失时也一样。声明“本人实际验收”时，仍走固定成果和登记使用观察。旧任务用途未声明时显示当前交付、作者的原要求及负责职责；有权限的指定本人仍可在原入口登记实际使用。历史修订可供查阅。只读账号可以对当前发给本人的接力确认已读，关联观察需要任务写权限。列表也不会提示只读账号“轮到你”。 |
| 已给过意见 | 本人可读回当次意见、固定记录与接续职责。核对责任时，提示显示在上方的责任栏，意见记录链接仍可直接打开。打开后定位并高亮本人这次的记录。返回时恢复阅读位置，已滚到链接后不再把页面拉回页底。提交意见、采纳和关闭分别记录。 |
| 已转到后续工作 | 读取当前任务修订的“已采取行动”跟进，核对后续任务和固定任务依据。独立的实施依据须为已关闭修订。标题下呈现实际结果。回看开放时显示回看任务和时间，完成时给结果入口，取消时显示负责职责待跟进。新交付按自己的固定修订和验收责任读取。 |
| 工作安排与旧记录 | 有明确意见事项或核实过的跟进时，技术阶段、步骤和验收线索可从“工作安排与验收记录”展开，任务正文在四块之后默认展开。普通任务继续显示“现在”与关系条。右栏、列表和今天的交付提醒取同一份工作索引。 |
| 提交和读回 | 核对当前任务修订及交付。明确失败保留草稿，未知按原操作 ID 核对，新交付先核对再决定是否沿用草稿。 |
| 本人验收样本 | [1440](../../assets/frontend-pages/task-human-acceptance-1440.png) · [390](../../assets/frontend-pages/task-human-acceptance-390.png) |
| 意见样本 | [1440 浅色](../../assets/frontend-pages/task-opinion-light-1440.png) · [1440 深色](../../assets/frontend-pages/task-opinion-dark-1440.png) · [390 浅色](../../assets/frontend-pages/task-opinion-light-390.png) · [390 深色](../../assets/frontend-pages/task-opinion-dark-390.png) |

## 完成边界（Task b5993311）

| 位置 | 内容 |
| --- | --- |
| 任务页末“排查信息”里展开“阶段区间、计划与来源”后的“完成边界” | 声明为 `delivered`：写“交付并被使用即可关闭”，不要求 PR 合并；声明为 `merged`：写“已满足 / 未满足 / 读不到：PR #N …”和原因，来自仓库读到的合并事实（`completion`），关闭者自报“已合并”无效；没声明边界的旧 Task 不显示这一项。新建任务的表单有“完成边界”一栏（默认 `delivered`，可选 `merged`；只在需要使用成果的任务里出现，决定型任务不带），表单命令总会带上它，因为服务对新的交付型任务要求声明。截图：[未满足](../../assets/frontend-pages/task-completion-unmet-1440.png)、[已满足](../../assets/frontend-pages/task-completion-met-1440.png) |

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
| 跨空间返回 | 右栏、运行与关联、列表行里的智能体名称等智能体链接带上来处（当前页签或列表的那一行）和任务名，智能体页写“返回任务：<名称>”并回到原页签；从智能体、统筹安排、文档、日程或今天页“等你处理的”进入任务时，页首写“返回智能体：<名称>”“返回统筹安排”“返回文档：<名称>”“返回日程：<名称>”“返回今天”，切换页签也保留（第 5 步之前生成的链接写“返回待我处理”，仍然可用，落到今天页的清单）。从今天页待我决定的职责提案、里程碑提案进入职责页或目标与里程碑页时，页首同样写“返回今天”并回到今天页；直接打开这两页不显示。返回只认本项目的页面和链接生成时的当前身份 |
| 自动循环未配置 | 编排没配置时状态接口明确返回 `disabled`、循环列表返回空页，写“自动循环未配置或尚未启用”，不写“记录不存在或已被移除” |
| 固定依据与新版 | 任务保留开始时固定的版本，有新版时标“待复核” |
| 最近进展与时间 | 事件写成中文（如“任务内容或状态更新”），不显示内部事件名；时间都按全站格式显示读者本地时间 |
| 读取中、读取失败与未登记 | 读取中写“正在读取”，失败写“无法判断”并可重新读取；只有读到回答才写“未分派”“没有运行”“未登记”。绑定按钮在分派读回前不可用。迁移遗留的占位负责人（`migration-unassigned`）不是读不到名字的职责，写“尚未分派到职责（迁移遗留），请由 Leader 分派”；自动循环的目标、阶段和任务名称分三种写：读取中“待读取”、读取失败“暂不可读取”、读完仍没有“未找到” |
| 保存与读回 | 写入成功先写“已保存”；登记列表重新读回后才说“已是重新读取的登记” |
| 文字上限 | 多行字段按合同写上限（正文 65536 字，其余 4000 字，名称 240 字）；超出时在字段下写明现有字数，不截断、不提交 |
| 修订的作者与理由 | 人写的理由照原样显示，不认识的也照原样。服务端写给智能体的改成中文（`apps/workbench/src/shared/revisionPresentation.ts`，任务修订和文档修订共用）：首个修订写“新建任务”；派发写“派发执行时开始任务并固定依据”“自动循环派发并开始任务”；日程生成的写“按日程「名称」生成，计划时间 …”，每天重复生成的写“按每天重复生成，计划时间 …”。计划时间是那一次运行的计划时刻，不是修订时间（修订时间在“第 N 版”后面）；按日程（或重复）自己的时区写，和日程页一样，时区没读到时按读者时区写并注明。原始作者、原始理由、日程 / 重复序列 / 派发的 ID 和 UTC 计划时间在“完整标识”（右栏“版本”）或“原始记录”（历史页签）；文档修订的作者 `schedule:<ID>` 同样写成“日程「名称」” |
| 正文里的标题 | 页面只有一个一级标题（任务名）。正文 Markdown 的标题整体排在所在段落之下：“正文”段从三级起，右栏速览、两版对照和历史修订从四级起，各级之间的距离不变 |
| 下一步与下一责任 | 按阶段用工作台自己的话写下一步；受阻时写出卡住它的事实（几项依据待复核、哪项前置任务未通过验收、队列暂停原因），责任写类型和名称（如“职责 · 开发职责”）；智能体的名称和智能体页一致（`agentDisplayName`）：没登记名称的写“职责 · 外部接入的智能体”，不写服务端生成名称里的短标识，页首、列表页“谁在做”和右栏都一样；列表页不写标识；名称未读回写“（名称待读取）”，服务端写给智能体的文字和原始 ID 只在“完整标识”里 |

**列表**

| 范围 | 行从哪里来 | 页脚写什么 |
| --- | --- | --- |
| 未关闭（默认） | 工作索引（`work-management/index?view=tasks`，最多读 500 行）；全部未关闭的任务都列出，没有“加载更多”。标题旁的个数、分段条、里程碑小块的数和行数是同一次读取 | 读全不写页脚（标题旁“没关的 N 项”就是全数）；某页读失败或超过 500 行：“已读 X 项，未读全”，带“重试”或“继续读取”，不写“全部” |
| 已关闭（`state=closed`，页末“看已关闭的任务”）、全部、已完成、已取消 | 任务分页接口，仍按编号顺序分页 | “已载入 N 项，后面还有，按编号顺序”，带“加载更多”；读完写“已全部载入”。不画分段条，上方写正在看什么和“回到没关的任务”；行归在一组，标题是状态名（“已关闭 · N”），已关闭的行没有等待条 |

| 规则 | 写法 |
| --- | --- |
| 搜索、类型筛选、排序 | 在“未关闭”里作用于全部未关闭任务；列表接口没有服务端排序，排序作用于当前列出的行并注明范围 |
| 阶段（旧地址） | 页首不再有阶段计数（分段条代替）。带 `phase=` 的旧链接仍只列这个阶段，“更多筛选”展开并写“只看〈阶段〉的任务 · 看全部”（`review_acknowledged` / `review_deferred` 写“项目负责人核对过 / 暂缓”） |
| 按里程碑筛选 | 地址写 `milestone=<里程碑ID>`，只列这个里程碑名下的未关闭任务；`milestone=none` 列不属于任何里程碑的（明确不属于的和还没登记归属的）。总览里程碑表的任务个数和“N 项任务不属于里程碑”链到这里，列出的行数就是那个数。列表页是一排小块：全部 N、各有没关任务的里程碑（名称和没关的个数）、不属于里程碑；选中的着蓝，点一下写进 `milestone=` 并加一条历史，后退回到原来的范围；分段条和图例只算列出的行；选中时读屏另读一句“只列里程碑“…”名下的未关闭任务”（视觉上隐藏）。任务页左栏是“里程碑筛选”下拉（全部里程碑、短名 · 到期日、不属于里程碑），状态范围不是“未关闭”时不可用；左栏的行只写到期日 |
| 阶段颜色 | 任务页左栏和详情的阶段图形与[统筹安排](team.md)同色：运行中蓝、待验收青、受阻和待返工红，其余未关闭阶段为空闲灰。各阶段沿用原有图形 |
| 默认排序 | 按要紧程度，一个常量写全（`phaseOrder`，`apps/workbench/src/shared/taskStatus.ts`，表头顺序同它）：结果未知、待返工、受阻、待验收、等关闭、等发布、等前置、待交付、待接手、可开始、运行中、未分派；同阶段等得最久的在前；其他排序保留 |

- “我的承接”只按登录身份和分派的确切接收者判断，不从 Role 名称或当前聊天推断。
- 进度读不到的任务照常列出，标“待核对”。还有未读的后续页时，只说“已载入范围内没有匹配”。

**列表页**（按画稿 Work，和今天页“今天要推进的任务”是同一种行）

| 部分 | 写什么 |
|---|---|
| 页首 | “任务 没关的 N 项”，右端主按钮“新建任务” |
| 总览 | 一条分段条按“卡在谁手里”分段（被打回，等重交 · 正在做 · 交了，等验收 · 派了，等接手 · 改过了，这一版还没派 · 还没人接 · 其他没关的；约好以后再看是条的空轨），下面一行图例写每组名称和个数，点了跳到下面那一组；各数加起来等于没关的任务数 |
| 筛选行 | 里程碑小块、“搜任务名”；“更多筛选”（我的承接、状态、类型、排序）默认收起，有一项不在默认值时展开并写“有筛选在用” |
| 分组 | 分组规则和组名、颜色与今天页同源（`apps/workbench/src/shared/taskGroups.ts`）；列表多一组“约好以后再看”，与今天页“不用今天管的”同一规则：交给后续任务的、下次查看或开始时间在明天及以后的；今天稍后到点的照常分组。看已关闭或全部时只有一组，组名就是所选状态 |
| 每行 | 标题（点进任务页；标题、里程碑名和责任人里的身份名各页走同一张表 `apps/workbench/src/shared/actorNames.ts`，账号 leader 写作项目负责人，User 写作使用者；标题里的 Leader 是产品自己的词，照原样）；下面一行里程碑名（点进里程碑）和来源标签（定时任务写登记的时刻或频率，如“定时，每天 08:00”，时区到日程或任务正文查看；其他写“你提的”或“会话发现”；被打回时先加“验收退回”；读不到写“来源未读回”，不挡整行），来源规则与今天页、任务页同源（`apps/workbench/src/shared/taskSource.ts`），你提的看登记者是不是人类成员。现在卡在谁手里：`TaskCurrentResponsibility` 那一句，和任务页标题下、今天页一字不差；仅有旧版派单时，显示等谁重新安排，从当前修订起算；下面一条等待时长条（相对这一页等得最久的一项），被打回时一行琥珀色“上次退回：…”（与今天页、任务页同一句），约了时间的写“约在 12-09 09:00 开始/再看”；当前修订有没处理的跟进事项时一行“N 项要跟进”，链到任务页 `section=attention`（全项目读一次 `task-attention/items?state=open`，最多 500 项；没读回或没读全时列表下照实说）。来源和约好再看只为前 80 项没关的读，超出时列表下写明。谁在做：智能体名称，没人时灰色“还没人”。最近一次变化：时间（写法同今天页，当天写“今天 04:28”）和一个词（登记、分派、交付、验收通过、验收退回、关闭） |
| 页末 | “已关闭的 N 项不在上面。过去 24 小时完成 M 项。 看已关闭的任务”（完成与今天页同口径，不含取消）；其下一行“团队现在：N 个智能体，M 个手上有活”默认收起，点开是各 Session 的占用与能力缺项（空闲不等于可接验收） |

- 窄屏（390）每行各块按同一顺序上下排，没有横向滚动的表格；没有右栏预览，点一行直接进任务页。从任务页“列表”或智能体页“返回”回来时，地址里的 `selected=` 标出那一行。

**正文与右栏**

- 首屏核对位置、对照图、接力与完成条件，再读正文；换任务清旧文档页签；运行、来源按需展开。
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

![列表页，1440：分段条、里程碑小块、按卡在谁手里分组](../../assets/frontend-pages/tasks-1440.png)

![列表页，1024](../../assets/frontend-pages/tasks-1024.png)

![列表页，390：行内各块上下排](../../assets/frontend-pages/tasks-390.png)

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
| 页面组合与左栏列表 | `TaskWorkspace.tsx`、`TaskRail.tsx`、`useTaskList.ts`、`taskListModel.ts`、`taskExperience.ts`、`apps/workbench/src/shared/taskStatus.ts` | `task-list-model.test.ts`、`task-experience.test.ts`、`task-workspace-browser.test.ts`、`shell-browser.test.ts`（空间切换后保留筛选、手机上没有表格）、`work-filter-pagination-browser.test.ts`、`work-status-recovery-browser.test.ts`、`work-status-retry-pagination-browser.test.ts`、`task-list-ci-browser.test.ts`（任务页左栏的行、范围切换、里程碑筛选、我的承接的计数不等选中才显示；列表页没有左栏清单和右栏、里程碑小块写进地址、图例加起来等于行数）、`task-stage-colors-ci-browser.test.ts`（1440 与 390 逐阶段读取左栏、详情和右栏的计算颜色）、`task-draft-conformance-ci-browser.test.ts`（未选中行是次要色、例行循环箭头只代替通用圆形图标） |
| 列表页与排班 | `TaskList.tsx`、`TaskReconciliation.tsx`（排班与智能体名称）、`taskWorkspacePresentation.ts`（最近一次变化）、`apps/workbench/src/shared/taskGroups.ts`、`apps/workbench/src/shared/taskSource.ts`、`apps/workbench/src/shared/taskFacts.ts`（与今天页同源的分组、来源规则和来源读取）、`apps/workbench/src/shared/workStatusPresentation.ts`、`taskAttentionRead.ts`（要跟进的事项） | `task-attention-ci-browser.test.ts`（行上“N 项要跟进”、点进任务页两层折叠展开、跟进 / 登记发布 / 解决三张表单写入、其他状态的分组标题、`phase=`、读屏的里程碑句、80 项上限的说明、横向滚动区可聚焦、`?stage=` 滚到位）、`task-groups.test.ts`、`today-work.test.ts`、`task-workspace-presentation.test.ts`、`work-status.test.ts`、`task-list-all-open-ci-browser.test.ts`（行数、分组与图例）、`task-used-waits-browser.test.ts`、`task-opinion-ci-browser.test.ts`（列表行和任务页同一句）、`task-list-refresh-coherence-browser.test.ts` |
| 右栏 | `TaskFacts.tsx`、`TaskAgentBlock.tsx`、`taskSidePresentation.ts`（谁在做的原因、交付各轮、文档叫法）、`taskFactsPresentation.ts`、`apps/workbench/src/shared/revisionPresentation.ts`、`apps/workbench/src/shared/useRevisionOrigin.ts`（版本行的作者与理由）、`TaskDocumentPeek.tsx`、`apps/workbench/src/shared/workPresentation.ts`（下一步、责任、验收接力用语）、`apps/workbench/src/shared/ui/RecordName.tsx`（智能体名称读 `apps/workbench/src/shared/agentRead.ts`，叫法同 `apps/workbench/src/shared/agentNamePresentation.ts`） | `task-side-presentation.test.ts`、`agent-name-task-side-browser.test.ts`（外部智能体在任务侧和智能体侧同名、正文没有短标识）、`revision-presentation.test.ts`、`task-wording-browser.test.ts`（`EVOLOOP_TASK_WORDING_SCREENSHOT_DIR`）、`task-list-model.test.ts`、`task-work-wording.test.ts`、`task-workspace-browser.test.ts`、`task-preview-current-responsibility-browser.test.ts`、`task-draft-conformance-ci-browser.test.ts`（历次修改默认收起到点开才展开、文档里任务固定的修订已有新版时在行内可见地警示，不止悬停标题） |
| 跨空间返回 | `taskOrigin.ts`（链接从哪个页签或列表行出发）、`apps/workbench/src/shared/returnLink.ts`（哪些页面可返回、怎样称呼）、`apps/workbench/src/shared/ui/ReturnLink.tsx`、`apps/workbench/src/shared/taskNavigation.ts` | `return-link.test.ts`、`cross-space-return-browser.test.ts`（`EVOLOOP_RETURNS_SCREENSHOT_DIR` 存三个宽度的截图）、`task-session-return-browser.test.ts` |
| 任务正文与进展 | `TaskPage.tsx`、`TaskHead.tsx`（标签行与步骤条）、`TaskProgressParts.tsx`（完成条件、关闭后下一步、进展时间线）、`taskPagePresentation.ts`、`apps/workbench/src/shared/taskSteps.ts`、`TaskNow.tsx`（详细阶段与关系条）、`TaskBrief.tsx`（首屏摘要与来源）、`TaskFollowUpSummary.tsx`（跟进摘要）、`TaskArrangement.tsx`（当前关注、阶段区间与计划）、`TaskOwner.tsx`、`taskOwnerPresentation.ts`、`apps/workbench/src/features/discussions/TaskCollaborationThread.tsx`、`apps/workbench/src/shared/ui/MarkdownBody.tsx`（标题层级在 `apps/workbench/src/shared/ui/markdownContent.ts`） | `task-follow-up-summary.test.ts`、`task-follow-up-summary-ci-browser.test.ts`、`task-page-presentation.test.ts`、`task-page-ci-browser.test.ts`（页头、两种阶段的步骤条、完成条件、时间线、右栏，以及工作安排和修订读取失败时；左栏索引读全、无前置任务时本不出现，但索引重读失败、沿用上次读回时不会悄悄消失，照实说“当前待核对”）、`task-draft-conformance-ci-browser.test.ts`（完成条件/正文/进展与讨论三个标题是 15px/600、页面内容列边距 26/40/40）、`markdown-content.test.ts`、`task-workspace-presentation.test.ts`、`legacy-bits-browser.test.ts`、`task-edit-role-recovery.test.ts`、`task-owner-browser.test.ts`、`task-session-return-browser.test.ts`、`discovery-browser.test.ts` |
| 给意见 | `TaskOpinion.tsx`、`packages/contracts/src/task-opinion.ts` | `task-opinion-ci-browser.test.ts`、`packages/contracts/test/task-opinion.test.ts` |
| 任务页签 | 记录者的叫法统一用 `apps/workbench/src/shared/actorPresentation.ts`（账号名照写，只有 UUID 的写“未登记名称的身份”，`worker-` 凭据写“自动执行方”，完整值在“完整标识”）；`TaskBasisTab.tsx`（两版对照里的非 Markdown 原件用 `apps/workbench/src/shared/ui/OriginalDocumentReader.tsx`）、`TaskDeliveryTab.tsx`、`TaskRuntimeTab.tsx`、`ResidentQueuePanel.tsx`（团队的运行与接入也用）、`apps/workbench/src/features/orchestration/`（自动循环）、`apps/workbench/src/features/references/`（Git 与外部来源登记，仓库规范也用；写入在 `referenceCommands.ts`）、`TaskHistoryTab.tsx`、`TaskActionsTab.tsx`、`EvidenceText.tsx` | `actor-presentation.test.ts`、`task-tabs-browser.test.ts`、`task-evidence-reading.test.ts`、`reference-commands.test.ts`、`legacy-bits-browser.test.ts`、`task-owner-presentation.test.ts`、`task-loop-browser.test.ts`（审计事件与交付页签的记录者不显示标识）、`schedule-run-session-path-browser.test.ts`、`document-original-reading-browser.test.ts` |
| 写入 | `apps/workbench/src/shared/command/`（唯一的提交表单：基线、回执与表单）、`TaskForms.tsx`（页签部件与读取状态）、`taskCommands.ts`（各命令） | `use-command.test.ts`、`task-commands.test.ts`、`task-list-model.test.ts` |
| 等你处理的读取与计数（清单本身在今天页，`features/overview/WaitingList.tsx`） | `inboxModel.ts`（等我使用的判断、计数、带返回参数的链接）、`inboxReads.ts`（各项读取，外壳计数共用；含运行受阻的读取）、`inboxDeliveries.ts`（逐页读工作索引） | `inbox-model.test.ts`、`overview-first-screen-ci-browser.test.ts`、`provider-hold-bar-browser.test.ts`（运行受阻一行与清单里“只有你能办的运行问题”，`EVOLOOP_HOLD_SCREENSHOT_DIR` 存截图）、`provider-hold-notice.test.ts`、`decision-return-browser.test.ts`（`EVOLOOP_DECISION_RETURN_SCREENSHOT_DIR` 存两种宽度的截图）、`leader-work-overview-browser.test.ts`、`legacy-bits-browser.test.ts` |
| 定时任务 | `TaskScheduleSection.tsx`、`taskTimingPresentation.ts`、`apps/workbench/src/shared/zonedTime.ts`、`apps/workbench/src/shared/ui/LocalTimeInput.ts` | `task-timing-ui.test.ts`、`task-commands.test.ts`、`zoned-time.test.ts`、`task-tabs-browser.test.ts` |
| 新建任务 | `CreateTaskPage.tsx`、`taskCreate.ts` | `task-create.test.ts`、`journey-browser.test.ts`、`work-status-recovery-browser.test.ts` |
| 按成员选验收身份（任务操作、新建任务，日程同用） | `apps/workbench/src/shared/ui/MemberChoice.tsx`、`apps/workbench/src/shared/memberPresentation.ts`、`apps/workbench/src/shared/projectConfiguration.ts` | `member-presentation.test.ts`（与手填时请求体相同）、`member-choice-browser.test.ts`（`EVOLOOP_MEMBERS_SCREENSHOT_DIR`） |

## 相关

- 产品：[任务与过程文档](../../product/tasks-and-documents.md)（四态、验收、改版）、[提议怎样变成任务](../../product/daily-requirements.md#一条提议怎样变成可做的任务)
- 合同：[Leader 工作投影与处理决定](../../architecture/contracts.md#coordinator派发对账与恢复)、[具体承接与职责分开](../../architecture/contracts.md#具体承接与职责分开)
- 开发：[定时任务的编辑与历史](../../references/task-timing-copy-design.md#时间编辑与历史)、[验收安排的 CLI](../../development/agent-cli.md#观察会话具体接手与普通消息)
- 前端：[布局](../layout.md)、[设计原则](../principles.md)、[实景旅程](../journeys/current-work.md#1-在列表横向查看任务同时保留右侧摘要)
