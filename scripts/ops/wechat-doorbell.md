# JUN 群门铃

将同目录的 `wechat-doorbell.example.json` 复制到运营机的私有目录。填入群 ID、运营项目 ID、群助手会话 ID、门铃身份专用 CLI、微信 skill 脚本和门铃专属状态目录的绝对路径。`owner` 填该群负责人的项目身份。`groupKey` 用来标识群，首次启用后保持稳定。轮询默认 30 秒，未回时限必填。样例的 600 秒仅供演练，正式值由使用者和群负责人确定。

## 核对每一次新发言

```sh
node scripts/ops/wechat-doorbell.mjs --config /absolute/private/doorbell.json --dry-run
```

用能运行微信 skill 的 Python 3 和项目支持的 Node 版本启动。首次成功读取可用绑定时，以当前游标为起点。保留这次启动时间，用一小时内每条客户发言与标准输出中的“会叫醒”、游标和本机观察时间逐项对照。`unknown` 另占一行，记录游标、事件类型（如有）和观察时间，表示正式运行会按同样规则叫醒或合并。时间为 Unix 毫秒。可加 `--once` 做一次轮询。演练有独立的检查点，两种模式共享同一把进程锁。

## 启用排队与未回提醒

运营负责人先在群名册登记本群，将 `reporterActorId` 填为门铃身份，把登记项的 UUID 填入私有配置的 `groupId`。名册里的微信会话、群助手会话及唤醒方式要和门铃一致。运营实例和门铃专用 CLI 须升级到包含群名册的版本。门铃使用已有的普通消息授权唤醒会话，使用 `task` 权限上报健康。开启超时决定请求时，再核该身份的 `decisions` 权限。旧配置缺少 `groupId` 时，门铃只在本机日志提示补配置，保留原检查点和待发送意图。填入群名册登记项的 ID 后，沿用原状态目录重新启动。

在私有配置中将 `mode` 设为 `live`，用下列命令启动。缺省模式为演练。

```sh
node scripts/ops/wechat-doorbell.mjs --config /absolute/private/doorbell.json
```

门铃只在游标前进时翻读新事件，每轮最多十页，每页 50 条。同一阵发言可合为一次排队。上次唤醒仍在队列或处理中时，合并后续唤醒。`unknown` 会叫醒，未回状态照旧。入站编辑也会叫醒，保留已有的计时。出站编辑不算回复。旧事件缺少 `kind` 时按消息方向处理。

需要区分本群内部成员时，在这份群专用配置里设置 `internalSenderIds`。运营负责人先用该群的获准只读入口核对已知发言人的原始 `events[].message.sender`，再把确认的稳定标识逐个填入数组。示例使用合成标识。按原值精确匹配，昵称和备注仅供人阅读。标识只在当前读页用于分类，门铃不把它写进日志、检查点、唤醒或健康上报。

启用数组后，内部来信照常唤醒，外部来信才进入未回计时和客户计数。入站事件缺少有效标识时，日志写 `senderClass: "unknown"`，仍唤醒，保留原有待回。省略数组沿用旧版按入站方向计时的方式。若运营包装脚本不能返回可靠标识，先由负责人核对只读出口并保持既有人工核对，待能确认标识再配置。旧检查点的已有等待继续按原进度处理。

超过未回时限后再叫一次。`unansweredDecisions` 默认为 `true`。从这次叫醒起再过一个时限，门铃把一笔未回写入 `unanswered.jsonl`，并向配置的负责人提决定请求。收到正常出站回复后撤回开放请求。设为 `false` 时，门铃仍可按时限再叫一次，未回由工作台根据健康上报提示负责人。此前已开的决定请求保持原状，关闭开关期间门铃既不创建也不撤回。

排队补叫送达后，从消息回执记录的送达时间重新等一个完整时限才可超时重叫。旧回执没有时间时，从门铃确认送达时计时。重启沿用已保存的计时和原操作。

## 群状态与健康上报

正式运行每轮先查群名册，只有唯一匹配的本群登记项处于试运行或在岗时才继续轮询微信。真人接管（`human`）或暂停（`paused`）时记日志、照常报健康，并保留原检查点。交还后从原检查点接着读。名册读不到或无法唯一确认状态时当轮跳过唤醒，保留原游标和待发送意图，并尝试上报群状态读取问题。微信绑定明确返回 `taken_over` 时也暂停唤醒。运营 M1 的微信接口可能省略 `control`，真人接管由名册确认。

门铃启动后开始上报，每五分钟至少报一次。健康计数从启用上报后读到的新事件累积，以每页成功返回的观察时间计入日期和等待时间。后页读取失败时沿原检查点重读。时区 `healthTimeZone` 默认是北京时间（`Asia/Shanghai`），也可填其他 IANA 时区。新客户消息计入当天收到数和待回复数。下一条正常出站消息将之前未回的客户消息视为已回。编辑和方向为 `unknown` 的事件不进计数。午夜重置当天的收到数、已回数和最慢回复时长，仍待回复的消息及最早未回时间跨日保留。旧版检查点只记录最近一条未回消息，升级会沿用这条已知等待及其观察时间，当天收到数和已回数从新读到的事件开始累计。上报只含计数、时间和问题摘要。

上一条叫醒还在处理时，看到已经登记的后续来信之后有正常出站，门铃会保留该出站游标和观察时间。后续补叫以已回复或已完成结束，且期间没有更新来信时，门铃据此结清对应等待。只看到补叫完成、出站在补叫入队后才读到，或补叫失败或仍待核时，保留相应的等待。

读取微信失败、返回格式无法核对或门铃 CLI 写入失败时，门铃会尝试先上报一条问题再退出。若上报本身失败，检查本机日志。重新启动时沿用原检查点。演练模式只读微信和写本地演练记录，没有名册请求、健康上报或叫醒操作。

`doorbell.json` 保存正式游标、待确认唤醒、未回处理进度和健康计数。排队、重试、决定请求的 ID 均从群标识和游标确定生成，结果不明确时沿原 ID 和回执核对。负责人变更适用于新建的请求。检查点、回执、日志和私有配置由运营机保管。

## launchd 示例

一小时演练核对通过后，由运营负责人把下列示例中的路径改为机器上的绝对路径。日志目录预先建好并限制为运营账号可读。如 Python 3 在自定义目录，将其父目录加入 PATH。

```xml
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>local.wechat-doorbell.jun</string>
  <key>ProgramArguments</key>
  <array>
    <string>/absolute/path/to/node</string>
    <string>/absolute/path/to/scripts/ops/wechat-doorbell.mjs</string>
    <string>--config</string><string>/absolute/private/doorbell.json</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>StandardOutPath</key><string>/absolute/private/log/doorbell.log</string>
  <key>StandardErrorPath</key><string>/absolute/private/log/doorbell.err</string>
</dict>
</plist>
```

脚本自身持续轮询。此例在登录加载时启动，接口字段变化导致进程退出时保留错误供核对。
