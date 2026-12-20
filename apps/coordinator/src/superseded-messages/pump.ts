// A queued message that a Run stop superseded is not delivered until its sender confirms or cancels it (migration 079). Nobody was told, so such
// messages stayed "waiting for the sender" for hours (message d0eb868b, 12-19 19:45 to 12-20 08:27). This pump does two things:
//   1. tells the sender at once, as a queued system message to the sender's own ready Session (fixed ids: a restart replays, never repeats);
//   2. when nobody has dealt with it `expireAfterMs` after that reminder was posted, closes it as superseded: state cancelled, the mark and the
//      reason kept, a journal entry and an outbox event written, and the sender told which message was closed.
// The two hours always start at the reminder (its row is the record), never at the stop: a message already superseded when this runs for the first
// time, or a coordinator that was down, gets its full two hours after being told. A sender with no Session of its own, and any message another part
// of the platform follows (acceptance relay, Leader notice packet, Session line, connector link), is never closed here.
import { createHash } from "node:crypto";
import { expireSupersededMessage, listRecentlyExpired, listSupersededWaiting, readySessionOfActor, reminderPostedAt, type SupersededPool, type SupersededWaiting }
  from "@evoloop/adapter-postgres/superseded-messages";
import type { AttentionPostResult } from "../session-attention/pump.js";

export const SUPERSEDED_EXPIRE_AFTER_MS = 2 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 10 * 60 * 1000;
/** Per round: new reminders, and messages closed. More than MASS_EXPIRY due at once is unusual: none is closed and the log says so. */
export const MAX_REMINDERS_PER_ROUND = 10;
export const MAX_EXPIRIES_PER_ROUND = 5;
export const MASS_EXPIRY = 10;

