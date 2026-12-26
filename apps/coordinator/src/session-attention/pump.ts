// Repeated failures, execution loss and sustained stalls share the requirements notification outlet; without a managed requirements Session the Leader stands in.
// Each delivery owns one original message and operation until its receipt is known.
import { teamSessionSql } from "@evoloop/adapter-postgres/own-sessions";
import { claimSessionAttentionPost, clearSessionAttentionSkip, ensureSessionAttentionDelivery,
  markSessionAttentionBlocked, markSessionAttentionPosted, readSessionAttentionPost, recordSessionAttentionSkip,
  RESOLVED_ATTENTION_POST_REJECTED } from "@evoloop/adapter-postgres/session-attention";
import type { WorkflowService } from "@evoloop/core";
import { CHILD_LOSS_ALERT_HOLD_MS, RECOVERABLE_CHILD_LOSSES, childLossUndatedHoldMs, childLossWhyText } from "@evoloop/contracts/provider-hold";
import { CHILD_LOSS_MIN_AGE_MS, childLossMayTellSql, childLossStallTellsSql, childLossWhySql, executionLossNoticeSql } from "@evoloop/adapter-postgres/child-loss";
import type { Principal } from "@evoloop/contracts";

const isoTime = (value: unknown) => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();

export interface AttentionItem { projectId: string; attentionId: string; sessionId: string; cause: string; taskId: string | null; createdAt: string; originalId?: string; startedAt?: string; causeMessageId?: string | null; causeQueueEntryId?: string | null;
  /** A stuck Session only: the message or Run that a lost Codex child cut off, and that holds this Session now. */
  heldBy?: string;
  /** Execution loss, or a Session that one holds: why the Codex child connection was lost (`firstLossReason`); absent for one recorded before migration 214. */
  lossReason?: string;
  /** As above: why the system did not get the Session going again by itself (child-loss.ts, childLossWhySql). */
  lossWhy?: string }
export interface AttentionRecipient { sessionId: string; actorId: string }
interface AttentionDelivery {
  recipientSessionId: string;
  recipientActorId: string | null;
  state: "pending" | "posted" | "blocked";
  messageId: string | null;
  operationId: string | null;
}
type DeliveryKey = Omit<AttentionDelivery, "state" | "recipientActorId"> & { projectId: string; attentionId: string };
type IdentifiedDelivery = DeliveryKey & { messageId: string; operationId: string };
export interface SessionAttentionStore {
  /** `waits`: the operations on-call has the item to itself for now, and nobody else is told, as the reason says. */
  open(days: number): Promise<Array<AttentionItem & { active: boolean; waits?: string }>>;
  deliveries(projectId: string, attentionId: string): Promise<AttentionDelivery[]>;
  ensure(projectId: string, attentionId: string, recipient: AttentionRecipient): Promise<void>;
  claim(delivery: IdentifiedDelivery): Promise<boolean>;
  receipt(delivery: IdentifiedDelivery): Promise<"posted" | "rejected" | "missing" | "unresolved">;
  posted(delivery: IdentifiedDelivery): Promise<void>;
  blocked(delivery: DeliveryKey, reason: string, definitelyRejected?: boolean): Promise<void>;
  skipped(projectId: string, attentionId: string, reason: string): Promise<void>;
  clearSkip(projectId: string, attentionId: string): Promise<void>;
}
export type AttentionPostResult = { ok: true } | { ok: false; reason: string; definitelyRejected?: boolean };
export interface SessionAttentionDeps {
  store: SessionAttentionStore;
  refreshStalls?(): Promise<void>;
  canWrite(): boolean;
  requirementsSessions(projectId: string): Promise<AttentionRecipient[]>;
  /** Who is told when no requirements Session exists, or the reason that nobody is told now. */
  standIn?(item: AttentionItem): Promise<AttentionRecipient | string>;
  post(projectId: string, recipient: AttentionRecipient, content: string, messageId: string, operationId: string): Promise<AttentionPostResult>;
  onError?(error: unknown): void;
  onSkipped?(item: AttentionItem, reason: string): void;
}

