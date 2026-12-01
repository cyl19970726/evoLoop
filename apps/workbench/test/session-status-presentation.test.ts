import assert from "node:assert/strict";
import { test } from "node:test";
import { currentNativeRunId, currentWorkRelationLabel, idleSessionResult, latestSessionResult, runStateLabel, sessionHeaderStatusLabel, sessionIdleSummary, sessionLifecycleLabel, sessionResultUseLabel, sessionStatusLabel } from "../src/features/sessions/sessionStatusPresentation.ts";
import type { SessionResult } from "@evoloop/contracts/session-observation";

test("owned lifecycle takes priority over activity and only ready can be idle", () => {
  for (const [runtimeState, expected] of [["reserved", "已预留"], ["creating", "创建中"], ["closing", "关闭中"], ["unknown", "生命周期待核对"], ["closed", "已关闭"]] as const) {
    assert.equal(sessionStatusLabel({ kind: "owned", runtimeState, busy: false }), `项目记录：${expected} · 原生状态待核`);
    assert.equal(sessionStatusLabel({ kind: "owned", runtimeState, busy: true }), `项目记录：${expected} · 原生状态待核`);
  }
  assert.equal(sessionStatusLabel({ kind: "owned", runtimeState: "ready", busy: false }), "项目记录：无在途占用 · 原生状态待核");
  assert.equal(sessionStatusLabel({ kind: "owned", runtimeState: "ready", busy: true }), "项目记录：有在途占用 · 原生状态待核");
  for (const state of ["running", "dispatching", "requested"])
    assert.equal(sessionStatusLabel({ kind: "owned", runtimeState: "ready", busy: true, latestBusinessRun: { state } }),
      "项目记录：有在途占用 · 原生状态待核", "recent PG Run cannot prove native execution");
  assert.equal(sessionStatusLabel({ kind: "owned", runtimeState: null, busy: false }), "项目记录：生命周期未知 · 原生状态待核");
  assert.equal(sessionLifecycleLabel({ kind: "owned", runtimeState: "closed", busy: false }), "已关闭");
});

test("external sessions keep unverified activity separate from owned lifecycle", () => {
  assert.equal(sessionStatusLabel({ kind: "external", runtimeState: null, busy: null }), "状态未知");
  assert.match(sessionLifecycleLabel({ kind: "external", runtimeState: null, busy: null }), /需核对/);
});

test("only a ready owned Session with confirmed no activity is called idle", () => {
  for (const state of ["reserved", "creating", "closing", "unknown", "closed", null] as const) {
    assert.notEqual(sessionIdleSummary({ kind: "owned", runtimeState: state, busy: false }), "当前空闲");
  }
  assert.equal(sessionIdleSummary({ kind: "owned", runtimeState: "ready", busy: false }), "项目记录无在途占用，原生状态待核");
  assert.equal(sessionIdleSummary({ kind: "external", runtimeState: null, busy: null }), "外部会话状态需核对");
});

test("latest fixed Delivery, not an older observation for the same Task, drives the idle summary", () => {
  const result = (deliveryId: string, submittedAt: string, use: "used" | "failed" | "notUsed" | null) => ({
    deliveryId, taskId: "task-1", taskTitle: "从用户视角审核 Session 协作总体计划", technicalResult: "passed", submittedAt,
    latestUse: use ? { result: use, createdAt: submittedAt, observer: "reviewer", observerKind: "human", source: {} } : null,
  }) as SessionResult;
  const older = result("old", "2026-10-27T05:32:41Z", null);
  const recent = result("new", "2026-10-27T05:34:07Z", "used");
  assert.equal(latestSessionResult([older, recent]), recent, "source order cannot make the old null observation current");
  assert.equal(sessionResultUseLabel(latestSessionResult([older, recent])!), "已记录使用");
  assert.equal(latestSessionResult([recent, older]), recent);
  assert.equal(latestSessionResult([result("older-failed", "2026-10-27T05:33:00Z", "failed"), recent]), recent);
  assert.equal(sessionResultUseLabel(latestSessionResult([recent, result("newer", "2026-10-27T06:00:00Z", "failed")])!), "使用观察失败");
  assert.equal(sessionResultUseLabel(latestSessionResult([recent, result("newest", "2026-10-27T07:00:00Z", null)])!), "尚无实际使用观察");
  assert.equal(sessionResultUseLabel(result("not-used", "2026-10-27T07:00:00Z", "notUsed")), "已记录未使用");
  assert.equal(sessionResultUseLabel(older), "尚无实际使用观察");
  assert.equal(latestSessionResult([]), null);
  const ready = { kind: "owned" as const, runtimeState: "ready", busy: false };
  assert.equal(idleSessionResult(ready, null, [older, recent]), recent);
  assert.equal(idleSessionResult(ready, null, []), null);
  assert.equal(idleSessionResult(ready, { id: "task-1" } as Parameters<typeof idleSessionResult>[1], [recent]), null);
  for (const runtimeState of ["closing", "closed", "unknown"])
    assert.equal(idleSessionResult({ ...ready, runtimeState }, null, [recent]), null);
  assert.equal(idleSessionResult({ ...ready, busy: true }, null, [recent]), null);
  assert.equal(idleSessionResult({ kind: "external", runtimeState: null, busy: false }, null, [recent]), null);
});

