# JUN 群门铃

将同目录的 `wechat-doorbell.example.json` 复制到运营机的私有目录。填入群 ID、运营项目 ID、群助手会话 ID、门铃身份专用 CLI、微信 skill 脚本和门铃专属状态目录的绝对路径。`owner` 填该群负责人的项目身份。`groupKey` 用来标识群，首次启用后保持稳定。轮询默认 30 秒，未回时限必填。样例的 600 秒仅供演练，正式值由使用者和群负责人确定。

## 核对每一次新发言

```sh
node scripts/ops/wechat-doorbell.mjs --config /absolute/private/doorbell.json --dry-run
```

用能运行微信 skill 的 Python 3 和项目支持的 Node 版本启动。首次成功读取可用绑定时，以当前游标为起点。保留这次启动时间，用一小时内每条客户发言与标准输出中的“会叫醒”、游标和本机观察时间逐项对照。`unknown` 另占一行，记录游标、事件类型（如有）和观察时间，表示正式运行会按同样规则叫醒或合并。时间为 Unix 毫秒。可加 `--once` 做一次轮询。演练有独立的检查点，两种模式共享同一把进程锁。

## 启用排队与未回提醒

由运营负责人核好门铃身份到目标会话的普通消息授权，以及该身份对决定请求的权限。运营 CLI 版本 18590227 的 `decision.request.create` 和 `decision.request.withdraw` 对智能体检查 task 和 decisions 权限。权限按运营实例实际登记读回。

在私有配置中将 `mode` 设为 `live`，用下列命令启动。缺省模式为演练。

```sh
node scripts/ops/wechat-doorbell.mjs --config /absolute/private/doorbell.json
```

门铃只在游标前进时翻读新事件，每轮最多十页，每页 50 条。同一阵发言可合为一次排队。上次唤醒仍在队列或处理中时，合并后续唤醒。`unknown` 会叫醒，未回状态照旧。入站编辑也会叫醒，保留已有的计时。出站编辑不算回复。旧事件缺少 `kind` 时按消息方向处理。

超过未回时限后再叫一次，从这次叫醒起再过一个时限，把一笔未回写入 `unanswered.jsonl`，并向配置的负责人提决定请求。收到正常出站回复后撤回开放请求。门铃日志只保留事件类别、游标和时间等元数据。发生读错时从原游标重试。

M1 的微信接口不提供真人接管状态。有效绑定缺少 `control` 时继续轮询，即使真人已接管也可能排队叫醒。接口明确返回 `taken_over` 时暂停，恢复后从检查点接着读。绑定无效、`control` 值不受支持或游标倒退时退出，由运营人员核对接口和原检查点。

`doorbell.json` 保存正式游标、待确认唤醒和未回处理进度。重启使用原状态目录。排队、重试、决定请求的 ID 均从群标识和游标确定生成。结果不明确时保留原 ID 和操作回执，下一轮重试。负责人变更适用于新建的请求。检查点、回执、日志和私有配置由运营机保管。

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
