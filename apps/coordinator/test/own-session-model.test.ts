// Another model for an own Session: what is asked of the engine, what is refused, and what is shown, without a service (docs/architecture/own-sessions.md §6).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "@evoloop/contracts";
import type { OwnSessionModelChange, OwnSessionModelNow, OwnSessionRecord, OwnSessionTurnEnd } from "@evoloop/contracts/own-session-store";
import { DomainError } from "@evoloop/contracts/ports";
import { QUOTA_SPENT_SUMMING_UP, type RuntimeModelList, type RuntimeProvider } from "@evoloop/contracts/runtime";
import { ownSessionEntries } from "../src/own-sessions/composition.js";
import { OwnSessionModelWork, type OwnSessionModelDeps } from "../src/own-sessions/model.js";

const at = "2026-12-01T00:00:00.000Z", [A, B, C] = [{ model: "a", name: "甲", effort: null }, { model: "b", name: "乙", effort: "high" }, { model: "c", name: "丙", effort: null }] as const;
const recordWith = (over: Partial<OwnSessionRecord> = {}) => ({ projectId: "p", id: "o", sessionId: "s", state: "open", version: 4, runtime: "codex", model: "a", modelName: "甲", effort: null, modelChange: null, owner: "me", ...over }) as OwnSessionRecord;
const listed = (...options: Array<[string, string[], string | null, string?]>): RuntimeModelList => ({ status: "available", models: options.map(([model]) => model), error: null, observedAtUtc: at,
  options: options.map(([model, supportedReasoningEfforts, defaultReasoningEffort, resolvedModel]) => ({ model, supportedReasoningEfforts, defaultReasoningEffort, ...(resolvedModel ? { resolvedModel } : {}) })) });
const engine = listed(["a", ["low", "medium"], "medium"], ["b", ["low", "high", "ultra"], "high"]);
const change = (over: Partial<OwnSessionModelChange> = {}): OwnSessionModelChange => ({ from: A, to: B, at, refused: null, ...over });
const now = (over: Partial<OwnSessionModelNow> = {}): OwnSessionModelNow => ({ model: "b", effort: "high", since: at, begun: true, rejected: false, last: null, ...over });
const ended = (over: Partial<OwnSessionTurnEnd> = {}): OwnSessionTurnEnd => ({ messageId: "m", nativeTurnId: "t", state: "failed", failure: null, failureCategory: "provider_rejected", stopped: false, ...over });
const failsWith = (code: string, words?: RegExp) => (error: unknown) => (error as { code: string }).code === code && (!words || words.test((error as Error).message));

/** A Session as the database would have it: revising it changes what is read next. */
function session(stands: OwnSessionModelNow | null, turns: OwnSessionTurnEnd[] = [], more: Partial<OwnSessionModelDeps> = {}, gate: Record<string, unknown> | null = null) {
  const state = { now: stands, commands: [] as Array<Record<string, unknown>>, record: null as OwnSessionRecord | null };
  const work = new OwnSessionModelWork({ newId: () => "new", refresh: async () => {}, nudge: () => {}, models: async () => engine, answered: async () => false,
    uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { modelNow: async () => state.now, turnsSince: async () => turns, get: async () => state.record },
      getRuntimeSession: async () => state.now && { id: "s", version: 7, executionProfile: { revision: { revisionId: "r", model: state.now.model, reasoningEffort: state.now.effort } } },
      recovery: { getRecoveryGate: async () => gate, getHoldOfSession: async () => null }, sessionMessages: { getSessionMessageProcessing: async () => ({ state: "failed", failureCategory: "provider_rejected" }) } }) },
    execute: async (_: Principal, command: Record<string, any>) => { state.commands.push(command);
      if (command.type === "runtime.session.executionProfile.revise") state.now = { ...state.now!, model: command.model, effort: command.reasoningEffort === undefined ? state.now!.effort : command.reasoningEffort, begun: false };
      return { status: "applied", operationId: "new", entityId: "s" }; }, ...more } as unknown as OwnSessionModelDeps);
  return { work, state };
}
const me = async () => ({ actorId: "me" }) as Principal;

