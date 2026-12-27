import assert from "node:assert/strict";
import { test } from "node:test";
import { commandSchema, type Principal } from "@evoloop/contracts";
import type { ProblemCard, ProblemOccurrence, TurnObservation, UnobservedGroupTurn } from "@evoloop/adapter-postgres/group-harness";
import { groupHarnessConfigurationSchema, type GroupHarnessEntry } from "../src/group-harness/configuration.ts";
import { envelopeResults, patternResults, recognizeTurn, rejectionCode } from "../src/group-harness/recognize.ts";
import { GroupHarnessPump, defectTaskCommand, type GroupHarnessDeps, type GroupHarnessStore } from "../src/group-harness/pump.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const command = (cmd: string, output: string) => ({ type: "commandExecution", id: "item", command: cmd, aggregatedOutput: output, exitCode: 1, status: "completed" });
const entry = (more: Partial<GroupHarnessEntry> = {}): GroupHarnessEntry => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "ops-harness",
  defect: { owner: "20000000-0000-4000-8000-000000000403", dispatchTo: "tte-duty" }, ...more }])[0]!;

test("the standard platform line is read field by field; a malformed or codeless rejection is not guessed", () => {
  const output = [
    "noise before",
    'EVOLOOP-PLATFORM {"op":"order.markFailed","ok":false,"code":"FORBIDDEN","status":403,"order":"T-1","account":"a@x.test","write":true}',
    'EVOLOOP-PLATFORM {"op":"order.read","ok":true,"order":"T-1","step":"KYC"}',
    'EVOLOOP-PLATFORM {"op":"order.assign","ok":false,"status":409}',
    "EVOLOOP-PLATFORM {not json",
    'EVOLOOP-PLATFORM {"op":"x","ok":false}',
    'EVOLOOP-PLATFORM {"op":"x","ok":false,"code":"bad code with spaces","status":500}',
  ].join("\n");
  const results = envelopeResults(output);
  assert.deepEqual(results.map(r => [r.ok, r.code, r.orderRef, r.step, r.write]), [
    [false, "FORBIDDEN", "T-1", null, true], [true, null, "T-1", "KYC", false], [false, "HTTP_409", null, null, false], [false, "HTTP_500", null, null, false]]);
  assert.equal(rejectionCode(undefined, 302), null, "a redirect is not a rejection");
});

test("patterns only read commands they name, and the standard line wins over a pattern", () => {
  const recognizers = entry({ platform: { recognizers: [{ pattern: "error=(?<code>[A-Z_]+) order=(?<order>\\S+)", command: "tte-cli", write: true }] } }).platform.recognizers;
  assert.deepEqual(patternResults({ command: "tte-cli order fail", output: "error=TEAM_NAME_MISMATCH order=T-9\nerror=TEAM_NAME_MISMATCH order=T-10", exitCode: 1 }, recognizers)
    .map(r => [r.code, r.orderRef, r.write, r.source]), [["TEAM_NAME_MISMATCH", "T-9", true, "pattern"], ["TEAM_NAME_MISMATCH", "T-10", true, "pattern"]]);
  assert.deepEqual(patternResults({ command: "cat notes.txt", output: "error=TEAM_NAME_MISMATCH order=T-9", exitCode: 0 }, recognizers), []);
  const facts = recognizeTurn([
    { type: "agentMessage", text: "hi" },
    command("tte-cli order fail", 'error=OTHER order=T-1\nEVOLOOP-PLATFORM {"op":"order.fail","ok":false,"code":"FORBIDDEN","order":"T-1"}'),
    command(["tte-cli", "order", "fail"] as never, "error=TEAM_NAME_MISMATCH order=T-2"),
  ], recognizers);
  assert.equal(facts.itemCount, 3);
  assert.deepEqual(facts.platform.map(r => [r.code, r.source]), [["FORBIDDEN", "envelope"], ["TEAM_NAME_MISMATCH", "pattern"]]);
  assert.throws(() => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "a", defect: { owner: "o" }, platform: { recognizers: [{ pattern: "no group" }] } }]));
});

