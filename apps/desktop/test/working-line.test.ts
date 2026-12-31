// The one line at the bottom of a conversation that says what is being done, while anything is.
import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceEntry, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { ChatSegment } from "../src/shared/bridge";
import { doingNow, doneIn, groupSummary, rowBuilder, stepKind, stepTarget, type Step } from "../src/renderer/pages/agent/rows";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const common = (id: string, second: number, turnId = "t1") => ({ id, turnId, occurredAt: at(second) });
const said = (id: string, second: number, role: "input" | "assistant", body: string, state = "completed", turnId = "t1") =>
  ({ ...common(id, second, turnId), kind: "message", role, state, body }) as unknown as WorkspaceEntry;
const tool = (id: string, second: number, more: Record<string, unknown> = {}, turnId = "t1") =>
  ({ ...common(id, second, turnId), kind: "tool", name: "Command", summary: "Command", preview: "npm test", state: "running", exitCode: null, durationMs: null, ...more }) as unknown as Step;
const thought = (id: string, second: number, more: Record<string, unknown> = {}, turnId = "t1") =>
  ({ ...common(id, second, turnId), kind: "reasoning", readable: false, body: "", state: "running", ...more }) as unknown as Step;
const turn = (id: string, state = "running") => ({ id, state, failure: null, completedAt: null }) as unknown as WorkspaceTurn;
const segment = (entries: WorkspaceEntry[], turns: WorkspaceTurn[] = [turn("t1")]) => ({ sessionKey: "owned:s1", handover: null, entries, turns }) as unknown as ChatSegment;
const closed = { open: new Set<string>(), details: new Map() };
const asked = said("q", 0, "input", "看一下");

const line = (entries: WorkspaceEntry[], turns?: WorkspaceTurn[], working = true) => {
  const rows = rowBuilder()([segment(entries, turns)], closed, [], working).filter(row => row.kind === "working");
  assert.ok(rows.length <= 1, "never two");
  const row = rows[0];
  return row?.kind === "working" ? `${row.doing}${row.target ? ` ${row.target}` : ""}` : null;
};

test("a long file being written: which one, and how far it is", () => {
  const written = (lines: number) => tool("p", 1, { name: "File change", nativeKind: "fileChange", summary: "Changed notes.md", preview: `1 个文件 · notes.md · +${lines} −0`, changeTotals: { files: 1, added: lines, removed: 0 } });
  assert.deepEqual([10, 45].map(lines => line([asked, written(lines)])), ["正在改 1 个文件 · notes.md · +10 −0", "正在改 1 个文件 · notes.md · +45 −0"]);
});

test("a thought nobody may read is running: the line is there all the same", () => {
  assert.equal(line([asked, thought("r", 1)]), "正在想");
});

test("a command, a thought and an answer in turn: exactly one line at every step", () => {
  const done = tool("c", 1, { state: "completed", exitCode: 0, durationMs: 1000 });
  const steps: Array<[WorkspaceEntry[], string]> = [
    [[asked], "正在想"],
    [[asked, thought("r", 1)], "正在想"],
    [[asked, tool("c", 1)], "正在运行 npm test"],
    // A thought nobody may read, later than the command, does not hide it.
    [[asked, tool("c", 1), thought("r", 2)], "正在运行 npm test"],
    [[asked, done], "正在想"],
    [[asked, done, thought("r", 2, { readable: true, body: "**先看日志**\n再说" })], "正在想"],
    [[asked, done, tool("f", 2, { name: "Read file", preview: "a.ts" })], "正在读 a.ts"],
    [[asked, done, said("a", 3, "assistant", "好", "running")], "正在回答"],
    [[asked, done, said("a", 3, "assistant", "好了")], "正在想"],
  ];
  for (const [entries, words] of steps) assert.equal(line(entries), words);
});

test("thinking is timed from the first of the thoughts one after another", () => {
  const since = (entries: WorkspaceEntry[]) => {
    const row = rowBuilder()([segment(entries)], closed, [], true).at(-1)!;
    return row.kind === "working" ? [row.doing, row.since] : undefined;
  };
  assert.deepEqual(since([asked, thought("r", 1), thought("r2", 2)]), ["正在想", at(1)]);
  assert.deepEqual(since([asked, thought("r", 1, { state: "completed", readable: true, body: "先看日志" }), thought("r2", 2, { readable: true, body: "再看" })]), ["正在想", at(1)]);
  assert.deepEqual(since([asked, tool("c", 1, { state: "completed" })]), ["正在想", null]);
});

test("a running command says since when, and nothing else does", () => {
  const since = (entries: WorkspaceEntry[]) => {
    const row = rowBuilder()([segment(entries)], closed, [], true).at(-1)!;
    return row.kind === "working" ? row.since : undefined;
  };
  assert.equal(since([asked, tool("c", 1)]), at(1));
  assert.equal(since([asked, tool("c", 1, { occurredAt: null })]), null);
  assert.equal(since([asked, said("a", 1, "assistant", "好", "running")]), null);
});

