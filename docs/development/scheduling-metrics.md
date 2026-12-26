# 调度质量指标

位置：开发 evoLoop 用的手册，不在[全图](../product/core-model.md)的某一层 ｜ 上一页：[Agent skill 与 CLI](agent-cli.md) ｜ 下一页：[开发与测试用哪个数据库](database-isolation.md)

调度架构以调度质量作为验收主线。`scripts/scheduling-metrics.mjs` 是 M0 的只读测量工具：它按固定的 Asia/Tashkent 日窗口读取正式 PostgreSQL 与 Leader 的 Codex rollout，输出上线前后可对照的基线；它不写数据库、不调用业务写命令、不改任何 Task。

## 运行

连接串只从显式环境变量或参数读取，不读取仓库内的开发/测试库配置：

```bash
EVOLOOP_METRICS_DATABASE_URL='postgres://READONLY_USER@HOST:PORT/evoloop' \
  node scripts/scheduling-metrics.mjs \
  --project PROJECT_UUID \
  --days 3 \
  --end 2026-11-10 \
  --format json \
  --out /private/scheduling-baseline.json \
  --markdown-out /private/scheduling-baseline.md
```

默认取截至“昨天”（含）的 3 个完整日窗口；`--end` 指定最后一个完整日，`--start` 与 `--end` 可指定任意连续区间。窗口固定为当地 00:00 至次日 00:00（UTC+05:00），不随服务器时区变化。

常用选项：

| 选项 | 作用 |
| --- | --- |
| `--format text\|json\|markdown` | 终端输出格式；JSON 供复算，Markdown 可直接贴入报告 |
| `--out FILE` | 另写完整 JSON |
| `--markdown-out FILE` | 另写 Markdown |
| `--rollout FILE` | 指定 Leader 的 Codex rollout；可重复 |
| `--rollout-dir DIR` | rollout 搜索根；默认 `$CODEX_HOME/sessions` 或 `~/.codex/sessions` |
| `--leader-thread ID` | 指定 Leader 原生线程；默认从 `runtime_session` 的 Leader 角色读取 |
| `--downtime-file FILE` | 服务停机区间 JSON，见下文 |
| `--samples N` | 报告抽查样本条数，默认 10 |

脚本在 `BEGIN TRANSACTION READ ONLY` 中执行，并在发送每条 SQL 前拒绝非 `SELECT`/`WITH` 语句；连接串与凭据不会写入输出或错误信息。生产数据只读取，不能指向开发或测试库来“验证”指标。

## 指标口径

| 指标 | 计算方式 | 当前边界 |
| --- | --- | --- |
| Leader 回合 | Leader 线程 rollout 的 `task_started` 数；同时读消息处理表作对照 | rollout 缺失时回合与 token 为不可用，不以 0 代替 |
| Leader 输入 token | rollout 中窗口内每次模型调用的 `last_token_usage.input_tokens` 之和 | 缓存输入计入总输入，同时单列缓存量 |
| 上下文中位数 | 每个回合内最大的单次输入 token，再取中位数 | 另给 p90 与单次调用中位数 |
| 通知等待：到队列 | `leader_result_notice.occurred_at` 到关联消息创建 | 只统计窗口内发生的通知 |
| 通知等待：开新一轮 | 通知发生到该消息的 `session_message_processing.started_at` | 这是当前“一条通知开一轮”的主要口径 |
| 通知等待：送入 | 通知发生到 `session_direct_input` 创建 | 当前没有送入行时必须报不可用，不能写成 0 |
| 就绪到开 Run | Task 首次 `in_progress` 修订（定时 Task 取计划时间与修订时间的较早者）到 `runtime_run.created_at` | 有队伍后应改为进队等待并按 Leader/日程来源分开 |
| Session 空转 | 窗口内扣除 Run 与消息处理区间后的空闲；再与同 Role 的“就绪到首个 Run（或窗口末）”区间求交 | 事件流上线前是近似值；同 Role 多个 Session 可能重复计入同一段就绪工作 |
| 被叫停的 Run | `state='interrupted'` 或 `interrupt_requested=true` 的 Run，对照 `delivery.run_id` | 交付以 Delivery 为准，不以 Run 结束或通知为准 |
| 业务工作经普通消息 | Leader 发给业务 Session 且带 `context_task_id` 的消息，与 Task 首个 Run、首个 assignment 对照 | “在任何 Run 之前且此前没有 assignment”才是绕过正式安排的主要候选；关键词只作辅助 |

恢复门关闭区间由 `session_recovery_decision` 的恢复时间与失败原因回溯得到，并按窗口裁剪；当前仍为 `blocked` 的恢复门从 `session_recovery_gate.updated_at` 计到窗口末。服务停机只认显式输入，不从静默或事件空档猜测：

