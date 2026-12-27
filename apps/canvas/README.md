# 画布

> A wall you share with an agent. Every board is a plain HTML file; you and the agent change the same ones at the same time. Opens in any browser, needs no account and no build step, and works with any model that can write files. The interface is in Chinese.

你和智能体共用的一面墙。智能体把一件事画成几块画板，你在浏览器里看、拖、改字、圈着说话；它读到你说的话，接着改。

![示例画布：一家由智能体干活的公司。上面一排讲怎么运转：做业务和改进自己两个圈，发现问题到修好上线，缺能力怎么补；下面一排是用起来的样子：正在做的一件任务，两类活的任务页，一个组里谁找谁](examples/company.png)

不用注册，不用装别的包，不挑模型：能写文件的智能体都能用。不用智能体，自己打开看也行。

## 打开看看

要有 [Node](https://nodejs.org) 24。截图和自查还要有 Chrome、Chromium 或 Edge。在 Mac 上用过，Linux 上只跑过测试，Windows 没有试过。

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/cyl19970726/evoLoop
cd evoLoop && git sparse-checkout set apps/canvas && cd apps/canvas
node bin/canvas.mjs open examples/company --show
```

只下载画布这一个文件夹，2 MB 多一点。

点下面那排最后一个图标（说话的气泡），再点画上任何一处，就能说一句，回车发出去。双击任何一行字，直接改。

## 让你的智能体会画

这个文件夹自己就是一个 skill，不靠外面的任何文件。在这个文件夹里，把它整个拷过去：

```bash
mkdir -p ~/.claude/skills && cp -R . ~/.claude/skills/canvas    # Claude Code
mkdir -p ~/.agents/skills && cp -R . ~/.agents/skills/canvas    # Codex
```

然后跟它说“用画布画出来”。

## 一张画布是什么

一个文件夹：`canvas.json` 记每块放在哪，每块画板是一个 HTML 文件，`.canvas/` 里是版本和说过的话。你在页面上改、智能体同时写同一个文件，两边的都在；放不到一起的，当场说一句，那份留在 `.canvas/` 里。只有一种看不见：一个程序把文件开着超过十分钟才写。能放进 git，能打包发给人。给智能体读的说明用英文写，它画出来的字跟着你说的话走。写法见[文件怎么写](references/format.md)，要讲架构、讲原理先看[怎么找出机制](references/mechanism.md)，画法见[怎么画，人才看得懂](references/drawing.md)、[怎么画得好看](references/looks.md)和[画结构、画流程](references/diagrams.md)，里面有[五块样板](references/looks/all.png)，只看怎么摆，颜色按你要讲的事来定。

讲原理的一面墙是这样的，打开它用 `node bin/canvas.mjs open examples/knowledge --show`：

![示例画布：一个知识库怎么转。上面一排讲分几层：五层各管一件事，资料来的时候就想清楚，每句话指到原文的那一段；下面一排讲怎么转起来：写进去要过门，研究一件事排成一张表，用完记回去](examples/knowledge.png)

| 要做的事 | 命令 |
| --- | --- |
| 新开一张，加一块 | `new`、`add`、`tidy` |
| 开给人看，关上 | `open`、`status`、`stop` |
| 挑毛病，截图 | `check`、`shot`。字贴着框边、上下排差一点没对齐、只有框和字没有图的块，也会说出来 |
| 听人说，回他 | `said`、`wait`、`answer`、`view`；他圈着一片说的，`shot --said 第几条` 看得到圈在哪 |
| 留一版，看差别 | `keep`、`versions`、`diff`。差别是跟留过的版比的，动手改之前先留一版 |
| 给别人 | `export`：图片、PDF、一页 HTML 只能看；压缩包、文件夹里有画布本身，对方也有这个程序就能接着改。说过的话不带，要带加 `--words` |
| 两边都改了，合到一起 | `merge`：对方把改过的压缩包发回来，合进我这一张。改在同一处的留我的，列出来给人定；他那份也留成一版 |

全部写法：`node bin/canvas.mjs help`。

## 不要了

先 `stop`，再删文件夹：画布是一个文件夹，程序是一个文件夹，别处什么都没留。画布里的 `.canvas/` 是留过的版本和说过的话，只删它，画还在，那些就没了。

## 接进自己的平台

画布不认识任何平台，平台来接它。有三个口：

- **放进你的界面**：`open` 回一个本机地址，用 `<iframe>` 放进来。只有本机 `http` 地址的页面能嵌它。
- **给你的智能体**：把这个文件夹放到它找 skill 的地方，再另写一个你自己的 skill，说明画布放哪、定稿存到哪。
- **存进你的文档或任务**：`export 画布 --format folder --out 新文件夹`。`index.html` 谁都能打开，`canvas/` 里是画布本身，存哪儿都行，拿回来还能 `open`。

## 目录

```
bin/canvas.mjs     命令的入口
src/cli.mjs        每条命令做什么
src/board/         一块画板：怎么读、怎么改、两份改动怎么合。网页和命令共用
src/service/       画布的文件夹，和只给本机开的网页服务
src/picture/       用 Chrome 截图、自查、导出
src/web/           墙：base 状态和小件，wall 墙面，edit 改东西，side 旁边的面板
references/        给智能体读的画法和文件写法
examples/          两面示例墙，里面的公司、日期、数字和事都是编的
test/              node --test test/*.test.mjs
```

## 只在本机

服务只听 `127.0.0.1`，别的网站写不进来。画板跑在隔开的框里，出不了本机，Google 字体除外。

图标来自 [Lucide](https://lucide.dev)（ISC，见 `LICENSE-lucide.txt`）。
