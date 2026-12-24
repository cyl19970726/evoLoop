import type { Transaction } from "@evoloop/contracts/ports";

/** Why a confirmation request that never reached its Session is dropped; the reason is saved on the message. */
export const ATTEMPT_SUPERSEDED = "SESSION_LINE_ATTEMPT_SUPERSEDED: 上一尝试的执行确认请求未送达，恢复后重新请求";
export const ENTRY_WITHDRAWN = "SESSION_LINE_ENTRY_WITHDRAWN: 队伍项已撤下，未送达的执行确认请求不再送出";

/**
 * Cancel a line entry's own confirmation request while it is still queued for that Session. A request that already left the queue
 * is left alone. Runs in the caller's transaction, so the entry and its request change together.
 */
export async function cancelQueuedRequest(tx: Transaction, messageId: string | null, sessionId: string, reason: string, now: string):
  Promise<{ messageId: string; reason: string } | null> {
  const pending = messageId ? await tx.sessionMessages?.getSessionMessage(messageId) : null;
  if (pending?.state !== "queued" || pending.target.kind !== "owned" || pending.target.sessionId !== sessionId) return null;
  await tx.sessionMessages!.updateSessionMessage({ ...pending, state: "cancelled", blockedReason: reason,
    version: pending.version + 1, updatedAt: now }, pending.version);
  return { messageId: pending.id, reason };
}
