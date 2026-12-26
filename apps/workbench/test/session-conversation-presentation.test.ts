// The agent page's flow wording (conversationPresentation) and what its composer does (composerPresentation).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { SessionResult } from "@evoloop/contracts/session-observation";
import type { WorkspaceEntry, WorkspaceTool, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import {
  elapsedText, latestPlan, liveStatusText, planExplanation, planSteps, recordLabel, toolDetailReason, toolGroupStatus, toolGroupSummary, toolLabel,
  reasoningTextParts, recentReadFiles, toolDuration, toolStepParts, toolStepState, toolStepText, turnSummaries,
} from "../src/features/sessions/conversationPresentation";
import { composerPlan, messageBudgetText, messageOutlook, queueOnlyHint, receiptPhase, contextUseText, mentionedAgents, messageWithSkill, sentResultText, type ComposerFacts } from "../src/features/sessions/composerPresentation";
import { sessionTaskReturn, sourceParams } from "../src/features/sessions/sessionReturn";

test("reasoning separates explicit headings and the elapsed label uses positive measurements", () => {
  assert.deepEqual(reasoningTextParts("**Summary**\n\nDetails from the provider."), { title: "Summary", body: "Details from the provider." });
  assert.deepEqual(reasoningTextParts("### Heading only"), { title: "Heading only", body: "" });
  assert.deepEqual(reasoningTextParts("Unstructured text\nkeeps its first line."), { title: null, body: "Unstructured text\nkeeps its first line." });
  assert.equal(toolDuration(0), undefined);
  assert.equal(toolDuration(null), undefined);
  // Said as a person says it, not as a float of seconds (list item 26): 0.1 秒, 1.5 秒, 38 秒, 4 分 12 秒.
  assert.equal(toolDuration(105), "0.1 秒");
  assert.equal(toolDuration(12345), "12 秒");
  assert.equal(toolDuration(252000), "4 分 12 秒");
});

test("an agent page opened from another page offers the way back only to that project's page and its reader", () => {
  const project = "96000001-0000-4000-8000-000000000001", task = "96000000-0000-4000-8000-000000000005", key = "owned:96000000-0000-4000-8000-000000000002";
  const taskPath = `/p/${project}/tasks/${task}`;
  const link = (from: string, actor = "reader") => `/p/${project}/sessions?${new URLSearchParams({ session: key, return: from, actor, returnTitle: "新版智能体页" })}`;
  assert.deepEqual(sessionTaskReturn(link(taskPath), project, key, "reader"),
    { href: taskPath, place: { kind: "task", taskId: task }, title: "新版智能体页", label: "返回任务：新版智能体页" });
  assert.equal(sessionTaskReturn(link(taskPath, "someone-else"), project, key, "reader"), null, "the way back belongs to the reader the link was made for");
  assert.equal(sessionTaskReturn(link(taskPath), project, "owned:other", "reader"), null);
  assert.equal(sessionTaskReturn(link(`/p/other/tasks/${task}`), project, key, "reader"), null, "only this project");
  assert.equal(sessionTaskReturn(link(`/p/${project}/documents`), project, key, "reader")?.label, "返回文档列表", "any page of the project, named by its place");
  assert.equal(sessionTaskReturn(link(`/p/${project}/sessions?session=${encodeURIComponent(key)}`), project, key, "reader"), null, "never back to itself");
  assert.equal(sessionTaskReturn(`/p/${project}/sessions?session=${encodeURIComponent(key)}`, project, key, "reader"), null);
  assert.deepEqual(sourceParams(link(taskPath)).map(([name]) => name), ["return", "actor", "returnTitle"]);
});

const stamp = "2026-11-10T08:00:00.000Z";
const internal = /Session|Turn|Run\b|Thread|Agent|Plan|Command|Read file|Changed|Context|writer|PG|queue|operation/;
function tool(id: string, overrides: Partial<WorkspaceTool> = {}): WorkspaceTool {
  return { id, kind: "tool", name: "Command", summary: "Command", state: "completed", durationMs: null, exitCode: null, detailAvailable: false,
    detailReason: null, turnId: "turn-1", nativeItemId: id, nativeKind: "commandExecution", author: { kind: "native", id: null, label: "原生工具" },
    origin: null, occurredAt: stamp, observedAt: stamp, freshness: "persisted", truncated: false, ...overrides };
}

test("tool lines say in Chinese what the native source says in English, keeping paths and tool names", () => {
  assert.equal(toolStepText(tool("a", { name: "Read file", summary: "Read file src/app.ts" })), "读取 src/app.ts");
  assert.equal(toolStepText(tool("b", { name: "Command", summary: "Read file a.ts, Search in src" })), "读取 a.ts，搜索 src");
  assert.equal(toolStepText(tool("c", { name: "File change", summary: "Changed a.ts, b.ts", nativeKind: "fileChange" })), "修改 a.ts, b.ts");
  assert.equal(toolStepText(tool("d")), "执行命令");
  assert.equal(toolStepText(tool("e", { name: "github/create_issue", summary: "github/create_issue", nativeKind: "mcpToolCall" })), "github/create_issue");
  assert.equal(toolStepText(tool("f", { name: "images/check", summary: "图片暂不可读", nativeKind: "dynamicToolCall" })), "images/check：图片暂不可读", "a tool of no known kind keeps its name in front");
  assert.equal(toolStepText(tool("g", { name: "commandExecution", summary: "后续事件" })), "后续事件", "a command reports what it did");
  assert.equal(toolLabel("Agent collaboration"), "智能体协作");
  assert.equal(recordLabel("Plan"), "执行计划");
  assert.equal(recordLabel("Context compacted"), "上下文已压缩");
  assert.equal(toolDetailReason("Native source did not provide original tool evidence."), "来源没有提供原始工具详情。");
  assert.equal(toolDetailReason("something new"), "来源没有提供原始工具详情。");
});

test("a folded tool group is one line counted by kind, with what is running and what failed", () => {
  const entries = [tool("a"), tool("b"), tool("c", { name: "Read file" }), tool("d", { name: "File change", nativeKind: "fileChange" }),
    tool("e", { state: "failed" }), tool("f", { state: "running", freshness: "live" })];
  assert.equal(toolGroupSummary(entries), "执行了 4 个指令、读了 1 个文件、改了 1 处文件");
  assert.equal(toolGroupStatus(entries), "，正在进行，1 项失败或中断");
  assert.equal(toolGroupStatus([tool("x", { state: "running", freshness: "stale" })]), "，上次进行中的一项当前待核对", "an older read is not presented as running");
  assert.equal(toolStepState(tool("y", { state: "running", freshness: "stale" })), "上次进行中，当前待核对");
  assert.equal(toolStepState(tool("z", { durationMs: 1530 })), "已完成 · 1.5 秒");
  for (const text of [toolGroupSummary(entries), toolGroupStatus(entries)]) assert.doesNotMatch(text, internal);
});

test("the plan written as numbered steps becomes the checklist; other text stays the explanation", () => {
  const body = "先核对再改\n1. [completed] 读取任务\n2. [inProgress] 修改页面\n3. [pending] 跑测试";
  assert.deepEqual(planSteps(body), [{ text: "读取任务", status: "done" }, { text: "修改页面", status: "active" }, { text: "跑测试", status: "todo" }]);
  assert.equal(planExplanation(body), "先核对再改");
  assert.equal(planSteps("只是一段说明"), null);
  const plan = (id: string, turnId: string): WorkspaceEntry => ({ id, kind: "plan", label: "Plan", body, state: "running", turnId, nativeItemId: null, nativeKind: "turnPlanUpdated",
    author: { kind: "session", id: null, label: "x" }, origin: null, occurredAt: null, observedAt: stamp, freshness: "live", truncated: false });
  assert.equal(latestPlan([plan("p1", "turn-1"), plan("p2", "turn-1"), plan("p3", "turn-2")], "turn-1")?.id, "p2");
  assert.equal(latestPlan([plan("p3", "turn-2")], "turn-1"), null);
});

test("the live status line names what runs now and how long, never a negative or unknown time", () => {
  assert.equal(liveStatusText(tool("a", { name: "Read file", summary: "Read file a.ts" }), true), "正在读取 a.ts");
  assert.equal(liveStatusText(tool("b"), false), "正在执行命令");
  assert.equal(liveStatusText(tool("c", { name: "github/create_issue", summary: "github/create_issue", nativeKind: "mcpToolCall" }), false), "正在使用 github/create_issue");
  assert.equal(liveStatusText(null, true), "正在回复");
  assert.equal(liveStatusText(null, false), "正在处理");
  const now = Date.parse(stamp);
  assert.equal(elapsedText(new Date(now - 64_000).toISOString(), now), "1 分 04 秒");
  assert.equal(elapsedText(new Date(now - 9_000).toISOString(), now), "9 秒");
  assert.equal(elapsedText(new Date(now - 7_380_000).toISOString(), now), "2 小时 3 分");
  assert.equal(elapsedText(null, now), null);
  assert.equal(elapsedText(new Date(now - 1128 * 3_600_000).toISOString(), now), "超过 1 天", "a clock past a day is capped");
  assert.equal(elapsedText(new Date(now + 5_000).toISOString(), now), null);
});

test("a finished turn closes with what it produced; a delivery and who moves next only when the records say so", () => {
  const turn = (id: string, state: WorkspaceTurn["state"], taskId: string | null = null, completedAt: string | null = "2026-11-10T09:30:00.000Z"): WorkspaceTurn =>
    ({ id, state, startedAt: stamp, completedAt, origin: taskId ? { kind: "run", id: `run-${id}`, taskId, taskRevisionId: taskId, initiatingActorId: null } : null });
  const entries = [tool("a", { turnId: "t1" }), tool("b", { turnId: "t1", state: "failed" }), tool("c", { turnId: "t2" }), tool("d", { turnId: "t3" }), tool("e", { turnId: "t4" })];
  const result = { taskId: "task-1", taskTitle: "新版任务页", submittedAt: "2026-11-10T09:00:00.000Z" } as SessionResult;
  const lines = turnSummaries(entries, [turn("t1", "failed"), turn("t2", "completed", "task-1"), turn("t3", "running"), turn("t4", "completed")], [result], new Set(["t4"]));
  // A turn that did not end well carries its way forward: which kind of ending it was and the first step that failed.
  assert.deepEqual(lines.get("b"), { produced: "执行了 2 个指令，1 项失败或中断", ended: "failed", failedStep: "b", next: "这一轮失败，等你核对" });
  assert.deepEqual(lines.get("c"), { produced: "执行了 1 个指令", delivered: "交付了「新版任务页」", next: "下一步等验收者核对交付与使用" });
  assert.equal(lines.has("d"), false, "a running turn has no summary yet");
  assert.deepEqual(lines.get("e"), { produced: "执行了 1 个指令", next: "下一步等你回答" });
  const earlier = { ...result, submittedAt: "2026-11-09T00:00:00.000Z" };
  assert.equal(turnSummaries(entries, [turn("t2", "completed", "task-1")], [earlier]).get("c")?.delivered, undefined, "a delivery from before the turn is not its output");
  const later = { ...result, submittedAt: "2026-11-10T11:00:00.000Z" };
  assert.equal(turnSummaries(entries, [turn("t2", "completed", "task-1")], [later]).get("c")?.delivered, undefined, "a later turn's delivery is not this turn's output");
  assert.equal(turnSummaries(entries, [turn("t2", "completed", "task-1", null)], [result]).get("c")?.delivered, undefined, "without an end time nothing is claimed");
});

const facts = (overrides: Partial<ComposerFacts> = {}): ComposerFacts => ({ kind: "owned", canSave: true, saveReason: null, direct: undefined,
  directPending: false, running: false, canWrite: true, blocked: false, ...overrides });
const capability = (mode: "steer" | "start" | null) => ({ available: mode !== null, mode, expectedTurnId: mode === "steer" ? "turn-1" : null, reasonCode: "ok", observedAt: stamp });

test("running: Enter queues behind the turn by default; inserting into it is an explicit second choice, and the refusal reason shown is one stable text", () => {
  const steer = composerPlan(facts({ running: true, direct: capability("steer") }));
  assert.deepEqual([steer.enter, steer.modEnter, steer.sendMode, steer.disabledReason], ["post", "steer", "queue", null], "Enter does not interrupt");
  assert.deepEqual(steer.split, { sendLabel: "排到这一轮之后", queueLabel: "插入当前这一轮", sendWay: "queue", queueWay: "insert" });
  assert.match(steer.hint, /Enter 排到这一轮之后 · ⌘\/Ctrl\+Enter 插入当前这一轮/);
  const onlyInsert = composerPlan(facts({ running: true, canSave: false, saveReason: "没有消息授权", direct: capability("steer") }));
  assert.deepEqual([onlyInsert.enter, onlyInsert.modEnter, onlyInsert.disabledReason], ["steer", null, null], "no queue: insertion is all there is, and Enter says so");
  const unsupported = composerPlan(facts({ running: true, direct: capability(null) }));
  assert.deepEqual([unsupported.enter, unsupported.modEnter, unsupported.sendMode], ["post", "post", "queue"]);
  const hints = new Set(["DIRECT_STEER_DISABLED", "NATIVE_STEER_UNAVAILABLE", "SESSION_INPUT_BUSY", "SESSION_BUSY", "NATIVE_UNAVAILABLE", "DIRECT_GRANT_MISSING", "NATIVE_TURN_UNKNOWN", "OTHER"]
    .map(reasonCode => composerPlan(facts({ running: true, direct: { ...capability(null), reasonCode } })).hint));
  assert.deepEqual([...hints], [queueOnlyHint], "however the runtime words it, the same reason is shown every time");
  assert.equal(composerPlan(facts({ running: true, direct: capability("steer"), directPending: true })).steerNote, "不能插入当前这一轮：上一条即时输入的结果还没核对");
  assert.equal(composerPlan(facts({ running: true, direct: undefined })).steerNote, "正在核对能否插入当前这一轮", "a capability still being read is not a no");
  assert.equal(composerPlan(facts({ running: true, direct: null })).steerNote, "能否插入当前这一轮暂无法判断");
  assert.equal(composerPlan(facts({ running: true, direct: capability("steer") })).steerNote, null, "nothing to explain when it can be inserted");
  assert.equal(composerPlan(facts({ running: true, direct: capability("start") })).steerNote, "正在核对能否插入当前这一轮", "ready to start while a turn runs: read before it began");
  assert.equal(composerPlan(facts({ running: false, direct: capability(null) })).steerNote, null, "nor while no turn runs");
  assert.equal(composerPlan(facts({ running: true, direct: capability("steer"), directPending: true })).enter, "post", "an unchecked earlier input blocks another addition");
  assert.equal(composerPlan(facts({ running: false, direct: capability("steer") })).running, true, "a steer capability means a turn runs");
});

const insertionCauses = {
  FORBIDDEN: "当前身份没有即时输入的权限",
  NATIVE_UNAVAILABLE: "运行时连接暂不可用",
  DIRECT_GRANT_MISSING: "这个智能体没有即时输入的授权",
  SESSION_BUSY: "这一轮正在做的工作不接受插入",
  SESSION_INPUT_BUSY: "它正在开始另一轮或接收另一条输入，稍后再试",
  DIRECT_STEER_DISABLED: "它的即时输入授权不包含插入这一轮，需要在私有配置里为它开启",
  NATIVE_STEER_UNAVAILABLE: "当前运行时不支持插入正在进行的一轮",
  NATIVE_IDLE_START_UNAVAILABLE: "当前运行时版本不支持空闲时直接开始一轮",
  NATIVE_CAPABILITY_UNKNOWN: "运行时版本能力暂无法核对",
  NATIVE_TURN_NOT_ACTIVE: "运行时里这一轮已经不在进行",
  NATIVE_TURN_UNKNOWN: "运行时里这一轮的状态无法判断",
  PROVIDER_HELD: "模型服务因额度或鉴权问题已暂停新的一轮",
  CONFIGURATION_SECTION_CLOSED: "实例的私有配置有一段写错了，要请实例管理员改好",
  CONFIGURATION_REFUSED: "实例的私有配置现在读不了，要请实例管理员改好",
};

test("every insertion refusal code gives its exact Chinese sentence and keeps the service detail separately", () => {
  const detail = "Session direct input grant is missing for this sender.";
  for (const [reasonCode, cause] of Object.entries(insertionCauses)) {
    const { steerNote, steerDetail } = composerPlan(facts({ running: true, direct: { ...capability(null), reasonCode, detail } }));
    assert.deepEqual([steerNote, steerDetail], ["不能插入当前这一轮：" + cause, detail], reasonCode);
  }
});

test("an insertion refusal may give only its original wording, or a code without readable wording", () => {
  const detail = "Session direct input grant is missing for this sender.";
  const refusal = (reasonCode: string, words = detail) => {
    const { steerNote, steerDetail } = composerPlan(facts({ running: true, direct: { ...capability(null), reasonCode, detail: words } }));
    return [steerNote, steerDetail];
  };
  assert.deepEqual(refusal(""), ["不能插入当前这一轮：" + detail, null]);
  assert.deepEqual(refusal("DIRECT_GRANT_MISSING", "  "), ["不能插入当前这一轮：这个智能体没有即时输入的授权", null]);
  for (const code of ["SOMETHING_NEW", "toString"]) {
    assert.deepEqual(refusal(code), ["不能插入当前这一轮：服务没有给出可读的原因", detail], code);
  }
});

test("the session guide describes the localized insertion refusal and where the original wording goes", () => {
  const guide = readFileSync(new URL("../../../docs/frontend/pages/sessions.md", import.meta.url), "utf8");
  const row = guide.split("\n").find(line => line.startsWith("| 运行中 · 只能排在这一轮之后 |")) ?? "";
  assert.match(row, /中文类别说明/);
  assert.match(row, /有代码时原话供悬停和读屏。没有代码时显示原话。/);
});


test("idle: Enter starts a turn where the runtime allows it, Cmd/Ctrl+Enter saves an ordinary message", () => {
  const start = composerPlan(facts({ direct: capability("start") }));
  assert.deepEqual([start.enter, start.modEnter, start.sendMode], ["start", "post", "send"]);
  const ordinary = composerPlan(facts({ direct: capability(null) }));
  // The hint names the key and what it does; what happens to the message after saving is messageOutlook's (no promise here).
  assert.deepEqual([ordinary.enter, ordinary.modEnter, ordinary.hint], ["post", "post", "Enter 保存"]);
  const external = composerPlan(facts({ kind: "external", direct: null }));
  assert.deepEqual([external.enter, external.placeholder], ["post", "写给外部智能体，保存后需人工转交…"]);
});

test("nothing is sent without the right to write or when saving is closed; an unconfirmed operation no longer locks the box", () => {
  assert.equal(composerPlan(facts({ canWrite: false })).disabledReason, "当前身份只有读取权限，不能发消息。");
  // The words are written and kept as a bubble that waits; the send goes out once the unknown result is settled (SessionComposer).
  assert.equal(composerPlan(facts({ blocked: true })).disabledReason, null);
  assert.equal(composerPlan(facts({ canSave: false, saveReason: "当前身份只有读取权限。" })).disabledReason, "当前身份只有读取权限。");
  assert.equal(composerPlan(facts({ canSave: false, direct: capability("start") })).enter, "start", "the runtime may still start a turn when saving is closed");
  assert.equal(composerPlan(facts({ canSave: false, direct: capability("start") })).modEnter, null);
  assert.equal(composerPlan(facts({ canSave: false, saveReason: "保存已关闭。", running: true, direct: capability("steer") })).queueNote, "现在不能排到下一轮：保存已关闭。",
    "Cmd/Ctrl+Enter says why it cannot queue instead of doing what Enter does");
  assert.equal(composerPlan(facts({ direct: capability("start") })).queueNote, null);
  for (const plan of [composerPlan(facts()), composerPlan(facts({ running: true })), composerPlan(facts({ kind: "external" }))])
    assert.doesNotMatch(`${plan.hint}${plan.placeholder}${plan.disabledReason ?? ""}`, internal);
});

test("a chosen skill is named in the message; @ copies go only to agents still named in the text", () => {
  assert.equal(messageWithSkill("改一下", { name: "需求整理", slug: "项目" }), "使用技能：需求整理（项目）\n改一下");
  assert.equal(messageWithSkill("改一下", null), "改一下");
  const picked = [{ name: "架构" }, { name: "独立验收" }, { name: "架构" }];
  assert.deepEqual(mentionedAgents("请 @架构 看一下", picked), [{ name: "架构" }]);
  assert.deepEqual(mentionedAgents("@独立验收 和 @架构", picked).map(agent => agent.name), ["架构", "独立验收"]);
  assert.deepEqual(mentionedAgents("mail@架构x", picked), []);
  assert.equal(contextUseText({ last: { totalTokens: 42_000 }, modelContextWindow: 100_000 }), "上下文 42%");
  assert.equal(contextUseText({ last: { totalTokens: null }, modelContextWindow: 100_000 }), null, "unknown use is not 0%");
  assert.equal(contextUseText(null), null);
});

test("every agent's page shows the same two named ways only while it works and both are open; idle it is one 发送", () => {
  for (const leader of [true, false]) {
    const working = composerPlan(facts({ leader, running: true, direct: capability("steer") }));
    assert.equal(working.split?.queueLabel, "插入当前这一轮");
    assert.deepEqual([working.enter, working.modEnter], ["post", "steer"], "the first button is the safe default");
    assert.equal(composerPlan(facts({ leader, running: false, direct: capability("start") })).split, null, "idle: one 发送");
    assert.equal(composerPlan(facts({ leader, running: true, direct: capability(null) })).split, null, "no insert: only the queue way");
  }
});

// The table in docs/frontend/pages/sessions.md (发消息前的说明), row by row: every sentence about what happens to a message comes from messageOutlook,
// so the line above the box, the line under it and the queue's note cannot disagree, and none promises more than the service says.
test("what the composer says will happen to a message, row by row of the table in sessions.md", () => {
  const grant = "配置准入已核对；执行前仍需核对原生完整执行配置、Task 答复顺序与持久占用。保存消息不保证回复。";
  const base = { kind: "owned" as const, disabledReason: null, blocked: false, held: null, running: false, taskTitle: null, replying: false,
    enter: "post" as const, modEnter: "post" as const, execution: { state: "unverified" as const, reason: grant }, stopNote: null, steerNote: null };
  const noInsert = "不能插入当前这一轮：当前运行时不支持插入正在进行的一轮";
  const stuck = "这一轮的实时状态未读回，暂不能从这里停止";
  const q = "按顺序交给它，不保证回复";
  const rows: Array<[string, Parameters<typeof messageOutlook>[0], string, string[], string]> = [
    // The service's sentences are written for operators; the line says in plain words what happens, and why from the reasonCode.
    ["1 空闲 · 执行前待核验", base, `它现在空闲：这条消息${q}。`, [], q],
    ["2 空闲 · 自动回复未启用", { ...base, execution: { state: "disabled", reasonCode: "SESSION_MESSAGES_DISABLED", reason: "普通自动回复未启用；保存后当前不会启动此会话。" } },
      "它现在空闲：这条消息会存下，但它不会自己处理（它没开自动回复）。", [], "它不会自己处理，要有人叫它（它没开自动回复）"],
    ["2′ 空闲 · 自动回复未启用，服务没给原因", { ...base, execution: { state: "disabled", reason: "" } },
      "它现在空闲：这条消息会存下，但它不会自己处理。", [], "它不会自己处理，要有人叫它"],
    ["3 空闲 · 受限（缺消息授权）", { ...base, execution: { state: "blocked", reasonCode: "MESSAGE_GRANT_MISSING", reason: "当前发送人与接收会话没有完整的精确授权。" } },
      "它现在空闲：这条消息会存下，但它现在处理不了（还没有允许它处理你发的消息，要找值守开通）。", [],
      "它现在处理不了，消息存着不会丢（还没有允许它处理你发的消息，要找值守开通）"],
    ["3′ 忙着别的（服务说受限 · SESSION_BUSY）不是受阻", { ...base, execution: { state: "blocked", reasonCode: "SESSION_BUSY", reason: "会话正在处理另一项工作，普通回复需等待。" } },
      `它现在空闲：这条消息${q}。`, [], q],
    ["4 空闲 · 无法核实（旧服务没给状态）", { ...base, execution: null },
      "它现在空闲：这条消息会存下，但这里确定不了它会不会处理。", [], "这里确定不了它会不会处理，消息存着不会丢"],
    ["5 空闲 · 可以直接开始一轮", { ...base, enter: "start" }, "它现在空闲：这条消息会马上开始新的一轮。", [], q],
    ["6 运行中 · 只能排队 · 停不了", { ...base, running: true, stopNote: stuck },
      `它正在工作。这条消息排在这一轮之后，${q}。`, [stuck], `这一轮结束后${q}`],
    ["6′ 运行中 · 只能排队 · 不能插入的原因", { ...base, running: true, steerNote: noInsert },
      `它正在工作。这条消息排在这一轮之后，${q}。`, [noInsert], `这一轮结束后${q}`],
    ["6″ 运行中 · 只能排队 · 不能插入也停不了", { ...base, running: true, steerNote: noInsert, stopNote: stuck },
      `它正在工作。这条消息排在这一轮之后，${q}。`, [noInsert, stuck], `这一轮结束后${q}`],
    ["7 运行中 · 可以插入", { ...base, running: true, taskTitle: "做表格", modEnter: "steer" },
      `它正在做任务「做表格」。这条消息默认排在这一轮之后，不打断它；${q}。要现在就插入这项任务「做表格」，把发送方式切到“插话”再发。`,
      [], `这一轮结束后${q}`],
    ["8 运行中 · 自动回复未启用", { ...base, running: true, replying: true, execution: { state: "disabled", reason: "" } },
      "它正在回复一条消息。这条消息排在这一轮之后，会存下，但它不会自己处理。", [], "它不会自己处理，要有人叫它"],
    ["9 运行中 · 只能补充到这一轮", { ...base, running: true, enter: "steer", modEnter: null }, "它正在工作。这条消息会补充到当前这一轮。", [],
      `这一轮结束后${q}`],
    ["10 已暂停", { ...base, held: "模型服务额度不足或欠费" }, "已暂停（模型服务额度不足或欠费）。现在发的消息会保存排队，恢复前不会处理。", [], "已暂停：恢复前不会处理"],
    ["11 外部 · 可保存", { ...base, kind: "external", execution: null }, "这是外部智能体：消息只保存，需要人工转交，不会自动处理。", [], "需要人工转交，不会自动处理"],
    ["12 外部 · 不能保存", { ...base, kind: "external", execution: null, disabledReason: "外部连接已撤销。" },
      "现在不能向这个外部智能体保存或转交消息。外部连接已撤销。", [], "需要人工转交，不会自动处理"],
    ["13 不能发 · 只读身份", { ...base, disabledReason: "当前身份只有读取权限，不能发消息。" }, "现在不能在这里发消息。当前身份只有读取权限，不能发消息。", [],
      "按顺序交给它，不保证回复"],
    ["13′ 不能发 · 项目有结果未确认的操作", { ...base, blocked: true, disabledReason: "本项目还有结果未确认的操作，请先按原操作核对，再发消息。" },
      "现在不能在这里发消息。本项目还有结果未确认的操作，请先按原操作核对，再发消息。", [], "项目里还有结果未确认的操作，核对后才能撤回"],
  ];
  for (const [name, facts, above, below, queueNote] of rows) assert.deepEqual(messageOutlook(facts), { above, below, queueNote }, name);
  // No row promises a reply, and the stop note shows only while a turn runs.
  for (const [name, facts] of rows) assert.doesNotMatch(Object.values(messageOutlook(facts)).join(" "), /会回复|并回复|保存后按顺序处理|配置准入|精确授权|原生|Task/, name);
  for (const [name, facts] of rows) assert.ok((messageOutlook(facts).above.match(/不保证回复/g)?.length ?? 0) <= 1, `${name}: 不保证回复 said at most once`);
  assert.deepEqual(messageOutlook({ ...base, stopNote: stuck }).below, [], "idle: nothing to stop");
  assert.deepEqual(messageOutlook({ ...base, steerNote: noInsert }).below, [], "idle: no turn to insert into");
});

test("an execution state this build does not know is never told as ready: it reads as 无法核实, without the service's sentence for it", () => {
  // The deleted sessionMessageEntry test asked the same of the old entry text (inventory F-11): a newer service's state, or a name every object carries.
  const base = { kind: "owned" as const, disabledReason: null, blocked: false, held: null, running: false, taskTitle: null, replying: false,
    enter: "post" as const, modEnter: "post" as const, stopNote: null, steerNote: null };
  const unknown = messageOutlook({ ...base, execution: null });
  for (const state of ["ready", "toString", "constructor", "__proto__", "hasOwnProperty"]) {
    const execution = { state, reason: "自动回复已就绪。" } as unknown as { state: "unknown"; reason: string };
    for (const running of [false, true]) {
      const outlook = messageOutlook({ ...base, running, execution });
      const said = Object.values(outlook).join(" ");
      assert.doesNotMatch(said, /已就绪|undefined|function|object/, `${state}${running ? " while running" : ""}: ${said}`);
      assert.match(outlook.above, /这里确定不了它会不会处理。$/, state);
      assert.equal(outlook.queueNote, unknown.queueNote, state);
    }
  }
});

test("the one receipt follows the message's own record: sent, working, replied, or failed", () => {
  assert.equal(receiptPhase(null), "sent"); assert.equal(receiptPhase("pending"), "sent");
  assert.equal(receiptPhase("running"), "working"); assert.equal(receiptPhase("completed"), "replied");
  assert.equal(receiptPhase("failed"), "failed"); assert.equal(receiptPhase("interrupted"), "failed");
});

test("every way a message went out is told in its own words, and a changed Turn says why and that it is one queued message", () => {
  assert.match(sentResultText({ kind: "inserted" }), /已插入当前这一轮/);
  assert.match(sentResultText({ kind: "queued" }), /已排队/);
  assert.match(sentResultText({ kind: "started" }), /已开始新的一轮/);
  const converted = sentResultText({ kind: "converted", reason: "TURN_CHANGED: the Turn changed before the input was added; saved as a queued ordinary message" });
  assert.match(converted, /没有插入，已转排队/); assert.match(converted, /那一轮已经换了/); assert.match(converted, /只有一条/);
  assert.match(sentResultText({ kind: "converted", reason: "Native Turn kind cannot accept input" }), /评审、压缩/);
  assert.match(sentResultText({ kind: "converted", reason: "NOT_BOUND: the primary Turn is not bound and running yet; saved as a queued ordinary message" }), /还没准备好接收补充/);
  for (const kind of ["inserted", "started", "queued", "converted"] as const) assert.doesNotMatch(sentResultText({ kind }), /已阅读。|已经阅读/, "never claims the agent read it");
});

test("a step in the activity card reads as its verb and the path in monospace; a command, a mix or an unknown tool keeps its whole line", () => {
  const step = (name: string, summary: string, nativeKind: WorkspaceTool["nativeKind"] = "commandExecution") => toolStepParts({ name, summary, nativeKind });
  assert.deepEqual(step("Read file", "Read file docs/a.md"), { kind: "read", verb: "读取", target: "docs/a.md" });
  assert.deepEqual(step("Read file", "Read file a.ts, Read file b.ts"), { kind: "read", verb: "读取", target: "a.ts, b.ts" });
  assert.deepEqual(step("File change", "Changed src/x.ts, src/y.ts", "fileChange"), { kind: "change", verb: "修改", target: "src/x.ts, src/y.ts" });
  assert.deepEqual(step("Search", "Search in src"), { kind: "search", verb: "搜索", target: "src" });
  assert.deepEqual(step("List files", "List files in apps"), { kind: "list", verb: "列出", target: "apps" });
  assert.deepEqual(step("Command", "Command"), { kind: "command", verb: "执行命令", target: null }, "the record does not carry the command's text");
  assert.deepEqual(step("Command", "Read file a.ts, Search in b"), { kind: "command", verb: "读取 a.ts，搜索 b", target: null });
  assert.deepEqual(step("Read file", "Read file"), { kind: "read", verb: "读取文件", target: null });
  assert.deepEqual(step("Edit", "Edit", null), { kind: "change", verb: "修改文件", target: null });
  assert.deepEqual(step("github/search_code", "github/search_code", "mcpToolCall"), { kind: "other", verb: "github/search_code", target: null });
});

test("最近读过的文件 lists what this conversation's steps say they read: newest first, each once, at most three, never a failed read or another verb", () => {
  const at = (minute: number) => `2026-11-10T08:${String(minute).padStart(2, "0")}:00.000Z`;
  const read = (id: string, summary: string, minute: number, extra: Partial<WorkspaceTool> = {}) => tool(id, { name: "Read file", summary, nativeKind: null, occurredAt: at(minute), ...extra });
  const entries: WorkspaceEntry[] = [
    read("r1", "Read file docs/old.md", 1),
    read("r2", "Read file a.ts, Read file b.ts", 2),
    tool("c1", { name: "File change", summary: "Changed src/x.ts", nativeKind: "fileChange", occurredAt: at(3) }),
    read("r3", "Read file secret.md", 4, { state: "failed" }),
    read("r4", "Read file docs/new.md", 5),
    read("r5", "Read file a.ts", 6),
  ];
  assert.deepEqual(recentReadFiles(entries), [{ path: "a.ts", at: at(6) }, { path: "docs/new.md", at: at(5) }, { path: "b.ts", at: at(2) }],
    "the newest read of a file counts once; a failed read and a change are not reads");
  assert.deepEqual(recentReadFiles(entries, 5).map(file => file.path), ["a.ts", "docs/new.md", "b.ts", "docs/old.md"]);
  assert.deepEqual(recentReadFiles([tool("c", { name: "Command", summary: "Command" })]), [], "a step that does not name what it read lists nothing");
});

test("the ordinary replies an agent's grant has used are written as the service counts them, and never as 0 when not read", () => {
  assert.equal(messageBudgetText({ used: 3, limit: 20, remaining: 17 }), "普通回复已用 3 / 20 次 · 剩余 17 次。账户额度与此累计次数分开。");
  assert.equal(messageBudgetText({ used: 3, limit: null, remaining: null }), "普通回复已用 3 次 · 不限累计次数。账户额度与此累计次数分开。");
  assert.equal(messageBudgetText({ used: 0, limit: 20, remaining: 20 }), "普通回复已用 0 / 20 次 · 剩余 20 次。账户额度与此累计次数分开。", "a 0 the service read is a 0");
  assert.equal(messageBudgetText({ used: 3, limit: 20, remaining: null }), "普通回复已用 3 / 20 次。账户额度与此累计次数分开。", "no remaining given, none written");
  for (const unread of [undefined, null, { used: -1, limit: 20, remaining: 21 }, { used: 1.5, limit: 20, remaining: 18.5 }, { used: 3, limit: 0, remaining: 0 },
    { used: Number.NaN, limit: null, remaining: null }, { used: 3, limit: 2.5, remaining: null }]) {
    const text = messageBudgetText(unread as Parameters<typeof messageBudgetText>[0]);
    assert.equal(text, "普通回复的已用次数没有读到：服务这次没有给出这项授权的累计次数，不按 0 计。", JSON.stringify(unread));
  }
});