export const stallReasons: Record<string, string> = {
  idle_queue: "会话空闲，排队事项超过 5 分钟未开始",
  recovery_blocked: "恢复闸门被挡住", message_unknown: "消息的处理结果待核对",
  queue_overdue: "最早的消息仍在排队", connection_unavailable: "消息仍在排队，当前原生连接不可用",
};
export function stallNextStep(messageId: string | null, queueEntryId: string | null = null): string {
  if (queueEntryId) return `核对队伍项 ${queueEntryId} 的位置${messageId ? `和普通消息 ${messageId} 的入队时间` : ""}，查看该会话下一项是否已开始。`;
  const inspect = messageId ? `用 work message ${messageId} 核对原消息和处理记录` : "查看会话恢复闸门记录的原因";
  return `${inspect}，再核对原生连接和回合；处理结果不明时保留原操作，恢复前先确认占用已解除。`;
}
/** Why the system did not take this loss over by itself; empty for a loss recorded before it could. */
function lossNote(item: AttentionItem): string {
  const why = item.lossReason ? childLossWhyText(item.lossWhy) : "";
  return why ? `${why}，要人核对后放行。` : "";
}
export function attentionText(item: AttentionItem): string {
  if (item.originalId) {
    return `【Codex 执行连接中断】Session ${item.sessionId} 于 ${item.createdAt} 中断。${lossNote(item)}请从工作台的智能体目录打开该 Session，核对原消息或 Run（${item.originalId}）的原轮次与恢复闸门。`;
  }
  if (item.startedAt) {
    const held = item.heldBy ? `会话被 Codex 子进程断开打断（原消息或 Run ${item.heldBy}）。${lossNote(item)}` : "";
    return `【会话卡住】会话 ${item.sessionId}：${stallReasons[item.cause]}。${held}开始于 ${item.startedAt}。原因消息：${item.causeMessageId ?? "未关联普通消息"}。${stallNextStep(item.causeMessageId ?? null, item.causeQueueEntryId)}`;
  }
  return `【Session 不可用】Session ${item.sessionId} 连续三次因同一原因（${item.cause}）没能开工（启动前失败或预留被拒）。它在 work board 里标为不可用，向它派活会被拒绝；补齐原因（如绑定业务身份、恢复原生线程）后恢复。最近一次涉及的任务：${item.taskId}。这是系统生成的关注项（${item.attentionId}），同一原因只发一次。`;
}

export class SessionAttentionPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private readonly told = new Set<string>();
  constructor(private readonly deps: SessionAttentionDeps, private readonly pollMs = 5000) {}
  start(): void { if (this.timer) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.scan().catch(error => this.deps.onError?.(error)).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async scan(): Promise<void> {
    if (!this.deps.canWrite()) return;
    try { await this.deps.refreshStalls?.(); } catch (error) { this.deps.onError?.(error); }
    const store = this.deps.store;
    for (const item of await store.open(7)) {
      // Resolved incidents can reconcile receipts, but can never discover or post to a recipient.
      const recipients = item.active && !item.waits ? await this.deps.requirementsSessions(item.projectId) : [];
      if (item.active && !recipients.length) {
        const found = item.waits ?? await this.deps.standIn?.(item) ?? "NO_REQUIREMENTS_SESSION: 没有绑定受管会话且可读取该会话的项目需求身份";
        if (typeof found !== "string") recipients.push(found);
        else {
          await store.skipped(item.projectId, item.attentionId, found);
          if (!this.told.has(item.attentionId)) { this.told.add(item.attentionId); this.deps.onSkipped?.(item, found); }
        }
      }
      if (recipients.length) {
        await store.clearSkip(item.projectId, item.attentionId);
        for (const recipient of recipients) await store.ensure(item.projectId, item.attentionId, recipient);
      }
      for (const delivery of await store.deliveries(item.projectId, item.attentionId)) {
        if (delivery.state === "posted" || !delivery.messageId || !delivery.operationId) continue;
        const identified = { ...delivery, projectId: item.projectId, attentionId: item.attentionId,
          messageId: delivery.messageId, operationId: delivery.operationId };
        const receipt = await store.receipt(identified);
        if (receipt === "posted") {
          await store.posted(identified);
          continue;
        }
        if (receipt === "unresolved") {
          await store.blocked(identified, "ORIGINAL_ATTENTION_RECEIPT_UNVERIFIED");
          continue;
        }
        if (receipt === "rejected") {
          await store.blocked(identified, "ORIGINAL_ATTENTION_POST_REJECTED", true);
          continue;
        }
        if (!item.active || item.waits) continue;
        const recipient = recipients.find(value => value.sessionId === delivery.recipientSessionId && value.actorId === delivery.recipientActorId);
        if (!recipient) {
          await store.blocked(identified, "ATTENTION_RECIPIENT_UNAVAILABLE");
          continue;
        }
        if (!this.deps.canWrite() || !await store.claim(identified)) continue;
        const result = await this.deps.post(item.projectId, recipient, attentionText(item), identified.messageId, identified.operationId)
          .catch(error => ({ ok: false as const, reason: `POST_FAILED:${error instanceof Error ? error.message.slice(0, 120) : "unknown"}` }));
        if (result.ok) await store.posted(identified);
        else await store.blocked(identified, result.reason, "definitelyRejected" in result && result.definitelyRejected);
      }
    }
  }
}

