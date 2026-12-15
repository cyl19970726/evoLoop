# 对话里的图片、附件、文件、改动、PR 与页面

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
| 页面（14） | Agent 先本地预览，再发布成对话里的图；页面在无登录来源里受限显示 | 发布需要写权限；显示靠不可猜的链接 | `published_pages` |

## 2. 图片与附件（9、10）共用一套存储

**表 `session_media`**（迁移 173）：`project_id, media_id, session_id, origin(viewed|reply|upload|file_read), kind(image|file), state(stored|skipped), name, media_type, byte_size, width, height, content_hash, storage_key, thumb_key, thumb_byte_size, reason, turn_id, item_id, source_key, actor_id, consumed_input_id, created_at`。

- `state=skipped` 的行不存字节，`reason` 用人话说为什么没存（超过 10 MB、原件已不存在、不是图片、在工作目录之外……）。时间线仍给出这一行，页面能说明“这张图没有留下”。
- `(project_id, session_id, turn_id, item_id, source_key)` 唯一，同一条目重复入库只得到同一行。
- `consumed_input_id` 在附件被某条输入使用后写入；同一附件可被多条输入引用，不会因使用而被删。

**字节位置**：`<媒体根>/<project_id>/<id>` 与 `<id>.thumb`，媒体根默认是 `EVOLOOP_MEDIA_ROOT`，未设时为数据目录下 `blobs/media`，并且必须在开发检出之外（与文档原件同一条规则）。文件以 0600、目录以 0700 创建；读取用 `O_NOFOLLOW`，不跟随符号链接。

**大小与类型**：图片 ≤ 10 MB，只收 PNG、JPEG、GIF、WebP，按文件头判断而不信扩展名与上传的 `Content-Type`；其他文件 ≤ 20 MB，只能作为附件下载，不内联显示。每个 Session 合计 ≤ 256 MB，超出时新条目记为 `skipped`，上传则被拒绝并说明。尺寸由文件头解析。缩略图（长边约 320）由本机 `sips` 生成；机器上没有时，缩略图读取退回原图并在响应头 `X-Evoloop-Thumbnail: original` 里说明。

**入库来源**
1. `imageView`：协调服务订阅执行器转发的原生事件（`runner.onRuntimeEvent`，即适配器的 `onEvent`），在 `item/completed` 时按条目里的路径复制；工作目录取自 Session 记录。Agent 本来就读过这张图，所以路径不限于工作目录，但必须是普通文件、文件头是图片、≤ 10 MB。
2. 回复文本里的本地图片：Agent 消息完成时取其中 Markdown 图片的本地路径，**只**接受解析符号链接后仍在 Session 工作目录内的；外部 URL 一律不抓取。
3. 上传：`POST …/sessions/:sessionId/attachments`。

**读取**
- `GET /api/projects/:projectId/sessions/:sessionId/media`：列元数据。
- `GET …/media/:mediaId?variant=thumb|original`：取字节。图片响应带真实图片类型；非图片一律 `application/octet-stream` 加 `Content-Disposition: attachment`；全部带 `X-Content-Type-Options: nosniff`。
- 时间线条目新增可选字段 `media`（`mediaId, kind, width, height, byteSize, state, reason`），只给有读取权限的人。

**权限**：读、传都要 `session` 类别且 `mayAccessSession(principal, projectId, sessionId)`，与读完整原生时间线同一条件；上传另要写租约（`canWrite`）。附件编号只在自己的 Session 内有效，拿别的 Session 的编号会得到“不存在”。

**运行时是否接受图片（10）**：用 Codex 0.170.0 自己生成的 App Server 协议（`codex app-server generate-json-schema`）核对：`turn/start` 的 `input` 项有 `text`、`image`（url 或 fileId）、`localImage`（本地路径）、`audio`。适配器原先只发 `text`；现在对图片附件在文本之后追加 `{type:"localImage", path}`（`startConversationTurn` 与 `steerTurn` 的可选尾参数 `{images}`）。该能力记在运行时能力 `delivery.imageInput`：Codex 只对已核对过协议的版本（0.170.0）为真（`ProtocolFeatures.imageInput`），`surface` 模式按协议里有没有 `localImage` 判断，其余固定版本为假；Claude 适配器没有实现图片输入，为假（它本来也没有即时输入）。**对一个不接受图片的运行时，带图片附件的输入被明确拒绝**，错误码 `IMAGE_INPUT_UNSUPPORTED`，并说明是哪个运行时。非图片文件复制到 `<工作目录>/.evoloop/attachments/<附件编号>/<文件名>`，并在输入文本末尾写上这个路径；这对任何运行时都成立。

**带附件的输入**：`directInputCommand`（即时输入）增加可选 `attachmentIds`（≤ 8），字段只做加法；附件在写入输入记录之前解析，被拒绝的输入不留下记录。**`session.input.reply` 没有加**：原生提问的回复通道只接受字符串答案（协议里 answers 是字符串数组），装不下图片，硬塞会改写使用者的答案；要给 Agent 看图，作为下一条输入发送。

