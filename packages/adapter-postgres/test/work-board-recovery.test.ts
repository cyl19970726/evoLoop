import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { WorkBoardMetrics } from "@evoloop/contracts/work-board";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { headSeq, readSchedEvents, readWorkBoard, readWorkBoardFirstProcessedMessages, readWorkBoardRecovery, readWorkBoardRecoveryDecision, readWorkBoardWaitingMessages } from "../src/work-board.ts";
import { buildServer } from "../../../apps/coordinator/src/server.ts";
import { SchedEventHub } from "../../../apps/coordinator/src/work-board/hub.ts";
import { computeRecoveryBlocking } from "../../../apps/coordinator/src/work-board/recovery-metrics.ts";

const url = process.env.TEST_DATABASE_URL!;
const schema = `el_board_recovery_${randomUUID().replaceAll("-", "")}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const projectId = randomUUID(), otherProjectId = randomUUID();
const time = (s: number) => new Date(Date.UTC(2026, 10, 12, 0, 0, s)).toISOString();

before(() => migrate(url, schema));
after(async () => {
  await pool.end();
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
  finally { await admin.end(); }
});

async function session(project: string, id = randomUUID()) {
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,
    state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/fixture','project','danger-full-access','never','ready',1,$4,$4,$5,'fixture',$6,$6)`,
  [project, id, randomUUID(), randomUUID(), randomUUID(), time(0)]);
  return id;
}

async function failure(project: string, id: string, cause: string, at: number, kind = "message.failed", next = "failed") {
  const run = kind === "task.run_ended";
  const { rows: [row] } = await pool.query(`INSERT INTO sched_event(project_id,session_id,at,category,kind,subject_kind,subject_id,prior_state,new_state)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING seq`,
  [project, id, time(at), run ? "task" : "message", kind, run ? "run" : "message", cause, run ? "running" : "processing", next]);
  return Number(row.seq);
}

async function recovery(id: string, cause: string, at: number, version: number, kind = "resume") {
  const decision = randomUUID();
  await pool.query(`INSERT INTO session_recovery_decision(project_id,decision_id,session_id,kind,expected_gate_version,
    cause_id,actor_id,reason,evidence_ref,created_at)
    VALUES($1,$2,$3,$4,$5,$6,'reviewer','private reason','private evidence',$7)`,
  [projectId, decision, id, kind, version, cause, time(at)]);
  return decision;
}

test("recovery evidence survives a cross-window read, uses the correct Session and cause, and exposes missing starts", async () => {
  await pool.query(`INSERT INTO project(project_id,title,created_at) VALUES($1,'Fixture',$3),($2,'Other',$3)`, [projectId, otherProjectId, time(0)]);
  const a = await session(projectId), b = await session(projectId), live = await session(projectId), unproved = await session(projectId);
  await session(otherProjectId, a);
  const aCause = randomUUID(), bCause = randomUUID(), liveCause = randomUUID(), unprovedCause = randomUUID();
  const first = await failure(projectId, a, aCause, 4, "message.unknown", "unknown");
  await failure(projectId, a, aCause, 5);
  const aDecision = await recovery(a, aCause, 17, 2);
  // The same cause ID after a previous recovery still needs a new failing transition.
  const noNewStart = await recovery(a, aCause, 27, 4);
  const run = await failure(projectId, b, bCause, 12, "task.run_ended", "interrupted");
  const afterWindow = await recovery(b, bCause, 40, 2, "retry_failed");
  await failure(otherProjectId, a, aCause, 1);
  await failure(projectId, b, unprovedCause, 14);
  await failure(projectId, unproved, unprovedCause, 15, "task.run_ended", "completed");
  const noStart = await recovery(unproved, unprovedCause, 23, 2);
  await failure(projectId, unproved, randomUUID(), 18); // A failure with neither a recovery nor a blocked gate is not proof.
  await pool.query(`UPDATE session_recovery_gate SET phase='blocked',cause_kind='execution_profile',cause_id=$3,
    version=version+1,updated_at=$4 WHERE project_id=$1 AND session_id=$2`, [projectId, live, liveCause, time(22)]);

  const { episodes, truncated } = await readWorkBoardRecovery(pool, projectId, time(10), time(30));
  const result = computeRecoveryBlocking(episodes, time(10), time(30), truncated);
  const closed = result.intervals.find(row => row.recovery?.id === aDecision)!;
  assert.deepEqual(closed.start, { kind: "event", seq: first, at: time(4) });
  assert.equal(closed.seconds, 7);
  assert.equal(closed.waitingAtEnd, false);
  const crossing = result.intervals.find(row => row.recovery?.id === afterWindow)!;
  assert.deepEqual(crossing.start, { kind: "event", seq: run, at: time(12) });
  assert.equal(crossing.seconds, 18);
  assert.equal(crossing.waitingAtEnd, true);
  const waiting = result.intervals.find(row => row.sessionId === live)!;
  assert.equal(waiting.start.kind, "gate");
  assert.equal(waiting.start.at, time(22));
  assert.equal(waiting.recovery, null);
  assert.equal(waiting.waitingAtEnd, true);
  assert.equal(waiting.seconds, 8);
  assert.deepEqual(result.missingStarts.map(row => row.recovery?.id).sort(), [noNewStart, noStart].sort());
  assert.deepEqual([result.sessionSeconds, result.unionSeconds, result.peakSessions], [33, 20, 2]);
  assert.equal(result.truncated, false);
  const original = await readSchedEvents(pool, projectId, { after: first - 1, limit: 1 });
  assert.equal(original.items[0]?.seq, first);
  assert.equal(original.items[0]?.subject.id, aCause);
  const decision = await readWorkBoardRecoveryDecision(pool, projectId, aDecision);
  assert.deepEqual(decision, closed.recovery);
  assert.doesNotMatch(JSON.stringify(decision), /private/);
  assert.equal(await readWorkBoardRecoveryDecision(pool, otherProjectId, aDecision), null);

  const missingOnly = await readWorkBoardRecovery(pool, projectId, time(27), time(28));
  const onlyMissing = computeRecoveryBlocking(missingOnly.episodes.filter(row => row.sessionId === a), time(27), time(28), false);
  assert.equal(onlyMissing.sessionSeconds, null);
  assert.equal(onlyMissing.unionSeconds, null);
  assert.equal(onlyMissing.peakSessions, null);
});

