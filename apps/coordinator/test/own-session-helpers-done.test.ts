// An own Session goes on by itself once its helpers are over (docs/architecture/own-sessions.md): when it does and when not, how often, and in what words.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "@evoloop/contracts";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import type { Transaction, UnitOfWork } from "@evoloop/contracts/ports";
import type { RuntimeHelper } from "@evoloop/contracts/runtime";
import type { SessionMessageRecord } from "@evoloop/contracts/session-messages";
import { GOES_ON, HelpersDone, helpersText, refuseSaidForHelpers, saidForHelpers, toTell } from "../src/own-sessions/helpers-done.js";
import { senderPreamble } from "../src/session-messages/sender.js";
import { messageEntry } from "../src/session-timeline/index.js";

const helper = (over: Partial<RuntimeHelper> = {}): RuntimeHelper => ({ id: "one", asked: "看小屏", state: "done", startedAt: 1_000, endedAt: 2_000, problem: null, unread: true, rested: false, runs: null, ...over });
const record = { projectId: "p", id: "o", seatId: "seat", sessionId: "s", state: "open", pullRequestMessageId: null, owner: "me", createdAt: "2026-01-01T00:00:00.000Z" } as unknown as OwnSessionRecord;

test("only once all are over, with one its model has not had before it, and none of those told to stop", () => {
  assert.equal(toTell([]), null); assert.equal(toTell([helper({ unread: false })]), null);
  assert.equal(toTell([helper(), helper({ id: "two", state: "working", endedAt: null, unread: false })]), null);
  assert.equal(toTell([helper(), helper({ id: "two", state: "stopped", rested: true })]), null, "whoever stopped it did not ask for more");
  assert.deepEqual(toTell([helper({ unread: false, rested: true }), helper({ id: "two", state: "failed" })])?.map(one => one.id), ["two"]);
});

test("what it is told: which came to something and which did not, and why; at the last time, to stop there", () => {
  const all = helpersText([helper(), helper({ asked: null })], false);
  assert.match(all, /2 个都交了/); assert.match(all, /^1\. 交了：看小屏$/m); assert.match(all, /^2\. 交了$/m); assert.doesNotMatch(all, /不要说成都成了|到头了/);
  const one = helpersText([helper(), helper({ state: "failed", asked: `核对\n${"长".repeat(200)}`, problem: "没有额度" }), helper({ state: "stopped" })], true);
  assert.match(one, /3 个里 1 个交了、2 个没做成/); assert.match(one, /^2\. 没办成：核对 长{57}…（原因：没有额度）$/m); assert.match(one, /^3\. 中途停了，没做完：看小屏$/m);
  assert.match(one, /没成的直说是哪个/); assert.match(one, /到头了/);
  assert.match(helpersText(Array.from({ length: 25 }, () => helper()), false), /还有 5 个没列/); assert.ok(helpersText(Array.from({ length: 500 }, () => helper({ asked: "长".repeat(400), state: "failed", problem: "因".repeat(400) })), true).length < 8_000);
});

type Facts = { state: string; session: string; gate: string | null; unfinished: number; unsent: number; turn: { state: string; stopped: boolean } | null; pullRequest: string | null };
function made(helpers: () => RuntimeHelper[], start: Partial<Facts> = {}) {
  const facts: Facts = { state: "open", session: "ready", gate: null, unfinished: 0, unsent: 0, turn: { state: "completed", stopped: false }, pullRequest: null, ...start };
  const posted: Array<{ projectId: string; messageId: string; operationId: string; content: string }> = [], asked: Array<string | null> = []; let atWork = false, nudged = 0, between = () => {}, refuses = false;
  const messages = () => posted.map(one => ({ projectId: one.projectId, id: one.messageId, operationId: one.operationId })).reverse(), others: ReturnType<typeof messages> = [];
  const tx = { getRuntimeSession: async () => ({ state: facts.session }), recovery: { getRecoveryGate: async () => facts.gate && { phase: facts.gate } },
    ownSessions: { get: async () => ({ ...record, state: facts.state, pullRequestMessageId: facts.pullRequest }), unfinishedTurns: async () => Array(facts.unfinished).fill({}), unsent: async () => Array(facts.unsent).fill({}),
      turnsSince: async () => facts.turn ? [facts.turn] : [], lastSaid: async () => "2026-01-02T00:00:00.000Z", messagesSince: async (_: string, at: string | null) => { asked.push(at); return [...others, ...messages()]; } } } as unknown as Transaction;
  const done = new HelpersDone({ uow: { read: async (_: string, action: (reader: unknown) => unknown) => action(tx) } as unknown as UnitOfWork, helpers, atWork: () => atWork, principal: async () => ({ actorId: "me" }) as Principal,
    post: async (_, command, guard) => { between(); await guard(tx); if (refuses) return { status: "rejected", operationId: "x", code: "FORBIDDEN", message: "no" }; posted.push(command as never); return { status: "applied", operationId: "x" } as never; }, nudge: () => { nudged += 1; } });
  return { look: () => done.look(record), leave: () => done.leave(record.sessionId), facts, posted, others, asked, nudged: () => nudged, busy: (now: boolean) => { atWork = now; }, meanwhile: (what: () => void) => { between = what; }, refuse: () => { refuses = true; } };
}