test("each model is offered with the levels the engine names; unread, or not listed there, with none made up", async () => {
  const models = [{ model: "a", name: "甲", runtime: "codex" as const }, { model: "c", name: "丙", runtime: "codex" as const }, { model: "claude-x-1", name: "长名", runtime: "claude" as const }];
  const lists: Record<RuntimeProvider, () => Promise<RuntimeModelList | null>> = { codex: async () => engine, claude: async () => listed(["x", ["low", "max"], null, "claude-x-1"]) };
  const { work } = session(null, [], { models: runtime => lists[runtime]() });
  assert.deepEqual(await work.offered(models), [{ ...models[0], efforts: ["low", "medium"], defaultEffort: "medium" }, models[1], { ...models[2], efforts: ["low", "max"], defaultEffort: null }]);
  lists.codex = async () => { throw new Error("gone"); }; lists.claude = async () => ({ ...listed(), status: "unavailable" });
  assert.deepEqual(await work.offered(models), models);
  // One the profile cannot hold is not offered.
  lists.codex = async () => engine; assert.deepEqual((await work.levels("codex"))!("b"), { efforts: ["low", "high"], defaultEffort: "high" });
});

test("what may be asked for: a model the project offers, of the same engine, of a Session that is being made or open, and as it was seen", () => {
  const { work } = session(null), offered = [{ model: "b", name: "乙", runtime: "codex" as const }, { model: "x", name: "别家", runtime: "claude" as const }];
  const ask = (model: string, over: Partial<OwnSessionRecord> = {}, expectedVersion = 4) => () => work.target(recordWith(over), offered, { operationId: "o", expectedVersion, model, effort: null });
  assert.equal(ask("b")().name, "乙"); assert.equal(ask("a")().name, "甲", "the one it has, though no longer offered");
  assert.throws(ask("c"), failsWith("MODEL_NOT_AUTHORIZED")); assert.throws(ask("x"), failsWith("OWN_SESSION_OTHER_RUNTIME", /Codex.*别家.*另开/));
  assert.throws(ask("b", {}, 3), failsWith("VERSION_CONFLICT")); assert.equal(ask("b", { state: "preparing" })().name, "乙", "also before it is there");
  for (const state of ["kept", "ending", "ended", "failed"] as const) assert.throws(ask("b", { state }), failsWith("INVALID_STATE", /换/));
});

test("the level: the one asked for where the model takes it, else its own default; a list that cannot be read changes nothing", async () => {
  const b = { model: "b", name: "乙", runtime: "codex" as const }, a = { ...b, model: "a" };
  const level = (asked: string | null, target = b, stands = now({ model: "a", effort: "low" }), runtime: RuntimeProvider = "codex", more = {}) => session(stands, [], more).work.effort(recordWith({ runtime }), { ...target, runtime }, asked);
  assert.equal(await level("low"), "low"); assert.equal(await level("medium"), "high", "it does not take that one"); assert.equal(await level(null), "high", "named, for the Thread would keep the last one it was told");
  assert.equal(await level("low", a), "low"); assert.equal(await level(null, a), "medium"); assert.equal(await level(null, a, now({ model: "a", effort: null })), null, "nothing to change");
  assert.equal(await level(null, { ...b, model: "unlisted" }), "low", "no default is known: it goes on as it is");
  assert.equal(await level(null, b, undefined, "claude"), null); assert.equal(await level("medium", b, undefined, "claude"), null, "its default is what it does untold");
  await assert.rejects(level("low", b, undefined, "codex", { models: async () => null }), failsWith("MODEL_CATALOG_UNAVAILABLE", /^没换成/));
});

test("a change is asked with what stands, tried again while the Session is between two states, and refused in plain words", async () => {
  const { work, state } = session(now({ model: "a", effort: "low" }));
  await work.revise(await me() as Principal, recordWith(), "b", "high", "x");
  assert.deepEqual(state.commands.map(({ type, model, reasoningEffort, expectedVersion, expectedExecutionProfileRevisionId, sandbox, approvalPolicy }) => [type, model, reasoningEffort, expectedVersion, expectedExecutionProfileRevisionId, sandbox, approvalPolicy]),
    [["runtime.session.executionProfile.revise", "b", "high", 7, "r", "danger-full-access", "never"]]);
  await work.revise(await me() as Principal, recordWith(), "b", "high", "x"); assert.equal(state.commands.length, 1, "it stands already");
  let busy = 2; const again = session(now({ model: "a" }), [], { preflightModel: async () => { if (busy-- > 0) throw new DomainError("SESSION_BUSY", "busy"); } });
  await again.work.revise(await me() as Principal, recordWith(), "b", "high", "x"); assert.equal(again.state.commands.length, 1);
  for (const [code, told, words] of [["EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED", "OWN_SESSION_FIRST_TURN", /^第一轮开始了才换得上。$/], ["RUNTIME_READ_UNAVAILABLE", "RUNTIME_READ_UNAVAILABLE", /^没换成：引擎/], ["FORBIDDEN", "FORBIDDEN", /^没换成/]] as const) {
    const refused = session(now({ model: "a" }), [], { preflightModel: async () => { throw new DomainError(code, "English words"); } });
    await assert.rejects(refused.work.revise(await me() as Principal, recordWith(), "b", "high", "x"), failsWith(told, words)); assert.equal(refused.state.commands.length, 0);
  }
});

