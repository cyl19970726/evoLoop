# Session 运行时

位置：[全图第七层“模型、电脑、渠道”](../product/core-model.md#七-模型电脑渠道) ｜ 上一页：[Hub](hub.md) ｜ 下一页：[Codex 接入](codex-integration.md)

这一页回答：一个 Session 从创建到关闭，系统在每一步做什么；执行中来的消息怎样处理；失败、失联和停止之后怎样恢复；Codex 与 Claude 两种运行时有什么不同。读者是要改运行时代码，或要查清“这个 Session 为什么卡住、为什么没收到消息”的开发者和 Agent。读完应该能从 Session 状态、恢复门和消息记录判断它停在哪一步、在等谁。

本页只写代码里现在成立的行为和默认值。新实例上打开了哪些配置、用过什么、验收到哪一步，见[阶段路线的当前基线](../roadmap.md#当前基线)。Codex 协议握手、版本指纹和历史读取见 [Codex 接入](codex-integration.md)；表结构见[存储 · 运行侧](storage.md#4-运行侧sessionrun证据调度与通知)；命令和回执合同见[领域合同 · 职责与 Session](contracts.md#sessionruntime运行时端口) 与[调度与恢复](contracts.md#调度与恢复)。

[![Session 从预留、创建原生会话到就绪，空闲时关闭并核实后结束；创建回执丢失进入未知并对账；就绪时一个 Turn 失败、中断或结果未知会关上恢复门，由有权者 resume，或由队列控制者重试一次、放行原消息、等原任务验收后回到就绪](../assets/runtime-session-life.png)](../assets/runtime-session-life.html)

[打开交互图](../assets/runtime-session-life.html) · [Archify 图源](../assets/runtime-session-life.lifecycle.json)

图上横排是 Session 自身的状态（`runtime_session.state`），下面几格是每个 Session 都有的恢复门（`session_recovery_gate.phase`）。“卡住”几乎都落在下面几格之一：门关着、在等重试、在等原消息、在等验收。

## 1. 四个对象

| 对象 | 是什么 | 记录在哪里 |
| --- | --- | --- |
| Role | 持续的逻辑职责。第一次预留 Session 时绑定一种运行时，之后不能换（DEC-035）。 | evoLoop 的 PostgreSQL |
| Session | Role 的一次受管承载。创建时固定运行时、工作目录、执行者和执行配置。 | PostgreSQL 保存 Session 与原生绑定 |
| 原生会话 | Codex 的 Thread，或 Claude Code 的 session。对话历史在这里。 | 运行时自己；Claude 另有适配器账本 |
| Turn | 原生会话里的一次执行。每个 Turn 只有一个**主来源**：一个业务 Run，或一条普通消息的处理记录。 | 运行时执行；PostgreSQL 保存 Run 或消息处理，以及对应的 Turn ID |

协调服务不直接调用某个运行时的协议，而是经过中立端口 `RuntimePort`（`packages/contracts/src/runtime.ts`）。每个适配器用 `capabilities()` 声明自己能做什么，协调服务按声明决定是否提供某项操作；没有声明的能力就是不支持，不用别的办法模拟。路由运行时按 Session 实际绑定的提供方返回 `capabilitiesFor(binding)`，所以即时输入的能力查询核对的是这个 Session 当前运行时的版本，而不是服务的默认运行时。

一个协调服务可以同时驱动两种运行时。私有运行配置的 `runtime.providers` 列出要驱动的运行时，`runtime.provider` 是尚未绑定的 Role 首次预留 Session 时采用的默认值。每个 Session 一直由创建它的运行时驱动，路由按原生绑定的归属决定（`apps/coordinator/src/runtime/routed.ts`）。没有列入 `providers` 的运行时，它的 Session 仍可读取，但不会被驱动。

本页常用的几个词：

| 词 | 意思 |
| --- | --- |
| 主来源 | 让一个 Turn 开始的那件事，只能是一个业务 Run 或一条普通消息的处理记录。 |
| 槽位 | 每个 Session 同一时刻只允许一个主来源占用；占用记录在 PostgreSQL 里，原生会话看起来空闲也不能越过它。 |
| 恢复门 | 每个 Session 一道的持久闸门。Turn 失败或结果未知时关上，有权者显式决定后才重新打开。 |
| 队列控制者 | 登记为某个常驻队列负责人的身份，只有它能对队列里失败的 Run 发起重试。 |
| 工作轨迹 | 一次 Run 在原生会话里的工具调用和输出记录。 |
| 连续工作区 | 按时间顺序阅读一个 Session 全部历史的视图。 |

队列控制者以 `management` 与决定权创建、采纳并推进队列；成功的 `queue.claim` 内部的 Task 协作通道沿用同一决定权，不隐含要求 `task` 类别。只有 `management`、没有决定权的身份在 `queue.create`、`queue.adopt` 或 `queue.claim` 前就被拒，且不留下队列、条目、assignment、Run 或确认。

**谁能读 Session 的记录（DEC-048）。** 项目成员可以读取 Session 目录、存在与状态、一般对话和项目只读视图，用来判断谁在做什么。完整原生历史、Turn/Item、工具调用的输入与输出、工作轨迹和思考内容另需 `session` 类别，并受凭据的 `sessionIds` 范围限制：只限 Session X 的身份读不到 Session Y 的完整记录，但仍能看到 Y 的存在与状态。只有 `management` 类别、没有 `session` 类别的身份可以管理项目和角色，不能借管理权限读完整原生记录。

## 2. 一个 Session 的一生

### 状态和恢复门的取值

| `runtime_session.state` | 含义 |
| --- | --- |
| `reserved` | PostgreSQL 已预留，Role、项目、工作目录、执行者、执行配置和运行时已固定 |
| `creating` | 正在调用运行时创建原生会话 |
| `unknown` | 创建回执丢失；只按原 ID 对账，查到后转 `ready` |
| `ready` | 已绑定原生会话，可以按槽位和恢复门接 Run 与消息 |
| `closing` | 已接受关闭请求，立即阻止新 Run；必须带关闭操作和原生 Thread |
| `closed` | 原生端已核实归档或已不存在 |

| `session_recovery_gate.phase` | 含义 | 能启动什么 |
| --- | --- | --- |
| `open` | 正常 | 按槽位启动 Run 或消息 |
| `blocked` | 一个 Turn 失败、中断或结果未知，记下原因、原 Task 占用和最早一条排队消息 | 什么都不启动，等有权者决定 |
| `retrying` | 队列控制者用 `queue.retryFailed` 重试失败的 Run 一次 | 只启动那个重试 Run |
| `reworking` | 原队列认领的最后一个 Run 已完成，控制者经复核用 `queue.continue` 为同一认领返工 | 只启动那个返工 Run；完成后回到 `awaiting_acceptance` |
| `message_pending` | 重试或恢复后先放行故障时排在最前的那条消息 | 只启动那条消息 |
| `awaiting_acceptance` | 等原 Task 验收通过、原占用被释放 | 普通消息和队列下一项都在等 |

`runtime.session.recovery.resume` 按门里保存的内容决定去处：有指定的执行配置重试时进 `retrying`，有被钉住的原消息时进 `message_pending`，保留了队列认领时进 `awaiting_acceptance`，否则直接 `open`。门的转换由数据库触发器把守（`session_recovery_start_fence`、`session_recovery_run_outcome`），Run 或消息只有在门允许时才能进入 `dispatching`、`running`。

### 创建与续接

1. **预留。** 协调服务先在 PostgreSQL 预留 Session，固定 Role、项目、工作目录、执行者和执行配置。新 Session 的执行配置一律是完全访问加不需要审批（`danger-full-access`、`approvalPolicy: never`，DEC-033）。
2. **创建原生会话。** Codex 调用 `thread/start`，以返回的 Thread 回执为准。Claude 不需要先起进程：适配器自己生成原生 session ID 并写入账本，第一个 Turn 用这个 ID 启动，之后的 Turn 用 `resume` 接续。
3. **续接。** 服务重启或配置修订后，Codex 用当前完整的执行配置调用 `thread/resume`，只有原生回执明确确认完全访问才算生效；Claude 每个 Turn 都带着绑定里的完整配置启动新进程，续接只核对本地绑定。
4. **启动 Turn。** 启动前在同一个 PostgreSQL 事务里检查槽位：已有 `requested`、`dispatching`、`running` 或 `unknown` 的主来源时，不启动第二个。原生“看起来空闲”不能越过数据库里的占用。
5. **没有运行授权的请求不占住 Session。** 一个还没有原生 Turn 的 `requested` Run，如果发起身份对非动态 Session 的静态运行授权已经不存在，下一次 runner 轮询就拒绝派发它，写“Run requester authority is no longer configured”，Session 随即可以处理排队消息。实例排空（drain）、提供方暂停、编排管理准入等一过性的拒绝仍保持 `requested`，不转成失败。

普通消息和业务 Run 共用同一个槽位，轮流启动。协调服务另有**每 Session 一把进程内短锁**，业务 Run 或普通消息开新一轮、人的即时输入和通知包都要先拿它，只覆盖准入与原生发送，不覆盖整个 Turn，详见[第 3 节](#3-即时输入执行中收到的消息怎样处理)。

### 开工前试能力

每个智能体开工前，先配能力，再真试一遍（[DEC-075](../decisions.md#用户已确定的方向)）。四步、缺了怎么选、哪些要使用者点头，规则见 [Leader · 开工前先配能力](../product/leader.md#开工前先配能力)。本节只讲运行时这一侧。

**做到哪了。** 名单、试法、结果、手动试、缺能力不派、轮到时自动试都已实现。还没在带额度的真引擎上跑过；任务页的“开工前”一栏还没有这一项。

**名单（固定五项）。** 合同在 `packages/contracts/src/capabilities.ts`。职责在 `role.yml` 顶层写 `needs`，任务在 `task.create`、`task.update` 写 `needs`，两边合起来算。没写就不查、不试。

| 能力 | 当场出的题 | 怎么判 |
| --- | --- | --- |
| `edit-code` 读写代码 | 改好一个有错的小程序 | 系统用没给过它的数再算一遍 |
| `run-commands` 跑命令 | 跑一个脚本 | 输出对得上 |
| `see-images` 看图 | 图里几个色框，念出指定颜色框里的字 | 字对得上 |
| `open-pages` 打开页面 | 一个只活到试完的本机页面，字要浏览器排过版才出来 | 字对得上，并且页面真的来取过 |
| `ask-in-turn` 当场提问 | 停下来问，拿到答案再接着答 | 收到过提问，并且答案对得上 |

- 题目每次现出，词和数都是随机的；答“我能”不算。
- **当场提问**只指引擎自己的提问（在对话里停下来等答案）。经命令行提决定请求是另一条路，每个席位都有，不在名单里；这一项“没有”不等于这个席位不能问人。
- 打开页面靠业务 skill `seat-browser`。职责没配它，或没给职责打开当场提问，不问引擎就能定，直接记“没有”，出路“补上”写明加哪个。Claude 在会话里没有自己的提问，也没有开关可开，所以这一项的出路没有“补上”，只有换引擎。

**怎么试。** `apps/coordinator/src/capability-trial/`。

- 一次试在正式 Session 之外开一个 Turn：Codex 用不落盘的 Thread，Claude 用 `persistSession: false`。不建 Session、Run、消息，不占任何席位，也不叫醒谁。
- 模型、业务 skill、内置 skill 开关和完全访问都和正式会话一样，这样才试得出真话。工作目录是一个空的临时目录，每次清空；不给 evoLoop 的身份和令牌，也不带项目自己的说明文件。**不碰外面靠题目写明，没有技术封死。** 看图那道题同样：题目写明不许用程序读像素，没有技术拦住。
- 几项一起试，一个 Turn 做完。只有答完了、答错了才算没做成；没做成的换一题再试一次，两次都答错才记“没有”。判代码题限 10 秒，没算完不算答错，记“暂时试不了”。
- 没额度、没登录、限流、断线、超过 6 分钟没答完、服务停了或重启，都记“暂时试不了”，不记“没有”，也不盖掉以前试出来的结果。
- 整个实例同一时间只试一个。实例停着（包括只放统筹一个的时候）或引擎因额度、登录暂停着，就等着，并写明在等什么。
- 停服务时先停掉正在试的，等 Claude 的子进程真的退了才放开实例。强行结束后 2 秒还没退的，记一条日志就退出服务；这时实例跟着数据库连接一起放开，再启动前先看有没有剩下的引擎进程。Codex 没回 `turn/start` 的那一轮，等它的线程报出编号就停。
- 结果没存上（数据库断了一下）先留在内存里，下一轮接着存，不重花额度。没人在做却还开着的那次，每轮开头都收掉，实例停着时也收；收掉之前读出来就是它的结局，不会一直写“正在试”。

**派活时怎么查。** 职责和任务合起来要什么，就看接活的那个会话有没有。没写就不查，派法和以前一样。

| 结果 | 排进会话队伍 | 直接派、开工、开 Run、批量队列领取 |
| --- | --- | --- |
| 样样都有 | 照常 | 照常 |
| 缺一样 | 拒绝 `CAPABILITY_LACKING` | 拒绝 `CAPABILITY_LACKING` |
| 还没试过，或暂时试不了 | 可以排，轮到时自动试 | 拒绝 `CAPABILITY_UNTRIED`，写明先试的命令；批量队列会自动试，缺的那项留在原位，只记进服务日志，不另通知统筹。批量队列里问过问题、得了回答要接着做的，缺能力时不接着做，这个会话排着的消息写明在等什么能力 |

- 拒绝时写明缺什么、为什么、四条路、已经试过样样都有的别的会话，和再试一次的命令。这两种拒绝不记进操作账，补好后用同一个 `operationId` 再发就行。
- 轮到时（会话空下来、前面没有别的）先试，试完才向会话要执行确认，会话这时还没收到任何东西。有，就开始；缺，这一项挂起（`CAPABILITY_LACKING`），统筹收到一次立即通知，后面的接着做。之后每分钟看一次：试出有了，或这份活不再要这项能力，就自己放回队伍；不想做了用 `line.remove` 撤下。急的话手动试出有，再用 `line.resume` 放回去。
- 开始以后、开 Run 以前，引擎、实例版本、模型或 skill 换了，就再试一次才往下走；试的时候等着，没试成、又还没到再试的点，就挂起（`CAPABILITY_UNTRIED`，统筹收到一次立即通知），后面的接着做，试出有了自己放回队伍。挂起的原因写的是当时的情况，现在怎样看 `capability show`。已经在跑的 Run 不打断。
- 到点的每日任务总能排进队伍，缺了也是轮到时挂起，这样统筹只被告诉一次。
- 只查受管会话。派给外部会话、派给具名的人、职责下没有会话的，系统没法试，不查；很早的会话或任务，职责写的不是本项目的职责编号，也没法试，当作不需要。

**“没有”只算一阵子。** 引擎前面有网关时，额度用完网关可能悄悄换别的模型来答，引擎报的仍是请求的那个；换没换只有网关自己的用量记录知道，走没走网关这里也判不准。所以凡是引擎答出来的“没有”，不论走不走网关，都有期限：先算 1 小时，到期自动再试又是“没有”就算 3 小时，连着第三次起一次算一天；手动试的不加长，随时可以试。期限写在 `result.countsUntil`，拒绝的话里也写明。

- 过期后这一项回到“没试过”。有活在等，或有人再派，就自动再试；没有活要它，就不试，不花额度。
- 没配 `seat-browser`、没打开当场提问这类“没有”是从设置里看出来的，不是引擎答的，不过期。
- 只管“没有”。替身比原来的模型能干、试出了“有”，这里发现不了；活会派出去，做不成时按平常的失败处理。`capability show`、`try` 的输出（`note`）和拒绝的话里都写着这一句。

**暂时试不了怎么办。** 这一项留在原位，隔 10、30 分钟再试，连着三次试不成以后一天一次；手动随时可以试；等着的时候，后面不用试的可以先做（`line.begin` 时服务自己核对前面的确实在等再试，否则 `NOT_AT_HEAD`）。没额度或没登录的，只要同一引擎的暂停被放行，或者有一轮正常做完（没额度的要同一个模型），马上再试；连着三次试不成以后，要是上一次就是因为有一轮正常做完才试、还是没成，再做完多少轮都不算数，只认暂停放行。正常停下再起的服务也马上再试；崩溃或被强杀时正在试的那次，重启后收成“暂时试不了”，从那时起重新等（头一次是 10 分钟）。引擎恢复了却没有这些迹象，就等到点，或手动试。同一件连着三次试不成，给统筹发一条消息；同一个引擎、同一个原因只发一次，不按任务和职责各发一遍，引擎好过以后再坏才再发。统筹的会话没准备好不算说过：先看，没好就不发、不留操作记录，下一轮再看，只记一次日志；刚好在发的那一刻关了的，换个操作号再发。消息号按统筹的会话定：同一个会话最多收到一条，服务重启后也一样；事情还没过去就换了统筹，新的那个也收到一条。告诉不成从不影响派活。引擎的版本读不到，就没法试也不计次数：有活在等、连着 10 分钟读不到，也给统筹发一条，读到过以后再坏才再发；服务重启后重新算，可能再说一次。

**结果算谁的。** 按职责、引擎和它的版本、实例版本、模型、skill 与提问开关记住；同职责、同样配置的 Session 共用一份。任何一样变了就回到“没试过”，变回去又认得原来的结果（过期的“没有”除外）。结果只追加：判错了可以手动再试，历史里看得出哪次什么时候变的。

**接口。**

| 接口 | 做什么 |
| --- | --- |
| `GET /api/projects/:projectId/capability-check?roleId=…` 或 `?sessionId=…`，可加 `taskId`，也可以只给 `taskId` | 五项各是 `untried`、`trying`、`has`、`lacks`、`unsure` 哪一种，谁要的，缺什么，四种出路，还有谁能做，试不了的话下次什么时候试（`retry`）。只给 `taskId` 时，看这项任务现在在谁手里：队伍、分派，都没有就看它的职责 |
| `POST /api/projects/:projectId/capability-trials` | 手动试，要 `management` 决定权；同一个 `operationId` 重发不会多试 |
| `GET /api/projects/:projectId/capability-trials`、`/:trialId` | 每次试的结果、轮数和实际用量，新的在前 |

命令行是 `capability show`、`try`、`history`、`trial`，见 [Agent CLI](../development/agent-cli.md#试一试会不会)。表在迁移 203（`capability_trial`、`capability_result`）。要求试、开始试、试完各发一次这个职责的 `object.changed`（[项目事件](project-events.md)），客户端自己重读。

**花费。** 估计一次 1–3 分钟、10–20 万输入 token（多数命中缓存）、1–2 千输出 token。**这是估数，没有在带额度的真引擎上量过**；每次的实际用量记在那次试上。

### Session 队伍

每个常驻业务 Session 可以有一条队伍（`session_line`、`session_line_entry`、`session_line_event`），按 Leader 派发的先后顺序做完一项再接下一项（DEC-045）。它和旧的批量常驻队列（`resident_queue`）是两套机制，后者原样保留。队伍的对象、命令和通知种类见[领域合同 · Session 队伍](contracts.md#session-队伍)，调度板与事件流见[调度板与调度事件流](contracts.md#调度板与调度事件流)，定时直派见[定时直派](contracts.md#定时直派)。工作进入队伍有两条路：Leader 追加；日程到点后按 Leader 的直派名单直接追加（先选空闲的 Session，没有就选队伍最短的，再按名单顺序；只追加，不立即开始，引擎不新建 Session）。下面只写运行时一侧：轮到时做什么、什么时候停下。

**和消息怎样轮流。** 消息和队伍项按到达顺序共用会话。队伍项进入排队或启动阶段后，比它晚到的普通消息等它先走（该项自己的确认请求除外）；这些等待中的消息不挡该项的确认消息，可以派发的消息之间仍按原顺序。两边都不饿死。容量视图（`work acceptance`）把 `lineQueued`（排队中、挂起的项）和 `lineStarting`（正在启动，占用 Session）分开：排队项不会让 Session 判为没空，队伍在开始前写的分派也不算未完成分派。

**项的状态。** 排队中 `queued`、挂起 `suspended`、启动中 `starting`、已开始 `started`、已撤下 `withdrawn`。前三种在 `(project_id, task_id)` 上有部分唯一索引，同一个 Task 不能同时排在两处；已开始的项不占索引，返工可以再排。`session_line.version` 随每次变更递增。

**命令。** 都要 `management` 类别。`line.append` 追加到队尾；`line.move` 只前移或后移一步，不提交整列顺序；`line.remove` 撤下，还没送达的确认请求一并取消（见下文“确认的等待”）；`line.resume` 把挂起的项放回排队。`line.begin`、`line.retry`、`line.advance`、`line.started`、`line.runEnded`、`line.suspend`、`line.withdrawReturned` 记录队伍调度程序的每一步。

**轮到时。** Session 没有未结束的 Run、没有处理中的消息、也没有比这一项更早排队的未处理消息时（因为下文“确认的等待”里排空、引擎没就绪、提供方暂停、会话在忙这几种原因在等的，也算更早；插话结果不明的不算），调度程序对排头一项依次做：

1. `task.assignment.set` 把 Task 分派给这个 Session 的业务身份，并发一条带固定 Task 修订的执行确认请求消息。
2. 等 Session 用 `task.assignment.acknowledge` 确认（`verdict=confirm`、`plan`、`expectedRevisionId`）或退回（`verdict=return`、`missing`）。
3. 确认后 `task.start`，在开始后的修订上再次 `task.assignment.set`，再普通的 `runtime.run.reserve`，记下 Run。

每一步的操作 ID 由“队伍项 + 第几次尝试 + 重试次数”决定，重放安全。动手前先查已发生的事实：分派已是当前修订就不再分派，确认请求消息已在就不再发，确定的 Run ID 已存在就只补记 `line.started`，所以崩溃或丢回复后不会开第二个 Run。Run 结束时写一次 `entry.runEnded`（带 `runState`），下一项才会开始；需要等验收的前后依赖用 `task_dependency` 表达，不是队伍规则。调度程序每轮只读未结束的项（排队、挂起、进行中，以及已开始但还没记 Run 结束的项），历史项不再每 2 秒全部读一遍。

**递给 Claude 的话照原文。** 递过去的话跟写的一样。每个 Claude 进程都从 `startClaude()` 起，由它打开 `verbatimPrompts`。Claude Code 太旧（下限写在 `OLDEST_CLAUDE_CODE`）或报不出版本的，不开始：建 Session、派 Run 以前先问一遍（`unfitEngine`），不行就什么都不记，Session 留在 `reserved`、Run 照原样留着，执行状态的 `faults` 写明是哪一版、要哪一版，换好以后自动接着做；消息留在队列里，写明原因。席位有哪些 skill、工作目录的 `CLAUDE.md` 照旧随话带到，`scripts/claude-conformance.mjs` 里有必过的检查守着，换 Claude Code 版本以前先跑它。

**发给 Session 的文字。** 执行确认请求和 Run 指令由 `apps/coordinator/src/session-line/dispatch-text.ts` 生成，Claude 与 Codex 共用。两段文字都不写 Task 修订号：开 Run 时派发会生成一个新修订，Run 绑定的是它；确认请求让执行者读当前修订（`revision.id`）填 `expectedRevisionId`，Run 指令写“以本 Run 交接信息里的 `taskRevisionId` 为准”。**返工项**（`source=rework`）的两段文字都写明“返工”、针对的交付编号、观察编号、观察者与结果，并引用观察的 `evidence` 与 `reason` 原文；放不下时截断（Run 指令总长不超过 `runtime.run.reserve` 的 4000 字上限），并给出读全文的命令（`evoloop task TASK --project PROJECT`，在 `observations` 里找编号）；观察读不到时仍写“返工”和读法。普通项不出现返工字样。

**直接分派的通知。** 不经队伍、直接 `task.assignment.set` 给一个会话时，系统在同一事务里写一条分派通知（普通会话消息，`operationId` 是派活命令的），文字由 `packages/core/src/session-assignments/notice.ts` 生成，和队伍的确认请求一样不写修订号。对方在这一轮里确认、动手、交付，不开 Run；要按 Run 做，用 `line.append`。没有 Run 的交付被退回时，系统不会自动排返工，要重新派，重派会再通知一次。通知没送到前分派或任务变了，就作废（见[合同](contracts.md#具体承接与职责分开)），送出前准入检查也会认出过时的通知，以 `ASSIGNMENT_NOTICE_STALE` 取消、不送。限流退回等重发的通知，对方已经确认的，免“分派版本是不是通知那一版”这一条（确认会让版本加一），别的照查；没确认、版本又变了，说明中间重派过，由新的那条去问，旧的不送。通知因派的人的执行设定（`EXECUTION_PROFILE_NOT_ALLOWED:`）或额度（`MESSAGE_BUDGET_EXHAUSTED:`）卡住时，不挡同一会话后面的消息。席位换主会话时，分派通知和分派一起留在原会话；真人按停以后的分派通知不算“接着做”，不解除停止。

**确认的等待。** 等待确认时：

- 不带结论的普通 `task.assignment.acknowledge` 被拒（`CONFIRMATION_VERDICT_REQUIRED`）。
- 确认请求消息失败、被取消或受阻，挂起为 `MESSAGE_UNDELIVERED`；但 `blockedReason` 表示会自行放开的，队伍项继续等：排空（`DRAINING`）、引擎还没就绪（`RUNTIME_NOT_READY`、`NATIVE_STARTS_UNAVAILABLE`）、提供方暂停（`PROVIDER_HELD`）、会话在忙别的（`SESSION_BUSY`、`SESSION_INPUT_BUSY`）、限流（`RATE_LIMITED`），还有 `RECOVERY_BLOCKED`（放行或自动恢复后送出）。所以发版时轮到的那一项不会被挂起，解除排空后接着走。
- 两个期限互不相同：请求已送到智能体手里后，从送达那一刻（消息最后一次更新，且不早于进入确认步）起算 1 小时没有确认，挂起为 `CONFIRMATION_TIMEOUT`；请求仍排在智能体正处理的另一条输入后面（消息还是 `queued`，含 `SESSION_INPUT_BUSY`）时这一小时不走，改从进入确认步起算 6 小时，到了挂起为 `CONFIRMATION_NOT_DELIVERED`。提供方暂停（额度用完常常停几小时到两天）和实例排空的时间不算进这 6 小时。到点时拦着它的不是会话手上的活（例如会话停着没放行），挂起为 `MESSAGE_UNDELIVERED`，理由里写原来那句。
- 引擎说这个会话上还有一轮在跑，也记成 `SESSION_BUSY`：先说的话保住自己的位置，确认请求接着等。
- `task.start` 前要求确认里的 `expectedRevisionId` 等于 Task 当前修订，否则不开始，挂起为 `CONFIRMATION_STALE`（数据库守卫同样拒绝，`LINE_CONFIRMATION_STALE`）。开 Run 前对已开始和未开始的 Task 同样复核，队伍自己的 `task.start` 产生的新修订不算改动。
- `line.resume` 开始第 2 次尝试时，同一事务把第 1 次仍为 `queued` 的确认请求改为 `cancelled`，原因以 `SESSION_LINE_ATTEMPT_SUPERSEDED` 开头，并在 `entry.resumed` 事件里记下该消息；新尝试另发自己的确认请求。
- 队伍项撤下时（`line.remove`、`line.withdrawReturned`，以及经前者执行的 `schedule.directEntry.withdraw`），同一事务把它仍为 `queued` 的确认请求改为 `cancelled`，原因以 `SESSION_LINE_ENTRY_WITHDRAWN` 开头，并在 `entry.removed` 或 `entry.returned` 事件的 `cancelledMessage` 里记下该消息；已离开排队的请求不动，此时该字段为空。
- 旧版本撤下队伍项时没有取消请求，留下的消息由消息泵收尾：收尾模式结束后、开始新轮次之前，准入检查认出这条消息是已撤下项的确认请求（含更早一次尝试的），就以同一原因取消，不送达，后面的消息照常按顺序送出。同一 Task 的其他消息不受影响。

**重试与挂起。** 被拒的结果会记进操作记录，同一操作 ID 重放只会拿回同一个拒绝，所以：

| 拒绝 | 队伍怎样做 |
| --- | --- |
| “还在忙”：`SESSION_BUSY`、`SESSION_MESSAGE_BUSY`、`VERSION_CONFLICT` | `line.retry` 登记一组新的操作 ID 再试，退避从 2 秒起每次加倍、上限 1 分钟；同一步最多重试 5 次，超过挂起为 `RETRY_LIMIT`（写明最后一次拒绝的原因），不会每次轮询都写一条 `entry.retried` |
| 恢复门拦住（`RECOVERY_BLOCKED`） | 门不会自己打开，不重试，直接挂起 |
| 其他拒绝：依据待复核、授权缺失、没有业务身份，或同一 Role 的多个 Session 里这个 Session 没有自己的身份配置 | 在写任何 assignment、确认请求或 Run 之前挂起并写明原因（点名该 Session），后面的项照常往前走 |
| 执行者退回确认 | 这一项撤出队伍，Task 保持未开始、回到作者那里，写 `entry.returned` |

挂起写一条 `entry.suspended`（立即级通知 `line_entry_suspended`），退回写 `entry.returned`（汇总级通知 `line_confirmation_returned`），事件进入有序的 `session_line_event`。确认消息的接收者只取该 Session 自己的签署身份，不按 Role 猜，见[运行接线手册](../development/runtime-operations.md)。没有为该项预留 Run 时，停在 start 步骤的项也可以撤下。

**防止绕过与重复开工。**

- 排队、挂起或启动中的 Task，在 `task.start`、`runtime.run.reserve`、`task.assignment.set` 与 `task.assignment.release` 上被拒（`QUEUED_IN_SESSION_LINE`）。直接分派以后再排进队伍：通知在送出前被取消，只等队伍的确认请求，对方只被叫醒一次。在常驻队列里排着的任务直接分派时不发通知，免得对方先动手、又被队列认领。例外只有这一项自己登记的操作 ID（开始前的分派、开始 Task、开始后的分派、预留 Run），且只在“启动中”有效，在自己的步骤里豁免。要另行安排，先撤下。
- **控制者不排进自己的 Session。** 追加前按确认消息接收者的同一套解析取 Session 的业务身份（Session 自己的 `runtime.materialCli` 精确条目优先，Role 级只在唯一 Session 时使用），与队伍控制者比较；相等时拒绝为 `SELF_SESSION_LINE_FORBIDDEN`（“自己的 Task 直接执行，不经队伍”），不写队伍、分派、确认消息、assignment 或 Run。`runtime_session.actor_id`（创建者）不是业务身份：同一个身份可以创建别人的正常开发 Session，Leader 自己的 Session 也可能由 `target-owner` 创建。定时直派用同一判据，遇到这样的候选 Session 不追加，按现有规则退回 Leader，分发记录写 `NOT_AVAILABLE:CONTROLLER_SESSION`。
- **交付后不再从外部开一轮。** 当前 Task 修订已有未取代的 Delivery，或已有 `requested`、`dispatching`、`running`、`unknown`、`completed` 的 Run 时，`line.append`、`task.assignment.set` 和外部的 `runtime.run.reserve` 都被拒，不写队伍项、assignment、确认消息或 Run。有 Delivery 或 Run 还在进行时返回 `TASK_ALREADY_DELIVERED`，消息带 Task 修订及原 Delivery、Run 引用。进行中的 Task 只有一个 `completed` 的 Run、还没有 Delivery 时返回 `RUN_COMPLETED_UNDELIVERED`：消息写“Run 已完成、还没有交付记录”，并点名由原承担者（该 Run 的固定接收者）用 `delivery.record` 带这个 `runId` 补记；Run 有签名提交在封存、被挡下，或是受管 Run 时，消息改说这件事。Run 是按请求停下的（引用它的交付会被拒为 `RUN_STOPPED`）或是评价尝试的 Run 时，消息不指向补记，改说重做的路：有决定权的人 `task.reopen` 再 `task.start`，开新 Run 签名提交（评价尝试另可开下一次尝试）。此时迟到的 `ordinary.submit` 也返回同一个码和说法，不再是 `RUN_NOT_ACTIVE`。补记的来源核对见[合同](contracts.md)的 `delivery.record`。`failed`、`interrupted` 且没有 Delivery 的 Run 仍可正常重试。声明的消费者对最新 Delivery 记录 `failed` 或 `notUsed` 后，服务端只为原 Delivery 建一条 `source=rework` 队伍项；只有该项登记的精确内部操作可继续，外部三个入口仍拒绝，完成后必须产生新 Delivery。冻结评价尝试和已核对固定答复的 Task 问答续轮保留各自的受控路径（迁移 113）。

**读取。** `GET /api/projects/:projectId/session-lines`（队伍与排队项）、`/session-lines/events?after=&limit=&sessionId=`（有序事件）。调度板（`work board`）的快照与事件流覆盖通知、任务、消息、验收四类，三项指标（进队等待、Session 空转、新情况纳入时间）由事件算出；只读测量脚本是 `scripts/scheduling-metrics.mjs`，用法见[调度测量](../development/scheduling-metrics.md)。

### 停止

停止请求和实际停止是两件事。Codex 调用 `turn/interrupt` 后继续等最终的 `turn/completed`；Claude 向本 Turn 的进程发中断，10 秒内没有回应就终止它。停止请求已收到，不等于工作已经停下，也不等于副作用没有发生。Codex 停下一轮，不停那一轮开的命令；自己开的会话由服务停掉它们，停干净才开下一轮（[自己开的会话](own-sessions.md)第 8 节），团队席位的会话还没有这一步。消息 Turn 另有中断、人工停止与启动前预检三条路径（`session_message_processing` 的中断请求、`session_message_manual_stop_evidence` 和 `_preflight`）。

**请求停止一个 Run（DEC-043）。** 业务 Run 的范围变了、不再需要时，有 Session 类别与 Session 决定权、且持有该 Session 精确执行授权的身份提交 `runtime.run.stop`（带 Run 的当前版本和理由）。它只在 Run 上记一个**停止标记**（时间、理由、请求人，写入后不能改也不能撤），不新增 Run 状态。按 Run 当时的状态处理、拒绝码与提交规则见[领域合同 · 请求停止一个 Run](contracts.md#请求停止一个-run)。运行时一侧要知道的是：

- 还是 `requested` 的直接判失败、不再派发；已有 Turn 的沿用中断路径，由 runner 调适配器中断，终态仍以运行时观察为准；正处于 `dispatching`、还没有 Turn 的不判失败（原生启动可能已经发出），标记保留，Turn 一绑定就中断。`runtime.run.stop` 之后撤回的派发直接判为失败，不再回到 `requested`；`beginDispatch` 与预检续接也拒绝已停止的 Run。
- 同一事务里：已签但未封存（`submitted`、`blocked`）的提交意图作废为 `rejected: RUN_STOPPED`；该 Session 里与这个 Task 相关、还在排队的消息标成“被取代”（`superseded_at`）。消息本身仍由发送人决定取消或重发；被取代的消息在选取与准入时都被排除，发送人取消或确认后才重新可投递。
- 此后数据库触发器拒绝任何引用该 Run 的新提交和交付，也拒绝在这个 Task 上还有未结束的已停止 Run 时不带 Run 的交付。已作废的意图对原操作 ID 重放和新操作 ID 都返回同一个 `RUN_STOPPED`；封存者遇到已停止的 Run 一律不封存。
- 已停止 Run 的失败或中断**不关恢复门**（门原本开着就保持开着），也不产生“结束未提交”“提交受阻”这两类 Leader 通知，只留一条 `run.stopRequested` 运行事件。Run 终态之后，同一个 Session 立刻能接新的 Run，Task 也可以重开、修订、重新派发。工作索引不把已按请求停止的 Run 显示成待返工（阶段回到等待下一个 Run，Run 带 `stopped`）。
- 已停止的 Run 先成为 `unknown`、之后读回为 `interrupted`、`failed` 或 `completed` 时，被它关闭的恢复门自动打开（只开这一道门，队列认领持有的门不动）。已停止的 Run 若持有队列认领，失败或中断照常关门，由队列的重试决定处理。

**停止之后恢复门等什么。** 门等待的下一条消息不会是被取代而未确认的消息：Run 变 `unknown` 时选下一条会跳过它；叫停核实后门若仍指向这样的消息，直接完全打开而不是进入 `message_pending`；门（`message_pending`）所等的消息被发送者取消时，门释放为 `open`（持有队列认领的门回到 `awaiting_acceptance`）；仍为 `blocked` 的门保留指向，由恢复决定点名并清掉已取消的那条。

**已停止、处于 unknown、从未发出 `turn/start` 的 Run。** 预检证明未审时保持 `unknown`（证据没审过，不能断定回合没有开始），门保持关闭。审阅者用现有的 `approvePreTurnContinuation` 给出结论时，对已停止的 Run 它的含义是“证据属实、回合从未开始、Run 结束”而不是“继续”：同一事务先记审阅（证明变 approved，事件 `run.reviewed`），再把 Run 判为 `failed`，按核实后重开门的规则打开门，Session 可以接新的 Run，原生启动不会再发出。这里校验的是原操作、版本、证明与关闭中的门，不再要求 Session 配置仍可继续。证明已被批准但启动未发出的已停止 Run，`claimPreTurnContinuation` 同样把它判为 `failed`，不再每轮重试。未停止 Run 的批准与续接不变。

### 失败、恢复门与恢复

任何 Run 或消息的 Turn 失败、中断或结果未知，都在同一事务里把恢复门改成 `blocked`，并保存原因、原来的 Task 占用和最早一条排队消息（唯一的例外是[模型服务暂时没有容量](#模型服务暂时没有容量)的消息，它回到队列，不关门）。门关上以后等人放行，系统自己开的只有四种：模型服务没有容量关的；[Codex 子进程断开打断的](#被子进程断开打断的会话自动放开)；关门的那条消息后来读到是做完了的；关门的那条消息证实没有跑起来的。后两种见[结果清楚了，门自己开](#结果清楚了门自己开)。结果一直不明的，不自动打开：

- 结果未知时，只按原 Run 或原消息的 ID 回读原生历史。查不到不等于没发生，保持 `unknown`，不换 ID 重发。通用的派发对账顺序见[领域合同 · Coordinator](contracts.md#coordinator派发对账与恢复)和[架构总览的恢复图](overview.md#派发结果未知先对账再决定)。
- 已确认失败的 Run，只能由登记的队列控制者用 `queue.retryFailed` 重试一次，并消耗同一队列预算。重试完成后先放行故障时排在最前的那条消息（`message_pending`）；之后 Session 仍要等原 Task 验收通过、原占用被释放（`awaiting_acceptance`），才启动下一个 Turn，普通消息和队列下一项都在等，避免在没验收的结果上继续堆新工作。
- 其他情况由有权者显式执行 `runtime.session.recovery.resume`。

**预检失败不关门。** Run 在发出前就失败（`requested → failed`，没有原生 Turn、没有队列认领、门是 `open`）时，模型从未启动，没有未决的事，门保持 `open`：排队的消息照常启动，下一个 Run 照常预留，不需要 resume。原生拒绝（发出之后）、结果未知、已有原生 Turn 的失败、已在认领中的 Run 仍然关门，须显式 resume。可重复的受控验收：对一次性 PostgreSQL（做法见[磁盘回收与测试实例约定](../development/local-run.md#磁盘回收与测试实例约定)）运行 `TEST_DATABASE_URL=… node --import tsx scripts/ops/preflight-gate-acceptance.ts [--out FILE]`，它用真实服务、迁移和消息泵（只有原生运行时是脚本化的）依次构造“预检失败后排队消息自动继续”和“真实失败仍关门、显式 resume 后继续”，输出 Run、消息、恢复门的前后版本和各命令回执；不接触正式实例，也不需要在生产里加测试后门。

#### 原生失败类别

Turn 失败时，适配器把原生错误归为 `quota_exhausted`（额度或余额，HTTP 402）、`authentication_failed`、`context_window_exceeded`、`connection_lost`、`provider_unavailable`、`rate_limited` 等。消息失败记在 `session_message_processing.failure_category`，Run 失败记在 `runtime_run.failure_category`，都随恢复门读出。工作台把它们归为四类显示：额度或鉴权（运行受阻，需账户使用者充值或重新授权）、上下文超长、连接中断、其他。消息还有一个不是原生错误的类别 `never_started`：协调器核对原生历史，证实已绑定（或回执丢失）的 Turn 从未启动时写入，保留原 Turn 编号，不重发；消息详情和恢复说明显示“历史已证实未启动”，不归入任何原生错误类。引擎在开始以前当场拒绝的，记 `refused_at_start`，也不是原生错误类，没有原生 Turn；续接会话被拒、试满次数的不记它。这两个类别都表示“没有跑起来”，恢复门照[结果清楚了，门自己开](#结果清楚了门自己开)办；页面和消息里不写出这两个代号。

分类只认结构化事实：

| 运行时 | 认什么 |
| --- | --- |
| Codex | `codexErrorInfo` 的变体（`usageLimitExceeded`、`unauthorized`、各变体带的 `httpStatusCode`）；JSON 包里的 `status` 与错误 `type`、`code`（如 `insufficient_quota`）；**单独成行**的 “402 Payment Required”“401 Unauthorized” 这类状态行 |
| Claude | SDK 的错误类和 `api_error_status`（数字） |

文字里任何位置出现的 “401”“402” 不算状态（例如限流提示里的 “Requested 401.”、请求编号里的 402）。429 先于额度关键词判断，只有提供方用 `insufficient_quota` 之类的代码明说余额用尽才算额度。Codex 客户端会把网关的任何 429 都标成 `usageLimitExceeded`，所以这个标记有一个例外：没有额度代码、而提供方自己的话说的是“is at capacity”或“is overloaded”时，归为 `rate_limited`，句子里的“try again at …”是网关的退避时间，不当作额度恢复时间；403 是“请求被拒绝”，不触发暂停。

#### 模型服务暂时没有容量

`rate_limited` 和 `provider_unavailable` 说的是“现在不行”，跟账户无关，不开暂停。

- **消息。** Turn 以这两类失败时，消息用原来的编号回到 `queued`，`retry_at` 写下次发送时间，`blocked_reason` 以 `RATE_LIMITED:` 开头写明第几次；不关恢复门。等待依次是 30 秒、1、2、5、10、15、30、30、60、60、60、60 分钟，共 12 次、约六小时，之后照常失败并关门。被拒的那次处理整行存进 `session_message_rate_limited_attempt`。再次发送时正文前多一句说明：上一轮因为没有容量中断，已经做过的部分不要重做。等待期间这条消息仍占着队首，后面的消息、新的 Run 和验收派发一起等。这段等待不算会话卡住；它若是会话队伍的执行确认请求，条目也照常等着，不挂起。
- **不重发的情况。** 处理已标为结果未知、有人叫停、由即时输入直接启动、或留有恢复被拒记录的，照常失败。Task Run 不自动重跑，它的 Leader 照常收到失败通知。
- **门自动打开。** 因这两类失败而关上的门（Run，或重试用完的消息），2 分钟后由 `system:provider-recovery` 提交普通的 `runtime.session.recovery.resume` 打开，留一条恢复决定。只管这个功能装上以后关的门（起点记在 `provider_recovery_start`），更早关的留给人。过了该开的时间 3 分钟还没开成（放行被拒，或者引擎没接上），会话的说明改成“上次因模型服务没有容量停住了，到点没自己恢复，要放行”，`canRelease` 为 true，人放得了。队列认领里的门不动，仍走 `queue.retryFailed`。

#### 结果清楚了，门自己开

前两种只管**消息**关的门，不管 Run；第三种两样都管。只开门，不重发那条消息，不重跑那个 Run（[DEC-081](../decisions.md#用户已确定的方向)）。

| 关门的那条消息 | 怎样认 | 什么时候开 |
| --- | --- | --- |
| 先是结果不明，后来读到做完了 | 处理记录是 `completed` | 下一轮就开 |
| 证实没有跑起来 | 处理记录是 `failed`，类别是 `never_started` 或 `refused_at_start` | 从第一次关门算起满 5 分钟 |
| 额度用完，之后会话换成了别的账号的模型 | 处理记录或 Run 是 `failed`，类别是 `quota_exhausted`；那一轮开始以后存了新的执行配置，而且新模型的账号跟没额度的不是同一个 | 下一轮就开；跑着的时候换的，从那一轮失败、门关上算起；新账号也停着的，等它放行。换一次只开一次 |

- **这几种照旧等人。** 结果还不明的；原 Thread 被别的程序占着的（消息还是 `unknown`，存着 `preTurnProof`：这份证明是给人核对的，核对后是把原来那条接着送，不是只开门，见[宿主失联](#宿主失联)）；续接会话被拒、试满次数的；有人叫停过那一轮的；队列认领着的；提供方暂停着的；模型设置没确认的；24 小时以前关的（换了账号的，从换和关门里晚的那个算 24 小时）。
- **没有跑起来的，一小时最多自己开两次。** 按会话数，从这次关门往前数一小时，数的是库里的恢复决定，服务重启不清零。第三次留给人，照常报出来。做完了的不算在里面。
- **怎样开。** `ProviderRecoveryPump` 每 30 秒看一次，由 `system:provider-recovery` 提交普通的 `runtime.session.recovery.resume`，留一条恢复决定。去处和人放行一样。命令被拒（会话正忙、有人同时放行了）不算一次，下一轮再看；同一扇门，日志只记一次。
- **发消息的会话会知道。** 没有跑起来的消息，若记着是从某个就绪的团队 Session 发出的，系统给那个 Session 发一条普通消息：这条没有跑，也没有重发，需要的话请重发。一条只说一次（编号由原消息算出来），只说 24 小时以内的，不发给人。认发送方的办法和[被子进程断开打断的](#被子进程断开打断的会话自动放开)一样。
- **等着的时候。** 会话的说明写“会自动恢复”，`canRelease` 为 false。该开的时候过了 3 分钟还没开成，就写“要放行”，`canRelease` 为 true。先是结果不明、后来读到做完了的，读门的接口给的 `causeState` 是 `completed`，不再是 `unknown`（库里存的还是关门那一刻的）；留给人的那几种，人也就放行得了。
- **同一份条件。** 哪些门系统自己开、几点开，只写在 `packages/adapter-postgres/src/provider-recovery.ts` 的 `selfOpeningGateSql`，开门的和写说明的都读它。没有容量的那一种也在里面。

#### 提供方暂停

消息 Turn 或 Task Run 以 `quota_exhausted` 或 `authentication_failed` 失败时，开一条 `runtime_provider_hold`，用得上它的 Session 都先停下，因为它们会以同样原因失败。停多大看是哪一种：

| 失败的原因 | 停谁 |
|---|---|
| 登录失效 | 整个提供方（Codex 或 Claude）的 Session |
| 额度用完 | 同一个提供方里用同一个账号的 Session。一个引擎经过网关可以用到几个账号的模型，别的账号照样答得出 |

账号是模型名里斜杠前面那一段（`kimi-code/kimi-for-coding` 是 `kimi-code`）。没有斜杠的、没写模型的，都算引擎自己的账号，所以没有网关的实例和以前一样，一停就是整个提供方。记的是**失败那一轮**用的模型，不是会话现在的；换模型以前引擎要先让旧模型整理前面的话，那一步没额度，算旧模型的账号：往前找最近一轮不是停在这一步的，用它的模型。一个 Session 停不停，看它**下一轮**要用的模型；上一轮停在整理这一步、之后又没人再选过的，下一轮还得先整理，所以也被旧账号的暂停停着。每个账号至多一条生效的暂停，登录失效也至多一条，几条可以同时在。都压在一个 Session 上时，先说登录失效。哪条暂停停住哪些 Session，只由数据库的视图 `session_provider_hold` 回答，各处都问它。迁移 232 以前打开的暂停没有记账号，到放行为止照旧停整个提供方。


- **暂停期间。** 被它停住的 Session 的新 Run 预留与新消息启动一律在启动检查处被拒（`PROVIDER_HELD`）：消息保持排队并写明阻塞原因，Run 保持 `requested`（`beginDispatch` 被拒后什么也不保存），都不失败、不逐个关恢复门。被暂停拒绝的命令不写入操作日志（`WorkflowService.execute` 直接抛出，不保存为“已拒绝”的结果），所以带固定操作编号的常驻队列认领、编排派发和 Session 队伍的步骤在放行后用同一个编号重新判定，而不是永远重放那次拒绝；这些泵在暂停期间只是等待，不记日志、不挂起条目。其他账号、其他提供方与其他失败类别不受影响。
- **即时输入。** 暂停期间 Session 空闲时不能直启（能力查询答 `PROVIDER_HELD`，提交被拒），文字改存为普通排队消息，放行后按顺序处理；补入正在运行的 Turn 不受影响。
- **自动试调。** 额度类暂停记下提供方给的恢复时间（`quota_reset_at`），到时间后再过 1 分钟，协调服务（`provider-recovery/pump.ts`）自己发一次最小请求：用失败那一轮的模型（以前的暂停没记，用触发它的那个 Session 的），在空目录里开一个临时只读会话，不属于任何 Session，也不留历史。通了就以 `system:provider-recovery` 提交下面那条普通放行；没通或问不到，暂停保留，按 5、10、20、30、60、60、120、120、240、240、240 分钟顺延，提供方给了更晚的恢复时间就等到那时。没给恢复时间的，30 分钟后试第一次；自动放行后一小时内又用完的，至少等 30 分钟；连续两次都这样，说明最小请求能通而真实工作不行，第三条暂停起不再自动试调，只等人放行，人放行后重新计数。一条暂停最多试 12 次，次数在发请求前就记上，用完后只等人。每次的时间、模型和结果在 `runtime_provider_hold_probe`，暂停列表带 `nextProbeAt`、`probeAttempts` 和 `lastProbe`。最近一次试调答的是鉴权失败，暂停就改记成鉴权失败（`category` 和 `reason` 一起换），等待原因、暂停列表和网页横幅从这时起说登录失效；已经发出去的告警和告诉统筹的那句不改，各补一句要先重新登录，一条暂停只补一次。又答额度用完就换回来，换回来不另说。换了以后照样接着试，登录修好了会自己放行；停的还是原来那些 Session，别的账号自己答出登录失效时，另开一条停整个提供方的。一开始就是鉴权失败的不试调；排空期间、没有写入租约或运行时未就绪时也不试。
- **放行。** 人随时可以放行，不必等试调。额度恢复后，复核者提交一次 `runtime.providerHold.release`，必须带暂停编号 `holdId`；暂停被放行后又新开的暂停编号不同，旧命令被拒（`PROVIDER_HOLD_CHANGED`），不会放掉没人看过的新暂停。放行只解除 `holdId` 那一条，并把它停着的、被该类失败（消息或 Run）关闭的各 Session 的恢复门逐个经审计过的恢复路径放行，每个 Session 各留一条恢复决定。下一轮要靠原来的模型先整理、而那个模型的账号被另一条暂停停着的 Session，门先不开，也不记进 `skipped`，等那一条放行时开：它只靠门关着停住，现在开了，排着的那句送过去还会再失败一次。别的被两条暂停停着的 Session 照常开门，话由另一条暂停拦着。每个 Session 的恢复在各自的保存点里执行，任何错误（含数据库错误）只记入该 Session 的 `release_summary.skipped` 并保持关闭，不让整次放行回滚；带未释放队列认领、必须显式重试的 Run 也记入 `skipped`，由各自的决定处理。列表读取之后才被该类失败关闭的门，放行前再读一次（最多三轮）补上。
- **放行后仍被挡住的会话。** 记进 `skipped` 的会话恢复门还关着，消息照样排队，但暂停已经解除，暂停的告警也发了“已放行”。额度类失败关上的这种门由告警泵单独告诉运营值守，一段一条（门关上一次算一段），门打开后再发一条恢复（[运行文档](../development/runtime-operations.md#工作台之外的告警task-5da8b6d9迁移-110)，`session_quota_block`）。
- **停久了，告诉统筹。** 排着的工作在暂停期间只是等，不挂起，也就不另发通知。所以同一条暂停满 1 小时还没放行，`provider-recovery/pump.ts` 发给统筹会话一句：哪家（只停一个账号的，写明是哪个模型的账号）、额度用完还是登录失效、从几点停的、在等它的几件活和几句话、几点自己再试；不会再自己试的，写明要有人放行；登录失效的，不管还会不会自己试，都写明先重新登录。说的时候还是额度用完、后来才试出登录也失效的，再补一句要先重新登录，只补一次；那句已经写了登录的不补。放行满 5 分钟又没再停，再说一句恢复了，一共停了多久，停下那一刻正在做的不会自己重做；中间放开又马上停的，算在一起说。统筹会话自己也被这条停着时读不到，只在恢复以后说一句（同一个引擎、用别的账号的，照样当时就说），放行超过 1 小时就不补了。这条暂停的告警（`hold:<编号>`）送没送到，这几句都照说：送到不等于有人看了。这几条消息的编号由暂停编号推出，重启不会重发；没有统筹会话时记一行日志。
- **换到没停的账号。** 人自己开的会话没额度了，换一个别的账号的模型，因为额度关上的门当时就打开，排着的话接着送（[自己开的会话](own-sessions.md)）。团队的会话用执行配置命令换的，下一轮也不再被这条暂停停着，门由系统在下一轮检查时打开（[结果清楚了，门自己开](#结果清楚了门自己开)），所以换完（跑着的时候换的，从门关上算起）3 分钟以内不发 `session_quota_block`。
- **读取。** `GET /api/projects/:id/runtime/provider-holds`。每条带 `account`（空的停整个提供方，空字符串是引擎自己的账号）和 `model`（失败那一轮用的）。工作台的“运行受阻”横幅列出受影响的会话，恢复面板对消息和 Run 失败都显示四类说明；读不到暂停列表时写“暂时读不到，这不表示没有暂停”，并把服务端 5xx 与连接中断分开说明。

### 宿主失联

服务的 HTTP 能访问，不代表受管运行时在线。操作步骤见 [Agent CLI 的宿主恢复](../development/agent-cli.md#受管宿主失联与原会话恢复)与项目技能 `.agents/skills/evoloop-workflow/references/owned-runtime-recovery.md`。

| 情况 | 怎样判断 | 系统怎样继续 |
| --- | --- | --- |
| 运行时连接丢失 | 原生子进程退出或连接断开；协调服务保留首次丢失与确认退出两条诊断 | Codex 子进程的退出已被观察到时，协调服务自己恢复（见下）。其他情况、或自动恢复停止后：有权者请求 `runtime.recover` 重建连接，再按原 Run 的 Turn 历史和完成时间用 `runtime.reconcile` 对账。离线时不能把数据库里的 `running` 直接结算。 |
| 原 Thread 被其他宿主占用 | `thread/resume` 明确返回同一 Thread 的 `-32600 active writer`，且还没有调用 `turn/start` | 在原 Run 或消息处理上保存 `preTurnProof`（证明这次确实还没发出 Turn 的凭证），恢复门保持 `blocked`。确认原 Thread 的写入权已交还后，复核者调用 `pre-turn-continue`，在**原 Thread** 上继续，不新建 Session。 |
| Codex 拒绝恢复仍加载着的线程 | 子进程没退出、仍报告就绪，但普通消息开始前的 `thread/resume` 返回 `-32600`（`server_rejected`），且不是“已有活跃写入者” | 同一操作退避重试，必要时换一次子进程（见下）。 |
| 原生结果未知 | 发送后回包丢失、超时，或历史读不到（消息的一轮开始不到两分钟的先等，见[刚送出去的先等两分钟](codex-integration.md)） | 保留原操作 ID 与占用，只读对账；不重放提示或消息。 |

**Codex 子进程退出后的自动恢复。** `RuntimeRunner` 在下面全部成立时自己恢复，复用 `reopen()`（先证明旧子进程已退出，只替换失去连接的提供方，另一提供方正在跑的 Turn 不受影响）：

- **只在证据已证实时。** 断开的只是 Codex 运行时（只驱动 Claude，或 Claude 一方断开，不自动恢复），并且最近一条子进程诊断是 `exitObserved:true` 且不是 `adapter_closed`。断开后最多等 30 秒看退出是否被观察到；没观察到就不恢复（旧子进程可能还活着），`status().error` 写明“没有观察到旧子进程已退出”，`autoRecover.state` 为 `no_exit_evidence`，仍要有权者显式恢复。
- **退避与上限。** 第 1、2、3 次分别在 5 秒、30 秒、2 分钟后尝试；30 分钟窗口内最多 3 次。第 3 次也失败（或新子进程起不来）就停止，`autoRecover.state` 为 `exhausted`，`status().error` 写“自动恢复已尝试 3 次仍未成功，已停止，需要检查后显式恢复”，`autoRecover.lastError` 留最后一次失败原因的前 200 个字符。有权者显式 `runtime.recover` 随时有效，并让还没到点的自动恢复让位。审批回执失败等其他不可用原因不触发自动恢复。
- **开关。** 协调服务启动时默认打开；环境变量 `EVOLOOP_RUNTIME_AUTO_RECOVER=off` 关闭（`autoRecover.state` 为 `disabled`）。`RuntimeRunner` 自身默认关闭，只有协调服务的装配处（`apps/coordinator/src/main.ts`）打开，所以测试或工具里构造的 runner 不会自己拉起子进程。不需要改私有配置。
- **在途消息。** 恢复只开新子进程，不启动任何 Turn、不创建任何东西，所以不会重放。在途消息 Turn 由消息泵读回**原 Thread 的原 Turn**：终态明确就按现有规则结算，读回是中断的，门关上后由下面一节自动放开；不明确，或送出去满两分钟还读不回，就记 `unknown`、关闭该 Session 的恢复门，仍由有权者 resume。结果不明的门不自动放开，因为那等于替人判断“这条消息到底发出去没有”。后来读回来、结果清楚了，照[结果清楚了，门自己开](#结果清楚了门自己开)办。
- **状态。** `GET /api/projects/{id}/runtime` 带 `autoRecover`：`state`（`disabled|idle|waiting_for_exit|scheduled|recovering|exhausted|no_exit_evidence`）、`attempts`、`maxAttempts`、`nextAttemptAtUtc`、`lastError`、`reason`。

#### 被子进程断开打断的会话自动放开

Codex 的所有 Session 共用一个 App Server 子进程。子进程断开时，正在跑的每一轮都被打断；读回原轮次后结果明确是“中断”，门照常关上。下面说系统怎样自己把这些门放开，什么情况留给人，以及谁会被告知。

- **断开原因分几类。** `process_exited`、`stdout_closed`、`stdin_error`：子进程或管道自己没了。`line_limit`：一行超过本侧上限（`maxLineBytes`），本侧切断连接并结束子进程；子进程没有违反协议，JSON-RPC 不限行长。`protocol_error`：子进程真的发错了东西（不是 JSON、不是对象、方法或回包编号不合法、回包缺结果），或本侧观察者拒绝（审批证据不可用等）。前四类系统自己恢复（`RECOVERABLE_CHILD_LOSSES`，视图里同一份名单，有测试核对）；`protocol_error` 不自动放开。
- **记下谁在途。** 子进程首次丢失的诊断入库时，触发器给当时在途的每条消息和 Run 记一条执行中断关注（`session_attention`，`cause=connection_unavailable`，迁移 152）。迁移 214 起同时记下断开原因 `loss_reason` 和哪个子进程 `loss_start_id`。更早的记录没有原因，它们关的门照旧留给人。
- **什么样的门系统自己开。** 视图 `child_loss_recoverable_gate` 列出：门关着，关它的正是断开时在途的那条消息或 Run；断开原因可恢复；被打断的是断开时的那一次处理（消息的处理开始不晚于断开，Run 的派发不晚于断开；因模型服务没有容量而以原编号重发的消息是新的一次，不算）；原生历史读回是中断（消息 `Native Turn interrupted` 或没有完成时间的中断，Run 为 `interrupted`），没有人叫停或中断（消息没有 `interrupt_operation_id`，Run 没有 `interrupt_requested`、`stop_requested_at`），没有失败类别；没有队伍认领（那要队伍控制者决定重试）、模型设置已确认、该提供方没有暂停；30 分钟内系统没为这个 Session 做过同样的放行（一个 Session 自己的活反复弄断子进程时，留给人）。读回结果不明的门不在其中：那等于替人判断“这条消息到底发出去没有”。所有者自己开的会话（own Session）也在其中，和模型服务没有容量时的自动放行一样。
- **怎样开。** `ProviderRecoveryPump` 每 30 秒看一次，所以门关上 30 到 60 秒后、且运行时已就绪（`canStart`：有写入租约、运行时就绪、能开新 Turn、没有排空）时，由 `system:runtime-recovery` 提交普通的 `runtime.session.recovery.resume`，留一条恢复决定。去处和人放行一样：门里钉着排在最前的消息就进 `message_pending`，否则 `open`。被拒时日志只记一次。
- **被打断的那一轮不重做。** 现有规则只有模型服务没有容量的消息会自动重发（`retriesAfterWait`），Task Run 不自动重跑。被打断的消息保持 `failed`，Run 保持 `interrupted`，Run 的 Leader 照常收到失败通知。恢复决定的 `reason` 写明断开原因和“原消息不重发、发送方需要时请重发”；`evidenceRef` 写断开原因、丢失时间和原消息或 Run。
- **发送方会知道。** 被打断的消息若记着是从某个就绪的团队 Session 发出的（`session_message_sender`，迁移 204；经智能体席位发的按席位消息找），门自动放开后，系统用现有的通知发送身份（`leaderResultNotices` 的 `senderActorId`）给那个 Session 发一条普通消息：消息被打断、没有重发，需要的话请重发。不按“同一个身份的会话”去找：会话的身份是预留它的人，那个人可能以自己的名义发了这条消息。只有发送时说明了自己从哪个会话发（例如群助手的 CLI 带上自己的会话），并且发送身份限定在会话范围内，才会有这条记录；发送身份没有会话范围时不记，也就不发。没有这条记录（人或脚本发的）就不发，不会发给所有者。每条被打断的消息至多一条（消息编号由原消息算出）；发送失败 10 分钟后再试，被明确拒绝或没有通知发送身份时记一次日志后不再试，也不占批次。
- **等待中的说明。** 门是系统会开的门、关上不到 3 分钟时，会话的 `RECOVERY_BLOCKED` 说明是“引擎接上后会话会自动恢复；被打断的那一轮不会重做”，`canRelease` 为 false。过了 3 分钟（自动放行被拒、运行时没回来）就回到普通的“要放行”，`canRelease` 为 true。
- **不能自动恢复时，告诉运营值守。** 走告警出口（`ops_alert`，与额度挡住的会话 `session_quota_block` 同一套，见[运行文档](../development/runtime-operations.md#工作台之外的告警task-5da8b6d9迁移-110)），先不找需求 Session 和 Leader：它们可能跑在同一个坏掉的运行时上，Leader 还会把告警变成给所有者的决定请求。执行中断关注先留给值守 30 分钟，还没好才发给它们；门关着的，满 `sessionStallMinutes` 仍由“会话卡住”告诉，不等值守。
  - `child_loss_block`：一个没接回的会话每一段一条（键 `child-loss:<会话>:<原消息或 Run>:<段>`；段是原轮次关门的时刻（毫秒），原轮次还没读回时是 `in-flight`）。段结束时发一条收尾：门不再等那一轮时是恢复；原轮次读回后关门时说“门已关上，另起一段”；门因别的原因关着时只说这一条结束，不说“不再被挡住”。同一轮次后来再次关门是新的一段，另发告警。什么时候发：断开原因是 `protocol_error`、读回结果不明、有人叫停、属于队伍认领、提供方暂停、模型设置未确认、30 分钟内第二次断开时立即发；可恢复的断开先等系统自己恢复，原轮次还没读回时最多等 3 分钟（没有完成时间、要等线程安静 10 分钟才结算的那种，等 13 分钟），门是系统会开的门时从关门起最多等 3 分钟。正文写明系统为什么没放开。
  - `child_loss`：每个断开的子进程一条记录（键 `child-loss-child:<startId>`），列出它打断的每个会话和每条消息或 Run、发送方、是否已自动接回。只发一条，没有恢复消息。这样相隔很久的反复断开也看得见。
  - 当前这一段的告警确实送到（告警打开且 `open_delivered_at` 有值）后，30 分钟内执行中断关注不发给需求 Session 或 Leader；满 30 分钟还没好，照旧发，一次断开只发一条。“送到”只是写出去了，不等于有人看了；30 分钟里好了就不告诉。原轮次读回、另起一段时，从新一段送到时重新算。“会话卡住”是另一条路，不等值守：门关上满 `sessionStallMinutes`（默认 10 分钟）照样告诉。断开以后已经用“会话卡住”告诉过、它还没好的，执行中断关注不再发第二条。反过来管不住：执行中断先发了，后面排着的话又满了卡住时限，“会话卡住”还会再说一条。真要等到 30 分钟才听得到的有两种：原轮次一直读不回来、门没关上；断开以前就因为别的话报过“会话卡住”、那条还没好（一个会话同时只开一条）。没配出口、出口发不出去时，照旧用执行中断关注（`SessionAttentionPump`，发给需求 Session，没有时由 Leader 代收），正文同样写明原因。配了出口时，执行中断关注先给值守一点时间（两个告警轮询间隔，至少 1 分钟）：从这一段告警打开时算；还没有告警时，旧通道等告警打开；到通知该发的时刻（关门时刻，系统会开的门再加 3 分钟；还没读回的加上等待）再过 3 分钟加先手时间仍没有告警（告警泵没在跑或不看这个项目），才用旧通道。都不是从断开时算。
  - 执行中断记录只说断开时正在跑的那一次处理：因没有容量以原编号重发的消息，后来的那一次再跑多久、再被普通地中断，都不算这次断开，不告警也不发通知。

**Codex 拒绝恢复仍加载着的线程。** `thread/resume` 在 `turn/start` 之前，这个方法被拒本身就证明没有发出过任何 Turn，适配器也还没有消耗这次操作（`fullTurnAttempts` 在发出 `turn/start` 前才登记），所以同一个已保留的操作可以再试：

- **触发条件。** 只有 `thread/resume` 被 `-32600` 拒绝且不是“已有活跃写入者”（那条走 `preTurnWriterConflict` 路径）。已有原生 Turn 的消息、`turn/start` 的拒绝、别的错误码都不走这条路径。
- **处理。** 消息保持 `processing/dispatching` 与原操作 ID（不新开派发，不会重复），记一条 `RESUME_REJECTED_RETRY: …` 阻塞说明（只有方法、分类、错误码、第几次），恢复门不关；5 秒、30 秒、2 分钟后各再试一次，共 4 次。第 2 次失败后、第 2 次重试之前换一次 Codex 子进程：每条消息最多一次，且只在没有任何别的工作跑在 Codex 上时（没有其他 Codex 消息 Turn，没有 Run 在 `dispatching`、`running`、`unknown`，没有进行中的原生 Turn；Claude 的 Turn 不算也不受影响）；有别的工作就不换，说明里写 “not replaced”。4 次都被拒就 `failed` 并关恢复门，原因里写明 “after 4 attempts”，仍由有权者处理。每次明确拒绝按原处理号、派发操作、尝试序号、连接、请求号和输入摘要入账，重启沿用已登记的次数和退避截止时间。协调器在领取前取得项目和消息专属的 PostgreSQL 咨询锁，直至原生结果落库。接任者可以先读历史；若原持有者仍在登记结果，空历史或缺少 rollout 的观察跳过本次状态更新。连接断开会释放锁，后续扫描继续核对原操作。历史返回时消息或处理版本已变化，就丢弃这次过时的未启动判断。这条路径不调用 `thread/unsubscribe`：固定的协议面里没有它。
- **私有诊断。** 每次拒绝，原生拒绝的方法、错误码、分类、原文与数据写进主机私有诊断目录的 `codex-refusal-<时间>-<消息前 8 位>-<第几次>.json`（文件 0600，目录 0700，每个文本最多 4000 字符，保留最新 50 个）；日志只有一行，写方法、分类、错误码和文件路径。原文不进数据库、API、阻塞说明、失败原因和日志正文：`RuntimeServerError.privateNative` 不可枚举，不在 `message`、JSON 或错误对象的任何拷贝里。

**子进程退出时留下的私有诊断。** 子进程 stdio 关闭后，它的 stderr 末尾（最多 16 KiB）和退出前最后 40 条协议行（只有方向、种类、方法名和 ID，不含参数和结果）写成这台主机上的一个文件：`$EVOLOOP_DIAGNOSTICS_DIR`（默认 `~/.evoloop/diagnostics`，目录 0700）下的 `codex-child-<退出时间>-<startId 前 8 位>.json`，文件 0600，每行最多 600 字符，保留最新 20 个。服务日志只有一行：退出码或信号、首次丢失原因、stderr 字节数和这个文件的路径。文件里的 `firstLossDetail` 是首次丢失的具体原因（例如 `stdout line exceeded limit`、`malformed JSON`）。stderr 不进数据库、不进任何 API 答复、不进 `nativeChildDiagnostics`、不进日志正文，因为它可能含私有路径或内容；读它要有这台主机上的文件权限。

**影响范围。** Codex 的所有 Session 共用一个 App Server 子进程，连接断开会影响所有在途 Turn；Claude 每个 Turn 一个进程，一个 Turn 出问题不影响别的 Turn。同时驱动两种运行时时，恢复只替换失去就绪的那一种；但合成后的运行时只有在两者都就绪时才算就绪，所以 Codex 断开期间，Claude Session 的消息泵也会暂停，直到协调服务恢复，正在运行的 Claude Turn 不会被打断。

### 关闭与退役

关闭只接受已绑定、空闲且没有在途或未知 Run 的 Session。`runtime.session.close` 先把状态改为 `closing`，立即阻止新 Run：

| 运行时或情况 | 怎样记为 `closed` |
| --- | --- |
| Codex | 调用一次 `thread/archive`，再在归档列表里核到同一 Thread |
| Claude | 适配器在账本里登记归档，此后拒绝新 Turn；原生对话记录保留 |
| 原生端已没有这条线程（`native_absent`） | Codex 的 `thread/read` 被正常应答的子进程明确答复“读不到或无法加载”（`thread_unavailable` 或 `rollout_not_found`），并且归档、未归档两份列表里都没有同一 Thread。这时没有归档：不写 `thread/archive`、不标已归档，事件写 “native_absent: …”，退役状态读数的 `closeBasis` 为 `native_absent`、`nativeArchiveVerified` 为 false |

`native_absent` 的两条依据缺一不可：读线程是原生端自己的答复，两份列表各自对精确的 Thread、Session、目录核对过。读线程超时或断线、子进程没在运行、线程仍在未归档列表里却读不了、列表读不到、其他错误，都保持 `closing` 并保留故障。

标记为“临时”的 Session 关闭前还要有一条退役决定（`session_retirement_decision`），并且它名下没有未释放的 Task 分派和未结束的验收安排。Leader 负责核对业务责任，数据库触发器负责核对运行状态。合同见[临时 Session 退役与容量视图](contracts.md#临时-session-退役与容量视图)。

## 3. 即时输入：执行中收到的消息怎样处理

人从工作台、需求 Session 从 CLI 发给 Session 的消息有两条路，结果都能按同一个输入 ID 读回（DEC-039，DEC-045 修订）：

- **插入当前这一轮**（即时输入）：Session 有运行中的 Turn 时补入它（`steer`）；Session 确切空闲时在原会话开一轮（`start`）。
- **排队**（普通消息，`session.message.post`，消息 ID 就是输入 ID）：这一轮结束、恢复门开放后，按顺序在原会话开新 Turn。

[![人或需求 Session 发出输入，协调服务按授权、槽位和运行时能力答复；能即时时在 PostgreSQL 预占并保存意图，Turn 在跑就补入当前 Turn，空闲就在原会话开新 Turn；Turn 已换、未绑定或回合不可补入时，同一内容在同一事务转为排队消息；最后给出回执](../assets/runtime-direct-input.png)](../assets/runtime-direct-input.html)

[打开交互图](../assets/runtime-direct-input.html) · [Archify 图源](../assets/runtime-direct-input.workflow.json)

即时发送是否可用，由能力查询（`direct-input-capability`）按同一组授权、槽位和 Session 当前运行时的能力实时回答；只有答 `steer` 或 `start` 时才提供插入，否则只保留排队。“占用中”指 Session 已有主来源但还没有可以附着的运行中 Turn，例如刚派发还没拿到 Turn ID，或上一次结果未知，这时只能排队。运行时分别声明 `delivery.midTurnInput`（能否补入）与 `delivery.idleTurnStart`（能否空闲直启），两种运行时的取值见[第 7 节](#7-codex-与-claude-能力对照)。

**入口。** 工作台在 Leader 页面、Leader 正在执行且两条路都开放时显示“插入当前这一轮”和“排队”两个按钮，快捷键不变；Leader 空闲时只有一个“发送”。发送后写明结果：已插入、已开始新的一轮、已排队、已转排队（写明原因）。CLI 给智能体同样的两个选择（`session input send --mode insert|queue`，见 [CLI 指南](../development/agent-cli.md)）。缺授权时在发出前被拒绝，并说出缺哪一项（即时输入授权、普通消息授权、写入身份、执行授权、工作目录）。界面与核对按钮的设计见 [Sessions 页面](../frontend/pages/sessions.md)，配置、入口、对账与检查清单见[运行接线手册](../development/runtime-operations.md#2-即时输入)。

### 可证明没送进运行时的，转排队

预占时，人的输入遇到下面三种情况：人看到的那一轮已经结束或换成别的一轮（`TURN_CHANGED`），主回合已派发但还没绑定 Turn（`NOT_BOUND`），或人以为空闲、提交时 Session 已有运行中的 Turn（`TURN_CHANGED`）。存储层在**同一个事务**里把这条输入存成一条排队的普通消息（沿用原输入 ID 和操作 ID，只有一条），并把输入记为 `rejected`、原因以 `TURN_CHANGED:` 或 `NOT_BOUND:` 开头，回执的 `queuedMessageId` 等于输入 ID；没有向运行时发送任何东西。这三种在 `PgDirectInputs.reserve` 内由 `queueRefused` 完成，不经过 `rejectSteerAndQueue`。

原生返回“不可补入的回合”时，才由 `rejectSteerAndQueue` 在发送之后转排队，回执同样带 `queuedMessageId`。只有原生结构化字段 `codexErrorInfo.activeTurnNotSteerable`（例如 `turnKind: "review"` 或 `"compact"`），或 0.167 的精确文字 `cannot steer a review/compact turn`，才表示这一回合不能补入。`TurnError.misalignment.steer` 是失败回合附带的继续指令，不是 `turn/steer` 的拒绝。

**结果未知的输入不转**：它们在预占之后，从不走这两条路径。空闲直启被转排队时，回执行的形状是“`mode=start`、`rejected`、没有处理槽位”（迁移 096 放宽了 `session_direct_input` 的约束）。

### 把已排队的消息插进正在进行的这一轮

一条已排队的消息可以一步送进正在运行的这一轮：`direct input` 命令带可选的 `fromMessageId`（同一发送人、同一 Session、状态 `queued`、文字和任务上下文完全一致），工作台和 CLI 不必先取消再重发。规则：

- 预占时在同一事务里给那条消息加行锁并校验，不合格返回 `INTERJECT_SOURCE_INVALID`，什么也不预占；Session 空闲返回 `INTERJECT_NOT_RUNNING`，消息留在队里自己发；人看到的那一轮已变、主回合未绑定，返回 `INTERJECT_REFUSED`，消息仍在原位，**不会**像普通插入那样另存一条排队消息。
- 原生确认接收（`accept`，无论哪条路径先得知）时，同一事务把原消息置为 `cancelled`，`blockedReason` 以 `INTERJECTED:` 开头并写明输入编号；时间线上这条消息的 `outcome` 是 `interjected`。
- 预占到确认之间，`listPendingSessionMessages` 不再提供这条消息（输入处于 `attempted` 或 `unknown`），所以崩溃或回执丢失时队列不会把同一句话再开一轮；输入被拒绝后消息自动回到原来的位置。
- 一条消息同时只能有一个未被拒绝的插话（迁移 172 的部分唯一索引）；`fromMessageId` 写入后不可改。

### 排队消息的等待原因和不能收消息的原因

**停住的会话。** 恢复门没开时，空闲的 Session 不能直启：能力查询答 `available: false`，提交在写任何记录之前以同一代码拒绝（409），不会是“结果不明”；有轮次在跑时插话照常。代码和说给人看的原因由 `recoveryHold` 一处给出：

| 情况 | 代码 | 原因里说什么 | `canRelease` | `recovers` |
| --- | --- | --- | --- | --- |
| 提供方额度用完或登录失效暂停中 | `PROVIDER_HELD` | 先等额度或处理登录，不提放行 | false | 不带 |
| 门关着，上一轮结果不明 | `RECOVERY_BLOCKED` | 要先核对 | false | 不带 |
| 门关着，是限流或服务没容量、系统会自己开 | `RECOVERY_BLOCKED` | 会自动恢复；过了该开的时间 3 分钟还没开，就改说上次因没有容量停住、到点没自己恢复，要放行 | false；改说以后 true | true；改说以后不带 |
| 门关着，Codex 子进程断开打断了上一轮、系统会自己开 | `RECOVERY_BLOCKED` | 引擎接上后自动恢复，被打断的那一轮不重做；门关上 3 分钟还没开，就改说要放行 | false；改说以后 true | true；改说以后不带 |
| 门关着，关门的那条做完了，或者证实没有跑起来，系统会自己开 | `RECOVERY_BLOCKED` | 会自动恢复；没有跑起来的写明不重发；过了该开的时间 3 分钟还没开，就改说要放行 | false；改说以后 true | true；改说以后不带 |
| 门关着，失败的任务认领还没决定重试 | `RECOVERY_BLOCKED` | 先在会话页决定是否重试 | false | 不带 |
| 门关着，模型设置还没确认 | `RECOVERY_BLOCKED` | 先在会话页核对 | false | 不带 |
| 门关着，其他 | `RECOVERY_BLOCKED` | 要放行；上次因额度或登录停住的先说这一点 | true | 不带 |
| 等交付验收 | `RECOVERY_IN_PROGRESS` | 在等交付验收 | false | 不带 |
| 已经放行、还在恢复 | `RECOVERY_IN_PROGRESS` | 正在恢复；服务因为库比它新只能看，就说还没恢复好，要等装上新版才会接着恢复 | false | true；只能看时、门上有任务认领时不带 |
| 上面写“自动恢复”的那几种，服务因为库比它新只能看 | `RECOVERY_BLOCKED` | 要等装上新版才会恢复；“做完了”和“没有跑起来”的，停满一天就改说要放行，新版也不会自己开 | false | 不带 |
| 门还开着，但上一轮中断、没有完成时间，在核对 | `TURN_UNSETTLED` | 正在核对，之后会停住要放行；线程确认安静了才说最多约 10 分钟；服务因为库比它新只能看，就说还没核对完，要等装上新版才会接着核对 | false | 不带 |

最后一种这时会话仍算有轮次在跑，插话同样给不出去；能力答复答 `TURN_UNSETTLED`。核对规则不变：线程连续 10 分钟没有新事件才按失败结掉（`session-messages/pump.ts` 的 `reconcileUndatedFailure`）。

**自己按的停，说一句就接着做。** 按停和别的停住一样关门，不自动放行。按停的本人再对这个会话说一句时（经命令入口的 `session.message.post`，或一句席位发话的首次保存），服务在收下这句话的同一个事务里放行，走放行命令的同一套检查和记录，原因写“所有者停下后又说了一句”。下面每条都成立才放行：说话和按停是同一个人，是人的身份且有放行权；门由这一轮引起，引擎按中断结束、没带别的故障，结果不是不明；没有队列认领、未确认的模型设置、别的在跑或不明的轮次、提供方暂停。别人或智能体的话、定时和通知、早先存着由服务补送的话，都不放行。停之前排着的话先照原顺序送。按停以后、那一轮还没结束时说的话不插进这一轮（`direct-input-capability` 答 `TURN_STOPPING`），照常排队；结束那一轮的事务里发现有这样的话，同样放行。发不进这个会话的话（发话人没有授权）什么也不放。读里另有 `mayInterrupt`：这个人发打断命令会不会被收。`GET …/runtime/sessions/:sessionId/recovery` 的 `resumesOnYourWords` 告诉读的人：他的下一句会不会放行。

**给不给放行按钮只看 `canRelease`。** 原因来自停住或恢复时，即时输入的能力答复和席位的 `blocked`、`held`、`waiting` 都带它；别的原因不带。客户端只在它为 `true` 时给放行，不按代码值猜。它说的是这个会话的状态，能不能由当前这个人放行仍按权限判断。

**会不会自己好只看 `recovers`。** 它为 `true` 就是不用任何人做什么，等着就行。和 `canRelease` 带在同样的地方，两个不会同时为 `true`。要人处理的、在等交付验收的、核对完还要人放行的都不带；服务因为库比它新只能看时一律不带，先前存下来的那句读出来也去掉。眼下自己在走、可后面要等人的也不带，原因那句话不变：

- 门上有任务认领：走完要等交付验收。
- 门开了最先送的那条自己送不出去，例如图不在了、没有授权、额度用完：它后面的都等着。它没存原因，或者存的原因会自己过去（`clearsByItself`），才算送得出去。

因为没有容量在等重发的 `waiting`（`RATE_LIMITED`）也带；模型后来又暂停了，或者等重发的那条现在要等人的，不带。没有这一格不等于不会好：旧服务不给它，客户端照旧写服务那句原因。

**模型为什么暂停看 `pausedFor`。** 只有 `PROVIDER_HELD` 才带，和上面两格在同样的地方：额度用完是 `quota`，登录失效是 `login`，别的不带。会话自己的门还开着、只是同一家模型暂停了，也带。它只说原因，只能看时也照给。没有这一格时，客户端只说模型暂停了。

排队中的消息在门上被挡时写 `RECOVERY_BLOCKED:` 加上表里的原因（提供方暂停时仍是 `PROVIDER_HELD:`）。

`session_message.blocked_reason` 是队列等待原因，格式为 `CODE: 文字`（`waitCodeOf` 取开头的代码，全角冒号也认），变化时才写入并递增版本，所以不会随轮询刷版本。服务因为库比它新只能看时，`DRAINING` 那句读出来不带代码：没送出去的缘故已经不是排空，要等装上新版才会送。常用代码：`RUNTIME_NOT_READY`（运行器未就绪）、`NATIVE_STARTS_UNAVAILABLE`（原生新开 Turn 暂不可用）、`SESSION_NOT_READY`、`DRAINING`（正在排空，不开新一轮）、`SESSION_INPUT_BUSY`（同一 Session 的短锁被占）、`SESSION_BUSY`、`COMMANDS_STILL_RUNNING`（自己开的会话里，停下的那一轮开的命令或帮手还没停干净，命令写着程序名）、`MESSAGE_BUDGET_EXHAUSTED`、`PROVIDER_HELD`、`MESSAGE_GRANT_MISSING`（授权缺失，不占队首）、`MEDIA_NOT_STORED`（带的图或文件不在了、读不出来）和 `IMAGE_INPUT_UNSUPPORTED`（引擎看不了图），两种都不占队首，`SESSION_MESSAGES_DISABLED`、`EXECUTION_PROFILE_UNVERIFIED`。队首消息在运行器未就绪时也会带上原因（只有持写租约的协调服务写），门放开后原因自动清除。

`session.message.post` 发给不能收消息的 Session 时，错误文字和 `capabilities.send.reasonCode` 用同一组代码：`SESSION_NEEDS_WAKE`（已预留或没有运行记录，需先唤醒）、`SESSION_STARTING`、`SESSION_NO_THREAD`、`SESSION_CLOSING`、`SESSION_CLOSED`、`SESSION_STATE_UNKNOWN`；外部会话接入已结束为 `LINK_ENDED`。消息一经 `session.message.post` 落库，协调服务立刻唤醒消息泵（`nudge`，一个周期里到来的多次唤醒合并成再跑一轮），不等下一次轮询。

**停服务的时候，排着的话留在队里。** 一收到停止，消息泵就不再开始新的一轮：还没占下的（`queued`）原样留着，不写原因，服务回来照顺序送。已经占下、引擎还没答应开这一轮的那一句退不回队里：还没问到引擎的记 `failed`，要再说一遍；接回会话或正在发的时候断的，可能记 `unknown`，照结果不明处理。引擎停了以后，先等手上这一句的结果写进库（最多 3 秒），再放开写资格，不然明知没送出去的也只能当结果不明。照常发布先排空，一般碰不到；切回旧版、平常重启不一定先排空。

### 步骤怎样实时显示

会话时间线在不改变既有字段的前提下增加了可选字段（工作台可忽略）：

- 消息：`blockedCode`、`retryAt`（模型服务没有容量、排着等重发的那句话，几点再发）、`outcome`（`replied`、`completed_without_reply`、`failed`、`cancelled`、`interjected`，能区分“回复了”与“执行完但没回复”）、`failureReason`。
- 工具步骤：文件改动 `files[]`（路径、改动类型、增删行数）、`filesTruncated`、`changeTotals`；网页搜索 `search`（动作、搜索词、去掉查询串的网址）；运行中命令输出的末尾 `outputTail`（最多 4000 字符）与 `outputTruncated`。
- Turn：`failure`（类别、一句话摘要、原生报错、HTTP 状态、提供方代码；原生没报时类别为 `unreported`）和 `changes`（本页该 Turn 的文件数与增删行数）。
- 一轮的文件改动：`GET /api/projects/:projectId/session-work/:key/turns/:turnId/changes`，按文件给增删行和统一 diff，合计不受 200 个文件的列表上限限制；它只读这一轮自己的文件改动（patch）步骤，命令（如 `sed`、`git` 拉取或合并）带来的改动不在其中，响应里的 `scope` 与 `limitations` 如实说明。不新增表，读原生历史。

**经使用者同意的放宽（2026-12-15，原话“同意，只给能看详情的人”）：** 搜索词和命令输出末尾以前不进入实时流和条目。现在先脱敏（密钥、令牌格式；拼接后再脱敏，跨两段的密钥也遮得住），且只给能打开这一步原始详情的读者——有 Session 类别并在 `sessionIds` 范围内。只有项目成员身份或范围之外的读者，条目里的摘要只剩“Web search”，看不到 `search`、`outputTail` 和预览。文件改动的 diff 原文仍然只走详情读取。

Claude 适配器现在也推送实时步骤（Turn 开始、正文和思考的逐字增量、工具调用及其结果完成或失败、Turn 结束与失败原因），身份与历史读取一致；它没有命令的流式输出：自己开的会话里，命令跑完才有 `outputTail`；团队席位一直为空。

### 一个输入 ID 只表示一个意图

- 重复提交（包括回执丢失后的重试）先读该 ID 已保存的结果并照它回答：已转排队的返回同一份“已排队”回执，不会再发成第二条消息；已被运行时接收、结果未知的输入保持原结果。
- 普通消息入口拒绝“消息 ID 已是一条未被拒绝的即时输入”的提交（`INPUT_ID_IS_DIRECT_INPUT`），所以同一段文字不会既插入又排队。
- 工作台把预占之前的明确拒绝（授权缺失、`TURN_CHANGED`、`SESSION_BUSY` 等）当作没有保存任何输入：文字保留，按钮解锁，可以重新选择插入或排队；5xx 和丢失的回答才算结果未知。
- 先持久化原意图再调用运行时；回执丢失就记 `unknown` 并保留槽位，只能按原 `inputId` 只读核对，不重发。

### 其他规则

- **一个 Turn 只有一个主来源。** 补入的输入不另立主来源，也不改写原 Run 的固定 TaskRevision 和输入哈希。每条补入有自己的 `inputId`、`operationId`、署名、期望 Turn、实际 Turn 和状态，证据表是 `session_direct_input`。
- **补入只证明入队。** 原生回执说明输入已排进当前 Turn，不说明 Agent 已读、采用或已回复。送入已被接受、这一轮随后失败且没有物化对应输入 Item 时，该输入保持未读（没有 `nativeItemId`），不会因为送达回执被当成已读。
- **空闲直启沿用普通消息授权。** 它保存一条普通消息和唯一一条处理记录，再在原会话启动 Turn，计一次 Turn。补入不另外计数。
- **授权。** 默认关闭（`directInputs`）。启用时要有一条指向同一 Session 的即时输入授权，同时要有对应的普通消息授权。普通消息授权的 `receiverActorId` 是 Session 的业务身份（`runtime.materialCli` 的 `cliActorId` 或 `residentQueue.roleActors` 的绑定），不是预约该 Session 的 `runtime_session.actor_id`；准入按与普通消息相同的业务身份绑定核对，客户端自报的身份不能替代授权。
- **每 Session 一把短锁。** 业务 Run 或普通消息开新一轮、人的即时输入和通知包共用同一把进程内锁，只覆盖准入与原生发送。锁前撞车返回可重试的 `SESSION_INPUT_BUSY`，没有持久化本次意图；已持久化的意图在适配器自身的在途检查处被拒，证明没有写入原生传输，保留原输入编号与操作编号供同一意图重试。两种情况都不把恢复门写成拒绝或未知；业务 Run 遇到本地撞车保持 `requested`、下一轮再试，普通消息保持待处理原因而不判失败。
- **人的插入先于等待中的通知包。** Session 空闲时，人的插入在预占时同步占用唯一的处理槽位；已排队等待的通知（包括通知包）不会与它并排启动，等这一轮结束后按顺序再处理。顺序由存储层的单槽位保证，有测试覆盖（`direct-input.test.ts`）。
- **发送者和原生条目怎样对上。** 空闲直启保存一条以输入编号为消息编号的消息，原生输入用输入编号做 `clientUserMessageId`，文字里的标记写这条消息的操作编号；两者属于同一个来源，时间线按“客户端编号是该来源的消息编号，且标记指向该来源的操作”核对，对上就显示发送者。只有编号没有标记、标记指向别的操作、或编号属于别的来源时失败关闭。补入和直启的输入在同一回合里各自核对。原生条目编号：补入的由送入回执带回；直启的要读历史才知道，服务在回合结束后做一次只读核对（不发送任何东西）把条目编号写进记录，每 5 秒处理一批，读不到、条目不唯一或回合没结束都不写。工作台的回执提示在记录有条目编号后从“运行时已接收”变为“已读到”，仍然不等于智能体已采用。

### 不同来源的消息

| 消息来源 | Session 正在执行时 |
| --- | --- |
| 人从工作台、需求 Session 从 CLI 选“插入” | 支持补入的 Codex 版本补入当前 Turn；Claude 和其他 Codex 版本不能补入，改走排队 |
| 普通消息：Agent 或人经 `session.message.post` 发出的消息、选“排队”的输入、消息 Connector 写入的外部平台消息 | 排队，等当前 Turn 结束、恢复门开放后，在原会话开新 Turn |
| Leader 通知与通知包 | 作为单独一类输入，使用独立的服务身份与准入，不继承人的即时输入授权；Leader 空闲、恢复门开、没有人的消息在等时为它开一轮，执行中先攒着。只送 Leader Session，不送进业务 Run |
| 业务 Task 的下一项（Session 队伍或旧的批量常驻队列） | 不进消息队列；Session 空闲、上一项按释放规则放行后，才开始并启动新 Run |

通知包的合包条件、每包上限（20 项、8 KB）、逐项状态和恢复见[领域合同 · Leader 通知层](contracts.md#leader-通知层)。`session_direct_input` 只记录人的即时输入，通知包的送达记在 `leader_notice_packet_attempt`。

**通知触发的 Turn 仍有活动边界。** Leader 结果通知和通知包只保存来源事件、Task 修订、发送者与固定来源；正文不是执行授权，也不重复该 Session 的工作目录或 `authorizationScope`。收到通知的 Turn 只能使用 Session 绑定的工作目录、当前 Role 职责和从 CLI 读到的固定 Task 材料；不得因为通知缺上下文而扫描 `/tmp`、home、其他 Session 的回执、另一个项目或运行时私有配置。Role 提议的 `handoffBoundary` 必须写出实际工作目录和允许的活动范围，并在范围改变时修订；通知只负责触发本轮读取和判断，不负责把沙箱的 `danger-full-access` 解释成业务授权。当前通知格式没有逐 Turn 注入可执行的路径白名单，所以这条边界由 Role 文字、Session 执行配置和固定 Task 共同约束；通知要求的材料不在边界内时，记录缺项并交回负责人，不自行扩大搜索。

## 4. 托管压缩

两种运行时都会在上下文快满时自己压缩（能力声明 `compaction.autoCompacts: true`）。托管压缩是另一件事：Session 因失败被恢复门挡住时，由维护者显式请求一次原生压缩，再决定是否恢复。记录表是 `session_compaction`。

1. **只在恢复门 `blocked` 时可用。** 请求方要有 Session 类别与 Session 决定权和该 Session 的精确运行授权。请求写明原 Session、原 Thread、当前 Session 版本和恢复门版本。
2. **先存意图，再发一次。** 服务核对原失败 Turn 的已知终态后，把意图写入 `session_compaction`，然后在当前连接上发**一次** `thread/compact/start`。同一操作 ID 只读回原结果；回包丢失时保持 `unknown`，不再发第二次。
3. **完成要有原生证据。** `{}` 应答只记为 `accepted`。只有同一个压缩 Turn 出现持久的压缩 Item 和完成时间、Turn 结束且 Thread 空闲，才记 `completed`。
4. **压缩不开门。** 完成后仍由有权者单独执行 `runtime.session.recovery.resume`。
5. **沿用 Thread 默认思考强度。** `thread/compact/start` 没有强度参数，压缩用 Thread 当前的默认值；之后的业务 Turn 仍逐 Turn 传执行配置里的强度。

托管压缩只在 Codex 固定 `0.166.0-alpha.6` 时可用（协议特性表里只有该版本具备 `thread/compact/start`），Claude 的声明是 `compaction.mode: "unavailable"`。私有配置 `runtime.compaction.owned` 默认 `true`；设为 `false` 时关闭这组维护入口，压缩完全交给运行时自己。命令与核对步骤见[运行接线手册](../development/runtime-operations.md#3-托管压缩)。

### 长会话的上下文交接与每日用量上限

自动压缩只缩短保留窗口，之后每轮工具输出与通知正文会继续把窗口填回去。对一个正式 Leader 线程的只读测量是：148 轮、17 次压缩，按轮最大输入的均值 218,162、中位数 229,557、p90 267,289 个词元，线程累计输入 381,888,271，其中 136 轮达到或超过 150,000。所以自动压缩不够作唯一手段，服务另有两道可配置的普通 Turn 准入：

- **上下文交接。** `runtime.contextBudget`（默认关闭；打开后 `maxInputTokens` 默认 150,000，`warningRatio` 默认 0.8）比较该 Session 最新原生观察的当前上下文。达到 `warning` 只提示；达到 `handoff_required` 时，普通 Leader 结果通知留在队列中并写明 `CONTEXT_HANDOFF_REQUIRED`，不再启动新 Turn。业务 Task Run 与使用者自己发的消息不受这道门影响。维护者用同一职责开启新 Session 或新线程，把原 Session、原生 Thread、固定 Task 和未处理通知作为第一责任写进交接摘要；`contextHandoffSummary()` 生成一段只引用固定标识、不含原生对话正文的摘要。新线程接手前，旧线程的 Task、交付、验收和通知仍各按原记录判断，不能因为交接而视为已读或已接受。
- **每日总额。** `runtime.dailyBudget`（默认关闭；`maxInputTokens` 与 `maxCostUsd` 至少设一个，`warningRatio` 默认 0.8，`pauseOrdinaryTurns` 默认 `true`）按项目配置的 IANA 时区聚合 `session_usage_daily`。`warning` 只提示，`exhausted` 时同样只暂停普通结果通知；业务 Task Run 不受影响，消息保留可恢复的阻断原因。费用只累加运行时实际报告的成本，包含 Run 和消息 Turn 的全部轮次；有任何一笔记账没有成本时，费用上限判为 `unknown`，不把未报告当成 0。

**用量怎样读。** 按 Session、按天的用量与费用由 `GET /api/projects/:projectId/runtime/usage?from=YYYY-MM-DD&to=YYYY-MM-DD` 读取。工作台按对象分开呈现：智能体页右栏“上下文与用量”只放这个 Session 的事实（上下文压力，即当前大小对交接阈值的进度；今日输入、输出、缓存输入、费用和本会话累计）；项目每日上限、近 7 天项目用量和计日时区在统筹安排的“项目用量”块。项目接近或达到每日上限时，智能体右栏只写一行提醒，链到该块（`#project-usage`）。呈现规则见[智能体页](../frontend/pages/sessions.md#右栏信息层级)。

**用量从哪来。**

- Codex 的累计原生观察是权威来源；Runtime Run 的终态账本只用于没有累计原生观察的运行时（例如 Claude），避免同一 Turn 重复记账。项目每日上限合计当日所有 Session 和运行时。
- 账本的“输入”统一包含缓存读取与缓存创建：Codex v2 的 `input_tokens` 已含 `cached_input_tokens`，Claude SDK 的三个字段相加；缓存字段只作子集展示。
- Codex 的日账本只在同一 Thread 的累计快照之间取差；新 Turn、无 usage 的观察和重连保留上一累计基线，同一 pump 内的每个用量通知按顺序参与差值，复位后的中间请求不会只剩最后一条 `last`。Codex v2 每条通知都带必填的 `total`，连接已有 Thread 时只重放最新快照，不重投任意旧读数；没有累计基线或只带 `last` 的兼容分支不属于正常 Codex 路径，不能用来解释重复投递。原生观察缺失时显示“未知”，不按 0 计。

**基线对比方法。** `node scripts/context-baseline.mjs <Codex rollout.jsonl>` 只读原生记录，报告每轮最大输入、均值、中位数、p90、累计用量、压缩次数和各记录类型的字节占比。改动前后各取同一 Leader 线程或同职责新线程的前 N 轮，按同一口径比较；通知正文不是主要来源，工具输出与保留历史才是。

## 5. 普通消息默认不限轮数

普通 Session 消息默认不限累计轮数（DEC-039，修订 DEC-033 的预算部分）：

- 普通消息授权里的 `maxTurns` 省略即不限；只有明确写成正整数时才是有限额度。
- 精确的发送者、接收者授权照常生效，没有授权就不能发。
- 历史上已用的轮数、Session、Thread、失败记录，以及 Task 和队列的尝试上限，全部保留，不因这条规则重置。
- 空闲直启计一次 Turn；补入不计。

这里的“轮数”是 evoLoop 按授权累计的 Turn 数。另外几个限制与它无关：

| 配置 | 限制什么 |
| --- | --- |
| `runtime.claude.maxTurns`、`maxBudgetUsd` | **一个 Turn 内** Claude Code 的步数和花费 |
| `runtime.claude.maxConcurrentTurns` | 所有 Claude Session 同时进行的 Turn 数（适配器默认 4）；达到上限时新 Turn 按“本地忙”等待重试（消息保持排队、Run 退回 `requested`），不判失败、不关恢复门 |
| 消息 Connector 的接收授权 `maxTurns` | 必填的有限额度 |

## 6. 一个 Role 只绑定一种运行时

Codex 的 Thread 和 Claude 的 session 是两种不同的原生对象，一个 Role 的历史不应该横跨两者（DEC-035）。

- **绑定一次，不能更换。** `role_runtime_revision` 的第 1 个修订固定运行时；之后的修订只改 skill 选择。未绑定的 Role 在首个 Session 预留时按服务默认运行时绑定。
- **Session 固定运行时。** `runtime_session.runtime_provider` 在预留时写定，之后不能修改。迁移 067 把已有 Session 记为 `codex`；068 按已有 Session 为已有 Role 写入首个绑定，未关闭 Session 横跨两种运行时的 Role 不绑定。
- **在运行时内可以调整。** Role 的 skill 选择随时可改，下一个 Turn 生效。模型与思考强度修订的差别见[第 7 节](#7-codex-与-claude-能力对照)。
- **skill 选择不是安全边界。** 它只决定每个 Turn 放进模型上下文的 skill：业务 skill 必带，项目、个人、内置 skill 按开关，另可按名称增减。每次读取都向运行时实时取值。

## 7. Codex 与 Claude 能力对照

以代码为准：Codex 见 `packages/adapter-codex-app-server/src/index.ts` 的 `capabilities()` 与 `src/protocol-surface.ts` 的协议特性表；Claude 见 `packages/adapter-claude-agent-sdk/src/index.ts` 的 `capabilities()`。

Codex 一列有几项取决于运行配置 `runtime.protocolVersion` 选的协议版本，默认 `0.166.0-alpha.5.1`。“现代协议”指除 `0.154.0` 以外的 5 个已核版本：`0.164.0-alpha.11.1`、`0.166.0-alpha.5.1`、`0.166.0-alpha.6`、`0.167.0-alpha.3.2`、`0.170.0`。各版本的完整特性见 [Codex 接入](codex-integration.md#协议版本与可选能力)；当前实例选的是哪个版本，见[阶段路线](../roadmap.md#当前基线)。

| 能力 | Codex | Claude |
| --- | --- | --- |
| 进程模型 | 所有 Session 共用一个 App Server 子进程（`process: "shared"`） | 每个 Turn 一个 Claude Code 进程（`process: "per_turn"`） |
| 原生会话 ID | 由运行时分配 Thread ID | 由适配器预先生成（`callerAssignedSessionId: true`） |
| 执行配置 | 完全访问＋不需审批，创建和续接都要原生回执确认 | 完全访问＋不需审批，每个 Turn 以 `bypassPermissions` 启动；没有原生回执可核，续接只核本地绑定 |
| 普通消息开新 Turn | 支持 | 支持 |
| 即时输入：空闲直启（`delivery.idleTurnStart`） | 现代协议支持 | 不支持 |
| 即时输入：执行中补入（`delivery.midTurnInput`） | `0.166.0-alpha.6`、`0.167.0-alpha.3.2`、`0.170.0`；其他版本（含默认）不支持 | 不支持 |
| 自动压缩 | 运行时自己压缩 | 运行时自己压缩 |
| 托管压缩 | 仅 `0.166.0-alpha.6` | 不支持 |
| Turn 历史 | 原生 `thread/turns/list`、`thread/items/list` | 适配器账本，在进程启动前先记账 |
| 工作轨迹与连续工作区 | 支持轨迹；工作区历史需另开实验开关 | 不支持轨迹；时间线历史读适配器账本（输入、回复、工具调用名、思考块），没有实时推送 |
| 时间线思考过程 | `reasoning` Item：有摘要显示摘要，否则显示可读原生推理文字，都没有标“不可显示”；业务 Turn 以 `summary: auto` 请求摘要 | thinking 块原文；以 `--thinking-display summarized` 取得可读摘要，不改思考开关与预算；空块与 `redacted_thinking` 标“不可显示” |
| 会话命名 | 现代协议支持 | 不支持 |
| 归档 | 原生 `thread/archive` | 适配器账本登记，拒绝后续 Turn |
| 模型与思考强度修订 | 仅 `0.166.0-alpha.6` 做原生激活（`executionProfileActivation`），需精确读回；其他版本换模型、改强度都从下一轮起随 `turn/start` 传入，正在跑的一轮不变 | 换模型、改强度都从下一轮起生效（每轮传 SDK 的 `model`、`effort` 选项） |
| 原生提问桥（`request_user_input`） | 默认关闭，可按配置打开 | 不支持；提问工具被禁用 |
| 开工前试能力 | 不落盘的 Thread，同一个 App Server 进程 | 单独一个进程，不留会话记录；当场提问只能是“没有” |
| 明确拒绝的启动结果 | 能区分“未发送”“被拒绝” | 只能区分“未发送”，其余为未知 |
| 逐 Turn 用量与费用 | 不写入 Run（`usage: "unavailable"`）。Token 读数只在原生观察里，最近 24 个 Turn 的推理与输出 token 由 Thread 累计读数相减，显示在时间线。只有同一连接先看到该 Turn 的 `turn/started`、再看到它的第一个用量通知时才算确定读数；中途重启或重连看不到起点的 Turn 标“未知（读数不完整）”，不显示偏小的数字。投影超过 24 KiB 时先丢旧 Turn 的读数，再丢当前 Turn 的条目预览 | 写入 Run 的 `usage` 与 `cost_usd`（`usage: "per_turn"`、`cost: true`）；每轮思考 token 取 SDK `modelUsage.thinkingTokens` 的累计差，旧 CLI 不报时为未知 |
| 浏览器只读桥 | 实验性，需单独配置 `browserRead` | 不支持 |
| 进程故障的影响范围 | 共用子进程断开会影响所有在途 Turn | 只影响出问题的那个 Turn |

`thread/settings/update` 只控制执行配置切换，不与补入共用开关，所以只有 `0.166.0-alpha.6` 声明执行配置切换（原生换模型、改强度）；沙箱、审批的修订不看这个声明。

### 实际运行的模型怎样记录

配置的模型与运行时实际用的模型分开记：Run 的 `executionProfile` 是配置值；运行时在这一轮里报告的值记在 `runtime_run.actual`：`{model, reasoningEffort, subagentModels}`，没有观察到的字段是 null，不用配置值代替，这一列出现之前的 Run 没有值。这一轮结算时才知道，随 `recordTurn` 写入。

| | 模型和强度从哪来 |
| --- | --- |
| Claude 主线程 | 这一轮主线程助手消息自带的 `message.model`（配置里的别名如 `opus` 在这里解析成 `claude-opus-5-5` 这样的精确 ID） |
| Claude 子代理 | 子代理自己的助手消息（`type=assistant` 的条目带 `message.model`）。SDK 默认只转发子代理的 `tool_use`、`tool_result` 块，子代理只用文字回答时一条消息也不转发（`sdk.d.ts` 的 `forwardSubagentText` 说明），所以适配器在初始化时要求 `forwardSubagentText: true`，只从这些消息里取模型，从不保存内容。在此之前结算的 Run，`subagentModels` 为空不代表没有子代理 |
| Codex | `turn/start` 之后对本线程的读回，只在这一轮是线程最新一轮时才算数，读不到记 null。起始读回可能错过（线程历史还没挂好，或那时这一轮还不是最新一轮），Run 就以“未记录”绑定，所以 Run 在终态时再读一次（`observeTurnEffort`，同一规则、只读、失败不改任何东西）：起始已记录的值不被覆盖，终态读到的才补上 |

几条读法：

- 同时有 Codex 和 Claude 两个提供方时，Run 持有的运行时是路由层 `ProviderRoutedRuntime`，它把 `observeTurnEffort` 转发给该 Session 的提供方（在 `routed.ts` 的转发清单里）；提供方不支持时转发返回“不支持”，Run 当作没读到。
- 不论配置里有没有设思考强度都读：没有配置时运行时用它自己的默认（例如 `max`），那个读回值就是这一轮真实的强度，照实记录。`actual.effortRequested` 另记配置里是否显式请求过强度（`true` 请求过、`false` 交给运行时默认、缺省未记录），只用来说明怎么读这个值，从不替代它；只有原生也没有读回时才写“未记录”。
- 各 Session 最近一轮报告的精确模型另存 `runtime_session_actual_model`（`runtime_session` 的行只能带版本变更，遥测不占用它），会话快照的“实际运行模型”读它，没有则写“未记录”。
- 模型目录的显示名（`displayName`）来自运行时的模型列表，工作台把它放在精确 ID 前面。`read run` 在 Run 记录旁给出 `actualView`（与工作台同样的字，没记录写“未记录”）。

### Claude 适配器账本

**账本里存什么。** 适配器账本在专用 Claude 配置目录下的 `evoloop-ledger/<project>/<native-session>.jsonl`，是本机私有运行材料，不进 Git。它保存输入、回复、工具调用名，以及每个 thinking 块的可读文字，即 Claude 以 `--thinking-display summarized` 返回的摘要原文。thinking 块的签名、`redacted_thinking` 的密文都不保存，空块和加密块只记“不可读”；工具的输入与输出不保存，只有自己开的会话记它跑的命令（见下一段）。账本只追加、适配器不删除，所以思考文字的保留期与账本相同：随该 Session 的专用配置目录一直保留，直到运维按本机运行材料的方式清理。

**自己开的会话记 Claude 跑的命令。** 和 Codex 的命令一样看得到：命令、过没过、退出码、输出、什么时候开始、用了多久（`nativeKind: "commandExecution"`，全文用 `timeline/items/:itemId` 读）。只有开的人看得到。团队席位照旧只记工具名。写法在 `packages/adapter-claude-agent-sdk/src/command.ts`。

- 先去掉密钥再截短，再写进账本。命令最多留 8 KB；输出留开头 2 KB 和末尾 6 KB，中间写明没有留下。过了的命令，Claude Code 只报很长输出的前一段，末尾从它存的那个文件里取。没过的，它自己先截到约三万字节、再挖掉中间，也不给文件：真的末尾可能不在里面的，就写“后面的可能没有留下”。挖掉的只知道几个字、不知道几个字节，照最多的算，所以有时末尾其实在，也这么写。挖断的地方，两边那半行不要，免得留下半截密钥；最后那半行，末尾肯定不在的、或像是停在密钥中间的也不要，说不准的留着。
- 退出码是从 Claude Code 的话里认出来的，它没有单独一格。没过的，结果开头写着 `Exit code N`。`grep` 没找到、`diff` 有差别、`test` 不成立时，它不说退了几，这里就留空，不写 0。
- 到点了或放到后台的命令，在这一轮里算还在跑，等它报跑完了再写结果。一轮说完它还没完，就写不知道：Claude Code 一轮一个进程，一轮完了它也跟着停。报来说是被停掉的，和按停时正跑着的那条，都写 `interrupted`：没过没成都说不上。
- 一次要跑几条的，后面的要等前面的，不知道它什么时候真开始，开始时刻和用时都留空。
- 只看主线。子代理跑的命令、别的工具（读、改、搜）的输入和输出都不记。
- 退回旧版本读得了：旧版本不认识的格子和记录会跳过，只剩工具名。升级前跑过的命令也只有工具名。

**谁能读。** 只有一条路：协调服务的会话时间线（`work timeline`、工作台智能体页），每次请求都核对读者有该项目的 Session 类别，并受 `sessionIds` 范围限制；项目普通成员只看到存在、状态和一般对话。思考内容不进入 Run 结果、Run 轨迹、普通消息回复、Leader 通知或通知包。原生 Claude 转录（`projects/*.jsonl`）由 Claude Code 自己保存，不在此范围内。

**一轮的回复只记一次。** Claude 先把收尾的回答作为助手文字块流式发出，随后又在结果里重复同一段文字；适配器把前者记为过程文字（commentary），后者记为最终回复（final_answer）。读取账本时，紧挨在最终回复之前、正文完全相同的那条过程文字并入最终回复，所以时间线和工作台里同一轮的回复只出现一次；这条规则在读取时生效，旧账本也按同样方式读出。正文不同或中间隔着工具调用的过程文字照常保留。

## 8. 与原生桌面客户端的差别

用户在 Claude 或 Codex 的桌面应用里直接打开的会话，和 evoLoop 启动的 Session 不是一回事。evoLoop 只驱动运行时本身，并按项目授权收紧了一部分能力。

### Claude 一侧

以 `packages/adapter-claude-agent-sdk/src/index.ts` 与 `apps/coordinator/src/configuration.ts` 为准：

| 差别 | 代码依据 |
| --- | --- |
| 关闭了没有 evoLoop 对应入口、或效果会超出单个 Turn 进程的工具：`AskUserQuestion`、`CronCreate`／`CronDelete`／`CronList`、`ScheduleWakeup`、`RemoteTrigger`、`PushNotification`、`SendMessage`、`ListAgents` | `DEFAULT_DISALLOWED_TOOLS` |
| 关闭账号连接器，拒绝跨 Session 的原生消息；Session 之间只能经 evoLoop 的授权消息通信 | `CHILD_SETTINGS`（`crossSessionInbound: "refuse"`、`disableClaudeAiConnectors: true`），子进程环境另设 `ENABLE_CLAUDEAI_MCP_SERVERS=false` |
| 自动记忆关闭 | 子进程环境 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` |
| 递过去的话跟写的一样 | `startClaude()` 中 `verbatimPrompts: true` |
| 使用协调服务专用的配置目录，不读用户个人的设置、MCP、插件和记忆；需要在该目录单独登录，或由服务环境提供凭据 | `runtime.claude.configRoot` 作为 `CLAUDE_CONFIG_DIR`；子进程只接收白名单内的环境变量 |
| Role 选中的 skill 以本地插件加载，并关闭插件的 MCP 发现，插件不能借此加入 MCP 服务 | `turnOptions()` 中 `skipMcpDiscovery: true` |
| 权限模式固定为跳过确认（DEC-033） | `permissionMode: "bypassPermissions"` |
| `contextMode` 为 `project`（默认）时，读取工作目录的 `CLAUDE.md`（没有时读 `AGENTS.md`）以及 `.claude/` 下的 skills、agents、commands 和 hooks，hooks 会被执行；为 `explicit` 时都不读，由适配器传入工作目录的 `AGENTS.md`（没有时 `CLAUDE.md`） | `settingSources: ["project"]` 或 `[]`；`runtime.claude.contextMode` |

### Codex 一侧

以 `packages/adapter-codex-app-server/src/index.ts` 与 `apps/coordinator/src/configuration.ts` 为准：

| 差别 | 代码依据 |
| --- | --- |
| App Server 协议版本由运行配置固定，启动前核对二进制版本和 schema 指纹，不匹配就拒绝 | `runtime.protocolVersion`，默认 `0.166.0-alpha.5.1`；详见 [Codex 接入](codex-integration.md#协议版本与可选能力) |
| 沙箱和审批来自项目授权配置，而不是用户本机设置：普通 Session 为完全访问＋不需审批；连接器接收方的受限配置为只读、无网络，仅在固定 `0.166.0-alpha.6` 下可建，且首版不启用 | `nativeProfile()`、`connectorReceiver()` |
| MCP 服务发起的表单请求（elicitation）一律拒绝 | `mcpServer/elicitation/request` 固定回 `decline` |
| 原生提问 `request_user_input` 默认关闭；打开后只对本服务的子进程生效，不改用户全局配置 | `runtime.nativeUserInput`，默认 `false` |
| 哪些职责能停下来问使用者；别的职责一问就被当场回“没有人会回答” | `runtime.nativeUserInputRoles`，默认空 |
| 一个提问最多等多久，到时回“使用者没有回答，按判断继续”，使用者自己开的会话回“先停在这里，等他回话再做”（只许选预设项的题回空答案）；使用者先存的答案优先 | `runtime.nativeUserInputAnswerHours`，默认 6；见 [Codex 接入](codex-integration.md#原生提问与业务问答) |
| 未配置 `codexHome` 时，与用户共用 Codex 状态目录（登录、模型设置、历史），evoLoop 创建的 Thread 会出现在用户自己的历史里；Codex 还可能为该 Session 的每个新工作目录在共用 `config.toml` 中追加信任条目，因此试用新目录会改动使用者自己的 Codex 配置；配置专用绝对路径后独立 | `runtime.codexHome`；条目格式与清理由 Codex 自己拥有 |
| 浏览器只有实验性的只读桥，限定精确的项目、Run 和路由 | `runtime.browserRead` |
| 受管 Thread 由 evoLoop 排他派发，不能同时从桌面客户端向同一 Thread 输入；桌面里的既有聊天只能人工转交 | 见 [Codex 接入](codex-integration.md#普通消息与业务执行共用原会话) |

### 宿主应用的功能不在运行时里

桌面应用自带的浏览器面板、电脑操作、Artifacts、会话管理与跨会话协作等，是宿主应用提供的功能，不属于 Claude Code 或 Codex 运行时本身。evoLoop 启动的 Session 里没有这些工具。需要类似能力时，要么经 evoLoop 的对应入口（例如授权消息、Task、只读浏览器桥），要么作为新的 evoLoop 功能单独设计。

## 9. 配置开关与默认值

下表只说明代码里的默认值和对应的迁移，便于从机制找到代码。新实例上实际打开了哪些配置、用过哪些机制、哪些已经验收，见[阶段路线的当前基线](../roadmap.md#当前基线)。

| 机制 | 迁移 | 默认配置 |
| --- | --- | --- |
| 停止、预检与原 Thread 接续 | 048–050 | 随运行时启用 |
| 宿主失联与写者冲突恢复 | 055、056 | 随运行时启用；Codex 自动恢复默认开，`EVOLOOP_RUNTIME_AUTO_RECOVER=off` 关闭 |
| 托管压缩 | 058 | `runtime.compaction.owned: true`；需 Codex `0.166.0-alpha.6` |
| 即时输入 | 059、096 | `directInputs` 关闭 |
| 请求停止 Run | 078、079、136 | 随运行时启用 |
| 上下文交接与每日用量上限 | 081、112 | `runtime.contextBudget`、`runtime.dailyBudget` 均默认关闭 |
| 预检失败不关门 | 083 | 随运行时启用 |
| 原生失败类别与提供方暂停 | 084、085、094 | 随运行时启用 |
| Session 队伍 | 087、113 | 随运行时启用 |
| 实际运行的模型 | 099 | 随运行时启用 |
| 普通消息不限轮数 | — | `maxTurns` 省略即不限 |
| Claude 运行时、双运行时与 Role 绑定 | 067、068 | `runtime.provider: "codex"`；Claude 需显式列入 `providers` 并配置 `runtime.claude` |

## 下一步读什么

- Codex 协议、版本与历史读取的细节：[Codex 接入](codex-integration.md)
- Session、Run、消息、队伍、验收接力和 Leader 通知的合同：[领域合同](contracts.md)
- 这些表的约束：[存储](storage.md#4-运行侧sessionrun证据调度与通知)
- 服务实际部署在哪里、迁移时 Session 为什么不搬：[部署与迁移](deployment.md)

## 已决定、还没做

- **通知包送入 Leader 正在执行的一轮（DEC-045）。** 现在通知包只在 Leader 空闲时开新的一轮。决定的做法：通知包作为单独一类输入补入 Leader 当前这一轮，任何一轮都可送入（包括使用者或需求 Session 发起的一轮）；每个 Session 有送入锁，送入要有读到证据。送入的数量、时长和上下文限制在实施时定。
- **Codex 0.167 的送入审定（DEC-045）。** 在 `0.167.0-alpha.3.2` 上审定通知包的送入能力并补夹具。
- **Claude 一侧的运行中补入。** 运行中插入目前只在部分 Codex 协议版本可用；DEC-043 记下的 Claude 途径是 Agent SDK 的 `priority: 'next'`。
- **队伍项轮到时的方案审阅（DEC-045）。** 高风险 Task 在执行确认之后、开始之前先过方案审阅；现在的队伍调度程序没有这一步。
- **调度板的工作台页面（DEC-045）。** 调度板的快照、事件流和三项指标已可读，工作台页面在实际调度能力检验之后另行设计。
