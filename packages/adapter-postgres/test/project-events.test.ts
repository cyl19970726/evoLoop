import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runner } from "node-pg-migrate";
import pg from "pg";
import { projectObjectTypes } from "@evoloop/contracts/project-events";
import { WorkflowService } from "@evoloop/core";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { projectEventHead, purgeProjectEvents, readProjectEvents, repeatSessionState } from "../src/project-events.ts";

const url = process.env.TEST_DATABASE_URL!;
const schema = `el_project_events_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const project = randomUUID(), other = randomUUID(), role = randomUUID(), now = "2026-12-23T00:00:00.000Z";
const actor = { actorId: "lead", projectIds: [project], permissions: ["task", "document", "session"] as never, decisions: true };
const service = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: (text: string) => createHash("sha256").update(text).digest("hex") } });
const apply = async (command: Record<string, unknown>) => {
  const result = await service.execute(actor as never, { ...command, projectId: project, operationId: randomUUID() } as never) as { status: string };
  assert.equal(result.status, "applied", JSON.stringify(result));
};
/** Runs `work` and returns the events it left behind. */
async function eventsOf(work: () => Promise<unknown>, projectId = project) {
  const start = await projectEventHead(pool, projectId);
  await work();
  return (await readProjectEvents(pool, projectId, start, 500)).rows;
}
const inTransaction = async (work: (client: pg.PoolClient) => Promise<unknown>, end: "COMMIT" | "ROLLBACK" = "COMMIT") => {
  const client = await pool.connect();
  try { await client.query("BEGIN"); await work(client); await client.query(end); }
  catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
};
const goal = (db: Pick<pg.Pool, "query">, id: string, p = project) => db.query(`INSERT INTO project_goal(project_id,goal_id,version,outcome,constraints,consumer,authority,scope,owner,actor_id,created_at)
  VALUES($1,$2,1,'o','c','c','a','s','lead','lead',$3)`, [p, id, now]);
const session = async (state = "ready") => {
  const id = randomUUID(), native = state === "ready" ? randomUUID() : null;
  await pool.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,'worker','/tmp','project','danger-full-access','never',$3,1,$4,$4,$5,'agent',$6,$6)`, [project, id, state, native, randomUUID(), now]);
  return id;
};
const statesOf = (rows: Awaited<ReturnType<typeof eventsOf>>) => rows.flatMap(r => r.event.kind === "session.state" ? [r.event.state] : []);

before(async () => {
  await migrate(url, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Fixture',$3),($2,'Other',$3)", [project, other, now]);
  await inTransaction(async c => {
    const revision = randomUUID();
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [project, role, revision]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [project, role, revision]);
  });
});
after(async () => {
  await pool.end();
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await admin.end(); }
});

/**
 * Every table that belongs to a project either writes an event or is listed here with why a client does not need one. A new table fails this
 * test until somebody has decided. To write events, give it a project_event_change trigger (migration 199) or feed leader_work_change.
 */
const silent: Record<string, string> = {};
const because = (reason: string, tables: string) => { for (const table of tables.trim().split(/\s+/)) silent[table] = reason; };
because("history or evidence of an object whose own row, written in the same transaction, reports the change", `goal_revision stage_revision
  stage_milestone_history task_stage_history task_session_assignment_revision role_revision role_runtime_revision role_host_link_revision
  session_profile_revision session_execution_profile_revision session_recovery_decision session_retirement_decision session_line_event
  task_attention_follow_up_revision task_attention_item_event task_external_ref_decision task_external_ref_snapshot task_acceptance_relay_release
  delivery_acceptance_change delivery_acceptance_retired_reservation direct_input_attachment session_message_resume_receipt
  session_message_resume_attempt session_message_rate_limited_attempt session_message_manual_stop_evidence session_message_manual_stop_preflight
  session_message_review_nomination resident_queue_claim resident_queue_attempt resident_queue_entry_amendment task_timing_occurrence_revision
  task_timing_series_revision document_blob_ref document_decision formal_source_decision role_session_notice
  capability_result`);
