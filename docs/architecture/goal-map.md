# 目标与任务的汇总读取（合同，尚未实现）

`GET /api/projects/:projectId/goal-map?timeZone=<IANA 时区，可省>` 一次给全：目标、阶段、每个任务归哪、停在哪、等谁、从什么时候起。
类型在 `packages/contracts/src/goal-map.ts`（`@evoloop/contracts/goal-map`）。只读，不加迁移。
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
- `handed_over` 里约了我真用且到了日子，`forYou` 为真，`place` 不变。
- 停在等待上的会话提问（一轮执行中途问人）第一版不算进来。

## `since` 和 `waitingOn`

| `place` | `since` | `waitingOn` |
| --- | --- | --- |
| `used` | 那条好记录的使用时间 | null |
| `handed_over` | 交了的时间；没有交接记录的取关闭时间 | 约定去用的人；已关闭或没约人是 null |
| `cancelled` | null | null |
| 其余 | 任务时间线当前这一段的开始时间；说不出就 null | 列表接口的负责方；能查到成员显示名或职责名就用名字 |

## 谁看得到

任务没有单独的可见范围：有项目读取权就看到全部任务，没有就整个请求被拒。执行身份（worker）和其他读取接口一样按它的授权拦。
两个身份读同一份数据，只有 `forYou`、`waiting_you`/`waiting_other`、阶段的 `reviewForYou` 可能不同。

## 读取量

任务一次查完，不逐个任务查库。任务上限 2000，超过时 `truncated` 为 true。目标：300 个任务 300 毫秒内读完（实测写进实现 PR）。
