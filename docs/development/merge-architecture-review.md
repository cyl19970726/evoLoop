# 高风险 PR 如何通过架构审核

位置：开发 evoLoop 用的手册，不在[全图](../product/core-model.md)的某一层 ｜ 上一页：[开发规范](standards.md) ｜ 下一页：[文档维护](documentation.md)

发布负责人用 `bin/merge-gate` 调用仓库的 `scripts/release/merge-gate.mjs`。在开发实例里，独立验收回答“交付能否使用”，架构审核回答“这个改动能否按当前方案合入”。需要两者的 PR 缺任一项都会被挡住。

## 哪些改动送审

闸门比较 GitHub 返回的目标提交和 PR 提交，通过 Git 读取全部差异路径。重命名前后的路径和被删除的文件都参加判断。规则实现在 `scripts/release/architecture-review.mjs` 的 `riskPaths`。

| 触发项 | 代码覆盖的路径 |
| --- | --- |
| 数据库迁移 | `packages/adapter-postgres/{migrations,schema}/`、`apps/hub/migrations/`、`apps/hub/src/migrations.ts` |
| 发布和合并关卡 | `bin/merge-gate`、`scripts/release/`、`scripts/release-drain.mjs`、`scripts/lib/{release-drain,migration-numbers}.mjs`、`scripts/check-{,open-pr-}migration*.mjs`、`.github/{workflows,actions}/` |
| 核心命令与持久状态 | `packages/{core,adapter-postgres}/src/` 下的 index、workflow、command-policy、required-lines、resubmission-guard，以及 task、session、decision、delivery、ordinary-run-submission、message-groups、native-input、roles、acceptance、orchestration、queues、runtime、team 文件、目录和以这些词加连字符开头的文件 |
| 跨模块合同 | `packages/contracts/src/`、各包的 `src/index.ts`、`package.json`、协调器的 main、server 和 merge-review，以及 routes、ports、*-ports、contracts 接口文件 |
| 连接器 | `packages/connector-*/src/`、协调器的 `message-connectors/` 和 `apps/coordinator/src/hub/connector.ts`、PostgreSQL 的 `src/connector-*` 和 `src/message-connectors.ts` |
| 授权与恢复 | 协调器或 Hub 的 auth、identity、configuration、project-configuration、协调器 hub 下的 identity、credentials、roots，runtime 下的 recovery-authority、runner、recipient-preflight、session-usability，session-messages、session-line、ordinary-run-submission、direct-input、acceptance-relay 和 scheduling/direct-authorization，以及 `scripts/prepare-unlimited-message-grants.mjs` |
| 检查怎么跑 | 根目录的 `package.json`、`.oxlintrc.json`，`scripts/` 下的 `check-*`、`test-*`、`lib/`、`docs/`，`apps/workbench/bundle-budget.json`；整份删掉的测试文件也算 |

文档、Markdown、CSS/SCSS、独立测试目录及 `*.test.*`、`*.spec.*` 测试文件免于路径触发（整份删掉除外）。仅改页面文案或上述范围外的模块内部实现按原验收流程合入。路径代表生产代码边界，受保护文件内部的修改也会触发审核。在其他路径新增跨模块接口、或涉及表中未能识别的行为时，由统筹或需求点名。

## 怎样点名、签交和回读

统筹或需求用自身项目身份向受管会话发送普通消息，携带业务 Task ID 和固定修订。消息里单独写一行 `要求架构审核 owner/repo#123`（仓库名小写，这一行不带别的字），其余行照常写说明，整条一起送达（迁移 186 起；以前要求全文只有这一行）。一条消息只点名一个 PR。写得像点名却不成立时（这一行多了字、仓库名大写、只写 `#123`、夹了全角空格、没带 Task、发给外部会话），整条拒收 `INVALID_REVIEW_NOMINATION` 并写明正确写法；把这几个字写进句子里只算提到。别的身份写这一行，消息照常送达，命令结果的 `notices` 说明没有点名。`session input` 的直接插话不算点名。系统自己拼的消息（队伍的执行确认、验收派单、通知包）会引用别人写的原文，里面的点名行只是引文，不算点名，也不会让消息被拒。闸门从开发实例读取发件时记录的项目身份类别、发件人、消息 ID 和固定 Task 修订。迁移 181 将点名凭据单独保存。发信事务同时写入新消息和凭据，按项目、消息号及原发信操作关联；普通消息保留原有字段。身份轮换后可按原件回读。旧消息若缺少当时的身份记录，需由当前统筹或需求重新点名。点名针对整个 PR，改头、人工指定交付和文档例外均须再次核对。