/** A store and runtime that keep everything in memory, shaped like PgGroupHarness. */
function harness(options: { items?: (turnId: string) => unknown[]; teamVersion?: number | null; dispatch?: { status: string; code?: string } } = {}) {
  const turns: UnobservedGroupTurn[] = [];
  const observations: TurnObservation[] = [];
  const cards = new Map<string, ProblemCard>();
  const tasks = new Map<string, number>();
  const commands: Record<string, unknown>[] = [];
  const errors: string[] = [];
  const store: GroupHarnessStore = {
    unobservedTurns: async () => turns.filter(t => !observations.some(o => o.turn.turnId === t.turnId)),
    recordObservation: async (observation, threshold) => {
      if (observations.some(o => o.turn.turnId === observation.turn.turnId)) return false;
      observations.push(observation);
      for (const r of observation.rejections) {
        const card = cards.get(r.code) ?? { errorCode: r.code, generation: 1, state: "counting", occurrences: 0, groupCount: 1, threshold, firstSeenAt: "t", lastSeenAt: "t",
          taskId: null, taskCreatedAt: null, previousTaskId: null, dispatchedTo: null, dispatchedAt: null, dispatchRefusal: null, version: 1 } satisfies ProblemCard;
        card.occurrences++;
        if (card.state === "counting" && card.occurrences >= card.threshold) { card.state = "task_pending"; card.taskId = `30000000-0000-4000-8000-00000000000${cards.size + 1}`; }
        cards.set(r.code, card);
      }
      return true;
    },
    cardsAwaitingTask: async () => [...cards.values()].filter(c => c.state === "task_pending" || (c.state === "task_created" && !c.dispatchedAt && !c.dispatchRefusal)).map(c => ({ ...c })),
    markTaskCreated: async code => { const c = cards.get(code)!; if (c.state === "task_pending") { c.state = "task_created"; c.taskCreatedAt = "now"; } },
    markDispatch: async (code, _g, result) => { const c = cards.get(code)!; if ("to" in result) { c.dispatchedTo = result.to; c.dispatchedAt = result.at; } else c.dispatchRefusal = result.refusal; },
    occurrences: async (code): Promise<ProblemOccurrence[]> => [{ errorCode: code, generation: 1, groupId: "g", groupLabel: "1 号群", sessionId: "s", turnId: "t",
      orderRef: "T-1", accountRef: null, operation: "order.fail", httpStatus: 403, source: "envelope", observedAt: "2026-12-22T03:00:00.000Z" }],
  };
  const reads = new Map<string, number>();
  const principal: Principal = { actorId: "ops-harness", projectIds: [projectId], permissions: ["task"] };
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [entry()], store: () => store,
    items: async (_p, _s, turnId) => { reads.set(turnId, (reads.get(turnId) ?? 0) + 1); if (!options.items) return []; return options.items(turnId); },
    principal: async () => principal,
    taskVersion: async (_p, _projectId, taskId) => tasks.get(taskId) ?? null,
    teamVersion: async () => options.teamVersion === undefined ? 4 : options.teamVersion,
    execute: async (_p, cmd) => {
      commands.push(cmd);
      if (cmd.type === "task.create") { tasks.set(String(cmd.taskId), 1); return { status: "applied" }; }
      return options.dispatch ?? { status: "applied" };
    },
    now: () => "2026-12-22T04:00:00.000Z",
    onError: (_e, context) => { errors.push(context); },
  };
  const addTurn = (turnId: string) => turns.push({ groupId: "g", sessionId: "s", turnId, messageId: "m", startedAt: "a", settledAt: "b" });
  return { deps, store, cards, commands, observations, errors, reads, addTurn };
}
const rejection = (code: string, order: string) => command("tte-cli x", `EVOLOOP-PLATFORM ${JSON.stringify({ op: "order.fail", ok: false, code, order })}`);

test("the second occurrence creates the defect Task once and hands it to the on-duty seat once", async () => {
  const h = harness({ items: turnId => [rejection("FORBIDDEN", turnId)] });
  const pump = new GroupHarnessPump(h.deps);
  h.addTurn("t1");
  await pump.tick();
  assert.equal(h.commands.length, 0, "one occurrence is only counted");
  h.addTurn("t2");
  await pump.tick();
  assert.deepEqual(h.commands.map(c => c.type), ["task.create", "team.dispatch"]);
  const created = h.commands[0]!;
  assert.equal(created.kind, "defect");
  assert.match(String(created.title), /FORBIDDEN/);
  assert.match(String(created.content), /未经模型判断/);
  assert.deepEqual([h.commands[1]!.to, h.commands[1]!.expectedTeamVersion, h.commands[1]!.expectedTaskVersion], ["tte-duty", 4, 1]);
  await pump.tick();
  h.addTurn("t3");
  await pump.tick();
  assert.equal(h.commands.length, 2, "later rounds and occurrences create and hand over nothing more");
  assert.equal(h.cards.get("FORBIDDEN")!.occurrences, 3);
});