```json
[
  { "start": "2026-11-09T01:00:00Z", "end": "2026-11-09T01:20:00Z", "reason": "coordinator restart" }
]
```

## 复算与抽查

JSON 报告中每天都有 `notices.items`、`readyToRun.items`、`stoppedRuns.samples` 与 `businessMessages.samples`，包含原始记录 ID、起止时间、原始秒数与扣除恢复门/停机后的秒数。报告顶部的 `samples` 是供验收抽的 10 条跨类样本。

抽查一条通知时，可直接对照：

```sql
SELECT n.notice_id, n.occurred_at, sm.created_at AS message_created_at,
       p.started_at AS turn_started_at, d.created_at AS steer_at
FROM leader_result_notice n
LEFT JOIN session_message sm ON sm.project_id=n.project_id AND sm.message_id=n.message_id
LEFT JOIN session_message_processing p ON p.project_id=n.project_id AND p.message_id=n.message_id
LEFT JOIN session_direct_input d ON d.project_id=n.project_id AND d.processing_id=p.processing_id
WHERE n.project_id=$1 AND n.notice_id=$2;
```

抽查一条“就绪到开 Run”时，对照 Task 最早的 `in_progress` 修订与 `runtime_run.created_at`：

```sql
SELECT min(tr.created_at) FILTER (WHERE tr.state='in_progress') AS ready_at,
       min(r.created_at) AS first_run_at
FROM task_revision tr
LEFT JOIN runtime_run r ON r.project_id=tr.project_id AND r.task_id=tr.task_id
WHERE tr.project_id=$1 AND tr.task_id=$2
GROUP BY tr.task_id;
```

基线报告作为独立过程 Document 保存在 evoLoop 项目中；报告里的每个汇总数都能用同一脚本和同一固定窗口复现。脚本测试见 `scripts/scheduling-metrics.test.mjs`，不连接数据库。

## 已知缺口

- 送入（steer）尚未上线，`session_direct_input` 没有记录时，送入等待明确为不可用。
- Session 空转与“新情况纳入”在调度事件流上线前只能用 Run、消息与通知近似；报告必须保留这个标记。
- 服务停机没有数据库内的权威区间；基线若没有提供停机清单，应写“未提供”，不能推断为没有停机。
- 工作是否经普通消息派发目前只能识别候选；正式工作仍以 Task、assignment、Run 与 Delivery 为主证据。

## 分工账（按职责）

`scripts/duty-ledger.mjs` 回答另一个问题：现在的分工合不合理，每个职责的效果和效率怎样。它按职责汇总一段时间里的承接、交付、验收结果、占用和花费，并标出需要处理的项，供复盘的每日 BP 和 Leader 的每日评估读取（[DEC-056](../decisions.md)，做法仍是提议 PROP-012）。它在 `BEGIN TRANSACTION READ ONLY` 中执行，只跑 `SELECT`/`WITH`。会话与职责记录按项目全量读取。Run 和消息轮次各有一条按会话的历史聚合，读取开始时间早于区间结束的记录，包含区间开始前的历史。其余运行、交付和观察各按下表所述对象和窗口筛选，用量按日期筛选。

```bash
EVOLOOP_METRICS_DATABASE_URL='postgres://READONLY_USER@HOST:PORT/evoloop' \
  node scripts/duty-ledger.mjs \
  --project PROJECT_UUID \
  --days 7 \
  --markdown-out /private/duty-ledger.md
```

默认取截至“昨天”（含）的 7 个完整日窗口，日窗口与上文相同；`--start` 与 `--end` 指定连续区间，最长 31 天。`--format text|json|markdown` 选终端输出，默认 Markdown；`--out FILE` 另写完整 JSON。如果未读到区间结束前已建立的会话，或汇总后没有职责行，三种格式均提示“没有读到任何会话，先核对项目 id”，进程退出码为 2。JSON 的 `error.code` 为 `NO_SESSIONS`。

**职责怎样归类。** Role 绑定运行时（DEC-035），同一职责会分在几个 Role 里，验收的 Session 又挂在开发 Role 下，所以这里不按 Role 汇总。归类顺序是：`--duty-map FILE` 里的显式对照（`{"sessions":{"SESSION_ID":"职责"},"roles":{"ROLE_ID":"职责"}}`）；标为临时的 Session 归“临时专项”；显示名按项目已有的“职责 · 实例”约定取前半；没有符合约定的显示名时按 Role 标题去掉末尾标运行时的括号。归类用读取时的会话显示名和当前职责记录，改名或换职责后再读，历史交付也按新归属汇总。没有显示名的 Session 可能被归错，例如挂在开发 Role 下的旧验收 Session，用对照文件纠正。

