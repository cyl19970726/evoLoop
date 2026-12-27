// Dedicated PostgreSQL only. role.yml settings (skills, can, runtime) are their own history, set without revising the
// Role; the runtime they name binds the Role's Sessions, and the coordinator composes them over the private file.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadIntegrations, useRoleCompositions } from "../../apps/coordinator/src/configuration.js";
import { readRoleCompositions, unreadableProjects, type UnreadableRole } from "../../apps/coordinator/src/role-composition.js";
import { flowProject } from "./flow-fixture.js";

test("role.settings.configure keeps its own versions, binds the runtime and replaces the Role's skills and models", async t => {
  const p = await flowProject(t, {
    seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
      { name: "check-2", actorId: "dev-check-2" }, { name: "architecture", actorId: "architect" }],
    leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url),
  });
  const settings = (spec: unknown, expectedVersion: number) => ({ type: "role.settings.configure", roleId: p.roleId, expectedVersion, spec, reason: "role.yml" });
  const roleVersion = async () => (await p.uow.read(p.projectId, r => r.getRole(p.roleId)))!.version;
  const before = await roleVersion();
  await p.apply(settings({ skills: ["evoloop-workflow"], runtime: { provider: "codex", models: ["gpt-5.5"] } }, 0));
  assert.equal((await p.refuse(settings({ can: ["git.commit"] }, 0))).code, "VERSION_CONFLICT");
  assert.equal((await p.refuse({ ...settings({ can: ["git.commit"] }, 0), roleId: randomUUID() })).code, "NOT_FOUND");
  assert.equal((await p.refuse(settings({ can: ["git.commit"] }, 1), p.actors.impl)).code, "FORBIDDEN");
  assert.equal(await roleVersion(), before, "settings never revise the Role");

  // The Role's Sessions run on Codex; naming another runtime refuses the next Session.
  await p.apply(settings({ runtime: { provider: "claude" } }, 1));
  const reserve = { type: "runtime.session.reserve", sessionId: randomUUID(), roleId: p.roleId, cwd: "/tmp/role-settings",
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" };
  assert.equal((await p.refuse(reserve)).code, "ROLE_RUNTIME_MISMATCH");
  await p.apply(settings({ skills: ["evoloop-workflow", "session-forensics"], can: ["pr.create"], runtime: { models: ["gpt-5.5"] } }, 2));
  await p.apply(reserve);

  const roles = (await readRoleCompositions(p.pool)).filter(r => r.projectId === p.projectId);
  assert.deepEqual(roles.map(r => r.settings.skills), [["evoloop-workflow", "session-forensics"]]);
  const dir = await mkdtemp(join(tmpdir(), "role-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "integrations.json");
  await writeFile(file, JSON.stringify({ runtime: { enabled: true,
    grants: [{ projectId: p.projectId, actorId: "dev-impl", roleId: p.roleId, authorizationScope: "project", cwd: "/tmp", model: "old" }],
    roleSkills: [{ projectId: p.projectId, roleId: p.roleId, paths: [".agents/skills/old/SKILL.md"] }] } }));
  t.after(() => useRoleCompositions(() => []));
  useRoleCompositions(() => roles);
  const loaded = await loadIntegrations(file, { allowedRoots: null });
  assert.deepEqual(loaded.runtime!.roleSkills[0]!.paths, [".agents/skills/evoloop-workflow/SKILL.md", ".agents/skills/session-forensics/SKILL.md"]);
  assert.deepEqual(loaded.runtime!.grants[0]!.models, ["gpt-5.5"]);
  assert.equal(loaded.hasRuntimeGrant({ projectId: p.projectId, actorId: "dev-impl", roleId: p.roleId, authorizationScope: "project", cwd: "/tmp",
    sandbox: "danger-full-access", model: "old" }), false);
  assert.equal(loaded.hasRuntimeGrant({ projectId: p.projectId, actorId: "dev-impl", roleId: p.roleId, authorizationScope: "project", cwd: "/tmp",
    sandbox: "danger-full-access", model: "gpt-5.5" }), true);

  // Clearing hands the Role back to the private file.
  await p.apply(settings(null, 3));
  assert.deepEqual((await readRoleCompositions(p.pool)).filter(r => r.projectId === p.projectId), []);
  assert.equal((await p.refuse(settings(null, 4))).code, "NOT_FOUND");

  // A newer version may write a section this one does not know. Only the latest revision counts, and nothing of an older one stands in for it.
  const future = async (version: number, spec: object) => {
    await p.pool.query("INSERT INTO role_settings_revision(project_id,role_id,version,spec,actor_id,reason,at) VALUES($1,$2,$3,$4,'owner','newer',now())", [p.projectId, p.roleId, version, spec]);
    const unreadable: UnreadableRole[] = [], read = await readRoleCompositions(p.pool, unreadable), mine = <T extends { projectId: string }>(list: T[]) => list.filter(r => r.projectId === p.projectId);
    return [mine(read).map(r => r.settings), mine(unreadable).map(r => [r.roleId, r.version, r.part])];
  };
  assert.deepEqual(await future(5, { skills: ["evoloop-workflow"], can: ["pr.create"], future: 1 }), [[{ can: [] }], [[p.roleId, 5, "future"]]]);
  assert.deepEqual(await future(6, { skills: ["evoloop-workflow"], future: 1 }), [[], [[p.roleId, 6, "future"]]]);
  assert.deepEqual(await future(7, { can: ["pr.create"] }), [[{ can: ["pr.create"] }], []]);
  const counts = async () => { const unreadable: UnreadableRole[] = []; await readRoleCompositions(p.pool, unreadable); return unreadableProjects([], unreadable).includes(p.projectId); };
  await future(8, { future: 1 }); assert.equal(await counts(), true);
  await p.pool.query("UPDATE role_definition SET state='retired' WHERE project_id=$1 AND role_id=$2", [p.projectId, p.roleId]); assert.equal(await counts(), false);
});