const LOSS_ON_CALL = "LOSS_ON_CALL: 引擎断开打断了会话，先由运营值守处理；告警送到 30 分钟还没好再告诉";
/** A resolved incident stays in the scan only while an attempted delivery still needs a receipt. */
export function pgSessionAttentionStore(pool: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }> },
  { childLossHoldMs = CHILD_LOSS_ALERT_HOLD_MS, onCallFirstMs = async () => 0, childLossMinAgeMs = CHILD_LOSS_MIN_AGE_MS }: { childLossHoldMs?: number;
    /** How old a loss whose original is still in flight must be before it is told (CHILD_LOSS_MIN_AGE_MS); tests shorten it. */
    childLossMinAgeMs?: number;
    /** How long the operations on-call gets to have a loss before it is told here instead; 0 when no alert outlet is configured. */
    onCallFirstMs?: () => Promise<number> } = {}): SessionAttentionStore {
  const tells = { recoverable: "$3::text[]", hold: "$4", undatedHold: "$5", first: "$6", minAge: "$7" };
  return {
    open: async days => (await pool.query(`WITH items AS (
      SELECT a.project_id,a.attention_id,a.session_id,a.cause,a.task_id,a.created_at,i.started_at,i.cause_message_id,
        -- Preserve the body of an existing notice when its workbench context changes.
        CASE WHEN i.cause='idle_queue' THEN i.cause_queue_entry_id END AS cause_queue_entry_id,
        CASE WHEN i.attention_id IS NULL AND a.task_id IS NULL THEN a.event_id END AS original_id,
        CASE
          WHEN i.attention_id IS NOT NULL THEN session_stall_is_current(i)
          WHEN a.task_id IS NOT NULL THEN a.created_at > now() - ($1::int * interval '1 day')
          ELSE a.created_at > now() - ($1::int * interval '1 day')
            AND ${executionLossNoticeSql("a", tells)}
            -- For half an hour from when the operations on-call has this loss (the current span's child_loss_block alert got through the outlet), nobody
            -- else is told: the requirements Session or the Leader may run on the same broken runtime. What is not over by then comes here too.
            -- With an outlet configured the on-call is given $6 ms to get the alert; without one ($6 = 0), or while its delivery fails, it comes here.
            AND ${childLossMayTellSql("a", tells)}
            -- The stuck Session's own notice tells of it then, or has done so: one matter, one notice.
            AND NOT ${childLossStallTellsSql("a")}
        END AS active,
        held.event_id AS held_by,
        -- That a Session is stuck is no news either before the loss that holds it may be told.
        held.on_call AND NOT EXISTS (SELECT 1 FROM session_attention_delivery d WHERE d.project_id=a.project_id AND d.attention_id=a.attention_id
          AND d.state='posted') AS on_call,
        COALESCE(held.loss_reason,a.loss_reason) AS loss_reason,
        CASE WHEN held.event_id IS NOT NULL THEN held.loss_why WHEN i.attention_id IS NULL AND a.task_id IS NULL THEN ${childLossWhySql("a")} END AS loss_why
      FROM session_attention a LEFT JOIN session_stall_incident i USING(project_id,attention_id)
      LEFT JOIN LATERAL (SELECT la.event_id,la.loss_reason,${childLossWhySql("la")} AS loss_why,NOT ${childLossMayTellSql("la", tells)} AS on_call
        FROM session_attention la JOIN active_execution_loss_attention x ON x.project_id=la.project_id AND x.attention_id=la.attention_id
        WHERE i.attention_id IS NOT NULL AND i.resolved_at IS NULL AND la.project_id=a.project_id AND la.session_id=a.session_id
        ORDER BY la.created_at DESC LIMIT 1) held ON true
      -- An own Session's is its opener's to see, in the Session itself; nobody else is told.
      WHERE ${teamSessionSql("a.project_id", "a.session_id")}
    )
    SELECT a.* FROM items a WHERE a.active OR EXISTS (SELECT 1 FROM session_attention_delivery d
      WHERE d.project_id=a.project_id AND d.attention_id=a.attention_id AND d.state<>'posted'
        AND d.attempted_at IS NOT NULL AND d.reason IS DISTINCT FROM $2)
    ORDER BY (a.original_id IS NOT NULL) DESC,a.created_at`, [days, RESOLVED_ATTENTION_POST_REJECTED, RECOVERABLE_CHILD_LOSSES, childLossHoldMs, childLossUndatedHoldMs(childLossHoldMs), Math.max(0, Math.round(await onCallFirstMs())), childLossMinAgeMs])).rows.map(r => ({ projectId: String(r.project_id), attentionId: String(r.attention_id),
      sessionId: String(r.session_id), cause: String(r.cause), taskId: r.task_id ? String(r.task_id) : null, createdAt: isoTime(r.created_at),
      active: r.active === true, ...(r.on_call ? { waits: LOSS_ON_CALL } : {}),
      ...(r.original_id ? { originalId: String(r.original_id) } : {}),
      ...(r.held_by ? { heldBy: String(r.held_by) } : {}),
      ...((r.original_id || r.held_by) && r.loss_reason ? { lossReason: String(r.loss_reason) } : {}),
      ...((r.original_id || r.held_by) && r.loss_why ? { lossWhy: String(r.loss_why) } : {}),
      ...(r.started_at ? { startedAt: isoTime(r.started_at), causeMessageId: r.cause_message_id ? String(r.cause_message_id) : null,
        ...(r.cause_queue_entry_id ? { causeQueueEntryId: String(r.cause_queue_entry_id) } : {}) } : {}) })),
    deliveries: async (projectId, attentionId) => (await pool.query(`SELECT recipient_session_id,recipient_actor_id,state,message_id,operation_id
      FROM session_attention_delivery WHERE project_id=$1 AND attention_id=$2`, [projectId, attentionId])).rows
      .map(r => ({ recipientSessionId: String(r.recipient_session_id), recipientActorId: r.recipient_actor_id ? String(r.recipient_actor_id) : null,
        state: r.state as AttentionDelivery["state"], messageId: r.message_id ? String(r.message_id) : null,
        operationId: r.operation_id ? String(r.operation_id) : null })),
    ensure: (projectId, attentionId, recipient) => ensureSessionAttentionDelivery(pool, projectId, attentionId, recipient.sessionId, recipient.actorId),
    claim: d => claimSessionAttentionPost(pool, d.projectId, d.attentionId, d.recipientSessionId, d.operationId),
    receipt: d => readSessionAttentionPost(pool, d.projectId, d.recipientSessionId, d.messageId, d.operationId),
    posted: d => markSessionAttentionPosted(pool, d.projectId, d.attentionId, d.recipientSessionId, d.messageId, d.operationId),
    skipped: (projectId, attentionId, reason) => recordSessionAttentionSkip(pool, projectId, attentionId, reason),
    clearSkip: (projectId, attentionId) => clearSessionAttentionSkip(pool, projectId, attentionId),
    blocked: (d, reason, definitelyRejected = false) =>
      markSessionAttentionBlocked(pool, d.projectId, d.attentionId, d.recipientSessionId, d.operationId, reason, definitelyRejected),
  };
}

