// What 统筹安排's cards and its 业务层 table say (features/sessions/teamNowPresentation.ts, agentLook.ts): counts by the one judged state, usage as the ledger
// recorded it for the project's own today, and one line of 正在做 per agent. A part that was not read is null, never 0 and never 空闲.
import assert from "node:assert/strict";
import test from "node:test";
import type { UsageOverview, UsageDay } from "@evoloop/contracts";
import type { ObservedRole, ObservedSession } from "@evoloop/contracts/session-observation";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { agentLook, presenceGroupOf, presenceOf, stateChipOf } from "../src/features/sessions/agentLook.ts";
import { isLeaderSession } from "../src/features/sessions/arrangementModel.ts";
import { rowGlyph } from "../src/features/workflow/taskListPresentation.ts";
import {
  doingLine, largestUsage, ownedIdOf, presenceCounts, presenceSegments, presenceSentence, systemSlots, teamNowChip, teamNowLine, usageCard, usageSegments, usageTodayBySession, wanFigure,
} from "../src/features/sessions/teamNowPresentation.ts";

const role = (id: string, roleClass: "system" | "business" | null, templateKey: string | null = null): ObservedRole => ({ id, title: id, state: "active", roleClass, templateKey, responsibility: "" });
const session = (key: string, roles: ObservedRole[]): ObservedSession => ({ key, title: key, roles, kind: "owned" } as unknown as ObservedSession);
const task = (title: string, phase: LeaderWorkTask["phase"]): LeaderWorkTask => ({ taskId: title, title, phase } as unknown as LeaderWorkTask);

test("an agent's look: the layer decides the shape, the duty the colour and the figure, Leader stands on ink with the flag; unread duties give no colour", () => {
  const toneOf = (id: string | null | undefined) => id === "dev" ? "blue" as const : undefined;
  assert.deepEqual(agentLook(session("a", [{ ...role("dev", "business"), title: "杂项" }]), toneOf), { layer: "business", tone: "blue", shape: "circle", glyph: "id-card" }, "a title that says no kind of work is the duty card, not a person");
  assert.deepEqual(agentLook(session("a", [role("dev", "business", "functional-development")]), toneOf), { layer: "business", tone: "blue", shape: "circle", glyph: "code" }, "the figure is read from the duty the agent carries");
  assert.equal(agentLook(session("r", [{ ...role("r1", "business"), title: "代码审阅" }]), toneOf).glyph, "search-check");
  assert.deepEqual(agentLook(session("l", [role("lead", "system", "lead")]), toneOf), { layer: "system", tone: "ink", shape: "square", glyph: "leader" });
  assert.deepEqual(agentLook(session("u", []), toneOf), { layer: "unclassified", tone: undefined, shape: "circle", glyph: "person" });
  assert.equal(agentLook(session("x", [role("other", "business")]), () => undefined).tone, undefined, "no colour is made up before the duties are read");
});

test("only 运行中, 等你 and 空闲 get a mark; a state that was not read or is blocked is never drawn as free", () => {
  assert.deepEqual((["working", "replying", "waiting", "idle"] as const).map(presenceOf), ["running", "running", "waiting", "idle"]);
  for (const kind of ["held", "unusable", "lifecycle", "unread", "unverified"] as const) {
    assert.equal(presenceOf(kind), undefined, kind);
    assert.equal(presenceGroupOf(kind), "other", kind);
    assert.notEqual(stateChipOf(kind).label, "空闲", kind);
  }
  assert.deepEqual(stateChipOf("working"), { tone: "running", label: "运行中", live: true });
  assert.deepEqual(stateChipOf("waiting"), { tone: "waiting", label: "等你", live: false });
  const counts = presenceCounts(["working", "replying", "waiting", "idle", "idle", "unread", "held"]);
  assert.deepEqual(counts, { running: 2, waiting: 1, idle: 2, other: 2, total: 7 });
  assert.deepEqual(presenceSegments(counts).map(part => `${part.label}:${part.value}`), ["运行中:2", "等你:1", "空闲:2", "待核对:2"]);
  assert.deepEqual(presenceSegments(presenceCounts(["idle"])).map(part => part.label), ["运行中", "等你", "空闲"], "待核对 is listed only when some agent is in none of the three");
  assert.equal(presenceSentence(counts), "2 个在运行，1 个等你，2 个空闲，2 个待核对");
  assert.equal(presenceSentence(presenceCounts(["idle", "working"])), "1 个在运行，1 个空闲");
  assert.equal(presenceSentence(presenceCounts([])), "还没有智能体");
});

