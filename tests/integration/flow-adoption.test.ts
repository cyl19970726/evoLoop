// Dedicated PostgreSQL only. Turning a Flow on for a kind of work leaves the Tasks registered before it alone: their
// deliveries keep their declared-consumer items, which the team's routes never send (the Leader still arranges them,
// as before), and a business-session item is not retried in a loop. Only a Task registered under the Flow is checked
// automatically.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.js";
import { flowProject } from "./flow-fixture.js";

test("a Flow turned on later sends nothing for Tasks registered before it; Tasks registered under it are checked", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }],
    leader: "leader",
    flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    // At first the Flow claims only defects: implementation Tasks are registered the old way.
    patchFlow: text => text.replace("taskKind: [implementation, defect]", "taskKind: [defect]"),
  });
  const before = await p.createTask({ consumer: "dev-check", acceptanceTarget: "named_agent" });
  const businessSession = await p.createTask({ consumer: "dev-check", acceptanceTarget: "business_session" });
  const undeclared = await p.createTask();

  // The Flow is turned on for implementation work.
  const current = (await p.uow.read(p.projectId, reader => reader.flows!.get("code-change")))!;
  await p.apply({ type: "flow.configure", name: "code-change", expectedVersion: current.version, reason: "Turn it on for implementation work",
    spec: { ...current.spec!, for: { taskKind: ["implementation", "defect"] } } });
  const pinned = await p.createTask();
  const proposal = (taskId: string) => p.uow.read(p.projectId, reader => reader.getTaskProposal(taskId));
  for (const old of [before, businessSession, undeclared]) assert.equal((await proposal(old))?.flowName, undefined, "registered before: not pinned");
  assert.equal((await proposal(pinned))?.flowName, "code-change");

  const old = [await p.firstDelivery(before, "impl"), await p.firstDelivery(businessSession, "impl"), await p.firstDelivery(undeclared, "impl")];
  const fresh = await p.firstDelivery(pinned, "impl");
  const oldItems = async () => (await p.pool.query(`SELECT delivery_id,check_id,recipient,state,version,last_reason FROM delivery_acceptance_queue
    WHERE project_id=$1 AND delivery_id=ANY($2::uuid[]) ORDER BY delivery_id`, [p.projectId, old.map(d => d.deliveryId)])).rows;
  const queuedBefore = await oldItems();
  assert.deepEqual(queuedBefore.map(i => [i.check_id, i.state]), [["", "waiting"], ["", "waiting"], ["", "waiting"]], "declared-consumer items, as before");

  // Several ticks with the team's routes: the pinned Task's checks go out, the old items are not touched at all.
  for (let i = 0; i < 3; i++) await p.tickChecks();
  assert.deepEqual(await oldItems(), queuedBefore);
  const sent = (await p.sessionMessages()).filter(m => m.sender_actor_id === p.checkSender.actorId);
  assert.ok(sent.length >= 1);
  assert.ok(sent.every(m => m.context_task_id === pinned), JSON.stringify(sent));
  assert.equal((await p.queue(fresh.deliveryId)).find(i => i.check_id === "check")!.state, "sent");
});

