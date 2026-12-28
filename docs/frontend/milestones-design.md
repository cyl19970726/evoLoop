# 里程碑改读本项目的阶段：读法和状态词

位置：[全图第七层“模型、电脑、渠道”里的网页工作台](../product/core-model.md#七-模型电脑渠道) ｜ 上一页：[历史依据 · 总览顶部重做设计](overview-top-design.md) ｜ 下一页：[设计基础](foundations.md)

> 本页只留代码注释仍引用的规则（第二、三、五节的编号不改）。页面样子以[目标与里程碑](pages/journey.md)和[今天](pages/overview.md)为准；两边不一样时以那两页和[前端文档入口](README.md#历史依据)列出的现行各篇为准（[DEC-069](../decisions.md#用户已确定的方向)）。阶段和里程碑是同一个对象（DEC-054）。

## 一、数据：阶段加四个字段

短名、到期日、检查办法、补哪一级四个字段，和它们的旁表、命令、权限、回填，见[项目数据](../architecture/project-data.md#任务怎样归属阶段)和 [Agent CLI](../development/agent-cli.md) 的“阶段的里程碑字段”。回退写成前向迁移，见[本地运行](../development/local-run.md)。

## 二、读：阶段只读投影

`GET /api/projects/:projectId/stages/milestones?timeZone=…`，项目读权限；`timeZone` 是 IANA 名，不带就用[项目的时区](../development/runtime-operations.md#项目的时区)，项目没写用 UTC，不写死城市。页面传浏览器时区。

```
{ asOf, today, timeZone,
  stages: [{ id, goalId, shortName | null, dueOn | null, checkMethod | null, ladderKeys,
             state, status, statusLabel, latestReview: { id, adopted, rejected, gap, nextChoice, createdAt } | null,
             tasks: { inProgress, blocked, notStarted, closed, total, cancelled, usedForReal } }],
  tasksNoStage: { unowned, declared },
  currentStageId | null, currentNote | null }
```

- **任务个数**：按归属旁表 `task_stage` 和任务当前状态数；“卡住”和任务页的“受阻”是同一判定，个数与任务页按阶段过滤的行数同源。`closed`、`total` 含已取消的任务，`cancelled` 是其中取消的件数，所以办完几件是 `closed - cancelled`，一共几件是 `total - cancelled`。
- **`usedForReal`** 是真用过几件（DEC-073）：没取消、完成边界是 `used`，并且已关闭，或“交了”仍有效且记过好的真用。它可能包含还没关闭的，所以不一定小于办完数。没有约定真用的任务（含旧任务）办完了也不算真用过。现算，不存列。
- **没有归属**：未关闭且没有归属行的计入 `unowned`；明确“不属于阶段”的计入 `declared`，页面单独写，不混进“未归属”；已关闭的都不数。
- **最新回看**取该阶段最新一条未被更正取代的记录。
- **当前阶段**由服务端给：已接受、没有回看、到期日最早的那一个，到期日相同取创建更早的；全部没有到期日时不给（`currentNote`）。不看今天的日期：已过期没回看的仍是“当前”。未接受的不参与。
- **进主表**看短名有没有登记：登记了短名的 `proposed`、`active` 进主表，登记了短名且最近一次回看在 14 天内的 `reviewed` 也进；其余进“已回看的阶段”折叠区，名称回落为正文首行。

## 三、验证阶梯（M0 到 M4）

`GET /api/projects/:projectId/ladder` 从**该项目登记的仓库**读 `docs/roadmap.md`，读法、字段和错误码见 [Agent CLI](../development/agent-cli.md) 的“验证阶梯”。现在没有页面显示验证阶梯，接口还在；下面是要显示时的页面规则：

- 没有路线图的项目（`available:false`）不渲染阶梯，也不写“读不到”；只有读文件出错才写“阶梯读不到”。不得给别的项目显示 evoLoop 的 M0 到 M4。
- 没有阶段补某一级时写“暂无阶段补这一级”，不隐藏。
- 页面写 `source.commit` 的短哈希，让人看出读的是哪一版路线图。

## 四、版面

缺数据时页面这样写：

| 缺什么 | 页面写 |
| --- | --- |
| 没有回看 | “暂无回看”，不写 0 或“未达成”；状态按第五节推出 |
| 有未归属任务 | “N 项未归属”，链到未归属列表，绝不显示成 0；读不全时写“已读 X 项，未读全” |
| 没有到期日 | “未定”；不参与“当前”的比较，排在有到期日的阶段之后 |
| 没有检查办法 | “未登记” |
| 阶段还没有任务 | “还没有任务”，不写“进行 0 · 卡住 0” |
| 没有任何登记了短名的阶段 | 整块写“这个项目还没有阶段”，给提出阶段的入口，不画空表 |

只有一行标“当前”。“已到期待回看”旁写明按哪天算：“按 <timeZone> 的 <today> 算”。

## 五、状态词与推导

| 词 | 推导（数据） |
| --- | --- |
| 已接受还没有任务 | `state='active'`，没有回看，且挂在它名下的任务数（所有状态）为 0；**只在一项任务都没有时出现** |
| 进行中 | `state='active'`，没有回看，任务数 ≥ 1，且 `today` ≤ `dueOn`（或无到期日） |
| 已到期待回看 | `state='active'`，没有回看，`dueOn` < `today`；它仍可是“当前” |
| 达成 | `state='reviewed'`，最新回看 `adopted` 有内容、`rejected` 与 `gap` 都算空 |
| 部分达成 | 最新回看 `adopted` 有内容且 `rejected` 或 `gap` 有内容 |
| 未达成 | 最新回看 `adopted` 算空 |
| 未接受 | `state='proposed'`；不参与“当前”，不是“已接受还没有任务” |

- 回看记录读不到时的写法见[项目数据](../architecture/project-data.md#任务怎样归属阶段)。没有回看时一律不写达成类词。
- 回看命令要求采纳、拒绝、缺口三项都有文字，所以“算空”由 `isNoneMarker`（`packages/contracts/src/milestones.ts`）判断：**整段**是“无 / 没有 / 暂无 / 无缺口 / 无拒绝 / 无遗漏 / none / nil / n/a / - / —”（忽略首尾空格和结尾句号）才算空；含这些词的整句话不算空。
- 状态**不按任务完成比例推算**。到期不改数据，不会自动关闭阶段。

## 六、任务归属

归属放旁表，不动任务修订链；命令、必填项和拒绝条件见[项目数据](../architecture/project-data.md#任务怎样归属阶段)。任务页头写短名（链到该里程碑）、“未归属”或“不属于阶段”。
