import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import pg from 'pg';
import { RuntimeWorkflowService, WorkflowService, canonicalJson } from '@evoloop/core';
import { submitOrdinaryRun } from '@evoloop/core/ordinary-run-submission';
import { migrate, PostgresUnitOfWork } from '../src/index.ts';
import { PgOrdinaryRunSubmissionStore } from '../src/ordinary-run-submission.ts';
import { PgSessionMessages } from '../src/session-messages.ts';
import { SessionMessageService } from '../../core/src/session-messages/index.ts';
import { readLeaderWorkTask } from '../src/work-index.ts';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error('run stop test requires a dedicated evoLoop test database');
const schema = `el_stop_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hasher = { hash: (value: string) => createHash('sha256').update(value).digest('hex') };
const deps = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher };
const workflow = new WorkflowService(deps);
const runtime = new RuntimeWorkflowService(deps);
const project = randomUUID(), role = randomUUID();
const reviewer = { actorId: 'lead', projectIds: [project], permissions: ['task','document','session','management'] as ('task'|'document'|'session'|'management')[], decisions: true };
const writer = { actorId: 'worker', projectIds: [project], permissions: ['task','document','session'] as ('task'|'document'|'session'|'management')[] };

before(async () => {
  await migrate(url!, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Run stop test',now())", [project]);
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

interface Fixture { runId: string; sessionId: string; taskId: string; revisionId: string; operationId: string; threadId: string }
async function fixture(state: 'requested' | 'dispatching' | 'running', withMessage = false,
  now = new Date().toISOString()): Promise<Fixture> {
  const sessionId = randomUUID(), runId = randomUUID(), operationId = randomUUID(), taskId = randomUUID(), revisionId = randomUUID(),
    basisId = randomUUID(), documentId = randomUUID(), docRevisionId = randomUUID(), threadId = randomUUID();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,'/tmp/run-stop','project','danger-full-access','never','ready',1,$4,$4,$5,'worker',$6,$6)`,
      [project, sessionId, role, threadId, randomUUID(), now]);
    await c.query("INSERT INTO process_document(project_id,document_id,title,version,current_revision_id,kind,status) VALUES($1,$2,'Fixed Task',1,$3,'task','draft')", [project, documentId, docRevisionId]);
    await c.query("INSERT INTO document_revision(project_id,document_id,revision_id,body,format,content_hash,author,created_at,reason) VALUES($1,$2,$3,'Fixed task','markdown',$4,'lead',$5,'fixture')", [project, documentId, docRevisionId, 'a'.repeat(64), now]);
    await c.query(`INSERT INTO task(project_id,task_id,version,current_revision_id,title,acceptance,owner,state,content_document_id,content_revision_id)
      VALUES($1,$2,1,$3,'Fixed Task','Result',$4,'in_progress',$5,$6)`, [project, taskId, revisionId, role, documentId, docRevisionId]);
    await c.query(`INSERT INTO task_revision(project_id,task_id,revision_id,version,title,acceptance,owner,state,basis_set_id,actor_id,reason,created_at,content_document_id,content_revision_id)
      VALUES($1,$2,$3,1,'Fixed Task','Result',$7,'in_progress',$4,'lead','fixture',$8,$5,$6)`, [project, taskId, revisionId, basisId, documentId, docRevisionId, role, now]);
    await c.query('INSERT INTO basis_set(project_id,task_id,task_revision_id,basis_set_id,sealed) VALUES($1,$2,$3,$4,false)', [project, taskId, revisionId, basisId]);
    await c.query('INSERT INTO basis_member(project_id,task_id,task_revision_id,basis_set_id,document_id,document_revision_id) VALUES($1,$2,$3,$4,$5,$6)', [project, taskId, revisionId, basisId, documentId, docRevisionId]);
    await c.query('UPDATE basis_set SET sealed=true WHERE basis_set_id=$1', [basisId]);
    await c.query("INSERT INTO document_decision(project_id,decision_id,document_id,revision_id,actor_id,reason,created_at) VALUES($1,$2,$3,$4,'lead','fixture',$5)", [project, randomUUID(), documentId, docRevisionId, now]);
    await c.query('UPDATE process_document SET adopted_revision_id=$2,version=2 WHERE document_id=$1', [documentId, docRevisionId]);
    await c.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,state,version,native_turn_id,actor_id,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'Fixed input',$8,$9,1,$10,'worker',$11,$11)`,
      [project, runId, taskId, revisionId, basisId, sessionId, operationId, 'b'.repeat(64), state, state === 'running' ? `turn-${runId}` : null, now]);
    await c.query("INSERT INTO operation_journal(project_id,operation_id,actor_id,command_hash,command_type,result,created_at) VALUES($1,$2,'worker',$3,'runtime.run.reserve','{}',$4)", [project, operationId, 'c'.repeat(64), now]);
    if (withMessage) await c.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,context_task_id,context_task_revision_id,
      state,version,created_at,updated_at) VALUES($1,$2,$3,'owned',$4,'lead','Please also check X',$5,$6,'queued',1,$7,$7)`, [project, randomUUID(), randomUUID(), sessionId, taskId, revisionId, now]);
    await c.query('COMMIT');
  } catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
  return { runId, sessionId, taskId, revisionId, operationId, threadId };
}
async function fixtureRunOn(f: Fixture, state: string): Promise<string> {
  const id = randomUUID(), now = new Date().toISOString();
  const basis = (await pool.query('SELECT basis_set_id FROM runtime_run WHERE run_id=$1', [f.runId])).rows[0].basis_set_id;
  await pool.query(`INSERT INTO runtime_run(project_id,run_id,task_id,task_revision_id,basis_set_id,session_id,operation_id,input,input_hash,state,version,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'Next',$8,$9,1,'worker',$10,$10)`, [project, id, f.taskId, f.revisionId, basis, f.sessionId, randomUUID(), 'f'.repeat(64), state, now]);
  return id;
}
const stop = (f: Fixture, expectedVersion = 1, who = reviewer, service = workflow) => service.execute(who, { type: 'runtime.run.stop', projectId: project, operationId: randomUUID(), runId: f.runId, expectedVersion, reason: 'Scope changed; stop this Run' } as never);
const run = (f: Fixture) => uow.read(project, r => r.getRuntimeRun(f.runId));
const gatePhase = async (f: Fixture) => (await pool.query('SELECT phase FROM session_recovery_gate WHERE project_id=$1 AND session_id=$2', [project, f.sessionId])).rows[0]?.phase;
const notices = async (f: Fixture) => (await pool.query("SELECT count(*)::int AS n FROM leader_result_notice WHERE project_id=$1 AND task_id=$2", [project, f.taskId])).rows[0].n;
const intent = (f: Fixture) => ({ projectId: project, operationId: randomUUID(), submissionId: randomUUID(), runId: f.runId, taskId: f.taskId, sessionId: f.sessionId,
  taskRevisionId: f.revisionId, runInputHash: 'b'.repeat(64), deliveryOperationId: randomUUID(),
  deliveryIntent: { artifactRef: 'repo:test', artifactRevision: 'r1', contentHash: 'a'.repeat(64), technicalResult: 'passed' as const, technicalEvidence: 'e', reason: 'r' } });
