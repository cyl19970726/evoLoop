// 花了多少: one definition for the team page and an agent's page (spend drawing and agent drawing of 2026-12-15).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UsageDay, UsageOverview } from "@evoloop/contracts";
import { amountText, capReachedAt, dayUse, teamSpend, usualPhrase, usualTag } from "../src/shared/spendPresentation";

const day = (key: string, input: number, cached = 0, output = 0): UsageDay =>
  ({ day: key, inputTokens: input, cachedInputTokens: cached, outputTokens: output, costUsd: null, costReported: false, costScope: "all_turns" });
const keys = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"];

function overview(sessions: Array<{ id: string; role: string; days: UsageDay[] }>): UsageOverview {
  const daily = keys.map(key => {
    const rows = sessions.flatMap(session => session.days.filter(entry => entry.day === key));
    return rows.length ? day(key, rows.reduce((s, r) => s + r.inputTokens, 0), rows.reduce((s, r) => s + r.cachedInputTokens, 0), rows.reduce((s, r) => s + r.outputTokens, 0)) : null;
  }).filter((entry): entry is UsageDay => entry !== null);
  return { projectId: "p", from: keys[0]!, to: keys[6]!, timeZone: "UTC", observedAt: "2026-12-14T12:34:00Z", daily,
    sessions: sessions.map(session => ({ sessionId: session.id, roleId: session.role, nativeThreadId: null, recorded: true, days: session.days, today: session.days.at(-1)!,
      total: day("x", 0), contextInputTokens: null, observedAt: null, context: {} as never })),
    budget: { configured: false, state: "unconfigured", limitKind: null, limit: null, used: null, ratio: null, warningRatio: 0.8, pauseOrdinaryTurns: true, costComplete: true, reason: null } };
}

test("the amount is read (re-reading included) plus written, and a missing day is no record, never 0", () => {
  assert.equal(dayUse(day("d", 100, 90, 5)), 105);
  assert.equal(dayUse(null), null);
  assert.equal(amountText(1_630_000_000), "16.3 亿");
  assert.equal(amountText(25_850_000), "2585 万");
  assert.equal(amountText(null), "没有记录");
});

test("today against the usual days, in the reader's words", () => {
  assert.equal(usualPhrase(3.01), "是平时的 3 倍");
  assert.equal(usualPhrase(1.05), "和平时差不多");
  assert.equal(usualPhrase(0.7), "是平时的 7 成");
  assert.equal(usualPhrase(null), null);
  assert.deepEqual(usualTag(29, 10, null), { kind: "up", text: "平时的 2.9 倍" });
  assert.deepEqual(usualTag(7, 10, null), { kind: "down", text: "平时的 7 成" });
  assert.deepEqual(usualTag(5, null, "2026-12-14"), { kind: "new", text: "12-14 新开" });
});

test("the team's week: stacked by duty, the usual, today's parts, the duties above usual and the agents under each", () => {
  const spend = teamSpend(overview([
    { id: "a1", role: "dev", days: keys.map((key, i) => day(key, i === 6 ? 900 : 300, i === 6 ? 880 : 290, 10)) },
    { id: "a2", role: "dev", days: [day(keys[6]!, 100, 95, 0)] },
    { id: "b1", role: "lead", days: [day(keys[4]!, 50), day(keys[6]!, 60)] },
  ]), id => ({ dev: "功能开发", lead: "统筹" })[id] ?? null, id => ({ a1: "实现", a2: "验收（二）", b1: "统筹" })[id] ?? null)!;
  assert.equal(spend.days.length, 7);
  assert.equal(spend.days[6]!.label, "今天");
  assert.equal(spend.today, 910 + 100 + 60);
  assert.equal(spend.days[6]!.byDuty.reduce((sum, part) => sum + part.use, 0), spend.today, "the stack adds up to the day");
  assert.equal(spend.duties[0]!.name, "功能开发", "the duty that used most over the week first");
  assert.deepEqual(spend.duties[0]!.agents.map(agent => agent.name), ["实现", "验收（二）"]);
  assert.deepEqual(spend.duties[0]!.agents[1]!.tag, { kind: "new", text: "12-14 新开" });
  assert.deepEqual(spend.duties[0]!.agents[1]!.cells.slice(0, 6), Array(6).fill({ none: "not-yet" }), "days before an agent's first record are 还没开");
  const lead = spend.duties.find(duty => duty.name === "统筹")!;
  assert.deepEqual(lead.cells[5], { none: "no-record" }, "a day after the first record without a row is no record");
  assert.equal(lead.usual, 25, "the usual counts the days since the first record, a missing one as 0");
  assert.deepEqual(spend.parts, { reread: 880 + 95 + 0, fresh: 20 + 5 + 60, written: 10 });
  assert.equal(spend.above[0]!.name, "功能开发");
  assert.equal(spend.most!.key, keys[6]);
  assert.ok(Math.abs(spend.duties.reduce((sum, duty) => sum + duty.share, 0) - 1) < 1e-9);
});

test("when today would reach a set cap at today's pace", () => {
  const start = Date.parse("2026-12-14T00:00:00Z");
  assert.equal(capReachedAt(820, 1000, start, start + 12.6 * 3_600_000), "照今天的速度约 23:21 到");
  assert.equal(capReachedAt(100, 1000, start, start + 12 * 3_600_000), "照今天的速度今天到不了");
  assert.equal(capReachedAt(1000, 1000, start, start + 3_600_000), "已经到了");
});
