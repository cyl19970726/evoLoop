// The notice a group's assistant gets when the group is taken over, paused or handed back (features/groups/groupNotice.ts): which message it is,
// and what may be said from the service's record of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionMessageCommands } from "@evoloop/contracts/session-messages";
import { findNotice, noticeId, noticeStatus, told, type NoticeRecord, type SentRecord } from "../src/features/groups/groupNotice.ts";

const groupId = "7f3c9a1e-52d4-4b0a-9c6d-2e8b1f4a7c90";

test("the notice for one change of one group has one id, and each further try another", () => {
  assert.equal(noticeId(groupId, 2, 0), noticeId(groupId, 2, 0), "every page reads the same message");
  const ids = [noticeId(groupId, 2, 0), noticeId(groupId, 2, 1), noticeId(groupId, 3, 0), noticeId(groupId, 3, 1), groupId];
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(sessionMessageCommands[0].shape.messageId.safeParse(id).success, `${id} is a message id the service takes`);
});

test("only a message the assistant has had counts as told", () => {
  const record = (state: NoticeRecord["message"]["state"], over: Partial<NoticeRecord["message"]> = {}, processing: NoticeRecord["processing"] = null): NoticeRecord =>
    ({ message: { state, readReceipt: null, supersededAt: null, supersededConfirmedAt: null, ...over }, processing });
  assert.equal(noticeStatus(null), "none");
  assert.equal(noticeStatus(record("queued")), "waiting");
  assert.equal(noticeStatus(record("processing", {}, { state: "dispatching" })), "waiting", "on its way to the engine is not yet there");
  assert.equal(noticeStatus(record("processing", {}, { state: "running" })), "delivered");
  assert.equal(noticeStatus(record("processing")), "delivered");
  assert.equal(noticeStatus(record("replied")), "delivered");
  assert.equal(noticeStatus(record("completed_without_reply")), "delivered");
  assert.equal(noticeStatus(record("queued", { readReceipt: { actorId: "a", evidence: "e", at: "2026-11-10T03:00:00.000Z" } })), "delivered");
  assert.equal(noticeStatus(record("failed")), "lost");
  assert.equal(noticeStatus(record("cancelled")), "lost");
  // A turn that had started and then failed or was stopped may have read it: not the same as never sent.
  const started = { state: "failed" as const, nativeStartObservedAt: "2026-11-10T03:00:00.000Z" };
  assert.equal(noticeStatus(record("failed", {}, started)), "unsure");
  assert.equal(noticeStatus(record("cancelled", {}, started)), "unsure");
  assert.equal(noticeStatus(record("failed", {}, { state: "failed", nativeStartObservedAt: null })), "lost");
  assert.equal(noticeStatus(record("unknown")), "unsure");
  assert.equal(noticeStatus(record("queued", { supersededAt: "2026-11-10T03:00:00.000Z" })), "lost", "held back by a stop, it is not sent on its own");
  assert.equal(noticeStatus(record("queued", { supersededAt: "2026-11-10T03:00:00.000Z", supersededConfirmedAt: "2026-11-10T03:01:00.000Z" })), "waiting");
});

/** The messages kept by the service, by id, as findNotice reads them. */
function kept(...sent: [version: number, content: string, sessionId?: string][]) {
  const messages = new Map<string, SentRecord>(sent.map(([version, content, sessionId = "s1"]) => [noticeId(groupId, version, 0),
    { message: { state: "replied", readReceipt: null, supersededAt: null, supersededConfirmedAt: null, content, target: { kind: "owned", sessionId } }, processing: null }]));
  return async (id: string) => messages.get(id) ?? null;
}
const at = (version: number, state: "active" | "trial" | "human" | "paused", sessionId = "s1") => ({ id: groupId, version, state, sessionId });
const said = async (group: ReturnType<typeof at>, read: ReturnType<typeof kept>) => {
  const notice = await findNotice(group, read);
  return notice && [notice.kind, notice.record?.message.content ?? null];
};

test("a change of the group's settings moves its version, not what its assistant was told", async () => {
  // Taken over at 2, renamed at 3: the notice of 2 still stands.
  assert.deepEqual(await said(at(3, "human"), kept([2, told.take])), ["hold", told.take]);
  // Handed back at 3 and told, then changed again: nothing is owed.
  assert.deepEqual(await said(at(4, "active"), kept([2, told.take], [3, told.back])), ["back", told.back]);
  // Taken over, changed, handed back, and the hand-back never sent: it is owed.
  assert.deepEqual(await said(at(4, "trial"), kept([2, told.take])), ["back", null]);
  // Taken over again with no notice this time (from the command line): the old hand-back is not a notice of this takeover.
  assert.deepEqual(await said(at(4, "paused"), kept([2, told.take], [3, told.back])), ["hold", null]);
  // A group nobody was ever told about has nothing to say.
  assert.equal(await said(at(9, "active"), kept()), null);
});

test("only the session that serves the group now counts as told", async () => {
  assert.deepEqual(await said(at(3, "human", "s2"), kept([2, told.take, "s1"])), ["hold", null]);
  assert.equal(await said(at(3, "active", "s2"), kept([2, told.take, "s1"])), null);
});

test("a further try is numbered after the ones already kept for this version", async () => {
  const none = await findNotice(at(2, "human"), kept());
  assert.equal(none?.next, 0);
  const one = await findNotice(at(2, "human"), kept([2, told.take]));
  assert.equal(one?.next, 1);
});
