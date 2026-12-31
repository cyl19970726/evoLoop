// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import pg from "pg";
import { runner } from "node-pg-migrate";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import { ownSessionMadeAgain, ownSessionUnsaved, type OwnSession, type OwnSessionBranch, type OwnSessionEnding, type OwnSessionOptions } from "@evoloop/contracts/own-sessions";
import { DomainError } from "@evoloop/contracts/ports";
import { WorkflowService } from "@evoloop/core";
import { applyOwnSessionRole } from "@evoloop/core/roles";
import { buildStaffingCheck } from "@evoloop/core/staffing";
import { PostgresUnitOfWork } from "../src/index.ts";
import { liveOwnSessions } from "../src/own-sessions.ts";
import { PgSeats } from "../src/seats.ts";
import { readWorkBoard } from "../src/work-board.ts";
import { unpushed, workingState } from "../../../apps/coordinator/src/own-sessions/git.ts";
import { ownSessionEntries } from "../../../apps/coordinator/src/own-sessions/composition.ts";
import { loadIntegrations } from "../../../apps/coordinator/src/configuration.ts";
import { OwnSessionService, type OwnSessionServiceDeps } from "../../../apps/coordinator/src/own-sessions/service.ts";
import { SceneService } from "../../../apps/coordinator/src/scene/service.ts";
import { OwnSessionSnapshot } from "../../../apps/coordinator/src/own-sessions/snapshot.ts";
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
  models: [{ model: "gpt-6-sol", name: "Sol", runtime: "codex" }], maxOpen: 50 }] });

const uow = new PostgresUnitOfWork(pool);
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
  communicationCheck: async () => {}, memberRegistered: async () => true, sessionLineBusinessActor: async () => "receiver" });
const run = (principal: Principal, command: unknown, guard?: Parameters<typeof workflow.execute>[4]) =>
  workflow.execute(principal, command as Parameters<typeof workflow.execute>[1], [], undefined, guard, true);
const seats = new SeatService({ uow, execute: run, authority: async () => null, revision: async () => "1", identities: async () => identities,
  grants: async () => ({ messagesEnabled: true, ownSessionsMaxOpen: 50, fromTeam: false, hubGrant: () => false }), posted: () => {}, canWrite: () => true, now,
  signer: async () => "receiver" } as unknown as SeatServiceDeps);
const deps: OwnSessionServiceDeps = { uow, canWrite: () => true, now, newId: randomUUID, nudge: () => {}, refresh: async () => {},
  configuration: async () => ({ ownSessions: config, ownSessionsError: null, projectOwners: [{ projectId, actorId: "owner" }], messages: true, inputs: true }),
  identities: async () => identities, execute: (principal, command) => workflow.execute(principal, command as Parameters<typeof workflow.execute>[1]),
  say: (principal, project, seatId, request) => seats.send(principal, project, seatId, request),
  unsay: (principal, project, seatId, messageId, request) => seats.cancel(principal, project, seatId, messageId, request),
  records: () => liveOwnSessions(pool), gitHubLogin: async () => null, providers: ["codex"], roots: null };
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
  // A database from before migration 209, with a team seat in it.
  const files = readdirSync(migrations).filter(name => /^\d{3}_.*\.mjs$/.test(name));
  await up(files.filter(name => Number(name.slice(0, 3)) < 209).length);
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
  const elsewhere = join(directory, "elsewhere-held");
  git(repository, "worktree", "add", "-b", "held-elsewhere", elsewhere, "main");
  await assert.rejects(service.create(owner, projectId, request("x", { mode: "branch_existing", branch: "held-elsewhere" })), code("BRANCH_CHECKED_OUT"));
  git(repository, "worktree", "remove", elsewhere); git(repository, "branch", "-D", "held-elsewhere");
});

test("the main line is not one to go on with, checked out elsewhere or not, and nothing is pushed there for a pull request", async () => {
  const names = async (q = "") => (await service.branches(owner, projectId, "app", q)).map(value => value.name);
  git(repository, "branch", "mainly", "main");
  assert.deepEqual(await names("main"), ["mainly"]);
  assert.equal((await names()).includes("main"), false);
  // The user's own copy stands on something else: the main line is held by nobody.
  git(repository, "checkout", "-q", "--detach");
  try {
    await assert.rejects(service.create(owner, projectId, request("x", { mode: "branch_existing", branch: "main" })), code("DEFAULT_BRANCH"));
    // One opened before this was refused.
    const { view } = await started("以前开在主线上的", { mode: "branch_existing", branch: "mainly" });
    await pool.query("UPDATE own_session SET branch='main',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, view.id]);
    await assert.rejects(service.pullRequest(owner, projectId, view.id, randomUUID()), code("INVALID_STATE"));
    await assert.rejects(finishWith(view.id, "pull_request"), code("INVALID_STATE"));
    const { pullRequestMessageId, state } = (await liveOwnSessions(pool)).find(value => value.id === view.id)!;
    assert.deepEqual({ pullRequestMessageId, state }, { pullRequestMessageId: null, state: "open" }, "nothing was said or begun");
    await finishWith(view.id, "plain"); await drive(view.id);
  } finally { git(repository, "checkout", "-q", "main"); git(repository, "branch", "-D", "mainly"); }
});

test("going on with a branch, its own changes are those since it left the main line, committed ones too", async () => {
  const first = join(directory, "elsewhere-own");
  git(repository, "worktree", "add", "-b", "going-on", first, "main");
  writeFileSync(join(first, "before.txt"), "以前提交的\n"); git(first, "add", "-A"); git(first, "commit", "-m", "before");
  git(repository, "worktree", "remove", first);
  const { view, tree } = await started("接着改", { mode: "branch_existing", branch: "going-on" });
  writeFileSync(join(tree, "now.txt"), "这次提交的\n"); git(tree, "add", "-A"); git(tree, "commit", "-m", "now");
  const snapshot = new OwnSessionSnapshot(pool);
  const scene = new SceneService({ root: join(directory, "copies-own"), session: async () => ({ cwd: tree }), own: (project, id) => snapshot.sceneOf(project, id),
    isOwner: async () => true, canWrite: () => true, lock: () => () => {}, busy: async () => null, others: async () => [], ownDirectories: () => [],
    turnDiff: async () => ({ reason: "" }), commands: async () => [], redact: text => text, now, note: () => {} });
  const changed = async () => { await snapshot.refresh(); const { files, unavailable } = await scene.changes(owner, projectId, view.sessionId, "branch"); return unavailable ?? files.map(file => file.path); };
  assert.deepEqual(await changed(), ["before.txt", "now.txt"]);
  // One from before was written down as starting from the branch itself.
  await pool.query("UPDATE own_session SET base_ref='refs/heads/going-on',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, view.id]);
  assert.equal(await changed(), "找不到这条分支是从哪里开始的", "said, and not taken for nothing changed");
  git(repository, "remote", "set-head", "origin", "main");
  try { assert.deepEqual(await changed(), ["before.txt", "now.txt"]); } finally { git(repository, "remote", "set-head", "origin", "--delete"); }
  await finishWith(view.id, "plain"); await drive(view.id);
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

  // Nothing here ever runs the first words, so ending takes them back, and says so first.
  const waiting = await service.ending(owner, projectId, view.id);
  assert.deepEqual(waiting.unsent.map(word => word.text), ["改一行"]);
  await assert.rejects(end("discard", waiting.tree), code("WORDS_UNSENT"));
  await service.end(owner, projectId, view.id, { operationId: randomUUID(), expectedVersion: (await service.get(owner, projectId, view.id)).version,
    expectedTree: waiting.tree, how: "discard", dropUnsent: waiting.unsent.map(word => word.messageId) });
  await service.kick(projectId, view.id);
  await nativeClosed(view.sessionId);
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
    problem: 1, firstMessage: 1, activity: 1, waitingYou: 1, changes: 1, pullRequest: 1, createdAt: 1, lastAt: 1, version: 1,
    effort: 1, next: 1, modelProblem: 1, modelRefused: 1, repliedAt: 1, firstWords: 1 } satisfies Record<keyof OwnSession, 1>;

  const options = await call<OwnSessionOptions>("GET", "/options");
  fields(options, { allowed: 1, reason: 1, repositories: 1, models: 1, terminal: 1, maxOpen: 1 } satisfies Record<keyof OwnSessionOptions, 1>);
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
  fields(ending, { changes: 1, unpushed: 1, unbranched: 1, unsent: 1, ignored: 1, checks: 1, services: 1, terminals: 1, unread: 1, repositories: 1, moreRepositories: 1, submoduleCommits: 1, tree: 1 } satisfies Record<keyof OwnSessionEnding, 1>);
  const kept = await call<OwnSession>("POST", `/${made.id}/end`,
    { operationId: randomUUID(), expectedVersion: renamed.version, expectedTree: ending.tree, how: "keep" });
  fields(kept, session);
  fields(await call<OwnSession>("POST", `/${made.id}/resume`, { operationId: randomUUID() }), session);
  fields(await call<OwnSession>("POST", `/${made.id}/pull-request`, { operationId: randomUUID() }), session);
  await pool.query("UPDATE own_session SET state='failed',pull_request_message_id=NULL,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, made.id]);
  fields(await call<OwnSession>("POST", `/${made.id}/retry`, { operationId: randomUUID() }), session);
  await app.close();
});

// ---- ending loses nothing and never gets stuck ----

/** A Turn under way in the Session: it is working. */
async function working(sessionId: string, begun = true) {
  const messageId = randomUUID();
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner','忙着','processing',1,now() - interval '1 minute',now())`, [projectId, messageId, randomUUID(), sessionId]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'receiver','running',$6,$7,1,now(),now())`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), begun ? `turn-${messageId}` : null, "a".repeat(64)]);
}
/** The runner stops the Turn that was asked to stop. */
async function turnsStop(sessionId: string) {
  await pool.query(`UPDATE session_message_processing SET state='failed',failure='stopped',version=version+1
    WHERE project_id=$1 AND session_id=$2 AND state='running' AND interrupt_operation_id IS NOT NULL`, [projectId, sessionId]);
  await pool.query(`UPDATE session_message m SET state='failed',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='processing'
    AND NOT EXISTS(SELECT 1 FROM session_message_processing p WHERE p.project_id=m.project_id AND p.message_id=m.message_id AND p.state='running')`,
    [projectId, sessionId]);
}
/** The runner's part while an ending waits for the Turn: it stops once asked to, after `first` has happened. */
async function stopping<T>(sessionId: string, action: () => Promise<T>, first?: () => void): Promise<T> {
  let over = false;
  const running = action().finally(() => { over = true; });
  running.catch(() => undefined);
  while (!over) {
    const asked = await pool.query(`SELECT 1 FROM session_message_processing WHERE project_id=$1 AND session_id=$2 AND state='running'
      AND interrupt_operation_id IS NOT NULL`, [projectId, sessionId]);
    if (asked.rowCount) { first?.(); first = undefined; await turnsStop(sessionId); }
    await new Promise(done => setTimeout(done, 50));
  }
  return running;
}
const sessionState = async (sessionId: string) => (await pool.query("SELECT state FROM runtime_session WHERE project_id=$1 AND session_id=$2", [projectId, sessionId])).rows[0]?.state as string | undefined;
const nativeClosed = (sessionId: string) => pool.query("UPDATE runtime_session SET state='closed',close_verified_at=now(),version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='closing'", [projectId, sessionId]);
/** The background work and the runner's part, until the ending is over one way or another. */
async function drive(id: string, hooks: { beforeStop?: () => void; beforeClosed?: () => void } = {}, rounds = 8) {
  for (let round = 0; round < rounds; round++) {
    await service.kick(projectId, id);
    const view = await service.get(owner, projectId, id);
    if (view.state !== "ending") return view;
    if (hooks.beforeStop) { hooks.beforeStop(); delete hooks.beforeStop; }
    await turnsStop(view.sessionId);
    if (await sessionState(view.sessionId) === "closing") {
      if (hooks.beforeClosed) { hooks.beforeClosed(); delete hooks.beforeClosed; }
      await nativeClosed(view.sessionId);
    }
  }
  return service.get(owner, projectId, id);
}
async function started(text: string, over: Record<string, unknown> = {}) {
  const made = await service.create(owner, projectId, request(text, over));
  const view = await open({ id: made.id, sessionId: made.sessionId });
  assert.equal(view.state, "open");
  // The first words are no longer waiting (nothing here answers them).
  await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, view.sessionId]);
  return { view, tree: join(directory, "trees", view.id) };
}

