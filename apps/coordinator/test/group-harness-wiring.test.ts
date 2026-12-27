// Without a groupHarness entry, or with only disabled ones, the harness does nothing (acceptance of main 2043c751, §5): the pump's round
// touches no store, runtime, Task or message, a Turn's context is left as it is, and the send gate only observes. main.ts reads the
// configuration through harnessWiring, so these are the paths it takes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { groupHarnessConfigurationSchema, type GroupHarnessEntry } from "../src/group-harness/configuration.ts";
import type { HarnessContextStore } from "../src/group-harness/context.ts";
import { GroupHarnessPump, type GroupHarnessDeps } from "../src/group-harness/pump.ts";
import { GroupHarnessConfigurationError, HARNESS_MAX_POLL_MS, harnessErrorReporter, harnessPollMs, harnessWiring } from "../src/group-harness/wiring.ts";
import { DEFAULT_GATE_SETTINGS } from "../src/group-harness/outbound.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const entry = (more: Record<string, unknown> = {}): GroupHarnessEntry => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "h", defect: { owner: "dev" }, ...more }])[0]!;
/** Every dependency but the configuration fails the test when it is used. */
function untouched(entries: () => Promise<GroupHarnessEntry[]>): { deps: GroupHarnessDeps; rounds: () => number } {
  let rounds = 0;
  const no = (what: string) => (): never => { throw new Error(`${what} was used`); };
  return { rounds: () => rounds, deps: {
    canWrite: () => true, entries: async () => { rounds++; return entries(); }, now: () => "2026-12-22T02:00:00.000Z", onError: error => { throw error; },
    store: no("store"), items: no("items"), principal: no("principal"), taskVersion: no("taskVersion"), teamVersion: no("teamVersion"), execute: no("execute"),
    takeovers: no("takeovers"), post: no("post"), incoming: no("incoming"), orders: no("orders"), afterObserved: no("afterObserved"),
  } };
}

test("a round with no entry, or only disabled ones, reads the configuration and nothing else", async () => {
  for (const entries of [[], [entry({ enabled: false })]]) {
    const h = untouched(async () => entries);
    const pump = new GroupHarnessPump(h.deps);
    await pump.tick();
    await pump.tick();
    assert.equal(h.rounds(), 2, "the configuration is read once a round");
  }
  // Without the write lease the configuration is not even read.
  const idle = untouched(async () => [entry()]);
  await new GroupHarnessPump({ ...idle.deps, canWrite: () => false }).tick();
  assert.equal(idle.rounds(), 0);
});

