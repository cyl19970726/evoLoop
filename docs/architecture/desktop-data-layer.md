# 桌面客户端的数据层

这一页回答：在新客户端里写一个页面，怎样拿数据、怎样发话、断网时会拿到什么。读者是写页面的人（第一批的 C2）和改数据层的人。推送口的规则见[项目事件流](project-events.md)，为什么这样分见[桌面客户端](desktop-client.md)。

**状态：可用。** 登录、连接、读取、聊天、发话、命令、本机一份、草稿、长列表都已实现，对着真的协调服务和真 PostgreSQL 走过一遍（运行时是替身，数据是造的）。打包后的应用量过快慢，放一小时回来还差一点（[第 12 节](#12-快和放到后台)）。代码在 `apps/desktop`，类型以 `src/shared/bridge.ts` 为准。

## 1. 先记住三条

1. 页面只用 `src/renderer/data/hooks.ts` 里的东西。页面没有令牌，不能联网，也没有 Node。
2. 页面不管缓存、重连和重取。订阅一次，先拿到本机存的，之后每次变化自动来。
3. 页面不清屏。`data` 有值就一直显示，`freshness` 只决定旁边写什么。

## 2. 订阅一个对象

```tsx
const { data, readAt, freshness, error } = useResource("task", taskId);
const decisions = useResource("decisions");   // 等你的事
const team = useResource("team");             // 团队里的智能体
```

| 名字 | 要不要 ID | 名字 | 要不要 ID |
| --- | --- | --- | --- |
| `decisions`、`team` | 不要 | `task`、`document`、`goal`、`seat` | 要（`seat` 用席位 ID） |
| 下表的列表、`me`、`zone` | 不要 | `role`、`discussion`、`session`、`recovery`、`inputs` | 要（后三个和 `session` 用会话 ID，不是 key） |

列表一次读多少（按编号排的，第一页不是最新的）：

| 名字 | 最多 | 读不全时 |
| --- | --- | --- |
| `tasks`、`documents` | 一页 100 | `nextCursor` 不为空 |
| `goals` | 500 | `nextCursor` 不为空 |
| `stages`、`milestones` | 全部 | — |
| `openWork`：没完的任务，最急的在前 | 1000 | `more` |
| `closings`：按项目时区的日期，今天办完的任务 | 当天 20000 条任务事件 | `more` |

有[席位](agent-seats.md)的职责，团队里一个席位一行，聊天按席位读和发，换了主会话还是同一条，中间写一行交接；没登记席位的职责跟一个会话聊，选定以后不换，直到它关闭。

`recovery` 是停住的原因（没停住时也读得到），连同服务给人看的那句话（`hold`，取自插话能力的回答；只有 `hold.canRelease` 为真页面才给放行按钮，原因没读到也不给，写闸上记的失败类别），`inputs` 是提问和回答（最新 20 条），`me` 是能不能放行，`zone` 是项目定时任务共用的时区（不一致或没有时为空，用本机时区）。日期和时刻一律走 `shared/day`。

读不全时页面写“还有更多”，数出来的数不当总数写。`closings` 带着它是哪一天的 `day`；过了零点页面不再用，重新读。

`freshness` 四种：

| 值 | 意思 | `data` | 页面写什么 |
| --- | --- | --- | --- |
| `current` | 和服务一致 | 有 | 不写 |
| `checking` | 正在核对或重取 | 有；第一次读时是 `null` | 不写；`null` 时画空位 |
| `saved` | 没连上，是 `readAt` 时读的 | 有；从没读过时是 `null` | 侧栏已写“离线，内容截至几点”，页面不重复；`null` 时写“离线，这一页还没读过” |
| `failed` | 这次没读成 | 之前读到的，或 `null` | `error.message` |

要加一种能读的东西：`src/shared/resources.ts` 加名字和类型，`src/main/resources.ts` 加路径、版本和哪些事件让它过期，`test/parts.test.ts` 的对照表加一行。页面不能自己给路径。

## 3. 一段聊天

```tsx
const { data: chat, freshness } = useChat(member.chat);   // member 来自 team，chat 原样传，不要拆开看
```

- `chat.segments`：从旧到新。换过主会话就有几段，`handover` 不为空时在这段上面画一行交接。
- `segment.entries`：从旧到新，类型就是现有时间线的 `WorkspaceEntry`。正在写的那条，正文自己变长；没变的条目对象不变，列表不用重画。
- `segment.turns`：按 `entry.turnId` 找这一轮，任务在 `turn.origin.taskId`，用来折任务卡。
- 第一次给最近 200 条，本机有就先给本机的。`chat.older`：`more` 时调 `ask("chat.older", { spaceId, target })` 往上翻，一次 200 条。
- 服务在列表里把长消息截到 4096 字节，约 1300 个汉字，标 `truncated`。画一条消息的组件里调 `useWholeMessage(sessionKey, entry)`，画到了就自动取全文，原地变长。一步的完整输入输出要点开才取：`ask("chat.entry", …)`，只在回答里，不存本机。
- 聊天里的图：`entry.media` 里 `kind` 是 `image` 的，用 `ask("chat.media", { spaceId, sessionKey, mediaId, variant })` 取，`variant` 是 `thumb` 或 `original`，回 `{ mediaType, bytes }`。只给 PNG、JPEG、GIF、WebP，最大 10 MB；其他类型、太大、断线、没权限都是 `ok: false`。每次都问服务，不存本机，断网时没有图。用 `new Blob([bytes], { type: mediaType })` 画，不看了就 `URL.revokeObjectURL`。
- 一轮被打断时，没做完的步骤 `state` 是 `unknown`，不会一直写“正在”。
- `chat.session`：`working`、`idle`、`blocked` 等，同[事件流第 4 节](project-events.md#4-会话状态)。

文字按屏幕刷新合并，一帧最多来一次。拼接、漏字重取都在主进程做完：

- 刚打开、断开过、发现少了一截时，主进程先不把新到的帧接上去，攒着；读回来的页和断开前就有的条目接上以后，再按先后放。所以画面上不会出现“中间缺一段，看着却是连着的”。
- 说到一半时打开，读回来的正文和攒着的增量会重叠，只接多出来的尾巴。
- 往回翻 6 页还接不上，就放下旧的，从最新一页重新开始，上面标 `more`。

用 `LongList` 画，不要自己把全部条目画出来：

```tsx
<LongList key={name} name={name} label="对话" items={entries} keyOf={entry => entry.id} render={line}
  onNearStart={() => ask("chat.older", { spaceId, target })} onFollowing={setFollowing} after={outgoing} />
```

| 要点 | 说明 |
| --- | --- |
| `name` 和 `key` | 同一个值，一段聊天一个。位置和行高按它记住，切回来还在原处 |
| `render`、`keyOf` | 函数要固定（写在组件外或用 `useCallback`），没变的行才不重画 |
| 停在最新 | 停在末尾时跟着新内容走；往上翻了就不动，上面加旧的、下面来新的都不跳。`toEnd()` 回到最新，`to(key)` 到某一条 |
| 限制 | 没画出来的行，系统自带的页内查找找不到 |

## 4. 发话

```tsx
const [text, setText] = useDraft(chatDraftKey(target));       // 边写边存，重开还在，断网也在
const reply = await ask("chat.send", { spaceId, target, content: text, fromBox: true });
if (!reply.ok) show(reply.error.message);                      // 断网是 OFFLINE：没发，草稿还在
```

`fromBox` 只有输入框发话时给：这时才清掉草稿。按钮替人说的话（放行后的“接着做”、对提问方说的一句）不带它，写了一半的草稿还在。

返回成功只表示已记在本机并开始发。不显示那段对话的地方发话（提问卡上对提问方说的一句）带 `wait: true`：等服务回话才返回，多带 `state` 和 `error`，被拒就在原处说。

之后看 `chat.outgoing`，它的条目出现在聊天里就从这里消失：

| `state` | 意思 | 页面给什么 |
| --- | --- | --- |
| `sending` | 正在发 | 照常显示这句话。智能体闲着或能插话时，服务一收下它就进聊天，不经过 `waiting` |
| `waiting` | 服务收下了，对方还没读；`error` 写原因 | 写原因 |
| `unconfirmed` | 可能到了：没等到回答，或发到一半应用关了。正按原操作号查，客户端从不自己重发 | “再发一次” → `chat.retry`，同一个操作号，不会发两遍 |
| `unconfirmed`，且 `error.code` 是 `DELIVERY_UNCONFIRMED` | 插话登记了，但没人能确认智能体收到。服务和客户端都不自动重发，会继续核对 | 写 `error.message`；“再说一遍” → `chat.retry`，这时是一条新消息，它可能听到两遍；“改一改” → `editMessage` |
| `refused` | 服务没收，或根本没离开这台电脑 | 写原因；“改一改” → `editMessage(spaceId, target, operationId)`，字放回输入框，接在正写着的前面 |

默认 `whenBusy: "interject"`（插话），插不了时服务自动排队；要排队就传 `"queue"`。

目标是席位（`{ seatId }`）时发给席位接口，进哪个会话由服务定，换了主会话也一样发；没听到回答就按席位消息编号去问。扣在席位上、还没进会话的话写服务给的原因；发话人自己能撤（`chat.withdraw` → 席位的撤回接口，版本变了重读再撤），别人扣着的话按“别人发来”画（`other`）。每次读完席位，写着等待、又不在扣着和没确认两张单子里的话，按编号再问一次。发给这个席位某个会话、还没落定的话（提问卡上说的那句）在席位聊天里也列出来，“改一改”放回正看着的输入框（`chat.edit` 的 `into`）。席位接受了插话（`delivery` 是 `interjected`）时，这句话直接进对话，不再留在下面排队；对话没开着时先记在本机，下次打开时放进去。

席位聊天里每一段只显示那一任期间说的话（[agent-seats.md](agent-seats.md) 的“读聊天”）。服务的实时缓存带着早已结束的轮次，只有正在跑的轮次里还没有发送时间的条目算“正在写”。往上翻时先把最新的、还没读全的那一段读全，更早的段才接在上面；一段读不到（没有权限、已经没有了）就画一行说明，再往上接。连读 10 批都没有可显示的，停在 `older: "paused"`，页面给“接着读更早的”。席位聊天变化时只发变化（`patches`），段数或段的先后变了才整个重发。

## 5. 其他操作

```tsx
const reply = await ask("command.run", { spaceId, command: { type: "decision.request.answer", requestId, expectedVersion, answer } });
```

项目号和操作号由主进程加，并按服务的命令 schema 整条校验。结果三种：`applied`、`rejected`（`currentVersion` 不为空就是别人先改了，重读再说）、`unconfirmed`（留在 `useOperations()` 里继续查；过了 30 秒服务仍说没听过这个操作号，就放开，让人重选，先前那次若还是到了，版本号会让第二次被拒）。现在放行四种命令：`decision.request.answer`、`session.input.reply`、`session.message.cancel`、`runtime.session.recovery.resume`。要加就改 `pageCommandTypes`。

`ask` 不抛错，看 `ok`。打开外面的链接用 `ask("external.open", { url })`，只放行 `https:` 和 `mailto:`。

## 6. 断网时

| 做什么 | 结果 |
| --- | --- |
| 打开看过的对象、聊天 | 立刻有内容，`saved` |
| 打开没看过的 | `data: null`，`saved` |
| 发话、命令 | `OFFLINE`，不发也不排队 |
| 写草稿 | 照常 |
| 连着，但有一次没读成 | `failed`，旧内容照样在；隔 2、4、8 秒这样再读，最长隔 1 分钟，不停。只有服务自己说 401、403、404 才不再读 |
| 连上以后 | 自动核对，变了的换成新的，不清屏 |

## 7. 几个项目同时登录

开着的只有一个；其他登录着的项目各留一条推送连接，只收存下来的事件，只维护两样：等你的事有几件、团队里谁在做什么。它们的聊天文字收到就丢，不解析。

- `useApp().waiting[spaceId]` 是每个项目等你的件数，没有这一项就是还没读到。Dock 上的数字是各项目相加。
- 切到另一个项目时，它的连接已经在，从本机一份画起。
- 断了以后隔 1、2、4 秒再试，之后窗口看得见时每 5 秒一次；藏着，或电脑没网时，最长 30 秒一次（服务在本机的不看有没有网）。
- 这几种时候不等间隔，立刻重连：窗口被看到、点“重试”、电脑睡醒、网络恢复、同一个服务的另一个项目刚连上。

多一条连接的开销，量法见 `scripts/cost.ts`：小项目开着，后面加一个真实大小的项目（15 个智能体、600 个任务、2000 篇文档），和只开小项目比，各三次取中位数。

| | 只开小项目 | 后面多连大项目 | 多花 |
| --- | --- | --- | --- |
| 内存，全部进程 | 128 MB | 134 MB | 约 6 MB |
| 其中主进程 | 50 MB | 51 MB | 约 1 MB |
| 闲着，每分钟用 CPU | 100 毫秒 | 104 毫秒 | 分不出来 |
| 大项目里五个智能体各答一轮，每分钟用 CPU | 37 毫秒 | 60 毫秒 | 约 23 毫秒 |

## 8. 本机存什么

每个“服务地址、项目、身份”一个 SQLite 文件，用 Electron 自带的 `node:sqlite`，没有要编译的原生包。定义在 `src/main/schema.ts`。

| 表 | 放什么 |
| --- | --- |
| `sync` | 事件位置、这个身份能看什么、最后一次听到服务的时间 |
| `resource` | 按名字读到的原样 JSON、版本、读于何时、是否过期 |
| `chat`、`chat_entry`、`chat_turn` | 一个会话最近的条目和轮次，去掉工具的完整输入输出 |
| `draft` | 没发的话 |
| `outgoing` | 发出去还没有结果的操作，先写再发，重开后按原操作号查 |

一个事件改的内容和它的位置在同一个事务里写。令牌不在库里：用 Electron `safeStorage` 加密后存成单独文件，解密的钥匙在系统钥匙串。

| 发生什么 | 令牌 | 读来的内容 | 没发的话 |
| --- | --- | --- | --- |
| 退出登录（这个身份的所有项目一起退） | 删 | 删 | 删；有的话先问一次 |
| 令牌失效 | 删 | 删 | 留着；同一个身份再登录就回来，别的身份看不到 |
| 不再是项目成员 | 留；没有别的项目了就删 | 删这个项目的 | 留着，同上 |
| 权限变小 | 留 | 删 | 留着 |
| 钥匙串一时不给读 | 留 | 留 | 留着；可以重试 |

**权限每次连上都核对。** 没连着时权限变了，没人会来说，所以每次连上后问一次 `/api/session`；没问成就按 2、4、8 秒再问。

**只认服务自己的拒绝。** 401 要带 `UNAUTHENTICATED`，403 要带 `FORBIDDEN`，才算令牌失效或没权限。中间的代理、占了同一个端口的别的程序说什么都当“连不上”，不退出、不删东西。

**本机存不下或打不开时，聊天照常能用。** 原因在 `useApp().storage`，由 `App.tsx` 写在窗口最下面，页面不用管。

| 出了什么事 | 客户端怎么做 |
| --- | --- |
| 运行中写不进去：磁盘满、没有权限 | 连接不断，内容和刚写的话先放在内存里。能写了，下一次写时补上话，读来的内容标过期重读 |
| 打开时发现文件坏了，或来自更新的版本 | 旧文件改名 `….broken-时间` 留着，另建一份，能读出来的草稿和没结果的话搬过去。旧文件 60 天没动过就删，退出登录时一起删 |
| 打开时因为别的原因打不开 | 不动文件，这次只用内存 |
| 要删的内容写不进“删除” | 整个文件删掉，没发的话写进新的一份 |

启动时不等钥匙串：先显示本机内容，令牌到了再连，没有令牌时一个请求都不发。

## 9. 目录

```text
apps/desktop/
  src/shared/    两边共用：bridge.ts（全部接口）、resources.ts（能读什么）、team.ts、chat.ts
  src/main/      主进程：client.ts（登录、几个项目）、space.ts（一个项目）、link.ts（推送连接）、again.ts（没读成隔多久再读）、store.ts + schema.ts（本机一份）、
                 chats.ts + chat-log.ts（聊天读取与合并）、outbox.ts（发话）、menu.ts（应用菜单）、
                 api.ts（唯一加令牌的地方）、team.ts（团队和聊天对象）、seat-chat.ts + seat-send.ts（席位聊天的读和发）、requests.ts + ipc.ts（校验页面的请求）、vault.ts、page.ts、window.ts
  src/preload/   只把两个函数交给页面
  src/renderer/  页面：data/（取数）、shell/（侧栏和页头）、login/、list/（LongList）、pages/（C2 写这里）
  test/          单元测试；breaks.test.ts 试断开、读失败、磁盘满、别人占了端口；fixture/service.ts 是假服务
  scripts/       build.mjs 构建，look.ts 对着假服务开一遍并截图；
                 stand/ 起一套真服务和真实大小的数据，walk.ts 对着它走一遍，measure.ts 量快慢，
                 hour.ts 放一小时再回来，away.ts 量关着窗的开销，
                 cost.ts 量多一条连接的开销；package.mjs 打包
```

加一页：`pages/` 写页面，`shell/Shell.tsx` 放进去，`shell/places.ts` 加一行。侧栏只列做好的页。

## 10. 怎样测试

| 命令 | 试什么 |
| --- | --- |
| `node --import tsx --test apps/desktop/test/*.test.ts` | 主进程逻辑对着假服务，不用 Electron，约 3 秒；检查里跑的是这个 |
| `npm run build --workspace @evoloop/desktop` | 类型和打包 |
| `npm run look --workspace @evoloop/desktop -- 图片目录` | 开真的 Electron 走一遍并截图；用临时目录和假钥匙串，不碰装好的客户端 |
| `node --import tsx apps/desktop/scripts/stand/stand.ts up 目录` | 起真的协调服务、自己的 PostgreSQL，造两倍于现有实例的数据，约 10 秒。`down` 全部停掉并删除。要 `npm run build` 过，`EVOLOOP_PG_BIN_DIR` 指向 PostgreSQL 18 |
| `node --import tsx apps/desktop/scripts/walk.ts 目录 图片目录` | 对着它走一遍：换错令牌、登录、发话和插话、退出再开、停一分钟服务、断网打开、退出登录，约 2 分钟 |
| `node apps/desktop/scripts/package.mjs --measure`，再跑 `measure.ts`、`hour.ts` | 用打包后的应用量，用法写在脚本开头 |
| `npm run start --workspace @evoloop/desktop` | 开发时自己开 |

先跑一次 `npm run build:packages`。

## 11. 安全

- `contextIsolation`、`sandbox` 打开，Node 关闭，不许 `webview`；页面从自己的地址 `evoloop-desktop://app` 加载，不用 `file:`。
- 内容安全策略默认全禁，`connect-src 'none'`：页面自己连不了任何地址。
- 每个请求先看是不是我们自己的页面、顶层框架，再按 schema 校验；多一个字段也拒绝。页面只能给名字和 ID，不能给路径。
- 服务地址只收 `https:`；`http:` 只许本机回环。遇到跳转就停，令牌不会被带到别的地址。
- 登录时令牌从输入框进主进程一次，之后没有任何接口能读回来。

## 12. 快，和放到后台

要达到的数字，都用真实大小的数据量：

| 做什么 | 数字 | 靠什么 |
| --- | --- | --- |
| 点开应用 | 1 秒内看到上次的内容 | 页面文件装在应用里；先读本机一份，不等网络，也不等钥匙串 |
| 来回切智能体 | 0.1 秒内有内容，不白屏 | 离开后 60 秒内还订阅着，直接画；更久的从 SQLite 读最近 200 条 |
| 放一小时再切回来 | 0.1 秒内有内容，不白屏 | 见下面“放到后台” |
| 快速滚长聊天 | 不掉帧 | 只画看得见的部分；没变的条目对象不变，不重画 |

**没有轮询。** 变化只从推送来；断线怎样重连见[第 7 节](#7-几个项目同时登录)。

**长列表。** 聊天和长目录都用 `LongList`（[第 3 节](#3-一段聊天)），只画看得见的和上下各一屏。

**放到后台：**

- 点关闭只是藏起窗口，页面留着；点 Dock 图标就回来，菜单里的“退出”才结束。切回来还在原来的位置。
- **后台节流关掉了**（`main/window.ts`）。节流时放一小时，页面几乎整个被换出内存，回来自己要 0.1 秒才画出来；关掉后约四分之一。代价见下表。
- 所以页面不知道自己的窗口关了：`document.hidden` 一直是假，别靠它。关窗和最小化时主进程在 `<html>` 上放 `data-away`，CSS 动画随之停住；用脚本一直画的，自己看这个标记停。
- 藏着时主进程照常收事件、写本机。正在写的文字改为一秒最多给页面送一次。
- 页面进程被系统收走，就自动重新加载，从本机一份画回来。10 秒内连着没两次，第二次等 5 秒。
- 系统可能把久不用的页面换出内存，这一点挡不住，只能让要换回来的少。

**量到的数字。** 用打包后的应用，对真的协调服务；数据是造的，真实大小的两倍（最长一段 20,000 条，另一段一轮 400 步、单条正文 16,000 字），16 GB 内存、60 Hz 屏幕的 Mac，同时有别的程序在跑。毫秒，2026-12-23。页面是占位的那两页，换成正式页面要重量。

| 做什么 | 中位 | 最差 | 几次 |
| --- | --- | --- | --- |
| 点开应用，看到上次的内容 | 347 | 402 | 20 |
| 第一次打开一个智能体，要等服务 | 67 | 83 | 15 |
| 来回切，离开不到 60 秒 | 14 | 33 | 30 |
| 离开 60 秒以上再切，从本机一份读 | 31 | 39 | 30 |
| 每秒 8000 像素滚两段长聊天，各三趟，约 1800 帧 | 掉 0 帧，空白 0 帧 | 最长一帧 19 | 6 |

- 点开应用前后共量过 120 次，有一次 1113 毫秒，没能再碰到，原因不明；其余都在 0.6 秒以内。
- **没量：** 开机后的第一次。要清系统的文件缓存，得有管理员权限。

**放一小时。** 每两分钟有一个智能体说话，电脑内存偏紧，这一小时整台电脑往磁盘换出 1.5 GB。每种做法只有一次，从 `open` 应用算起；`open` 这个命令自己要 60 到 100 毫秒。

| 做法 | 回来看到内容 | 其中页面自己用 | 页面还在内存里 | 这一小时用 CPU |
| --- | --- | --- | --- | --- |
| 节流，Electron 本来的样子 | 299 | 102 | 23 MB | 4.7 秒 |
| 关掉节流 | 166 | 24 | 46 MB | 5.5 秒 |
| 节流，每 20 秒轻推一次页面 | 199 | 72 | 22 MB | 4.7 秒 |

- 从点图标算，三种都超过 0.1 秒。选关掉节流：页面自己那一段最短。轻推没能把内存留住。
- 旧客户端放久了慢，多半是同一个原因：节流时页面的 55 MB 里有 54 MB 被压缩或换出。
- 关着窗时多花的 CPU，每分钟：闲着分不出来；打开的那段一直在长，1.4 秒对 0.5 秒。

怎么再量：`scripts/measure.ts`、`hour.ts`、`away.ts`，用法写在各自开头。

## 13. 打包成应用

```bash
npm run package --workspace @evoloop/desktop
```

得到 `apps/desktop/release/evoLoop Desktop.app`，约 250 MB，只给同一种芯片的 Mac，可以双击。它和旧客户端 `evoLoop` 的标识、数据目录、钥匙串条目都不同，两个能同时开。

- 做法是把 Electron 自带的应用改名、换图标，再把 `dist/` 放进去，没有另装打包工具。
- **签名是本机临时签名**，不造证书，不改系统信任。所以每次重打包后，系统可能再问一次能不能读钥匙串；发给别的电脑会被系统拦。
- 关掉了 Electron 的四个开关：当普通 Node 运行、`NODE_OPTIONS`、`--inspect`、`file:` 页面的额外权限。否则本机的别的程序能借这个应用的身份读钥匙串。
- `--measure` 只多留 `--inspect`，给量速度的脚本用，不要拿来日常用。

## 14. Electron 版本和下载

用 **45.8.2**（2026-12-18，当前最新稳定版，支持到 2027-04-27）。它自带 Node 24.24，和仓库要求的 Node 24 一致。版本写死，升级单独做。

从 42 版起，npm 包只有约 1 MB，安装时不下载程序本体；第一次启动才下载（128 MB，按包里的校验和核对）。GitHub 上的检查只做类型、打包和单元测试，不启动 Electron，所以不下载。
