// The harness's start on a project (acceptance L4): it looks back only firstLookbackHours, and with quietStart the Turns from before the start
// are only recorded — no defect Task, no takeover, no order reminder, and no daily list on the day it started after the list's time.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DailyTodo, DetectedTakeover, DutyGroup, OrderResult, TurnObservation, UnobservedGroupTurn } from "@evoloop/adapter-postgres/group-harness";
import { groupHarnessConfigurationSchema, type GroupHarnessEntry } from "../src/group-harness/configuration.ts";
import { GroupHarnessPump, type GroupHarnessDeps, type OrderStore } from "../src/group-harness/pump.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const groupId = "50000000-0000-4000-8000-000000000001";
const entry = (more: Record<string, unknown> = {}): GroupHarnessEntry => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "ops-harness",
  defect: { owner: "dev" }, timeZone: "UTC", groups: [{ groupId, owners: [{ senderId: "wxid_owner", label: "负责人" }] }], ...more }])[0]!;
const page = (events: unknown[]) => JSON.stringify({ events, has_more: false, next_cursor: 99 });
/** One Turn's items: an owner asking to check, and a platform rejection on order A-1. */
const items = (cursor: number) => [
  { type: "commandExecution", command: "python3 wechat.py read --id g", exitCode: 0,
    aggregatedOutput: page([{ cursor, direction: "incoming", kind: "message", message: { sender: "wxid_owner", text: "A-1 检查下" } }]) },
  { type: "commandExecution", command: "tte order fail", exitCode: 1,
    aggregatedOutput: `EVOLOOP-PLATFORM {"op":"order.fail","ok":false,"code":"FORBIDDEN","order":"A-1","account":"acc-1"}` },
];

function harness(now: { at: string }, config: GroupHarnessEntry) {
  const turns: UnobservedGroupTurn[] = [];
  const observations: Array<{ observation: TurnObservation; quiet: boolean }> = [];
  const asked: Array<{ lookbackHours: number; notBefore: string | null | undefined }> = [];
  const occurrences: Array<{ quiet: boolean }> = [];
  let cardState: "counting" | "task_pending" = "counting";
  const takeovers: DetectedTakeover[][] = [];
  const applied: number[] = [];
  const todos: DailyTodo[] = [];
  const orders: OrderStore = {
    applyResults: async (_turn, _results: readonly OrderResult[], _at, failuresBeforeReminder) => { applied.push(failuresBeforeReminder); return []; },
    remindStalled: async () => [], remindDue: async () => [], remindersAwaitingPost: async () => [], markReminderPost: async () => {},
    dutyGroups: async (): Promise<DutyGroup[]> => [{ groupId, sessionId: "s-1", label: "JUN 群" }],
    orders: async () => [], dailyTodo: async (_g, day) => todos.find(t => t.day === day) ?? null,
    recordDailyTodo: async todo => { const saved: DailyTodo = { ...todo, createdAt: todo.at, messageId: null, postedAt: null, refusal: null }; todos.push(saved); return saved; },
    dailyTodosAwaitingPost: async () => [], markDailyTodoPost: async () => {},
  };
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [config], now: () => now.at, onError: error => { throw error; },
    store: () => ({
      unobservedTurns: async (lookbackHours, _limit, notBefore) => {
        asked.push({ lookbackHours, notBefore });
        return turns.filter(t => !observations.some(o => o.observation.turn.turnId === t.turnId) && (!notBefore || t.settledAt >= notBefore)
          && Date.parse(t.settledAt) > Date.parse(now.at) - lookbackHours * 3_600_000);
      },
      recordObservation: async (observation, threshold, options = {}) => {
        observations.push({ observation, quiet: options.quiet === true });
        for (const _ of observation.rejections) {
          occurrences.push({ quiet: options.quiet === true });
          if (cardState === "counting" && occurrences.length >= threshold && !options.quiet) cardState = "task_pending";
        }
        return true;
      },
      startedAt: async () => observations.map(o => o.observation.observedAt).sort()[0] ?? null,
      cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [],
    }),
    items: async (_p, _s, turnId) => items(Number(turnId.slice(1))),
    principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    takeovers: () => ({ recordTakeovers: async detected => { takeovers.push([...detected]); return []; }, takeoversAwaitingNotice: async () => [], markNotice: async () => {} }),
    orders: () => orders,
    post: async () => ({ ok: true }),
  };
  const addTurn = (turnId: string, settledAt: string) => turns.push({ groupId, sessionId: "s-1", turnId, messageId: "m", startedAt: settledAt, settledAt });
  return { pump: new GroupHarnessPump(deps), addTurn, observations, asked, occurrences, card: () => cardState, takeovers, applied, todos };
}

