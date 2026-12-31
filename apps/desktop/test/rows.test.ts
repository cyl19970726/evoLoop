import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceEntry, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { ChatSegment } from "../src/shared/bridge";
import { brokeOn, duration, elapsed, failed, groupSummary, listedFiles, messageFailure, patchTrouble, rowBuilder, stepTarget, stoppedWords, stopCause, waitReason, withHeld, type Step } from "../src/renderer/pages/agent/rows";
import { digitKey } from "../src/renderer/pages/agent/keys";
import { timeSteps, type PlanStep } from "../src/renderer/pages/agent/plan";
import { askingSentences, asksToGoOn } from "../src/renderer/pages/agent/words";
import { lastStop, ownWaiting, stoppedWork, waitingWords, waitsForStop, whileStopped, whileStopping } from "../src/renderer/pages/agent/stoppedWork";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const common = (id: string, second: number, turnId = "t1") => ({ id, turnId, occurredAt: at(second) });
const said = (id: string, second: number, role: "input" | "assistant", body: string, turnId = "t1") => ({ ...common(id, second, turnId), kind: "message", role, state: "completed", body }) as unknown as WorkspaceEntry;
const ran = (id: string, second: number, name = "Command", more: Record<string, unknown> = {}, turnId = "t1") =>
  ({ ...common(id, second, turnId), kind: "tool", name, summary: name, preview: id, state: "completed", exitCode: 0, durationMs: 1000, ...more }) as unknown as Step;
const turn = (id: string, more: Partial<WorkspaceTurn> = {}) => ({ id, state: "completed", failure: null, completedAt: null, ...more }) as unknown as WorkspaceTurn;
const segment = (entries: WorkspaceEntry[], turns: WorkspaceTurn[] = [turn("t1")], more: Partial<ChatSegment> = {}) =>
  ({ sessionKey: "owned:s1", handover: null, entries, turns, ...more }) as unknown as ChatSegment;
const closed = { open: new Set<string>(), details: new Map() };
const ids = (rows: { id: string }[]) => rows.map(row => row.id);

test("an answer is being written only while its own Turn is still running", () => {
  const answer = { ...said("a", 1, "assistant", "先看一下。"), state: "running" } as WorkspaceEntry;
  const build = rowBuilder(), active = turn("t1", { state: "running" });
  const shown = (turns: WorkspaceTurn[], working = true, builder = build) => {
    const row = builder([segment([answer], turns)], closed, [], working).find(row => row.kind === "answer");
    assert.ok(row);
    assert.equal(row.entry, answer);
    return row.running;
  };
  assert.equal(shown([active]), true);
  assert.equal(shown([active], false), false, "nothing is known to be working now");
  assert.equal(shown([]), false, "the Turn is missing");
  for (const state of ["interrupted", "failed", "completed", "unknown"] as const) {
    const turns = [turn("t1", { state }), turn("t2", { state: "running" })];
    assert.equal(shown(turns), false, state);
    assert.equal(shown(turns, true, rowBuilder()), false, `read back ${state}`);
  }
  assert.equal(shown([active]), true);
});

test("the steps of a turn are one line, and become rows of their own when opened", () => {
  const entries = [said("q", 0, "input", "看一下"), ran("a", 1, "Read file"), ran("b", 2, "Read file"), ran("c", 3), said("r", 5, "assistant", "好了")];
  const build = rowBuilder();
  assert.deepEqual(ids(build([segment(entries)], closed, [], false)), ["q", "steps:a", "r"]);
  assert.deepEqual(ids(build([segment(entries)], { ...closed, open: new Set(["steps:a"]) }, [], false)), ["q", "steps:a", "step:a", "step:b", "step:c", "r"]);
});

test("a group counts what was done, how long it took and what did not work", () => {
  const steps = [ran("a", 1, "Read"), ran("b", 3, "Read"), ran("c", 10, "Bash", { exitCode: 1, durationMs: 61_000 })];
  assert.deepEqual(groupSummary(steps, false), { words: "读了 2 个文件，跑了 1 条命令，用时 1 分 10 秒", failures: 1 });
  assert.equal(groupSummary(steps, true).words, "读了 2 个文件，跑了 1 条命令");
  assert.equal(duration(400), "不到 1 秒");
  assert.equal(duration(3_600_000), "1 小时");
});

test("a command that patched files before it went on: it stays a command, and the files count with the others", () => {
  const files = (...paths: string[]) => ({ nativeKind: "commandExecution", files: paths.map(path => ({ path, kind: "update", added: 1, removed: 0 })), changeTotals: { files: paths.length, added: paths.length, removed: 0 } });
  const mixed = ran("lsof -ti :8080", 1, "Command", files("web/cat.css")), alone = ran("b", 2, "Command", { ...files("a.ts"), preview: "apply_patch a.ts" });
  assert.deepEqual(groupSummary([mixed], false).words, "跑了 1 条命令，改了 1 个文件，用时 1 秒");
  assert.deepEqual(groupSummary([mixed, alone], true).words, "跑了 1 条命令，改了 2 个文件");
  assert.equal(stepTarget(mixed), "lsof -ti :8080");
  assert.deepEqual([patchTrouble({ ...mixed, patch: "failed" } as Step), patchTrouble({ ...mixed, patch: "incomplete" } as Step), patchTrouble(mixed)], ["补丁没打上", "补丁没全打上", null]);
  // It opens to what it printed, also when a patch is all there is to it: why that did not go in stands there.
  assert.deepEqual([listedFiles(mixed), listedFiles(alone), listedFiles({ ...alone, nativeKind: "fileChange", name: "File change" } as Step)?.length], [undefined, undefined, 1]);
  const lost = (patch: "failed" | "incomplete", preview = "apply_patch a.ts") => ran("b", 3, "Command", { nativeKind: "commandExecution", preview, patch });
  assert.deepEqual([[lost("failed")], [lost("incomplete")], [lost("failed"), alone], [lost("failed", "npm test")]].map(steps => groupSummary(steps, true).words), ["补丁没打上", "补丁没全打上", "改了 1 个文件", "跑了 1 条命令"]);
});

test("steps at the same time count once in how long a group took", () => {
  const waited = ran("b", 1, "Command", { durationMs: 40_000 }), said = (...steps: Step[]) => groupSummary(steps, false).words;
  assert.equal(said(waited, ran("c", 2, "Command", { durationMs: 40_000 })), "跑了 2 条命令，用时 41 秒");
  assert.equal(said(waited, ran("c", 2, "Command", { durationMs: 2_000 })), "跑了 2 条命令，用时 40 秒", "the last to begin is not the last to end");
});

