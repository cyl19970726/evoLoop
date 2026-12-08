# 目标与里程碑：去哪、走到哪、离到期还差什么

从[今天](overview.md)的目标或里程碑进入。先读目标、到期和缺口，再看每个里程碑的任务、检查方法和回看。

## 这一页回答什么

- 这个目标何时到期，多少里程碑已达成、等回看或仍在做？
- 哪些里程碑还差工作或回看，分别差什么？
- 属于它的任务有哪些，各自卡在哪里、下一步由谁接？
- 里程碑回看采用了什么、推翻了什么，下一选择是什么；有新证据时怎样纠正？

## 布局

| 位置 | 放什么 |
| --- | --- |
| 入口（第 4 步） | 不占导航位：从总览里程碑表的一行进入，打开时导航高亮“总览”；旧地址 `/p/{项目}/journey` 照常打开 |
| 用语 | 界面叫“里程碑”，文档与代码叫阶段（Stage），是同一个对象（DEC-054）；命令名（`stage.propose` 等）和接口字段不变；任务与里程碑的归属照旧，只是不画成层级；任务的“对账阶段”“阶段时间”是另一回事 |
| 左栏（对象列表） | 目标，下面缩进列出它的里程碑，每个里程碑两行：第一行只有名称（名称过长才截断；旧里程碑取正文第一行，去掉“名称：”），第二行是到期日、所属任务数和状态，到期日始终完整显示；所属目标没读到的里程碑单列 |
| 中间（最宽 1120px，居中） | 按画布 Journey.dc.html：页头 → 目标卡片（路径、计数、还差什么）→ 打开的里程碑 → 其余里程碑 → 其他目标的虚线卡片（建立目标收在里面） |
| 右栏（可收起） | 读取范围（目标、里程碑、任务各读了多少、读于何时）、所选里程碑的状态与任务进展计数、目标的使用者与承接、不属于里程碑的任务数、完整标识 |

