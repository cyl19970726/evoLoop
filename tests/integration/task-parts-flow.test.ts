// Dedicated PostgreSQL only. A Flow looks at one commit, so a Task it takes over asks for no pieces and its Deliveries bring none:
// refused when it is written, with the way out in the words, and nothing about a Task without pieces changes. A handoff to an acceptor
// lists the pieces of the fixed Delivery beside its entry.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { WorkflowService } from "@evoloop/core";
import { SessionMessageService } from "@evoloop/core/session-messages";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.js";
import { flowProject } from "./flow-fixture.js";

const seats = [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
  { name: "check-2", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }];
const pr = (head: string) => ({ artifactRef: "https://github.com/owner/repo/pull/7", artifactRevision: head.repeat(40), contentHash: head.repeat(64) });

test("a Task its Flow takes over asks for no pieces and brings none; the same Task with an acceptor of its own does", async t => {
  const p = await flowProject(t, { seats, leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url) });
  const parts = [{ kind: "pull_request" }, { kind: "document", name: "装法" }];
  const create = (fields: Record<string, unknown>) => ({ type: "task.create", taskId: randomUUID(), title: "Change", content: "Make it.", acceptance: "1. It works.", owner: p.roleId, kind: "implementation", ...fields });
  for (const fields of [{ parts }, { parts, consumer: "dev-check" }]) {
    const refused = await p.refuse(create(fields));
    assert.equal(refused.code, "TASK_PARTS_UNSUPPORTED");
    assert.match(refused.message, /由流转 code-change 接走.*写明 consumer/);
  }
  const own = create({ parts, consumer: "somebody-else" });
  await p.apply(own);
  assert.equal((await p.workflow.getTask(p.owner, p.projectId, own.taskId)).proposal?.flowName, undefined);

  const pinned = await p.createTask(), detail = await p.workflow.getTask(p.owner, p.projectId, pinned);
  assert.equal(detail.proposal?.flowName, "code-change");
  const update = { type: "task.update", taskId: pinned, expectedVersion: 1, title: "Change", content: detail.task.content, owner: p.roleId, reason: "Ask for more" };
  assert.equal((await p.refuse({ ...update, parts })).code, "TASK_PARTS_UNSUPPORTED");
  const { deliveryId } = await p.firstDelivery(pinned, "impl");
  assert.ok(deliveryId, "one thing is handed in as before");
  const more = await p.refuse({ type: "delivery.record", taskId: pinned, expectedVersion: (await p.task(pinned)).version, ...pr("b"), technicalResult: "passed",
    technicalEvidence: "Checked", reason: "Again", parts: [{ kind: "link", name: "说明", artifactRef: "https://example.test/a", artifactRevision: "2026-12-26" }] }, p.actors.impl);
  assert.equal(more.code, "TASK_PARTS_UNSUPPORTED");
  assert.match(more.message, /流转只看提交号/);

  // What a method page asks for by itself is not put on a Task its Flow takes over: it would be refused for words nobody wrote.
  const workflow = new WorkflowService({ uow: p.uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash: text => createHash("sha256").update(text).digest("hex") },
    taskMethods: { describe: async name => ({ name, title: "改软件", maturity: "trial", parts: ["pull_request"] }), resultReviewer: () => null } });
  const wanted = async (fields: Record<string, unknown>) => {
    const { type, ...rest } = create({ method: "method-change-software", ...fields });
    const made = await workflow.execute(p.owner, { type, projectId: p.projectId, operationId: randomUUID(), ...rest } as never);
    assert.equal(made.status, "applied", JSON.stringify(made));
    return (await workflow.getTask(p.owner, p.projectId, rest.taskId as string)).proposal;
  };
  const taken = await wanted({});
  assert.deepEqual([taken?.flowName, "parts" in taken!], ["code-change", false]);
  assert.deepEqual((await wanted({ consumer: "somebody-else" }))?.parts, [{ kind: "pull_request", name: "PR", fromMethod: true }]);
});

test("a handoff lists what this Delivery brings beside its entry; for a single thing the message is word for word what it was", async t => {
  const p = await flowProject(t, { seats, leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    patchFlow: text => text.replace("taskKind: [implementation, defect]", "taskKind: [defect]") });
  const messages = new SessionMessageService({ uow: p.uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, grantFor: async () => null });
  const relay = new AcceptanceRelayService({ pool: p.pool, workflow: p.workflow, messages, principals: async () => [p.owner], canWrite: () => true,
    leaderSession: async () => null, qualify: async () => null, capabilities: async () => [] });
  // A handoff goes to a Session bound to its Role; the fixture's seats are only in the team.
  await p.pool.query(`INSERT INTO role_session_binding(project_id,binding_id,role_id,session_id,role_revision_id,actor_id,note,created_at_utc)
    SELECT $1,$2,$3,$4,current_revision_id,'owner','fixture',now() FROM role_definition WHERE project_id=$1 AND role_id=$3`, [p.projectId, randomUUID(), p.roleId, p.sessions.check]);
  const link = (name: string, length = 0) => ({ kind: "link", name, artifactRef: `https://example.test/${"a".repeat(length)}`, artifactRevision: "2026-12-26" });
  /** The text sent for a Task that asks for `parts`, whose Delivery brings `given`. */
  const sent = async (parts?: unknown[], given?: unknown[]) => {
    const taskId = await p.createTask({ consumer: "dev-check", acceptanceTarget: "business_session", ...(parts && { parts }) });
    const { deliveryId } = await p.firstDelivery(taskId, "impl", { ...pr("a"), ...(given && { parts: given }) } as never);
    const ids = { relayId: randomUUID(), messageId: randomUUID() }, task = await p.task(taskId);
    await relay.arrange(p.owner, { projectId: p.projectId, taskId, deliveryId, expectedTaskVersion: task.version, operationId: randomUUID(), ...ids, stage: "candidate", scopeKey: "use",
      scopeDescription: "Use it", entrypoint: "https://example.test/", publicationRef: null, mode: "session", recipientActorId: "dev-check", sessionId: p.sessions.check!,
      senderActorId: p.owner.actorId, messageOperationId: randomUUID(), reason: "Try it" });
    await relay.tick([p.projectId]);
    const { rows } = await p.pool.query("SELECT content FROM session_message WHERE message_id=$1", [ids.messageId]);
    assert.equal(rows.length, 1, JSON.stringify((await p.pool.query("SELECT state,blocked_reason FROM task_acceptance_relay WHERE relay_id=$1", [ids.relayId])).rows));
    return (rows[0].content as string).replaceAll(taskId, "TASK").replaceAll(task.currentRevisionId, "REVISION").replaceAll(deliveryId, "DELIVERY").replaceAll(ids.relayId, "RELAY");
  };
  const plain = await sent(), wanted = [{ kind: "pull_request" }, { kind: "link", name: "说明" }];
  assert.match(plain, /入口：https:\/\/example\.test\/。请先读/);
  const listed = `；这次交的 2 样：PR ${pr("a").artifactRef}（${"a".repeat(40)}），链接「说明」 https://example.test/（2026-12-26）`;
  assert.equal(await sent(wanted, [link("说明")]), plain.replace("。请先读", `${listed}。请先读`));
  assert.match(await sent([{ kind: "pull_request", name: "服务端" }, wanted[1]], [link("说明")]), /；这次交的 2 样：PR「服务端」 /, "by the names this Task gives them");
  // Addresses that would not fit a message are left to the Delivery itself.
  assert.match(await sent(wanted, [link("说明", 3500)]), /；这次交的 2 样：PR，链接「说明」，地址看当前 Delivery。请先读/);
});
