// A Session that cannot start work, refused or failed the same way three times (session_attention, migration 111), is told to the Leader by the
// notice path and, here, to the requirements Session(s): one message per item per Session, never repeated. Which Sessions are requirements Sessions is
// a port (the identity file says it, a Role does not); the post goes out as the Leader-notice sender. A failure to post is kept as the delivery's reason
// and tried again next round; an item with no requirements Session to tell is recorded as such, not dropped.
import { createHash } from "node:crypto";
import { clearSessionAttentionSkip, ensureSessionAttentionDelivery, markSessionAttentionBlocked, markSessionAttentionPosted, recordSessionAttentionSkip } from "@evoloop/adapter-postgres/session-attention";

export interface AttentionItem { projectId: string; attentionId: string; sessionId: string; cause: string; taskId: string | null; createdAt: string; originalId?: string }
export interface SessionAttentionStore {
  /** Items created in the last `days` days that have no delivery row for some of `recipients` yet, or whose delivery is still pending. */
  open(days: number): Promise<AttentionItem[]>;
  deliveries(projectId: string, attentionId: string): Promise<Array<{ recipientSessionId: string; state: "pending" | "posted" | "blocked"; messageId: string | null }>>;
  ensure(projectId: string, attentionId: string, recipientSessionId: string): Promise<void>;
  posted(projectId: string, attentionId: string, recipientSessionId: string, messageId: string): Promise<void>;
  blocked(projectId: string, attentionId: string, recipientSessionId: string, reason: string): Promise<void>;
  /** No requirements Session to tell: say so, with the reason (kept while there is none). */
  skipped(projectId: string, attentionId: string, reason: string): Promise<void>;
  /** A requirements Session exists now and the item has deliveries: the skip note no longer applies. */
  clearSkip(projectId: string, attentionId: string): Promise<void>;
}
export interface SessionAttentionDeps {
  store: SessionAttentionStore;
  canWrite(): boolean;
  /** The requirements Sessions of the project (live, owned). */
  requirementsSessions(projectId: string): Promise<string[]>;
  /** Posts one ordinary message to a Session; resolves with how it went. */
  post(projectId: string, recipientSessionId: string, content: string, messageId: string, operationId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  onError?(error: unknown): void;
  /** Called when an item found nobody to tell (also recorded in the store). */
  onSkipped?(item: AttentionItem, reason: string): void;
}

export const attentionText = (item: AttentionItem): string => item.originalId
  ? `【Codex 执行连接中断】Session ${item.sessionId} 于 ${item.createdAt} 中断。请从工作台的智能体目录打开该 Session，核对原消息或 Run（${item.originalId}）的原轮次与恢复闸门。`
  : `【Session 不可用】Session ${item.sessionId} 连续三次因同一原因（${item.cause}）没能开工（启动前失败或预留被拒）。它在 work board 里标为不可用，向它派活会被拒绝；补齐原因（如绑定业务身份、恢复原生线程）后恢复。最近一次涉及的任务：${item.taskId}。这是系统生成的关注项（${item.attentionId}），同一原因只发一次。`;

// A lost post acknowledgement is retried with the same journal operation and message ID.
function attentionDeliveryId(kind: "message" | "operation", item: AttentionItem, recipientSessionId: string): string {
  const digest = createHash("sha256").update(`session-attention:${kind}:${item.projectId}:${item.attentionId}:${recipientSessionId}`).digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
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
    for (const item of await this.deps.store.open(7)) {
      const recipients = await this.deps.requirementsSessions(item.projectId);
      if (!recipients.length) {
        const reason = "NO_REQUIREMENTS_SESSION: 项目里没有受管的需求 Session（身份文件里 senderClass 为 requirements 且绑定了受管 Session）";
        await this.deps.store.skipped(item.projectId, item.attentionId, reason);
        if (!this.told.has(item.attentionId)) { this.told.add(item.attentionId); this.deps.onSkipped?.(item, reason); }
        continue;
      }
      await this.deps.store.clearSkip(item.projectId, item.attentionId);
      for (const recipient of recipients) await this.deps.store.ensure(item.projectId, item.attentionId, recipient);
      for (const delivery of await this.deps.store.deliveries(item.projectId, item.attentionId)) {
        if (delivery.state === "posted") continue;
        // The same ids every time: a retry after a lost answer is the same message, not a second one.
        const messageId = delivery.messageId ?? attentionDeliveryId("message", item, delivery.recipientSessionId);
        const operationId = attentionDeliveryId("operation", item, delivery.recipientSessionId);
        const result = await this.deps.post(item.projectId, delivery.recipientSessionId, attentionText(item), messageId, operationId).catch(error => ({ ok: false as const, reason: `POST_FAILED:${error instanceof Error ? error.message.slice(0, 120) : "unknown"}` }));
        if (result.ok) await this.deps.store.posted(item.projectId, item.attentionId, delivery.recipientSessionId, messageId);
        else await this.deps.store.blocked(item.projectId, item.attentionId, delivery.recipientSessionId, result.reason);
      }
    }
  }
}

