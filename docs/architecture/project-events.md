# 项目事件流

这一页回答：客户端怎样连上项目事件流，收到每种帧该做什么，断了怎样接上，谁看得到什么。读者是写客户端的人，和在服务里加新表的人。它在整体里的位置见[桌面客户端](desktop-client.md#3-推送口)。

**状态：接口草案，尚未实现。** 类型在 `packages/contracts/src/project-events.ts`（`@evoloop/contracts/project-events`）。

## 1. 先记住一条：两类帧

| | 存下来的 | 只在内存的 |
| --- | --- | --- |
| 有哪些 | `object.changed`、`decision.changed`、`session.state` | `chat.delta`、`chat.item`、`chat.turn`、`chat.reset` |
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
- `after` 是整数，大于等于 0。也认 `Last-Event-ID` 请求头，两个都有时以请求头为准，和 `work-board/stream` 一样。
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

**断了再连。** 带上存的位置重连。间隔 1、2、4、8 秒，最长 30 秒，加随机抖动；收到 `ready` 后清零。45 秒没收到任何东西就当断了，主动重连。电脑睡醒时立刻重连，不等间隔。

**每次收到 `ready`**（第一次除外）：重读屏幕上打开的会话的时间线，其他会话的聊天标成过期，打开时再读。断开时错过的聊天文字只能这样补。页面不清空，标“正在核对”。

**收到每种帧做什么：**

| 帧 | 做什么 |
| --- | --- |
| `object.changed` | 本机那一份的版本小于 `revision` 就标过期；正在屏幕上才立刻重读，否则打开时再读。`revision` 为空直接标过期。100 毫秒内同一对象合成一次读 |
| `decision.changed` | 重读 `GET /api/projects/:id/decisions-for-me` |
| `session.state` | 更新列表和页头。值以 `session-work` 快照为准 |
| `chat.delta` | 看 `offset`：等于屏上这一条正文的长度就接上；小于就忽略；大于，或者没有这一条，就重读时间线 |
| `chat.item` | 按 `entry.id` 整条替换，没有就加上 |
| `chat.turn` | 按 `turn.id` 整个替换 |
| `chat.reset` | 这个会话标“正在核对”，重读它的时间线 |
| `reset` | 存 `head`；本机这个项目的内容全部标过期，按读接口重取。不弹错误，不断开 |
| `beat` | 存 `head`，记下“还连着” |
| `closed` | 见第 6 节 |

`objectType` 对应的读接口（都在 `/api/projects/:id` 下）：

| `objectType` | 重读 |
| --- | --- |
| `task` | 任务详情和任务列表。交付、验收、分派、依赖、计划变了也报成 `task` |
| `document` | `documents/:id/revisions` 和文档列表 |
| `goal`、`stage` | `goals/:id`、`stages/:id`。里程碑信息变了报成 `stage`。`stage` 还要重读 `decisions-for-me` |
| `role`、`discussion` | `roles/:id`、`discussions/:id`；都还要重读 `decisions-for-me`，职责提案和讨论里的提问在那里等人定 |
| `message` | `session-messages/:id`。使用者和别的会话发来的话从这里来，不走 `chat.item` |
| `direct_input` | `sessions/:sessionId/direct-inputs/:id`。插进当前一轮的话 |
| `run` | `runtime/runs/:id` |
| `session` | `session-work/owned:<sessionId>`。会话的设置变了；在做还是闲着看 `session.state` |

**按时间过期的决定**没有事件准时到：到了 `expiresAt` 客户端自己把它从“等你”里拿掉，服务随后会发 `decision.changed`。

**长回答。** 一条正文最多推 16000 字，和时间线一致；到了就不再有增量，条目带 `truncated: true`，全文用 `timeline/items/:itemId` 读。

**命令输出**第一版不推，只推步骤的开始和结束。

## 4. 会话状态

从上往下看，先中哪条算哪条：

| `state` | 条件 |
| --- | --- |
| `closed` | 会话已关闭 |
| `starting` | 已登记或正在创建 |
| `unknown` | 服务确认不了它的状态 |
| `blocked` | 恢复门关着，等人处理 |
| `working` | 有没结束的 Run，或有正在处理的消息 |
| `idle` | 以上都不是 |

“正在做”和调度板的 `current` 用同一判断。模型额度暂停不改这个状态，看会话快照。

## 5. 谁看得到什么

按连接时的身份算，在服务里过滤：

| 帧 | 谁收得到 |
| --- | --- |
| `object.changed`、`session.state` | 项目成员 |
| `decision.changed`，决定请求 | 提的人、被问的人、有任务决定权的人；其他人连“有这么一条”都不知道，和单条读取一致 |
| `decision.changed`，会话里的提问 | 对这个会话有 `session` 权限的身份 |
| 全部 `chat.*` | `session` 类别，并受 `sessionIds` 限制。内容用时间线同一个投影函数处理 |

没有聊天权限的身份，`ready.chat` 是 `false`，一般对话照旧从时间线接口读。每 30 秒按当前令牌文件重算一次权限；变了就断开。

执行中的 worker 凭据不能连。经 Hub 转发的请求也不能连：Hub 的转发是一问一答，最多等 60 秒，传不了流。

## 6. 出错和断开

连上之前，用普通的 HTTP 状态：

| 状态 | `code` | 客户端 |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | `after` 不是整数。改代码 |
| 401 | `UNAUTHENTICATED` | 令牌不对或已收回。停止重试，回登录页，删掉这个身份的本机内容 |
| 403 | `FORBIDDEN` | 不是项目成员，或是 worker。停止重试，删掉这个项目的本机内容 |
| 404 | `NOT_FOUND` | 没有这个项目。停止重试 |
| 501 | `STREAM_VIA_HUB_UNSUPPORTED` | 经 Hub 连的。停止重试，说明原因 |
| 503 | `RESULT_UNCONFIRMED` | 按间隔重试 |

连上之后，服务主动断开时先发 `closed`：

| `code` | `retry` | 客户端 |
| --- | --- | --- |
| `UNAUTHENTICATED`、`FORBIDDEN` | `false` | 同上面 401、403 |
| `PERMISSIONS_CHANGED` | `true` | 权限变了但还是成员。重连；新的 `ready.chat` 是 `false` 就删掉本机的聊天细节 |
| `SLOW_CONSUMER` | `true` | 读得太慢，积压超过 1 MB。重连续上 |
| `SHUTTING_DOWN`、`STREAM_FAILED` | `true` | 重连续上 |

没有 `closed` 就断了，按网络断开处理。

## 7. 服务这边（草案）

**表。** 迁移 199，只加不改：

```sql
CREATE TABLE project_event (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project(project_id),
  at timestamptz NOT NULL DEFAULT now(),
  tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  kind text NOT NULL CHECK (kind IN ('object.changed','decision.changed','session.state')),
  object_type text NOT NULL,
  object_id uuid NOT NULL,
  revision integer,
  state text,
  session_id uuid,
  audience text[],          -- 决定请求的提问人和被问人；空表示所有成员
  UNIQUE (project_id, tx, at, kind, object_type, object_id)  -- 同一事务里同一对象只留一条
);
CREATE INDEX project_event_project_seq ON project_event(project_id, seq);
CREATE TABLE project_event_floor (
  project_id uuid PRIMARY KEY REFERENCES project(project_id),
  floor_seq bigint NOT NULL  -- 清理过的最大序号；位置比它小就要重置
);
```

`seatId` 不进表，读出来时按会话补，席位登记合入后再填。

**怎样保证不漏。** 数据库触发器调用一个公用函数，应用代码不改：

- 任务、文档一侧，现有的触发器已经把任务、修订、交付、验收、分派、依赖等表的变化写进 `leader_work_change`，在那一张表上接一个触发器就都有了。
- 决定请求、会话提问、目标、阶段、里程碑、职责、讨论、消息、插话、会话、恢复门、消息处理，各加一个。
- 加一条测试：列出库里所有带 `project_id` 的表，每张必须写明“会发事件”或“不发，因为……”。以后加新表忘了写，测试就不过。

**序号不乱。** 触发器先拿现有的项目级锁（`leader-work:<项目>`）再取序号，同一项目里序号大的不会先提交。

**恢复过备份的库**，序号可能倒退后又涨过客户端的位置，单看大小认不出。恢复步骤要多一步：把序号往前跳一段，并把 `floor_seq` 设成跳过之后的值，所有旧位置就都会收到 `reset`。

**读库次数。** 每个项目只有一个循环在读，没人连就停：

| | 1 个连接 | 10 个连接 |
| --- | --- | --- |
| 平时，每秒 | 1 次，看最新序号 | 1 次 |
| 有新事件时 | 多读一页，发给所有连接 | 同左 |
| 每个连接刚连上 | 查一次项目，补一段事件 | 各自一次 |
| 每 30 秒重算权限 | 读一次令牌文件，不读库 | 共用一次 |

这是按设计算的，实现后实测。
