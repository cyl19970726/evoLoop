# 设计基础：颜色、文字、间距与状态

位置：[全图第七层“模型、电脑、渠道”里的网页工作台](../product/core-model.md#七-模型电脑渠道) ｜ 上一页：[历史依据 · 里程碑改读本项目的阶段](milestones-design.md) ｜ 下一页：[组件清单](components.md)

本页定义工作台共用的设计 token、Logo 和状态的视觉表达。数值只在 `packages/ui/src/tokens.css` 维护一份，文档只说明用途和规则。

**目标与现状。** 视觉已定稿（[DEC-037](../decisions.md#用户已确定的方向)，具体色值由 [DEC-049](../decisions.md#用户已确定的方向) 改为浅色“宣纸”、深色“松烟”）：暖纸底、墨蓝强调、陶土品牌色（Logo、账号头像和按钮，DEC-051），浅色为默认，另有一套深色。token 在 `packages/ui/src/tokens.css`，Tailwind 主题在 `packages/ui/src/theme.css`，元素的默认样式（正文字体与行高、文字颜色、等宽数字、键盘焦点框、选中底色、减少动效）在 `packages/ui/src/base.css`，也只引用 token。旧的全局 CSS 和旧变量名已在 #229 PR10 删除，工作台只有一个样式入口 `apps/workbench/src/main.css`，不写规则，页面用 Tailwind 工具类引用 token。`apps/workbench/test/style-budget.test.ts` 固定这几条：颜色字面量只出现在 `tokens.css`（头像插画的配色在 `avatar.tsx`，见下文），工作台不写 CSS 规则，源码里不再有 `data-legacy`。迁移由[前端改版 issue #229](https://github.com/cyl19970726/evoLoop/issues/229) 跟踪。
> **2026-11-22 起，色值、圆角、阴影、按钮与选中的写法以[设计语言](principles.md#设计语言)和 `packages/ui/src/tokens.css` 为准**（Task 870a2e38-953d-467c-ad9f-4269be69bd93）：中性灰加墨绿，不用陶土做按钮，选中是中性底加粗字，没有胶囊和左侧竖条。下面凡与之冲突的色值和 DEC-051 的叙述，是被取代的历史记录。
>
> **2026-11-30 起，深色是默认，取值改为“深色仪表”**（[DEC-058](../decisions.md#用户已确定的方向)，规则见[视觉语言](visual-language-design.md)）：蓝黑底，一种蓝管链接、主按钮和进行中；圆角改为 6、10、14、16，标签 7。浅色仍按上一条。


## 颜色

颜色分两层：基础值只在 token 文件里出现；页面和组件只用下面的用途 token。

### 表面：从后往前

界面分三层：两条左栏直接放在最底层；中间内容和右栏合在一块浮起的“工作面板”里，四周留 8px，圆角 18px，带一层很淡的阴影；面板里的事实卡片、工具步骤、待办清单用柔底色块，不加边框。

| 用途 token | 用途 | 浅色 | 深色 |
| --- | --- | --- | --- |
| `surface-sunken` | 最底层，两条左栏的底色 | `#e4ded4` | `#090807` |
| `background` | 工作面板：中间内容与右栏 | `#faf8f3` | `#171513` |
| `surface-raised` | 浮在面板上的卡片、弹层、输入框、选中的列表项 | `#ffffff` | `#2f2c28` |
| `surface-muted` | 面板里的柔底色块：事实卡片、工具步骤、待办 | `#eee9e0` | `#232019` |
| `surface-field` | 输入底、筛选标签（按钮不用灰色，DEC-051） | `#e1dbd0` | `#363330` |
| `surface-selected` | 左栏和列表里悬停的行（选中的行用 `accent-soft`，DEC-051） | `#dcd4c8` | `#3c3833` |
| `surface-chosen` | 分段控件里选中的一段（`bg-chosen`），带 `highlight-chosen` | `=surface-selected` | `#252d3d` |
| `edge-track` | 分段控件轨道的边（`shadow-track`）：浅色下面板和卡片都是白色，轨道不带线就看不出来 | 1px `border-strong` 内描边 | 无（照画稿） |

配色方案 B（Task a523f45e，由需求 Session 在 Task 294a4d38 的对照报告上选定）把上面的表面层次和线条拉开：浅色“卡片 / 面板”1.03→1.06、动态图连线 / 画布 1.38→1.58、深色 1.77→2.54，文字对比度最低 4.62:1。选中的位置除了 `accent-soft` 底，再加 3px 的 `accent` 边（`selected-edge` 工具类，选中的行、卡片、导航项）；蓝色提示条是柔底加 3px 蓝边；页签条的轨道比选中页签更深，选中页签有一圈细线。按钮颜色、状态色含义、布局、字体、间距和焦点框不变，没有新增绿色。

### 文字、线条与角色

| 用途 token | 用途 | 浅色 | 深色 |
| --- | --- | --- | --- |
| `text` | 正文、标题 | `#1c1714` | `#eae7e3` |
| `text-secondary` | 辅助文字 | `#49423d` | `#c0bbb6` |
| `text-muted` | 说明、时间、占位 | `#5b554f` | `#b0aba5` |
| `border` / `border-strong` | 细线 / 强调分隔（动态图连线用 `border-strong`，1.5px） | `#d2cbc0` / `#bbb1a4` | `#3d3a35` / `#55514b` |
| `accent` / `accent-soft` / `accent-strong` | 链接、进行中 / 选中的行、标签与菜单项的底色 / 选中项上的字 | `#2a52a8` / `#e5edfc` | `#90aef3` / `#222d47` |
| `warning` / `warning-soft` | 等你处理、待验收。只给点、图标、标签底色和两三个字的状态，不给句子和小字；画板上点过头的横条、色块标签、状态字照画板 | `#775000` / `#fceed1` | `#e3b667` / `#362913` |
| `danger` / `danger-soft` | 受阻、失败、返工、危险操作 | `#a3203a` / `#fde9e9` | `#f08e92` / `#3f1e20` |
| `done` / `done-soft` | 完成、通过（淡紫，不是绿色） | `#72487c` / `#f5eaf7` | `#c99dd3` / `#332337` |
| `count-bg` / `count-fg` | “今天”上等你处理的计数点（墨色，不像报错） | `#1c1714` / `#fcfbf8` | `#eae7e3` / `#161412` |
| `brand` / `on-brand` | **主按钮底**（不用于状态、计数和链接；使用者的头像是正文色 `ink`，见[智能体头像](#智能体头像)）/ 其上的文字 | `#b1582b` / `#ffffff` | `#e18c5f` / `#15110d` |
| `brand-hover` / `brand-pressed` | 主按钮悬停 / 按下的实色（不用透明度叠加） | `#9c4a22` / `#8a3f1b` | `#ea9a70` / `#f0a984` |
| `brand-soft` / `on-brand-soft` | **次要按钮**的陶土浅底 / 其上的字 | `#f6e6dc` / `#8f431d` | `#3a2518` / `#f0a77f` |
| `brand-soft-hover` / `brand-soft-pressed` | 次要按钮悬停 / 按下的实色 | `#f0d9ca` / `#e9ccb9` | `#46301f` / `#523a27` |
| `user-bubble` | 人发的消息气泡（浅色模式浅灰底深字，深色模式深灰底浅字；12-15 起深色模式不再用浅色气泡，太刺眼） | `#ececea` | `#232a37` |

- **按钮不用灰色（DEC-051）**：主按钮用陶土实底（`brand` 底、`on-brand` 字），每屏最多一个；次要按钮用陶土浅底（`brand-soft` 底、`on-brand-soft` 字）；悬停与按下换成上表的实色，不用 `opacity` 叠加（浅色主按钮叠 90% 不透明度后白字只有约 4.1:1），默认、悬停、按下三态都 ≥ 4.5:1，禁用态照旧半透明。透明按钮、危险按钮、链接和焦点框不变。灰色（`surface-field`）只留给页面底、各层面板和输入框。
- **侧栏的选中（DEC-058；2026-12-08 起按画布“外壳”板）**：侧栏（宽屏的栏和手机的抽屉）里通向当前页的行（`aria-current`）是深一档的底 `selected-on-shell`、字加粗，没有描边，也没有反白的实心块；这条写在 `packages/ui/src/theme.css` 里，按侧栏限定，各页的行不用改。手机标签栏所在的标签不铺底，顶端一条 28×3px 发光的 `running` 蓝条，字变亮、加粗。中间页面里的列表仍用下面的中性底。
- **选中的行、标签和菜单项（DEC-051）**：墨蓝浅底 `accent-soft`、字 `accent-strong`（`bg-accent text-accent-strong`）；悬停的行仍是 `surface-selected`，选中的行悬停时保持 `accent-soft`。墨蓝仍不用来做按钮底色，陶土仍不用于状态、计数和链接。
- **不使用绿色**，包括青绿、薄荷绿和绿色状态（DEC-029）。这一条管状态色；职责颜色里的青和绿是 DEC-058 修订的例外，见下面“职责颜色”一条。“完成、通过”用淡紫 `done` 加勾和文字（DEC-049），“在线”用图标和文字；不引入色相约 90°–160° 的状态色。
- 颜色之外总有文字或图标；不靠色点表达唯一含义。
- 以上组合都满足 4.5:1 对比度（小字）；`packages/ui/test/palette.test.ts` 在 CI 里读 `tokens.css` 逐项算两种模式下所有文字与底色的组合，并核对每个 token 与 DEC-049 色值表一致，改任何一个值都会让它失败。
- **职责颜色（DEC-058）**：`role-blue`、`role-sky`、`role-violet`、`role-rose`、`role-amber`、`role-orange`、`role-teal`、`role-green` 八个，一个职责一种；Leader 用 `role-ink`，就是正文色。它们用在头像底色、图标块、标签，以及按职责分的堆叠条上。深色一组是确认过的设计图的取值；浅色一组保持同一色相并调深，白字压在上面、它自己作标签文字都不低于 4.5:1。职责颜色里有青和绿，这是 DEC-058 的取值表定的：它们只表示“是谁”，不表示状态，上一条“不使用绿色”管的仍是状态色。`on-role` 是压在职责颜色上的字和图标，`idle` 是空闲与已完成的圆点、条和勾（图形色，不作文字色；空闲的标签文字用 `text-muted`），`figure-rest` 是图形里没亮但仍有意思的部分（今天以外的柱条、没亮的小方格、无读数的虚线），在外壳、面板和卡片上都不低于 3:1（亮的和没亮的之间因此只剩 1.5 到 3:1，亮的部分另靠光晕和位置区分），`avatar-ink` 是 Leader 头像的底（深色一组就是正文色；浅色一组换成一个在浅色外壳上看得见的中灰蓝，否则方形读不出来），`tone-lean` 是标签文字偏向的那一端（深色偏白，浅色偏黑）。图形组件怎样用这些颜色见[组件清单 · 图形组件](components.md#图形组件)；标签、图标块和各种填充的对比度同样由 `palette.test.ts` 逐项核对。
- **状态标签、计数与按钮**：组件样例页（`/ui`，假数据）把状态标签、计数、列表里的状态和按钮各画一节，截图见[组件样例页](../assets/frontend-pages/ui-samples-1440.png)（深色，随页面截图一起重拍）。运行中、等待、受阻、完成、待办（空心）、未知（虚线）在一行里彼此分得开；主按钮是强调色实底，每屏最多一个，次要按钮是 `brand-soft` 浅底加 1px 强线；可选中的行是中性的选中底加 600 字重，分段控件选中的一段是 `surface-chosen`。DEC-049、DEC-051 当时拍的陶土配色样图已删（它们画的是被 DEC-058 取代的取值）；浅色等重画后再拍（盘点 F3）。

- 深色通过 `<html data-theme="dark">` 切换；入口和规则见下一节“主题与外观”。

## 主题与外观

**入口。** 设置菜单（宽屏在侧栏底部的滑杆按钮，窄屏在底部标签栏“我的”）里的“外观”：跟随系统、浅色、深色三段的分段控件，选中段浅一档，默认“深色”（DEC-058）。每个页面都能到。控件是 `DropdownMenuSegmented` 里的三个 `menuitemradio`（读作一组单选项，方向键移动，回车或空格选中，选后菜单关上），代码在 `apps/workbench/src/app/shell/AppShell.tsx`，规则在 `apps/workbench/src/shared/theme.ts`。

**规则。**
- **偏好只属于这个浏览器**：存在 `localStorage` 的 `evoloop.theme`（`light` / `dark` / `system`；没有这个键就是没选过，按默认的深色）。不进项目数据，不进服务端。读不到或写不进存储时按“深色”，页面照常可用，选择只在当前页面内生效。
- **首次绘制前就生效**：`apps/workbench/public/theme-init.js` 在 `<head>` 里同步读取偏好并设置 `<html data-theme>` 与 `color-scheme`，所以不会先闪一下浅色。它是单独的文件而不是内联脚本，因为页面的内容安全策略只允许同源脚本。它和 `theme.ts` 的规则一致，改一处要改另一处。
- **跟随系统时不用刷新**：监听 `prefers-color-scheme` 的变化；其他标签页改了偏好也会同步。
- **样例页自管**：`/ui` 和 `/ui/flow` 的临时开关只在样例页打开期间管 `data-theme`（页面上带 `data-theme-sample` 标记，正式偏好的应用暂停），离开后恢复正式偏好；样例页的开关不写偏好。
- 色值见[设计语言](principles.md#设计语言)。

测试：`apps/workbench/test/theme-switch-browser.test.ts`（真实浏览器，宽屏与窄屏）覆盖入口、三个选项、默认深色、跟随系统不刷新、刷新后保持、首绘不闪、存储不可读、样例页不改偏好。
## 文字

| token | 大小 | 用途 |
| --- | --- | --- |
| `font-tab` | 11px | 手机标签栏里空间的名字（`text-tab`） |
| `font-caption` | 12px | 只放数据：时间、计数、单位、徽标、短标签；不放说明句（见[不写小号说明句](principles.md#不写小号说明句)） |
| `font-label` | 13px | 区块小标题、工具摘要、筛选标签 |
| `font-small` | 14px | 界面文字、列表、右栏事实；也是页面继承的字号（`base.css` 的 `body`），没写字号的文字都是 14px |
| `font-figure` | 15px | 图例里、进度条旁的数字 |
| `font-date` | 18px | 窄栏里的日期：右栏“快到期的里程碑”、手机上里程碑每行的日期（`text-date`） |
| `font-body` | 16px | 正文阅读（行高 `leading-reading` 1.65）：Markdown 正文、文档、智能体的回复和输入框自己写 `text-body` |
| `font-heading` | 20px | 页头标题、区块标题 |
| `font-figure-large` | 26px | 卡片上的大读数，如统筹安排“今天的用量”（`text-figure-large`） |
| `font-title` | 28px | 对象标题（任务、文档、交付），每页一个 |
| `font-display` | 30px | “今天”页的标题和日期（画稿 TodayE），宽屏上只此一处 |

- 界面基准字号是 14px（画稿的基准：侧栏行 14px，说明 12px，区块标题 15px，对话与阅读 16px）。它设在 `body` 上，不改 `html` 的根字号，所以按 rem 写的间距和尺寸不变。
- 字体（`font-sans`）：系统字体，拉丁字母、数字和标点用 SF（Windows 上是 Segoe UI），中文用苹方（Windows 上是微软雅黑）：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`。使用者 2026-12-15 看过并排对比后选定：画稿的 Barlow 数字和字母比苹方细、窄，中文里的引号和间隔号也挤。系统字体不用下载，打开就是最终样子。代码、命令、技能名用等宽字体。
- 字重三档：常规 400、中等 500（列表标题、按钮）、强调 600（页面与区块标题）。
- 行高三档：正文阅读 1.65（12-15 从 1.8 收紧：智能体页的对话太松），界面 1.55，标题 1.3。正文行宽不超过 `reading-width`（680px）。
- 页面只用 token 类：字号 `text-caption` 到 `text-title`；行高 `leading-(--leading-reading)`、`leading-(--leading-body)`、`leading-(--leading-tight)`。不写 `text-[11px]`、`leading-[1.6]` 这类方括号值，也不用任意属性（`[font-size:…]`）、字号上的行高修饰（`text-small/6`）、内联样式，或 Tailwind 自带、token 之外的档（`text-sm`、`leading-relaxed`、`leading-5`、`leading-tight` 等）。`packages/ui` 的样式表（`tokens.css` 之外）同样只写 `var(--…)`。
- 数字用等宽数字（`tabular-nums`）。中文与数字、英文之间留一个空格。
- 图形里的日期和计数（圆环中间的读数、图例的数字、时间线上的日期）用 `font-numeric`（类名 `font-numeric`）：设计图上的窄体数字字体 Barlow Semi Condensed，500 和 600 两个字重，只含数字和拉丁字母，同一行里的中文仍落到系统字体。别处的文字不用这个字体。
- 两个字体的文件都在 `packages/ui/src/fonts/`（使用者 2026-11-30 同意把窄体数字放进仓库，2026-12-01 同意下载 Barlow），由工作台自己的地址提供，不从外部字体服务加载；来源、许可和校验值登记在 `apps/workbench/THIRD_PARTY.md`，`packages/ui/test/graphics.test.ts` 核对文件和登记一致。页面不让浏览器合成粗体和斜体（`font-synthesis: none`）：Barlow 另有 400 和 600 两个斜体文件，用在凡经 `MarkdownBody` 渲染 Markdown 的地方（文档、任务正文与历史、对话时间线、协调记录、简报、知识阅读等）里英文的强调（`*强调*` 和 `***强调***`），用到哪个字重才取哪个；中文没有斜体，强调的中文不倾斜。

## 间距、尺寸与圆角

- 间距只用 4、8、12、16、24、36（`space-1` 到 `space-9`）。工作面板外留 8，内容区左右留 36。
- 侧栏 248px（`--sidebar-width`），收起成图标后 64px（`--sidebar-width-collapsed`）；侧栏入口行高 36px；按钮高 38px（画稿页头的 `.btn` / `.primary`：14px、字重 600、左右 14px，主按钮 16px），紧凑控件 30px；图标按钮 36px、图标 20px（紧凑 32px、图标 16px）；可点范围就是画出来的方块（都高于 WCAG 2.5.8 的 24px），不向外扩，免得盖住紧挨着的按钮。
- 工作面板紧贴侧栏，没有圆角和错位，靠侧栏右边一条 1px 线分开。
- 圆角四档：行内代码 6px，控件与行 10px，卡片与弹层 14px，较大的容器 16px，对应 `rounded-sm`、`rounded-md`、`rounded-lg`、`rounded-xl`；标签 7px（`--radius-pill`，图形组件的 Chip 用它；页面里原有的标签仍是 10px，各页改用 Chip 时一起换）；小方格和图例色块 2px（`--radius-unit`），柱条顶部 3px（`--radius-bar`）；工作面板里列表行（今天的待办行、里程碑行）的悬停和选中底 12px（`--radius-row`，`rounded-row`）；分段控件的轨道同样 12px（`--radius-segmented` 取 `--radius-row`，`rounded-seg`）、选中的一段 9px（`--radius-segment-chosen`，`rounded-seg-item`）；图标块按尺寸取：36px 是 11px（`--radius-tile-large`，`rounded-tile-lg`），32px 是 10px（`rounded-md`），28px 是 9px（`--radius-tile-small`，`rounded-tile-sm`），由 `IconTile` 自己选；`rounded-full` 只用于头像、状态点、发送按钮，以及进度条、堆叠条和步骤圆点这些本来就是圆头的图形。不写 `rounded-[9px]` 这类方括号值，也不用 `rounded`、`rounded-2xl` 等 token 之外的档。字号、行高和圆角的字面量由 `style-budget.test.ts` 检查，确实需要的写进它的例外表并写明理由（#229 F6 之后为空）。

## 阴影与层级

**顶边高光**（只在深色）：卡片和项目切换块顶边一条 1px 的淡光，`highlight-card`（4%，`shadow-card`）；分段控件选中的一段 `highlight-chosen`（6%，`shadow-chosen`）。次要按钮（画稿的 `.btn`，如今天页的“重新读取”）是 1px 强线加 5% 顶边淡光（`highlight-button`，合在 `elevation-button` / `shadow-button` 里，由 `Button` 自己带，页面不写阴影）。设置菜单是弹层的线和投影加顶边淡光（`elevation-menu`，`shadow-menu`）。浅色下两种淡光为空。共用的卡片写法是 `@evoloop/ui` 的 `cardSurface`（14px、卡片色、1px 线、`shadow-card`）。

只有三种东西有阴影：工作面板（`shadow-panel`）、浮在面板上的卡片和选中项（`shadow-control`）、弹出菜单与提示（`shadow-popover`）；弹窗和抽屉用 `shadow-overlay` 并加遮罩 `scrim`。面板内部的区域不加阴影，用柔底色块或细线分隔。按钮等控件的焦点用 `focus-ring`：画在元素内侧——外圈 2px 不透明强调色，里面再留 2px 表面色，在任何表面上都看得清（WCAG 2.4.7），也不会被所在的滚动容器裁掉。自身带阴影的控件（选中的页签）和包着输入框的外框（智能体搜索、消息输入框）用同色 2px 向内描边；不自己画焦点的元素（浏览器自动可聚焦的滚动区、`summary`）由基础样式画同色 2px 向内描边，正文里的文字链接描边在文字外侧。工作台的 `focus-ring-ci-browser` 回归按键盘走过关键页，检查每一处都有焦点环且没被裁掉。

## Logo

蓝色圆角方块里一道白色的环，环里两只眼睛看向右上（使用者 2026-12-29 定，[DEC-087](../decisions.md#用户已确定的方向)）。画法：64 格，满幅圆角方块（圆角 15），底色从上面的浅蓝 `--logo-top` 过渡到下面的深蓝 `--logo`；环是白色（`--on-logo`），中间收一点腰；眼睛是墨蓝（`--logo-eye`），各有一点高光。深色和浅色主题里是同一个样子。24px 及以下把环放大到 1.14 倍，眼睛更大、没有高光。页面里用 `Logo` 组件（侧栏顶上 28px）；文件在 `packages/ui/src/`，形状与组件相同，颜色与 token 相同：

| 文件 | 用途 |
| --- | --- |
| `logo.svg` | 主标；Mac 客户端的应用图标也由它画出来（`apps/desktop/scripts/package.mjs`） |
| `logo-dark.svg` | 深色界面用的，和 `logo.svg` 一样 |
| `logo-small.svg` | 24px 及以下；浏览器标签页图标 `apps/workbench/public/favicon.svg` 是它的副本 |

对外页面与社交头像也用这一个。不换底色，不加描边和阴影，不旋转，不单独拿环出来当标志，不放在绿色或高饱和底色上。

## 智能体头像

头像以方向 E 画稿为准（使用者 2026-12-02），原来的卡通头像已删除。组件在 `packages/ui/src/components/avatar.tsx`，用法见[组件清单](components.md#图形组件)。

- **智能体**：职责色的实底（`--role-*`，一个职责一种），中间一个线条图形，颜色 `on-role`（深色里是 `#0b0e14`），占头像的 58%，线宽 2.2。颜色说是哪个职责，图形说这个职责做哪类事。
- **图形从哪来**：由职责自己的记录读出，规则在 `apps/workbench/src/shared/dutyGlyph.ts`：先看职责的模板（功能开发是尖括号，架构是文档，开发流程是循环箭头，Lead 是旗子……），再看职责名里的词（审阅、验收、走查是放大镜加勾，CI/CD、流程、规范是循环箭头，文档、架构是文档，模拟用户是人，开发、实现是尖括号；画稿没画的几类取它自己图标集里的图形：设计是调色板，产品是罗盘，需求是对话框）。职责名里有几个这样的词时，取最后一个：它说的是做的事，前面的词说的是在什么上做（“产品开发”“需求实现”是开发，“代码审阅”是审阅，“开发流程与规范”是流程）；“设计”只在没有别的词时才算。英文词按整词认。Leader 的旗子只来自模板，职责名里写“统筹”不算。职责名没说做哪类事的，画职责卡片（内层栏“职责”的那个图形），不画成人，免得和“模拟用户”分不清。职责没读到时头像是灰底（`--idle`）的人，不编颜色。
- **形状分层**：系统层是圆角方形（28px 及以上圆角 9px），业务层是圆形。Leader 是正文色（`--avatar-ink`）的方块加旗子。
- **状态**：右下角 9px 的圆点（18px 头像上 7px，44px 以上 11px），三种状态都是圆点，只靠颜色分：深色下就是状态色，运行中 `running`、等你 `warning`、空闲 `idle`；浅色下取各自深一档的 `presence-running`、`presence-waiting`、`presence-idle`（浅色的职责色和状态色差不多深，运行中的点落在蓝色头像上原来是同一个颜色，空闲的点和 Leader 的灰底只有 1.27:1；现在和最常同色的头像至少 1.6:1，`palette.test.ts` 核对）；外面一圈所在表面的底色。有名字时读屏读“名字，状态”。只在内层栏、统筹安排的卡片和表格上画；标题、右栏、对话、时间线不画。
- **没人的位置**：虚线圆（1.5px；深色用画稿的线色 `border-strong`，浅色下这条线太淡，改用 `figure-rest`），里面是该位置的弱化图形：复盘是不带表针的逆时针箭头，需求是对话框。
- **尺寸**：待办行 18，时间线 24，侧栏、表格、对话 28，系统层卡片和任务右栏 36，智能体页标题 40，右栏资料卡 56。不到 22px 时去掉图形里的细节（文档不画字行，放大镜不画勾）。
- **人**：正文色（`ink`）的圆，深色一个字；使用者自己写“你”，别人写名字的第一个字。

智能体自选的标识（颜色加图标，显示在名字旁）用 `AgentMark`，配色同样写在 `avatar.tsx`；原来的青绿和橄榄绿换成了青蓝和赭黄（PR6d）。

## 断点

| 宽度 | 行为 |
| --- | --- |
| ≥ 1440px | 侧栏、中间、右栏全部展开 |
| 1100–1439px | 侧栏默认展开；右栏默认收起，可展开 |
| 760–1099px | 侧栏是 64px 的图标形式，可以展开；右栏以抽屉打开 |
| < 760px | 三个空间是底部标签栏，侧栏变成抽屉；右栏变成从底部升起的速览 |

只用这几个断点，页面里不另写断点。具体布局见[布局](layout.md)。

## 动效

| token | 时长 | 用途 |
| --- | --- | --- |
| `duration-fast` | 150ms | 悬停、按下、小元素出现 |
| `duration-base` | 200ms | 展开收起、面板进出 |
| `duration-slow` | 250ms | 抽屉、弹窗 |
| `duration-grow-short` | 300ms | 柱条第一次长出，以及换到新读数 |
| `duration-grow` | 400ms | 进度条、堆叠条第一次长出，以及换到新读数 |
| `duration-grow-long` | 500ms | 圆环的弧第一次长出，以及换到新读数 |
| `duration-pulse` | 2000ms | 运行中的圆点呼吸一次 |
| `duration-spin` | 1100ms | 正在进行的一步的标记转一圈 |

缓动统一用减速曲线（ease-out）；转动的标记是匀速。尊重 `prefers-reduced-motion`：上面几种时长归零，图形组件的生长、过渡、呼吸和转动全部关掉（`packages/ui/src/graphics.css`）。使用原则见[设计原则](principles.md#动效)。

## 状态的视觉表达

| 状态 | 颜色 | 图标 | 文字示例 |
| --- | --- | --- | --- |
| 进行中、运行中 | `accent` | 旋转的加载图标 | 正在运行测试 · 1 分 04 秒 |
| 完成、通过 | `done` 字，`done-soft` 底（淡紫） | 勾 | 已验收 |
| 等你处理、待验收、等你回答 | `warning`（点、图标、标签底和这几个字，不给句子） | 时钟 | 待验收 |
| 受阻、失败、待返工 | `danger` | 警示三角 | 待返工 |
| 待办、空闲 | `text-secondary`，空心：中性色细边、无底色 | 无 | 待办 |
| 未知、过期、未核对 | `text-muted`，虚线边、无底色 | 问号 | 状态未核对 |
| 历史、已取消 | `text-muted` | 无 | 历史承接 |
| 机器在线 / 离线 | `accent` / `text-muted` | 圆点 | 在线 / 离线 |

状态标签是胶囊形：浅底色加同色系文字（例如 `danger-soft` 底、`danger` 字）。由一个组件统一渲染（见[组件清单](components.md)），业务状态到这张表的映射放在工作台的共享层，各页不各写一套。
