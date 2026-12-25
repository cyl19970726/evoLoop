// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// After a pull request is merged or closed, the own Session says so (docs/architecture/own-sessions.md §7). The pull requests
// live in the desktop stand's stand-in for `gh` (apps/desktop/scripts/stand/gh.mjs); "merged" is what `stand.ts pr <dir> merged <n>` does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { runner } from "node-pg-migrate";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import type { OwnSessionPullRequest } from "@evoloop/contracts/own-sessions";
import { WorkflowService } from "@evoloop/core";
import { PostgresUnitOfWork } from "../src/index.ts";
import { liveOwnSessions } from "../src/own-sessions.ts";
import { OwnSessionService, type OwnSessionServiceDeps } from "../../../apps/coordinator/src/own-sessions/service.ts";
import { pullRequestState } from "../../../apps/coordinator/src/own-sessions/git.ts";
import { ownSessionsConfigurationSchema } from "../../../apps/coordinator/src/own-sessions/config.ts";
import { SeatService, type SeatServiceDeps } from "../../../apps/coordinator/src/seats/service.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Own Session tests require a dedicated evoloop_*_test database");
const schema = `el_ownpr_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));

const projectId = randomUUID();
const permissions = ["task", "document", "session", "management"] as const;
const owner: Principal = { actorId: "owner", projectIds: [projectId], permissions: [...permissions], identityKind: "human",
  decisions: [{ projectId, permissions: [...permissions] }] } as unknown as Principal;
const identities = ["owner", "receiver"].map(actorId => ({ token: actorId.padEnd(40, "x"), actorId, projectIds: [projectId],
  permissions: [...permissions], identityKind: actorId === "receiver" ? "agent" : "human", ...(actorId === "receiver" ? {} : { decisions: true }) })) as unknown as AuthConfig;
const now = () => new Date().toISOString();

const directory = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-own-pr-")));
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: gitEnv }).trim();
const repository = join(directory, "repo");
const config = ownSessionsConfigurationSchema.parse({ projects: [{ projectId, actorId: "receiver", root: join(directory, "trees"),
  repositories: [{ id: "app", name: "示例", path: repository, defaultBranch: "main" }],
  models: [{ model: "gpt-6-sol", name: "Sol", runtime: "codex" }], maxOpen: 50 }] });

// The stand's `gh`, as `stand.ts up --own` puts it first on the PATH.
const stand = join(directory, "stand"), gh = join(stand, "bin", "gh");
const standGh = fileURLToPath(new URL("../../../apps/desktop/scripts/stand/gh.mjs", import.meta.url));
const ghSays = (cwd: string, ...args: string[]) => execFileSync(gh, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: gitEnv }).trim();
/** `stand.ts pr <dir> merged|closed <number>`. */
const standPr = (how: "merged" | "closed", number: number) => ghSays(repository, "pr", how === "merged" ? "merge" : "close", String(number));
const lookups = (number: number) => (existsSync(join(stand, "gh", "calls.log")) ? readFileSync(join(stand, "gh", "calls.log"), "utf8") : "")
  .split("\n").filter(line => line.includes(`["pr","view","${number}"`)).length;

const uow = new PostgresUnitOfWork(pool);
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
  communicationCheck: async () => {}, memberRegistered: async () => true, sessionLineBusinessActor: async () => "receiver" });
const seats = new SeatService({ uow, execute: (principal: Principal, command: unknown) =>
  workflow.execute(principal, command as Parameters<typeof workflow.execute>[1], [], undefined, undefined, true),
  authority: async () => null, revision: async () => "1", identities: async () => identities,
  grants: async () => ({ messagesEnabled: true, fromTeam: false, hubGrant: () => false }), posted: () => {}, canWrite: () => true, now,
  signer: async () => "receiver" } as unknown as SeatServiceDeps);
const deps: OwnSessionServiceDeps = { uow, canWrite: () => true, now, newId: randomUUID, nudge: () => {}, refresh: async () => {},
  configuration: async () => ({ ownSessions: config, ownSessionsError: null, projectOwners: [{ projectId, actorId: "owner" }], messages: true, inputs: true }),
  identities: async () => identities, execute: (principal, command) => workflow.execute(principal, command as Parameters<typeof workflow.execute>[1]),
  say: (principal, project, seatId, request) => seats.send(principal, project, seatId, request),
  unsay: (principal, project, seatId, messageId, request) => seats.cancel(principal, project, seatId, messageId, request),
  records: () => liveOwnSessions(pool), providers: ["codex"], roots: null,
  // Every pull request is due at once, so a test need not wait a minute for the next look.
  pullRequestEveryMs: 0 };
/** Asks the stand's `gh`, as the service does by default. */
let service = new OwnSessionService(deps);
const services: OwnSessionService[] = [service];
const another = (over: Partial<OwnSessionServiceDeps>) => { const made = new OwnSessionService({ ...deps, ...over }); services.push(made); return made; };

before(async () => {
  await runner({ databaseUrl: url!, dir: migrations, migrationsTable: "pgmigrations", schema, createSchema: true, createMigrationsSchema: true,
    direction: "up", singleTransaction: true, count: readdirSync(migrations).filter(name => /^\d{3}_.*\.mjs$/.test(name)).length, log: () => {} });
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Own Session PRs',$2)", [projectId, now()]);
  git(directory, "init", "--bare", "--initial-branch=main", "origin.git");
  git(directory, "clone", join(directory, "origin.git"), "repo");
  writeFileSync(join(repository, "README.md"), "一\n");
  git(repository, "add", "-A"); git(repository, "commit", "-m", "start"); git(repository, "push", "origin", "main");
  for (const name of ["bin", "gh", "switch"]) mkdirSync(join(stand, name), { recursive: true });
  writeFileSync(gh, `#!/bin/sh\nexport EVOLOOP_STAND_ROOT='${stand}'\nexec '${process.execPath}' '${standGh}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${join(stand, "bin")}:${process.env.PATH}`;
});
after(async () => {
  for (const one of services) await one.stop();
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
  rmSync(directory, { recursive: true, force: true });
});

