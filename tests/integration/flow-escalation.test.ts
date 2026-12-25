// Dedicated PostgreSQL only. The two comm-change escalation cases a Flow now carries besides "not started": the same
// numbered condition sent back twice, and author and checkers going back and forth. Each is one immediate Leader
// notice, raised in the observation's transaction; the work itself still goes straight back to the author.
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PgTaskOrigins } from "@evoloop/adapter-postgres/task-origin";
import { readLeaderWorkTask } from "@evoloop/adapter-postgres/work-index";
import { sendsBack } from "@evoloop/core";
import { OpsAlertPump } from "../../apps/coordinator/src/ops-alerts/pump.js";
import { flowProject } from "./flow-fixture.js";

test("a second return on the same condition and the Nth round trip each tell the Leader once, without relaying the work", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check-2" }, { name: "architecture", actorId: "architect" }],
    leader: "leader",
    flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    patchFlow: text => text.replace(/roundTrips: 3/, "roundTrips: 2"),
  });
  const escalations = async () => (await p.notices()).filter(n => n.kind === "condition_failed_repeatedly" || n.kind === "rework_not_converging");
  const taskId = await p.createTask();
  const first = await p.firstDelivery(taskId, "impl");
  await p.tickChecks();
  await p.observe("check", taskId, first.deliveryId, "used");
  await p.observe("architecture", taskId, first.deliveryId, "notUsed", [{ number: 1, result: "failed", reason: "Breaks the boundary" }]);
  assert.deepEqual(await escalations(), [], "one return is ordinary rework");

  // The rework runs through the author's own Session line and ends in a new Delivery, queued to the same two checkers.
  const second = await p.reworkDelivery(taskId, "impl");
  assert.deepEqual((await p.queue(second.deliveryId)).map(i => [i.check_id, i.recipient]), [["check", "dev-check"], ["review", "architect"]]);
  // The first Delivery's check messages are stale once each checker has observed it: they are withdrawn, the new items go out.
  await p.withdrawStale("check");
  await p.withdrawStale("architecture");
  await p.tickChecks();
  assert.deepEqual((await p.queue(second.deliveryId)).map(i => i.state), ["sent", "sent"]);

  // The same condition fails again on the second Delivery: both thresholds (2) are reached by this one observation.
  await p.observe("architecture", taskId, second.deliveryId, "notUsed", [{ number: 1, result: "failed", reason: "Still breaks it" }]);
  const raised = await escalations();
  assert.deepEqual(raised.map(n => [n.kind, n.level, n.source_actor_id]).sort(),
    [["condition_failed_repeatedly", "immediate", "architect"], ["rework_not_converging", "immediate", "architect"]]);
  assert.ok(raised.some(n => n.ref === `flow-condition:${taskId}:1 x2`));
  assert.ok(raised.some(n => n.ref === `flow-rework:${taskId} x2`));
  // A further return on a Delivery already counted adds nothing.
  await p.observe("check", taskId, second.deliveryId, "failed", [{ number: 1, result: "passed" }]);
  assert.equal((await escalations()).length, 2);
  // Escalation does not take the Task away: once both checkers use the current Delivery, it closes.
  assert.equal((await p.refuse(await p.closeCommand(taskId, second.deliveryId))).code, "FLOW_CHECKS_INCOMPLETE");
  await p.observe("check", taskId, second.deliveryId, "used");
  await p.observe("architecture", taskId, second.deliveryId, "used");
  await p.apply(await p.closeCommand(taskId, second.deliveryId));
  assert.equal((await p.task(taskId)).state, "done");

  // A Task whose declared consumer is not on the Flow's first check step is not pinned, so none of this applies to it.
  const declared = await p.createTask({ consumer: "architect" });
  assert.equal((await p.uow.read(p.projectId, reader => reader.getTaskProposal(declared)))?.flowName, undefined);

  // The Leader's Session neither sent nor received anything: it got notices only.
  const leaderSession = p.sessions["leader"]!;
  assert.ok((await p.sessionMessages()).every(m => m.sender_actor_id !== "owner" && m.session_id !== leaderSession));
});