test("asked for before the Session takes it: kept and shown as what comes next, and put there as soon as it can be", async () => {
  const early = { preflightModel: async () => { throw new DomainError("EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED", "x"); } }, stands = now({ model: "a", effort: null, begun: false });
  const b = { model: "b", name: "乙", runtime: "codex" as const }, owner = await me() as Principal;
  assert.equal(await session(null).work.put(owner, recordWith({ state: "preparing" }), "b", "high", "x"), false);
  assert.equal(await session(stands, [], early).work.put(owner, recordWith(), "b", "high", "x"), false);
  await assert.rejects(session(stands, [], { preflightModel: async () => { throw new DomainError("FORBIDDEN", "x"); } }).work.put(owner, recordWith(), "b", "high", "x"), failsWith("FORBIDDEN"));
  const kept = session(null).work.keep(recordWith(), b, "high", at);
  /** Its record says so as well. */
  const waiting = (...args: Parameters<typeof session>) => { const one = session(...args); one.state.record = kept; return one; };
  assert.deepEqual([kept.model, kept.modelChange], ["a", { from: A, to: B, at, refused: null, asked: true }]);
  const { work } = session(null), of = ({ model, name }: { model: string; name: string }) => ({ model, name, runtime: "codex" });
  // One that has yet to be made is made with it, and may go back; not when the project took it back meanwhile.
  assert.deepEqual(work.settle(kept, [b]), { model: "b", modelName: "乙", effort: "high", modelChange: { from: A, to: B, at, refused: null } }); assert.equal(work.settle(recordWith(), [b]), null);
  const gone = recordWith(work.settle(kept, [{ ...b, runtime: "claude" }])!); assert.deepEqual([gone.model, gone.modelChange!.refused!.why, gone.modelChange!.asked], ["a", "没换成，还在用 甲：乙 现在没有开放。", undefined]);
  const next = { model: of(B), effort: "high" };
  for (const profile of [null, stands, now({ model: "a", effort: null }), now({ begun: false })]) { const shown = await work.shown(kept, profile); assert.deepEqual([shown.model, shown.next, shown.modelProblem], [of(A), next, null], JSON.stringify(profile)); }
  // Too early still: nothing is written. Then it is a change as any other.
  assert.equal(await waiting(stands, [], early).work.follow(kept, me), null); assert.equal(await session(null).work.follow(kept, me), null);
  const ready = waiting(now({ model: "a", effort: null })); const done = await ready.work.follow(kept, me);
  assert.deepEqual(done, { model: "b", modelName: "乙", effort: "high", modelChange: { from: A, to: B, at, refused: null } }); assert.equal(ready.state.commands.length, 1);
  // It was made with it: only written. Changed back in the meantime, that counts.
  const made = session(now({ begun: false })); assert.deepEqual(await made.work.follow(kept, me), done); assert.deepEqual(made.state.commands, []);
  const back = work.keep(kept, { ...b, model: "a", name: "甲" }, null, at), undone = session(now({ begun: false })); undone.state.record = back;
  assert.deepEqual([work.settle(back, []), (await undone.work.follow(back, me))!.modelChange!.to, undone.state.now!.model, undone.state.now!.effort], [{ model: "a", modelName: "甲", effort: null, modelChange: null }, { ...A, effort: "medium" }, "a", "medium"], "a level it was made with gives way to the default, by its name");
  // While that waits for the Session, its owner chooses another: that one stays.
  const race = waiting(now({ model: "a", effort: null }), [], { preflightModel: async () => { if (race.state.now!.model === "a") { race.state.now = now({ model: "c", effort: null }); throw new DomainError("SESSION_BUSY", "x"); } } });
  assert.equal(await race.work.follow(kept, me), null); assert.deepEqual([race.state.now!.model, race.state.commands], ["c", []]);
  // Or the one that stands there already, which shows on the record alone.
  const same = waiting(now({ model: "a", effort: null }), [], { preflightModel: async () => { if (same.state.record !== kept) return; same.state.record = recordWith(); throw new DomainError("SESSION_BUSY", "x"); } });
  assert.equal(await same.work.follow(kept, me), null); assert.deepEqual([same.state.now!.model, same.state.commands], ["a", []]);
  // Something that passes is not said to have failed.
  for (const code of ["RECOVERY_BLOCKED", "PROFILE_NOT_ACTIVE", "RUNTIME_READ_UNAVAILABLE"]) assert.equal(await waiting(stands, [], { preflightModel: async () => { throw new DomainError(code, "x"); } }).work.follow(kept, me), null, code);
  // Not allowed any more by then: said, and it goes on with the one it has.
  const no = await waiting(stands, [], { preflightModel: async () => { throw new DomainError("FORBIDDEN", "x"); } }).work.follow(kept, me);
  assert.equal(no!.model, "a"); assert.match(no!.modelChange!.refused!.why, /没有用这个模型的授权/); assert.equal((await work.shown(recordWith(no!), stands)).next, null);
});

