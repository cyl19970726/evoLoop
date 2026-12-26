// A decision request that closed (answered by the owner, or out of time: a routine one by its default, any other one not to be done) tells the Session that raised it, as an
// ordinary queued system message. The message and operation ids are fixed on the delivery row before the first try, so a restart in the
// middle retries the same operation: the Session is told once, never twice, never not at all.
import { claimDecisionDelivery, dueDecisionDeliveries, ensureDecisionDeliveries, expireDueDecisionRequests, markDecisionDelivered,
  markDecisionRejected, NOT_TO_DO, noteDecisionDeliveryWaiting, resolveDecisionTarget, type DecisionDeliveryJob, type DeliveryPool }
  from "@evoloop/adapter-postgres/decision-delivery";
import type { AttentionPostResult } from "../session-attention/pump.js";

export interface DecisionDeliveryDeps {
  pool: DeliveryPool;
  canWrite(): boolean;
  /** The Leader's Session, for a request whose raising Session is closed and has no successor. Null: none configured or not ready. */
  fallbackSession(projectId: string): Promise<string | null>;
  post(projectId: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<AttentionPostResult>;
  now?(): Date;
  onError?(error: unknown): void;
}

const one = (text: string) => text.replace(/\s+/g, " ").trim();

/** 群里作答: where the answer was given and who recorded it; it was not given by the answerer in the workbench. */
export function relayLine(relay: NonNullable<DecisionDeliveryJob["answerRelay"]>): string {
  const where = relay.messages.map(m => m.kind === "incoming" ? `来信游标 ${m.cursor}${m.senderLabel ? `（${m.senderLabel}）` : ""}` : `发送闸记录 ${m.outboundId}`).join("、");
  return `答复方式：在群「${relay.groupLabel ?? relay.groupId}」里答复（${where}），由 ${relay.recordedBy} 代录；不是答复人本人在工作台作答。`;
}

/** What the Session reads. Everything it needs to carry on is in the text: which request, what was asked, what the answer is, who and when. */
export function decisionMessageText(job: DecisionDeliveryJob, reachedOrigin: boolean): string {
  const refused = job.kind === "expired" && job.expiryNote === NOT_TO_DO;
  const head = refused ? "【决定请求没等到答复，不要做】" : job.kind === "expired" ? "【决定请求没等到答复，按默认处理】" : "【决定请求已有答复】";
  const lines = [`${head}请求 ${job.requestId}（${one(job.subject)}）`, `问题：${job.question.trim()}`];
  if (job.kind === "expired") {
    lines.push(`到期时间：${job.expiresAt ?? "未记录"}，到期前没有人答复。`, refused ? `结果：${NOT_TO_DO}。` : `按默认：${job.defaultAnswer}`);
  } else {
    lines.push(`答案：${job.answer}`, `理由：${job.answerReason?.trim() ? job.answerReason.trim() : "没有写理由"}`,
      `答复人：${job.answeredBy ?? "未记录"}，答复时间：${job.answeredAt ?? "未记录"}`);
    if (job.answerRelay) lines.push(relayLine(job.answerRelay));
  }
  if (!reachedOrigin) lines.push(`这条请求原来由会话 ${job.originSessionId} 提出，它已经关闭，所以送到了你这里；请按这条结果接着做，或转给能接着做的人。`);
  if (job.verdictOn) lines.push(`这是你对任务 ${job.verdictOn.taskId} 的交付 ${job.verdictOn.deliveryId} 给的“要使用者定”。请按答复在同一份交付上重新记一次结论：observation.record 带 verdict，pass、changes 或 reject 选一个。不重新记，任务会一直停在这里。`);
  lines.push(refused
    ? "这是系统通知：没有人答不等于同意。这件事先不要做，别的事接着做，并把这个结果告诉原来的对话。还要办，就重新提一条请求，不带 defaultAnswer 和 expiresAt，等对方答。"
    : job.kind === "expired" ? "这是系统通知：请按默认的结果从停下的地方接着做，并把结果发回原来的对话。使用者想改主意会另发消息告诉你。"
    : "这是系统通知，不是使用者的新消息：请从停下的地方接着做，并把结果发回原来的对话。");
  return lines.join("\n");
}

export class DecisionDeliveryPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private again = false;
  constructor(private readonly deps: DecisionDeliveryDeps, private readonly pollMs = 2000) {}
  start(): void { if (this.timer) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  /** Run now, or right after the round in progress: an answer just saved should not wait for the next poll. */
  nudge(): void { if (this.busy) this.again = true; else void this.tick(); }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.scan().catch(error => this.deps.onError?.(error)).finally(() => {
      this.busy = null;
      if (this.again) { this.again = false; void this.tick(); }
    });
    return this.busy;
  }
  private async scan(): Promise<void> {
    if (!this.deps.canWrite()) return;
    const { pool } = this.deps;
    await expireDueDecisionRequests(pool, this.deps.now?.() ?? new Date());
    await ensureDecisionDeliveries(pool);
    for (const job of await dueDecisionDeliveries(pool, 20)) {
      if (!this.deps.canWrite()) return;
      try { await this.deliver(job); } catch (error) { this.deps.onError?.(error); }
    }
  }
  private async deliver(job: DecisionDeliveryJob): Promise<void> {
    const { pool } = this.deps;
    // A try whose outcome is unknown keeps its target: the same operation either replays or lands where it was meant to.
    let target: { sessionId: string; reachedOrigin: boolean } | null = job.targetSessionId ? { sessionId: job.targetSessionId, reachedOrigin: job.reachedOrigin ?? false } : null;
    if (!target) {
      const found = await resolveDecisionTarget(pool, job.projectId, job.originSessionId);
      if (found.sessionId) target = { sessionId: found.sessionId, reachedOrigin: found.reachedOrigin };
      else if ("wait" in found) { await noteDecisionDeliveryWaiting(pool, job, found.wait); return; }
      else {
        const leader = await this.deps.fallbackSession(job.projectId);
        if (!leader) { await noteDecisionDeliveryWaiting(pool, job, "NO_SESSION_TO_TELL"); return; }
        target = { sessionId: leader, reachedOrigin: false };
      }
    }
    await claimDecisionDelivery(pool, job, target);
    const result = await this.deps.post(job.projectId, target.sessionId, decisionMessageText(job, target.reachedOrigin), job.messageId, job.operationId)
      .catch(error => ({ ok: false as const, reason: `POST_FAILED:${error instanceof Error ? error.message.slice(0, 120) : "unknown"}` }));
    if (result.ok) await markDecisionDelivered(pool, job);
    else if ("definitelyRejected" in result && result.definitelyRejected) await markDecisionRejected(pool, job, result.reason);
    else await noteDecisionDeliveryWaiting(pool, job, result.reason);
  }
}