test("a Task that already exists is not created again; a refused hand-over is kept; a version conflict is retried", async () => {
  const h = harness({ items: () => [rejection("HTTP_403", "x")], dispatch: { status: "rejected", code: "VERSION_CONFLICT" } });
  const pump = new GroupHarnessPump(h.deps);
  h.addTurn("a"); h.addTurn("b");
  await pump.tick();
  assert.deepEqual(h.commands.map(c => c.type), ["task.create", "team.dispatch"]);
  await pump.tick();
  assert.deepEqual(h.commands.map(c => c.type), ["task.create", "team.dispatch", "team.dispatch"], "the Task exists: only the hand-over is tried again");
  const refused = harness({ items: () => [rejection("HTTP_403", "x")], dispatch: { status: "rejected", code: "FORBIDDEN" } });
  const second = new GroupHarnessPump(refused.deps);
  refused.addTurn("a"); refused.addTurn("b");
  await second.tick(); await second.tick();
  assert.equal(refused.commands.filter(c => c.type === "team.dispatch").length, 1);
  assert.match(refused.cards.get("HTTP_403")!.dispatchRefusal!, /^FORBIDDEN/);
  const noTeam = harness({ items: () => [rejection("HTTP_403", "x")], teamVersion: null });
  const third = new GroupHarnessPump(noTeam.deps);
  noTeam.addTurn("a"); noTeam.addTurn("b");
  await third.tick();
  assert.deepEqual(noTeam.commands.map(c => c.type), ["task.create"]);
  assert.match(noTeam.cards.get("HTTP_403")!.dispatchRefusal!, /^NO_TEAM/);
});

test("a Turn that cannot be read is retried, then recorded as unreadable; nothing runs without the write lease", async () => {
  const h = harness({ items: () => { throw new Error("thread not loaded"); } });
  const pump = new GroupHarnessPump(h.deps);
  h.addTurn("t1");
  await pump.tick(); await pump.tick();
  assert.equal(h.observations.length, 0);
  await pump.tick();
  assert.deepEqual(h.observations.map(o => [o.turn.turnId, o.readState]), [["t1", "unreadable"]]);
  assert.equal(h.reads.get("t1"), 3);
  const idle = harness({ items: () => [] });
  idle.addTurn("t9");
  await new GroupHarnessPump({ ...idle.deps, canWrite: () => false }).tick();
  assert.equal(idle.reads.size, 0);
});

test("the defect Task names every occurrence and, for a recurrence, the earlier Task", () => {
  const card: ProblemCard = { errorCode: "FORBIDDEN", generation: 2, state: "task_pending", occurrences: 2, groupCount: 2, threshold: 2, firstSeenAt: "a", lastSeenAt: "b",
    taskId: "30000000-0000-4000-8000-000000000009", taskCreatedAt: null, previousTaskId: "30000000-0000-4000-8000-000000000001", dispatchedTo: null, dispatchedAt: null,
    dispatchRefusal: null, version: 2 };
  const occurrence = (order: string, label: string): ProblemOccurrence => ({ errorCode: "FORBIDDEN", generation: 2, groupId: "g", groupLabel: label, sessionId: "s", turnId: "t",
    orderRef: order, accountRef: null, operation: "order.fail", httpStatus: 403, source: "envelope", observedAt: "2026-12-22T03:00:00.000Z" });
  const cmd = defectTaskCommand(entry({ defect: { threshold: 2, owner: "dev-role", consumer: "user-check" } }), projectId, card, [occurrence("T-1", "1 号群"), occurrence("T-2", "2 号群")]);
  assert.equal(cmd.taskId, card.taskId);
  assert.equal(cmd.consumer, "user-check");
  assert.match(cmd.content, /1 号群｜单号 T-1/);
  assert.match(cmd.content, /2 号群｜单号 T-2/);
  assert.match(cmd.content, /复发.*30000000-0000-4000-8000-000000000001/);
  assert.equal(commandSchema.safeParse(cmd).success, true, "the command is a valid task.create");
});
