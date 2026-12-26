import assert from "node:assert/strict";
import test from "node:test";
import { DomainError } from "@evoloop/contracts/ports";
import { leaderHas, onceToLeader, type LeaderTold } from "../src/leader-word.ts";

/**
 * The Leader's Session as core sees it (packages/core/src/index.ts, session-messages): an operation is bound to its sender and its whole command,
 * answers again as it did and throws for any other command; a message id is taken once, which is looked at before the Session's state.
 */
function world() {
  const state = { leader: "leader" as string | null, sender: "sender", ready: true, closes: false, breaks: null as Error | null, forbidden: false, passing: false, looked: 0 };
  const operations = new Map<string, { command: string; answer: LeaderTold }>(), messages = new Map<string, { to: string; content: string }>(), notes: string[] = [];
  const target = async () => state.leader ? { sessionId: state.leader, senderActorId: state.sender } : undefined, id = (kind: string, ...parts: string[]) => [kind, ...parts].join("|");
  const teller = () => onceToLeader({
    target,
    ready: async () => { state.looked++; if (state.breaks) throw state.breaks; return state.ready; },
    post: async (projectId, target, content, messageId, operationId) => {
      const command = JSON.stringify([projectId, target.senderActorId, target.sessionId, content, messageId]), prior = operations.get(operationId);
      if (state.passing) return { ok: false, reason: "BUSY" };
      if (state.forbidden) throw new DomainError("FORBIDDEN", "not granted");
      if (prior && prior.command !== command) throw new DomainError("OPERATION_REUSED", "Operation ID was used for a different command");
      if (prior) return prior.answer;
      const code = messages.has(messageId) ? "ALREADY_EXISTS" : state.closes ? "SESSION_NOT_READY" : null;
      const answer: LeaderTold = code ? { ok: false, definitelyRejected: true, reason: `MESSAGE_POST_REJECTED:${code}` } : { ok: true };
      operations.set(operationId, { command, answer });
      if (answer.ok) messages.set(messageId, { to: target.sessionId, content });
      return answer;
    },
    id,
    note: words => { notes.push(words); },
  });
  const got = (session: string) => [...messages.values()].filter(item => item.to === session).length;
  const has = leaderHas({ target, id, message: async (_, messageId) => { if (state.breaks) throw state.breaks; return messages.get(messageId); } });
  return { state, operations, messages, notes, teller, got, has };
}
const rounds = async (tell: ReturnType<ReturnType<typeof world>["teller"]>, times: number, words = "words") => { for (let i = 0; i < times; i++) await tell("p", "quota", words); };

test("a Leader Session that is not ready: nothing is posted or kept on record, it is noted once, and it hears of it once when it is ready", async () => {
  const w = world(), tell = w.teller();
  w.state.ready = false;
  await rounds(tell, 5);
  assert.deepEqual([w.state.looked, w.operations.size, w.messages.size, w.notes.length], [5, 0, 0, 1]);
  assert.match(w.notes[0]!, /SESSION_NOT_READY/);
  w.state.ready = true;
  await rounds(tell, 5);
  assert.deepEqual([w.got("leader"), w.operations.size, w.notes.length], [1, 1, 1]);
});

test("a Session that closes between the look and the post is told later under a new operation, once, also after a restart", async () => {
  const w = world(), tell = w.teller();
  w.state.closes = true;
  await rounds(tell, 2);
  assert.deepEqual([w.operations.size, w.notes.length], [2, 1], "each refusal stays on record, so each try is a new one");
  w.state.closes = false;
  await rounds(w.teller(), 5); // the service was restarted: it counts from the beginning
  assert.equal(w.got("leader"), 1);
  await rounds(w.teller(), 5);
  assert.equal(w.got("leader"), 1);
});

test("another Leader and a restart: the new one hears of it once, the old one not again, and nothing is thrown", async () => {
  for (const before of ["told", "refused"] as const) for (const restart of [true, false]) {
    const w = world();
    let tell = w.teller();
    w.state.closes = before === "refused";
    await rounds(tell, 2);
    w.state.closes = false; w.state.leader = "next";
    if (restart) tell = w.teller();
    await rounds(tell, 5);
    assert.deepEqual([w.got("leader"), w.got("next")], [before === "told" ? 1 : 0, 1], `${before}, restart ${restart}`);
  }
});

test("other words or another sender after a restart: the operation is taken, the message is still there once", async () => {
  for (const before of ["told", "refused"] as const) {
    const w = world();
    w.state.closes = before === "refused";
    await rounds(w.teller(), 2);
    w.state.closes = false; w.state.sender = "sender-2";
    await rounds(w.teller(), 5, "the same thing in other words");
    assert.equal(w.got("leader"), 1, before);
  }
});

test("without a Leader nobody is told; a refusal for good is noted once and not tried again; an error never gets out and is tried again", async () => {
  const w = world(), tell = w.teller();
  w.state.leader = null;
  await rounds(tell, 3);
  assert.equal(w.state.looked, 0);
  w.state.leader = "leader"; w.state.breaks = new Error("connection lost");
  await rounds(tell, 3);
  assert.deepEqual([w.state.looked, w.notes.length], [3, 1]);
  w.state.breaks = null;
  await rounds(tell, 3);
  assert.equal(w.got("leader"), 1);
  const other = world(), refused = other.teller();
  other.state.forbidden = true;
  await rounds(refused, 3);
  assert.deepEqual([other.state.looked, other.notes.length], [1, 1]);
  assert.match(other.notes[0]!, /FORBIDDEN; refused for good/);
});

test("it says whether he was told, and else whether there is anything left to wait for", async () => {
  const w = world(), tell = w.teller(), once = (tells = tell) => tells("p", "quota", "words");
  w.state.ready = false; assert.equal(await once(), "later", "not ready");
  w.state.ready = true; w.state.closes = true; assert.equal(await once(), "later", "closed just then");
  w.state.closes = false; w.state.breaks = new Error("connection lost"); assert.equal(await once(), "later", "an error");
  w.state.breaks = null; w.state.passing = true; assert.equal(await once(), "later", "refused, but not for good"); w.state.passing = false; assert.equal(await once(), "told"); assert.equal(await once(), "told", "told before");
  const again = w.teller(); assert.equal(await once(again), "later", "after a restart the refusal from before is read first"); assert.equal(await once(again), "told"); assert.equal(w.got("leader"), 1);
  const reworded = w.teller(), other = () => reworded("p", "quota", "other words");
  for (const operation of ["refused", "told"]) assert.equal(await other(), "later", `the one that was ${operation} is bound to the first words`);
  assert.equal(await other(), "told", "it is there already"); assert.equal(w.got("leader"), 1);
  w.state.leader = null; assert.equal(await once(), "never", "nobody to tell");
  const strict = world(); strict.state.forbidden = true; const refused = strict.teller();
  for (const when of ["refused for good", "refused before"]) assert.equal(await refused("p", "quota", "words"), "never", when);
});

test("whether the Leader has it is asked of what is there: after a restart as well, and of the one there is now", async () => {
  const w = world(), has = () => w.has("p", "quota");
  assert.equal(await has(), false); await rounds(w.teller(), 1); assert.equal(await has(), true); assert.equal(await w.has("p", "another thing"), false);
  w.state.breaks = new Error("connection lost"); assert.equal(await has(), false, "not known"); w.state.breaks = null;
  w.state.leader = "next"; assert.equal(await has(), false); w.state.leader = null; assert.equal(await has(), false);
});
