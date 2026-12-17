import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "../src/index.ts";
import { readSchedEvents, readWorkBoardWaitingMessages } from "../src/work-board.ts";

const url = process.env.TEST_DATABASE_URL!;
const schema = `el_board_message_wait_${randomUUID().replaceAll("-", "")}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const projectId = randomUUID(), otherProjectId = randomUUID();
const start = Date.parse("2026-12-16T00:00:00Z");
const at = (seconds: number) => new Date(start + Math.round(seconds * 1000)).toISOString();

before(() => migrate(url, schema));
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
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Fixture',$3),($2,'Other',$3)", [projectId, otherProjectId, at(0)]);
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
