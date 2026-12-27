// Dedicated PostgreSQL only. A Flow review step that applies only to nominated Tasks and is settled by a named verdict
// on the Delivery's commit (flow YAML round 2, gaps 2 and 5): an unnominated Delivery closes on the check alone; a
// nomination before or after the Delivery queues a review of it; each new commit needs its own 通过; a commit that
// already has a verdict is not queued again; 要使用者定 tells the Leader and sends nothing back. The checkers and the
// author of a Delivery may talk about it inside its Task even when team channels do not list them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readLeaderWorkTask } from "@evoloop/adapter-postgres/work-index";
import { communicationRule } from "@evoloop/core";
import { squadDayFacts } from "@evoloop/adapter-postgres/squad-day";
import { standsStillKinds } from "@evoloop/core/squads";
import { flowProject } from "./flow-fixture.js";

const seats = [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
  { name: "architecture", actorId: "architect" }, { name: "other", actorId: "dev-other" }];
const reviewOnNomination = (text: string) => text
  .replace("to: [check, check-2]", "to: [check]")
  .replace("to: [architecture]\n      required: true", "to: [architecture]\n      required: true\n      when: nominated\n      accept: verdict");

async function reviewProject(t: Parameters<typeof flowProject>[0], patchFlow = reviewOnNomination) {
  const p = await flowProject(t, { seats, leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    patchFlow });
  /** What the Leader's `要求架构审核` message does: one nomination row, which also posts the message to architecture. */
  const nominate = async (taskId: string, pr = 7) => {
    const task = await p.task(taskId);
    await p.pool.query(`INSERT INTO session_message_review_nomination(project_id,message_id,operation_id,nominator_class,sender_actor_id,
      session_id,context_task_id,context_task_revision_id,content,created_at) VALUES($1,$2,$3,'leader','owner',$4,$5,$6,$7,now())`,
    [p.projectId, randomUUID(), randomUUID(), p.sessions["architecture"], taskId, task.currentRevisionId, `要求架构审核 team/repo#${pr}`]);
  };
  const verdict = (taskId: string, deliveryId: string, value: "pass" | "changes" | "reject" | "owner", as = "architecture") =>
    p.apply({ type: "observation.record", taskId, deliveryId, observer: p.actors[as]!.actorId, observerKind: "agent",
      result: { pass: "used", changes: "failed", reject: "failed", owner: "notUsed" }[value], verdict: value,
      evidence: "Read the change at its commit", reason: value }, p.actors[as]);
  const checks = async (deliveryId: string) => (await p.queue(deliveryId)).map(i => i.check_id);
  const close = async (taskId: string, deliveryId: string) => p.run(await p.closeCommand(taskId, deliveryId), p.owner);
  /** What a squad's day says stands still now. */
  const stands = async (now = new Date().toISOString()) => (await squadDayFacts(p.pool, p.projectId, { from: now, to: now, stands: standsStillKinds, owner: null })).stuck;
  return { ...p, nominate, verdict, checks, close, stands };
}

