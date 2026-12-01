import assert from "node:assert/strict";
import * as ReactModule from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import type { UsageOverview } from "@evoloop/contracts";
import { SessionUsageView } from "../src/features/sessions/UsageBudgetPanel.tsx";
import { ProjectUsageView } from "../src/features/sessions/ProjectUsageSection.tsx";

// Shared parts written for the automatic JSX runtime expect React in scope under this test loader.
Object.assign(globalThis, { React: ReactModule });

const overview: UsageOverview = {
  projectId: "project", from: "2026-11-05", to: "2026-11-11", timeZone: "Asia/Shanghai",
  observedAt: "2026-11-11T02:00:00.000Z",
  sessions: [{
    sessionId: "session", roleId: "role", nativeThreadId: "thread",
    recorded: true,
    days: [{ day: "2026-11-11", inputTokens: 186_000, outputTokens: 2_000, cachedInputTokens: 100_000,
      costUsd: 0, costReported: false }],
    today: { day: "2026-11-11", inputTokens: 186_000, outputTokens: 2_000, cachedInputTokens: 100_000,
      costUsd: 0, costReported: false },
    total: { inputTokens: 186_000, outputTokens: 2_000, cachedInputTokens: 100_000, costUsd: 0, costReported: false },
    contextInputTokens: 186_000, observedAt: "2026-11-11T02:00:00.000Z",
    context: { configured: true, state: "handoff_required", inputTokens: 186_000, limit: 150_000,
      ratio: 1.24, warningRatio: 0.8, pauseOrdinaryTurns: true, observedAt: "2026-11-11T02:00:00.000Z",
      reason: "请交接到新线程" },
  }],
  daily: [
    { day: "2026-11-10", inputTokens: 120_000, outputTokens: 1_000, cachedInputTokens: 80_000,
      costUsd: 0.02, costReported: true },
    { day: "2026-11-11", inputTokens: 186_000, outputTokens: 2_000, cachedInputTokens: 100_000,
      costUsd: 0, costReported: false },
  ],
  budget: { configured: true, state: "warning", limitKind: "input_tokens", limit: 500_000,
    used: 306_000, ratio: 0.612, warningRatio: 0.8, pauseOrdinaryTurns: true, costComplete: true, reason: null },
};

test("the agent's usage card: its context as a ring, today as a figure against the project's limit, its own seven days, then today's figures", () => {
  const quiet = { ...overview, budget: { ...overview.budget, state: "ok" as const } };
  const html = renderToStaticMarkup(createElement(SessionUsageView, { usage: quiet, sessionId: "session", projectId: "project" }));
  assert.match(html, /上下文/);
  assert.match(html, /需交接新线程/);
  assert.match(html, /请交接新线程/);
  // Past the threshold the ring is full and says how far past, in the blocked colour.
  assert.match(html, /aria-label="上下文已用 124%，18\.6 万 \/ 15 万（124%）"/);
  assert.match(html, /18\.6 万 \/ 15 万（124%）/);
  // Today's input as a big figure; the meter is this agent's share of the project's daily input limit, and says so.
  assert.match(html, /18\.6<\/span><span[^>]*>万 token/);
  assert.match(html, /aria-label="这个智能体今天的输入占项目日上限 50 万的 37%" data-figure="meter"/);
  assert.match(html, /输入占项目日上限 50 万的 37%/);
  // Its own seven days (11-05 to 11-11 in the project's zone): only 11-11 has a row, the other six are no reading.
  assert.match(html, /aria-label="最近 7 天这个智能体的输入（万 token，11-05 到 11-11），今天在最右：无读数、无读数、无读数、无读数、无读数、无读数、18\.6"/);
  assert.match(html, /今日/);
  assert.match(html, /未报告/);
  assert.equal(html.includes("$0.0000"), false, "an unreported cost is never rendered as $0");
  // The project's own recent days and the usage time zone belong to 项目用量 on 统筹安排, not to this agent.
  for (const projectWide of ["最近 2 天的项目用量", "2026-11-10", "Asia/Shanghai"]) assert.equal(html.includes(projectWide), false, projectWide);
  // The project's budget is fine: no reminder.
  assert.equal(html.includes("查看项目用量"), false);
});

