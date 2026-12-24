// One notice to several groups (docs/architecture/group-assistant-harness.md §5.8): delivers each group's copy to that group's assistant, once,
// through the real `session.message.post`, as the notice's author. Nothing reaches a group from here: the assistant relays it through the send
// gate itself. It runs on its own, whether or not the group harness is configured for the project.
import type { Principal } from "@evoloop/contracts";
import type { WaitingGroupNoticeDelivery } from "@evoloop/adapter-postgres/group-notice";
import { noticeUuid } from "@evoloop/adapter-postgres/group-notice";
import { DomainError } from "@evoloop/contracts/ports";

/** Refusals core throws that may pass on their own: tried again, as an unexpected error. */
const PASSING = new Set(["UNAVAILABLE", "VERSION_CONFLICT", "CONFLICT", "RUNTIME_UNAVAILABLE"]);
/**
 * Core refuses some posts by throwing rather than with a rejected result (an identity not allowed that Session, say): that is the same
 * refusal for good, recorded as one, not counted towards giving up as an error five times.
 */
function thrownRefusal(error: unknown): { ok: false; notReady?: boolean; definitelyRejected: true; reason: string } {
  if (error instanceof DomainError && !PASSING.has(error.code)) return { ok: false, definitelyRejected: true, reason: `MESSAGE_POST_REJECTED:${error.code}` };
  throw error;
}