test("an unnominated Delivery closes on its check alone; a nomination after it queues the review of that Delivery", async t => {
  const p = await reviewProject(t);
  const low = await p.createTask();
  const first = await p.firstDelivery(low, "impl");
  assert.deepEqual(await p.checks(first.deliveryId), ["check"]);
  await p.observe("check", low, first.deliveryId, "used");
  await p.apply(await p.closeCommand(low, first.deliveryId));
  assert.equal((await p.task(low)).state, "done");

  // Nominated after the Delivery: the review step exists from then on, for the Delivery on the table.
  const late = await p.createTask();
  const delivered = await p.firstDelivery(late, "impl");
  await p.observe("check", late, delivered.deliveryId, "used");
  assert.deepEqual(await p.checks(delivered.deliveryId), ["check"]);
  await p.nominate(late);
  assert.deepEqual(await p.checks(delivered.deliveryId), ["check", "review"]);
  assert.deepEqual((await p.queue(delivered.deliveryId)).find(i => i.check_id === "review")?.recipient, "architect");
  const refused = await p.close(late, delivered.deliveryId);
  assert.equal(refused.status, "rejected");
  assert.match((refused as { message: string }).message, /review \(还没有结论/);
  // Only a member of the review step gives a verdict, and the result must say the same thing.
  assert.equal((await p.refuse({ type: "observation.record", taskId: late, deliveryId: delivered.deliveryId, observer: "dev-check",
    observerKind: "agent", result: "used", verdict: "pass", evidence: "x", reason: "x" }, p.actors["check"])).code, "VERDICT_NOT_REVIEWER");
  assert.equal((await p.refuse({ type: "observation.record", taskId: late, deliveryId: delivered.deliveryId, observer: "architect",
    observerKind: "agent", result: "failed", verdict: "pass", evidence: "x", reason: "x" }, p.actors["architecture"])).code, "VERDICT_RESULT_MISMATCH");
  await p.verdict(late, delivered.deliveryId, "pass");
  await p.apply(await p.closeCommand(late, delivered.deliveryId));
  assert.equal((await p.task(late)).state, "done");
  // A second nomination of a closed Task queues nothing.
  await p.nominate(late, 8);
  assert.deepEqual(await p.checks(delivered.deliveryId), ["check", "review"]);
});

test("nominated before delivery: every new commit is reviewed again, 要改 goes back to the author, an old 通过 does not carry over", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  // The nomination message itself is not a review item: nothing is queued before there is a Delivery.
  assert.equal((await p.pool.query("SELECT count(*)::int n FROM delivery_acceptance_queue WHERE project_id=$1 AND task_id=$2", [p.projectId, taskId])).rows[0].n, 0);
  const first = await p.firstDelivery(taskId, "impl");
  assert.deepEqual(await p.checks(first.deliveryId), ["check", "review"]);
  await p.observe("check", taskId, first.deliveryId, "used");
  await p.verdict(taskId, first.deliveryId, "changes");
  await p.withdrawStale("check");
  await p.withdrawStale("architecture");
  await p.settleMessages(p.sessions["architecture"]!);

  // 要改 returned the Delivery to the author's Session; the rework is a new commit and gets its own review item.
  const rework = await p.reworkDelivery(taskId, "impl");
  assert.deepEqual(await p.checks(rework.deliveryId), ["check", "review"]);
  await p.observe("check", taskId, rework.deliveryId, "used");
  const waiting = await p.close(taskId, rework.deliveryId);
  assert.match((waiting as { message: string }).message, /review \(还没有结论/);
  await p.verdict(taskId, rework.deliveryId, "pass");
  await p.apply(await p.closeCommand(taskId, rework.deliveryId));
  assert.equal((await p.task(taskId)).state, "done");
});

test("a commit that already has a verdict is not queued again, and the gate's marker line counts as one", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  const commit = "c".repeat(40);
  const first = await p.firstDelivery(taskId, "impl", { artifactRef: "https://github.com/team/repo/pull/7", artifactRevision: commit });
  await p.observe("check", taskId, first.deliveryId, "used");
  // Architecture signed the commit the way the merge gate reads it, in a Delivery of its own review Task.
  const review = await p.createTask({ kind: "validation", title: "Review team/repo#7" });
  const signed = await p.firstDelivery(review, "architecture", { technicalEvidence: `读过改动\n架构审核 team/repo#7 ${taskId} ${commit} 通过` });
  // The gate reads marker lines from a business Session's sealed Run submission; record that the review Delivery came that way.
  const zero = "0".repeat(64);
  const submission = randomUUID();
  await p.pool.query(`INSERT INTO ordinary_run_submission(project_id,submission_id,run_id,task_id,session_id,task_revision_id,run_input_hash,
      operation_id,command_hash,delivery_operation_id,delivery_intent,submitted_by,state,version,created_at_utc,updated_at_utc)
    SELECT d.project_id,$3,d.run_id,d.task_id,u.session_id,u.task_revision_id,u.input_hash,$5,$4,$6,
      jsonb_build_object('artifactRef',d.artifact_ref,'artifactRevision',d.artifact_revision,'contentHash',$4::text,'technicalResult','passed',
        'technicalEvidence',d.technical_evidence,'reason','review'),'architect','submitted',1,now(),now()
    FROM delivery d JOIN runtime_run u ON u.project_id=d.project_id AND u.run_id=d.run_id WHERE d.project_id=$1 AND d.delivery_id=$2`,
  [p.projectId, signed.deliveryId, submission, zero, randomUUID(), randomUUID()]);
  await p.pool.query(`UPDATE ordinary_run_submission SET state='sealing',version=2,expected_task_version=1,terminal_run_version=1,
    sealed_by='fixture-sealer',delivery_command_hash=$3,updated_at_utc=now() WHERE project_id=$1 AND submission_id=$2`, [p.projectId, submission, zero]);
  await p.pool.query(`UPDATE ordinary_run_submission SET state='sealed',version=3,delivery_id=$3,updated_at_utc=now()
    WHERE project_id=$1 AND submission_id=$2`, [p.projectId, submission, signed.deliveryId]);
  await p.nominate(taskId);
  assert.deepEqual(await p.checks(first.deliveryId), ["check"], "the commit already has 通过: no review item");
  await p.apply(await p.closeCommand(taskId, first.deliveryId));
  assert.equal((await p.task(taskId)).state, "done");
});