test("when it last replied is the end of its last Turn, and nothing once that one failed or was stopped; words no Turn began for change nothing", async () => {
  const { view } = await started("什么时候回完的"), shown = async () => (await service.list(owner, projectId)).find(value => value.id === view.id)!.repliedAt;
  /** The Turn under way is over. Something about the message may be written later, which is no reply. */
  const over = async (state: "completed" | "failed", at: string, category: string | null = null) => {
    await pool.query("UPDATE session_message_processing SET state=$3,failure=$4,failure_category=$6,version=version+1,updated_at=$5 WHERE project_id=$1 AND session_id=$2 AND state='running'", [projectId, view.sessionId, state, state === "failed" ? "x" : null, at, category]);
    await pool.query("UPDATE session_message SET state=$3,version=version+1,updated_at=clock_timestamp() WHERE project_id=$1 AND session_id=$2 AND state='processing'", [projectId, view.sessionId, state === "failed" ? "failed" : "completed_without_reply"]);
  };
  const at = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
  assert.equal(await shown(), null, "it has said nothing yet");
  await working(view.sessionId); assert.equal(await shown(), null, "it is at the first");
  const first = at(1); await over("completed", first); assert.equal(await shown(), first);
  assert.equal((await service.get(owner, projectId, view.id)).repliedAt, first, "the same one by one");
  await working(view.sessionId); assert.equal(await shown(), first, "while it works on the next that one stands");
  const second = at(2); await over("completed", second); assert.equal(await shown(), second);
  const opened = () => pool.query("UPDATE session_recovery_gate SET phase='open',cause_kind=NULL,cause_id=NULL,cause_state=NULL,version=version+1 WHERE session_id=$1", [view.sessionId]);
  for (const category of ["refused_at_start", "never_started"]) {
    await working(view.sessionId, category === "never_started"); await over("failed", at(3), category); assert.equal(await shown(), second, `${category}: no Turn began`); await opened();
  }
  await working(view.sessionId); await over("failed", at(4)); assert.equal(await shown(), null, "the last thing it did was not a reply"); await opened();
  await working(view.sessionId); const third = at(5); await over("completed", third); assert.equal(await shown(), third);
  await working(view.sessionId);
  await pool.query("UPDATE session_message_processing SET interrupt_operation_id=$3,interrupt_actor_id='owner',interrupt_reason='够了',interrupt_requested_at=now(),version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='running'", [projectId, view.sessionId, randomUUID()]);
  await over("failed", at(6)); assert.equal(await shown(), null, "it was stopped");
});

async function finishWith(id: string, how: "discard" | "plain" | "pull_request", extra: Record<string, unknown> = {}) {
  const [view, seen] = [await service.get(owner, projectId, id), await service.ending(owner, projectId, id)];
  return service.end(owner, projectId, id, { operationId: randomUUID(), expectedVersion: view.version, expectedTree: seen.tree, how, ...extra });
}
const refs = () => git(repository, "for-each-ref", "--format=%(refname)", "refs/evoloop");

test("1 words still waiting do not keep the Session from ending: the owner is told and chooses", async () => {
  const { view, tree } = await started("干活时再排一句");
  await working(view.sessionId);
  const second = randomUUID();
  await seats.send(owner, projectId, view.seatId, { operationId: randomUUID(), messageId: second, content: "排着的这句", whenBusy: "queue" });
  writeFileSync(join(tree, "README.md"), "改到一半\n");
  await stopping(view.sessionId, () => finishWith(view.id, "discard", { dropUnsent: [second] }));
  assert.equal((await drive(view.id)).state, "ended");
  assert.equal((await pool.query("SELECT state FROM session_message WHERE project_id=$1 AND message_id=$2", [projectId, second])).rows[0].state, "cancelled");
});

test("2 a removal cut off halfway does not write over what was saved", async () => {
  const { view, tree } = await started("删到一半");
  writeFileSync(join(tree, "README.md"), "要留底\n");
  // A git that is killed halfway through `worktree remove`, for as long as the flag is there.
  const bin = join(directory, "bin"), flag = join(directory, "cut"), real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "git"), `#!/bin/sh
case "$*" in *"worktree remove"*) if [ -f '${flag}' ]; then rm -f '${join(tree, "README.md")}'; exit 137; fi ;; esac
exec '${real}' "$@"
`, { mode: 0o755 });
  writeFileSync(flag, "");
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const saved = () => { try { return git(repository, "show", `refs/evoloop/discarded/${view.id}:README.md`); } catch { return "(not in what was saved)"; } };
  try {
    await finishWith(view.id, "discard");
    await drive(view.id);
    assert.equal(saved(), "要留底");
    await drive(view.id);
    assert.equal(saved(), "要留底", "what was saved was written over");
    rmSync(flag);
    assert.equal((await drive(view.id)).state, "ended");
  } finally { process.env.PATH = path; }
  assert.equal(existsSync(tree), false, "the half-removed directory is still there");
  assert.ok(!git(repository, "worktree", "list").includes(`/trees/${view.id} `), "the worktree is still registered");
  assert.equal(saved(), "要留底");
});

test("2b a Session whose working directory somebody removed can be ended; what only its git directory still holds is counted and kept", async () => {
  const library = join(directory, "lib2b");
  mkdirSync(library);
  git(library, "init", "-b", "main");
  writeFileSync(join(library, "lib.txt"), "原样\n");
  git(library, "add", "-A"); git(library, "commit", "-m", "lib");
  // The service's own record of the steps, which lives in the working directory's git, is asked what still runs.
  const at = new Map<string, string>();
  const scene = new SceneService({ root: join(directory, "copies-2b"), session: async (_p, id) => at.has(id) ? { cwd: at.get(id)! } : null,
    own: (_p, id) => at.has(id) ? { worktree: at.get(id)!, base: "main" } : null, isOwner: async () => true, canWrite: () => true, lock: () => () => {},
    busy: async () => null, others: async () => [], ownDirectories: () => [], turnDiff: async () => ({ reason: "" }), commands: async () => [],
    redact: text => text, now: () => new Date().toISOString(), note: () => {} });
  const before = service;
  service = new OwnSessionService({ ...deps, hooks: { leftRunning: (project, session) => scene.leftRunning(project, session) } });
  try {
    const branch = await started("目录被人删了");
    at.set(branch.view.sessionId, branch.tree);
    git(branch.tree, "commit", "--allow-empty", "-m", "没推");
    rmSync(branch.tree, { recursive: true, force: true });
    // What is not pushed is counted, but nobody can push it from there: that would never be found done.
    const { changes, unpushed } = await service.ending(owner, projectId, branch.view.id);
    assert.deepEqual({ changes, unpushed }, { changes: null, unpushed: 1 });
    await assert.rejects(finishWith(branch.view.id, "pull_request"), code("INVALID_STATE"));
    await assert.rejects(service.pullRequest(owner, projectId, branch.view.id, randomUUID()), code("INVALID_STATE"));
    assert.equal((await service.get(owner, projectId, branch.view.id)).state, "open");
    await finishWith(branch.view.id, "plain");
    assert.equal((await drive(branch.view.id)).state, "ended");
    assert.ok(git(repository, "branch", "--list", branch.view.branch!));

    const look = await started("只看，提交了，目录被人删了", { mode: "look" });
    at.set(look.view.sessionId, look.tree);
    writeFileSync(join(look.tree, "README.md"), "只有它指着\n");
    git(look.tree, "commit", "-am", "on no branch");
    const commit = git(look.tree, "rev-parse", "HEAD");
    git(look.tree, "-c", "protocol.file.allow=always", "submodule", "add", library, "sub2b");
    writeFileSync(join(look.tree, "sub2b", "lib.txt"), "子模块里没推\n");
    git(join(look.tree, "sub2b"), "commit", "-am", "only here");
    rmSync(look.tree, { recursive: true, force: true });
    const seen = await service.ending(owner, projectId, look.view.id);
    assert.deepEqual([seen.tree, seen.unpushed, seen.unbranched, seen.submoduleCommits], [null, 1, 1, ["sub2b"]]);
    await finishWith(look.view.id, "plain");
    assert.equal((await drive(look.view.id)).state, "ended");
    assert.equal(git(repository, "rev-parse", `refs/evoloop/commits/${look.view.id}-${commit.slice(0, 12)}`), commit);
    const back = join(directory, "back2b");
    git(library, "clone", "-q", library, back);
    git(back, "fetch", "-q", keptFile(look.view.id, "sub2b", "submodules")!, "+refs/*:refs/back/*");
    assert.match(git(back, "log", "--all", "--format=%s"), /^only here$/m);
    for (const { view } of [branch, look]) assert.ok(!git(repository, "worktree", "list").includes(`/trees/${view.id} `), "the worktree is still registered");
  } finally { service = before; scene.close(); }
});