// ---- the Session's part, as in own-sessions.test.ts ----

const request = (text: string) => ({ operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text, mode: "branch_new" as const,
  repositoryId: "app", model: "gpt-6-sol" });
async function started(text: string) {
  const made = await service.create(owner, projectId, request(text));
  await service.kick(projectId, made.id);
  await pool.query(`UPDATE runtime_session SET state='ready',version=version+1,native_thread_id=$3,native_session_id=$4
    WHERE project_id=$1 AND session_id=$2 AND state='reserved'`, [projectId, made.sessionId, `thread-${made.sessionId}`, `native-${made.sessionId}`]);
  await service.kick(projectId, made.id);
  await seats.deliverHeld(projectId);
  const view = await service.get(owner, projectId, made.id);
  assert.equal(view.state, "open");
  // The first words are no longer waiting (nothing here answers them).
  await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, view.sessionId]);
  return { view, tree: join(directory, "trees", view.id) };
}
/** The agent's part when asked for a pull request: commit, push, open it with `gh`, and the Turn is over. */
async function agentOpensPullRequest(sessionId: string, tree: string, branch: string): Promise<number> {
  // The seat hands the words to the Session.
  await seats.deliverHeld(projectId);
  git(tree, "commit", "--allow-empty", "-m", "改好了"); git(tree, "push", "origin", branch);
  const number = Number(ghSays(tree, "pr", "create", "--head", branch, "--base", "main", "--title", "改好了").split("/").pop());
  const messageId = (await pool.query("SELECT message_id FROM session_message WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, sessionId])).rows[0].message_id;
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
    native_turn_id,read_only_policy_fingerprint,failure,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'receiver','failed',$6,$7,'done',1,now(),now())`,
    [projectId, randomUUID(), messageId, sessionId, randomUUID(), `turn-${messageId}`, "a".repeat(64)]);
  await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND message_id=$2", [projectId, messageId]);
  return number;
}
async function finishWith(id: string, how: "plain" | "pull_request") {
  const [view, seen] = [await service.get(owner, projectId, id), await service.ending(owner, projectId, id)];
  return service.end(owner, projectId, id, { operationId: randomUUID(), expectedVersion: view.version, expectedTree: seen.tree, how });
}
/** The background work and the runner's part, until the ending is over. */
async function drive(id: string) {
  for (let round = 0; round < 8; round++) {
    await service.kick(projectId, id);
    const view = await service.get(owner, projectId, id);
    if (view.state !== "ending") return view;
    await pool.query(`UPDATE runtime_session SET state='closed',close_verified_at=now(),version=version+1 WHERE project_id=$1 AND session_id=$2
      AND state='closing'`, [projectId, view.sessionId]);
  }
  return service.get(owner, projectId, id);
}
const pullRequestOf = async (id: string) => (await service.get(owner, projectId, id)).pullRequest;
const row = async (id: string) => (await pool.query("SELECT version,problem,state,pull_request_state FROM own_session WHERE project_id=$1 AND own_session_id=$2",
  [projectId, id])).rows[0] as { version: number; problem: string | null; state: string; pull_request_state: string | null };
/** What an injected `gh` answers. */
const answers = (state: OwnSessionPullRequest["state"]) => ({ state, headRefOid: null, mergedAt: null, isDraft: false });
/** A recorded pull request, as `checkPullRequest` writes it, for the tests that answer for `gh` themselves. */
const recorded = (id: string, number: number, state: OwnSessionPullRequest["state"] = "open") => pool.query(`UPDATE own_session
  SET pull_request_number=$3,pull_request_url=$4,pull_request_state=$5,version=version+1 WHERE project_id=$1 AND own_session_id=$2`,
  [projectId, id, number, `https://example.invalid/pull/${number}`, state]);

test("merged, then the Session is ended: it reads merged, keeps it, and the pull request is not looked at again", async () => {
  const { view, tree } = await started("先合再结束");
  await service.pullRequest(owner, projectId, view.id, randomUUID());
  const number = await agentOpensPullRequest(view.sessionId, tree, view.branch!);
  await service.kick(projectId, view.id);
  assert.deepEqual(await pullRequestOf(view.id), { number, url: `https://example.invalid/stand/pull/${number}`, state: "open" },
    String((await row(view.id)).problem));
  await service.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "open");

  standPr("merged", number);
  await service.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "merged");
  await finishWith(view.id, "plain");
  const ended = await drive(view.id);
  assert.equal(ended.state, "ended", ended.problem ?? "");
  assert.equal(ended.pullRequest?.state, "merged");
  const asked = lookups(number);
  for (let round = 0; round < 3; round++) await service.followPullRequests();
  assert.equal(lookups(number), asked, "a merged pull request was looked at again");
});

