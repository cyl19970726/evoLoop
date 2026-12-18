// Dedicated PostgreSQL only. One identity signing for two check seats (the dev instance's dev-check runs in two
// Sessions): automatic checks are shared between the seats, each seat's Session gets only its own items, and a rework
// goes back to the seat that saw the work.
import assert from "node:assert/strict";
import test from "node:test";
import { flowProject } from "./flow-fixture.js";

test("two seats of one check identity share the Flow's checks, each in its own Session, and a rework returns to its seat", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }],
    leader: "leader",
    flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
  });
  const seatOf = async (deliveryId: string) => (await p.pool.query(`SELECT seat_session_id FROM delivery_acceptance_queue
    WHERE project_id=$1 AND delivery_id=$2 AND check_id='check'`, [p.projectId, deliveryId])).rows[0]?.seat_session_id;

  const a = await p.createTask(), b = await p.createTask();
  const first = await p.firstDelivery(a, "impl");
  const second = await p.firstDelivery(b, "impl");
  // Both items go to the identity; the second Delivery goes to the seat with fewer open checks.
  assert.deepEqual((await p.queue(first.deliveryId)).map(i => [i.check_id, i.recipient]), [["check", "dev-check"], ["review", "architect"]]);
  assert.equal(await seatOf(first.deliveryId), p.sessions["check"]);
  assert.equal(await seatOf(second.deliveryId), p.sessions["check-2"]);

  // One tick sends each item to its own seat's Session; neither Session gets the other's.
  const merged = await p.tickChecks();
  assert.deepEqual(merged.routes.filter(r => r.recipient === "dev-check").map(r => r.sessionId).sort(),
    [p.sessions["check"], p.sessions["check-2"]].sort());
  // Both check items go out in the same tick; the one architecture Session takes its two items one at a time.
  const checkState = async (deliveryId: string) => (await p.queue(deliveryId)).find(i => i.check_id === "check")!.state;
  assert.deepEqual([await checkState(first.deliveryId), await checkState(second.deliveryId)], ["sent", "sent"]);
  const checkMessages = (await p.sessionMessages()).filter(m => m.sender_actor_id === p.checkSender.actorId &&
    (m.session_id === p.sessions["check"] || m.session_id === p.sessions["check-2"]));
  assert.deepEqual(checkMessages.map(m => [m.session_id, m.context_task_id]).sort(),
    [[p.sessions["check"], a], [p.sessions["check-2"], b]].sort());

  // The second seat signs as the shared identity; its failure goes back to the author, and the rework comes back to it,
  // even though the first seat is now the idle one.
  await p.observe("check", a, first.deliveryId, "used");
  await p.observe("architecture", b, second.deliveryId, "used");
  await p.observe("check-2", b, second.deliveryId, "failed", [{ number: 1, result: "failed", reason: "Misses the edge case" }]);
  const rework = await p.reworkDelivery(b, "impl");
  assert.equal(await seatOf(rework.deliveryId), p.sessions["check-2"]);
  await p.withdrawStale("check-2");
  await p.withdrawStale("architecture");
  await p.settleMessages(p.sessions["architecture"]!);
  await p.tickChecks();
  assert.equal(await checkState(rework.deliveryId), "sent");
  await p.observe("check-2", b, rework.deliveryId, "used");
  await p.observe("architecture", b, rework.deliveryId, "used");
  await p.apply(await p.closeCommand(b, rework.deliveryId));
  assert.equal((await p.task(b)).state, "done");
});
