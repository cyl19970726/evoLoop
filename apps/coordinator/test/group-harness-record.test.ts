// The harness's record mode (docs/architecture/group-assistant-harness.md §7): by default an enabled entry only records. It observes every Turn and
// keeps what it saw, and does nothing: no defect Task, no message to a group assistant, no daily list, no harness part in a Turn's context, and the
// send gate only observes. Moving to act acts on the Turns that come after; what was recorded is never acted on later. The stored incoming text of
// a project without an enabled entry is still cleared on time.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DailyTodo, DetectedTakeover, DutyGroup, Takeover, TurnObservation, UnobservedGroupTurn } from "@evoloop/adapter-postgres/group-harness";
import { acts, groupHarnessConfigurationSchema, type GroupHarnessEntry } from "../src/group-harness/configuration.ts";
import { withHarnessContext, type HarnessContextStore } from "../src/group-harness/context.ts";
import { sendGateModeOf } from "../src/group-harness/outbound.ts";
import { GroupHarnessPump, type GroupHarnessDeps, type OrderStore } from "../src/group-harness/pump.ts";

const projectId = "10000000-0000-4000-8000-000000000401", other = "10000000-0000-4000-8000-000000000402";
const groupId = "50000000-0000-4000-8000-000000000001";
const entry = (more: Record<string, unknown> = {}): GroupHarnessEntry => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, actorId: "ops-harness",
  defect: { owner: "dev" }, timeZone: "UTC", quietStart: false, groups: [{ groupId, owners: [{ senderId: "wxid_owner", label: "负责人" }] }], ...more }])[0]!;
const page = (events: unknown[]) => JSON.stringify({ events, has_more: false, next_cursor: 99 });
const items = (cursor: number) => [
  { type: "commandExecution", command: "python3 wechat.py read --id g", exitCode: 0,
    aggregatedOutput: page([{ cursor, direction: "incoming", kind: "message", message: { sender: "wxid_owner", text: "A-1 检查下" } }]) },
  { type: "commandExecution", command: "tte order fail", exitCode: 1,
    aggregatedOutput: `EVOLOOP-PLATFORM {"op":"order.fail","ok":false,"code":"FORBIDDEN","order":"A-1","account":"acc-1"}` },
];

function harness(config: { entry: GroupHarnessEntry }) {
  const now = "2026-12-24T11:00:00.000Z";
  const turns: UnobservedGroupTurn[] = [];
  const observed: Array<[string, boolean]> = [];
  const acted: string[] = [];
  const noticed: Array<[string, string]> = [];
  const applied: number[] = [];
  const orders: OrderStore = {
    applyResults: async (_turn, _results, _at, failuresBeforeReminder) => { applied.push(failuresBeforeReminder); return []; },
    remindStalled: async () => { acted.push("remindStalled"); return []; }, remindDue: async () => { acted.push("remindDue"); return []; },
    remindersAwaitingPost: async () => [], markReminderPost: async () => {},
    dutyGroups: async (): Promise<DutyGroup[]> => { acted.push("dutyGroups"); return [{ groupId, sessionId: "s-1", label: "一号群" }]; },
    orders: async () => [], dailyTodo: async () => null,
    recordDailyTodo: async todo => { acted.push("recordDailyTodo"); return { ...todo, createdAt: todo.at, messageId: null, postedAt: null, refusal: null } as DailyTodo; },
    dailyTodosAwaitingPost: async () => [], markDailyTodoPost: async () => {},
  };
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [config.entry], now: () => now, onError: error => { throw error; },
    store: () => ({
      unobservedTurns: async () => turns.filter(t => !observed.some(([id]) => id === t.turnId)),
      recordObservation: async (observation: TurnObservation, _threshold, options = {}) => { observed.push([observation.turn.turnId, options.quiet === true]); return true; },
      startedAt: async () => null,
      cardsAwaitingTask: async () => { acted.push("cardsAwaitingTask"); return []; }, markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [],
    }),
    items: async (_p, _s, turnId) => items(Number(turnId.slice(1))),
    principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => { acted.push("execute"); return { status: "applied" }; },
    takeovers: () => ({
      recordTakeovers: async (detected: readonly DetectedTakeover[]) => detected.map((_, i) => ({ takeoverId: `k-${observed.length}-${i}` }) as Takeover),
      takeoversAwaitingNotice: async () => { acted.push("takeoversAwaitingNotice"); return []; },
      markNotice: async (id, result) => { noticed.push([id, "refusal" in result ? result.refusal : "posted"]); },
    }),
    orders: () => orders,
    post: async () => { acted.push("post"); return { ok: true }; },
  };
  const addTurn = (turnId: string) => turns.push({ groupId, sessionId: "s-1", turnId, messageId: "m", startedAt: now, settledAt: now });
  return { pump: new GroupHarnessPump(deps), addTurn, observed, acted, noticed, applied };
}