test("2c a working directory that is only out of reach is not taken for one somebody removed", async () => {
  const trees = join(directory, "trees"), away = join(directory, "trees-away");
  const gone = () => renameSync(trees, away), back = () => renameSync(away, trees);
  const { view, tree } = await started("盘没挂上");
  writeFileSync(join(tree, "README.md"), "没提交\n");
  gone();
  try { await assert.rejects(finishWith(view.id, "plain"), (error: unknown) => code("INVALID_STATE")(error) && /工作目录现在读不到/.test((error as Error).message)); }
  finally { back(); }
  // It goes while the ending is under way: nothing is taken for ended, and it goes on when the directory is there again.
  await finishWith(view.id, "discard");
  const held = await drive(view.id, { beforeClosed: gone });
  try {
    assert.equal(held.state, "ending");
    assert.match(held.problem!, /工作目录现在读不到.*什么都没删，会再试/);
  } finally { back(); }
  assert.equal((await drive(view.id)).state, "ended");
  assert.equal(git(repository, "show", `refs/evoloop/discarded/${view.id}:README.md`), "没提交");

  // Between the look and the taking away, while what still runs is asked: neither taken for removed nor removed unsaved.
  const late = await started("查完才掉的"), usual = service, own = async () => (await liveOwnSessions(pool)).find(value => value.id === late.view.id)!;
  writeFileSync(join(late.tree, "README.md"), "没提交\n");
  await finishWith(late.view.id, "discard");
  // From when its Session is closed every round asks what still runs, reads, and takes away.
  await drive(late.view.id, { beforeClosed: () => {
    service = new OwnSessionService({ ...deps, hooks: { leftRunning: async () => { if (existsSync(trees)) gone(); return []; } } });
  } });
  try {
    assert.equal(existsSync(trees), false);
    const { state, removing, problem } = await own();
    assert.deepEqual({ state, removing }, { state: "ending", removing: false });
    assert.match(problem!, /什么都没删，会再试。要是外面那层文件夹被删了，把 .*trees 建回来就能结束。$/);
  } finally { service = usual; back(); }
  assert.equal((await drive(late.view.id)).state, "ended");
  assert.equal(git(repository, "show", `refs/evoloop/discarded/${late.view.id}:README.md`), "没提交");

  // Locked, and removed by somebody: it waits without writing itself down anew every round. Put back, it is looked at again.
  const locked = await started("锁住又被删了");
  git(repository, "worktree", "lock", locked.tree);
  renameSync(locked.tree, `${locked.tree}-aside`);
  await finishWith(locked.view.id, "plain");
  assert.match((await drive(locked.view.id)).problem!, /工作树没删掉.*locked/s);
  const { version } = await service.get(owner, projectId, locked.view.id);
  await service.kick(projectId, locked.view.id); await service.kick(projectId, locked.view.id);
  assert.equal((await service.get(owner, projectId, locked.view.id)).version, version);
  writeFileSync(join(`${locked.tree}-aside`, "README.md"), "没给人看过\n");
  renameSync(`${locked.tree}-aside`, locked.tree); git(repository, "worktree", "unlock", locked.tree);
  await service.kick(projectId, locked.view.id);
  assert.match((await service.get(owner, projectId, locked.view.id)).problem!, /又变了，什么都没删/);
  assert.ok(existsSync(join(locked.tree, "README.md")));

  // Shown as removed, then put back: what is in it was never shown. `end` begins a round by itself, and one that finds no directory closes the
  // Session. So it is put back inside that round, when what still runs is asked, just before the look; asked before the ending is written, not yet.
  const put = await started("删了又放回来"), aside = `${put.tree}-aside`;
  writeFileSync(join(put.tree, "README.md"), "没给人看过\n");
  renameSync(put.tree, aside);
  service = new OwnSessionService({ ...deps, hooks: { leftRunning: async () => {
    if (existsSync(aside) && (await usual.get(owner, projectId, put.view.id)).state === "ending") renameSync(aside, put.tree);
    return [];
  } } });
  try {
    await finishWith(put.view.id, "plain");
    await service.kick(projectId, put.view.id);
  } finally { service = usual; }
  const open = await service.get(owner, projectId, put.view.id);
  assert.equal(open.state, "open");
  assert.match(open.problem!, /又变了，什么都没删/);
  assert.ok(existsSync(put.tree));
});

test("3 what is written after the owner looked is not thrown away unsaid: before the Turn stops, and after the Session closed", async () => {
  const early = await started("停下前又写");
  await working(early.view.sessionId);
  await assert.rejects(stopping(early.view.sessionId, () => finishWith(early.view.id, "plain"),
    () => writeFileSync(join(early.tree, "late.txt"), "停下前写的\n")),
  (error: unknown) => code("CHANGES_MOVED")(error) && /停下前它又改了 1 个文件：late\.txt。它现在停了/.test((error as Error).message));
  let view = await service.get(owner, projectId, early.view.id);
  assert.equal(view.state, "open");
  assert.ok(existsSync(join(early.tree, "late.txt")));

  const late = await started("关了以后又写");
  await finishWith(late.view.id, "plain");
  view = await drive(late.view.id, { beforeClosed: () => writeFileSync(join(late.tree, "late.txt"), "关了以后写的\n") });
  // The Session had closed, so the worktree gets another one.
  await service.kick(projectId, late.view.id);
  view = await service.get(owner, projectId, late.view.id);
  await nativeReady(view.sessionId);
  await service.kick(projectId, late.view.id);
  view = await service.get(owner, projectId, late.view.id);
  assert.equal(view.state, "open");
  assert.match(view.problem!, /又变了/);
  assert.notEqual(view.sessionId, late.view.sessionId);
  assert.ok(existsSync(join(late.tree, "late.txt")));
});

test("4 commits on no branch are shown and kept under a ref", async () => {
  const { view, tree } = await started("只看但提交了", { mode: "look" });
  writeFileSync(join(tree, "README.md"), "看的时候改的\n");
  git(tree, "commit", "-am", "在游离检出里提交");
  const commit = git(tree, "rev-parse", "HEAD");
  const seen = await service.ending(owner, projectId, view.id);
  assert.equal(seen.changes!.files, 0);
  assert.equal(seen.unpushed, 1);
  await finishWith(view.id, "plain");
  assert.equal((await drive(view.id)).state, "ended");
  assert.ok(refs().split("\n").some(ref => git(repository, "rev-parse", ref) === commit), "no ref points at the commit");
});

for (const [doing, words] of [["rebase", "变基"], ["merge", "合并"]] as const)
  test(`4b changes a ${doing} put aside when it stopped at a conflict are counted with those commits, and kept`, async () => {
    const elsewhere = `elsewhere-4b-${doing}`;
    const { view, tree } = await started(`${words}撞了冲突`);
    writeFileSync(join(tree, "README.md"), "这条分支改的\n");
    writeFileSync(join(tree, "notes.txt"), "记着\n");
    git(tree, "add", "-A"); git(tree, "commit", "-m", "on the branch");
    git(tree, "checkout", "-q", "--detach", "origin/main");
    writeFileSync(join(tree, "README.md"), "别处改的\n");
    git(tree, "commit", "-am", "elsewhere"); git(tree, "branch", elsewhere); git(tree, "checkout", "-q", view.branch!);
    assert.equal((await service.ending(owner, projectId, view.id)).unbranched, 0);
    // Not committed when it begins; git gives it back only when it is over.
    writeFileSync(join(tree, "notes.txt"), "没提交，被收起来了\n");
    assert.throws(() => git(tree, doing, "--autostash", elsewhere));
    assert.equal(readFileSync(join(tree, "notes.txt"), "utf8").includes("没提交"), false);
    assert.equal((await service.ending(owner, projectId, view.id)).unbranched, 1);
    await finishWith(view.id, "discard");
    assert.equal((await drive(view.id)).state, "ended");
    const kept = refs().split("\n").filter(ref => ref.startsWith(`refs/evoloop/commits/${view.id}-`));
    assert.deepEqual(kept.map(ref => git(repository, "show", `${ref}:notes.txt`)), ["没提交，被收起来了"]);
    git(repository, "branch", "-D", elsewhere);
  });

