import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { coordinatorLockQuery, waitForDrained, waitForLockRelease } from "./lib/release-drain.mjs";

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

test("a service that is older than its database is not waited for, but a maintainer is still asked for, and it is said whether the drain is on", async t => {
  const newer = { status: "unavailable", readOnly: { reason: "database_is_newer", migrations: ["218_new"] } };
  let health = newer, drain = { ...status("drained", 0, 0), holding: true, maintainer: true }, asked = [];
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
  assert.deepEqual([kept.code, JSON.parse(kept.out), asked], [0, { drained: true, holding: true, safeToStop: true, readOnly: ["218_new"] }, ["GET /health", "GET /api/instance/drain"]]);
  assert.match(kept.said, /218_new/); assert.doesNotMatch(kept.said, /NOT on/);
  // After a drain that was released the new version starts work at once: that is not called drained, and it is said.
  drain = { ...status("active", 1, 2), holding: false, maintainer: true };
  const open = await start();
  assert.deepEqual([open.code, JSON.parse(open.out)], [0, { drained: false, holding: false, safeToStop: true, readOnly: ["218_new"] }]);
  assert.match(open.said, /active: 1 Run\(s\), 2 message Turn\(s\)/); assert.match(open.said, /the drain is NOT on/);
  // Whoever could not start a drain does not get past it here either.
  drain = { ...drain, maintainer: false };
  for (const refused of [await start(), await start("another"), await start("")]) assert.deepEqual([refused.code, refused.out], [1, ""]);
  // One that cannot write for another reason may take up work again, and one that says nothing that can be read is not known: both are asked as ever.
  for (health of [{ status: "unavailable" }, "<html>"]) {
    const lost = await start();
    assert.deepEqual([lost.code, lost.out, asked], [1, "", ["GET /health", "POST /api/instance/drain"]]); assert.match(lost.said, /it may not write/);
  }
});
