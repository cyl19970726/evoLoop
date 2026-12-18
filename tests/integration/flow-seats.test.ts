// Dedicated PostgreSQL only. One identity signing for two check seats (the dev instance's dev-check runs in two
// Sessions): automatic checks are shared between the seats, each seat's Session gets only its own items, and a rework
// goes back to the seat that saw the work.
import assert from "node:assert/strict";
import test from "node:test";
import { deferAcceptance, listAcceptanceQueue, nextAcceptance } from "@evoloop/adapter-postgres/acceptance-queue";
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

type TeamMember = { name: string; roleId: string; actorId: string; sessionId?: string };
const seats = [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
  { name: "check-2", actorId: "dev-check" }, { name: "architecture", actorId: "architect" }];
async function seatProject(t: Parameters<typeof flowProject>[0], only = seats) {
  const p = await flowProject(t, { seats: only, leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    patchFlow: text => only.some(s => s.name === "check-2") ? text : text.replace("to: [check, check-2]", "to: [check]") });
  /** Write the next team revision the way team.configure stores it, with the members changed. */
  const reviseTeam = async (change: (members: TeamMember[]) => TeamMember[]) => {
    const { rows: [current] } = await p.pool.query("SELECT version,spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [p.projectId]);
    await p.pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,$2,$3,'owner','revise',now())",
      [p.projectId, current.version + 1, { ...current.spec, members: change(current.spec.members) }]);
  };
  const checkItem = async (deliveryId: string) => (await p.pool.query(`SELECT state,seat_session_id,session_id FROM delivery_acceptance_queue
    WHERE project_id=$1 AND delivery_id=$2 AND check_id='check'`, [p.projectId, deliveryId])).rows[0] as { state: string; seat_session_id: string | null; session_id: string | null };
  return { ...p, reviseTeam, checkItem };
}

test("an item whose seat left the team is taken by the identity's current seat: a swapped Session, a removed member", async t => {
  const p = await seatProject(t, seats.filter(s => s.name !== "check-2"));
  const a = await p.createTask();
  const first = await p.firstDelivery(a, "impl");
  const old = p.sessions["check"]!;
  assert.equal((await p.checkItem(first.deliveryId)).seat_session_id, old);
  // The check member's Session is swapped for a new one of the same identity before anything was sent.
  await p.reserveSeat("check-new", p.principal("dev-check"), p.roleId);
  await p.reviseTeam(members => members.map(m => m.name === "check" ? { ...m, sessionId: p.sessions["check-new"] } : m));
  await p.tickChecks();
  // The Session that took it is its seat from now on.
  assert.deepEqual(await p.checkItem(first.deliveryId), { state: "sent", seat_session_id: p.sessions["check-new"], session_id: p.sessions["check-new"] });
});

test("a removed seat's item goes to the identity's other seat", async t => {
  const p = await seatProject(t);
  const a = await p.createTask(), b = await p.createTask();
  await p.firstDelivery(a, "impl");
  const second = await p.firstDelivery(b, "impl");
  assert.equal((await p.checkItem(second.deliveryId)).seat_session_id, p.sessions["check-2"]);
  await p.reviseTeam(members => members.filter(m => m.name !== "check-2"));
  await p.observe("check", a, (await p.pool.query("SELECT delivery_id FROM delivery WHERE project_id=$1 AND task_id=$2", [p.projectId, a])).rows[0].delivery_id, "used");
  await p.settleMessages(p.sessions["check"]!);
  await p.tickChecks();
  await p.settleMessages(p.sessions["check"]!);
  await p.tickChecks();
  assert.deepEqual([(await p.checkItem(second.deliveryId)).state, (await p.checkItem(second.deliveryId)).session_id], ["sent", p.sessions["check"]]);
});

test("with nobody on the step bound in the team, the item keeps no seat and goes out once the team is fixed", async t => {
  const p = await seatProject(t, seats.filter(s => s.name !== "check-2"));
  const bound = p.sessions["check"]!;
  await p.reviseTeam(members => members.map(m => m.name === "check" ? { name: m.name, roleId: m.roleId, actorId: m.actorId } : m));
  const a = await p.createTask();
  const first = await p.firstDelivery(a, "impl");
  assert.deepEqual(await p.checkItem(first.deliveryId), { state: "waiting", seat_session_id: null, session_id: null });
  await p.reviseTeam(members => members.map(m => m.name === "check" ? { ...m, sessionId: bound } : m));
  await p.tickChecks();
  assert.deepEqual([(await p.checkItem(first.deliveryId)).state, (await p.checkItem(first.deliveryId)).session_id], ["sent", bound]);
});

test("a rework goes to the identity's other seat when the seat that saw it is closed", async t => {
  const p = await seatProject(t);
  const a = await p.createTask();
  const first = await p.firstDelivery(a, "impl");
  assert.equal((await p.checkItem(first.deliveryId)).seat_session_id, p.sessions["check"]);
  await p.tickChecks();
  await p.observe("architecture", a, first.deliveryId, "used");
  await p.observe("check", a, first.deliveryId, "failed", [{ number: 1, result: "failed", reason: "Misses the edge case" }]);
  await p.pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE project_id=$1 AND session_id=$2", [p.projectId, p.sessions["check"]]);
  const rework = await p.reworkDelivery(a, "impl");
  assert.equal((await p.checkItem(rework.deliveryId)).seat_session_id, p.sessions["check-2"]);
});