test("stale or unmatched native Turn cannot make the latest PG Run live", () => {
  const session = { kind: "owned" as const, runtimeState: "ready", busy: true,
    latestBusinessRun: { id: "run-old", state: "running" } };
  const progress = (freshness: "live" | "stale", kind: "run" | "message" | null, id = "run-old") => ({
    freshness, status: "active", turn: { id: "turn-old", status: "inProgress",
      source: kind ? { kind, id } : null },
  }) as Parameters<typeof sessionHeaderStatusLabel>[1];
  assert.equal(sessionHeaderStatusLabel(session, progress("stale", "run"), true, true),
    "项目记录：有在途占用 · 原生状态待核");
  assert.equal(currentNativeRunId(session, progress("stale", "run"), true, true), null);
  assert.equal(sessionHeaderStatusLabel(session, progress("live", "run"), true, false),
    "原生连接不可用 · 项目记录有在途工作");
  assert.equal(currentNativeRunId(session, progress("live", "run"), true, false), null);
  assert.equal(sessionHeaderStatusLabel(session, progress("live", "run"), false, true),
    "项目记录：有在途占用 · 原生状态待核");
  assert.equal(sessionHeaderStatusLabel(session, progress("live", "run", "run-other"), true, true),
    "原生这一轮进行中 · 任务运行记录待核");
  assert.equal(currentNativeRunId(session, progress("live", "run", "run-other"), true, true), null);
  assert.equal(sessionHeaderStatusLabel(session, progress("live", "message", "message-1"), true, true),
    "原生宿主回报：正在回复消息");
  assert.equal(currentNativeRunId(session, progress("live", "message", "message-1"), true, true), null);
  assert.equal(sessionHeaderStatusLabel(session, progress("live", null), true, true), "原生这一轮进行中 · 来源待核");
  assert.equal(sessionHeaderStatusLabel(session, progress("live", "run"), true, true), "原生宿主回报：正在执行任务");
  assert.equal(currentNativeRunId(session, progress("live", "run"), true, true), "run-old");
  assert.equal(sessionHeaderStatusLabel({ ...session, latestBusinessRun: { ...session.latestBusinessRun, state: "completed" } },
    progress("live", "run"), true, true), "原生这一轮进行中 · 任务运行记录待核");
  assert.equal(currentNativeRunId({ ...session, latestBusinessRun: { ...session.latestBusinessRun, state: "completed" } },
    progress("live", "run"), true, true), null);
  assert.equal(sessionHeaderStatusLabel({ ...session, busy: false }, progress("live", "run"), true, true),
    "原生这一轮与项目记录的占用不一致，待核对");
  assert.equal(sessionHeaderStatusLabel(session, { ...progress("live", "run"), status: "idle" }, true, true),
    "项目记录有在途工作 · 原生执行待核");
});