页头右侧的“重新读取”“新建任务”是次要按钮；“新建任务”打开 `?action=propose`，中间换成[新建任务](tasks.md#新建任务)，所属里程碑默认是正在看的推进中里程碑。窄于 1100px 时右栏用“里程碑信息”打开。

## 内容与状态

共同规则见[设计原则](../principles.md)。本页要分清的事实：

- **目标卡片**用正文第一句和开头登记的日期；全文、约束、修订、提出里程碑和改动记录收在“展开目标全文”里。下面是里程碑路径（Waypoints）：按到期日等距排开，节点下写名字和“到期日 · 状态”；任务全关的实心；已达成灰、等回看琥珀、在做蓝，下附各状态个数。日期或进度没有读回时照实显示。
- **离到期还差什么**分成并排的卡片：“还差你的 N 个回看结论”列出等回看的里程碑，链接到今天页的“要你决定”，没有不出；“还差 N 个里程碑在做”每个一句还差什么；“挡着的事”只在模型服务暂停时出，与外壳顶部提示同一读取、同一句话。
- **里程碑**按在做、等回看、其他状态、达成排列。打开的一个（`?stage=`，进来时滚到视野里；没有时是服务指定的当前里程碑）是卡片：到期日、状态、进度条、“算做成”一句（全文可展开）和任务；回看、接受、改动记录收在卡片底部一个折叠里。其余每行：名称、到期日、状态、进度条和已关闭／全部、还差什么。
- **还差什么**用未关闭任务数及状态；任务全关且未回看时写等回看结论；过期的前面写过期几天；缺记录时写未登记。
- **所属任务**：按任务的里程碑归属。没关的在前，每项一行：一枚标签（被打回、在做、等验收、没人接等，同今天页的分组），任务名（点到任务页），以及“现在卡在谁手里”一句，与今天页、任务页一字不差。已关闭和已取消的收进“已关闭的 N 项”，展开后保留中文下一步和完整标识。
- **里程碑的下一步**按里程碑状态和所属任务的进展推出：待接受先接受；有结果未知的先核对；有待验收的先核对交付与使用；全部结束后记录回看。
- **读取中与失败**：首次读取用占位；任务读不回时写“里程碑下的任务暂不可读取，这不表示里程碑没有任务”，下一步写“暂不能判断”。重新读取时旧内容保留并标“正在核对”；失败时标“上次读回，当前待核对”，回看的最新一条写“上次读回的判断”。任务只读了一部分时，不说“没有所属任务”或“都已结束”。里程碑读不回时目标照常显示，但不写里程碑数和“还没有里程碑”，不属于里程碑的任务也写“无法判断”。
- **写入**：建立和修订目标、提出里程碑要 `task` 类别；提出里程碑的表单带短名、怎样算到了（必填）和到期日；接受里程碑、记录回看、追加纠正要 Task 决定权。目标与里程碑正在核对或没读回时提交暂停。
- **从今天返回**：从今天页的里程碑提案打开时，页首写“返回今天”，点击回到今天页；直接打开或参数不属于当前身份时不显示。
- **草稿与版本**：草稿连同写下它时看到的版本留在页面里，切换目标或里程碑、离开再回来、重新读取都不丢。版本已变（切回时发现，或保存时服务端答复版本冲突）就先重新读取，再请人选“保留我的修改”或“按最新内容重填”，选之前不能提交（[提交表单](../components.md#提交表单)）。
- **纠正回看**：只针对读回的最新一条，草稿按所纠正的那条分开保存；那条被新的纠正替代后，旧草稿不会填进新表单，只提示可以带入。旧判断保留在回看记录里，标“已被后续回看替代”。

## 截图

由 `npm run docs:screenshots` 用合成夹具生成，怎样重新生成见[页面截图](../architecture.md#页面截图)。

![目标与里程碑，1440：右栏内嵌](../../assets/frontend-pages/journey-1440.png)

![目标与里程碑，1024：默认收起右栏](../../assets/frontend-pages/journey-1024.png)

![目标与里程碑，390](../../assets/frontend-pages/journey-390.png)

## 代码与测试

源码在 `apps/workbench/src/features/workflow/`，测试在 `apps/workbench/test/`。

| 部分 | 主要源码 | 相关测试 |
| --- | --- | --- |
| 页面、左栏、右栏 | `features/workflow/JourneyPage.tsx`（读入页首的返回入口）；任务的下一步与下一责任在 `apps/workbench/src/shared/workPresentation.ts`，名称在 `apps/workbench/src/shared/ui/RecordName.tsx` | `journey-browser.test.ts`、`decision-return-browser.test.ts` |
| 里程碑状态、下一步、任务归属、回看先后 | `features/workflow/journeyPresentation.ts` | `journey-presentation.test.ts` |
| 目标卡片、里程碑路径、还差什么的卡片 | `features/workflow/JourneyGoal.tsx`、`JourneyGoalGaps.tsx`、`journeyPresentation.ts`；路径图是 `packages/ui/src/components/progress.tsx` 的 Waypoints | `journey-presentation.test.ts`、`packages/ui/test/graphics.test.ts`、`stages-ci-browser.test.ts` |
| 打开的里程碑、其余里程碑、未归属区 | `features/workflow/JourneyMilestones.tsx`、`journeyParts.tsx`；行的数据 `features/stages/journeyMilestones.ts` | `stages-presentation.test.ts`、`stages-ci-browser.test.ts`、`stage-closeout-ci-browser.test.ts` |
| 读取 | `features/workflow/journeyRead.ts` | `journey-browser.test.ts` |
| 目标与里程碑的写入、草稿与版本 | `features/workflow/JourneyForms.tsx`、`shared/command/CommandForm.tsx`、`shared/command/useCommand.ts` | `journey-drafts.test.ts`、`journey-browser.test.ts` |
| 新建任务 | `features/workflow/CreateTaskPage.tsx`、`features/workflow/taskCreate.ts` | `task-create.test.ts`、`journey-browser.test.ts` |

## 相关

- 产品：[从一个目标走到第一次有效交付](../../product/definition.md#从一个目标走到第一次有效交付)、[提议怎样变成任务](../../product/daily-loop.md#一条提议怎样变成可做的任务)
- 合同：[阶段回看](../../architecture/contracts.md#6-stagereview从交付到下一阶段)
- 前端：[布局](../layout.md)、[今天](overview.md)、[任务](tasks.md)
