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
    waitingAtEnd: 0, longestWaitingAtEnd: null,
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
  assert.deepEqual(result, {
    waitingAtEnd: 2,
    longestWaitingAtEnd: { waitSeconds: 55481.856, queued: { seq: queued, at: at(30918.144) }, cutoffAt: at(86400) },
  });
  const original = await readSchedEvents(pool, projectId, { after: queued - 1, limit: 1, category: "message" });
  assert.equal(original.items[0]?.seq, result.longestWaitingAtEnd?.queued.seq);
  assert.equal(original.items[0]?.at, result.longestWaitingAtEnd?.queued.at);
  assert.equal(original.items[0]?.kind, "message.queued");
  assert.equal((await readWorkBoardWaitingMessages(pool, projectId, at(86401))).waitingAtEnd, 1);
  assert.deepEqual(await readWorkBoardWaitingMessages(pool, projectId, at(86402)), {
    waitingAtEnd: 0, longestWaitingAtEnd: null,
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
