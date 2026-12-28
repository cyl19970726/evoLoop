// Two refusals an agent has to get past by itself: they say, in the words of the person reading, what is in the way and what goes through.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import { applySessionAssignment } from "../src/session-assignments/index.ts";
import { applySessionMessage } from "../src/session-messages/index.ts";

const projectId = randomUUID(), taskId = randomUUID(), sessionId = randomUUID(), other = randomUUID(), docs = randomUUID(), dev = randomUUID();
const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
const refused = async (run: Promise<unknown>) => {
  const error = await run.then(() => assert.fail("was not refused"), (value: unknown) => value);
  assert.ok(error instanceof DomainError, String(error));
  return { code: error.code, words: error.message };
};

test("a Task of another Role is not assigned: whose it is, whose the Session is, and the steps that make it go through", async () => {
  const titles: Record<string, string> = { [docs]: "写文档", [dev]: "写代码" };
  const assign = (owner: string, state: string) => refused(applySessionAssignment({ principal: lead, now: "2026-12-28T00:00:00Z",
    command: { type: "task.assignment.set", projectId, operationId: randomUUID(), taskId, expectedTaskVersion: 1, expectedVersion: 0,
      target: { kind: "owned", sessionId }, recipientActorId: null, reason: "派活" },
    tx: { getTask: async () => ({ projectId, id: taskId, version: 1, owner, state }), getRuntimeSession: async () => ({ projectId, id: sessionId, roleId: dev, state: "ready" }),
      // The column is a UUID: asked for anything else, the database refuses and the whole transaction is lost.
      getRole: async (id: string) => { assert.match(id, /^[0-9a-f-]{36}$/); return titles[id] ? { id, proposal: { title: titles[id] } } : null; },
      sessionAssignments: { getTaskSessionAssignment: async () => null } } as unknown as Transaction }));

  const begun = await assign(docs, "in_progress");
  assert.equal(begun.code, "ROLE_MISMATCH");
  assert.ok(begun.words.includes("写文档") && begun.words.includes("写代码"), begun.words);
  // In the order they have to be done, with what to write as the owner.
  assert.match(begun.words, new RegExp(`task\\.reopen.*task\\.update.*owner.*${dev}.*task\\.start.*再派`));
  assert.match(begun.words, /已经交付.*别退/, "put back, what was handed in no longer counts");
  const waiting = await assign(docs, "todo");
  assert.doesNotMatch(waiting.words, /task\.reopen/, "it is not begun: nothing to put back"); assert.match(waiting.words, /task\.update.*task\.start.*再派/);
  // The owner may be any words, and a Role that is not there.
  assert.match((await assign("开发甲", "in_progress")).words, /“开发甲”/);
  assert.ok((await assign(other, "in_progress")).words.includes(other));
});

test("a reply to a message somebody else got is not sent: which ones can be named, and how to send it", async () => {
  const asked = randomUUID(), mine = randomUUID();
  const to: Record<string, string> = { [asked]: sessionId, [mine]: other };
  let sent = 0;
  const post = (replyToMessageId: string) => applySessionMessage({ getRuntimeSession: async () => ({ projectId, id: other, roleId: dev, state: "ready", nativeThreadId: "thread", nativeSessionId: "native" }), sessionMessages: {
    getSessionMessage: async (id: string) => to[id] ? { id, target: { kind: "owned", sessionId: to[id] } } : null, insertSessionMessage: async () => { sent++; } } } as unknown as Transaction,
  lead, { type: "session.message.post", projectId, operationId: randomUUID(), messageId: randomUUID(), target: { kind: "owned", sessionId: other }, content: "做完了", replyToMessageId }, "2026-12-28T00:00:00Z");
  const answer = await refused(post(asked));
  assert.equal(answer.code, "REPLY_TARGET_MISMATCH"); assert.equal(sent, 0);
  assert.match(answer.words, /没发出/); assert.match(answer.words, /发给同一个会话/); assert.match(answer.words, /去掉 --reply-to.*再发一次/); assert.ok(answer.words.includes(asked));
  await post(mine); assert.equal(sent, 1, "one that went to the same Session can be named, as before");
});
