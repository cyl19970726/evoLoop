# 试场

真的协调服务、自己的 PostgreSQL、一个不问任何模型的假引擎。不连 GitHub，不碰任何在跑的实例。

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
- `bin/gh`：假的 `gh`，PR 记在 `gh/prs.json`，每次调用记在 `gh/calls.log`。只认 `pr list|view|create|merge|close` 和 `auth status`，别的直接报错。
- `bin/prepare`：给仓库配置的 `prepare` 用的命令。

## 场面

对任一开发席位说“有哪些场面”。改动和命令是真的：文件真改、测试真跑、服务真开、提交和推送真做。只有目录在试场里的工作树才动。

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

只有“慢慢改”“慢慢说”“跑长命令”理会停住，别的场面一下就做完了。真的引擎被停住时，可能留下没结束的命令，用“跑长命令”试这种情况。

一轮被打断、出错或引擎退出之后，服务会把会话停住，后面的话扣着，要在客户端里放行。这是服务本来的行为。

## 收尾

`down` 只结束能证明是试场开的进程：开的时候把进程号和启动时刻记在 `<目录>/pids`，两样都对得上的和它们的子孙才结束，发信号前再核一次。先逐个列出来，也写进系统临时目录的 `evoloop-stand-down.log`。别的进程哪怕目录在试场里（你自己开的终端、在里面首次开的 tmux），只列出来。数据库没停下时停在那里，不删目录。没有 `.evoloop-stand` 记号的目录不删。

## 现在试不到的

- 只假了 Codex，没有假 Claude。
- 服务还没有的接口，试场也没有。`--own` 现在不写 `ownSessions` 配置，接口合进主线后再接。

## 写接口的人注意

服务的环境里没有 `LANG`。这时 `lsof` 把中文路径写成 `\xe5…`，拿它和真路径比会全部对不上；调 `lsof` 要带 `LC_ALL=en_US.UTF-8`。`git status`、`git diff` 默认也会给中文路径加引号，要带 `-c core.quotepath=false` 或 `-z`。