async function signedIntent(f: Fixture, createdAt: string | null = null) {
  const command = intent(f);
  await pool.query(`INSERT INTO ordinary_run_submission(project_id,submission_id,run_id,task_id,session_id,task_revision_id,run_input_hash,operation_id,command_hash,
    delivery_operation_id,delivery_intent,submitted_by,state,version,created_at_utc,updated_at_utc)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,'worker','submitted',1,COALESCE($12::timestamptz,now()),COALESCE($12::timestamptz,now()))`,
    [project, command.submissionId, f.runId, f.taskId, f.sessionId, f.revisionId, command.runInputHash, command.operationId,
      hasher.hash(canonicalJson({ actorId: 'worker', command })), command.deliveryOperationId, JSON.stringify(command.deliveryIntent), createdAt]);
  return command;
}
const insertDelivery = (f: Fixture, runId: string | null) => pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,artifact_revision,content_hash,
  technical_result,technical_evidence,reason,actor_id,created_at,run_id) VALUES($1,$2,$3,$4,'repo:test','r1',$5,'passed','e','r','worker',now(),$6)`,
  [project, randomUUID(), f.taskId, f.revisionId, 'a'.repeat(64), runId]);

test('stopping a Run that was never dispatched fails it without a notice or a closed gate, and the Task is free at once', async () => {
  const f = await fixture('requested');
  const result = await stop(f);
  assert.equal(result.status, 'applied', JSON.stringify(result));
  const stopped = (await run(f))!;
  assert.equal(stopped.state, 'failed');
  assert.ok(stopped.stopRequestedAt);
  assert.equal(stopped.stopRequestedBy, 'lead');
  assert.match(stopped.stopReason!, /Scope changed/);
  assert.equal(await gatePhase(f), 'open', 'an expected end does not close the Session');
  assert.equal(await notices(f), 0, 'no "no submission" or "blocked" notice for a stop');
  const events = await workflow.listRuntimeEvents(reviewer, project, f.runId);
  assert.ok(events.some(e => e.kind === 'run.stopRequested' && /Stopped before dispatch/.test(e.detail)), 'the record-level event');
  await assert.rejects(runtime.beginDispatch(project, f.runId), /already attempted|RUN_NOT_REQUESTED/i, 'it cannot be dispatched any more');
  // The Task is free at once: the stopped Run no longer holds the Task's single active-Run slot.
  const second = await fixtureRunOn(f, 'requested');
  assert.ok(second, 'a new Run can be reserved for the same Task straight away');
});

test('stopping a running Run interrupts it, voids its signed intent, and every later submission or Delivery is refused', async () => {
  const f = await fixture('running', true);
  const signed = await signedIntent(f);
  const result = await stop(f);
  assert.equal(result.status, 'applied', JSON.stringify(result));
  const stopped = (await run(f))!;
  assert.equal(stopped.state, 'running', 'no new Run state: the runtime still has to end it');
  assert.equal(stopped.interruptRequested, true, 'the existing interrupt path will act on it');
  const submission = (await pool.query('SELECT state,reason FROM ordinary_run_submission WHERE run_id=$1', [f.runId])).rows[0];
  assert.deepEqual(submission, { state: 'rejected', reason: 'RUN_STOPPED' }, 'the intent signed before the stop is voided in the same transaction');
  assert.match((await pool.query("SELECT blocked_reason FROM session_message WHERE session_id=$1", [f.sessionId])).rows[0].blocked_reason, /^SUPERSEDED/, 'its queued message is marked superseded');

  const store = (client: pg.PoolClient) => new PgOrdinaryRunSubmissionStore(client, project);
  const attempt = async (command: typeof signed) => {
    const client = await pool.connect();
    try { return await submitOrdinaryRun(store(client), writer, command, new Date().toISOString(), hasher); } finally { client.release(); }
  };
  await assert.rejects(attempt(signed), { code: 'RUN_STOPPED' });
  await assert.rejects(attempt(signed), { code: 'RUN_STOPPED' }, 'the replay with the old operation ID returns the same refusal');
  await assert.rejects(attempt(intent(f)), { code: 'RUN_STOPPED' }, 'a new submission is refused too');
  await assert.rejects(pool.query(`INSERT INTO ordinary_run_submission(project_id,submission_id,run_id,task_id,session_id,task_revision_id,run_input_hash,operation_id,command_hash,
    delivery_operation_id,delivery_intent,submitted_by,state,version,created_at_utc,updated_at_utc) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'{}'::jsonb,'worker','submitted',1,now(),now())`,
    [project, randomUUID(), f.runId, f.taskId, f.sessionId, f.revisionId, 'b'.repeat(64), randomUUID(), 'e'.repeat(64), randomUUID()]), /RUN_STOPPED/, 'the database refuses it even if a writer bypasses the service');
  await assert.rejects(insertDelivery(f, f.runId), /RUN_STOPPED/, 'no Delivery cites a stopped Run');
  await assert.rejects(insertDelivery(f, null), /RUN_STOPPED.*has not ended/, 'nor one without a Run while the stopped Run is unfinished');

  // The runtime observes the interrupt: the Run ends, the gate stays open, nothing is announced, and a Delivery without a Run is allowed again.
  await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, 'interrupted', 'Interrupted on request', { completedAtUtc: new Date().toISOString() });
  assert.equal((await run(f))!.state, 'interrupted');
  assert.equal(await gatePhase(f), 'open', 'the Session can take its next Run at once');
  assert.equal(await notices(f), 0, 'only the record-level event, no failure notice');
  await insertDelivery(f, null);
  await assert.rejects(insertDelivery(f, f.runId), /RUN_STOPPED/, 'the stopped Run still cannot be cited');
});

test('a Run that is dispatching is marked, not failed, and its Turn is interrupted when it binds', async () => {
  const f = await fixture('dispatching');
  const result = await stop(f);
  assert.equal(result.status, 'applied', JSON.stringify(result));
  const marked = (await run(f))!;
  assert.equal(marked.state, 'dispatching', 'a native start may be in flight: it is not called failed');
  assert.equal(marked.interruptRequested, false);
  const bound = await runtime.bindTurn(project, f.runId, { id: `turn-${f.runId}`, status: 'running' }, { kind: 'startReply', operationId: f.operationId });
  assert.equal(bound.state, 'running');
  assert.equal(bound.interruptRequested, true, 'the Turn that binds after a stop is interrupted at once');
});

test('only a live, unstopped Run at its current version can be stopped; Session decision authority is needed; the marker is final', async () => {
  const f = await fixture('running');
  await assert.rejects(stop(f, 1, writer), /Decision authority for session is required/);
  assert.equal((await stop(f, 7) as { code: string }).code, 'VERSION_CONFLICT');
  assert.equal((await stop(f)).status, 'applied');
  const again = await stop(f, 2);
  assert.equal((again as { code: string }).code, 'STOP_ALREADY_REQUESTED');
  await assert.rejects(pool.query("UPDATE runtime_run SET stop_reason='something else' WHERE run_id=$1", [f.runId]), /RUN_STOPPED|origin is immutable/, 'the marker cannot be changed by a direct write');
  await assert.rejects(pool.query('UPDATE runtime_run SET stop_requested_at=NULL,stop_reason=NULL,stop_requested_by=NULL WHERE run_id=$1', [f.runId]), /RUN_STOPPED|origin is immutable|stop_marker/, 'nor withdrawn');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname='runtime_run_stop_marker_final' AND NOT tgisinternal")).rows[0].n, 1, 'the marker has its own guard');
  const ended = await fixture('requested');
  await runtime.rejectDispatch(project, ended.runId, 'Preflight failed');
  assert.equal((await stop(ended, 2) as { code: string }).code, 'RUN_TERMINAL');
});

test('migration 078 patches the existing trigger functions in place and leaves an unstopped Run exactly as before', async () => {
  const f = await fixture('running');
  await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, 'failed', 'Real failure', { completedAtUtc: new Date().toISOString() });
  assert.equal(await gatePhase(f), 'blocked', 'an ordinary failure still closes the gate');
  assert.ok(await notices(f) >= 1, 'and still tells the Leader');
  const defs = (await pool.query(`SELECT proname, pg_get_functiondef(oid) AS def FROM pg_proc WHERE pronamespace=current_schema()::regnamespace
    AND proname IN ('session_recovery_run_outcome','leader_result_notice_from_terminal_run','leader_result_notice_from_submission')`)).rows;
  assert.equal(defs.length, 3);
  for (const row of defs) assert.match(row.def, /stop_requested_at/, `${row.proname} reads the stop marker`);
});

test('F2: a stopped dispatching Run is failed when its dispatch is withdrawn, and can no longer begin dispatch or take a pre-Turn continuation', async () => {
  const f = await fixture('dispatching');
  assert.equal((await stop(f)).status, 'applied');
  await assert.rejects(runtime.beginDispatch(project, f.runId), /RUN_STOPPED|stopped|already attempted/i, 'a stopped Run cannot begin dispatch');
  assert.equal(await runtime.claimPreTurnContinuation(project, f.runId), null, 'nor claim a pre-Turn continuation');
  const withdrawn = await runtime.withdrawDispatch(project, f.runId, 'native start was never sent');
  assert.equal(withdrawn.state, 'failed', 'a withdrawal must not return a stopped Run to requested');
  assert.equal(await gatePhase(f), 'open', 'an expected end does not close the Session');
  assert.equal(await notices(f), 0);
  const control = await fixture('dispatching');
  assert.equal((await runtime.withdrawDispatch(project, control.runId, 'ordinary withdrawal')).state, 'requested', 'an unstopped Run still returns to requested');
});

test('F3: a stopped Run that went unknown reopens the gate it closed once it is verified ended; an unstopped one stays blocked', async () => {
  for (const outcome of ['interrupted', 'failed', 'completed'] as const) {
    const f = await fixture('running');
    assert.equal((await stop(f)).status, 'applied');
    await runtime.markRunUnknown(project, f.runId, 'runner lost the Turn');
    assert.equal(await gatePhase(f), 'blocked', 'unknown closes the gate');
    await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, outcome, `verified ${outcome}`, { completedAtUtc: new Date().toISOString() });
    assert.equal(await gatePhase(f), 'open', `unknown -> ${outcome} on a stopped Run reopens the gate`);
  }
  const control = await fixture('running');
  await runtime.markRunUnknown(project, control.runId, 'runner lost the Turn');
  await runtime.recordTurn(project, control.runId, `turn-${control.runId}`, 'interrupted', 'verified', { completedAtUtc: new Date().toISOString() });
  assert.equal(await gatePhase(control), 'blocked', 'without a stop the unknown outcome keeps the gate closed');
});

test('F4: a SUPERSEDED message is persistently blocked until its sender cancels or confirms', async () => {
  const f = await fixture('running', true);
  assert.equal((await stop(f)).status, 'applied');
  const id = (await pool.query('SELECT message_id,version FROM session_message WHERE session_id=$1', [f.sessionId])).rows[0];
  const withClient = async <T>(fn: (m: PgSessionMessages) => Promise<T>) => { const c = await pool.connect(); try { return await fn(new PgSessionMessages(c, project)); } finally { c.release(); } };
  const pending = () => withClient(async m => (await m.listPendingSessionMessages(50)).filter(x => x.id === id.message_id));
  assert.ok((await pool.query('SELECT superseded_at FROM session_message WHERE message_id=$1', [id.message_id])).rows[0].superseded_at);
  assert.equal((await pending()).length, 0, 'the selection query leaves it out');
  await withClient(m => m.setSessionMessageBlockedReason(id.message_id, 'MESSAGE_GRANT_MISSING: later pump note'));
  assert.match((await pool.query('SELECT blocked_reason FROM session_message WHERE message_id=$1', [id.message_id])).rows[0].blocked_reason, /^SUPERSEDED/, 'the pump cannot overwrite the reason');
  await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, 'interrupted', 'Interrupted', { completedAtUtc: new Date().toISOString() });
  assert.equal((await pending()).length, 0, 'ending the Run does not release it');
  const confirm = (who: typeof reviewer, version: number) => workflow.execute(who, { type: 'session.message.confirmSuperseded', projectId: project, operationId: randomUUID(), messageId: id.message_id, expectedVersion: version, reason: 'still wanted' } as never);
  const refused = await confirm({ ...reviewer, actorId: 'other' }, id.version).then(r => JSON.stringify(r), e => String(e));
  assert.match(refused, /MESSAGE_SENDER|sender/i, 'only the sender may confirm');
  const done = await confirm(reviewer, id.version) as { status?: string };
  assert.equal(done.status, 'applied', JSON.stringify(done));
  assert.equal((await pending()).length, 1, 'once confirmed it is selectable again');
});

test('F5: the work index reports a stopped Run as stopped on request, not as rework', async () => {
  const f = await fixture('running');
  assert.equal((await stop(f)).status, 'applied');
  await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, 'interrupted', 'Interrupted', { completedAtUtc: new Date().toISOString() });
  const item = (await readLeaderWorkTask(pool, project, f.taskId))!;
  assert.notEqual(item.phase, 'rework');
  assert.equal(item.latestRun?.stopped?.reason?.includes('Scope changed'), true);
  assert.match(item.nextAction ?? JSON.stringify(item), /已按请求停止/);
  const control = await fixture('running');
  await runtime.recordTurn(project, control.runId, `turn-${control.runId}`, 'failed', 'Real failure', { completedAtUtc: new Date().toISOString() });
  assert.equal((await readLeaderWorkTask(pool, project, control.taskId))!.phase, 'rework', 'an ordinary failed Run is still rework');
});

// Compare in PostgreSQL: decoding timestamps to JS Date would hide the sub-millisecond difference.
for (const ahead of ['submitted', 'blocked', 'message', 'neither'] as const) {
  test(`stop preserves row clocks when ${ahead} is ahead of the millisecond stop time`, async () => {
    const before = '2026-05-01T00:00:00.122Z', requested = '2026-05-01T00:00:00.123Z';
    const later = '2026-05-01T00:00:00.123456Z';
    const service = new WorkflowService({ ...deps, clock: { now: () => requested } });
    const f = await fixture('running', true, before);
    const signed = await signedIntent(f, ahead === 'submitted' ? later : before);
    if (ahead === 'blocked') {
      await pool.query(`UPDATE ordinary_run_submission SET state='blocked',reason='waiting',
        version=version+1,updated_at_utc=$2 WHERE submission_id=$1`, [signed.submissionId, later]);
    }
    if (ahead === 'message') {
      await pool.query(`UPDATE session_message SET blocked_reason='waiting',version=version+1,
        updated_at=$2 WHERE session_id=$1`, [f.sessionId, later]);
    }
    const result = await stop(f, 1, reviewer, service);
    assert.equal(result.status, 'applied', JSON.stringify(result));
    const { rows } = await pool.query(`SELECT r.stop_requested_at=$2::timestamptz AS original_stop,
      s.state,s.reason,s.version,s.updated_at_utc=$3::timestamptz AS submission_clock,
      m.state AS message_state,m.version AS message_version,m.updated_at=$4::timestamptz AS message_clock,
      m.superseded_at=$2 AND m.superseded_by_run=r.run_id AS original_marker
      FROM runtime_run r JOIN ordinary_run_submission s USING(project_id,run_id)
      JOIN session_message m ON m.project_id=r.project_id AND m.session_id=r.session_id
      WHERE r.run_id=$1`, [f.runId, requested, ahead === 'submitted' || ahead === 'blocked' ? later : requested,
      ahead === 'message' ? later : requested]);
    assert.deepEqual(rows, [{ original_stop: true, state: 'rejected', reason: 'RUN_STOPPED',
      version: ahead === 'blocked' ? 3 : 2, submission_clock: true,
      message_state: 'queued', message_version: ahead === 'message' ? 3 : 2,
      message_clock: true, original_marker: true }]);
  });
}

const appTime = '2026-05-01T00:00:00.123Z';
const rowTime = '2026-05-01T00:00:00.123456Z';

test('blocking a submission preserves PostgreSQL row precision', async () => {
  const f = await fixture('running');
  await signedIntent(f, rowTime);
  const client = await pool.connect();
  try {
    const store = new PgOrdinaryRunSubmissionStore(client, project);
    const item = (await store.get(f.runId))!;
    await store.update({ ...item, state: 'blocked', reason: 'waiting', version: 2, updatedAtUtc: appTime }, 1);
  } finally { client.release(); }
  const result = await pool.query("SELECT state, updated_at_utc=$2 AS precise FROM ordinary_run_submission WHERE run_id=$1", [f.runId, rowTime]);
  assert.deepEqual(result.rows, [{ state: 'blocked', precise: true }]);
});

for (const action of ['confirm', 'cancel'] as const) {
  test(`${action} preserves PostgreSQL row precision`, async () => {
    const f = await fixture('running', true, rowTime);
    const service = new WorkflowService({ ...deps, clock: { now: () => appTime } });
    if (action === 'confirm') assert.equal((await stop(f, 1, reviewer, service)).status, 'applied');
    const { message_id, version } = (await pool.query("SELECT message_id,version FROM session_message WHERE session_id=$1", [f.sessionId])).rows[0];
    const result = await service.execute(reviewer, {
      type: action === 'confirm' ? 'session.message.confirmSuperseded' : 'session.message.cancel',
      projectId: project, operationId: randomUUID(), messageId: message_id, expectedVersion: version, reason: 'reviewed',
    });
    assert.equal(result.status, 'applied', JSON.stringify(result));
    const row = await pool.query("SELECT state, updated_at=$2 AS precise, superseded_confirmed_at=$3 AS confirmed FROM session_message WHERE message_id=$1", [message_id, rowTime, appTime]);
    assert.deepEqual(row.rows, [{ state: action === 'confirm' ? 'queued' : 'cancelled', precise: true, confirmed: action === 'confirm' ? true : null }]);
  });
}

test('F8: a blocked signed intent is voided and runtime.run.reserve can dispatch the Task again after a stop', async () => {
  const f = await fixture('running');
  const signed = await signedIntent(f);
  await pool.query("UPDATE ordinary_run_submission SET state='blocked',reason='waiting',version=version+1,updated_at_utc=now() WHERE submission_id=$1", [signed.submissionId]);
  assert.equal((await pool.query('SELECT state FROM ordinary_run_submission WHERE submission_id=$1', [signed.submissionId])).rows[0].state, 'blocked', 'the intent is blocked before the stop');
  assert.equal((await stop(f)).status, 'applied');
  assert.deepEqual((await pool.query('SELECT state,reason FROM ordinary_run_submission WHERE submission_id=$1', [signed.submissionId])).rows[0], { state: 'rejected', reason: 'RUN_STOPPED' });
  await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, 'interrupted', 'Interrupted', { completedAtUtc: new Date().toISOString() });
  const reserved = await workflow.execute(reviewer, { type: 'runtime.run.reserve', projectId: project, operationId: randomUUID(), runId: randomUUID(),
    taskId: f.taskId, sessionId: f.sessionId, expectedVersion: 1, input: 'Redo after stop' } as never);
  assert.equal((reserved as { status: string }).status, 'applied', JSON.stringify(reserved));
  assert.equal(await gatePhase(f), 'open', 'the Session takes the new Run at once');
});

async function withQueueClaim(f: Fixture) {
  const queue = randomUUID(), entry = randomUUID(), claim = randomUUID(), revision = randomUUID();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now()) ON CONFLICT DO NOTHING`, [project, role, revision]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','fixture',now(),now()+interval '1 day') ON CONFLICT DO NOTHING`, [project, role, revision]);
    await c.query(`INSERT INTO resident_queue(project_id,queue_id,version,adopted_version,max_runs,adopted_by,adopted_at,reason,actor_id)
      VALUES($1,$2,1,1,3,'lead',now(),'stop with claim','lead')`, [project, queue]);
    await c.query(`INSERT INTO resident_queue_entry(project_id,queue_id,entry_id,task_id,task_revision_id,source_input_json,session_id,role_id,position,consumer_id,use_required,release_rule,state,claim_id)
      VALUES($1,$2,$3,$4,$5,'{"fixed":true}',$6,$7,0,'lead',false,'accepted','claimed',$8)`, [project, queue, entry, f.taskId, f.revisionId, f.sessionId, role, claim]);
    await c.query('INSERT INTO resident_queue_claim(project_id,queue_id,entry_id,claim_id,task_id,session_id,role_id) VALUES($1,$2,$3,$4,$5,$6,$7)', [project, queue, entry, claim, f.taskId, f.sessionId, role]);
    await c.query('INSERT INTO resident_queue_attempt(project_id,claim_id,sequence,run_id,operation_id,task_revision_id) VALUES($1,$2,1,$3,$4,$5)', [project, claim, f.runId, f.operationId, f.revisionId]);
    await c.query('COMMIT');
  } catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
}

