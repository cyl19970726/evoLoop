# 席位和聊天

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[目标与任务的汇总读取](goal-map.md) ｜ 下一页：[自己开的会话](own-sessions.md)

这一页回答：使用者跟“一个智能体”聊天时，服务记什么、给哪些接口；换了主会话，聊天怎样连着。读者是做客户端这一页和改这部分服务的开发者。

**状态：服务端和 CLI 已实现，桌面客户端的智能体页已接上**（[DEC-072](../decisions.md#用户已确定的方向)）。类型在 `packages/contracts/src/seats.ts`，从 `@evoloop/contracts/seats` 导入，代码在 `apps/coordinator/src/seats/`。装上这版不会自动登记任何席位。席位的变化走[项目事件流](project-events.md)。为什么这样做见[桌面客户端](desktop-client.md#8-智能体的聊天接在哪)。

## 1. 三样东西

| 东西 | 是什么 |
| --- | --- |
| 席位 | 项目里一个常驻的智能体：职责（`roleId`）加席位名。一个职责有几个席位就是几个智能体 |
| 任期 | 这个席位的主会话先后是谁。只追加：第几任、哪个会话、从何时起、谁换的、为什么。“到何时”就是下一任的起点 |
| 发给席位的话 | 使用者说的话。先记在席位名下，再送进当前主会话；送不进去就留着（`held`），写明原因和能做什么 |

```text
使用者 ──发给席位──▶ 服务 ──找当前主会话──▶ 插进正在进行的一轮（插得了时）
                       │                   或 进这个会话的消息队列
                       └─ 送不进去：话留在席位名下，条件满足后按顺序送出
读聊天：席位 ──▶ 任期（新到旧）──▶ 每段读这个会话的现有时间线
```

## 2. 表（迁移 201，只新增）

| 表 | 列 | 约束 |
| --- | --- | --- |
| `agent_seat` | `project_id, seat_id, role_id, name, current_seq, current_session_id, operation_id, create_reason, created_by, created_at` | 项目内 `name` 唯一；一个会话同时只当一个席位的主会话 |
| `agent_seat_tenure` | `project_id, seat_id, seq, session_id, started_at, actor_id, reason, source, team_version, operation_id, transfers, missing_grants` | 主键含 `seq`；触发器拒绝改和删 |
| `agent_seat_message` | `project_id, seat_id, message_id, operation_id, sender_actor_id, sender_origin, content, context_task_id, context_task_revision_id, when_busy, state, delivery, session_id, session_message_id, held_code, held, wait_code, ordered_at, position, version, created_at, updated_at` | 项目内 `operation_id` 唯一；正文和发送者写入后服务不再改；按 `ordered_at`、`position` 排先后 |

要按会话找席位（例如推送事件带 `seatId`）：现任用 `agent_seat.current_session_id`，历任用 `agent_seat_tenure.session_id`。

## 3. 接口

都在 `/api/projects/:projectId` 下。写接口按 `operationId` 幂等：同号同内容返回原结果，同号不同内容拒绝。“同内容”指请求的每一项：登记比席位、名字、职责、会话和理由；换主会话比会话和理由；发话比正文、任务上下文和 `whenBusy`。结果未知时按消息 ID 或席位读回。

| 方法与路径 | 做什么 | 返回 | CLI |
| --- | --- | --- | --- |
| `GET /seats` | 席位列表：现任会话、现在收不收得到、留着几句；现任会话的引擎跑歪了时多一个 `troubles`（[什么时候有](codex-integration.md#引擎跑歪了)）；模型服务没有容量、服务到点会自己再试时多一个 `retryAt`，写几点再试；试满次数以后、会话正在忙、要人先处理时没有 | `SeatSummary[]` | `seat list` |
| `GET /seats/:seatId?beforeSeq=&limit=` | 一个席位和它的分段 | `SeatDetail` | `seat show` |
| `POST /seats` | 登记席位 | `SeatDetail` | `seat register` |
| `GET /seats/:seatId/succession?sessionId=` | 换主会话前预览：哪些话会转、缺哪些授权 | `SeatSuccessionPreview` | `seat preview` |
| `POST /seats/:seatId/tenures` | 换主会话 | `SeatDetail`（最新一段带 `handover`） | `seat assign` |
| `POST /seats/:seatId/messages` | 发给席位 | `SeatMessage` | `seat send` |
| `GET /seats/:seatId/messages?state=held` | 还没送出的话 | `SeatMessage[]` | `seat held` |
| `GET /seats/:seatId/messages?state=unconfirmed` | 插话了但没确认对方收到 | `SeatMessage[]` | `seat unconfirmed` |
| `GET /seats/:seatId/messages/:messageId` | 读回一句 | `SeatMessage` | `seat message` |
| `POST /seats/:seatId/messages/:messageId/cancel` | 撤回还没送出的话 | `SeatMessage` | `seat cancel` |
| `GET /seats/:seatId/work?seq=&cursor=` | 一段任期里为任务做的活 | `SeatWorkPage` | `seat work` |
| `GET /seat-plan` | 按 `team.yml` 预览席位，不写 | `SeatPlan` | `seat plan` |
| `POST /seat-plan` | 按同一个哈希写入 | `SeatPlan` | `seat apply --hash` |

### 发给席位

| 当前主会话 | 结果 | `delivery` / 原因 |
| --- | --- | --- |
| 闲着，能收 | 进消息队列，马上起一轮 | `posted` |
| 忙，这个版本能插话且发送者有插话授权 | 插进当前轮（沿用即时输入，含它“原生拒绝就转排队”） | `interjected` |
| 忙，插不了，或发送者选了 `queue` | 排队 | `posted`，`waiting.code`：`SESSION_BUSY`、`STEER_UNSUPPORTED`（Claude 会话现在一律是这个）、`STEER_NOT_GRANTED` |
| 模型额度或登录暂停 | 排队 | `posted`，`PROVIDER_HELD` |
| 会话停住或还在恢复，而有一轮正在跑，能插话 | 插进当前轮 | `interjected` |
| 会话停住或还在恢复（插不进当前轮、没有轮次在跑，或发送者选了 `queue`） | 话留在席位名下，恢复后按顺序送。原生明确拒绝插话的那一句例外：按即时输入的规则进会话队列，等恢复 | `state: held`，`RECOVERY_BLOCKED`、`RECOVERY_IN_PROGRESS`、`PROVIDER_HELD` |
| 收不到 | 话留在席位名下 | `state: held` |

**带图和文件。** 先上传到席位当前的主会话（`POST /sessions/:sessionId/attachments`），再在请求里带 `attachmentIds`，最多 8 个；字仍然要有。`SeatMessage.attachments` 读回它们，图从 `attachments[].sessionId` 那个会话读。插进当前轮、马上起一轮、排队轮到，图都跟着话走；换主会话、插话被拒后重排，也跟着，不用重发。引擎按上传的先后看到。席位的 `takesImages` 说当前会话的引擎收不收图，还不知道时没有这一格；普通文件都收。

| 什么时候 | 结果 |
| --- | --- |
| 发的时候：图不在这个会话里 | 拒绝，`NOT_FOUND`，什么都不存 |
| 发的时候：图已经清掉了 | 拒绝，`MEDIA_NOT_STORED`，写明是哪一张 |
| 发的时候：引擎看不了图 | 拒绝，`IMAGE_INPUT_UNSUPPORTED` |
| 存下以后、送出以前图没了，或换到看不了图的会话 | 不送，也不只送字：`held` 或 `waiting` 写明原因，代码同上 |

| `held.code` | 能做什么 |
| --- | --- |
| `SEAT_NO_SESSION` | 给席位指定主会话 |
| `SESSION_NEEDS_WAKE`、`SESSION_STARTING`、`SESSION_NO_THREAD`、`SESSION_STATE_UNKNOWN` | 等它就绪或核对它；或换主会话 |
| `SESSION_CLOSING`、`SESSION_CLOSED` | 换主会话。关掉的会话不能重开 |
| `RECOVERY_BLOCKED` | 会话停住了：在会话页放行，或换主会话。限流停住的会自己恢复（换主会话只在有别的模型服务的会话时建议）；上一轮结果不明的要先核对（核对清楚前放行会被拒）。`reason` 分开写 |
| `RECOVERY_IN_PROGRESS` | 已经放行在恢复，或在等交付验收（`reason` 分开写） |
| `PROVIDER_HELD` | 停住且模型额度用完或登录失效：先处理额度或登录，这时放行会话没有用。登录失效时同一模型服务的别的会话一样停着，额度用完时是用同一个账号的那些。只在同一职责有别的模型服务上可用的会话时，`actions` 才建议换主会话 |
| `TURN_UNSETTLED` | 只出现在 `blocked` 和 `waiting`：上一轮被中断（服务被强行停掉等）、没有完成时间，还在核对。不用做什么，核对完会话停住，再放行 |
| `SESSION_MESSAGES_UNAVAILABLE`、`MESSAGE_GRANT_MISSING` | 有权的人开启会话消息或补授权 |
| `MESSAGE_ROUTE_DENIED` | 团队沟通规则不许直接发：建任务交给统筹，或撤回 |
| `TASK_MISMATCH` | 带的任务和固定修订对不上：撤回后带对了重发 |
| `MEDIA_NOT_STORED` | 带的图或文件不在了，或者读不出来，`reason` 写明是哪一个：撤回，重新贴一次再发 |
| `IMAGE_INPUT_UNSUPPORTED` | 带着图，这个会话的引擎看不了：撤回，去掉图再发；或换一个看得了图的主会话 |
| `REVIEW_NOMINATION_INVALID` | 统筹或需求身份点名架构审核的写法不对：撤回改好重发 |
| `MESSAGE_ID_TAKEN` | 消息编号被别的消息用过：撤回后重发 |
| `DELIVERY_REFUSED` | 不在上面几类的拒收；服务记录里有拒收码 |
| `RECIPIENT_UNIDENTIFIED` | 认不出接手的会话用哪个身份收话（常见：同一职责还有别的会话没关）；关掉不用的旧会话，或给它单独配身份 |
| `SENDER_UNAVAILABLE` | 发送者的身份已读不到或已没有写权限，重发 |
| `EARLIER_MESSAGE_HELD` | 排在同一发送者前一句后面，前一句送出或撤回后自己送出 |

**同时发几句。** 同一发送者对同一席位的话按说的先后送：一句请求先把排在它前面、还没送的话送掉，再送自己。所以几句同时发给空闲的席位都回 `sent`；只有前一句真的送不出去时，后面的才是 `held`、`EARLIER_MESSAGE_HELD`；前一句是因为自己带的图或文件送不出去的（`MEDIA_NOT_STORED`、`IMAGE_INPUT_UNSUPPORTED`），后面的不等它。同一个消息号和操作号同时发两次，两次答复一样：后到的等先到的那次送完再答。

**自动补送。** 留着的话按当时说的方式送：当时要插话的，会话放行后正在跑恢复轮时照样插进去；当时要排队的照样排队。同一发送者前一句只能排队时，后面的也排队，不插到它前面。已经插过的话不自动重发。

**限流等着重发。** 会话里有消息因模型服务没有容量在等自动重发时，排在后面的话（和那一条自己）`waiting.code` 是 `RATE_LIMITED`，写明没有容量、会自动再试，`canRelease` 为 false。服务因为库比它新[只能看](deployment.md#发布脚本的边界)时没有人再试，这句话改成要等装上新版才会再试。

**停下的命令还没停干净。** 只在自己开的会话里有：排着的话 `waiting.code` 是 `COMMANDS_STILL_RUNNING`，写着还在跑的程序名，或者它开的帮手还没停下来，`canRelease` 为 false；停干净了自己送出去（[自己开的会话](own-sessions.md)第 8 节）。

**前一句还在送。** 同一发送者对同一席位的下一句等前一句送完再送（最多等 10 秒），所以赶在插话途中说的话照样插进当前轮。别人的输入短暂占着会话时，插话稍等重试（约 2 秒），不马上转排队。

**席位还没有主会话。** 话照样收下（`SEAT_NO_SESSION`）。发话身份限定了只能进哪些会话时，`held.reason` 当场写明：指定的主会话不在其中，这句话就送不出去；到时它停在 `SENDER_UNAVAILABLE`。

**正在送与未确认。** 插话一登记就记在那个会话名下，之后才交给运行时。本进程还在送的那条，`sending` 为真、`delivery` 为空，不算未确认。送完仍没结果，或进程在这中间停了，或运行时没给出明确结果时，这句话可能到了也可能没到：`state` 仍是 `sent`，`delivery` 为空，`unconfirmed.code` 是 `DELIVERY_UNCONFIRMED`，带原因和能做什么。时间线不显示没被接受的插话，所以客户端要单独读这一类。服务不自动重发；要不要再发由发话人决定，再发就是一条新消息。之后核对出结果（即时输入的核对接口）时标记随之消失。换主会话不转走它。

给使用者看的 `reason` 和 `actions` 是中文短句，不含错误码、接口名、文件名。原因来自会话停住或在恢复时，`blocked`、`held`、`waiting` 另带 `canRelease`：客户端只在它为 `true` 时给放行按钮（各种情况见 [会话运行](session-runtime.md) 的“停住的会话”）。不用人管、自己会好的，另带 `recovers: true`；没有这一格不等于不会好。原因写的是模型暂停（`PROVIDER_HELD`）的，另带 `pausedFor`：`quota` 是额度用完，`login` 是登录失效。席位接口的错误说明（找不到席位、会话等）也是中文；入参校验是整句（“内容不能为空。”），不带字段名和校验术语，`code` 仍是 `INVALID_INPUT`。`waiting` 只在对方确实还忙、额度暂停，、在等限流重发，会话停住（`RECOVERY_BLOCKED`、`RECOVERY_IN_PROGRESS`）或中断的一轮在核对（`TURN_UNSETTLED`），或带的图、文件送不进这个会话（`MEDIA_NOT_STORED`、`IMAGE_INPUT_UNSUPPORTED`）时出现；停住的两种以会话现在的恢复闸为准，不看队列里存着的旧原因。停住以前就已经进了会话队列的话也一样这样写。

留着的话按发送者、按先后自动送出（服务每几秒看一次，换主会话和团队设置生效后立即看一次）；发送者可以先撤回。自动送出时重新核发送者现在的权限和授权。一句话出错只挡住同一席位、同一发送者后面的话，别的照送；因为带的图或文件送不出去的，谁也不挡。

经席位发的话和网页入口走同样的检查，包括架构审核点名。

### 送出时怎样不走错

| 可能撞上的事 | 做法 |
| --- | --- |
| 正在送，主会话换了，或发送者撤回了 | “送到了哪个会话”和投递写在同一个事务里（插话写在即时输入的登记事务里）；那一刻席位主会话变了、或这句话变了，整个事务回滚，重读再投。撤回和投递谁先提交算谁的 |
| 进程在发消息时停了 | 记账和消息要么都在，要么都不在，所以话不会进了会话却仍记成留着；之后换主会话照常跟着转 |
| 插话登记后进程停了，或结果未知 | 显示未确认，不自动重发（见上） |
| 插话登记后能证明没发出去：被运行时直接拒掉，或在交给运行时之前就出错 | 原编号作废，话换一个消息号排队。拒绝已经记下而席位还没写上时进程停了，投递轮询补写 |
| 预检过了，命令本身仍拒绝 | 下次尝试用新的操作号，间隔加倍、最长一小时（每次尝试日志多一行）；进程重启后跳过日志里已记的旧拒绝，不重放、不为它们再等；带错任务、点名写错这类改不了的拒绝沿用原操作号 |
| 一句话长时间送不出去 | 先做和网页入口一样的只读预检，不过就只留着，不产生命令，操作日志不增行；同一拒绝最长隔一分钟再问，配置、身份、团队设置或会话状态一变立刻再试 |
| 同一投递重复执行 | 操作号由消息号、目标会话、上述状态和被命令拒过几次推出，都没变就是同一次操作 |

### 换主会话

新会话要同项目、同职责、没在关闭、不是别的席位的主会话。一个事务里写任期，并把旧会话里还在排队的消息转走。

| 旧会话里的消息 | 处理 |
| --- | --- |
| 排队中，是人或智能体发的 | 原消息撤下，同样的话记到席位名下再送进新会话，发送者不变；任期里记新旧消息号 |
| 正在处理、结果未知 | 留下（`IN_PROGRESS`） |
| 停 Run 后等发送者确认、正在被插话带走 | 留下（`SUPERSEDED`、`INTERJECTING`） |
| 别的机制在按消息号记账（结果通知、决定回送、验收转交、会话队列确认、外部平台） | 留下（`SYSTEM_OWNED`） |

授权不随换会话增加。新会话缺的列在 `missingGrants`，每条用一句中文写明找谁做什么（不写会话编号和配置项名；是哪个身份、哪种授权在 `actorId`、`kind`、`source` 里）：旧会话有而它没有的发消息、插话、开轮、结果通知收件、限定会话的身份，以及收话身份（`recipient`，`actorId` 为空）。转过去的话如果缺这些，就留在席位名下，补上后自动送出。

**团队成员的席位只跟 `team.yml`。** 席位名和某个成员同名时，换主会话只能改成员的 `sessionId` 再 `team apply`，授权自然跟着；`seat assign` 和 `seat preview` 拒绝（`SEAT_FOLLOWS_TEAM`）。`team apply` 的同一个事务里自动记一任（`source: team`）并转消息；转不了的（职责不一致、会话已是别的席位的主会话、有话留在旧会话、这一步出错）写进返回的 `notices` 和服务记录，不会让 `team apply` 失败。某个席位出错只回退它自己，别的席位照跟。没有 `team.yml` 的项目才用 `seat assign`。

### 读聊天

1. `GET /seats/:seatId` 拿分段，新的在前。
2. 第一段用现有 `GET …/session-work/{sessionKey}/timeline` 翻页；`entries` 和 `pending`（已保存的消息）按下面“合并、去重和先后”合成一列，只显示 `inSeatSegment(段, seatEntryTime(条目, 它的轮次))` 为真的条目。两个函数都在 `@evoloop/contracts/seats`，照用，不要自己比时间。
3. 翻到头，或条目已早于 `from`，接着翻下一段。
4. `handover` 不为空的段，在它最早一条下面画一行交接标记；`transfers` 里 `toMessageId` 不为空的，它的 `fromMessageId` 在旧段里不显示（新段里有它的新消息）。
5. `held` 和未确认的话单独读，显示在最下面。

**合并、去重和先后。**

- **编号怎么比。** `transfers` 的 `fromMessageId`、`toMessageId` 是裸的消息号；时间线里这句话的条目 `id` 是 `message:<消息号>`，`origin.id` 是裸的消息号。拿 `id === "message:" + fromMessageId` 比。
- **按 `id` 去重。** 同一句话可能既在 `entries` 又在 `pending`（翻页的两页之间、实时帧和重读之间）。留 `entries` 里的那条，它带着原生顺序。
- **同一轮里的先后。** `entries` 给的顺序就是先后（原生记录的顺序），不要按时间重排：同一轮里多数条目没有自己的时间。只在 `pending` 里、带 `turnId` 的那句是引出这一轮的话，放在该轮第一个条目之前。插进这一轮的话按它在 `entries` 里的位置。
- **轮与轮之间。** 按 `entries` 的顺序。`pending` 里 `turnId` 在本页找不到、或还没有轮次（排着队）的话，按 `seatEntryTime` 放进去；`pending` 自己不保证顺序。

**一条算在哪一任。**

| 这一条背后有什么 | 按哪个时间认 |
| --- | --- |
| 有保存下来的话（使用者的话，和回答它的步骤、回复） | 那句话进会话的时间，服务在条目和轮次上给 `sentAt`，精确到毫秒。所以换主会话后紧接着说的话和它的回复在新一任；换之前问、换之后才答完的回复跟着问的那句 |
| 经席位插话进一个更早就开始的轮次 | 插进去的那句按插话时间；这一轮的步骤和回复跟着它，不会被挡在外面。开头别人早先发的原话仍按它自己的时间 |
| 没有保存下来的话（排班 Run、在原生命令行里直接打的话） | 这一轮的开始时间；没有轮次就是条目的 `occurredAt` |

有些运行时只把开始时间报到整秒。整秒的时间按“这一秒和这一任有没有重叠”认：换主会话那一秒里开始的轮次，在它自己那个会话的那一任里显示，不丢。同一个会话后面还有一段（同一席位又用回它，或别的席位接手）、两段又碰在同一秒里时，只归后一段（分段的 `againFrom`），不显示两次。

实时聊天帧没有 `sentAt`：现任会话推来的实时内容直接显示，重读时间线后按上面的规则归段。

第一任通常 `from` 为空：登记前的历史也算它的聊天。例外是这个会话当过别的席位的主会话：第一任从它最后一次离开那个席位的时刻算起，之前的话不带过来；任期里为任务做的活（`/work`）按同一个起点。以后每一任从接手时起，接手前给它的交接说明不混进来。

席位聊天自己没有另一套读权限：话从会话时间线读，仍按那个会话的权限。

旧会话的原生记录可能读不到：会话关掉后运行时不再读它，工作目录删掉后打不开。这时时间线退回已保存的消息和回复，`limitations` 写明原因；工作目录已删掉的另带 `recordGone: true`，客户端认这个字段、不认那句话（暂时读不到和已关闭的会话不带）；使用者的话在 `pending` 里（状态 `completed`），所以一定要两处合起来读。工具调用和中间过程这时看不到。读者自己没权限时照旧拒绝。

读权限和时间线一致：没有 `session` 类别的身份只看到一般对话。

**什么时候重读。** 事件流里来了 `objectType: seat`、`objectId` 是这个席位的事件（登记、换主会话、话留着、送出或撤回），就重读席位和 `held`、未确认的话。插话从“正在送”变成已接受或未确认，改的是即时输入那一行，来的是 `direct_input` 事件，`objectId` 等于那句话的 `sessionMessageId`，也要重读。事件和聊天帧里的 `seatId` 是读出或发出时以那个会话为主会话的席位；换过主会话后，旧会话的事件 `seatId` 为空。

### 任务卡

一次 Run 就是一轮，Run 记着任务和固定修订，时间线的 `turns[].origin` 已带 `taskId`。`/work` 再给标题和状态，并把带任务上下文的消息起的轮次也算进来（时间线上这类轮次的 `origin.taskId` 现在是空的）。客户端按 `turnId` 折卡。

折不了的：既不是 Run、消息也没带任务的后续轮次。这要记“会话是谁为哪件活开的”，不在这一批。使用者在任务轮次里插的话不要折进卡里。

## 4. 谁能做什么

| 动作 | 要什么 |
| --- | --- |
| 登记席位、预览和换主会话、读和写 `seat-plan` | `management` 类别加决定权（同 `team.configure`） |
| 发给席位 | `session` 类别；身份限定了 `sessionIds` 时要含当前主会话 |
| 撤回留着的话 | 只有发送者 |
| 读席位、分段、任务卡 | 项目成员 |
| 读话的原文：留着的话、未确认的话、单条读取 | 发话人本人；或有会话权限且能进该会话的人。留着的话按席位当前主会话认，已送的按送去的会话认。列表只给读得到的；单条读不到是 `FORBIDDEN` |
| 读聊天正文 | 现有时间线规则 |

拒绝且什么都不保存的错误码：`FORBIDDEN`、`NOT_FOUND`、`SEAT_NAME_TAKEN`、`SEAT_ROLE_MISMATCH`、`SEAT_SESSION_TAKEN`、`SEAT_SESSION_UNUSABLE`、`SEAT_CHANGED`（带当前任期号）、`SEAT_MESSAGE_CONFLICT`、`SEAT_MESSAGE_NOT_HELD`、`SEAT_PLAN_CHANGED`、`SEAT_FOLLOWS_TEAM`，以及现有的 `OPERATION_REUSED`、`VERSION_CONFLICT`。

## 5. 现有团队怎样得到席位

装上这版不会自动登记任何席位。

1. `seat plan`：每个 `team.yml` 成员提议一个同名席位；从历次团队修订里读出这个成员先后绑过哪些会话，作历任（`source: history`），这样以前换过会话的聊天也连得上。没被任何席位认领的就绪会话列出来。历次修订里有这个版本读不懂的，列在 `unreadableTeam`（第几版、哪一段），那一版里换过的会话不在历任里；最新一版读不懂就整个拒绝（`TEAM_UNREADABLE`）。
2. 看过后 `seat apply --hash`。团队在这之间改过就拒绝（`SEAT_PLAN_CHANGED`），重新预览。
3. 没用 `team.yml` 的项目，用 `seat register --role --name --session` 逐个登记。

## 6. 这一批不做

使用者自己开的会话（后来另做了，见[自己开的会话](own-sessions.md)）、重开关掉的会话、`openedBy`、发给席位时带附件（普通消息本来不带附件，只有即时输入带）。
