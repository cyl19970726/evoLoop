// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import pg from "pg";
import { runner } from "node-pg-migrate";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import type { OwnSession, OwnSessionBranch, OwnSessionEnding, OwnSessionOptions } from "@evoloop/contracts/own-sessions";
import { DomainError } from "@evoloop/contracts/ports";
import { WorkflowService } from "@evoloop/core";
import { applyOwnSessionRole } from "@evoloop/core/roles";
import { buildStaffingCheck } from "@evoloop/core/staffing";
import { PostgresUnitOfWork } from "../src/index.ts";
import { liveOwnSessions } from "../src/own-sessions.ts";
import { PgSeats } from "../src/seats.ts";
import { readWorkBoard } from "../src/work-board.ts";
import { workingState } from "../../../apps/coordinator/src/own-sessions/git.ts";
import { OwnSessionService, type OwnSessionServiceDeps } from "../../../apps/coordinator/src/own-sessions/service.ts";
import { ownSessionsConfigurationSchema } from "../../../apps/coordinator/src/own-sessions/config.ts";
import { registerOwnSessionRoutes } from "../../../apps/coordinator/src/own-sessions/routes.ts";
import { SeatService, type SeatServiceDeps } from "../../../apps/coordinator/src/seats/service.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Own Session tests require a dedicated evoloop_*_test database");
const schema = `el_own_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const up = (count: number) => runner({ databaseUrl: url!, dir: migrations, migrationsTable: "pgmigrations", schema,
  createSchema: true, createMigrationsSchema: true, direction: "up", singleTransaction: true, count, log: () => {} });

const projectId = randomUUID(), leadRole = randomUUID(), oldSeat = randomUUID();
const permissions = ["task", "document", "session", "management"] as const;
const owner: Principal = { actorId: "owner", projectIds: [projectId], permissions: [...permissions], identityKind: "human",
  decisions: [{ projectId, permissions: [...permissions] }] } as unknown as Principal;
const other: Principal = { ...owner, actorId: "other" };
const identities = ["owner", "other", "receiver"].map(actorId => ({ token: actorId.padEnd(40, "x"), actorId, projectIds: [projectId],
  permissions: [...permissions], identityKind: actorId === "receiver" ? "agent" : "human", ...(actorId === "receiver" ? {} : { decisions: true }) })) as unknown as AuthConfig;
const now = () => new Date().toISOString();

const directory = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-own-")));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" } }).trim();
const repository = join(directory, "repo");
const config = ownSessionsConfigurationSchema.parse({ projects: [{ projectId, actorId: "receiver", root: join(directory, "trees"),
  repositories: [{ id: "app", name: "示例", path: repository, defaultBranch: "main" }],
  models: [{ model: "gpt-6-sol", name: "Sol", runtime: "codex" }] }] });

const uow = new PostgresUnitOfWork(pool);
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
  communicationCheck: async () => {}, memberRegistered: async () => true, sessionLineBusinessActor: async () => "receiver" });
const run = (principal: Principal, command: unknown, guard?: Parameters<typeof workflow.execute>[4]) =>
  workflow.execute(principal, command as Parameters<typeof workflow.execute>[1], [], undefined, guard, true);
const seats = new SeatService({ uow, execute: run, authority: async () => null, revision: async () => "1", identities: async () => identities,
  grants: async () => ({ messagesEnabled: true, fromTeam: false, hubGrant: () => false }), posted: () => {}, canWrite: () => true, now,
  signer: async () => "receiver" } as unknown as SeatServiceDeps);
const deps: OwnSessionServiceDeps = { uow, canWrite: () => true, now, newId: randomUUID, nudge: () => {}, refresh: async () => {},
  configuration: async () => ({ ownSessions: config, ownSessionsError: null, projectOwners: [{ projectId, actorId: "owner" }], messages: true, inputs: true }),
  identities: async () => identities, execute: (principal, command) => workflow.execute(principal, command as Parameters<typeof workflow.execute>[1]),
  say: (principal, project, seatId, request) => seats.send(principal, project, seatId, request),
  records: () => liveOwnSessions(pool), providers: ["codex"], roots: null };
let service = new OwnSessionService(deps);

/** The runner's part: the native Session is there and bound. */
const nativeReady = (sessionId: string) => pool.query(`UPDATE runtime_session SET state='ready',version=version+1,native_thread_id=$3,native_session_id=$4
  WHERE project_id=$1 AND session_id=$2 AND state='reserved'`, [projectId, sessionId, `thread-${sessionId}`, `native-${sessionId}`]);
const request = (text: string, over: Record<string, unknown> = {}) => ({ operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(),
  text, mode: "branch_new" as const, repositoryId: "app", model: "gpt-6-sol", ...over });
/** Carries the work on until the Session is open and the words are in it. */
async function open(made: { id: string; sessionId: string }) {
  await service.kick(projectId, made.id);
  await nativeReady(made.sessionId);
  await service.kick(projectId, made.id);
  await seats.deliverHeld(projectId);
  return service.get(owner, projectId, made.id);
}
const posted = async (content: string) => (await pool.query("SELECT session_id FROM session_message WHERE project_id=$1 AND content=$2", [projectId, content])).rows;
const code = (expected: string) => (error: unknown) => error instanceof DomainError && error.code === expected;

before(async () => {
  // A database from before migration 208, with a team seat in it.
  const files = readdirSync(migrations).filter(name => /^\d{3}_.*\.mjs$/.test(name));
  await up(files.filter(name => Number(name.slice(0, 3)) < 208).length);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Own Sessions',$2)", [projectId, now()]);
  const revision = randomUUID(), later = new Date(Date.now() + 14 * 86400000).toISOString();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc)
      VALUES($1,$2,1,$3,'active','owner',$4,$5)`, [projectId, leadRole, revision, now(), later]);
    await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'active','{"title":"统筹"}'::jsonb,'owner','start',$4,$5)`, [projectId, leadRole, revision, now(), later]);
    await client.query("COMMIT");
  } finally { client.release(); }
  await pool.query(`INSERT INTO agent_seat(project_id,seat_id,role_id,name,current_seq,current_session_id,operation_id,create_reason,created_by,created_at)
    VALUES($1,$2,$3,'统筹',0,NULL,$4,'before','owner',$5)`, [projectId, oldSeat, leadRole, randomUUID(), now()]);
  await up(files.length);

  git(directory, "init", "--bare", "--initial-branch=main", "origin.git");
  git(directory, "clone", join(directory, "origin.git"), "repo");
  writeFileSync(join(repository, "README.md"), "一\n");
  git(repository, "add", "-A"); git(repository, "commit", "-m", "start"); git(repository, "push", "origin", "main");
});
after(async () => {
  await service.stop();
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
  rmSync(directory, { recursive: true, force: true });
});

test("an existing database upgrades: the seat from before is a team seat and reads as it did", async () => {
  const client = await pool.connect();
  try {
    const seat = await new PgSeats(client, projectId).get(oldSeat);
    assert.equal(seat?.name, "统筹");
    assert.equal(seat?.kind, undefined);
  } finally { client.release(); }
  assert.deepEqual((await seats.list(owner, projectId)).map(value => value.seatId), [oldSeat]);
});

test("the first words reach the Session once: before it is ready, after a restart, when the request comes again", async () => {
  const first = request("只说一次");
  const made = await service.create(owner, projectId, first);
  assert.equal(made.state, "preparing");
  assert.equal(made.firstMessage?.text, "只说一次");
  await service.kick(projectId, made.id);
  await seats.deliverHeld(projectId);
  assert.equal((await posted("只说一次")).length, 0, "nothing goes to a Session that is not ready");

  await service.stop();
  service = new OwnSessionService(deps);
  assert.equal((await service.create(owner, projectId, first)).id, made.id);
  const done = await open({ id: made.id, sessionId: made.sessionId });
  await Promise.all([seats.deliverHeld(projectId), seats.deliverHeld(projectId), service.create(owner, projectId, first)]);
  assert.equal(done.state, "open");
  assert.equal(done.firstMessage, null);
  assert.deepEqual((await posted("只说一次")).map(row => row.session_id), [made.sessionId]);
  assert.equal(git(repository, "worktree", "list").split("\n").length, 2);
  await assert.rejects(service.create(owner, projectId, { ...first, text: "另一句" }), code("OPERATION_REUSED"));
});

test("a worktree half made when the service stopped is made again, and there is one", async () => {
  await service.stop();
  const half = request("接着建");
  service = new OwnSessionService({ ...deps, canWrite: () => true });
  await service.stop(); // Stopped: the request is written and nothing is made.
  const made = await service.create(owner, projectId, half);
  const tree = join(directory, "trees", half.id);
  assert.equal(existsSync(tree), false);
  git(repository, "worktree", "add", "--detach", tree, "main");
  service = new OwnSessionService(deps);
  assert.equal((await open({ id: made.id, sessionId: made.sessionId })).state, "open");
  assert.equal(git(tree, "rev-parse", "--abbrev-ref", "HEAD"), made.branch);
});

test("stopping the service does not wait for a long prepare, and the Session is made after the next start", async () => {
  const project = config.projects[0]!;
  const slow = new OwnSessionService({ ...deps, configuration: async () => ({ ...await deps.configuration(),
    ownSessions: { projects: [{ ...project, repositories: [{ ...project.repositories[0]!, prepare: ["sleep", "30"] }] }] } }) });
  const made = await slow.create(owner, projectId, request("装依赖很久"));
  void slow.kick(projectId, made.id);
  await new Promise(resolve => setTimeout(resolve, 1500));
  const began = Date.now();
  await slow.stop();
  assert.ok(Date.now() - began < 5000, "stopping waited for the prepare command");
  assert.equal((await service.get(owner, projectId, made.id)).state, "preparing");
  assert.equal((await open({ id: made.id, sessionId: made.sessionId })).state, "open");
  assert.equal((await posted("装依赖很久")).length, 1);
});

test("only the owner opens, reads and speaks, and a branch is one the list offers", async () => {
  assert.equal((await service.options(other, projectId)).allowed, false);
  await assert.rejects(service.create(other, projectId, request("x")), code("FORBIDDEN"));
  await assert.rejects(service.list(other, projectId), code("FORBIDDEN"));
  const [made] = await service.list(owner, projectId);
  await assert.rejects(seats.send(other, projectId, made!.seatId, { operationId: randomUUID(), messageId: randomUUID(), content: "别人", whenBusy: "queue" }),
    code("FORBIDDEN"));
  for (const branch of ["-f", "--upload-pack=x", "../x", "@{-1}", "a b"])
    await assert.rejects(service.create(owner, projectId, request("x", { mode: "branch_existing", branch })), code("INVALID_BRANCH"), branch);
  await assert.rejects(service.create(owner, projectId, request("x", { mode: "branch_existing", branch: "nope" })), code("NOT_FOUND"));
  await assert.rejects(service.create(owner, projectId, request("x", { mode: "branch_existing", branch: "main" })), code("BRANCH_CHECKED_OUT"));
});

test("ending loses nothing: a later change is seen again, discarded work is kept under a ref", async () => {
  const made = await service.create(owner, projectId, request("改一行"));
  const view = await open({ id: made.id, sessionId: made.sessionId });
  const tree = join(directory, "trees", view.id);
  writeFileSync(join(tree, "README.md"), "二\n");
  const seen = await service.ending(owner, projectId, view.id);
  assert.deepEqual(seen.changes, { files: 1, added: 1, removed: 1 });
  const end = async (how: "keep" | "discard" | "plain", expectedTree: string | null) => service.end(owner, projectId, view.id,
    { operationId: randomUUID(), expectedVersion: (await service.get(owner, projectId, view.id)).version, expectedTree, how });
  await assert.rejects(end("plain", seen.tree), code("UNCOMMITTED_CHANGES"));
  writeFileSync(join(tree, "新文件.txt"), "看着框时又加的\n");
  await assert.rejects(end("discard", seen.tree), code("CHANGES_MOVED"));
  assert.equal((await end("keep", seen.tree)).state, "kept");
  assert.equal((await service.resume(owner, projectId, view.id, randomUUID())).state, "open");

  await end("discard", (await service.ending(owner, projectId, view.id)).tree);
  await service.kick(projectId, view.id);
  // The runner's part of closing.
  await pool.query("UPDATE runtime_session SET state='closed',version=version+1 WHERE project_id=$1 AND session_id=$2", [projectId, view.sessionId]);
  await service.kick(projectId, view.id);
  assert.equal((await service.get(owner, projectId, view.id)).state, "ended");
  assert.equal(existsSync(tree), false);
  assert.notEqual(git(repository, "branch", "--list", view.branch!), "");
  const kept = git(repository, "-c", "core.quotepath=false", "ls-tree", "--name-only", `refs/evoloop/discarded/${view.id}`);
  assert.deepEqual(kept.split("\n").sort(), ["README.md", "新文件.txt"]);
});

test("an edit of the same size in the same second as the index is seen", async () => {
  const tree = join(directory, "racy");
  git(directory, "clone", join(directory, "origin.git"), "racy");
  // Start right after a second turns, so both writes and the index fall within it.
  await new Promise(resolve => setTimeout(resolve, 1010 - Date.now() % 1000));
  writeFileSync(join(tree, "README.md"), "甲\n");
  git(tree, "add", "-A");
  git(tree, "commit", "-m", "甲");
  writeFileSync(join(tree, "README.md"), "乙\n");
  await new Promise(resolve => setTimeout(resolve, 1100));
  const state = await workingState(tree);
  assert.equal(state.changes.files, 1);
  assert.equal(git(tree, "show", `${state.tree}:README.md`), "乙");
});

test("own Sessions and their Role stay out of the team's lists, and its trial coming due blocks nobody", async () => {
  const teamTrial = randomUUID(), client = await pool.connect();
  let ownRole: string;
  try {
    ownRole = (await client.query("SELECT role_id FROM own_session_role WHERE project_id=$1", [projectId])).rows[0].role_id as string;
  } finally { client.release(); }
  // Both trials are long past their review date: one a team Role, one the Role of own Sessions.
  await uow.transaction(projectId, async tx => {
    await applyOwnSessionRole(tx, owner, { projectId, roleId: teamTrial, provider: "codex", operationId: randomUUID() },
      { nowUtc: "2026-01-01T00:00:00.000Z", nextId: randomUUID });
  });
  await pool.query("UPDATE role_definition SET review_at_utc='2026-02-01T00:00:00Z' WHERE project_id=$1 AND role_id=$2", [projectId, ownRole]);

  const facts = await uow.read(projectId, reader => reader.staffing!.staffingFacts());
  assert.deepEqual(facts.roles.map(role => role.roleId).sort(), [leadRole, teamTrial].sort());
  assert.equal(facts.sessions.length, 0);
  const check = buildStaffingCheck({ projectId, now: now(), facts } as Parameters<typeof buildStaffingCheck>[0]);
  assert.deepEqual(check.trialsDue.map(due => due.roleId), [teamTrial], "the control: a team trial does come due");
  const without = buildStaffingCheck({ projectId, now: now(), facts: { ...facts, roles: facts.roles.filter(role => role.roleId !== teamTrial) } } as
    Parameters<typeof buildStaffingCheck>[0]);
  assert.equal(without.blockers.some(blocker => blocker.code === "TRIAL_REVIEW_OVERDUE"), false);

  const listed = await uow.read(projectId, reader => reader.listRoles(100));
  assert.equal(listed.items.some(role => role.id === ownRole), false);
  assert.deepEqual((await seats.list(owner, projectId)).map(value => value.seatId), [oldSeat]);
  assert.deepEqual((await readWorkBoard(pool, projectId)).sessions, []);
  const directoryPage = await uow.read(projectId, reader => (reader as unknown as { sessionObservation(scope: string): {
    directory(options: { limit: number }): Promise<{ items: unknown[] }> } }).sessionObservation("").directory({ limit: 50 }));
  assert.deepEqual(directoryPage.items, []);
  await assert.rejects(seats.register(owner, projectId, { operationId: randomUUID(), seatId: randomUUID(), roleId: ownRole, name: "借用", reason: "x" }),
    code("FORBIDDEN"));
  const [made] = (await service.list(owner, projectId)).filter(value => value.state === "open");
  await assert.rejects(seats.assign(owner, projectId, made!.seatId,
    { operationId: randomUUID(), sessionId: made!.sessionId, expectedSeq: 1, reason: "x" }), code("FORBIDDEN"));
});

test("each route answers with the contract's shape; the two lists are bare arrays", async () => {
  const app = Fastify();
  app.addHook("onRequest", async request => { request.principal = owner; });
  registerOwnSessionRoutes(app, service);
  const base = `/api/projects/${projectId}/own-sessions`;
  const call = async <T>(method: "GET" | "POST", path: string, payload?: Record<string, unknown>): Promise<T> => {
    const answer = await app.inject({ method, url: `${base}${path}`, ...(payload ? { payload } : {}) });
    assert.equal(answer.statusCode, 200, `${method} ${path}: ${answer.body}`);
    return answer.json() as T;
  };
  const fields = (value: object, expected: object) => assert.deepEqual(Object.keys(value).sort(), Object.keys(expected).sort());
  const session = { projectId: 1, id: 1, seatId: 1, sessionId: 1, sessionKey: 1, title: 1, mode: 1, repository: 1, branch: 1, model: 1, state: 1,
    problem: 1, firstMessage: 1, activity: 1, waitingYou: 1, changes: 1, pullRequest: 1, createdAt: 1, lastAt: 1, version: 1 } satisfies Record<keyof OwnSession, 1>;

  const options = await call<OwnSessionOptions>("GET", "/options");
  fields(options, { allowed: 1, reason: 1, repositories: 1, models: 1, terminal: 1 } satisfies Record<keyof OwnSessionOptions, 1>);
  fields(options.repositories[0]!, { id: 1, name: 1, defaultBranch: 1 });
  fields(options.models[0]!, { model: 1, name: 1, runtime: 1, default: 1 });

  const branches = await call<OwnSessionBranch[]>("GET", "/branches?repository=app&q=");
  assert.ok(Array.isArray(branches) && branches.length > 0);
  fields(branches[0]!, { name: 1, lastAt: 1, checkedOutAt: 1 } satisfies Record<keyof OwnSessionBranch, 1>);

  const made = request("看外形");
  const created = await call<OwnSession>("POST", "", made);
  fields(created, session);
  await open(created);
  const all = await call<OwnSession[]>("GET", "");
  assert.ok(Array.isArray(all) && all.length > 1);
  assert.ok(Array.isArray(await call("GET", "?state=kept")));
  fields(all.find(value => value.id === made.id)!, session);
  const view = await call<OwnSession>("GET", `/${made.id}`);
  fields(view, session);
  fields(view.model, { model: 1, name: 1, runtime: 1 });
  fields(view.repository!, { id: 1, name: 1 });
  fields(view.changes!, { files: 1, added: 1, removed: 1 });

  const renamed = await call<OwnSession>("POST", `/${made.id}/rename`, { operationId: randomUUID(), expectedVersion: view.version, title: "新名字" });
  fields(renamed, session);
  const ending = await call<OwnSessionEnding>("GET", `/${made.id}/ending`);
  fields(ending, { changes: 1, unpushed: 1, checks: 1, services: 1, terminals: 1, tree: 1 } satisfies Record<keyof OwnSessionEnding, 1>);
  const kept = await call<OwnSession>("POST", `/${made.id}/end`,
    { operationId: randomUUID(), expectedVersion: renamed.version, expectedTree: ending.tree, how: "keep" });
  fields(kept, session);
  fields(await call<OwnSession>("POST", `/${made.id}/resume`, { operationId: randomUUID() }), session);
  fields(await call<OwnSession>("POST", `/${made.id}/pull-request`, { operationId: randomUUID() }), session);
  await pool.query("UPDATE own_session SET state='failed',pull_request_message_id=NULL,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, made.id]);
  fields(await call<OwnSession>("POST", `/${made.id}/retry`, { operationId: randomUUID() }), session);
  await app.close();
});
