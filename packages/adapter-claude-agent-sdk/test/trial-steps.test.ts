import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceEntry, WorkspaceTool } from "@evoloop/contracts/session-timeline";
import { TrialSteps } from "../src/trial-steps.js";

const result = (tool_use_id: string, content: string, is_error = false, tool_use_result?: unknown) => ({ message: { content: [{ type: "tool_result", tool_use_id, content, is_error }] }, ...(tool_use_result ? { tool_use_result } : {}) });

test("what Claude says, reads, runs and changes while it looks at a copy is told as the other engine's steps are; whoever listens breaks nothing", async () => {
  const told: WorkspaceEntry[] = [], steps = new TrialSteps("/tmp/copy", "t", { preview: command => ({ preview: command }), redact: text => text.replaceAll("abc", "[redacted]") }, entry => { told.push(entry); throw new Error("nobody's concern"); });
  steps.assistant([{ type: "thinking", thinking: "想想" }]); steps.assistant([{ type: "text", text: "先看看" }, { type: "tool_use", id: "r", name: "Read", input: { file_path: "/tmp/copy/src/a.ts" } }]);
  await steps.results(result("r", "the file"));
  steps.assistant([{ type: "tool_use", id: "b", name: "Bash", input: { command: "npm test" } }, { type: "tool_use", id: "e", name: "Edit", input: { file_path: "/tmp/copy/a.ts", old_string: "一", new_string: "二\n三" } }]);
  await steps.results(result("b", "Exit code 1\nkey abc", true)); await steps.results(result("e", "no such text", true)); await steps.results(result("nobody", ""));
  assert.deepEqual(told.map(entry => entry.kind === "tool" ? [entry.nativeItemId, entry.name, entry.preview, entry.state] : [entry.kind, entry.kind === "message" || entry.kind === "reasoning" ? entry.body : ""]), [["reasoning", "想想"], ["message", "先看看"],
    ["r", "Read file", "src/a.ts", "running"], ["r", "Read file", "src/a.ts", "completed"], ["b", "Bash", "npm test", "running"], ["e", "File change", "a.ts", "running"], ["b", "Bash", "npm test", "failed"], ["e", "File change", "a.ts", "failed"]]);
  const [ran, changed] = told.slice(-2) as [WorkspaceTool, WorkspaceTool];
  assert.deepEqual([ran.exitCode, ran.nativeKind, ran.detail!.input, ran.detail!.output], [1, "commandExecution", "npm test", "key [redacted]"]);
  assert.deepEqual(changed.files, [{ path: "a.ts", kind: "update", added: 2, removed: 1, diff: "-一\n+二\n+三" }]);
});

test("of a file it read the lines are told that came back, whatever it asked for; none when it has no numbers or was refused", async () => {
  const shown: unknown[] = [], steps = new TrialSteps("/tmp/copy", "t", { preview: command => ({ preview: command }), redact: text => text }, (entry, more) => { if (entry.kind === "tool" && entry.state !== "running") shown.push(more?.shown); });
  for (const [id, back, wrong] of [["a", "   880→x\n   881→y\n   882→\n\n<system-reminder>\n1→z", false], ["b", "1\tx\n2\ty", false], ["c", "an image", false], ["d", "1→x", true]] as const) {
    steps.assistant([{ type: "tool_use", id, name: "Read", input: { file_path: "/tmp/copy/src/a.ts" } }]); await steps.results(result(id, back, wrong));
  }
  assert.deepEqual(shown, [{ file: "src/a.ts", from: 880, to: 882 }, { file: "src/a.ts", from: 1, to: 2 }, undefined, undefined]);
});

test("where a command ran is told until it may have gone elsewhere, which holds on", async () => {
  const where: unknown[] = [], steps = new TrialSteps("/tmp/copy", "t", { preview: command => ({ preview: command }), redact: text => text }, (entry, more) => { if (entry.kind === "tool" && entry.state !== "running") where.push(more?.cwd); });
  for (const command of ["cat a", "cd /tmp/copy && cat a", "cd apps && cat a", "cat a"]) { steps.assistant([{ type: "tool_use", id: command, name: "Bash", input: { command } }]); await steps.results(result(command, "x")); }
  assert.deepEqual(where, ["/tmp/copy", "/tmp/copy", "/tmp/copy", null]);
});