| 列 | 计算方式 | 当前边界 |
| --- | --- | --- |
| 就绪会话 | 读取时状态仍为 `ready`、且在这段时间结束前已建立的 Session 数 | 是读取时的快照，不是这段时间结束时的历史状态 |
| 跑过的 | 这段时间里至少开过一个 Run 的 Session 数 | 含之后已关闭的 Session |
| Run、任务 | 这段时间里开始的 Run 数，及它们涉及的 Task 数 | 消息轮次另列，不计入 |
| 消息轮次 | 这段时间里开始处理的消息轮次数（`session_message_processing`），含失败的 | 只计次数，看不出每一轮的产出 |
| 交付、被接受、打回 | 这段时间里登记的交付，经其 Run 归到 Session；有“已使用”观察的算被接受，有“未使用”或“失败”观察的算打回 | 观察按读取时已登记的结论计，区间结束后登记的也计入。刚结束的区间往往还有许多待观察交付。同一份交付两种观察都有时两边都计。没有 Run 的交付在表下另报数量 |
| 打回率 | 打回数除以已有观察的交付数 | 没有观察时不给比例 |
| 验收观察 | 这段时间里登记、并经验收安排（`task_acceptance_relay` 与 `task_acceptance_observation_link`）连到某个 Session 的观察数，归到那个 Session 的职责，不论结论；JSON 里按结论分开 | 同一观察匹配多个带会话的安排时，取建立时间最早的安排，时间相同按安排 ID 升序取第一条。直接登记且未连到会话的观察不计。交付本身仍归做出它的职责 |
| 忙碌占比 | 各 Session 的 Run 和消息轮次时长（同一 Session 内重叠只算一次）除以它在这段时间里存在的时长 | 近似值：没结束的 Run 和轮次按最后更新时间算；停机和恢复门关闭的时间没有扣除 |
| 距上次 Run | 该职责最近一次 Run 的最后更新时间到这段时间结束的整天数，这段时间之前的 Run 也算 | 只看 Run，从未跑过写“从未”；越线提示里的空闲另外看消息轮次 |
| 花费 | `session_usage_daily.cost_usd` 在这些日期里的合计 | 是已记到的下限：`cost_reported=false` 或 `cost_scope=runs_only` 的行只记了一部分，运行时不报费用的记为 0；这两种情况在表里带＊并在表下列出。用量按私有集成配置 `runtime.dailyBudget.timeZone` 的当地日期记账（没配时是 UTC），和上面的 Asia/Tashkent 日窗口可能错开几个小时 |
| 每件被接受 | 花费除以被接受的交付数 | 只在该职责的花费全部记全时给出 |

**越线提示。** 四种，阈值是初值，可用 `--idle-days` 和 `--rework-rate` 调整：试行 Role 过了当前回看日，在那一天或之后还没有回看记录（“继续试行”会把回看日推后，所以更早的回看不算）；就绪的 Session 从未跑过 Run、也没有处理过消息（即使昨天才建也会提示）；就绪的 Session 连续 3 天以上既没有 Run 也没有消息轮次；打回率不低于 30% 且已有观察的交付不少于 5 份。空闲看 Run 和消息轮次里较晚的一次，否则天天处理消息、不走 Run 的 Leader 会被报成从未开工。它们只提示该看哪里，不代替判断：打回率高先查方法和输入，不直接推出要加人或减人。

**已知缺口。** 两类职责仍会被低估。一是主要产出是观察的职责（如验收）：观察登记的是业务身份，只有经验收安排转给某个 Session 的那部分对得上 Session，计在“验收观察”里；直接登记的观察不计。二是主要靠消息工作的职责（如 Leader）：消息轮次计了次数和占用，但交付只按 Run 计，一轮消息做成了什么在这张表里看不出来。需求 Session 和代班不是受管 Session，不在账本里。越线阈值还没有用两周以上的真实数据校准。

## 模型账

`npm run metrics:models` 按模型和任务类型对照交付、验收与代价。复盘时先看同类任务，再看对照组和验收会话表。用有读取权的 PostgreSQL 连接运行，脚本把所有查询放在同一只读快照里，语句超时为 30 秒。

```bash
EVOLOOP_METRICS_DATABASE_URL='postgres://READONLY_USER@HOST:PORT/evoloop' \
  npm run metrics:models -- --project PROJECT_UUID --start 2026-12-01 --end 2026-12-03 --format markdown
```

窗口与分工账一致，默认截至昨天的 7 个 Asia/Tashkent 完整日。`--start` 和 `--end` 指定首末日期，两端日期均纳入。数据库时间戳按左闭右开区间读取，最长 31 天。`--format` 可选 `markdown`、`text` 或 `json`，`--out` 另外保存 JSON，`--markdown-out` 另外保存 Markdown。窗口无 Run 时报告“这段时间没有读到运行”，退出码为 2。

