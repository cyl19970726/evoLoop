import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/index.ts";
import { readSchedEvents, readWorkBoardFirstProcessedMessages, readWorkBoardWaitingMessages } from "../src/work-board.ts";

const url = process.env.TEST_DATABASE_URL!;
const schema = `el_board_message_wait_${randomUUID().replaceAll("-", "")}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const projectId = randomUUID(), otherProjectId = randomUUID();
const start = Date.parse("2026-12-16T00:00:00Z");
const at = (seconds: number) => new Date(start + Math.round(seconds * 1000)).toISOString();

before(async () => {
  await migrate(url, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Fixture',$3),($2,'Other',$3)", [projectId, otherProjectId, at(0)]);
});
after(async () => {
  await pool.end();
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
  finally { await admin.end(); }
});

async function messageEvent(project: string, message: string, seconds: number, state: "queued" | "processing" | "cancelled") {
  const { rows: [row] } = await pool.query(`
    INSERT INTO sched_event(project_id,at,category,kind,subject_kind,subject_id,prior_state,new_state)
    VALUES($1,$2,'message',$3,'message',$4,$5,$6) RETURNING seq
  `, [project, at(seconds), `message.${state}`, message, state === "queued" ? null : "queued", state]);
  return Number(row.seq);
}

test("unfinished waits include carry-in, exclude cancelled messages, and use only evidence before the cutoff", async () => {
  assert.deepEqual(await readWorkBoardWaitingMessages(pool, projectId, at(0)), {
    waitingAtEnd: 0, longestWaitingAtEnd: null, awaitingSenderDispositionAtEnd: 0,
    withoutQueueExitAtEnd: { count: 0, longest: null },
  });
  const laterStart = randomUUID(), tied = randomUUID(), cancelled = randomUUID(), processed = randomUUID();
  const queued = await messageEvent(projectId, laterStart, 30918.144, "queued");
  await messageEvent(projectId, tied, 30918.144, "queued");
  await messageEvent(projectId, cancelled, 12, "queued");
  await messageEvent(projectId, cancelled, 33000, "cancelled");
  await messageEvent(projectId, processed, 13, "queued");
  await messageEvent(projectId, processed, 34000, "processing");
  await messageEvent(otherProjectId, laterStart, 40000, "processing");
  await messageEvent(otherProjectId, randomUUID(), 400, "queued");
  await messageEvent(projectId, tied, 86400, "cancelled");
  await messageEvent(projectId, laterStart, 86401, "processing");

  const result = await readWorkBoardWaitingMessages(pool, projectId, at(86400));
  const longest = { waitSeconds: 55481.856, queued: { seq: queued, at: at(30918.144) }, cutoffAt: at(86400) };
  assert.deepEqual(result, {
    waitingAtEnd: 2, longestWaitingAtEnd: longest, awaitingSenderDispositionAtEnd: 0,
    withoutQueueExitAtEnd: { count: 2, longest },
  });
  const original = await readSchedEvents(pool, projectId, { after: queued - 1, limit: 1, category: "message" });
  assert.equal(original.items[0]?.seq, result.longestWaitingAtEnd?.queued.seq);
  assert.equal(original.items[0]?.at, result.longestWaitingAtEnd?.queued.at);
  assert.equal(original.items[0]?.kind, "message.queued");
  assert.equal((await readWorkBoardWaitingMessages(pool, projectId, at(86401))).waitingAtEnd, 1);
  assert.deepEqual(await readWorkBoardWaitingMessages(pool, projectId, at(86402)), {
    waitingAtEnd: 0, longestWaitingAtEnd: null, awaitingSenderDispositionAtEnd: 0,
    withoutQueueExitAtEnd: { count: 0, longest: null },
  });
});

test("first processing counts carry-in, reports missing enqueue evidence, and excludes repeat starts and cancellations", async () => {
  const carryIn = randomUUID(), sameWindow = randomUUID(), previous = randomUUID();
  const cancelled = randomUUID(), missing = randomUUID(), stillWaiting = randomUUID();
  const queued = await messageEvent(projectId, carryIn, 90000.123, "queued");
  await messageEvent(projectId, carryIn, 90001, "queued");
  await messageEvent(projectId, previous, 90002, "queued");
  await messageEvent(projectId, previous, 90003, "processing");
  await messageEvent(projectId, cancelled, 90004, "queued");
  await messageEvent(otherProjectId, missing, 90005, "queued");
  const from = at(170000), to = at(180000);
  const processing = await messageEvent(projectId, carryIn, 170000, "processing");
  await messageEvent(projectId, sameWindow, 170001, "queued");
  await messageEvent(projectId, sameWindow, 170002, "processing");
  await messageEvent(projectId, previous, 170003, "processing");
  await messageEvent(projectId, carryIn, 170004, "processing");
  await messageEvent(projectId, cancelled, 170005, "cancelled");
  await messageEvent(projectId, cancelled, 170006, "processing");
  await messageEvent(projectId, missing, 170007, "processing");
  await messageEvent(projectId, stillWaiting, 170008, "queued");
  await messageEvent(projectId, stillWaiting, 180000, "processing");

  const stats = await readWorkBoardFirstProcessedMessages(pool, projectId, from, to);
  assert.deepEqual(stats, {
    observedThrough: to, count: 3, queuedInWindow: 1, queuedBeforeWindow: 1, missingEnqueue: 1,
    cancelledBeforeProcessing: 1,
    longest: { waitSeconds: 79999.877, queued: { seq: queued, at: at(90000.123) }, processing: { seq: processing, at: from } },
  });
  const [start, finish] = await Promise.all([queued, processing].map(async seq =>
    (await readSchedEvents(pool, projectId, { after: seq - 1, limit: 1, category: "message" })).items[0]));
  assert.equal(start?.subject.id, carryIn);
  assert.equal(finish?.subject.id, carryIn);
  assert.equal((await readWorkBoardWaitingMessages(pool, projectId, to)).waitingAtEnd, 1);
  assert.deepEqual(await readWorkBoardFirstProcessedMessages(pool, projectId, at(190000), at(200000)), {
    observedThrough: at(200000), count: 0, queuedInWindow: 0, queuedBeforeWindow: 0, missingEnqueue: 0,
    cancelledBeforeProcessing: 0, longest: null,
  });
});

test("historical queue separates superseded messages until sender confirmation or cancellation at the cutoff", async () => {
  const session = randomUUID(), cancelled = randomUUID(), confirmed = randomUUID();
  await pool.query(`
    INSERT INTO runtime_session(project_id,session_id,role_id,cwd,authorization_scope,sandbox,approval_policy,state,version,
      native_thread_id,native_session_id,operation_id,actor_id,created_at,updated_at)
    VALUES($1,$2,$3,'/tmp/message-wait-test','project','danger-full-access','never','ready',1,$6,$6,$4,'test',$5,$5)
  `, [projectId, session, randomUUID(), randomUUID(), at(0), randomUUID()]);
  const supersededAt = at(200010), confirmedAt = at(200020);
  const cancelledAt = at(200030);
  await pool.query(`
    INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,
      created_at,updated_at,superseded_at,superseded_by_run,superseded_confirmed_at,superseded_confirmed_by)
    VALUES ($1,$2,$4,'owned',$6,'sender','Fixture','cancelled',1,$8,$11,$9,$7,NULL,NULL),
           ($1,$3,$5,'owned',$6,'sender','Fixture','queued',1,$8,$10,$9,$7,$10,'sender')
  `, [projectId, cancelled, confirmed, randomUUID(), randomUUID(), session, randomUUID(), at(200000), supersededAt, confirmedAt, cancelledAt]);
  const queued = await messageEvent(projectId, cancelled, 200000, "queued");
  const otherQueued = await messageEvent(projectId, confirmed, 200001, "queued");
  await messageEvent(projectId, cancelled, 200030, "cancelled");

  assert.equal((await readWorkBoardWaitingMessages(pool, projectId, supersededAt)).waitingAtEnd, 2);
  const awaiting = await readWorkBoardWaitingMessages(pool, projectId, confirmedAt);
  assert.equal(awaiting.waitingAtEnd, 0);
  assert.equal(awaiting.longestWaitingAtEnd, null);
  assert.equal(awaiting.awaitingSenderDispositionAtEnd, 2);
  assert.deepEqual(awaiting.withoutQueueExitAtEnd, {
    count: 2, longest: { waitSeconds: 20, queued: { seq: queued, at: at(200000) }, cutoffAt: confirmedAt },
  });
  const afterConfirmation = await readWorkBoardWaitingMessages(pool, projectId, cancelledAt);
  assert.equal(afterConfirmation.waitingAtEnd, 1);
  assert.equal(afterConfirmation.longestWaitingAtEnd?.queued.seq, otherQueued);
  assert.equal(afterConfirmation.awaitingSenderDispositionAtEnd, 1);
  const afterCancellation = await readWorkBoardWaitingMessages(pool, projectId, at(200031));
  assert.equal(afterCancellation.waitingAtEnd, 1);
  assert.equal(afterCancellation.awaitingSenderDispositionAtEnd, 0);
  assert.equal(afterCancellation.withoutQueueExitAtEnd?.count, 1);
});
