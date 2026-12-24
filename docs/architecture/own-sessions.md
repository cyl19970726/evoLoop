# 自己开的会话

这一页回答：使用者自己开一个会话聊需求或改代码时，服务记什么、建什么、给哪些接口，收尾时怎样不丢东西。读者是做客户端这一页和改这部分服务的开发者。

**状态：服务端已实现**（[DEC-072](../decisions.md#用户已确定的方向)）；客户端页面另做。真实引擎还没有跑过一遍，现在只在假引擎上试过。类型在 `packages/contracts/src/own-sessions.ts`，代码在 `apps/coordinator/src/own-sessions/`。装上这版不会打开这个功能，要在私有配置里写明。

## 1. 它是什么

自己开的会话是一个 `kind: "own"` 的[席位](agent-seats.md)：说话、时间线、停住后的放行都用席位那一套。它不是团队成员。

| 放在哪 | 有没有它 |
| --- | --- |
| `GET /own-sessions` | 有 |
| 用量统计 | 有 |
| 团队的席位列表、职责表、会话列表和目录、看板、人员事实、职责通知、团队告警、派单容量 | 没有 |
| 任务派发、接收、排队、换主会话 | 拒绝 |

每个运行时有一个固定职责“你的会话”，第一次用到时建立。它是试行状态，但不进人员事实，过了回看日不挡任何人开别的会话。

## 2. 打开这个功能

`EVOLOOP_INTEGRATIONS_FILE` 指向的私有文件里加一段。这一段写错，只关掉这个功能，服务启动时打印哪一项不对。

```json
{ "ownSessions": { "projects": [ {
  "projectId": "<项目>", "actorId": "<收话用的现有身份，不是所有者>",
  "root": "/绝对路径/工作树放这里", "terminal": false, "maxOpen": 8,
  "repositories": [ { "id": "app", "name": "示例", "path": "/绝对路径/仓库", "defaultBranch": "main", "prepare": ["npm", "ci"] } ],
  "models": [ { "model": "<模型>", "name": "<页面上显示的名字>", "runtime": "codex", "default": true } ]
} ] } }
```

- `root` 不能在任何仓库里面，也不能包住仓库。
- `prepare` 在新工作树里跑一次，是参数列表，不经过 shell。它生成的文件如果没被忽略，会算进改动。
- `prepare`、git 和 `gh` 拿不到服务的环境变量：只给 `HOME`、`PATH`、语言、代理、证书这些（和引擎子进程同一份清单），git 和 `gh` 另给 `SSH_AUTH_SOCK`。仓库里的脚本读不到数据库地址和令牌；`gh` 要先 `gh auth login` 过，靠环境变量里的令牌不行。
- 服务跑的 git 一律不执行仓库的钩子。
- `prepare` 自成一个进程组：停服务或超过十分钟，它启动的子进程一起结束。
- 会话消息和即时输入要先开着。

## 3. 谁能开

只有项目所有者，并且身份带本项目的会话和管理决定权限。经 Hub 进来的暂时开不了。工作目录由服务定，请求里没有任何路径字段。别的身份读不到列表，也不能往这种会话里说话。

## 4. 四种开法

| `mode` | 工作目录 |
| --- | --- |
| `branch_new` | 从远端默认分支拉一条 `own/月日-编号` 分支，单独一个工作树 |
| `branch_existing` | 接着一条已有分支。只收 `branches` 接口列得出来的；在别处检出着就拒绝，并写明在哪 |
| `look` | 单独一个游离检出。第一句话后面附“不要改、不要提交”。这是交代，不是技术封死（[DEC-033](../decisions.md#用户已确定的方向)） |
| `talk` | 一个空目录 |

分支名先过 `git check-ref-format`，不许以 `-` 开头，传给 git 时放在 `--` 之后。服务只清自己建的工作树，从不对使用者的仓库跑 `git worktree prune`。

## 5. 第一句话

```text
POST /own-sessions ─▶ 同一事务记下会话和第一句话（扣着的席位消息）─▶ 立刻返回 preparing
后台：建工作树 → 跑 prepare → 预订受管会话 → 会话就绪后绑定职责，状态变 open ─▶ 扣着的话按序送出
```

每一步都按固定的操作号做，服务中途停掉，重启后接着做（停机时还在跑的 `prepare` 会被中断，重启后重跑）；同一请求再发一遍返回同一个会话。会话没好之前，`firstMessage` 带着这句话，页面照“已经说了”显示。准备失败时状态是 `failed`，`problem` 写原因，可以 `retry`，也可以直接结束。

## 6. 接口

都在 `/api/projects/:projectId/own-sessions` 下。写接口按 `operationId` 幂等。

| 方法与路径 | 做什么 |
| --- | --- |
| `GET /options` | 能不能开、为什么不能、仓库、模型、终端开没开 |
| `GET /branches?repository=&q=` | 可接着做的分支，新的在前 |
| `GET /`、`GET /?state=`、`GET /:id` | 列表和单个 |
| `POST /` | 开一个 |
| `POST /:id/rename`、`/retry`、`/resume` | 改名、准备失败后重试、把“先留着”的接着做 |
| `GET /:id/ending` | 结束前要看的：见第 8 节 |
| `POST /:id/end` | 结束 |
| `POST /:id/pull-request` | 让它提交并创建 PR |

## 7. 提交并创建 PR

服务向会话发一句固定的话（`ownSessionPullRequestText`）。做没做成只看事实：没有未提交的改动、远端分支头等于本地头、`gh pr list` 说这条分支有开着的 PR。缺哪一样，`problem` 写哪一样。智能体说做好了不算。

## 8. 结束

`GET /:id/ending` 回这些，结束框照着写：

| 字段 | 是什么 |
| --- | --- |
| `changes`、`tree` | 没提交的改动（子模块里面的也算）和当前内容的指纹 |
| `unpushed` | 远端没有的提交数；游离检出时数不在任何分支上的 |
| `unbranched` | 只有这个工作树指着的提交数。删树前存到 `refs/evoloop/commits/`，不过期 |
| `unsent` | 说了但还没轮到的话 |
| `ignored` | 建好之后新出现或变过的被忽略文件（目录只列目录名，`more` 是没列出的个数）。随工作树删掉，不留底 |
| `checks`、`services`、`terminals` | 最近一次检查、还在跑的服务和终端 |

`POST /:id/end` 带上看到的 `tree`，内容变了返回 `CHANGES_MOVED`。有没提交的改动时 `plain` 返回 `UNCOMMITTED_CHANGES`，必须选一种。`discard` 和 `plain` 会撤掉没发出去的话，请求要在 `dropUnsent` 里点名；多出没点到的返回 `WORDS_UNSENT`。

| `how` | 做什么 |
| --- | --- |
| `pull_request` | 排队的话照常先做，再按第 7 节建 PR。建成了才继续结束；没建成就回到 `open`，什么都不删 |
| `keep` | 状态 `kept`：工作树和会话都留着，以后 `resume` |
| `discard` | 撤掉排队的话、停掉当前轮、关会话、把改动存成 `refs/evoloop/discarded/<id>`（留 7 天），再删工作树 |
| `plain` | 没有改动时用，同样的顺序 |

接受之后、删树之前，内容只要和看到的（PR 这条路：和提交上去的）不一样，就不删任何东西，回到 `open`，`problem` 写明。会话这时已经关了的，换一个新会话接着用（`sessionId` 变了，原来的上下文不带过去）。结束中和结束后都发不进新的话。

删树前的留底只存一次：删到一半被打断，重来只把剩下的清掉，不拿半棵树盖掉留底。子模块里只有本地才有的内容，打成 bundle 放在仓库 git 目录的 `evoloop-discarded/<id>/`，也留 7 天。删树只删服务自己建的；使用者锁住的不删；分支不删。关会话被拒或删树失败时，`problem` 写原因，下一轮再试。

## 9. 表（迁移 209，只新增）

| 表 | 记什么 |
| --- | --- |
| `agent_seat.kind` | 新列，默认 `team`，原有席位读出来不变 |
| `own_session` | 会话本身：席位、受管会话、开法、仓库、分支、目录、状态 |
| `own_session_operation` | 每个写请求的操作号和内容哈希 |
| `own_session_role` | 每个运行时用哪个职责 |

受管会话的授权范围是 `own-session:<id>`。公开接口不收这个范围；派任务、排队的入口看到它就拒绝。授权按“职责＋工作树＋会话号”从记录里现算，不写进配置文件。

## 10. 还没有的

- 终端、预览隧道、会话现场（改动、文件、撤销本轮）是另外几部分。没接上时 `ending` 里的 `checks` 是 `null`，`services`、`terminals` 是空的。
- 经 Hub 进来开会话。
- 别的有权身份仍能按现有规则中断这种会话的一轮。