test("4c a branch that was there before: commits on it that no remote branch has are not pushed", async () => {
  git(repository, "branch", "kept-local", "origin/main");
  const first = join(directory, "elsewhere-4c");
  git(repository, "worktree", "add", first, "kept-local");
  writeFileSync(join(first, "local.txt"), "没推过\n");
  git(first, "add", "-A"); git(first, "commit", "-m", "never pushed");
  git(repository, "worktree", "remove", first);
  const { view, tree } = await started("接着没推过的分支", { mode: "branch_existing", branch: "kept-local" });
  assert.equal((await service.ending(owner, projectId, view.id)).unpushed, 1);
  git(tree, "push", "origin", "kept-local");
  assert.equal((await service.ending(owner, projectId, view.id)).unpushed, 0);
  await finishWith(view.id, "plain");
  assert.equal((await drive(view.id)).state, "ended");
  // Pushed once, then merged as one commit and deleted there: what was on it cannot be told from what was not pushed, and is not said to be.
  git(repository, "branch", "gone-there", "kept-local");
  git(repository, "config", "branch.gone-there.remote", "origin"); git(repository, "config", "branch.gone-there.merge", "refs/heads/gone-there");
  git(repository, "push", "origin", ":kept-local");
  const again = join(directory, "again-4c"), tip = git(repository, "rev-parse", "gone-there");
  git(repository, "worktree", "add", again, "gone-there");
  assert.equal(await unpushed(again, "gone-there", tip, true), 0);
  git(again, "config", "branch.gone-there.merge", "refs/heads/main");
  assert.equal(await unpushed(again, "gone-there", tip, true), 1, "its counterpart is there: another branch");
  git(repository, "worktree", "remove", again);
  // Where git knows of no remote there is nothing they could be missing from: those since the start are counted, as of a new branch.
  const alone = join(directory, "alone-4c");
  mkdirSync(alone); git(alone, "init", "-b", "main");
  writeFileSync(join(alone, "a.txt"), "一\n"); git(alone, "add", "-A"); git(alone, "commit", "-m", "one");
  const start = git(alone, "rev-parse", "HEAD");
  writeFileSync(join(alone, "a.txt"), "二\n"); git(alone, "commit", "-am", "two");
  assert.equal(await unpushed(alone, "main", start, true), 1);
});

test("5 the repository's hooks do not run, and prepare sees none of the service's secrets", async () => {
  const hooked = join(directory, "hooked"), seenByPrepare = join(directory, "prepare.env");
  writeFileSync(join(repository, ".git", "hooks", "post-checkout"), `#!/bin/sh\nenv > '${hooked}'\n`, { mode: 0o755 });
  process.env.EVOLOOP_DATABASE_URL = "postgres://secret"; process.env.EVOLOOP_AUTH_FILE = "/secret"; process.env.GH_TOKEN = "secret-token";
  process.env.SOME_API_KEY = "secret-key";
  const project = config.projects[0]!, before = service;
  service = new OwnSessionService({ ...deps, configuration: async () => ({ ...await deps.configuration(), ownSessions: { projects: [{ ...project,
    repositories: [{ ...project.repositories[0]!, prepare: ["sh", "-c", `env > '${seenByPrepare}'`] }] }] } }) });
  try { await started("看看环境"); }
  finally {
    service = before;
    delete process.env.EVOLOOP_DATABASE_URL; delete process.env.EVOLOOP_AUTH_FILE; delete process.env.GH_TOKEN; delete process.env.SOME_API_KEY;
    rmSync(join(repository, ".git", "hooks", "post-checkout"));
  }
  // Names only: a failure must not print anybody's values.
  const names = readFileSync(seenByPrepare, "utf8").split("\n").flatMap(row => /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(row)?.[1] ?? []);
  assert.ok(names.includes("PATH"));
  assert.deepEqual(names.filter(name => /^EVOLOOP_|TOKEN|KEY|SECRET|PASSWORD/i.test(name)), []);
  assert.equal(existsSync(hooked), false, "a hook of the repository ran");
});