test("closed Sessions stop contributing at confirmed closure, including historical and missing endpoints", async () => {
  const closedBefore = await session(projectId);
  const closedWithin = await session(projectId);
  const legacyClosed = await session(projectId);
  const unknownClose = await session(projectId);
  const recovered = await session(projectId);
  const closing = await session(projectId);
  const cases = [closedBefore, closedWithin, legacyClosed, unknownClose, recovered, closing];
  async function blocked(id: string, at: number) {
    const cause = randomUUID();
    const seq = await failure(projectId, id, cause, at);
    await pool.query(`UPDATE session_recovery_gate SET phase='blocked',cause_kind='message',cause_id=$3,
      blocked_since=$4,version=version+1,updated_at=$4 WHERE project_id=$1 AND session_id=$2`, [projectId, id, cause, time(at)]);
    return { cause, seq };
  }
  async function close(id: string, at: number, proven: boolean) {
    const operationId = randomUUID();
    await pool.query(`UPDATE runtime_session SET state='closed',version=version+1,
      close_operation_id=$3,close_verified_at=$4,updated_at=$5 WHERE project_id=$1 AND session_id=$2`,
      [projectId, id, proven ? operationId : null, proven ? time(at) : null, time(at)]);
    return operationId;
  }
  await blocked(closedBefore, 3);
  await close(closedBefore, 8, true);
  const within = await blocked(closedWithin, 6);
  const operationId = await close(closedWithin, 18, true);
  const verifiedEventId = randomUUID();
  await pool.query(`INSERT INTO runtime_record_event(project_id,event_id,session_id,kind,detail,actor_id,created_at)
    VALUES($1,$2,$3,'session.closed','confirmed','runtime-coordinator',$4)`, [projectId, verifiedEventId, closedWithin, time(19)]);
  // A legacy row can have a confirmed close event even if the dedicated timestamp was not saved.
  await blocked(legacyClosed, 8);
  await close(legacyClosed, 20, false);
  const eventId = randomUUID();
  await pool.query(`INSERT INTO runtime_record_event(project_id,event_id,session_id,kind,detail,actor_id,created_at)
    VALUES($1,$2,$3,'session.closed','private close detail','runtime-coordinator',$4)`, [projectId, eventId, legacyClosed, time(21)]);
  await blocked(unknownClose, 7);
  await close(unknownClose, 16, false);
  // Neither a close request nor an event for a same-ID Session in another project supplies a confirmed endpoint.
  await session(otherProjectId, unknownClose);
  await pool.query(`INSERT INTO runtime_record_event(project_id,event_id,session_id,kind,detail,actor_id,created_at)
    VALUES($1,$2,$3,'session.closeRequested','request only','reviewer',$4),
      ($5,$6,$3,'session.closed','other project','runtime-coordinator',$4)`,
    [projectId, randomUUID(), unknownClose, time(15), otherProjectId, randomUUID()]);
  // A recovered episode must remain readable after this Session closes.
  const recoveredCause = randomUUID();
  await failure(projectId, recovered, recoveredCause, 9);
  const recoveryId = await recovery(recovered, recoveredCause, 12, 2);
  await close(recovered, 16, true);
  await blocked(closing, 29);
  await pool.query(`UPDATE runtime_session SET state='closing',version=version+1,close_operation_id=$3,updated_at=$4
    WHERE project_id=$1 AND session_id=$2`, [projectId, closing, randomUUID(), time(29)]);

  async function read(from: number, to: number, sessionIds = cases) {
    const result = await readWorkBoardRecovery(pool, projectId, time(from), time(to));
    return computeRecoveryBlocking(result.episodes.filter(row => sessionIds.includes(row.sessionId)), time(from), time(to), result.truncated);
  }
  const result = await read(10, 30);
  const ended = result.intervals.find(row => row.sessionId === closedWithin)!;
  assert.deepEqual(ended.start, { kind: "event", at: time(6), seq: within.seq });
  assert.equal(ended.to, time(18));
  assert.equal(ended.seconds, 8);
  assert.equal(ended.waitingAtEnd, false);
  assert.equal(ended.closure?.operationId, operationId);
  assert.equal(ended.closure?.eventId, verifiedEventId);
  assert.equal(ended.closure?.at, time(18));
  assert.equal(ended.recovery, null);
  const legacy = result.intervals.find(row => row.sessionId === legacyClosed)!;
  assert.equal(legacy.to, time(21));
  assert.equal(legacy.closure?.eventId, eventId);
  assert.equal(result.intervals.find(row => row.sessionId === recovered)?.recovery?.id, recoveryId);
  assert.equal(result.intervals.find(row => row.sessionId === recovered)?.to, time(12));
  assert.equal(result.intervals.find(row => row.sessionId === closing)?.waitingAtEnd, true);
  assert.ok(!result.intervals.some(row => row.sessionId === closedBefore || row.sessionId === unknownClose));
  assert.equal(result.missingEnds.length, 1);
  assert.equal(result.missingEnds[0]?.sessionId, unknownClose);
  assert.equal(result.missingEnds[0]?.closure?.at, null);
  assert.deepEqual([result.sessionSeconds, result.unionSeconds, result.peakSessions], [22, 12, 3]);
  assert.doesNotMatch(JSON.stringify(result), /private close detail/);
  const beforeClosure = await read(7, 10, [closedWithin]);
  assert.equal(beforeClosure.intervals[0]?.waitingAtEnd, true);
  assert.equal(beforeClosure.sessionSeconds, 3);
  const afterClosure = await read(18, 30, [closedWithin]);
  assert.equal(afterClosure.intervals.length, 0);
  assert.equal(afterClosure.sessionSeconds, 0);
  const unknown = await read(10, 30, [unknownClose]);
  assert.equal(unknown.sessionSeconds, null);
  assert.equal(unknown.unionSeconds, null);
  assert.equal(unknown.peakSessions, null);
});

