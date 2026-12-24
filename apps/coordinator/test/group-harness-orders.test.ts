import assert from "node:assert/strict";
import { test } from "node:test";
import type { DailyTodo, DutyGroup, GroupOrder, OrderReminder } from "@evoloop/adapter-postgres/group-harness";
import { groupHarnessConfigurationSchema, type GroupHarnessEntry } from "../src/group-harness/configuration.ts";
import { recognizeTurn } from "../src/group-harness/recognize.ts";
import { dailyTodoMessage, durationText, localClock, orderResults, remindAtMessage, reminderLines, stalledText } from "../src/group-harness/orders.ts";
import { GroupHarnessPump, type GroupHarnessDeps, type OrderStore } from "../src/group-harness/pump.ts";
import { TURN_CONTEXT_LIMIT, withHarnessContext } from "../src/group-harness/context.ts";

const projectId = "10000000-0000-4000-8000-000000000401";
const groupId = "50000000-0000-4000-8000-000000000001";
const otherGroup = "50000000-0000-4000-8000-000000000002";
const entry = (more: Record<string, unknown> = {}): GroupHarnessEntry => groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "ops-harness", defect: { owner: "dev" },
  groups: [{ groupId: otherGroup, dailyTodo: false }], ...more }])[0]!;
const order = (ref: string, more: Partial<GroupOrder> = {}): GroupOrder => ({ groupId, groupLabel: "JUN 群", orderRef: ref, sessionId: "s-1", accountRef: null, step: null,
  stepSince: "2026-12-20T02:00:00.000Z", lastProgressAt: "2026-12-20T02:00:00.000Z", consecutiveFailures: 0, lastFailureAt: null, lastErrorCode: null, waitingOn: null,
  remindAt: null, remindNote: null, note: null, state: "open", doneAt: null, doneBy: null, createdAt: "x", updatedAt: "x", version: 1, ...more });

test("results that name an order carry their step, or the operation when the platform gives none", () => {
  const out = (lines: string[]) => ({ type: "commandExecution", command: "tte order", aggregatedOutput: lines.join("\n"), exitCode: 0 });
  const facts = recognizeTurn([out([
    `EVOLOOP-PLATFORM {"op":"order.mark_failed","ok":false,"code":"FORBIDDEN_ORDER","status":403,"order":"A-1","account":"acc-7"}`,
    `EVOLOOP-PLATFORM {"op":"order.create","ok":true,"order":"A-2","step":"等 KYC","write":true}`,
    `EVOLOOP-PLATFORM {"op":"account.check","ok":true}`,
  ])], []);
  assert.deepEqual(orderResults(facts), [{ orderRef: "A-1", ok: false, code: "FORBIDDEN_ORDER", accountRef: "acc-7", step: "order.mark_failed" },
    { orderRef: "A-2", ok: true, code: null, accountRef: null, step: "等 KYC" }]);
});

test("local time follows the configured zone; durations read as people say them", () => {
  assert.deepEqual(localClock("2026-12-21T02:00:00.000Z", "Asia/Shanghai"), { day: "2026-12-21", minutes: 600 });
  assert.deepEqual(localClock("2026-12-21T17:30:00.000Z", "Asia/Shanghai"), { day: "2026-12-22", minutes: 90 });
  assert.deepEqual(localClock("2026-12-21T17:30:00.000Z", "UTC"), { day: "2026-12-21", minutes: 1050 });
  assert.equal(durationText("2026-12-21T00:00:00Z", "2026-12-21T00:40:00Z"), "40 分钟");
  assert.equal(durationText("2026-12-20T00:00:00Z", "2026-12-21T02:00:00Z"), "26 小时");
  assert.equal(durationText("2026-12-18T00:00:00Z", "2026-12-21T02:00:00Z"), "3 天 2 小时");
  assert.throws(() => entry({ timeZone: "Mars/Olympus" }));
  assert.throws(() => entry({ orders: { dailyTodoAt: "25:00" } }));
  assert.equal(entry().orders.dailyTodoAt, "10:00");
});