test("shown is what answers now and, beside it, what the next words get; after a refusal the one before, and why", async () => {
  const { work } = session(null), waiting = recordWith({ model: "b", modelName: "乙", effort: "high", modelChange: change() }), of = ({ model, name }: { model: string; name: string }) => ({ model, name, runtime: "codex" });
  assert.deepEqual(await work.shown(recordWith(), null), { model: of(A), effort: null, next: null, modelProblem: null, modelRefused: null });
  assert.deepEqual(await work.shown(waiting, now({ begun: false })), { model: of(A), effort: null, next: { model: of(B), effort: "high" }, modelProblem: null, modelRefused: null });
  assert.deepEqual(await work.shown(waiting, now()), { model: of(B), effort: "high", next: null, modelProblem: null, modelRefused: null }, "a Turn runs with it");
  const refused = recordWith({ modelChange: change({ refused: { why: "没换成", code: null } }) });
  assert.deepEqual(await work.shown(refused, now({ model: "a", effort: null, begun: false })), { model: of(A), effort: null, next: null, modelProblem: "没换成", modelRefused: { model: of(B), effort: "high", code: null } });
  assert.equal((await work.shown(recordWith(), now({ model: "c", effort: null }))).model.name, "c", "changed elsewhere to one the record does not know");
  const named = session(null, [], { configuration: async () => ({ ownSessions: { projects: [{ projectId: "p", models: [{ model: "c", name: "别家的丙", runtime: "claude" }, { model: "c", name: "丙", runtime: "codex" }] }] } }) }).work;
  assert.equal((await named.shown(recordWith(), now({ model: "c", effort: null }))).model.name, "丙", "the project does");
});

test("changed again before the last one answered: what it goes back to is still the one that answered; changed back, nothing is kept", async () => {
  const target = (model: string) => ({ model, name: model, runtime: "codex" as const });
  const after = (record: OwnSessionRecord, stands: OwnSessionModelNow) => session(stands).work.after(record, target(stands.model), { ownSessions: { modelNow: async () => stands } } as never);
  const last = { model: "b", effort: "high" };
  const waiting = recordWith({ model: "b", modelName: "乙", effort: "high", modelChange: change() });
  assert.deepEqual((await after(recordWith(), now({ begun: false }))).modelChange, { from: A, to: { ...B, name: "b" }, at, refused: null });
  assert.deepEqual((await after(waiting, now({ model: "c", effort: null }))).modelChange!.from, A); assert.deepEqual((await after(waiting, now({ model: "c", effort: null, last: { ...last, state: "running" } }))).modelChange!.from, A, "a Turn that runs has not answered yet");
  assert.deepEqual((await after(waiting, now({ model: "c", effort: null, last: { ...last, state: "completed" } }))).modelChange!.from, B);
  assert.deepEqual((await after(waiting, now({ model: "c", effort: null, last: { ...last, state: "failed" } }))).modelChange!.from, A);
  assert.equal((await after(waiting, now({ model: "a", effort: null }))).modelChange, null);
});