test('F8: stopping a Run that holds a queue claim keeps the gate protection the queue needs', async () => {
  const f = await fixture('running');
  await withQueueClaim(f);
  assert.equal((await stop(f)).status, 'applied');
  await runtime.markRunUnknown(project, f.runId, 'runner lost the Turn');
  await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, 'interrupted', 'verified', { completedAtUtc: new Date().toISOString() });
  assert.notEqual(await gatePhase(f), 'open', 'a Run inside a queue claim keeps its gate: the queue decides the retry, the stop does not skip it');
});

test('F8: a stopped Run inside a queue claim that ends directly closes the gate for the queue to decide', async () => {
  const f = await fixture('running');
  await withQueueClaim(f);
  assert.equal((await stop(f)).status, 'applied');
  await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, 'interrupted', 'Interrupted on request', { completedAtUtc: new Date().toISOString() });
  assert.equal(await gatePhase(f), 'blocked', 'the claim keeps the closing: only the queue (or a reviewer) reopens it');
});

test('review 1: a superseded message cannot leave the gate pointing at it, through unknown or after a cancel', async () => {
  // Through unknown: the stop supersedes the queued message first, so the gate must not wait on it.
  const f = await fixture('running', true);
  assert.equal((await stop(f)).status, 'applied');
  await runtime.markRunUnknown(project, f.runId, 'runner lost the Turn');
  const blocked = (await pool.query('SELECT phase,resume_message_id FROM session_recovery_gate WHERE session_id=$1', [f.sessionId])).rows[0];
  assert.equal(blocked.phase, 'blocked'); assert.equal(blocked.resume_message_id, null, 'the superseded message is not chosen as the next one');
  await runtime.recordTurn(project, f.runId, `turn-${f.runId}`, 'interrupted', 'verified', { completedAtUtc: new Date().toISOString() });
  assert.equal(await gatePhase(f), 'open', 'the Session can take a new Run');
  // A gate that already points at the message (as before the fix): reopened straight to open, not message_pending.
  const g = await fixture('running', true);
  const messageId = (await pool.query('SELECT message_id FROM session_message WHERE session_id=$1', [g.sessionId])).rows[0].message_id;
  await runtime.markRunUnknown(project, g.runId, 'runner lost the Turn');
  await pool.query("UPDATE session_recovery_gate SET resume_message_id=$2,version=version+1 WHERE session_id=$1", [g.sessionId, messageId]);
  assert.equal((await stop(g, 2)).status, 'applied');
  await runtime.recordTurn(project, g.runId, `turn-${g.runId}`, 'interrupted', 'verified', { completedAtUtc: new Date().toISOString() });
  assert.equal(await gatePhase(g), 'open', 'a superseded pointer is dropped, not waited on');
  // Cancelling the message a message_pending gate waits on releases the gate.
  const h = await fixture('running', true);
  const waiting = (await pool.query('SELECT message_id,version FROM session_message WHERE session_id=$1', [h.sessionId])).rows[0];
  await pool.query("UPDATE session_recovery_gate SET phase='message_pending',resume_message_id=$2,cause_kind='run',cause_id=$3,cause_state='failed',version=version+1 WHERE session_id=$1", [h.sessionId, waiting.message_id, h.runId]);
  const cancelled = await workflow.execute(reviewer, { type: 'session.message.cancel', projectId: project, operationId: randomUUID(), messageId: waiting.message_id, expectedVersion: waiting.version, reason: 'no longer wanted' } as never);
  assert.equal(cancelled.status, 'applied', JSON.stringify(cancelled));
  assert.equal(await gatePhase(h), 'open', 'cancelling the awaited message frees the Session');
});

