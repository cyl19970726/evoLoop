import assert from "node:assert/strict";
import test from "node:test";
import { composeRoles, readRoleCompositions, unreadableProjects, roleSourceLines, type UnreadableRole } from "../src/role-composition.js";

const P = "p", Q = "q";
const action = (actorId: string, actionType: string, projectId = P) => ({ projectId, actorId, actionType });
const config = () => ({
  runtime: {
    roleSkills: [{ projectId: P, roleId: "dev", paths: [".agents/skills/old/SKILL.md"], builtinSkills: [] },
      { projectId: P, roleId: "other", paths: [".agents/skills/keep/SKILL.md"], builtinSkills: [] }],
    grants: [{ projectId: P, roleId: "dev", actorId: "a", model: "old-model" }, { projectId: P, roleId: "other", actorId: "b", models: ["x"] },
      { projectId: Q, roleId: "dev", actorId: "a", model: "old-model" }],
  },
  residentQueue: {
    roleActors: [{ projectId: P, roleId: "dev", actorId: "dev-1" }],
    actionGrants: [action("dev-1", "git.push"), action("dev-1", "pr.create"), action("dev-2", "pr.merge"), action("both", "pr.merge"),
      action("stranger", "deployment"), action("dev-1", "git.push", Q)],
  },
});

test("role.yml settings replace the Role's skill paths and grant models, and narrow its members' action grants", () => {
  const out = composeRoles(config(), [{ projectId: P, roleId: "dev", settings: { skills: ["evoloop-workflow"], can: ["pr.create"],
    runtime: { models: ["gpt-5.5", "gpt-5.5-mini"] } } }],
  [{ projectId: P, actorId: "dev-2", roleId: "dev" }, { projectId: P, actorId: "both", roleId: "dev" }, { projectId: P, actorId: "both", roleId: "other" }]);
  assert.deepEqual(out.runtime.roleSkills.map(s => [s.roleId, s.paths]), [["other", [".agents/skills/keep/SKILL.md"]],
    ["dev", [".agents/skills/evoloop-workflow/SKILL.md"]]]);
  assert.deepEqual(out.runtime.grants.map(g => [g.projectId, g.roleId, g.model, g.models]), [[P, "dev", undefined, ["gpt-5.5", "gpt-5.5-mini"]],
    [P, "other", undefined, ["x"]], [Q, "dev", "old-model", undefined]]);
  // dev-1 (Role actor) and dev-2 (member) lose what `can` leaves out; "both" also holds a Role without `can`; a stranger and
  // another project keep the file's grants.
  assert.deepEqual(out.residentQueue.actionGrants.map(g => `${g.projectId}:${g.actorId}:${g.actionType}`),
    ["p:dev-1:pr.create", "p:both:pr.merge", "p:stranger:deployment", "q:dev-1:git.push"]);
});

test("no settings leave the configuration as it is", () => {
  const before = config();
  assert.equal(composeRoles(before, []), before);
});

test("a project whose team cannot be read counts nobody without a known Role as free of a `can`", () => {
  const can = { projectId: P, roleId: "dev", settings: { can: ["pr.create" as const] } };
  const of = (roles: Parameters<typeof composeRoles>[1], unreadable: string[]) => composeRoles(config(), roles, [], new Set(unreadable))
    .residentQueue.actionGrants.map(g => `${g.projectId}:${g.actorId}:${g.actionType}`);
  // Who holds which Role stood in the team: only dev-1, whose Role the private file names, is still known to be within its `can`.
  assert.deepEqual(of([can], [P]), ["p:dev-1:pr.create", "q:dev-1:git.push"]);
  const all = config().residentQueue.actionGrants.map(g => `${g.projectId}:${g.actorId}:${g.actionType}`);
  assert.deepEqual(of([can], []), all.filter(g => g !== "p:dev-1:git.push"), "a team that can be read, or none: as ever");
  assert.deepEqual(of([can], [Q]), all.filter(g => g !== "p:dev-1:git.push"), "a `can` of one project takes nothing from another");
  assert.deepEqual(of([{ ...can, settings: { skills: ["evoloop-workflow"] } }], [P]), all, "no Role of the project declares a `can`: nothing to narrow");
  assert.deepEqual(of([], [P]), all);
});

