// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The running service loses the lock that makes it the one writer, and gets it back without ending: the Turn its engine runs goes on, and
// nothing the engine said meanwhile is missing. Only when somebody else was the writer meanwhile does it end. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect as dial } from "node:net";
import { test, type TestContext } from "node:test";
import { connect, databaseAway, ending, mine, ok, origin, projectId, restart, rows, says, service, serviceLog, tell, tokens, until, used, wait, working } from "./own-session-harness.js";

const LOCK = 731209842, LOST = "写资格丢了", BACK = "写资格拿回来了";
const holders = async () => (await rows<{ pid: number }>(`SELECT pid FROM pg_locks WHERE locktype='advisory' AND objid=${LOCK} AND granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)).map(row => row.pid);
/** Ends the one connection that has the lock, and no other. */
const cut = async () => { const [pid] = await holders(); assert.ok(pid); await rows("SELECT pg_terminate_backend($1)", [pid]); };
const health = async () => (await fetch(`${origin}/health`)).status;
const said = (words: string) => serviceLog().split(words).length - 1;
const seen = (sessionId: string) => ok(`/runtime/sessions/${sessionId}/observation`);
const back = async (since: number, within = 5000) => { while (await health() !== 200) { assert.ok(Date.now() - since < within, `not back after ${within} ms:\n${serviceLog().slice(-1500)}`); await wait(50); } };
/**
 * Something of the service's is in the middle of a transaction, and stays there: it asks for a table that is kept from it. One table only: with a
 * second one to wait for while the first is held, this and a transaction that has the second already would wait for each other.
 */
const halfWay = async (t: TestContext) => {
  const client = await connect(); client.on("error", () => {}); t.after(() => client.end().catch(() => {}));
  await client.query("BEGIN"); await client.query("LOCK TABLE runtime_session IN ACCESS EXCLUSIVE MODE");
  await until("held up", () => rows("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND wait_event='relation' AND xact_start IS NOT NULL"), found => found.length > 0);
};
/** Asks for the lock like another service: it waits for it in line, and has it the moment it is free. */
const another = async (t: TestContext) => {
  const client = await connect(); let open = true; client.on("error", () => {}); const end = async () => { if (open) { open = false; await client.end(); } }; t.after(end);
  const [{ pid }] = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows as [{ pid: number }], has = client.query(`SELECT pg_advisory_lock(${LOCK})`);
  await until("in line", () => rows(`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=${LOCK} AND NOT granted AND pid=${pid}`), found => found.length === 1);
  return { client, has, end };
};

test("the connection with the lock ends: writer again within five seconds, the same process, and the Turn under way goes on to its end", async () => {
  const one = await working(), { pid } = service(), lost = said(LOST), again = said(BACK), since = Date.now();
  await cut(); await until("it is noticed", async () => said(LOST), n => n === lost + 1); await back(since); assert.equal(service().pid, pid); assert.equal(service().exitCode, null);
  assert.equal((await ok(`/own-sessions/${one.id}`)).activity, "working"); tell("完");
  await until("over", () => seen(one.sessionId), view => view.currentTurn?.status === "completed" && view.freshness === "live"); await until("all it used", () => used(one.sessionId), n => n === 2000);
  assert.deepEqual([said(LOST), said(BACK)], [lost + 1, again + 1]);
});

test("the whole database goes away in the middle of a transaction, for two seconds, and the Turn ends meanwhile: seen as ended afterwards, with all it used", async t => {
  const one = await working(), { pid } = service(), again = said(BACK); await halfWay(t);
  await databaseAway(2000, async () => { tell("用"); await until("it heard that", async () => says(), n => n === 2000); tell("完"); });
  await back(Date.now()); assert.equal(service().pid, pid); assert.equal(said(BACK), again + 1);
  await until("over", () => seen(one.sessionId), view => view.currentTurn?.status === "completed" && view.freshness === "live"); await until("all it used", () => used(one.sessionId), n => n === 3000);
  await until("nothing is under way", () => ok(`/own-sessions/${one.id}`), view => view.activity === "idle");
});

test("the engine ends in the same seconds: what it used is counted, and the next one is listened to", async () => {
  const one = await working(), { pid } = service();
  await databaseAway(1500, async () => { await wait(200); tell("断"); }); await back(Date.now());
  await until("all it used", () => used(one.sessionId), n => n === 2000);
  await until("the next one is there", () => ok("/runtime"), view => view.available === true);
  // How it ended is on record, and that record did not keep it from being replaced.
  assert.ok((await rows("SELECT 1 FROM runtime_record_event WHERE kind='native.childDiagnostic' AND detail LIKE '%\"exitObserved\":true%'")).length);
  const next = await working(); tell("完");
  await until("over", () => seen(next.sessionId), view => view.currentTurn?.status === "completed" && view.freshness === "live"); await until("all it used", () => used(next.sessionId), n => n === 2000);
  assert.equal(await used(one.sessionId), 2000); assert.equal(service().pid, pid);
});

test("somebody else has the lock for three seconds and writes nothing: read only meanwhile, said to whoever is connected, and then as before", async t => {
  const { pid } = service(), other = await another(t), stop = new AbortController(), heard: boolean[] = []; t.after(() => stop.abort());
  const stream = await fetch(`${origin}/api/projects/${projectId}/events/stream`, { headers: { authorization: `Bearer ${tokens.owner}` }, signal: stop.signal });
  void (async () => { for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) for (const [, can] of chunk.matchAll(/"writable":(true|false)/g)) heard.push(can === "true"); })().catch(() => {});
  await until("connected", async () => heard.length, n => n === 1); assert.deepEqual(heard, [true]);
  await cut(); await other.has; await until("read only", health, status => status === 503);
  const body = await (await fetch(`${origin}/health`)).json() as { status: string }; assert.equal(body.status, "unavailable");
  const refused = await mine("/own-sessions", { operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text: "你好", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  assert.equal(refused.status, 503); assert.equal(refused.body.message, "服务现在只能看，不能写。正在自己恢复，过一会儿再试。"); await ok("/own-sessions");
  await wait(3000); assert.equal(await health(), 503); assert.equal(heard[1], false); await other.end();
  await back(Date.now(), 7000); await until("said", async () => heard.at(-1), can => can === true); assert.deepEqual(heard.filter((can, n) => can !== heard[n - 1]), [true, false, true]); assert.equal(service().pid, pid);
});

test("a question stays on its owner's list while the service cannot write, no answer is taken meanwhile, and afterwards it is answered", async t => {
  const id = randomUUID(), { pid } = service(), other = await another(t);
  const asked = async () => ((await ok("/decisions-for-me")).sessionQuestions ?? []).filter((item: { sessionId: string }) => item.sessionId === sessionId);
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "让我选", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const { sessionId } = await until("open", () => ok(`/own-sessions/${id}`), view => view.state === "open" && !!view.sessionId);
  const [question] = await until("it asks", asked, found => found.length === 1);
  await cut(); await other.has; await until("read only", health, status => status === 503);
  assert.deepEqual((await asked()).map((item: { id: string }) => item.id), [question.id]);
  const answer = async () => { const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
    body: JSON.stringify({ type: "session.input.reply", projectId, operationId: randomUUID(), inputRequestId: question.id, expectedVersion: question.version, answers: { [question.questions[0].id]: ["页面顶部"] } }) });
    return { status: reply.status, body: await reply.json() as { status?: string } }; };
  assert.equal((await answer()).status, 503);
  await other.end(); await back(Date.now(), 7000); assert.equal(service().pid, pid);
  assert.deepEqual((await asked()).map((item: { id: string }) => item.id), [question.id]);
  assert.equal((await answer()).body.status, "applied");
  await until("it goes on to its end", () => ok(`/own-sessions/${id}`), view => view.activity === "idle"); assert.deepEqual(await asked(), []);
});

for (const stuck of [false, true]) test(`somebody else became the writer: the service ends within 20 seconds${stuck ? ", also when something keeps it from stopping" : ""}, and writes nothing more`, async t => {
  await working(); const other = await another(t), ended = once(ending(), "exit") as Promise<[number | null]>;
  // A request that never gets to its end keeps the web server from closing.
  if (stuck) { const { port, hostname } = new URL(origin), half = dial(Number(port), hostname); half.on("error", () => {}); t.after(() => half.destroy()); await once(half, "connect"); half.write(`POST /api/commands HTTP/1.1\r\nhost: a\r\nauthorization: Bearer ${tokens.owner}\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n{`); await wait(100); }
  const since = Date.now(); await cut(); await other.has;
  const [{ xid }] = (await other.client.query<{ xid: string }>("UPDATE coordinator_lease_epoch SET nonce=$1, acquired_at=now() RETURNING pg_current_xact_id()::text AS xid", [randomUUID()])).rows as [{ xid: string }];
  tell("用"); const [code] = await Promise.race([ended, wait(25_000).then(() => { throw new Error(`still there:\n${serviceLog().slice(-1500)}`); })]);
  assert.notEqual(code, 0); assert.notEqual(code, null); const took = Date.now() - since; assert.ok(stuck ? took > 19_000 && took < 23_000 : took < 15_000, `it took ${took} ms:\n${serviceLog().slice(-1500)}`);
  assert.match(serviceLog(), /写资格拿不回来：这期间别的服务当过写的人/); const late = serviceLog().indexOf("20 秒还没停干净"); assert.equal(late > 0, stuck);
  // Its engine does not wait for what keeps the service: the next one starts its own.
  if (stuck) assert.ok(serviceLog().slice(serviceLog().lastIndexOf("写资格拿不回来"), late).includes("Codex child ended"), serviceLog().slice(-1500));
  // Whatever was written later than the new writer's number was written by somebody who might not.
  const tables = await rows<{ name: string }>("SELECT format('%I.%I', schemaname, relname) AS name FROM pg_stat_user_tables");
  assert.ok(tables.length > 50);
  for (const { name } of tables) assert.deepEqual(await rows(`SELECT '${name}' AS written, count(*)::int AS n FROM ${name} WHERE xmin::text::bigint > ${xid}::bigint`), [{ written: name, n: 0 }]);
  await other.end(); await restart(); assert.equal(await health(), 200);
});

test("told to stop while it is getting the lock back: it stops as usual, and nobody has the lock", async t => {
  await working(); const other = await another(t); await cut(); await other.has; await until("read only", health, status => status === 503); await wait(700);
  const from = serviceLog().length, ended = once(ending(), "exit") as Promise<[number | null, string | null]>, since = Date.now(); service().kill("SIGTERM");
  assert.deepEqual((await Promise.race([ended, wait(12_000).then(() => { throw new Error(`still there:\n${serviceLog().slice(-1500)}`); })])), [0, null]); assert.ok(Date.now() - since < 10_000);
  assert.doesNotMatch(serviceLog().slice(from), /did not stop cleanly/); await other.end(); await until("free", holders, found => !found.length);
  await restart(); assert.equal(await health(), 200);
});
