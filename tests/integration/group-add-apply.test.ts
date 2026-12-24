// Adding a group in a few lines (docs/architecture/group-assistant-harness.md §5.9) through real core: the plan asks the owner through a real
// decision request, and once they agree its three steps are real commands: the Session reserved, the group registered, and, once the Session is
// bound, the team revised with the new member and its channels. Each read looks the steps up again; a second apply sends nothing.
// PostgreSQL, core and the routes; POST /api/commands is stood in by core's own execute (its runtime grant checks are the coordinator's).
// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import pg from "pg";
import { RuntimeWorkflowService, WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { Team } from "@evoloop/contracts/team-spec";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { PgGroupAddPlans } from "@evoloop/adapter-postgres/group-add";
import { readMessageGroupRoster } from "@evoloop/adapter-postgres/message-groups";
import { APPROVE } from "../../apps/coordinator/src/group-add/plan.ts";
import { registerGroupAddRoutes, type GroupAddView } from "../../apps/coordinator/src/group-add/routes.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_group_add_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const businessActors = new Map<string, string>();
const projectId = randomUUID(), roleId = randomUUID(), roleRevisionId = randomUUID(), leaderSession = randomUUID(), templateSession = randomUUID(), templateGroup = randomUUID();
const principal = (actorId: string, permissions: Principal["permissions"] = ["task", "document", "session", "management"]): Principal =>
  ({ actorId, projectIds: [projectId], permissions, decisions: true });
const lead = principal("lead"), assistant = principal("assistant", ["task", "session"]), boss = { ...principal("boss"), decisionSubject: "local:boss" };
const deps = { uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash: (s: string) => createHash("sha256").update(s).digest("hex") },
  projectOwner: async () => "boss", decisionRequestRecipients: [boss] as Principal[],
  sessionLineBusinessActor: async (_: string, sessionId: string) => businessActors.get(sessionId) ?? null,
  memberRegistered: async (_: string, actorId: string) => ["lead", "assistant", "boss"].includes(actorId) };
const workflow = new WorkflowService(deps), runtime = new RuntimeWorkflowService(deps);
const apply = async (as: Principal, command: Record<string, unknown>) => {
  const result = await workflow.execute(as, { projectId, operationId: randomUUID(), ...command } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
};
/** What the runner does after a reserve: the native thread is made and bound, and the Session signs as `actorId`. */
async function bind(sessionId: string, actorId: string): Promise<void> {
  await runtime.beginSessionCreate(projectId, sessionId);
  const saved = (await uow.read(projectId, reader => reader.getRuntimeSession(sessionId)))!;
  await runtime.bindSession(projectId, sessionId, { owner: "evoloop-codex-app-server", projectId, sessionId, roleId: saved.roleId, cwd: saved.cwd,
    authorizationScope: saved.authorizationScope, nativeThreadId: `thread-${sessionId}`, nativeSessionId: `native-${sessionId}`,
    resumeProfile: { actorId: saved.actorId, model: saved.model, sandbox: saved.sandbox, approvalPolicy: saved.approvalPolicy,
      executionProfileRevisionId: saved.executionProfile!.revision.revisionId } });
  businessActors.set(sessionId, actorId);
}

before(async () => {
  await migrate(url!, schema);
  await apply(lead, { type: "project.create", title: "Groups" });
  const seed = await pool.connect();
  try {
    await seed.query("BEGIN");
    await seed.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [projectId, roleId, roleRevisionId]);
    await seed.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [projectId, roleId, roleRevisionId]);
    await seed.query("COMMIT");
  } finally { seed.release(); }
  for (const [sessionId, actor] of [[leaderSession, lead], [templateSession, assistant]] as const) {
    await apply(lead, { type: "runtime.session.reserve", sessionId, roleId, cwd: `/work/groups/${sessionId === leaderSession ? "lead" : "a"}`, authorizationScope: "project",
      sandbox: "danger-full-access", approvalPolicy: "never" });
    await bind(sessionId, actor.actorId);
  }
  const team: Team = { members: [{ name: "lead", roleId, actorId: "lead", sessionId: leaderSession }, { name: "group-a", roleId, actorId: "assistant", sessionId: templateSession }],
    routes: [], channels: [{ from: ["group-a"], to: "lead", steer: false, start: false }] };
  await apply(lead, { type: "team.configure", expectedVersion: 0, spec: team, reason: "seed" });
  await apply(lead, { type: "message.group.register", groupId: templateGroup, provider: "wechat", connectionId: "wx", conversationId: "a@chatroom", label: "甲群",
    audience: "customer", ownerActorId: "lead", sessionId: templateSession, wake: "doorbell", reporterActorId: "doorbell" });
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  // IF EXISTS: when the migration failed the schema may not be there, and the cleanup must not hide that failure.
  try { await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await c.end(); }
});