test("a Task pinned to a Flow keeps the Flow's rule: a check step answered notUsed is a return, also when it only could not check", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check-2" }, { name: "architecture", actorId: "architect" }],
    leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
  });
  const groupId = randomUUID(), sessionId = p.sessions["leader"]!, acting = new Date().toISOString(), origins = new PgTaskOrigins(p.pool, p.projectId);
  await p.apply({ type: "message.group.register", groupId, provider: "wechat", connectionId: "wx", conversationId: "group-1@chatroom", label: "群 1", audience: "agency", ownerActorId: "owner", sessionId, wake: "doorbell" });
  const taskId = await p.createTask();
  await origins.recordOrigin({ taskId, sessionId, groupId, source: "caller", actorId: "owner", at: acting });
  const first = await p.firstDelivery(taskId, "impl");
  await p.tickChecks();
  await p.observe("check", taskId, first.deliveryId, "notUsed", [{ number: 1, result: "notChecked" }]);
  // The group it came from hears of it too, though the Task was started since it was given to the Flow.
  const told = await origins.collect(acting, change => change.kind, new Date().toISOString(), sendsBack as never);
  assert.deepEqual(told.map(notice => [notice.taskId, notice.kind]), [[taskId, "returned"]]);
  // What the work index shows and what the engine does are the same: rework is shown, and rework is queued.
  const shown = await readLeaderWorkTask(p.pool, p.projectId, taskId, new Date().toISOString());
  assert.equal(shown?.phase, "rework");
  assert.equal(shown?.timing.current.stage, "rework");
  const second = await p.reworkDelivery(taskId, "impl");
  assert.notEqual(second.deliveryId, first.deliveryId);
});

test("while a provider is paused, a Delivery in a Flow is still work waiting when only its first check seat is on it: another step's seat can do its part", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check-2" }, { name: "architecture", actorId: "architect" }],
    leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
  });
  // Every seat of the fixture is on codex, and a Session never changes its provider: written past that guard.
  await p.pool.query("ALTER TABLE runtime_session DISABLE TRIGGER USER");
  await p.pool.query("UPDATE runtime_session SET runtime_provider='claude' WHERE project_id=$1 AND session_id=$2", [p.projectId, p.sessions["architecture"]]);
  await p.pool.query("ALTER TABLE runtime_session ENABLE TRIGGER USER");
  const taskId = await p.createTask(); await p.firstDelivery(taskId, "impl");
  await p.pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,reason,version,opened_at) VALUES($1,$2,'codex','held','quota_exhausted','quota',1,now())`, [p.projectId, randomUUID()]);
  await new OpsAlertPump({ pool: p.pool, projects: async () => [p.projectId], canWrite: () => true, now: () => new Date(Date.now() + 2 * 3600_000), onError: error => { throw error; },
    settings: async () => ({ enabled: true, pollIntervalMs: 15000, stallMinutes: 30, outlet: { kind: "command", argv: ["/usr/bin/true"], timeoutMs: 5000 } }) }).tick();
  const stall = (await p.pool.query("SELECT details FROM ops_alert WHERE project_id=$1 AND kind='stall'", [p.projectId])).rows;
  assert.deepEqual(stall.map(row => row.details.pending), [{ ready: 0, queued: 0, awaitingAcceptance: 1 }]);
});

test("a Flow's Delivery counts as waiting for acceptance on the Sessions page until any step sent it back or all of them passed, whichever answers first", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check-2" }, { name: "architecture", actorId: "architect" }],
    leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
  });
  const says = async (taskId: string) => [await p.uow.read(p.projectId, async reader => (await reader.sessionObservation!("").directory({ limit: 1, membership: "all" })).attention.pendingAcceptance),
    (await readLeaderWorkTask(p.pool, p.projectId, taskId))!.phase];
  const back = [{ number: 1, result: "failed" as const, reason: "Breaks the boundary" }];
  // The declared consumer is only the first of the steps: the other one's return is a return all the same, and its silence is still to be waited for.
  const returned = await p.createTask(), first = await p.firstDelivery(returned, "impl"); await p.tickChecks(); assert.deepEqual(await says(returned), [1, "awaiting_acceptance"]);
  await p.observe("architecture", returned, first.deliveryId, "notUsed", back); assert.deepEqual(await says(returned), [0, "rework"], "sent back while the first step had yet to answer");
  const again = await p.reworkDelivery(returned, "impl"); assert.deepEqual(await says(returned), [1, "awaiting_acceptance"], "delivered again");
  await p.withdrawStale("check"); await p.withdrawStale("architecture"); await p.tickChecks();
  await p.observe("check", returned, again.deliveryId, "used"); assert.deepEqual(await says(returned), [1, "awaiting_acceptance"], "one step passed it, the other has yet to answer");
  await p.observe("architecture", returned, again.deliveryId, "used"); assert.deepEqual(await says(returned), [0, "awaiting_close"]);
});
