# 微信 Connector 标准模式接入与核验

位置：开发 evoLoop 用的手册，不在[全图](../product/core-model.md)的某一层 ｜ 上一页：[开发与测试用哪个数据库](database-isolation.md)

本页用于 Task b698cd37 的候选接线。标准模式沿指定受管 Session 原有工具与完整执行权限；没有受限沙箱。wx-cli 原事件、inbox、outbox 和桌面发送仍由微信宿主掌管。先确定获准的专用测试群或私聊及原 Session，再创建 disabled 路由；没有这些实际绑定时保持 disabled。

## 固定的最小材料

维护者需在同一项目核定：`PROJECT_ID`、`BINDING_ID`、`CONVERSATION_LABEL`、`CONVERSATION_KIND=group|private`、`RECEIVER_SESSION_ID`、`THREAD_ID`、`RECEIVER_ROLE_ID`、`RECEIVER_ACTOR`、`SESSION_REQUESTER_ACTOR`、`SENDER_ACTOR`、原 Session 的 `CWD`、`AUTHORIZATION_SCOPE`、`CONVERSATION_ID`、允许触发 Session 的 `SENDER_IDS`、wx `CONNECTION_ID/OWNER/EPOCH/SESSION_REF`、应用 ID，以及审核后的 `POLICY_HASH`。接收 Session 必须 ready、带与路由 `targetThreadId` 相同的原生 Thread、active execution profile，并保持原有 `danger-full-access`、`never` 和 scope。`SESSION_REQUESTER_ACTOR` 是原 Session 的预留者；`RECEIVER_ACTOR` 是该 Role 的业务执行者，须与现有 Role actor 或 Session material CLI 身份绑定一致，并可写至少一类任务、文档或 Session 对象。二者可不同。项目、Role、Session、Thread、cwd、原 scope 和 runtime grant 必须精确匹配。`readScope` 首版只允许当前项目。`SENDER_ACTOR` 是技术来源身份，不是微信发言人；原发言人和事件 cursor 保存在来源关联中。`SENDER_IDS` 是可触发该 Session 的外部发送者集合，不能为空。

微信宿主需为该 conversation 建立精确的应用 gateway 客户端：`inbox` 权限和非空 `session_ref/thread_id` pin；`binding` 返回的两个值必须分别精确匹配路由，未 pin 或错 Thread 都拒绝。同会话回复还需 `send` 和 `result` 权限。私有客户端配置路径由运行维护者保管，不放进 Git。gateway 的允许 conversation 和 send 权限与 evoLoop 路由的 `sendTargets` 同时生效。当前项目没有已验证的专用 conversation、应用凭据或 Session 绑定；wx-cli 其他项目的群及授权不能直接沿用。

在私有 `EVOLOOP_INTEGRATIONS_FILE` 的既有对象中加入对应条目，保留其他配置。字段示意（尖括号需替换为核定值）：

```json
{
  "runtime": {
    "enabled": true,
    "grants": [{"projectId":"<PROJECT_ID>","actorId":"<SESSION_REQUESTER_ACTOR>","roleId":"<RECEIVER_ROLE_ID>","authorizationScope":"<AUTHORIZATION_SCOPE>","cwd":"<CWD>","sandbox":"danger-full-access","approvalPolicy":"never","networkAccess":true}]
  },
  "sessionMessages": {
    "enabled": true,
    "grants": [],
    "connectorReceivers": [{"projectId":"<PROJECT_ID>","bindingId":"<BINDING_ID>","sessionId":"<RECEIVER_SESSION_ID>","mode":"standard","senderActorId":"<SENDER_ACTOR>","receiverActorId":"<RECEIVER_ACTOR>","receiverRoleId":"<RECEIVER_ROLE_ID>","cwd":"<CWD>","policyHash":"<POLICY_HASH>","maxTurns":100,"enabled":true}]
  },
  "messageConnectors": {"enabled": true,"pollIntervalMs":2000,
    "gateway":{"executable":"/ABS/wx-agent-gateway-client","configPath":"/ABS/private/client.json"}}
}
```

这是所需字段片段，实际文件还要保留已有的 coordinator、runtime、`residentQueue.roleActors` 或当前 Session 的 `runtime.materialCli` 身份绑定及项目配置。`connectorReceivers` 的 `receiverActorId` 和路由 `targetActorId` 应为 `RECEIVER_ACTOR`，不能填写预留者。原 runtime grant 应授权 `SESSION_REQUESTER_ACTOR` 的现有 scope，不应为 Connector 改动已准备 Session 的 scope 或 Thread。内部转交目标另需普通 `sessionMessages.grants`，明确 `senderActorId=RECEIVER_ACTOR`、目标 Session/Role/actor/cwd 与额度；路由 `internalTargets` 只提供第二层目标限制。先用项目现有准备流程合法 prepare/activate 接收 Session 和 profile，再通过 Workbench“微信 Connector”创建 disabled 标准路由，核对来源、目标、actor、owner/epoch/sessionRef、哈希及版本，最后使用原操作 ID 更新为 active。停订将路由更新为 paused；原消息、原 wx delivery 和在途 Turn 仍须按 ID 核对。

