// The commands Claude runs in an own Session, against a stand-in for its program, go where those of Codex go: the terminal's list and the last check.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ClaudeAgentSdkAdapter } from "@evoloop/adapter-claude-agent-sdk";
import { commandPreview, redactSecrets } from "@evoloop/adapter-codex-app-server";
import { ownSessionScope } from "@evoloop/contracts/own-session-store";
import type { SceneProcesses } from "@evoloop/contracts/scene";
import { NativeObservationBridge } from "../src/runtime/native-observation.js";
import { commandsOf, followRuntimes } from "../src/scene/compose.js";
import { own, projectId, world } from "./scene-world.js";

async function ran(t: TestContext) {
  const w = await world(t), adapter = new ClaudeAgentSdkAdapter({ configDir: join(w.root, "claude"), executable: join(import.meta.dirname, "../../../packages/adapter-claude-agent-sdk/test/fake-claude.mjs"),
    startTimeoutMs: 15_000, environment: { PATH: process.env.PATH, HOME: process.env.HOME, FAKE_CLAUDE_MODE: "commands" }, envPassthrough: ["FAKE_CLAUDE_MODE"], verifyBinding: async () => true,
    commandText: { preview: commandPreview, redact: redactSecrets } });
  t.after(() => adapter.close()); await adapter.open();
  t.after(followRuntimes(w.state.scene, { onWorkspaceUpdate: l => adapter.onWorkspaceUpdate(l), onRuntimeEvent: l => adapter.onEvent(l), onWorkspaceDisconnect: l => adapter.onDisconnect(l) }));
  const binding = await adapter.create({ actorId: "agent", sessionId: own, roleId: "role", projectId, cwd: w.wt, authorizationScope: ownSessionScope("owner"), sandbox: "danger-full-access", approvalPolicy: "never" });
  return { w, adapter, binding, async turn() {
    const operation = randomUUID(); await adapter.startTurn(binding, `[evoloop-message-operation:${operation}]\nwords`, operation);
    for (const until = Date.now() + 15_000; !(await adapter.listTurns(binding)).data[0]?.completedAtUtc;) { assert.ok(Date.now() < until, "the Turn ends"); await new Promise(done => setTimeout(done, 25)); }
  } };
}

test("Claude's commands are listed for the terminal as Codex's are, and the last check among them is known", async t => {
  const { w, adapter, binding, turn } = await ran(t); await turn();
  const listed = commandsOf(await adapter.readWorkspaceHistory(binding));
  assert.deepEqual(listed.map(({ command, exitCode, state, unsure }) => [command, exitCode, unsure ? "unsure" : state]), [["[redacted] npm test\t…", 0, "completed"], ["npm run lint", 2, "failed"], ["exit 7", 7, "failed"],
    ["echo a | grep b", null, "completed"], ["sleep 600", null, "failed"], ["npm test -- denied", null, "failed"], ["npm test -- hooked", null, "failed"], ["npm run aborted", null, "unsure"], ["npm run build", null, "unsure"], ["cat a.png", 0, "completed"], [listed[10]!.command, 0, "completed"], ["npm run huge", 0, "completed"], ["npm run lost", 0, "completed"],
    ["npm run some", 1, "failed"], ["npm run many", 1, "failed"], ["npm run mid", 1, "failed"], ["npm run half", 1, "failed"], ["npm run key", 1, "failed"], ["npm run ticks", 1, "failed"], ["npm run one", 1, "failed"], ["npm run zh", 1, "failed"], ["sleep 3", 0, "completed"], ["date", 0, "completed"], ["sleep 3", 0, "completed"],
    ["npm run dev", null, "unsure"], ["npm run watch", null, "unsure"], ["cd web && npm run quick", 0, "completed"], ["npm run all", 4, "failed"]]);
  assert.match(listed[10]!.command, /^cat > a\.txt <<'END'\tx+…?\t…$/, "without the text it was given it is not the line that was run");
  assert.deepEqual(listed.filter(({ startedAt, endedAt }) => !startedAt || !endedAt || endedAt < startedAt).map(({ command }) => command), ["date", "npm run dev"], "when the second of two at once began is not known, nor when the one left running ended");
  // On the same code `npm run lint` did not pass, and no later one says it did: neither the build stopped midway nor `npm run quick`; those that serve and watch are no checks, and `npm run all` neither.
  await w.state.scene.uncommitted(w.wt); const { check } = (await w.get<SceneProcesses>("processes")).body;
  assert.deepEqual([check?.command, check?.passed], ["npm run lint", false]); assert.deepEqual(w.notes, []);
});

test("what is recorded about the Codex connection holds nothing of Claude's", async t => {
  const { w, adapter, turn } = await ran(t), saved: unknown[] = [];
  const bridge = new NativeObservationBridge({ service: { apply: async (value: unknown) => { saved.push(value); return value; }, invalidateConnections: async () => {} } as never, canWrite: () => true, whenWritable: async () => true,
    projects: async () => [projectId], session: async () => null, now: () => new Date().toISOString() });
  let heard = 0; adapter.onEvent(() => { heard += 1; });
  bridge.attach({ onEvent: (l: Parameters<typeof adapter.onEvent>[0]) => adapter.onEvent(l), onDisconnect: () => () => {}, nativeInputConnectionId: () => "codex-1" } as never); await bridge.opened();
  await turn();
  assert.ok(heard > 0); assert.equal((bridge as unknown as { entries: Map<string, unknown> }).entries.size, 0); assert.deepEqual(saved, []);
  // What was begun of the check is written before its directory goes.
  await w.state.scene.uncommitted(w.wt);
});