test("要使用者定 tells the Leader at once, sends nothing back to the author, and the Task waits", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  await p.observe("check", taskId, first.deliveryId, "used");
  await p.verdict(taskId, first.deliveryId, "owner");
  assert.deepEqual((await p.notices("review_needs_owner")).map(n => [n.kind, n.level, n.source_actor_id]), [["review_needs_owner", "immediate", "architect"]]);
  assert.deepEqual(await p.notices("observation_failed"), []);
  const lines = await p.pool.query("SELECT count(*)::int n FROM session_line_entry WHERE project_id=$1 AND task_id=$2 AND source='rework'", [p.projectId, taskId]);
  assert.equal(lines.rows[0].n, 0);
  assert.match(((await p.close(taskId, first.deliveryId)) as { message: string }).message, /review \(要使用者定/);
  // In a squad's day it stands still until there is another verdict: somebody trying the work decides nothing for the owner.
  const stands = async () => (await p.stands()).map(row => [row.kind, row.since]);
  const [asked] = await stands();
  assert.equal(asked![0], "review_needs_owner");
  await p.observe("check", taskId, first.deliveryId, "used");
  await p.verdict(taskId, first.deliveryId, "owner");
  assert.deepEqual(await stands(), [asked], "asked once more, it waits since the first time");
  // Once decided, the same commit can still be passed.
  await p.verdict(taskId, first.deliveryId, "pass");
  assert.deepEqual(await stands(), []);
  await p.apply(await p.closeCommand(taskId, first.deliveryId));
});

test("only a 要使用者定 verdict skips the rework: a check seat's plain notUsed on the same kind of Task still goes back to the author", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  await p.verdict(taskId, first.deliveryId, "owner");
  const reworks = async () => (await p.pool.query("SELECT count(*)::int n FROM session_line_entry WHERE project_id=$1 AND task_id=$2 AND source='rework'",
    [p.projectId, taskId])).rows[0].n;
  assert.equal(await reworks(), 0);
  // The check seat's notUsed carries no verdict: the existing rule applies, one rework item and the observation notice.
  await p.observe("check", taskId, first.deliveryId, "notUsed", [{ number: 1, result: "failed", reason: "Not usable as delivered" }]);
  assert.equal(await reworks(), 1);
  assert.deepEqual((await p.notices("observation_failed")).map(n => n.source_actor_id), ["dev-check"]);
  assert.equal((await p.notices("review_needs_owner")).length, 1);
});

test("the review step's message says how to give the verdict, and plain use without one is refused; the check seat's plain use stands", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  await p.settleMessages(p.sessions["architecture"]!);
  await p.tickChecks();
  const sent = (await p.pool.query(`SELECT session_id,content FROM session_message WHERE project_id=$1 AND context_task_id=$2
    AND (content LIKE '请独立验收%' OR content LIKE '请审核%')`, [p.projectId, taskId])).rows as { session_id: string; content: string }[];
  const toArchitecture = sent.find(m => m.session_id === p.sessions["architecture"])!, toCheck = sent.find(m => m.session_id === p.sessions["check"])!;
  assert.match(toArchitecture.content, /带 verdict/);
  // It asks for a verdict, not for an acceptance: a reviewer told to accept refused to sign in another seat's place.
  assert.match(toArchitecture.content, /^请审核任务.*不是替验收者签收/);
  assert.match(toCheck.content, /^请独立验收任务/);
  assert.doesNotMatch(toCheck.content, /verdict/);
  // The receipt check builds the very same text (a different one would be held as a receipt conflict).
  const expected = (await p.pool.query(`SELECT acceptance_dispatch_content($1,$2,'architect',flow_check_accepts_verdict($3,$2,'review')) AS a,
    acceptance_dispatch_content($1,$2,'dev-check',flow_check_accepts_verdict($3,$2,'check')) AS c`, [taskId, first.deliveryId, p.projectId])).rows[0];
  assert.deepEqual([toArchitecture.content, toCheck.content], [expected.a, expected.c]);
  const plain = { type: "observation.record", taskId, deliveryId: first.deliveryId, observerKind: "agent", result: "used",
    evidence: "Read it", reason: "fine", conditionResults: [{ number: 1, result: "passed" }] };
  const refused = await p.refuse({ ...plain, observer: "architect" }, p.actors["architecture"]);
  assert.equal(refused.code, "VERDICT_REQUIRED");
  assert.match(refused.message, /pass 配 result used/);
  await p.apply({ ...plain, observer: "dev-check" }, p.actors["check"]);
});

