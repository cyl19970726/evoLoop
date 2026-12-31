import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RuntimeBinding, RuntimeEvent } from "@evoloop/contracts/runtime";
import type { WorkspaceTool } from "@evoloop/contracts/session-timeline";
import { ClaudeAgentSdkAdapter } from "../src/index.js";

const fake = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));

/** Stand-ins: the coordinator hands in what tells the other engine's commands. */
const redact = (text: string) => text.replace(/\w+(?:TOKEN|WORD|KEY)=\S+/g, "[redacted]");
const words = { redact, preview: (command: string) => command.includes("\n") ? { preview: "the short line", commandStart: `${command.split("\n")[0]}\n…` } : { preview: redact(command) } };

/** One Turn of a Session in which Claude ran commands, with all that was said about it. */
async function commandsTurn(authorizationScope: string, commandText: typeof words | null = words) {
  const root = await mkdtemp(join(tmpdir(), "evoloop-claude-")), configDir = join(root, "config"), cwd = join(root, "work");
  await mkdir(cwd);
  let clock = Date.parse("2026-12-29T00:00:00.000Z");
  const adapter = new ClaudeAgentSdkAdapter({ configDir, executable: fake, environment: { PATH: process.env.PATH, HOME: process.env.HOME, FAKE_CLAUDE_MODE: "commands" },
    envPassthrough: ["FAKE_CLAUDE_MODE"], ...(commandText ? { commandText } : {}), verifyBinding: async () => true, startTimeoutMs: 15_000, now: () => new Date(clock += 1000) });
  await adapter.open();
  const live: WorkspaceTool[] = [], events: RuntimeEvent[] = [], operation = randomUUID();
  const binding: RuntimeBinding = await adapter.create({ actorId: "maintainer", sessionId: randomUUID(), roleId: "builder", projectId: randomUUID(), cwd,
    authorizationScope, sandbox: "danger-full-access", approvalPolicy: "never" });
  adapter.onWorkspaceUpdate(update => { if (update.kind === "entry" && update.entry.kind === "tool") live.push(update.entry); });
  adapter.onEvent(event => events.push(event));
  const turn = await adapter.startTurn(binding, `[evoloop-run-operation:${operation}]\nDo the task`, operation);
  for (const until = Date.now() + 15_000; !(await adapter.listTurns(binding)).data[0]?.completedAtUtc;) {
    if (Date.now() > until) throw new Error("the Turn did not end");
    await new Promise(done => setTimeout(done, 25));
  }
  const history = await adapter.readWorkspaceHistory(binding), steps = history.entries.filter((entry): entry is WorkspaceTool => entry.kind === "tool");
  const opened = async (itemId: string) => (await adapter.readWorkspaceHistory(binding, { turnId: turn.id, itemId, detail: true, limit: 1 })).entries[0] as WorkspaceTool;
  const items = (await adapter.listItems(binding, turn.id)).data;
  const written = (await Promise.all((await readdir(configDir, { recursive: true })).filter(name => name.endsWith(".jsonl")).map(name => readFile(join(configDir, name), "utf8")))).join("");
  return { binding, turn, live, events, history, whole: () => adapter.readWorkspaceHistory(binding, { commandTexts: true }), steps, opened, items, written, step: (id: string) => steps.find(step => step.nativeItemId === id)!,
    close: async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); } };
}
const own = `own-session:${randomUUID()}`;

