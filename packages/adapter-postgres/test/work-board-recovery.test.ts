import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/index.ts";
import { readSchedEvents, readWorkBoardRecovery, readWorkBoardRecoveryDecision } from "../src/work-board.ts";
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
