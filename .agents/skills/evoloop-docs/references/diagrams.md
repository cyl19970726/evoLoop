# 用图表达核心内容

使用者 2026-12-09 的要求：核心的东西用图表示，不用文字；Archify 是画图的主力工具。

## 什么必须有图

一页里读者必须先看懂、后面的内容才读得下去的那件事，就是这一页的核心。它属于下面几种时，用图：

| 核心内容是 | 图的类型（Archify type） |
| --- | --- |
| 几个部分怎么组成整体，谁依赖谁 | `architecture` |
| 一件事经过哪些角色、哪些步骤 | `workflow` |
| 两三方之间一来一回的消息 | `sequence` |
| 一个对象有哪些状态，怎么变 | `lifecycle` |
| 数据从哪来、到哪去 | `dataflow` |
| 有哪些对象，彼此什么关系 | `erd` |
| 层级和归属 | `tree` |
| 先后阶段 | `timeline` |

图放在提出问题的那段正文后面，图下面的文字只补图里放不下的条件和例外，不把图再讲一遍。一张图只回答一个问题；节点多到要缩小字才放得下时，拆成两张。

不需要图的：一句话能说清的规则、逐项对照的清单（用表格）、只有两三步的顺序。

## 怎么画

1. **先写清这张图回答读者的哪个问题**，以及读者看完应该能说出什么。写不出来就先不画。
2. **先找现成的图。** `docs/assets/` 里已有产品四张循环图、八条场景总图、首次旅程、两类入口接力、任务流、任务对象、验收、决定往返、我的一天、角色分工、系统结构和文档地图。能回答的直接引用；事实变了就改图源，不另画一张。
3. **写图源。** 文件放 `docs/assets/<名字>.<type>.json`。写法按 Archify 自带的 `SKILL.md` 和 `references/authoring-defaults.md`，样式照产品定义里的四张循环图。
4. **生成并检查。** 在仓库根目录运行，`<archify>` 是本机 Archify 3.2.0 的 `archify/bin/archify.mjs`：

   ```sh
   node <archify> finalize <type> docs/assets/<名字>.<type>.json docs/assets/<名字>.html --quality showcase --json --out-dir .archify/<名字>
   node <archify> visual-check docs/assets/<名字>.html --summary --out-dir .archify/vc-<名字>
   ```

   `finalize` 在 `docs/assets/` 里留下的 `*.delivery.json` 回执移到 `.archify/`，这个目录不入库。
5. **做预览图。** 从 `visual-check` 的浅色截图里裁出图的部分，存成 `docs/assets/<名字>.png`。
6. **放进正文**，三样都要有：预览图、交互图链接、图源链接。

   ```md
   [![一句话说明图里有什么](../assets/<名字>.png)](../assets/<名字>.html)

   [打开交互图](../assets/<名字>.html) · [Archify 图源](../assets/<名字>.<type>.json)
   ```

7. **在浏览器里打开生成的页面看一遍**：字能不能读，箭头有没有压住文字，预览图和交互图是不是同一版。

## 改图

事实变了，图和正文在同一次改动里一起改：先改图源，重新生成 HTML 和预览图，再改正文。只改图的说明文字不算改图。

## 旧图

- 页面里的 Mermaid 图可以继续留着。改到那一页的核心内容时，把它换成 Archify 图；不为了换工具去专门重画。
- 架构总览的五张 SVG 由 `npm run architecture:build` 从模块模型生成，改法见[文档维护](../../../../docs/development/documentation.md#架构图与正文的位置)，不手改。
