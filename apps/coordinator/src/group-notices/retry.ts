// The Leader posts one group's copy of a notice again (docs/architecture/group-assistant-harness.md §5.8). Nothing is posted again on its own:
// this is the Leader's decision, and it never makes two copies that both could be relayed into the group.
import { randomUUID } from "node:crypto";
import { GroupNoticeConflict, noticeUuid, type PgGroupNotices } from "@evoloop/adapter-postgres/group-notice";
import type { Principal } from "@evoloop/contracts";
import type { WorkflowService } from "@evoloop/core";
import { AUTHOR_GONE } from "./pump.js";

export type RetryStore = Pick<PgGroupNotices, "copy" | "retry" | "repost">;
export interface RetryDeps {
  store: RetryStore;
  /** The notice's author read again from the identity file: a copy is posted, and a waiting one cancelled, as its author. */
  author(projectId: string, actorId: string): Promise<Principal | null>;
  /** Cancel the earlier copy, still waiting in its Session, as the notice's author (only a message's sender may cancel it). */
  cancel(projectId: string, authorActorId: string, messageId: string, expectedVersion: number, reason: string): Promise<{ ok: boolean; code?: string }>;
  now(): string;
}

/** The cancel step through the real `session.message.cancel`, as the notice's author read again from the identity file. */
export function cancelAsAuthor(workflow: Pick<WorkflowService, "execute">, author: (projectId: string, actorId: string) => Promise<Principal | null>): RetryDeps["cancel"] {
  return async (projectId, actorId, messageId, expectedVersion, reason) => {
    const sender = await author(projectId, actorId);
    if (!sender) return { ok: false, code: "AUTHOR_UNAVAILABLE" };
    const result = await workflow.execute(sender, { type: "session.message.cancel", projectId, operationId: randomUUID(), messageId, expectedVersion, reason });
    return result.status === "rejected" ? { ok: false, code: result.code } : { ok: true };
  };
}

/**
 * Post one group's copy again:
 * - refused: delivered again (the same message id, a new operation);
 * - still waiting to be posted: refused, nothing to do yet;
 * - delivered and still in hand on its Session (processing): refused, wait until it is done;
 * - delivered and relayed into the group: refused unless `again`;
 * - delivered and still waiting there (queued): that message is cancelled first, as its author;
 * - then posted to the group's Session at the time under a new message id and a new operation, the earlier copy kept.
 */
export async function retryNoticeCopy(deps: RetryDeps, projectId: string, noticeId: string, groupId: string, again: boolean): Promise<void> {
  const copy = await deps.store.copy(noticeId, groupId);
  if (!copy) throw new GroupNoticeConflict("NOTICE_COPY_NOT_FOUND", "This notice was not written to this group");
  if (!await deps.author(projectId, copy.authorActorId)) throw new GroupNoticeConflict("NOTICE_AUTHOR_GONE", AUTHOR_GONE);
  if (copy.refusal) { await deps.store.retry(noticeId, groupId); return; }
  if (!copy.deliveredAt) throw new GroupNoticeConflict("NOTICE_COPY_WAITING", "This copy is still waiting to be delivered: nothing to post again yet");
  if (copy.messageState === "processing" || copy.messageState === "unknown")
    throw new GroupNoticeConflict("NOTICE_COPY_IN_PROGRESS", "旧会话还在处理这条通知，等它结束再补发");
  if (copy.inGroup && !again)
    throw new GroupNoticeConflict("NOTICE_COPY_RELAYED", "这条通知已经转进群里；确实要再发一次，加 --again");
  if (copy.mayBeInGroup && !again)
    throw new GroupNoticeConflict("NOTICE_COPY_RELAYED", "这条通知可能已经发进群了（转发时发送结果没回来）；先核对群里，确实没发出再加 --again");
  let state = copy.messageState;
  if ((state === "queued" || state === "manual_pending") && copy.messageVersion !== null) {
    const cancelled = await deps.cancel(projectId, copy.authorActorId, copy.messageId, copy.messageVersion, "统筹补发这条群通知：旧的一条撤掉，发给群现在的会话");
    if (!cancelled.ok) throw new GroupNoticeConflict("NOTICE_COPY_IN_PROGRESS", `旧的一条没能撤掉（${cancelled.code ?? "refused"}），可能已经开始处理；等它结束再补发`);
    state = "cancelled";
  }
  const reposted = await deps.store.repost(noticeId, groupId, copy.messageId, noticeUuid(projectId, noticeId, groupId, "message", String(copy.earlier + 1)), state, deps.now());
  if (!reposted) throw new GroupNoticeConflict("NOTICE_COPY_IN_PROGRESS", "This copy changed meanwhile: look again before posting it again");
}