test("an own Session shows the commands Claude ran, how each came out, how long it took, and what it said", async () => {
  const t = await commandsTurn(own);
  try {
    assert.deepEqual(t.steps.filter(step => step.nativeKind === "commandExecution").map(step => [step.nativeItemId, step.state, step.exitCode]), [
      ["passed", "completed", 0], ["broke", "failed", 2], ["silent", "failed", 7],
      // It ended with 1, which nobody says: a 0 would be made up.
      ["nothing", "completed", null], ["refused", "declined", null], ["denied", "declined", null], ["hooked", "declined", null], ["aborted", "interrupted", null], ["stopped", "interrupted", null], ["picture", "completed", 0], ["long", "completed", 0], ["huge", "completed", 0], ["lost", "completed", 0],
      ["short-of-it", "failed", 1], ["more-of-it", "failed", 1], ["chinese-middle", "failed", 1], ["half-quoted", "failed", 1], ["half-key", "failed", 1], ["with-ticks", "failed", 1], ["one-line", "failed", 1], ["chinese", "failed", 1], ["ahead", "completed", 0], ["behind", "completed", 0], ["slow", "completed", 0],
      // Left running as the Turn ended: whether it still does is not known.
      ["served", "unknown", null],
      // Stopped with the Turn: it neither passed nor failed.
      ["left", "interrupted", null], ["early", "completed", 0], ["tested", "failed", 4]]);
    const passed = t.step("passed");
    assert.deepEqual([passed.name, passed.preview, passed.detailAvailable, passed.detailReason], ["Bash", "[redacted] npm test", true, null]);
    assert.ok(Date.parse(passed.occurredAt!) > 0 && passed.durationMs! > 0 && passed.durationMs! < 10_000, "when it began and how long it took");
    assert.equal(t.step("served").durationMs, null);
    assert.ok(t.step("ahead").occurredAt && t.step("ahead").durationMs !== null);
    assert.deepEqual([t.step("behind").occurredAt, t.step("behind").durationMs], [null, null], "it waited for the one before: when it began is not said");
    assert.ok(t.step("slow").occurredAt && t.step("tested").occurredAt, "one in the background is waited for by nobody");
    assert.equal(t.steps.every(step => step.detail === undefined), true, "the list has no output");
    assert.deepEqual((await t.opened("passed")).detail, { input: "[redacted] npm test", output: "ok\n[redacted] done", error: null, resources: [] });
    assert.equal((await t.opened("broke")).detail!.output, "src/a.ts: Exit code 9");
    assert.equal((await t.opened("silent")).detail!.output, null);
    assert.equal((await t.opened("nothing")).detail!.output, null, "`no output` is the program's word, not the command's");
    assert.deepEqual((await t.opened("refused")).detail, { input: "sleep 600", output: null, error: "Blocked: sleep 600", resources: [] });
    assert.deepEqual((await t.opened("hooked")).detail, { input: "npm test -- hooked", output: null, error: "PreToolUse:Bash hook error: [hook.sh]: [redacted] not this one", resources: [] }, "a rule or a hook of the project kept it from running");
    assert.equal((await t.opened("early")).detail!.output, "one\ntwo", "without the line the program adds");
    assert.equal((await t.opened("picture")).detail!.output, null);
    assert.deepEqual((await t.opened("stopped")).detail, { input: "npm run build", output: null, error: null, resources: [] }, "what the program tells the model is not what the command said");
    assert.equal((await t.opened("tested")).detail!.output, "one\n[redacted] two", "what it said after it went to the background");
  } finally { await t.close(); }
});

test("a long command and a long output are cut, and it is said that they are", async () => {
  const t = await commandsTurn(own);
  try {
    const long = await t.opened("long"), { input, output } = long.detail!;
    assert.deepEqual([t.step("long").preview, t.step("long").commandStart], ["the short line", "cat > a.txt <<'END'\n…"]);
    const asked = (await t.whole()).entries.filter((entry): entry is WorkspaceTool => entry.kind === "tool"), whole = (id: string) => asked.find(step => step.nativeItemId === id)!;
    assert.deepEqual([whole("long").commandText!.length, whole("long").commandTextCut, whole("passed").commandTextCut, t.step("long").commandText], [2_000, true, undefined, undefined]); assert.ok(input!.startsWith(whole("long").commandText!));
    assert.ok(Buffer.byteLength(input!) < 9_000 && Buffer.byteLength(output!) < 9_000);
    assert.match(input!, /^cat > a\.txt[\s\S]*没有留下/);
    assert.match(output!, /^first line\n[\s\S]*没有留下[\s\S]*\nlast line$/);
    assert.doesNotMatch(output!, /\ufffd/, "no character is cut in two");
    assert.match((await t.opened("huge")).detail!.output!, /^first line\n长[\s\S]*没有留下[\s\S]*长\n\[redacted\] last line$/, "its end is only in the file");
    const lost = (await t.opened("lost")).detail!.output!;
    assert.match(lost, /^first line\n长[\s\S]*中间的没有留下[\s\S]*长\n…（太长，后面的可能没有留下）$/, "a file that is gone: it is not said to be the end"); assert.ok(Buffer.byteLength(lost) < 9_000);
    assert.deepEqual([long.truncated, (await t.opened("passed")).truncated, t.history.partial], [true, false, false]);
  } finally { await t.close(); }
});

test("of a failure whose output Claude Code cut itself, the end is not said to be there when it may not be, and no half of a secret is kept", async () => {
  const t = await commandsTurn(own);
  try {
    const said = async (id: string) => { const step = await t.opened(id); assert.equal(step.truncated, true, id); return step.detail!.output!; };
    assert.match(await said("short-of-it"), /^first line\na+\n…（太长，中间的没有留下）\n[^…]*b\n3 failed$/, "all of its end is there");
    assert.match(await said("more-of-it"), /^first line\n…（太长，中间的没有留下）\n[^…]*b\n…（太长，后面的可能没有留下）$/);
    assert.match(await said("chinese-middle"), /e\n…（太长，后面的可能没有留下）$/, "what is missing may be of three bytes a character, though nothing that is there is");
    for (const id of ["half-quoted", "half-key"]) assert.match(await said(id), /b\n…（太长，后面的可能没有留下）$/, "a last line that may end in half a secret goes");
    assert.match(await said("with-ticks"), /\nTests: 3 failed\n…（太长，后面的可能没有留下）$/, "the last line is there, and is not taken away because it might be half a line");
    assert.match(await said("one-line"), /^first line\n…（太长，后面的没有留下）$/, "after the piece that is missing may stand the rest of a secret");
    assert.match(await said("chinese"), /^长+\n…（太长，后面的没有留下）$/);
    assert.doesNotMatch(t.written, /cretsecret|=se|horse|proj-AbC/);
  } finally { await t.close(); }
});

