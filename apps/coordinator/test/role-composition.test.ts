import assert from "node:assert/strict";
import test from "node:test";
import { composeRoles } from "../src/role-composition.js";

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