test("how long a group took is not said where it is not known; what Claude reads, changes and thinks has no time, and the commands beside it have", () => {
  const untimed = { occurredAt: null, durationMs: null, exitCode: null }, said = (...steps: Step[]) => groupSummary(steps, false).words;
  const thought = (id: string, second: number | null) => ({ ...common(id, second ?? 0), kind: "reasoning", body: "想", ...second === null ? { occurredAt: null } : {} }) as unknown as Step;
  const long = ran("b", 1, "Command", { durationMs: 40_000 }), after = ran("d", 50, "Command", { durationMs: 22_000 });
  assert.equal(said(thought("t", null), long, ran("c", 0, "Read", untimed), ran("e", 0, "Edit", untimed), ran("g", 0, "Grep", untimed), after), "读了 1 个文件，查了 1 次，跑了 2 条命令，改了 1 个文件，用时 1 分 11 秒");
  for (const name of ["Command", "WebFetch", "Agent"]) assert.doesNotMatch(said(long, ran("c", 0, name, untimed)), /用时/, name);
  assert.equal(said(ran("a", 1, "Command", { occurredAt: null, durationMs: 40_000 })), "跑了 1 条命令");
  assert.equal(said(long, ran("c", 0, "Read", { occurredAt: null, durationMs: 9_000 })), "读了 1 个文件，跑了 1 条命令", "it took a while, and nobody knows when");
  assert.equal(said(thought("t", 1), thought("u", 30)), "想了 2 次");
});

test("a record knows how its turn stands; of one that is not among those read nothing is said", () => {
  const drawing = { ...common("i", 1), kind: "notice", label: "Image generation", body: "", state: "running" } as unknown as WorkspaceEntry;
  const stands = (...turns: WorkspaceTurn[]) => rowBuilder()([segment([drawing], turns)], closed, [], false).map(row => row.kind === "record" && row.turn);
  assert.deepEqual([stands(turn("t1", { state: "running" })), stands(turn("t1", { state: "unknown" })), stands()], [["running"], ["unknown"], [null]]);
});