test("from a plan to a registered group and a team member: asked once, each step a real command, nothing sent twice", async () => {
  let directory: "missing" | "empty" | "not-empty" = "missing";
  const app = Fastify();
  const tokens: Record<string, Principal> = { lead, boss };
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = tokens[String(request.headers.authorization ?? "").replace("Bearer ", "")] ?? null; });
  app.setErrorHandler((error, _request, reply) => reply.code(error instanceof DomainError ? (error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409) : 500)
    .send({ code: (error as { code?: string }).code ?? "ERROR", message: String((error as Error).message) }));
  const sent: string[] = [];
  app.post("/api/commands", async (request, reply) => {
    const command = request.body as { type: string };
    sent.push(command.type);
    const result = await workflow.execute(request.principal!, command as never).catch(error => ({ status: "rejected", code: (error as { code?: string }).code ?? "ERROR", message: String(error) }));
    return reply.code(result.status === "rejected" ? 409 : 200).send(result);
  });
  registerGroupAddRoutes(app, { service: workflow, store: project => new PgGroupAddPlans(pool, project), roster: async project => (await readMessageGroupRoster(pool, project)).items,
    teamNow: project => uow.read(project, async reader => await reader.team?.current() ?? null), owner: async () => "boss", harness: async () => null,
    // The person's grant step: the grant and its directory, as the real check sees them (a grant only counts for a directory that exists).
    runtimeGranted: async () => directory !== "missing", directory: async () => directory, identitySessions: async () => null,
    signer: async (_p, sessionId) => businessActors.get(sessionId) ?? null, signing: async () => ({ how: "own" as const, command: "/opt/evoloop/bin/evoloop" }), ownSigningEntry: async () => "assistant",
    now: () => new Date().toISOString() });
  const call = async (method: "GET" | "POST", path: string, payload?: unknown) => {
    const response = await app.inject({ method, url: `/api/projects/${projectId}/group-plans${path}`, headers: { authorization: "Bearer lead" }, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, 200, response.body);
    return response.json() as GroupAddView;
  };

  const operationId = randomUUID(), filled = { like: templateGroup, shortName: "b", conversationId: "b@chatroom", label: "乙群", ownerLabels: ["王经理"] };
  const plan = await call("POST", "", { operationId, input: filled });
  assert.equal((await call("POST", "", { operationId, input: filled })).planId, plan.planId, "the same operation reads the same plan back");
  const changed = await app.inject({ method: "POST", url: `/api/projects/${projectId}/group-plans`, headers: { authorization: "Bearer lead" }, payload: { operationId, input: { ...filled, label: "丙群" } } });
  assert.equal(changed.statusCode, 409, "a changed plan under the same operation is refused: a new plan is asked again");
  assert.deepEqual([plan.approval.state, sent], ["waiting", ["decision.request.create"]]);
  const asked = (await pool.query(`SELECT requested_from, options, version FROM decision_request WHERE project_id=$1 AND request_id=$2`, [projectId, plan.approval.requestId])).rows[0];
  assert.deepEqual([asked.requested_from, asked.options], ["boss", [APPROVE, "先不加"]]);
  await apply(boss, { type: "decision.request.answer", requestId: plan.approval.requestId, expectedVersion: asked.version, answer: APPROVE });

  // Agreed, but the directory and grant are not there yet: nothing is opened; the next step says so.
  const early = await app.inject({ method: "POST", url: `/api/projects/${projectId}/group-plans/${plan.planId}/apply`, headers: { authorization: "Bearer lead" } });
  assert.equal(early.statusCode, 409);
  assert.match((early.json() as { message: string }).message, /先做“运行时授权和目录”/);
  assert.deepEqual(sent.slice(1), [], "no Session opened before its directory and grant");
  directory = "empty";   // the person made the directory and added the grant

  let view = await call("POST", `/${plan.planId}/apply`);
  assert.deepEqual(sent.slice(1), ["runtime.session.reserve", "message.group.register"]);
  assert.deepEqual(view.steps.filter(s => s.by === "evoLoop").map(s => [s.key, s.status]), [["session", "waiting"], ["group", "done"], ["team", "waiting"]]);
  const roster = (await readMessageGroupRoster(pool, projectId)).items.find(g => g.id === plan.plan.groupId)!;
  assert.deepEqual([roster.state, roster.sessionId, roster.reporterActorId, roster.label], ["trial", plan.plan.sessionId, "doorbell", "乙群"]);

  await bind(plan.plan.sessionId, "assistant");
  view = await call("POST", `/${plan.planId}/apply`);
  assert.deepEqual(sent.slice(3), ["team.configure"]);
  const team = (await uow.read(projectId, reader => reader.team!.current()))!;
  assert.deepEqual(team.spec!.members.at(-1), { name: "group-b", roleId, actorId: "assistant", sessionId: plan.plan.sessionId });
  assert.deepEqual(team.spec!.channels, [{ from: ["group-a", "group-b"], to: "lead", steer: false, start: false }, { from: ["lead"], to: "group-b", steer: false, start: false }]);
  assert.deepEqual(view.steps.filter(s => s.by === "evoLoop").map(s => s.status), ["done", "done", "done"]);

  const again = await app.inject({ method: "POST", url: `/api/projects/${projectId}/group-plans/${plan.planId}/apply`, headers: { authorization: "Bearer lead" } });
  assert.equal(again.statusCode, 409, "nothing left for evoLoop to do: refused, saying what is next");
  assert.match((again.json() as { message: string }).message, /先做“群助手配置”/);
  assert.equal(sent.length, 4, "a second apply sends nothing");
  // How to undo: what evoLoop did (team, group, Session) and the private lines a person added (taken out by a person).
  const undo = (await call("GET", `/${plan.planId}`)).undo;
  for (const what of [/团队：去掉成员 group-b/, /改成 retired/, /会话：关掉/, /runtime\.grants/, /门铃：去掉群/])
    assert.ok(undo.some(line => what.test(line)), `how to undo: ${what}`);
});