test("main.ts wiring: enabled entries only, the interval, the send gate's mode, and the Turn context", async () => {
  let loads = 0;
  const wiring = (entries: GroupHarnessEntry[] | undefined) => harnessWiring(async () => { loads++; return { groupHarness: entries }; });
  assert.deepEqual(await wiring(undefined).entries(), [], "no groupHarness in the file");
  assert.deepEqual((await wiring([entry({ enabled: false }), entry({ projectId: "10000000-0000-4000-8000-000000000402" })]).entries()).map(e => e.projectId),
    ["10000000-0000-4000-8000-000000000402"]);
  assert.equal(harnessPollMs(undefined), HARNESS_MAX_POLL_MS);
  assert.equal(harnessPollMs([]), HARNESS_MAX_POLL_MS);
  assert.equal(harnessPollMs([entry({ pollIntervalMs: 5000 }), entry({ pollIntervalMs: 60_000 })]), 5000);
  assert.equal(harnessPollMs([entry({ pollIntervalMs: 60_000 })]), HARNESS_MAX_POLL_MS, "an entry asks for shorter, never longer");
  assert.equal(await wiring(undefined).sendGate(projectId), "observe");
  assert.equal(await wiring([entry({ sendGate: "enforce", enabled: false })]).sendGate(projectId), "observe");
  assert.equal(await wiring([entry({ sendGate: "enforce" })]).sendGate(projectId), "enforce");
  const group = "50000000-0000-4000-8000-000000000001";
  assert.deepEqual(await wiring(undefined).gateSettings(projectId, group), DEFAULT_GATE_SETTINGS);
  assert.deepEqual(await wiring([entry({ enabled: false, gateRules: { answerSimilarity: 0.5 } })]).gateSettings(projectId, group), DEFAULT_GATE_SETTINGS, "a disabled entry");
  const tuned = await wiring([entry({ gateRules: { answerSimilarity: 0.5 }, groups: [{ groupId: group, owners: [{ senderId: "wxid_lead_a", label: "负责人甲" }] }] })]).gateSettings(projectId, group);
  assert.deepEqual([tuned.tuning.answerSimilarity, tuned.owners.map(o => o.label)], [0.5, ["负责人甲"]]);
  // A groupHarness section that does not parse: the pump's round fails and reports it. The send gate fails too, never reading it as "observe"
  // (an enforcing project would let everything through): /outbound answers 5xx and the CLI treats the gate as unavailable.
  const broken = harnessWiring(async () => ({ groupHarness: undefined, groupHarnessError: "Invalid groupHarness configuration, the harness is off: 0.gateRules.answerSimilarity: Too small" }));
  await assert.rejects(broken.entries(), (e: Error) => e instanceof GroupHarnessConfigurationError && /0\.gateRules\.answerSimilarity/.test(e.message));
  await assert.rejects(broken.sendGate(projectId), GroupHarnessConfigurationError);
  await assert.rejects(broken.gateSettings(projectId, group), GroupHarnessConfigurationError);

  const asked: string[] = [];
  const store = (): HarnessContextStore => ({
    sessionGroup: async () => { asked.push("sessionGroup"); return { groupId: "50000000-0000-4000-8000-000000000001", label: "1 号群", state: "active", sessionActorId: "assistant" }; },
    practices: async () => { asked.push("practices"); return []; },
    takeovers: async () => { asked.push("takeovers"); return []; },
  });
  const extra = () => async () => { asked.push("extra"); return ["单 A-1 该换号了"]; };
  const owned = { projectId, target: { kind: "owned", sessionId: "40000000-0000-4000-8000-000000000001" } };
  loads = 0;
  assert.equal(await wiring([entry()]).roleContext({ projectId, target: { kind: "external" } }, "角色", store, extra), "角色");
  assert.equal(loads, 0, "another kind of Session: the configuration is not read");
  for (const entries of [undefined, [], [entry({ enabled: false })], [entry({ projectId: "10000000-0000-4000-8000-000000000402" })]])
    assert.equal(await wiring(entries).roleContext(owned, "角色", store, extra), "角色");
  assert.deepEqual(asked, [], "no enabled entry for the project: the store is never asked and the context is unchanged");
  const context = await wiring([entry()]).roleContext(owned, "角色", store, extra);
  assert.match(context!, /^角色\n/);
  assert.match(context!, /单 A-1 该换号了/);
  assert.deepEqual(asked.sort(), ["extra", "practices", "sessionGroup", "takeovers"]);
});

test("the pump's error report says why the configuration is invalid, once per reason, and prints no other error's message", async () => {
  const lines: string[] = [];
  const report = harnessErrorReporter(line => lines.push(line));
  const invalid = (detail: string) => new GroupHarnessConfigurationError(detail);
  report(invalid("0.gateRules.answerSimilarity: Too small"), "round");
  report(invalid("0.gateRules.answerSimilarity: Too small"), "round");
  assert.equal(lines.length, 1, "the same reason every 15 seconds is printed once");
  assert.match(lines[0]!, /configuration is invalid: 0\.gateRules\.answerSimilarity: Too small/);
  report(invalid("0: Unrecognized key: \"sendgate\""), "round");
  assert.equal(lines.length, 2, "a new reason is printed");
  report(Object.assign(new Error("duplicate key value violates unique constraint: Key (text)=(尾号 4421)"), { code: "23505" }), "observe p-1");
  assert.equal(lines[2], "Group harness observe p-1 failed (23505); it is tried again next round.");
  report(new TypeError("x is undefined"), "round");
  report(invalid("0: Unrecognized key: \"sendgate\""), "round");
  assert.deepEqual([lines.length, lines[3]], [5, "Group harness round failed (TypeError); it is tried again next round."], "after another failure the reason is printed again");
  assert.ok(!lines.join("\n").includes("4421"), "no row value is printed");
  // Through the pump: a broken configuration reaches the report as GroupHarnessConfigurationError.
  const broken = harnessWiring(async () => ({ groupHarnessError: "0.gateRules.answerSimilarity: Too small" }));
  await broken.entries().catch(error => report(error, "round"));
  assert.match(lines.at(-1)!, /Group harness is off until the configuration is fixed: .*answerSimilarity/);
});
