# 团队：每项职责由谁承担

这些页说明每项持续职责的目标、承载它的智能体、运行时与 skill。具体实例的对话与活动在 [Sessions](sessions.md)。

## 团队空间（DEC-057）与运行与接入（Task 0f8c7a15）

| 页面 | 只做什么 |
| --- | --- |
| 团队空间（侧栏“团队”一组） | 回答谁在做、分工合不合理、改进有没有发生。分区：统筹安排、职责、复盘，各有图标；有试行过了回看日时“职责”后面写“N 个待回看”。分工讨论是复盘的一个视图。统筹安排和智能体对话页的侧栏在入口下面直接列智能体目录（系统层在上、业务层在下；分组标题只写层名）。每行一行字，状态那一句在悬停提示和读屏名称里。画稿没画的搜索和连接或建立是第一个分组标题行右端的两个小图标按钮，搜索框点开才出现在标题下面；“N 个等你处理”筛选去掉了，等你的行末尾已经写“等你” |
| 统筹安排（团队 › 统筹安排，`/arrangement`；`/sessions` 未选智能体时同页） | 唯一的 Leader 首页：现在的状态、今天的用量、系统层三个位置、业务层每个智能体一行、个人交接、没有承接者的任务，右栏是冲突与风险、快到期的里程碑、空闲与过载（右栏不在眼前时，即 1100px 以下的抽屉或被读者收起，页首有一枚“冲突与风险 N”的按钮，点它打开右栏；右栏开着时不重复写），另有动态、编排与队列（见 [Sessions](sessions.md)） |
| 个人交接（统筹安排） | 单列待成员接手、已接手待交证据及当前版本仍待派单人核对的提交或退回。任务改版后尚未结束的个人交接计入风险，要先退回或撤销。历史回复不算待核对。个人交接不计入智能体负载，也不提示重复分派。 |
| 已排队的任务（统筹安排） | 有正式分派或认领时以其为准。任务已进入智能体队伍或已采纳且修订相符的执行队列时，列在对应智能体的“排队”。暂停和等确认接手都不算运行。队列版本不明时先核对记录。截止临近时同样显示个人交接或排队状态。 |
| 复盘（团队 › 复盘，`/reviews`；`/discussions` 是它的“分工讨论”视图） | 组织复盘的文档列表；页首右侧在“组织复盘”和“分工讨论”之间切换，两个地址都高亮“复盘” |
| 运行与接入（账号菜单，`/runtime`，原“分工与运行”） | 执行服务、连接、恢复、受管智能体与运行记录。执行服务尚未配置时写明状态，恢复入口用于已配置的服务断开时。标题下一句“安排看统筹安排”，链到统筹安排。运行与接入、协作回执的侧栏都不高亮入口。侧栏保留项目切换与账号，运行与接入另列受管智能体 |

| 旧地址 | 现在 |
| --- | --- |
| `/runtime`、`/runtime?session={UUID}` | 不变，仍是运行与接入，选中该受管智能体 |
| `/runtime?session={含冒号的键}` | 跳到智能体对话 `/sessions?session=` |
| `/sessions`（无参数） | 统筹安排 |
| `/reviews` | 团队 › 复盘，打开组织复盘页（Task 34f2a392 起曾跳到文档“复盘”筛选；筛选仍保留） |
| `/repository` | 跳到设置里的仓库规范 |

| 前后对照 | 改前 | 改后 |
| --- | --- | --- |
| 运行与接入 | [1440](../../assets/frontend-pages/team-runtime-before-1440.png)、[390](../../assets/frontend-pages/team-runtime-before-390.png) | [1440](../../assets/frontend-pages/team-runtime-after-1440.png)、[390](../../assets/frontend-pages/team-runtime-after-390.png) |
| 统筹安排（改前在 `/sessions`，改后在团队下） | [1440](../../assets/frontend-pages/arrangement-before-1440.png)、[390](../../assets/frontend-pages/arrangement-before-390.png) | [1440](../../assets/frontend-pages/team-arrangement-after-1440.png)、[390](../../assets/frontend-pages/team-arrangement-after-390.png) |

## 第 6 步定下的五件事

