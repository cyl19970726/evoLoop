import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../src/application.ts";

const example = (kind: string) => fileURLToPath(new URL("../../../examples/agency/" + kind + ".yml", import.meta.url));
async function run(args: string[], env: Record<string,string> = {}) {
  let out = "", err = "";
  const code = await runCli(args, env, { stdout: s => out += s, stderr: s => err += s });
  return { code, data: out && JSON.parse(out), err };
}
test("one Leader file without a first Task plans role.revise above version 0; it cannot become a business Role", async t => {
  const root = await mkdtemp(join(tmpdir(), "lead-plan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const http = mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  t.after(() => http.mock.restore());
  const lead = fileURLToPath(new URL("../../../examples/teams/evoloop-dev/roles/lead.role.yml", import.meta.url));
  const text = (await readFile(lead, "utf8")).replace(/expectedVersion: \d+/, "expectedVersion: 5").replace(/\nreason: .*/, "") + "reason: let the Flow dispatch checks\n";
  const file = join(root, "lead.role.yml");
  await writeFile(file, text);
  const plan = await run(["role", "plan", file]);
  assert.equal(plan.code, 0, plan.err);
  assert.deepEqual([plan.data.intent.type, plan.data.intent.expectedVersion, "firstTaskId" in plan.data.intent.proposal], ["role.revise", 5, false]);
  await writeFile(file, text.replace("roleClass: system", "roleClass: business").replace("templateKey: lead", "templateKey: architecture"));
  const business = await run(["role", "plan", file]);
  assert.equal(business.code, 2);
  assert.match(business.err, /keeps templateKey lead and roleClass system/);
});

test("Role and team plans work offline. Editing, retargeting or weakening a reviewed file fails before HTTP", async t => {
  const root = await mkdtemp(join(tmpdir(), "team-plan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "entry.yml");
  const http = mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  t.after(() => http.mock.restore());
  const role = await readFile(example("role"), "utf8");
  const team = await readFile(example("team"), "utf8");
  const plan = await run(["role", "plan", example("role")]);
  assert.equal(plan.code, 0, plan.err);
  assert.equal(plan.data.intent.type, "role.propose");
  const env = { EVOLOOP_TOKEN: "fixture", EVOLOOP_PROJECT: plan.data.intent.projectId };
  await writeFile(file, role.replace("expectedVersion: 0", "expectedVersion: 4\nreason: narrow the scope"));
  const revise = await run(["role", "plan", file]);
  assert.equal(revise.data.intent.type, "role.revise");
  assert.equal(revise.data.intent.expectedVersion, 4);
  assert.equal((await run(["role", "apply", file, "--hash", plan.data.hash], env)).code, 2);
  assert.equal((await run(["role", "apply", file, "--hash", revise.data.hash, "--project", randomUUID()], env)).code, 2);
  for (const bad of [role + "\nprojectId: duplicate", role + "\n---\nkind: Role", role + "\nsecret: never-echo",
    role.replace("business", "!unsafe business"), role.replace("title: ", "title: &alias "), role.replace("goal: ", "goal: *alias #"),
    role.replace("kind: cost", "kind: rework"), "x".repeat(262145)]) {
    await writeFile(file, bad);
    const result = await run(["role", "plan", file]);
    assert.equal(result.code, 2, result.err);
    assert.doesNotMatch(result.err, /never-echo/);
  }
  // One identity may sign for two seats of one Role (desk-a and desk-b), but not for seats of two Roles.
  await writeFile(file, team.replace("demo-desk-a", "demo-desk-b"));
  assert.equal((await run(["team", "plan", file])).code, 0);
  for (const bad of [team.replace("demo-desk-a", "demo-lead"), team.replace("to: lead", "to: unknown"),
    team.replace("name: desk-a", "name: lead"), team.replace("via: direct", "via: wildcard"), team + "    - { from: lead, to: verify, via: direct }\n"]) {
    await writeFile(file, bad);
    assert.equal((await run(["team", "plan", file])).code, 2);
  }
  assert.equal(http.mock.callCount(), 0);
});

test("team apply, named dispatch, reply and inbox use the existing actor-bound receipt and read paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "team-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preview = await run(["team", "plan", example("team")]);
  const projectId = preview.data.intent.projectId, taskId = randomUUID();
  const env = { EVOLOOP_TOKEN: "fixture", EVOLOOP_PROJECT: projectId, EVOLOOP_STATE_DIR: root };
  const sent: any[] = [], reads: string[] = [];
  const http = mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/session") return Response.json({ principal: { actorId: "lead", projectIds: [projectId] } });
    if (path === "/api/commands") {
      const c = JSON.parse(String(init!.body));
      sent.push(c);
      return Response.json({ status: "applied", operationId: c.operationId, version: 1, entityId: taskId });
    }
    reads.push(path);
    return Response.json({ items: [] });
  });
  t.after(() => http.mock.restore());
  for (const args of [
    ["team", "apply", example("team"), "--hash", preview.data.hash],
    ["work", "assign", taskId, "--to", "dev", "--team-version", "1", "--task-version", "2", "--reason", "one case"],
    ["work", "handoff", "return", taskId, "--version", "1", "--reason", "missing approval"],
    ["work", "handoff", "approve", taskId, "--version", "3", "--reason", "checked result"],
    ["work", "handoff", "send-back", taskId, "--version", "3", "--reason", "missing detail", "--condition", "2"],
    ["team", "show"], ["work", "inbox"], ["work", "handoffs", taskId],
  ]) {
    const r = await run(args, env);
    assert.equal(r.code, 0, r.err);
  }
  assert.deepEqual(sent.map(c => c.type), ["team.configure", "team.dispatch", "task.handoff.respond", "task.handoff.approve", "task.handoff.sendBack"]);
  assert.equal(sent[4].conditionNumber, 2);
  assert.equal(sent[1].expectedTaskVersion, 2);
  assert.equal(sent[1].to, "dev");
  assert.equal(sent[2].action, "return");
  // `work inbox` also reads the decision requests and the deliveries that wait for this identity (the paths 待我处理 uses), so they are not left to a database query.
  assert.deepEqual(reads, ["/team", "/handoffs/inbox", "/decisions-for-me", "/acceptance-relay/mine", "/live-use", "/tasks/" + taskId + "/handoffs"].map(p => "/api/projects/" + projectId + p));
  assert.equal((await run(["receipts", "show", sent[1].operationId], env)).data.state, "confirmed");
});

test("role.yml skills, can and runtime plan as role.settings.configure apart from the Role text", async t => {
  const root = await mkdtemp(join(tmpdir(), "role-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const http = mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  t.after(() => http.mock.restore());
  const plan = await run(["role", "plan", example("role")]);
  assert.equal(plan.code, 0, plan.err);
  assert.deepEqual(plan.data.settingsIntent, { type: "role.settings.configure", projectId: plan.data.intent.projectId,
    roleId: plan.data.intent.roleId, expectedVersion: 0, reason: "Set from role.yml",
    spec: { skills: ["evoloop-workflow"], can: ["worktree.write"], runtime: { provider: "codex", models: ["gpt-5.5"] } } });
  const role = await readFile(example("role"), "utf8");
  const file = join(root, "role.yml");
  const plain = role.slice(0, role.indexOf("# How the Role runs"));
  await writeFile(file, plain);
  assert.equal((await run(["role", "plan", file])).data.settingsIntent, undefined);
  for (const bad of [plain + "settingsVersion: 1\n", plain + "can: [token.read]\n", plain + "runtime: {}\n",
    plain + "skills: [../escape]\n", plain + "runtime: { identity: someone }\n"]) {
    await writeFile(file, bad);
    assert.equal((await run(["role", "plan", file])).code, 2, bad);
  }
  await writeFile(file, plain + "settingsVersion: 0\nneeds: [see-images, edit-code]\n");
  assert.deepEqual((await run(["role", "plan", file])).data.settingsIntent.spec, { needs: ["see-images", "edit-code"] }, "what the work needs");
  await writeFile(file, plain + "needs: [fly]\n");
  assert.equal((await run(["role", "plan", file])).code, 2);
  await writeFile(file, plain);
  const noSettings = await run(["role", "plan", file]);
  const env = { EVOLOOP_TOKEN: "fixture", EVOLOOP_PROJECT: plan.data.intent.projectId };
  const refused = await run(["role", "apply", file, "--hash", noSettings.data.hash, "--settings-only"], env);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /no skills, can, runtime or needs/);
});