test("the same commit delivered again after 要改 is not reviewed again: it goes back to the author, and the Task cannot close", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  await p.observe("check", taskId, first.deliveryId, "used");
  await p.verdict(taskId, first.deliveryId, "changes");
  await p.withdrawStale("check");
  await p.withdrawStale("architecture");
  await p.settleMessages(p.sessions["architecture"]!);
  const commit = (await p.pool.query("SELECT artifact_revision FROM delivery WHERE project_id=$1 AND delivery_id=$2", [p.projectId, first.deliveryId])).rows[0].artifact_revision;
  // The author sends the very same commit back.
  const again = await p.reworkDelivery(taskId, "impl", { artifactRevision: commit });
  assert.deepEqual(await p.checks(again.deliveryId), ["check"], "the commit already has a verdict: no review item");
  const reworks = (await p.pool.query(`SELECT rework_delivery_id FROM session_line_entry WHERE project_id=$1 AND task_id=$2 AND source='rework'`,
    [p.projectId, taskId])).rows.map(r => r.rework_delivery_id);
  assert.deepEqual(reworks.sort(), [first.deliveryId, again.deliveryId].sort(), "the 要改 goes back to the author for the new Delivery too");
  await p.observe("check", taskId, again.deliveryId, "used");
  // Its author confirmed the rework before this Delivery; that it came back again waits in the line.
  assert.deepEqual((await readLeaderWorkTask(p.pool, p.projectId, taskId))?.assignment?.notice, { state: "none", words: "没有通知到", by: "line", messageId: null, reason: "排在队伍里，轮到时会通知" });
  assert.match(((await p.close(taskId, again.deliveryId)) as { message: string }).message, /review \(要改/);
  // A new commit is reviewed again.
  const fixed = await p.reworkDelivery(taskId, "impl");
  assert.deepEqual(await p.checks(fixed.deliveryId), ["check", "review"]);

  // What the assignment says of it: the check step's use does not undo what the review step said.
  const notice = async () => (await readLeaderWorkTask(p.pool, p.projectId, taskId))?.assignment?.notice;
  assert.equal((await notice())?.state, "confirmed", "delivered anew");
  await p.verdict(taskId, fixed.deliveryId, "changes");
  await p.observe("check", taskId, fixed.deliveryId, "used");
  assert.deepEqual(await notice(), { state: "none", words: "没有通知到", by: "line", messageId: null, reason: "排在队伍里，轮到时会通知" });
  const entry = (await p.uow.read(p.projectId, reader => reader.sessionLines!.getLiveSessionLineEntryForTask(taskId)))!;
  await p.apply({ type: "line.remove", entryId: entry.id, expectedVersion: entry.version, reason: "Not now" }, p.lineDispatcher);
  assert.deepEqual(await notice(), { state: "none", words: "没有通知到", by: null, messageId: null, reason: "交付被退回了，没有自动通知的记录，可能有人手工说过" });

  // Taken on again since. The same step saying so once more is not a new sending back; after a pass it is, and so is another step's.
  const takeOn = async () => {
    await p.apply({ type: "task.reopen", taskId, expectedVersion: (await p.task(taskId)).version, reason: "Again" });
    await p.apply({ type: "task.start", taskId, expectedVersion: (await p.task(taskId)).version, reason: "Again" });
    const at = await p.task(taskId), held = async () => (await p.uow.read(p.projectId, reader => reader.sessionAssignments!.getTaskSessionAssignment(taskId)))!;
    await p.apply({ type: "task.assignment.set", taskId, expectedTaskVersion: at.version, expectedVersion: (await held()).version, target: { kind: "owned", sessionId: p.sessions["impl"] }, recipientActorId: "dev-impl", reason: "Again" });
    await p.apply({ type: "task.assignment.acknowledge", taskId, expectedVersion: (await held()).version, expectedTaskVersion: at.version, evidence: "Read", verdict: "confirm", plan: "Change it", expectedRevisionId: at.currentRevisionId }, p.actors["impl"]);
    assert.equal((await notice())?.state, "confirmed");
  };
  const unheard = async (why: string) => assert.equal((await notice())?.reason, "交付被退回了，没有自动通知的记录，可能有人手工说过", why);
  await takeOn(); await p.verdict(taskId, fixed.deliveryId, "changes"); assert.equal((await notice())?.state, "confirmed", "one more reason for the same thing");
  await p.observe("check", taskId, fixed.deliveryId, "failed", [{ number: 1, result: "failed", reason: "Does not open" }]); assert.equal((await notice())?.state, "confirmed", "the work was already back");
  await p.verdict(taskId, fixed.deliveryId, "pass"); await unheard("what stands now is what the check step said after that"); await takeOn();
  await p.observe("check", taskId, fixed.deliveryId, "failed", [{ number: 1, result: "failed", reason: "Still does not open" }]); assert.equal((await notice())?.state, "confirmed");
  await p.verdict(taskId, fixed.deliveryId, "changes"); assert.equal((await notice())?.state, "confirmed"); await p.observe("check", taskId, fixed.deliveryId, "used");
  await unheard("passed and then sent back again");
});