export interface GroupNoticeStore {
  waiting(limit?: number): Promise<WaitingGroupNoticeDelivery[]>;
  markPosted(noticeId: string, groupId: string, sessionId: string, at: string): Promise<void>;
  markRefused(noticeId: string, groupId: string, refusal: string, at: string): Promise<void>;
  countNotReady(noticeId: string, groupId: string): Promise<void>;
  countFailure(noticeId: string, groupId: string, reason: string, at: string): Promise<boolean>;
  postedTo(messageId: string): Promise<string | null>;
  noteLeftUnhandled(at: string): Promise<number>;
  untold(): Promise<Array<{ noticeId: string; groupId: string; groupLabel: string | null; refusal: string | null; leftUnhandled: boolean; authorActorId: string; text: string;
    toldCount: number; toldTries: number }>>;
  markTold(noticeId: string, groupId: string, at: string): Promise<void>;
  countToldTry(noticeId: string, groupId: string): Promise<void>;
}
export interface GroupNoticeDeps {
  canWrite(): boolean;
  /** The projects with a delivery waiting. */
  projects(): Promise<string[]>;
  store(projectId: string): GroupNoticeStore;
  /** The author's identity in the project, from the identity file; null: gone. */
  principal(projectId: string, actorId: string): Promise<Principal | null>;
  post(sender: Principal, projectId: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<{ ok: boolean; definitelyRejected?: boolean; reason?: string }>;
  /** Tell the Leader (its notice Session) once that a copy will not arrive; null: no Leader notice target is configured for the project. */
  /**
   * Post to the project's Leader notice Session; null when the project has none. `notReady`: that Session was not ready, checked before
   * posting, so nothing was posted and no operation is on record; told in a later round.
   */
  tellLeader?(projectId: string, content: string, messageId: string, operationId: string): Promise<{ ok: boolean; notReady?: boolean; definitelyRejected?: boolean; reason?: string } | null>;
  now(): string;
  onError(error: unknown, context: string): void;
}

/** What the Leader is told, in the notice that a copy will not arrive and at a retry, when the notice's author is gone. */
export const AUTHOR_GONE = "写通知的身份已经不在，补不了，请另写一条";

const REASONS: Record<string, string> = {
  GROUP_RETIRED: "这个群已经退役", AUTHOR_UNAVAILABLE: "写通知的人已经不在身份文件里",
};
/** What the Leader is told when one group's copy will not arrive, or was left unhandled on a Session the group has left. */
export function undeliveredText(copy: { groupId: string; groupLabel: string | null; refusal: string | null; noticeId: string; text: string }): string {
  const group = `「${copy.groupLabel ?? copy.groupId}」`;
  const words = Array.from(copy.text.replace(/\s+/g, " ").trim());
  const start = `通知开头：${words.slice(0, 40).join("")}${words.length > 40 ? "…" : ""}`;
  if (copy.refusal === null)
    return [`${group}换了群助手会话：通知送到的是旧会话，旧会话还没处理。系统不会自己重发（旧的那条可能还排着或正在处理，两边都会往群里转）。`, start,
      `要发给新会话就用 evoloop group notice-retry ${copy.noticeId} --group ${copy.groupId}：旧的还排着会先撤掉；旧会话正在处理时会被拒绝，等它处理完再说。`].join("\n");
  const why = REASONS[copy.refusal] ?? (copy.refusal.startsWith("ERROR:") ? `连续出错五次（${copy.refusal.slice(6)}），已经放弃` : `被拒绝（${copy.refusal}）`);
  const next = copy.refusal === "AUTHOR_UNAVAILABLE" ? `${AUTHOR_GONE}。` : `要补就用 evoloop group notice-retry ${copy.noticeId} --group ${copy.groupId}；先看看原因有没有变。`;
  return [`通知没送到${group}的群助手：${why}。`, start, next].join("\n");
}

/** The words the assistant gets: the notice as the author wrote it, then how to relay it. */
export function groupNoticeText(delivery: Pick<WaitingGroupNoticeDelivery, "noticeId" | "groupId" | "authorActorId" | "text">): string {
  return [`${delivery.authorActorId} 发给几个群的通知：`, "", delivery.text, "",
    `要不要转到群里、怎么说，由你决定；要转，就用 evoloop group send --group ${delivery.groupId} --for-notice ${delivery.noticeId} --operation <键> --text <要发的话>，经发送闸门，这样记得到是哪条通知发进了群。一条最多 2000 字，要分几段发的，第二段起每段加 --again（不然会被当成重复转发拦下）。`].join("\n");
}

export class GroupNoticePump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  constructor(private readonly deps: GroupNoticeDeps, private readonly pollMs = 15_000) {}
  start(): void { if (this.timer) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.round().catch(error => this.deps.onError(error, "round")).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async round(): Promise<void> {
    if (!this.deps.canWrite()) return;
    for (const projectId of await this.deps.projects()) {
      try { await this.deliver(projectId); } catch (error) { this.deps.onError(error, `deliver ${projectId}`); }
    }
  }

  /**
   * Post each waiting delivery of the project to its group's Session now, as the notice's author. A Session that is not ready is not posted to;
   * one refused as not ready is posted again later under a new operation (the refused one stays on record); a retired group, a refusal for good
   * and a gone author are kept as the reason; an unexpected error is this delivery's own (given up after five) and never holds back the others.
   */
  async deliver(projectId: string): Promise<void> {
    const store = this.deps.store(projectId);
    // A copy delivered to a Session the group has since left, not handled there, is only noted (and told to the Leader): never posted again on
    // its own, since the old message may still be waiting or in hand there.
    await store.noteLeftUnhandled(this.deps.now());
    for (const delivery of await store.waiting()) {
      if (!this.deps.canWrite()) return;
      const now = this.deps.now();
      // Posted before, its answer lost: it was delivered there, whatever the group's Session is now.
      const already = await store.postedTo(delivery.messageId);
      if (already) { await store.markPosted(delivery.noticeId, delivery.groupId, already, now); continue; }
      if (!delivery.currentSessionId) { await store.markRefused(delivery.noticeId, delivery.groupId, "GROUP_RETIRED", now); continue; }
      if (!delivery.ready) continue;
      try {
        const sender = await this.deps.principal(projectId, delivery.authorActorId);
        if (!sender) { await store.markRefused(delivery.noticeId, delivery.groupId, "AUTHOR_UNAVAILABLE", now); continue; }
        const operationId = noticeUuid(projectId, delivery.noticeId, delivery.groupId, "operation", String(delivery.attempts));
        const posted = await this.deps.post(sender, projectId, delivery.currentSessionId, groupNoticeText(delivery), delivery.messageId, operationId).catch(thrownRefusal);
        if (posted.ok) await store.markPosted(delivery.noticeId, delivery.groupId, delivery.currentSessionId, now);
        else if (/SESSION_NOT_READY/.test(posted.reason ?? "")) await store.countNotReady(delivery.noticeId, delivery.groupId);
        else if (posted.definitelyRejected) await store.markRefused(delivery.noticeId, delivery.groupId, posted.reason ?? "REFUSED", now);
        else await store.countFailure(delivery.noticeId, delivery.groupId, posted.reason ?? "NOT_POSTED", now);
      } catch (error) {
        this.deps.onError(error, `group notice ${delivery.noticeId} ${delivery.groupId}`);
        await store.countFailure(delivery.noticeId, delivery.groupId, `ERROR:${error instanceof Error ? (error as { code?: string }).code ?? error.name : "unknown"}`, now);
      }
    }
    await this.tell(projectId, store);
  }

  /**
   * Each copy that will not arrive, or was left unhandled, is told to the Leader once: each telling its own message id (a copy retried and
   * failing again is told again), each try its own operation. A Leader Session that is not ready is not "told": tried again later, under a new
   * operation (the refused one stays on record). Another refusal for good is not retried.
   */
  private async tell(projectId: string, store: GroupNoticeStore): Promise<void> {
    if (!this.deps.tellLeader) return;
    for (const copy of await store.untold()) {
      if (!this.deps.canWrite()) return;
      const round = String(copy.toldCount);
      try {
        const told = await this.deps.tellLeader(projectId, undeliveredText(copy), noticeUuid(projectId, copy.noticeId, copy.groupId, "told", round, "message"),
          noticeUuid(projectId, copy.noticeId, copy.groupId, "told", round, "operation", String(copy.toldTries))).catch(thrownRefusal);
        if (told === null) return;   // no Leader notice target: nothing to tell to
        if (told.notReady) return;   // nothing posted; the Leader's Session is looked at again next round
        if (told.ok) await store.markTold(copy.noticeId, copy.groupId, this.deps.now());
        else if (/SESSION_NOT_READY/.test(told.reason ?? "")) await store.countToldTry(copy.noticeId, copy.groupId);
        else if (told.definitelyRejected) {
          this.deps.onError(new Error(told.reason ?? "REFUSED"), `tell the Leader ${copy.noticeId} ${copy.groupId}`);
          await store.markTold(copy.noticeId, copy.groupId, this.deps.now());
        }
      } catch (error) { this.deps.onError(error, `tell the Leader ${copy.noticeId} ${copy.groupId}`); }
    }
  }
}