### 在被审交付上记结论（迁移 184 起，推荐）

架构席直接在被审的那份交付上记一条观察，带 `verdict`。不用另开审核任务，也不用统筹登记。Task 固定了 Flow、审核步写了 `when: nominated` 时，被点名的 Task 每登记一份技术通过的交付，流转就给架构席排一条审这份交付的条目，消息里带 Task ID 和交付 ID。验收条件本身写了要架构结论的 Task，不点名也排（见[接口约定](../architecture/contracts.md)）；合并闸门要不要架构审核仍按它自己的规则。

先用 `command schema observation.record` 核对结构，再写一个 JSON 文件，用架构席自己的身份提交：

```json
{
  "type": "observation.record",
  "projectId": "项目UUID",
  "operationId": "新生成的UUID",
  "taskId": "被审Task的UUID",
  "deliveryId": "被审交付的UUID",
  "observer": "架构席身份",
  "observerKind": "agent",
  "result": "used",
  "verdict": "pass",
  "evidence": "审了哪些文件、对照了哪些边界",
  "reason": "结论的理由"
}
```

```bash
evoloop command run review.json
```

`verdict` 和 `result` 必须配对：`pass` 配 `used`（通过），`changes` 配 `failed`（要改，返工回作者），`reject` 配 `failed`（不通过），`owner` 配 `notUsed`（要使用者定：不返工，统筹收一条立即通知 `review_needs_owner`）。不带 `verdict` 拒绝 `VERDICT_REQUIRED`（派单消息里写着这句）；配错拒绝 `VERDICT_RESULT_MISMATCH`；记的人不是这一步的成员、或是作者本人，拒绝 `VERDICT_NOT_REVIEWER`；`pass` 时交付技术结果不是 passed，拒绝 `TECHNICAL_CHECK_FAILED`。结论落在交付的 `artifact_revision`（提交号）上，PR 取交付的 `artifact_ref`，所以被审交付要写 PR 链接和完整 40 位提交号；作者返工出了新提交，要在新交付上重新记。同一提交后来改判（比如要使用者定之后定了），在同一份交付上再记一条。 读回这条观察时，结论在同名的 `verdict` 里（`reviewVerdict` 是同一个值，保留给旧读法）。

返工和给统筹的通知只由交付上记的结论触发；下面的结论行只决定流转排不排、能不能关，以及闸门放不放。

闸门照下面的规则读这条观察：观察人当时绑定在审核职责 `b14ec6d9-348a-4737-96c1-42047d023bd8` 上，交付的 `artifact_ref` 指向这个 PR。

### 结论行（原做法，照样算数）

架构审核会话在其正常审核 Run 的签交字段 `deliveryIntent.technicalEvidence` 中，为每一项结论单列一行。将以下占位符换成真实值，仓库名和完整 40 位提交号均用小写。

```text
架构审核 owner/repo#123 业务Task完整UUID 完整提交号 通过
```

另外两种结论为“要改”和“要使用者定”。两者都阻止合并，历史“不通过”同样阻止合并。开发实例从已封存的签交中核对提交者、Run 绑定会话的职责 `b14ec6d9-348a-4737-96c1-42047d023bd8` 在签交时的正式绑定、生效修订及实际交付编号。结论“通过”还要求交付的技术结果为 passed。先前的自然语言报告可作为审核依据，再按上面的格式签交，避免从多 PR 报告中猜测哪一项通过。