test("the line is one row under one name while its words change, and the same row while they do not", () => {
  const build = rowBuilder();
  const first = build([segment([asked, thought("r", 1)])], closed, [], true).at(-1)!;
  const second = build([segment([asked, thought("r", 1), thought("r2", 2)])], closed, [], true).at(-1)!;
  const third = build([segment([asked, tool("c", 3)])], closed, [], true).at(-1)!;
  assert.equal(second, first);
  assert.equal(third.id, first.id);
  assert.notEqual(third, first);
});

const mood = (entries: WorkspaceEntry[], turns: WorkspaceTurn[] = [turn("t1")], working = true, rests = false) => {
  const row = rowBuilder()([segment(entries, turns)], closed, [], working, false, null, rests).filter(each => each.kind === "working");
  assert.ok(row.length <= 1, "never two");
  return row[0]?.kind === "working" ? `${row[0].state} ${row[0].doing}` : null;
};

test("a turn that got done leaves the line, resting; one that broke, was stopped, or has words after it does not", () => {
  const over = [asked, said("a", 1, "assistant", "好了")], ended = (state: string, failure: unknown = null) => [{ ...turn("t1", state), failure } as WorkspaceTurn];
  assert.equal(mood(over, ended("completed"), false, true), "done 做完了");
  assert.equal(mood(over, ended("completed"), true, true), "done 做完了", "the Session is said to be idle a moment later: the line does not go and come back");
  assert.equal(mood(over, ended("completed"), false, false), null, "something waits");
  for (const [state, failure] of [["failed", null], ["interrupted", null], ["unknown", null], ["completed", { category: "x", summary: "x" }]] as const)
    assert.equal(mood(over, ended(state, failure), false, true), null, state);
  assert.equal(mood([...over, { ...said("w", 2, "input", "再看一下", "pending"), turnId: null } as WorkspaceEntry], ended("completed"), false, true), null, "words not begun on");
  assert.equal(mood([], [], false, true), null, "nothing was ever said");
  // One row under one name, from the work to the rest after it.
  const build = rowBuilder(), at = (turns: WorkspaceTurn[], working: boolean) => build([segment(over, turns)], closed, [], working, false, null, true).at(-1)!;
  assert.equal(at([turn("t1")], true).id, at(ended("completed"), false).id);
});

test("no line once the turn has ended or nothing is at work; what an ended turn left running is not told", () => {
  assert.equal(line([asked, tool("c", 1)], [turn("t1", "completed")]), null);
  assert.equal(line([asked, tool("c", 1)], undefined, false), null);
  // A Turn that is running and has said nothing yet, after one that has ended: still busy.
  assert.equal(line([said("p", 0, "input", "做"), said("a", 1, "assistant", "好了")], [turn("t1", "completed"), turn("t2")]), "正在想");
  const left = tool("c", 1, {}, "t0");
  assert.equal(line([said("p", 0, "input", "做", "completed", "t0"), left, said("q", 2, "input", "停一下", "completed", "t1")],
    [turn("t0", "interrupted"), turn("t1")]), "正在想");
});

// ---- apply_patch written as a command ----------------------------------------------------------------------------------------------------------

/** The service gives one line of at most 110 characters, its end cut off with "…". */
const patch = (preview: string, more: Record<string, unknown> = {}) => tool("p", 1, { nativeKind: "commandExecution", preview, ...more });
const whole = (body: string) => `apply_patch <<'EOF' *** Begin Patch ${body} *** End Patch EOF`;

test("apply_patch and nothing else says which file it changes, not that it runs a command", () => {
  const one = patch(whole("*** Update File: web/css/cat.css @@ -a +b"));
  assert.equal(stepKind(one), "edit");
  assert.equal(stepTarget(one), "cat.css");
  assert.equal(line([asked, one]), "正在改 cat.css");
  const three = patch(whole("*** Add File: cat.css +a *** Delete File: dog.css *** Update File: eel.css @@"));
  assert.equal(line([asked, three]), "正在改 cat.css 等 3 个");
  assert.equal(line([asked, patch("apply_patch '*** Begin Patch *** Add File: cat.css +a *** End Patch'")]), "正在改 cat.css");
  assert.equal(line([asked, patch(whole("*** Update File: 设计 - 草稿.md @@ -a +b"))]), "正在改 设计 - 草稿.md");
  // A header written inside an added line is not one.
  assert.equal(line([asked, patch(whole("*** Add File: a.md +*** Update File: x.css"))]), "正在改 a.md");
  assert.equal(line([asked, patch(whole("*** Delete File: dog.css"))]), "正在改 dog.css");
  assert.equal(line([asked, patch(whole("@@ nothing to read here"))]), "正在改文件");
});