test("an old private route beside the team's: a near one sends only declared items, the very same one sends both", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "architecture", actorId: "architect" }],
    leader: "leader",
    flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    patchFlow: text => text.replace("taskKind: [implementation, defect]", "taskKind: [defect]").replace("to: [check, check-2]", "to: [check]"),
  });
  const declared = await p.createTask({ consumer: "dev-check", acceptanceTarget: "named_agent" });
  // Registered before the Flow is turned on, so not pinned (a Task registered under it that names dev-check is adopted).
  const second = await p.createTask({ consumer: "dev-check", acceptanceTarget: "named_agent" });
  const current = (await p.uow.read(p.projectId, reader => reader.flows!.get("code-change")))!;
  await p.apply({ type: "flow.configure", name: "code-change", expectedVersion: current.version, reason: "Turn it on for implementation work",
    spec: { ...current.spec!, for: { taskKind: ["implementation", "defect"] } } });
  const pinned = await p.createTask();
  const old = await p.firstDelivery(declared, "impl");
  const fresh = await p.firstDelivery(pinned, "impl");
  const state = async (deliveryId: string, check: string) => (await p.queue(deliveryId)).find(i => i.check_id === check)!.state;
  const messagesTo = async (session: string) => (await p.sessionMessages()).filter(m => m.session_id === session).map(m => m.context_task_id);
  const sender = p.checkSender.actorId, checkSession = p.sessions["check"]!, leaderSession = p.sessions["leader"]!;

  // Near: the private route names dev-check with another Session. It takes only the declared-consumer item; the team
  // route keeps only the Flow's check item.
  const near = { projectId: p.projectId, recipient: "dev-check", sessionId: leaderSession, sender };
  const merged = await p.tickChecks([near]);
  assert.deepEqual(merged.overridden, [p.projectId]);
  assert.deepEqual(merged.routes.filter(r => r.recipient === "dev-check").map(r => [r.sessionId, r.scope]).sort(),
    [[checkSession, "checks"], [leaderSession, "declared"]].sort());
  assert.equal(await state(fresh.deliveryId, "check"), "sent");
  assert.deepEqual(await messagesTo(checkSession), [pinned]);
  assert.equal(await state(old.deliveryId, ""), "sent");
  assert.deepEqual(await messagesTo(leaderSession), [declared]);

  // The very same route (recipient, Session and sender all equal to the team route): one route sends both kinds, so a
  // declared item of a Task registered before the Flow goes to the check seat too. This is the documented exception.
  const other = await p.firstDelivery(second, "impl");
  await p.settleMessages(checkSession);
  const same = await p.tickChecks([{ projectId: p.projectId, recipient: "dev-check", sessionId: checkSession, sender }]);
  assert.deepEqual(same.routes.filter(r => r.recipient === "dev-check").map(r => [r.sessionId, r.scope ?? "all"]), [[checkSession, "all"]]);
  assert.equal(await state(other.deliveryId, ""), "sent");
  assert.deepEqual((await messagesTo(checkSession)).at(-1), second);
});

test("a new Task that names a check seat's identity is pinned too, keeps what it wrote, and cannot be arranged a second time by hand", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }],
    leader: "leader",
    flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
  });
  const proposal = (taskId: string) => p.uow.read(p.projectId, reader => reader.getTaskProposal(taskId));
  const asSession = await p.createTask({ consumer: "dev-check", acceptanceTarget: "business_session" });
  const asNamed = await p.createTask({ consumer: "dev-check", acceptanceTarget: "named_agent" });
  const noTarget = await p.createTask({ consumer: "dev-check" });
  // Architecture is not on the Flow's first check step: the Task keeps its own acceptance.
  const outside = await p.createTask({ consumer: "architect", acceptanceTarget: "named_agent" });

  const adopted = await proposal(asSession);
  assert.deepEqual([adopted?.flowName, adopted?.consumer, adopted?.acceptanceTarget, adopted?.flowAdoptedFrom],
    ["code-change", "dev-check", "named_agent", { consumer: "dev-check", acceptanceTarget: "business_session" }]);
  assert.deepEqual((await proposal(asNamed))?.flowAdoptedFrom, { consumer: "dev-check", acceptanceTarget: "named_agent" });
  assert.deepEqual((await proposal(noTarget))?.flowAdoptedFrom, { consumer: "dev-check", acceptanceTarget: null });
  assert.deepEqual([(await proposal(outside))?.flowName, (await proposal(outside))?.flowAdoptedFrom], [undefined, undefined]);
  // The task detail a Leader reads carries the record.
  const detail = await p.workflow.getTask(p.owner, p.projectId, asSession);
  assert.deepEqual((detail as { proposal?: { flowAdoptedFrom?: unknown } }).proposal?.flowAdoptedFrom, { consumer: "dev-check", acceptanceTarget: "business_session" });

  // Its Delivery is queued as Flow checks only, with no declared-consumer item beside them.
  const delivery = await p.firstDelivery(asSession, "impl");
  assert.deepEqual((await p.queue(delivery.deliveryId)).map(i => [i.check_id, i.recipient]), [["check", "dev-check"], ["review", "architect"]]);
  // An update that keeps the acceptance keeps the pin and the record.
  const task = await p.task(asSession);
  await p.apply({ type: "task.update", taskId: asSession, expectedVersion: task.version, title: task.title, content: task.content,
    acceptance: task.acceptance, owner: task.owner, reason: "Reword nothing" });
  assert.deepEqual([(await proposal(asSession))?.flowName, (await proposal(asSession))?.flowAdoptedFrom],
    ["code-change", { consumer: "dev-check", acceptanceTarget: "business_session" }]);

  // A Leader arranging the same Delivery by hand is refused, naming the seats the Flow sent it to.
  const relay = new AcceptanceRelayService({ pool: p.pool, workflow: p.workflow, messages: {} as never, principals: async () => [p.owner],
    canWrite: () => true, leaderSession: async () => p.sessions.leader!, qualify: async () => null, capabilities: async () => [] });
  await assert.rejects(relay.arrange(p.owner, { projectId: p.projectId, operationId: randomUUID(), relayId: randomUUID(), taskId: asSession,
    expectedTaskVersion: (await p.task(asSession)).version, deliveryId: delivery.deliveryId, stage: "candidate", scopeKey: "manual",
    scopeDescription: "Check it again", entrypoint: null, publicationRef: null, mode: "session", recipientActorId: "dev-check",
    sessionId: p.sessions["check-2"]!, senderActorId: "owner", messageId: randomUUID(), messageOperationId: randomUUID(), reason: "Arrange by hand" }),
  (error: { code?: string; message?: string }) => error.code === "ACCEPTANCE_FLOW_DISPATCHED" &&
    /流转 code-change/.test(error.message ?? "") && /check → dev-check/.test(error.message ?? ""));
});

