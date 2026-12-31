# 项目事件流

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[技术选型](technology-selection.md) ｜ 下一页：[目标与任务的汇总读取](goal-map.md)

这一页回答：客户端怎样连上项目事件流，收到每种帧该做什么，断了怎样接上，谁看得到什么。读者是写客户端的人，和在服务里加新表的人。它在整体里的位置见[桌面客户端](desktop-client.md#3-推送口)。

**状态：服务和桌面客户端两边都已实现**（客户端怎样用见[数据层](desktop-data-layer.md)）。类型在 `packages/contracts/src/project-events.ts`（`@evoloop/contracts/project-events`）。

## 1. 先记住一条：两类帧

| | 存下来的 | 只在内存的 |
| --- | --- | --- |
| 有哪些 | `object.changed`、`decision.changed`、`session.state` | `chat.delta`、`chat.item`、`chat.turn`、`chat.reset`、`scene.changed` |
| 序号 | 有 `seq`，也是 SSE 的 `id` | 没有 |
| 说什么 | 哪个对象变了、现在是第几版。没有标题和正文 | 带文字和完整条目 |
| 断了怎么办 | 从上次序号续，保留 7 天 | 不能续，重读这个会话的时间线 |
| 谁能收 | 项目成员（决定类另有限制，见第 5 节） | 只有对这个会话有 `session` 权限的身份 |
| 多快到 | 1 秒内（服务每秒看一次数据库） | 产生就推 |

另有四种管连接的帧：`ready`、`beat`、`reset`、`closed`。

## 2. 连接

```text
GET /api/projects/:projectId/events/stream?after=<上次的位置>
Authorization: Bearer <令牌>
Accept: text/event-stream
```

- 用 `fetch` 读流，不用 `EventSource`（它带不了 `Authorization`）。关掉这个请求的总超时。
- 每帧是 `event: <kind>`、一行 `data: <JSON>`，存下来的事件和 `beat` 另有 `id: <序号>`。`data` 里也有 `kind`，只看 `data` 就够。
- `after` 是整数，大于等于 0，只写数字；空着或写别的都回 400。也认 `Last-Event-ID` 请求头，两个都有时以请求头为准，和 `work-board/stream` 一样。
- 不认识的 `kind` 忽略。`ready.protocol` 比自己认识的大就停下，提示升级客户端。

帧的顺序：

1. 带了 `after`：先是漏掉的事件，再是 `ready`。接不上时先是 `reset`，再是 `ready`。
2. 没带 `after`：直接是 `ready`，从现在开始。
3. `ready` 之后，马上补发正在写、还没写完的聊天条目（`chat.item`，正文是到目前为止的全文），然后是实时的帧。

## 3. 客户端照着做

**位置怎么存。** 只存一个数，按“服务地址、项目、身份”各存一份。收到存下来的事件、`ready`、`beat`、`reset` 时，更新成其中的 `seq` 或 `head`。先把这个事件的处理结果写进本机，再存位置，放在同一个 SQLite 事务里。

**第一次打开。** 顺序不能反，反了会漏掉中间的变化：

1. 不带 `after` 连接，等 `ready`，存下 `head`。
2. 再用读接口取各页数据。
3. 取的过程中到的事件照常处理。

**断了再连。** 带上存的位置重连。间隔 1、2、4 秒，加随机抖动；有人在看时最长 5 秒，没人看或没有网络时最长 30 秒；收到 `ready` 后清零。45 秒没收到任何东西就当断了，主动重连。电脑睡醒时立刻重连，不等间隔。

**每次收到 `ready`**（第一次除外）：重读屏幕上打开的会话的时间线，其他会话的聊天标成过期，打开时再读。断开时错过的聊天文字只能这样补。页面不清空，标“正在核对”。

**收到每种帧做什么：**

| 帧 | 做什么 |
| --- | --- |
| `object.changed` | 本机那一份的版本小于 `revision` 就标过期；正在屏幕上才立刻重读，否则打开时再读。`revision` 为空表示只有附属内容变了（例如任务的交付、依赖），版本号没涨，直接标过期。100 毫秒内同一对象合成一次读 |
| `decision.changed` | 重读 `GET /api/projects/:id/decisions-for-me` |
| `session.state` | 更新列表和页头，重读这个会话和它的席位。第一次打开和收到 `reset` 之后，起始值从 `GET /work-board` 取，算法见第 4 节 |
| `chat.delta` | 看 `offset`：等于屏上这一条正文的长度就接上；小于就忽略；大于，或者没有这一条，就重读时间线 |
| `chat.item` | 按 `entry.id` 整条替换，没有就加上 |
| `chat.turn` | 按 `turn.id` 整个替换 |
| `chat.reset` | 这个会话标“正在核对”，重读它的时间线 |
| `scene.changed` | 正开着这个会话的现场，就重读 `what` 里说的：`changes` 改动、`files` 目录、`processes` 进程。每次收到 `ready` 也重读一次。见[会话现场](session-scene.md#6-推送) |
| `reset` | 存 `head`；本机这个项目的内容全部标过期，按读接口重取。不弹错误，不断开 |
| `ready`、`beat` 里的 `writable` | `false` 表示服务现在只能看、不能写，正在自己恢复：库还连得上时读照常，写请求会回 503。变成 `false` 和变回 `true` 时各立刻来一拍 `beat`，不等间隔。没有这个字段的是旧版本服务，按能写算 |
| `beat` | 存 `head`，记下“还连着” |
| `closed` | 见第 6 节 |

`objectType` 对应的读接口（都在 `/api/projects/:id` 下）：

| `objectType` | 重读 |
| --- | --- |
| `task` | 任务详情和任务列表。交付、验收、分派、依赖、计划变了也报成 `task` |
| `document` | `documents/:id/revisions` 和文档列表 |
| `goal`、`stage` | `goals/:id`、`stages/:id`。里程碑信息变了报成 `stage`，目标登记了看哪个数、记了一次读数报成 `goal`。两样都要重读 `goal-map`，`stage` 还要重读 `decisions-for-me` |
| `role`、`discussion` | `roles/:id`、`discussions/:id`；都还要重读 `decisions-for-me`，职责提案和讨论里的提问在那里等人定。任务停在哪也跟着提问变，`discussion` 还要重读 `goal-map`。职责的试能力有了进展也报成 `role`，开着能力表就重读 `capability-check` |
| `message` | `session-messages/:id`。使用者和别的会话发来的话从这里来，不走 `chat.item` |
| `direct_input` | `sessions/:sessionId/direct-inputs/:id`。插进当前一轮的话 |
| `run` | `runtime/runs/:id` |
| `seat` | 席位列表。登记、换主会话，或发给席位的话变了；开着这个智能体的聊天就按[读聊天](agent-seats.md#读聊天)重读 |
| `session` | `session-work/owned:<sessionId>`。会话的设置变了；在做还是闲着看 `session.state` |

**按时间过期的决定**没有事件准时到：到了 `expiresAt` 客户端自己把它从“等你”里拿掉，服务随后会发 `decision.changed`。

**长回答。** 一条正文最多推 16000 字，和时间线一致。到了就整条再发一次 `chat.item`，带 `truncated: true`，之后不再有增量；全文用 `timeline/items/:itemId` 读。

**命令输出**第一版不推，只推步骤的开始和结束。

## 4. 会话状态

从上往下看，先中哪条算哪条：

| `state` | 条件 |
| --- | --- |
| `closed` | 会话已关闭 |
| `starting` | 已登记或正在创建。自己开的会话在会话列表里多一种：建好了、第一句还没开始做，也是 `starting`（[自己开会话](own-sessions.md)），这里的事件说 `idle` |
| `unknown` | 服务确认不了它的状态 |
| `blocked` | 恢复门关着，等人处理 |
| `working` | 有没结束的 Run，或有正在处理的消息 |
| `idle` | 以上都不是 |

状态没变也可能再来一次：[引擎跑歪了](codex-integration.md#引擎跑歪了)的 `troubles` 有了、变了、没了，自己开的会话的帮手开工、停了，或者换了一条命令（`helpersAtWork`、`helpers`；换命令最多每 4 秒一次），都这样通知。收到就重读这个会话和它的席位。服务被强行停掉时来不及通知，所以每次收到 `ready`，把手里带着这两样的会话和席位也重读一次。

“正在做”和调度板的 `current` 用同一判断。起始值这样从 `GET /work-board` 算：`state` 不是 `ready` 就按表里前三条；`health.recoveryGate` 是 `blocked` 就是 `blocked`；`current` 有值就是 `working`；其余是 `idle`。`session-work` 目录里看不出 `blocked`，不要用它算。模型额度暂停不改这个状态，看 `health.providerHeld`。

## 5. 谁看得到什么

按连接时的身份算，在服务里过滤：

| 帧 | 谁收得到 |
| --- | --- |
| `object.changed`、`session.state` | 项目成员；其中 `direct_input` 只给对这个会话有 `session` 权限的身份 |
| `decision.changed`，决定请求 | 提的人、被问的人、有任务决定权的人；其他人连“有这么一条”都不知道，和单条读取一致 |
| `decision.changed`，会话里的提问 | 对这个会话有 `session` 权限的身份 |
| 全部 `chat.*`、`scene.changed` | `session` 类别，并受 `sessionIds` 限制。内容用时间线同一个投影函数处理 |

**可能收到自己读不了的编号。** 有的对象单条读取还要看作者或决定权，推送口不做这一层。客户端重读时收到 403 或 404，就当这个对象不存在，不报错、不重试。

没有聊天权限的身份，`ready.chat` 是 `false`，一般对话照旧从时间线接口读。连上时和之后每 30 秒，都按当前令牌文件重算一次权限；变了就断开。令牌文件只会收紧权限：新加的权限和其他接口一样，重启服务才生效。

执行中的 worker 凭据不能连。经 Hub 转发的请求也不能连：Hub 的转发是一问一答，最多等 60 秒，传不了流。

## 6. 出错和断开

连上之前，用普通的 HTTP 状态：

| 状态 | `code` | 客户端 |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | `after` 不是整数。改代码 |
| 401 | `UNAUTHENTICATED` | 令牌不对或已收回。停止重试，回登录页。留着没发的草稿，删掉这个身份的其他本机内容 |
| 403 | `FORBIDDEN` | 不是项目成员，或是 worker。停止重试。留着没发的草稿，删掉这个项目的其他本机内容 |
| 404 | `NOT_FOUND` | 没有这个项目。停止重试 |
| 501 | `STREAM_VIA_HUB_UNSUPPORTED` | 经 Hub 连的。停止重试，说明原因 |
| 503 | `RESULT_UNCONFIRMED` | 按间隔重试。服务在握手中停机时也是这个 |

连上之后，服务主动断开时先发 `closed`：

| `code` | `retry` | 客户端 |
| --- | --- | --- |
| `UNAUTHENTICATED`、`FORBIDDEN` | `false` | 同上面 401、403 |
| `PERMISSIONS_CHANGED` | `true` | 权限变了但还是成员。重连；新的 `ready.chat` 是 `false` 就删掉本机的聊天细节 |
| `SLOW_CONSUMER` | `true` | 读得太慢：积压超过 1 MB，或补读漏掉的事件时 30 秒没读完一页。重连续上 |
| `SHUTTING_DOWN`、`STREAM_FAILED` | `true` | 重连续上 |

没有 `closed` 就断了，按网络断开处理。

## 7. 服务这边

代码在 `apps/coordinator/src/project-events/`，读库在 `packages/adapter-postgres/src/project-events.ts`，表和触发器在迁移 199。

**一行事件。** `project_event` 每行记一个对象：种类、对象类型和 ID、版本、状态、会话、时间、序号。没有标题和正文。决定请求另存提问人和被问人，只用来过滤，不发给客户端。同一事务里同一对象只留一行；版本取最后的。`seatId` 不进表：读事件和发聊天帧时，按当时以那个会话为主会话的席位补上，没有就是空。聊天帧用的对照表每个项目缓存一份，读到 `seat` 事件时刷新，所以换主会话后最多晚一次轮询。

**怎样保证不漏。** 数据库触发器写事件，应用代码不改：

- 任务、文档一侧，现有的触发器已经把任务、修订、交付、验收、分派、依赖等表的变化写进 `leader_work_change`，在那一张表上接一个触发器就都有了。“交了”、真用约定和真用记录（迁移 200）也走这张表，报成它们所属任务的变化。
- 其余的表各挂一个：决定请求和它的送达、会话提问、目标、阶段、职责、讨论、消息、插话、Run、会话、恢复门、消息处理，还有几张不经过 `leader_work_change` 的任务附属表。

**加新表时**，带 `project_id` 的表必须二选一，否则 `packages/adapter-postgres/test/project-events.test.ts` 不过：

- 要发事件：挂一个名叫 `project_event_change` 的触发器，或写进 `leader_work_change`。
- 不发：在那个测试的 `silent` 名单里写上表名和原因。

挂触发器用公用函数，四个参数依次是：对象类型、ID 列、版本列、会话列；没有版本或会话就写 `-`。迁移 201 的席位表这样挂：

```sql
CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON agent_seat
  FOR EACH ROW EXECUTE FUNCTION project_event_object('seat','seat_id','-','current_session_id');
```

- 从属的表（例如席位的历任、发给席位的话）也报成它所属的对象，版本和会话都写 `-`。
- 新的对象类型要先加进 `projectObjectTypes` 和 `project_event` 的类型约束；`seat` 已经加好。
- 普通的 `AFTER` 触发器就行，不要做成延迟触发器：延迟触发器会让以后“先回填、再改表”的迁移报错。

**序号不乱，也不加死锁。** 业务表上的触发器只记“谁变了”，不等任何锁。所以 `project_event.project_id` 故意不设外键：外键检查要锁项目那一行，会等建队伍、改分工这类先锁住项目行的事务，还可能和它们死锁。到提交那一刻，才拿一把只在这里用的项目锁（`project-event:<项目>`）并分配序号，所以同一项目里序号大的不会先提交。会话状态也在拿到锁之后才读，是提交时的值。

这把锁必须是事务里最后等的东西。只靠“延迟到提交”不够：提交时才查的外键也会等行锁，可能排在它后面。所以分两步：第一步和这些外键检查同一轮，只负责排队；第二步在下一轮，才按固定顺序拿锁、编号。

**写入多花多少。** 本机测试库，落盘打开，中位数：

| | 一次一笔 | 24 笔同时写 |
| --- | --- | --- |
| 建任务（整条命令） | 1.5 → 1.7 毫秒 | 34 → 36 毫秒 |
| 改会话 | 0.14 → 0.21 毫秒 | 1.2 → 2.2 毫秒 |
| 写一条消息 | 0.20 → 0.29 毫秒 | 2.6 → 4.0 毫秒 |

**保留。** 7 天，每 6 小时清一次，和调度事件一起。清到哪里记在 `project_event_floor`，比它旧的位置收到 `reset`。

**恢复备份之后**，客户端手里的旧位置要全部作废：恢复的库里序号倒退了，之后又会涨过那些位置，单看大小认不出来。`scripts/restore.mjs` 恢复完自己做这一步，把序号往前跳一段，让所有旧位置都收到 `reset`。做不成，它就说恢复没做完，并写出还差哪一句。用别的办法恢复的，启动服务之前自己执行一次：

```sql
SELECT project_event_invalidate_positions();
```

**读库次数。** 每个项目只有一个循环在读，没人连就停。实测：

| | 没人连 | 1 个连接 | 10 个连接 |
| --- | --- | --- | --- |
| 平时，每秒 | 0 次 | 1 次 | 1 次 |
| 来一个变化，多读 | — | 2 次 | 2 次 |

每个连接刚连上时另查一次项目；带着位置来的再补读事件，每页两次。每 30 秒重算权限只读令牌文件，所有连接共用一次。

**聊天文字多快到。** 在同一台机器上，用假的原生进程按 App Server 协议吐字，量到客户端收到为止：每 50 毫秒吐一段时，中位 0.8 毫秒，最慢 5.4 毫秒；每 5 毫秒吐一段时，中位 15 毫秒，最慢 32 毫秒，因为 30 毫秒内的文字会并成一帧。真实模型和真实网络的时间另加。

**Claude 会话也逐字出来。** 正文和思考都有 `chat.delta`。条目的编号是“模型消息编号 + 第几块”，从第一个字起到写完、到历史记录都是同一个；升级前的旧记录编号不变，照常读。工具只推名字、开始和结束，输入和结果都不推；自己开的会话跑的命令例外，推的跟 Codex 的命令一样。

**写到一半断了的那段。** 模型连接断开时，Claude 会重新问一次，从头再写。断掉的那段收到一条 `state: "interrupted"` 的 `chat.item`，重写的是另一条。断掉的那段不进历史记录，重读时间线后就没有了。使用者点停止则不同：已经写出的半段会留下。