test("on its first round the harness looks back two hours only; what it finds there is recorded, not acted on", async () => {
  const now = { at: "2026-12-22T11:00:00.000Z" };
  const h = harness(now, entry());
  h.addTurn("t1", "2026-12-21T12:00:00.000Z");   // inside the 72-hour window, outside the first look-back
  h.addTurn("t2", "2026-12-22T09:30:00.000Z");
  h.addTurn("t3", "2026-12-22T10:30:00.000Z");
  await h.pump.tick();
  assert.deepEqual(h.asked[0], { lookbackHours: 72, notBefore: "2026-12-22T09:00:00.000Z" });
  assert.deepEqual(h.observations.map(o => [o.observation.turn.turnId, o.quiet]), [["t2", true], ["t3", true]]);
  assert.deepEqual([h.occurrences.length, h.card()], [2, "counting"], "two rejections counted, the threshold of 2 reached, but no Task from history");
  assert.deepEqual([h.takeovers.length, h.applied], [0, [0, 0]], "no takeover looked for; the order failures can never reach a reminder");
  assert.equal(h.todos.length, 0, "started at 11:00, after the 10:00 list: today's list is not sent");

  // Later rounds keep the start: the 72-hour window never reaches before it, and a new Turn is acted on.
  now.at = "2026-12-22T11:05:00.000Z";
  h.addTurn("t4", "2026-12-22T11:04:00.000Z");
  await h.pump.tick();
  assert.equal(h.asked.at(-1)!.notBefore, "2026-12-22T09:00:00.000Z");
  assert.deepEqual(h.observations.map(o => o.observation.turn.turnId), ["t2", "t3", "t4"], "t1 stays unobserved");
  assert.deepEqual([h.observations.at(-1)!.quiet, h.card(), h.takeovers.length, h.applied.at(-1)], [false, "task_pending", 1, 2],
    "the first live rejection, with the history counted, makes the Task; the takeover is recorded; reminders count again");
  assert.equal(h.todos.length, 0);
  now.at = "2026-12-23T10:00:00.000Z";
  await h.pump.tick();
  assert.deepEqual(h.todos.map(t => t.day), ["2026-12-23"], "the next day's list goes out");
});

test("a start before the list's time keeps today's list; quietStart false acts on history; without a tracked start nothing changes", async () => {
  const early = harness({ at: "2026-12-22T09:00:00.000Z" }, entry());
  await early.pump.tick();
  assert.equal(early.todos.length, 0, "not 10:00 yet");
  const clock = { at: "2026-12-22T09:00:00.000Z" };
  const morning = harness(clock, entry());
  await morning.pump.tick();
  clock.at = "2026-12-22T10:01:00.000Z";
  await morning.pump.tick();
  assert.deepEqual(morning.todos.map(t => t.day), ["2026-12-22"], "started at 09:00: today's list is sent at 10:00");

  const loud = harness({ at: "2026-12-22T11:00:00.000Z" }, entry({ quietStart: false, firstLookbackHours: 3 }));
  loud.addTurn("t1", "2026-12-22T08:30:00.000Z");
  loud.addTurn("t2", "2026-12-22T10:30:00.000Z");
  await loud.pump.tick();
  assert.deepEqual(loud.asked[0]!.notBefore, "2026-12-22T08:00:00.000Z");
  assert.deepEqual([loud.observations.every(o => !o.quiet), loud.card(), loud.takeovers.length, loud.todos.length], [true, "task_pending", 2, 1]);
});