export interface SessionStallVisibility { sessionIds?: readonly string[] | undefined }

/** The owner can read new stall details within their Session scope. Prior attention keeps its existing access. */
export async function listSessionAttention(pool: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string, visibility?: SessionStallVisibility) {
  const sessionIds = visibility?.sessionIds?.length ? visibility.sessionIds : null;
  const items = (await pool.query(`SELECT a.*,i.started_at,i.cause_message_id,i.cause_queue_entry_id,i.resolved_at FROM session_attention a
    LEFT JOIN session_stall_incident i USING(project_id,attention_id)
    WHERE a.project_id=$1 AND (i.attention_id IS NULL OR ($2 AND ($3::uuid[] IS NULL OR a.session_id=ANY($3))))
      AND ${teamSessionSql("a.project_id", "a.session_id")}
    ORDER BY a.created_at DESC LIMIT 100`, [projectId, !!visibility, sessionIds])).rows;
  const attentionIds = items.map(item => String(item.attention_id));
  const deliveries = (await pool.query(`SELECT d.attention_id,d.recipient_session_id,d.state,d.message_id,d.reason
    FROM session_attention_delivery d LEFT JOIN session_stall_incident i USING(project_id,attention_id)
    WHERE d.project_id=$1 AND d.attention_id=ANY($2::uuid[])
      AND (i.attention_id IS NULL OR $3::uuid[] IS NULL OR d.recipient_session_id=ANY($3))`, [projectId, attentionIds, sessionIds])).rows;
  const skips = (await pool.query(`SELECT attention_id,reason FROM session_attention_skip
    WHERE project_id=$1 AND attention_id=ANY($2::uuid[])`, [projectId, attentionIds])).rows;
  return { items: items.map(r => ({ attentionId: String(r.attention_id), sessionId: String(r.session_id), cause: String(r.cause), taskId: r.task_id ? String(r.task_id) : null, createdAt: isoTime(r.created_at),
    ...(r.started_at ? { startedAt: r.started_at, causeMessageId: r.cause_message_id, resolvedAt: r.resolved_at,
      ...(r.cause_queue_entry_id ? { causeQueueEntryId: String(r.cause_queue_entry_id) } : {}) } : {}),
    ...(!r.started_at && !r.task_id && r.cause === "connection_unavailable" ? { originalId: String(r.event_id) } : {}),
    deliveries: deliveries.filter(d => d.attention_id === r.attention_id).map(d => ({ recipientSessionId: String(d.recipient_session_id), state: String(d.state), messageId: d.state === "posted" && d.message_id ? String(d.message_id) : null, reason: d.reason ? String(d.reason) : null })),
    skipped: skips.find(k => k.attention_id === r.attention_id)?.reason ?? null })) };
}

