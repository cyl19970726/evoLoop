// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The real service with one section of its private configuration wrong: it starts and runs, the rest works, and /health names the section
// (src/configuration-sections.ts). Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { at, connect, databaseAway, leader, mine, ok, origin, projectId, restart, service, serviceLog, tell, tokens, until, working } from "./own-session-harness.js";

const file = (name: string) => JSON.parse(readFileSync(at(name), "utf8")), right = () => file("right.json");
const put = (content: unknown) => writeFileSync(at("integrations.json"), JSON.stringify(content), { mode: 0o600 });
const configuration = async () => { const reply = await fetch(`${origin}/health`); assert.equal(reply.status, 200); return (await reply.json() as { configuration: unknown }).configuration; };
/** One own Session from its first word to the end of its Turn. */
const own = async () => { const { id } = await working(); tell("完"); await until("over", () => ok(`/own-sessions/${id}`), view => view.activity === "idle"); };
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

test("the identity file is away for a moment: /health goes on naming what was wrong by what the file last said, and the log says so", async () => {
  put({ ...right(), improvementTasks: [{ projectId, senderActorId: "herold" }] });
  const partly = { state: "partly", sections: [{ section: "improvementTasks", state: "partly" }] }, from = serviceLog().length, since = () => serviceLog().slice(from);
  assert.deepEqual(await configuration(), partly);
  renameSync(at("tokens.json"), at("tokens.away"));
  try { assert.deepEqual(await configuration(), partly); assert.deepEqual(await configuration(), partly); }
  finally { renameSync(at("tokens.away"), at("tokens.json")); }
  assert.deepEqual(await configuration(), partly);
  assert.equal(since().split("身份文件没读到，先按上次的（ENOENT）").length, 2, since()); assert.match(since(), /身份文件又读到了/); assert.doesNotMatch(since(), /every section is right again/);
  put(right()); assert.deepEqual(await configuration(), { state: "ok", sections: [] });
});

test("somebody named for 按词找 or for the numbers, and two groups of which nobody can tell who signs: /health says so by itself, and goes on saying it at once while the database is away", async () => {
  const client = await connect();
  try {
    await client.query("SET session_replication_role=replica"); // the groups alone: their Sessions belong to no Role that anybody signs for
    for (const [n, sessionId] of [randomUUID(), randomUUID()].entries()) {
      await client.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
        VALUES($1,$2,$3,'/tmp/group','project','danger-full-access','never','ready',1,$4,$5,$6,'nobody',now(),now())`, [projectId, sessionId, randomUUID(), `thread-${n}`, `native-${n}`, randomUUID()]);
      await client.query(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,session_id,wake,reply_limit_minutes,state,changed_by,registered_by,version,created_at,updated_at)
        VALUES($1,$2,'wechat','wx',$3,$4,'group','agency',$5,$6,'doorbell',30,'paused',$5,$5,1,now(),now())`, [projectId, randomUUID(), `group-${n}@chatroom`, `${n + 1} 号群`, leader, sessionId]);
    }
  } finally { await client.end(); }
  const shutOut = "shut out, as it may speak for several groups: it signs for 0, and for 2 nobody can tell who signs";
  // Named for the numbers alone: it is asked who signs all the same.
  put({ ...right(), numbers: [{ projectId, readerActorIds: ["requirements"] }] }); await restart();
  assert.deepEqual(await until("it was asked who signs", configuration, found => (found as { state: string }).state !== "ok"), { state: "partly", sections: [{ section: "numbers", state: "partly" }] });
  assert.ok(serviceLog().includes(`numbers: 0.readerActorIds.0: ${shutOut}`));
  put({ ...right(), groupHarness: [{ projectId, enabled: true, actorId: "requirements", defect: { owner: "dev" }, findReaderActorIds: [leader] }] }); await restart();
  const partly = { state: "partly", sections: [{ section: "groupHarness", state: "partly" }] };
  assert.deepEqual(await until("it was asked who signs", configuration, found => (found as { state: string }).state !== "ok"), partly);
  assert.ok(serviceLog().includes(`groupHarness: 0.findReaderActorIds.0: ${shutOut}`));
  await databaseAway(0, async () => {
    // It may not write then, which is another matter and its status says so.
    const began = Date.now(), { configuration, loops } = await (await fetch(`${origin}/health`)).json() as { configuration: unknown; loops: Record<string, { lastRunAt: string | null }> };
    assert.deepEqual(configuration, partly); assert.ok(loops.groupSigners?.lastRunAt, "when it was asked last is told"); assert.ok(Date.now() - began < 2000, "it does not wait for the database");
  });
  assert.doesNotMatch(serviceLog().slice(serviceLog().lastIndexOf("shut out")), /every section is right again/);
});