test("the same commit delivered again while it waits for 要使用者定 tells the Leader again", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  await p.observe("check", taskId, first.deliveryId, "failed", [{ number: 1, result: "failed", reason: "Needs one more case" }]);
  await p.verdict(taskId, first.deliveryId, "owner");
  await p.withdrawStale("architecture");
  await p.settleMessages(p.sessions["architecture"]!);
  const commit = (await p.pool.query("SELECT artifact_revision FROM delivery WHERE project_id=$1 AND delivery_id=$2", [p.projectId, first.deliveryId])).rows[0].artifact_revision;
  const again = await p.reworkDelivery(taskId, "impl", { artifactRevision: commit });
  assert.deepEqual(await p.checks(again.deliveryId), ["check"]);
  assert.equal((await p.notices("review_needs_owner")).length, 2);
  assert.deepEqual((await p.stands()).map(row => row.kind), ["review_needs_owner"]);
  await p.verdict(taskId, again.deliveryId, "pass");
  assert.deepEqual(await p.stands(), []);
});

test("the author cannot give the verdict on their own Delivery, even as a member of the review step", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const own = await p.firstDelivery(taskId, "architecture");
  const refused = await p.refuse({ type: "observation.record", taskId, deliveryId: own.deliveryId, observer: "architect", observerKind: "agent",
    result: "used", verdict: "pass", evidence: "Mine", reason: "pass" }, p.actors["architecture"]);
  assert.equal(refused.code, "VERDICT_NOT_REVIEWER");
});

test("one identity on both a check step and the review step cannot leave the verdict out; a withdrawn review item no longer asks for one", async t => {
  const p = await flowProject(t, { seats, leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    patchFlow: text => reviewOnNomination(text).replace("to: [check]", "to: [architecture]") });
  const taskId = await p.createTask();
  await p.pool.query(`INSERT INTO session_message_review_nomination(project_id,message_id,operation_id,nominator_class,sender_actor_id,
    session_id,context_task_id,context_task_revision_id,content,created_at) VALUES($1,$2,$3,'leader','owner',$4,$5,$6,'要求架构审核 team/repo#7',now())`,
  [p.projectId, randomUUID(), randomUUID(), p.sessions["architecture"], taskId, (await p.task(taskId)).currentRevisionId]);
  const first = await p.firstDelivery(taskId, "impl");
  assert.deepEqual((await p.queue(first.deliveryId)).map(i => [i.check_id, i.recipient]), [["check", "architect"], ["review", "architect"]]);
  const plain = { type: "observation.record", taskId, observer: "architect", observerKind: "agent", result: "used", evidence: "Read it", reason: "fine", conditionResults: [{ number: 1, result: "passed" }] };
  assert.equal((await p.refuse({ ...plain, deliveryId: first.deliveryId }, p.actors["architecture"])).code, "VERDICT_REQUIRED");
  // One observation with the verdict answers both items.
  await p.apply({ ...plain, deliveryId: first.deliveryId, verdict: "pass" }, p.actors["architecture"]);
  await p.apply(await p.closeCommand(taskId, first.deliveryId));
  assert.equal((await p.task(taskId)).state, "done");

  // A review item that was withdrawn asks for nothing.
  const other = await p.createTask();
  const second = await p.firstDelivery(other, "impl");
  await p.pool.query(`INSERT INTO session_message_review_nomination(project_id,message_id,operation_id,nominator_class,sender_actor_id,
    session_id,context_task_id,context_task_revision_id,content,created_at) VALUES($1,$2,$3,'leader','owner',$4,$5,$6,'要求架构审核 team/repo#8',now())`,
  [p.projectId, randomUUID(), randomUUID(), p.sessions["architecture"], other, (await p.task(other)).currentRevisionId]);
  await p.pool.query("UPDATE delivery_acceptance_queue SET state='withdrawn',version=version+1 WHERE project_id=$1 AND delivery_id=$2 AND check_id='review'",
    [p.projectId, second.deliveryId]);
  await p.apply({ ...plain, taskId: other, deliveryId: second.deliveryId }, p.actors["architecture"]);
});