[第 6 步](../core-layout-design.md#实现顺序)定的细节：

| 定了什么 | 怎样做 | 为什么 |
| --- | --- | --- |
| 系统层的三个位置怎样判定 | Leader 是承担 `lead` 模板职责的智能体。职责已建立且完整目录里没有承担者时，系统层和左侧目录都写“还没有智能体”；目录没读全或沿用上次读回时写“待核对”，首读失败写“读取失败”。目录里另有系统层的智能体时，照它自己职责的名称列在 Leader 后面；没有时，“复盘”画成虚线并写“未配置”，说明只写读到的事（目录里没有做复盘的智能体），不写有没有人在出简报；目录没读全时写“待核对”。“需求”始终写“在工作台外” | 合同里没有标记“复盘”职责的字段，不能按名称猜；2026-11-30 只读核对正式库，系统层只有 Leader 一项职责 |
| 一个职责一种颜色怎样发 | 业务层里已建立或在试行的职责，按建立的先后取八种职责颜色；Leader 和其他系统职责用正文色。头像里的图形由职责自己的记录读出（`shared/dutyGlyph.ts`：先看模板，再看名字里最后一个说做哪类事的词，名字没说的画职责卡片）。职责没读到时头像是灰底的人，不先给一个再改 | 新增一个职责不会让别的职责换颜色；第九个职责才会和第一个同色 |
| 业务层一行写什么 | 一行只写一件“正在做”：先是进行中的任务，没有就写它自己的状态（在回复消息、在等你回一个问题；不能开始运行的写“不可用 · 原因”，原因不只在状态标签的悬停提示里），再没有就写它承接的第一项和那项的阶段；其余写“另有 N 项”，点行尾的展开看“正在做、已分派、排队”三组；业务层标题旁的“全部展开”一次打开所有行（第 7 步补的） | 画稿一行一件；原来看板的三栏内容一条不少，只是收进了展开 |
| “正在做”和任务页的颜色 | 一个阶段两页同一种颜色（形状本来就一致）：进行中蓝、待验收青（画稿“等你验收”）、受阻和待返工红；待交付、待接手、未分派、等前置、等发布、等关闭、可开始、结果未知都是空闲灰（`--idle`） | 画稿 TeamE、WorkE 只画了进行中（蓝）、等你验收（青）和不在动的待办（空闲灰）。其余按[状态的视觉表达](../foundations.md#状态的视觉表达)：琥珀只给等你处理的，红给受阻和待返工；上面这些阶段等的是智能体、Leader 或别的任务，不是读者，所以取灰；阶段之间靠形状分。[任务页的阶段标记](tasks.md#内容与状态)使用同一组颜色 |
| 画稿没画的东西放在哪 | 业务层的表头和列宽照画稿（196 / 余下 / 150 / 80 / 84）。Leader 卡片的“与 Leader 对话”是标题行右端带名字的图标按钮，和展开按钮并排；业务层行尾的展开按钮宽屏上悬停或聚焦这一行时出现（展开后、触屏上一直在）；冲突与风险每条一行，说明在悬停提示和读屏名称里；“今天的用量”标题右边的上限是链接，点到“项目用量”看近 7 天和每日上限；“重新读取”转圈直到这一页的每项读取都回来 | 画稿在这些位置只有一行字；去掉会少功能，所以退到悬停、聚焦或链接里，触屏和键盘仍够得到 |
| “空闲”指什么 | 空闲是智能体的状态：没在运行，也没在等你。“现在的状态”卡片、状态标签和右栏“空闲与过载”的第一句数的是同一个数。能不能接新任务是另一件事，右栏单列“手上没有任务的”，任务或队列没读全时写“无法判断谁手上没有任务” | 一页上不能对“谁空闲”给出两个答案（独立审阅指出） |
| 用量读什么 | “今天的用量”是项目用量账本里今天的输入令牌，单位万；项目每日上限按输入令牌设置时，条的全长是上限，每个智能体占一段。业务层每行的条以当天用得最多的那个为满。今天没有记账记录的写“—”并画虚线，不按 0 计 | 画稿上每个智能体有自己的上限，数据里只有项目的每日上限 |

## 这一页回答什么

- 项目有哪些持续职责，哪些已建立、在试行或未建立？
- 这项职责用哪个运行时和哪些 skill，由哪些智能体承载？
- 受管智能体能不能关闭，挡住它的是什么？
- 最近有哪些分工讨论和组织复盘，结论落到了哪里？

## 布局

| 栏 | 职责（`/roles?role=`） | 运行与接入（`/runtime?session=`） | 分工讨论（`/discussions?discussion=`） |
| --- | --- | --- | --- |
| 侧栏的对象列表 | 职责目录：业务、系统、提议与已关闭；每行是职责颜色的图标块、名称和试行标签（持续职责、试行中，回看日已过的写“待回看”并用斜纹） | 受管智能体：就绪、准备中、需要核对、已关闭 | 讨论列表：当前分工 / 下一阶段 / 全部；“准备讨论”只在页头（一页一个主操作，同任务页的“新建任务”），列表头不重复 |
| 中间 | 所选职责：目标与范围、提出依据、承载与业务领域、按状态给出的下一步、修订与交接历史、相关讨论；未选时为基础职责、全部职责和提出试行 | 所选智能体：身份与权限、队列、它的运行、关闭条件、线程历史；未选时为执行服务、全部智能体、新建、运行记录（编排与队列已移到统筹安排）。**执行服务**接通不等于没有问题：服务读回里有 error 或 faults 时，“已接通”后面同时写故障条数，并在块里列出每条故障（阶段、类别、服务自己的说明）和“查看这个智能体”的链接；没有故障时只写“已接通” | 所选讨论：准备 → 交接 → 决定；`?new=1` 打开准备表单 |
| 去智能体页 | 承载里的“在团队空间打开”带返回，智能体页首写“返回职责” | “在团队空间打开”、运行的智能体链接写“返回运行与接入” | 关系里的智能体链接写“返回分工讨论”（`shared/returnLink.ts`） |
| 右栏 | 试行与回看（在试行的职责先画一条时间条：开始日到今天，过了回看日的一段是斜纹，并写“回看日已过 N 天”；不在试行的不画）、运行时与 skill | 所选智能体的事实、执行服务 | 讨论依据、关联的任务 / 职责 / 文档、来源与完整标识 |

外壳见[布局](../layout.md)。视图由外壳切换（团队的分区；运行与接入、协作回执在账号菜单），App 把所属分区传给页面，懒加载的页面不再从地址推断。旧地址 `/runtime?view=roles` 跳到 `/roles`，`/runtime?session=owned:…` 跳到团队空间里这个智能体的对话；`/runtime?session={ID}` 就是运行与接入里选中该智能体。分工讨论的四种写入都在中间。协作回执是单栏页，右栏放飞书连接与待处理。

## 内容与状态

通用的空、加载、失败、未知规则见[设计原则](../principles.md)。

- 职责存在 ≠ 已有可运行的实例。链接里的职责逐页查找：读取中写“正在定位”，读取失败写“无法定位”，读完仍没有才说没有；完整 ID 只在“完整标识”里。加载更多只读下页，失败时保留已显示的职责。
- 智能体、职责写登记的名称，没读到写“（名称待读取）”，读取失败写“（名称暂不可读）”，读完没有写“（未找到）”，不用标识的前几位；运行记录按任务名和承接的智能体命名。提出依据和回看来源里的任务写任务名并可点开。
- 各视图的报错写成中文，服务端原文收在可展开的“诊断信息”里。
- 提出试行只需管理类别；决定、回看、撤回要管理决定权，交接与绑定只需类别。
- 运行时写明是否已绑定（绑定后不可更换）、每个 skill 是否加载及原因、清单来自运行时还是按文件推断。保存后所选职责不变，下一轮生效；规则见 [Agent CLI](../../development/agent-cli.md#准备或复用受管-session)。
- 从今天页的待我决定进入职责页时，页首可“返回今天”；直接打开不显示。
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

![职责，1440](../../assets/frontend-pages/team-roles-1440.png)

职责的其他宽度：[1024 默认收起右栏](../../assets/frontend-pages/team-roles-1024.png)、[390](../../assets/frontend-pages/team-roles-390.png)。

![运行与接入，1440](../../assets/frontend-pages/team-runtime-1440.png)

运行与接入的其他宽度：[1024 默认收起右栏](../../assets/frontend-pages/team-runtime-1024.png)、[390](../../assets/frontend-pages/team-runtime-390.png)。

![分工讨论，1440](../../assets/frontend-pages/team-discussions-1440.png)

分工讨论的其他宽度：[1024 默认收起右栏](../../assets/frontend-pages/team-discussions-1024.png)、[390](../../assets/frontend-pages/team-discussions-390.png)。

![组织复盘，1440](../../assets/frontend-pages/team-reviews-1440.png)

组织复盘的其他宽度：[390](../../assets/frontend-pages/team-reviews-390.png)。

![协作回执，1440](../../assets/frontend-pages/team-collaboration-1440.png)

协作回执的其他宽度：[390](../../assets/frontend-pages/team-collaboration-390.png)。

## 代码与测试

| 范围 | 源码（`apps/workbench/src/`） | 测试（`apps/workbench/test/`） |
| --- | --- | --- |
| 外壳与组织复盘 | `features/team/TeamWorkspace.tsx`（复盘的两个视图）、`features/team/OrganizationReviewList.tsx`、`shared/routes.ts`、`app/shell/spaces.ts`（分区与图标） | `team-browser.test.ts`、`team-presentation.test.ts`、`team-space-ci-browser.test.ts`、`shell.test.ts` |
| 职责的颜色与试行状态（团队各页共用） | `shared/duties.ts`、`shared/ui/TrialBar.tsx`（试行时间条）、`features/sessions/agentLook.ts` | `duties.test.ts`、`team-now-presentation.test.ts`、`team-space-ci-browser.test.ts` |
| 职责 | `features/roles/RolesView.tsx`、`features/roles/RoleDetail.tsx`（历史里只有标识的记录者写“未登记名称的身份”，标识在“完整标识”）、`features/roles/RolePresence.tsx`、`features/roles/RoleRuntime.tsx`、`features/roles/RoleTemplates.tsx`、`features/roles/SourceRef.tsx`、`features/roles/rolePresentation.ts` | `role-presentation.test.ts`、`role-runtime-card.test.ts`、`role-template-summary-browser.test.ts`、`role-card-keep-open-browser.test.ts`、`resident-observation-browser.test.ts`、`team-roles-browser.test.ts` |
| 运行与接入 | `features/runtime/ExecutionView.tsx`、`features/runtime/ManagedSessionDetail.tsx`、`features/runtime/ManagedSessionCreate.tsx`、`features/runtime/RunList.tsx`、`features/runtime/AgentName.tsx`、`features/runtime/executionPresentation.ts`、`features/orchestration/OrchestrationPanel.tsx`（编排）、`features/orchestration/presentation.ts` | `execution-presentation.test.ts`、`orchestration-observation.test.ts`、`task-loop-browser.test.ts`、`legacy-bits-browser.test.ts`、`runtime-session-role-browser.test.ts`、`runtime-model-selection-browser.test.ts`、`runtime-reconcile-browser.test.ts` |
| 分工讨论 | `features/discussions/DiscussionPanel.tsx`、`features/discussions/DiscussionDetail.tsx`（拟交接对象的引用不是链接时只放进“来源与完整标识”）、`features/discussions/DiscussionForms.tsx`、`features/discussions/formParts.tsx`、`shared/command/CommandForm.tsx`、`features/discussions/discussionClient.ts`、`features/discussions/discussionBaseline.ts`、`features/discussions/discussionPresentation.ts`、`features/discussions/commands.ts`、`features/discussions/AllocationRelationsPanel.tsx`、`features/discussions/AllocationBacklinks.tsx`、`features/discussions/useAllocationTraces.ts` | `team-discussions-browser.test.ts`（`EVOLOOP_DISCUSSIONS_SCREENSHOT_DIR`）、`discussion-presentation.test.ts`、`discussion-panel.test.ts`、`allocation-backlink-groups.test.ts`、`allocation-names.test.ts` |
| 协作回执 | `features/collaboration/CollaborationPanel.tsx`（待核对的写入只写对象名称，对象与原操作 ID 在“完整标识”）、`features/collaboration/collaborationPresentation.ts`、`features/collaboration/client.ts` | `team-collaboration-browser.test.ts`、`team-collaboration-paging-browser.test.ts`（都用 `EVOLOOP_COLLABORATION_SCREENSHOT_DIR`）、`collaboration-presentation.test.ts` |

## 相关

- 产品：[对象关系与能力职责](../../product/workbench.md#对象关系与能力职责)、[分工专题](../../product/review.md#分工专题从实际负担选择方法容量或职责)
- 合同：[RoleRegistry 与 SessionRuntime](../../architecture/contracts.md#roleregistry职责分类与修订)、[具体承接与职责分开](../../architecture/contracts.md#具体承接与职责分开)