async function stoppedUnknownWithProof() {
  const f = await fixture('dispatching');
  assert.equal((await stop(f)).status, 'applied');
  const proof = { threadId: f.threadId, operationId: f.operationId, requestId: 1, code: -32600 as const, inputHash: null };
  const unknown = await runtime.markRunUnknown(project, f.runId, 'pre-turn refused', proof);
  assert.equal(unknown.state, 'unknown'); assert.equal(unknown.preTurnProof?.status, 'observed'); assert.equal(unknown.nativeTurnId, null);
  assert.equal(await gatePhase(f), 'blocked');
  const gateVersion = (await pool.query('SELECT version FROM session_recovery_gate WHERE session_id=$1', [f.sessionId])).rows[0].version;
  return { f, unknown, gateVersion };
}
const approve = (f: Fixture, unknown: { version: number }, gateVersion: number, operationId = randomUUID(), who = reviewer) =>
  runtime.approvePreTurnContinuation(project, f.runId, who, { operationId, sessionId: f.sessionId,
    originalOperationId: f.operationId, expectedVersion: unknown.version, expectedGateVersion: gateVersion, evidenceRef: 'e', reason: 'r' });
const nativeStarts = async (f: Fixture) => (await pool.query("SELECT count(*)::int AS n FROM runtime_record_event WHERE run_id=$1 AND kind IN ('run.dispatching','run.running')", [f.runId])).rows[0].n;