export async function openOwnerSessionAttention(pool: { query(sql: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string, sessionIds?: readonly string[]) {
  const { rows } = await pool.query(`SELECT attention_id,session_id,cause,started_at,cause_message_id,cause_queue_entry_id FROM session_stall_incident i
    WHERE project_id=$1 AND session_stall_is_current(i) AND ($2::uuid[] IS NULL OR session_id=ANY($2))
    ORDER BY started_at,attention_id`, [projectId, sessionIds?.length ? sessionIds : null]);
  return rows.map(row => {
    const causeMessageId = row.cause_message_id ? String(row.cause_message_id) : null;
    const causeQueueEntryId = row.cause_queue_entry_id ? String(row.cause_queue_entry_id) : null;
    return { id: String(row.attention_id), sessionId: String(row.session_id), reason: stallReasons[String(row.cause)]!,
      startedAt: isoTime(row.started_at), causeMessageId, nextStep: stallNextStep(causeMessageId, causeQueueEntryId),
      ...(causeQueueEntryId ? { causeQueueEntryId } : {}) };
  });
}

/** The post to a requirements Session as the Leader-notice sender, through the real `session.message.post` command (same ids every time). */
export async function postAttentionMessage(workflow: Pick<WorkflowService, "execute">, sender: Principal | null,
  projectId: string, recipientSessionId: string, content: string, messageId: string, operationId: string,
  guard?: Parameters<WorkflowService["execute"]>[4]): Promise<AttentionPostResult> {
  if (!sender) return { ok: false, reason: "NOTICE_SENDER_UNAVAILABLE" };
  const posted = await workflow.execute(sender, { type: "session.message.post", projectId, operationId, messageId,
    target: { kind: "owned", sessionId: recipientSessionId }, content }, [], undefined, guard);
  return posted.status === "rejected" ? { ok: false, reason: `MESSAGE_POST_REJECTED:${posted.code}`, definitelyRejected: true } : { ok: true };
}