### 模型与任务

| 列 | 计算方式 | 当前边界 |
| --- | --- | --- |
| 模型、推理强度 | 优先读 `runtime_run.execution_profile_snapshot` 的 `model` 和 `reasoningEffort`。字段缺失时按 `run.bound` 的事件时间查会话历史配置，缺事件时以 `runtime_run.created_at` 近似 | 历史配置由初始 `session_execution_profile_revision` 和 `runtime_record_event` 中成对的启动及确认生效事件确定。缺证或冲突的字段为“未知”。未留生效记录的强度变化可能无法归属。配置值也可能与运行时观测的实际值不同 |
| 任务类型、领域、大小 | 类型取 Run 固定的 `task_revision.kind`，其余取同修订对应的 `document_revision.body` 第一行 | 按 `.agents/skills/evoloop-workflow/references/writing.md` 的标签约定识别。缺少类型、标签或格式无效时写“未标”。标签里的建议模型只供写任务时参考 |
| 运行数、任务数 | 按 `runtime_run.created_at` 纳入 Run 并统计其中不同的 `task_id` | 记录 Run 的时点可能早于原生 Turn 开始。一个任务由多个模型做过时可分别出现在相应各行 |
| 交付数、被接受数、打回数 | 按 `delivery.created_at` 选交付，经 `delivery.run_id` 归到作者的模型。至少一条 `consumer_observation.result=used` 算被接受，至少一条 `failed` 或 `notUsed` 算打回 | 和分工账一样，双类观察的同一交付两边都计，读取时已有的观察都可用于窗口内的交付。读不到关联 Run 的交付另报数量 |
| 打回率 | 打回数除以已有至少一条观察的交付数 | 无观察时显示空值 |
| 接受前交付次数中位数 | 对首次被接受的交付在窗口内的任务，从任务历史中数到该交付为止的所有交付，含该次。按首次接受的交付所关联的 Run 分组后取中位数 | 起算早于窗口也会计数。同一任务每次报表最多贡献一个样本，交付先后按 `created_at` 和 `delivery_id` 排序 |
| 运行秒数中位数 | 已知终态 Run 的 `runtime_run.updated_at` 减去首次 `run.bound` 时间。缺绑定事件时用 `runtime_run.created_at` 作为起点，再取中位数 | 终点用最后持久更新时间近似。缺绑定事件的时长可能包含等待，进行中或未知终态的 Run 不进入样本 |
| 打回原因 | 每条 `failed` 或 `notUsed` 观察按 `consumer_observation.reason` 第一行计一次 | 四类标签之外归“未分类”。同一交付可有多条打回说明 |
| 报告输入、报告输出、报告费用 | 加总窗口 Run 的 `runtime_run.usage.inputTokens`、`usage.outputTokens` 和 `cost_usd`，分别统计有值的 Run 数 | 原样加总运行时所报字段，输入口径随运行时。全部缺值为“没报”，部分有值为已报合计加星号；明确报告的零仍计为零 |

### 会话日用量、对照组及验收会话

| 表 | 计算方式 | 当前边界 |
| --- | --- | --- |
| 按模型的会话日用量 | 选定日期内，按 `session_usage_daily.session_id` 汇总 `input_tokens`、`output_tokens`、`cached_input_tokens`、`cost_usd`，并计会话数和会话日数。用重叠的 Run、已绑定的普通消息和历史配置验证归属 | 日桶使用实例的记账时区且行上没有时区。归属检查在报告窗口两侧各多看一天以避免误归。只有可确认单一模型的会话进入该模型，多模型或证据不足进入“分不清”。费用按 `cost_reported` 和 `cost_scope` 标出未报或部分记录。日桶用量没有分配到任务 |
| 对照组 | 带 `对照：<原任务 UUID>` 的窗口 Run 或交付单独列出。在同项目内，原任务与对照任务各自读取窗口结束前的历史，列出 Run 模型、是否至少一份交付被接受、交付总数和已知终态 Run 秒数之和。是否通过只用登记时间早于窗口结束的验收观察 | 模型可能有多个。无接受但有打回时显示“打回”，无结论时显示“未验”。原任务可早于窗口，只有标记覆盖的 Run 或交付从主表移出 |
| 验收会话 | 按窗口内的观察经 `task_acceptance_observation_link` 和 `task_acceptance_relay` 归到验收 Session。验收数为观察数，`used` 计通过，`failed` 或 `notUsed` 计打回 | 模型以对应 `session_message_processing.started_at` 时的历史配置为准，缺处理时间时以观察登记时间近似。历史模型缺证时为“未知”。未连到验收 Session 的观察只进入作者交付的接受或打回判定 |
