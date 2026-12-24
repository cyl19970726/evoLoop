// The owner's terminals on record (migration 209, PgTerminals): once per operation, closed once with the first reason, the processes noted
// for after a kill, and the terminals this machine left open. Never their content.
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { migrate } from "@evoloop/adapter-postgres";
import { PgTerminals } from "@evoloop/adapter-postgres/terminal";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_terminal_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
before(async () => { await migrate(url!, schema); });
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  // IF EXISTS: when the migration failed the schema may not be there, and the cleanup must not hide that failure.
  try { await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await c.end(); }
});

test("one terminal per operation; closed once, the first reason kept; processes noted; what a machine left open", async () => {
  const terminals = new PgTerminals(pool);
  const projectId = randomUUID(), sessionId = randomUUID(), operationId = randomUUID(), at = "2026-12-24T10:00:00.000Z";
  const row = { projectId, terminalId: randomUUID(), sessionId, operationId, actorId: "owner", withCommand: true, host: "mini", at };
  const first = await terminals.claim(row);
  assert.equal(first?.created, true);
  const again = await terminals.claim({ ...row, terminalId: randomUUID() });
  assert.deepEqual([again?.created, again?.record.terminalId], [false, row.terminalId], "the same operation: the same terminal, never a second");
  assert.equal(await terminals.claim({ ...row, terminalId: randomUUID(), sessionId: randomUUID() }), null, "the same operation for another Session is not this terminal");
  await terminals.started(projectId, row.terminalId, { pid: 4321, startedAt: at, tty: "ttys009" });
  await terminals.snapshot(projectId, row.terminalId, [{ pid: 4321, startedAt: at }, { pid: 4400, startedAt: "2026-12-24T10:01:00.000Z" }]);
  assert.deepEqual((await terminals.leftOpen("mini")).map(r => [r.terminalId, r.pid, r.tty, r.processes.length]), [[row.terminalId, 4321, "ttys009", 2]]);
  assert.deepEqual(await terminals.leftOpen("another-machine"), []);
  await terminals.close(projectId, row.terminalId, "unattended", "2026-12-25T10:00:00.000Z", null);
  await terminals.close(projectId, row.terminalId, "service_stopped", "2026-12-25T11:00:00.000Z", 0);
  const closed = (await terminals.terminal(projectId, row.terminalId))!;
  assert.deepEqual([closed.closeReason, closed.closedAt, closed.withCommand], ["unattended", "2026-12-25T10:00:00.000Z", true]);
  assert.deepEqual(await terminals.leftOpen("mini"), []);
  const columns = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='terminal_session'`, [schema])).rows.map(r => r.column_name);
  assert.ok(!columns.some(c => /command_text|output|input|content/.test(c)), "no column for what was typed or printed");
});