test("the Session is ended with its pull request, then merged: the lookup runs in the repository, keeps the state while gh is down, then reads merged", async () => {
  const { view, tree } = await started("先结束再合");
  await finishWith(view.id, "pull_request");
  const number = await agentOpensPullRequest(view.sessionId, tree, view.branch!);
  const ended = await drive(view.id);
  assert.equal(ended.state, "ended", ended.problem ?? "");
  assert.equal(existsSync(tree), false, "the worktree is still there");
  assert.equal(ended.pullRequest?.state, "open");

  standPr("merged", number);
  // No network: nothing is known, so nothing changes and no problem is shown.
  writeFileSync(join(stand, "switch", "gh"), "down");
  const before = await row(view.id);
  await service.followPullRequests();
  assert.ok(lookups(number) > 0, "the pull request was not looked at");
  assert.deepEqual(await row(view.id), before);
  writeFileSync(join(stand, "switch", "gh"), "ok");
  await service.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "merged");
  assert.equal((await row(view.id)).problem, null);
  // One call says the head, the merge time and the draft flag too, for what comes next.
  const head = git(repository, "ls-remote", "origin", `refs/heads/${view.branch}`).split("\t")[0];
  assert.deepEqual(await pullRequestState(repository, number), { state: "merged", headRefOid: head, mergedAt: null, isDraft: false });
  const last = readFileSync(join(stand, "gh", "calls.log"), "utf8").split("\n").filter(line => line.includes(`["pr","view","${number}"`)).at(-1)!;
  assert.ok(last.endsWith(` in ${repository}`), `not asked in the repository: ${last}`);
  const asked = lookups(number);
  await service.followPullRequests();
  assert.equal(lookups(number), asked, "a merged pull request was looked at again");
});

test("closed and reopened while the Session is open is followed both ways; once ended, a closed one is no longer looked at", async () => {
  const { view } = await started("关了又开");
  await recorded(view.id, 101);
  let answer: OwnSessionPullRequest["state"] = "open", asked = 0;
  const following = another({ pullRequestState: async (path, number) => { assert.equal(path, repository); if (number === 101) asked++; return answers(answer); } });
  answer = "closed";
  await following.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "closed");
  answer = "open";
  await following.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "open");
  answer = "closed";
  await following.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "closed");

  await pool.query("UPDATE own_session SET state='ended',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, view.id]);
  const before = asked;
  answer = "open";
  await following.followPullRequests();
  assert.equal(asked, before, "a closed pull request of an ended Session was looked at");
  assert.equal((await pullRequestOf(view.id))?.state, "closed");
});

test("a lookup that fails keeps the state, writes no problem and is never taken as closed", async () => {
  const { view } = await started("查不到");
  await recorded(view.id, 102);
  const before = await row(view.id);
  const failing = another({ pullRequestState: async () => { throw new Error("error connecting to api.github.com"); } });
  for (let round = 0; round < 3; round++) await failing.followPullRequests();
  assert.deepEqual(await row(view.id), before);
  assert.equal((await pullRequestOf(view.id))?.state, "open");
});

test("a lookup that hangs for one repository holds up neither the tick nor another Session, and is not asked twice", async () => {
  const slow = await started("这个仓库的 gh 卡住"), quick = await started("这个照常");
  const stuck = join(directory, "stuck-repo");
  await recorded(slow.view.id, 103);
  await pool.query("UPDATE own_session SET repository_path=$3,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, slow.view.id, stuck]);
  await recorded(quick.view.id, 104);
  let hanging = 0;
  const ticking = another({ pullRequestState: (path, number) => {
    if (path === stuck) { hanging++; return new Promise(() => {}); }
    return Promise.resolve(answers(number === 104 ? "merged" : "open"));
  } });
  const began = Date.now();
  await ticking.tick();
  assert.ok(Date.now() - began < 3000, "the tick waited for the lookups");
  for (let tries = 0; tries < 50 && (await pullRequestOf(quick.view.id))?.state !== "merged"; tries++) await new Promise(done => setTimeout(done, 100));
  assert.equal((await pullRequestOf(quick.view.id))?.state, "merged");
  await ticking.tick();
  await ticking.tick();
  assert.equal(hanging, 1, "a Session had two lookups at once");
  assert.equal((await pullRequestOf(slow.view.id))?.state, "open");
});