test("record and native status labels never show internal source names", () => {
  const owned = (runtimeState: string | null, busy: boolean | null) => ({ kind: "owned" as const, runtimeState, busy });
  const labels = [null, "ready", "closed", "creating"].flatMap(state => [true, false, null].flatMap(busy => [
    sessionStatusLabel(owned(state, busy)), sessionIdleSummary(owned(state, busy)),
    sessionHeaderStatusLabel(owned(state, busy), null, true, true), sessionHeaderStatusLabel(owned(state, busy), null, true, false)]));
  for (const label of labels) assert.doesNotMatch(label, /PG|Session|Turn|Run|writer/);
});

test("late message progress cannot mask a closing or closed owned Session", () => {
  for (const state of ["closing", "closed", "unknown"] as const) {
    assert.equal(sessionHeaderStatusLabel({ kind: "owned", runtimeState: state, busy: true }, null, true, true), sessionLifecycleLabel({ kind: "owned", runtimeState: state, busy: true }));
  }
  assert.equal(sessionHeaderStatusLabel({ kind: "owned", runtimeState: "ready", busy: true }, null, true, true), "项目记录：有在途占用 · 原生状态待核");
  assert.equal(sessionHeaderStatusLabel({ kind: "owned", runtimeState: "ready", busy: false }, null, true, true), "项目记录：无在途占用 · 原生状态待核");
  assert.equal(sessionHeaderStatusLabel({ kind: "owned", runtimeState: "ready", busy: false },
    { freshness: "live", status: "idle", turn: null } as Parameters<typeof sessionHeaderStatusLabel>[1],
    true, true), "原生活动空闲 · 写入控制待核");
});

test("a claimed Task uses its matching Run result before describing the next action", () => {
  const work = { id: "task-1", relation: "claimed", state: "in_progress" } as Parameters<typeof currentWorkRelationLabel>[0];
  const session = (taskId: string, state: string) => ({ kind: "owned" as const, runtimeState: "ready", busy: false,
    latestBusinessRun: { id: "run-1", taskId, state, updatedAt: "2026-10-27T00:00:00Z", source: {} as never } });
  assert.equal(currentWorkRelationLabel(work, { ...session("task-1", "completed"), busy: false }, "awaiting_acceptance"), "执行已结束，等待交付与验收");
  assert.equal(currentWorkRelationLabel(work, session("task-1", "completed")), "最近一次执行已结束，结果待核对");
  assert.equal(currentWorkRelationLabel(work, session("task-1", "completed"), "reworking"), "前次执行已结束，同任务返工待运行");
  assert.equal(currentWorkRelationLabel(work, session("task-1", "running"), "reworking"), "最近一次运行记录为运行中；当前执行待核");
  assert.equal(currentWorkRelationLabel(work, { ...session("task-1", "unknown"), busy: true }), "最近一次执行结果未知，待核对");
  assert.equal(currentWorkRelationLabel(work, session("other-task", "completed")), "已从执行队列领取或占用；当前运行待核对");
  assert.equal(currentWorkRelationLabel(work, { kind: "owned", runtimeState: "ready", busy: false, latestBusinessRun: null }), "已从执行队列领取或占用；当前运行待核对");
  assert.equal(currentWorkRelationLabel({ ...work, relation: "run" }, session("task-1", "running")), "有运行关联；不表示分派已被接受");
  assert.equal(currentWorkRelationLabel({ ...work, relation: "accepted" }, session("task-1", "running")), "这个智能体已接手");
});

test("recent Run states are readable without implying assignment acceptance", () => {
  assert.equal(runStateLabel("completed"), "已结束");
  assert.equal(runStateLabel("failed"), "失败");
  assert.equal(runStateLabel("unknown"), "结果未知");
  assert.equal(runStateLabel("unrecognized"), "状态待核对（unrecognized）");
});

