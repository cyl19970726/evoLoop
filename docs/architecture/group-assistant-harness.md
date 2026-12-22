# 群助手 harness：交给机器保证的事

这一页回答：一个微信群助手（一群一个受管 Session）出了错，哪些事由机器保证一定被记下、交出去、在下一轮生效，而不靠模型自觉。它也回答每块能力放在哪、数据存在哪、由谁触发、谁来读。读完应该能说出：平台拒绝第 2 次怎样变成开发任务，负责人纠正一句话怎样变成群助手必须回应的补位，做法本怎样在下一轮生效，出站消息被什么拦下，复盘和日报从哪里读每轮的账。

**状态：设计，已获负责人同意，按块实现，均未合并。** 依据是 12-22 对一个运营实例五个群助手三天 56 个案例的复盘。复盘结论是：反复出的错，大多是把本该由机器保证的事交给了模型自觉。下文“现在”一节以 `9c0ca6be` 的代码为准；与代码不一致时以代码为准。

## 1. 原则与范围

会反复出错、又能写成明确判断的事交给机器保证；只有需要理解上下文的，才交给模型。

| 块 | 机器保证什么 | 防哪种毛病 |
| --- | --- | --- |
| 问题卡自动计数 | 平台每次拒绝都记一张卡；同一错误码第 2 次自动建缺陷任务交开发值班席，不经模型判断 | 平台的病没人报 |
| 补位检测 | 负责人在群里纠正、追问或亲手做，当场记一条补位；群助手必须回应根因 | 负责人先发现 |
| 做法本 | 负责人或 Leader 定下的做法当轮入本，下一轮起每轮都带给群助手 | 同一件事问三遍 |
| 单子计时和提醒 | 每单卡在哪一步、卡了多久；同号第 2 次失败或 48 小时无进展提醒下一轮；约定时间到就叫醒；每天 10:00 出待办单 | 守着坏号 |
| 发送闸 | 出站前拦下超过 5 行、含英文错误码、跟最近 3 条重复、问了已答过的、只有“在查”“请等”的消息 | 废话 |
| 每轮记账 | 每轮记发了几条、几条带结果、被补位几次、写了几次平台 | 没人知道好坏 |

