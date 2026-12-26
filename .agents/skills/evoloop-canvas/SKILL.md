---
name: evoloop-canvas
description: 一面能拖、能放大、能圈着说话的墙，每块画板是一个 HTML 文件。要把一件事讲清楚、画界面原型、并排几个方案、画流程和结构图，或使用者说“画出来”“出个图”“用画布”“图文并茂”时用它。人在墙上改的字、挪的位置、说的话，都会回到你手里。任何智能体都能用，不要登录。
---

# 画布

一张画布是一个文件夹，每块画板是一个 HTML 文件。你写文件，人在网页里看、拖、改字、圈着说话，两边的改动会合到一起。

**先读 [apps/canvas/SKILL.md](../../../apps/canvas/SKILL.md)**：一轮怎么走、怎么画人才看得懂、怎么自查、人说了话怎么接。那是画布自己的说明书，谁都能用。这里只写 evoLoop 多出来的事。

```bash
C=.agents/skills/evoloop-canvas/canvas.mjs    # 画布的命令全在这里，另加一条 pack
D=.local/canvas/名字                          # 画布目录
node $C new $D --title "这张画布讲什么"
node $C open $D                               # 回一个地址，给人看
```

## 放在哪

放在会话工作目录的 `.local/canvas/名字/`：这个仓库的 git 不收 `.local/`。放到工作目录外面，客户端的预览打不开。

`open` 之后把地址给人。客户端的网页预览会在这个会话下列出它。人说看完了，或这件活收尾时再 `stop`；拿不准就开着。开着的时候这个工作区装新版时不会更新。

**工作目录随会话一起没**，要留的先存成文档。

## 存成文档

下面几种时候要存：开发要照着做；要请人定下哪一版；要当交付或验收的依据；会话结束后还要留着。文档的每个修订都固定，画布再改也不会悄悄变。

1. `check` 没有“必须改”的，留一版：`node $C keep $D "给开发的第一版"`。
2. 用你的绑定 CLI 看自己是谁、项目是哪个（见 `evoloop-onboarding`），再做导入请求：

   ```bash
   node $C pack $D --project PROJECT_UUID --author ACTOR_ID --out 私有目录/import.json
   evoloop request document.import --project PROJECT_UUID --file 私有目录/import.json
   ```

3. 核回执，读回修订（`evoloop document DOCUMENT_UUID --project PROJECT_UUID --revision REVISION_UUID`），再删掉那份请求文件。

改了以后存成同一份文档的新修订：加 `--document DOCUMENT_UUID --expected-version N`，`N` 是现在的版本号。

一份文档最多带 50 个附件、合计 16 MB。大画布按页拆成几张。

文档的入口 `target.html` 是一页从上到下的图，只会看文档的地方打开就能看。`target/` 里是画布本身。

## 挂到任务

把这份修订放进任务的依据；影响界面的任务，它就是目标画稿。具体字段以 `evoloop command schema task.create` 和 `evoloop-workflow` 为准。交付时把做好的截图和对应的块并排比，差在哪写清楚。

任务要求交“画稿”这一样时，交的就是这份文档的这一版：`parts` 里 `kind` 写 `prototype`，`artifactRef` 写文档，`artifactRevision` 写修订，`contentHash` 写那一版的 SHA-256（读回修订时有）。改界面的任务，画稿登记时就挂上了，交付时不用再交一遍。

## 从文档打开原来的画布

```bash
evoloop original DOCUMENT_UUID --project PROJECT_UUID --revision REVISION_UUID --out 新目录
node $C open 新目录
```

在这里改的是一份拷贝；要变成新修订，再存一次。

## 人说的话

话留在画布的 `.canvas/comments.json`，不进文档。人定下的事，照平常的办法写进任务，不要只留在墙上。
