import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Team } from "@evoloop/contracts/team-spec";
import { runCli } from "../src/application.ts";
import { squadWords } from "../src/squad-words.ts";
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

test("a changed Leader text plans role.revise without a first Task, since the bootstrapped Role never had one", async t => {
  const root = await mkdtemp(join(tmpdir(), "project-lead-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(example("evoloop-dev"), root, { recursive: true });
  const lead = (await readProjectDirectory(root)).files.find(f => f.kind === "role" && !("firstTaskId" in (f.manifest.intent as { proposal: object }).proposal))!;
  const intent = lead.manifest.intent as { roleId: string; proposal: Record<string, unknown> };
  const applied = (proposal: Record<string, unknown>): AppliedState => ({ ...empty,
    roles: [{ id: intent.roleId, version: 5, state: "active", proposal } as never] });
  const file = join(root, lead.path);
  await writeFile(file, (await readFile(file, "utf8")).replace(/goal: .*/, "goal: 排先后、分派；验收由流转派。"));
  const files = (await readProjectDirectory(root)).files.filter(f => f.kind === "role" && (f.manifest.intent as { roleId: string }).roleId === intent.roleId);
  const plan = projectPlan(files, applied(intent.proposal));
  assert.deepEqual(plan.changes.filter(c => c.kind === "Role").map(c => [c.action, c.fields]), [["update", ["goal"]]]);
  const command = plan.steps[0]!.command("00000000-0000-4000-8000-000000000997") as { type: string; expectedVersion: number; proposal: object };
  assert.deepEqual([plan.steps[0]!.label, command.type, command.expectedVersion, "firstTaskId" in command.proposal], ["role.revise", "role.revise", 5, false]);
  // The file cannot turn the Leader into a business Role while leaving out the first Task.
  await writeFile(file, (await readFile(file, "utf8")).replace("roleClass: system", "roleClass: business").replace("templateKey: lead", "templateKey: architecture"));
  const business = (await readProjectDirectory(root)).files.filter(f => f.kind === "role" && (f.manifest.intent as { roleId: string }).roleId === intent.roleId);
  assert.throws(() => projectPlan(business, applied(intent.proposal)), /keeps templateKey lead and roleClass system/);
  // A Role that has a first Task still has to name it in the file.
  assert.throws(() => projectPlan(files, applied({ ...intent.proposal, firstTaskId: "00000000-0000-4000-8000-000000000996" })), /needs a firstTaskId/);
});

test("a team with squads: the plan says who leads whom and what reaches whom, and a leader's lines count as a way to be reached", async t => {
  const root = await mkdtemp(join(tmpdir(), "project-squads-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(example("evoloop-dev"), root, { recursive: true });
  const file = join(root, "team.yml"), text = await readFile(file, "utf8");
  const words = async (squads: string, packets?: boolean) => {
    await writeFile(file, text + squads);
    return squadWords((await readProjectDirectory(root)).files.find(f => f.kind === "team")!.manifest.intent.spec as Team, packets);
  };
  assert.deepEqual(await words(""), [], "a team without squads: nothing more is said");

  const alone = await words("  squads:\n    - { name: checks, title: 检查组, members: [check, check-2] }\n");
  assert.deepEqual(alone, ["检查组（checks）：check、check-2。没有组长，只是归在一起看，谁能找谁、通知到谁都不变。", "不在组里的：impl、impl-hard、architecture。照旧。"]);

  const led = (await words("  squads:\n    - name: dev\n      title: 开发组\n      lead: architecture\n      members: [impl, impl-hard]\n      decides: [assign, rework]\n      up: { stuck: 30m, done: now }\n")).join("\n");
  assert.match(led, /开发组（dev）：architecture 带 impl、impl-hard。/);
  assert.match(led, /architecture 能定的，只对本组的任务：开工、派给组里的人、收回；退回重做。/);
  assert.match(led, /卡住，30 分钟没管就告诉 leader；又没过，4 小时没管就告诉 leader；真用过，马上也告诉 leader。/);
  assert.match(led, /不在组里的：check、check-2。照旧。/);
  assert.match(led, /组长要开着通知包才收得到。这里看不到开没开，project plan 会说。/);
  const short = "  squads:\n    - { name: dev, lead: architecture, members: [impl] }\n";
  assert.match((await words(short, false)).at(-1)!, /^没开通知包（私有配置 leaderResultNotices\.packets），组长收不到：通知照旧都到 leader。$/);
  assert.doesNotMatch((await words(short, true)).join("\n"), /通知包/);

  // impl-hard and architecture are in no channel, but architecture leads impl-hard.
  const quiet = text.replace("between: [impl, impl-hard, check, check-2, architecture]", "between: [impl, check, check-2]");
  const codes = async (squads: string) => { await writeFile(file, quiet + squads); return projectProblems((await readProjectDirectory(root)).files, empty).map(p => `${p.code} ${p.message.split(" ")[1]}`); };
  assert.deepEqual(await codes(""), ["MEMBER_UNREACHABLE impl-hard"]);
  assert.deepEqual(await codes("  squads:\n    - { name: dev, lead: architecture, members: [impl-hard] }\n"), []);
  assert.deepEqual(await codes("  squads:\n    - { name: dev, members: [impl-hard, architecture] }\n"), ["MEMBER_UNREACHABLE impl-hard"], "without a leader it brings no line");
});

test("a squad written wrong is refused with the field and the reason, not the field alone", async t => {
  const root = await mkdtemp(join(tmpdir(), "project-squad-wrong-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(example("evoloop-dev"), root, { recursive: true });
  const file = join(root, "team.yml"), text = await readFile(file, "utf8");
  await writeFile(file, text + "  squads:\n    - { name: dev, title: 开发组, lead: leader, members: [impl, nobody] }\n");
  await assert.rejects(readProjectDirectory(root), (error: Error) => /spec\.squads\.0\.members \(「开发组」的 nobody 不是团队成员/.test(error.message) &&
    /spec\.squads\.0\.lead \(leader 是统筹/.test(error.message));
});

test("a squad with a leader is planned and applied, and the plan says when notices do not travel in packets", async t => {
  const root = await mkdtemp(join(tmpdir(), "project-squad-apply-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "files");
  await cp(example("evoloop-dev"), dir, { recursive: true });
  const file = join(dir, "team.yml"), text = await readFile(file, "utf8"), projectId = "10000000-0000-4000-8000-000000000301";
  const sent: string[] = [], read: string[] = [];
  let packets = false;
  const http = mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    read.push(path);
    if (path.endsWith("/work-management/notices")) return Response.json({ items: [], nextCursor: null, packets });
    if (path === "/api/session") return Response.json({ principal: { actorId: "owner", projectIds: [projectId] } });
    if (path === "/api/commands") { const c = JSON.parse(String(init!.body)); sent.push(c.type); return Response.json({ status: "applied", operationId: c.operationId, version: 1, entityId: projectId }); }
    return path.endsWith("/team") ? Response.json(null) : Response.json({ items: [] });
  });
  t.after(() => http.mock.restore());
  const run = async (...args: string[]) => {
    let out = "", err = "";
    const code = await runCli([...args, "--create-operation", "00000000-0000-4000-8000-000000000999"], { EVOLOOP_TOKEN: "fixture", EVOLOOP_PROJECT: projectId, EVOLOOP_STATE_DIR: join(root, "state") },
      { stdout: s => out += s, stderr: s => err += s });
    return { code, data: out && JSON.parse(out), err };
  };
  assert.equal("squads" in (await run("project", "plan", dir)).data, false, "a directory without squads is planned as it always was");
  assert.equal(read.some(path => path.endsWith("/notices")), false, "and asks for nothing more");

  await writeFile(file, text + "  squads:\n    - { name: dev, lead: architecture, members: [impl, impl-hard] }\n");
  const led = await run("project", "plan", dir);
  assert.equal(led.code, 0, led.err);
  assert.match(led.data.squads[0], /dev：architecture 带 impl、impl-hard/);
  assert.match(led.data.squads.at(-1), /没开通知包.*组长收不到/);
  packets = true;
  const on = await run("project", "plan", dir);
  assert.doesNotMatch(on.data.squads.join("\n"), /通知包/);
  assert.equal(on.data.hash, led.data.hash);
  const applied = await run("project", "apply", dir, "--hash", led.data.hash);
  assert.equal(applied.code, 0, applied.err);
  assert.ok(sent.splice(0).includes("team.configure"));

  await writeFile(file, text + "  squads:\n    - { name: dev, members: [impl, impl-hard] }\n");
  const alone = await run("project", "plan", dir), again = await run("project", "apply", dir, "--hash", alone.data.hash);
  assert.equal(again.code, 0, again.err);
  assert.ok(sent.includes("team.configure"));
});
