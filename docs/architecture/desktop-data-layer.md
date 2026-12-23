# 桌面客户端的数据层

这一页回答：在新客户端里写一个页面，怎样拿数据、怎样发话、断网时会拿到什么。读者是写页面的人（第一批的 C2）和改数据层的人。推送口的规则见[项目事件流](project-events.md)，为什么这样分见[桌面客户端](desktop-client.md)。

**状态：接口草案。** 登录、连接、读取、本机一份、草稿已实现；聊天、发话和命令的类型已定，调用时返回 `NOT_IMPLEMENTED`。只对假服务试过，没有连过真服务。代码在 `apps/desktop`，类型以 `src/shared/bridge.ts` 为准。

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
| `decisions`、`team` | 不要 | `task`、`document`、`goal` | 要 |
| `tasks`、`documents`、`goals`、`stages` | 不要，只有第一页；`nextCursor` 不为空就是还有 | `role`、`discussion`、`session` | 要（`session` 用会话 ID，不是 key） |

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
- 第一次给最近 200 条，本机有就先给本机的。`chat.older`：`more` 时调 `ask("chat.older", { spaceId, target })` 往上翻。
- `chat.session`：`working`、`idle`、`blocked` 等，同[事件流第 4 节](project-events.md#4-会话状态)。

文字按屏幕刷新合并，一帧最多来一次。拼接、漏字重取都在主进程做完。

## 4. 发话

```tsx
const [text, setText] = useDraft(chatDraftKey(target));       // 边写边存，重开还在，断网也在
const reply = await ask("chat.send", { spaceId, target, content: text });
if (!reply.ok) show(reply.error.message);                      // 断网是 OFFLINE：没发，草稿还在
```

返回成功只表示已记在本机并开始发。之后看 `chat.outgoing`，它的条目出现在聊天里就从这里消失：

| `state` | 意思 | 页面给什么 |
| --- | --- | --- |
| `sending` | 正在发 | 照常显示这句话 |
| `waiting` | 服务收下了，对方还没读；`error` 写原因 | 写原因 |
| `unconfirmed` | 没等到回答，正按原操作号查 | “再发一次” → `chat.retry`，同一个操作号，不会发两遍 |
| `refused` | 服务没收，什么都没存 | 写原因；“改一下” → `chat.edit`，把字放回草稿 |

默认 `whenBusy: "interject"`（插话），插不了时服务自动排队；要排队就传 `"queue"`。

## 5. 其他操作

```tsx
const reply = await ask("command.run", { spaceId, command: { type: "decision.request.answer", requestId, expectedVersion, answer } });
```

项目号和操作号由主进程加，并按服务的命令 schema 整条校验。结果三种：`applied`、`rejected`（`currentVersion` 不为空就是别人先改了，重读再说）、`unconfirmed`（留在 `useOperations()` 里继续查）。现在放行三种命令：`decision.request.answer`、`session.input.reply`、`session.message.cancel`。要加就改 `pageCommandTypes`。

`ask` 不抛错，看 `ok`。打开外面的链接用 `ask("external.open", { url })`，只放行 `https:` 和 `mailto:`。

## 6. 断网时

| 做什么 | 结果 |
| --- | --- |
| 打开看过的对象、聊天 | 立刻有内容，`saved` |
| 打开没看过的 | `data: null`，`saved` |
| 发话、命令 | `OFFLINE`，不发也不排队 |
| 写草稿 | 照常 |
| 连上以后 | 自动核对，变了的换成新的，不清屏 |

## 7. 本机存什么

每个“服务地址、项目、身份”一个 SQLite 文件，用 Electron 自带的 `node:sqlite`，没有要编译的原生包。定义在 `src/main/schema.ts`。

| 表 | 放什么 |
| --- | --- |
| `sync` | 事件位置、这个身份能看什么、最后一次听到服务的时间 |
| `resource` | 按名字读到的原样 JSON、版本、读于何时、是否过期 |
| `chat`、`chat_entry`、`chat_turn` | 一个会话的条目和轮次，去掉工具的完整输入输出 |
| `draft` | 没发的话 |
| `outgoing` | 发出去还没有结果的操作，先写再发，重开后按原操作号查 |

一个事件改的内容和它的位置在同一个事务里写。文件坏了或来自更新的版本，就删掉重建。令牌不在库里：用 Electron `safeStorage` 加密后存成单独文件，解密的钥匙在系统钥匙串。

退出登录、令牌失效：删令牌和这个身份的全部文件，草稿也删。没有项目权限：只删那个项目。权限变小：删读来的内容，草稿留着。钥匙串一时不给读：什么都不删，先显示存的内容，可以重试。启动时不等钥匙串：先显示本机内容，令牌到了再连，没有令牌时一个请求都不发。

## 8. 目录

```text
apps/desktop/
  src/shared/    两边共用：bridge.ts（全部接口）、resources.ts（能读什么）、team.ts、chat.ts
  src/main/      主进程：client.ts（登录和切换）、space.ts（一个项目）、link.ts（推送连接）、store.ts + schema.ts（本机一份）、
                 api.ts（唯一加令牌的地方）、team.ts（席位接口合入后只改这里）、requests.ts + ipc.ts（校验页面的请求）、vault.ts、page.ts、window.ts
  src/preload/   只把两个函数交给页面
  src/renderer/  页面：data/（取数）、shell/（侧栏和页头）、login/、pages/（C2 写这里）
  test/          单元测试；fixture/service.ts 是假服务
  scripts/       build.mjs 构建，look.ts 对着假服务开一遍并截图
```

加一页：`pages/` 写页面，`shell/Shell.tsx` 放进去，`shell/places.ts` 加一行。侧栏只列做好的页。

## 9. 怎样测试

| 命令 | 试什么 |
| --- | --- |
| `node --import tsx --test apps/desktop/test/*.test.ts` | 主进程逻辑对着假服务，不用 Electron，约 1 秒；检查里跑的是这个 |
| `npm run build --workspace @evoloop/desktop` | 类型和打包 |
| `npm run look --workspace @evoloop/desktop -- 图片目录` | 开真的 Electron 走一遍并截图；用临时目录和假钥匙串，不碰装好的客户端 |
| `npm run start --workspace @evoloop/desktop` | 自己用 |

先跑一次 `npm run build:packages`。

## 10. 安全

- `contextIsolation`、`sandbox` 打开，Node 关闭，不许 `webview`；页面从自己的地址 `evoloop-desktop://app` 加载，不用 `file:`。
- 内容安全策略默认全禁，`connect-src 'none'`：页面自己连不了任何地址。
- 每个请求先看是不是我们自己的页面、顶层框架，再按 schema 校验；多一个字段也拒绝。页面只能给名字和 ID，不能给路径。
- 服务地址只收 `https:`；`http:` 只许本机回环。遇到跳转就停，令牌不会被带到别的地址。
- 登录时令牌从输入框进主进程一次，之后没有任何接口能读回来。

## 11. Electron 版本和下载

用 **45.8.2**（2026-12-18，当前最新稳定版，支持到 2027-04-27）。它自带 Node 24.24，和仓库要求的 Node 24 一致。版本写死，升级单独做。

从 42 版起，npm 包只有约 1 MB，安装时不下载程序本体；第一次启动才下载（128 MB，按包里的校验和核对）。GitHub 上的检查只做类型、打包和单元测试，不启动 Electron，所以不下载。

## 12. 快，和放到后台

要达到的数字，都用真实大小的数据量：

| 做什么 | 数字 | 靠什么 |
| --- | --- | --- |
| 点开应用 | 1 秒内看到上次的内容 | 页面文件装在应用里；先读本机一份，不等网络，也不等钥匙串 |
| 来回切智能体 | 0.1 秒内有内容，不白屏 | 离开后 60 秒内还订阅着，直接画；更久的从 SQLite 读最近 200 条 |
| 放一小时再切回来 | 0.1 秒内有内容，不白屏 | 见下面“放到后台” |
| 快速滚长聊天 | 不掉帧 | 只画看得见的部分；没变的条目对象不变，不重画 |

**没有轮询。** 变化只从推送来；断线时按 1 到 30 秒退避重连。

**长列表。** 聊天和长目录都用一个共用组件 `LongList`，只画看得见的和上下各一屏，往上翻时位置不跳。第二步由数据层这边做好，页面直接用，不要自己把全部条目画出来。

**放到后台：**

- 点关闭只是藏起窗口，页面留着；退出应用才结束。切回来还在原来的位置。
- 后台节流不关。藏着的页面不用画，数据靠主进程推，不靠页面里的定时器，所以节流不会让内容变旧。
- 藏着时主进程照常收事件、写本机。正在写的文字改为一秒最多送一次（第二步）。
- 页面进程被系统收走，就自动重新加载，从本机一份画回来。10 秒内连着没两次，第二次等 5 秒。
- 系统可能把久不用的页面换出内存，这一点挡不住，只能让要换回来的少。放一小时量出来超过 0.1 秒，再在两个办法里选：关掉节流，或隔一阵轻推一次页面。每个办法各记 CPU 和内存。

**怎么量（第二步）：** 自己的测试服务，塞进真实大小的数据；冷启动、切智能体各 20 次，记中位数和最差一次；滚动记每帧用时；前台、后台各记主进程和页面进程的 CPU、内存；真的放一小时再切回来，记到第一帧的时间和放之前、之后的驻留内存。

**现在试过的**，只有对假服务的小数据：关窗再打开还在原处；弄崩页面进程后约 0.1 秒内容回来；钥匙串没回应时内容照样显示。表里的四个数字都还没量。