test("it says so once for the same helpers, as a message known for the service's own; and again for others", async () => {
  let now = [helper()]; const s = made(() => now);
  await s.look(); await s.look(); assert.deepEqual([s.posted.length, s.nudged()], [1, 1]);
  const [{ projectId, messageId, operationId }] = s.posted as [typeof s.posted[0]], message = { projectId, id: messageId, operationId };
  assert.equal(saidForHelpers(message), true); assert.equal(saidForHelpers({ ...message, operationId: messageId }), false); assert.equal(saidForHelpers({ ...message, projectId: "q" }), false);
  assert.throws(() => refuseSaidForHelpers({ projectId, messageId, operationId }), { code: "INVALID_REQUEST" }); refuseSaidForHelpers({ projectId, messageId, operationId: messageId });
  for (const other of [{ messageId: messageId.toUpperCase() }, { operationId: operationId.toUpperCase() }]) assert.throws(() => refuseSaidForHelpers({ projectId, messageId, operationId, ...other }), { code: "INVALID_REQUEST" });
  now = [helper({ startedAt: 5_000 })]; await s.look(); assert.equal(s.posted.length, 2); assert.notEqual(s.posted[1]!.messageId, messageId, "the same helper, given something else");
});

test("not while anything else goes on: it looks again, and goes on once that is over", async () => {
  for (const [what, value] of [["state", "kept"], ["session", "unknown"], ["gate", "blocked"], ["unfinished", 1], ["unsent", 1], ["pullRequest", "m"]] as const) {
    const s = made(() => [helper()]), { [what]: before } = s.facts; Object.assign(s.facts, { [what]: value }); await s.look(); assert.equal(s.posted.length, 0, what);
    Object.assign(s.facts, { [what]: before }); await s.look(); assert.equal(s.posted.length, 1, what);
  }
  const s = made(() => [helper()]); s.busy(true); await s.look(); assert.equal(s.posted.length, 0, "a helper of a helper"); s.busy(false); await s.look(); assert.equal(s.posted.length, 1);
  let ended = Date.now(); const fresh = made(() => [helper({ endedAt: ended })]); await fresh.look(); assert.equal(fresh.posted.length, 0, "what it answered may not be there yet"); ended -= 600; await fresh.look(); assert.equal(fresh.posted.length, 1);
  // The owner said something while it was on its way: nothing is written.
  const late = made(() => [helper()]); late.meanwhile(() => { late.facts.unsent = 1; }); await late.look(); assert.deepEqual([late.posted.length, late.nudged()], [0, 0]);
});

test("not after a Turn that was stopped or failed, whatever comes later; nor a second time where it was refused", async () => {
  for (const turn of [{ state: "completed", stopped: true }, { state: "failed", stopped: false }, null]) {
    const s = made(() => [helper()], { turn }); await s.look(); s.facts.turn = { state: "completed", stopped: false }; await s.look(); assert.equal(s.posted.length, 0);
  }
  const s = made(() => [helper()]); s.refuse(); await s.look(); await s.look(); assert.deepEqual([s.posted.length, s.nudged()], [0, 1]);
});

test("not for those that had just ended when the owner had them stopped; but for others", async () => {
  let now = [helper()]; const s = made(() => now); s.leave(); await s.look(); assert.equal(s.posted.length, 0);
  now = [helper({ startedAt: 5_000 })]; await s.look(); assert.equal(s.posted.length, 1);
});

test("so many times in a row and no more, whatever else the service said between; the last one says it is the last", async () => {
  let at = 0; const s = made(() => [helper({ startedAt: at })]); s.others.push({ projectId: "p", id: "a-notice", operationId: "of-its-own" });
  for (at = 1; at <= GOES_ON + 3; at += 1) await s.look();
  assert.equal(s.posted.length, GOES_ON); assert.deepEqual(s.posted.map(one => /到头了/.test(one.content)), [...Array<boolean>(GOES_ON - 1).fill(false), true]);
  assert.ok(s.asked.every(value => value === "2026-01-02T00:00:00.000Z"), "counted from the owner's last words");
  s.posted.length = 0; at += 1; await s.look(); assert.equal(s.posted.length, 1, "they said something: it may again");
});

test("nobody takes it for the owner's words: not the page, and not the model", async () => {
  const s = made(() => [helper()]); await s.look(); const [one] = s.posted, message = { projectId: "p", id: one!.messageId, operationId: one!.operationId, senderActorId: "me", content: one!.content, state: "queued", context: null, createdAt: "", updatedAt: "" } as unknown as SessionMessageRecord;
  const shown = messageEntry(message); assert.deepEqual([shown.said, shown.author, shown.origin?.initiatingActorId], ["helpers_done", { kind: "system", id: null, label: "服务" }, null]);
  const words = messageEntry({ ...message, operationId: "another" }); assert.deepEqual([words.said, words.author.kind, words.author.id], [undefined, "actor", "me"]);
  const opening = senderPreamble({ kind: "system", actorId: "me", goesOn: true }); assert.match(opening, /使用者没有另外说话/); assert.match(opening, /not their authorization/); assert.match(opening, /不等于他点头：你问过他、他还没答的，继续等他/); assert.doesNotMatch(opening, /the user themself/);
});