const day = (date: string, inputTokens: number): UsageDay => ({ day: date, inputTokens, outputTokens: 0, cachedInputTokens: 0, costUsd: null, costReported: false, costScope: "all_turns" });
const usage = (fields: Partial<UsageOverview> = {}): UsageOverview => ({
  projectId: "p", from: "2026-11-01", to: "2026-11-11", timeZone: "Asia/Shanghai", observedAt: "2026-11-10T03:00:00.000Z",
  sessions: [
    { sessionId: "s1", roleId: "dev", nativeThreadId: null, recorded: true, days: [day("2026-11-09", 50_000), day("2026-11-10", 180_000)], today: day("2026-11-10", 180_000), total: day("", 0), contextInputTokens: null, observedAt: null, context: {} as never },
    // Recorded, but nothing today: the service fills `today` with zeros, which is no record.
    { sessionId: "s2", roleId: "docs", nativeThreadId: null, recorded: true, days: [day("2026-11-09", 9_000)], today: day("2026-11-10", 0), total: day("", 0), contextInputTokens: null, observedAt: null, context: {} as never },
    { sessionId: "s3", roleId: "new", nativeThreadId: null, recorded: false, days: [], today: day("2026-11-10", 0), total: day("", 0), contextInputTokens: null, observedAt: null, context: {} as never },
  ],
  daily: [day("2026-11-09", 59_000), day("2026-11-10", 520_000)],
  budget: { configured: true, state: "ok", limitKind: "input_tokens", limit: 1_500_000, used: 520_000, ratio: 520_000 / 1_500_000, warningRatio: 0.8, pauseOrdinaryTurns: false, costComplete: true, reason: null },
  ...fields,
});

test("今天的用量: the ledger's input tokens for the project's own today; no row is no record, not 0", () => {
  assert.deepEqual([...usageTodayBySession(usage())], [["s1", 180_000], ["s2", null], ["s3", null]]);
  assert.equal(usageTodayBySession(null).size, 0);
  assert.equal(ownedIdOf("owned:abc"), "abc");
  assert.equal(ownedIdOf("external:abc"), null, "an external agent has no usage ledger");
  assert.deepEqual([wanFigure(860_000), wanFigure(86_000), wanFigure(4_000), wanFigure(0), wanFigure(3_100_000)], ["86", "8.6", "0.4", "0", "310"]);
  assert.equal(largestUsage([null, 3, 9, null]), 9);
  assert.equal(largestUsage([null]), 0);

  const card = usageCard(usage());
  assert.deepEqual([card.figure, card.after, card.limit, card.total, card.used, card.state], ["52", "万 token 输入，用了 35%", "上限 150 万", 1_500_000, 520_000, "ok"]);
  const warning = usageCard(usage({ budget: { ...usage().budget, state: "warning" } }));
  assert.match(warning.after, /接近上限$/);
  // No limit configured: the figure stands alone and the bar is drawn against today's total.
  const open = usageCard(usage({ budget: { ...usage().budget, configured: false, limit: null, limitKind: null, ratio: null, state: "unconfigured" } }));
  assert.deepEqual([open.figure, open.after, open.limit, open.total, open.state], ["52", "万 token 输入", "未设每日上限", 520_000, "plain"]);
  // Today has no ledger row for the project: said, with no figure, never "0 万".
  const none = usageCard(usage({ daily: [day("2026-11-09", 59_000)] }));
  assert.deepEqual([none.figure, none.after, none.used], [null, "今天没有用量记录，不按 0 计", null]);

  const parts = usageSegments([{ key: "a", name: "甲", tone: "blue", tokens: 10 }, { key: "b", name: "乙", tone: "ink", tokens: 40 }, { key: "c", name: "丙", tone: "sky", tokens: 0 }]);
  assert.deepEqual(parts.map(part => `${part.label}:${part.value}:${part.tone}`), ["乙:40:ink", "甲:10:blue"], "largest first; an agent that used nothing takes no stretch");
  // What the project used beyond the agents listed is one grey stretch at the end, so the bar is as long as the figure says.
  const shares = [{ key: "a", name: "甲", tone: "blue" as const, tokens: 10 }, { key: "b", name: "乙", tone: "ink" as const, tokens: 40 }];
  assert.deepEqual(usageSegments(shares, 80).map(part => `${part.label}:${part.value}:${part.tone}`), ["乙:40:ink", "甲:10:blue", "未列出的智能体:30:idle"]);
  assert.equal(usageSegments(shares, 50).length, 2, "nothing left over: no extra stretch");
  assert.equal(usageSegments(shares, null).length, 2);
});

