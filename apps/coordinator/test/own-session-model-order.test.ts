// An own Session is given another model while it works: what is asked for, what runs, what fails late and what goes back may come in any order
// (docs/architecture/own-sessions.md §6). The real service on one Session kept in memory: its profile, its Turns and its gate, each with its time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { principalFromAuthEntry } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { OwnSessionService } from "../src/own-sessions/service.js";

const entries = [["me", "human"], ["agent", "agent"]].map(([actorId, identityKind]) => ({ token: actorId!.padEnd(40, "x"), actorId, projectIds: ["p"], permissions: ["task", "document", "session", "management"], identityKind, decisions: true }));
const names = { a: "甲", b: "乙", c: "丙" } as const, models = Object.entries(names).map(([model, name]) => ({ model, name, runtime: "codex" }));
interface Turn { messageId: string; nativeTurnId: string | null; startedAt: string; state: string; failure: string | null; failureCategory: string | null; stopped: boolean; asked: { model: string; effort: string | null } }

function world() {
  let clock = Date.parse("2026-12-01T00:00:00.000Z"), n = 0;
  const now = () => new Date(clock += 1000).toISOString(), me = principalFromAuthEntry(entries[0] as never);
  const w = { profile: { id: "r0", model: "a", effort: null as string | null, at: now() }, version: 1, turns: [] as Turn[], gate: null as Record<string, unknown> | null, opened: [] as unknown[], refuseOpen: false, worked: new Set<string>(), asking: async () => {},
    record: { projectId: "p", id: "o", seatId: "seat", sessionId: "s", roleId: "role", title: "t", mode: "talk", repository: null, branch: null, baseRef: null, baseCommit: null, cwd: "/tmp/x", runtime: "codex", model: "a", modelName: "甲", effort: null,
      modelChange: null as { from: { model: string } } | null, state: "open", problem: null, endHow: null, endTree: null, removing: false, prepared: true, firstMessageId: "m0", owner: "me", pullRequestMessageId: null, pullRequest: null, attempts: 0, version: 1, createdAt: now(), lastAt: now() } };
  const began = () => w.turns.filter(turn => turn.nativeTurnId), operations = new Map<string, unknown>();
  const reader = { ownSessions: { get: async () => structuredClone(w.record), update: async (next: typeof w.record) => { if (next.version !== w.record.version + 1) return false; w.record = structuredClone(next); return true; },
      operation: async (id: string) => operations.get(id) ?? null, addOperation: async (value: { operationId: string }) => { operations.set(value.operationId, value); }, activity: async () => "idle", waiting: async () => false, lastSaid: async () => null, repliedAt: async () => null, unreadable: async () => ({ stuck: false, hadTurn: true }),
      modelNow: async () => { const last = began().findLast(turn => turn.startedAt < w.profile.at); return { model: w.profile.model, effort: w.profile.effort, since: w.profile.at, begun: began().some(turn => turn.startedAt >= w.profile.at), rejected: false, last: last ? { ...last.asked, state: last.state } : null }; },
      turnsSince: async (_: string, at: string) => w.turns.filter(turn => turn.startedAt >= at).reverse() },
    getRuntimeSession: async () => ({ id: "s", version: w.version, executionProfile: { revision: { revisionId: w.profile.id, model: w.profile.model, reasoningEffort: w.profile.effort } } }), seats: { message: async () => null },
    recovery: { getRecoveryGate: async () => w.gate, getActiveProviderHold: async () => null }, sessionMessages: { getSessionMessageProcessing: async (id: string) => w.turns.find(turn => turn.messageId === id) ?? null } };
  const service = new OwnSessionService({ uow: { read: async (_: string, action: (value: unknown) => unknown) => action(reader), transaction: async (_: string, action: (value: unknown) => unknown) => action(reader) },
    configuration: async () => ({ ownSessions: { projects: [{ projectId: "p", actorId: "agent", ownerActorId: "me", models, repositories: [], maxOpen: 9, terminal: false, root: "/tmp" }] }, projectOwners: [], messages: true, inputs: true }),
    identities: async () => entries, canWrite: () => true, now, newId: () => `id${++n}`, providers: ["codex"], refresh: async () => {}, nudge: () => {}, records: async () => [w.record], answered: async (_: string, __: string, turn: string) => { await w.asking(); return w.worked.has(turn); },
    models: async () => ({ status: "available", models: [], error: null, observedAtUtc: "", options: Object.keys(names).map(model => ({ model, supportedReasoningEfforts: ["low", "medium", "high"], defaultReasoningEffort: "medium" })) }),
    execute: async (_: unknown, command: Record<string, any>) => {
      if (command.type !== "runtime.session.executionProfile.revise") { w.opened.push(command.expectedCauseId); if (w.refuseOpen) throw new DomainError("SESSION_BUSY", "busy"); w.gate = null; }
      else if (command.expectedExecutionProfileRevisionId !== w.profile.id) return { status: "rejected", code: "VERSION_CONFLICT", message: "changed" };
      else { w.version++; w.profile = { id: command.operationId, model: command.model, effort: command.reasoningEffort === undefined ? w.profile.effort : command.reasoningEffort, at: now() }; }
      return { status: "applied", operationId: command.operationId, entityId: "s" }; } } as never);
  return { ...w, w, service, me,
    look: () => service.kick("p", "o"),
    press: (model: keyof typeof names, effort: string) => service.model(me, "p", "o", { operationId: `op${++n}`, expectedVersion: w.record.version, model, effort }),
    begin: (native = true) => { const id = `t${++n}`; w.turns.push({ messageId: `m-${id}`, nativeTurnId: native ? id : null, startedAt: now(), state: "running", failure: null, failureCategory: null, stopped: false, asked: { model: w.profile.model, effort: w.profile.effort } }); return w.turns.at(-1)!; },
    answers: (turn: Turn) => { turn.state = "completed"; },
    fails: (turn: Turn, failureCategory: string) => { Object.assign(turn, { state: "failed", failure: "x", failureCategory }); w.gate = { phase: "blocked", causeKind: "message", causeId: turn.messageId, version: ++n, resumeMessageId: null }; },
    /** What its page says: in use, next, and why it was not changed. */
    says: async () => { const { model, effort, next, modelProblem } = await service.get(me, "p", "o"); return [`${model.name} ${effort}`, next && `${next.model.name} ${next.effort}`, modelProblem]; } };
}
/** One that has answered with 甲. */
async function one() { const s = world(); s.answers(s.begin()); await s.look(); return s; }

