// Dedicated PostgreSQL only. The two example project directories applied to an empty project the way
// `evoloop project plan` and `project apply` do, with the steps that stay outside YAML in between (the first Task,
// the decisions on new Roles, identities and their Sessions); then one Task runs through the applied Flow.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { composeTeams, readTeamCompositions } from "../../apps/coordinator/src/team-composition.js";
import { flowProject } from "./flow-fixture.js";

const dev = new URL("../../examples/teams/evoloop-dev/", import.meta.url);
const R = (n: number) => `20000000-0000-4000-8000-00000000030${n}`;

test("the dev-team directory sets up an empty project, and one Task goes delivery, two checks, rework, closed with the Leader only notified", async t => {
  const p = await flowProject(t, { directory: dev, leader: "leader" });

  // Pass 1: the Lead is bootstrapped with its settings; the next Role needs its first Task, which needs an owner Role.
  const first = await p.applyDirectory();
  assert.deepEqual(first.applied, ["role.bootstrap roles/lead.role.yml", "role.settings.configure roles/lead.role.yml"]);
  assert.equal(first.stopped?.step, "role.propose roles/architecture.role.yml");
  await p.apply({ type: "task.create", taskId: "40000000-0000-4000-8000-000000000301", title: "Form the dev team",
    content: "Introduce the dev seats.", acceptance: "1. The seats take work.", owner: R(1), kind: "operation" });

  // Pass 2: the three business Roles are proposed with their settings; the team waits for their decision and Sessions.
  const second = await p.applyDirectory();
  assert.equal(second.applied.filter(s => s.startsWith("role.propose")).length, 3);
  assert.equal(second.applied.filter(s => s.startsWith("role.settings.configure")).length, 3);
  assert.equal(second.stopped?.step, "team.configure team.yml");
  for (const id of [R(2), R(3), R(4)]) {
    const role = (await p.uow.read(p.projectId, r => r.getRole(id)))!;
    await p.apply({ type: "role.decide", roleId: id, expectedVersion: role.version, decision: "accept-trial", reason: "Start the trial" });
  }
  await p.reserveMembers();

  // Pass 3 applies the team and the Flow; pass 4 finds nothing to change.
  const third = await p.applyDirectory();
  assert.deepEqual(third.applied, ["team.configure team.yml", "flow.configure flows/code-change.flow.yml"]);
  assert.equal(third.stopped, null);
  const fourth = await p.applyDirectory();
  assert.deepEqual(fourth.plan.steps, []);
  assert.ok(fourth.plan.changes.every(c => c.action === "unchanged"), JSON.stringify(fourth.plan.changes));

  // A low-risk implementation Task: one check seat, no architecture, closable on the check alone.
  const low = await p.createTask({ owner: R(2) });
  const lowDelivery = await p.firstDelivery(low, "impl");
  assert.deepEqual((await p.queue(lowDelivery.deliveryId)).map(i => i.check_id), ["check"]);
  const seatOf = async (deliveryId: string) => (await p.pool.query(`SELECT seat_session_id FROM delivery_acceptance_queue
    WHERE project_id=$1 AND delivery_id=$2 AND check_id='check'`, [p.projectId, deliveryId])).rows[0]!.seat_session_id;
  const seatName = async (deliveryId: string) => (await seatOf(deliveryId)) === p.sessions.check ? "check" : "check-2";
  await p.observe(await seatName(lowDelivery.deliveryId), low, lowDelivery.deliveryId, "used");
  await p.apply(await p.closeCommand(low, lowDelivery.deliveryId), p.lineDispatcher);

  // A nominated one: check and architecture in parallel, 要改 goes back to the author, the new commit gets both again.
  const taskId = await p.createTask({ owner: R(2) });
  await p.pool.query(`INSERT INTO session_message_review_nomination(project_id,message_id,operation_id,nominator_class,sender_actor_id,
    session_id,context_task_id,context_task_revision_id,content,created_at) VALUES($1,$2,$3,'requirements','demo-requirements',$4,$5,$6,'要求架构审核 team/repo#1',now())`,
  [p.projectId, randomUUID(), randomUUID(), p.sessions.architecture, taskId, (await p.task(taskId)).currentRevisionId]);
  await p.settleMessages(p.sessions.architecture!);
  const delivery = await p.firstDelivery(taskId, "impl");
  await p.tickChecks();
  const queued = await p.queue(delivery.deliveryId);
  assert.deepEqual(queued.map(i => i.check_id), ["check", "review"]);
  assert.ok(queued.every(i => i.state === "sent"), JSON.stringify(queued));
  // Two seats of one identity: the second Task's check went to the other seat.
  const checker = await seatName(delivery.deliveryId);
  assert.notEqual(checker, await seatName(lowDelivery.deliveryId));
  const verdict = (deliveryId: string, value: "changes" | "pass") => p.apply({ type: "observation.record", taskId, deliveryId,
    observer: "demo-architecture", observerKind: "agent", result: value === "pass" ? "used" : "failed", verdict: value,
    evidence: "Read the change at its commit", reason: value }, p.actors.architecture);
  await p.observe(checker, taskId, delivery.deliveryId, "used");
  await verdict(delivery.deliveryId, "changes");
  const rework = await p.reworkDelivery(taskId, "impl");
  await p.withdrawStale(checker);
  await p.withdrawStale("architecture");
  await p.tickChecks();
  assert.deepEqual((await p.queue(rework.deliveryId)).map(i => [i.check_id, i.state]), [["check", "sent"], ["review", "sent"]]);
  await p.observe(checker, taskId, rework.deliveryId, "used");
  await verdict(rework.deliveryId, "pass");
  await p.apply(await p.closeCommand(taskId, rework.deliveryId), p.lineDispatcher);
  assert.equal((await p.task(taskId)).state, "done");

  // Nothing went through the Leader: it sent no message and received none; it has notices.
  const leader = p.actors.leader!.actorId;
  const messages = await p.sessionMessages();
  assert.ok(messages.length > 0);
  assert.deepEqual(messages.filter(m => m.sender_actor_id === leader || m.session_id === p.sessions.leader), []);
  assert.ok((await p.notices()).length > 0);

  // Resident-queue actors: the development Role, shared by impl and impl-hard, takes its primary member; the check Role's
  // two seats sign as one identity, which the team decides.
  const queue = composeTeams({ residentQueue: { roleActors: [{ projectId: p.projectId, roleId: R(2), actorId: "private-dev" },
    { projectId: p.projectId, roleId: R(3), actorId: "private-check" }] }, flowCheckSenders: [] },
  (await readTeamCompositions(p.pool)).filter(c => c.projectId === p.projectId)).residentQueue.roleActors;
  assert.deepEqual(Object.fromEntries(queue.map(r => [r.roleId, r.actorId])),
    { [R(1)]: "demo-leader", [R(2)]: "demo-dev-impl", [R(3)]: "demo-dev-check", [R(4)]: "demo-architecture" });
});