test("a sent check of a replaced Delivery no longer counts against its seat", async t => {
  const p = await seatProject(t);
  const a = await p.createTask();
  const first = await p.firstDelivery(a, "impl");
  await p.tickChecks();
  // Architecture returns it before the check seat looked: the seat's sent item on the first Delivery is never observed.
  await p.observe("architecture", a, first.deliveryId, "failed", [{ number: 1, result: "failed", reason: "Crosses the boundary" }]);
  await p.withdrawStale("check");
  await p.withdrawStale("architecture");
  await p.settleMessages(p.sessions["architecture"]!);
  await p.settleMessages(p.sessions["check"]!);
  const rework = await p.reworkDelivery(a, "impl");
  await p.tickChecks();
  assert.equal((await p.checkItem(rework.deliveryId)).state, "sent");
  await p.observe("check", a, rework.deliveryId, "used");
  // The seat has nothing open now: the next Task's check goes to it, by the written order.
  const b = await p.createTask();
  const next = await p.firstDelivery(b, "impl");
  assert.equal((await p.checkItem(next.deliveryId)).seat_session_id, p.sessions["check"]);
});

test("a seat spelled in capitals in team.yml is still that seat: its item is not handed to the identity's other seat", async t => {
  const p = await seatProject(t);
  const a = await p.createTask(), b = await p.createTask();
  await p.firstDelivery(a, "impl");
  const second = await p.firstDelivery(b, "impl");
  const seat2 = p.sessions["check-2"]!;
  assert.equal((await p.checkItem(second.deliveryId)).seat_session_id, seat2);
  await p.reviseTeam(members => members.map(m => m.name === "check-2" ? { ...m, sessionId: seat2.toUpperCase() } : m));
  // check's Session does not see check-2's item; check-2's still does.
  const listed = async (sessionId: string) => (await listAcceptanceQueue(p.pool, { projectId: p.projectId, recipient: "dev-check", sessionId,
    sender: "owner" } as never)).map(i => i.deliveryId);
  assert.ok(!(await listed(p.sessions["check"]!)).includes(second.deliveryId));
  assert.ok((await listed(seat2.toUpperCase())).includes(second.deliveryId));
});

test("a rework goes to the identity's other seat when the seat that saw it has its recovery gate closed", async t => {
  const p = await seatProject(t);
  const a = await p.createTask();
  const first = await p.firstDelivery(a, "impl");
  assert.equal((await p.checkItem(first.deliveryId)).seat_session_id, p.sessions["check"]);
  await p.tickChecks();
  await p.observe("architecture", a, first.deliveryId, "used");
  await p.observe("check", a, first.deliveryId, "failed", [{ number: 1, result: "failed", reason: "Misses the edge case" }]);
  // The Session stays ready, but its recovery gate is blocked.
  await p.pool.query(`INSERT INTO session_recovery_gate(project_id,session_id,version,phase,reason,updated_at) VALUES($1,$2,1,'blocked','test',now())
    ON CONFLICT (project_id,session_id) DO UPDATE SET phase='blocked',version=session_recovery_gate.version+1`, [p.projectId, p.sessions["check"]]);
  const rework = await p.reworkDelivery(a, "impl");
  assert.equal((await p.checkItem(rework.deliveryId)).seat_session_id, p.sessions["check-2"]);
});

test("a reservation sent back to waiting keeps the stale seat: the identity's other seat can still take the item", async t => {
  const p = await seatProject(t);
  const a = await p.createTask();
  const first = await p.firstDelivery(a, "impl");
  assert.equal((await p.checkItem(first.deliveryId)).seat_session_id, p.sessions["check"]);
  // check's Session is swapped: the item's seat is stale. The new Session reserves it, then the send is refused.
  await p.reserveSeat("check-new", p.principal("dev-check"), p.roleId);
  await p.reviseTeam(members => members.map(m => m.name === "check" ? { ...m, sessionId: p.sessions["check-new"] } : m));
  const route = (sessionId: string) => ({ projectId: p.projectId, recipient: "dev-check", sessionId, sender: "owner" });
  const job = await nextAcceptance(p.pool, route(p.sessions["check-new"]!) as never);
  assert.equal(job?.deliveryId, first.deliveryId);
  await deferAcceptance(p.pool, job!, "SESSION_UNAVAILABLE");
  const item = await p.checkItem(first.deliveryId);
  assert.deepEqual([item.state, item.seat_session_id], ["waiting", p.sessions["check"]]);
  const listed = (await listAcceptanceQueue(p.pool, route(p.sessions["check-2"]!) as never)).map(i => i.deliveryId);
  assert.ok(listed.includes(first.deliveryId), "check-2 can take it");
});