/** A stable UUID-shaped id from a purpose and the superseded message, so the same reminder is the same operation on every try. */
export function reminderId(purpose: string, projectId: string, messageId: string): string {
  const h = createHash("sha256").update(`superseded-message:${purpose}:${projectId}:${messageId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const brief = (text: string) => { const one = text.replace(/\s+/g, " ").trim(); return one.length > 60 ? `${one.slice(0, 60)}…` : one; };
const local = (iso: string) => new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** What the sender reads: which message, why it is stuck, the two ways out, and when the system closes it for them. */
export function supersededReminderText(item: SupersededWaiting, expiresAt: string): string {
  return [`【消息被取代，等你处理】你发给会话 ${item.sessionId} 的消息 ${item.messageId}（${brief(item.content)}）还在队里，但它所属任务的运行已按要求停止，这条消息不会送达。`,
    `二选一：还要它送达，就提交 session.message.confirmSuperseded（messageId ${item.messageId}，expectedVersion ${item.version}）；不要了，就提交 session.message.cancel（同样的 messageId 和 expectedVersion）。`,
    `${local(expiresAt)} 之前没有人处理，系统会把它按“已被取代”收掉（记录保留），之后要送达需要重新发。这是系统通知。`].join("\n");
}

export const expiredReason = (supersededAt: string, now: Date) =>
  `SUPERSEDED_EXPIRED: 它所属任务的运行于 ${supersededAt} 按要求停止，发件人到 ${now.toISOString()} 仍没有确认或撤回，系统按“已被取代”收掉；记录保留，要送达请重新发送`;

/** What the sender reads once the message is closed: which one, to whom, why, and what to do if it still matters. */
export function supersededClosedText(item: SupersededWaiting): string {
  return `【消息已按“被取代”收掉】你发给会话 ${item.sessionId} 的消息 ${item.messageId}（${brief(item.content)}）所属任务的运行已按要求停止，提醒发出后两小时内没有人确认或撤回，系统已把它收掉，它没有送达。如果其中的安排仍然有效，请重新发送。这是系统通知。`;
}

export interface SupersededMessagesDeps {
  pool: SupersededPool;
  canWrite(): boolean;
  /** Posts a queued system message to a Session as the platform's notice sender. */
  post(projectId: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<AttentionPostResult>;
  now?(): Date;
  expireAfterMs?: number;
  onError?(error: unknown): void;
}

export class SupersededMessagesPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  /** When a failed post may be tried again. */
  private readonly retryAt = new Map<string, number>();
  private massWarned = false;
  constructor(private readonly deps: SupersededMessagesDeps, private readonly pollMs = 5000) {}
  start(): void { if (this.timer) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.scan().catch(error => this.deps.onError?.(error)).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async scan(): Promise<void> {
    if (!this.deps.canWrite()) return;
    const now = this.deps.now?.() ?? new Date();
    const expireAfter = this.deps.expireAfterMs ?? SUPERSEDED_EXPIRE_AFTER_MS;
    const due: Array<{ item: SupersededWaiting; senderSession: string }> = [];
    let reminders = 0;
    for (const item of await listSupersededWaiting(this.deps.pool)) {
      if (!this.deps.canWrite()) return;
      if (item.trackedBySystem) continue;
      try {
        const senderSession = await readySessionOfActor(this.deps.pool, item.projectId, item.senderActorId);
        if (!senderSession) continue; // a person or a system sender: nobody here to tell, so nothing is closed for them
        const postedAt = await reminderPostedAt(this.deps.pool, item.projectId, reminderId("message", item.projectId, item.messageId));
        if (postedAt === null) {
          if (reminders >= MAX_REMINDERS_PER_ROUND || (this.retryAt.get(`message:${item.messageId}`) ?? 0) > now.getTime()) continue;
          reminders++;
          await this.post(item, senderSession, supersededReminderText(item, new Date(now.getTime() + expireAfter).toISOString()), "message", now);
        } else if (now.getTime() >= Date.parse(postedAt) + expireAfter) due.push({ item, senderSession });
      } catch (error) { this.deps.onError?.(error); }
    }
    if (due.length > MASS_EXPIRY) {
      if (!this.massWarned) { this.massWarned = true; this.deps.onError?.(new Error(`${due.length} superseded messages are due to be closed at once; none is closed automatically`)); }
      return;
    }
    this.massWarned = false;
    for (const { item, senderSession } of due.slice(0, MAX_EXPIRIES_PER_ROUND)) {
      if (!this.deps.canWrite()) return;
      try {
        await expireSupersededMessage(this.deps.pool, item, expiredReason(item.supersededAt, now), now,
          { operationId: reminderId("expire-operation", item.projectId, item.messageId), eventId: reminderId("expire-event", item.projectId, item.messageId) });
      } catch (error) { this.deps.onError?.(error); }
    }
    await this.tellSenders(now);
  }
  /** Every message closed here is told to its sender once, from the record itself, so a failed post or a restart cannot lose the notice. */
  private async tellSenders(now: Date): Promise<void> {
    let sent = 0;
    for (const item of await listRecentlyExpired(this.deps.pool, now)) {
      if (sent >= MAX_REMINDERS_PER_ROUND || !this.deps.canWrite()) return;
      try {
        if (await reminderPostedAt(this.deps.pool, item.projectId, reminderId("closed-message", item.projectId, item.messageId)) !== null) continue;
        if ((this.retryAt.get(`closed:${item.messageId}`) ?? 0) > now.getTime()) continue;
        const senderSession = await readySessionOfActor(this.deps.pool, item.projectId, item.senderActorId);
        if (!senderSession) continue;
        sent++;
        await this.post(item, senderSession, supersededClosedText(item), "closed", now);
      } catch (error) { this.deps.onError?.(error); }
    }
  }
  private async post(item: SupersededWaiting, sessionId: string, text: string, purpose: "message" | "closed", now: Date): Promise<void> {
    const key = `${purpose}:${item.messageId}`;
    const id = purpose === "message" ? "message" : "closed-message";
    const result = await this.deps.post(item.projectId, sessionId, text, reminderId(id, item.projectId, item.messageId),
      reminderId(purpose === "message" ? "operation" : "closed-operation", item.projectId, item.messageId))
      .catch(error => ({ ok: false as const, reason: `POST_FAILED:${error instanceof Error ? error.message.slice(0, 120) : "unknown"}` }));
    if (!(result.ok || ("definitelyRejected" in result && result.definitelyRejected))) this.retryAt.set(key, now.getTime() + RETRY_AFTER_MS);
  }
}