test("changed again while the new one runs: that one is in use, and once it has answered it is what the Session goes back to", async () => {
  const s = await one(); await s.press("b", "high"); const turn = s.begin(); await s.look(); assert.deepEqual(await s.says(), ["乙 high", null, null]);
  await s.press("b", "low"); assert.deepEqual(await s.says(), ["乙 high", "乙 low", null], "only how deep it thinks");
  await s.look(); assert.deepEqual(await s.says(), ["乙 high", "乙 low", null]);
  await s.press("c", "low"); assert.deepEqual(await s.says(), ["乙 high", "丙 low", null]); assert.equal(s.w.record.modelChange!.from.model, "a", "乙 has not answered yet");
  s.answers(turn); await s.look(); assert.deepEqual(await s.says(), ["乙 high", "丙 low", null]); assert.equal(s.w.record.modelChange!.from.model, "b");
  s.fails(s.begin(), "provider_rejected"); await s.look();
  const [now, next, why] = await s.says(); assert.deepEqual([now, next, s.w.profile.model, s.w.gate], ["乙 high", null, "b", null]); assert.match(why!, /^没换成，还在用 乙/);
});

test("the new one got somewhere before it failed: it is in use, also when a third is chosen, and it is what the Session goes back to", async () => {
  for (const looks of [true, false]) {
    const s = await one(); await s.press("b", "high"); const turn = s.begin(); s.w.worked.add(turn.nativeTurnId!); s.fails(turn, "quota_exhausted"); await s.look(); assert.deepEqual(await s.says(), ["乙 high", null, null]);
    await s.press("c", "low"); assert.deepEqual(await s.says(), ["乙 high", "丙 low", null]);
    if (looks) { await s.look(); assert.deepEqual(await s.says(), ["乙 high", "丙 low", null]); }
    s.w.gate = null; s.fails(s.begin(), "provider_rejected"); await s.look();
    const [now, next, why] = await s.says(); assert.deepEqual([now, next, s.w.profile.model], ["乙 high", null, "b"]); assert.match(why!, /^没换成，还在用 乙/);
  }
});