because("append-only log or index another reader owns", `operation_journal outbox_event outbox_delivery outbox_delivery_attempt sched_event sched_event_floor
  session_observation_change session_observation_head runtime_record_event session_start_event schedule_dispatch_log`);
because("the event table itself", "project_event project_event_floor");
because("a notice to several groups and its delivery to each group's assistant: the delivery is a session message that reports itself, and the relay is the send gate's record", "group_notice group_notice_delivery group_notice_relay");
because("the group harness's own bookkeeping of where a task came from and what it told that group's assistant; the task's own rows report the task, and the notice is a session message that reports itself", "task_origin task_origin_seen task_origin_notice session_message_sender group_harness_acting");
because("group messages a group assistant read, kept only for the send gate's \"already answered\" rule and deleted after the retention days; no page shows them and an event would copy their text", "group_incoming_message");
because("group messages pointed at as answers to decision requests: read through the group-harness decision-answers route and the CLI; the request it closes raises its own decision event", "decision_group_answer");
because("plans to add a group and the results of their steps: read through the group-plans route and the CLI; the owner's answer, the Session, the group and the team each raise their own events", "group_add_plan group_add_step");
because("who opened and closed the owner's terminals, for finding their processes after a kill; read only through the terminals route, which reads the service's own state", "terminal_session");
because("project setup; the desktop client reads it when it connects", `project team_revision flow_revision loop_policy_revision project_member_name_revision
  business_domain business_domain_revision resident_queue resident_queue_revision resident_queue_budget_revision resident_queue_release_decision
  resident_queue_stop_decision resident_queue_unhold_decision schedule_definition schedule_revision schedule_decision schedule_dispatch_policy
  schedule_occurrence task_timing_series task_timing_occurrence task_timing_dispatch task_attention_threshold task_attention_threshold_revision session_line
  runtime_role_binding role_handoff role_handoff_event role_trial_review session_message_schedule`);
because("no page of the desktop client's first release shows it; read again when the page opens", `basis_decision basis_member basis_set collaboration_binding
  collaboration_incoming collaboration_incoming_decision connector_claim_attempt connector_delivery_decision connector_message_link connector_route
  connector_route_operation connector_transport_attempt connector_unhandled_event evaluation_assessment evaluation_attempt evaluation_conclusion
  evaluation_head evaluation_revision git_source_ref group_daily_todo group_incoming_seen group_order group_order_reminder group_outbound group_practice
  group_problem_card group_problem_occurrence group_takeover group_turn_observation message_group orchestration_decision orchestration_dispatch
  orchestration_event orchestration_inbox orchestration_loop orchestration_operation orchestration_submission pull_request_status task_proposal
  task_acceptance_human_read task_acceptance_observation_link ops_alert outside_schedule_run`);
because("delivery bookkeeping of notices; the message it sends reports itself", `leader_notice_packet leader_notice_packet_attempt leader_notice_packet_item
  leader_notice_packet_mode leader_recipient_alert_delivery leader_result_notice session_attention session_attention_delivery session_attention_skip
  pre_turn_review_decision session_message_read_receipt`);
because("measurements written all the time; read with the page that shows them", `session_usage_daily runtime_session_actual_model session_native_observation
  client_render_error session_compaction runtime_provider_hold runtime_provider_hold_probe`);
because("part of the conversation, read with the timeline", "session_media turn_diffs turn_diff_files published_pages published_page_links");
because("bookkeeping of own Sessions; the own_session row reports itself", "own_session_role own_session_operation");
because("read again by the page while a question is open; whoever else follows the project must not learn that something was asked", "own_session_question");
because("the own_session row is written with it, and that reports it", "own_session_review own_session_pull_request_fix");
because("whoever reads how a review goes asks for what came since; that it is under way or over is reported by the own_session row", "own_session_review_step");