test("the agent directory says what the record shows in plain words, never internal source names", async () => {
  const { agentStatusLabel } = await import("../src/features/sessions/sessionStatusPresentation.ts");
  const owned = (runtimeState: string, busy: boolean | null) => ({ kind: "owned" as const, runtimeState, busy }) as Parameters<typeof agentStatusLabel>[0];
  assert.equal(agentStatusLabel(owned("ready", true)), "有在途工作");
  assert.equal(agentStatusLabel(owned("ready", false)), "无在途工作");
  assert.equal(agentStatusLabel(owned("ready", null)), "占用待核对");
  assert.equal(agentStatusLabel(owned("closed", null)), "已关闭");
  assert.equal(agentStatusLabel(owned("strange", null)), "状态待核对");
  assert.equal(agentStatusLabel({ kind: "external", runtimeState: "ready", busy: false } as Parameters<typeof agentStatusLabel>[0]), "外部 · 空闲");
  for (const state of ["ready", "closed", "creating"]) for (const busy of [true, false, null])
    assert.doesNotMatch(agentStatusLabel(owned(state, busy)), /PG|原生|Session|writer/);
});

test("the agent page header speaks plainly and only claims live work it has observed", async () => {
  const { agentHeaderStatus, agentStatus, headerChipKind } = await import("../src/features/sessions/sessionStatusPresentation.ts");
  const session = (busy: boolean | null, run: { id: string; state: string } | null = null) => ({ kind: "owned" as const, runtimeState: "ready", busy, latestBusinessRun: run }) as Parameters<typeof agentHeaderStatus>[0];
  const live = (source: { kind: string; id?: string } | null, status = "active", turn = "inProgress") =>
    ({ freshness: "live", status, turn: { status: turn, source } }) as unknown as Parameters<typeof agentHeaderStatus>[1];
  assert.equal(agentHeaderStatus(session(true), live({ kind: "message" }), true, true), "正在回复消息");
  assert.equal(agentHeaderStatus(session(true, { id: "r1", state: "running" }), live({ kind: "run", id: "r1" }), true, true), "正在执行任务");
  assert.equal(agentHeaderStatus(session(true, { id: "r0", state: "completed" }), live({ kind: "run", id: "r1" }), true, true), "正在执行 · 任务记录待核对");
  assert.equal(agentHeaderStatus(session(false), live({ kind: "message" }), true, true), "运行记录不一致，待核对");
  // Beside that sentence the header's chip says 待核对 too, never 空闲 (the chip's own judgement does not see the native observation).
  assert.equal(agentStatus({ ...session(false), currentTask: null }, { runtimeAvailable: true }).kind, "idle");
  assert.equal(headerChipKind("idle", agentHeaderStatus(session(false), live({ kind: "message" }), true, true)), "unverified");
  assert.equal(headerChipKind("idle", "空闲 · 已 3 小时"), "idle");
  assert.equal(headerChipKind("working", "正在做任务「甲」（来源待核对）"), "working", "an unread source does not make a running agent 待核对");
  assert.equal(agentHeaderStatus(session(false), live(null, "idle", "completed"), true, true), "空闲");
  assert.equal(agentHeaderStatus(session(true), live({ kind: "message" }), false, true), "正在回复消息", "a stale read falls back to the directory facts, the same judgement the row makes");
  assert.equal(agentHeaderStatus(session(true), null, true, false), "连接不可用 · 状态待核对");
  for (const value of [agentHeaderStatus(session(null), null, true, null), agentHeaderStatus(session(true), live({ kind: "x" }), true, true)])
    assert.doesNotMatch(value, /PG|原生|Turn|writer/);
});