test("a phase has one shape on 统筹安排 and in the task list (inventory B24): 未分派 is the person in both", () => {
  const row = (assigned: LeaderWorkTask[]) => ({ running: [], assigned, queued: [] });
  const phases = ["awaiting_acceptance", "awaiting_delivery", "rework", "awaiting_close", "awaiting_prerequisite", "awaiting_release", "unassigned",
    "awaiting_assignment", "blocked", "unknown"] as const;
  for (const phase of phases) assert.equal(doingLine(row([task("甲", phase)]), "idle", true)!.icon, rowGlyph("waiting", phase).icon, phase);
  assert.equal(doingLine(row([task("甲", "unassigned")]), "idle", true)!.icon, "person");
});

test("a phase has one colour on 统筹安排 (inventory F-15): the drawings' blue and teal, red for 受阻 and 待返工, the idle grey for what waits on others", () => {
  const row = (assigned: LeaderWorkTask[]) => ({ running: [], assigned, queued: [] });
  // TeamE / WorkE draw 进行中 (running), 等你验收 (teal) and a row that is not moving (idle). The rest by foundations.md: amber only for what waits on the
  // reader, so none of these; red for 受阻 and 待返工; grey for the phases that wait on an agent, the Leader or another task, and for 未识别.
  const decided = {
    running: "running", awaiting_acceptance: "teal", blocked: "blocked", rework: "blocked",
    awaiting_delivery: "idle", awaiting_assignment: "idle", unassigned: "idle", awaiting_prerequisite: "idle", awaiting_release: "idle", awaiting_close: "idle",
    ready: "idle", unknown: "idle",
  } as const;
  for (const [phase, tone] of Object.entries(decided)) assert.equal(doingLine(row([task("甲", phase as LeaderWorkTask["phase"])]), "idle", true)!.tone, tone, phase);
  assert.ok(!Object.values(decided).some(tone => (tone as string) === "waiting" || (tone as string) === "violet"), "no amber and no duty colour for a phase");
});