test("every table with a project says whether it writes an event", async () => {
  const { rows } = await pool.query(`SELECT c.relname AS name, EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND (t.tgname LIKE 'project\\_event\\_%' AND c.relname<>'project_event' OR p.prosrc LIKE '%INSERT INTO leader_work_change%')) AS writes
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace AND n.nspname=$1
    WHERE c.relkind='r' AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='project_id' AND NOT a.attisdropped) ORDER BY 1`, [schema]);
  assert.ok(rows.length > 100);
  assert.deepEqual(rows.filter(r => !r.writes && !silent[r.name]).map(r => r.name), [], "tables nobody decided about");
  assert.deepEqual(rows.filter(r => r.writes && silent[r.name]).map(r => r.name), [], "tables listed as silent that write events");
  assert.deepEqual(Object.keys(silent).filter(name => !rows.some(r => r.name === name)), [], "listed tables that do not exist");
  // DEC-073 (migration 200): "handed over", the agreed use and each record of use feed leader_work_change, so they reach the stream
  // as changes of their Task. They have no project_event_change trigger of their own; live-use.test.ts checks the events.
  const liveUse = ["task_handover", "task_live_use", "task_live_use_plan"];
  assert.deepEqual(rows.filter(r => liveUse.includes(r.name)).map(r => [r.name, r.writes]), liveUse.map(name => [name, true]));
});

test("a Task and its Document: one event per object and transaction, with the version, and none for work that rolled back", async () => {
  const taskId = randomUUID();
  const created = await eventsOf(() => apply({ type: "task.create", taskId, title: "Private title", content: "# Private body", acceptance: "ok", owner: role }));
  const row = (await pool.query("SELECT content_document_id FROM task WHERE project_id=$1 AND task_id=$2", [project, taskId])).rows[0];
  assert.deepEqual(created.map(r => r.event.kind === "object.changed" && [r.event.objectType, r.event.objectId]).sort(), [["document", row.content_document_id], ["task", taskId]].sort());
  assert.ok(!JSON.stringify(created).includes("Private"), "an event carries no text");
  const events = (rows: typeof created) => rows.map(r => r.event.kind === "object.changed" && [r.event.objectType, r.event.objectId, r.event.revision]);
  const update = { type: "task.update", taskId, title: "New", content: "# New", acceptance: "ok", owner: role, reason: "edit" };
  assert.deepEqual(events(await eventsOf(() => apply({ ...update, expectedVersion: 1 }))).sort(), [["document", row.content_document_id, 2], ["task", taskId, 2]]);
  assert.deepEqual(events(await eventsOf(() => apply({ type: "task.start", taskId, expectedVersion: 2, reason: "go" }))).sort(), [["document", row.content_document_id, 3], ["task", taskId, 3]]);
  assert.deepEqual(await eventsOf(() => inTransaction(c => c.query("UPDATE process_document SET title='x',version=version+1 WHERE project_id=$1 AND document_id=$2", [project, row.content_document_id]), "ROLLBACK")), []);
  assert.deepEqual(await eventsOf(() => goal(pool, randomUUID(), other)), [], "another project's change is not in this project's stream");
});

