# 试场

真的协调服务、自己的 PostgreSQL、一个不问任何模型的假引擎（要真模型时见“真引擎”和“Claude 席位”）。不连 GitHub，不碰任何在跑的实例。

先在仓库根上 `npm run build`（至少 `npm run build:packages`），`EVOLOOP_PG_BIN_DIR` 指向 PostgreSQL 18 的 bin。

```bash
node --import tsx apps/desktop/scripts/stand/stand.ts up /tmp/stand --own
```

打印服务地址、令牌文件、仓库和工作树的位置、能说的场面。`info` 再打印一次，`down` 全部收掉。不带 `--own` 是原来那套大数据，用来量客户端。

## `--own` 里有什么

- 仓库 `repo/`，远端是同一台机器上的裸仓库 `remote.git/`。本地 `main` 比远端少一笔（别人刚推的）。
- 分支：一条空闲的，一条已经在 `worktrees/别处` 检出的，一条只在远端的。
- 三个智能体。开发甲的目录是一个工作树（`fix/login-mobile`），开发乙的是游离检出（只看）。对它们说场面里的话就真的改。
- 第二个项目和另外两个身份（不是所有者的人、只看小项目的人），用来试该拒绝的。
- 一个不属于任何工作树的服务，用来试“别的端口不许连”。
- `bin/gh`：假的 `gh`，PR 记在 `gh/prs.json`，每次调用记在 `gh/calls.log`。只认 `pr list|view|create|merge|close` 和 `auth status`，别的直接报错。`pr merge` 真把远端的 `main` 往前推（合不干净就拒绝）。
- `online/`：“线上”那一份，是远端 `main` 的一个副本。只有 `bin/deploy` 动它。
- `bin/prepare`：给仓库配置的 `prepare` 用的命令。
- 自己开会话：大项目开着（仓库就是上面那个，带终端）。没有写 `projectOwners`，所有者是这一段里的 `ownerActorId`。

## 场面

对任一开发席位说“有哪些场面”。改动和命令是真的：文件真改、测试真跑、服务真开、提交和推送真做。只有目录在试场里的工作树才动。

引擎跑歪了的两种，对哪个会话说都行，可以一句里都说：“认不出型号”（下一句不说就好了），“原地打转”（一直转到你停住它；一句里再说“让我选”，它转着转着会停下来问一次，答完接着转）。

## 交付以后的页面

空的试场里没有交付过的任务。`work.mjs <目录> make 金额 "金额不换行" 1` 造一件一分钟后该去用的，再用 `accept`、`redeliver`、`handclose`、`close`、`say` 往下走，`peek` 看它在图上哪儿。用法写在文件开头。被拒就退出码 1，把服务的话印出来。

`shell/` 是看不见窗口的客户端外壳，由 `scripts/ops/try-pr.mjs up … --desktop` 起，不单独用。

## 真引擎（`--real`）

用真的 Codex 0.170.0 代替假引擎，经本机一个会说 Responses 接口的网关问模型，不需要 ChatGPT 登录。**花的是使用者的模型额度**：一次试用控制在十来轮以内。默认不开，`CI` 里直接拒绝。只支持 macOS。

```bash
node --import tsx apps/desktop/scripts/stand/stand.ts up /tmp/stand --real --gateway http://127.0.0.1:<端口>/v1 --codex <codex 0.170.0 的路径>
```

网关地址和程序路径也可以放在 `EVOLOOP_STAND_GATEWAY`、`EVOLOOP_STAND_CODEX`。`--model` 换模型，默认 `kimi-code-cn/kimi-for-coding`。仓库和席位同 `--own`；场面里的那些话和 `push=lie` 只对假引擎有用，直接对开发席位说要做什么。

引擎的 `CODEX_HOME` 在试场里，不读也不复制 `~/.codex`。它跑命令用的是完全权限，所以放在 `sandbox-exec` 里：读写不了主目录下的 `.codex`、`.claude`、`.ssh`、`.config`、`.local/share`、`.aws`、`.netrc`。**别的地方它都能动**，对它说的话要当真。

### 和假引擎不一样的地方（真跑看到的）

- **改文件未必有“改了哪个文件”。** 单独一条 `apply_patch` 命令，引擎记成文件改动；和别的命令写在一条里（Kimi 会这样：打完补丁接着 `npm test`），只记成“跑了条命令”，这一轮的改动列表是空的，改了什么要看工作树。给模型声明 `apply_patch` 工具，Kimi 也照样走命令行。
- **打断以后命令还在跑**，日志接着长。刚打断时时间线里看不到这条命令；重启服务以后再读，它是“失败，退出码 -1”。
- **服务强停**：引擎跟着退，正在跑的命令停掉，重启后这一轮是“被打断”。
- **还没说过话的会话，重启以后说不进话。** 引擎没说过话的线程不落盘，服务读不到，话一直排着（库里原因是 `Owned native Thread could not be read`），发话人那边看着是“已发出”。试重启前，先对要用的席位说一句。
- 插话进到正在跑的这一轮；排在后面的话等这一轮完再送；打断、强停以后会话停住，放行后按顺序送。

## Claude 席位（`--claude`）

席位和自己开的会话都是 Claude，用依赖里带的那一个引擎程序，不用本机装的。**花的是使用者的模型额度。** `CI` 里直接拒绝，只支持 macOS。