test("a close that is refused is asked again as a new operation, and says why meanwhile", async () => {
  const { view } = await started("关会话时正好又来一句");
  let slipped: string | undefined;
  const before = service;
  service = new OwnSessionService({ ...deps, execute: async (principal, command) => {
    if (command.type === "runtime.session.close" && !slipped) {
      // Words that reach the queue between taking the others back and closing: the close is refused.
      slipped = randomUUID();
      await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,
        created_at,updated_at) VALUES($1,$2,$3,'owned',$4,'owner','插进来的','queued',1,now(),now())`, [projectId, slipped, randomUUID(), view.sessionId]);
    }
    return deps.execute(principal, command);
  } });
  try {
    await finishWith(view.id, "plain");
    await service.kick(projectId, view.id);
    assert.match((await service.get(owner, projectId, view.id)).problem!, /会话还没关上/);
    assert.equal((await drive(view.id)).state, "ended");
  } finally { service = before; }
});

test("nothing more can be said into a Session that is ending or ended", async () => {
  const { view } = await started("结束中不能再说");
  await finishWith(view.id, "plain");
  const say = () => seats.send(owner, projectId, view.seatId, { operationId: randomUUID(), messageId: randomUUID(), content: "还有一句", whenBusy: "queue" });
  await assert.rejects(say(), code("INVALID_STATE"));
  assert.equal((await drive(view.id)).state, "ended");
  await assert.rejects(say(), code("INVALID_STATE"));
});

test("6 ignored files that appeared or changed since the worktree was made are named before it goes", async () => {
  writeFileSync(join(repository, ".git", "info", "exclude"), "*.env\n*.tsbuildinfo\nnode_modules/\n");
  const project = config.projects[0]!, before = service;
  service = new OwnSessionService({ ...deps, configuration: async () => ({ ...await deps.configuration(), ownSessions: { projects: [{ ...project,
    repositories: [{ ...project.repositories[0]!, prepare: ["sh", "-c", "echo a > made.env; echo b > kept.env"] }] }] } }) });
  try {
    const { view, tree } = await started("写了本地配置");
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored, { names: [], more: 0, partial: [] });
    writeFileSync(join(tree, "made.env"), "改过了\n");
    writeFileSync(join(tree, ".env"), "新的\n");
    mkdirSync(join(tree, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(tree, "node_modules", "pkg", "index.js"), "1\n");
    const seen = await service.ending(owner, projectId, view.id);
    assert.deepEqual(seen.ignored, { names: [".env", "made.env", "node_modules/"], more: 0, partial: [] });
    assert.equal(seen.changes!.files, 0);
    // What is built again never pushes out what is not; its order is none of the mark.
    for (let n = 0; n < 105; n++) writeFileSync(join(tree, `a${n}.tsbuildinfo`), "{}");
    const full = await service.ending(owner, projectId, view.id), { names, more } = full.ignored; assert.deepEqual([names.slice(0, 2), names.length, more], [[".env", "made.env"], 100, 8]); assert.ok(names.slice(2).every(ownSessionMadeAgain));
    assert.equal((await service.ending(owner, projectId, view.id)).tree, full.tree);
    await finishWith(view.id, "plain");
    assert.equal((await drive(view.id)).state, "ended");
  } finally { service = before; rmSync(join(repository, ".git", "info", "exclude")); }
});

test("6b ignored files in a new directory are named too, and the same ones after its other files are committed", async () => {
  await preparing("true", async () => {
    const { view, tree } = await started("新文件夹里的本地配置");
    mkdirSync(join(tree, "tool", "deep", "pkg"), { recursive: true });
    mkdirSync(join(tree, "tool", "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(tree, "tool", "local", "more"), { recursive: true });
    mkdirSync(join(tree, "only"));
    writeFileSync(join(tree, "tool", "run.js"), "1\n");
    writeFileSync(join(tree, "tool", ".env"), "手填的\n");
    writeFileSync(join(tree, "tool", "deep", "pkg", "a b.js"), "1\n");
    writeFileSync(join(tree, "tool", "deep", "pkg", "配置.env"), "手填的\n");
    writeFileSync(join(tree, "tool", "node_modules", "pkg", "index.js"), "1\n");
    writeFileSync(join(tree, "tool", "local", "more", "a.env"), "只有被忽略的\n");
    writeFileSync(join(tree, "only", "b.env"), "只有被忽略的\n");
    inner(tree, "tool/repo");
    inner(tree, "only/bare", false);
    mkdirSync(join(tree, "tool", "secrets"));
    const names = ["only/b.env", "tool/.env", "tool/deep/pkg/配置.env", "tool/local/", "tool/node_modules/"];
    const seen = await service.ending(owner, projectId, view.id);
    assert.deepEqual(seen.ignored, { names, more: 0, partial: [] });
    writeFileSync(join(tree, "tool", ".env"), "又改了\n");
    await assert.rejects(endWith(view.id, "discard", seen), code("CHANGES_MOVED"));
    git(tree, "add", "tool/run.js", "tool/deep/pkg");
    git(tree, "commit", "-m", "工具");
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored, { names, more: 0, partial: [] });
    await finishWith(view.id, "discard");
    assert.equal((await drive(view.id)).state, "ended");
  });
});

test("6c an empty ignored directory is nothing to lose, and what is left beside deleted files is named before their commit too", async () => {
  await preparing("mkdir -p src/secrets && echo 1 > src/a.js && mkdir pkg && echo 1 > pkg/index.js && git add src pkg && git -c user.name=t -c user.email=t@example.invalid commit -qm prepared", async () => {
    const { view, tree } = await started("空的被忽略文件夹");
    mkdirSync(join(tree, "src", "node_modules"));
    writeFileSync(join(tree, "src", "a.js"), "改过\n");
    writeFileSync(join(tree, "src", "b.js"), "新的\n");
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored, { names: [], more: 0, partial: [] });
    mkdirSync(join(tree, "pkg", "node_modules"));
    writeFileSync(join(tree, "pkg", "node_modules", "index.js"), "1\n");
    rmSync(join(tree, "pkg", "index.js"));
    const left = { names: ["pkg/"], more: 0, partial: [] };
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored, left);
    git(tree, "add", "--all");
    git(tree, "commit", "-m", "删了包");
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored, left);
    await finishWith(view.id, "discard");
    assert.equal((await drive(view.id)).state, "ended");
  });
});

test("6d a file nobody may read, left by prepare, does not keep the Session from being made", async () => {
  await preparing("echo a > made.env; echo b > locked.txt; chmod 000 locked.txt", async () => {
    const { view, tree } = await started("读不了的文件");
    chmodSync(join(tree, "locked.txt"), 0o600);
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored, { names: ["made.env"], more: 0, partial: [] });
    await finishWith(view.id, "discard");
    assert.equal((await drive(view.id)).state, "ended");
  });
});

/** A service whose repository prepares a worktree by `command`, with these names ignored, for one test. */
async function preparing(command: string, action: () => Promise<void>) {
  writeFileSync(join(repository, ".git", "info", "exclude"), "*.env\nnode_modules/\nsecrets/\n");
  const project = config.projects[0]!, before = service;
  service = new OwnSessionService({ ...deps, configuration: async () => ({ ...await deps.configuration(), ownSessions: { projects: [{ ...project,
    repositories: [{ ...project.repositories[0]!, prepare: ["sh", "-c", command] }] }] } }) });
  try { await action(); } finally { service = before; rmSync(join(repository, ".git", "info", "exclude")); }
}
const endWith = async (id: string, how: "plain" | "discard", seen: OwnSessionEnding) => service.end(owner, projectId, id, {
  operationId: randomUUID(), expectedVersion: (await service.get(owner, projectId, id)).version, expectedTree: seen.tree, how });

/** A repository of its own inside a worktree, with one file left uncommitted. */
function inner(tree: string, name: string, commit = true) {
  const at = join(tree, name);
  mkdirSync(at, { recursive: true });
  git(at, "init", "-b", "main");
  writeFileSync(join(at, "work.txt"), "只在里面\n");
  if (commit) { git(at, "add", "-A"); git(at, "commit", "-m", "inner"); }
  writeFileSync(join(at, "loose.txt"), "没提交\n");
  return at;
}
/** What was saved of a directory inside the worktree: the files have short names, listed beside them. */
function keptFile(id: string, name: string, list = "repositories") {
  const at = join(repository, ".git", "evoloop-discarded", id);
  if (!existsSync(join(at, `${list}.json`))) return null;
  const found = Object.entries(JSON.parse(readFileSync(join(at, `${list}.json`), "utf8")) as Record<string, string>).find(([, path]) => path === name);
  return found && existsSync(join(at, found[0])) ? join(at, found[0]) : null;
}
function unpack(id: string, name: string) {
  const to = mkdtempSync(join(directory, "unpack-"));
  execFileSync("tar", ["-xzf", keptFile(id, name)!, "-C", to]);
  return join(to, name);
}

test("11 a repository made inside the worktree is kept whole, and one with no commit yet does not stop the ending", async () => {
  for (const commit of [false, true]) {
    const { view, tree } = await started(`里面另建了仓库 ${commit}`);
    inner(tree, "tools/inner", commit);
    const seen = await service.ending(owner, projectId, view.id);
    assert.ok(seen.changes!.files >= 1);
    assert.deepEqual(seen.ignored.names, []);
    assert.deepEqual(seen.repositories, ["tools/inner"]);
    await finishWith(view.id, "discard");
    assert.equal((await drive(view.id)).state, "ended");
    const kept = unpack(view.id, "tools/inner");
    assert.equal(readFileSync(join(kept, "work.txt"), "utf8"), "只在里面\n");
    assert.equal(readFileSync(join(kept, "loose.txt"), "utf8"), "没提交\n");
    if (commit) assert.equal(git(kept, "log", "--format=%s"), "inner");
  }
});

test("11b a repository the branch only points at is kept too, beside a real submodule", async () => {
  const library = join(directory, "lib11");
  mkdirSync(library);
  git(library, "init", "-b", "main");
  writeFileSync(join(library, "lib.txt"), "原样\n");
  git(library, "add", "-A");
  git(library, "commit", "-m", "lib");
  const { view, tree } = await started("只提交了指针");
  git(tree, "-c", "protocol.file.allow=always", "submodule", "add", library, "sub");
  inner(tree, "inner");
  git(tree, "add", "inner");
  git(tree, "commit", "-am", "指针和子模块");
  const seen = await service.ending(owner, projectId, view.id);
  assert.equal(seen.changes!.files, 0);
  // Nothing to commit in the outer repository, and still named: what is not saved inside would be lost with the worktree.
  assert.deepEqual(seen.repositories, ["inner"]);
  await finishWith(view.id, "plain");
  assert.equal((await drive(view.id)).state, "ended");
  assert.equal(readFileSync(join(unpack(view.id, "inner"), "work.txt"), "utf8"), "只在里面\n");
});

test("11d repositories inside one of them go with it, and one that appears after the look refuses the ending", async () => {
  const { view, tree } = await started("一层套一层");
  inner(inner(tree, "outer"), "deeper", false);
  const seen = await service.ending(owner, projectId, view.id);
  assert.deepEqual(seen.repositories, ["outer"]);
  inner(tree, "later");
  await assert.rejects(endWith(view.id, "discard", seen), code("CHANGES_MOVED"));
  await finishWith(view.id, "discard");
  assert.equal((await drive(view.id)).state, "ended");
  assert.equal(readFileSync(join(unpack(view.id, "outer"), "deeper", "loose.txt"), "utf8"), "没提交\n");
  assert.ok(keptFile(view.id, "later"));
});

test("11c a repository too large to keep is named in the box as not saved", async () => {
  const { view, tree } = await started("里面的仓库太大");
  inner(tree, "huge");
  writeFileSync(join(tree, "huge", "data.bin"), "");
  truncateSync(join(tree, "huge", "data.bin"), 300 * 1024 * 1024);
  const seen = await service.ending(owner, projectId, view.id);
  assert.deepEqual(seen.ignored.names, [`huge/（${ownSessionUnsaved}）`]);
  assert.deepEqual(seen.repositories, []);
  await finishWith(view.id, "discard");
  assert.equal((await drive(view.id)).state, "ended");
  assert.equal(keptFile(view.id, "huge"), null);
});

test("8 an ignored file that appears after the owner looked refuses the ending, whenever it appears", async () => {
  await preparing("true", async () => {
    const early = await started("看完框又多了配置");
    const seen = await service.ending(owner, projectId, early.view.id);
    writeFileSync(join(early.tree, ".env"), "后来的\n");
    await assert.rejects(endWith(early.view.id, "plain", seen), code("CHANGES_MOVED"));
    const again = await service.ending(owner, projectId, early.view.id);
    assert.deepEqual(again.ignored.names, [".env"]);
    await endWith(early.view.id, "plain", again);
    assert.equal((await drive(early.view.id)).state, "ended");

    // Accepted, and the file appears while the Session is being stopped.
    const late = await started("结束中多了配置");
    await finishWith(late.view.id, "plain");
    const view = await drive(late.view.id, { beforeClosed: () => writeFileSync(join(late.tree, ".env"), "关了以后\n") });
    assert.notEqual(view.state, "ended");
    assert.equal(existsSync(join(late.tree, ".env")), true);
    assert.match(view.problem!, /什么都没删/);
  });
});

test("8b an ignored file made during the pull request Turn is not deleted unseen; the ones the owner saw do not stop it", async () => {
  const bin = join(directory, "gh-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '[{"number":7,"url":"https://example.invalid/pull/7","state":"OPEN"}]'\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    for (const madeInTurn of [false, true]) {
      await preparing("true", async () => {
        const { view, tree } = await started(`PR 那一轮里的忽略文件 ${madeInTurn}`);
        writeFileSync(join(tree, "seen.env"), "看框前就有\n");
        mkdirSync(join(tree, "tool"));
        writeFileSync(join(tree, "tool", "run.js"), "1\n");
        writeFileSync(join(tree, "tool", ".env"), "看框前就有\n");
        await finishWith(view.id, "pull_request");
        git(tree, "add", "tool/run.js");
        git(tree, "commit", "-m", "改好了");
        git(tree, "push", "origin", view.branch!);
        if (madeInTurn) writeFileSync(join(tree, ".env"), "这一轮里写的\n");
        const messageId = (await pool.query("SELECT message_id FROM session_message WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, view.sessionId])).rows[0].message_id;
        await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
          native_turn_id,read_only_policy_fingerprint,failure,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'receiver','failed',$6,$7,'done',1,now(),now())`,
          [projectId, randomUUID(), messageId, view.sessionId, randomUUID(), `turn-${messageId}`, "a".repeat(64)]);
        await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND message_id=$2", [projectId, messageId]);
        await service.kick(projectId, view.id);
        const after = await drive(view.id);
        assert.equal(after.state, madeInTurn ? "open" : "ended", after.problem ?? "");
        assert.equal(existsSync(join(tree, ".env")), madeInTurn);
      });
    }
  } finally { process.env.PATH = path; }
});

test("9 what changed inside an ignored directory that was already there is listed, or said to be there when it is too much", async () => {
  await preparing("mkdir -p node_modules/pkg node_modules/big secrets && echo 1 > node_modules/pkg/index.js && echo 1 > secrets/key", async () => {
    const { view, tree } = await started("改了忽略目录里面");
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored, { names: [], more: 0, partial: [] });
    const before = await service.ending(owner, projectId, view.id);
    writeFileSync(join(tree, "node_modules", "pkg", "index.js"), "改过\n");
    writeFileSync(join(tree, "secrets", "token"), "新加的\n");
    await assert.rejects(endWith(view.id, "plain", before), code("CHANGES_MOVED"));
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored,
      { names: ["secrets/token", "node_modules/pkg/index.js"], more: 0, partial: [] });
    for (let n = 0; n < 25; n++) writeFileSync(join(tree, "node_modules", "big", `${n}.js`), "x\n");
    const many = await service.ending(owner, projectId, view.id);
    assert.deepEqual(many.ignored, { names: ["secrets/token"], more: 0, partial: ["node_modules/"] });
    // One more file in a directory already said to hold more does not make the owner look again.
    writeFileSync(join(tree, "node_modules", "big", "one-more.js"), "x\n");
    await endWith(view.id, "plain", many);
    assert.equal((await drive(view.id)).state, "ended");

    const only = await started("只有列不全的目录");
    const clean = await service.ending(owner, projectId, only.view.id);
    for (let n = 0; n < 25; n++) writeFileSync(join(only.tree, "node_modules", "big", `${n}.js`), "x\n");
    await assert.rejects(endWith(only.view.id, "plain", clean), code("CHANGES_MOVED"));
  });
});

test("12 a listed ignored file that changes again after the owner looked refuses the ending", async () => {
  await preparing("", async () => {
    const { view, tree } = await started("看过之后内容又变了");
    writeFileSync(join(tree, "late.env"), "一\n");
    const seen = await service.ending(owner, projectId, view.id);
    assert.deepEqual(seen.ignored.names, ["late.env"]);
    writeFileSync(join(tree, "late.env"), "二二\n");
    await assert.rejects(endWith(view.id, "plain", seen), code("CHANGES_MOVED"));
    assert.notEqual((await service.ending(owner, projectId, view.id)).tree, seen.tree);
  });
});