test("an enabled entry only records by default: every Turn is kept, nothing is acted on, and moving to act acts only on the Turns after", async () => {
  const config = { entry: entry() };
  assert.equal(config.entry.mode, "record", "record is the default");
  assert.equal(acts(config.entry), false);
  const h = harness(config);
  h.addTurn("t1");
  await h.pump.tick();
  assert.deepEqual(h.observed, [["t1", true]], "observed and recorded, as a quiet Turn: its rejection counts on the card without asking for a Task");
  assert.deepEqual(h.noticed, [["k-1-0", "RECORD_ONLY"]], "its takeover is kept for the ledger and marked never to be told");
  assert.deepEqual(h.applied, [0], "its order failure counts and can never reach a reminder");
  assert.deepEqual(h.acted, ["takeoversAwaitingNotice"], "no defect Task, no reminder, no daily list, nothing posted: only the takeovers still waiting are looked at, to be marked");

  config.entry = entry({ mode: "act" });
  h.addTurn("t2");
  await h.pump.tick();
  assert.deepEqual(h.observed, [["t1", true], ["t2", false]], "t1 is not observed again; t2 is acted on");
  assert.deepEqual(h.noticed, [["k-1-0", "RECORD_ONLY"]], "a takeover seen while acting waits for its notice as before");
  assert.deepEqual(h.applied, [0, 2], "the order rule applies from now on");
  assert.ok(["cardsAwaitingTask", "takeoversAwaitingNotice", "remindStalled", "dutyGroups"].every(step => h.acted.includes(step)), h.acted.join(", "));
});

test("while recording, the send gate only observes and a Turn's context is left as it is", async () => {
  const recording = entry({ sendGate: "enforce" }), acting = entry({ sendGate: "enforce", mode: "act" });
  assert.equal(sendGateModeOf([recording], projectId), "observe", "sendGate enforce is not applied while the entry only records");
  assert.equal(sendGateModeOf([acting], projectId), "enforce");
  const asked: string[] = [];
  const store: HarnessContextStore = { sessionGroup: async () => { asked.push("sessionGroup"); return { groupId, label: "一号群", state: "active", sessionActorId: "assistant" }; },
    practices: async () => [], takeovers: async () => [] };
  assert.equal(await withHarnessContext("Role context", { projectId, sessionId: "s-1" }, [recording], store), "Role context");
  assert.notEqual(await withHarnessContext("Role context", { projectId, sessionId: "s-1" }, [acting], store), null, "acting: the store is asked");
  assert.deepEqual(asked, ["sessionGroup"], "only the acting entry asked");
});

