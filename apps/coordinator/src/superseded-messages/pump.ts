// A queued message that a Run stop superseded is not delivered until its sender confirms or cancels it (migration 079). Nobody was told, so such
// messages stayed "waiting for the sender" for hours (message d0eb868b, 12-19 19:45 to 12-20 08:27). This pump does two things:
//   1. tells the sender at once, as a queued system message to the sender's own ready Session (fixed ids: a restart replays, never repeats);
//   2. when nobody has dealt with it after `expireAfterMs`, closes it as superseded: state cancelled, the mark and the reason kept.
import { createHash } from "node:crypto";
import { expireSupersededMessage, listSupersededWaiting, readySessionOfActor, type SupersededPool, type SupersededWaiting }
  from "@evoloop/adapter-postgres/superseded-messages";
import type { AttentionPostResult } from "../session-attention/pump.js";

export const SUPERSEDED_EXPIRE_AFTER_MS = 2 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 10 * 60 * 1000;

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
  /** Messages already reminded in this process, and when a failed reminder may be tried again. */
  private readonly reminded = new Set<string>();
  private readonly retryAt = new Map<string, number>();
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
    for (const item of await listSupersededWaiting(this.deps.pool)) {
      if (!this.deps.canWrite()) return;
      try {
        const expiresAt = new Date(Date.parse(item.supersededAt) + expireAfter);
        if (now.getTime() >= expiresAt.getTime()) {
          await expireSupersededMessage(this.deps.pool, item, expiredReason(item.supersededAt, now), now);
          this.reminded.delete(item.messageId); this.retryAt.delete(item.messageId);
          continue;
        }
        await this.remind(item, expiresAt, now);
      } catch (error) { this.deps.onError?.(error); }
    }
  }
  private async remind(item: SupersededWaiting, expiresAt: Date, now: Date): Promise<void> {
    if (this.reminded.has(item.messageId) || (this.retryAt.get(item.messageId) ?? 0) > now.getTime()) return;
    const sessionId = await readySessionOfActor(this.deps.pool, item.projectId, item.senderActorId);
    // A sender with no Session of its own (a person, a system notifier) cannot be told here; the message is still closed when its time runs out.
    if (!sessionId) { this.reminded.add(item.messageId); return; }
    const result = await this.deps.post(item.projectId, sessionId, supersededReminderText(item, expiresAt.toISOString()),
      reminderId("message", item.projectId, item.messageId), reminderId("operation", item.projectId, item.messageId))
      .catch(error => ({ ok: false as const, reason: `POST_FAILED:${error instanceof Error ? error.message.slice(0, 120) : "unknown"}` }));
    if (result.ok || ("definitelyRejected" in result && result.definitelyRejected)) this.reminded.add(item.messageId);
    else this.retryAt.set(item.messageId, now.getTime() + RETRY_AFTER_MS);
  }
}
