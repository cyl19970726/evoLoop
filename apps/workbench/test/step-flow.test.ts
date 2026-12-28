// How the steps of a round read (list items 25–35): repeats merged, each kind's point, searches and edits in words, a thought as one line.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceReasoning, WorkspaceTool } from "@evoloop/contracts/session-timeline";
import { callAsked, changeCounts, clusterTail, flowItems, plainDuration, plainToolName, runningTail, searchWords, stepClusters, stepPoint, stepWords, thoughtLine, toolVerb } from "../src/features/sessions/stepFlow";
import { fileChangesOf, oneLine, thoughtWords } from "../src/features/sessions/StepViews";

const base = { observedAt: "2026-12-15T10:00:00.000Z", freshness: "persisted" as const, truncated: false, author: { kind: "session" as const, id: "s", label: "Agent" }, origin: null, turnId: "t1" };
const tool = (id: string, extra: Partial<WorkspaceTool> & Record<string, unknown> = {}): WorkspaceTool => ({
  ...base, id, kind: "tool", name: "Command", summary: "Command", nativeItemId: id, nativeKind: "commandExecution", occurredAt: "2026-12-15T10:00:00.000Z",
  state: "completed", durationMs: 1000, exitCode: 0, detailAvailable: true, detailReason: null, ...extra } as WorkspaceTool);
const thought = (id: string, body: string, extra: Partial<WorkspaceReasoning> = {}): WorkspaceReasoning => ({
  ...base, id, kind: "reasoning", nativeItemId: id, nativeKind: "reasoning", occurredAt: "2026-12-15T10:00:00.000Z", source: "summary", readable: true, body,
  unavailableReason: null, state: "completed", ...extra });

test("durations are said as a person says them", () => {
  assert.equal(plainDuration(400), "0.4 秒");
  assert.equal(plainDuration(1234), "1.2 秒");
  assert.equal(plainDuration(38_400), "38 秒");
  assert.equal(plainDuration(252_000), "4 分 12 秒");
  assert.equal(plainDuration(3_900_000), "1 小时 5 分");
  assert.equal(plainDuration(0), undefined);
  assert.equal(plainDuration(null), undefined);
});

test("the same command run again and again is one row with its count; a failure, a different command and a running step each keep their own", () => {
  const same = (id: string) => tool(id, { summary: "npm run test:unit", preview: "npm run test:unit", durationMs: 4000 });
  const entries = [same("a"), same("b"), same("c"), tool("f", { summary: "npm run test:unit", preview: "npm run test:unit", state: "failed", exitCode: 7 }), same("d"), tool("x", { preview: "git status", summary: "git status" }),
    tool("r", { state: "running", freshness: "live", preview: "git status", summary: "git status" })];
  const clusters = stepClusters(entries);
  assert.deepEqual(clusters.map(cluster => cluster.entries.map(entry => entry.id).join("")), ["abc", "f", "d", "x", "r"]);
  assert.equal(clusterTail(clusters[0]!), "全过 · 共 12 秒");
});

test("steps that only read alike, a text of their command left out, each keep their own row", () => {
  const patch = (id: string, commandStart: string) => tool(id, { preview: "apply_patch cat.css", commandStart });
  assert.deepEqual(stepClusters([patch("a", "one\n…"), patch("b", "two\n…"), patch("c", "two\n…")]).map(cluster => cluster.entries.map(entry => entry.id).join("")), ["a", "bc"]);
});

test("each kind of step makes its own point: exit code and time, +added −removed, what was searched", () => {
  assert.deepEqual(stepPoint(tool("c", { durationMs: 1200 })), { text: "1.2 秒" });
  assert.deepEqual(stepPoint(tool("f", { state: "failed", exitCode: 7, durationMs: 1200 })), { text: "退出码 7 · 1.2 秒" });
  const edit = tool("e", { name: "File change", nativeKind: "fileChange", durationMs: null, changeTotals: { files: 3, added: 128, removed: 31 } } as Partial<WorkspaceTool>);
  assert.deepEqual(changeCounts(edit), { added: 128, removed: 31, files: 3 });
  assert.deepEqual(stepPoint(edit), { text: "", added: 128, removed: 31 });
  const files = tool("g", { name: "File change", nativeKind: "fileChange", files: [{ path: "src/a.ts", added: 2, removed: 1 }, { path: "src/b.ts", added: 5, removed: 0 }] } as Partial<WorkspaceTool>);
  assert.deepEqual(changeCounts(files), { added: 7, removed: 1, files: 2 });
  assert.equal(changeCounts(tool("n")), null, "nothing is made up when the service sent no counts");
  const search = tool("s", { name: "Web search", nativeKind: "webSearch", search: { action: "search", query: "composer draft", queries: null, url: null, pattern: null } } as Partial<WorkspaceTool>);
  assert.equal(searchWords(search), "composer draft");
  assert.deepEqual(stepWords(search, true), { verb: "搜了", target: "「composer draft」", title: "搜了composer draft" });
  assert.equal(stepWords(tool("w", { name: "Web search", nativeKind: "webSearch", summary: "Web search" }), true).verb, "网页搜索", "without a recorded search it keeps the plain words");
});

