// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The real service with one section of its private configuration wrong: it starts and runs, the rest works, and /health names the section
// (src/configuration-sections.ts). Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { at, connect, mine, ok, origin, projectId, restart, service, serviceLog, tokens, until } from "./own-session-harness.js";

const file = (name: string) => JSON.parse(readFileSync(at(name), "utf8")), right = () => file("right.json");
const put = (content: unknown) => writeFileSync(at("integrations.json"), JSON.stringify(content), { mode: 0o600 });
const configuration = async () => { const reply = await fetch(`${origin}/health`); assert.equal(reply.status, 200); return (await reply.json() as { configuration: unknown }).configuration; };
let words = 0;
/** One own Session from its first word to the end of its Turn. */
const own = async () => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "听开关的", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const { sessionId } = await until("at work", () => ok(`/own-sessions/${id}`), view => view.state === "open" && view.activity === "working" && !!view.sessionId);
  writeFileSync(at("switch/turn"), `完 ${words += 1}`);
  await until("over", () => ok(`/own-sessions/${id}`), view => view.activity === "idle");
  return sessionId as string;
};
const wrong = () => ({ ...right(), repositories: "not this", runtime: { ...right().runtime, grants: "not this" } });
const closed = (repositories: string, grants = repositories) => ({ state: "partly", sections: [{ section: "runtime.grants", state: grants }, { section: "repositories", state: repositories }] });
/** Reads a file of the registered repository, through the section that names it. */
const reads = async () => {
  const path = "src/money.js", commit = execFileSync("git", ["-C", at("app"), "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  return mine("/references/git", { operationId: randomUUID(), referenceId: randomUUID(), repositoryId: "app", path, commit, contentHash: createHash("sha256").update(readFileSync(at(`app/${path}`))).digest("hex") });
};
/** Asks for a Session of the team, which is authorized in `runtime.grants`. */
const team = async () => {
  const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` }, body: JSON.stringify({ type: "runtime.session.reserve",
    projectId, operationId: randomUUID(), sessionId: randomUUID(), roleId: randomUUID(), cwd: at("app"), authorizationScope: "team", sandbox: "danger-full-access", approvalPolicy: "never", model: "gpt-6-sol" }) });
  return { status: reply.status, body: await reply.json() as { code: string; message: string } };
};
/** In a test and not in `before`: the one of the harness, which writes the file, is not waited for by another. */
const prepare = async () => {
  put({ ...file("integrations.json"), repositories: [{ projectId, repositoryId: "app", root: at("app"), allowedPaths: ["src/"] }] });
  writeFileSync(at("right.json"), readFileSync(at("integrations.json"))); await restart();
};

test("wrong while the service runs: an own Session is opened and goes on, what the closed section is for is refused, and what is read only at the start is told as still in use", async () => {
  await prepare(); assert.deepEqual(await configuration(), { state: "ok", sections: [] });
  const { pid } = service(); put(wrong());
  assert.deepEqual(await configuration(), closed("as_started", "closed"));
  await own(); assert.equal(service().pid, pid);
  const read = await reads(); assert.equal(read.status, 200, JSON.stringify(read.body));
  const refused = await team(); assert.deepEqual([refused.status, refused.body.code], [503, "CONFIGURATION_SECTION_CLOSED"]); assert.match(refused.body.message, /runtime\.grants/);
  put(right()); assert.deepEqual([await configuration(), (await team()).status], [{ state: "ok", sections: [] }, 403]); put(wrong());
});

test("wrong at the start: the service starts all the same, own Sessions work, its state is told, and corrected it says what waits for a restart", async () => {
  await restart(); assert.deepEqual(await configuration(), closed("closed"));
  assert.match(serviceLog(), /Private configuration partly: runtime\.grants closed, repositories closed/); assert.doesNotMatch(serviceLog(), /not this/);
  await own();
  assert.equal((await ok("/runtime")).available, true);
  const models = await mine("/runtime/models"); assert.equal(models.status, 503); assert.equal(models.body.code, "CONFIGURATION_SECTION_CLOSED"); assert.match(models.body.message, /runtime\.grants/);
  const read = await reads(); assert.deepEqual([read.status, read.body.code], [503, "CONFIGURATION_SECTION_CLOSED"]); assert.match(read.body.message, /repositories/);
  // A pull request some delivery names: not "nothing is registered", which would send its reader to the wrong place.
  const client = await connect();
  try {
    await client.query("SET session_replication_role=replica"); // the delivery alone, without the task it is of
    await client.query("INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,artifact_revision,content_hash,technical_result,technical_evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'https://github.com/example/app/pull/12','1',$5,'passed','t','t','t',now())",
      [projectId, randomUUID(), randomUUID(), randomUUID(), "a".repeat(64)]);
  } finally { await client.end(); }
  assert.match((await ok("/pull-requests/12")).error, /repositories 这一段写错了.*重启/);
  put(right()); assert.deepEqual(await configuration(), closed("restart"));
  await restart(); assert.deepEqual(await configuration(), { state: "ok", sections: [] }); assert.equal((await mine("/runtime/models")).status, 200);
});

test("where a mistake cannot be kept to its section the file is refused as before, the service runs on, and /health says so", async () => {
  put({ ...right(), runtime: { ...right().runtime, materialCli: "not this" } });
  assert.deepEqual(await configuration(), { state: "refused", sections: [{ section: "runtime.materialCli", state: "wrong" }] });
  put(right()); assert.deepEqual(await configuration(), { state: "ok", sections: [] }); await own();
});
