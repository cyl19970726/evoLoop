// The notice a group's assistant gets when the group is taken over, paused or handed back (features/groups/groupNotice.ts): which message it is,
// and what may be said from the service's record of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { noticeId, noticeStatus, type NoticeRecord } from "../src/features/groups/groupNotice.ts";

const groupId = "7f3c9a1e-52d4-4b0a-9c6d-2e8b1f4a7c90";

test("the notice for one change of one group has one id, and each further try another", () => {
  assert.equal(noticeId(groupId, 2, 0), noticeId(groupId, 2, 0), "every page reads the same message");
  const ids = [noticeId(groupId, 2, 0), noticeId(groupId, 2, 1), noticeId(groupId, 3, 0), noticeId(groupId, 3, 1), groupId];
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(z.uuid().safeParse(id).success, `${id} is a message id the service takes`);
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
  assert.equal(noticeStatus(record("unknown")), "unsure");
  assert.equal(noticeStatus(record("queued", { supersededAt: "2026-11-10T03:00:00.000Z" })), "lost", "held back by a stop, it is not sent on its own");
  assert.equal(noticeStatus(record("queued", { supersededAt: "2026-11-10T03:00:00.000Z", supersededConfirmedAt: "2026-11-10T03:01:00.000Z" })), "waiting");
});
