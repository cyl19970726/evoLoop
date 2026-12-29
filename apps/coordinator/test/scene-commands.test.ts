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