test("13 with no projectOwners the entry's ownerActorId owns them, from opening to the end; it must be a person who may decide", async () => {
  const usual = service, entry = config.projects[0]!;
  const named = (ownerActorId: string | null, over: Partial<OwnSessionServiceDeps> = {}) => new OwnSessionService({ ...deps, ...over,
    configuration: async () => ({ ...await deps.configuration(), projectOwners: [],
      ownSessions: { projects: [{ ...entry, ...ownerActorId ? { ownerActorId } : {} }] } }) });
  try {
    assert.equal((await named(null).options(owner, projectId)).allowed, false);
    service = named("owner");
    const { view } = await started("只写了 ownerActorId");
    assert.deepEqual(await posted("只写了 ownerActorId"), [{ session_id: view.sessionId }]);
    await assert.rejects(service.get(other, projectId, view.id), code("NOT_FOUND"));
    // The rights of the Session itself come from the same owner.
    const granted = await ownSessionEntries({ config: { projects: [{ ...entry, ownerActorId: "owner" }] }, projectOwners: [],
      sessions: await liveOwnSessions(pool), roots: null });
    assert.ok(granted.messages.some(grant => grant.sessionId === view.sessionId && grant.senderActorId === "owner"));
    await finishWith(view.id, "plain");
    assert.equal((await drive(view.id)).state, "ended");
    // Named but not fit: an agent, or a person one of whose tokens may not decide.
    for (const change of [{ identityKind: "agent" }, { decisions: false, identityKind: "agent" }, { permissions: ["task", "document", "session"] }]) {
      const odd = named("owner", { identities: async () => identities.map(value => value.actorId === "owner" ? { ...value, ...change } as AuthConfig[number] : value) });
      const options = await odd.options(owner, projectId);
      assert.equal(options.allowed, false);
      assert.match(options.reason!, /ownerActorId/);
    }
  } finally { service = usual; }
});

test("13b projectOwners and ownerActorId naming two people turns only this feature off", async () => {
  const file = join(directory, "integrations.json"), entry = config.projects[0]!;
  const load = async (ownerActorId: string) => {
    writeFileSync(file, JSON.stringify({ projectOwners: [{ projectId, actorId: "owner" }], ownSessions: { projects: [{ ...entry, ownerActorId }] } }));
    return loadIntegrations(file, { allowedRoots: null });
  };
  const same = await load("owner");
  assert.equal(same.ownSessionsError, null);
  assert.equal(same.ownSessions!.projects[0]!.ownerActorId, "owner");
  const two = await load("other");
  assert.match(two.ownSessionsError!, /ownerActorId/);
  assert.equal(two.ownSessions, undefined);
  assert.deepEqual(two.projectOwners, [{ projectId, actorId: "owner" }]);
});

test("14 entries of .gitmodules with nothing behind them, and a pointer with no entry inside a submodule, stop nothing", async () => {
  const library = join(directory, "lib14");
  mkdirSync(library);
  git(library, "init", "-b", "main");
  writeFileSync(join(library, "lib.txt"), "原样\n");
  inner(library, "deep");
  git(library, "add", "lib.txt", "deep");
  git(library, "commit", "-m", "lib with a bare pointer");
  writeFileSync(join(repository, ".gitmodules"), '[submodule "gone"]\n\tpath = gone\n\turl = ../gone\n');
  git(repository, "add", ".gitmodules");
  git(repository, "commit", "-m", "an entry left behind");
  git(repository, "push", "origin", "main");
  try {
    const { view, tree } = await started("登记着但不在索引里");
    assert.equal((await service.ending(owner, projectId, view.id)).changes!.files, 0);
    git(tree, "-c", "protocol.file.allow=always", "submodule", "add", library, "sub14");
    git(tree, "commit", "-am", "子模块");
    writeFileSync(join(tree, "sub14", "lib.txt"), "改了\n");
    assert.equal((await service.ending(owner, projectId, view.id)).changes!.files, 1);
    await finishWith(view.id, "discard");
    assert.equal((await drive(view.id)).state, "ended");
  } finally {
    git(repository, "rm", "-q", ".gitmodules");
    git(repository, "commit", "-m", "drop it");
    git(repository, "push", "origin", "main");
  }
});

test("15 long names are kept under short ones; what cannot be saved is said, nothing is removed, and ending again saves it", async () => {
  const name = "很长的目录名".repeat(5);
  const { view, tree } = await started("名字很长的仓库");
  inner(tree, name);
  const place = join(repository, ".git", "evoloop-discarded"), aside = `${place}.aside`;
  mkdirSync(place, { recursive: true });
  renameSync(place, aside);
  writeFileSync(place, "在这里放个文件，什么都存不进去\n");
  try {
    await finishWith(view.id, "discard");
    const stuck = await drive(view.id, {}, 4);
    assert.equal(stuck.state, "ending");
    assert.match(stuck.problem!, /没存下来/);
    assert.equal(existsSync(join(tree, name, "loose.txt")), true);
  } finally { rmSync(place); renameSync(aside, place); }
  // Asked again by the owner: tried at once.
  await finishWith(view.id, "discard");
  const ended = await drive(view.id);
  assert.equal(ended.state, "ended");
  assert.equal(ended.problem, null);
  assert.equal(readFileSync(join(unpack(view.id, name), "loose.txt"), "utf8"), "没提交\n");
});

test("16 a repository made in a directory the outer one tracks is kept too", async () => {
  const { view, tree } = await started("在跟踪着的目录里 init");
  mkdirSync(join(tree, "docs", "deep"), { recursive: true });
  writeFileSync(join(tree, "docs", "deep", "page.md"), "外层跟踪的\n");
  git(tree, "add", "-A");
  git(tree, "commit", "-m", "docs");
  git(join(tree, "docs"), "init", "-b", "main");
  git(join(tree, "docs"), "add", "-A");
  git(join(tree, "docs"), "commit", "-m", "只在里面的历史");
  const seen = await service.ending(owner, projectId, view.id);
  assert.equal(seen.changes!.files, 0);
  assert.deepEqual(seen.repositories, ["docs"]);
  await finishWith(view.id, "plain");
  assert.equal((await drive(view.id)).state, "ended");
  assert.equal(git(unpack(view.id, "docs"), "log", "--format=%s"), "只在里面的历史");
});

test("17 repositories past those listed are counted, and saved like the rest", async () => {
  const { view, tree } = await started("里面的仓库很多");
  for (let n = 0; n < 101; n++) { mkdirSync(join(tree, "many", `r${n}`), { recursive: true }); git(join(tree, "many", `r${n}`), "init", "-q"); }
  const seen = await service.ending(owner, projectId, view.id);
  assert.equal(seen.repositories.length, 100);
  assert.equal(seen.moreRepositories, 1);
  await finishWith(view.id, "discard");
  assert.equal((await drive(view.id)).state, "ended");
  assert.ok(keptFile(view.id, "many/r99"));
});

test("18 commits only a submodule's git directory holds are listed and saved, however the submodule is left", async t => {
  const library = join(directory, "lib18");
  mkdirSync(library);
  git(library, "init", "-b", "main");
  writeFileSync(join(library, "lib.txt"), "原样\n");
  git(library, "add", "-A");
  git(library, "commit", "-m", "lib");
  const commit = (at: string, text: string) => {
    writeFileSync(join(at, "lib.txt"), `${text}\n`);
    git(at, "commit", "-am", text);
    return git(at, "rev-parse", "HEAD");
  };
  type Case = { name: string; listed?: boolean; how?: "plain" | "discard"; leave: (tree: string, at: string) => string[] };
  const cases: Case[] = [
    { name: "a branch of its own, the pointer committed", leave: (tree, at) => {
      git(at, "checkout", "-q", "-b", "local18");
      const made = commit(at, "分支上");
      git(tree, "commit", "-am", "pointer");
      return [made];
    } },
    { name: "rm --cached, the checkout stays", how: "discard", leave: (tree, at) => {
      const made = commit(at, "摘出索引");
      git(tree, "rm", "--cached", "-q", "sub18");
      return [made];
    } },
    { name: "the .gitmodules entry removed", how: "discard", leave: (tree, at) => {
      const made = commit(at, "摘出登记");
      git(tree, "config", "-f", ".gitmodules", "--remove-section", "submodule.sub18");
      return [made];
    } },
    { name: "deinit, the checkout gone", leave: (tree, at) => {
      const made = commit(at, "收起检出");
      git(tree, "commit", "-am", "pointer");
      git(tree, "submodule", "deinit", "-f", "sub18");
      return [made];
    } },
    { name: "two stashes", leave: (_, at) => ["一", "二"].map(text => {
      writeFileSync(join(at, "lib.txt"), `${text}\n`);
      git(at, "stash");
      return git(at, "rev-parse", "stash@{0}");
    }) },
    // Left behind by moving away: nothing is shown for it, and it is saved all the same.
    { name: "only the reflog holds it", listed: false, leave: (_, at) => {
      git(at, "checkout", "-q", "--detach");
      const made = commit(at, "走开了");
      git(at, "checkout", "-q", "--detach", "origin/main");
      return [made];
    } },
    { name: "nothing of its own", listed: false, leave: () => [] },
  ];
  for (const one of cases) await t.test(one.name, async () => {
    const { view, tree } = await started(`子模块：${one.name}`);
    git(tree, "-c", "protocol.file.allow=always", "submodule", "add", library, "sub18");
    git(tree, "commit", "-am", "带子模块");
    const made = one.leave(tree, join(tree, "sub18"));
    const seen = await service.ending(owner, projectId, view.id);
    assert.deepEqual(seen.submoduleCommits, one.listed === false ? [] : ["sub18"]);
    await finishWith(view.id, one.how ?? "plain", { dropUnsent: [] });
    assert.equal((await drive(view.id)).state, "ended");
    const bundle = keptFile(view.id, "sub18", "submodules");
    if (!made.length) return assert.equal(bundle, null);
    const back = mkdtempSync(join(directory, "back18-"));
    git(back, "init", "-q");
    git(back, "fetch", "-q", bundle!, "+refs/*:refs/back/*");
    for (const sha of made) assert.equal(git(back, "cat-file", "-t", sha), "commit");
  });
});

