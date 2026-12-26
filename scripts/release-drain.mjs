#!/usr/bin/env node
// Release helper around drain mode (docs/architecture/deployment.md §2). Credentials come from the environment, never from arguments:
//   EVOLOOP_API_URL   coordinator origin (default http://127.0.0.1:4318)
//   EVOLOOP_TOKEN     a maintainer credential
//   EVOLOOP_DATABASE_URL   for wait-stopped (reads pg_locks), and for start where the service can only be read (writes the drain)
//
//   node scripts/release-drain.mjs start --reason "release 0dd0baa" [--timeout-minutes 120]
//        starts the drain and waits until the instance reports it is drained; exits 0 only then. A service that can only be read because
//        its database is newer than it is cannot turn it on: it is turned on in the database, and what is in flight is named, not waited for
//   node scripts/release-drain.mjs status
//   node scripts/release-drain.mjs wait-stopped [--timeout-seconds 120]
//        after stopping the coordinator: waits until its database lock is really released (then back up)
//   node scripts/release-drain.mjs release --reason "release done"
import { setTimeout as sleep } from "node:timers/promises";
import { coordinatorLockQuery, describe, listInFlight, readOnlyForGood, turnDrainOnInDatabase, waitForDrained, waitForLockRelease } from "./lib/release-drain.mjs";

const [command, ...rest] = process.argv.slice(2);
const option = name => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const origin = (process.env.EVOLOOP_API_URL || "http://127.0.0.1:4318").replace(/\/$/, "");
const log = text => process.stderr.write(`${text}\n`);
const call = async (method, path, body) => {
  if (!process.env.EVOLOOP_TOKEN) throw new Error("Set EVOLOOP_TOKEN (a maintainer credential) in the environment.");
  const response = await fetch(`${origin}${path}`, { method, headers: { authorization: `Bearer ${process.env.EVOLOOP_TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text();
  const value = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${value?.message ?? text}`);
  return value;
};
const status = () => call("GET", "/api/instance/drain");
const connect = async (url, options) => {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000, ...options });
  client.on("error", () => undefined); // a connection lost between two queries: the next one says so
  await client.connect();
  return client;
};
/** For a service that can only be read. Resolves with what that service says once it is on. */
const turnOnFor = async (said, reason) => {
  const url = process.env.EVOLOOP_DATABASE_URL;
  if (!url) throw new Error("The drain is not on, and a service that can only be read cannot turn it on. Set EVOLOOP_DATABASE_URL (the database of that service, with the right to write) in the environment: it is then turned on there.");
  const { actorId } = (await call("GET", "/api/session")).principal, { recordInstanceDrainChange } = await import("@evoloop/adapter-postgres/instance-drain");
  // Where a name has two addresses and neither answers, the error has a code and no words.
  const client = await connect(url, { lock_timeout: 5000 }).catch(error => { throw new Error(`The drain is not on: the database in EVOLOOP_DATABASE_URL could not be reached (${error.message || error.code}).`); });
  try { return await turnDrainOnInDatabase({ client, said, actorId, reason, record: recordInstanceDrainChange, status }); } finally { await client.end(); }
};

try {
  if (command === "status") process.stdout.write(`${JSON.stringify(await status(), null, 2)}\n`);
  else if (command === "start") {
    const reason = option("reason");
    if (!reason?.trim()) throw new Error("start requires --reason TEXT");
    const newer = readOnlyForGood(await fetch(`${origin}/health`).then(reply => reply.json()).catch(() => null));
    if (newer) {
      // Whoever goes on is asked for the same as whoever starts a drain: anybody can answer /health, and it may be another service than the one meant.
      let now = await status();
      if (now.maintainer !== true) throw new Error("Only an instance maintainer may go on with a release here.");
      log(`the running service is older than its database (${newer.join(", ")}), writes nothing and runs no engine. ${describe(now)}`);
      // On before anything else, also where it stops for what is in flight: whatever is installed next then takes up nothing by itself.
      const turnedOn = !now.holding, busy = status => status.inFlight.counts.total !== 0;
      let notOn = null;
      if (turnedOn) try { now = await turnOnFor(now, reason); log("drain started, in the database"); } catch (error) { if (!busy(now)) throw error; notOn = error.message || "it could not be turned on"; }
      if (busy(now)) throw Object.assign(new Error(`Stopped: nothing here brings to its end what is still in flight, so it is not waited for. Somebody has to decide what becomes of it (docs/architecture/deployment.md §2):\n${listInFlight(now)}\n${notOn !== null ? `The drain: ${notOn}` : "The drain is on, and stays on."}`), { status: now });
      if (now.state !== "drained" || now.safeToStop !== true) throw Object.assign(new Error(`Not drained: ${describe(now)}.`), { status: now });
      process.stdout.write(`${JSON.stringify({ drained: true, safeToStop: true, queued: now.queued, turnedOn, readOnly: newer }, null, 2)}\n`);
    } else {
      const started = await call("POST", "/api/instance/drain", { action: "start", reason });
      log(started.changed ? "drain started" : "already draining");
      const final = await waitForDrained({ status, sleep, timeoutMs: Number(option("timeout-minutes") ?? 120) * 60_000, log });
      process.stdout.write(`${JSON.stringify({ drained: true, safeToStop: final.safeToStop, queued: final.queued }, null, 2)}\n`);
    }
  } else if (command === "release") {
    const reason = option("reason");
    if (!reason?.trim()) throw new Error("release requires --reason TEXT");
    const released = await call("POST", "/api/instance/drain", { action: "release", reason });
    process.stdout.write(`${JSON.stringify({ changed: released.changed, state: released.status.state, queued: released.status.queued }, null, 2)}\n`);
  } else if (command === "wait-stopped") {
    const url = process.env.EVOLOOP_DATABASE_URL;
    if (!url) throw new Error("Set EVOLOOP_DATABASE_URL (read access to pg_locks) in the environment.");
    const client = await connect(url);
    try { await waitForLockRelease({ holders: async () => (await client.query(coordinatorLockQuery)).rows.map(row => row.pid), sleep, timeoutMs: Number(option("timeout-seconds") ?? 120) * 1000, log }); }
    finally { await client.end(); }
    process.stdout.write(`${JSON.stringify({ lockReleased: true })}\n`);
  } else throw new Error("Use start --reason TEXT | status | wait-stopped | release --reason TEXT");
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = error.status ? 2 : 1;
}
