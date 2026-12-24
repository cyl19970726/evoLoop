// One notice to several groups (docs/architecture/group-assistant-harness.md §5.8): delivers each group's copy to that group's assistant, once,
// through the real `session.message.post`, as the notice's author. Nothing reaches a group from here: the assistant relays it through the send
// gate itself. It runs on its own, whether or not the group harness is configured for the project.
import type { Principal } from "@evoloop/contracts";
import type { WaitingGroupNoticeDelivery } from "@evoloop/adapter-postgres/group-notice";
import { noticeUuid } from "@evoloop/adapter-postgres/group-notice";

export interface GroupNoticeStore {
  waiting(limit?: number): Promise<WaitingGroupNoticeDelivery[]>;
  markPosted(noticeId: string, groupId: string, sessionId: string, at: string): Promise<void>;
  markRefused(noticeId: string, groupId: string, refusal: string, at: string): Promise<void>;
  countNotReady(noticeId: string, groupId: string): Promise<void>;
  countFailure(noticeId: string, groupId: string, reason: string, at: string): Promise<boolean>;
}
export interface GroupNoticeDeps {
  canWrite(): boolean;
  /** The projects with a delivery waiting. */
  projects(): Promise<string[]>;
  store(projectId: string): GroupNoticeStore;
  /** The author's identity in the project, from the identity file; null: gone. */
  principal(projectId: string, actorId: string): Promise<Principal | null>;
  post(sender: Principal, projectId: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<{ ok: boolean; definitelyRejected?: boolean; reason?: string }>;
  now(): string;
  onError(error: unknown, context: string): void;
}

/** The words the assistant gets: the notice as the author wrote it, then how to relay it. */
export function groupNoticeText(delivery: Pick<WaitingGroupNoticeDelivery, "noticeId" | "groupId" | "authorActorId" | "text">): string {
  return [`${delivery.authorActorId} 发给几个群的通知：`, "", delivery.text, "",
    `要不要转到群里、怎么说，由你决定；要转，就用 evoloop group send --group ${delivery.groupId} --for-notice ${delivery.noticeId} --operation <键> --text <要发的话>，经发送闸门，这样记得到是哪条通知发进了群。`].join("\n");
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
    for (const delivery of await store.waiting()) {
      if (!this.deps.canWrite()) return;
      const now = this.deps.now();
      if (!delivery.currentSessionId) { await store.markRefused(delivery.noticeId, delivery.groupId, "GROUP_RETIRED", now); continue; }
      if (!delivery.ready) continue;
      try {
        const sender = await this.deps.principal(projectId, delivery.authorActorId);
        if (!sender) { await store.markRefused(delivery.noticeId, delivery.groupId, "AUTHOR_UNAVAILABLE", now); continue; }
        const operationId = noticeUuid(projectId, delivery.noticeId, delivery.groupId, "operation", String(delivery.attempts));
        const posted = await this.deps.post(sender, projectId, delivery.currentSessionId, groupNoticeText(delivery), delivery.messageId, operationId);
        if (posted.ok) await store.markPosted(delivery.noticeId, delivery.groupId, delivery.currentSessionId, now);
        else if (/SESSION_NOT_READY/.test(posted.reason ?? "")) await store.countNotReady(delivery.noticeId, delivery.groupId);
        else if (posted.definitelyRejected) await store.markRefused(delivery.noticeId, delivery.groupId, posted.reason ?? "REFUSED", now);
        else await store.countFailure(delivery.noticeId, delivery.groupId, posted.reason ?? "NOT_POSTED", now);
      } catch (error) {
        this.deps.onError(error, `group notice ${delivery.noticeId} ${delivery.groupId}`);
        await store.countFailure(delivery.noticeId, delivery.groupId, `ERROR:${error instanceof Error ? (error as { code?: string }).code ?? error.name : "unknown"}`, now);
      }
    }
  }
}
