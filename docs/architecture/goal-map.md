# 目标与任务的汇总读取

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 上一页：[项目事件流](project-events.md) ｜ 下一页：[席位和聊天](agent-seats.md)

`GET /api/projects/:projectId/goal-map?timeZone=<IANA 时区，可省>` 一次给全：目标、阶段、每个任务归哪、停在哪、等谁、从什么时候起。
不带 `timeZone` 时按[项目的时区](../development/runtime-operations.md#项目的时区)算今天，项目没写就按 UTC。
类型在 `packages/contracts/src/goal-map.ts`（`@evoloop/contracts/goal-map`）。只读。
CLI：`evoloop goal map --project <id> [--time-zone <名>]`，原样打印这份 JSON。

## 停在哪

服务按下面的次序判，第一条成立就停。“阶段判断”指任务列表接口的 `phase`，与任务页是同一套。

| 次序 | 条件 | `place` |
| --- | --- | --- |
| 1 | 任务已取消 | `cancelled` |
| 2 | 完成边界是“真用过”，且任务已关闭，或已交了并有一条好的、没被打回的真用记录（与里程碑“真用过”计数同一条） | `used` |
| 3 | 任务已关闭，或已交了在等真用 | `handed_over` |
| 4 | 返工 | `rework` |
| 5 | 在等人：等验收；等关闭；指给人的交接在等接手、交证据或核对；任务上有没答的决定请求或点名提问 | `waiting_you` 或 `waiting_other` |
| 6 | 等前置任务、等上线、受阻、执行结果未知 | `waiting_other` |
| 7 | 其余：任务在进行中 | `doing` |
| 7 | 其余：任务是待办 | `not_started` |

- `waiting_you` 当且仅当在等人且 `forYou`。决定请求按收件身份判，和“今天”页同一条。
- “在等的就是我”：没答的请求或提问指给我；待验收按工作台和 CLI 共用的 `judgeMyDelivery`，再加 `work acceptance mine` 的两条读者要求（有任务权限；指明要人验收的，读者得是人）；其余看列表接口的负责方是不是我。
- 能不能签，和签收时用同一个函数 `canSignAcceptance`：由智能体验的，真人不能签；要真人本人验的，只有点名的那个人能签；没写由谁验的照旧。
- 交付还轮不到用时不算等我，`waiting_other`，`waitingOn` 写任务负责职责（没有就 null）：声明的验收前置还没标记（不分谁验收），或 `judgeMyDelivery` 对声明的验收人答“等别的事 / 已另行跟进 / 没过技术检查 / 旧版本”。标记一满足就回到 `waiting_you`。
- 旧任务里 `consumer` 写了真人、却由智能体验的，谁也签不了：谁来读都是 `waiting_other`，`waitingOn` 写任务负责职责。任务列表的 `nextAction` 写明先重开、再照抄哪两行；要真人验、没写请他做什么的也一样。新任务登记时就会被拒（`ACCEPTANCE_UNSIGNABLE`）。谁是真人看本机身份文件；文件里没有的真人（Hub 账号），只有他自己来读时认得出，别人来读仍写在等他。身份文件读不出来时谁都不认作真人，页面照常打开。
- `forYouTo` 说等我做什么：`accept` 是验收，`use` 是约了我真用且到了日子。等我回答、给意见、关闭或接交接时 `forYou` 为真，这一格是 null。
- 点名提问要收件人回复或记为采纳、解决才算答了；一直没人记的提问会让任务一直停在等待。
- `handed_over` 里约了我真用且到了日子，`forYou` 为真，`place` 不变。
- 停在等待上的会话提问（一轮执行中途问人）第一版不算进来。

## 前后任务

每个任务带 `dependsOn`：它要先等的任务 id，办完没办完都在里面，没有是空的。后面有哪些，读的人在这一份里反查；`truncated` 时可能不全。旧版服务没有这个字段，读的人不能把“没有字段”当成“没有前后任务”。

## `since` 和 `waitingOn`

| `place` | `since` | `waitingOn` |
| --- | --- | --- |
| `used` | 那条好记录的使用时间 | null |
| `handed_over` | 交了的时间；没有交接记录的取关闭时间 | 约定去用的人；已关闭或没约人是 null |
| `cancelled` | null | null |
| 其余 | 任务时间线当前这一段的开始时间；说不出就 null（受阻就说不出）。只因为提问才在等人时，取提问时间 | 列表接口的负责方（能查到成员显示名或职责名就用名字）；因提问在等时是被问的人；受阻时是没满足的前置任务 |

## 目标看哪个数

每个目标的 `measure` 说三样：看哪个数、要到多少（`target`、`better`、`dueOn`），读到过多少（`readings`）。都是人写的，服务不去算，也不去别的平台取。没登记是 null；旧版服务一律是 null。

两条命令写它，都要任务的决定权，都只加不改：

| 命令 | 写什么 | 不收的 |
| --- | --- | --- |
| `goal.measure.set` | `goalId`、`measureId`、`what`（一句话）、`unit`（可省）、`target`、`better`（`higher` 或 `lower`）、`dueOn`（可省） | 跟现在登记的一字不差 |
| `goal.reading.record` | `goalId`、`readingId`、`measureId`、`value`、`readOn`（哪天读的）、`source`（从哪读的，一句话或一个链接）、`corrects`（可省） | 哪天读的还没到；`measureId` 不是现在这条登记的（改以前的读数时，不是那一条自己的） |

- **要改就再写一条。** 登记以最新一条为准，每次写全，省掉就是没有：没带 `unit` 算换了一个数，没带 `dueOn` 就没有日期。读数写错了，再写一条，`corrects` 填写错那条的编号，`measureId` 填那条读数自己的（`readings[].measureId`）；`readings` 里只剩改后的，写错的留在库里。改后的那条排在原来的位置，不会因为后写就变成“现在”。一条只能改一次，再要改就改后写的那条。
- **换了数，线就重新开始。** 看的还是同一个数（`what` 和 `unit` 都没变），只改了要到多少、哪天前、越大还是越小越好，以前读到的接着用。换成另一个数，以前的不混进来；换回去，原来那条线还在。
- **`readings` 按哪天读的从旧到新**，最后一条就是“现在”。最多最近 100 次，更早的还有时 `more` 为真。
- **久了没读要说。** 最近一次到今天满三天，`unreadDays` 是几天，页面写“N 天没读了”。今天按这份答复的 `timeZone` 算。

登记和记读数都报成这个目标变了（`object.changed`，不带版本）。

```bash
evoloop command run reading.json
```

```json
{ "type": "goal.reading.record", "projectId": "…", "operationId": "…", "goalId": "…", "readingId": "…", "measureId": "…",
  "value": 38, "readOn": "2026-12-26", "source": "运营后台首页" }
```

## 目标落后（桌面端“目标与任务”）

目标卡下面那行字标红，只有一条判法，三样都满足才红：

1. 是一个目标。“没归目标”那一行永远不红。
2. 交出去的至少 5 件。交出去的 = `used` + `handed_over`。
3. 其中真用过的（`used`）不到一半。

红的时候写实数：“交了 12 件，真用过 3 件”。没读全（`truncated`）时不判。已取消的任务不算。

## 谁看得到

任务没有单独的可见范围：有项目读取权就看到全部任务，没有就整个请求被拒。执行身份（worker）和其他读取接口一样按它的授权拦。
两个身份读同一份数据，只有 `forYou`、`forYouTo`、`waiting_you`/`waiting_other`、阶段的 `reviewForYou` 可能不同。

## 读取量

任务一次查完，不逐个任务查库：300 和 2000 个任务都是约 20 条语句，已回看的阶段每个多 1 条。任务上限 2000，超过时 `truncated` 为 true。
本机测试库实测（2026-12-23，中位数）：300 个任务 76 毫秒，2000 个任务 920 毫秒。复测：`GOAL_MAP_TASKS=2000` 跑 `tests/integration/goal-map.test.ts`。