test("the checkers of a Delivery and its author talk about it inside the Task even where team channels list no pair", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  const participants = await p.uow.read(p.projectId, reader => reader.openTaskCommunicationParticipants!(taskId));
  assert.deepEqual(participants.filter(x => x.flowRole).map(x => [x.actorId, x.flowRole]).sort(),
    [["architect", "checker"], ["dev-check", "checker"], ["dev-impl", "author"]]);
  const say = (sender: string, receiver: string, sessionId: string) => p.uow.read(p.projectId, reader => communicationRule(reader,
    { projectId: p.projectId, sender, receiver, sessionId, taskId, action: "message" },
    { senderClass: "member", receiverClass: "member", explicitMessageGrant: false, taskChannel: () => false }));
  assert.equal(await say("architect", "dev-impl", p.sessions["impl"]!), "task");
  assert.equal(await say("dev-impl", "architect", p.sessions["architecture"]!), "task");
  assert.equal(await say("dev-check", "dev-impl", p.sessions["impl"]!), "task");
  await assert.rejects(say("dev-other", "dev-impl", p.sessions["impl"]!), /COMMUNICATION_TASK_REQUIRED|规则三/);
  await assert.rejects(say("architect", "dev-check", p.sessions["check"]!), /COMMUNICATION_TASK_REQUIRED|规则三/);
  void first;
});

const withReviewCondition = "1. The change works.\n2. 验收席对新头复验通过，架构席对新头具名复审通过。\n3. 由同头具名架构复审确认";

test("acceptance conditions that ask for the architecture verdict: the review step guarantees them, nothing is sent back for them, and nothing closes without it", async t => {
  const p = await reviewProject(t);
  const taskId = randomUUID();
  const created = await p.apply({ type: "task.create", taskId, title: "Change", content: "Make the fixed change.", acceptance: withReviewCondition,
    owner: p.roleId, kind: "implementation" }) as { notices?: string[] };
  assert.match(created.notices!.join(), /第 2、3 条要架构结论：由流转 \S+ 的 review 步给/);
  // Nobody nominated it: the Task's own acceptance asks for the verdict, so the step is there from the first Delivery.
  const first = await p.firstDelivery(taskId, "impl");
  assert.deepEqual(await p.checks(first.deliveryId), ["check", "review"]);
  await p.settleMessages(p.sessions["architecture"]!);
  await p.tickChecks();
  const sent = (await p.pool.query("SELECT content FROM session_message WHERE project_id=$1 AND context_task_id=$2 AND content LIKE '请独立验收%'",
    [p.projectId, taskId])).rows as { content: string }[];
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.content, /第 2、3 条要的架构结论由流转的审核步给，不由你判/);
  assert.match(sent[0]!.content, /不要因此整体记 notUsed，别的条目都通过就整体记 used/);
  assert.deepEqual((await p.pool.query("SELECT outcome FROM automatic_acceptance_reservation_outcome WHERE project_id=$1 AND outcome='conflict'", [p.projectId])).rows, []);

  // The check seat fails them only because the verdict is not there yet: refused with the way to fill it in, nothing goes back.
  const plain = { type: "observation.record", taskId, deliveryId: first.deliveryId, observer: "dev-check", observerKind: "agent", evidence: "Ran it", reason: "checked" };
  const refused = await p.refuse({ ...plain, result: "failed", conditionResults: [{ number: 1, result: "passed" }, { number: 2, result: "passed" },
    { number: 3, result: "failed", reason: "还没有架构复审" }] }, p.actors["check"]);
  assert.equal(refused.code, "CONDITION_OF_REVIEW_STEP");
  assert.match(refused.message, /第 3 条.*notChecked/);
  const reworks = async () => (await p.pool.query("SELECT count(*)::int n FROM session_line_entry WHERE project_id=$1 AND task_id=$2 AND source='rework'",
    [p.projectId, taskId])).rows[0].n;
  assert.equal(await reworks(), 0);
  await p.apply({ ...plain, result: "used", conditionResults: [{ number: 1, result: "passed" }, { number: 2, result: "passed" }, { number: 3, result: "notChecked" }] }, p.actors["check"]);
  // The condition still holds: no close until the reviewer passes this commit.
  assert.match(((await p.close(taskId, first.deliveryId)) as { message: string }).message, /review \(还没有结论/);
  await p.verdict(taskId, first.deliveryId, "pass");
  await p.apply(await p.closeCommand(taskId, first.deliveryId));
  assert.equal((await p.task(taskId)).state, "done");
});