test('review 2: a stopped unknown Run with an approved but never-sent start ends failed and reopens the gate', async () => {
  const { f, unknown, gateVersion } = await stoppedUnknownWithProof();
  assert.equal(await runtime.claimPreTurnContinuation(project, f.runId), null, 'unreviewed evidence leaves the Run alone');
  assert.equal((await run(f))!.state, 'unknown');
  // An approval granted before the stop (the review path itself is covered by the pre-turn tests) is not carried out either.
  await pool.query('ALTER TABLE runtime_run DISABLE TRIGGER runtime_run_pre_turn_guard');
  try {
    await pool.query(`UPDATE runtime_run SET pre_turn_proof=jsonb_set(jsonb_set(pre_turn_proof,'{status}','"approved"'),'{gateVersionAtApproval}',$2::text::jsonb),version=version+1
      WHERE run_id=$1`, [f.runId, String(gateVersion)]);
  } finally { await pool.query('ALTER TABLE runtime_run ENABLE TRIGGER runtime_run_pre_turn_guard'); }
  assert.equal(await runtime.claimPreTurnContinuation(project, f.runId), null, 'the claim never hands a stopped Run a start permit');
  const ended = (await run(f))!;
  assert.equal(ended.state, 'failed', 'it is ended instead of retried every round');
  assert.equal(await gatePhase(f), 'open', 'the gate it closed opens again');
  void unknown;
});