test("stored incoming text of a project without an enabled entry is cleared hourly, also while the configuration is invalid", async () => {
  const calls: Array<[string, string[]]> = [];
  let now = "2026-12-24T11:00:00.000Z", broken = false;
  const recording = entry(), off = { ...entry({ projectId: other }), enabled: false };
  const pump = new GroupHarnessPump({
    canWrite: () => true, now: () => now, onError: () => {},
    entries: async () => { if (broken) throw new Error("groupHarness configuration is invalid: 0.mode: Invalid option"); return [recording, off]; },
    store: () => ({ unobservedTurns: async () => [], recordObservation: async () => true, cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    pruneLeftoverIncoming: async (before, keep) => { calls.push([before, [...keep]]); return 0; },
  });
  await pump.tick();
  await pump.tick();
  assert.deepEqual(calls, [["2026-12-10T11:00:00.000Z", [projectId]]], "14 days; a recording entry keeps its own retention, a disabled one does not; once an hour");
  now = "2026-12-24T12:00:01.000Z"; broken = true;
  await pump.tick();
  assert.deepEqual(calls[1], ["2026-12-10T12:00:01.000Z", [projectId]],
    "an invalid configuration: a project the last readable configuration enabled keeps its own retention; any other is cleared after 14 days");
});

test("from record to act: takeovers recorded while recording never reach the group assistant, not even when their mark failed at first", async () => {
  const recorded: Array<{ takeoverId: string; noticeRefusal: string | null }> = [{ takeoverId: "k-old", noticeRefusal: null }];
  let failMark = true;
  const config = { entry: entry() };
  const pump = new GroupHarnessPump({
    canWrite: () => true, entries: async () => [config.entry], now: () => "2026-12-24T11:00:00.000Z", onError: () => {},
    store: () => ({ unobservedTurns: async () => [], recordObservation: async () => true, cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    takeovers: () => ({
      recordTakeovers: async () => [],
      takeoversAwaitingNotice: async () => recorded.filter(t => t.noticeRefusal === null) as Takeover[],
      markNotice: async (id, result) => {
        if (failMark) throw new Error("connection reset");
        recorded.find(t => t.takeoverId === id)!.noticeRefusal = "refusal" in result ? result.refusal : null;
      },
    }),
    post: async () => { throw new Error("nothing is posted"); },
  });
  await pump.tick();
  assert.equal(recorded[0]!.noticeRefusal, null, "the mark failed: still waiting");
  failMark = false;
  await pump.tick();
  assert.equal(recorded[0]!.noticeRefusal, "RECORD_ONLY", "a later round marks it, while still recording");
  config.entry = entry({ mode: "act" });
  await pump.tick();   // acting now: nothing is waiting, so nothing is posted (post would throw)
  // The next Turn's context asks only for takeovers that may be told.
  const asked: unknown[] = [];
  const store: HarnessContextStore = { sessionGroup: async () => ({ groupId, label: "一号群", state: "active", sessionActorId: "assistant" }), practices: async () => [],
    takeovers: async filter => { asked.push(filter); return []; } };
  await withHarnessContext(null, { projectId, sessionId: "s-1" }, [config.entry], store);
  assert.deepEqual(asked, [{ sessionId: "s-1", state: "open", limit: 50, told: true }]);
});

test("while the configuration cannot be read, a project keeps the retention its last readable configuration gave", async () => {
  const pruned: Array<[string, string]> = [];
  let broken = false, now = "2026-12-24T11:00:00.000Z";
  const pump = new GroupHarnessPump({
    canWrite: () => true, now: () => now, onError: () => {},
    entries: async () => { if (broken) throw new Error("invalid"); return [entry({ incomingRetentionDays: 30 })]; },
    store: () => ({ unobservedTurns: async () => [], recordObservation: async () => true, cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    incoming: project => ({ recordIncoming: async () => {}, pruneIncoming: async before => { pruned.push([project, before]); return 0; } }),
    pruneLeftoverIncoming: async () => 0,
  });
  await pump.tick();
  now = "2026-12-24T12:00:01.000Z"; broken = true;
  await pump.tick();
  assert.deepEqual(pruned, [[projectId, "2026-11-24T11:00:00.000Z"], [projectId, "2026-11-24T12:00:01.000Z"]], "30 days, also while the configuration is invalid");
});