test("a group whose assistant's Session already runs: no Session opened; registered against it and added to the team like the template, through real core", async () => {
  const existing = randomUUID();
  await apply(lead, { type: "runtime.session.reserve", sessionId: existing, roleId, cwd: "/work/groups/c", authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
  await bind(existing, "assistant");
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = request.headers.authorization === "Bearer lead" ? lead : null; });
  const sent: string[] = [];
  app.post("/api/commands", async (request, reply) => {
    sent.push((request.body as { type: string }).type);
    const result = await workflow.execute(request.principal!, request.body as never).catch(error => ({ status: "rejected", code: (error as { code?: string }).code ?? "ERROR", message: String(error) }));
    return reply.code(result.status === "rejected" ? 409 : 200).send(result);
  });
  // The owner writes this one: no question to ask.
  registerGroupAddRoutes(app, { service: workflow, store: project => new PgGroupAddPlans(pool, project), roster: async project => (await readMessageGroupRoster(pool, project)).items,
    teamNow: project => uow.read(project, async reader => await reader.team?.current() ?? null), owner: async () => "lead", harness: async () => null,
    runtimeGranted: async () => false, directory: async () => "missing", identitySessions: async () => null,
    signer: async (_p, sessionId) => businessActors.get(sessionId) ?? null, signing: async () => ({ how: "own" as const, command: "/opt/evoloop/bin/evoloop" }), ownSigningEntry: async () => "assistant",
    now: () => new Date().toISOString() });
  const call = async (method: "GET" | "POST", path: string, payload?: unknown) => {
    const response = await app.inject({ method, url: `/api/projects/${projectId}/group-plans${path}`, headers: { authorization: "Bearer lead" }, ...(payload ? { payload } : {}) });
    assert.equal(response.statusCode, 200, response.body);
    return response.json() as GroupAddView;
  };
  const plan = await call("POST", "", { operationId: randomUUID(), input: { like: templateGroup, session: existing, member: "group-c", conversationId: "c@chatroom", label: "丙群" } });
  assert.deepEqual([plan.approval.state, plan.plan.existingSession, plan.plan.sessionId], ["approved", true, existing]);
  const view = await call("POST", `/${plan.planId}/apply`);
  assert.deepEqual(sent, ["message.group.register", "team.configure"], "no reserve, no decision request");
  assert.deepEqual(view.steps.filter(s => s.by === "evoLoop").map(s => s.status), ["done", "done", "done"]);
  const team = (await uow.read(projectId, reader => reader.team!.current()))!;
  assert.deepEqual(team.spec!.members.find(m => m.name === "group-c"), { name: "group-c", roleId, actorId: "assistant", sessionId: existing });
  assert.ok(!view.undo.some(line => line.includes("关掉")), "the group's own Session is never closed by an undo");
});
