import assert from "node:assert/strict";
import { test } from "node:test";
import type { TurnObservation } from "@evoloop/adapter-postgres/group-harness";
import { groupHarnessConfigurationSchema } from "../src/group-harness/configuration.ts";
import { bypassLines, isTimeZone, ledgerWindow } from "../src/group-harness/ledger.ts";
import { GroupHarnessPump, type GroupHarnessDeps } from "../src/group-harness/pump.ts";
import { withHarnessContext } from "../src/group-harness/context.ts";

const projectId = "10000000-0000-4000-8000-000000000401", groupId = "50000000-0000-4000-8000-000000000001";
const entry = groupHarnessConfigurationSchema.parse([{ projectId, enabled: true, mode: "act", actorId: "h", defect: { owner: "dev" } }])[0]!;

test("each Turn's observation carries its platform writes and its sends around the gate", async () => {
  const observations: TurnObservation[] = [];
  const turn = { groupId, sessionId: "s-1", turnId: "t-1", messageId: "m", startedAt: "a", settledAt: "b" };
  const deps: GroupHarnessDeps = {
    canWrite: () => true, entries: async () => [entry], now: () => "n", onError: error => { throw error; },
    store: () => ({ unobservedTurns: async () => observations.length ? [] : [turn], recordObservation: async o => { observations.push(o); return true; },
      cardsAwaitingTask: async () => [], markTaskCreated: async () => {}, markDispatch: async () => {}, occurrences: async () => [] }),
    items: async () => [
      { type: "commandExecution", command: "tte order fail", exitCode: 1, aggregatedOutput: [
        `EVOLOOP-PLATFORM {"op":"order.mark_failed","ok":false,"code":"FORBIDDEN","order":"A-1","write":true}`,
        `EVOLOOP-PLATFORM {"op":"order.create","ok":true,"order":"A-2","write":true}`,
        `EVOLOOP-PLATFORM {"op":"account.check","ok":true}`].join("\n") },
      { type: "commandExecution", command: "python3 wechat.py send --id g --text hi", exitCode: 0, startedAtMs: Date.parse("2026-12-21T02:00:03.000Z"), completedAtMs: Date.parse("2026-12-21T02:00:09.000Z"), aggregatedOutput: "ok" },
      { type: "commandExecution", command: "python3 wechat.py send --id g --text again", exitCode: 0, aggregatedOutput: "ok" },
      { type: "commandExecution", command: "python3 wechat.py send --id g --text late", exitCode: 0, completedAtMs: Date.parse("2026-12-21T02:01:00.000Z"), aggregatedOutput: "ok" },
      { type: "commandExecution", command: "python3 wechat.py send --id g --text far", exitCode: 0, startedAtMs: 253_402_300_800_000, aggregatedOutput: "ok" },
      // One that went wrong, and one nobody saw the end of.
      { type: "commandExecution", command: "python3 wechat.py send --id g --text lost", exitCode: 1, startedAtMs: Date.parse("2026-12-21T02:02:00.000Z"), aggregatedOutput: "no window" },
      { type: "commandExecution", command: "python3 wechat.py send --id g --text cut", startedAtMs: Date.parse("2026-12-21T02:03:00.000Z"), aggregatedOutput: "" },
    ],
    principal: async () => null, taskVersion: async () => null, teamVersion: async () => null, execute: async () => ({ status: "applied" }),
  };
  await new GroupHarnessPump(deps).observe(entry);
  assert.deepEqual(observations.map(o => [o.platformResults, o.platformWrites, o.rejections.length, o.bypassSends]), [[3, 2, 1, 6]]);
  assert.deepEqual(observations[0]!.bypassSentAt, ["2026-12-21T02:00:03.000Z", null, "2026-12-21T02:01:00.000Z", null], "when each began, else ended, else nobody knows, as with a time no database takes; only of those that went well");
});

test("the ledger window defaults to 7 days and refuses a reversed or too long one; zones are checked", () => {
  assert.deepEqual(ledgerWindow("2026-12-21T02:00:00.000Z"), { since: "2026-12-14T02:00:00.000Z", until: "2026-12-21T02:00:00.000Z" });
  assert.deepEqual(ledgerWindow("x", "2026-12-01T00:00:00+08:00", "2026-12-02T00:00:00+08:00"), { since: "2026-11-30T16:00:00.000Z", until: "2026-12-01T16:00:00.000Z" });
  assert.equal(ledgerWindow("2026-12-21T02:00:00.000Z", "2026-12-22T00:00:00Z"), null);
  assert.equal(ledgerWindow("2026-12-21T02:00:00.000Z", "2026-06-01T00:00:00Z"), null);
  assert.ok(isTimeZone("Asia/Shanghai") && !isTimeZone("Mars/Olympus"));
});

test("a Turn that sent around the gate is pointed out in the next Turn's context", async () => {
  assert.deepEqual(bypassLines(null), []);
  const store = { sessionGroup: async () => ({ groupId, label: "JUN 群", state: "active", sessionActorId: "a" }), practices: async () => [], takeovers: async () => [] };
  const text = await withHarnessContext(null, { projectId, sessionId: "s-1" }, [entry], store, async () => bypassLines({ bypassSends: 2 }));
  assert.match(text!, /上一轮有 2 条消息没经发送闸直接发群：发群一律用 evoloop group send/);
});
