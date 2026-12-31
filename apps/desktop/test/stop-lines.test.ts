// What the card of a stop says under its title: what was done, what it was at, what is left (pages/agent/stopLines.ts, plan.ts).
import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import { planOf } from "../src/renderer/pages/agent/plan";
import { stopLines, stoppedAt } from "../src/renderer/pages/agent/stopLines";

const tool = (more: object) => ({ kind: "tool", name: "Command", nativeKind: "commandExecution", summary: "Command", preview: "", state: "unknown", exitCode: null, ...more }) as unknown as WorkspaceEntry;
const edit = (paths: Array<string | null>, more: object = {}) => tool({ name: "File change", nativeKind: "fileChange", preview: `${paths.length} 个文件`, summary: "Changed x", files: paths.map(path => ({ path, kind: "update", added: 1, removed: 0 })), ...more });
const says = (entry: WorkspaceEntry | null) => { const at = stoppedAt(entry); return at && `${at.before}${at.file ? ` ${at.file}` : ""}${at.after}`; };

test("where it stopped: which kind of step and the file's name, never a whole path", () => {
  assert.equal(says(edit(["shop/pages/orders.html"])), "停在改 orders.html，可能只改了一半");
  assert.equal(says(tool({})), "停在跑一条命令，没跑完");
  assert.equal(says(tool({ state: "interrupted" })), "停在跑一条命令，没跑完");
  // A command that only reads is a reading: its file is named by the service, not read out of the command.
  assert.equal(says(tool({ name: "Read file", summary: "Read file shop/orders.html", preview: "sed -n 1,80p shop/orders.html" })), "停在读 orders.html");
  assert.equal(says(tool({ name: "Read file", summary: "Read file a/one.ts, Read file b/two.ts" })), "停在读 one.ts 等 2 个");
  assert.equal(says(tool({ name: "Search", summary: "Search in shop/src/", preview: "rg -n print shop/src/" })), "停在查 src");
  for (const summary of ["Search", "Search in ."]) assert.equal(says(tool({ name: "Search", summary, preview: "rg -n print" })), "停在查文件", summary);
  assert.equal(says(tool({ name: "Web search", nativeKind: "webSearch", summary: "Web search: 花", preview: "花" })), "停在搜网页");
  assert.equal(says(tool({ name: "docs/find", nativeKind: "mcpToolCall", summary: "docs/find", preview: "docs/find" })), "停在用一个工具，没用完");
  // Stopped while it ran, a command is written down as one that failed: with no code, one below nothing, or that of a signal. A code of its own is its own.
  for (const exitCode of [null, -1, 130, 137, 143]) assert.equal(says(tool({ state: "failed", exitCode })), "停在跑一条命令，没跑完", `${exitCode}`);
  for (const exitCode of [1, 2, 127, 129, 255]) assert.equal(says(tool({ state: "failed", exitCode })), "停在跑一条命令，没成", `${exitCode}`);
  assert.equal(says(tool({ state: "declined" })), "停在跑一条命令，没成", "one that was refused never ran");
  assert.equal(says(tool({ name: "docs/find", nativeKind: "mcpToolCall", state: "failed" })), "停在用一个工具，没成");
  assert.equal(says(tool({ name: "File change", nativeKind: "fileChange", files: [{ path: "a/old.css", movedTo: "a/new.css", kind: "update", added: 0, removed: 0 }] })), "停在改 new.css，可能只改了一半");
  // An engine that names no file: none is made up.
  assert.equal(says(tool({ name: "Edit", nativeKind: "tool_use", summary: "Edit", preview: undefined })), "停在改文件，可能只改了一半");
  assert.equal(says(edit([null])), "停在改文件，可能只改了一半", "one the service keeps back");
  assert.equal(says(edit(["a.css", "b.css"], { changeTotals: { files: 240, added: 1, removed: 0 } })), "停在改 a.css 等 240 个，可能只改了一半");
  assert.equal(says(edit([null, "b.css"])), "停在改 b.css 等 2 个，可能只改了一半");
  assert.equal(says(tool({ preview: "apply_patch <<'EOF' *** Begin Patch *** Update File: shop/cat.css @@ -a +b *** End Patch EOF" })), "停在改 cat.css，可能只改了一半");
});

test("a step that had ended is not said to be half done", () => {
  const over = { state: "completed", exitCode: 0 };
  assert.equal(says(edit(["shop/orders.html"], { state: "completed" })), "停在改完 orders.html 以后");
  assert.equal(says(tool(over)), "停在跑完一条命令以后");
  assert.equal(says(tool({ ...over, name: "Read file", summary: "Read file a.ts" })), "停在读完 a.ts 以后");
  assert.equal(says(tool({ ...over, name: "Read file", summary: "Read file" })), "停在读完文件以后");
  assert.equal(says(tool({ state: "unknown", exitCode: 0 })), "停在跑完一条命令以后", "its exit says that it ended");
  assert.equal(says(tool({ state: "completed", exitCode: 1 })), "停在跑一条命令，没成");
  assert.equal(says(edit(["orders.html"], { state: "failed" })), "停在改 orders.html，没成");
  assert.equal(says(edit(["orders.html"], { state: "declined" })), "停在改 orders.html，没成");
});

