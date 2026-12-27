// Dedicated PostgreSQL only. What the work index says about a Task in a Flow is what closing does: while a required step has
// not passed, nobody is told that only closing is left. A 要使用者定 verdict waits in the owner's 待我决定 and its answer
// goes back to the reviewer.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readLeaderWorkTask } from "@evoloop/adapter-postgres/work-index";
import { readDecisionsForMe } from "@evoloop/adapter-postgres/decisions-for-me";
import { dueDecisionDeliveries, ensureDecisionDeliveries } from "@evoloop/adapter-postgres/decision-delivery";
import { decisionMessageText } from "../../apps/coordinator/src/decision-delivery/pump.js";
import { packetContent } from "../../apps/coordinator/src/leader-results/pump.js";
import { flowProject } from "./flow-fixture.js";

const seats = [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
  { name: "architecture", actorId: "architect" }];
const reviewOnNomination = (text: string) => text
  .replace("to: [check, check-2]", "to: [check]")
  .replace("to: [architecture]\n      required: true", "to: [architecture]\n      required: true\n      when: nominated\n      accept: verdict");

async function project(t: Parameters<typeof flowProject>[0], projectOwner?: string, patchFlow = reviewOnNomination) {
  const p = await flowProject(t, { seats, leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    patchFlow, ...(projectOwner ? { projectOwner } : {}) });
  const nominate = async (taskId: string) => {
    await p.pool.query(`INSERT INTO session_message_review_nomination(project_id,message_id,operation_id,nominator_class,sender_actor_id,
      session_id,context_task_id,context_task_revision_id,content,created_at) VALUES($1,$2,$3,'leader','owner',$4,$5,$6,'要求架构审核 team/repo#7',now())`,
    [p.projectId, randomUUID(), randomUUID(), p.sessions["architecture"], taskId, (await p.task(taskId)).currentRevisionId]);
  };
  const verdict = (taskId: string, deliveryId: string, value: "pass" | "changes" | "reject" | "owner", reason: string = value) =>
    p.apply({ type: "observation.record", taskId, deliveryId, observer: "architect", observerKind: "agent",
      result: { pass: "used", changes: "failed", reject: "failed", owner: "notUsed" }[value], verdict: value, evidence: "Read the change", reason }, p.actors["architecture"]);
  const index = async (taskId: string) => (await readLeaderWorkTask(p.pool, p.projectId, taskId))!;
  /** The index and the close command must agree: "only closing is left" exactly when closing is accepted. */
  const agree = async (taskId: string, deliveryId: string, closable: boolean) => {
    const item = await index(taskId);
    assert.equal(item.phase === "awaiting_close", closable, `${item.phase}: ${item.nextAction}`);
    if (!closable) {
      const refused = await p.refuse(await p.closeCommand(taskId, deliveryId));
      assert.equal(refused.code, "FLOW_CHECKS_INCOMPLETE");
      assert.doesNotMatch(item.nextAction, /只差负责关闭/);
    }
    return item;
  };
  return { ...p, nominate, verdict, index, agree };
}

