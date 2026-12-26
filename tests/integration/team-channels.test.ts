// Dedicated PostgreSQL only. An applied team.yml with channels and notices replaces the project's private message
// grants, steering grants and result-notice target, as the coordinator reads them through loadIntegrations.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadIntegrations, useTeamCompositions } from "../../apps/coordinator/src/configuration.js";
import { compositionReport, readTeamCompositions } from "../../apps/coordinator/src/team-composition.js";
import { flowProject } from "./flow-fixture.js";

test("an applied team.yml with channels and notices decides that project's grants and notice target", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check-2" }, { name: "architecture", actorId: "architect" }],
    leader: "leader",
    flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
    teamExtra: () => ({
      channels: [{ between: ["impl", "check", "check-2", "architecture"], within: "task" }, { from: ["owner"], to: "impl", steer: true }],
      notices: { to: "leader", sender: "notice-bot", level: "immediate" },
    }),
  });
  const compositions = await readTeamCompositions(p.pool);
  const mine = compositions.filter(c => c.projectId === p.projectId);
  assert.equal(mine.length, 1);
  assert.equal(mine[0]!.sessions.size, 5);
  // Every seat here shares one Role and none is primary, so its queue actor stays with the private file.
  assert.deepEqual(compositionReport(mine), [{ projectId: p.projectId, messages: "team", notices: "team", roleActors: { [p.roleId]: "private" } }]);

  const dir = await mkdtemp(join(tmpdir(), "team-channels-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "integrations.json");
  const stale = { projectId: p.projectId, sessionId: p.sessions.impl, senderActorId: "someone", receiverActorId: "x", receiverRoleId: p.roleId,
    cwd: "/tmp", enabled: true, senderKind: "local" };
  await writeFile(file, JSON.stringify({
    sessionMessages: { enabled: true, grants: [stale] },
    directInputs: { enabled: true, grants: [] },
    flowCheckSenders: [{ projectId: p.projectId, sender: p.checkSender.actorId }],
    leaderResultNotices: { enabled: true, targets: [{ projectId: p.projectId, sessionId: p.sessions.impl, receiverRoleId: p.roleId,
      receiverActorId: "x", senderActorId: "y" }] },
  }));
  t.after(() => useTeamCompositions(() => [], () => []));
  const before = await loadIntegrations(file, { allowedRoots: null });
  assert.deepEqual(before.sessionMessages!.grants.map(g => g.senderActorId), ["someone"], "without the snapshot the private file stands");

  useTeamCompositions(() => compositions, () => []);
  const after = await loadIntegrations(file, { allowedRoots: null });
  const grants = after.sessionMessages!.grants.filter(g => g.projectId === p.projectId);
  assert.ok(!grants.some(g => g.senderActorId === "someone"));
  assert.deepEqual(grants.filter(g => g.senderActorId === "owner").map(g => [g.sessionId, g.receiverActorId]),
    [[p.sessions.impl, p.actors.impl!.actorId]]);
  assert.equal(grants.filter(g => g.senderActorId === p.checkSender.actorId).length, 5, "the Flow check sender reaches every member");
  assert.deepEqual(after.directInputs!.grants, [{ projectId: p.projectId, sessionId: p.sessions.impl, senderActorId: "owner", canSteer: true, canStart: false }]);
  assert.deepEqual(after.leaderResultNotices!.targets, [{ projectId: p.projectId, sessionId: p.sessions.leader, receiverRoleId: p.roleId,
    receiverActorId: p.actors.leader!.actorId, senderActorId: "notice-bot", level: "immediate" }]);
  assert.ok(after.teamTaskChannels.get(p.projectId)!.has(`${p.actors.impl!.actorId}\n${p.actors.architecture!.actorId}`));
});