test('stopped-unknown review: approval ends the Run failed, opens the gate, lets the Session open a new Run, and never dispatches again', async () => {
  const { f, unknown, gateVersion } = await stoppedUnknownWithProof();
  assert.equal(await runtime.claimPreTurnContinuation(project, f.runId), null, 'before review the Run is left alone');
  assert.equal((await run(f))!.state, 'unknown', 'unreviewed evidence does not end it');
  assert.equal(await gatePhase(f), 'blocked');
  const starts = await nativeStarts(f);
  await assert.rejects(approve(f, unknown, gateVersion, randomUUID(), writer), { code: 'FORBIDDEN' });
  await assert.rejects(approve(f, { version: unknown.version + 5 }, gateVersion), { code: 'PRE_TURN_CONTINUATION_CHANGED' }, 'a stale version is refused');
  assert.equal((await run(f))!.state, 'unknown');
  const operationId = randomUUID();
  const ended = await approve(f, unknown, gateVersion, operationId);
  assert.equal(ended.state, 'failed'); assert.equal(ended.nativeTurnId, null);
  assert.equal(ended.preTurnProof?.reviewerActorId, 'lead'); assert.equal(ended.preTurnProof?.evidenceRef, 'e');
  assert.equal((await run(f))!.state, 'failed');
  assert.equal(await gatePhase(f), 'open', 'the recovery gate is open again');
  assert.equal(await notices(f), 0);
  // The same decision replays to the same result.
  assert.equal((await approve(f, unknown, gateVersion, operationId)).state, 'failed');
  // The Run is not dispatched again: no permit, no new native start.
  assert.equal(await runtime.claimPreTurnContinuation(project, f.runId), null);
  await assert.rejects(runtime.beginDispatch(project, f.runId));
  assert.equal(await nativeStarts(f), starts, 'no new native start');
  // The Session takes a new Run.
  const next = await fixtureRunOn(f, 'requested');
  assert.equal((await runtime.beginDispatch(project, next)).state, 'dispatching', 'a new Run can be dispatched on the Session');
});