test("the daily list shows the longest stuck first, at most the limit, split by who acts", () => {
  const orders = Array.from({ length: 10 }, (_, i) => order(`O-${i}`, { stepSince: `2026-12-${String(10 + i).padStart(2, "0")}T02:00:00.000Z`, step: i % 2 ? "等 KYC" : null,
    waitingOn: i % 3 === 0 ? "them" : i % 3 === 1 ? "us" : null, remindAt: i === 0 ? "2026-12-21T07:00:00.000Z" : null }));
  const message = dailyTodoMessage({ groupLabel: "JUN 群", groupId, day: "2026-12-21", orders: [...orders, order("X", { state: "done" })], now: "2026-12-21T02:00:00.000Z", timeZone: "Asia/Shanghai", limit: 8 });
  assert.equal(message.listed, 8);
  const text = message.text!;
  assert.match(text, /本群 10 单没办完，下面是卡得最久的 8 单/);
  assert.match(text, /等对方做：\n- O-0｜步骤未记｜已 11 天｜下次提醒 12-21 15:00\n- O-3｜卡在「等 KYC」/);
  assert.match(text, /等我们做（含未标等谁的）：\n- O-1｜/);
  assert.ok(!/O-8|O-9|\bX\b/.test(text), "the most recent and the closed are left out");
  assert.deepEqual(dailyTodoMessage({ groupLabel: "g", groupId, day: "d", orders: [order("X", { state: "done" })], now: "n", timeZone: "UTC", limit: 8 }), { text: null, listed: 0 });
  assert.match(stalledText(order("A-1", { step: "等 KYC", waitingOn: "them" }), "2026-12-22T02:00:00.000Z", "Asia/Shanghai"), /单 A-1 已 2 天没有进展（卡在「等 KYC」，等对方；上次进展 12-20 10:00）/);
  assert.match(remindAtMessage(order("A-1", { remindAt: "2026-12-21T07:00:00.000Z", remindNote: "催对方补 KYC 照片" }), "JUN 群", "Asia/Shanghai"),
    /约定 12-21 15:00 提醒对方[\s\S]*催对方补 KYC 照片[\s\S]*--group 50000000-0000-4000-8000-000000000001/);
  assert.deepEqual(reminderLines([]), []);
});