**不在本设计里。** 下列事项归另一组修复，本设计不改它们的文件：负责人在群里答“A”即答复决定请求、门铃误报、额度告警、Codex 子进程 `protocol_error` 退出、`TASK_ALREADY_DELIVERED` 的提示。门铃脚本 `scripts/ops/wechat-doorbell.mjs` 和决定请求的代码都不动。查号诊断属于 TokenToEarn 平台，只在[第 8 节](#8-对-tokentoearn-平台的需求)列为需求。

## 2. 现在群助手怎样接入

| 环节 | 现在怎样 | 在哪 |
| --- | --- | --- |
| 群名册 | 每个群一行：微信会话、群助手 Session、负责人、唤醒方式（`doorbell` 或 `connector`）、状态（试运行、在岗、真人接管、暂停、退役）和门铃上报的健康计数 | `message_group`（迁移 140），合同 `packages/contracts/src/message-groups.ts` |
| 叫醒 | 门铃轮询微信，有新发言就用 `session input send --mode queue` 给群助手发一条普通消息；消息泵按顺序开一轮 | `session_message`、`SessionMessagePump` |
| 读群、发群 | 群助手在自己的轮次里用 `wechat-group-agent` skill 经 wx-cli 读群、发消息；协调服务看不到发送，也没有出站关口 | 运营机上的 skill |
| 调平台 | 群助手用自己的 CLI 调 TokenToEarn；被拒时由模型决定是否写进事故本 | 群助手的工作目录 |
| 轮次结束 | 消息泵结算时用 `runtime.listItems` 读出该轮的全部原生条目（含命令、命令输出、退出码），只取回复文字，不保存命令输出 | `apps/coordinator/src/session-messages/pump.ts` |
| 授权 | `team.yml` 的 `channels` 和 `notices` 决定 Session 之间的消息授权和通知；`role.yml` 定技能、动作权限和运行时（#749、#751、#752）。微信发送权不在其中，由网关和 skill 宿主管 | `team-composition.ts`、`role-composition.ts` |
| 定时 | 没有“某时刻给某 Session 发一条消息”的通用机制。最接近的是 #795 的复查提醒：到点用通知身份发一条普通消息 | `task-attention/recheck.ts` |

所以，今天机器能确定看到的只有两处：**每轮结束时的原生条目**，以及**群助手主动调用的 evoLoop CLI**。harness 就建在这两处上。

## 3. 总体结构

```mermaid
flowchart LR
  subgraph 群助手的一轮
    W[门铃叫醒] --> T[Turn：读群、调平台、发群]
  end
  T -- 结算后的原生条目 --> O[回合观察器]
  T -- evoloop group send --> G[发送闸]
  T -- evoloop group ... --> A[补位回应 / 做法本 / 单子提醒]
  O --> C[(问题卡)]
  O --> K[(补位)]
  O --> R[(单子计时)]
  O --> L[(每轮账)]
  G --> L
  C -- 第 2 次 --> D[缺陷任务 → 开发值班席]
  K --> M[叫醒群助手：回应根因]
  R --> M
  E[每天 10:00] --> M
  B[(做法本)] --> X[每轮上下文]
  K --> X
  R --> X
  X --> T
  L --> V[复盘、日报读接口]
  K --> V
```

harness 是协调服务里的一个模块 `apps/coordinator/src/group-harness/`，表放在 PostgreSQL，前缀 `group_`。它只为群名册里处于试运行或在岗的群工作；真人接管、暂停和退役的群一律跳过。

| 部分 | 放在哪 | 由谁触发 | 写什么 |
| --- | --- | --- | --- |
| 回合观察器 | `group-harness/observer.ts` 与一个泵 | 协调服务定时轮询（持有写锁时） | 每轮一行观察记录，及从条目里认出的拒绝、补位、单子进展 |
| 问题卡 | `group-harness/problem-cards.ts` | 观察器 | 卡和每次出现；到阈值建任务并派给值班席 |
| 补位与做法本 | `group-harness/takeovers.ts`、`practices.ts` | 观察器（补位）；群助手或 Leader 用 CLI（回应、做法） | 补位、回应、做法条目 |
| 单子计时与提醒 | `group-harness/orders.ts` 与提醒泵 | 观察器（平台结果）；群助手用 CLI（步骤、等谁、提醒时间）；提醒泵（到点、10:00） | 单子状态、提醒记录、叫醒消息 |
| 发送闸 | `group-harness/gate.ts`，接口与 `evoloop group send` | 群助手发群前 | 每次出站的判定与原文 |
| 每轮账 | 观察记录的计数列与读接口 | 观察器 | 每轮的发送、带结果、补位、平台写入 |
| 每轮上下文 | 接在消息泵已有的 `roleContext` 依赖上 | 群助手每一轮开始前 | 不写，只读做法本、未回应补位和到期提醒 |

写给群助手的消息都用 #795 已有的方式：harness 身份经 `session.message.post` 发一条普通消息（`team.yml` 里要有从它到各群助手的 `from` 通道），消息 ID 和操作 ID 由来源确定生成，重复一轮不会多发。缺陷任务用 harness 身份经 `task.create` 和 `team.dispatch` 建立和派出，同样用确定的 ID。

## 4. 回合观察器：共同的底座

观察器替代“模型自己记”。它不改消息泵：每轮轮询已结算（`replied`、`completed_without_reply`、`failed`）且绑定了原生 Turn 的消息，只看群名册里在岗群的群助手 Session，回看 3 天内、还没有观察记录的 Turn。对每个 Turn，用与消息泵相同的运行时读接口读出全部条目，在一个事务里写下观察记录和认出的事实。`group_turn_observation` 以 `(project_id, session_id, turn_id)` 唯一，所以协调服务重启或两轮重叠都不会重复计数；读条目失败时不写记录，下一轮再试。

**刚启用时。** 一个项目还没有任何观察记录时，就是 harness 在这个项目上的起点。起点那一轮只回看 `firstLookbackHours`（默认 2 小时）。之后每轮照常回看 `lookbackHours`（默认 72 小时），但不会早于“起点减首次回看”，所以第一次启用不会翻出三天的旧回合。`quietStart`（默认开）时，起点之前结算的回合只记录：
- 观察记录、问题卡次数、来信游标、单子步骤都照写。但只靠这些旧回合凑够阈值的问题卡不建缺陷任务；起点之后第一次再出现时，连同旧的次数一起建。
- 不找补位，不发补位通知；单子失败只计次数，不提醒换号。
- 如果起点在当天待办单时间之后，当天不发待办单，从第二天开始发。

起点取这个项目最早的一条观察记录。还没有观察记录时，取本进程第一次看到这个项目启用的时间。项目停用一段时间后再启用，起点不变，仍按 `lookbackHours` 补看；想少补，先把它调小。`quietStart: false` 时，旧回合和新回合一样处理。

| 认什么 | 怎样认 | 记成什么 |
| --- | --- | --- |
| 平台结果 | 命令输出中的标准行 `EVOLOOP-PLATFORM {json}`（见[第 8 节](#8-对-tokentoearn-平台的需求)）；平台还没输出标准行时，用私有配置里的正则认（命名组 `code`、`order`、`op`），并记 `recognizer` 来源 | 拒绝（错误码、单号、操作）或成功的写入 |
| 群里的发言 | 群助手读群命令（配置的命令正则，默认匹配 `wechat.py read`）输出中的事件页：`events[].direction`、`message.sender`、正文 | 负责人的补位信号；最近一次来信时间 |
| 群里的发送 | 经 `evoloop group send` 的发送由发送闸记账；配置的直接发送命令（默认匹配 `wechat.py send`）记为绕过闸门 | 每轮账的 `sent`、`bypass_sends` |

边界：

- 只看由普通消息开启的轮次。直接输入、工作台对话开的轮次不观察；群助手的日常轮次都由门铃消息开启。
- Codex 可能截断很长的命令输出；截断部分里的拒绝认不到。标准行写在输出开头可避免。
- 观察器只把认出的事实写库，不保存完整命令或完整输出。补位只存不超过 200 字的原话摘录，供群助手回应和复盘核对。

## 5. 六块能力

### 5.1 问题卡自动计数

**存储。** `group_problem_card`：项目、错误码、代次、首次和最近出现时间、出现次数、涉及的群数、缺陷任务 ID 和状态（`counting`、`task_pending`、`task_created`）。`group_problem_occurrence`：每次出现一行，含错误码、单号、群、Session、Turn、操作和观察时间；同一 Turn 里同一错误码同一单号只算一次（重试循环不刷次数）。

**触发。** 观察器写入一次出现后，同一事务里给卡加 1。卡的次数到阈值（默认 2，跨群合并）且还没有任务时，卡转为 `task_pending`，并预先算好任务 ID 和操作 ID。随后在事务外用 harness 身份执行 `task.create`（`kind: defect`，标题含错误码，正文列出每次出现的单号、群和时间，验收写“修复上线后用原单读回，下一单不再出现”），再用 `team.dispatch` 派给配置里的值班席成员。两步都用确定 ID，结果不明时原样重试。任务建好后卡转为 `task_created`。之后同码再出现只加次数，并在任务上不再重复派。若该任务已关闭后同码又出现，开新一代卡，从 1 重新计数，到阈值再建一张任务，正文链接上一代任务（复发）。

**谁读。** 开发值班席读派来的任务；巡检和复盘读 `GET .../group-harness/problem-cards`；Leader 的日报只看结果（第 2 次到上线的小时数，由任务时间算）。

### 5.2 补位检测

**认什么。** 观察器在群助手读到的群事件里，找发言人属于本群 `owners[].senderId`（私有配置，按微信原始发言人标识精确匹配；负责人和其他有权纠正的人都列在这里）、且正文含补位信号的来信。默认信号是“检查下”“为什么”“重新”“我来”“修一下”，可以在配置中增加。信号分三类：追问（检查下、为什么）、纠正（重新、修一下）、亲手做（我来）。

**存储。** `group_takeover`：群、Session、发言人在配置里的称呼（不存微信标识）、信号、类别、原话摘录、群事件游标、观察到的 Turn、时间；状态 `open` 或 `answered`；回应的根因、改动（做法本条目 ID 或不入本的理由）、回应者和时间。以 `(群, 事件游标)` 唯一，同一句话被几轮读到也只记一次。

**群助手必须回应。** 记下补位后，harness 立即给群助手发一条消息：原话、类别，以及回应命令 `evoloop group takeover answer <ID> --cause <根因> (--practice <做法> | --no-practice <理由>)`。根因要落到能改的东西上：只写“加强”“注意”“及时”“持续关注”这类词的回应会被拒绝。未回应的补位每轮都出现在群助手的上下文里，直到回应为止。

**谁读。** 复盘每轮必读 `GET .../group-harness/takeovers?since=`；每轮账记被补位次数。

### 5.3 做法本

**存储。** `group_practice`：群（为空时对本项目所有群生效）、做法正文（不超过 500 字）、可选关键词、来源（补位 ID、群事件游标或 Leader 说明）、写入者、生效时间、退役时间和退役理由。

**谁写。** 群助手在回应补位时用 `--practice` 当轮写入；负责人或 Leader 在群里定下做法、群助手照办时用 `evoloop group practice add` 写入；Leader 也可以直接写。只有项目管理权限的身份能退役一条做法。

**怎样生效。** 群助手每一轮开始前，消息泵的 `roleContext` 会给群名册里的群助手 Session 追加一段“本群做法本”。内容是本群和全项目的有效做法，按时间倒序，排在未回应的补位之后。它与 Role 上下文共用每轮上下文的 3500 字上限（迁移 062），放不下的条数会注明，并提示用 `evoloop group practices` 读全量。所以写入后的下一轮就生效，不靠群助手自己去翻文件。发送闸也用做法本：问题命中某条做法的全部关键词时拦下（见 5.5）。

**谁读。** 群助手每轮读；复盘每天把稳定的做法整理进正式规则，并退役已并入规则的条目。

### 5.4 单子计时和提醒

**存储。** `group_order`：群、单号、当前用的号（账号）、当前步骤、进入该步骤的时间、最近一次进展时间、连续失败次数和最近错误码、等谁（`them` 等对方、`us` 等我们）、下次提醒时间与备注、状态（`open`、`done`）。`group_order_reminder`：每次提醒一行，以 `(单, 原因, 依据键)` 唯一，保证同一原因只提醒一次。

**谁更新。** 观察器从平台结果更新，时间取该轮结算的时间。带单号的成功写入算一次进展，连续失败清零；带单号的拒绝把连续失败加 1，同一轮里同一单的重试只算一次；标准行里的号换了，连续失败从 1 重新数，所以“同号”指同一单上的同一个号。步骤优先取标准行里的 `step`，否则用操作名；步骤变了，“卡在这一步”的计时从变的那一刻算。已结束的单不会因为新的结果重开。群助手用 `evoloop group order set <单号> --group <群 ID> [--step] [--waiting-on them|us|none] [--remind-at <带时区的时间>|none] [--remind-note] [--note]` 补充步骤、等谁和约定的提醒时间（群 ID 写在每轮上下文的标题里；手动设步骤算一次进展，设等谁、提醒不算），用 `order done` 结束一单，对已结束的单再 `order set` 会重开它。

**提醒规则。**

| 情况 | 依据键 | 怎样提醒 |
| --- | --- | --- |
| 同号第 2 次失败 | 连续失败次数到 2 时的最近失败时间 | 进群助手下一轮的上下文：“该换号了” |
| 48 小时没有进展 | 最近一次进展时间 | 进下一轮的上下文 |
| 到了约定的提醒时间 | 提醒时间 | 立即给群助手发一条消息，叫它去提醒对方 |
| 每天 10:00（按配置时区，默认北京时间） | 群与日期 | 给群助手发一条消息，附机器整理好的待办单数据：只列没办完的，分“等你做”“等我们做”，每项一行（单号、卡在哪一步、卡了多久、下次提醒），不超过 8 项，多了按卡的时间取最急的 |

上下文里的提醒在群助手下一轮开始时取出并标为已送达，每条只进一轮；上下文没有空位时不取，留给下一轮。叫醒消息和待办单都用由提醒或（群、日期）固定的消息 ID，正文先存库再发，丢了回执重发也是同一条；被授权拒绝时把拒绝记下，不再重试。某天本群没有未办完的单时，只记一行，不发消息。卡过 24 小时的单由读接口 `GET .../group-harness/orders?stuckHours=24` 给 Leader 日报（CLI `evoloop group orders --stuck-hours 24`）；机器发过的提醒用 `GET .../order-reminders` 或 `evoloop group reminders` 读。

### 5.5 发送闸

**位置。** 群助手发群一律用 `evoloop group send --group <群 ID> (--file <正文> | --stdin | --text <正文>) [--daily-todo] [--operation <ID>]`。CLI 先调 `POST .../group-harness/outbound`，服务端判定并记账；放行后 CLI 才运行本机私有环境变量 `EVOLOOP_GROUP_SEND_COMMAND` 里的发送命令：正文走标准输入，会话（群名册里的 `conversation_id`）作为 `$1` 和 `EVOLOOP_GROUP_CONVERSATION_ID` 传入，不拼进命令文本；发送结果（退出码、最后一行输出）回写到同一条出站记录（`POST .../outbound/<ID>/result`），每条只写一次。同一个 `--operation` 重试时，服务端返回第一次的判定；已经记过发送结果的不会再发一次。拦下时 CLI 以 `SEND_BLOCKED` 退出并列出命中的规则，发送命令失败时以 `SEND_FAILED` 退出；用同一个 `--operation` 重试一条失败的发送仍报 `SEND_FAILED`（带上次的输出），核对群里确实没发出后换新的 `--operation` 重发。只有真正发出的消息（发送结果为成功）才算“最近发过的”和“问过的”历史，发送失败或还没回写结果的不算，所以重发不会被判成重复。没配置发送命令时不提交判定，免得留下一条永远等发送的记录。直接用 skill 发的消息会被观察器记为“绕过闸门”，进每轮账（第 5 块）。

**先观察，再拦。** 闸门按项目有两种模式，私有配置 `groupHarness[].sendGate`：`observe`（默认，没有配置项目时也是它）照样判定、照样记账，命中规则的记为 `would_block` 并列出规则，但仍然发出；`enforce` 才真的拦下（`blocked`，不发）。先用 `observe` 跑几天，用 `evoloop group outbound --verdict would_block` 逐条看哪些是真废话、哪些是误拦，再把项目改成 `enforce`。

**拦什么。**

| 规则 | 判定 |
| --- | --- |
| 超过 5 行 | 非空行多于 5。用 `--daily-todo` 发、且 harness 在 24 小时内给过本群带内容的待办单时，放宽到 10 行（标题加 8 项和一行说明） |
| 含英文错误码 | 形如 `FORBIDDEN_X`、`TASK_ALREADY_DELIVERED` 的大写下划线词（至少两段是纯字母，所以 `TT_20261221_001` 这类单号不算），`XxxError`、`XxxException`，以及 `HTTP 403` 这类状态码 |
| 跟最近 3 条重复 | 与本群最近 3 条已放行出站去掉空白和标点后相同，或字二元组的 Dice 相似度不低于 `repeatSimilarity`（默认 0.8） |
| 问了对方已经答过的 | 是问句（含问号，或某行以“吗”“么”结尾），且（a）7 天内本群发出过同一个问题，并且被问的一方已经回答；或（b）命中某条有效做法的全部关键词（没有关键词的做法不参与）。“同一个问题”：两句点到的单号、账号、三位以上数字和邮箱完全一样（都没有也算一样），并且相似度不低于 `questionSimilarity`（默认 0.6）。“被问的一方”：问句用 `@名字` 点了某位负责人（`groups[].owners` 的 `label`）时，只算这位负责人；否则算本群负责人以外的任何发言人；读不出发言人的消息不算。群没有配 `owners`（包括配置里没列出的群）时分不清谁是哪一方，这条（a）一律不成立。“回答”：问句放行之后（按 wx-cli 事件游标比较；放行时群助手还没读过群的，按观察器第一次看到来信的时间比较）被问的一方发的消息，并且对得上问题：问句点到了单号或数字的，回答里要出现其中一个；问句什么都没点的，回答和问句的相似度不低于 `answerSimilarity`（默认 0.3）。来信由观察器从群助手自己的读群命令里记下（`group_incoming_message`，迁移 198）。命中时，说明里只引用那条来信的游标，不抄来信正文 |
| 只有“在查”“请等” | 去掉标点和空白后只由“在查、在核、请等、稍等、收到、正在处理、我看下、马上”之类组成，且不含数字、单号或邮箱 |

拦下时返回每条命中的规则和说明，群助手改写或不发。判定是确定的规则，不调用模型。

**存储。** `group_outbound`：群、Session、出站 ID、正文（不超过 2000 字）及其摘要、类型（普通或待办单）、判定（放行、拦下，或观察模式下的 `would_block`）、命中的规则和说明、是否问句、是否带结果、判定时看到的最新来信游标、发送者、创建时间、发送结果和时间。正文、判定和规则不可改，只能写一次发送结果。`group_incoming_seen`：每群观察器看到的最新来信游标。

**来信存什么、存多久、谁能读。** `group_incoming_message` 存游标、发言人（微信原始标识）、正文（截到 1000 字）和观察器看到的时间。只存配置 `groups` 里列出的群；名册里在岗、配置里没列的群只推进游标，不存正文。存之前去掉 NUL 等控制字符（换行和制表符保留），一条怪消息不会让这一轮的来信全部丢失。泵每小时删一次 `incomingRetentionDays`（默认 14 天，可设 7–30）之前看到的来信。没有读这张表的接口，判定说明里也不抄来信正文；能读到全文的只有直连数据库的人。图片、文件、转账类消息，wx-cli 给出文字（`text` 或 `content`）时也照存；这类消息的文字是什么格式还没核实。读接口 `GET .../group-harness/outbound?groupId&verdict&since`，CLI `evoloop group outbound`。

### 5.6 每轮记账

**存储。** 只有该轮条目里才看得到的数，写在 `group_turn_observation` 上：写了几次平台（`write` 为真的调用，成败都算）、平台拒绝几次、绕过闸门直接发群几次。其余的在读账时从各自的表数：经闸门发出的（放行的，和观察模式下 `would_block` 照样发出的）、其中带结果的、拦下的、观察模式下本会拦下的（`would_block`）、放行但没发出的，按出站的判定时间落在该轮开始到结算之间归入轮次（这样发送结果晚于观察写回也能算上）；被补位次数按补位记下的 Turn 数。本轮发了几条 = 经闸门发出的 + 绕过闸门的。读不出的轮次不记这些数；迁移 197 之前观察的轮次，写平台和绕过两项为空，不当成 0。上一轮有绕过时，下一轮上下文里提示一句改用 `evoloop group send`。

“带结果”的判定是确定的：出站里含单号、邮箱或数字结论，且不是只有“在查”的消息；待办单算带结果。每轮账只数真正发出的（放行或观察模式下的 `would_block`）。这是近似，复盘时以原文为准。

**谁读。** `GET .../group-harness/ledger?groupId=&since=&until=&timeZone=` 按群按天汇总（默认最近 7 天、北京时间，最多 92 天；轮次按结算时间、出站按判定时间、补位按记下的时间落到当地日期），`by=turn` 列出每轮明细（可加 `sessionId`）；CLI `evoloop group ledger [--by turn]`。复盘和日报直接读这个接口，不再人工翻聊天。

## 6. 配置与权限

私有 integrations 文件新增 `groupHarness`，每个项目一项。微信发言人标识只放在这里，不进 `team.yml`。协调服务入口经 `group-harness/wiring.ts` 读这份配置，每次用到都重新读：没有 `groupHarness`，或只有 `enabled: false` 的条目时，泵每轮只读一次配置，不碰任何 harness 表、运行时、任务或消息；Turn 的上下文原样不变；发送闸按 observe 和默认阈值判定（`group-harness-wiring.test.ts`）。`groupHarness` 校验不过时同样如此，另外泵每轮报一次错。

```json
{
  "groupHarness": [{
    "projectId": "<项目>",
    "enabled": true,
    "actorId": "<harness 身份：task 与 session 权限>",
    "timeZone": "Asia/Shanghai",
    "lookbackHours": 72, "firstLookbackHours": 2, "quietStart": true,
    "defect": { "threshold": 2, "owner": "<开发 Role ID：试行或在岗>", "dispatchTo": "<team.yml 里开发值班席的成员名>" },
    "platform": { "recognizers": [{ "pattern": "<带 code/order/op 命名组的正则>", "write": true }] },
    "wechat": { "readCommand": "wechat\\.py\\b[^\\n]*\\bread\\b", "sendCommand": "wechat\\.py\\b[^\\n]*\\bsend\\b" },
    "takeover": { "signals": [{ "text": "检查下", "category": "ask" }, { "text": "重新", "category": "correct" }, { "text": "我来", "category": "do" }] },
    "orders": { "failuresBeforeReminder": 2, "stallHours": 48, "dailyTodoAt": "10:00", "dailyTodoLimit": 8 },
    "sendGate": "observe",
    "gateRules": { "repeatSimilarity": 0.8, "questionSimilarity": 0.6, "answerSimilarity": 0.3 },
    "incomingRetentionDays": 14,
    "groups": [{ "groupId": "<群名册登记项>", "owners": [{ "senderId": "<微信原始发言人标识>", "label": "负责人" }], "dailyTodo": true }]
  }]
}
```

`groupHarness` 这一段校验不过（比如阈值超出范围）时，只有 harness 关掉：配置文件的其他部分照常生效，泵每轮报一次错，错误里写出错的路径和规则，不写取值；发送闸按 observe、默认阈值判定，Turn 上下文不加 harness 部分。`orders` 省略时取上面的默认值；`dailyTodoAt` 设为 `null` 关掉待办单，单个群用 `groups[].dailyTodo: false` 关掉（名册里在岗、配置里没列出的群默认发）。`takeover.signals` 省略时用默认五个信号（检查下、为什么 记为问；重新、修一下 记为纠正；我来 记为自己动手）。补位记录只存 `label`，不存发言人标识。

| 动作 | 谁能做 |
| --- | --- |
| 读卡、补位、做法本、单子、账 | 项目成员 |
| 回应补位、写做法、设单子提醒、过发送闸 | 有 `task` 权限的项目成员，且是该群群助手 Session 的执行者或有管理决定权 |
| 退役做法 | 有管理决定权的项目成员 |
| 建缺陷任务并派出 | 只由 harness 身份，在阈值到达时自动做 |
| 叫醒群助手 | 只由 harness 身份（`actorId`），与 #795 的复查提醒同样经 `session.message.post`；团队目录要给它一条通道：`channels: [{ from: [<harness 身份>], to: <群助手成员> }]` |

## 7. 数据与迁移

每块一个迁移，编号在提 PR 前按 `npm run check:open-pr-migrations -- --local` 复核：

| 迁移 | 表 |
| --- | --- |
| 193 | `group_turn_observation`、`group_problem_card`、`group_problem_occurrence` |
| 194 | `group_takeover`、`group_practice` |
| 195 | `group_order`、`group_order_reminder`、`group_daily_todo` |
| 196 | `group_outbound`、`group_incoming_seen` |
| 197 | `group_turn_observation` 的记账列 `platform_writes`、`bypass_sends` 和读账用的索引 |
| 198 | `group_incoming_message`：观察器看到的配置里列出的群的来信（游标、发言人、正文），供“问了对方已经答过的”判断谁答了什么，保留 `incomingRetentionDays` 天 |

所有表只追加或按版本条件更新，不删历史；拦下的出站、已回应的补位和退役的做法都保留。

## 8. 对 TokenToEarn 平台的需求

| 需求 | 为什么 |
| --- | --- |
| 群助手用的平台 CLI 在每次调用的输出第一行打印 `EVOLOOP-PLATFORM {"op","ok","code","status","order","account","step","write"}` | 观察器据此认出拒绝和进展，不依赖正则猜输出格式 |
| 查号诊断：一条命令出一个号的全貌（订阅事件、收信是否正常、KYC、候选为什么是 0） | 群助手回“没有”“还是 Free”之前先查；harness 可在发送闸里要求先跑过诊断 |
| 标失败并补派的正式入口不再返回 403 | 现在是问题卡里出现最多的错误之一 |

## 9. 待负责人定的问题

1. **发送闸能不能做成唯一出口。** 现在群助手能直接用 skill 发群，闸门只能事后记“绕过”。要真正拦住，需要把群助手运行环境里的直接发送去掉，只留 `evoloop group send` 持有的发送命令。这要改运营机上 skill 的安装和网关凭据范围，属于实例配置。
2. **“修一下”“bug”类补位要不要同时直接建缺陷任务**（走快修线），还是只记补位、由巡检判断。
3. **缺陷任务交给谁。** 设计按 `team.yml` 的成员名派给开发值班席；TokenToEarn 团队目录里还没有单独的值班席成员，要在升级时加上。
4. **做法本的范围。** 负责人在一个群定的做法，是否默认对所有群生效（现在默认只对本群）。
5. **10:00 待办单发不发到代理群。** 设计是叫醒群助手、附数据，由它经发送闸发出；内部群是否用同一格式。
6. **带结果的判定。** 现在按单号、邮箱和数字近似；如需准确，可让群助手在 `group send` 上声明，但那又回到模型自觉。

## 10. 实现切分与验证

| PR | 内容 | 验证 |
| --- | --- | --- |
| 设计（本页） | 本文档 | `npm run docs:check` |
| 1 | 配置、回合观察器、问题卡与缺陷任务（已实现：`apps/coordinator/src/group-harness/`、迁移 193、读接口 `GET .../group-harness/problem-cards[/:code]`） | 条目识别的单元测试；真实 PostgreSQL 上核去重、跨群合并、第 2 次建任务且只建一次、复发开新代 |
| 2 | 补位检测、回应、做法本与每轮上下文（已实现：迁移 194，`takeovers.ts`、`context.ts`，接口 `.../takeovers`、`.../practices`，CLI `evoloop group takeovers`、`takeover answer`、`practices`、`practice add`、`practice retire`） | 信号识别、唯一性、空话回应被拒、做法进入下一轮输入 |
| 3 | 单子计时、提醒泵与 10:00 待办单（已实现：迁移 195，`orders.ts`，接口 `.../orders`、`.../orders/done`、`.../order-reminders`，CLI `evoloop group orders`、`order set`、`order done`、`reminders`） | 可控时钟核第 2 次失败、48 小时、到点叫醒、时区和每天只发一次 |
| 4 | 发送闸接口与 `evoloop group send`（已实现：迁移 196，`gate.ts`、`outbound.ts`，CLI `group send`、`group outbound`） | 五条规则逐条正反例；放行后才执行发送命令 |
| 5 | 每轮账与读接口（已实现：迁移 197，`ledger.ts`，接口 `.../ledger`，CLI `group ledger`） | 一轮内发送、补位、平台写入的计数与按天汇总 |

各 PR 都以 `main` 为目标，按顺序叠在前一个之上；都不合并、不发布、不碰任何实例。实例上的启用需要先升级到包含这些 PR 的版本，再按第 6 节写私有配置。