test("a project close to its daily limit is one reminder line linking to 统筹安排; an agent without records says so", () => {
  const warning = { ...overview, budget: { ...overview.budget, state: "warning" as const, ratio: 0.86 } };
  const html = renderToStaticMarkup(createElement(SessionUsageView, { usage: warning, sessionId: "session", projectId: "project" }));
  assert.match(html, /项目今日用量接近每日上限（86%）/);
  assert.match(html, /href="\/p\/project\/arrangement#project-usage"[^>]*>查看项目用量/);
  const none = renderToStaticMarkup(createElement(SessionUsageView, { usage: overview, sessionId: "other", projectId: "project" }));
  assert.match(none, /没有记录/);
  assert.match(none, /这个智能体还没有用量记录，不按 0 计/);
  assert.equal(none.includes("本会话累计"), false);
});

test("项目用量 on 统筹安排 shows the daily limit as a bar, the days in 万 and the time zone in small print", () => {
  const html = renderToStaticMarkup(createElement(ProjectUsageView, { usage: overview }));
  assert.match(html, /今日与每日上限/);
  assert.match(html, /接近上限/);
  assert.match(html, /role="progressbar"[^>]*aria-valuenow="61"/);
  assert.match(html, /输入 30\.6 万 \/ 50 万（61%）/);
  assert.match(html, /近 7 天/);
  assert.ok(html.indexOf(">11-11<") < html.indexOf(">11-10<"), "newest day first");
  // Seven calendar days ending on the project's today (11-11 in Asia/Shanghai); the five the service lists no rows for say so.
  assert.equal((html.match(/<tr/g) ?? []).length, 8, "a header and seven days");
  assert.equal((html.match(/没有记录/g) ?? []).length, 5);
  assert.ok(html.indexOf(">11-09<") > html.indexOf(">11-10<") && html.indexOf(">11-05<") > 0);
  assert.match(html, /18\.6 万/); assert.match(html, /未报告/); assert.match(html, /\$0\.0200/);
  assert.equal(html.includes("$0.0000"), false, "an unreported cost is never $0");
  assert.match(html, /按 Asia\/Shanghai 计日/);
  const failed = renderToStaticMarkup(createElement(ProjectUsageView, { usage: null, error: "连接中断" }));
  assert.match(failed, /项目用量暂不可读取：连接中断。每日上限和近几天用量暂时无法判断/);
  const empty = renderToStaticMarkup(createElement(ProjectUsageView, { usage: { ...overview, daily: [] } }));
  assert.match(empty, /近 7 天没有用量记录，不按 0 计/);
  assert.equal(empty.includes(">0<"), false, "no day without a record is shown as 0");
});

test("today without a ledger row: no 0 figures on the agent's card and no 0% bar in 项目用量", () => {
  // The fixture's read is at 2026-11-11 10:00 in Asia/Shanghai; keep only the day before, as the service would list it.
  const yesterdayOnly = { ...overview, daily: overview.daily.filter(day => day.day !== "2026-11-11"),
    sessions: overview.sessions.map(session => ({ ...session, days: session.days.filter(day => day.day !== "2026-11-11").concat([{ ...session.today, day: "2026-11-10" }]),
      today: { day: "2026-11-11", inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: null, costReported: false } })),
    budget: { ...overview.budget, state: "ok" as const, used: 0, ratio: 0 } };
  const agent = renderToStaticMarkup(createElement(SessionUsageView, { usage: yesterdayOnly, sessionId: "session", projectId: "project" }));
  assert.match(agent, /今日没有用量记录，不按 0 计/);
  assert.equal(/<dt[^>]*>输入<\/dt>/.test(agent), false, "no figure tiles");
  assert.equal(agent.includes('data-figure="meter"'), false, "no meter for a day nothing was recorded on");
  assert.match(agent, /今天在最右：无读数、无读数、无读数、无读数、无读数、18\.6、无读数"/, "yesterday is a column, today is no reading");
  const project = renderToStaticMarkup(createElement(ProjectUsageView, { usage: yesterdayOnly }));
  assert.match(project, /今日没有记录/);
  assert.match(project, /今日没有记录，不按 0 计 · 每日上限 50 万/);
  assert.equal(project.includes("role=\"progressbar\""), false, "no bar for a day nothing was recorded on");
  assert.equal(/0 \/ 50 万|（0%）/.test(project), false);
});
