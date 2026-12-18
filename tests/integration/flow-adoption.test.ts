// Dedicated PostgreSQL only. Turning a Flow on for a kind of work leaves the Tasks registered before it alone: their
// deliveries keep their declared-consumer items, which the team's routes never send (the Leader still arranges them,
// as before), and a business-session item is not retried in a loop. Only a Task registered under the Flow is checked
// automatically.
import assert from "node:assert/strict";
import test from "node:test";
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