先给它一个自己的配置目录，在里面登一次。没登过就停下，试场不会建一半：

```bash
CLAUDE_CONFIG_DIR=<配置目录> claude auth login
node --import tsx apps/desktop/scripts/stand/stand.ts up /tmp/stand --claude <配置目录>
```

登录留在那个目录上，试场不拷也不删，`down` 以后还能再用。不要给正在跑的实例的配置目录：有别人账本的目录会被拒。

- `--model` 换模型，默认 `claude-sonnet-5-6`。
- `--seats 组长,群助手,复盘,试的人` 换席位的名字，第一个是统筹那种。`--edit 复盘` 指明哪一个的目录能改（默认第二个），别的是只看的游离检出。
- `--closed 端口,端口` 多关几个本机端口。4318 总是关着；这台电脑上别的服务的端口自己填。
- 同时最多两轮，每轮最多 60 步。
- 席位的命令行里有 `evoloop`，各是各的身份；有假的 `gh` 和 `deploy`。提交的名字邮箱是“试场”的。
- 仓库里多一个 `AGENTS.md`，写着怎么合、怎么上线。没有造的任务和文档。

**笼子**（`sandbox-exec`）：

- 只写得了试场、配置目录和 `/dev`。临时文件在试场的 `tmp/`；系统的 `mktemp` 不认 `TMPDIR`，试场的 `bin/` 里放了一个认的。
- 发信号只发得到自己起的程序：席位说一句 `pkill node`，停的是它自己的。`launchctl` 不许跑。
- 主目录里只读得到试场、配置目录、这个仓库、Node 和钥匙串。主目录以外，别人读得到的它也读得到。
- 4318 和 `--closed` 给的端口连不上，别的端口连得上。

还有两处要知道：

- 引擎的登录在钥匙串里，笼子分不开引擎和它跑的命令：席位用 `security` 读得到钥匙串里不弹框的条目。
- 钥匙串的文件笼子不让写。登录到期续签时存不存得回去没有试过，存不回就要再登一次。

### 花店场面

`up` 以后另跑一条命令，把试场的仓库换成一家编的花店：

```bash
node --import tsx apps/desktop/scripts/stand/stand.ts up /tmp/stand --claude <配置目录> --seats 组长,群助手,复盘,试的人 --edit 复盘
node --import tsx apps/desktop/scripts/stand/flower.ts /tmp/stand
```

- 仓库里只剩查送达日的小工具 `shop/arrive.mjs` 和它的测试。工具对一周里的某一天是错的，测试偏偏没测那一天。
- “群”是 `group/来信.txt` 和 `group/发出.txt` 两个文件，不接任何聊天软件。往来信里添一行（要换行结尾），这一行就像平常发消息那样递给群助手（`--helper` 换人）：`echo '客人甲：我周五下的单，哪天到？' >> /tmp/stand/group/来信.txt`。
- 席位回客人用 `say "……"`，写进发出那个文件。

人名和订单都是编的。

## 捣乱

| 要试的 | 怎么做 |
| --- | --- |
| 远端拒绝推送 | `stand.ts set <目录> push=fail` |
| 智能体说做好了，其实没做 | `set <目录> push=lie` |
| GitHub 连不上 | `set <目录> gh=down` |
| 建工作树后的准备很慢、失败 | `set <目录> prepare=slow`、`prepare=fail` |
| PR 被合并、关掉 | `stand.ts pr <目录> merged 1`、`closed 1` |
| 服务正常停、被杀掉 | `stop`、`stop --hard`，再 `start` |
| 改到一半 | 说“慢慢改”，中途停住或 `stop --hard` |
| 引擎退出 | 说“引擎挂掉” |
| 停住以后命令还在跑 | 说“跑长命令”，再按停住。用“停服务”收掉 |

只有“慢慢改”“慢慢说”“跑长命令”“原地打转”理会停住，别的场面一下就做完了。真的引擎被停住时会留下没结束的命令（见上面），用“跑长命令”试这种情况。

一轮被打断、出错或引擎退出之后，服务会把会话停住，后面的话扣着，要在客户端里放行。这是服务本来的行为。

## 收尾

`down` 只结束能证明是试场开的进程：开的时候把进程号和启动时刻记在 `<目录>/pids`，两样都对得上的和它们的子孙才结束，发信号前再核一次。先逐个列出来，也写进系统临时目录的 `evoloop-stand-down.log`。别的进程哪怕目录在试场里（你自己开的终端、在里面首次开的 tmux），只列出来。数据库没停下时停在那里，不删目录。没有 `.evoloop-stand` 记号的目录不删。

## 现在试不到的

- 假引擎只假了 Codex，没有假 Claude。
- Claude 席位没有插话、看图、带选项问人（服务对 Claude 就是这样）。
- 服务还没有的接口，试场也没有。

## 写接口的人注意

服务的环境里没有 `LANG`。这时 `lsof` 把中文路径写成 `\xe5…`，拿它和真路径比会全部对不上；调 `lsof` 要带 `LC_ALL=en_US.UTF-8`。`git status`、`git diff` 默认也会给中文路径加引号，要带 `-c core.quotepath=false` 或 `-z`。