test("anything that may be more than a patch is a command that runs", () => {
  const done = whole("*** Update File: cat.css @@ -a +b");
  for (const preview of [
    `${done} && npm test`,
    `cd web && ${done}`,
    "apply_patch <<'EOF' && npm test *** Begin Patch *** Update File: cat.css @@ -a +b *** End Patch EOF",
    "apply_patch < fix.patch && npm test",
    'apply_patch "$P" && npm test',
    `${done} npm test`,
    `${done} && ${done}`,
    // Cut off: what follows the patch, if anything, is not to be seen.
    "apply_patch <<'PATCH' *** Begin Patch *** Update File: web/cat.css @@ -.cat { color: red; width: 10px; } +.cat…",
  ]) {
    assert.equal(stepKind(patch(preview)), "command", preview);
    assert.match(line([asked, patch(preview)])!, /^正在运行 /, preview);
  }
});

test("a fold of steps that have ended says it changed files", () => {
  const done = { state: "completed", exitCode: 0, durationMs: 1000 };
  assert.equal(groupSummary([patch(whole("*** Update File: cat.css @@"), done)], true).words, "改了 1 个文件");
  assert.equal(groupSummary([patch(whole("*** Add File: a +a *** Add File: b +b"), done)], true).words, "改了 2 个文件");
});

test("the line is told which kind of thing is going on", () => {
  const of = (...entries: WorkspaceEntry[]) => doingNow([asked, ...entries]).state;
  assert.equal(of(), "thinking");
  assert.equal(of(thought("r", 1)), "thinking");
  assert.equal(of(tool("c", 1)), "command");
  assert.equal(of(tool("p", 1, { nativeKind: "commandExecution", preview: "apply_patch '*** Begin Patch *** Add File: a +x *** End Patch'" })), "edit");
  assert.equal(of(said("a", 1, "assistant", "好了", "running")), "writing");
  for (const [name, state] of [["Read file", "read"], ["Grep", "read"], ["WebSearch", "read"], ["Edit", "edit"], ["某个工具", "command"]] as const) assert.equal(of(tool("t", 1, { name, preview: "x" })), state, name);
});

test("a service that tells a patch by its files is read as one", () => {
  const one = patch("apply_patch cat.css");
  assert.equal(stepKind(one), "edit");
  assert.equal(line([asked, one]), "正在改 cat.css");
  assert.equal(line([asked, patch("apply_patch 设计 - 草稿.md 等 3 个")]), "正在改 设计 - 草稿.md 等 3 个");
  assert.equal(groupSummary([patch("apply_patch a.ts 等 2 个", { state: "completed", exitCode: 0, durationMs: 1000 })], true).words, "改了 2 个文件");
  for (const preview of ["apply_patch", "apply_patch -h", "apply_patch | tail -1", "apply_patch a.ts && npm test", "apply_patch < fix.patch", 'apply_patch "$P"', "apply_patch a-very-long-na…"]) {
    assert.equal(stepKind(patch(preview)), "command", preview);
  }
});

test("its helpers are still at work after its Turn: the line says so, and that it is done only once they are", () => {
  const over = [asked, said("a", 1, "assistant", "好了")], ended = [turn("t1", "completed")], build = rowBuilder();
  const at = (working: boolean, helpers: boolean, turns = ended) => {
    const lines = build([segment(over, turns)], closed, [], working, false, null, !helpers, helpers).filter(row => row.kind === "working");
    assert.ok(lines.length <= 1, "never two");
    return lines[0]?.kind === "working" ? { id: lines[0].id, said: `${lines[0].state} ${lines[0].doing}` } : null;
  };
  const during = at(true, false, [turn("t1")]), after = at(false, true), rest = at(false, false);
  assert.deepEqual([during?.said, after?.said, rest?.said], ["thinking 正在想", "command 帮手还在干", "done 做完了"]);
  assert.equal(after?.id, during?.id);
  assert.equal(rest?.id, during?.id, "one line all the way, so nothing jumps");
  // Its own Turn is told of first.
  assert.equal(at(true, true, [turn("t1")])?.said, "thinking 正在想");
});

test("that its last Turn is done is known here before the Session says so; not of one that broke, or while another runs", () => {
  const over = [asked, said("a", 1, "assistant", "好了")];
  assert.equal(doneIn(segment(over, [turn("t1", "completed")])), true);
  assert.equal(doneIn(segment(over)), false);
  assert.equal(doneIn(segment(over, [turn("t1", "interrupted")])), false);
  assert.equal(doneIn(segment(over, [{ ...turn("t1", "completed"), failure: { category: "x", summary: "x" } } as unknown as WorkspaceTurn])), false);
  assert.equal(doneIn(segment(over, [turn("t1", "completed"), turn("t2")])), false, "the next has begun, and has said nothing yet");
  assert.equal(doneIn(segment([...over, said("q2", 2, "input", "再看一下", "pending", "t2")], [turn("t1", "completed")])), false, "words it has not begun on");
  assert.equal(doneIn(undefined), false);
});

test("only a command whose start is not known is marked as one with no time to say: a tool is timed from when it is seen", () => {
  assert.equal(doingNow([asked, tool("c", 1, { occurredAt: null })]).noTime, true);
  assert.equal(doingNow([asked, tool("c", 1)]).noTime, undefined);
  assert.equal(doingNow([asked, tool("m", 1, { name: "look_up", preview: "key" })]).noTime, undefined);
});