test("a real failure inside such a condition still goes back, and a revision that drops or adds the condition drops or adds the review", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask({ acceptance: withReviewCondition });
  const first = await p.firstDelivery(taskId, "impl");
  await p.observe("check", taskId, first.deliveryId, "failed", [{ number: 1, result: "passed" }, { number: 2, result: "failed", reason: "新头上复验失败：第二项输出不对" },
    { number: 3, result: "failed", reason: "没按架构复审意见改，架构文档也没写新表用途" }]);
  const lines = await p.pool.query("SELECT count(*)::int n FROM session_line_entry WHERE project_id=$1 AND task_id=$2 AND source='rework'", [p.projectId, taskId]);
  assert.equal(lines.rows[0].n, 1);

  const changing = await p.createTask();
  const update = async (acceptance: string, content = "Make the fixed change.") => await p.apply({ type: "task.update", taskId: changing,
    expectedVersion: (await p.task(changing)).version, title: "Change", content, acceptance, owner: p.roleId, reason: "Say what is asked" }) as { notices?: string[] };
  const conditions = async () => (await p.uow.read(p.projectId, r => r.getTaskProposal(changing)))?.flowReviewConditions;
  assert.equal(await conditions(), undefined);
  assert.equal((await update("1. The change works.\n2. 经架构审核通过")).notices?.length, 1);
  assert.deepEqual(await conditions(), [2]);
  // Said once: a later revision with the same conditions stays quiet.
  assert.equal((await update("1. The change works.\n2. 经架构审核通过", "Make it, with tests.")).notices, undefined);
  assert.deepEqual(await conditions(), [2]);
  assert.equal((await update("1. The change works.")).notices, undefined);
  assert.equal(await conditions(), undefined);
  const delivered = await p.firstDelivery(changing, "impl");
  assert.deepEqual(await p.checks(delivered.deliveryId), ["check"]);
});

// Architecture review of 70d65812 (12-21): condition 2 asks the check seat and the reviewer both, and closing excused it whole, so the check
// seat's half could stay notChecked. Only a condition that asks for the verdict alone (3) is the review step's to answer.
test("a condition that asks both the check seat and the reviewer still needs the check seat's result to close; one that asks the reviewer alone does not", async t => {
  const p = await reviewProject(t);
  const taskId = randomUUID();
  const created = await p.apply({ type: "task.create", taskId, title: "Change", content: "Make the fixed change.", acceptance: withReviewCondition,
    owner: p.roleId, kind: "implementation" }) as { notices?: string[] };
  // The creator is told which number the review step answers whole, and that the check seat still answers for the other.
  assert.match(created.notices!.join(), /第 3 条只要架构结论/);
  assert.match(created.notices!.join(), /第 2 条除了架构结论还有别的要核/);
  const first = await p.firstDelivery(taskId, "impl");
  const plain = { type: "observation.record", taskId, deliveryId: first.deliveryId, observer: "dev-check", observerKind: "agent", evidence: "Ran it", reason: "checked" };
  // a. The check seat leaves 2 notChecked, the reviewer passes: the close is refused and names 2, not 3.
  await p.apply({ ...plain, result: "used", conditionResults: [{ number: 1, result: "passed" }, { number: 2, result: "notChecked" }, { number: 3, result: "notChecked" }] }, p.actors["check"]);
  await p.verdict(taskId, first.deliveryId, "pass");
  const refused = await p.close(taskId, first.deliveryId) as { status: string; code: string; message: string };
  assert.deepEqual([refused.status, refused.code], ["rejected", "TASK_CONDITIONS_UNCHECKED"]);
  assert.match(refused.message, /第 2 条还没核/);
  assert.match(refused.message, /第 3 条由架构审核步给结论，不在此列/);
  assert.equal((await p.task(taskId)).state, "in_progress");
  // b. On the same Delivery the check seat signs 2 passed, 3 still notChecked: it closes.
  await p.apply({ ...plain, result: "used", conditionResults: [{ number: 1, result: "passed" }, { number: 2, result: "passed" }, { number: 3, result: "notChecked" }] }, p.actors["check"]);
  const closed = await p.close(taskId, first.deliveryId) as { status: string };
  assert.equal(closed.status, "applied", JSON.stringify(closed));
  assert.equal((await p.task(taskId)).state, "done");
});