test("the header says for whom and for which task, how long it has been idle, and why it is paused (Task f2d82dfe)", async () => {
  const { agentHeaderStatus, idleDuration, replyingPhrase } = await import("../src/features/sessions/sessionStatusPresentation.ts");
  const session = (busy: boolean | null, run: { id: string; state: string } | null = null) => ({ kind: "owned" as const, runtimeState: "ready", busy, latestBusinessRun: run }) as Parameters<typeof agentHeaderStatus>[0];
  const live = (source: { kind: string; id?: string } | null, status = "active", turn = "inProgress") =>
    ({ freshness: "live", status, turn: { status: turn, source } }) as unknown as Parameters<typeof agentHeaderStatus>[1];
  assert.equal(agentHeaderStatus(session(true), live({ kind: "message" }), true, true, { replyingTo: "me" }), "正在回复你的消息");
  assert.equal(agentHeaderStatus(session(true), live({ kind: "message" }), true, true, { replyingTo: "Leader" }), "正在回复Leader的消息");
  assert.equal(agentHeaderStatus(session(true), live({ kind: "message" }), true, true, { replyingTo: null }), "正在回复消息", "an unknown sender is not guessed");
  assert.equal(agentHeaderStatus(session(true, { id: "r1", state: "running" }), live({ kind: "run", id: "r1" }), true, true, { taskTitle: "做表格", dispatch: "Leader 派发" }), "正在做任务「做表格」（Leader 派发）");
  assert.equal(agentHeaderStatus(session(true, { id: "r1", state: "running" }), live({ kind: "run", id: "r1" }), true, true, { taskTitle: "做表格" }), "正在做任务「做表格」（来源待核对）", "no dispatch read: never Leader by default");
  assert.equal(agentHeaderStatus(session(false), live(null, "idle", "completed"), true, true, { idleFor: "5 分钟" }), "空闲 · 已 5 分钟");
  assert.equal(agentHeaderStatus(session(true), live({ kind: "message" }), true, true, { holdReason: "模型服务额度不足或欠费" }), "已暂停（模型服务额度不足或欠费）");
  assert.equal(replyingPhrase("me"), "正在回复你的消息");
  assert.equal(idleDuration(30_000), "刚刚");
  assert.equal(idleDuration(5 * 60_000), "5 分钟");
  assert.equal(idleDuration(3 * 3_600_000), "3 小时");
  assert.equal(idleDuration(2 * 86_400_000), "2 天");
  assert.equal(idleDuration(Number.NaN), "刚刚");
});

test("the directory row and the page header make one judgement and write its short and long forms (Task f1e8829a)", async () => {
  const { agentStatus, agentRowStatus, agentHeaderStatus } = await import("../src/features/sessions/sessionStatusPresentation.ts");
  type S = Parameters<typeof agentRowStatus>[0];
  const owned = (extra: Record<string, unknown>) => ({ kind: "owned", runtimeState: "ready", busy: false, currentTask: null, latestBusinessRun: null, ...extra }) as unknown as S;
  const rows: { label: string; session: S; facts?: { holdReason?: string | null; runtimeAvailable?: boolean | null }; row: string; header: string; kind: string; tone: string }[] = [
    { label: "task", session: owned({ busy: true, currentTask: { title: "做表格" } }), row: "正在做 做表格", header: "正在做任务「做表格」（来源待核对）", kind: "working", tone: "progress" },
    { label: "reply", session: owned({ busy: true }), row: "在回复消息", header: "正在回复消息", kind: "replying", tone: "progress" },
    { label: "idle", session: owned({}), row: "空闲", header: "空闲", kind: "idle", tone: "idle" },
    { label: "waiting", session: owned({ awaitingReader: true }), row: "等你处理", header: "等你处理", kind: "waiting", tone: "waiting" },
    { label: "held", session: owned({ busy: true }), facts: { holdReason: "Claude 额度用完" }, row: "已暂停（Claude 额度用完）", header: "已暂停（Claude 额度用完）", kind: "held", tone: "blocked" },
    { label: "external", session: { kind: "external", runtimeState: null, busy: null } as unknown as S, row: "状态未读到", header: "外部 · 状态未知", kind: "unread", tone: "unknown" },
    { label: "unverified", session: owned({}), facts: { runtimeAvailable: false }, row: "状态待核对", header: "连接不可用 · 状态待核对", kind: "unverified", tone: "unknown" },
    { label: "unverified-busy", session: owned({ busy: true, currentTask: { title: "长任务" } }), facts: { runtimeAvailable: false }, row: "状态待核对", header: "连接不可用 · 状态待核对", kind: "unverified", tone: "unknown" },
  ];
  for (const sample of rows) {
    const facts = sample.facts ?? {};
    const status = agentStatus(sample.session, facts), row = agentRowStatus(sample.session, facts);
    assert.equal(status.kind, sample.kind, sample.label);
    assert.equal(row.text, sample.row, sample.label);
    assert.equal(row.tone, status.tone, `${sample.label}: row and header share the tone`);
    assert.equal(status.tone, sample.tone, sample.label);
    assert.equal(agentHeaderStatus(sample.session, null, true, facts.runtimeAvailable ?? null, { holdReason: facts.holdReason }), sample.header, sample.label);
  }
});
