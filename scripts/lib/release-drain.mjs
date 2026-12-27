// What a release needs from drain mode (docs/architecture/deployment.md §2): start the drain, wait until the instance
// reports it is drained, and after stopping the coordinator wait until its process has really let go of the database
// lock before taking a backup. Pure of I/O details so the timing rules are tested without an instance.
import { randomUUID } from "node:crypto";

/** The coordinator holds this advisory lock for as long as it may write (apps/coordinator/src/lease.ts). */
export const coordinatorLockKey = 731209842;
/** pg_advisory_lock(bigint) shows in pg_locks as classid = high 32 bits, objid = low 32 bits, objsubid = 1. */
export const coordinatorLockQuery = `SELECT pid FROM pg_locks WHERE locktype='advisory' AND classid=${Math.floor(coordinatorLockKey / 2 ** 32)} AND objid=${coordinatorLockKey % 2 ** 32} AND objsubid=1 AND granted`;

export const describe = status => `${status.state}: ${status.inFlight.counts.runs} Run(s), ${status.inFlight.counts.messageTurns} message Turn(s) in flight; ${status.queued.messages} message(s) and ${status.queued.runs} Run(s) queued`;

/**
 * Poll the drain status until it is drained. Never releases the drain itself: on a timeout the instance stays drained-or-
 * draining, so the person releasing it decides. Resolves with the final status, or rejects with the last one.
 */
export async function waitForDrained({ status, sleep, now = Date.now, timeoutMs, pollMs = 5000, log = () => {} }) {
  const deadline = now() + timeoutMs;
  let last;
  for (;;) {
    last = await status();
    if (last.state === "active") throw Object.assign(new Error("The instance is not draining (the drain was released or never started)."), { status: last });
    log(describe(last));
    if (last.state === "drained" && last.safeToStop) return last;
    if (now() >= deadline) throw Object.assign(new Error(`Not drained after ${Math.round(timeoutMs / 1000)}s: ${describe(last)}. The drain is still on; release it with "release-drain release" if the release is called off.`), { status: last });
    await sleep(pollMs);
  }
}

/** Every Run and message Turn in flight by its name, as far as the maintainer is told: at most 50 of each, and none of the owner's own Sessions. */
export function listInFlight({ inFlight: { counts, runs, messageTurns } }) {
  const unnamed = counts.total - runs.length - messageTurns.length;
  return [...runs.map(run => `  Run ${run.runId} (${run.state}): project ${run.projectId}, Task ${run.taskId}, Session ${run.sessionId}`),
    ...messageTurns.map(turn => `  message ${turn.messageId} (${turn.state}): project ${turn.projectId}, Session ${turn.sessionId}`),
    ...(unnamed > 0 ? [`  ${unnamed} more that are not named here: in own Sessions, or past the first 50`] : [])].join("\n");
}

/**
 * A service that found its database newer than itself writes nothing and runs no engine as long as it runs (docs/architecture/deployment.md, 发布脚本的边界), so what is
 * in flight does not end while it is waited for; and it refuses the drain as it does every write, which would keep out the very release that is the way on.
 * Only what it says of itself counts: a service that may not write for another reason can take up work again.
 */
export const readOnlyForGood = health => health?.status === "unavailable" && health?.readOnly?.reason === "database_is_newer" ? health.readOnly.migrations ?? [] : null;

/**
 * Turns the drain on in the database of a service that can only be read, as the service would do it, and records who and why. Only in the database that service
 * reads (`said` is what it said of the drain), and only while nothing else may write there: whoever may takes up work, and is to be asked instead.
 * Resolves with what the service says of it then; the drain is on for the release only once that service sees it.
 */
export async function turnDrainOnInDatabase({ client, said, actorId, reason, record, status }) {
  let committing = false;
  try {
    if ((await client.query("SELECT pg_try_advisory_lock($1) AS held", [coordinatorLockKey])).rows[0].held !== true)
      throw new Error("Stopped: something else that may write is at work on this database (it holds the coordinator lock): another service, a backup or a restore. Start the drain on that service or stop it, or wait for the other to end. Nothing was changed.");
    await client.query("BEGIN");
    const row = (await client.query("SELECT state,version,changed_at FROM instance_drain WHERE singleton FOR UPDATE")).rows[0];
    if (!row || Number(row.version) !== said.version || new Date(row.changed_at).toISOString() !== said.changedAt || row.state !== "active")
      throw new Error("Stopped: the drain in EVOLOOP_DATABASE_URL is not the one the service reads. Either that is another database, or it was changed just now. Nothing was changed.");
    await record(client, { state: "draining", version: said.version + 1, action: "start", actorId, reason: reason.trim(), eventId: randomUUID() });
    committing = true; await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error.message?.startsWith("Stopped: ")) throw error;
    const why = error.message || error.code;
    throw new Error(committing ? `Stopped: the drain was being turned on when the database gave no more answer (${why}). Whether it is on is not known: ask with release-drain.mjs status.` : `Stopped: the drain is not on: ${why}. Nothing was changed.`);
  }
  const now = await status().catch(error => { throw new Error(`Stopped: the drain was turned on in EVOLOOP_DATABASE_URL (version ${said.version + 1}) and is on there now, but the service could not be asked whether it sees it: ${error.message}`); });
  if (now.holding !== true || now.version !== said.version + 1 || now.actorId !== actorId)
    throw Object.assign(new Error(`Stopped: the drain was turned on in EVOLOOP_DATABASE_URL (version ${said.version + 1}), but the service does not see it (${now.state}, version ${now.version}). That is another database, a copy of its own perhaps; it is on there now, and not here.`), { status: now });
  return now;
}

/** Wait until no session holds the coordinator's lock: the port freeing is not enough, the old process may still be closing children. */
export async function waitForLockRelease({ holders, sleep, now = Date.now, timeoutMs, pollMs = 1000, log = () => {} }) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const pids = await holders();
    if (pids.length === 0) return;
    log(`coordinator lock still held by backend ${pids.join(", ")}`);
    if (now() >= deadline) throw new Error(`The coordinator lock is still held by backend ${pids.join(", ")} after ${Math.round(timeoutMs / 1000)}s; do not back up yet.`);
    await sleep(pollMs);
  }
}
