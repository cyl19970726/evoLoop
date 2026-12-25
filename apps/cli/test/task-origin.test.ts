// The CLI's part in "the group that raised a task" (docs/architecture/group-assistant-harness.md §5.7): it says which Session it runs in on every
// request (the Codex thread, else the evoLoop Session the Claude adapter gives it), names the message a created task answers, and reads or sets
// a task's origin.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { runCli } from "../src/application.ts";

const projectId = "00000000-0000-4000-8000-000000000001", taskId = "30000000-0000-4000-8000-000000000001", messageId = "40000000-0000-4000-8000-000000000001";
const thread = "01a2a6f0-dda4-7743-98bc-0afbf10cdb05", session = "20000000-0000-4000-8000-00000000000a";
interface Seen { method: string; path: string; headers: Record<string, string>; body: unknown }
async function invoke(args: string[], more: Record<string, string> = {}, knownMessage = messageId) {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-origin-"));
  const seen: Seen[] = [];
  const fetch = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname, method = init?.method ?? "GET";
    seen.push({ method, path, headers: Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)])), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (path.endsWith("/origin-group") && !path.includes(knownMessage)) return new Response(JSON.stringify({ code: "NOT_FOUND", message: "No group" }), { status: 404, headers: { "content-type": "application/json" } });
    const value = path === "/api/session" ? { principal: { actorId: "lead", projectIds: [projectId] } }
      : path.endsWith("/origin-group") ? { groupId: "50000000-0000-4000-8000-000000000001", label: "一号群", sessionId: session }
      : path === "/api/commands" ? { status: "applied", operationId: (seen.at(-1)!.body as { operationId: string }).operationId }
      : { origin: null, history: [], notices: [] };
    return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  });
  let stdout = "", stderr = "";
  try {
    const code = await runCli(args, { EVOLOOP_TOKEN: "fixture-only", EVOLOOP_PROJECT: projectId, EVOLOOP_API_URL: "http://127.0.0.1:4318", EVOLOOP_STATE_DIR: directory, ...more },
      { stdout: value => { stdout += value; }, stderr: value => { stderr += value; } });
    return { code, stdout, stderr, seen, directory };
  } finally { fetch.mock.restore(); await rm(directory, { recursive: true, force: true }); }
}

test("every request says which Session the caller runs in: the Codex thread first, else the evoLoop Session; nothing without either", async () => {
  const codex = await invoke(["origin", taskId], { CODEX_THREAD_ID: thread, EVOLOOP_SESSION_ID: session });
  assert.equal(codex.code, 0, codex.stderr);
  assert.equal(codex.seen[0]!.headers["x-evoloop-caller-thread"], thread);
  assert.equal(codex.seen[0]!.headers["x-evoloop-caller-session"], undefined);
  const claude = await invoke(["origin", taskId], { EVOLOOP_SESSION_ID: session });
  assert.equal(claude.seen[0]!.headers["x-evoloop-caller-session"], session);
  const human = await invoke(["origin", taskId], { CODEX_THREAD_ID: "not-a-thread" });
  assert.deepEqual([human.seen[0]!.headers["x-evoloop-caller-thread"], human.seen[0]!.headers["x-evoloop-caller-session"]], [undefined, undefined]);
});

test("origin reads a task's origin, or sets it from a message or a Session with a reason that is kept", async () => {
  const read = await invoke(["origin", taskId]);
  assert.deepEqual([read.seen[0]!.method, read.seen[0]!.path], ["GET", `/api/projects/${projectId}/tasks/${taskId}/group-origin`]);
  const set = await invoke(["origin", taskId, "--message", messageId, "--reason", "统筹代登记，补记来源"]);
  assert.equal(set.code, 0, set.stderr);
  assert.deepEqual([set.seen[0]!.method, set.seen[0]!.body], ["PUT", { messageId, reason: "统筹代登记，补记来源" }]);
  const bySession = await invoke(["origin", taskId, "--session", session, "--reason", "核对过是这个群"]);
  assert.deepEqual(bySession.seen[0]!.body, { sessionId: session, reason: "核对过是这个群" });
  for (const args of [["origin", taskId, "--message", messageId], ["origin", taskId, "--message", messageId, "--session", session, "--reason", "x"], ["origin", taskId, "--reason", "x"]]) {
    const refused = await invoke(args);
    assert.notEqual(refused.code, 0, args.join(" "));
    assert.equal(refused.seen.length, 0, "refused before any request");
  }
});

test("command run --for-message names the message a created task answers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-origin-command-"));
  try {
    const file = join(directory, "task.json");
    await writeFile(file, JSON.stringify({ type: "task.create", projectId, operationId: "50000000-0000-4000-8000-000000000001", taskId, title: "给代理开新卡",
      content: "# 给代理开新卡\n\n代理要一张新卡。", acceptance: "代理收到新卡", owner: "dev" }));
    // The fixture's answer is not a full confirmation (the CLI then keeps its receipt): only the request it sent matters here.
    const run = await invoke(["command", "run", file, "--for-message", messageId]);
    assert.equal(run.seen.find(call => call.path.endsWith("/origin-group"))?.path, `/api/projects/${projectId}/messages/${messageId}/origin-group`, "the group is checked first");
    const post = run.seen.find(call => call.path === "/api/commands")!;
    assert.ok(post, run.stderr);
    assert.equal(post.headers["x-evoloop-origin-message"], messageId);
    // No group known for the message: said at once, and no task is created.
    const unknown = await invoke(["command", "run", file, "--for-message", "40000000-0000-4000-8000-000000000999"]);
    assert.notEqual(unknown.code, 0);
    assert.match(unknown.stdout + unknown.stderr, /No group is known for this message/);
    assert.equal(unknown.seen.some(call => call.path === "/api/commands"), false);
    const refused = await invoke(["command", "run", file, "--for-message", "not-a-message"]);
    assert.notEqual(refused.code, 0);
    assert.equal(refused.seen.length, 0, "refused before any request");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
