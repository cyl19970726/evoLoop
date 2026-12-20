// Dedicated PostgreSQL only. A checker's turn on a Flow check item that ends without an observation is told to the Leader
// once, at once; before this the item counted as started and nobody heard of it again.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { escalateFlowChecks } from "@evoloop/adapter-postgres/acceptance-queue";
import { flowProject } from "./flow-fixture.js";

test("a checker's turn that ended without a conclusion is one immediate Leader notice; a recorded one, or one still in hand, is none", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }],
    leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url), patchFlow: text => text.replace("to: [check, check-2]", "to: [check]") });
  const taskId = await p.createTask();
  const first = await p.firstDelivery(taskId, "impl");
  await p.tickChecks();
  const messageOf = async (check: string) => (await p.pool.query("SELECT message_id FROM delivery_acceptance_queue WHERE project_id=$1 AND delivery_id=$2 AND check_id=$3",
    [p.projectId, first.deliveryId, check])).rows[0].message_id as string;
  const turn = async (messageId: string, seat: string, actor: string, state: "running") => p.pool.query(`INSERT INTO session_message_processing(project_id,
    processing_id,message_id,session_id,operation_id,receiver_actor_id,read_only_policy_fingerprint,state,version,started_at,updated_at,native_turn_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,1,now(),now(),$9)`, [p.projectId, randomUUID(), messageId, p.sessions[seat], randomUUID(), actor, "a".repeat(64), state, `turn-${messageId}`]);
  const finish = (messageId: string) => p.pool.query("UPDATE session_message_processing SET state='completed',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2", [p.projectId, messageId]);
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);

  const [check, review] = [await messageOf("check"), await messageOf("review")];
  await turn(check, "check", "dev-check", "running");
  assert.equal(await escalateFlowChecks(p.pool, at(6)), 0, "a turn under way is not over");
  await finish(check);
  assert.equal(await escalateFlowChecks(p.pool, at(1)), 0, "five minutes to record after the turn");

  // Asked to go on: while that message of the same Task is in hand, nothing is raised.
  const again = randomUUID();
  await p.pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,context_task_id,context_task_revision_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner',$5,$6,'继续','processing',1,now(),now())`, [p.projectId, again, randomUUID(), p.sessions["check"], taskId, (await p.task(taskId)).currentRevisionId]);
  await turn(again, "check", "dev-check", "running");
  assert.equal(await escalateFlowChecks(p.pool, at(6)), 0);
  await finish(again);
  assert.equal(await escalateFlowChecks(p.pool, at(6)), 1);
  assert.equal(await escalateFlowChecks(p.pool, at(6)), 0, "once per item");
  assert.deepEqual(await p.notices("check_not_recorded"), [{ kind: "check_not_recorded", level: "immediate", source_actor_id: "dev-check", ref: `flow-check:${first.deliveryId}:check` }]);

  // The other checker records its conclusion in its turn: nothing to tell.
  await turn(review, "architecture", "architect", "running");
  await p.observe("architecture", taskId, first.deliveryId, "used");
  await finish(review);
  assert.equal(await escalateFlowChecks(p.pool, at(6)), 0);
});