test('review 4: the pre-dispatch check refuses a superseded message; the migration clauses are in the function bodies', async () => {
  const f = await fixture('running', true);
  assert.equal((await stop(f)).status, 'applied');
  const messageId = (await pool.query('SELECT message_id FROM session_message WHERE session_id=$1', [f.sessionId])).rows[0].message_id;
  const service = new SessionMessageService({ uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    grantFor: async () => ({ projectId: project, sessionId: f.sessionId, senderActorId: 'lead', receiverRoleId: role, receiverActorId: 'worker', cwd: '/tmp/run-stop', maxTurns: 3, enabled: true }) } as never);
  await assert.rejects(service.preflightDispatch(project, messageId), { code: 'MESSAGE_SUPERSEDED' });
  const defs = Object.fromEntries((await pool.query(`SELECT proname, pg_get_functiondef(oid) AS def FROM pg_proc WHERE pronamespace=current_schema()::regnamespace
    AND proname IN ('session_recovery_run_outcome','session_recovery_message_outcome','session_recovery_message_cancelled','session_recovery_resume_usable')`)).rows.map(r => [r.proname, r.def]));
  assert.match(defs.session_recovery_run_outcome, /stop_requested_at/, '078 clause');
  assert.match(defs.session_recovery_run_outcome, /claim\.claim_id IS NULL THEN RETURN NEW/, '079 queue-claim clause');
  assert.match(defs.session_recovery_run_outcome, /Stopped Run reconciled/, '079 reconcile clause');
  assert.match(defs.session_recovery_run_outcome, /superseded_confirmed_at IS NOT NULL/, '079 superseded selection');
  assert.match(defs.session_recovery_message_outcome, /superseded_confirmed_at IS NOT NULL/, '079 superseded selection in the message trigger');
  assert.ok(defs.session_recovery_message_cancelled && defs.session_recovery_resume_usable, '079 functions exist');
});