test("several writes to one object in a transaction give one event with the last version", async () => {
  const id = randomUUID();
  const rows = await eventsOf(() => inTransaction(async c => {
    await goal(c, id);
    await c.query("UPDATE project_goal SET version=2 WHERE goal_id=$1", [id]);
    await c.query("UPDATE project_goal SET version=3 WHERE goal_id=$1", [id]);
  }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.event.kind === "object.changed" && rows[0]!.event.revision, 3);
});

test("a table that a later migration adds only needs the trigger, and the database knows every object type of the contract", async () => {
  await pool.query(`CREATE TABLE probe_seat(project_id uuid,seat_id uuid,current_session_id uuid);
    CREATE TRIGGER project_event_change AFTER INSERT OR UPDATE ON probe_seat FOR EACH ROW EXECUTE FUNCTION project_event_object('seat','seat_id','-','current_session_id')`);
  try {
    const seat = randomUUID(), held = randomUUID();
    const rows = await eventsOf(() => pool.query("INSERT INTO probe_seat VALUES($1,$2,$3)", [project, seat, held]));
    assert.deepEqual(rows.map(r => r.event.kind === "object.changed" && [r.event.objectType, r.event.objectId, r.event.revision, r.event.sessionId]), [["seat", seat, null, held]]);
  } finally { await pool.query("DROP TABLE probe_seat"); }
  for (const type of projectObjectTypes)
    assert.equal((await eventsOf(() => pool.query("SELECT project_event_emit($1,'object.changed',$2,$3,1,NULL,NULL,NULL)", [project, type, randomUUID()]))).length, 1, type);
});

test("a later seq never commits before an earlier one in the same project; another project does not wait", async () => {
  const first = await pool.connect(), second = await pool.connect();
  try {
    // The first one has taken its seq and has not committed: what a slow commit looks like.
    await first.query("BEGIN"); await goal(first, randomUUID()); await first.query("SET CONSTRAINTS ALL IMMEDIATE");
    await second.query("BEGIN"); await goal(second, randomUUID());
    let done = false;
    const start = await projectEventHead(pool, project);
    const waiting = second.query("COMMIT").then(() => { done = true; });
    await goal(pool, randomUUID(), other);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(done, false, "the second commit of the project waits for the first");
    assert.equal(await projectEventHead(pool, project), start);
    await first.query("COMMIT"); await waiting;
    assert.equal((await readProjectEvents(pool, project, start, 10)).rows.length, 2);
  } finally { first.release(); second.release(); }
});

test("a write does not wait for the project locks other writers hold, so it cannot deadlock with them", async () => {
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('leader-work:'||$1,0)),pg_advisory_xact_lock(hashtextextended($1,0))", [project]);
    await goal(holder, randomUUID());
    assert.equal((await eventsOf(() => goal(pool, randomUUID()))).length, 1);
    await holder.query("COMMIT");
  } finally { holder.release(); }
});

test("the event lock is the last thing a transaction waits for: a foreign key checked at commit comes before it", async () => {
  await pool.query("CREATE TABLE probe_parent(id int PRIMARY KEY); CREATE TABLE probe_child(id int REFERENCES probe_parent DEFERRABLE INITIALLY DEFERRED); INSERT INTO probe_parent VALUES(1)");
  const first = await pool.connect(), second = await pool.connect();
  try {
    await second.query("BEGIN"); await second.query("SELECT 1 FROM probe_parent WHERE id=1 FOR UPDATE");
    await first.query("BEGIN"); await goal(first, randomUUID()); await first.query("INSERT INTO probe_child VALUES(1)");
    const start = await projectEventHead(pool, project);
    // The first commit now waits for the row the second one holds. Did it wait with the event lock in its hand, the second could never commit.
    const waiting = first.query("COMMIT");
    waiting.catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 100));
    await goal(second, randomUUID()); await second.query("COMMIT");
    await waiting;
    assert.equal((await readProjectEvents(pool, project, start, 10)).rows.length, 2);
  } finally { first.release(); second.release(); await pool.query("DROP TABLE probe_child, probe_parent"); }
});

test("a write does not wait for the project row, so it cannot deadlock with the writers that lock that row first", async () => {
  // Division decisions and new queues lock the project row and then go on to other objects (orchestration.ts, queues.ts).
  const id = randomUUID(); await goal(pool, id);
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN"); await holder.query("SELECT project_id FROM project WHERE project_id=$1 FOR UPDATE", [project]);
    let done = false;
    const write = pool.query("UPDATE project_goal SET version=version+1 WHERE goal_id=$1", [id]).then(() => { done = true; });
    write.catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 100));
    await holder.query("UPDATE project_goal SET version=version+1 WHERE goal_id=$1", [id]);
    assert.equal(done, true, "it was not held up");
    await holder.query("COMMIT"); await write;
  } catch (error) { await holder.query("ROLLBACK"); throw error; } finally { holder.release(); }
});

