import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { coordinatorLockQuery, listInFlight, turnDrainOnInDatabase, waitForDrained, waitForLockRelease } from "./lib/release-drain.mjs";

const status = (state, runs, turns) => ({ state, safeToStop: state === "drained", inFlight: { counts: { runs, messageTurns: turns, total: runs + turns } }, queued: { messages: 8, runs: 0 } });

test("waiting for the drain returns only once the instance reports drained, never releases it, and gives up with the state it saw", async () => {
  let clock = 0; const seen = []; const sleeps = [];
  const sequence = [status("draining", 3, 2), status("draining", 1, 0), status("drained", 0, 0)];
  const done = await waitForDrained({ status: async () => sequence.shift(), sleep: async ms => { sleeps.push(ms); clock += ms; }, now: () => clock, timeoutMs: 60_000, pollMs: 5000, log: line => seen.push(line) });
  assert.equal(done.safeToStop, true);
  assert.deepEqual(sleeps, [5000, 5000], "polls until drained, no longer");
  assert.match(seen[0], /draining: 3 Run\(s\), 2 message Turn\(s\) in flight; 8 message\(s\) and 0 Run\(s\) queued/);
  clock = 0;
  await assert.rejects(waitForDrained({ status: async () => status("draining", 2, 1), sleep: async ms => { clock += ms; }, now: () => clock, timeoutMs: 20_000, pollMs: 5000 }),
    error => /Not drained after 20s: draining: 2 Run\(s\), 1 message Turn\(s\)/.test(error.message) && /still on/.test(error.message) && error.status.state === "draining");
  await assert.rejects(waitForDrained({ status: async () => status("active", 0, 0), sleep: async () => {}, timeoutMs: 1000 }), /not draining/);
});

test("after the stop, the backup waits for the coordinator's database lock to be really released, not just the port", async () => {
  let clock = 0; const seen = [];
  const answers = [[4242], [4242], []];
  await waitForLockRelease({ holders: async () => answers.shift(), sleep: async ms => { clock += ms; }, now: () => clock, timeoutMs: 30_000, log: line => seen.push(line) });
  assert.equal(answers.length, 0);
  assert.match(seen[0], /still held by backend 4242/);
  clock = 0;
  await assert.rejects(waitForLockRelease({ holders: async () => [4242], sleep: async ms => { clock += ms; }, now: () => clock, timeoutMs: 5000, pollMs: 1000 }), /still held by backend 4242 after 5s; do not back up yet/);
  assert.match(coordinatorLockQuery, /classid=0 AND objid=731209842 AND objsubid=1/, "the same key the coordinator takes in lease.ts");
});

test("what is in flight is named as far as the maintainer is told, and what is not named is counted", () => {
  const run = { projectId: "p", runId: "r", taskId: "t", sessionId: "s", state: "running" }, turn = { projectId: "p", messageId: "m", sessionId: "s", state: "unknown" };
  assert.equal(listInFlight({ inFlight: { counts: { runs: 1, messageTurns: 2, total: 3 }, runs: [run], messageTurns: [turn] } }),
    "  Run r (running): project p, Task t, Session s\n  message m (unknown): project p, Session s\n  1 more that are not named here: in own Sessions, or past the first 50");
  assert.equal(listInFlight({ inFlight: { counts: { runs: 0, messageTurns: 1, total: 1 }, runs: [], messageTurns: [turn] } }), "  message m (unknown): project p, Session s");
});

// Against real databases: tests/integration/release-drain-older-service.test.ts.
test("turned on in the database, and the service gone when it is asked whether it sees it: it stops, and says the drain is on there", async () => {
  const asked = [], said = { version: 4, changedAt: "2026-12-26T00:00:00.000Z" };
  const client = { query: async sql => { asked.push(sql.split(" ")[0]); return { rows: [{ held: true, state: "active", version: "4", changed_at: new Date(said.changedAt) }] }; } };
  await assert.rejects(turnDrainOnInDatabase({ client, said, actorId: "maintainer", reason: "a release", record: async () => { asked.push("record"); }, status: async () => { throw new Error("connection refused"); } }),
    /version 5\) and is on there now, but the service could not be asked[^]*connection refused/);
  assert.deepEqual(asked, ["SELECT", "BEGIN", "SELECT", "record", "COMMIT"]);
});

test("a service that is older than its database is not waited for: the release goes on for a maintainer, with the drain on and nothing in flight", async t => {
  const newer = { status: "unavailable", readOnly: { reason: "database_is_newer", migrations: ["218_new"] } };
  const drained = { ...status("drained", 0, 0), holding: true, maintainer: true };
  let health = newer, drain = drained, asked = [];
  const server = createServer((request, reply) => {
    asked.push(`${request.method} ${request.url}`);
    const answer = request.url === "/health" ? health : request.method === "GET" && request.headers.authorization === "Bearer stand-in" ? drain : null;
    reply.writeHead(request.url === "/health" || !answer ? 503 : 200, { "content-type": "application/json" });
    reply.end(typeof answer === "string" ? answer : JSON.stringify(answer ?? { message: "it may not write" }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done)); t.after(() => server.close());
  const start = (token = "stand-in") => new Promise(done => {
    asked = [];
    const child = spawn(process.execPath, [fileURLToPath(new URL("./release-drain.mjs", import.meta.url)), "start", "--reason", "a release"],
      { env: { PATH: process.env.PATH, EVOLOOP_API_URL: `http://127.0.0.1:${server.address().port}`, ...(token ? { EVOLOOP_TOKEN: token } : {}) } });
    let out = "", said = ""; child.stdout.on("data", chunk => { out += chunk; }); child.stderr.on("data", chunk => { said += chunk; });
    child.on("close", code => done({ code, out, said }));
  });
  const kept = await start();
  assert.deepEqual([kept.code, JSON.parse(kept.out), asked], [0, { drained: true, safeToStop: true, queued: { messages: 8, runs: 0 }, turnedOn: false, readOnly: ["218_new"] }, ["GET /health", "GET /api/instance/drain"]]);
  assert.match(kept.said, /218_new/);
  // Whoever could not start a drain does not get past it here either, and neither does an answer that does not fit together.
  const refused = async (word, answer, token) => { drain = answer; const run = await start(token); assert.ok(run.code > 0, run.said); assert.equal(run.out, ""); assert.match(run.said, word); };
  await refused(/Only an instance maintainer/, { ...drained, maintainer: false });
  await refused(/it may not write/, drained, "another"); await refused(/EVOLOOP_TOKEN/, drained, "");
  await refused(/Stopped: nothing here brings to its end.*\n {2}2 more/, { ...drained, state: "draining", safeToStop: false, inFlight: { counts: { runs: 0, messageTurns: 2, total: 2 }, runs: [], messageTurns: [] } });
  await refused(/Not drained/, { ...drained, safeToStop: false });
  // One that cannot write for another reason may take up work again, and one that says nothing that can be read is not known: both are asked as ever.
  for (health of [{ status: "unavailable" }, "<html>"]) {
    const lost = await start();
    assert.deepEqual([lost.code, lost.out, asked], [1, "", ["GET /health", "POST /api/instance/drain"]]); assert.match(lost.said, /it may not write/);
  }
});
