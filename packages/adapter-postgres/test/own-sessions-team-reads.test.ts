// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// A project with a team and the owner's own Sessions. Own Sessions are left out of what lists or judges the team's, and that is
// all: every read that filters them answers exactly as it did before there was one. A new such read belongs in `teamReads`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { runner } from "node-pg-migrate";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import { WorkflowService } from "@evoloop/core";
import { PostgresUnitOfWork } from "../src/index.ts";
import { liveOwnSessions, openedBySql, teamRoleSql, teamSessionSql } from "../src/own-sessions.ts";
import { refreshSessionStalls } from "../src/session-attention.ts";
import { listSessionAttention } from "../../../apps/coordinator/src/session-attention/pump.ts";
import { readSchedEvents, readWorkBoard } from "../src/work-board.ts";
import { readySessionOfActor } from "../src/superseded-messages.ts";
import { AcceptanceRelayService } from "../../../apps/coordinator/src/acceptance-relay/service.ts";
import { OpsAlertPump } from "../../../apps/coordinator/src/ops-alerts/pump.ts";
import { postRoleNotices } from "../../../apps/coordinator/src/session-preparation/role-notices.ts";
import { ownSessionsConfigurationSchema } from "../../../apps/coordinator/src/own-sessions/config.ts";
import { OwnSessionService, type OwnSessionServiceDeps } from "../../../apps/coordinator/src/own-sessions/service.ts";
import { SeatService, type SeatServiceDeps } from "../../../apps/coordinator/src/seats/service.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Own Session tests require a dedicated evoloop_*_test database");
const schema = `el_team_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const projectId = randomUUID(), now = () => new Date().toISOString();
const permissions = ["task", "document", "session", "management"] as const;
const owner = { actorId: "owner", projectIds: [projectId], permissions: [...permissions], identityKind: "human",
  decisions: true } as unknown as Principal;
const lead = { ...owner, actorId: "receiver", identityKind: "agent" } as Principal;
const identities = ["owner", "receiver"].map(actorId => ({ token: actorId.padEnd(40, "x"), actorId, projectIds: [projectId],
  permissions: [...permissions], identityKind: actorId === "receiver" ? "agent" : "human", decisions: true })) as unknown as AuthConfig;

const directory = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-team-"))), repository = join(directory, "repo");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" } }).trim();
const config = ownSessionsConfigurationSchema.parse({ projects: [{ projectId, actorId: "receiver", root: join(directory, "trees"),
  repositories: [{ id: "app", name: "示例", path: repository, defaultBranch: "main" }], models: [{ model: "gpt-6-sol", name: "Sol", runtime: "codex" }] }] });

const uow = new PostgresUnitOfWork(pool);
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") } });
const run = (principal: Principal, command: unknown) => workflow.execute(principal, command as Parameters<typeof workflow.execute>[1], [], undefined, undefined, true);
const applied = async (principal: Principal, command: Record<string, unknown>) => {
  const result = await run(principal, { operationId: randomUUID(), projectId, ...command });
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result;
};
const seats = new SeatService({ uow, execute: run, authority: async () => null, revision: async () => "1", identities: async () => identities,
  grants: async () => ({ messagesEnabled: true, ownSessionsMaxOpen: 50, fromTeam: false, hubGrant: () => false }), posted: () => {}, canWrite: () => true, now,
  signer: async () => "receiver" } as unknown as SeatServiceDeps);
const nativeReady = (sessionId: string) => pool.query(`UPDATE runtime_session SET state='ready',version=version+1,native_thread_id=$3,native_session_id=$4
  WHERE project_id=$1 AND session_id=$2 AND state='reserved'`, [projectId, sessionId, `thread-${sessionId}`, `native-${sessionId}`]);

const leadRole = randomUUID(), teamSession = randomUUID(), teamSeat = randomUUID(), projectOperation = randomUUID();
const proposal = () => ({ title: "统筹", roleClass: "system", templateKey: "lead", goal: "统筹", independentResponsibility: "自己判断。", ownerScope: "试验", inputs: ["任务"],
  writableAssets: ["文档"], deliverables: ["交付"], triggers: ["收到任务"], workflow: "读任务，做完。", handoffBoundary: "无",
  evidence: ["backlog", "effect", "cost"].map(kind => ({ kind, observation: "试验。", sourceRef: `project:${projectId}`, observedAtUtc: now() })),
  alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind, assessment: "试验。", estimatedCost: "低" })),
  baseline: "无", expectedEffect: "有人承接。", costLimit: "无", trialDays: 14, reviewAtUtc: new Date(Date.now() + 14 * 864e5).toISOString(), exitCriteria: "两周后看。" });
const bootstrap = (roleId: string) => run(owner, { type: "role.bootstrap", operationId: randomUUID(), projectId, roleId,
  projectCreateOperationId: projectOperation, reason: "试验", proposal: proposal() });

before(async () => {
  await runner({ databaseUrl: url!, dir: fileURLToPath(new URL("../migrations/", import.meta.url)), migrationsTable: "pgmigrations", schema,
    createSchema: true, createMigrationsSchema: true, direction: "up", singleTransaction: true, count: Infinity, log: () => {} });
  git(directory, "init", "--bare", "--initial-branch=main", "origin.git");
  git(directory, "clone", join(directory, "origin.git"), "repo");
  writeFileSync(join(repository, "README.md"), "一\n");
  git(repository, "add", "-A"); git(repository, "commit", "-m", "start"); git(repository, "push", "origin", "main");

  // The team: its Leader, the Leader's Session and seat, and a notice of its Role waiting to go out.
  assert.equal((await run(owner, { type: "project.create", operationId: projectOperation, projectId, title: "示例项目" })).status, "applied");
  assert.equal((await bootstrap(leadRole)).status, "applied");
  await applied(lead, { type: "runtime.session.reserve", sessionId: teamSession, roleId: leadRole, cwd: repository, authorizationScope: "team",
    sandbox: "danger-full-access", approvalPolicy: "never", model: "gpt-6-sol" });
  await nativeReady(teamSession);
  await seats.register(owner, projectId, { operationId: randomUUID(), seatId: teamSeat, roleId: leadRole, name: "统筹", reason: "试验" });
  await seats.assign(owner, projectId, teamSeat, { operationId: randomUUID(), sessionId: teamSession, expectedSeq: 0, reason: "试验" });
  const [revision] = (await pool.query("SELECT current_revision_id AS id FROM role_definition WHERE project_id=$1", [projectId])).rows;
  // Binding the Session to its Role writes the notice (a trigger).
  await pool.query(`INSERT INTO role_session_binding(project_id,binding_id,role_id,session_id,role_revision_id,actor_id,note,created_at_utc)
    VALUES($1,$2,$3,$4,$5,'owner','试验',$6)`, [projectId, randomUUID(), leadRole, teamSession, revision.id, now()]);
});
after(async () => {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
  rmSync(directory, { recursive: true, force: true });
});

/** Everything that leaves own Sessions out, read as the service reads it. Moments of the read itself are taken out. */
async function teamReads() {
  const acceptance = new AcceptanceRelayService({ pool, workflow, messages: {} as never, principals: async () => [owner, lead], canWrite: () => true,
    leaderSession: async () => teamSession, qualify: async () => null, capabilities: async () => [] });
  const alerts = new OpsAlertPump({ pool, settings: async () => null, projects: () => [projectId], canWrite: () => true } as never);
  const notices: unknown[] = [];
  await postRoleNotices(pool, { execute: async (_principal: Principal, command: unknown) => {
    const { sessionId: _, ...rest } = command as Record<string, unknown>;
    notices.push((rest as { target?: unknown }).target);
    return { status: "rejected", code: "CONTROL", message: "nothing is sent" };
  } } as never, lead, projectId, { enabled: true, grants: [{ enabled: true, projectId, sessionId: teamSession, senderActorId: "receiver" }] as never },
  async () => true, () => true, async () => true);
  await refreshSessionStalls(pool, 1, null, new Date());
  const observed = await uow.read(projectId, reader => (reader as unknown as { sessionObservation(scope: string): {
    directory(options: { limit: number }): Promise<{ items: Array<{ key: string }> }> } }).sessionObservation("").directory({ limit: 50 }));
  const staffing = await uow.read(projectId, reader => reader.staffing!.staffingFacts());
  const board = await readWorkBoard(pool, projectId);
  const result = {
    roles: (await uow.read(projectId, reader => reader.listRoles(100))).items.map(role => role.id),
    seats: (await seats.list(owner, projectId)).map(value => [value.seatId, value.name]),
    staffingRoles: staffing.roles.map(role => role.roleId),
    staffingSessions: staffing.sessions.map(session => (session as { sessionId: string }).sessionId),
    board: board.sessions.map(session => session.sessionId),
    boardCounts: board.graph.counts,
    directory: observed.items.map(item => item.key),
    capacity: (await acceptance.capacity(owner, projectId)).map(value => (value as { sessionId: string }).sessionId),
    alerts: await (alerts as unknown as { pending(projectId: string): Promise<unknown> }).pending(projectId),
    attention: await listSessionAttention(pool, projectId, {} as never).then(value => JSON.parse(JSON.stringify(value,
      (key, item) => /At$|^at$/.test(key) ? undefined : item)), error => String(error.message)),
    events: (await readSchedEvents(pool, projectId, { limit: 500 })).items.map(event => [event.kind, event.sessionId]),
    roleNotices: notices.length,
    leaderSession: await readySessionOfActor(pool, projectId, "receiver"),
    secondBootstrap: await bootstrap(randomUUID()).then(value => `${value.status} ${"code" in value ? value.code : ""}`),
  };
  return result;
}

test("with own Sessions in the project, every read of the team answers as it did before there was one", async t => {
  const before = await teamReads();
  // The controls: the team is there to be read.
  assert.deepEqual(before.roles, [leadRole]); assert.deepEqual(before.staffingRoles, [leadRole]); assert.deepEqual(before.staffingSessions, [teamSession]);
  assert.deepEqual(before.board, [teamSession]); assert.equal(before.seats.length, 1); assert.equal(before.directory.length, 1);
  assert.deepEqual(before.capacity, [teamSession]); assert.equal(before.roleNotices, 1); assert.equal(before.leaderSession, teamSession);
  assert.ok(before.secondBootstrap.startsWith("rejected"), before.secondBootstrap);

  const deps: OwnSessionServiceDeps = { uow, canWrite: () => true, now, newId: randomUUID, nudge: () => {}, refresh: async () => {},
    configuration: async () => ({ ownSessions: config, ownSessionsError: null, projectOwners: [{ projectId, actorId: "owner" }], messages: true, inputs: true }),
    identities: async () => identities, execute: (principal, command) => workflow.execute(principal, command as Parameters<typeof workflow.execute>[1]),
    say: (principal, project, seatId, request) => seats.send(principal, project, seatId, request),
    unsay: (principal, project, seatId, messageId, request) => seats.cancel(principal, project, seatId, messageId, request),
    records: () => liveOwnSessions(pool), providers: ["codex"], roots: null };
  const service = new OwnSessionService(deps);
  t.after(() => service.stop());
  // Two of them: one open with words in it, one only reserved. The Leader's identity is the one they run under.
  const made = [];
  for (const text of ["改一处", "再开一个"]) made.push(await service.create(owner, projectId,
    { operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" }));
  await service.kick(projectId, made[0]!.id);
  await nativeReady(made[0]!.sessionId!); await service.kick(projectId, made[0]!.id); await seats.deliverHeld(projectId);
  assert.equal((await service.get(owner, projectId, made[0]!.id)).state, "open");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM own_session WHERE project_id=$1", [projectId])).rows[0].n, 2);

  assert.deepEqual(await teamReads(), before);
});

test("a filter written with a column that carries no table is refused, not silently true", () => {
  for (const write of [() => teamRoleSql("$1", "role_id"), () => teamRoleSql("project_id", "s.role_id"), () => teamSessionSql("$1", "session_id"),
    () => teamSessionSql("project_id", "s.session_id"), () => openedBySql("$1", "session_id", "$4"), () => openedBySql("$1", "s.session_id", "actor")])
    assert.throws(write, /table/);
  assert.match(teamRoleSql("$1", "rd.role_id"), /rd\.role_id/);
});