**清理规则**
- **Session 被删除**：立即清除它的全部行与文件（`SessionMediaService.purgeSession`）。当前系统里运行时 Session 记录由数据库触发器禁止删除，也没有删除命令，所以这个函数和测试先备好，真有“删除”时接入。
- **Session 被归档或关闭**：保留，页面照常能看；关闭满 `EVOLOOP_MEDIA_RETAIN_DAYS`（默认 90 天）后由每小时一次的清扫删除字节，行改为 `skipped`，原因写“已超过保留期”。
- **没有被任何输入使用的上传**：7 天后清扫。
- 删除时先删行再删文件；文件删除失败只记日志，下一轮清扫补做（孤儿文件按目录扫描比对）。

## 3. 文件读取（11）

`GET /api/projects/:projectId/sessions/:sessionId/files?path=…`。工作目录取自 Session 的运行时绑定，不接受调用方传。

1. 路径必须是相对路径或位于工作目录之内的绝对路径；
2. 对工作目录和目标各做一次 `realpath`，结果必须仍在工作目录里（符号链接指到目录外则拒绝，并说“解析后在工作目录之外”）；
3. 只读普通文件；用 `O_NOFOLLOW` 打开后再比较 `fstat` 的设备与 inode，防止检查与读取之间被替换；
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

真实实现 `GhPullRequestSource` 在项目登记的仓库目录里运行 `gh pr view` 与 `gh run view --log-failed`（只由协调服务运行，Agent 不经手 token）；测试用内存替身。`PullRequestSnapshot`：`number, title, url, state(open|merged|closed), headBranch, baseBranch, headSha, commitCount, checks[{name,status(pending|success|failure|skipped|cancelled),detailsUrl,logTail?}]`。失败检查给日志最后 40 行（每行 ≤ 300 字符，≤ 8 KB）。

**表 `pull_request_status`**（迁移 174）：`project_id, pr_number, snapshot jsonb, fetched_at, error`。读取时快照超过 15 秒就重读一次（同一 PR 同时的读取合并成一次），所以变化在十几秒内可见；`gh` 失败时返回上一份快照并带 `stale:true` 与错误原因，没有快照则明说“读不到”。已合并或已关闭的 PR 快照超过 10 分钟才重读。

**读取**：`GET /api/projects/:projectId/tasks/:taskId/pull-requests`（取任务各交付的 PR 号）、`GET …/sessions/:sessionId/pull-requests`（取该 Session 参与的任务的 PR 号）、`GET …/pull-requests/:number`。权限是能读相应任务或 Session 的人。**没有对真实 GitHub 验证过**，见 PR 说明。

## 6. 页面预览与发布（14）

**预览**：`evoloop page preview <文件>`，在 Agent 本机运行，不联网到协调服务。用本机 Chrome（`EVOLOOP_CHROME`，默认 macOS 的 Google Chrome）无头打开该 HTML，页面带上与展示来源相同的策略（`<meta>` 能表达的部分，网络与外部加载会在控制台报出），经 DevTools 协议取截图（`--out`）、内容高度、控制台输出、加载失败的图片，**只回到调用的 Agent**，不上传、不入库。

**发布**：`evoloop page publish <文件> --project … --session … --title …`。CLI 先把本地 `<img src>` 与 CSS `url()` 指向的本地文件改写成 `data:`；服务端再次检查（同一份检查在合同包里，CLI 与服务共用）：整页 ≤ 512 KB，不含 `<base>`、`<meta http-equiv=refresh>`、`<iframe>`、`<object>`、`<embed>`，不含 `http(s):` 的外部引用（外部引用会被 CSP 挡掉，也提前报错说明）。通过后存入 `published_pages(project_id, page_id, session_id, title, height, html, byte_size, token_hash, actor_id, turn_id, created_at)`；显示高度截到 1200 px，返回页面编号与展示链接，并在时间线里多一条“它画了这个”（`notice`，标签 `Page`，带可选字段 `page: {id, title, height}`）。

**展示来源**：协调服务另开一个监听端口（`EVOLOOP_PAGES_PORT`，必须与 `EVOLOOP_PORT` 不同，所以是不同来源；不设则不开，此时发布被明确拒绝；监听地址 `EVOLOOP_PAGES_HOST` 默认 127.0.0.1，链接前缀 `EVOLOOP_PAGES_BASE_URL`），只有一条路由 `GET /p/:token`，**不做登录**，靠 128 位随机令牌（库里只存哈希）。响应头：

```
Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
  img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none';
  base-uri 'none'; frame-ancestors <EVOLOOP_PAGES_FRAME_ANCESTORS，默认 *>; sandbox allow-scripts
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
Cross-Origin-Resource-Policy: cross-origin
Cache-Control: private, no-store
```

`sandbox allow-scripts` 让页面落在不透明来源里：脚本能运行，但读不到工作台的 cookie、localStorage，也不能请求工作台 API（`connect-src 'none'`，并且该监听端口上没有 API 路由）。页面只接受 GET；没有令牌或令牌不对一律 404。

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
| 上传 | 按文件头判类型；大小与每 Session 总量有上限；字节写入媒体根，文件名不参与落盘路径，只进元数据；附件拷进工作目录时只用附件编号作目录、文件名清洗后使用 |
| 无登录页面来源 | 独立端口与来源、不透明沙箱、`connect-src 'none'`、令牌哈希存储、只读路由、发布与读取分权 |
| 数据留存 | 第 2 节的清理规则；删除 Session 时立即清除 |
| 外部命令 | `gh` 与 `sips` 只在协调服务端以固定参数列表运行，不经 shell；超时 20 秒 |
