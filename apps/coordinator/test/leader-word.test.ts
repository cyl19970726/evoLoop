import assert from "node:assert/strict";
import test from "node:test";
import { leaderWord, onceToLeader, type LeaderTold } from "../src/leader-word.ts";

/** The Leader's Session as the service sees it: a message id is kept once, a refused operation is answered the same way for ever. */
function world() {
  const state = { target: true, ready: true, closes: false, refuse: null as string | null, looked: 0 };
  const operations = new Map<string, LeaderTold>(), messages = new Map<string, string>();
  const say = leaderWord({
    target: async () => state.target ? { sessionId: "leader", senderActorId: "sender" } : undefined,
    ready: async () => { state.looked++; return state.ready; },
    post: async (_projectId, target, content, messageId, operationId) => {
      assert.equal(target.sessionId, "leader");
      const known = operations.get(operationId);
      if (known) return known;
      const code = state.closes ? "SESSION_NOT_READY" : state.refuse ?? (messages.has(messageId) ? "MESSAGE_EXISTS" : null);
      const told: LeaderTold = code ? { ok: false, definitelyRejected: true, reason: `MESSAGE_POST_REJECTED:${code}` } : { ok: true };
      operations.set(operationId, told);
      if (told.ok) messages.set(messageId, content);
      return told;
    },
  });
  const teller = () => onceToLeader(say, (kind, ...parts) => [kind, ...parts].join("|"));
  return { state, operations, messages, teller };
}

test("a Leader Session that is not ready is not told: nothing is posted or kept on record, and it hears of it once when it is ready", async () => {
  const w = world(), tell = w.teller();
  w.state.ready = false;
  for (let round = 0; round < 5; round++) assert.equal(await tell("p", "quota", "words"), false);
  assert.deepEqual([w.state.looked, w.operations.size, w.messages.size], [5, 0, 0]);
  w.state.ready = true;
  assert.equal(await tell("p", "quota", "words"), true);
  assert.deepEqual([...w.messages.values()], ["words"]);
});

test("a Session that closes between the look and the post is told later under a new operation, once, also after a restart", async () => {
  const w = world(), tell = w.teller();
  w.state.closes = true;
  assert.equal(await tell("p", "quota", "words"), false);
  assert.equal(await tell("p", "quota", "words"), false);
  assert.equal(w.operations.size, 2, "the refused one stays on record, so each try is a new one");
  w.state.closes = false;
  const again = w.teller(); // the service was restarted: it counts from the beginning
  const rounds: boolean[] = [];
  while (!rounds.at(-1) && rounds.length < 5) rounds.push(await again("p", "quota", "words"));
  assert.deepEqual(rounds, [false, false, true]);
  assert.equal(w.messages.size, 1);
  assert.equal(await w.teller()("p", "quota", "words"), false, "an old refusal is answered as it was");
  assert.equal(w.messages.size, 1, "and no second message comes of it");
});

test("without a Leader nobody was told; another refusal is for good", async () => {
  const w = world(), tell = w.teller();
  w.state.target = false;
  assert.equal(await tell("p", "quota", "words"), false);
  w.state.target = true; w.state.refuse = "FORBIDDEN";
  assert.equal(await tell("p", "quota", "words"), true);
  assert.equal(w.messages.size, 0);
});
