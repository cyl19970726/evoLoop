# Hub 账号、邀请与项目成员

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[群助手 harness](group-assistant-harness.md) ｜ 下一页：[Session 运行时](session-runtime.md)

这一页回答：Hub 是什么、为什么单独做；它和协调服务（coordinator）各管什么；账号、邀请、登录、令牌和服务身份怎样工作；一台机器怎样加入 Hub，请求怎样经 Hub 按项目转发到机器上；工作台怎样经 Hub 登录。读者是要改 Hub、接入一台新机器，或排查登录与转发问题的开发者和 Agent。读完应该能说出一个请求从浏览器或 CLI 出发，经过哪几道检查、在哪一步被谁拒绝、拒绝原因记在哪里。

本页落实 [DEC-048](../decisions.md)（[issue #219](https://github.com/cyl19970726/evoLoop/issues/219) 的第一期 H1）。代码在 `apps/hub`（Hub）和 `apps/coordinator/src/hub/`（机器一侧的连接器与验签），共用的格式在 `packages/contracts/src/machine.ts`。Hub 的表见[存储逻辑 · Hub 的数据库](storage.md#5-hub-的数据库)，协调服务里的三类权限和 `Principal` 见[领域合同 · 身份与对象权限](contracts.md#身份与对象权限)，部署形态见[部署与迁移](deployment.md)，本机起 Hub 和加入机器的命令见[本机运行](../development/local-run.md)。各项能力在正式实例上部署、用到哪一步，不在本页维护，见[阶段路线](../roadmap.md)。

[![浏览器带 cookie 和 CSRF、CLI 与远程 Agent 带 Bearer 令牌，经同站 HTTPS 入口到 Hub 进程，Hub 进程读写 Hub 数据库；加入的机器上，连接器主动连出到 HTTPS 入口，把请求带签名身份经回环交给协调服务，协调服务读写项目 PostgreSQL；机器上的 Agent 团队用本机令牌直连协调服务，不经 Hub](../assets/hub-structure.png)](../assets/hub-structure.html)

[打开交互图](../assets/hub-structure.html) · [Archify 图源](../assets/hub-structure.architecture.json)

## 1. Hub 是什么，为什么单独做

协调服务的身份来自本机的静态令牌文件。多人使用时要先回答：谁是账号、谁邀请了谁、登录是否过期、智能体用哪个身份、某个成员能看哪些项目和 Session。Hub 只承担这些账号与成员事实；项目内容仍归协调服务的 PostgreSQL。这样“人是谁”和“智能体是谁”与项目数据分开，在途的运行时不受影响。

Hub 是一个独立进程，用独立的 PostgreSQL 数据库。它**不保存** Task、Document 正文、附件、Delivery、原生 Session、Thread 或工具输出，只保存引用这些对象的元数据，例如项目 ID、成员权限和一个可限定的 Session ID 列表。

### 进程、数据库与配置

| 项 | 当前做法 |
| --- | --- |
| 进程 | `apps/hub` 的 Fastify 服务；默认只监听 `127.0.0.1:4319`，由同站 HTTPS 入口反向代理。只部署一个进程（机器连接表在内存里，见[第 6 节](#6-一台机器怎样加入并经-hub-转发请求)） |
| 数据库 | `HUB_DATABASE_URL` 指向**独立**的 Hub 数据库；若同时设置了 `EVOLOOP_DATABASE_URL`，两者指向同一个库（主机、端口、库名相同）就拒绝启动。库里没有 Hub 的表时进程拒绝启动，提示先迁移 |
| 迁移 | `apps/hub/migrations/NNN_name.sql`，从 `001` 开始，由 Hub 自己的 runner 记录到 `hub_schema_migrations`（文件名与 SHA-256；已应用的文件被改过就报错），不占用协调服务的迁移号。`npm run hub:migrate` 执行 |
| 公共地址 | `HUB_PUBLIC_ORIGIN` 是唯一允许的写请求 Origin，例如 `https://hub.example`；不能带路径、凭据或查询串 |
| 与协调服务 | 不共享数据库。机器经连接器主动连到 Hub，Hub 按项目把请求转发过去（第 6 节）。Hub 项目的 ID 与机器上协调服务里的项目 ID 相同，Hub 项目的 `machine_id` 指向已登记的机器 |
| 依赖 | `apps/hub` 只依赖 Fastify 与 `pg`，不导入 `core`、`contracts` 或协调服务。账号和成员规则因此不会反向污染业务核心，Hub 也不会成为第二个运行时协调者 |

环境变量（`apps/hub/src/config.ts`）：

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `HUB_HOST` / `HUB_PORT` | `127.0.0.1` / `4319` | 监听地址 |
| `HUB_SESSION_TTL_SECONDS` | 43200（12 小时） | 浏览器登录会话有效期，也是 cookie 的 `Max-Age` |
| `HUB_INVITE_TTL_SECONDS` | 604800（7 天） | 邀请不指定到期时间时的有效期 |
| `HUB_LOGIN_MAX_FAILURES` / `HUB_LOGIN_WINDOW_SECONDS` / `HUB_LOGIN_BLOCK_SECONDS` | 5 / 900 / 900 | 登录失败限流 |
| `HUB_BODY_LIMIT_BYTES` | 65536（64 KB） | 除转发和机器答复外所有路由的请求体上限 |
| `HUB_MACHINE_HEARTBEAT_SECONDS` | 15 | 机器心跳间隔；三个间隔没有心跳算离线 |
| `HUB_FORWARD_TIMEOUT_SECONDS` | 60 | 一次转发等机器答复的时间 |
| `HUB_FORWARD_BODY_LIMIT_BYTES` | 131072（128 KB） | 转发请求体上限，与协调服务的限制一致 |
| `HUB_MAX_RESPONSE_BYTES` | 8388608（8 MB） | Hub 转发的最大答复 |
| `HUB_WEB_ROOT` | 检出里的 `apps/workbench/dist` | 托管的工作台文件；目录里没有 `index.html` 就不托管（[第 7 节](#7-工作台经-hub-登录)） |

## 2. 数据模型与权威边界

Hub 库里的表、所属迁移和列见[存储逻辑 · Hub 的数据库](storage.md#5-hub-的数据库)。这里只讲 Hub 记的是哪些对象、不记什么：

| 对象 | Hub 记什么 | 不记什么 |
| --- | --- | --- |
| 人类账号 | `actor_id`、邮箱、显示名、Argon2id 密码哈希、是否 Hub 管理员 | 明文密码、项目内容 |
| 邀请 | 绑定的邮箱、一次性 token 的 SHA-256、创建者、过期与接受时间 | 邀请明文（响应只显示一次） |
| 登录会话 | 会话 token 的哈希、所属账号、最近使用、到期与撤销时间 | 浏览器可读的会话内容 |
| 登录限流 | 按邮箱的连续失败计数、窗口与封禁截止 | 密码错误的细节 |
| 个人令牌 | 名称、可选的限定项目、token 哈希、可选到期、最后使用与撤销时间 | 令牌明文 |
| 服务身份 | actor、显示名、人类所有者、用途、token 哈希、吊销时间；可进入的项目及每个项目的权限 | 密码、网页登录会话 |
| 项目 | 项目 ID、名称、所在机器、创建者 | Task、文档正文、Session 记录 |
| 项目成员 | 账号 × 项目 × 任务/文档/Session 三类权限 × Session 列表 × 是否项目管理员 | 对象级读权限、项目正文 |
| 项目内的 actor | 每个项目里 actor 的身份种类；`(project_id, actor_id)` 唯一 | 密码或令牌 |
| 机器 | 名称、机器公钥、状态 `pending`/`active`/`removed`、加入时确认的根目录、主机标签、最后在线 | 机器私钥；根目录在这里只是记录，由机器自己执行 |
| 机器加入码 | SHA-256、到期与使用时间 | 加入码明文 |
| Hub 签名密钥 | 签发请求身份的 Ed25519 密钥，`kid` 为换钥留位 | — |
| 审计 | 账号、邀请、登录、令牌、服务身份、项目、成员、机器和转发写请求的事件 | 密码、令牌、原始请求正文 |

**Session 列表的语义**：`session_ids=[]` 表示该成员在该项目中不额外限制 Session；非空数组表示只允许列出的 Session（最多 200 个）。这里只存 ID，不存原生 Session 记录。不做对象级读权限；以后确有“某份文档只给部分人看”的需要，再另加保密标记（DEC-048）。

**成员至少有一项权限**：每个成员要么至少有一类权限，要么是项目管理员，否则拒绝（`EMPTY_PERMISSIONS`，表上也有同样的 CHECK）。

**同一 actor 的两种身份**：人类账号与服务身份都有稳定的 `actor_id`。把人类加入项目、或把服务身份限定到项目时，都写入项目内的 actor 记录；主键使同一项目不能同时把同一 actor 记为人类和智能体。应用层在创建服务身份和添加成员时先检查，返回 `ACTOR_IDENTITY_CONFLICT` 或 `ACTOR_ID_TAKEN`。actor 的唯一性还扩展到 Hub 全局（账号与服务身份的 `actor_id` 各自唯一，创建服务身份时再查两边），避免同一字符串在另一个项目里被静默当成另一个人。人类账号的 actor 由 Hub 生成（`acct_…`）；服务身份可以自己指定（3–96 个字母、数字、`.`、`_`、`:`、`-`），不指定时生成 `svc_…`。

## 3. 账号、登录与浏览器会话

### 第一位 Hub 管理员

第一位 Hub 管理员只能由服务器上的初始化命令创建：

```sh
HUB_DATABASE_URL=postgres://.../evoloop_hub \
HUB_PUBLIC_ORIGIN=https://hub.example \
npm run hub:init -- --email admin@example.test --name "Hub Admin" --password-file /private/hub-initial-password
```

命令会先应用 Hub 迁移，再在事务和 advisory lock 内确认没有其他 Hub 管理员。已有管理员时拒绝（`HUB_ADMIN_EXISTS`），不能用网页或普通 API 绕过。密码只从私有文件或 stdin 读取，不进入命令行参数、日志或数据库明文。

### 邀请注册

- Hub 管理员创建邀请，邮箱由邀请固定；响应只显示一次邀请链接（`<HUB_PUBLIC_ORIGIN>/register?invite=…`）。不指定到期时间时按 `HUB_INVITE_TTL_SECONDS`（默认 7 天）；经 API 指定时必须在未来 30 天内。
- 注册在事务中锁定邀请，检查未使用、未过期、邮箱无账号，然后创建账号、标记邀请已使用，并建立登录会话。
- 无效 token 返回 `INVITE_INVALID`；重复使用同一邀请返回 `INVITE_USED`；过期返回 `INVITE_EXPIRED`；邮箱已有账号返回 `ACCOUNT_EXISTS`。
- 邀请 token 在库里只存 SHA-256。

### 密码与登录

- 密码 12–256 个字符（`PASSWORD_TOO_SHORT`、`PASSWORD_TOO_LONG`）。用 Node 24 的 Argon2id（`m=32768,t=2,p=1`，16 字节随机 salt，32 字节 tag）哈希；库里只存 `$argon2id$...` 字符串。
- 每次登录创建新的随机会话 token；会话 token 的 SHA-256 存在登录会话表。数据库不存浏览器 token 明文。
- 连续失败按邮箱计数，默认 5 次、15 分钟窗口、封禁 15 分钟；封禁期间返回 `429 LOGIN_RATE_LIMITED` 并带 `Retry-After`。失败响应不区分“账号不存在”和“密码错误”（都是 `INVALID_CREDENTIALS`；账号不存在时也做一次同等耗时的哈希）。成功登录清除计数。
- 修改密码要求当前密码和浏览器会话；保留当前会话，撤销该账号的其他登录会话。
- 登出撤销当前会话。

### Cookie、Origin 与 CSRF

登录和注册成功后设置：

```text
__Host-hub_session=<opaque-token>; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200
```

- `HttpOnly` 使脚本读不到登录 cookie；`__Host-` 前缀要求 Secure、Path=/ 且无 Domain。`Max-Age` 跟随 `HUB_SESSION_TTL_SECONDS`。
- 所有没有 Bearer token 的写请求（POST/PUT/PATCH/DELETE）必须带与 `HUB_PUBLIC_ORIGIN` 完全相同的 `Origin`。缺失返回 `403 ORIGIN_REQUIRED`，跨站返回 `403 ORIGIN_MISMATCH`。机器自己的 `/api/machine/…` 请求以机器签名证明身份，不查 Origin。
- 浏览器 cookie 的写请求还要带 `X-Hub-CSRF`（API）或表单里的 `csrf`（Hub 自己的页面），否则 `403 CSRF_REQUIRED`。CSRF token 从会话 token 派生，不额外存明文，也不放在可被脚本读取的 cookie 里；页面从登录响应或 `GET /api/session` 取得。
- Bearer token 写请求不依赖 Origin/CSRF，因为它们不携带浏览器环境凭据。
- Hub 的所有回答带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`，除带内容哈希的工作台文件外一律 `Cache-Control: no-store`；Hub 自己的页面用严格的内容安全策略（`default-src 'none'`），托管的工作台页面另有自己的策略（第 7 节）。

## 4. 个人令牌与服务身份

### 个人令牌

- 人类账号可以创建不限定项目或限定一个项目的个人令牌；限定项目时必须是该项目成员。经 API 创建时可以指定到期时间（未来 365 天内），不指定就不过期。
- 创建响应只显示一次 token；库里只存 SHA-256、名称、项目范围、创建/到期/最后使用/撤销时间。
- 请求携带 `Authorization: Bearer <token>`。撤销后下一次请求即返回 401；限定项目的令牌访问其他项目返回 403（`TOKEN_PROJECT_SCOPE` 或 `PROJECT_ACCESS_DENIED`）。项目范围令牌不能使用 Hub 全局管理接口，读取审计时也只能读到该项目的记录。
- 个人令牌不能替代浏览器会话执行改密码或登出。
- 个人令牌的创建、列出与撤销只接受浏览器 cookie 会话（`COOKIE_SESSION_REQUIRED`）；Bearer 令牌不能管理自己或其他令牌，也不能借此扩大项目范围。

### 服务身份

- 只有 Hub 管理员能创建；必须填写人类所有者、显示名、用途和一个或多个项目范围（最多 100 个）。
- 服务身份没有密码、邮箱登录或网页会话；只能以 Bearer token 认证。响应不设置 cookie。
- 服务身份没有账号成员行，创建时可以带 `permissions`（`task`/`document`/`session`）、`sessionIds` 与 `decisions`，按它的每个项目范围下发；不带就是只读，决定类只在明确 `decisions:true` 时才有（DEC-048）。按项目授权、默认只读，已由需求 Session 确认。
- 吊销只影响该服务身份；它的项目范围记录保留用于审计。
- 在 Hub 上，服务身份只能读取自己项目范围内的项目元数据与 `GET /api/session` 的身份视图，不能读取成员管理、项目审计或项目内容。经转发进入机器上的项目时，按上面的授权得到签名身份（第 6 节）。

## 5. 两层管理与成员权限

| 身份 | 可以做什么 | 不能做什么 |
| --- | --- | --- |
| Hub 管理员 | 建项目、指定第一位项目管理员、邀请账号、管理项目元数据、登记和移除机器、创建/吊销服务身份、读取全局审计 | 因 Hub 管理员身份自动获得项目成员权限；读取项目成员或项目内容（除非另行被加入项目） |
| 项目管理员 | 管理本项目成员、三类权限、Session 列表、项目管理员集合；读取本项目审计 | 管理其他项目、创建服务身份、改 Hub 全局账号或审计范围 |
| 项目成员 | 读取自己所属项目元数据；持有被授予的三类权限和 Session 列表 | 管理成员；读取不属于自己的项目 |

项目必须始终保留至少一位项目管理员。修改或移除最后一位项目管理员会在事务中返回 `LAST_PROJECT_ADMIN`。第一位项目管理员由 Hub 管理员创建项目时指定；Hub 管理员自己的账号不会被自动加入该项目。

成员的三类权限和项目管理员标记经转发时变成签名身份里的 `task`、`document`、`session`、`management`；人类成员同时带决定权。协调服务里各命令归哪一类、决定类怎样叠加，见[领域合同 · 逐命令权限](contracts.md#逐命令权限)。

创建决定请求时，协调器优先核对本机同名身份的项目权限。收件人仅在 Hub 登记时，机器以签名请求向 Hub 核对该项目的成员资格。项目须归属查询机器，人类成员须有 Task 权限，服务身份还须有效且具备决定权。协调器在项目写事务开始前向 Hub 查询。Hub 的签名回执包含机器、带随机值的原查询（项目和收件人）、人类账号 ID 或服务身份 ID，以及十秒有效期。协调器在写入时复核项目、收件人、时效及当前机器与 Hub 的信任关系，无法核实就拒绝创建。已登记的同一操作重试时返回原回执。

每条新请求保存创建时核实的收件主体。Hub 主体由 Hub 地址、机器、身份种类和账号或服务身份 ID 标识。本机主体按身份种类和凭据指纹绑定，创建时属于该人且有本项目 Task 决定权的凭据均可使用。打开“待我决定”或答复时，须同时匹配原主体、收件人名字和当前项目的 Task 决定权。同名身份接管、撤权或仅保留新凭据时，请求保留在待处理状态。原主体恢复资格后可以继续处理。旧请求若只记录了名字，派单人可撤回并按当前身份重新发起。

## 6. 一台机器怎样加入并经 Hub 转发请求

一台机器用一次性加入码加入 Hub，之后由机器上的连接器主动向 Hub 保持一条长连接。浏览器和 CLI 发给 Hub 的项目请求，由 Hub 核过成员权限后签发一个只对这台机器、这个请求有效的身份，经这条连接交给机器；机器上的协调服务验签后按权限执行。一个项目只在一台机器上。

[![Hub 管理员登记机器拿到一次性加入码，在机器上运行 evoloop machine join，机器上传加入码、公钥和根目录，Hub 回机器 ID 和签名公钥；连接器发签名的 connect，Hub 的响应不结束，每 15 秒心跳；浏览器或 CLI 的项目请求到 Hub，Hub 核权限后把 request 帧和 60 秒签名身份发给连接器，连接器经回环交给协调服务，结果经 respond 回到 Hub，再原样回给调用者](../assets/hub-machine-join.png)](../assets/hub-machine-join.html)

[打开交互图](../assets/hub-machine-join.html) · [Archify 图源](../assets/hub-machine-join.sequence.json)

### 机器命令与保存的凭据

Hub 管理员先 `POST /api/admin/machines`（名称；未移除的机器里名称不分大小写唯一，重名 `MACHINE_NAME_TAKEN`），得到机器记录（`pending`）、一次性加入码（10 分钟、只能用一次、库里只存 SHA-256）和要在机器上运行的命令模板。之后在机器上：

| 命令 | 做什么 |
| --- | --- |
| `evoloop machine join --hub URL --code CODE --workspace-root DIR[,DIR] [--yes]` | 用一次性加入码加入。本机生成 Ed25519 密钥对，只上传公钥与允许的根目录；保存机器 ID、Hub 公钥（可有多把）与根目录。根目录必须是真实存在的绝对目录、不能是文件系统根，一个根落在另一个根里面时只留外层；每个根在加入时**在这台机器上确认一次**（终端里回答 y，非交互必须加 `--yes`，没有确认就什么也不写）。`--hub` 必须是 https（只有指向本机回环的 Hub 可用 http）且不带路径、凭据或片段。加入码无效、过期、用过或机器已不是 `pending`，一律 `403 JOIN_CODE_INVALID` |
| `evoloop machine status` | 只写公开事实：机器 ID、名称、Hub 地址、根目录、加入时间；再用机器自己的签名问 Hub 当前状态与是否在线。永不打印私钥；Hub 不可达只写 `hubReachable:false` |
| `evoloop machine leave [--local-only]` | 先用签名通知 Hub 移除，再删除本机凭据。Hub 不可达时什么也不删，除非 `--local-only`（那时 Hub 管理员必须另行移除机器）。**不碰项目数据库、项目数据和协调服务** |

凭据只有一个文件：`$EVOLOOP_MACHINE_DIR/machine.json`（`machine join` 在没指定目录时写到 `~/.evoloop/machine/`），目录 0700、文件 0600，不在任何仓库里。文件里有 Hub 地址、机器 ID、名称、机器私钥、信任的 Hub 公钥（1–8 把，新的在前）、允许的根目录（1–20 个）和加入时间；离开机器的只有公钥和根目录。这些命令不需要协调服务令牌，也不经过 `EVOLOOP_API_URL`。

**协调服务只读 `EVOLOOP_MACHINE_DIR` 指的目录，没有默认。** 没设这个变量的协调服务（测试、隔离或本地实例）不读默认位置的凭据，也不连 Hub，启动时若默认位置有凭据会写一行说明；这台机器自己的那个协调服务必须带 `EVOLOOP_MACHINE_DIR` 启动（原因见[一台机器只有一个存活连接](#一台机器只有一个存活连接)）。协调服务每次用到凭据都先看文件（只在变化时重读），所以 `machine leave` 对下一次请求就生效：没有凭据就不接受任何 Hub 身份，连接器也停下。凭据文件读不出或格式不对，按没有凭据处理。

Hub 管理员 `DELETE /api/admin/machines/{id}` 或机器 `leave` 会立即把该机器标为 `removed`、删掉未用的加入码、关闭它的连接，并把放在它上面的项目的机器指向清空（项目记录和机器上的数据都保留，等管理员重新指定）。已移除的机器哪怕签名正确也立即被拒（`MACHINE_REMOVED`）。

### 连接器与在线状态

连接器在协调服务进程里，**只向外连，不监听任何端口**。它向 Hub 发一个带签名的 `POST /api/machine/connect`，Hub 的响应一直不结束：每行一个 JSON 帧（`hello`、`ping`、`request`、`bye`，`application/x-ndjson`）。这样不需要新依赖，也能穿过普通反向代理；它不是 WebSocket。Hub 的请求从这条连接发出，机器的结果用单独的签名 `POST /api/machine/respond` 送回。

| 事 | 规则 |
| --- | --- |
| 心跳 | `hello` 帧告诉连接器心跳间隔（默认 15 秒）；连接器每个间隔发 `POST /api/machine/heartbeat`，Hub 每个间隔发 `ping` 帧 |
| Hub 判离线 | 三个间隔没有心跳，Hub 认为机器离线并关闭这条连接 |
| 连接器判断线 | 三个间隔没有收到任何帧就自己断开重连 |
| 重连 | 1 秒起、最长 30 秒指数退避；Hub 说机器已被移除（`MACHINE_REMOVED`）就不再重连，直到凭据文件变成另一台机器 |
| Hub 重启 | 连接表在内存里：Hub 重启后没有连接，机器会自己重连；重启时在途的转发失败 |

机器每个请求都带签名：机器 ID、动作、毫秒时间、一次性 nonce 和请求体 SHA-256，用机器私钥签（头 `x-evoloop-machine`、`x-evoloop-machine-time`、`x-evoloop-machine-nonce`、`x-evoloop-machine-signature`）；Hub 用加入时上传的公钥验，时间窗 ±60 秒，nonce 只用一次。未加入、已移除、签名不对、时间过期、重放，各自拒绝（`MACHINE_AUTH_REQUIRED`、`MACHINE_AUTH_FAILED`、`MACHINE_REMOVED`、`MACHINE_REQUEST_STALE`、`MACHINE_REQUEST_REPLAYED`，都是 401）。

### 一台机器只有一个存活连接

两个进程共用一份机器凭据时（例如隔离实例读到了正式机器的凭据），如果每次新连接都替换旧连接，两边会每隔约一秒互相踢掉对方再重连，转发请求一半落在没有这个项目的那个进程上，得到 401“转发身份未被接受”或 502。所以：

- 连接器每个进程自生成一个随机 `instance` ID（不是凭据），随每个机器请求发送（`x-evoloop-machine-instance`）。
- Hub 对同一机器：同一 instance 重连，立即替换它自己的旧链路；另一个 instance 在现有连接仍存活（三个心跳间隔内有心跳）时被拒，返回 `409 MACHINE_CONNECTION_CONFLICT`，现有连接不动；现有连接静默超过三个心跳间隔后，另一个 instance 可以接管（记为“替换了已静默的旧连接”），所以不会永久锁死。没有发 instance 的旧版连接器视为另一个进程。
- 心跳与答复只对自己 instance 的连接有效，被拒进程的心跳不会让对方“续命”。
- 被拒的协调服务写一行可读的话（机器 ID、不要共用 `EVOLOOP_MACHINE_DIR`），以最长退避重试，对方退出后自己接上；老 Hub 反复替换同一连接时，连接器在一分钟内第 3 次被替换会写出同样的提示。

冲突与替换记在三处：Hub 日志里的 `machine connection REFUSED …` 和 `… replaced: the previous connection had gone quiet`（只有机器 ID、连接 ID 与 instance 前 8 位，没有密钥、令牌或签名）；管理员接口 `GET /api/admin/machines` 每台机器的 `connectionConflicts`（自 Hub 启动起被拒次数与最近时间，只在内存里）；以及协调服务的日志。代价：连接异常断开而 Hub 还没发现时，从另一个进程重启的协调服务最多要等三个心跳间隔（默认 45 秒）加一次退避才能接上。

### 转发

Hub 只转发两类请求：`/api/projects/{projectId}/…`（成员管理 `members` 除外，那是 Hub 自己的）和 `POST /api/commands`（按请求体里的 `projectId` 路由）。方法限 GET、POST、PUT、PATCH、DELETE。`/api/session` 由 Hub 自己回答，并带上该调用者经 Hub 能到达的 `projectIds`（CLI 绑定意图用的就是这个字段）。其它协调服务路径（`/api/instance/…`、`/api/orchestration/commands` 等）不转发。

每个转发请求，Hub 依次：

1. **认证**：个人令牌、服务身份令牌或浏览器会话；会话的非 GET 请求仍要同源与 CSRF。
2. **算权限**：按项目成员权限（服务身份按它的项目授权）算出这个请求的权限；Hub 管理员不因此自动是项目成员。不是成员或令牌限定到别的项目，`403 PROJECT_ACCESS_DENIED`。
3. **找机器**：项目所在的**已登记且 `active`** 的机器；没有登记 `409 PROJECT_HAS_NO_MACHINE`，离线 `503 MACHINE_OFFLINE`。
4. **签发身份**并经连接发出；超时 `504 MACHINE_TIMEOUT`，机器中途断开 `502 MACHINE_DISCONNECTED`，答复超过上限 `502 MACHINE_RESPONSE_TOO_LARGE`。
5. **原样返回**机器给的状态码、`content-type` 与正文。非 GET 的转发写入 Hub 审计（方法、不含查询的路径、机器、状态码，不含正文）。

路径只能由普通段组成：空段、`.`、`..`（含百分号编码）、编码的斜杠与反斜杠、空白、控制字符、`#` 一律 `400 INVALID_PATH`。只转发 JSON 正文（请求体上限默认 128 KB）；流式接口（如事件流）不经 Hub 转发。

连接器在机器这一端再检查一次：方法必须是上面五种，路径必须是上面两类且段规则相同（`packages/contracts/src/machine.ts` 的 `FORWARDED_PATH`），请求只会发往本协调服务的回环地址（再核对 origin），否则 `403 FORWARD_PATH_REFUSED`。所以即使 Hub 被攻破，也不能借转发打到这台机器上的任意端口或路径。没有带签名身份的请求在连接器就被拒（401），不进协调服务。

连接器同时只处理 8 个转发请求，多的立刻回 `429 CONNECTOR_BUSY`；一个请求要等 Hub 收下它的答复才算处理完，比调用方拿到答复晚一个往返。协调服务 55 秒没有答复，连接器回 `504 COORDINATOR_UNAVAILABLE`。

### 签名身份与协调服务验签

身份是 `v1.<载荷>.<签名>`（base64url），Ed25519 签名，签名内容是 `evoloop-hub-identity-v1\n<载荷>`。载荷含：`kid`、`aud`（目标机器 ID）、`jti`、`iat`/`exp`（有效期不超过 60 秒）、`sub`（原始请求者：账号或服务身份的 `actorId`、种类、认证方式）、`projectId`、三类权限与项目管理权限、决定类权限、可操作的 Session 列表（空表示项目内不额外限定）、请求方法，以及请求路径与查询的 SHA-256。一个身份只能用于它签发的那一个请求，不能换方法、路径、项目，也不能在别的机器上用。签名密钥第一次用到时由 Hub 生成，存在 Hub 库里；机器加入时拿到全部公钥。

协调服务收到带 `x-evoloop-hub-identity` 头的请求时，**只**按身份处理（同时带 `Authorization` 视为含糊，拒绝），逐项核对：

1. 机器已加入且有凭据；
2. `kid` 对应保存的 Hub 公钥，签名正确；
3. `aud` 是本机；
4. 未过期，`iat` 不晚于现在 5 秒以上，有效期不超过 60 秒；
5. 签发时间不早于本协调服务启动时间（见下）；
6. 方法与路径摘要一致；路径里的项目与身份一致；路径是转发允许的类别；
7. `sub.actorId` 不是本机令牌文件里的任何身份（不让 Hub 账号冒用本机智能体的名字）；
8. 项目确实在本机数据库里；
9. `jti` 未用过。

全部通过后得到一个 `Principal`：`projectIds` 只含该项目，权限即身份里的三类与管理，人类身份带决定权，服务身份只在明确授予时带；`sessionIds` 限定 Session；`origin` 标为 `hub`（本机令牌文件的身份没有这个字段，也写不出来）。之后与本机令牌走同一套权限检查与审计，操作记录里的 `actor` 是**原始请求者**，不是机器或连接器。任何一项不通过，调用方都只听到 401“转发身份未被接受。”，原因只写进机器自己的日志。

**签名身份重启后仍只能用一次。** `jti` 的使用记录在内存里，重启就忘；所以协调服务拒绝**早于它启动时间签发**的身份：重启前抓到的、用过的或没用过的身份，重启后都不能再用。代价是重启瞬间在途的请求会失败一次，重试时重新签发；Hub 与机器的时钟若相差数秒，重启后头几秒签发的身份也会被拒一次。协调服务重启也会使连接器重连，所以重启窗口里可以看到几次 401 后自行恢复。

### 答复大小与拒绝原因

机器把转发的答复以 base64 放进一个小 JSON 帧里 POST 到 `/api/machine/respond`，所以请求体比答复本身大约 4/3。这条路由有自己的上限，由 `HUB_MAX_RESPONSE_BYTES`（默认 8 MB）换算：`ceil(最大答复/3)×4` 加 8 KB 的帧余量（`respondBodyLimit`）；其他路由仍是 `HUB_BODY_LIMIT_BYTES`（默认 64 KB），不因答复变大而调大。

- 连接器自己也只转发不超过 8 MB 的答复，超过就回一个小的 `502 ANSWER_TOO_LARGE`。
- Hub 拒收机器的答复（非 2xx）时，连接器记一行日志（状态码与字节数，不含正文），并为同一个请求补发一个小的 `502 ANSWER_REJECTED`，让 Hub 立刻失败，不等转发超时；Hub 说请求已不在等待（`404 REQUEST_NOT_PENDING`）或不认机器的签名（401/403）时不补发。
- 协调服务拒绝转发身份时，原因写在它的 stderr：`<时间> Hub identity rejected: <原因>`（`apps/coordinator/src/hub/log.ts`）；连接器看到协调服务回 401 时也记一行（不含原因，原因在协调服务日志里）。

### 转发失败时看哪里

| 调用方看到 | 谁拒绝的 | 看哪里 |
| --- | --- | --- |
| `401 AUTH_REQUIRED`、`403 CSRF_REQUIRED`、`403 ORIGIN_*` | Hub 认证 | 登录是否过期；cookie 写请求是否带 `X-Hub-CSRF`；`HUB_PUBLIC_ORIGIN` 是否等于浏览器实际打开的地址 |
| `403 PROJECT_ACCESS_DENIED` | Hub 权限 | 账号是否是项目成员；个人令牌或服务身份的项目范围 |
| `409 PROJECT_HAS_NO_MACHINE` | Hub | 项目的 `machineId` 是否指向一台 `active` 的机器（机器移除后会被清空） |
| `503 MACHINE_OFFLINE` | Hub | `GET /api/admin/machines` 的 `online`、`connectionConflicts`；机器上协调服务是否带 `EVOLOOP_MACHINE_DIR` 启动 |
| `504 MACHINE_TIMEOUT`、`502 MACHINE_DISCONNECTED` | Hub 等机器 | Hub 日志里的连接事件；机器上的协调服务日志 |
| `429 CONNECTOR_BUSY` | 连接器 | 同时超过 8 个转发请求 |
| `401`“转发身份未被接受。” | 协调服务验签 | 协调服务 stderr 的 `Hub identity rejected: <原因>` |
| `502 ANSWER_TOO_LARGE`、`ANSWER_REJECTED`、`MACHINE_RESPONSE_TOO_LARGE` | 连接器或 Hub | 答复是否超过 `HUB_MAX_RESPONSE_BYTES`；连接器日志 |
| `504 COORDINATOR_UNAVAILABLE`、`403 FORWARD_PATH_REFUSED` | 连接器 | 协调服务是否在回环地址上应答；路径是否属于可转发的两类 |

### 机器上的 Agent 团队与目录

机器上的 Agent 团队继续用本机令牌文件里的身份，走 `127.0.0.1`，**不经过 Hub**：协调服务的执行、Run、队列、泵都不读 Hub，Hub 停止、断网或机器被移除时它们照常运行，只是暂时不能远程查看。机器加入后协调服务的监听地址不变（仍只听 `127.0.0.1`），没有新增任何监听端口。

目录：机器加入时确认的根目录（真实路径）是这台机器给 Hub 设的上限。协调服务加载本机配置时，每一处目录绑定——运行授权的 `cwd`、委派模板的 `cwd`、仓库 `root`——都必须按真实路径（先解析符号链接）落在某个允许根里，按路径段比较（`/work-evil` 不在 `/work` 内），否则写了它的那一段关着，别的照常（[私有配置写错时](../development/runtime-operations.md#私有配置写错时)）；每次启动与恢复的 `allowedRuntimeCwd`、`getDelegationTemplate` 还会再问一次。原有的“真实路径等于配置路径”与“精确工作目录”规则没有放松，只是多了一层。没有加入 Hub 的机器没有根目录，行为与以前完全相同。

## 7. 工作台经 Hub 登录

工作台可以由 Hub 托管：使用者打开 Hub 的地址，用 Hub 账号登录，看到自己是成员的项目，再经第 6 节的转发读写机器上的项目。直接打开协调服务地址时仍是本地令牌模式（粘贴令牌），原样保留。

### Hub 托管工作台

- `HUB_WEB_ROOT`（默认是检出里的 `apps/workbench/dist`，没有 `index.html` 就不托管，只有 API 与 Hub 自己的页面）里的文件由 Hub 在 `/`、`/ui`、`/p/…`、`/assets/…`、`/favicon.svg`、`/theme-init.js` 提供；`/favicon.ico` 与 `apple-touch-icon` 重定向到 `/favicon.svg`。`index.html` 里加一条 `<meta name="evoloop-auth" content="hub">`，页面据此用 Hub 登录。
- 工作台页面用与协调服务相同的内容安全策略；Hub 自己的页面（`/login`、`/app`、`/admin`……）仍是严格策略，也还在，作回退与管理用（[第 9 节](#9-hub-自己的页面)）。
- 一个旧版本的页面块文件已不在服务器上时，脚本得到一个“工作台已经更新，请刷新页面”的模块（登录仍然有效，不需要重新填写令牌），别的文件 404；文件名只允许普通字符，没有路径穿越。
- `assets/` 下文件名带内容哈希的文件，浏览器可以自己留着（`Cache-Control: private, max-age=31536000, immutable`，和协调服务相同）；Hub 的其他回答一律是 `no-store`，只有这类文件的回答能例外，别的回答不论带什么头都不行。留着的那份不会再去问服务，所以**不要在 `HUB_WEB_ROOT` 指的目录里原地重新构建**（本地开发或直接托管检出里的 `dist` 时尤其要注意）；原因和发布脚本怎么避开见[本地运行 · 发布脚本](../development/local-run.md#发布脚本)。

### 登录与会话

1. 页面见到 `evoloop-auth=hub`，显示邮箱与密码登录页。
2. 登录走 `POST /api/auth/login`（同源 `Origin`）；Hub 设 HttpOnly + Secure + SameSite=Strict 的 cookie，页面读不到。
3. 响应里的 CSRF 令牌放在页面内存里，写请求带 `X-Hub-CSRF`。令牌、密码、cookie 都不进 URL、localStorage 或 sessionStorage。
4. 会话 12 小时（`HUB_SESSION_TTL_SECONDS`）；刷新页面不需要重新登录（页面用 `GET /api/session` 取回身份与 CSRF 令牌）。
5. 登出结束 Hub 上的会话；过期或 401 回到登录页并写“登录已失效”。

`GET /api/session` 除 principal 与 CSRF 令牌外，还带工作台的 session 形状：`projectIds`、`permissions`（在任一项目里持有的类别）、`projectPermissions`（每个项目持有什么）、`identityKind`（`human` 或 `agent`）、人类身份的 `decisions: true` 和 `capabilities`。这些只决定页面提供哪些操作；协调服务按签名身份再检查每个请求。

### 项目列表与离线

- `GET /api/projects` 与 `GET /api/projects/{id}` 带 `machine`（`{machineId,name,state,online}`，没有登记机器时为 `null`）。人只看到自己是成员的项目，Hub 管理员不因此看到任何项目；别人的项目 403。
- 项目所在的机器没有连上时，项目仍然列出，写“机器 名称 · 离线 · 暂不可读写（不代表运行失败）”，转发请求得到 `503 MACHINE_OFFLINE`。这是对连接的描述，**不改写任何 Run 或交付的状态**（机器上的运行不依赖 Hub）。机器被移除后项目不再指向它。

### 查看规则

项目成员能看项目里的任务、文档，以及 Session 的存在、状态、摘要和一般对话；完整原生记录与工具输入输出需要对这个 Session 的 Session 权限（`session` 类别，且成员的 Session 列表不限定到别的 Session）（DEC-048 第 1 项）。这条规则在协调服务一侧，用签名身份里带来的权限与 Session 列表判断（`session-timeline` 对 `originalToolDetail` 与完整原生记录的检查）；没有 Session 权限时页面写“完整原生记录需要此 Session 的 Session 权限”。

### 经 Hub 浏览时的请求节奏

- 连接器同时只处理 8 个转发请求（第 6 节）。一个有十来个 Session 的项目打开时同时发出的读请求会撞上这个上限，所以页面在 Hub 后面时自己限速：同时最多 4 个、起点间隔至少 40 毫秒，长挂起的实时读不占名额；遇到连接器忙的 429 只对读请求再问最多 2 次（写请求不重发，按操作 ID 恢复）。代码在 `apps/workbench/src/shared/requestPacing.ts`。
- Hub 只转发项目自己的 API，实例路径 `/api/instance/drain` 和 `/api/version` 在 Hub 上是 404。页面在 Hub 后面时改读项目路径下的同样内容：`GET /api/projects/:id/instance-drain`、`GET /api/projects/:id/version`（成员才能读，内容与实例路径一致），所以排空时 Hub 用户也能看到提示。本机入口仍读 `/api/instance/drain`、`/api/version`，行为不变。
- 连接器的上限 8 没有为此放宽，真的超量的突发请求仍被 429 限住。

### Hub 账号给 Session 发消息

本机“当前写入者”检查只认本机令牌文件里的身份。经 Hub 来的 Hub 账号要给 Session 发消息，需要私有配置 `sessionMessages.grants` 里有一项把 `senderActorId` 写成这个 Hub 账号的 actor ID 并带 `"senderKind":"hub"`（其余字段与本机授权相同：Session、接收方身份、职责、目录）；没有这一项仍然被拒（`MESSAGE_GRANT_MISSING`），并提示要加什么。这只放宽**发送者**的“当前写入者”检查，不把 Hub 账号当成任何本机身份，接收方与别处的写入者检查不变；请求本身仍要带 Session 权限的签名身份。

| 规则 | 内容 |
| --- | --- |
| 按来源分路 | 发送者检查按 principal 的 `origin` 分两条路：本机来源只走本机写入者检查，同名的 hub 授权对它没有任何作用；Hub 来源只看 hub 授权，不看令牌文件。来源只由验签结果决定，不由 actor ID 的写法推断 |
| 派发时按存下的来源判断 | 消息发出时验证过的来源随消息保存（`session_message.sender_origin`，只有 `hub` 或空，保存后不可改；迁移 `114_session_message_sender_origin`），派发走同一个发送者检查，因此发送时、工作台快照、派发三处对同一条消息结论一致；撤掉授权后还没派发的 Hub 消息在派发时被拒（`MESSAGE_GRANT_MISSING`）。没有来源的旧消息按本机来源处理，不回填、不推断 |
| 接收方看到的类别 | 经 Hub 的消息，类别只来自这条 `senderKind:"hub"` 授权上可选的 `senderClass`：`user` 是使用者本人的 Hub 账号（开头写“使用者本人”，与本机 human 逐字相同），`service` 是不是人的 Hub 服务身份；不写就是“经 Hub 的身份（未记录类别）”，明确不是使用者。不按账号名字、种类（human 或服务）或 Role 推断；本机来源（含同名 actor）完全不看这个字段；本机授权不能写它；旧配置不写照常加载。工作台的消息详情显示同一个类别 |

### 深链

交付里记的工作台链接若写着页面当前打开的地址（Hub 的地址），在同一标签里打开；别的主机与相似的主机仍是外部链接（`apps/workbench/src/shared/appPath.ts` 的 `ownWorkbenchAddress`）。

## 8. API 合同

JSON 请求使用 `application/json`；错误响应统一为 `{ "error": { "code", "message", "details" } }`，不存在的 `/api/…` 路由返回 `404 NOT_FOUND`。除登录、注册、健康检查和机器自己的签名接口外，都需要浏览器 cookie 或 Bearer token。下表的“cookie + CSRF”指浏览器会话写请求还要带 CSRF；Bearer 令牌写请求不需要。

**账号与会话**（`apps/hub/src/routes.ts`）

| 方法与路径 | 作用 | 认证 |
| --- | --- | --- |
| `GET /api/health` | 进程健康 | 公开 |
| `POST /api/auth/register` | 用邀请 token 注册并建立会话（201） | Origin |
| `POST /api/auth/login` | 邮箱密码登录并建立会话 | Origin |
| `GET /api/session` | 当前 principal、项目范围与权限、CSRF token（见第 7 节） | cookie 或 Bearer |
| `POST /api/auth/logout` | 撤销当前浏览器会话 | cookie + CSRF |
| `POST /api/account/password` | 改密码并撤销其他会话，返回撤销数 | cookie + CSRF |

**项目与成员**

| 方法与路径 | 作用 | 认证 |
| --- | --- | --- |
| `GET /api/projects` | 我的项目元数据与所在机器（服务身份返回其项目范围） | cookie 或 Bearer |
| `GET /api/projects/:projectId` | 项目元数据 + 我的成员权限 + 所在机器 | cookie 或 Bearer |
| `GET /api/projects/:projectId/members` | 成员与权限 | 项目管理员 |
| `POST /api/projects/:projectId/members` | 按邮箱加成员、三类权限、Session 列表 | 项目管理员 |
| `PATCH /api/projects/:projectId/members/:accountId` | 改成员权限/Session 列表/管理员标记；没给的字段保持原值 | 项目管理员 |
| `DELETE /api/projects/:projectId/members/:accountId` | 移除成员，拒绝移除最后管理员 | 项目管理员 |

**令牌与审计**

| 方法与路径 | 作用 | 认证 |
| --- | --- | --- |
| `GET /api/tokens` | 列出个人令牌 | 浏览器 cookie 会话 |
| `POST /api/tokens` / `DELETE /api/tokens/:tokenId` | 创建（可选 `projectId`、`expiresAt`）/撤销个人令牌 | 浏览器 cookie 会话 + CSRF |
| `GET /api/audit?projectId=&limit=` | 审计查询，`limit` 1–500，默认 100 | Hub 管理员；项目管理员仅限自己的项目；服务身份不能读 |

**Hub 管理**

| 方法与路径 | 作用 | 认证 |
| --- | --- | --- |
| `GET /api/admin/accounts` | 人类账号列表（无密码哈希） | Hub 管理员 |
| `POST /api/admin/invites` | 创建一次性邀请（可选 `expiresAt`） | Hub 管理员 |
| `GET /api/admin/projects` / `POST /api/admin/projects` | 全部项目元数据 / 建项目（可指定 `projectId`、`machineId`，必须指定第一位项目管理员 `projectAdminAccountId`） | Hub 管理员 |
| `PATCH /api/admin/projects/:projectId` | 改项目名称/所在机器 | Hub 管理员 |
| `GET /api/admin/service-identities` / `POST /api/admin/service-identities` | 服务身份列表/创建（可带 `permissions`、`sessionIds`、`decisions`） | Hub 管理员 |
| `DELETE /api/admin/service-identities/:id` | 单独吊销服务身份 | Hub 管理员 |
| `POST /api/admin/machines` | 登记机器，返回一次性加入码和加入命令模板 | Hub 管理员（不能用项目范围令牌） |
| `GET /api/admin/machines` | 机器列表：状态、`online`、连接时间、根目录、`connectionConflicts` | Hub 管理员 |
| `DELETE /api/admin/machines/:machineId` | 移除机器 | Hub 管理员 |

**机器自己的接口**（`apps/hub/src/machine-routes.ts`；除 `join` 外都要机器签名，`Content-Type: application/vnd.evoloop-machine+json`）

| 方法与路径 | 作用 |
| --- | --- |
| `POST /api/machine/join` | 用加入码、PEM 格式的 Ed25519 公钥、根目录（最多 20 个）、可选主机标签加入；返回机器 ID 与 Hub 公钥 |
| `POST /api/machine/connect` | 打开长连接 |
| `POST /api/machine/heartbeat` | 心跳 |
| `POST /api/machine/respond` | 送回一个转发请求的答复 |
| `POST /api/machine/status` | 机器在 Hub 上的状态与是否在线 |
| `POST /api/machine/leave` | 机器自己退出 |

**转发**：`GET|POST|PUT|PATCH|DELETE /api/projects/:projectId/*`（`members` 除外）和 `POST /api/commands`，见第 6 节。

成员请求示例（省略真实值）：

```json
{
  "email": "member@example.test",
  "permissions": { "task": true, "document": false, "session": true },
  "sessionIds": ["session-id-1"],
  "isProjectAdmin": false
}
```

项目创建的第一个管理员使用同样的权限结构；省略 `permissions` 时默认三类全开。`sessionIds` 留空表示不额外限定 Session。权限也可以写成平铺的 `canTask`、`canDocument`、`canSession`。

## 9. Hub 自己的页面

Hub 自带一组无 JavaScript 的管理表单，用作回退和管理；它们用浏览器会话，表单提交到 `/form/…` 并带 `csrf` 字段，出错时返回 HTML 错误页。日常使用走托管的工作台（第 7 节）。

| 页面 | 内容 |
| --- | --- |
| `/login` | 邮箱密码登录；已登录时转到 `/app` |
| `/register?invite=…` | 用邀请注册 |
| `/app` | 我的项目、个人令牌的创建与撤销、登出 |
| `/admin` | Hub 管理员：邀请账号、建项目（第一位管理员三类全开）、项目元数据、账号、创建服务身份 |
| `/projects/:projectId` | 项目管理员：成员与权限的添加、修改、移除 |
| `/` | 只在没有托管工作台时存在：已登录转到 `/app`，否则 `/login` |

新建邀请、个人令牌和服务身份令牌时，页面只显示一次明文。机器的登记和移除只有 API，没有页面。

## 10. 审计与日志

- 审计记录：第一位管理员初始化、账号注册、邀请创建、登录成功/失败、登出、改密码、令牌创建/撤销、服务身份创建/吊销、项目创建/更新、成员新增/更新/移除、机器登记/加入/离开/移除，以及非 GET 的转发请求。
- 审计 `detail` 只放对象 ID、范围、权限和原因，不放密码、token、cookie、请求正文或私密路径。
- Fastify 请求日志只记录不含查询串的请求路径，不记录 JSON 请求体；启动日志只打印监听地址与公共 Origin，不打印数据库 URL。
- 机器连接事件（连上、同进程重连、替换已静默的连接、冲突被拒、断开）写进 Hub 日志，只有 ID，见第 6 节。
- 错误响应不返回 SQL 语句、数据库 URL 或 token。

## 11. 备份与恢复

Hub 数据库是独立数据库；备份也必须独立。下面的演练在**一次性测试实例**上做，不能使用正式协调服务的端口 `55432`，也不能在项目库上执行。

```sh
# 1. 备份（Hub 服务停写或停止后）
pg_dump --format=custom --file=/private/hub.dump "$HUB_DATABASE_URL"

# 2. 在空的新库里恢复
createdb "$HUB_RESTORE_DATABASE_URL"
pg_restore --dbname="$HUB_RESTORE_DATABASE_URL" --clean --if-exists --no-owner /private/hub.dump

# 3. 起服务指向恢复库，确认 hub_account 数量、审计水位与登录
HUB_DATABASE_URL="$HUB_RESTORE_DATABASE_URL" HUB_PUBLIC_ORIGIN=... npm run start:hub
```

恢复后必须用至少一个恢复的人类账号实际登录一次；只检查表存在不算恢复演练通过。备份包含密码哈希、令牌哈希、机器公钥、Hub 签名私钥与审计数据，按密钥材料保护；不要把 dump、数据库 URL 或恢复后的会话带进公开仓库。

## 12. 现状的限制

- **Hub 管手工备份。** 没有自动备份调度、跨主机复制；正式主机上的备份周期和保留期属于需求 Session 的发布决定，还没定。
- **签名密钥没有轮换流程。** 签名密钥存在 Hub 库里；格式支持多把公钥并存（`kid`，机器最多信任 8 把），但没有换钥的流程。
- **只支持单个 Hub 进程。** 机器连接表、冲突计数和 nonce 记录都在内存里。
- **不转发流式接口。** 事件流等流式接口不经 Hub 转发；Hub 只转发 JSON 正文。
- **一个项目只在一台机器上。** 没有多台机器共载一个项目，也没有网页上建项目、选机器或选项目目录；项目的机器由 Hub 管理员经 API 指定。
- **账号自助功能没有。** 没有邮件发送、密码找回或两步验证。
- **本机“当前写入者”检查只认本机令牌文件。** Session 消息的发送者可以用 `senderKind:"hub"` 授权放宽（第 7 节）；其他按本机令牌文件查当前写入者的路径，对 Hub 账号仍按“未配置”处理而被拒，是否扩展待需求 Session 决定。
- **连接器的“处理中”计数含 Hub 收答复的一个往返。** 把计数改成只覆盖协调服务处理那一段更根本，但会改变限制的含义，没有做。

## 已决定、还没做

- **Hub 正式部署并承接 HTTPS 入口。** Hub 作为试用部署放在 DEC-041 的常驻主机上，单独备份，不放进项目的协调服务；挂在同一个 HTTPS 入口后面，上线后由它承接这个入口：工作台、API 和其他机器主动连出的长连接都走这里，不另开第二个公开入口；协调服务继续只听本机回环，Hub 的数据库同样不开公共端口（DEC-048）。部署页的现状见[部署与迁移](deployment.md)。
- **迁到云服务器的条件。** 有不属于使用者的机器加入、这台主机一个月内故障两次、或使用者不在时要服务他人，三者出现其一就迁到云服务器，费用、账户与地区届时由使用者定（DEC-048）。
- **网页只能在允许根目录下选项目目录。** 机器加入时确认的根目录之后用来限制网页上选择的项目目录（DEC-048）；网页选目录本身还没有。
- **开放多人账号前处理 `target-owner`。** 名字像所有者、实际是智能体身份的 `target-owner`，在开放多人账号之前要列出用途并决定迁移、停用或保留（保留要写明所有者、范围、用途和复核日期），由需求 Session 负责（DEC-048）。
