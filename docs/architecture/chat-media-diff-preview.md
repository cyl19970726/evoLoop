# 对话里的图片、附件、文件、改动、PR 与页面

位置：[全图第七层“模型、电脑、渠道”](../product/core-model.md#七-模型电脑渠道) ｜ 上一页：[桌面客户端的数据层](desktop-data-layer.md) ｜ 下一页：[会话现场：改动、目录、进程和检查](session-scene.md)

这一页回答“在和 Agent 对话时，页面怎样看到它看过的图、传给它图和文件、读它工作目录里的文件、看每一轮改了什么、看 PR 与检查、看它画出来的页面”：数据存在哪、谁能读、有多大、删除时怎样清理，以及这些读取为什么不会变成越权通道。

依据是 `apps/coordinator/src/chat-media/`（`media.ts` 图片、附件与文件读取，`diffs.ts` 每轮改动，`pull-requests.ts`，`pages.ts`，`enrich.ts` 把这些并进时间线，`routes.ts`），合同在 `packages/contracts/src/session-media.ts`、`turn-diffs.ts`、`pull-requests.ts`、`published-pages.ts`，存取在 `packages/adapter-postgres/src/chat-media.ts`，表在迁移 173、174。时间线合同见[接口与协作合同](contracts.md)，运行时差异见 [Session 运行时](session-runtime.md)。

## 1. 先看结论

| 能力 | 做什么 | 谁能读 | 存在哪 |
| --- | --- | --- | --- |
| 图片留存（9） | Agent 看过或截图的图、回复里引用的工作目录内图片，复制进实例存储；时间线条目带图片编号与尺寸 | 对此 Session 有 `session` 类别权限且在其 `sessionIds` 内 | 字节在文件，元数据在 `session_media` |
| 上传（10） | 使用者上传图片或文件得到附件编号；输入带附件编号交给运行时 | 同上；上传需要写权限 | 与 9 共用同一张表与同一目录 |
| 文件读取（11） | 只读读 Session 工作目录里的文件 | 同上 | 不存储；每次读时解析 |
| 每轮改动（12） | 每轮结束存这一轮自己的改动，按文件给增删行数 | 同上 | `turn_diffs`、`turn_diff_files` |
| PR 状态（13） | 按任务或 Session 读 PR 编号、标题、分支、提交数、状态、每项检查 | 能读该任务或该 Session 的人 | `pull_request_status`（读取缓存） |
| 页面（14） | Agent 先本地预览，再发布成对话里的图；页面在无登录来源里受限显示；会过期，可撤回 | 发布需要写权限；显示靠不可猜且会过期的链接，登录的读者用按需生成的短链接 | `published_pages`、`published_page_links` |

## 2. 图片与附件（9、10）共用一套存储

**表 `session_media`**（迁移 173）：`project_id, media_id, session_id, origin(viewed|reply|upload|file_read), kind(image|file), state(stored|skipped), name, media_type, byte_size, width, height, content_hash, storage_key, thumb_key, thumb_byte_size, reason, turn_id, item_id, source_key, actor_id, consumed_input_id, created_at`。

- `state=skipped` 的行不存字节，`reason` 用人话说为什么没存（超过 10 MB、原件已不存在、不是图片、在工作目录之外……）。时间线仍给出这一行，页面能说明“这张图没有留下”。
- `(project_id, session_id, turn_id, item_id, source_key)` 唯一，同一条目重复入库只得到同一行。
- `consumed_input_id` 在附件被某条输入使用后写入；同一附件可被多条输入引用，不会因使用而被删。

**字节位置**：`<媒体根>/<project_id>/<id>` 与 `<id>.thumb`，媒体根默认是 `EVOLOOP_MEDIA_ROOT`，未设时为数据目录下 `blobs/media`，并且必须在开发检出之外（与文档原件同一条规则）。文件以 0600、目录以 0700 创建；读取用 `O_NOFOLLOW`，不跟随符号链接。还没有会话时传的（自开会话的第一句）先放在 `<媒体根>/waiting/`，会话建好再交过来，见[自开会话](own-sessions.md)第 5 节。

**大小与类型**：图片 ≤ 10 MB，只收 PNG、JPEG、GIF、WebP，按文件头判断而不信扩展名与上传的 `Content-Type`；其他文件 ≤ 20 MB，只能作为附件下载，不内联显示。每个 Session 合计 ≤ 256 MB，整个实例合计 ≤ 8 GB（同一份字节只算一次），媒体根所在磁盘剩余空间低于 2 GB 时也不再写入；超出时新条目记为 `skipped` 并写明原因，上传则被拒绝并说明（`MEDIA_QUOTA`、`MEDIA_DISK_LOW`）。检查、写文件和写行在同一把锁里依次做，两个同时到的上传不会都通过只够一个的检查。**相同内容只存一份**：按内容哈希，新行指向已有文件；文件只在最后一行消失时才删除。插入失败时刚写的文件立即删除。尺寸由文件头解析。缩略图（长边约 320）由本机 `sips` 生成；机器上没有时，缩略图读取退回原图并在响应头 `X-Evoloop-Thumbnail: original` 里说明。

**入库来源**
1. `imageView`：协调服务订阅执行器转发的原生事件（`runner.onRuntimeEvent`，即适配器的 `onEvent`），在 `item/completed` 时按条目里的路径复制；工作目录取自 Session 记录。Agent 本来就读过这张图，所以路径不限于工作目录，但必须是普通文件、文件头是图片、≤ 10 MB。会话里画的图（`imageGeneration`）也走这一条：引擎画完把图存在它自己的目录里，条目里的 `savedPath` 是地址，来源同样记成 `viewed`。没画成的没有 `savedPath`，不入库。
2. 回复文本里的本地图片：Agent 消息完成时取其中 Markdown 图片的本地路径，**只**接受解析符号链接后仍在 Session 工作目录内的；在目录外、但这一轮已经照第 1 条收下、之后没再改过的那张，不再记一行“没有保存”；外部 URL 一律不抓取。
3. 上传：`POST …/sessions/:sessionId/attachments`。

**读取**
- `GET /api/projects/:projectId/sessions/:sessionId/media`：列元数据。
- `GET …/media/:mediaId?variant=thumb|original`：取字节。图片响应带真实图片类型；非图片一律 `application/octet-stream` 加 `Content-Disposition: attachment`；全部带 `X-Content-Type-Options: nosniff`。
- 时间线条目新增可选字段 `media`（`mediaId, kind, width, height, byteSize, state, reason`），只给有读取权限的人。

**权限**：读、传都要 `session` 类别且 `mayAccessSession(principal, projectId, sessionId)`，与读完整原生时间线同一条件；上传另要写租约（`canWrite`）。附件编号只在自己的 Session 内有效，拿别的 Session 的编号会得到“不存在”。

**运行时是否接受图片（10）**：用 Codex 0.170.0 自己生成的 App Server 协议（`codex app-server generate-json-schema`）核对：`turn/start` 的 `input` 项有 `text`、`image`（url 或 fileId）、`localImage`（本地路径）、`audio`。适配器原先只发 `text`；现在对图片附件在文本之后追加 `{type:"localImage", path}`（`startConversationTurn` 与 `steerTurn` 的可选尾参数 `{images}`）。该能力记在运行时能力 `delivery.imageInput`：Codex 只对已核对过协议的版本（0.170.0）为真（`ProtocolFeatures.imageInput`），`surface` 模式按协议里有没有 `localImage` 判断，其余固定版本为假；Claude 适配器没有实现图片输入，为假（它本来也没有即时输入）。**对一个不接受图片的运行时，带图片附件的输入被明确拒绝**，错误码 `IMAGE_INPUT_UNSUPPORTED`，并说明是哪个运行时。非图片文件复制到 `<工作目录>/.evoloop/attachments/<附件编号>/<文件名>`，并在输入文本末尾写上这个路径；这对任何运行时都成立。

**带附件的输入**：`directInputCommand`（即时输入）增加可选 `attachmentIds`（≤ 8），字段只做加法；附件分两步：写入输入记录之前只**检查**（存在、属于这个 Session、已保存、运行时收图片），什么都不写；输入预留成功且授权复核通过之后才**复制**，所以重复或被拒的输入不会留下副本。复制到这个 Session 自己的目录 `<媒体根>/<project_id>/attachments/<session_id>/<附件编号>/<清洗后的文件名>`，**不在工作目录里**（工作目录里的文件会被 `git add -A` 提交进拉取请求）。附件编号和输入记录在同一个事务里存，记进 `direct_input_attachment`；同一输入编号带不同附件重试是 `INPUT_ID_CONFLICT`。**插话被运行时拒绝时**，转成一条排队消息，编号不变，附件跟着它，轮到时一起送。把排着的消息提前插进去时，它带的附件一起插进去。**`session.input.reply` 没有加**：原生提问的回复通道只接受字符串答案（协议里 answers 是字符串数组），装不下图片，硬塞会改写使用者的答案；要给 Agent 看图，作为下一条输入发送。

**排着队的消息也带附件**：排队的消息、发给席位的话都用同一张表，按这句话当时的编号记。换了编号（换主会话、插话被拒后重排），换编号的那个事务里把附件一起记到新编号；换了会话，就在新会话里给每份附件登记一行，指向原来那份字节，不重新上传，也不存第二份。轮到时先查再开一轮：附件没了，或引擎看不了图，这句留在队里，写明原因（`MEDIA_NOT_STORED`、`IMAGE_INPUT_UNSUPPORTED`），后面的话照常送，不会只送字。一句话带几张，引擎按上传的先后看到。时间线上，人说的那句话的 `media` 就是它带的附件。

**清理规则**
- **Session 被删除**：立即清除它的全部行与文件（`SessionMediaService.purgeSession`）。当前系统里运行时 Session 记录由数据库触发器禁止删除，也没有删除命令，所以这个函数和测试先备好，真有“删除”时接入。
- **Session 被归档或关闭**：保留，页面照常能看；关闭满 `EVOLOOP_MEDIA_RETAIN_DAYS`（默认 90 天）后由每小时一次的清扫删除字节，行改为 `skipped`，原因写“已超过保留期”。
- **没有被任何输入使用的上传**：7 天后清扫。还没送出去的话带着的不清，等多久都留着：留在席位名下的、排着队的、正在送或结果未知的。
- 删除时先删行再删文件；文件删除失败只记日志，下一轮清扫补做。清扫还会删：没有任何行引用、且已超过 1 小时的文件（写到一半失败留下的孤儿；1 小时内的可能还在写，不动）；30 天没动过的附件副本目录；关闭满保留期的 Session 的每轮改动（`turn_diffs`，时间线上那几轮不再有改动摘要）。
- 磁盘上的写入只发生在持有写租约的协调服务里：`GET …/files` 读到图片时，不持租约的实例只返回 `binary`（类型与大小），不入库。

## 3. 文件读取（11）

`GET /api/projects/:projectId/sessions/:sessionId/files?path=…`。工作目录由服务定，不接受调用方传：自己开的会话是它的工作树，团队会话是[席位手上的工作树](session-scene.md#席位手上的工作树)，和右栏的目录、改动是同一个。那里没有的文件就是没有，不退回会话目录去找。会话目录里的绝对路径照旧能读。

1. 路径必须是相对路径或位于工作目录之内的绝对路径；
2. 对工作目录和目标各做一次 `realpath`，结果必须仍在工作目录里（符号链接指到目录外则拒绝，并说“解析后在工作目录之外”）；
3. 只读普通文件。**先 `stat`，不是普通文件（命名管道、设备、目录）就拒绝，再 `open`**——对管道 `open` 会一直等写入方，能拖死线程池；`open` 还带 `O_NONBLOCK` 兜底，带 `O_NOFOLLOW`（只管最后一段路径）。打开后用 `fstat` 确认是普通文件，并让 `lstat` 与第二次 `realpath` 的设备、inode、路径都和打开的是同一个、仍在工作目录里；检查与打开之间换掉目录中间一段会被发现，打开之后的几微秒窗口没有堵（要堵需要 `openat2`，Node 里没有）；
4. 文本 ≤ 1 MB，超出截断并标注 `truncated`；图片 ≤ 10 MB，读取时走第 2 节的存储，返回 `mediaId`；
5. 按内容分类：`text`、`html`（以文本给出，**不**作为页面渲染）、`image`、`binary`（只给大小与类型，不给内容）；
6. 拒绝原因都用人话写在响应里，并且错误响应不暴露工作目录之外的路径内容。

权限同第 2 节。它是只读通道，不给目录列表。

## 4. 每轮改动（12）

**数据**：`turn_diffs(project_id, session_id, turn_id, files_changed, added, removed, truncated, complete, source, created_at, updated_at)` 主键 `(project_id, session_id, turn_id)`；`turn_diff_files(project_id, session_id, turn_id, position, path, change(add|delete|update|rename), added, removed, patch, patch_truncated)`。

**来源与边界**：Codex 的 `turn/diff/updated` 通知给出“这一轮内所有文件改动的聚合统一 diff”（协议注释原文意思），只含这一轮自己的编辑，不含拉取或合并带进来的变化。协调服务经 `runner.onRuntimeEvent` 收到原始通知，最多每 1.5 秒覆盖保存最新一份，在 `turn/completed` 时立即保存并标为 `complete`（已完成的不会被迟到的更新重新打开）。增删行数按**完整** diff 统计，之后才截断：单文件补丁 ≤ 64 KB，一轮合计 ≤ 512 KB，最多 200 个文件；被截断的文件仍有增删行数，`patch_truncated=true`。**做不到的部分**：Claude 适配器没有等价通知，不记录改动，读取时返回 `available:false` 与原因，不用文件状态推测。

**读取**：`GET …/sessions/:sessionId/turns/:turnId/diff`，权限同第 2 节。时间线的 Turn 增加可选字段 `diffSummary`（`filesChanged, added, removed, truncated`）。

批次 2 只把 Codex 的 fileChange 条目映射成每文件增删行数（需求 21）；表与合同归本页。

## 5. PR 状态（13）

核对结果：仓库里没有 GitHub 集成。`completion/merge-facts.ts` 只用本地 git 判断 PR 号是否出现在主干，Task 交付里的 PR 号来自 `artifactRef` 里的 `…/pull/N`。因此这里新增一个**端口**：

```
PullRequestSource.read(repoRoot, number) → PullRequestSnapshot
```

真实实现 `GhPullRequestSource` 在项目登记的仓库目录里运行 `gh pr view` 与 `gh run view --log-failed`（只由协调服务运行，Agent 不经手 token）；测试用内存替身。`PullRequestSnapshot`：`number, title, url, state(open|merged|closed), mergedAt（合并的时间，没合并是空的；加这一格以前存下的也是空的，下次重读成功时补上）, headBranch, baseBranch, headSha, commitCount, checks[{name,status(pending|success|failure|skipped|cancelled),detailsUrl,logTail?}]`。失败检查给日志最后 40 行（每行 ≤ 300 字符，≤ 8 KB）。

**表 `pull_request_status`**（迁移 174）：`project_id, pr_number, snapshot jsonb, fetched_at, error`。读取时快照超过 15 秒就重读一次（同一 PR 同时的读取合并成一次），所以变化在十几秒内可见；`gh` 失败时返回上一份快照并带 `stale:true` 与错误原因，没有快照则明说“读不到”。服务启动时 `repositories` 这一段就写错的，写明是配置写错、改好要重启，不说成“没有登记仓库”。已合并或已关闭的 PR 快照超过 10 分钟才重读。

**读取**：`GET /api/projects/:projectId/tasks/:taskId/pull-requests`（取任务各交付的 PR 号）、`GET …/sessions/:sessionId/pull-requests`（取该 Session 参与的任务的 PR 号）、`GET …/pull-requests/:number`。权限是能读相应任务或 Session 的人；按编号读要有 Task 权限，且编号必须是本项目某条交付里写明的 PR 号，否则直接 404，不去问主机、也不存行。同时运行的 `gh` 读取最多 2 个，排队最多 20 个，再多的请求返回上一份快照并带“稍后再试”。**没有对真实 GitHub 验证过**，见 PR 说明。

## 6. 页面预览与发布（14）

**预览**：`evoloop page preview <文件>`，在 Agent 本机运行，不联网到协调服务。用本机 Chrome（`EVOLOOP_CHROME`，默认 macOS 的 Google Chrome）无头打开该 HTML，页面带上与展示来源相同的策略（`<meta>` 能表达的部分，网络与外部加载会在控制台报出），经 DevTools 协议取截图（`--out`）、内容高度、控制台输出、加载失败的图片，**只回到调用的 Agent**，不上传、不入库。

**发布**：`evoloop page publish <文件> --project … --session … --title …`。CLI 先把本地 `<img src>` 与 CSS `url()` 指向的本地文件改写成 `data:`；服务端再次检查（同一份检查在合同包里，CLI 与服务共用）：整页 ≤ 512 KB，不含 `<base>`、`<meta http-equiv=refresh>`、`<iframe>`、`<object>`、`<embed>`，不含 `http(s):` 的外部引用（外部引用会被 CSP 挡掉，也提前报错说明）。每个 Session 最多 20 个有效页面、合计 ≤ 4 MB，整个实例有效页面合计 ≤ 128 MB（超出是 `PAGE_QUOTA`，先撤回不用的）。通过后存入 `published_pages(project_id, page_id, session_id, title, height, html, byte_size, actor_id, turn_id, created_at, expires_at, revoked_at, revoked_by)`，链接哈希存 `published_page_links`；**页面默认 7 天后过期**（发布时 `expiresInDays` 可更短，最长 30 天），过期或撤回后内容和链接都清掉，行保留，时间线上显示“已过期/已撤回”（`page.state`）；显示高度截到 1200 px，返回页面编号与展示链接，并在时间线里多一条“它画了这个”（`notice`，标签 `Page`，带可选字段 `page: {id, title, height}`）。

**展示来源**：协调服务另开一个监听端口（`EVOLOOP_PAGES_PORT`，必须与 `EVOLOOP_PORT` 不同，所以是不同来源；不设则不开，此时发布被明确拒绝；监听地址 `EVOLOOP_PAGES_HOST` 默认 127.0.0.1，链接前缀 `EVOLOOP_PAGES_BASE_URL`），只有一条路由 `GET /p/:token`，**不做登录**，靠 128 位随机令牌（库里只存哈希，随页面过期）。**时间线上怎么打开**：条目里没有令牌；登录的读者调 `POST …/sessions/:sessionId/pages/:pageId/link`（权限同读这个 Session），得到一条 15 分钟有效、不超过页面自己过期时间的链接，放进 iframe。撤回：`DELETE …/sessions/:sessionId/pages/:pageId`（发布者，或有 Session 决定权的身份），内容和所有链接立即清除。工作台自己的 CSP 在配置了 `EVOLOOP_PAGES_BASE_URL` 时把该来源加进 `frame-src`。响应头：

```
Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
  img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none';
  base-uri 'none'; frame-ancestors <EVOLOOP_PAGES_FRAME_ANCESTORS，默认工作台自己的来源 http://127.0.0.1:EVOLOOP_PORT 与 http://localhost:EVOLOOP_PORT，从别的地址访问工作台时要在这里写上那个来源，不会用 *>; sandbox allow-scripts
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
Cross-Origin-Resource-Policy: cross-origin
Cache-Control: private, no-store
```

`sandbox allow-scripts` 让页面落在不透明来源里：脚本能运行，但读不到工作台的 cookie、localStorage，也不能请求工作台 API（`connect-src 'none'`，并且该监听端口上没有 API 路由）。页面只接受 GET；没有令牌或令牌不对一律 404。

**滚动**：样式表后面还有一小段脚本。页面在框里时，读的人在页面上滚轮或滑动，它只告诉外层“有人在滚”（`{type:"evoloop-scrolling"}`，不带别的，最多每 100 毫秒一次），对话据此知道是人在滚。页面单独打开时不发。两样都只放在文档开头：开头没有 `<head>`、`<html>` 就放在注释和 doctype 之后，页面里别处写的 `<head>` 不算。

**主题**：服务端在页面 `<head>` 最前注入变量样式表，页面用这些变量就能随明暗主题变化：

- 变量：`--bg --fg --muted --accent --border --surface --good --warn --bad`；
- 明色为默认，`@media (prefers-color-scheme: dark)` 换暗色值；嵌入方给 iframe 设 `color-scheme: dark` 时 iframe 内的媒体查询跟着变；
- 宽度：内容宽度由嵌入方决定（约 640–760 px），页面必须自适应，不要写死宽度；高度：布局内容高度 ≤ 1200 px，超出会被截断显示；页面不要自带滚动条；
- 不可用：任何外部地址、`fetch`、表单提交、`window.top` 访问。

这些约定同样写进给 Agent 的 skill 文本（`docs/development/agent-cli.md` 与 CLI 的 `page` 命令帮助）。

## 7. 风险与边界

| 风险 | 做法 |
| --- | --- |
| 迁移 | 173、174 只建新表与索引，不改旧表；合同只加可选字段；`check:migrations` 检查编号；因为只建新表、不搬数据，没有单独的升级测试，每个集成测试都从零迁移到最新来覆盖 |
| 文件读取越权 | `realpath` 双重比较 + `O_NOFOLLOW` + `fstat` 再比对；默认拒绝；有“符号链接指向目录外”的测试 |
| 上传 | 按文件头判类型；大小与每 Session 总量有上限；字节写入媒体根，文件名不参与落盘路径，只进元数据；附件副本放在 Session 自己的目录（媒体根下），不进工作目录；目录用 Session 与附件编号，文件名清洗后使用；媒体浏览器缓存为 `private, no-store`，权限撤掉后不会再从缓存读到 |
| 无登录页面来源 | 独立端口与来源、不透明沙箱、`connect-src 'none'`、令牌哈希存储且会过期、只读路由、发布与读取分权、每 Session 条数与字节上限、可撤回、`frame-ancestors` 默认只给工作台 |
| 数据留存 | 第 2 节的清理规则；删除 Session 时立即清除 |
| 外部命令 | `gh` 与 `sips` 只在协调服务端以固定参数列表运行，不经 shell；超时 20 秒 |
