// Dedicated PostgreSQL only. A checker's turn on a Flow check item that ends without an observation is told to the Leader
// once, at once; before this the item counted as started and nobody heard of it again.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { escalateFlowChecks } from "@evoloop/adapter-postgres/acceptance-queue";
import { squadDayFacts } from "@evoloop/adapter-postgres/squad-day";
import { standsStillKinds } from "@evoloop/core/squads";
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

test("a verdict step already answered by the gate line in the reviewer's own Delivery is not told as unrecorded; without the line it is", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }],
    leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url), patchFlow: text => text.replace("to: [check, check-2]", "to: [check]")
      .replace("to: [architecture]\n      required: true", "to: [architecture]\n      required: true\n      when: nominated\n      accept: verdict") });
  const reviewed = async () => {
    const taskId = await p.createTask(), commit = randomUUID().replaceAll("-", "").padEnd(40, "0");
    await p.pool.query(`INSERT INTO session_message_review_nomination(project_id,message_id,operation_id,nominator_class,sender_actor_id,
      session_id,context_task_id,context_task_revision_id,content,created_at) VALUES($1,$2,$3,'leader','owner',$4,$5,$6,'要求架构审核 team/repo#7',now())`,
    [p.projectId, randomUUID(), randomUUID(), p.sessions["architecture"], taskId, (await p.task(taskId)).currentRevisionId]);
    const { deliveryId } = await p.firstDelivery(taskId, "impl", { artifactRevision: commit });
    await p.settleMessages(p.sessions["architecture"]!);
    await p.tickChecks();
    // The reviewer's turn on the item ends with no observation on this Delivery.
    await p.settleMessages(p.sessions["architecture"]!);
    return { taskId, commit, deliveryId };
  };
  const signed = await reviewed();
  const own = await p.firstDelivery(await p.createTask({ kind: "validation", title: "Review team/repo#7" }), "architecture",
    { technicalEvidence: `读过改动\n架构审核 team/repo#7 ${signed.taskId} ${signed.commit} 通过` });
  // The gate reads the line from a business Session's sealed Run submission; record that the review Delivery came that way.
  const submission = randomUUID(), zero = "0".repeat(64);
  await p.pool.query(`INSERT INTO ordinary_run_submission(project_id,submission_id,run_id,task_id,session_id,task_revision_id,run_input_hash,
      operation_id,command_hash,delivery_operation_id,delivery_intent,submitted_by,state,version,created_at_utc,updated_at_utc)
    SELECT d.project_id,$3,d.run_id,d.task_id,u.session_id,u.task_revision_id,u.input_hash,$5,$4,$6,
      jsonb_build_object('artifactRef',d.artifact_ref,'artifactRevision',d.artifact_revision,'contentHash',$4::text,'technicalResult','passed',
        'technicalEvidence',d.technical_evidence,'reason','review'),'architect','submitted',1,now(),now()
    FROM delivery d JOIN runtime_run u ON u.project_id=d.project_id AND u.run_id=d.run_id WHERE d.project_id=$1 AND d.delivery_id=$2`,
  [p.projectId, own.deliveryId, submission, zero, randomUUID(), randomUUID()]);
  await p.pool.query(`UPDATE ordinary_run_submission SET state='sealing',version=2,expected_task_version=1,terminal_run_version=1,
    sealed_by='fixture-sealer',delivery_command_hash=$3,updated_at_utc=now() WHERE project_id=$1 AND submission_id=$2`, [p.projectId, submission, zero]);
  await p.pool.query(`UPDATE ordinary_run_submission SET state='sealed',version=3,delivery_id=$3,updated_at_utc=now()
    WHERE project_id=$1 AND submission_id=$2`, [p.projectId, submission, own.deliveryId]);
  const silent = await reviewed();
  await escalateFlowChecks(p.pool, new Date(Date.now() + 6 * 60_000));
  assert.deepEqual((await p.notices("check_not_recorded")).map(n => n.ref), [`flow-check:${silent.deliveryId}:review`]);
});

test("what a squad's day calls standing still is the check the notice named: another one's word does not end it, that checker's turn or word does", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }],
    leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url), patchFlow: text => text.replace("to: [check, check-2]", "to: [check]") });
  const taskId = await p.createTask(), { deliveryId } = await p.firstDelivery(taskId, "impl");
  await p.tickChecks();
  const now = new Date().toISOString();
  const stands = async () => (await squadDayFacts(p.pool, p.projectId, { from: now, to: now, stands: standsStillKinds, owner: null })).stuck.map(row => row.kind);
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const message = (await p.pool.query("SELECT message_id FROM delivery_acceptance_queue WHERE project_id=$1 AND delivery_id=$2 AND check_id='check'", [p.projectId, deliveryId])).rows[0].message_id as string;

  assert.equal(await escalateFlowChecks(p.pool, at(24 * 60)), 2, "neither checker has started");
  await p.observe("architecture", taskId, deliveryId, "used");
  assert.deepEqual(await stands(), ["check_not_started"], "the other checker's word is not this one's");
  await p.pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,read_only_policy_fingerprint,state,version,started_at,updated_at,native_turn_id)
    VALUES($1,$2,$3,$4,$5,'dev-check',$6,'running',1,now(),now(),'turn-check')`, [p.projectId, randomUUID(), message, p.sessions["check"], randomUUID(), "a".repeat(64)]);
  assert.deepEqual(await stands(), [], "started, and still at it");
  await p.pool.query("UPDATE session_message_processing SET state='completed',version=version+1,updated_at=now() WHERE project_id=$1 AND message_id=$2", [p.projectId, message]);
  assert.equal(await escalateFlowChecks(p.pool, at(6)), 1);
  assert.deepEqual(await stands(), ["check_not_recorded"]);
  await p.observe("check", taskId, deliveryId, "used");
  assert.deepEqual(await stands(), []);
});