test("writing the adopted values again keeps the pin; a different consumer releases it, visibly; a named consumer with no bound seat is not taken over", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }],
    leader: "leader",
    flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
  });
  const proposal = (taskId: string) => p.uow.read(p.projectId, reader => reader.getTaskProposal(taskId));
  const update = async (taskId: string, fields: Record<string, unknown>) => {
    const task = await p.task(taskId);
    await p.apply({ type: "task.update", taskId, expectedVersion: task.version, title: task.title, content: task.content,
      acceptance: task.acceptance, owner: task.owner, reason: "Write the acceptance as the Leader always does", ...fields });
  };
  // The Leader writes the acceptance the way it always has: the Flow's pin stays.
  const kept = await p.createTask({ consumer: "dev-check", acceptanceTarget: "business_session" });
  await update(kept, { consumer: "dev-check", acceptanceTarget: "business_session" });
  assert.deepEqual([(await proposal(kept))?.flowName, (await proposal(kept))?.acceptanceTarget, (await proposal(kept))?.flowReleasedFrom],
    ["code-change", "named_agent", undefined]);
  // Under way (delivered), writing the original values again is no acceptance change: not refused, pin kept.
  await p.firstDelivery(kept, "impl");
  assert.notEqual((await p.task(kept)).state, "todo");
  await update(kept, { consumer: "dev-check", acceptanceTarget: "business_session" });
  assert.equal((await proposal(kept))?.flowName, "code-change");
  const reopen = await p.task(kept);
  await p.apply({ type: "task.reopen", taskId: kept, expectedVersion: reopen.version, reason: "Change who accepts" });
  // Another consumer releases the pin, and that revision says which Flow revision it left.
  await update(kept, { consumer: "architect", acceptanceTarget: "named_agent" });
  const released = await proposal(kept);
  assert.deepEqual([released?.flowName, released?.consumer, released?.flowReleasedFrom?.flowName], [undefined, "architect", "code-change"]);
  assert.equal(typeof released?.flowReleasedFrom?.flowVersion, "number");

  // No seat of dev-check is bound to a Session: the pick would be someone else, so the Task is not taken over.
  const { rows: [team] } = await p.pool.query("SELECT version,spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [p.projectId]);
  await p.pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,$2,$3,'owner','unbind',now())",
    [p.projectId, team.version + 1, { ...team.spec, members: team.spec.members.map((m: { actorId: string; sessionId?: string }) =>
      m.actorId === "dev-check" ? { ...m, sessionId: undefined } : m) }]);
  const unbound = await p.createTask({ consumer: "dev-check", acceptanceTarget: "business_session" });
  assert.deepEqual([(await proposal(unbound))?.flowName, (await proposal(unbound))?.consumer, (await proposal(unbound))?.acceptanceTarget],
    [undefined, "dev-check", "business_session"]);
});