const ops = new URL("../../examples/teams/tokentoearn-ops/", import.meta.url);
const O = (n: number) => `20000000-0000-4000-8000-00000000040${n}`;

test("the ops directory: one group request goes to the developer and the user check, stays in its group, and the Leader is held to the summary", async t => {
  const p = await flowProject(t, { directory: ops, leader: "leader" });
  assert.equal((await p.applyDirectory()).stopped?.step, "role.propose roles/group-assistant.role.yml");
  await p.apply({ type: "task.create", taskId: "40000000-0000-4000-8000-000000000401", title: "Form the ops team",
    content: "Introduce the ops seats.", acceptance: "1. The seats take work.", owner: O(1), kind: "operation" });
  assert.equal((await p.applyDirectory()).stopped?.step, "team.configure team.yml");
  for (const id of [O(2), O(3), O(4)]) {
    const role = (await p.uow.read(p.projectId, r => r.getRole(id)))!;
    await p.apply({ type: "role.decide", roleId: id, expectedVersion: role.version, decision: "accept-trial", reason: "Start the trial" });
  }
  await p.reserveMembers();
  assert.deepEqual((await p.applyDirectory()).applied, ["team.configure team.yml", "flow.configure flows/group-request.flow.yml"]);

  // The JUN group's assistant raises the defect for the developer; the user check must use it before it closes.
  const taskId = await p.createTask({ owner: O(3), kind: "defect", title: "Withdrawal page shows the old balance" });
  const delivery = await p.firstDelivery(taskId, "tte-dev");
  await p.tickChecks();
  assert.deepEqual((await p.queue(delivery.deliveryId)).map(i => [i.check_id, i.recipient, i.state]), [["user-check", "demo-user-check", "sent"]]);
  assert.equal((await p.refuse(await p.closeCommand(taskId, delivery.deliveryId), p.lineDispatcher)).code, "FLOW_CHECKS_INCOMPLETE");
  await p.observe("user-check", taskId, delivery.deliveryId, "used");
  await p.apply(await p.closeCommand(taskId, delivery.deliveryId), p.lineDispatcher);
  assert.equal((await p.task(taskId)).state, "done");

  // The other group's Session heard nothing, and the two group assistants have no channel between them.
  const messages = await p.sessionMessages();
  assert.deepEqual(messages.filter(m => m.session_id === p.sessions["group-hhh"] || m.session_id === p.sessions.leader), []);
  const composed = composeTeams({ sessionMessages: { grants: [] }, leaderResultNotices: { targets: [] }, flowCheckSenders: [] },
    (await readTeamCompositions(p.pool)).filter(c => c.projectId === p.projectId));
  const pairs = composed.teamTaskChannels.get(p.projectId)!;
  assert.ok(pairs.has("demo-group-jun\ndemo-tte-dev") && !pairs.has("demo-group-jun\ndemo-group-hhh") && !pairs.has("demo-group-hhh\ndemo-group-jun"));
  // Notices go to the Leader only at the immediate level; this request raised none, so the Leader is told nothing until the summary.
  assert.equal(composed.leaderResultNotices.targets[0]!.level, "immediate");
  // run_without_submission is the test's own seeding: the signed submission fixture's dispatch does not name the Run.
  const notices = (await p.notices()).filter(n => n.kind !== "run_without_submission");
  assert.ok(notices.length > 0 && notices.every(n => n.level !== "immediate"), JSON.stringify(notices));
});