function orderStore(state: { orders: GroupOrder[]; reminders: OrderReminder[]; todos: DailyTodo[]; applied: unknown[] }): OrderStore {
  return {
    applyResults: async (turn, results, at, threshold) => { state.applied.push({ turn: turn.turnId, results, at, threshold }); return []; },
    remindStalled: async (now, hours, text) => {
      const out: OrderReminder[] = [];
      for (const o of state.orders.filter(o => o.state === "open" && Date.parse(o.lastProgressAt) <= Date.parse(now) - hours * 3_600_000))
        if (!state.reminders.some(r => r.orderRef === o.orderRef && r.reason === "stalled" && r.basis === o.lastProgressAt)) {
          const r: OrderReminder = { reminderId: `st-${o.orderRef}`, groupId: o.groupId, orderRef: o.orderRef, sessionId: o.sessionId, reason: "stalled", basis: o.lastProgressAt, text: text(o),
            createdAt: now, deliveredAt: null, messageId: null, refusal: null };
          state.reminders.push(r); out.push(r);
        }
      return out;
    },
    remindDue: async (now, text) => {
      const out: OrderReminder[] = [];
      for (const o of state.orders.filter(o => o.state === "open" && o.remindAt && o.remindAt <= now))
        if (!state.reminders.some(r => r.orderRef === o.orderRef && r.reason === "remind_at" && r.basis === o.remindAt)) {
          const r: OrderReminder = { reminderId: `ra-${o.orderRef}-${o.remindAt}`, groupId: o.groupId, orderRef: o.orderRef, sessionId: o.sessionId, reason: "remind_at", basis: o.remindAt!,
            text: text(o), createdAt: now, deliveredAt: null, messageId: null, refusal: null };
          state.reminders.push(r); out.push(r);
        }
      return out;
    },
    remindersAwaitingPost: async () => state.reminders.filter(r => r.reason === "remind_at" && !r.messageId && !r.refusal),
    markReminderPost: async (id, result) => { const r = state.reminders.find(x => x.reminderId === id)!; if ("messageId" in result) { r.messageId = result.messageId; r.deliveredAt = result.at; } else r.refusal = result.refusal; },
    dutyGroups: async (): Promise<DutyGroup[]> => [{ groupId, sessionId: "s-1", label: "JUN 群" }, { groupId: otherGroup, sessionId: "s-2", label: "内部群" }],
    dailyTodo: async (g, day) => state.todos.find(t => t.groupId === g && t.day === day) ?? null,
    orders: async filter => state.orders.filter(o => o.groupId === filter.groupId && (!filter.state || o.state === filter.state)),
    recordDailyTodo: async todo => { const saved: DailyTodo = { ...todo, createdAt: todo.at, messageId: null, postedAt: null, refusal: null }; state.todos.push(saved); return saved; },
    dailyTodosAwaitingPost: async () => state.todos.filter(t => t.text && !t.messageId && !t.refusal),
    markDailyTodoPost: async (g, day, result) => { const t = state.todos.find(x => x.groupId === g && x.day === day)!; if ("messageId" in result) { t.messageId = result.messageId; t.postedAt = result.at; } else t.refusal = result.refusal; },
  };
}
function harness(now: { at: string }, store: OrderStore, posts: Array<{ sessionId: string; content: string; messageId: string }>, refuse = false) {
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [entry()], now: () => now.at, onError: (error) => { throw error; },
    store: () => ({ unobservedTurns: async () => [], recordObservation: async () => true, cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [], principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    orders: () => store,
    post: async (_entry, sessionId, content, messageId) => { if (refuse) return { ok: false, definitelyRejected: true, reason: "CHANNEL_REQUIRED" }; posts.push({ sessionId, content, messageId }); return { ok: true }; },
  };
  return new GroupHarnessPump(deps);
}

test("an agreed reminder time wakes the group assistant once; a stall waits for the context; a refusal is kept", async () => {
  const state = { orders: [order("A-1", { remindAt: "2026-12-21T07:00:00.000Z", remindNote: "催 KYC", lastProgressAt: "2026-12-21T01:00:00.000Z" }), order("A-2", { lastProgressAt: "2026-12-19T01:00:00.000Z" })],
    reminders: [] as OrderReminder[], todos: [] as DailyTodo[], applied: [] };
  const posts: Array<{ sessionId: string; content: string; messageId: string }> = [];
  const now = { at: "2026-12-21T06:59:00.000Z" };
  const pump = harness(now, orderStore(state), posts);
  await pump.remindOrders(entry());
  assert.deepEqual(state.reminders.map(r => [r.orderRef, r.reason]), [["A-2", "stalled"]], "A-2 waited 48 hours; A-1's time has not come");
  assert.equal(posts.length, 0, "a stall is not a wake-up");
  now.at = "2026-12-21T07:00:30.000Z";
  await pump.remindOrders(entry());
  await pump.remindOrders(entry());
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.content, /单 A-1：约定 12-21 15:00 提醒对方/);
  state.orders[0]!.remindAt = "2026-12-22T07:00:00.000Z";
  now.at = "2026-12-22T07:01:00.000Z";
  await pump.remindOrders(entry());
  assert.equal(posts.length, 2, "a new agreed time is a new reminder");
  assert.notEqual(posts[0]!.messageId, posts[1]!.messageId);
  const refused = { ...state, reminders: [] as OrderReminder[] };
  await harness(now, orderStore(refused), [], true).remindOrders(entry());
  assert.equal(refused.reminders.find(r => r.reason === "remind_at")?.refusal, "CHANNEL_REQUIRED");
});