test("a role.yml written by a newer version: its `can` lets nothing through, the rest of it comes from the private file, and which Role it is gets said", async () => {
  const read = async (...specs: [roleId: string, spec: unknown][]) => {
    const unreadable: UnreadableRole[] = [];
    const roles = await readRoleCompositions({ query: async () => ({ rows: specs.map(([role_id, spec], n) => ({ project_id: P, role_id, version: n + 3, spec })) }) } as never, unreadable);
    const out = composeRoles(config(), roles, [{ projectId: P, actorId: "dev-2", roleId: "dev" }, { projectId: P, actorId: "both", roleId: "dev" }, { projectId: P, actorId: "both", roleId: "other" }]);
    return { unreadable, runtime: out.runtime, grants: out.residentQueue.actionGrants.map(g => `${g.projectId}:${g.actorId}:${g.actionType}`) };
  };
  const whole = { skills: ["evoloop-workflow"], can: ["pr.create", "git.push"], runtime: { models: ["gpt-5.5"] } };
  const all = config().residentQueue.actionGrants.map(g => `${g.projectId}:${g.actorId}:${g.actionType}`);
  const said = [{ projectId: P, roleId: "dev", version: 3, part: "future", narrows: true }];

  // dev-1 and dev-2 hold only this Role; "both" also holds one without a `can`, as ever.
  const narrowed = { unreadable: said, runtime: config().runtime, grants: ["p:both:pr.merge", "p:stranger:deployment", "q:dev-1:git.push"] };
  assert.deepEqual(await read(["dev", { ...whole, future: 1 }]), narrowed);
  assert.deepEqual(await read(["dev", { can: ["pr.create", "release.cut"] }]), { ...narrowed, unreadable: [{ ...said[0], part: "can.1" }] }, "a category it does not know");
  assert.deepEqual(await read(["dev", { skills: ["evoloop-workflow"], future: 1 }]), { unreadable: [{ ...said[0], narrows: false }], runtime: config().runtime, grants: all }, "it had no `can`: nothing was narrowed");
  assert.deepEqual((await read(["dev", whole])).grants, all.filter(g => g !== "p:dev-2:pr.merge"), "one that can be read is read as ever");
  assert.deepEqual((await read(["dev", whole])).unreadable, []);
  const beside = await read(["dev", { ...whole, future: 1 }], ["other", { skills: ["session-forensics"], can: ["pr.merge"] }]);
  assert.deepEqual([beside.runtime.roleSkills.map(s => [s.roleId, s.paths]), beside.grants], [[["dev", [".agents/skills/old/SKILL.md"]],
    ["other", [".agents/skills/session-forensics/SKILL.md"]]], narrowed.grants], "the Role beside it keeps what it says");
});

test("the log names a Role whose settings cannot be read, and does not go on to say that it uses the private file's action grants", () => {
  const dev = { projectId: P, roleId: "dev", version: 3, part: "future", narrows: true }, other = { projectId: P, roleId: "other", settings: { skills: ["x"], can: [] } };
  const alone = roleSourceLines([{ projectId: P, roleId: "dev", settings: { can: [] } }], [dev]);
  assert.match(alone.warnings.join(), /project p, Role dev: revision 3 .*\(future\).*its `can` lets no action grant through/);
  assert.match(alone.summary, /^Role settings: every Role uses the private .*, except those named above/);
  assert.match(roleSourceLines([other], [{ ...dev, narrows: false }]).warnings.join(), /declares no `can`/);
  assert.match(roleSourceLines([other], [dev]).summary, /p\/other:can\+skills; other Roles use the private file, except those named above/);
  // Nothing it cannot read: the words are as they were.
  assert.deepEqual(roleSourceLines([other], []), { warnings: [], summary: "Role settings from role.yml (project/Role: fields): p/other:can+skills; other Roles use the private file." });
  assert.equal(roleSourceLines([], []).summary, "Role settings: every Role uses the private integrations file for skills, models and action grants.");
});

test("a team and a role.yml that cannot be read at once: whoever has no known Role has no action grants either", async () => {
  const roles = await readRoleCompositions({ query: async () => ({ rows: [{ project_id: P, role_id: "dev", version: 1, spec: { can: ["pr.create"], future: 1 } }] }) } as never);
  assert.deepEqual(composeRoles(config(), roles, [], new Set([P])).residentQueue.actionGrants.map(g => `${g.projectId}:${g.actorId}`), ["q:dev-1"]);
});

test("the projects with settings that cannot be read: of the team or of a Role, but not of one that is retired, which nobody can work as or clear", async () => {
  const roles = async (projectId: string, state: string) => { const unreadable: UnreadableRole[] = [];
    await readRoleCompositions({ query: async () => ({ rows: [{ project_id: projectId, role_id: "dev", version: 1, spec: { future: 1 }, state }] }) } as never, unreadable); return unreadable; };
  const team = { projectId: P, version: 1, part: "future" }, active = await roles(P, "active"), retired = await roles(P, "retired"), rejected = await roles(P, "rejected");
  assert.deepEqual([unreadableProjects([team], []), unreadableProjects([], active), unreadableProjects([], retired), unreadableProjects([], rejected)], [[P], [P], [], []]);
  assert.deepEqual(unreadableProjects([{ ...team, projectId: Q }], [...retired, ...active, ...await roles(P, "retirement-pending")]), [Q, P]);
  assert.match(roleSourceLines([], retired).warnings.join(), /project p, Role dev/, "the log still says it");
});