## 换负责人后重新启用

先暂停旧路由，沿原 delivery 核清已完成回执、在途 Turn 和待核对发送。由微信宿主完成负责人切换，并读回新 `owner/epoch`、为新负责人绑定的 `owner_session_ref` 和目标 `thread_id`。读回值需属于同一来源会话，分别与路由的新 `sessionRef` 和已批准的目标 Thread 相等。若宿主读回的绑定为空，保持路由暂停或停用，由宿主负责人处理。

在工作台按已验证的宿主值更新路由的 `owner/epoch/sessionRef`，保留原来源和目标 Session，再启用标准模式。若需改目标 Session，按新路由的审核流程准备。启用后核对一条新入站消息确实进入目标 Session，并按原 ID 读回切换前的回执。

## 启用已观察回复

这是可选的逐群协议。应用到迁移 141，在测试环境核 [wx-cli #16 固定合同](https://github.com/cyl19970726/wx-cli/blob/90c308488f057a7af95d34c47df503de29761546/docs/APPLICATION_CLIENT.md)。先升级 Rust CLI，再升级网关和客户端。核对 `binding` 的 `thread_id`、`application_id`、`observed_reply` 与 `reply_policy`，以及 `inbox_status` 的分页字段。启用的应用须有明确的会话、Session 和 Thread 限定、`authorized` 回复策略及对应权限。停止或隔离旧发送入口，核清同一来源的未结认领、出站队列、转运和既有发送。无法确认切换边界时保持原路由暂停，不能靠安装新版本获得发送授权。

在私有配置的 `messageConnectors` 下添加 `observedReplies`。以下为合成占位配置，初始关闭。逐项填入同一条已审路由的值，授权生效后将对应项设为 `enabled: true` 并重启服务。

```json
{
  "observedReplies": [{
    "protocol": "observed-v1", "enabled": false,
    "projectId": "00000000-0000-4000-8000-000000000001",
    "bindingId": "00000000-0000-4000-8000-000000000002",
    "connectionId": "synthetic", "conversationId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "applicationId": "synthetic_app"
  }]
}
```

同一会话或绑定不能重复登记。应用、网关配置路径和路由身份须与启动配置一致。缺少 `observed_reply: true` 或应用、策略、Thread 不匹配时不得认领。未登记路由沿用默认协议。回退时先将该项 `enabled` 改为 `false`，保留应用和绑定，停止新的认领和发送。仍有授权时只核原记录、关联和结束已在途的发送。原批次未清前不要删除登记或切回旧执行者。暂停、关闭总开关或撤销授权后，未结事项可能需恢复原授权才可核清。

排查停滞时先看原投递的认领尝试。还未写入尝试时，恢复网关读取即可等下一轮核对。已有尝试却仍显示 `pending` 时，只有协调器已读到并保存 `session_busy` 或 `empty` 的明确未领取回执，泵才会在同一绑定和版本再试。结果不明时保留原尝试并人工核对。若暂停时原 Turn 已 `recorded` 但尚未保存发送决定，可在确认原权限、身份、策略和目标范围未变后恢复原路由。保持启用原登记，按原版本继续。`prepared` 只有写入发送意图。泵恢复时必须重新核对原证据并持有首次尝试，才会调用网关。

按[协议阶段](../architecture/message-connectors.md#按绑定启用已观察回复)检查原投递。出站可见不代表客户已收到，合成链路通过也不代表已开放实际收发。

## 换机器或重装网关

**换机器或重装网关时，必须把网关的旧库一起带过去。** 投递编号（delivery ID）由网关本机的库自增，evoLoop 按绑定和编号记住每一批。新库从 1 重新编号，某个群拿到一个本群用过的编号时就停住。

停住时的表现：

- 协调器不认领这一批，也不认领它后面的批次，这个群之后的消息都不处理。不会重复回复。其他群在拿到自己用过的编号之前照常。
- 看得见的地方：路由卡片显示「投递卡住」、编号和「未确认原投递是否已领取」；协调器日志写 `Connector ingress blocked: … delivery=编号 reason=claim_unconfirmed`。
- 认出是这个原因：`work connector-delivery BINDING_ID 编号` 返回以前的消息和决定，网关的 inbox 里同一编号却是 `pending`。

旧库还在：停下新网关，换回旧库，让编号接着旧的往下走，然后重启协调器。停住状态留在协调器进程里，不重启不会解除。

旧库没了：先让网关报出的 `owner/epoch` 和路由对得上（对不上时卡片先报绑定原因；路由的 `epoch` 只能改大，不能改小）。evoLoop 没有命令能让原路由忘掉旧记录。重启协调器、给原路由换 `owner/epoch`、用同一个连接 ID 新建路由，都仍然停住。不要手改数据库。只有下面两条路，都有代价：

1. 在网关一侧把撞号的批次结掉，直到新编号超过本群用过的最大编号，再重启协调器，原路由继续工作。结掉的批次智能体不会处理。evoLoop 不提供结批命令，网关能否这样做以 wx-cli 为准，本仓库没有验证。
2. 把原路由改为 `disabled`（`paused` 仍占着接收 Session），用**新的连接 ID** 新建路由，并按上文换掉 `connectorReceivers` 里的绑定 ID、重启协调器。开了已观察回复的群还要在网关和 `observedReplies` 里同时换一个**新的应用 ID**，否则仍然认领不到。代价是新路由不再按旧记录去重：网关如果把处理过的旧消息再给一次，智能体会再处理、可能再回复一次。确认新网关只会给出新消息之后才能这样做。

## 读回与恢复

- `GET /api/projects/PROJECT_ID/message-connectors/routes/BINDING_ID` 核路由和版本；`GET .../operations/OPERATION_ID` 核未知配置写入。
- `GET .../routes/BINDING_ID/deliveries` 与 `GET .../deliveries/DELIVERY_ID` 核来源事件、平台消息、processing、Turn、决定和原发送 request ID；Workbench 路由卡片可读最近 delivery。
- 对应只读 CLI 为 `work connectors`、`work connector BINDING_ID`、`work connector-deliveries BINDING_ID`、`work connector-delivery BINDING_ID DELIVERY_ID` 和 `work connector-operation OPERATION_ID`；均需要 `--project PROJECT_ID`。
- 入站 `message_updated` 保留在投递明细，不进入智能体。批次里同时有合规新消息时可回复新消息。只有编辑或还混有其他待查事件时暂缓。
- 路由卡片显示「投递卡住」、已知批次号和原因。协调器日志同时写项目、绑定和批次。状态由当前轮询产生，重启后以重新读回为准。旧网关缺少已观察回复能力时，保持该群的原记录并核升级状态。
- 微信侧用 `wx-agent inbox --config /ABS/private/conversations.json status --id CONVERSATION_ID`、`show --delivery-id DELIVERY_ID --owner OWNER` 与 `events --delivery-id DELIVERY_ID --owner OWNER --after CURSOR --limit 50` 核原 delivery。`reconcile` 会收集待处理事件，是运营动作，不能当只读探针。
- `send_text` 未知时仅用原本地 request key 调用 gateway `result`；不要生成新 key 或改正文重发。`ui_observed` 只证明本地界面/来源可见，不证明收件人已收到。`complete` 未知时查原 inbox status；缺少 terminal row 仍保持未知。
- `pending`、`managed_queued` 均须等待。核对原决定与网关终态时，按[结果不明时的恢复规则](../architecture/message-connectors.md#5-结果不明时怎样恢复)逐项检查。旧决定与待核事件冲突、缺少原发送结果或网关拒绝结批时，保留原批次，不重发、不继续认领。

原接收 Session 如需将某一来源转给已审核内部目标，以本人授权调用 `POST /api/projects/PROJECT_ID/message-connectors/routes/BINDING_ID/transfers`，正文含 `operationId`、`sourceMessageId`、`newMessageId`、`targetSessionId`、`content`。调用者须为路由的接收 actor，目标必须在 `internalTargets`；写入后还需目标 Session 的普通消息 grant 和实际处理读回。原操作未知时查普通 `/api/projects/PROJECT_ID/operations/OPERATION_ID`，保留原消息 ID 和正文。

直接获准的 Session 使用 Skill 与 wx-cli 查询历史或主动发文本无需订阅路由。受管本地 conversation 可用 `wx-agent conversations --config /ABS/private/conversations.json read --id CONVERSATION_ID --after CURSOR --limit 50`；广域历史/搜索属于另行授权的 `wx-cli query TALKER --after-sort-seq SEQ --limit 50 --format json` 与 `wx-cli search KEYWORD --limit 20 --offset 0 --format json`，不是应用 gateway 的方法。主动发送使用固定本地 request key、相同正文和 `--no-wait`：

```sh
wx-agent conversations --config /ABS/private/conversations.json send --id CONVERSATION_ID --owner OWNER --expected-epoch EPOCH --request-id STABLE_KEY --text-stdin --no-wait < /ABS/private/message.txt
wx-cli outbox --state-dir /ABS/private/channel show --request-id STABLE_KEY
```

应用 gateway 可改用 `send_text` 与 `result`，参数均为原本地 key；它不提供图片发送方法。当前自动路由只接入普通文本。图片、附件和媒体查询遵循 wx-cli 单独的本地能力及授权，不能据图文事件声称 Connector 已处理图片。正式测试须用获准的专用群/私聊，逐项记录入站原事件、平台 Session/Thread/Turn、同会话回复、内部目标独立收件、主动发送及收件证据；候选检查不能替代这些事实。