test("a row that did not change is the same object, so the list does not draw it again", () => {
  const first = said("q", 0, "input", "一"), second = said("r", 1, "assistant", "二");
  const build = rowBuilder();
  const before = build([segment([first, second])], closed, [], false);
  const after = build([segment([first, { ...second, body: "二三" } as WorkspaceEntry])], closed, [], false);
  assert.equal(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
});

test("a turn that was stopped keeps the last words it said and how many files it changed", () => {
  const off = turn("t1", { state: "interrupted" });
  const edit = (id: string, second: number, files: string[], more: Record<string, unknown> = {}) => ran(id, second, "File change", { nativeKind: "fileChange", exitCode: null, files: files.map(path => ({ path, kind: "update", added: 1, removed: 0 })), ...more });
  const stop = (entries: WorkspaceEntry[], over: WorkspaceTurn = off) => { const row = rowBuilder()([segment(entries, [over])], closed, [], false).at(-1)!; return row.kind === "failure" && [row.said, row.changed]; };
  const words = said("a", 2, "assistant", "先看了三处写法。\n\n接着改 **导出** 那一处，见 [说明](a.md)。");
  assert.deepEqual(stop([said("q", 0, "input", "做"), said("z", 1, "assistant", "好"), words, edit("e", 3, ["a.ts", "b.ts"]), edit("f", 4, ["b.ts"]), ran("c", 5, "Command", { exitCode: 1 })]),
    ["接着改 导出 那一处，见 说明。", 2]);
  // What did not go in changed nothing, and what the service counted at the end stands over what the steps name.
  assert.deepEqual(stop([said("q", 0, "input", "做"), edit("e", 3, ["a.ts"], { state: "failed" })]), ["", 0]);
  // Of files the service keeps back only how many is known.
  const kept = (id: string, count: number) => edit(id, 3, [], { files: Array.from({ length: count }, () => ({ path: null, kind: "update", added: 1, removed: 0 })) });
  assert.deepEqual(stop([edit("e", 3, ["a.ts"]), kept("f", 3), kept("g", 1)]), ["", 4]);
  // A patch the service tells by its first name and a number: the ones left out may be those another step names, and are not counted again.
  const told = (id: string, second: number, line: string) => ran(id, second, "Command", { nativeKind: "commandExecution", preview: line });
  assert.deepEqual(stop([told("e", 3, "apply_patch index.html 等 2 个"), told("f", 4, "apply_patch cat.css")]), ["", 2]);
  assert.deepEqual(stop([told("e", 3, "apply_patch a.ts 等 3 个")]), ["", 3]);
  assert.deepEqual(stop([told("e", 3, "apply_patch a.ts 等 2 个"), edit("f", 4, ["b.ts", "c.ts", "d.ts"])]), ["", 4]);
  // A command names a file bare: it may be one a change gave by its path, or one the service keeps back, and is then not another.
  assert.deepEqual(stop([edit("e", 3, ["web/cat.css"]), told("f", 4, "apply_patch cat.css")]), ["", 1]);
  assert.deepEqual(stop([kept("e", 1), told("f", 4, "apply_patch .env")]), ["", 1]);
  assert.deepEqual(stop([edit("e", 3, ["a/index.ts", "b/index.ts"]), told("f", 4, "apply_patch page.ts")]), ["", 3]);
  // One patch that names a file twice changed one.
  assert.deepEqual(stop([told("e", 3, "apply_patch '*** Begin Patch *** Delete File: a.ts *** Add File: a.ts +x *** End Patch'")]), ["", 1]);
  assert.deepEqual(stop([edit("e", 3, ["a.ts"])], { ...off, diffSummary: { filesChanged: 3, added: 1, removed: 0, truncated: false } }), ["", 3]);
  // The engine does not count what a command patched before it went on, also when the command failed afterwards.
  const mixed = (id: string, more: object = {}) => ran(id, 4, "Command", { nativeKind: "commandExecution", preview: "npm test", files: [{ path: "web/cat.css", kind: "update", added: 1, removed: 0 }], ...more });
  assert.deepEqual(stop([mixed("m", { state: "failed", exitCode: 1 })]), ["", 1]);
  assert.deepEqual(stop([edit("e", 3, ["a.ts"]), mixed("m")], { ...off, diffSummary: { filesChanged: 1, added: 1, removed: 0, truncated: false } }), ["", 2]);
  // Words of another turn are not its last words.
  assert.deepEqual(stop([said("old", 0, "assistant", "上一轮说的", "t0"), ran("c", 5)]), ["", 0]);
});

test("a turn that was stopped keeps what it was at: the step left open, else the last thing it did; and the last plan it wrote", () => {
  const off = turn("t1", { state: "interrupted" });
  const plan = (id: string, second: number, body: string, turnId = "t1") => ({ ...common(id, second, turnId), kind: "plan", label: "Plan", body, state: "running" }) as unknown as WorkspaceEntry;
  const stop = (entries: WorkspaceEntry[]) => { const row = rowBuilder()([segment(entries, [off])], closed, [], false).at(-1)!; return row.kind === "failure" ? [row.at?.id ?? null, row.plan?.id ?? null] : null; };
  const listed = plan("p", 1, "1. [inProgress] 改"), open = ran("open", 2, "Command", { nativeKind: "commandExecution", state: "unknown", exitCode: null });
  assert.deepEqual(stop([said("q", 0, "input", "做"), listed, ran("a", 2)]), ["a", "p"]);
  assert.deepEqual(stop([said("q", 0, "input", "做"), ran("a", 2), said("r", 3, "assistant", "好了，正在")]), ["r", null]);
  // What it was still writing when stopped is not among the steps; it is kept with the Turn, and is where it stopped.
  const cut = rowBuilder()([segment([said("q", 0, "input", "做"), said("r", 3, "assistant", "先改字号：")], [turn("t1", { state: "interrupted", cutAt: ran("w", 4) } as never)])], closed, [], false).at(-1)!;
  assert.equal(cut.kind === "failure" && cut.at?.id, "w");
  // It went on talking while a command ran: that command is what was left in the middle.
  assert.deepEqual(stop([said("q", 0, "input", "做"), open, said("r", 3, "assistant", "等它跑完")]), ["open", null]);
  // Of these the engine never says how they ended, or no longer does: what came after is what it was at.
  for (const [name, nativeKind] of [["Web search", "webSearch"], ["Edit", "toolCall"], ["Bash", "toolCall"]] as const)
    assert.deepEqual(stop([said("q", 0, "input", "做"), ran("s", 2, name, { nativeKind, state: "unknown", exitCode: null }), said("r", 3, "assistant", "查到了，")]), ["r", null], name);
  // The command at work when it was stopped did not fail; one killed while the Turn went on did, and so did one in a Turn that got done.
  const killed = (id: string, second: number) => ran(id, second, "Command", { nativeKind: "commandExecution", state: "failed", exitCode: -1 });
  const misses = (entries: WorkspaceEntry[], turns = [off]) => rowBuilder()([segment(entries, turns)], closed, [], false).flatMap(row => row.kind === "group" ? [groupSummary(row.steps, row.running, row.cut).failures] : []);
  assert.deepEqual(misses([killed("a", 1), killed("b", 2)]), [1]);
  assert.deepEqual(misses([killed("a", 1), said("r", 2, "assistant", "再来"), ran("b", 3)]), [1, 0]);
  assert.deepEqual(misses([killed("a", 1), said("r", 2, "assistant", "换个写法，")]), [1], "it had gone on to something else");
  assert.deepEqual(misses([killed("a", 1)], [turn("t1", { state: "completed" })]), [1]);
  // One that was killed long before is over.
  assert.deepEqual(stop([said("q", 0, "input", "做"), ran("k", 2, "Command", { nativeKind: "commandExecution", state: "failed", exitCode: 137 }), said("r", 3, "assistant", "换个写法")]), ["r", null]);
  // A plan of words only lists nothing, and one of another turn is not this one's.
  assert.deepEqual(stop([plan("old", 0, "1. [pending] 旧的", "t0"), said("q", 0, "input", "做"), listed, plan("w", 2, "一段话")]), [null, "p"]);
});

test("a turn that failed says so after its last entry", () => {
  const failure = { category: "connection_lost", summary: "lost", message: "stream disconnected" } as unknown as WorkspaceTurn["failure"];
  const rows = rowBuilder()([segment([said("q", 0, "input", "做"), ran("a", 1), ran("b", 2, "Command", { exitCode: 1 })], [turn("t1", { state: "failed", failure })])], closed, [], true);
  assert.deepEqual(ids(rows), ["q", "steps:a", "failure:t1"]);
});

test("a change of the main session is marked, and an answer to a choice sits where it was given", () => {
  const old = segment([said("q", 0, "input", "一"), said("r", 2, "assistant", "问题")]);
  const next = segment([said("s", 20, "input", "二", "t2")], [turn("t2", { state: "running" })], { sessionKey: "owned:s2", handover: { at: at(10), by: "使用者", reason: "换人" } } as Partial<ChatSegment>);
  const receipt = { id: "d1", at: at(5), question: "要吗", answer: "要" };
  assert.deepEqual(ids(rowBuilder()([old, next], closed, [receipt], true)), ["q", "r", "receipt:d1", "handover:owned:s2:2026-01-01T00:00:10.000Z", "s", "working"]);
});

test("the service's own bookkeeping is not shown, and a stopped turn is one card", () => {
  const notice = (id: string, second: number, label: string, nativeKind: string | null = null) => ({ ...common(id, second), kind: "notice", label, nativeKind, body: "说明", state: "completed" }) as unknown as WorkspaceEntry;
  const rows = rowBuilder()([segment([notice("n1", 0, "未关联的原生输入", "userMessage"), said("r", 1, "assistant", "好"), notice("n2", 2, "Wait"), notice("n3", 3, "Unsupported native item"), notice("n4", 4, "Turn interrupted", "turnCompleted")],
    [turn("t1", { state: "interrupted" })])], closed, [], false);
  assert.deepEqual(ids(rows), ["r", "failure:t1"]);
});

test("why a turn stopped is said in words, and going on is offered only when it can help", () => {
  const why = (category: string, message = "") => stoppedWords({ state: "failed", failure: { category, message, summary: "x", httpStatus: null, providerCode: null } });
  assert.equal(why("connection_lost").title, "连不上模型");
  assert.equal(why("connection_lost", "request timed out").title, "等模型超时了");
  assert.deepEqual([why("quota_exhausted").title, why("quota_exhausted").retry], ["模型额度用完了", false]);
  assert.equal(why("a_new_category").title, "运行它的程序出错了");
  // Broken off and nothing says who or why: an engine that died is written down so too, so it is not said that somebody stopped it.
  assert.equal(stoppedWords({ state: "interrupted", failure: null }).title, "这一轮没做完就中断了");
  // What holds the Session says somebody asked for the stop, here or elsewhere: then it was stopped.
  assert.equal(stoppedWords({ state: "interrupted", failure: null }, false, true).title, "这一轮被停掉了");
  // Where only what closed the Session is read, and that somebody asked for it to stop, it is said that it was stopped. How it ended is not known of every one: then nothing is said.
  const closed = (halted: boolean | undefined, causeState = "failed", failureCategory: string | null = null) => stopCause({ gate: { causeState, failureCategory } as never, halted });
  assert.deepEqual([closed(true), closed(true, "interrupted"), closed(undefined, "failed", "connection_lost"), closed(true, "failed", "connection_lost"), closed(false, "interrupted"), closed(undefined, "interrupted"), stopCause({ gate: null }), stopCause(null)], ["这一轮被停掉了", "这一轮被停掉了", "连不上模型", "连不上模型", null, null, null, null], "one that broke off without anybody stopping it is not said to have been stopped");
  assert.deepEqual([closed(true, "unknown"), closed(true, "completed"), closed(true, "failed", "never_started")], [null, null, null], "asked for is not done: it may go on, have come to its end all the same, or never have begun");
  assert.equal(messageFailure("quota_exhausted：Model provider quota or balance exhausted"), "模型额度用完了");
  assert.equal(messageFailure("something in english"), "");
  assert.equal(waitReason("SESSION_BUSY", "SESSION_BUSY: a turn is active"), "对方正忙");
  assert.equal(waitReason(null, "NEW_CODE: 要先登录"), "要先登录");
  assert.equal(waitReason(null, "NEW_CODE: not ready"), "");
});

test("a task the chat turns to gets one card, under the words that handed it over, with the changes its turns report", () => {
  const origin = { kind: "message", id: "m", taskId: "task", taskRevisionId: "rev" };
  const rows = rowBuilder()([segment([said("i", 0, "input", "去做", { origin } as never), ran("a", 1), said("r", 2, "assistant", "好了"), said("i2", 3, "input", "再看", { turnId: "t2", origin } as never)],
    [turn("t1", { origin, changes: { files: 3, added: 24, removed: 9 } } as never), turn("t2", { origin } as never)])], closed, [], false);
  assert.deepEqual(ids(rows), ["i", "task:task", "steps:a", "r", "i2"]);
  assert.deepEqual(rows[1], { kind: "task", id: "task:task", taskId: "task", files: 3, added: 24, removed: 9 });
});

test("older steps of the same turn read in above keep the fold's name, so the place and what was opened stay", () => {
  const build = rowBuilder(), open = { ...closed, open: new Set(["steps:b"]) };
  assert.deepEqual(ids(build([segment([ran("b", 2), ran("c", 3)])], open, [], false, true)), ["steps:b", "step:b", "step:c"]);
  assert.deepEqual(ids(build([segment([ran("a", 1), ran("b", 2), ran("c", 3)])], open, [], false, true)), ["steps:b", "step:a", "step:b", "step:c"]);
});

test("a receipt from before what has been read is not put on top until that is read", () => {
  const receipts = [{ id: "r", at: at(1), question: "放哪里", answer: "上面" }], entries = [said("q", 5, "input", "接着做")];
  assert.deepEqual(ids(rowBuilder()([segment(entries)], closed, receipts, false, true)), ["q"]);
  assert.deepEqual(ids(rowBuilder()([segment(entries)], closed, receipts, false, false)), ["receipt:r", "q"]);
});

test("a number chooses only while the person is in no box and no word is being chosen", () => {
  const press = (more: Record<string, unknown> = {}) => digitKey({ key: "2", repeat: false, metaKey: false, ctrlKey: false, altKey: false, target: { tagName: "BODY" }, ...more });
  assert.equal(press(), 2);
  assert.equal(press({ target: { tagName: "TEXTAREA", value: "" } }), null);
  assert.equal(press({ target: { tagName: "INPUT", value: "" } }), null);
  assert.equal(press({ target: { tagName: "DIV", isContentEditable: true } }), null);
  assert.equal(press({ isComposing: true }), null);
  assert.equal(press({ keyCode: 229 }), null);
});

test("words kept by one's own stop only say they are waiting: the line above the box says why", () => {
  assert.equal(waitReason("RECOVERY_BLOCKED", "会话停住了，要放行。", false, true), "");
  assert.equal(waitReason("RECOVERY_BLOCKED", "会话停住了，要放行。", false), "它停着");
  assert.equal(waitReason("SESSION_BUSY", null, false, true), "对方正忙");
});

// ---- The line between two days, and when something was said ------------------------------------------------------------------------------

const zone = "Asia/Shanghai";
/** Minutes around the project's midnight: 16:00 UTC is 00:00 in the project. */
const night = (minute: number) => new Date(Date.UTC(2026, 11, 24, 16, minute)).toISOString();
const when = (id: string, minute: number | null, role: "input" | "assistant" = "input", turnId = "t1") =>
  ({ ...said(id, 0, role, id, turnId), occurredAt: minute === null ? null : night(minute) }) as WorkspaceEntry;
const days = (rows: ReturnType<ReturnType<typeof rowBuilder>>) => ids(rows).filter(id => id.startsWith("day:"));

test("a line stands where a day turns in the project's zone, and none within one day", () => {
  const entries = [when("a", -10), when("b", -5), when("c", 5), when("d", 20)];
  assert.deepEqual(ids(rowBuilder()([segment(entries)], closed, [], false, true, zone)), ["a", "b", "day:2026-12-25", "c", "d"]);
  // Where the zone is another, the day does not turn there.
  assert.deepEqual(ids(rowBuilder()([segment(entries)], closed, [], false, true, "Europe/London")), ["a", "b", "c", "d"]);
  assert.deepEqual(ids(rowBuilder()([segment(entries)], closed, [], false, true)), ["a", "b", "c", "d"], "no zone heard of: no line");
});

test("the first row has a line above it only when everything above has been read", () => {
  const entries = [when("a", -10), when("b", 10)];
  assert.deepEqual(ids(rowBuilder()([segment(entries)], closed, [], false, false, zone)), ["day:2026-12-24", "a", "day:2026-12-25", "b"]);
  assert.deepEqual(ids(rowBuilder()([segment(entries)], closed, [], false, true, zone)), ["a", "day:2026-12-25", "b"]);
});

test("an entry without a time stays with the one before it", () => {
  assert.deepEqual(ids(rowBuilder()([segment([when("a", -10), when("n", null, "assistant"), when("c", 5)])], closed, [], false, true, zone)), ["a", "n", "day:2026-12-25", "c"]);
});

test("reading older ones in keeps the names of the lines and of the rows under them", () => {
  const build = rowBuilder(), older = [when("a", -30), when("b", -20)], read = [when("c", 5), when("d", 24 * 60 + 5)];
  const first = build([segment(read)], closed, [], false, true, zone);
  assert.deepEqual(ids(first), ["c", "day:2026-12-26", "d"]);
  const after = build([segment([...older, ...read])], closed, [], false, true, zone);
  assert.deepEqual(ids(after), ["a", "b", "day:2026-12-25", "c", "day:2026-12-26", "d"]);
  for (const id of ["c", "day:2026-12-26", "d"]) assert.equal(after.find(row => row.id === id), first.find(row => row.id === id), `${id} is the same object`);
  // The date and no more: nothing in the row says 今天 or 昨天, which midnight would make wrong.
  assert.deepEqual(after.find(row => row.id === "day:2026-12-26"), { kind: "day", id: "day:2026-12-26", date: "2026-12-26" });
});

test("a long conversation has its days worked out once each, not once for every row", t => {
  // Working out a date in a zone is slow: once a row, twenty thousand of them cost a second at every word that arrives.
  const worked = t.mock.method(Date.prototype, "toLocaleDateString");
  const rows = rowBuilder()([segment(Array.from({ length: 600 }, (_, n) => when(`e${n}`, n * 10)))], closed, [], false, false, zone);
  assert.equal(days(rows).length, 5);
  assert.ok(worked.mock.callCount() < 40, `${worked.mock.callCount()} dates for ${rows.length} rows over ${days(rows).length} days`);
});

test("a change of session next to a new day is one line, which writes the date", () => {
  const at = (handoverMinute: number) => [segment([when("a", -10)]), segment([when("s", 5, "input", "t2")], [turn("t2")], { sessionKey: "owned:s2", handover: { at: night(handoverMinute), by: "使用者", reason: "换人" } } as Partial<ChatSegment>)];
  for (const minute of [1, -1]) {
    const rows = rowBuilder()(at(minute), closed, [], false, true, zone);
    assert.deepEqual(days(rows), [], `the change at ${minute}`);
    const handover = rows.find(row => row.kind === "handover")!;
    assert.equal(handover.kind === "handover" && handover.day, "2026-12-25");
  }
  // Within one day the change stands as it did.
  const same = rowBuilder()([segment([when("a", 1)]), segment([when("s", 5, "input", "t2")], [turn("t2")], { sessionKey: "owned:s2", handover: { at: night(2), by: "使用者", reason: "换人" } } as Partial<ChatSegment>)], closed, [], false, true, zone);
  const stands = same.find(row => row.kind === "handover")!;
  assert.equal(stands.kind === "handover" && stands.day, null);
});

test("an opened fold is not cut by a new day; the line comes before what follows it", () => {
  const steps = [{ ...ran("x", 1), occurredAt: night(-1) }, { ...ran("y", 2), occurredAt: night(1) }] as WorkspaceEntry[];
  const rows = rowBuilder()([segment([when("a", -10), ...steps, when("c", 5, "assistant")])], { ...closed, open: new Set(["steps:x"]) }, [], false, true, zone);
  assert.deepEqual(ids(rows), ["a", "steps:x", "step:x", "step:y", "day:2026-12-25", "c"]);
});

test("words say when they were said: their own time, else when their turn began, else nothing", () => {
  const rows = rowBuilder()([segment([when("a", -10), when("b", null, "assistant"), when("c", null, "assistant", "t2")], [turn("t1", { startedAt: night(-12) }), turn("t2", { startedAt: null })])], closed, [], false);
  assert.deepEqual(rows.map(row => row.kind === "input" || row.kind === "answer" ? row.at : "?"), [night(-10), night(-12), null]);
});

test("how long a running command has run, by the whole second", () => {
  const since = night(0), from = Date.parse(since);
  assert.deepEqual(elapsed(since, from + 12_400), "12 秒");
  assert.deepEqual(elapsed(since, from + 59_999), "59 秒");
  assert.deepEqual(elapsed(since, from + 60_000), "1 分钟");
  assert.deepEqual(elapsed(since, from + 100_900), "1 分 40 秒");
  // A clock behind the service's shows nothing odd.
  assert.deepEqual(elapsed(since, from - 5_000), "不到 1 秒");
});

test("the card of a held Session with no stopped turn stands after what was done and before the words that wait", () => {
  const waiting = { ...said("w", 7, "input", "再看一下"), state: "pending", turnId: null } as unknown as WorkspaceEntry;
  const entries = [said("q", 0, "input", "看一下"), said("r", 5, "assistant", "好了")];
  const build = rowBuilder();
  assert.deepEqual(ids(withHeld(build([segment([...entries, waiting])], closed, [], false))), ["q", "r", "held", "w"]);
  assert.deepEqual(ids(withHeld(build([segment(entries)], closed, [], false))), ["q", "r", "held"]);
  assert.deepEqual(ids(withHeld([])), ["held"]);
});

test("a reason that asks for a press says only that it stands where there is nothing to press", () => {
  assert.ok(askingSentences.length >= 6);
  for (const sentence of askingSentences) {
    assert.match(waitReason("RECOVERY_BLOCKED", sentence), /点“接着做”/, sentence);
    assert.equal(waitReason("RECOVERY_BLOCKED", sentence, false), "它停着", sentence);
  }
  // A queue's reason is the stop's sentence with more said after it, and may carry its code.
  assert.equal(waitReason("SESSION_BLOCKED", "SESSION_BLOCKED: 会话停住了，要放行。话已经排队。", false), "它停着");
  assert.equal(asksToGoOn("会话停住了：上一轮结果不明，要先核对。"), false);
});

test("commands run after a question was answered stand under its card, those before it above", () => {
  const entries = [said("q", 0, "input", "问我"), ran("before", 1), ran("after", 10)];
  const rows = rowBuilder()([segment(entries)], closed, [{ id: "asked", at: at(5), question: "要哪一句？", answer: "下单送积分" }], false);
  assert.deepEqual(ids(rows), ["q", "steps:before", "receipt:asked", "steps:after"]);
});

test("a message the service tries again is drawn once, and of its tries only the last has a card, under it; words put into a Turn are their own", () => {
  const message = (turnId: string, second: number) => ({ ...said("message:m1", second, "input", "看一下导出", turnId), origin: { kind: "message", id: "m1" } }) as unknown as WorkspaceEntry;
  // Put into the second try: the service says it came with the message that began the Turn, under an identity of its own.
  const put = { ...said("native:put", 12, "input", "快一点", "t2"), origin: { kind: "message", id: "m1" } } as unknown as WorkspaceEntry;
  const failure = { category: "rate_limited", message: "", summary: "x", httpStatus: null, providerCode: null }, origin = { kind: "message", id: "m1" } as unknown as WorkspaceTurn["origin"];
  const rows = rowBuilder()([segment([message("t1", 1), message("t2", 10), put],
    [turn("t1", { state: "failed", failure, origin }), turn("t2", { state: "failed", failure, origin })])], closed, [], false);
  assert.deepEqual(ids(rows), ["message:m1", "native:put", "failure:t2"]);
  // Where the record does not say what brought the Turns, each stands for itself.
  assert.deepEqual(ids(rowBuilder()([segment([message("t1", 1), message("t2", 10)], [turn("t1", { state: "failed", failure }), turn("t2", { state: "failed", failure })])], closed, [], false)),
    ["message:m1", "failure:t1", "failure:t2"]);
  // What the card of the last stop offers to take up is what the Turn began with, not what was put into it.
  assert.equal(stoppedWork(rows, lastStop(rows), false)?.words, "看一下导出");
});

test("the one row of a message tried again stands where the first try had it, and says what the latest says", () => {
  const message = (turnId: string, second: number, state: string) => ({ ...said("message:m1", second, "input", "看一下导出", turnId), state, origin: { kind: "message", id: "m1" } }) as unknown as WorkspaceEntry;
  const failure = { category: "rate_limited", message: "", summary: "x", httpStatus: null, providerCode: null };
  // The first try was read while it waited, and not again since.
  const rows = rowBuilder()([segment([message("t1", 1, "pending"), message("t2", 10, "completed")],
    [turn("t1", { state: "failed", failure }), turn("t2")])], closed, [], false);
  assert.deepEqual(ids(rows), ["message:m1", "failure:t1"]);
  const [row] = rows;
  assert.equal(row?.kind === "input" && row.entry.state, "completed");
  assert.equal(row?.kind === "input" && row.stopped, false);
  assert.equal(waitingWords(rows, []), 0);
});

test("words the model had no room for: one card under them, which try it was and when the next is; and how many there were once no more come", () => {
  const failure = { category: "rate_limited", message: "", summary: "x", httpStatus: null, providerCode: null }, origin = { kind: "message", id: "m1" } as unknown as WorkspaceTurn["origin"];
  const words = (more: object) => ({ ...said("message:m1", 1, "input", "看一下导出"), origin, ...more }) as unknown as WorkspaceEntry;
  const tried = (count: number) => Array.from({ length: count }, (_, n) => turn(`t${n + 1}`, { state: "failed", failure, origin, startedAt: at(n * 10 + 1) }));
  const steps = (count: number) => Array.from({ length: count }, (_, n) => ran(`s${n + 1}`, n * 10 + 2, "Command", {}, `t${n + 1}`));
  const card = (entries: WorkspaceEntry[], turns: WorkspaceTurn[], more = false) => {
    const rows = rowBuilder()([segment(entries, turns)], closed, [], false, more), row = rows.find(item => item.kind === "failure");
    return { rows: ids(rows).filter(id => !id.startsWith("steps:")), card: row?.kind === "failure" ? [row.turn.id, row.tries, row.again, row.retryAt] : null, stands: lastStop(rows) !== null };
  };
  const waits = { state: "pending", blockedCode: "RATE_LIMITED", blockedReason: "RATE_LIMITED: 模型服务暂时没有容量。", retryAt: at(90) };
  assert.deepEqual(card([words(waits), ...steps(3)], tried(3)), { rows: ["message:m1", "failure:t3"], card: ["t3", 3, "m1", at(90)], stands: true });
  // Whatever order the record gives its Turns in.
  assert.deepEqual(card([words(waits), ...steps(3)], tried(3).reverse()).card, ["t3", 3, "m1", at(90)]);
  // Back in the queue they stand at the end, where the record gives them no Turn: the card goes under them all the same, and above words said after.
  const later = { ...said("message:m2", 50, "input", "还有一件"), turnId: null, state: "pending" } as unknown as WorkspaceEntry;
  assert.deepEqual(card([...steps(2), words({ ...waits, turnId: null }), later], tried(2)).rows, ["message:m1", "failure:t2", "message:m2"]);
  // What was answered between two of them still stands where it was answered.
  const receipts = [{ id: "r", at: at(5), question: "放哪里", answer: "上面" }];
  assert.deepEqual(ids(rowBuilder()([segment([...steps(1), words({ ...waits, turnId: null }), later], [turn("t1", { ...tried(1)[0], completedAt: at(9) })])], closed, receipts, false)), ["steps:s1", "message:m1", "receipt:r", "failure:t1", "message:m2"]);
  // Tried for the last time, nothing sends them again.
  assert.deepEqual(card([words({ state: "failed" }), ...steps(13)], tried(13)).card, ["t13", 13, null, null]);
  // By now they wait for something else, or for nothing: they still go by themselves, and when is not told.
  for (const blockedCode of ["DRAINING", "SESSION_BUSY", undefined]) assert.deepEqual(card([words({ state: "pending", blockedCode, retryAt: at(90) }), ...steps(2)], tried(2)).card, ["t2", 2, "m1", null], blockedCode);
  // A later try had no step and broke: the card stays with the one that can be drawn, and counts it.
  assert.deepEqual(card([words(waits), ...steps(2)], tried(3)).card, ["t2", 3, "m1", at(90)]);
  // A later try got done, with nothing to show: it stands still no more, and that one is not among those that came to nothing.
  const got = card([words({ state: "completed" }), ...steps(1)], [...tried(1), turn("t2", { origin, startedAt: at(11) })]);
  assert.deepEqual([got.card, got.stands], [["t1", 1, null, null], false]);
  assert.equal(card([words({ state: "failed" }), ...steps(1)], [turn("t0", { origin, startedAt: at(0) }), ...tried(1)]).stands, true, "one before it does not");
  assert.equal(card([words({ state: "running" }), ...steps(1)], [...tried(1), turn("t2", { origin, state: "running", startedAt: at(11) })]).stands, true, "nor does one still at it");
  // Another stop came between them and the end: that one is the latest, and stays last.
  const stop = turn("t9", { state: "interrupted", startedAt: at(20), completedAt: at(22) });
  assert.deepEqual(card([...steps(2), ran("s9", 21, "Command", {}, "t9"), words({ ...waits, turnId: null })], [...tried(2), stop]).rows, ["failure:t2", "failure:t9", "message:m1"]);
  // Some of it may be further up and not read: it is not counted.
  assert.equal(card([words(waits), ...steps(3)], tried(3), true).card?.[1], null);
  assert.equal(card([{ ...said("old", 0, "assistant", "早先的", "t0") }, words(waits), ...steps(3)], [turn("t0"), ...tried(3)], true).card?.[1], 3);
  // Another time by themselves: a card for each of two that broke on words of their own.
  const other = { kind: "message", id: "m9" } as unknown as WorkspaceTurn["origin"];
  assert.equal(rowBuilder()([segment([words({ state: "failed" }), ...steps(2)], [tried(1)[0]!, { ...tried(2)[1]!, origin: other }])], closed, [], false).filter(row => row.kind === "failure").length, 2);
});

test("while it is being stopped: words from before the press wait for others of the person's, and with those all go", () => {
  const me = "me", pending = (id: string, by = me) => ({ ...said(`message:${id}`, 5, "input", "话"), turnId: null, state: "pending", author: { kind: "actor", id: by, label: by } }) as unknown as WorkspaceEntry;
  const rowsOf = (entries: WorkspaceEntry[]) => rowBuilder()([segment(entries)], closed, [], true);
  const sent = (messageId: string, state: string, other = false) => ({ messageId, state, other, createdAt: at(6) });
  const waited = new Set(ownWaiting(rowsOf([pending("a"), pending("x", "someone")]), [sent("b", "waiting"), sent("y", "waiting", true)], me).map(item => item.id));
  assert.deepEqual([...waited], ["a", "b"]);
  const says = (entries: WorkspaceEntry[], outgoing: Array<ReturnType<typeof sent>>, run = false) => whileStopping({ waited, run }, ownWaiting(rowsOf(entries), outgoing, me));
  assert.equal(says([pending("a")], [sent("b", "waiting")]), "先排着，你再说一句就送");
  // The one that was on its way is in the record now: it is not a new one.
  assert.equal(says([pending("a"), pending("b")], []), "先排着，你再说一句就送");
  assert.equal(says([pending("a"), pending("z", "someone")], [sent("w", "waiting", true)]), "先排着，你再说一句就送", "what others say does not let it go on");
  assert.equal(says([pending("a")], [sent("c", "refused")]), "先排着，你再说一句就送", "one that was not taken neither");
  for (const state of ["sending", "waiting"]) assert.equal(says([pending("a")], [sent("c", state)]), "停好就送", state);
  assert.equal(says([pending("a"), pending("c")], []), "停好就送");
  // A Task's run: no words let that go on, said before or after.
  for (const entries of [[pending("a")], [pending("a"), pending("c")]]) assert.equal(says(entries, [], true), "先排着，等它接着做了才送");
});

test("once it stands, what waits says what sets it going, by what the service says of the stop; and no more once that was said", () => {
  type Held = Partial<NonNullable<Parameters<typeof whileStopped>[0]>>;
  const heard = (readAt: string | null, hold: Held, boxed: boolean, ...waiting: Array<string | null>) => whileStopped({ state: "ready", runStopped: false, ...hold }, readAt, waiting.map((time, index) => ({ id: `${index}`, at: time })), boxed);
  const says = (hold: Held, ...waiting: Array<string | null>) => heard(at(10), hold, true, ...waiting);
  assert.equal(whileStopped(null, at(10), [], true), null);
  assert.equal(says({ state: "words" }, at(5), at(9)), "先排着，你再说一句就送");
  // Said since the service was asked: that may have let it go on. Asked again, and words still do: what was said was none of those that count.
  assert.equal(says({ state: "words" }, at(5), at(11)), null);
  assert.equal(heard(at(12), { state: "words" }, true, at(5), at(11)), "先排着，你再说一句就送");
  // When it was said, or when that was read, is not always known.
  assert.equal(says({ state: "words" }, null), "先排着，你再说一句就送");
  assert.equal(heard(null, { state: "words" }, true, at(11)), "先排着，你再说一句就送");
  // Where nothing can be said, only the button lets it go on.
  assert.equal(heard(at(10), { state: "words" }, false, at(5)), "先排着，等它接着做了才送");
  // A Task's run waits for the button, whatever is said and whoever may press it.
  for (const state of ["ready", "unpermitted", "unreleasable", "outdated"] as const) assert.equal(says({ state, runStopped: true }, at(5), at(11)), "先排着，等它接着做了才送", state);
  // Going on again, or held by something else as well, which says why itself.
  for (const state of ["released", "resuming", "provider", "stuck", "unread"] as const) assert.equal(says({ state, runStopped: true }, at(5)), null, state);
  // Nobody stopped it: it broke, and the line says why it waits.
  for (const state of ["ready", "unpermitted", "unreleasable"] as const) assert.equal(says({ state }, at(5)), null, state);
  // Words that cannot go for a reason of their own do not go with the others: that reason is said, not what sends the others.
  for (const code of ["RECOVERY_BLOCKED", "SESSION_BUSY", "SESSION_INPUT_BUSY", "STEER_UNSUPPORTED", "STEER_NOT_GRANTED", "EARLIER_MESSAGE_HELD"]) assert.equal(waitsForStop(code, "为什么"), true, code);
  for (const code of ["MEDIA_NOT_STORED", "IMAGE_INPUT_UNSUPPORTED", "SENDER_UNAVAILABLE", "PROVIDER_HELD", "TURN_UNSETTLED", "NEW_CODE", null, undefined]) assert.equal(waitsForStop(code, "为什么"), false, `${code}`);
  assert.equal(waitsForStop("NEW_CODE", ""), true, "nothing better is known");
});

test("the step it stopped at may be half done: left open, or a command ended from outside; not one that ended, nor one it had gone on from. What a button said is no name for the work", () => {
  const broke = turn("t1", { state: "failed", failure: { category: "connection_lost", message: "", summary: "x", httpStatus: null, providerCode: null } });
  const work = (entries: WorkspaceEntry[]) => { const rows = rowBuilder()([segment(entries, [broke])], closed, [], false); return stoppedWork(rows, lastStop(rows), false); };
  const command = (more: object) => ran("s", 1, "Command", { nativeKind: "commandExecution", ...more });
  for (const [half, more] of [[true, { state: "unknown", exitCode: null }], [true, { state: "failed", exitCode: -1 }], [true, { state: "failed", exitCode: null }], [true, { state: "failed", exitCode: 143 }],
    [false, { state: "failed", exitCode: 1 }], [false, {}]] as const) assert.equal(work([command(more)])?.halfDone, half, JSON.stringify(more));
  assert.equal(work([command({ state: "failed", exitCode: -1 }), said("a", 2, "assistant", "没跑成，换个办法")])?.halfDone, false);
  assert.equal(work([said("q", 0, "input", "看一下导出"), command({})])?.words, "看一下导出");
  for (const words of ["接着刚才停下的地方做完。", "换一种办法做，先用一句话说打算怎么做。"]) assert.equal(work([said("q", 0, "input", words), command({})])?.words, null);
});

test("stopped at a picture: the card is at that, not at the words before it; and the command before it was not cut off", () => {
  const drawing = { ...common("i", 3), kind: "notice", label: "Image generation", body: "", state: "running" } as unknown as WorkspaceEntry;
  const cut = ran("s", 1, "Command", { nativeKind: "commandExecution", state: "failed", exitCode: -1 });
  const rows = rowBuilder()([segment([cut, said("a", 2, "assistant", "我来画一张"), drawing], [turn("t1", { state: "interrupted" })])], closed, [], false);
  const card = rows.findLast(row => row.kind === "failure"); assert.ok(card?.kind === "failure");
  assert.equal(card.at?.id, "i");
  assert.deepEqual(rows.flatMap(row => row.kind === "group" ? [row.cut] : []), [null]);
  // Left open, it is what was cut off, also where the agent went on talking, or an earlier command never ended; one that is there was not.
  const at = (...entries: WorkspaceEntry[]) => { const found = rowBuilder()([segment(entries, [turn("t1", { state: "interrupted" })])], closed, [], false).findLast(row => row.kind === "failure"); return found?.kind === "failure" ? found.at?.id : undefined; };
  const open = ran("s", 1, "Command", { nativeKind: "commandExecution", state: "unknown", exitCode: null }), after = said("b", 4, "assistant", "还在画");
  assert.deepEqual([at(drawing, after), at(open, drawing), at(open, drawing, after), at({ ...drawing, state: "completed" } as WorkspaceEntry, after)], ["i", "i", "i", "b"]);
  assert.equal(at(drawing, ran("s2", 4, "Command", { nativeKind: "commandExecution", state: "unknown", exitCode: null })), "s2", "the later of two left open");
  // What was cut off last may be half done, and that is said on 今天 too: a picture begun before it does not take its place.
  for (const more of [{ state: "failed", exitCode: -1 }, { state: "failed", exitCode: null }, { state: "unknown", exitCode: null }]) {
    const entries = [drawing, ran("s3", 4, "Command", { nativeKind: "commandExecution", ...more })], stopped = rowBuilder()([segment(entries, [turn("t1", { state: "interrupted" })])], closed, [], false);
    assert.deepEqual([at(...entries), stoppedWork(stopped, lastStop(stopped), false)?.halfDone], ["s3", true], JSON.stringify(more));
  }
  assert.equal(at(drawing, ran("e", 4, "File change", { nativeKind: "fileChange", state: "unknown", exitCode: null })), "e");
  assert.equal(at(drawing, ran("w", 4, "Web search", { nativeKind: "webSearch", state: "unknown", exitCode: null })), "i", "a search of the web never says how it ended");
  assert.equal(at(drawing, ran("d", 4, "Command", { nativeKind: "commandExecution" })), "i", "one that ended was not cut off");
});

test("why it stands, where the service's record does not say: what its last Turn broke on, as the head of the chat has it", () => {
  const failure = { category: "authentication_failed", message: "", summary: "x", httpStatus: 401, providerCode: null };
  // A notice that waits, of no Turn yet, does not hide the Turn that broke.
  const waiting = { ...said("notice", 9, "input", "新任务"), turnId: null, state: "pending" } as unknown as WorkspaceEntry;
  assert.equal(brokeOn([segment([said("q", 0, "input", "做"), waiting], [turn("t1", { state: "failed", failure })])]), "模型账号的登录失效了");
  // It did not break, or nothing is read: nothing is guessed, from an earlier one neither.
  assert.equal(brokeOn([segment([said("q", 0, "input", "做"), said("next", 3, "input", "再做", "t2")], [turn("t1", { state: "failed", failure }), turn("t2")])]), null);
  assert.equal(brokeOn([]), null);
});

test("a list of steps handed over ahead of the words that began its Turn stands after them", () => {
  const plan = { id: "plan:t2", turnId: "t2", occurredAt: null, kind: "plan", label: "Plan", body: "1. [inProgress] 改页脚", state: "running" } as unknown as WorkspaceEntry;
  const entries = [plan, said("q", 0, "input", "看一下"), said("r", 1, "assistant", "好了"), said("q2", 5, "input", "改页脚", "t2"), ran("a", 6, "Command", {}, "t2")];
  assert.deepEqual(ids(rowBuilder()([segment(entries, [turn("t1"), turn("t2", { state: "running" })])], closed, [], false)), ["q", "r", "q2", "plan:t2", "steps:a"]);
  // The words that began it are not among those read: words put in later do not take the list with them.
  const cut = [ran("b", 1), plan, ran("a", 6, "Command", {}, "t2"), said("in", 7, "input", "顺便改页头", "t2")];
  assert.deepEqual(ids(rowBuilder()([segment([cut[1]!, cut[2]!, cut[3]!], [turn("t2", { state: "running" })])], closed, [], false)), ["plan:t2", "steps:a", "in"]);
});

test("a step is timed only when it was seen to begin and to end: nothing is made up", () => {
  const list = (...steps: string[]) => steps.map((step): PlanStep => ({ words: step.slice(1), state: step[0] === "+" ? "completed" : step[0] === ">" ? "inProgress" : "pending" }));
  const empty = { words: [], state: [], from: [], ms: [] };
  const first = timeSteps(empty, list(">读", " 改", " 查"), 1000);
  assert.deepEqual([first.from, timeSteps(first, list("+读", ">改", " 查"), 5000).ms], [[1000, null, null], [4000, null, null]]);
  // Two done since the last look: writes went by unseen.
  const jumped = timeSteps(first, list("+读", "+改", ">查"), 9000);
  assert.deepEqual([jumped.ms, jumped.from], [[null, null, null], [1000, null, null]]);
  // A step put before the one under way takes nothing from it.
  assert.deepEqual(timeSteps(first, list(" 先备份", ">读", " 改", " 查"), 3000).from, [null, 1000, null, null]);
  // The one under way said in other words did not begin now.
  assert.deepEqual(timeSteps(first, list(">细读", " 改", " 查"), 3000).from, [null, null, null]);
});

test("words the service wrote and took back are not drawn", () => {
  const taken = { ...said("s", 3, "input", "接着做"), said: "helpers_done", outcome: "cancelled" } as unknown as WorkspaceEntry;
  const sent = { ...taken, id: "s2", outcome: "replied" } as unknown as WorkspaceEntry;
  assert.deepEqual(ids(rowBuilder()([segment([said("q", 0, "input", "看一下"), taken, sent])], closed, [], false)), ["q", "s2"]);
});

test("what passes between it and its helpers is one line for those one after another", () => {
  const helper = (id: string, second: number) => ({ ...common(id, second), kind: "notice", label: "Subagent activity", nativeKind: "subAgentActivity", body: "", state: "unknown" }) as unknown as WorkspaceEntry;
  const rows = rowBuilder()([segment([helper("h1", 1), helper("h2", 2), said("a", 3, "assistant", "派出去了"), helper("h3", 4), helper("h4", 5)])], closed, [], false);
  assert.deepEqual(rows.filter(row => row.kind === "record").map(row => row.id), ["h1", "h3"]);
});

test("a search that found nothing did not fail, and another 1 did", () => {
  const command = (id: string, preview: string, exitCode: number) => ran(id, 1, "Command", { nativeKind: "commandExecution", state: "failed", exitCode, preview }) as Step;
  const looked = command("g", "rg -n 'retry' src", 1);
  assert.deepEqual([failed(looked), groupSummary([looked], false).failures], [false, 0]);
  for (const other of [command("h", "rg -n 'retry' src", 2), command("i", "rg -n 'retry' src && npm test", 1), command("j", "npm test", 1)]) assert.equal(failed(other), true, other.id);
});
