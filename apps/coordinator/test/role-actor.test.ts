import assert from "node:assert/strict";
import test from "node:test";
import type { RoleState } from "@evoloop/contracts/roles";
import { roleActorCheck } from "../src/resident-queue/role-actor.ts";

/** What is asked about one identity and one Role with this history; the rest is as the queue's private file has it. */
const acts = (history: RoleState[], { named = "worker", writer = true, enabled = true, project = "p", role = "r" } = {}) => {
  const standing = history.filter(state => state === "trial" || state === "active").at(-1);
  return roleActorCheck({
    configuration: async () => ({ enabled, roleActors: [{ projectId: "p", actorId: named, roleId: "r" }] }),
    projectWriter: async () => writer,
    role: async (_projectId, read) => read({ getRole: async () => history.length ? { id: "r", state: history.at(-1)! } : null, getLastStandingRevision: async () => standing ? { state: standing } : null } as never),
  })(project, "worker", role);
};

test("an identity named for a Role keeps acting for it while a revision is pending, and for no Role that was never accepted or is on its way out", async () => {
  for (const history of [["candidate", "trial"], ["candidate", "trial", "active"], ["candidate", "trial", "candidate"], ["candidate", "trial", "active", "deferred"]] as RoleState[][])
    assert.equal(await acts(history), true, history.join(" → "));
  for (const history of [[], ["candidate"], ["candidate", "deferred"], ["candidate", "rejected"], ["candidate", "trial", "retirement-pending"], ["candidate", "trial", "active", "retirement-pending", "retired"]] as RoleState[][])
    assert.equal(await acts(history), false, history.join(" → ") || "no such Role");
});

test("a pending revision gives the Role to nobody else: it still takes being named for it, and being let to write in the project", async () => {
  const pending: RoleState[] = ["candidate", "trial", "candidate"];
  assert.equal(await acts(pending, { named: "somebody-else" }), false);
  assert.equal(await acts(pending, { role: "another-role" }), false);
  assert.equal(await acts(pending, { project: "another-project" }), false);
  assert.equal(await acts(pending, { writer: false }), false);
  assert.equal(await acts(pending, { enabled: false }), false);
});