test("the one that ran answers and the third is refused before anybody looked: it goes back to the one that answered", async () => {
  const s = await one(); await s.press("b", "high"); const turn = s.begin(); await s.look(); await s.press("c", "low"); s.answers(turn); s.fails(s.begin(), "provider_rejected"); await s.look();
  assert.deepEqual([(await s.says())[0], s.w.profile.model], ["乙 high", "b"]);
});

test("changed back while the new one runs: the page says which one runs", async () => {
  const s = await one(); await s.press("b", "high"); const turn = s.begin(); await s.look(); await s.press("a", "low"); await s.look();
  assert.deepEqual(await s.says(), ["乙 high", "甲 low", null]); s.answers(turn); await s.look(); assert.equal((await s.says())[1], "甲 low"); s.begin(); await s.look(); assert.deepEqual(await s.says(), ["甲 low", null, null]);
});

test("the Turn that ran when it was changed fails only then, for its model's sake: the gate opens by itself, and the words go to the new one", async () => {
  const s = await one(), long = s.begin(); await s.press("b", "high"); await s.look(); s.fails(long, "context_window_exceeded"); await s.look();
  assert.deepEqual(s.opened, [long.messageId]); assert.equal(s.w.gate, null); assert.deepEqual(await s.says(), ["甲 null", "乙 high", null]);
  // The same where that Turn was with a new one itself, and where it was changed back to the first.
  const refused = s.begin(); await s.look(); await s.press("c", "low"); s.fails(refused, "provider_rejected"); await s.look(); assert.equal(s.w.gate, null); assert.deepEqual(await s.says(), ["甲 null", "丙 low", null]);
  const again = s.begin(); await s.look(); await s.press("a", "low"); s.fails(again, "quota_exhausted"); await s.look(); assert.equal(s.w.gate, null); assert.equal(s.w.profile.model, "a"); assert.equal(s.opened.length, 3);
});

test("it stays closed for any other failure, for a Turn somebody stopped, and for one that came after the change; a refusal is not asked again at once", async () => {
  for (const how of ["connection_lost", "stopped", "never begun"]) {
    const s = await one(), turn = how === "never begun" ? (await s.press("b", "high"), s.begin(false)) : s.begin(); if (how !== "never begun") await s.press("b", "high");
    s.fails(turn, how === "connection_lost" ? how : "provider_rejected"); if (how === "stopped") Object.assign(turn, { stopped: true, interruptOperationId: "x" });
    await s.look(); await s.look(); assert.deepEqual(s.opened, [], how); assert.notEqual(s.w.gate, null, how);
  }
  const s = await one(), turn = s.begin(); await s.press("b", "high"); s.fails(turn, "provider_rejected"); s.w.refuseOpen = true; await s.look(); await s.look(); assert.equal(s.opened.length, 1);
});

test("another one is chosen while the Session goes back to the one before: what was chosen stands", async () => {
  const s = await one(); await s.press("b", "high"); s.fails(s.begin(), "provider_rejected");
  let go = () => {}, there = () => {}; const held = new Promise<void>(resolve => { go = resolve; }), asked = new Promise<void>(resolve => { there = resolve; });
  s.w.asking = async () => { there(); await held; };
  const back = s.look(); await asked; const { session } = await s.press("c", "low"); assert.equal(session.next!.model.name, "丙"); go(); await back;
  assert.equal(s.w.profile.model, "c"); await s.look(); assert.deepEqual(await s.says(), ["甲 null", "丙 low", null]); assert.equal(s.w.gate, null);
});

test("to go on from another Session is refused as long as nothing does it, and not begun on the main line instead", async () => {
  const s = world(); await assert.rejects(s.service.create(s.me, "p", { operationId: "x", id: "n", mode: "branch_new", model: "a", repositoryId: "r", branchName: "work", continues: "o", firstMessage: "接着做" } as never), (error: Error & { code: string }) => error.code === "INVALID_STATE" && /还不能/.test(error.message));
});
