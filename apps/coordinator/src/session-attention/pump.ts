// A Session that cannot start work, refused or failed the same way three times (session_attention, migration 111), is told to the Leader by the
// notice path and, here, to the requirements Session(s): one message per item per Session, never repeated. Which Sessions are requirements Sessions is
// a port (the identity file says it, a Role does not); the post goes out as the Leader-notice sender. A failure to post is kept as the delivery's reason
// and tried again next round; an item with no requirements Session to tell is recorded as such, not dropped.
import { clearSessionAttentionSkip, ensureSessionAttentionDelivery, markSessionAttentionBlocked, markSessionAttentionPosted, recordSessionAttentionSkip } from "@evoloop/adapter-postgres/session-attention";

const isoTime = (value: unknown) => value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();

export interface AttentionItem { projectId: string; attentionId: string; sessionId: string; cause: string; taskId: string | null; createdAt: string; startedAt?: string; causeMessageId?: string | null; causeQueueEntryId?: string | null }
export interface SessionAttentionStore {
  /** Items created in the last `days` days that have no delivery row for some of `recipients` yet, or whose delivery is still pending. */
  open(days: number): Promise<AttentionItem[]>;
  deliveries(projectId: string, attentionId: string): Promise<Array<{ recipientSessionId: string; state: "pending" | "posted" | "blocked"; messageId: string; operationId: string }>>;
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
  refreshStalls?(): Promise<void>;
  canWrite(): boolean;
  /** The requirements Sessions of the project (live, owned). */
  requirementsSessions(projectId: string): Promise<string[]>;
  /** Posts one ordinary message to a Session; resolves with how it went. */
  post(projectId: string, recipientSessionId: string, content: string, messageId: string, operationId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  onError?(error: unknown): void;
  /** Called when an item found nobody to tell (also recorded in the store). */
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
export const attentionText = (item: AttentionItem): string => item.startedAt
  ? `【会话卡住】会话 ${item.sessionId}：${stallReasons[item.cause]}。开始于 ${item.startedAt}。原因消息：${item.causeMessageId ?? "未关联普通消息"}。${stallNextStep(item.causeMessageId ?? null, item.causeQueueEntryId)}`
  : `【Session 不可用】Session ${item.sessionId} 连续三次因同一原因（${item.cause}）没能开工（启动前失败或预留被拒）。它在 work board 里标为不可用，向它派活会被拒绝；补齐原因（如绑定业务身份、恢复原生线程）后恢复。最近一次涉及的任务：${item.taskId}。这是系统生成的关注项（${item.attentionId}），同一原因只发一次。`;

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
    for (const item of await this.deps.store.open(7)) {
      const recipients = await this.deps.requirementsSessions(item.projectId);
      if (!recipients.length) {
        const reason = "NO_REQUIREMENTS_SESSION: 项目里没有受管的需求 Session（身份文件里 senderClass 为 requirements 且绑定了受管 Session），没有可投递的对象";
        await this.deps.store.skipped(item.projectId, item.attentionId, reason);
        if (!this.told.has(item.attentionId)) { this.told.add(item.attentionId); this.deps.onSkipped?.(item, reason); }
        continue;
      }
      await this.deps.store.clearSkip(item.projectId, item.attentionId);
      for (const recipient of recipients) await this.deps.store.ensure(item.projectId, item.attentionId, recipient);
      for (const delivery of await this.deps.store.deliveries(item.projectId, item.attentionId)) {
        if (delivery.state === "posted" || !recipients.includes(delivery.recipientSessionId)) continue;
        // The same ids every time: a retry after a lost answer is the same message, not a second one.
        const { messageId, operationId } = delivery;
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
    open: async days => (await pool.query(`SELECT a.project_id,a.attention_id,a.session_id,a.cause,a.task_id,a.created_at,i.started_at,i.cause_message_id,i.cause_queue_entry_id FROM session_attention a
      LEFT JOIN session_stall_incident i USING(project_id,attention_id)
      WHERE (i.attention_id IS NULL AND a.created_at > now() - ($1::int * interval '1 day')) OR
        (i.attention_id IS NOT NULL AND i.resolved_at IS NULL) ORDER BY a.created_at`, [days])).rows.map(r => ({ projectId: String(r.project_id), attentionId: String(r.attention_id),
      sessionId: String(r.session_id), cause: String(r.cause), taskId: r.task_id ? String(r.task_id) : null, createdAt: isoTime(r.created_at),
      ...(r.started_at ? { startedAt: isoTime(r.started_at), causeMessageId: r.cause_message_id ? String(r.cause_message_id) : null,
        ...(r.cause_queue_entry_id ? { causeQueueEntryId: String(r.cause_queue_entry_id) } : {}) } : {}) })),
    deliveries: async (projectId, attentionId) => (await pool.query(`SELECT recipient_session_id,state,message_id,operation_id FROM session_attention_delivery WHERE project_id=$1 AND attention_id=$2`, [projectId, attentionId])).rows
      .map(r => ({ recipientSessionId: String(r.recipient_session_id), state: r.state as "pending" | "posted" | "blocked", messageId: String(r.message_id), operationId: String(r.operation_id) })),
    ensure: (projectId, attentionId, recipient) => ensureSessionAttentionDelivery(pool, projectId, attentionId, recipient),
    posted: (projectId, attentionId, recipient, messageId) => markSessionAttentionPosted(pool, projectId, attentionId, recipient, messageId),
    skipped: (projectId, attentionId, reason) => recordSessionAttentionSkip(pool, projectId, attentionId, reason),
    clearSkip: (projectId, attentionId) => clearSessionAttentionSkip(pool, projectId, attentionId),
    blocked: (projectId, attentionId, recipient, reason) => markSessionAttentionBlocked(pool, projectId, attentionId, recipient, reason),
  };
}

/** What the Leader or a person reads to see where each item went: delivered, blocked with its reason, or skipped because there was nobody to tell. */
export async function listSessionAttention(pool: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }, projectId: string) {
  const items = (await pool.query(`SELECT a.*,i.started_at,i.cause_message_id,i.cause_queue_entry_id,i.resolved_at FROM session_attention a LEFT JOIN session_stall_incident i USING(project_id,attention_id) WHERE a.project_id=$1 ORDER BY a.created_at DESC LIMIT 100`, [projectId])).rows;
  const deliveries = (await pool.query(`SELECT attention_id,recipient_session_id,state,message_id,reason FROM session_attention_delivery WHERE project_id=$1`, [projectId])).rows;
  const skips = (await pool.query(`SELECT attention_id,reason FROM session_attention_skip WHERE project_id=$1`, [projectId])).rows;
  return { items: items.map(r => ({ attentionId: String(r.attention_id), sessionId: String(r.session_id), cause: String(r.cause), taskId: r.task_id ? String(r.task_id) : null, createdAt: isoTime(r.created_at),
    ...(r.started_at ? { startedAt: r.started_at, causeMessageId: r.cause_message_id, resolvedAt: r.resolved_at,
      ...(r.cause_queue_entry_id ? { causeQueueEntryId: String(r.cause_queue_entry_id) } : {}) } : {}),
    deliveries: deliveries.filter(d => d.attention_id === r.attention_id).map(d => ({ recipientSessionId: String(d.recipient_session_id), state: String(d.state), messageId: d.state === "posted" && d.message_id ? String(d.message_id) : null, reason: d.reason ? String(d.reason) : null })),
    skipped: skips.find(k => k.attention_id === r.attention_id)?.reason ?? null })) };
}

export async function openOwnerSessionAttention(pool: { query(sql: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  projectId: string, sessionIds?: readonly string[]) {
  const { rows } = await pool.query(`SELECT attention_id,session_id,cause,started_at,cause_message_id,cause_queue_entry_id FROM session_stall_incident
    WHERE project_id=$1 AND resolved_at IS NULL AND ($2::uuid[] IS NULL OR session_id=ANY($2))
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
export async function postAttentionMessage(workflow: { execute(principal: never, command: never): Promise<{ status: string; code?: string }> },
  sender: unknown | null, projectId: string, recipientSessionId: string, content: string, messageId: string, operationId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!sender) return { ok: false, reason: "NOTICE_SENDER_UNAVAILABLE" };
  const posted = await workflow.execute(sender as never, { type: "session.message.post", projectId, operationId, messageId, target: { kind: "owned", sessionId: recipientSessionId }, content } as never);
  return posted.status === "rejected" ? { ok: false, reason: `MESSAGE_POST_REJECTED:${posted.code ?? "unknown"}` } : { ok: true };
}