test("stopped while the change was still being written, nothing of it went in, and that is said", () => {
  assert.equal(says(edit(["shop/pages/index.html"], { onlyWritten: true })), "停在改 index.html，还没改上");
  assert.equal(says(edit([null], { onlyWritten: true })), "停在改文件，还没改上");
});

test("between steps it was thinking, or writing; and nothing is said where nothing was done", () => {
  assert.equal(says({ kind: "reasoning", readable: false, body: "", state: "running" } as unknown as WorkspaceEntry), "停在想下一步");
  assert.equal(says({ kind: "message", role: "assistant", body: "好", state: "interrupted" } as unknown as WorkspaceEntry), "停在写回答");
  assert.equal(says(null), null);
});

test("stopped at a picture it was drawing: that, and how far it had got as far as is known", () => {
  const picture = (more: object) => says({ kind: "notice", label: "Image generation", body: "", ...more } as unknown as WorkspaceEntry);
  assert.deepEqual([picture({ state: "running" }), picture({ state: "failed" }), picture({ state: "completed" }), picture({ state: "unknown" }), picture({ state: "unknown", media: [{}] }), picture({ state: "failed", media: [{}] })],
    ["停在画图，没画完", "停在画图，没成", "停在画完一张图以后", "停在画图", "停在画完一张图以后", "停在画图，没成"]);
});

test("a command is told by what it does, as the terminal's list calls it, not as typed", () => {
  const ran = (preview: string, more: object = {}) => says(tool({ preview, ...more }));
  assert.equal(ran("npm test"), "停在跑全部测试，没跑完");
  assert.equal(ran("npm test", { state: "completed", exitCode: 0 }), "停在跑全部测试以后");
  assert.equal(ran("npx tsc --noEmit", { state: "completed", exitCode: 0 }), "停在查类型以后");
  assert.equal(ran("git status --short", { state: "completed", exitCode: 0 }), "停在跑完 git status 以后");
  assert.equal(ran("git status --short", { state: "failed", exitCode: 2 }), "停在跑 git status，没成");
  assert.equal(ran("cd shop && git log -3", { commandStart: "cd shop\ngit push origin main" }), "停在跑 git push，没跑完", "the start of the line as it was typed comes first");
});

const at = { before: "停在改", file: "orders.html", after: "，可能只改了一半" }, body = (...states: string[]) => states.map((state, index) => `${index + 1}. [${state}] 第 ${index + 1} 步`).join("\n");
const drawn = (plan: string | null, where: typeof at | null = at) => stopLines(plan, where).map(line => `${line.state} ${line.words}${line.at ? " @" : ""}`);

test("what it had listed: done, at, left; and not what it said last, which stands above", () => {
  assert.deepEqual(drawn(body("completed", "inProgress", "pending")), ["done 第 1 步", "here 第 2 步 @", "left 第 3 步"]);
  // None marked as being done: the first that is not done.
  assert.deepEqual(drawn(body("completed", "pending", "unknown")), ["done 第 1 步", "here 第 2 步 @", "left 第 3 步"]);
  // All ticked and stopped all the same: where, on a line of its own.
  assert.deepEqual(drawn(body("completed", "completed")), ["done 第 1 步", "done 第 2 步", "here  @"]);
  assert.deepEqual(drawn(body("completed", "completed"), null), ["done 第 1 步", "done 第 2 步"]);
});

test("nothing listed: only where; what it wrote is not copied, and what is left is not made up", () => {
  assert.deepEqual(drawn(null), ["here  @"]);
  assert.deepEqual(drawn("只有一段话，没有步骤"), ["here  @"]);
  assert.deepEqual(drawn(null, null), []);
});

test("a plan is read as the service writes it: its steps, and the words beside them", () => {
  assert.deepEqual(planOf("先读再改\n1. [completed] 读\n2. [inProgress] 改"), { steps: [{ state: "completed", words: "读" }, { state: "inProgress", words: "改" }], rest: "先读再改" });
  assert.deepEqual(planOf("一段话"), { steps: [], rest: "一段话" });
});

test("after one's own stop, a command it was at is not said to have failed: it is over, or did not get to its end", () => {
  const mine = (more: object) => { const at = stoppedAt(tool(more), true)!; return `${at.before}${at.after}`; };
  assert.equal(mine({ state: "failed", exitCode: 1 }), "停在跑完一条命令以后");
  assert.equal(mine({ state: "failed", exitCode: 130 }), "停在跑一条命令，没跑完");
  // One that was not let run did not run.
  assert.equal(mine({ state: "declined", exitCode: null }), "停在跑一条命令，没成");
});