test("a command shows as it runs, under the identity the history keeps", async () => {
  const t = await commandsTurn(own);
  try {
    const seen = (id: string) => t.live.filter(entry => entry.nativeItemId === id).map(entry => [entry.nativeKind, entry.state, entry.exitCode, entry.outputTail]);
    assert.deepEqual(seen("passed"), [["commandExecution", "running", null, undefined], ["commandExecution", "completed", 0, "ok\n[redacted] done"]]);
    assert.deepEqual(seen("slow"), [["commandExecution", "running", null, undefined], ["commandExecution", "completed", 0, "slept"]]);
    assert.deepEqual(seen("served"), [["commandExecution", "running", null, undefined], ["commandExecution", "running", null, undefined]]);
    assert.deepEqual(seen("tested").map(([, state, code]) => [state, code]), [["running", null], ["running", null], ["failed", 4]]);
    for (const entry of t.live) { const kept = t.step(entry.nativeItemId!); assert.equal(entry.id, kept.id); assert.equal(entry.occurredAt, kept.occurredAt); }
    // For the checks, which are told by the whole line: in this process only, and not under a thread, which would put them down to the Codex connection.
    assert.deepEqual(t.events.map(({ method, projectId, sessionId, threadId, turnId, params }) => ({ method, projectId, sessionId, threadId, turnId, item: (params as { item: Record<string, unknown> }).item })).slice(0, 2), [{
      method: "item/started", projectId: t.binding.projectId, sessionId: t.binding.sessionId, threadId: undefined, turnId: t.turn.id,
      item: { type: "commandExecution", id: "passed", command: "API_TOKEN=abc123 npm test", errexit: false, cwd: t.binding.cwd } }, {
      method: "item/completed", projectId: t.binding.projectId, sessionId: t.binding.sessionId, threadId: undefined, turnId: t.turn.id,
      item: { type: "commandExecution", id: "passed", command: "API_TOKEN=abc123 npm test", errexit: false, cwd: t.binding.cwd, exitCode: 0, status: "completed" } }]);
    // The one that goes elsewhere still begins in the Session's directory; where those after it do is not known.
    const began = t.events.map(event => (event.params as { item: { id: string; cwd?: string } }).item), from = began.findIndex(({ id }) => id === "early");
    assert.ok(from > 0); assert.deepEqual(began.filter(({ cwd }, i) => cwd !== (i < from || began[i]!.id !== "tested" ? t.binding.cwd : undefined)), []); assert.deepEqual(began.filter(({ id }) => id === "tested").map(({ cwd }) => cwd), [undefined, undefined]);
    assert.deepEqual(t.events.filter(({ method }) => method === "item/completed").map(event => { const { item } = event.params as { item: { id: string; exitCode: number | null } }; return `${item.id} ${item.exitCode}`; }), ["passed 0", "broke 2", "silent 7",
      "nothing null", "refused null", "denied null", "hooked null", "aborted null", "stopped null", "picture 0", "long 0", "huge 0", "lost 0",
      "short-of-it 1", "more-of-it 1", "chinese-middle 1", "half-quoted 1", "half-key 1", "with-ticks 1", "one-line 1", "chinese 1", "ahead 0", "behind 0", "slow 0", "left null", "early 0", "tested 4"], "one that goes on in the background is not over");
  } finally { await t.close(); }
});

test("no secret of a command is written down, and what was written before is still what the Turn's items are", async () => {
  const t = await commandsTurn(own);
  try {
    assert.doesNotMatch(t.written, /abc123|hunter2|API_KEY=abc/);
    assert.deepEqual(t.items.filter(item => (item as { type: string }).type === "toolCall").slice(0, 2), [{ id: "passed", type: "toolCall", name: "Bash" }, { id: "broke", type: "toolCall", name: "Bash" }]);
    // A call without a command ran nothing.
    assert.deepEqual([t.step("wrong").nativeKind, t.live.filter(entry => entry.nativeItemId === "wrong").map(entry => entry.state)], ["toolCall", ["running", "failed"]]);
  } finally { await t.close(); }
});

for (const [name, scope, commandText] of [["of a seat's commands nothing is kept but that there was one", "project", words],
  ["nor of an own Session's where nothing takes out what is secret", own, null]] as const) test(name, async () => {
  const t = await commandsTurn(scope, commandText);
  try {
    assert.ok(t.steps.length > 10 && t.steps.every(step => step.nativeKind === "toolCall" && step.preview === undefined && step.exitCode === null && step.durationMs === null && !step.detailAvailable));
    assert.deepEqual(t.live.filter(entry => entry.nativeItemId === "broke").map(entry => [entry.nativeKind, entry.state, entry.outputTail]), [["toolCall", "running", undefined], ["toolCall", "failed", undefined]]);
    assert.doesNotMatch(JSON.stringify([t.live, t.steps, t.items, t.written]), /npm|grep|a\.ts|Exit code|last line|slept|failed"?\\n|characters/);
    assert.deepEqual(t.events, []);
  } finally { await t.close(); }
});