test("a transaction that writes in two projects cannot deadlock with one that writes in the other order", async () => {
  await Promise.all(Array.from({ length: 40 }, (_, i) => inTransaction(async c => {
    for (const p of i % 2 ? [project, other] : [other, project]) await goal(c, randomUUID(), p);
  })));
});

test("dozens of transactions at once on Tasks, Sessions and messages: no deadlock, and a reader sees every seq in order", async () => {
  const shared = await session(), mine = await Promise.all(Array.from({ length: 12 }, () => session()));
  const tasks: { taskId: string; documentId: string }[] = [];
  for (let i = 0; i < 6; i++) {
    const taskId = randomUUID();
    await apply({ type: "task.create", taskId, title: `T${i}`, content: "# T", acceptance: "ok", owner: role });
    tasks.push({ taskId, documentId: (await pool.query("SELECT content_document_id FROM task WHERE task_id=$1", [taskId])).rows[0].content_document_id });
  }
  const writers = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 24 });
  const start = await projectEventHead(pool, project);
  const change = {
    task: (c: pg.PoolClient, i: number) => c.query("UPDATE process_document SET title=title||'.',version=version+1 WHERE project_id=$1 AND document_id=$2", [project, tasks[i % 6]!.documentId]),
    session: (c: pg.PoolClient, id: string) => c.query("UPDATE runtime_session SET version=version+1 WHERE project_id=$1 AND session_id=$2", [project, id]),
    message: (c: pg.PoolClient, id: string) => c.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'lead','text','queued',1,$5,$5)`, [project, randomUUID(), randomUUID(), id, now]),
  };
  let writing = true; const seen: number[] = []; let position = start;
  const reader = (async () => {
    for (let last = false; !last;) {
      last = !writing;
      for (let more = true; more;) {
        const page = await readProjectEvents(pool, project, position, 100);
        seen.push(...page.rows.map(r => r.event.seq)); position = page.cursor; more = page.more;
      }
    }
  })();
  const took: number[] = [];
  try {
    // One kind of object per transaction, plus a goal: the existing triggers queue on project-wide locks of their own (the work lock, the
    // observation row), and a transaction that mixed the kinds in both orders would deadlock on those with or without events.
    await Promise.all(Array.from({ length: 24 }, async (_, w) => {
      for (let n = 0; n < 10; n++) {
        const c = await writers.connect(), at = performance.now();
        try {
          await c.query("BEGIN");
          const own = mine[w % 12]!;
          if (w % 3 === 0) await change.task(c, w + n);
          else if (w % 3 === 1) await change.message(c, own);
          else await change.session(c, n % 2 ? shared : own);
          await goal(c, randomUUID());
          await c.query("COMMIT"); took.push(performance.now() - at);
        } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
      }
    }));
  } finally { writing = false; await reader; await writers.end(); }
  const stored = (await pool.query("SELECT seq::int FROM project_event WHERE project_id=$1 AND seq>$2 ORDER BY seq", [project, start])).rows.map(r => r.seq);
  assert.equal(took.length, 240);
  assert.deepEqual(seen, stored, "nothing appeared behind the reader");
});

test("session.state follows the Session, its Turns and its recovery gate, and is written only when it can have changed", async () => {
  let id = "";
  assert.deepEqual(statesOf(await eventsOf(async () => { id = await session(); })), ["idle"]);
  const messageId = randomUUID(), processingId = randomUUID();
  const started = await eventsOf(async () => {
    await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
      VALUES($1,$2,$3,'owned',$4,'sender','Private words','processing',1,$5,$5)`, [project, messageId, randomUUID(), id, now]);
    await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
      VALUES($1,$2,$3,$4,$5,'receiver','running','turn-1',$6,1,$7,$7)`, [project, processingId, messageId, id, randomUUID(), "a".repeat(64), now]);
  });
  assert.deepEqual(statesOf(started), ["working"]);
  assert.ok(started.some(r => r.event.kind === "object.changed" && r.event.objectType === "message" && r.event.objectId === messageId && r.event.sessionId === id));
  assert.ok(!JSON.stringify(started).includes("Private"));
  const stopEvent = (rows: Awaited<ReturnType<typeof eventsOf>>) => rows.map(r => r.event.kind === "object.changed" && [r.event.objectType, r.event.objectId, r.event.revision]);
  const requested = await eventsOf(() => pool.query(`UPDATE session_message_processing SET interrupt_operation_id=$2,interrupt_actor_id='lead',interrupt_reason='stop',
    interrupt_requested_at=now(),version=version+1,updated_at=now() WHERE processing_id=$1`, [processingId, randomUUID()]));
  assert.deepEqual(stopEvent(requested), [["message", messageId, null]], "asking to stop is written on the processing row alone");
  const attempted = await eventsOf(() => pool.query("UPDATE session_message_processing SET interrupt_attempted_at=now(),version=version+1,updated_at=now() WHERE processing_id=$1", [processingId]));
  assert.deepEqual(stopEvent(attempted), [["message", messageId, null]], "and so is that the stop was sent");
  assert.deepEqual(statesOf(await eventsOf(() => pool.query("UPDATE session_message_processing SET state='completed',version=version+1,updated_at=now() WHERE processing_id=$1", [processingId]))), ["idle"]);
  assert.deepEqual(statesOf(await eventsOf(() => pool.query("UPDATE session_recovery_gate SET phase='blocked',version=version+1,updated_at=now() WHERE session_id=$1", [id]))), ["blocked"]);
  assert.deepEqual(statesOf(await eventsOf(() => session("reserved"))), ["starting"]);
});

test("a Session's state can be reported once more as it is, and only a Session's that exists", async () => {
  const id = await session(), closed = await session();
  await pool.query("UPDATE runtime_session SET state='closed',version=version+1,close_operation_id=$2,close_verified_at=now(),updated_at=now() WHERE session_id=$1", [closed, randomUUID()]);
  for (const [value, state] of [[id, "idle"], [closed, "closed"]] as const) {
    const rows = await eventsOf(() => repeatSessionState(pool, project, value));
    assert.deepEqual(rows.map(r => ({ ...r.event, seq: 0, at: "" })), [{ kind: "session.state", seq: 0, at: "", sessionId: value, sessionKey: `owned:${value}`, seatId: null, state }]);
  }
  assert.deepEqual(await eventsOf(() => repeatSessionState(pool, project, randomUUID())), []);
  assert.deepEqual(await eventsOf(() => repeatSessionState(pool, other, id), other), [], "nor in another project");
});

test("a decision request names who may see it; its question is not in the event", async () => {
  const id = randomUUID();
  const rows = await eventsOf(() => pool.query(`INSERT INTO decision_request(project_id,request_id,requested_by,requested_from,subject,question,state,version,created_at,updated_at)
    VALUES($1,$2,'agent','owner','Private subject','Private question','open',1,now(),now())`, [project, id]));
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.audience, ["agent", "owner"]);
  assert.deepEqual({ ...rows[0]!.event, seq: 0, at: "" }, { kind: "decision.changed", seq: 0, at: "", decisionType: "decision_request", objectId: id, revision: 1, state: "open", sessionId: null, seatId: null });
});

test("retention: old events go in batches, an older position is told to reset, a client at the head is not", async () => {
  const start = await projectEventHead(pool, other);
  for (let i = 0; i < 5; i++) await goal(pool, randomUUID(), other);
  const head = await projectEventHead(pool, other);
  await pool.query("UPDATE project_event SET at=now()-interval '8 days' WHERE project_id=$1", [other]);
  await goal(pool, randomUUID(), other);
  const kept = await projectEventHead(pool, other);
  assert.ok(await purgeProjectEvents(pool, 7, 2) >= 5);
  assert.equal((await readProjectEvents(pool, other, start, 100)).reset, "expired");
  assert.deepEqual((await readProjectEvents(pool, other, head, 100)).rows.map(r => r.event.seq), [kept]);
  await pool.query("UPDATE project_event SET at=now()-interval '8 days' WHERE project_id=$1", [other]);
  await purgeProjectEvents(pool, 7);
  assert.equal(await projectEventHead(pool, other), kept, "an emptied table keeps its head");
  const atHead = await readProjectEvents(pool, other, kept, 100);
  assert.deepEqual([atHead.reset, atHead.rows, atHead.cursor], [null, [], kept]);
  assert.equal((await readProjectEvents(pool, other, kept + 1, 100)).reset, "ahead");
});

test("after a restore every position held before it is told to reset, also once the new seq has passed it", async () => {
  const held = await projectEventHead(pool, project) + 50;
  await pool.query("SELECT project_event_invalidate_positions()");
  await goal(pool, randomUUID());
  assert.equal((await readProjectEvents(pool, project, held, 100)).reset, "expired");
  const head = await projectEventHead(pool, project);
  assert.equal((await eventsOf(() => goal(pool, randomUUID()))).length, 1);
  assert.ok(head > held);
});

test("an existing database upgrades: old records stay as they were, nothing is announced for them, and their next change is", async () => {
  const old = `${schema}_old`, dir = fileURLToPath(new URL("../migrations/", import.meta.url));
  const names = (await readdir(dir)).filter(name => /^\d{3}_.*\.mjs$/.test(name));
  await runner({ databaseUrl: url, dir, schema: old, createSchema: true, createMigrationsSchema: true, migrationsTable: "pgmigrations", direction: "up",
    count: names.filter(name => Number(name.slice(0, 3)) < 199).length, log: () => {} });
  const db = new pg.Pool({ connectionString: url, options: `-c search_path=${old}` });
  try {
    const p = randomUUID(), g = randomUUID(), s = randomUUID(), d = randomUUID();
    await db.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Old',$2)", [p, now]);
    await goal(db, g, p);
    await db.query(`INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
      VALUES($1,$2,'worker','/tmp','project','danger-full-access','never','ready',1,'t','t',$3,'agent',$4,$4)`, [p, s, randomUUID(), now]);
    await db.query(`INSERT INTO decision_request(project_id,request_id,requested_by,requested_from,subject,question,state,version,created_at,updated_at)
      VALUES($1,$2,'a','b','s','q','open',1,$3,$3)`, [p, d, now]);
    const read = async () => Promise.all(["project_goal", "runtime_session", "decision_request"].map(async t => (await db.query(`SELECT * FROM ${t}`)).rows));
    const before = await read();
    await migrate(url, old);
    // Old records keep every value they had; a column a later migration added reads null on them (215: decision_request.answer_relay).
    const after = await read();
    assert.deepEqual(after.map((rows, i) => rows.map(row => Object.fromEntries(Object.keys(before[i]![0] ?? {}).map(key => [key, row[key]])))), before);
    assert.ok(after.every((rows, i) => rows.every(row => Object.keys(row).filter(key => !(key in (before[i]![0] ?? {}))).every(key => row[key] === null))));
    const first = await readProjectEvents(db, p, 0, 10);
    assert.deepEqual([first.reset, first.rows, first.head], [null, [], 0]);
    await db.query("UPDATE project_goal SET version=2 WHERE goal_id=$1", [g]);
    await db.query("UPDATE decision_request SET version=2,updated_at=now() WHERE request_id=$1", [d]);
    assert.deepEqual((await readProjectEvents(db, p, 0, 10)).rows.map(r => [r.event.kind, "objectId" in r.event && r.event.objectId]), [["object.changed", g], ["decision.changed", d]]);
  } finally { await db.query(`DROP SCHEMA "${old}" CASCADE`); await db.end(); }
});