闸门对每个点名的 Task 和本次采用其验收的业务 Task 核对。结论行和交付上的观察合成一份记录、按时间排，规则相同：在当前头和可沿用的纯主干更新链上取该 Task 最近签署的结论，同一时间出现相反结论时阻止合并（不论两条来自哪一处）。只合主干时，可沿第一父链逐步追溯，每一步都要证明第二个父提交在主干且提交树等于两父的干净合并。作者增加内容后须重新审核。已进入审核的 PR 持续核对至合入。

在开发实例读取 `GET /api/projects/<projectId>/merge-review?repository=owner%2Frepo&pr=123` 可见点名 Task、审核人、提交、结论及固定交付 ID。`check` 和 `pending --all` 显示缺项。手动执行 `merge --execute` 被架构条件挡住时，闸门给该项目配置的统筹接收身份登记“待架构审核”决定请求。定时那一趟只在[打开以后](#定时那一趟)、只替自动走的任务登记，而且先试过、做对了才请人审。同一项目、仓库、PR、完整头、Task 和具名收件人共用一张请求。若操作账已确认原命令因 `INVALID_DECIDER` 被拒，下一轮扫描用新的操作号重新核收件资格，并保留原拒绝。人工与定时入口按相同次序选择操作号，每轮最多提交一次。已受理、在途或结果未明时，沿原操作号对账。项目事实始终通过只读的 `cli` 查询。部署方单独设置顶层 `reviewNoticeCli`，用绝对路径和固定参数指向具备本项目决定请求创建权限的入口，限定接收人为项目统筹。该入口提交提示，也需要用同一身份读取自己的操作记录（`GET /api/projects/<projectId>/operations/<operationId>`）以核对命令摘要和回执。配置缺失或回执无法核实时，缺项和提示状态随拒绝原因显示。

人工与定时入口在发出合并请求前再次读取具名结论、验收交付、CI、PR 头和目标主干。若结论已变或暂时读不到审核原件，候选等待复核；同头已核实的 Task 和统筹身份仅用于待审提示。定时扫描只把自动走的任务的原因写回它的进度文档，并在尚未发出更新或合并请求时继续处理下一项。

## 自动走的任务

这种任务没有人按合并，所以每一条都要成立，差一条就不合。

认法只有一种：完成边界是 `used`；`parts` 里有一样 `pull_request`，带 `fromMethod`，没有 `without`；没有挂 Flow。`fromMethod` 只有服务写得了，登记任务的人写不了。别的任务照本文前面和[合并入口](standards.md)的规则走，只多一条：交付过这个 PR 的任务有一件读不到，就不合，因为看不出它是不是自动走的。

### 要成立的

| 看什么 | 要怎样 |
| --- | --- |
| 是哪件任务 | 交付过这个 PR 的任务，按完整网址认，PR 正文里不用写任务编号。一个 PR 上有几件自动走的任务，每件都要成立。正文里写到的别的任务，交付过这个 PR 的，也要照它自己的规矩过，要人签字的照旧要人签字，架构审也照旧要写它的编号；合并型的，不管交付过没有都一样。只是提到、没交付过这个 PR 的，不拦。交付过的、正文里写到的，有一件读不到就不合 |
| 任务 | 在进行中。取消过、重开过的，旧交付、旧签字都不算 |
| 交付 | 最新一份就是这个 PR，属于当前修订，技术结果是 `passed`，写完整的提交号 |
| 试的人 | 任务约定的那一位，写在关卡配置的 `acceptors` 里，不是交付的人 |
| 试的结果 | 最新结论是 `used`，而且每一条都是“对”。有一条“没看成”就不合 |
| 提交 | 试过的那个，或者之后只把主线并了进来 |
| 检查 | app、unit、integration、docs、browser 都成功，GitHub 允许合并 |
| 架构审核 | 碰到上面那张表的才要。结论旁边另写一行放松检查，见下 |

手动运行 `merge`、带 `--delivery`、带 `--no-task-reason`，规则都一样。

### 放松检查那一行

审的人在签交文字里，紧接着结论那一行，另起一行写，三种写法选一种。一份签交审了几个 PR，每个结论下面各写各的；写在别的结论下面不算。自动走的任务没有挂 Flow，不能用观察上的 `verdict`，结论和这一行都只写在签交里。

```text
放松检查：没有
放松检查：有，少跑了浏览器那一组
放松检查：说不准，换了跑法，看不出少没少
```

没写这一行，就当还没审完，不去问使用者，另给组长一条，写明只差哪一句。写了“没有”以外的，合并前先问使用者。

### 先问使用者的

别的都齐了，只差这一步，才问。每个试过的提交问一次，答案是“可以上线”或“先不改”。

- 改了关卡自己（`bin/merge-gate`、`bin/release`、`scripts/release/`，和给它报审核事实的 `apps/coordinator/src/merge-review.ts`），或者改了手册页（`.agents/skills/method-*`）。这张表写在 `scripts/release/ask-first.mjs`，跟着装好的程序走，PR 改不到正在判它的那一份。没写进表的仓库，一律不自己合。
- 架构审写了放松检查。结论下面别的行提到“放松检查”，也原样拿去问。
- PR 正文没写“碰钱：没有”“退得回去：能”这两行。要写在看得见的正文里，写在注释或代码块里不算。
- PR 正文里别的地方提到“碰钱”“退得回去”“退不回去”，又不是上面那两句，就把那一行原样拿去问，写在标题、表格、注释、代码块里都一样。所以正文别处不要写这几个词。
- 试的人写的话里提到这几个词，又不是那两句，也原样拿去问。一个 PR 上有几件任务，每一位试的人写的都看。

只认项目所有者本人在这条问题上的答复。别人代答、从群里带回来的、写了别的话，都不算，这个提交停在那里。之后只并主线，算同一个提交：不再问，点过的头和“先不改”都还算数。又推了新提交要重新试，也重新问。

点头管的是当时那几条原因的原话。写不下的合成一条，写明还有几条。原因没变、变少，都不再问；多了一条，或者哪一条改了字（包括后面的数），另问一条，写全现在的原因，新添的标出来。还没答的旧问题先撤回；答过的撤不了，留着当记录。

答“先不改”，这个提交就停在这里：改 PR 说明、把原因拿掉，都不再问，也不合，换了提交才重新来。告诉组长一次，由组长定是改还是取消。问了还没答，也一直等，拿掉原因不算数。

合并请求发出前，最后再读一次 PR 说明。和刚才判的不一样，就不合，下一趟从头判。提问被服务拒了（比如身份没登记），改好以后会再问。

数据库改动不在这里问：合并还能撤，装上以后才只能靠备份退。结果里会写明“带数据库改动”和是哪几个文件，装的时候再问。

### 定时那一趟

`sweep --execute` 只管自动走的任务，别的 PR 不写、不发、不更新。默认只说不按：在任务的合并进度里写“这个会合”“这个会问你”或“这个不会合”和原因，命令行也逐条打印。已经答了“先不改”、问不了、读不到答复的，写“不会合”和真原因，不写“会问你”。GitHub 还没算好能不能合的，写“再看一次”。上一次的请求还没对完账的，写“等对账”，不盖掉进度里那句。读不全、读不到任务的 PR，列在命令行的 `unread` 里。不合并，不更新分支，不请人审，也不提问。拿它的话跟人的判断对几天，对得上再打开。

配置加在 `/etc/evoloop/merge-gate.json`，由部署负责人改：

| 字段 | 填什么 |
| --- | --- |
| `acceptors` | 谁试了算数，项目身份的数组。没写只认 `dev-check` |
| `owner` | 项目所有者的身份。没写就问不了，该问的一直不合 |
| `automation.press` | 写 `true` 才真的合并、更新分支、请人审、提问。没写就是只说 |

`reviewNoticeCli` 那个入口，除了给组长发待审请求，还要能给所有者提问题、撤回自己提的、读回来。