test("正在做 is one line: the task in progress, else the agent's own state, else the first thing it holds", () => {
  const row = (running: LeaderWorkTask[], assigned: LeaderWorkTask[] = [], queued: { taskId: string; title: string; position: number; held: boolean; holdCode: null }[] = []) => ({ running, assigned, queued });
  const running = doingLine(row([task("改导航", "running")], [task("甲", "ready"), task("乙", "ready")]), "working", true)!;
  assert.deepEqual([running.phase, running.text, running.more, running.icon], ["进行中", "改导航", 2, "progress"]);
  assert.equal(doingLine(row([task("甲", "running"), task("乙", "running")]), "working", true)!.phase, "同时做 2 项");
  const waiting = doingLine(row([], [task("甲", "ready")]), "waiting", true)!;
  assert.deepEqual([waiting.text, waiting.taskId, waiting.more, waiting.tone, waiting.icon], ["在等你回一个问题", null, 1, "waiting", "message"], "the drawing's speech bubble, without the question mark");
  assert.equal(doingLine(row([]), "replying", true)!.text, "在回复消息");
  const acceptance = doingLine(row([], [task("右栏核对", "awaiting_acceptance")]), "idle", true)!;
  assert.deepEqual([acceptance.phase, acceptance.icon, acceptance.tone, acceptance.more], ["待验收", "shield-check", "teal", 0], "a task waiting for acceptance is not shown as in progress");
  assert.equal(doingLine(row([], [], [{ taskId: "q", title: "排队的", position: 2, held: false, holdCode: null }]), "idle", true)!.phase, "排队第 2 位");
  assert.equal(doingLine(row([]), "idle", true), null);
  // An agent judged unable to start a Run says so, with its reason, in the line (not only in the state chip's hint); a Task in progress still comes first.
  const unusable = doingLine(row([], [task("甲", "ready")]), "unusable", true, "不可用 · 没有绑定业务身份")!;
  assert.deepEqual([unusable.phase, unusable.text, unusable.taskId, unusable.more], ["不可用", "不可用 · 没有绑定业务身份", null, 1]);
  assert.equal(doingLine(row([task("改导航", "running")]), "unusable", true, "不可用 · 没有绑定业务身份")!.text, "改导航");
  // Tasks not read: nothing is concluded from the lists; only the agent's own state is said.
  assert.equal(doingLine(row([task("改导航", "running")]), "idle", false), null);
  assert.equal(doingLine(row([task("改导航", "running")]), "waiting", false)!.more, 0);
});

test("the system layer's fixed positions: Leader is the lead duty; the others are listed as they are", () => {
  const lead = session("lead", [role("lead", "system", "lead")]);
  const review = session("review", [role("review", "system")]);
  assert.deepEqual(systemSlots([review, lead], isLeaderSession), { leader: lead, others: [review] });
  assert.deepEqual(systemSlots([], isLeaderSession), { leader: null, others: [] });
});

test("团队现在 never passes an earlier or partial answer off as now", () => {
  const counts = presenceCounts(["working", "working", "idle"]);
  const stale = "上次读回，当前待核对";
  assert.equal(teamNowLine({ state: "loading" }, stale), "正在读取智能体…");
  assert.equal(teamNowLine({ state: "failed", error: "超时" }, stale), "智能体目录这次没有读到（超时）。", "an unread directory is not an empty team");
  assert.equal(teamNowLine({ state: "ready", counts, waiting: [], more: false, stale: false }, stale), "2 个在运行，1 个空闲。");
  assert.equal(teamNowLine({ state: "ready", counts, waiting: ["方案审阅"], more: false, stale: false }, stale), "方案审阅在等你回一个问题。");
  assert.equal(teamNowLine({ state: "ready", counts, waiting: ["甲", "乙"], more: false, stale: false }, stale), "甲 等 2 个在等你回一个问题。");
  assert.equal(teamNowLine({ state: "ready", counts, waiting: [], more: true, stale: false }, stale), "2 个在运行，1 个空闲（只数了已读到的）。");
  assert.equal(teamNowLine({ state: "ready", counts, waiting: [], more: false, stale: true }, stale), "2 个在运行，1 个空闲。上次读回，当前待核对。", "a kept answer says it is the earlier one");
  assert.equal(teamNowLine({ state: "ready", counts, waiting: ["甲"], more: false, stale: true }, stale), "甲在等你回一个问题。上次读回，当前待核对。");
  assert.equal(teamNowLine({ state: "ready", counts: presenceCounts([]), waiting: [], more: false, stale: false }, stale), "项目里还没有智能体。");
  assert.deepEqual([teamNowChip(counts, false), teamNowChip(counts, true)], ["2 个在运行", "至少 2 个在运行"], "an incomplete directory gives a floor");
  assert.deepEqual([teamNowChip(presenceCounts(["idle"]), false), teamNowChip(presenceCounts(["idle"]), true)], ["没有在运行的", "已读到的都没在运行"]);
});
