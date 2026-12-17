import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { FlowSpec } from "@evoloop/contracts/flow";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";

const url = process.env.TEST_DATABASE_URL!;
const schema = "flow_manifest_" + randomUUID().replaceAll("-", "");
const pool = new pg.Pool({ connectionString: url, options: "-c search_path=" + schema });
const uow = new PostgresUnitOfWork(pool);
const project = randomUUID();
const manager = { actorId: "owner", permissions: ["management" as const], projectIds: [project], decisions: true };
const service = new WorkflowService({ uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
  hasher: { hash: value => createHash("sha256").update(value).digest("hex") } });
const role = randomUUID();
const member = (name: string, session: boolean) => ({ name, roleId: role, actorId: "actor-" + name, ...(session ? { sessionId: randomUUID() } : {}) });
const spec = (kinds: FlowSpec["for"]["taskKind"], to: string[][]): FlowSpec => ({ title: "代码改动", for: { taskKind: kinds },
  checks: to.map((names, i) => ({ id: "c" + i, to: names, required: true })), onNotUsed: "author", escalate: { notStarted: "30m" } });
const configure = (name: string, expectedVersion: number, value: FlowSpec | null) => service.execute(manager,
  { type: "flow.configure", projectId: project, operationId: randomUUID(), name, expectedVersion, spec: value, reason: "test" });

before(async () => {
  await migrate(url, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Flow',now())", [project]);
});
after(async () => {
  await pool.end();
  const cleanup = new pg.Client({ connectionString: url });
  await cleanup.connect();
  try { await cleanup.query('DROP SCHEMA "' + schema + '" CASCADE'); } finally { await cleanup.end(); }
});

test("a Flow names bound team members, claims its task kinds alone and keeps one version history per name", async () => {
  const noTeam = await configure("code-change", 0, spec(["implementation"], [["check"]]));
  assert.equal(noTeam.status, "rejected");
  assert.match(noTeam.status === "rejected" ? noTeam.message : "", /no team revision/);
  // The team is written directly: team.configure has its own tests and checks live Sessions.
  await pool.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES($1,1,$2,'owner','seed',now())",
    [project, { members: [member("check", true), member("check-2", true), member("architecture", true), member("observer", false)], routes: [] }]);

  for (const [to, pattern] of [[[["check", "ghost"]], /ghost is not a current team member/], [[["observer"]], /observer has no Session/]] as const) {
    const refused = await configure("code-change", 0, spec(["implementation"], to as unknown as string[][]));
    assert.equal(refused.status, "rejected");
    assert.equal(refused.status === "rejected" && refused.code, "FLOW_MEMBER_INVALID");
    assert.match(refused.status === "rejected" ? refused.message : "", pattern);
  }
  const first = await configure("code-change", 0, spec(["implementation", "defect"], [["check", "check-2"], ["architecture"]]));
  assert.equal(first.status, "applied", JSON.stringify(first));
  assert.equal((await configure("code-change", 0, spec(["implementation"], [["check"]]))).status, "rejected", "stale expectedVersion");

  const claimed = await configure("hotfix", 0, spec(["defect"], [["check"]]));
  assert.equal(claimed.status === "rejected" && claimed.code, "FLOW_KIND_CLAIMED");
  assert.equal((await configure("docs", 0, spec(["documentation"], [["check-2"]]))).status, "applied");

  // The same name may change its own kinds; retiring a name frees its kinds for another Flow.
  assert.equal((await configure("code-change", 1, spec(["implementation"], [["check"], ["architecture"]]))).status, "applied");
  assert.equal((await configure("hotfix", 0, spec(["defect"], [["check"]]))).status, "applied");
  assert.equal((await configure("docs", 1, null)).status, "applied");
  assert.equal((await configure("docs", 2, null)).status, "rejected", "nothing to retire");

  const flows = await service.getFlows(manager, project);
  assert.deepEqual(flows.items.map(f => [f.name, f.version, f.spec?.for.taskKind ?? null, f.teamVersion]),
    [["code-change", 2, ["implementation"], 1], ["docs", 2, null, null], ["hotfix", 1, ["defect"], 1]]);
  const history = await pool.query("SELECT name,version FROM flow_revision WHERE project_id=$1 ORDER BY name,version", [project]);
  assert.equal(history.rowCount, 5);
  await assert.rejects(pool.query("UPDATE flow_revision SET reason='x' WHERE project_id=$1", [project]));
  const outsider = { ...manager, decisions: false };
  await assert.rejects(service.execute(outsider, { type: "flow.configure", projectId: project, operationId: randomUUID(),
    name: "other", expectedVersion: 0, spec: spec(["research"], [["check"]]), reason: "no decision" }), { code: "FORBIDDEN" });
});