/** The PostgreSQL store of the pump. `blocked` keeps the reason and the next round tries again (the row is not final until posted). */
export function pgSessionAttentionStore(pool: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }): SessionAttentionStore {
  return {
    // The board shows the loss immediately. Give normal reconnection a short window to find
    // a completed Turn before posting to requirements, unless the original already closed its gate.
    open: async days => (await pool.query(`SELECT a.project_id,a.attention_id,a.session_id,a.cause,a.event_id,a.task_id,a.created_at FROM session_attention a
      WHERE a.created_at > now() - ($1::int * interval '1 day')
        AND (a.task_id IS NOT NULL OR EXISTS (SELECT 1 FROM active_execution_loss_attention active
          WHERE active.project_id=a.project_id AND active.attention_id=a.attention_id
            AND (a.created_at <= now() - interval '10 seconds' OR EXISTS (SELECT 1 FROM session_recovery_gate g
              WHERE g.project_id=a.project_id AND g.session_id=a.session_id AND g.phase='blocked' AND g.cause_id=a.event_id))))
      ORDER BY (a.task_id IS NULL) DESC,a.created_at`, [days])).rows.map(r => ({ projectId: String(r.project_id), attentionId: String(r.attention_id),
      sessionId: String(r.session_id), cause: String(r.cause), taskId: r.task_id ? String(r.task_id) : null,
      ...(r.task_id === null ? { originalId: String(r.event_id) } : {}), createdAt: new Date(String(r.created_at)).toISOString() })),
    deliveries: async (projectId, attentionId) => (await pool.query(`SELECT recipient_session_id,state,message_id FROM session_attention_delivery WHERE project_id=$1 AND attention_id=$2`, [projectId, attentionId])).rows
      .map(r => ({ recipientSessionId: String(r.recipient_session_id), state: r.state as "pending" | "posted" | "blocked", messageId: r.message_id ? String(r.message_id) : null })),
    ensure: (projectId, attentionId, recipient) => ensureSessionAttentionDelivery(pool, projectId, attentionId, recipient),
    posted: (projectId, attentionId, recipient, messageId) => markSessionAttentionPosted(pool, projectId, attentionId, recipient, messageId),
    skipped: (projectId, attentionId, reason) => recordSessionAttentionSkip(pool, projectId, attentionId, reason),
    clearSkip: (projectId, attentionId) => clearSessionAttentionSkip(pool, projectId, attentionId),
    blocked: (projectId, attentionId, recipient, reason) => markSessionAttentionBlocked(pool, projectId, attentionId, recipient, reason),
  };
}

/** What the Leader or a person reads to see where each item went: delivered, blocked with its reason, or skipped because there was nobody to tell. */
export async function listSessionAttention(pool: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }, projectId: string) {
  const items = (await pool.query(`SELECT attention_id,session_id,cause,event_id,task_id,created_at FROM session_attention WHERE project_id=$1 ORDER BY created_at DESC LIMIT 100`, [projectId])).rows;
  const deliveries = (await pool.query(`SELECT attention_id,recipient_session_id,state,message_id,reason FROM session_attention_delivery WHERE project_id=$1`, [projectId])).rows;
  const skips = (await pool.query(`SELECT attention_id,reason FROM session_attention_skip WHERE project_id=$1`, [projectId])).rows;
  return { items: items.map(r => ({ attentionId: String(r.attention_id), sessionId: String(r.session_id), cause: String(r.cause), taskId: r.task_id ? String(r.task_id) : null,
    ...(r.task_id === null && r.cause === "connection_unavailable" ? { originalId: String(r.event_id) } : {}), createdAt: new Date(String(r.created_at)).toISOString(),
    deliveries: deliveries.filter(d => d.attention_id === r.attention_id).map(d => ({ recipientSessionId: String(d.recipient_session_id), state: String(d.state), messageId: d.message_id ? String(d.message_id) : null, reason: d.reason ? String(d.reason) : null })),
    skipped: skips.find(k => k.attention_id === r.attention_id)?.reason ?? null })) };
}

/** The post to a requirements Session as the Leader-notice sender, through the real `session.message.post` command (same ids every time). */
export async function postAttentionMessage(workflow: { execute(principal: never, command: never): Promise<{ status: string; code?: string }> },
  sender: unknown | null, projectId: string, recipientSessionId: string, content: string, messageId: string, operationId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!sender) return { ok: false, reason: "NOTICE_SENDER_UNAVAILABLE" };
  const posted = await workflow.execute(sender as never, { type: "session.message.post", projectId, operationId, messageId, target: { kind: "owned", sessionId: recipientSessionId }, content } as never);
  return posted.status === "rejected" ? { ok: false, reason: `MESSAGE_POST_REJECTED:${posted.code ?? "unknown"}` } : { ok: true };
}