test("18b what a rebase inside a submodule put aside is listed and saved with it", async () => {
  const library = join(directory, "lib18b");
  mkdirSync(library);
  git(library, "init", "-b", "main");
  writeFileSync(join(library, "lib.txt"), "原样\n"); writeFileSync(join(library, "notes.txt"), "记着\n");
  git(library, "add", "-A"); git(library, "commit", "-m", "lib");
  git(library, "checkout", "-q", "-b", "other"); writeFileSync(join(library, "lib.txt"), "别处\n"); git(library, "commit", "-am", "other");
  git(library, "checkout", "-q", "main"); writeFileSync(join(library, "lib.txt"), "这边\n"); git(library, "commit", "-am", "main");
  const { view, tree } = await started("子模块里变基停住");
  git(tree, "-c", "protocol.file.allow=always", "submodule", "add", library, "sub18b"); git(tree, "commit", "-am", "子模块");
  const sub = join(tree, "sub18b");
  assert.deepEqual((await service.ending(owner, projectId, view.id)).submoduleCommits, []);
  writeFileSync(join(sub, "notes.txt"), "没提交，被收起来了\n");
  assert.throws(() => git(sub, "rebase", "--autostash", "origin/other"));
  // Nothing else in it is only here.
  git(sub, "checkout", "-q", "-f", "origin/main");
  assert.deepEqual((await service.ending(owner, projectId, view.id)).submoduleCommits, ["sub18b"]);
  await finishWith(view.id, "discard");
  assert.equal((await drive(view.id)).state, "ended");
  const back = join(directory, "back18b");
  git(library, "clone", "-q", library, back);
  git(back, "fetch", "-q", keptFile(view.id, "sub18b", "submodules")!, "+refs/*:refs/back/*");
  const aside = git(back, "for-each-ref", "--format=%(refname)", "refs/back/evoloop/aside");
  assert.equal(git(back, "show", `${aside}:notes.txt`), "没提交，被收起来了");
});