test("c. with every check-seat condition passed and only the verdict missing, the Task still does not close", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask({ acceptance: withReviewCondition });
  const first = await p.firstDelivery(taskId, "impl");
  await p.apply({ type: "observation.record", taskId, deliveryId: first.deliveryId, observer: "dev-check", observerKind: "agent", evidence: "Ran it",
    reason: "checked", result: "used", conditionResults: [{ number: 1, result: "passed" }, { number: 2, result: "passed" }, { number: 3, result: "notChecked" }] }, p.actors["check"]);
  const refused = await p.close(taskId, first.deliveryId) as { status: string; message: string };
  assert.equal(refused.status, "rejected");
  assert.match(refused.message, /review \(还没有结论/);
  assert.equal((await p.task(taskId)).state, "in_progress");
});

test("an old proposal that stored a mixed condition among the review's numbers gets no pass for it: closing reads the wording again", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask({ acceptance: withReviewCondition });
  // Proposals store every condition that asks for the verdict, 2 and 3 both, as 70d65812 did; the stored numbers never excuse more than the
  // current wording rule does.
  assert.deepEqual((await p.uow.read(p.projectId, r => r.getTaskProposal(taskId)))?.flowReviewConditions, [2, 3]);
  const first = await p.firstDelivery(taskId, "impl");
  await p.apply({ type: "observation.record", taskId, deliveryId: first.deliveryId, observer: "dev-check", observerKind: "agent", evidence: "Ran it",
    reason: "checked", result: "used", conditionResults: [{ number: 1, result: "passed" }, { number: 2, result: "notChecked" }, { number: 3, result: "notChecked" }] }, p.actors["check"]);
  await p.verdict(taskId, first.deliveryId, "pass");
  const refused = await p.close(taskId, first.deliveryId) as { code: string; message: string };
  assert.equal(refused.code, "TASK_CONDITIONS_UNCHECKED");
  assert.match(refused.message, /第 2 条还没核/);
});

test("each step's guide says what the core asks: the review step's verdict is required and its checklist is optional; the check step's checklist is required", async t => {
  const p = await reviewProject(t);
  const taskId = await p.createTask({ acceptance: withReviewCondition });
  const first = await p.firstDelivery(taskId, "impl");
  await p.settleMessages(p.sessions["architecture"]!);
  await p.tickChecks();
  type Guide = { type: string; observer: string; observerKind: string; verdict?: { required: boolean; result: Record<string, string> };
    conditionResults: { required: boolean; count: number; note?: string } };
  const guideOf = async (seat: string) => ((await p.mine(seat)).find(item => item["taskId"] === taskId)!["observation"]) as Guide;
  const base = (guide: Guide) => ({ type: guide.type, taskId, deliveryId: first.deliveryId, observer: guide.observer, observerKind: guide.observerKind,
    evidence: "Read it at its commit", reason: "as the guide says" });

  const review = await guideOf("architecture");
  assert.deepEqual([review.verdict?.required, review.conditionResults.required, review.conditionResults.count], [true, false, 3]);
  assert.match(review.conditionResults.note!, /可以不写.*要写就/);
  // Leaving out what the guide calls required is refused; the guide's least is accepted.
  assert.equal((await p.refuse({ ...base(review), result: "used" }, p.actors["architecture"])).code, "VERDICT_REQUIRED");
  await p.apply({ ...base(review), verdict: "pass", result: review.verdict!.result["pass"] }, p.actors["architecture"]);
  const stored = (await p.pool.query("SELECT review_verdict, condition_review FROM consumer_observation WHERE project_id=$1 AND delivery_id=$2 AND observer='architect'",
    [p.projectId, first.deliveryId])).rows[0];
  assert.deepEqual([stored.review_verdict, stored.condition_review], ["pass", null]);

  const check = await guideOf("check");
  assert.equal(check.verdict, undefined);
  assert.deepEqual([check.conditionResults.required, check.conditionResults.count], [true, 3]);
  assert.equal((await p.refuse({ ...base(check), result: "used" }, p.actors["check"])).code, "CONDITION_RESULTS_REQUIRED");
  await p.apply({ ...base(check), result: "used",
    conditionResults: Array.from({ length: check.conditionResults.count }, (_, i) => ({ number: i + 1, result: "passed" })) }, p.actors["check"]);
});
