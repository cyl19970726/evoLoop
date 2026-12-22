// Without a groupHarness entry, or with only disabled ones, the harness does nothing (acceptance of main 2043c751, §5): the pump's round
// touches no store, runtime, Task or message, a Turn's context is left as it is, and the send gate only observes. main.ts reads the
// configuration through harnessWiring, so these are the paths it takes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { groupHarnessConfigurationSchema, type GroupHarnessEntry } from "../src/group-harness/configuration.ts";
import type { HarnessContextStore } from "../src/group-harness/context.ts";
import { GroupHarnessPump, type GroupHarnessDeps } from "../src/group-harness/pump.ts";
import { HARNESS_MAX_POLL_MS, harnessPollMs, harnessWiring } from "../src/group-harness/wiring.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const entry = (more: Record<string, unknown> = {}): GroupHarnessEntry => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "h", defect: { owner: "dev" }, ...more }])[0]!;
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
  const wiring = (entries: GroupHarnessEntry[] | undefined) => harnessWiring(async () => { loads++; return entries; });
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

  const asked: string[] = [];
  const store = (): HarnessContextStore => ({
    sessionGroup: async () => { asked.push("sessionGroup"); return { groupId: "50000000-0000-4000-8000-000000000001", label: "JUN 群", state: "active", sessionActorId: "assistant" }; },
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