test("19 a submodule inside a submodule, under a name with a slash, after both checkouts are gone", async () => {
  const make = (name: string) => {
    const at = join(directory, name);
    mkdirSync(at);
    git(at, "init", "-b", "main");
    writeFileSync(join(at, "lib.txt"), `${name}\n`);
    git(at, "add", "-A");
    git(at, "commit", "-m", name);
    return at;
  };
  const deep = make("deep19"), outer = make("lib19");
  git(outer, "-c", "protocol.file.allow=always", "submodule", "add", deep, "deep");
  git(outer, "commit", "-am", "deep");
  const { view, tree } = await started("套着的子模块");
  git(tree, "-c", "protocol.file.allow=always", "submodule", "add", outer, "libs/a");
  git(tree, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive");
  git(tree, "commit", "-am", "两层");
  const at = join(tree, "libs", "a", "deep");
  git(at, "checkout", "-q", "-b", "local19");
  writeFileSync(join(at, "lib.txt"), "只在最里面\n");
  git(at, "commit", "-am", "只在最里面");
  const made = git(at, "rev-parse", "HEAD");
  git(tree, "submodule", "deinit", "-f", "libs/a");
  const seen = await service.ending(owner, projectId, view.id);
  assert.deepEqual(seen.submoduleCommits, ["libs/a/deep"]);
  await finishWith(view.id, "plain");
  assert.equal((await drive(view.id)).state, "ended");
  const back = mkdtempSync(join(directory, "back19-"));
  git(back, "init", "-q");
  git(back, "fetch", "-q", keptFile(view.id, "libs/a/deep", "submodules")!, "+refs/*:refs/back/*");
  assert.equal(git(back, "cat-file", "-t", made), "commit");
});

test("10 what was not read is said to be not read, and never looks like nothing", async () => {
  const { view } = await started("三项没接上");
  assert.deepEqual((await service.ending(owner, projectId, view.id)).unread, ["checks", "services", "terminals"]);
  const before = service;
  service = new OwnSessionService({ ...deps, hooks: { latestCheck: async () => null, services: async () => { throw new Error("no"); },
    openTerminals: async () => [] } });
  try { assert.deepEqual((await service.ending(owner, projectId, view.id)).unread, ["services"]); }
  finally { service = before; }
});

test("14b files where a submodule was not checked out are named before they go, and a submodule may have a space in its name", async () => {
  const library = join(directory, "lib14b");
  mkdirSync(library);
  git(library, "init", "-b", "main");
  writeFileSync(join(library, "lib.txt"), "原样\n"); writeFileSync(join(library, ".gitignore"), "*.key\n");
  git(library, "add", "-A"); git(library, "commit", "-m", "lib");
  git(library, "update-index", "--add", "--cacheinfo", `160000,${git(library, "rev-parse", "HEAD")},deep`); git(library, "commit", "-m", "a pointer");
  git(repository, "-c", "protocol.file.allow=always", "submodule", "add", library, "mods/with space");
  git(repository, "-c", "protocol.file.allow=always", "submodule", "add", library, "mods/plain");
  git(repository, "commit", "-am", "two submodules"); git(repository, "push", "origin", "main");
  try {
    const { view, tree } = await started("子模块没检出");
    // Not checked out, each is an empty directory: nothing to lose, nor in a directory of nothing but directories.
    mkdirSync(join(tree, "mods/plain/empty/deeper"), { recursive: true });
    assert.deepEqual((await service.ending(owner, projectId, view.id)).ignored, { names: [], more: 0, partial: [] });
    writeFileSync(join(tree, "mods/plain/empty/draft.txt"), "写错了地方\n");
    git(tree, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "mods/with space");
    writeFileSync(join(tree, "mods/with space/my.key"), "被忽略的\n");
    writeFileSync(join(tree, "mods/with space/deep/draft.txt"), "写错了地方\n");
    writeFileSync(join(tree, "mods/with space/lib.txt"), "改了\n");
    const seen = await service.ending(owner, projectId, view.id);
    assert.deepEqual(seen.ignored.names, ["mods/plain/", "mods/with space/deep/", "mods/with space/my.key"]);
    assert.equal(seen.changes!.files, 1);
    assert.deepEqual(seen.repositories, []);
    await finishWith(view.id, "discard");
    assert.equal((await drive(view.id)).state, "ended");
    assert.ok(keptFile(view.id, "mods/with space", "submodules"));
    // A link in its place goes as an ordinary change, and what it leads to stays.
    const link = await started("子模块换成链接");
    rmSync(join(link.tree, "mods/plain"), { recursive: true });
    const outside = join(directory, "outside14b");
    mkdirSync(outside); writeFileSync(join(outside, "theirs.txt"), "别人的\n");
    symlinkSync(outside, join(link.tree, "mods/plain"));
    assert.deepEqual((await service.ending(owner, projectId, link.view.id)).ignored.names, []);
    await finishWith(link.view.id, "discard");
    assert.equal((await drive(link.view.id)).state, "ended");
    assert.ok(existsSync(join(outside, "theirs.txt")));
    // Nor is anything written there when it is a repository of its own.
    const another = await started("子模块换成链接，指着别的仓库");
    rmSync(join(another.tree, "mods/plain"), { recursive: true }); symlinkSync(library, join(another.tree, "mods/plain"));
    writeFileSync(join(library, "lib.txt"), "别人没提交的\n");
    const refs = git(library, "for-each-ref"), look = await service.ending(owner, projectId, another.view.id);
    assert.deepEqual([look.repositories, look.submoduleCommits, look.ignored.names], [[], [], []]);
    await finishWith(another.view.id, "discard");
    assert.equal((await drive(another.view.id)).state, "ended");
    assert.equal(git(library, "for-each-ref"), refs);
    assert.equal(readFileSync(join(library, "lib.txt"), "utf8"), "别人没提交的\n");
  } finally {
    git(repository, "rm", "-q", "-f", ".gitmodules", "mods/with space", "mods/plain");
    git(repository, "commit", "-m", "drop them"); git(repository, "push", "origin", "main");
  }
});

test("7 edits inside a submodule are seen and saved, and a worktree with one can be removed", async () => {
  const library = join(directory, "library");
  mkdirSync(library);
  git(library, "init", "-b", "main");
  writeFileSync(join(library, "lib.txt"), "原样\n");
  writeFileSync(join(library, ".gitignore"), "*.env\n");
  git(library, "add", "-A");
  git(library, "commit", "-m", "lib");
  const withSubmodule = async (text: string) => {
    const made = await started(text);
    git(made.tree, "-c", "protocol.file.allow=always", "submodule", "add", library, "sub");
    git(made.tree, "commit", "-am", "带子模块");
    return made;
  };

  const clean = await withSubmodule("子模块没改");
  writeFileSync(join(clean.tree, "sub", ".env"), "子模块里的本地配置\n");
  assert.deepEqual((await service.ending(owner, projectId, clean.view.id)).ignored.names, ["sub/.env"]);
  await finishWith(clean.view.id, "plain");
  assert.equal((await drive(clean.view.id)).state, "ended");
  assert.equal(existsSync(clean.tree), false);

  const { view, tree } = await withSubmodule("改子模块里面");
  writeFileSync(join(tree, "sub", "lib.txt"), "第一版\n");
  const seen = await service.ending(owner, projectId, view.id);
  assert.equal(seen.changes!.files, 1);
  writeFileSync(join(tree, "sub", "lib.txt"), "第二版\n");
  const end = (how: "plain" | "discard", expectedTree: string | null) => service.get(owner, projectId, view.id)
    .then(now => service.end(owner, projectId, view.id, { operationId: randomUUID(), expectedVersion: now.version, expectedTree, how,
      dropUnsent: [] }));
  await assert.rejects(end("discard", seen.tree), code("CHANGES_MOVED"));
  const again = await service.ending(owner, projectId, view.id);
  await assert.rejects(end("plain", again.tree), code("UNCOMMITTED_CHANGES"));
  await end("discard", again.tree);
  assert.equal((await drive(view.id)).state, "ended");
  assert.equal(existsSync(tree), false);
  const bundle = keptFile(view.id, "sub", "submodules")!, back = join(directory, "back");
  git(directory, "clone", library, "back");
  git(back, "fetch", bundle, "refs/evoloop/discarded");
  assert.equal(git(back, "show", "FETCH_HEAD:lib.txt"), "第二版");
});

test("8 a worktree of the user's that was moved away stays registered", async () => {
  const theirs = join(directory, "users-tree");
  git(repository, "worktree", "add", "-b", "users/kept", theirs, "main");
  renameSync(theirs, `${theirs}-moved`);
  const { view } = await started("不清别人的登记");
  await finishWith(view.id, "plain");
  assert.equal((await drive(view.id)).state, "ended");
  assert.ok(git(repository, "worktree", "list", "--porcelain").includes(`worktree ${theirs}\n`));
});

test("9 stopping the service ends what prepare started", async () => {
  const project = config.projects[0]!, pidFile = join(directory, "child.pid");
  const slow = new OwnSessionService({ ...deps, configuration: async () => ({ ...await deps.configuration(), ownSessions: { projects: [{ ...project,
    repositories: [{ ...project.repositories[0]!, prepare: ["sh", "-c", `sleep 60 & echo $! > '${pidFile}'; wait`] }] }] } }) });
  const made = await slow.create(owner, projectId, request("准备命令又开了子进程"));
  void slow.kick(projectId, made.id);
  for (let n = 0; n < 100 && !(existsSync(pidFile) && readFileSync(pidFile, "utf8").trim()); n++) await new Promise(resolve => setTimeout(resolve, 100));
  const child = Number(readFileSync(pidFile, "utf8"));
  await slow.stop();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.throws(() => process.kill(child, 0), "the child of prepare is still running");
});

test("3b what is written after the pull request was found stops the ending too", async () => {
  const { view, tree } = await started("建完 PR 又写");
  const bin = join(directory, "gh-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '[{"number":7,"url":"https://example.invalid/pull/7","state":"OPEN"}]'\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    await finishWith(view.id, "pull_request");
    // The round `end` began is over: it may have read already that the Turn is not, and a later `kick` would only join it.
    await service.kick(projectId, view.id);
    // The agent's part: commit, push, and the Turn that was asked for is over.
    git(tree, "commit", "--allow-empty", "-m", "改好了");
    git(tree, "push", "origin", view.branch!);
    const messageId = (await pool.query("SELECT message_id FROM session_message WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, view.sessionId])).rows[0].message_id;
    await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
      native_turn_id,read_only_policy_fingerprint,failure,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'receiver','failed',$6,$7,'done',1,now(),now())`,
      [projectId, randomUUID(), messageId, view.sessionId, randomUUID(), `turn-${messageId}`, "a".repeat(64)]);
    await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND message_id=$2", [projectId, messageId]);
    await service.kick(projectId, view.id);
    assert.equal((await service.get(owner, projectId, view.id)).pullRequest?.number, 7);
    writeFileSync(join(tree, "after.txt"), "PR 建完又写的\n");
    const after = await drive(view.id);
    assert.equal(after.state, "open");
    assert.match(after.problem!, /又变了/);
    assert.ok(existsSync(join(tree, "after.txt")));
  } finally { process.env.PATH = path; }
});

/** What the message pump leaves on a queued message when the native conversation is gone. */
const unreadable = (sessionId: string) => pool.query(`UPDATE session_message SET blocked_reason='Owned native Thread could not be read',version=version+1
  WHERE project_id=$1 AND session_id=$2 AND state='queued'`, [projectId, sessionId]);

test("a Session that never had a Turn and cannot be read is replaced, and the words go to the new one once", async () => {
  const made = await service.create(owner, projectId, request("第一句还没开轮就重启"));
  const view = await open({ id: made.id, sessionId: made.sessionId });
  await unreadable(view.sessionId);
  await service.kick(projectId, view.id);
  let now = await service.get(owner, projectId, view.id);
  assert.notEqual(now.sessionId, view.sessionId);
  now = await open({ id: now.id, sessionId: now.sessionId });
  assert.equal(now.state, "open");
  assert.equal(now.problem, null);
  const waiting = async (sessionId: string) => (await pool.query("SELECT content FROM session_message WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, sessionId])).rows;
  assert.deepEqual((await waiting(view.sessionId)).length, 0, "the old Session still has the words");
  assert.deepEqual((await waiting(now.sessionId)).map(row => row.content), ["第一句还没开轮就重启"]);
});

test("a Session that had a Turn and cannot be read says so instead of being replaced", async () => {
  const { view } = await started("开过轮以后读不到");
  await working(view.sessionId);
  await turnsStop(view.sessionId);
  await pool.query("UPDATE session_message_processing SET state='failed',failure='done',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='running'", [projectId, view.sessionId]);
  await pool.query("UPDATE session_message SET state='failed',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='processing'", [projectId, view.sessionId]);
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,
    created_at,updated_at) VALUES($1,$2,$3,'owned',$4,'owner','接着说','queued',1,now(),now())`, [projectId, randomUUID(), randomUUID(), view.sessionId]);
  assert.equal((await unreadable(view.sessionId)).rowCount, 1);
  await service.kick(projectId, view.id);
  const now = await service.get(owner, projectId, view.id);
  assert.equal(now.sessionId, view.sessionId);
  assert.equal(now.state, "open");
  assert.match(now.problem!, /读不到/);
});

test("a Turn begins and ends in a Session while what it has is read for another one: refused, half of it may be missing; asked for again it is made", async () => {
  const { view, tree } = await started("边读边跑"); writeFileSync(join(tree, "README.md"), "没提交\n");
  let meanwhile: (() => Promise<void>) | null = async () => {
    await working(view.sessionId);
    await pool.query("UPDATE session_message_processing SET state='failed',failure='done',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='running'", [projectId, view.sessionId]);
    await pool.query("UPDATE session_message SET state='failed',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='processing'", [projectId, view.sessionId]);
  };
  const before = service, transaction: typeof uow.transaction = async (project, action) => { const first = meanwhile; meanwhile = null; await first?.(); return uow.transaction(project, action); };
  service = new OwnSessionService({ ...deps, uow: { read: uow.read.bind(uow), transaction } });
  try {
    const asked = request("接着做", { continues: view.id }), carried = () => refs().split("\n").filter(ref => ref.startsWith("refs/evoloop/carried/"));
    await assert.rejects(service.create(owner, projectId, asked), code("OWN_SESSION_CONTINUED_BUSY")); assert.deepEqual(carried(), []);
    const made = await service.create(owner, projectId, asked); assert.equal(made.id, asked.id); assert.equal((await open(made)).state, "open");
    assert.equal(readFileSync(join(directory, "trees", made.id, "README.md"), "utf8"), "没提交\n"); assert.deepEqual(carried(), []);
    // The number is taken, on another day too: what is kept for the one that has it is not written over.
    await assert.rejects(service.create(owner, projectId, { ...request("又一个", { continues: view.id }), id: asked.id }), (error: unknown) => error instanceof DomainError && ["ALREADY_EXISTS", "BRANCH_TAKEN"].includes(error.code));
  } finally { await service.stop(); service = before; }
});

test("stopped as it was told to, a command of that Turn writes on: refused until none is left", async () => {
  const { view } = await started("停了还在写"), before = service; let there: "gone" | "cannot be told" = "cannot be told", looks = 0;
  const looking = () => new OwnSessionService({ ...deps, hooks: { leftRunning: async () => { looks += 1; if (there === "gone") return []; throw new Error("cannot be told"); } } });
  await working(view.sessionId); service = looking();
  try {
    const asked = request("接着做", { continues: view.id }), busy = (words: RegExp) => (error: unknown) => code("OWN_SESSION_CONTINUED_BUSY")(error) && words.test((error as Error).message);
    await assert.rejects(service.create(owner, projectId, asked), busy(/正跑着一轮/)); assert.equal(looks, 0);
    await pool.query("UPDATE session_message_processing SET interrupt_operation_id=$3,interrupt_actor_id='owner',interrupt_reason='停下',interrupt_requested_at=now(),version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='running'", [projectId, view.sessionId, randomUUID()]); await turnsStop(view.sessionId);
    await assert.rejects(service.create(owner, projectId, asked), busy(/上一轮的活还没停干净/)); assert.ok(looks > 1); assert.equal(refs().includes("refs/evoloop/carried/"), false);
    // Looked at for the first time, as when the page had it kept: it waits for the answer, and nobody has to press twice.
    await service.stop(); service = looking(); there = "gone"; assert.equal((await service.create(owner, projectId, asked)).id, asked.id);
  } finally { await service.stop(); service = before; }
});

test("what did not come along is said also after another problem took its place: not made at first, or replaced before its first Turn", async () => {
  const { view, tree } = await started("里面有个仓库"); git(tree, "init", "-q", "里面的"); writeFileSync(join(tree, "里面的/f"), "1");
  const made = await service.create(owner, projectId, request("接着做", { continues: view.id })), now = () => service.get(owner, projectId, made.id); await service.kick(projectId, made.id);
  assert.equal((await pool.query("UPDATE runtime_session SET state='unknown',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='reserved'", [projectId, made.sessionId])).rowCount, 1);
  await service.kick(projectId, made.id); assert.match((await now()).problem!, /^会话没建起来/); await service.retry(owner, projectId, made.id, randomUUID());
  let opened = await open({ id: made.id, sessionId: (await now()).sessionId }); assert.equal(opened.state, "open"); assert.match(opened.problem!, /^没带过来：里面的。/);
  await unreadable(opened.sessionId); await service.kick(projectId, made.id); const replaced = await now(); assert.notEqual(replaced.sessionId, opened.sessionId);
  opened = await open({ id: made.id, sessionId: replaced.sessionId }); assert.equal(opened.state, "open"); assert.match(opened.problem!, /^没带过来：里面的。/);
});
