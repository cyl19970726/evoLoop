import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { runCli } from "../src/application.ts";

const example = (name: string) => fileURLToPath(new URL("../../../examples/flows/" + name + ".yml", import.meta.url));
async function run(args: string[], env: Record<string,string> = {}) {
  let out = "", err = "";
  const code = await runCli(args, env, { stdout: s => out += s, stderr: s => err += s });
  return { code, data: out && JSON.parse(out), err };
}

test("flow plan works offline for both examples and rejects unsafe or incomplete files before HTTP", async t => {
  const root = await mkdtemp(join(tmpdir(), "flow-plan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const http = mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  t.after(() => http.mock.restore());
  for (const name of ["dev-team.flow", "tokentoearn-ops.flow"]) {
    const plan = await run(["flow", "plan", example(name)]);
    assert.equal(plan.code, 0, plan.err);
    assert.equal(plan.data.intent.type, "flow.configure");
    assert.equal(plan.data.references, "unchecked");
    assert.match(plan.data.hash, /^[0-9a-f]{64}$/);
    assert.ok(plan.data.intent.spec.checks.every((c: { required: boolean }) => c.required === true), "required defaults to true");
  }
  const flow = await readFile(example("dev-team.flow"), "utf8");
  const file = join(root, "flow.yml");
  for (const bad of [
    flow + "\nname: duplicate",                                   // duplicate key
    flow.replace("title: ", "title: &a "),                        // anchor
    flow.replace("  title: ", "  extra: 1\n  title: "),            // unknown field
    flow.replace(/  checks:[\s\S]*?  onNotUsed/, "  checks: []\n  onNotUsed"), // empty checks
    flow.replace("required: true\n    - id: review", "required: false\n    - id: review").replace(/(id: review\n {6}to: \[architecture\]\n {6})required: true/, "$1required: false"),
    flow.replace("id: review", "id: check"),                      // duplicate check id
    flow.replace("onNotUsed: author", "onNotUsed: leader"),
    flow.replace("notStarted: 30m", "notStarted: 2m"),
    flow.replace("notStarted: 30m", "notStarted: 25h"),
    flow.replace("name: code-change", "name: Code_Change"),
    flow.replace("[implementation, defect]", "[implementation, implementation]"),
    flow.replace("kind: Flow", "kind: Team"),
  ]) {
    await writeFile(file, bad);
    const result = await run(["flow", "plan", file]);
    assert.equal(result.code, 2, bad);
  }
  assert.equal(http.mock.callCount(), 0);
});

test("flow plan --project lists unknown or unbound members and claimed kinds; apply and show use the command and read paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "flow-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const team = parse(await readFile(example("dev-team.team"), "utf8")).spec;
  const preview = await run(["flow", "plan", example("dev-team.flow")]);
  const projectId = preview.data.intent.projectId;
  const env = { EVOLOOP_TOKEN: "fixture", EVOLOOP_PROJECT: projectId, EVOLOOP_STATE_DIR: root };
  let members = team.members, flows: unknown[] = [];
  const sent: any[] = [];
  const http = mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/session") return Response.json({ principal: { actorId: "lead", projectIds: [projectId] } });
    if (path === `/api/projects/${projectId}/team`) return Response.json({ version: 3, spec: { members, routes: [] } });
    if (path === `/api/projects/${projectId}/flows`) return Response.json({ items: flows });
    if (path === "/api/commands") {
      const c = JSON.parse(String(init!.body));
      sent.push(c);
      return Response.json({ status: "applied", operationId: c.operationId, version: 1, entityId: projectId });
    }
    throw new Error("unexpected " + path);
  });
  t.after(() => http.mock.restore());
  const checked = await run(["flow", "plan", example("dev-team.flow"), "--project", projectId], env);
  assert.equal(checked.code, 0, checked.err);
  assert.equal(checked.data.references, "checked");
  assert.equal(checked.data.teamVersion, 3);

  members = team.members.filter((m: { name: string }) => m.name !== "check-2")
    .map((m: { name: string }) => m.name === "architecture" ? { ...m, sessionId: undefined } : m);
  flows = [{ name: "hotfix", version: 2, spec: { title: "x", for: { taskKind: ["defect"] }, checks: [{ id: "a", to: ["check"], required: true }], onNotUsed: "author" } }];
  const refused = await run(["flow", "plan", example("dev-team.flow"), "--project", projectId], env);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /check-2 is not a current team member/);
  assert.match(refused.err, /architecture has no Session/);
  assert.match(refused.err, /hotfix already claims defect/);

  assert.equal((await run(["flow", "apply", example("dev-team.flow"), "--hash", "0".repeat(64)], env)).code, 2);
  const applied = await run(["flow", "apply", example("dev-team.flow"), "--hash", preview.data.hash], env);
  assert.equal(applied.code, 0, applied.err);
  assert.equal(sent[0].type, "flow.configure");
  assert.equal(sent[0].name, "code-change");
  assert.equal(sent[0].expectedVersion, 0);
  const shown = await run(["flow", "show"], env);
  assert.equal(shown.code, 0, shown.err);
  assert.equal(shown.data.items[0].name, "hotfix");
});