test("the engine did not take it: the Session goes back, its gate opens, and why is kept", async () => {
  const waiting = recordWith({ model: "b", modelName: "乙", effort: "high", modelChange: change() }), gate = { phase: "blocked", causeKind: "message", causeId: "m", version: 3, resumeMessageId: null };
  for (const [failureCategory, why, code, failure] of [["provider_rejected", /还在用 甲：乙 那边没有接受/, null], ["unsupported_model", /这个账号用不了 乙/, null], ["context_window_exceeded", /前面的话太长，乙 装不下/, null], ["quota_exhausted", /乙 的额度用完了/, null],
    ["quota_exhausted", /^没换成：引擎要先让旧型号整理前面的话，旧型号没额度了/, "OWN_SESSION_OLD_MODEL_SPENT", QUOTA_SPENT_SUMMING_UP]] as const) {
    const { work, state } = session(now(), [ended({ failureCategory, failure: failure ?? "x" })], {}, gate), next = await work.follow(waiting, me);
    assert.deepEqual([next!.model, next!.modelName, next!.effort], ["a", "甲", "medium"], "its default is named: a Codex Thread keeps the level of the one that failed");
    assert.match(next!.modelChange!.refused!.why, why); assert.equal(next!.modelChange!.refused!.code, code);
    assert.deepEqual(state.commands.map(command => [command.type, command.model ?? command.expectedCauseId]), [["runtime.session.executionProfile.revise", "a"], ["runtime.session.recovery.resume", "m"]]);
    // Stopped after the Session had gone back and before it was written: the next look only writes it.
    const halfway = session(now({ model: "a", effort: "medium", begun: false }), [ended({ failureCategory, failure: failure ?? "x" })]);
    assert.equal((await halfway.work.follow(waiting, me))!.modelChange!.refused!.code, code); assert.deepEqual(halfway.state.commands, []);
  }
});

test("only a refusal goes back: an answer settles it, anything else waits for the next words", async () => {
  const waiting = recordWith({ model: "b", modelName: "乙", effort: "high", modelChange: change() });
  const follow = async (turns: OwnSessionTurnEnd[], more = {}, stands = now()) => { const one = session(stands, turns, more), next = await one.work.follow(waiting, me); assert.deepEqual(one.state.commands, []); return next; };
  assert.equal(await follow([]), null); assert.deepEqual(await follow([ended({ state: "completed" })]), { modelChange: null }); assert.deepEqual(await follow([ended(), ended({ state: "completed" })]), { modelChange: null });
  assert.deepEqual(await follow([ended()], { answered: async () => true }), { modelChange: null }, "it had begun to work");
  assert.equal(await follow([ended()], { answered: async () => { throw new Error("gone"); } }), null, "not known yet");
  for (const over of [{ state: "running" }, { failureCategory: "connection_lost" }, { failureCategory: "authentication_failed" }, { failureCategory: null }, { stopped: true }, { nativeTurnId: null }] as const) assert.equal(await follow([ended(over)]), null, JSON.stringify(over));
  // Where the change is told to the Thread at once, a refusal of that is one too.
  const told = session(now({ rejected: true, begun: false })); assert.match((await told.work.follow(waiting, me))!.modelChange!.refused!.why, /没有接受 乙/);
  // The engine is out of reach: nothing is written, and the next look tries again.
  const away = session(now(), [ended()], { preflightModel: async () => { throw new DomainError("RUNTIME_READ_UNAVAILABLE", "x"); } });
  assert.equal(await away.work.follow(waiting, me), null); assert.deepEqual(away.state.commands, []);
});

test("changed by another way than its own menu, the record follows", async () => {
  assert.deepEqual(await session(now({ model: "c", effort: "low" })).work.follow(recordWith(), me), { model: "c", modelName: "c", effort: "low", modelChange: { from: A, to: { model: "c", name: "c", effort: "low" }, at, refused: null } });
  assert.equal(await session(now({ model: "a", effort: null })).work.follow(recordWith(), me), null); assert.equal(await session(null).work.follow(recordWith(), me), null);
});

test("the authorization of one own Session names the project's models of its own engine and the one it may go back to, and no other Session gets more", async () => {
  const models = [["a", "codex"], ["b", "codex"], ["x", "claude"]].map(([model, runtime]) => ({ model, name: model, runtime })), sessions = [recordWith({ modelChange: change({ from: C }) }), recordWith({ id: "o2", sessionId: "s2", runtime: "claude", model: "x" })];
  const { runtime } = await ownSessionEntries({ config: { projects: [{ projectId: "p", actorId: "agent", ownerActorId: "me", models }] } as never, projectOwners: [], sessions: sessions.map(value => ({ ...value, roleId: `role-${value.id}`, cwd: `/tmp/${value.id}` })), roots: null });
  assert.deepEqual(runtime.map(entry => [entry.roleId, entry.cwd, entry.model, entry.models]), [["role-o", "/tmp/o", "a", ["a", "b", "c"]], ["role-o2", "/tmp/o2", "x", ["x"]]]);
});