test("the work index says what the Delivery still waits for, and 'only closing is left' exactly when closing is accepted", async t => {
  const p = await project(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  let item = await p.agree(taskId, first.deliveryId, false);
  assert.equal(item.phase, "awaiting_acceptance");
  assert.deepEqual(item.flowSteps?.map(s => [s.checkId, s.verdict, s.state, s.actorId]), [["check", false, "waiting", "dev-check"], ["review", true, "waiting", "architect"]]);
  assert.match(item.nextAction, /check 步等 dev-check 验收；review 步等 architect 给架构结论。这些都通过后才能关闭/);

  // 12-20: after the check seat's use the index said "不需要再验收，只差关闭" while the verdict was still missing.
  await p.observe("check", taskId, first.deliveryId, "used");
  item = await p.agree(taskId, first.deliveryId, false);
  assert.equal(item.phase, "awaiting_acceptance");
  assert.match(item.nextAction, /^review 步等 architect 给架构结论/);
  assert.deepEqual([item.responsible.kind, item.responsible.id], ["consumer", "architect"]);
  assert.deepEqual(item.timing.current.waitingFor, { kind: "consumer", id: "architect" });
  assert.equal(item.timing.current.stage, "awaiting_acceptance");
  await p.tickChecks();
  // The reviewer finds it in their own list, with the way to answer; the check seat, who has answered, does not.
  const [waiting] = await p.mine("architecture");
  assert.deepEqual([waiting!["taskId"], waiting!["flowStep"]], [taskId, { checkId: "review", verdict: true }]);
  assert.deepEqual((waiting!["observation"] as { verdict: unknown }).verdict, { required: true, result: { pass: "used", changes: "failed", reject: "failed", owner: "notUsed" } });
  assert.deepEqual(await p.mine("check"), []);
  const told = async () => { const found = await p.uow.transaction(p.projectId, tx => tx.leaderNoticePackets!.listLeaderNoticeCandidates(50)); return found; };
  await p.pool.query("UPDATE leader_result_notice SET via_packet=true WHERE project_id=$1 AND state='pending'", [p.projectId]);
  const used = (await told()).filter(n => n.kind === "observation_used");
  assert.deepEqual(used.map(n => n.flowText), ["流转还差：review 步等 architect 给架构结论"]);
  assert.match(packetContent(p.projectId, randomUUID(), used.map(n => ({ ...n }))), /流转还差：review 步等 architect/);

  await p.verdict(taskId, first.deliveryId, "pass");
  item = await p.agree(taskId, first.deliveryId, true);
  assert.match(item.nextAction, /流转要求的检查都已通过/);
  await p.pool.query("UPDATE leader_result_notice SET via_packet=true WHERE project_id=$1 AND state='pending'", [p.projectId]);
  assert.ok((await told()).filter(n => n.kind === "observation_used").every(n => n.flowText === "流转要求的检查都已通过，可以关闭"));
  await p.apply(await p.closeCommand(taskId, first.deliveryId));
  assert.equal((await p.index(taskId)).phase, "closed");
});

test("a 要改 before the check seat's use stays rework: the later use does not turn it into 'only closing is left'", async t => {
  const p = await project(t);
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  await p.verdict(taskId, first.deliveryId, "changes");
  await p.observe("check", taskId, first.deliveryId, "used");
  const item = await p.agree(taskId, first.deliveryId, false);
  assert.equal(item.phase, "rework");
  assert.match(item.nextAction, /^review 步判要改（architect）；在原 Task 安排返工/);
  assert.equal(item.timing.current.stage, "rework");
  assert.equal(item.sentBack, true);
  // Given out again it is written anew, and what was handed over is of an older revision: who asked for the change still sent it back.
  const entry = (await p.workflow.listSessionLineEntries(p.owner, p.projectId, p.sessions["impl"]!)).find(each => each.taskId === taskId);
  if (entry) await p.apply({ type: "line.remove", entryId: entry.id, expectedVersion: entry.version, reason: "Redo by hand" });
  for (const type of ["task.reopen", "task.start"]) await p.apply({ type, taskId, expectedVersion: (await p.task(taskId)).version, reason: "Rework" });
  const redone = await p.index(taskId);
  assert.deepEqual([redone.phase === "rework", redone.sentBack], [false, true]);
  // Without a nomination only the check step counts, and nothing about a review is said.
  const plain = await p.createTask();
  const only = await p.firstDelivery(plain, "impl");
  assert.deepEqual((await p.agree(plain, only.deliveryId, false)).flowSteps?.map(s => s.checkId), ["check"]);
  await p.observe("check", plain, only.deliveryId, "used");
  await p.agree(plain, only.deliveryId, true);
});

test("要使用者定 is in the owner's list at once, the Task says it waits for them, and the answer goes back to the reviewer", async t => {
  const p = await project(t, "boss");
  const taskId = await p.createTask({ title: "换存储" });
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  await p.observe("check", taskId, first.deliveryId, "used");
  await p.verdict(taskId, first.deliveryId, "owner", "旧数据要不要一起搬。搬要停机十分钟；不搬旧记录就查不到");
  const boss = p.decider!;
  const list = (await readDecisionsForMe(p.pool, p.projectId, boss, true)).items;
  assert.equal(list.length, 1);
  const asked = list[0]! as Extract<(typeof list)[number], { kind: "decision_request" }>;
  assert.deepEqual([asked.kind, asked.taskId, asked.title, asked.proposedBy, asked.sessionId], ["decision_request", taskId, "架构审核要你定：换存储", "architect", p.sessions["architecture"]]);
  assert.deepEqual(asked.readerBrief, { question: "架构审核要你定：换存储", facts: ["旧数据要不要一起搬", "搬要停机十分钟", "不搬旧记录就查不到"] });
  let item = await p.agree(taskId, first.deliveryId, false);
  assert.equal(item.phase, "awaiting_acceptance");
  assert.match(item.nextAction, /review 步的结论是要使用者定（architect），等 boss 决定/);
  assert.deepEqual([item.responsible.kind, item.responsible.id], ["user", "boss"]);
  assert.equal(item.timing.current.stage, "awaiting_acceptance");
  // The Leader still hears about it at once, and no rework was made.
  assert.equal((await p.notices("review_needs_owner")).length, 1);

  await p.apply({ type: "decision.request.answer", requestId: asked.id, expectedVersion: 1, answer: "一起搬" }, boss);
  item = await p.agree(taskId, first.deliveryId, false);
  assert.match(item.nextAction, /使用者已答复，等 architect 按答复重新给架构结论/);
  assert.deepEqual([item.responsible.kind, item.responsible.id], ["consumer", "architect"]);
  await ensureDecisionDeliveries(p.pool);
  const [job] = await dueDecisionDeliveries(p.pool, 5);
  assert.equal(job!.originSessionId, p.sessions["architecture"]);
  assert.match(decisionMessageText(job!, true), new RegExp(`答案：一起搬[\\s\\S]*交付 ${first.deliveryId} 给的“要使用者定”。请按答复在同一份交付上重新记一次结论`));
  await p.verdict(taskId, first.deliveryId, "pass");
  await p.agree(taskId, first.deliveryId, true);
  await p.apply(await p.closeCommand(taskId, first.deliveryId));
});

test("a verdict given before the owner answers takes the question off their list; with no owner configured nothing is asked", async t => {
  const p = await project(t, "boss");
  const taskId = await p.createTask();
  await p.nominate(taskId);
  const first = await p.firstDelivery(taskId, "impl");
  await p.verdict(taskId, first.deliveryId, "owner");
  assert.equal((await readDecisionsForMe(p.pool, p.projectId, p.decider!, true)).items.length, 1);
  await p.verdict(taskId, first.deliveryId, "pass");
  assert.deepEqual((await readDecisionsForMe(p.pool, p.projectId, p.decider!, true)).items, []);
  const state = await p.pool.query("SELECT state,withdrawn_reason FROM decision_request WHERE project_id=$1", [p.projectId]);
  assert.deepEqual(state.rows.map(r => r.state), ["withdrawn"]);

  const without = await project(t);
  const other = await without.createTask();
  await without.nominate(other);
  const delivered = await without.firstDelivery(other, "impl");
  await without.verdict(other, delivered.deliveryId, "owner");
  assert.equal((await without.pool.query("SELECT count(*)::int n FROM decision_request WHERE project_id=$1", [without.projectId])).rows[0].n, 0);
  const item = await without.index(other);
  assert.deepEqual([item.phase, item.responsible.kind, item.responsible.id], ["awaiting_acceptance", "consumer", "dev-check"]);
  assert.match(item.nextAction, /check 步等 dev-check 验收；review 步的结论是要使用者定（architect），等使用者决定/);
});

test("an answer that only could not check something waits for the same member, unless it did send the work back", async t => {
  // Two plain required steps, so the second checker is not the Task's declared consumer.
  const p = await project(t, undefined, text => text.replace("to: [check, check-2]", "to: [check]"));
  const states = async (taskId: string) => (await p.index(taskId)).flowSteps!.map(s => [s.checkId, s.state, s.unchecked]);
  const reworkOf = async (taskId: string) => (await p.pool.query(`SELECT o.observer FROM session_line_entry e JOIN consumer_observation o
    ON o.project_id=e.project_id AND o.observation_id=e.rework_observation_id WHERE e.project_id=$1 AND e.task_id=$2`, [p.projectId, taskId])).rows.map(r => r.observer);
  const unchecked = [{ number: 1, result: "notChecked" as const }];

  // The first checker's real failure made the rework entry; the second one's "not checked yet" adds none and is no failure of its own.
  const both = await p.createTask();
  const first = await p.firstDelivery(both, "impl");
  await p.observe("check", both, first.deliveryId, "failed", [{ number: 1, result: "failed", reason: "Wrong output" }]);
  await p.observe("architecture", both, first.deliveryId, "notUsed", unchecked);
  assert.deepEqual(await reworkOf(both), ["dev-check"]);
  assert.deepEqual(await states(both), [["check", "failed", false], ["review", "waiting", true]]);
  const item = await p.agree(both, first.deliveryId, false);
  assert.equal(item.phase, "rework");
  assert.match(item.nextAction, /^check 步没过（dev-check）；在原 Task 安排返工/);

  // Alone, the index says whatever really happened: rework exactly when the answer made a rework entry.
  const alone = await p.createTask();
  const second = await p.firstDelivery(alone, "impl");
  await p.observe("check", alone, second.deliveryId, "used");
  await p.observe("architecture", alone, second.deliveryId, "notUsed", unchecked);
  const sentBack = (await reworkOf(alone)).length > 0;
  assert.deepEqual((await states(alone))[1], sentBack ? ["review", "failed", false] : ["review", "waiting", true]);
  const told = await p.agree(alone, second.deliveryId, false);
  assert.equal(told.phase, sentBack ? "rework" : "awaiting_acceptance");
  if (!sentBack) {
    await p.tickChecks();
    assert.match(told.nextAction, /^review 步还有条目没核到，没有判作者要改，不用返工；缺的证据到了，由 architect 对同一份交付重新登记/);
    assert.deepEqual([told.responsible.kind, told.responsible.id], ["consumer", "architect"]);
    assert.deepEqual((await p.mine("architecture")).map(m => m["taskId"]).includes(alone), true);
  }
  // The evidence came: the same member settles the same Delivery either way, and it closes.
  await p.observe("architecture", alone, second.deliveryId, "used");
  assert.deepEqual((await states(alone))[1], ["review", "passed", false]);
});

test("the declared consumer's 'not checked yet' does not hide a 要改 that did send the work back", async t => {
  const p = await project(t);
  for (const verdictFirst of [false, true]) {
    const taskId = await p.createTask();
    await p.nominate(taskId);
    const first = await p.firstDelivery(taskId, "impl");
    if (verdictFirst) await p.verdict(taskId, first.deliveryId, "changes");
    await p.observe("check", taskId, first.deliveryId, "notUsed", [{ number: 1, result: "notChecked" }]);
    if (!verdictFirst) await p.verdict(taskId, first.deliveryId, "changes");
    const item = await p.agree(taskId, first.deliveryId, false);
    assert.equal(item.phase, "rework", `verdict first: ${verdictFirst}`);
    assert.match(item.nextAction, /review 步判要改（architect）；在原 Task 安排返工/);
  }
});
