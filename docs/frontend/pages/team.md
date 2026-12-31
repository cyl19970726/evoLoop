# 团队：谁在做什么，分工怎样变

团队页（`/team`）和它下面的职责、分工讨论、运行与接入、协作回执。智能体的对话在 [Sessions](sessions.md)。

## 团队页（2026-12-11 画稿）

| 块 | 写什么 | 读哪份数据 |
| --- | --- | --- |
| 页首一句和四格 | “N 个智能体里几个正在做、几个闲着……团队有几件事等你定：（每件问题的第一句，最多两件）。今天用了多少”；四格是团队的事等你、现在（每人一段的条）、出了状况、今天用了（近 7 天小柱） | 智能体目录与状态、任务索引、用量账本、待我决定 |
| 结果通知停发 | 多席统筹持续就绪满五分钟且有待发结果时显示原因和各席完整会话编号。恢复单席后解除 | 与今天页共用结果通知告警 |
| 等你定的题目 | 成员状态行和“谁收到什么”的最近记录用纯文本显示题目，去掉行内代码两侧的反引号 | 与今天页共用提问记录 |
| 交给我的 | 四格下面只列本人待确认接手或待交证据的个人交接。点标题定位到任务的个人交接。没有时省略，读取失败时写「个人交接未读到」。该行独立于团队计数。示例见 [1440](../../assets/frontend-pages/team-personal-1440.png) 和 [390](../../assets/frontend-pages/team-personal-390.png) | 本人的交接收件箱 |
| 出了状况的 | 等你的排最前，整块琥珀，链到今天页的决定；其余一行一条：状态点和词、谁、一句话（怎么了、多久、接下来是谁的事）、链接。等你的之外最多 5 行，同类合并成一行，超出写“还有几条”。一行数了几项任务时，链接写“看这 N 项”，点开就在这一行下面列出这 N 项（每项链到任务），不跳到任务列表，所以行里的数和点开的清单总是同一批。“被打回”把被打回后没人接的也算上，和任务列表“被打回，等重交”是同一个数；“没人接”里有被打回的、有约好以后再看的，行里照实写“其中 1 项是被打回的，1 项约好 12-13 09:00 再看” | 停住了、闲了一天多、被打回后搁着、有任务没人接、要重新确认、试行该回看；“约好再看”读任务的跟进记录，规则和任务列表“约好以后再看”相同（`shared/taskGroups.ts` 的 `laterWait`），只问没人接的任务和闲了一天的人手上唯一的那项 |
| 职责和人 | 一项职责一行：名字、业务/系统、几个人什么状态、手上几项（含在它队里排着的，写“排第 N”；任务或排队没读全时不说“手上没有任务”，也不写个数）、今天用量、试行到哪天。只算现在在用的智能体：已关闭的会话（比如换统筹后关掉的旧统筹）不算人，不记“停住了”，也不当统筹；8 个人以内全部展开；更多时只展开有状况的职责，有状况的人排前，其余收成“另外几个没出状况”，并有按状态筛的一行。展开后一人一行：头像与状态点（头像是这个智能体自己的颜色和图形，见下）、手上的任务（词写卡在谁手里和等了多久）、上次动、今天用量；没人接的任务单列“还没人接”。排队情况没读到时（还在读，或读失败），没分派的任务可能正排在谁的队里：不进“没人接”、不叫人指定，这一行写“排队没读到”、不算这项职责出了状况；读失败时“出了状况的”写一句有几项说不准，可重读；读到了再分。任务受阻时，任务名下写已知原因，等前置时可直接点前置任务。成员名下另写会话状态及已读到的提醒；提醒没读到时在“出了状况的”说明 | 同上；受阻原因读任务索引，会话提醒沿用今天页的可见范围；“上次动”只知道账本里的那一天时只写日子 |
| 这周分工改了什么 | 近 7 天（含今天）职责与人手的变化按时间排，每条先写改了哪几项（开工时机、做法、交接边界……），理由跟在后面；“展开”再列更早的，最多 30 条，其余在各职责的历次修订里。右边是最近一份复盘和统筹怎么回各一句，都链到文档 | 职责的修订（生效的一版和上一生效版逐项比）与承接记录；复盘和回应取第一句说了决定或结论的话，只有时间、截止点、校验值、版本号的句子跳过，取不到就只写“统筹回应了”和链接 |
| 花了多少 | 2026-12-15 画稿（`reports/spend-1215`）：标题旁写“截至今天几点 · 一天从 08:00 算”；一句话（今天多少、是前 6 天平均的几倍、多出来的在哪项职责）；七天的柱按职责分色叠起来（这次没分到职责的部分是灰色），虚线是前 6 天平均，今天这根描边；“今天这些是什么”一条：重读前面读过的、新读入、写出；每日上限一块，没设时写“没设上限：用多少都不会停”并画今天在近 7 天里的位置，设了时画占比环和“照今天的速度约几点到”，80% 起变黄、到 100% 变红；职责 × 天的表，颜色越深用得越多，带“今天比平时”（▲ 几倍、▼ 几成、≈ 差不多、新开）和近 7 天合计与占比，点一项职责展开它名下每个智能体，1100 以下换成一职责一张卡；最后是折起来的“口径”，点开才读：用量是读进去的（含重读）加写出来的，和智能体页同一个口径。运行时长和“今天什么时候在忙”服务还没有数，页面不画也不写。四格里的“今天用了”写“是平时的几倍 · 没设每日上限”（设了写占上限几成），点了跳到这一块。示例见 [1440](../../assets/frontend-pages/team-spend-1440.png) 和 [390](../../assets/frontend-pages/team-spend-390.png) | 用量账本（一天从北京时间 08:00 起） |
| 头像 | 团队页和它的侧栏里，每个智能体画成它自己：一个圆角方块，底色是它自己颜色的 15%，里面是它自己的图形（`IdentityAvatar`）。颜色和图形是智能体保存的标识（八种颜色、八种图形），所以同一职责的三个人一眼能分开。职责没有自己的标识，画成它名下第一个智能体；一个人也没有的职责仍用职责的图形。其他页面的头像暂时还按职责上色，等各页按画布重做时再换 | 智能体目录里的 `identity`；没保存过的用服务端同一套稳定的兜底 |
| 动效 | 只有“正在做”的状态点用现有的运行指示 | — |
| 说明句 | 各块标题旁不写“每行：…”这类说明句，页首不写“读于几点”（[规则](../principles.md#不写小号说明句)）；任务受阻、会话停住和读取失败用正文字号写出 | — |

| 侧栏 | 现在 |
| --- | --- |
| 入口 | 六个：今天、目标与里程碑、任务、文档、团队、日程（知识空间配置了才有）。统筹安排、职责、复盘三个入口去掉了 |
| 谁能给谁发消息 | 应用了团队 YAML 才出现，在页面最后：同样的发送方和权限并成一行，发送方 → 接收方，右边写可插话、可开一轮、只在同一任务里或结果通知；有会话的名字点开是它的对话页。没应用时整块不显示 | `GET /team` |
| 团队页的侧栏 | 按业务、系统列出每个智能体和状态点，人多时滚动，不收成职责；职责从页面的职责行进入 |

| 旧地址 | 现在 |
| --- | --- |
| `/arrangement`、`/sessions`（无参数）、`/roles`（无参数） | 团队页 |
| `/roles?role=` | 打开这项职责的页，依次回答谁确认的、有没有生效、还在不在生效 |
| `/roles?propose=1` | 提一项新职责的表单（职责页那排职责的末尾进入） |
| `/reviews` | 文档的“复盘”筛选 |
| `/runtime`、`/runtime?session={UUID}` | 不变，仍是运行与接入 |
| `/runtime?session={含冒号的键}` | 跳到智能体对话 `/sessions?session=` |
| `/repository` | 跳到设置里的仓库规范 |

| 存的名字（所有页面同一张表，`shared/readerNames.ts`） | 页面上写 |
| --- | --- |
| Leader、项目负责人 | 统筹 |
| Evocation · 专项组织复盘 | 复盘 |
| User · 独立体验 | 独立体验 |
| 功能开发会话、疑难开发会话、独立验收会话 | 功能开发 · 实现、功能开发 · 疑难、功能开发 · 验收 |

## 群助手与群名册（2026-12-13 画稿）

| 块 | 写什么 | 读哪份数据 |
| --- | --- | --- |
| 团队页的出了状况的 | 等你的群（客户消息超过本群响应时限没回）进琥珀块，写“你来回、让它再试一次，还是先停这个群？”，链到这个群的智能体页；真人接管、停住了（发不出、门铃超过 15 分钟没报）和其他状况排在一起；本群负责人是读者时，页首一句和“团队的事等你”这一格也算上它；这一格算上了群，点它就到本页“出了状况的”（今天页没有群） | 群名册 `GET /message-groups` |
| 团队页的群助手职责 | 职责一行写“N 个群 · 几个在岗、等你、真人接管、停住了、试运行”；展开后先画三根条（按状态、按服务对象、按渠道），再一群一行：头像（渠道颜色加状态点）、名字和状态词、渠道与服务对象、一句话、上次回复、今天用量；8 个群以内全列，多了只列出状况的并链到群名册；群的会话不再当作单独的人列出来 | 群名册、智能体目录（群助手职责下的会话） |
| 群名册 `/groups` | 面包屑“团队 / 群名册”，页首一句（几个在岗、今天回了多少、出状况的群各一句），四格：等你、今天、真人接管、停住了；筛选：渠道、服务对象、状态（全部 / 出了状况）、按群名或负责人搜索；表格出状况的一组排最前，其余按服务对象分组，每组先列 5 个可展开；右边“接群”写试运行中的群和“提一个要接的群”（去新建任务） | 群名册 |
| 群的智能体页 | 页首下面一行：渠道、服务对象、本群负责人、群名；等你时琥珀块写哪条消息等了多久和三个按钮：我来回（改成真人接管并通知会话）、让它再试一次（只通知会话）、先停这个群（改成暂停并通知会话）；真人接管或暂停时写谁、什么时候、为什么，通知送到没有，并有“交还给群助手”（回到接管前的状态，没记下的回到试运行）；右栏三张卡：今天的健康、消息从哪来、它能动什么 | 群名册、`message.group.update`、`session.message.post` |
| 通知送到没有 | 群助手只靠接管、暂停、交还时发给会话的那条消息知道该不该回群，所以页面只按这条消息的状态说话：群助手收到了（在办、已回复、有已读回执）才写“通知已送到群助手：叫它交还之前不在群里发消息”（服务端发群消息处不按接管、暂停拦，停不停靠群助手照做，所以页面不写“它不会发”）；排队中写收到以前它仍可能在群里发消息；失败、取消、结果未知、被停顿压住或没查到，照实写没送到或没查到，并有“再送一次”（项目所有者）；这次没读到就写没读到。交还以后，通知送到了这行就收起。改群名册后发的通知用固定的消息号（群号加新版本，再送一次换下一个号），所以刷新或换一台设备看到的是同一条。改群的任何设置版本都会变，所以从当前版本往回找最近一条发给现在这个会话的通知（最多 12 版），按内容认是接管、暂停还是交还；找不到写查不到记录。那一轮开过工后失败或被停的，写还没核清，不写没送到 | `GET /session-messages/:id`、`session.message.post` |
| 状态词 | 在岗、等你、真人接管、停住了、试运行、暂停；存的只有试运行、在岗、真人接管、暂停、退役，等你和停住了由健康读出来 | — |
| 截图 | 用 `FIXTURE_GROUPS=1` 的夹具（六个微信群，名字是编的）：团队页首屏 [1440](../../assets/frontend-pages/team-groups-1440.png)、[390](../../assets/frontend-pages/team-groups-390.png)，群助手职责 [390](../../assets/frontend-pages/team-groups-duty-390.png)，群名册 [1024](../../assets/frontend-pages/groups-1024.png)、[390](../../assets/frontend-pages/groups-390.png)，群的会话 [390](../../assets/frontend-pages/agent-group-390.png)；1440 的三张在下面“截图”里 | — |
| 没有群名册的服务 | 读到 404 时这些块都不出现，页面照旧 | — |
| 群名册没读到 | 读失败（不是 404）不当成没有群：团队页的“出了状况”和“团队的事等你”两格、“出了状况的”一节写“群名册没读到”并可重读，数是 0 时写“—”，页首一句和这一节都不写“没有”；智能体页的页首写“群名册没读到” | — |
| 还没画的 | 群里消息的列表（门铃只交游标，消息留在微信里）、近 7 天的条、排队待接的群 | — |

## 这一页回答什么

- 谁在做什么，谁闲着，谁停住了，接下来是谁的事？
- 这周分工改了什么，花了多少？
- 一项职责谁确认的，智能体按哪一版在做，还在生效吗？
- 受管智能体能不能关闭，挡住它的是什么？
- 最近有哪些分工讨论和组织复盘，结论落到了哪里？

## 布局

| 栏 | 职责（`/roles?role=`） | 运行与接入（`/runtime?session=`） | 分工讨论（`/discussions?discussion=`） |
| --- | --- | --- | --- |
| 侧栏的对象列表 | 选中一项职责时侧栏不列职责，职责之间用中间页首的职责条切换：业务、系统、提议与已关闭的顺序，每项是职责颜色的图标块、名称和试行标签（回看日已过写“待回看”）；超过 8 项只列选中的和要看的，“还有 N 项”开全部职责（`/roles?all=1`）；末尾是“提一项新职责”（`/roles?propose=1`，那一页侧栏仍是职责目录） | 受管智能体：就绪、准备中、需要核对、已关闭 | 讨论列表：当前分工 / 下一阶段 / 全部；“准备讨论”只在页头（一页一个主操作，同任务页的“新建任务”），列表头不重复 |
| 中间 | 所选职责的一页，依次回答谁确认的、有没有生效、还在不在生效。页首一句和四格（谁确认的、有没有生效、一直生效吗、回看）。有修订等人定时最前一块是“等你定”：谁提的、为什么、改了哪几项，接受、暂缓、不采纳都要写理由；回看日已过的版本不给接受、也不替人选暂缓或不采纳，改过生效版的接受前写明从今天重新试行到哪天。其后是**确认**（提出 → 接受试行 → 试行 → 回看 → 转正或撤回，和让这一版生效的那次决定：谁、何时、原话）、**生效**（各版的轨迹，生效的一版绿色、待定的空心；每个智能体收到第几版、何时送达、最近一次带着它干活，没跟上的排前，名字点开是它的对话页。人数只算未关闭会话，已关闭的送达记录仍可查。受限身份按可见范围显示人数和空态）、**效果**（近 7 天的首项任务、手上的任务、执行、交付与交了不止一次的）、**职责书**（读 / YAML / 和上一版比；YAML 可复制、下载 role.yml，改好后提修订，仍要有人接受才生效）、**可以查的**（运行时与 skill、承载与业务领域、交接绑定与撤回、相关讨论、历次修订、完整标识，默认收起）。各智能体收到哪一版没读到时，谁确认的仍按各版记录写，其余写“没读到”，不写“还没有”。`/roles?propose=1` 为基础职责、全部职责和提出试行。各版没读到时说没读到。改着的 YAML 只留在本页内存里，回到这项职责原样打开 | 所选智能体：身份与权限、队列、它的运行、关闭条件、线程历史；未选时为执行服务、全部智能体、新建、运行记录（编排与队列已移到统筹安排）。**执行服务**接通不等于没有问题：服务读回里有 error 或 faults 时，“已接通”后面同时写故障条数，并在块里列出每条故障（阶段、类别、服务自己的说明）和“查看这个智能体”的链接；没有故障时只写“已接通” | 所选讨论：准备 → 交接 → 决定；`?new=1` 打开准备表单 |
| 去智能体页 | 承载里的“在团队空间打开”带返回，智能体页首写“返回职责” | “在团队空间打开”、运行的智能体链接写“返回运行与接入” | 关系里的智能体链接写“返回分工讨论”（`shared/returnLink.ts`） |
| 右栏 | 试行与回看：在试行的职责先画一条时间条（开始日到今天，过了回看日的一段是斜纹，并写“回看日已过 N 天”），再列回看那天要对照的（试行前、期望效果、成本上限、什么时候提前回看）和“记下回看”；持续职责写哪天转正、转正时写的效果、回看决定和怎样提修订。运行时与 skill 在中间的“可以查的” | 所选智能体的事实、执行服务 | 讨论依据、关联的任务 / 职责 / 文档、来源与完整标识 |

团队分区由[外壳](../layout.md)传给页面。运行与接入、协作回执从账号菜单进入。旧地址 `/runtime?view=roles` 跳到 `/roles`，`/runtime?session=owned:…` 跳到团队空间里这个智能体的对话；`/runtime?session={ID}` 就是运行与接入里选中该智能体。分工讨论的四种写入都在中间。协作回执是单栏页，右栏放飞书连接与待处理。

## 内容与状态

通用的空、加载、失败、未知规则见[设计原则](../principles.md)。

- 职责存在 ≠ 已有可运行的实例。链接里的职责逐页查找：读取中写“正在定位”，读取失败写“无法定位”，读完仍没有才说没有；完整 ID 只在“完整标识”里。加载更多只读下页，失败时保留已显示的职责。
- 职责写登记的名称。职责页与团队页用同一会话目录和显示规则，没有登记名称时也用目录能读到的称呼。名称待读取、暂不可读或未找到时写明，标识留在完整标识里。运行记录按任务名和承接的智能体命名，提出依据和回看来源写任务名并可点开。
- 报错写成中文，服务端原文收在“诊断信息”里。
- 提出试行只需管理类别；决定、回看、撤回要管理决定权，交接与绑定只需类别。
- 运行时写明是否已绑定（绑定后不可更换）、每个 skill 是否加载及原因、清单来自运行时还是按文件推断。保存后所选职责不变，下一轮生效；规则见 [Agent CLI](../../development/agent-cli.md#准备或复用受管-session)。
- 从今天页进入职责页时页首可“返回今天”。
- 承载列表只有在最近一次读取成功时才给出打开、复制后的入口和路由核对；重读失败时保留旧内容并标明。
- 关闭只在没有阻断时提供。阻断逐条写明：状态不是就绪、原生线程未绑定、在途或结果未知的运行、队列占用，以及运行或队列没读回。消息与分派的完整核对在团队空间里这个智能体的关闭面板。
- 同职责 ≠ 已接手：接手只认同一任务修订的接受记录（[可信关系](../../architecture/contracts.md#分工讨论的可信关系反查)）。新聊天或绑定职责 ≠ 试行有效（[分工试行](../../product/division-core-flow.md#分工提议怎样试行)）。
- 分工讨论分开显示未落到任务、未接受、已转交、被取代。讨论正文另被修订时并列两版，由人明确确认后再接续（[项目数据](../../architecture/project-data.md#7-负责人讨论)）。交接包原文和文档当前版都核对通过才能登记，读取失败时写“无法判断”；“来源与完整标识”里的文档当前版不是这一版讨论新读到的，就标“上次读回”。填写中讨论、文档当前版或所选对象的修订变了，或服务端答复所见已过期（先自动重读），都保留输入但拒绝提交，写明变了哪部分，由人选保留修改或重填；恢复确认要重新勾选。结果未知的写入按原操作核对为已应用后，草稿自动清除。
- 分工讨论列表和协作回执的“加载更多”只读下一页，游标没有前进时写“列表可能不完整”。协作回执后面的行随项目重读，失败时标“上次读回”，重读完成前不能对账、采纳或拒绝。“连接诊断”显示原文。
- 协作回执：结果未知的投影只按稳定键对账，不重发；只有身份已核实、只改标题的远端修改能采纳，采纳和拒绝都先确认。写入结果丢失时只留项目、对象与操作 ID，按原 ID 读回。
- 组织复盘是 `organization_review` 类型的文档；报告已保存 ≠ 建议已采纳。

| 来源写的 | 页面上写 | 原文在哪 |
| --- | --- | --- |
| skill 的 SKILL.md 说明（常是英文） | skill 名称和一句中文用途：中文说明取第一句，项目自己的英文 skill 有固定译文，其余写“说明为英文，展开查看” | 每个 skill 下的“原文与位置”（说明原文、文件位置） |
| 外部聊天的完整引用（Codex 聊天地址） | 正文只写“外部 Codex Desktop 聊天”和核实状态，可复制或请求打开 | 每个外部聊天下的“完整标识” |

## 截图

由 `npm run docs:screenshots` 用合成夹具生成，怎样重新生成见[页面截图](../architecture.md#页面截图)。

![团队页，1440](../../assets/frontend-pages/team-1440.png)

团队页的其他宽度：[1024](../../assets/frontend-pages/team-1024.png)、[390](../../assets/frontend-pages/team-390.png)。

任务受阻和成员正在做的对照：[1440](../../assets/frontend-pages/team-task-blockage-1440.png)、[390](../../assets/frontend-pages/team-task-blockage-390.png)。

![职责，1440](../../assets/frontend-pages/team-roles-1440.png)

职责的其他宽度：[1024 默认收起右栏](../../assets/frontend-pages/team-roles-1024.png)、[390](../../assets/frontend-pages/team-roles-390.png)。

![运行与接入，1440](../../assets/frontend-pages/team-runtime-1440.png)

运行与接入的其他宽度：[1024 默认收起右栏](../../assets/frontend-pages/team-runtime-1024.png)、[390](../../assets/frontend-pages/team-runtime-390.png)。

![分工讨论，1440](../../assets/frontend-pages/team-discussions-1440.png)

分工讨论的其他宽度：[1024 默认收起右栏](../../assets/frontend-pages/team-discussions-1024.png)、[390](../../assets/frontend-pages/team-discussions-390.png)。

![文档的复盘筛选，1440](../../assets/frontend-pages/team-reviews-1440.png)

复盘筛选的其他宽度：[390](../../assets/frontend-pages/team-reviews-390.png)。

![协作回执，1440](../../assets/frontend-pages/team-collaboration-1440.png)

协作回执的其他宽度：[390](../../assets/frontend-pages/team-collaboration-390.png)。

![群助手，1440](../../assets/frontend-pages/team-groups-duty-1440.png)

![群名册，1440](../../assets/frontend-pages/groups-1440.png)

![群的会话，1440](../../assets/frontend-pages/agent-group-1440.png)

## 代码与测试

| 范围 | 源码（`apps/workbench/src/`） | 测试（`apps/workbench/test/`） |
| --- | --- | --- |
| 团队页 | `features/team/TeamPage.tsx`、`features/team/TeamRail.tsx`（侧栏）、`features/team/teamModel.ts`（状态、出了状况、分组、用量与变化的规则）、`features/team/teamReads.ts`（个人交接、职责历史与复盘的读取）、`shared/readerNames.ts` | `team-page.test.ts`、`team-handoffs-ci-browser.test.ts`、`team-task-blockage-ci-browser.test.ts`、`team-space-ci-browser.test.ts`、`team-reads-ci-browser.test.ts`、`team-leader-seat-ci-browser.test.ts`、`shell.test.ts`、`same-rules.test.ts` |
| 群助手与群名册 | `features/groups/groupModel.ts`（状态词、排序、一句话）、`features/groups/groupReads.ts`（读群名册和通知）、`features/groups/groupNotice.ts`（发给群助手的通知：消息号、送到没有、怎么说）、`features/groups/TeamGroups.tsx`（团队页的两块）、`features/groups/GroupRosterPage.tsx`、`features/groups/GroupSession.tsx`（智能体页的页首块和右栏卡）、`features/groups/GroupParts.tsx` | `group-model.test.ts`、`group-notice.test.ts`、`group-takeover-ci-browser.test.ts`；数据层 `packages/adapter-postgres/test/message-groups.test.ts` |
| 外壳与组织复盘 | `features/team/TeamWorkspace.tsx`（复盘的两个视图）、`features/team/OrganizationReviewList.tsx`、`shared/routes.ts`、`app/shell/spaces.ts`（分区与图标） | `team-browser.test.ts`、`team-presentation.test.ts`、`team-space-ci-browser.test.ts`、`shell.test.ts` |
| 职责的颜色与试行状态（团队各页共用） | `shared/duties.ts`、`shared/ui/TrialBar.tsx`（试行时间条）、`features/sessions/agentLook.ts` | `duties.test.ts`、`team-now-presentation.test.ts`、`team-space-ci-browser.test.ts` |
| 职责 | `features/roles/RolesView.tsx`、`features/roles/RoleDutyPage.tsx`（职责页与右栏）、`features/roles/roleStanding.ts`（生效的一版、各智能体的版本、页首与各块的话；没读到时按各版记录推出生效的一版）、`features/roles/roleYaml.ts`（导出 YAML 与严格读回）、`features/roles/RoleRecords.tsx`（历次修订；只有标识的记录者写“未登记名称的身份”，标识在“完整标识”）、`features/roles/RolePresence.tsx`、`features/roles/RoleRuntime.tsx`、`features/roles/RoleTemplates.tsx`、`features/roles/SourceRef.tsx`、`features/roles/rolePresentation.ts`、`shared/roleClient.ts` | `role-standing.test.ts`、`role-presentation.test.ts`、`role-runtime-card.test.ts`、`team-page.test.ts`（`/roles?propose=1` 不跳团队页）、`role-template-summary-browser.test.ts`、`role-card-keep-open-browser.test.ts`、`resident-observation-browser.test.ts`、`team-roles-browser.test.ts`、`team-space-ci-browser.test.ts` |
| 运行与接入 | `features/runtime/ExecutionView.tsx`、`features/runtime/ManagedSessionDetail.tsx`、`features/runtime/ManagedSessionCreate.tsx`、`features/runtime/RunList.tsx`、`features/runtime/AgentName.tsx`、`features/runtime/executionPresentation.ts`、`features/orchestration/OrchestrationPanel.tsx`（编排）、`features/orchestration/presentation.ts` | `execution-presentation.test.ts`、`orchestration-observation.test.ts`、`task-loop-browser.test.ts`、`legacy-bits-browser.test.ts`、`runtime-session-role-browser.test.ts`、`runtime-model-selection-browser.test.ts`、`runtime-reconcile-browser.test.ts` |
| 分工讨论 | `features/discussions/DiscussionPanel.tsx`、`features/discussions/DiscussionDetail.tsx`（拟交接对象的引用不是链接时只放进“来源与完整标识”）、`features/discussions/DiscussionForms.tsx`、`features/discussions/formParts.tsx`、`shared/command/CommandForm.tsx`、`features/discussions/discussionClient.ts`、`features/discussions/discussionBaseline.ts`、`features/discussions/discussionPresentation.ts`、`features/discussions/commands.ts`、`features/discussions/AllocationRelationsPanel.tsx`、`features/discussions/AllocationBacklinks.tsx`、`features/discussions/useAllocationTraces.ts` | `team-discussions-browser.test.ts`（`EVOLOOP_DISCUSSIONS_SCREENSHOT_DIR`）、`discussion-presentation.test.ts`、`discussion-panel.test.ts`、`allocation-backlink-groups.test.ts`、`allocation-names.test.ts` |
| 协作回执 | `features/collaboration/CollaborationPanel.tsx`（待核对的写入只写对象名称，对象与原操作 ID 在“完整标识”）、`features/collaboration/collaborationPresentation.ts`、`features/collaboration/client.ts` | `team-collaboration-browser.test.ts`、`team-collaboration-paging-browser.test.ts`（都用 `EVOLOOP_COLLABORATION_SCREENSHOT_DIR`）、`collaboration-presentation.test.ts` |

## 相关

- 产品：[对象关系与能力职责](../../product/workbench.md#对象关系与能力职责)、[分工专题](../../product/review.md#分工专题从实际负担选择方法容量或职责)
- 合同：[群名册](../../architecture/contracts.md#群名册message-group)
- 合同：[RoleRegistry 与 SessionRuntime](../../architecture/contracts.md#roleregistry职责分类与修订)、[具体承接与职责分开](../../architecture/contracts.md#具体承接与职责分开)