test("the daily list goes out once per local day from 10:00, only to groups on duty that take it, and not for an empty group", async () => {
  const state = { orders: [order("A-1", { waitingOn: "them" })], reminders: [] as OrderReminder[], todos: [] as DailyTodo[], applied: [] };
  const posts: Array<{ sessionId: string; content: string; messageId: string }> = [];
  const now = { at: "2026-12-21T01:59:00.000Z" };
  const pump = harness(now, orderStore(state), posts);
  await pump.dailyTodos(entry());
  assert.equal(state.todos.length, 0, "09:59 in Beijing");
  now.at = "2026-12-21T02:00:00.000Z";
  await pump.dailyTodos(entry());
  await pump.dailyTodos(entry());
  assert.deepEqual(state.todos.map(t => [t.groupId, t.day, t.listed]), [[groupId, "2026-12-21", 1]], "the internal group is configured off");
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.content, /12-21 10:00 待办单 · JUN 群[\s\S]*等对方做：\n- A-1/);
  now.at = "2026-12-22T02:30:00.000Z";
  state.orders[0]!.state = "done";
  await pump.dailyTodos(entry());
  assert.deepEqual(state.todos.map(t => [t.day, t.listed, t.text === null]), [["2026-12-21", 1, false], ["2026-12-22", 0, true]], "an empty day is recorded, not sent");
  assert.equal(posts.length, 1);
  await harness(now, orderStore(state), posts).dailyTodos(entry({ orders: { dailyTodoAt: null } }));
  assert.equal(posts.length, 1);
});

test("reminders reach the next Turn between the takeovers and the practice book, and are not taken when there is no room", async () => {
  const store = { sessionGroup: async () => ({ groupId, label: "JUN 群", state: "active", sessionActorId: "assistant" }),
    practices: async () => [{ practiceId: "p", groupId, text: "KYC 失败直接换号", keywords: [], sourceKind: "leader" as const, sourceRef: null, writtenBy: "l", writtenAt: "t",
      retiredAt: null, retiredBy: null, retireReason: null, version: 1 }], takeovers: async () => [] };
  let taken = 0;
  const reminder: OrderReminder = { reminderId: "r", groupId, orderRef: "A-1", sessionId: "s-1", reason: "second_failure", basis: "b", text: "单 A-1 用号 acc-7 已连续失败 2 次：该换号了。",
    createdAt: "c", deliveredAt: null, messageId: null, refusal: null };
  const extra = async () => { taken += 1; return reminderLines([reminder]); };
  const text = (await withHarnessContext(null, { projectId, sessionId: "s-1" }, [entry()], store, extra))!;
  assert.match(text, /单子提醒（机器按记录算的，本轮处理）：\n- 单 A-1 用号 acc-7 已连续失败 2 次：该换号了。\n本群做法本/);
  const full = "x".repeat(TURN_CONTEXT_LIMIT - 100);
  assert.equal(await withHarnessContext(full, { projectId, sessionId: "s-1" }, [entry()], store, extra), full);
  assert.equal(taken, 1, "a full Role context leaves the reminders for a later Turn");
});

test("the observer applies each Turn's order results once, at the time the Turn settled", async () => {
  const state = { orders: [] as GroupOrder[], reminders: [] as OrderReminder[], todos: [] as DailyTodo[], applied: [] as unknown[] };
  const turn = { groupId, sessionId: "s-1", turnId: "turn-3", messageId: "m", startedAt: "2026-12-21T01:00:00.000Z", settledAt: "2026-12-21T01:05:00.000Z" };
  let observed = false;
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [entry()], now: () => "2026-12-21T09:00:00.000Z", onError: error => { throw error; },
    store: () => ({ unobservedTurns: async () => observed ? [] : [turn], recordObservation: async () => { observed = true; return true; }, cardsAwaitingTask: async () => [],
      markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [{ type: "commandExecution", command: "tte order", exitCode: 1,
      aggregatedOutput: `EVOLOOP-PLATFORM {"op":"order.kyc","ok":false,"code":"KYC_FAILED","order":"A-1","account":"acc-7"}` }],
    principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
    orders: () => orderStore(state),
  };
  const pump = new GroupHarnessPump(deps);
  await pump.observe(entry());
  await pump.observe(entry());
  assert.deepEqual(state.applied, [{ turn: "turn-3", at: "2026-12-21T01:05:00.000Z", threshold: 2,
    results: [{ orderRef: "A-1", ok: false, code: "KYC_FAILED", accountRef: "acc-7", step: "order.kyc" }] }]);
});