test("metrics closure links read the exact confirmation row under project read permission", async t => {
  const project = randomUUID();
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Closure links',$2)", [project, time(0)]);
  const blockedAt = "2026-11-12T00:00:05.606Z";
  const closedAt = "2026-11-12T00:00:19.520Z";
  const eventAt = "2026-11-12T00:00:19.521Z";
  const samples = [];
  for (const hasEvent of [true, false]) {
    const sessionId = await session(project);
    const operationId = randomUUID(), causeId = randomUUID();
    const { rows: [failureRow] } = await pool.query(`INSERT INTO sched_event(project_id,session_id,at,category,kind,subject_kind,subject_id,prior_state,new_state)
      VALUES($1,$2,$3,'message','message.failed','message',$4,'processing','failed') RETURNING seq`,
      [project, sessionId, blockedAt, causeId]);
    await pool.query(`UPDATE session_recovery_gate SET phase='blocked',cause_kind='message',cause_id=$3,
      blocked_since=$4,version=version+1,updated_at=$4 WHERE project_id=$1 AND session_id=$2`, [project, sessionId, causeId, blockedAt]);
    await pool.query(`UPDATE runtime_session SET state='closed',version=version+1,close_operation_id=$3,
      close_verified_at=$4,updated_at=$4 WHERE project_id=$1 AND session_id=$2`, [project, sessionId, operationId, closedAt]);
    const eventId = hasEvent ? randomUUID() : null;
    if (eventId) await pool.query(`INSERT INTO runtime_record_event(project_id,event_id,session_id,kind,detail,actor_id,created_at)
      VALUES($1,$2,$3,'session.closed','confirmation','runtime-coordinator',$4)`, [project, eventId, sessionId, eventAt]);
    samples.push({ sessionId, operationId, eventId, seq: Number(failureRow.seq) });
  }
  const token = randomUUID() + randomUUID();
  const otherToken = randomUUID() + randomUUID();
  const service = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() },
    ids: { next: randomUUID }, hasher: { hash: text => createHash("sha256").update(text).digest("hex") } });
  const reads = {
    board: (p: string) => readWorkBoard(pool, p),
    events: (p: string, query: Parameters<typeof readSchedEvents>[2]) => readSchedEvents(pool, p, query),
    waitingMessages: (p: string, cutoff: string) => readWorkBoardWaitingMessages(pool, p, cutoff),
    firstProcessedMessages: (p: string, from: string, to: string) => readWorkBoardFirstProcessedMessages(pool, p, from, to),
    recovery: (p: string, from: string, to: string) => readWorkBoardRecovery(pool, p, from, to),
    recoveryDecision: (p: string, id: string) => readWorkBoardRecoveryDecision(pool, p, id),
  };
  const hub = new SchedEventHub({ head: p => headSeq(pool, p), read: (p, after, limit) => readSchedEvents(pool, p, { after, limit }) });
  const app = await buildServer({ service, credentials: [
    { token, actorId: "reader", projectIds: [project], permissions: [] },
    { token: otherToken, actorId: "other-reader", projectIds: [otherProjectId], permissions: [] },
  ], workBoard: { reads, hub } });
  t.after(() => app.close());
  const base = await app.listen({ port: 0, host: "127.0.0.1" });
  const headers = { authorization: `Bearer ${token}` };
  const response = await fetch(`${base}/api/projects/${project}/work-board/metrics?from=${time(0)}&to=${time(30)}`, { headers });
  assert.equal(response.status, 200);
  const { recoveryBlocking } = await response.json() as WorkBoardMetrics;
  assert.equal(recoveryBlocking.intervals.length, 2);
  assert.deepEqual([recoveryBlocking.unionSeconds, recoveryBlocking.sessionSeconds, recoveryBlocking.peakSessions], [13.914, 27.828, 2]);
  const sessions = await (await fetch(`${base}/api/projects/${project}/runtime/sessions`, { headers })).json();
  for (const sample of samples) {
    const interval = recoveryBlocking.intervals.find(row => row.sessionId === sample.sessionId)!;
    assert.deepEqual(interval.start, { kind: "event", seq: sample.seq, at: blockedAt });
    assert.equal(interval.to, closedAt);
    assert.equal(interval.waitingAtEnd, false);
    const closure = interval.closure!;
    assert.equal(closure.at, closedAt);
    assert.equal(closure.operationId, sample.operationId);
    assert.equal(closure.eventId, sample.eventId);
    // Follow the actual response's link through the full server, as a read-only member.
    const linked = await fetch(new URL(closure.link, base), { headers });
    assert.equal(linked.status, 200, `closure.link for ${sample.sessionId}`);
    const row = await linked.json();
    assert.equal(row.id, interval.sessionId);
    assert.equal(row.projectId, project);
    assert.equal(row.state, "closed");
    assert.equal(row.closeVerifiedAt, closure.at);
    assert.equal(row.closeOperationId, closure.operationId);
    assert.deepEqual(row, sessions.find((item: { id: string }) => item.id === sample.sessionId));
    const events = await fetch(new URL(closure.eventsLink, base), { headers });
    assert.equal(events.status, 200);
    const records = await events.json();
    if (sample.eventId) assert.equal(records.find((event: { id: string }) => event.id === sample.eventId)?.createdAt, eventAt);
    else assert.deepEqual(records, []);
    assert.equal((await fetch(new URL(closure.link, base))).status, 401);
    assert.equal((await fetch(new URL(closure.link, base), { headers: { authorization: `Bearer ${otherToken}` } })).status, 403);
    assert.equal((await fetch(`${base}/api/projects/${otherProjectId}/runtime/sessions/${sample.sessionId}`,
      { headers: { authorization: `Bearer ${otherToken}` } })).status, 404);
  }
  assert.equal((await fetch(`${base}/api/projects/${project}/runtime/sessions/${randomUUID()}`, { headers })).status, 404);
  assert.equal((await fetch(`${base}/api/projects/${project}/runtime/sessions/bad`, { headers })).status, 400);
});
