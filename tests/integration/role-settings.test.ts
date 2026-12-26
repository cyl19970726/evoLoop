// Dedicated PostgreSQL only. role.yml settings (skills, can, runtime) are their own history, set without revising the
// Role; the runtime they name binds the Role's Sessions, and the coordinator composes them over the private file.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadIntegrations, useRoleCompositions } from "../../apps/coordinator/src/configuration.js";
import { readRoleCompositions } from "../../apps/coordinator/src/role-composition.js";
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
});
