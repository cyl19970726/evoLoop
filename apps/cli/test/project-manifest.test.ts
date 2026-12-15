import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { projectHash, projectPlan, projectProblems, readProjectDirectory, type AppliedState } from "../src/project-manifest.ts";

const example = (name: string) => fileURLToPath(new URL(`../../../examples/teams/${name}/`, import.meta.url));
const empty: AppliedState = { roles: [], roleSettings: [], team: null, flows: [] };

test("both example directories hold together and plan bootstrap, Roles with settings, team and flows in that order", async () => {
  for (const name of ["evoloop-dev", "tokentoearn-ops"]) {
    const dir = await readProjectDirectory(example(name));
    assert.deepEqual(projectProblems(dir.files, empty), [], name);
    assert.throws(() => projectPlan(dir.files, empty), /--create-operation/);
    const plan = projectPlan(dir.files, empty, { createOperationId: "00000000-0000-4000-8000-000000000999" });
    const labels = plan.steps.map(s => s.label);
    assert.deepEqual(labels.slice(0, 2), ["role.bootstrap", "role.settings.configure"]);
    assert.deepEqual(labels.slice(-2), ["team.configure", "flow.configure"]);
    assert.ok(plan.changes.every(c => c.action === "create"));
    const bootstrap = plan.steps[0]!.command("00000000-0000-4000-8000-000000000998") as { projectCreateOperationId?: string };
    assert.equal(bootstrap.projectCreateOperationId, "00000000-0000-4000-8000-000000000999");
  }
});

test("a directory that does not hold together is refused with what to fix", async t => {
  const root = await mkdtemp(join(tmpdir(), "project-dir-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(example("evoloop-dev"), root, { recursive: true });
  const team = join(root, "team.yml"), text = await readFile(team, "utf8");
  const codes = async () => projectProblems((await readProjectDirectory(root)).files, empty).map(p => p.code).sort();

  // A member on an unknown Role, a member nothing reaches, a Flow step on an unbound member, two Flows on one kind.
  await writeFile(team, text.replace("roleId: 20000000-0000-4000-8000-000000000304", "roleId: 20000000-0000-4000-8000-000000000399"));
  assert.deepEqual(await codes(), ["ROLE_UNKNOWN"]);
  await writeFile(team, text.replace("between: [impl, impl-hard, check, check-2, architecture]", "between: [impl, check, check-2, architecture]"));
  assert.deepEqual(await codes(), ["MEMBER_UNREACHABLE"]);
  await writeFile(team, text.replace(/(name: architecture, actorId: demo-architecture, roleId: \S+), sessionId: \S+ \}/, "$1 }")
    .replace("    - { from: [demo-owner", "    - { from: [demo-owner"));
  assert.ok((await codes()).includes("MEMBER_UNBOUND"));
  await writeFile(team, text);
  const flow = await readFile(join(root, "flows/code-change.flow.yml"), "utf8");
  await writeFile(join(root, "flows/second.flow.yml"), flow.replace("name: code-change", "name: second"));
  assert.deepEqual(await codes(), ["KIND_CLAIMED", "KIND_CLAIMED"], "one per task kind already claimed");
  await writeFile(join(root, "flows/second.flow.yml"), "kind: Secret\n");
  await assert.rejects(readProjectDirectory(root), /Invalid manifest fields/);
  await rm(join(root, "flows/second.flow.yml"));
  await writeFile(join(root, "notes.txt"), "x");
  await assert.rejects(readProjectDirectory(root), /nothing else belongs here/);
});

test("the hash covers the files and the applied versions; an applied directory plans no step", async () => {
  const dir = await readProjectDirectory(example("evoloop-dev"));
  const before = projectHash(dir.files, empty);
  const flow = dir.files.find(f => f.kind === "flow")!.manifest.intent as { name: string; spec: never };
  const applied: AppliedState = { ...empty, flows: [{ projectId: dir.projectId, name: flow.name, version: 1, spec: flow.spec, teamVersion: 1, actorId: "o", reason: "r", at: "" }] };
  assert.notEqual(projectHash(dir.files, applied), before);
  const plan = projectPlan(dir.files.filter(f => f.kind === "flow"), applied);
  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.changes.map(c => c.action), ["unchanged"]);
});
