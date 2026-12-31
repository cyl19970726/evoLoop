// The terminal page tells commands apart by their text, and offers to run that text again. A preview that leaves something out is not that text.
import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import { commandPreview } from "@evoloop/adapter-codex-app-server";
import { terminalOpenRequest } from "@evoloop/contracts/terminal";
import { commandsOf } from "../src/scene/compose.js";

const command = (id: string, said: { preview: string; commandStart?: string }): WorkspaceEntry => ({ id, kind: "tool", turnId: "turn", nativeItemId: id, nativeKind: "commandExecution", name: "Command", summary: "Command", ...said,
  state: "completed", durationMs: 1, exitCode: 0, detailAvailable: true, detailReason: null, author: { kind: "session", id: "s", label: "Agent" }, origin: null, occurredAt: null, observedAt: "2026-01-01T00:00:00Z", freshness: "persisted", truncated: false });
const again = (text: string) => terminalOpenRequest.safeParse({ operationId: "00000000-0000-4000-8000-000000000001", cols: 80, rows: 24, command: text }).success;

test("a command whose preview leaves a text out is listed as it was written, and no terminal runs it again", () => {
  const listed = commandsOf({ entries: [
    command("a", { preview: "cat > cat.css", commandStart: "cat > cat.css <<'EOF'\nbody { color: red }\nEOF" }),
    command("b", { preview: "cat > cat.css", commandStart: "cat > cat.css <<'EOF'\nbody { color: blue }\nEOF" }), command("c", { preview: "npm test" })] }).map(item => item.command);
  assert.deepEqual(listed, ["cat > cat.css <<'EOF'\tbody { color: red }\tEOF", "cat > cat.css <<'EOF'\tbody { color: blue }\tEOF", "npm test"]);
  assert.deepEqual(listed.map(again), [false, false, true]);
  assert.ok(listed.every(text => !text.includes("\n")), "the client makes one line of it, and what was picked of its output would no longer be known as this command's");
});

test("the command as it was written comes along for reading, and does not change what tells it apart", () => {
  const [long, old] = commandsOf({ entries: [{ ...command("a", { preview: "A=1 …", commandStart: "A=1\n…" }), commandText: "A=1 \\\n  npm test", commandTextCut: true } as WorkspaceEntry, command("b", { preview: "npm test" })] });
  assert.deepEqual([long!.command, long!.text, long!.textCut], ["A=1\t…", "A=1 \\\n  npm test", true]);
  assert.ok(!("text" in old!) && !("textCut" in old!));
  // What an engine kept earlier is cleaned here once more, and only then cut.
  const kept = (commandText: string) => commandsOf({ entries: [{ ...command("a", { preview: "echo" }), commandText } as WorkspaceEntry] })[0]!;
  const across = kept(`echo ${"a".repeat(1_970)} ghp_${"b".repeat(40)} ${"c".repeat(90)}`); assert.deepEqual([across.textCut, across.text!.length, across.text!.includes("ghp_")], [true, 2_000, false]);
  assert.deepEqual([kept("\u200b").text, kept("npm test").textCut], [undefined, undefined]);
});

test("only a command that is told whole can be run again", () => {
  const listed = commandsOf({ entries: ["npm test", "rm -rf dist\nnpm run build", "cat /example/private/notes.md", `rm -rf ${"a".repeat(200)}`].map((line, n) => command(String(n), commandPreview(`/bin/zsh -lc '${line}'`))) }).map(item => item.command);
  assert.deepEqual(listed.slice(0, 3), ["npm test", "rm -rf dist\tnpm run build", "cat notes.md\t…"]);
  assert.deepEqual(listed.map(again), [true, false, false, false]);
});

test("a command of which it is not known how it came out, or that was ended from outside, is listed and said to be one", () => {
  const listed = commandsOf({ entries: (["completed", "failed", "declined", "running", "unknown", "interrupted"] as const).map(state => ({ ...command(state, { preview: "npm test" }), state } as WorkspaceEntry)) });
  // The page keeps the latest of the same text: without these an earlier one that passed would stand for it. A client from before reads `failed`.
  assert.deepEqual(listed.map(({ state, unsure }) => [state, unsure]), [["completed", undefined], ["failed", undefined], ["failed", undefined], ["running", undefined], ["failed", true], ["failed", true]]);
});
test("a check whose line ended well is told by its run's own tally, not by the line's exit code", () => {
  const pass = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  const fail = ["✔ works", "✖ breaks", "ℹ pass 2", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  const ran = (preview: string, exitCode: number | null, output: string | null, state: "completed" | "failed" | "running" = "completed"): WorkspaceEntry =>
    ({ ...command(preview, { preview }), exitCode, state, ...(output === null ? {} : { detail: { input: null, output, error: null, resources: [] } }) });
  const listed = commandsOf({ entries: [
    ran("npm test | tail", 0, fail), ran("npm test; echo done", 0, pass), ran("npm test | tail", 0, null), ran("node --import tsx --test", null, pass),
    ran("npm test", 1, null), ran("ls -l", 0, fail)] });
  assert.deepEqual(listed.map(item => item.check), [false, true, null, true, false, undefined]);
});
test("with several checks on one line the tally is the test run's own say: one failed fails the line, one unknown makes it unknown", () => {
  const aPass = ["✔ a", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 4.2"].join("\n");
  const aFail = ["✔ a", "✖ a breaks", "ℹ pass 2", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 4.2"].join("\n");
  const bPass = ["✔ b", "ℹ pass 3", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 6.3"].join("\n");
  const tscOut = "src/a.ts:3:5 - error TS2322: Type 'number' is not assignable to type 'string'.";
  const ran = (id: string, line: string, output: string): WorkspaceEntry =>
    ({ ...command(id, { preview: line }), exitCode: 0, detail: { input: null, output, error: null, resources: [] } });
  const listed = commandsOf({ entries: [
    ran("a", "node --test a | tail -5; npx tsc --noEmit | tail", `${aPass}\n${tscOut}`), ran("b", "node --test a | tail; node --test b | tail", `${aFail}\n${bPass}`),
    ran("c", "node --test a | tail; node --test b | tail", `${aPass}\n${bPass}`)] });
  assert.deepEqual(listed.map(item => item.check), [null, false, true]);
});
test("of an entry of several lines the shell is not known, so no `set -e` is assumed: the last line's code says nothing of the ones before it", () => {
  const ran = (id: string, commandStart: string, exitCode: number): WorkspaceEntry =>
    ({ ...command(id, { preview: "checks", commandStart }), exitCode });
  const listed = commandsOf({ entries: [
    ran("a", "set -e\nnpm test\nnpm run build", 0), ran("b", "npm test\nnpm run build", 0), ran("c", "set -e\nnpm test | tail\nnpm run build", 0)] });
  // How the test came out is not told by the code that ended the entry, and without `set -e` it is not told at all: not "passed".
  assert.deepEqual(listed.map(item => item.check), [null, null, null]);
});
