// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { TaskAttentionPump } from "../../apps/coordinator/src/task-attention/pump.js";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

const database = process.env.TEST_DATABASE_URL;
if (!database || !/^\/evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(database).pathname)) throw new Error("A dedicated evoloop_*_test database is required");
const hour = 60 * 60 * 1000, T0 = Date.parse("2026-12-19T01:00:00.000Z");

/** A review that only could not check something starts no rework, so something else has to end the wait: the Leader is told, and again when it doubles. */
test("a Delivery left at 'not checked yet' reaches the Leader 8 hours after it was delivered, however often the consumer records that again", async t => {
  const schema = `unchecked_reminder_${randomUUID().replaceAll("-", "")}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); const admin = new pg.Client({ connectionString: database }); await admin.connect(); try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } });
  let clock = T0;
  const now = () => new Date(clock).toISOString(), projectId = randomUUID(), taskId = randomUUID();
  const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const consumer: Principal = { actorId: "checker", projectIds: [projectId], permissions: ["task"], decisions: false };
  const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now }, ids: { next: randomUUID },
    hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") } });
  const applied = async (who: Principal, command: Record<string, unknown>) => {
    const r = await workflow.execute(who, { ...command, projectId, operationId: randomUUID() } as never);
    assert.equal(r.status, "applied", JSON.stringify(r)); return r as typeof r & { version: number; revisionId?: string };
  };
  await applied(lead, { type: "project.create", title: "Unchecked reminder" });
  const owner = fixtureRoleId("unchecked-owner"); await seedFixtureRole(pool, projectId, owner);
  const errors: unknown[] = [];
  const pump = new TaskAttentionPump({ pool, projects: async () => [projectId], canWrite: () => true, now, onError: error => errors.push(error), pollIntervalMs: 24 * hour });
  const evaluate = async (at: number) => { clock = at; await pump.tick(); assert.deepEqual(errors, []); };
  const items = async () => (await pool.query("SELECT phase,signal,severity FROM task_attention_item WHERE project_id=$1 AND state='open'", [projectId])).rows;
  const told = async () => (await pool.query("SELECT count(*)::int AS n FROM leader_result_notice WHERE project_id=$1 AND kind='task_attention'", [projectId])).rows[0].n;

  const created = await applied(lead, { type: "task.create", taskId, title: "Waits for a verdict", content: "# Waits", acceptance: "The review passed", owner, consumer: "checker", acceptanceTarget: "named_agent" });
  const started = await applied(lead, { type: "task.start", taskId, expectedVersion: created.version, reason: "Start" });
  const delivery = await applied(lead, { type: "delivery.record", taskId, expectedVersion: started.version, artifactRef: "fixture:result", artifactRevision: "r1", contentHash: "a".repeat(64),
    technicalResult: "passed", technicalEvidence: "ok", reason: "Delivered" });
  const uncheckedAt = async (at: number) => { clock = at; await applied(consumer, { type: "observation.record", taskId, deliveryId: delivery.revisionId, observer: "checker", observerKind: "agent",
    result: "notUsed", evidence: "No verdict yet", reason: "Waits for the review", conditionResults: [{ number: 1, result: "notChecked" }] }); };

  await uncheckedAt(T0 + hour);
  await uncheckedAt(T0 + 7 * hour);
  await evaluate(T0 + 8 * hour - 60_000);
  assert.deepEqual(await items(), []);
  await evaluate(T0 + 8 * hour);
  assert.deepEqual(await items(), [{ phase: "awaiting_acceptance", signal: "stage_overdue", severity: "watch" }]);
  assert.equal(await told(), 1);
  // Recording it once more neither withdraws the reminder nor starts the clock again.
  await uncheckedAt(T0 + 9 * hour);
  await evaluate(T0 + 10 * hour);
  assert.equal(await told(), 1);
  await evaluate(T0 + 16 * hour);
  assert.deepEqual((await items()).map(item => item.severity), ["urgent"]);
  assert.equal(await told(), 2);
});
