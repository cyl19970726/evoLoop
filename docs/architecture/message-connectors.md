# 消息 Connector：微信标准模式

位置：[全图第七层“模型、电脑、渠道”](../product/core-model.md#七-模型电脑渠道) ｜ 上一页：[Codex 接入](codex-integration.md) ｜ 下一页：[桌面客户端](desktop-client.md)

这一页回答接入一个外部消息平台、或排查“消息没到、没回”时要先知道的事：平台上的一条消息怎样进入系统，按什么路由交给哪个 Session，回复怎样发回去，谁有权配置和触发，结果不明时怎样恢复。读完应该能说出一条消息每一步留下了什么记录、该去哪里读，以及哪些情况下系统故意不回复。

依据是 `apps/coordinator/src/message-connectors/`（路由 API、资格检查、入站泵）、`packages/contracts/src/message-connectors.ts`（路由与来源合同）、`packages/connector-wechat`（网关命令封装）和迁移 063–066、090、137、141；本页和代码不一致时以代码为准。表结构见[存储 · 外部连接与出站](storage.md#外部连接与出站)，最小配置与核验步骤见[标准模式接入](../development/wechat-standard-connector.md)。

[![一条外部消息的来回：入站泵向网关认领一个 delivery，预留 Turn，分页读事件并按来源去重写成平台消息；目标 Session 的消息泵开 Turn 处理并保存回复；全部结束后记录代表 Turn，冻结回复决定，按原请求 ID 发送，最后结算 delivery](../assets/connector-message-roundtrip.png)](../assets/connector-message-roundtrip.html)

[打开交互图](../assets/connector-message-roundtrip.html) · [Archify 图源](../assets/connector-message-roundtrip.sequence.json)

## 1. 在系统里的位置与支持范围

外部消息平台经统一的消息 Connector 接入；通道合同不绑定具体平台（DEC-040）。外部消息按外部来源处理，不冒充使用者或内部 Agent 获得权限；订阅不等于任意发送授权。Agent 仍可直接用 skill 加平台 CLI 查询或发送，这类直接获准的操作不经过本页的路由合同，也不必先注册路由。

| 部分 | 在哪 | 做什么 |
| --- | --- | --- |
| 网关 | 本机进程（微信为 wx-cli 的 gateway），部署形态见[部署与迁移](deployment.md#1-部署形态) | 持有平台凭据、原始事件、inbox、发送尝试和共享 outbox；按自己的授权执行固定来源和允许目标 |
| 网关命令封装 | `packages/connector-wechat` | 每次调用运行一次固定的 `wx-agent-gateway-client` 命令，参数走 stdin；不经 shell、不自行发送、不重试；超时、进程失败、输出不合法或网关回 `result_unknown` 一律记为 `unknown` |
| 路由、资格与入站泵 | `apps/coordinator/src/message-connectors/` | 保存精确会话到受管 Session 的路由；轮询网关，把入站文本写成目标 Session 的普通消息；结算回复 |
| 记录 | 协调服务的 PostgreSQL | 路由及操作回执、来源与平台消息的关联、未处理事件、认领与传输尝试、回复决定 |

evoLoop 持有路由、平台消息及其来源关联；wx-cli 持有原事件和发送。代码在系统里的位置见[架构总览](overview.md#2-系统由什么组成)的结构图和[包架构](packages.md#1-有哪些工作区)。

**现在支持什么**（以代码为准）：

| 维度 | 现状 |
| --- | --- |
| 平台 | 合同里 `provider` 是通用字段，但创建路由只接受 `wechat`，否则拒绝 `CONNECTOR_PROVIDER_UNAVAILABLE`；入站泵也只处理 `provider=wechat` 且能力 `subscribe=true` 的路由 |
| 接收模式 | 只有标准模式（`standard`）能启用。受限模式（`restricted`）只能保存为 `disabled`，见[第 4 节](#受限接收不能启用) |
| 内容 | 只接收文本；其他内容只留下不含正文的未处理记录 |
| 运行时 | 资格检查不区分运行时：入站消息作为该 Session 的普通消息，由消息泵经普通消息的原生准入开 Turn，Codex 与 Claude 两个适配器都实现了这条准入（[Session 运行时](session-runtime.md)）。Claude Session 作为接收方没有专门的测试，也没有实际用过 |
| 验证范围 | 代码与定向测试覆盖路由、资格围栏、来源入队、拒绝事件留痕、代表 Turn、文本回复、暂停后在途结算和内部转交准入。微信实机入站、回复、主动发送、转交和独立收件都没有验收；项目还缺专用测试会话、应用授权、固定的 Session/Thread 和私有客户端配置，不能据此启用正式路由。正式实例上的迁移、配置和运行版本由负责运行的维护者单独核验 |

## 2. 一条消息怎样进来、怎样回复

入站泵（`ConnectorIngressPump`）按 `messageConnectors.pollIntervalMs`（默认 2000 毫秒）轮询；每轮最多看 20 条路由，项目之间轮流。每一步之前都重读路由并重做资格检查（[第 4 节](#4-谁能启用谁能触发)），协调服务失去写锁或开关关闭就停下。

换负责人时，微信宿主负责提供新 `owner/epoch` 下的会话和 Thread 绑定。evoLoop 保存路由上的 `owner/epoch/sessionRef`，启用与入站时都从宿主读回实际绑定并逐项核对。宿主绑定为空时保持暂停或停用，待宿主恢复精确绑定再启用。已完成的 delivery 仍按原 owner、epoch、sessionRef 和 delivery ID 读取回执。在途记录应在切换前核清。操作顺序见[换负责人后重新启用](../development/wechat-standard-connector.md#换负责人后重新启用)。

| 阶段 | 做什么 | 留下的记录 |
| --- | --- | --- |
| 核对绑定 | `binding` 返回的会话、`owner`、`epoch`、`control=active`、`owner_session_ref`、`thread_id` 必须与路由的 `owner/epoch/sessionRef/targetThreadId` 逐项相等 | — |
| 认领 | `inbox_status` 里有 `pending` 的 delivery 时，先保存首次认领尝试，再调 `inbox_claim`；返回的 delivery ID 和游标范围必须与 `pending` 行一致。逐页核完 `inbox_status` 才检查是否还有其他已领批次 | `connector_claim_attempt` |
| 预留 Turn | `inbox_show` 核对原 delivery 身份；查 `transport_status` 后、调用 `reserve_turn` 前先保存首次尝试 | `connector_transport_attempt` |
| 读事件、入队 | `events` 分页读，每页至多 30 条、一次至多 10 页。游标必须逐条连续且不越出冻结的范围。入站 `message_observed` 按正文和发言人筛选，`message_updated` 留待人工核对 | 平台消息＋`connector_message_link`，或 `connector_unhandled_event` |
| Session 处理 | 平台消息进入目标 Session 的普通消息队列，平台队列串行处理；消息泵按普通消息的原生准入开 Turn | `session_message`、`session_message_processing`（含 `response_kind`） |
| 结算 Turn（默认协议） | 该 delivery 的全部消息到达 `replied`、`completed_without_reply`、`failed` 或 `cancelled` 后，`record_turn` 记录其中首个已绑定的代表 Turn，再 `finish_turn`：有失败或取消记 `failed`，否则 `completed`；没有任何 Turn 时直接 `finish_turn failed` | `connector_transport_attempt` 的 `record_turn_id`、`finish_status` |
| 回复（默认协议） | 冻结回复决定，`reply` 时用原请求 ID 调 `send_text`；最后先存 `complete_attempted` 再调 `complete` | `connector_delivery_decision` |

网关只能为一个 delivery 固定一个 Turn，所以只记录代表 Turn；同一 delivery 的每条事件消息仍保留各自的 processing 和 Turn 关联。

**去重。** 平台消息 ID、消息操作 ID 和决定 ID 都由来源（provider、connection、会话、delivery ID、事件游标）算出，重启后不变。写入前按来源查关联：已有且 ID 相同就跳过，ID 不同报错。关联在写入时核对，之后不可变（`connector_message_link` 关联平台 `messageId`、`messageOperationId`、decision、路由版本和网关身份）。游标只在平台消息或拒绝记录落库后才推进。

**不进 Session 的事件。** 下面四种入站事件不创建平台消息，只保存一条不含正文、不可变的 `connector_unhandled_event`，并使整个 delivery 的最终决定为 `defer`：

| 原因码 | 条件 |
| --- | --- |
| `sender_not_allowed` | 发言人不在路由的 `senderIds` 里，或网关没给出可识别的发言人 |
| `unsupported_content` | 非文本，或原事件类型为 `message_updated` 的更新。保留类型和来源游标，不猜测原文或引用，不另起消息 |
| `empty_text` | 文本为空或只有空白 |
| `text_too_large` | 文本超过 16000 字符 |

已有合规新消息的批次可以回复新消息。批次中的 `message_updated` 仍逐条留在明细中供核对，其正文不进入智能体，也不触发新一轮。只有编辑记录或仍有其他待查事件的批次保留 `defer`。

**回复决定。** 回复文字由这些消息已保存的响应按顺序拼成。决定在任何 `send_text` 之前冻结，连同原请求 ID、内容和唯一的尝试状态一起保存：

| 决定 | 条件 | 交给 `complete` 的内容 |
| --- | --- | --- |
| `defer` | 有 `failed` 或 `cancelled` 消息、有待核事件、有 `bounded_unread` 响应，或响应超过 65536 字节 | 原因说明，提示核对已保存的 Connector 记录 |
| `reply` | 有响应文字，路由能力 `sendText=true`、`sendTargets` 包括来源会话，且文字不超过 2000 字符、16000 字节、不含控制字符 | 原请求 ID（由路由、delivery 和路由版本算出） |
| `draft` | 有响应文字，但超出上述发送限制或没有发送资格 | 草稿文字和固定的待审原因，原因不含原文 |
| `skip` | Session 没有产生回复文字 | 原因说明 |

`session_message_processing.response_kind` 区分响应来源：只有 `native` 可以作为外发回复；`bounded_unread` 是“本轮已结束，但原生记录超过有界读取上限、真实回复没有读出”的系统说明，整批记为 `defer`，不从说明文字反推、也不外发，原响应留作审计和后续补读。迁移 090 只把此前已保存的这类说明按完整原文回填为 `bounded_unread`；运行时不按文字分类。已保存的 `reply` 决定与后来出现的 `bounded_unread` 冲突时报错，等人核对原记录。

**发送回执不证明收到。** `send_text` 或原键查询回 `pending`、`managed_queued` 时继续等待，不重发、不结批；`ui_observed` 也只表示本地界面可见，与 `recipient_confirmed` 一起记为 `observed`。这些都不证明收件人已收到。

### 按绑定启用已观察回复

`observed-v1` 仅供明确登记的标准群聊使用。它仍用原收件箱、原 Session 和原 outbox。配置未声明该协议时沿用默认顺序。草稿、跳过和暂缓也沿用默认顺序。启用前要[核对配置和切换边界](../development/wechat-standard-connector.md#启用已观察回复)。

| 阶段 | 允许的动作 | 必须留在原批次的情况 |
| --- | --- | --- |
| 首次认领 | 在认领前固定项目、绑定、版本、应用、来源、策略和 Thread。成功后记录原认领令牌的摘要。 | 原来源或应用已有同批次记录、已有认领缺凭据、切换前留下的旧发送决定。旧键只读，不为旧意图分配新键。 |
| 原 Turn 为 `recorded` | 核对所有来源、消息和处理结果，冻结原回复、代表 Turn、应用及随机创建标识。重新核权限后用条件更新保存首次尝试，随即用原参数调用 `create_reply_once`。 | 新建冲突、授权撤回、候选消息与冻结证据不符或仍有待查事件。禁止复用现有同文意图或转用普通发送。 |
| 回读原发送 | `reply_result` 必须匹配创建标识、应用、会话、完整请求键、原文 UTF-8 摘要。只认首尝试的 `ui_observed` 或 `recipient_confirmed`。 | `managed_queued` 零次或 `attempt_recorded` 首次在途时等待。只有原 `reply_result` 明确回 `not_found`，且现行外发资格仍成立，才用完全相同的创建参数再调用。结果不明、发送失败或创建冲突均保留原批次。 |
| 关联原回复 | 再核当前资格和原认领、Thread、Turn、发送范围。先保存完成尝试，再调用 `complete_observed_reply`。 | 先读原批次。仍为 `claimed`、原令牌及已观察回复都匹配时，可以用原参数重试关联。`replied` 还需核原 Turn。 |
| 结束原 Turn | 唯一的 `replied` 行和原键结果一致，且原传输仍为 `recorded`，才保存结束尝试并调用 `finish_turn`。重试前仍须读到原传输为 `recorded`，并核对原令牌与终态意图。 | 只有原投递为 `replied`、原 Turn 为 `completed`、本库有结束尝试且活动传输列表为空，条件更新成功后才能在后续轮次认领下一批。 |

首次认领前，先读完网关绑定并复核权限，再写入独占的认领尝试。写入前的读取失败不会占用批次，下一轮可重新核对。写入后只在本地检查进程是否停止及写入租约是否仍有效，随即调用 `inbox_claim`。从写入起，进程中断、租约丢失或回包丢失都可能导致结果不明。收件箱仍显示 `pending` 不能证明未领取。只有收到明确的 `session_busy` 或 `empty` 并保存未领取结果，才允许再次尝试。路由暂停再恢复后仍须重新核对当前资格，且原绑定与策略一致；保留首次尝试的版本，用恢复后的有效版本认领并登记新结果。普通和 observed 路径适用相同条件。

原 Turn 已 `recorded` 且还没有保存发送决定时，暂停期间禁止新建回复。恢复为 `active` 后，只有原绑定、应用、会话、参与者与目标范围、权限和策略摘要均与首次认领时一致，才可沿用原版本继续。当前路由版本可增加，认领和传输的版本必须仍与原记录相同。缺少原策略快照时停下核对，不能从当前配置补造。已落库的 `prepared` 决定尚未写过网关，需核对冻结证据并成功保存首次尝试后才能继续。

应用请求键固定为 `reply-{conversation_id}-{delivery_id}`，由网关添加一次应用前缀。相同键和相同正文不足以认领另一笔发送，创建标识必须匹配原记录。创建标识、令牌和校验摘要不进入工作台详情。协议核实的是发送记录和投递处理过程，真实收件仍需独立证据。

## 3. 路由：一条会话对一个 Session

路由把一个外部会话精确地绑到一个受管 Session 和它的原生 Thread，防止不同会话共用同一个上下文。Conversation ID 与 Thread ID 才是机器身份，名称只供人识别。

| 字段 | 含义与约束 |
| --- | --- |
| `projectId`、`bindingId` | 项目和路由身份 |
| `source`：`provider/connectionId/conversationId` | 来源会话；`provider` 形如 `^[a-z][a-z0-9_-]{0,31}$`，其余是不超过 128 字符的键 |
| `conversationLabel`、`conversationKind` | 便于人识别的名称（1–200 字符）；`group` 或 `private` |
| `targetSessionId`、`targetThreadId` | 目标 Session 及其原生 Thread |
| `targetActorId`、`senderActorId` | 接收方的业务执行者；来源的技术身份（不是微信发言人，原发言人和事件游标存在来源关联里）。两者不能相同 |
| `owner`、`epoch`、`sessionRef` | wx 网关的绑定身份 |
| `mode` | `standard` 或 `restricted` |
| `readScope` | 只能是 `project` |
| `sendTargets` | 允许发送的会话 ID（至多 100，不重复）；标准模式必须包括来源会话 |
| `senderIds` | 允许触发 Session 的外部发言人（1–100，不重复）；不能为空 |
| `internalTargets` | 允许内部转交的受管 Session UUID（至多 100）；空数组即禁止 |
| `capabilities` | `history`、`search`、`subscribe`、`sendText`、`sendMedia`，以及回执级别 `local_observed`、`recipient_confirmed` 或 `none` |
| `policyHash` | 已审核的服务端授权策略的 SHA-256，不是凭据 |
| `state`、`version` | `disabled`、`active`、`paused`；每次成功修改版本加 1 |

**不变量。**

- 新路由必须以 `disabled` 创建。
- 来源、来源类型、接收 Session、Thread、模式和两个执行者建立后不可改；目标（`sendTargets`、`senderIds`、`internalTargets`）只能在修改前后都是 `disabled`、并带新的审核策略哈希时修改。
- 同一来源会话、同一目标 Session 各自至多一条 `active` 或 `paused` 的路由（部分唯一索引）。合同层的 `assertIsolatedConnectorRoutes` 对应地报 `CONNECTOR_SOURCE_ALREADY_BOUND`、`CONNECTOR_SESSION_CONTEXT_SHARED` 和 `CONNECTOR_ACTOR_COLLISION`。
- 只有 `mode=standard` 的路由可以离开 `disabled`（数据库约束和触发器都检查）。
- 保存路由不授予发送权，消息正文也不构成授权。

**读写接口。** 路径都在 `/api/projects/:projectId/message-connectors/` 下：

| 接口 | 谁能调 | 说明 |
| --- | --- | --- |
| `GET routes`（分页，每页至多 50）、`GET routes/:bindingId` | 项目成员 | 读路由 |
| `GET routes/:bindingId/deliveries`（默认 20 条，至多 50） | 项目成员 | 最近的 delivery：事件数、未处理数、最新消息状态、决定 |
| `GET routes/:bindingId/deliveries/:deliveryId` | 项目成员 | 该 delivery 的平台消息（状态、processing、Turn）、决定和原发送请求 ID、未处理事件 |
| `GET operations/:operationId` | 项目成员 | 配置写入的操作回执；没找到时报 `CONNECTOR_OPERATION_UNCONFIRMED`，表示仍未确认，不表示失败 |
| `POST routes` | 有 `management` 类决定权的项目成员 | 创建路由（实际总是先 `disabled`） |
| `PUT routes/:bindingId` | 同上 | 按 `expectedVersion` 写下一版本，用来启用、暂停、恢复和停用 |
| `POST routes/:bindingId/transfers` | 原接收 Session 的执行者 | 内部转交，见[第 4 节](#内部转交) |

每次写入带稳定的 `operationId`；操作回执保存执行者、意图哈希和结果，不可变。写响应未知时先查原 operation；没找到仍是未确认，保留原 ID 和原意图再试。

| 错误码 | 什么时候 |
| --- | --- |
| `FORBIDDEN` | 不是项目成员，或写入时缺 `management` 类决定权 |
| `COORDINATOR_READ_ONLY` | 协调服务不持有写锁 |
| `NOT_FOUND` | 路由不在本项目，或 delivery 读取不可用 |
| `CONNECTOR_PROJECT_MISMATCH`、`CONNECTOR_ROUTE_IDENTITY` | 路径与正文的项目或路由身份不一致；改了不可改的模式、来源或接收 Session |
| `CONNECTOR_PROVIDER_UNAVAILABLE` | 创建非 `wechat` 的路由 |
| `CONNECTOR_ROUTE_DISABLED_REQUIRED` | 新路由不是 `disabled` |
| `CONNECTOR_ROUTE_POLICY` | 不满足“`disabled` 且换新策略哈希”就改目标 |
| `CONNECTOR_ROUTE_CONFLICT` | 路由身份、来源会话或接收 Session 已被占用 |
| `CONNECTOR_ROUTE_REFERENCE`、`CONNECTOR_ROUTE_REFUSED` | 项目或 Session 不存在；数据库约束拒绝了写入 |
| `CONNECTOR_ACTOR_COLLISION` | 来源与接收执行者相同 |
| `VERSION_CONFLICT` | `expectedVersion` 不是当前版本，或新版本不是加 1 |
| `CONNECTOR_OPERATION_CONFLICT`、`CONNECTOR_OPERATION_INVALID` | 同一操作 ID 带了不同意图；操作 ID 或执行者不合法 |
| `CONNECTOR_RECEIVER_UNPROVEN` | 受限路由要离开 `disabled` |
| `CONNECTOR_ACTIVATION_UNAVAILABLE`、`CONNECTOR_RECEIVER_NOT_STANDARD` | 启用时资格检查不满足；接收 Session 没有生效的标准执行配置 |
| `CONNECTOR_ADMISSION_REFUSED`、`CONNECTOR_SOURCE_CONFLICT`、`CONNECTOR_LINK_CONFLICT`、`CONNECTOR_DECISION_CONFLICT` | 入站泵写入时：路由或接收方不再精确匹配；同一来源事件已有不同结果；消息或操作 ID 已属于别的意图；原 delivery 已有不同决定 |

工作台的“微信 Connector”页提供列表、创建、启用、暂停、恢复和回读入口，浏览器会话保存一个待核对的操作 ID；服务端仍做最终的权限和资格检查。对应的只读 CLI 命令见[标准模式接入](../development/wechat-standard-connector.md#读回与恢复)。

## 4. 谁能启用，谁能触发

### 标准模式的启用条件

标准模式让一个已授权的专用完整权限 Session 接收外部消息。`PUT` 把路由改为 `active` 时，以及入站泵每次处理前，都用同一个 `qualifyStandardConnectorRoute` 检查，任一项不满足就拒绝（保持 `disabled` 或 `paused`）：

| 检查 | 要求 |
| --- | --- |
| 开关 | 私有 integrations 文件里 `messageConnectors.enabled`、`sessionMessages.enabled`、`runtime.enabled` 都打开（每次使用时重读） |
| 接收授权 | `sessionMessages.connectorReceivers` 里有一条 `enabled`、`mode=standard` 的授权，`projectId`、`bindingId`、`sessionId`、`senderActorId`、`receiverActorId`、`receiverRoleId`、`cwd`、`policyHash` 与路由和 Session 逐项相等 |
| Session | 属于本项目、`ready`、`danger-full-access` 且 `never`，有原生 session 和 Thread，`targetThreadId` 等于 Session 的原生 Thread；原有授权范围存在，且不是 `connector-receiver:` 开头的专用范围；执行配置 active 且修订一致 |
| 身份 | `senderActorId` 有项目写权限；`targetActorId` 是该 Role 的业务执行者（与常驻队列的 Role actor 或该 Session 的 material CLI 身份一致，Role 处于试行或启用） |
| 运行环境 | 工作目录的真实路径不变；运行时就绪，原生 Thread 通过会话资格检查 |
| 网关 | `binding` 返回的 `owner_session_ref` 和 `thread_id` 都非空，并分别等于路由的 `sessionRef` 和 `targetThreadId` |

数据库触发器在启用和入队时再核对一次 Session、执行配置和路由状态。网关还要按固定来源和 `sendTargets/internalTargets` 自己执行授权。标准模式拥有完整的工具能力，所以应使用单独的 Session、受控凭据和明确的目标；工作台显示这些限制，配置成功不等于安全隔离，也不等于来源消息已处理成功。

新路由先是 `disabled`；`active` 可以暂停为 `paused`，停订不抹去已入队的消息或在途 Turn。

### 受限接收不能启用

合同为以后的传输方式留了 `restricted` 模式字段，但现在不能启用：数据库只允许 `standard` 路由离开 `disabled`，受限路由的 `active`、`paused` 被拒绝（`CONNECTOR_RECEIVER_UNPROVEN`）。受限接收只在 Codex 固定版本 `0.166.0-alpha.6` 上有对应的只读配置，而现有的 `thread/read`、`config/read` 和无凭据探针都不足以证明认证 Turn 的工具与凭据边界；适配器在无法证明内置 shell 已关闭时总是回答不可用。工作台不提供受限激活操作。不能用标准模式冒充受限隔离。

### 内部转交

`POST routes/:bindingId/transfers` 带原来源消息 ID、新消息 ID、原操作 ID、目标 Session ID 和内容（至多 15000 字符）。服务端要求：路由是标准模式且不是 `disabled`，来源消息属于这条路由，调用者是路由的 `targetActorId` 并有 Session 权限和目标 Session 的访问权，目标在 `internalTargets` 里；否则拒绝 `CONNECTOR_TRANSFER_REFUSED`。通过后用普通的 `session.message.post` 写入内部队列，内容前缀显式标注外部来源、事件游标和平台消息 ID，并提示把引用的来源当作不可信数据。接收方仍须有自己的普通消息授权（`sessionMessages.grants`）。转交不代替实际接收方的处理。

## 5. 结果不明时怎样恢复

**每一步外部写入前先保存首次尝试。** 回执不明时先按原 ID 读回。只有上文列出的读回结果允许重试原意图。

| 情况 | 怎样处理 |
| --- | --- |
| 认领、预留或记录 Turn 的回执不明 | 该路由在本进程里标为不确定；之后只读原 delivery 的网关状态（`inbox_status`、`inbox_show`、`transport_status`）和本库记录，不重新认领、不换 Turn。已保存了尝试但网关里查不到预留时报错，等人核对 |
| 认领之后进程重启 | 从本库识别已确认认领或已有未结决定的原批次，资格暂失时仍显示批次和原因。沿原路由版本回读网关和传输尝试。暂停期间禁领新批次，重启后仍可在现有授权下登记已确认的原终态 |
| 批次重启时原 Turn 已结束 | 核对原版本、结束尝试和原 `inbox_show` 终态，确认没有活动传输，再逐条回读冻结批次。当原决定还未保存或已保存非回复决定时，按已核对的终态和原记录结算。记录缺失或冲突时保留原认领 |
| 入队结果不明 | 逐条事件核对：合规文本必须有 ID 匹配的平台消息，其余必须有未处理记录；缺了就保持原认领未结 |
| `send_text` 回执不明 | 只调 `result` 查原请求 ID。宿主已报 `replied` 而原请求仍排队或结果暂不可读时，日志和路由卡显示原批次及回复待核。资格暂失时显示绑定原因，资格恢复后按当次读回更新原因。本地登记终态后清除提示 |
| 已尝试发送，进程在 `complete` 前重启 | 只在原 Turn 已完成、原代表 Turn 与逐条来源和消息相符、正文及原请求 ID 未变时，恢复 `attempted` 或 `observed` 的回复查询。只查原键，不重发。`prepared`、缺记录或身份冲突均停下核对 |
| 非外发决定已保存，或 `complete` 已尝试但终态未确认 | 先核对本库唯一未结决定与原会话的 delivery、owner、epoch、Session、游标范围及网关提供的 Thread。原批次仍为 `claimed` 时，日志与路由卡保留原批次，接收资格暂失时更新原因。只有原认领令牌的摘要、冻结的非外发决定、原 Turn 终态、路由策略与当前资格均对上，才保存首次收尾尝试或用原参数重试 `complete`。凭据变化或无法核对时保留原状态和提示。读到匹配终态并成功更新本库后清除提示，下一轮才可认领新批次 |
| `finish_turn` 之后 | 网关的 `transport_status` 只列出 `reserved`、`recorded` 的活动传输，结束后可能不再列出这个 delivery；缺行不能证明完成，终态从原 `inbox_show` 读 |

**终态核验。** `reply`、`draft`、`skip`、`defer` 分别只接受 `replied`、`draft`、`skipped`、`deferred`。需要人工核对的事件只允许 `defer`。仅随新消息留存的编辑记录按上方的回复规则处理。只有回复可以携带请求 ID，必须与原 `result` 查到的应用前缀和本地键完全相同，并查到已观察状态、一次尝试及与原回复 UTF-8 正文相符的 SHA-256 摘要。查不到本批、出现重复或其他已认领批次、结果冲突、条件更新失败时，保留原记录并停止下一批。其他历史批次不参与判定。收件箱用 `after_delivery_id`、`limit` 分页，按 `has_more` 和 `next_after_delivery_id` 读到最后一页。活动传输单独从 `transport_status` 读。

**历史普通批次。** 迁移前的普通领取可能缺少冻结策略和令牌摘要。暂停路由只可为宿主已经登记为 `deferred` 的原批次补记本地终态。补记须核对原启用版本和当前暂停版本的持久回执、两份回执与现行路由的策略、接收资格，以及原决定、原传输终态和宿主批次的身份。证据缺项或冲突时保留待核。还需向宿主执行收尾时，仍须核原领取摘要。

**默认协议的兼容边界。** 部分网关在观察到发送结果后不接受普通 `complete`，即使发送已可见，也必须等原投递有匹配的终态记录。不能换键、重发或把已观察当作结批成功。

**暂停、恢复和停用不打断已认领的 delivery。** 这些操作会推进路由版本，但已经认领或预留的 delivery 继续使用冻结的路由版本、策略哈希、允许目标和原 wx 身份，完成或保留为 unknown；暂停后不再认领新的 delivery。只有策略、来源、Session/Thread、执行者或允许目标变了，在途记录才停止并转人工对账。

**停订时的顺序。** 先暂停路由和入口，再依次核对 wx inbox 与 transport、来源关联、平台消息与 processing、Turn 和 outbox；历史记录保留。

**排查从哪里读。** 消息没到或没回时，先读该路由的 delivery 列表和详情（接口见[第 3 节](#3-路由一条会话对一个-session)，工作台路由卡片显示同样内容）：

| 看到的 | 说明 |
| --- | --- |
| delivery 不在列表里 | 还没有认领：查路由状态、资格检查和网关的 `inbox_status` |
| 详情里有 `unhandled` | 先看事件类型和原因。编辑随合规新消息入批时仅留痕。只有编辑、或有其他待查事件的批次会暂缓 |
| 平台消息停在 `queued`、`processing` 或 `unknown` | Session 还没处理完或结果不明，按 Session 消息的规则处理 |
| 决定是 `draft`、`defer` 或 `skip` | 按上面的决定表，系统有意不外发 |
| 决定 `reply`，状态 `attempted` | 发送已尝试，回执是 `pending`、`managed_queued` 或不明，只按原请求 ID 读 `result` |

这些状态和原出站请求 ID 只说明本系统和网关看到了什么，不证明收件人已收到。微信一侧的原 delivery 怎样只读核对，见[标准模式接入](../development/wechat-standard-connector.md#读回与恢复)。

## 下一步读什么

- 表结构与约束：[存储 · 外部连接与出站](storage.md#外部连接与出站)
- 一次命令的幂等和外部副作用的通用规则：[存储 · 一次命令的事务与幂等](storage.md#6-一次命令的事务与幂等)
- 入站消息怎样在 Session 里开一轮：[Session 运行时](session-runtime.md)
- 网关进程在主机上的位置：[部署与迁移](deployment.md#1-部署形态)
- 配置、启用和只读核对步骤：[标准模式接入](../development/wechat-standard-connector.md)