test("a project or MCP tool is named in words, with its server apart", () => {
  assert.deepEqual(plainToolName("evoloop/work_show"), { title: "work show", server: "evoloop" });
  assert.deepEqual(plainToolName("mcp__evoloop__list_tasks"), { title: "list tasks", server: "evoloop" });
  assert.deepEqual(plainToolName("Tool"), { title: "Tool", server: null });
  const call = tool("m", { name: "evoloop/work_show", nativeKind: "mcpToolCall", summary: "evoloop/work_show" });
  assert.deepEqual(stepWords(call, true), { verb: "查任务", target: null, title: "查任务（evoloop · work show）" });
  const odd = tool("o", { name: "evoloop/frobnicate", nativeKind: "mcpToolCall", summary: "evoloop/frobnicate" });
  assert.deepEqual(stepWords(odd, true), { verb: "调用", target: "frobnicate", title: "调用 frobnicate（evoloop）" });
  assert.equal(toolVerb("mcp__slack__send_message"), "发消息");
  assert.equal(toolVerb("docs/read_document"), "查文档");
  assert.equal(toolVerb("github/list_pull_requests"), "列出拉取请求");
  assert.equal(toolVerb("web_search"), "搜网页");
  assert.equal(callAsked("evoloop/work_show", JSON.stringify({ id: "1042", view: "full" })), "任务 #1042");
  assert.equal(callAsked("docs/search", JSON.stringify({ query: "composer draft" })), "「composer draft」");
  assert.equal(callAsked("evoloop/work_show", "not json"), null);
});

test("the newest lines of a running command, only when the service sent them", () => {
  const running = tool("r", { state: "running", freshness: "live", outputTail: "one\ntwo\nthree\nfour\nfive\n" } as Partial<WorkspaceTool>);
  assert.equal(runningTail(running), "three\nfour\nfive");
  assert.equal(runningTail(tool("q")), "");
});

test("a thought is one line: how long and about what; one nobody can read is no line", () => {
  const line = thoughtLine([thought("a", "**核对输入与输出**\n\n看一下参数。", { occurredAt: "2026-12-15T10:00:00.000Z" })], "2026-12-15T10:00:12.000Z");
  assert.equal(line?.label, "核对输入与输出");
  assert.equal(line?.seconds, 12);
  assert.equal(thoughtWords(line!, 0), "想了 12 秒 · 核对输入与输出");
  const unlabeled = thoughtLine([thought("b", "先看测试再改。然后跑一遍。")], null);
  assert.equal(unlabeled?.label, "先看测试再改。");
  assert.equal(unlabeled?.seconds, null);
  assert.equal(thoughtWords(unlabeled!, 0), "想了一下 · 先看测试再改。");
  assert.equal(thoughtLine([thought("c", "", { readable: false, unavailableReason: "加密" })], null), null);
  const live = thoughtLine([thought("d", "", { readable: false, state: "running", freshness: "live" })], null);
  assert.equal(live?.running, true);
});

test("thoughts stand among the steps, in front of the step they came before", () => {
  const entries = [tool("a"), tool("b")];
  const items = flowItems(entries, new Map([["b", [thought("t", "想一想")]]]));
  assert.deepEqual(items.map(item => item.kind === "thought" ? "thought" : item.cluster.entries.map(entry => entry.id).join("")), ["a", "thought", "b"]);
});

test("an edit's files come from the list the service gives, else from the recorded input; their lines are counted from the diff", () => {
  const diff = "@@ -1,2 +1,2 @@\n-old\n+new\n same";
  const listed = tool("l", { name: "File change", nativeKind: "fileChange", files: [{ path: "a/b.ts", kind: "update", added: 4, removed: 2, diff }] } as Partial<WorkspaceTool>);
  assert.deepEqual(fileChangesOf(listed), [{ path: "a/b.ts", kind: "update", movedTo: null, added: 4, removed: 2, diff }]);
  const recorded = tool("p", { name: "File change", nativeKind: "fileChange", detail: { input: JSON.stringify([{ path: "c.ts", kind: "add", diff }]), output: null, error: null, resources: [] } });
  assert.deepEqual(fileChangesOf(recorded), [{ path: "c.ts", kind: "add", movedTo: null, added: 1, removed: 1, diff }]);
  assert.deepEqual(fileChangesOf(tool("z", { detail: { input: "not json", output: null, error: null, resources: [] } })), []);
});

test("what a recorded input or output holds is said in one line", () => {
  assert.equal(oneLine('{"id":"1042","view":"full","deep":{"x":1}}'), "id：1042，view：full");
  assert.equal(oneLine("first   line\nsecond"), "first line second");
  assert.equal(oneLine(`${"x".repeat(300)}`, 20).length, 20);
  assert.equal(oneLine(null), "");
});
