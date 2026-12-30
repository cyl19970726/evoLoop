// A long file while the model writes it: the step is there from the first line on, says how far it is, and never stays at work once it is not.
import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import { CodexAppServerAdapter } from "../src/index.js";
import { PatchWriting } from "../src/patch-writing.js";
import { mapWorkspaceEvent } from "../src/workspace-map.js";

const binding = { sessionId: "session", projectId: "project", nativeThreadId: "thread", nativeSessionId: "native", cwd: "/work", owner: "codex-app-server",
  roleId: "role", authorizationScope: "scope", sandbox: "read-only", approvalPolicy: "never" } as unknown as Parameters<PatchWriting["notice"]>[2];
const lines = (count: number) => Array.from({ length: count }, (_, at) => `line ${at}\n`).join("");
const added = (count: number, path = "notes.md") => [{ path, kind: { type: "add" }, diff: lines(count) }];
const tool = (entry: WorkspaceEntry | undefined) => { assert.equal(entry?.kind, "tool"); return entry as Extract<WorkspaceEntry, { kind: "tool" }>; };

function writer() {
  let now = Date.UTC(2026, 0, 1);
  const writing = new PatchWriting(() => now);
  return (method: string, params: Record<string, unknown> = {}, later = 500) => {
    now += later;
    return writing.notice(method, { threadId: "thread", turnId: "turn", ...params }, binding, "connection").map(update => {
      assert.ok(update.kind === "entry" && update.threadId === "thread" && update.turnId === "turn" && update.sessionId === "session");
      return tool(update.entry);
    });
  };
}
const patch = (count: number, itemId = "c1", path?: string) => ({ itemId, changes: added(count, path) });

test("each piece says which file it is and how many lines are there, as one step at work", () => {
  const say = writer(), [first] = say("item/fileChange/patchUpdated", patch(0)), [next] = say("item/fileChange/patchUpdated", patch(45));
  assert.deepEqual([first!.state, next!.state, next!.preview, next!.changeTotals], ["running", "running", "1 个文件 · notes.md · +45 −0", { files: 1, added: 45, removed: 0 }]);
  assert.equal(next!.id, first!.id);
  assert.equal(next!.occurredAt, first!.occurredAt, "it began with the first piece");
  assert.doesNotMatch(JSON.stringify(next), /line 3/, "none of what is written goes along");
});

test("the change itself takes the place of what was told while it was written, and is not ended a second time", () => {
  const say = writer(), [told] = say("item/fileChange/patchUpdated", patch(3));
  const item = { id: "c1", type: "fileChange", status: "inProgress", changes: added(3, "/work/notes.md") };
  const made = mapWorkspaceEvent("item/started", { threadId: "thread", turnId: "turn", item }, binding, "now");
  assert.equal(made?.kind === "entry" && made.entry.id, told!.id);
  assert.deepEqual(say("item/started", { item }), []);
  for (const method of ["thread/tokenUsage/updated", "error", "turn/completed"]) assert.deepEqual(say(method), []);
});

test("one that did not fit has failed, one that was broken off was stopped, and neither counts lines", () => {
  for (const [method, state] of [["thread/tokenUsage/updated", "failed"], ["error", "interrupted"], ["turn/completed", "interrupted"]] as const) {
    const say = writer();
    say("item/fileChange/patchUpdated", patch(9));
    assert.deepEqual(say("account/rateLimits/updated"), [], "nothing about the patch");
    assert.deepEqual(say("item/started", { item: { id: "other", type: "commandExecution" } }), [], "another step may begin while it is written");
    const [over, ...more] = say(method);
    assert.deepEqual([over!.state, over!.preview, over!.changeTotals, over!.files, more.length], [state, "1 个文件 · notes.md", undefined, undefined, 0], method);
    assert.deepEqual(say("turn/completed"), [], "said once");
  }
});

test("what the engine says about nothing, or says wrongly, is not a step", () => {
  const say = writer();
  for (const params of [{ itemId: "c1", changes: [] }, { itemId: "c1" }, { itemId: "", changes: added(1) }, { changes: added(1) }, { itemId: "c1", turnId: "", changes: added(1) }])
    assert.deepEqual(say("item/fileChange/patchUpdated", params), []);
  assert.deepEqual(say("turn/completed"), []);
});

test("the engine is asked for it where it knows it, whatever else is on", () => {
  const args = (expectedVersion: string, nativeUserInput = false) =>
    (new CodexAppServerAdapter({ expectedVersion, nativeUserInput }) as unknown as { appServerArguments(): string[] }).appServerArguments();
  const asked = ["-c", "features.apply_patch_streaming_events=true", "-c", "suppress_unstable_features_warning=true", "app-server", "--stdio"];
  assert.deepEqual(args("codex-cli 0.170.0"), asked);
  assert.deepEqual(args("codex-cli 0.170.0", true), ["-c", "features.default_mode_request_user_input=true", ...asked]);
  assert.deepEqual(args("codex-cli 0.167.0-alpha.3.2"), ["app-server", "--stdio"]);
});
