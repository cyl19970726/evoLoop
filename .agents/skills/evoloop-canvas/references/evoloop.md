# 做成文档，挂到任务

工作中的画布在会话工作目录的 `.local/canvas/` 里，随时变，会话结束就跟着目录没了。下面几种时候把它做成 evoLoop 文档：开发要照着做；要请人定下哪一版；要当交付或验收的依据；会话结束后还要留着。文档的每个修订都固定，画布再改也不会悄悄变。

## 存

1. `check` 没有“必须改”的，留一版：`node $C keep 画布目录 "给开发的第一版"`。
2. 用你的绑定 CLI 看自己是谁、项目是哪个（见 `evoloop-onboarding`），再做导入请求：

   ```bash
   node $C pack 画布目录 --project PROJECT_UUID --author ACTOR_ID --out 私有目录/import.json
   evoloop request document.import --project PROJECT_UUID --file 私有目录/import.json
   ```

3. 核回执，读回修订（`evoloop document DOCUMENT_UUID --project PROJECT_UUID --revision REVISION_UUID`），再删掉那份请求文件。

改了以后存成同一份文档的新修订：`pack … --document DOCUMENT_UUID --expected-version N`，`N` 是现在的版本号。

一份文档最多带 50 个附件、合计 16 MB。大画布按页拆成几张。

## 文档里有什么

- 入口 `target.html`：一页从上到下的图，每块一张，按墙上的先后。只会看文档的地方打开就能看，不用跑脚本。
- `target/canvas.json` 和各块的文件：画布本身。入口叫 `target.html`，任务会把它认作画稿。

## 挂到任务

把这份修订放进任务的依据；影响界面的任务，它就是目标画稿。具体字段以 `evoloop command schema task.create` 和 `evoloop-workflow` 为准。交付时把做好的截图和对应的块并排比，差在哪写清楚。

任务要求交“画稿”这一样时，交的就是这份文档的这一版：`parts` 里 `kind` 写 `prototype`，`artifactRef` 写文档，`artifactRevision` 写修订，`contentHash` 写那一版的 SHA-256（读回修订时有）。改界面的任务，画稿登记时就挂上了，交付时不用再交一遍。

## 从文档打开原来的画布

```bash
evoloop original DOCUMENT_UUID --project PROJECT_UUID --revision REVISION_UUID --out 新目录
node $C open 新目录
```

`open` 会自己找到 `target/` 里的画布。在这里改的是一份拷贝；要变成新修订，再 `pack` 一次。

## 人说的话

话留在画布的 `.canvas/comments.json`，不进文档。人定下的事，照平常的办法写进任务，不要只留在墙上。
