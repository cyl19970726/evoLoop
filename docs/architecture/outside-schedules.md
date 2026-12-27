# 服务外面定时的活

位置：[全图第六层“规矩和账”](../product/core-model.md#六-规矩和账) ｜ 相关：[日程与协调器](contracts.md)、[日程页](../frontend/pages/schedules.md)

备份、清磁盘、叫醒席位的铃，这些是电脑自己的定时在跑，服务没登记过它们。这一页说服务怎样知道它们几点该跑、跑没跑成。
服务只读，不去跑它们，也不改它们。没写进清单的不猜。

```mermaid
flowchart LR
  list["清单<br/>哪一样、几点、谁管、怎么读"] --> judge["对着钟算"]
  result["结果文件"] --> judge
  touched["文件几点动过"] --> judge
  bell["铃的状态和日志"] --> judge
  launchd["系统定时<br/>在不在跑、上次退出"] --> judge
  judge --> api["routine-health 的 outside"]
```

## 清单

放在私有配置（`EVOLOOP_INTEGRATIONS_FILE`）的同一个文件夹里，名字固定：`outside-schedules.json`。每次现读，改了不用重启。
不写进私有配置本身：旧版遇到不认识的段名会起不来，另放一个文件，装新版和退回都不用动它。不想要了，删掉这个文件。

```json
{
  "bells": { "wake": { "timeZone": "Asia/Shanghai", "state": "/完整路径/state.json", "log": "/完整路径/bell.log" } },
  "schedules": [
    { "id": "backup", "title": "每天备份", "keeper": "值守", "project": "PROJECT_ID", "everywhere": true,
      "when": { "daily": "05:30", "timeZone": "Asia/Shanghai" }, "lateMinutes": 60,
      "read": { "result": "/完整路径/status.json", "launchd": "com.example.backup" } },
    { "id": "disk", "title": "清磁盘", "keeper": "统筹", "project": "PROJECT_ID",
      "when": { "everyMinutes": 180 }, "lateMinutes": 30, "read": { "touched": "/完整路径/reclaim.log" } },
    { "id": "patrol-09", "title": "9 点巡检", "keeper": "值守", "project": "PROJECT_ID",
      "when": { "daily": "09:00", "timeZone": "Asia/Shanghai" }, "lateMinutes": 60, "read": { "bell": "wake", "key": "patrol:09" } },
    { "id": "door", "title": "一个群的门铃", "keeper": "值守", "project": "PROJECT_ID",
      "when": "always", "lateMinutes": 5, "read": { "launchd": "com.example.doorbell" } }
  ]
}
```

| 格 | 写什么 |
| --- | --- |
| `id` | 自己的编号，不能重 |
| `project` | 算在哪个项目，必须写。整台电脑的活加 `"everywhere": true`，这个实例的每个项目都看得到 |
| `when` | `daily` 每天几点，配它自己的时区；`everyMinutes` 每隔多久；`always` 一直开着 |
| `lateMinutes` | 过了该跑的点，再多久算漏。一直开着的，程序不在满多久算漏 |
| `read` | 怎么读，见下。`daily` 和 `everyMinutes` 要写一种说得出几点跑的；`always` 只写 `launchd` |

- **时区写那个定时自己走的。** 系统定时按电脑的时区走。电脑在有夏令时的地方，换了夏令时，同一件活的北京时间会差一小时，写电脑的时区才对得上。
- 换夏令时那天没有这个时刻，算这段空过去以后的第一分钟；有两次，算第一次。
- 一样写错只停那一样，`wrong` 是几样写错了；整份读不懂，`list` 是 `unreadable`，不说成一件都没有。日志只写第几条、哪条规矩，不写值。

## 四种读法

| 写法 | 读什么 | 说得出什么 |
| --- | --- | --- |
| `result` | 它自己写的结果：`{ "ok": true, "at": "…+08:00", "last_ok": "…+08:00" }`，时刻要带时区 | 成没成、几点、上次好的是几点 |
| `touched` | 一个文件几点动过。选每次跑都会动的那一个 | 只有几点动过 |
| `bell` 加 `key` | 一只铃的日志和今天的状态，格式见下 | 每个时刻叫到没有。日志没留下的日子不说 |
| `launchd` | `launchctl print`。只看得到当前登录的人自己的，整台电脑的（system）和没装上的读不到；不是 Mac 也读不到 | 在不在跑，上次退出是好是坏。被信号杀掉算坏 |

铃的两个文件，时刻都带时区：

- **日志**，一行一条 JSON，从后往前最多读 4 MB。叫到了：`{ "at": "…", "event": "sent", "key": "wake:2026-01-31:patrol:09" }`，汇总写 `digest:日期:名字`。铃静音了没发：同样一行，`event` 是 `muted`。试够了不再试：`{ "at": "…", "event": "wake_given_up", "day": "2026-01-31", "key": "patrol:09" }`，汇总是 `digest_given_up`。别的行跳过。
- **状态**，一份 JSON。`digests` 是哪天哪几个不用再管了，`wakeFails` 是哪天哪个没送到几次，满 3 次算没跑成。`digests` 里有、日志里没说发过的，不算叫到了。

`launchctl print` 会连程序的环境变量一起打出来，里面可能有口令。只取那两格，别的读完就丢，不留、不写日志、不进报错。
路径、日志原文、结果文件里写的错误，都不回给页面，也不写进服务的日志。

## 读到的

`GET /api/projects/:projectId/routine-health` 的 `outside`，类型在 `packages/contracts/src/routine-health.ts`。原来的 `items` 不变。没有 `outside` 的是旧版服务，说不出外面有什么。读一次留 15 秒，几个人同时看只读一遍。一遍最多 3 秒，到点没读到的写不知道，别的照给。

| `state` | 什么时候 |
| --- | --- |
| `ran` 跑成了 | 它自己写了成，或者铃叫到了 |
| `failed` 没跑成 | 它自己写了没成；铃三次没送到；只看得到文件动过的，上次退出是坏的；最后写的是成了、退出却是坏的，后面又没有动静 |
| `missed` 该跑没跑 | 过了点又过了 `lateMinutes`，没有动静。`missedSinceUtc` 是从哪一次起 |
| `running` 正在跑 | 系统说程序在跑。一直开着的只说得出这个，有没有漏接看不见 |
| `seen` 有动静 | 按时动过，成没成看不出来。页面照实写，不写“跑成了” |
| `unknown` 不知道 | 见 `why`：`unreadable` 读不到、读不懂、到点没读完；`nothing_yet` 还没有记录；`muted` 铃静音了，没发；`not_said` 铃不再管它，没说发没发；`list_changed` 清单刚改过，这一轮不算漏；`list_behind` 清单没跟上；`gone` 程序不在，看着的时间不够，说不出不在多久了 |

- **`missedSinceUtc` 最多回到七天前。** `failed` 也可能有它：最后写的是成了、退出却是坏的，后面没有动静。系统定时不说那次退出是几点，所以分不清是跑坏了没来得及写，还是根本没跑，只说得出从几点起没有结果。
- `slots` 只有每天几点的才有：最近七天每次该跑的时刻，说得出几次给几次。写结果的只留最后一次，所以以前的没有。还没到 `lateMinutes` 的写 `waiting`，这时 `state` 照上一次说。
- **清单没跟上。** 铃叫到了清单上没有的时刻，`notListed` 写出是哪个（最近一天里、清单上次改动以后的），只给铃归它的那个项目。同一类（冒号前一样，`patrol:09` 和 `patrol:10`）当天没叫到的写 `unknown`，不写漏了：多半是时刻改了，清单没改。前一天叫过也算，时刻往后挪了几小时的才认得出；挪的头一天，新时刻还没到，会先写漏了。时刻改了、`key` 没改的认不出来，改铃的时候要一起改清单。
- **一直开着的，几点不在的只能从有人看见那一刻算起。** 中间隔了超过 `lateMinutes` 没人看，重新算。所以不常看的时候，它停在 `gone`，说不成漏了。

服务自己停了、电脑关了或睡着了，它说不出话；那段时间要靠外面的人看。
