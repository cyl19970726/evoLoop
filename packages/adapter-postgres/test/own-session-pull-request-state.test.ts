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
const standUrl = (number: number) => `https://example.invalid/stand/pull/${number}`;
/** The lookups of this pull request the stand's `gh` was asked for: by its address, as the service asks. */
const lookupLines = (number: number) => (existsSync(join(stand, "gh", "calls.log")) ? readFileSync(join(stand, "gh", "calls.log"), "utf8") : "")
  .split("\n").filter(line => line.includes(`["pr","view",${JSON.stringify(standUrl(number))}`));
const lookups = (number: number) => lookupLines(number).length;
/** The clock pull requests are followed by: it moves only when a test moves it. */
let clock = Date.now();
const later = (ms: number) => { clock += ms; };
const MINUTE = 60_000, HOUR = 60 * MINUTE, PR_SCAN = 5_000;

const uow = new PostgresUnitOfWork(pool);
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
  communicationCheck: async () => {}, memberRegistered: async () => true, sessionLineBusinessActor: async () => "receiver" });
const seats = new SeatService({ uow, execute: (principal: Principal, command: unknown) =>
  workflow.execute(principal, command as Parameters<typeof workflow.execute>[1], [], undefined, undefined, true),
  authority: async () => null, revision: async () => "1", identities: async () => identities,
  grants: async () => ({ messagesEnabled: true, ownSessionsMaxOpen: 50, fromTeam: false, hubGrant: () => false }), posted: () => {}, canWrite: () => true, now,
  signer: async () => "receiver" } as unknown as SeatServiceDeps);
const deps: OwnSessionServiceDeps = { uow, canWrite: () => true, now, newId: randomUUID, nudge: () => {}, refresh: async () => {},
  configuration: async () => ({ ownSessions: config, ownSessionsError: null, projectOwners: [{ projectId, actorId: "owner" }], messages: true, inputs: true }),
  identities: async () => identities, execute: (principal, command) => workflow.execute(principal, command as Parameters<typeof workflow.execute>[1]),
  say: (principal, project, seatId, request) => seats.send(principal, project, seatId, request),
  unsay: (principal, project, seatId, messageId, request) => seats.cancel(principal, project, seatId, messageId, request),
  records: () => liveOwnSessions(pool), providers: ["codex"], roots: null, pullRequestClock: () => clock };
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
const answers = (state: OwnSessionPullRequest["state"]) => ({ state, headRefOid: null, mergedAt: null, isDraft: false, mergeable: null, checks: [], latest: [] });
/** A recorded pull request, as `checkPullRequest` writes it, for the tests that answer for `gh` themselves. */
const recorded = (id: string, number: number, state: OwnSessionPullRequest["state"] = "open") => pool.query(`UPDATE own_session
  SET pull_request_number=$3,pull_request_url=$4,pull_request_state=$5,version=version+1 WHERE project_id=$1 AND own_session_id=$2`,
  [projectId, id, number, `https://example.invalid/pull/${number}`, state]);

/** Only these Sessions' pull requests are still followed: the others of earlier tests are taken out of the way. */
const onlyThese = (ids: string[]) => pool.query(`UPDATE own_session SET pull_request_state='merged',version=version+1 WHERE project_id=$1
  AND pull_request_number IS NOT NULL AND pull_request_state<>'merged' AND NOT (own_session_id = ANY($2::uuid[]))`, [projectId, ids]);
const endedAgo = (id: string, ms: number) => pool.query(`UPDATE own_session SET state='ended',last_at=$3,version=version+1
  WHERE project_id=$1 AND own_session_id=$2`, [projectId, id, new Date(clock - ms).toISOString()]);

test("merged, then the Session is ended: it reads merged, keeps it, and the pull request is not looked at again", async () => {
  const { view, tree } = await started("先合再结束");
  await service.pullRequest(owner, projectId, view.id, randomUUID());
  const number = await agentOpensPullRequest(view.sessionId, tree, view.branch!);
  await service.kick(projectId, view.id);
  assert.deepEqual(await pullRequestOf(view.id), { number, url: standUrl(number), state: "open" }, String((await row(view.id)).problem));
  await service.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "open");
  assert.equal(lookups(number), 1, "not asked by its address");

  standPr("merged", number);
  later(MINUTE + 1);
  await service.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "merged");
  await finishWith(view.id, "plain");
  const ended = await drive(view.id);
  assert.equal(ended.state, "ended", ended.problem ?? "");
  assert.equal(ended.pullRequest?.state, "merged");
  const asked = lookups(number);
  for (let round = 0; round < 3; round++) { later(MINUTE + 1); await service.followPullRequests(); }
  assert.equal(lookups(number), asked, "a merged pull request was looked at again");
});

test("the Session is ended with its pull request, then merged: the lookup keeps the state while gh is down, then reads merged", async () => {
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
  later(MINUTE + 1);
  await service.followPullRequests();
  assert.equal(lookups(number), 1, "the pull request was not looked at");
  assert.deepEqual(await row(view.id), before);
  writeFileSync(join(stand, "switch", "gh"), "ok");
  later(2 * MINUTE);
  await service.followPullRequests();
  assert.equal(lookups(number), 1, "a failed lookup was tried again within 5 minutes");
  later(3 * MINUTE + 1);
  await service.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "merged");
  assert.equal((await row(view.id)).problem, null);
  const last = lookupLines(number).at(-1)!;
  assert.ok(last.endsWith(` in ${repository}`), `not asked in the repository: ${last}`);
  // One call says the head, the merge time and the draft flag too, for what comes next.
  const head = git(repository, "ls-remote", "origin", `refs/heads/${view.branch}`).split("\t")[0];
  const told = await pullRequestState(repository, standUrl(number));
  assert.deepEqual({ ...told, mergedAt: typeof told.mergedAt }, { state: "merged", headRefOid: head, mergedAt: "string", isDraft: false, base: "main", mergeable: true, checks: [], latest: [] });
  assert.ok(!Number.isNaN(Date.parse(told.mergedAt!)), `mergedAt: ${told.mergedAt}`);
  const asked = lookups(number);
  later(HOUR);
  await service.followPullRequests();
  assert.equal(lookups(number), asked, "a merged pull request was looked at again");
});

test("closed and reopened while the Session is open is followed both ways; once ended, a closed one is no longer looked at", async () => {
  const { view } = await started("关了又开");
  await recorded(view.id, 101);
  await onlyThese([view.id]);
  let answer: OwnSessionPullRequest["state"] = "closed", asked = 0;
  const following = another({ pullRequestState: async (path, pullRequest) => { assert.equal(path, repository); if (pullRequest.number === 101) asked++; return answers(answer); } });
  await following.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "closed");
  answer = "open";
  // A closed one of an open Session is looked at every 10 minutes.
  later(MINUTE + 1);
  await following.followPullRequests();
  assert.equal(asked, 1, "a closed pull request was looked at within 10 minutes");
  later(10 * MINUTE);
  await following.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "open");
  answer = "closed";
  later(MINUTE + 1);
  await following.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "closed");

  await endedAgo(view.id, 0);
  const before = asked;
  answer = "open";
  later(HOUR);
  await following.followPullRequests();
  assert.equal(asked, before, "a closed pull request of an ended Session was looked at");
  assert.equal((await pullRequestOf(view.id))?.state, "closed");
});

test("a lookup that fails keeps the state, writes no problem and is never taken as closed", async () => {
  const { view } = await started("查不到");
  await recorded(view.id, 102);
  await onlyThese([view.id]);
  const before = await row(view.id);
  let asked = 0;
  const failing = another({ pullRequestState: async () => { asked++; throw new Error("error connecting to api.github.com"); } });
  for (let round = 0; round < 3; round++) { await failing.followPullRequests(); later(5 * MINUTE + 1); }
  assert.equal(asked, 3);
  assert.deepEqual(await row(view.id), before);
  assert.equal((await pullRequestOf(view.id))?.state, "open");
});

test("a lookup that hangs for one repository holds up neither the tick nor another Session, and is not asked twice", { timeout: 30_000 }, async () => {
  const slow = await started("这个仓库的 gh 卡住"), quick = await started("这个照常");
  const stuck = join(directory, "stuck-repo");
  await recorded(slow.view.id, 103);
  await pool.query("UPDATE own_session SET repository_path=$3,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, slow.view.id, stuck]);
  await recorded(quick.view.id, 104);
  await onlyThese([slow.view.id, quick.view.id]);
  let hanging = 0;
  const ticking = another({ pullRequestState: (path, { number }) => {
    if (path === stuck) { hanging++; return new Promise(() => {}); }
    return Promise.resolve(answers(number === 104 ? "merged" : "open"));
  } });
  later(PR_SCAN);
  const began = Date.now();
  await ticking.tick();
  assert.ok(Date.now() - began < 3000, "the tick waited for the lookups");
  for (let tries = 0; tries < 50 && (await pullRequestOf(quick.view.id))?.state !== "merged"; tries++) await new Promise(done => setTimeout(done, 100));
  assert.equal((await pullRequestOf(quick.view.id))?.state, "merged");
  for (let round = 0; round < 2; round++) { later(HOUR); await ticking.tick(); }
  assert.equal(hanging, 1, "a Session had two lookups at once");
  assert.equal((await pullRequestOf(slow.view.id))?.state, "open");
});

test("a pull request being asked for is not looked at until that is written", async () => {
  const { view } = await started("正在建 PR");
  await recorded(view.id, 105);
  await onlyThese([view.id]);
  await pool.query("UPDATE own_session SET pull_request_message_id=$3,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, view.id, randomUUID()]);
  let asked = 0;
  const waiting = another({ pullRequestState: async (_, { number }) => { if (number === 105) asked++; return answers("merged"); } });
  await waiting.followPullRequests();
  assert.equal(asked, 0, "looked at while a pull request is being asked for");
  assert.equal((await pullRequestOf(view.id))?.state, "open");
  await pool.query("UPDATE own_session SET pull_request_message_id=NULL,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, view.id]);
  later(PR_SCAN);
  await waiting.followPullRequests();
  assert.equal((await pullRequestOf(view.id))?.state, "merged");
});

test("an answer gh gives that is not understood keeps the state", async () => {
  const { view } = await started("gh 回了怪的");
  await recorded(view.id, 106);
  await onlyThese([view.id]);
  const odd = join(directory, "odd-gh");
  mkdirSync(odd, { recursive: true });
  writeFileSync(join(odd, "gh"), `#!/bin/sh\necho '{"state":"SOMETHING_NEW","headRefOid":null,"mergedAt":null,"isDraft":false}'\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${odd}:${path}`;
  try {
    const before = await row(view.id);
    await another({}).followPullRequests();
    assert.deepEqual(await row(view.id), before);
  } finally { process.env.PATH = path; }
});

test("a Session ended two days ago is looked at once an hour", async () => {
  const { view } = await started("两天前结束的");
  await recorded(view.id, 107);
  await onlyThese([view.id]);
  await endedAgo(view.id, 2 * 24 * HOUR);
  let asked = 0;
  const hourly = another({ pullRequestState: async () => { asked++; return answers("open"); } });
  await hourly.followPullRequests();
  assert.equal(asked, 1);
  for (const step of [MINUTE + 1, 10 * MINUTE, 30 * MINUTE]) { later(step); await hourly.followPullRequests(); }
  assert.equal(asked, 1, "looked at again within the hour");
  later(20 * MINUTE);
  await hourly.followPullRequests();
  assert.equal(asked, 2);
});

test("twelve due at once: at most 10 begin in a minute and never more than 4 run together", async () => {
  const ids: string[] = [];
  for (let n = 0; n < 12; n++) { const { view } = await started(`一起到期 ${n}`); await recorded(view.id, 200 + n); ids.push(view.id); }
  await onlyThese(ids);
  let running = 0, most = 0;
  const begun: number[] = [];
  const capped = another({ pullRequestState: async (_, { number }) => {
    begun.push(number); running++; most = Math.max(most, running);
    await new Promise(done => setTimeout(done, 30));
    running--;
    return answers("open");
  } });
  const start = clock;
  while (clock - start < MINUTE - PR_SCAN) { await capped.followPullRequests(); later(PR_SCAN); }
  assert.equal(begun.length, 10, `begun within a minute: ${begun.length}`);
  assert.ok(most <= 4, `${most} ran together`);
  later(2 * PR_SCAN);
  await capped.followPullRequests();
  assert.equal(new Set(begun).size, 12, "the rest waited for the next minute and were not dropped");
});

test("open Sessions are looked at before ended ones", async () => {
  const open: string[] = [], ended: string[] = [];
  for (let n = 0; n < 4; n++) { const { view } = await started(`开着的 ${n}`); await recorded(view.id, 300 + n); open.push(view.id); }
  await onlyThese(open);
  const order: number[] = [];
  const ordered = another({ pullRequestState: async (_, { number }) => {
    order.push(number);
    await new Promise(done => setTimeout(done, 30));
    return answers("open");
  } });
  await ordered.followPullRequests();
  for (let n = 0; n < 4; n++) {
    const { view } = await started(`结束了的 ${n}`);
    await recorded(view.id, 400 + n);
    await endedAgo(view.id, 2 * 24 * HOUR);
    ended.push(view.id);
  }
  // Now both are due: the ended ones were never looked at, the open ones a minute ago. Four fit at once.
  order.length = 0;
  later(MINUTE + 1);
  await ordered.followPullRequests();
  assert.deepEqual(order.slice().sort(), [300, 301, 302, 303]);
});

// ---- pull requests nobody pressed the button for ----

/** The words now waiting reach the Session, `work` is done, and the Turn is over; `meanwhile` happens while it still runs. */
async function turnOver(sessionId: string, work: () => void = () => {}, meanwhile: () => Promise<void> = async () => {}) {
  await seats.deliverHeld(projectId);
  const id = (await pool.query("SELECT message_id FROM session_message WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, sessionId])).rows[0].message_id;
  work();
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,
    native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at) VALUES($1,$2,$3,$4,$5,'receiver','running',$6,$7,1,clock_timestamp(),clock_timestamp())`,
    [projectId, randomUUID(), id, sessionId, randomUUID(), `turn-${id}`, "a".repeat(64)]);
  await meanwhile();
  await pool.query("UPDATE session_message_processing SET state='completed',version=version+1,updated_at=clock_timestamp() WHERE project_id=$1 AND message_id=$2", [projectId, id]);
  await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND message_id=$2", [projectId, id]);
}
async function saidAndDone(view: { sessionId: string; seatId: string }, work?: () => void, meanwhile?: () => Promise<void>) {
  await seats.send(owner, projectId, view.seatId, { operationId: randomUUID(), messageId: randomUUID(), content: "开个 PR", whenBusy: "queue" });
  await turnOver(view.sessionId, work, meanwhile);
}
const listed = (branch: string) => (existsSync(join(stand, "gh", "calls.log")) ? readFileSync(join(stand, "gh", "calls.log"), "utf8") : "")
  .split("\n").filter(line => line.includes(`"--head=${branch}"`)).length;
const push = (tree: string, branch: string) => { git(tree, "commit", "--allow-empty", "-m", "改好了"); git(tree, "push", "origin", branch); };
const opens = (tree: string, branch: string) => Number(ghSays(tree, "pr", "create", "--head", branch, "--base", "main", "--title", "改好了").split("/").pop());
const problemOf = (id: string, problem: string | null) => pool.query("UPDATE own_session SET problem=$3,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, id, problem]);
const down = (yes: boolean) => yes ? writeFileSync(join(stand, "switch", "gh"), "down") : rmSync(join(stand, "switch", "gh"), { force: true });

test("a pull request opened in the conversation is found after the Turn, followed, and so is the next one once it was merged", async () => {
  const { view, tree } = await started("在对话里开 PR"), branch = view.branch!;
  await onlyThese([]);
  const own = another({}), look = async () => { later(PR_SCAN); await own.followPullRequests(); };
  await look();
  assert.equal(listed(branch), 0, "no Turn yet: nothing can have been opened");
  await saidAndDone(view);
  await look(); await look();
  assert.deepEqual([listed(branch), await pullRequestOf(view.id)], [1, null], "asked once after a Turn");
  // A fork may have a branch by that name.
  const forks = join(directory, "fork-gh"), path = process.env.PATH;
  mkdirSync(forks, { recursive: true });
  writeFileSync(join(forks, "gh"), `#!/bin/sh\necho '[{"number":900,"url":"https://example.invalid/fork/pull/900","state":"OPEN","isCrossRepository":true}]'\n`, { mode: 0o755 });
  process.env.PATH = `${forks}:${path}`;
  try { await saidAndDone(view); await look(); } finally { process.env.PATH = path; }
  assert.equal(await pullRequestOf(view.id), null, "somebody else's");

  push(tree, branch); const first = opens(tree, branch);
  await problemOf(view.id, "没建成 PR：推送没成功，没查出原因，GitHub 上还没有这条分支。");
  await saidAndDone(view);
  await look();
  assert.deepEqual(await pullRequestOf(view.id), { number: first, url: standUrl(first), state: "open" });
  assert.equal((await row(view.id)).problem, null, "no longer true");
  standPr("merged", first);
  later(MINUTE + 1); await look();
  assert.equal((await pullRequestOf(view.id))?.state, "merged");
  push(tree, branch); const second = opens(tree, branch);
  await problemOf(view.id, "别的问题。");
  await saidAndDone(view);
  await look();
  assert.deepEqual(await pullRequestOf(view.id), { number: second, url: standUrl(second), state: "open" });
  assert.equal((await row(view.id)).problem, "别的问题。", "says nothing of a pull request: it stays");
  const calls = listed(branch); await saidAndDone(view); await look();
  assert.equal(listed(branch), calls, "an open one is followed by its address");
});

test("while GitHub does not answer nothing is said to be missing, and it is asked again, later and later, until it does", async () => {
  const { view, tree } = await started("查不到"), branch = view.branch!;
  await onlyThese([]);
  const own = another({}), look = async (ms = PR_SCAN) => { later(ms); await own.followPullRequests(); };
  const press = async (work: () => void) => {
    await own.pullRequest(owner, projectId, view.id, randomUUID());
    await turnOver(view.sessionId, work);
    await own.kick(projectId, view.id);
  };
  const origin = git(repository, "remote", "get-url", "origin"), away = (yes: boolean) => git(repository, "remote", "set-url", "origin", yes ? join(directory, "nowhere.git") : origin);
  const said = async () => (await row(view.id)).problem;
  let number = 0;
  try {
    await press(() => { push(tree, branch); number = opens(tree, branch); down(true); });
    assert.equal(await said(), "还不知道 PR 建没建：查不到 PR，服务那台电脑连不上 GitHub。会再查。");
    const calls = listed(branch);
    await look(); await look(4 * MINUTE);
    assert.equal(listed(branch), calls + 1, "not asked again at every look");
    await look(2 * MINUTE); await look(6 * MINUTE);
    assert.equal(listed(branch), calls + 2, "and not as soon the next time");
    assert.match((await said())!, /^还不知道 PR 建没建/);
    down(false); await look(5 * MINUTE);
    assert.deepEqual([(await pullRequestOf(view.id))?.number, await said()], [number, null]);
    // The same for one that is open: whether it was brought up to date.
    await press(() => { push(tree, branch); away(true); });
    assert.equal(await said(), "还不知道 PR 更新没有：仓库的远端不是 GitHub 上的仓库。会再查。");
    away(false); await look();
    assert.equal(await said(), null);
    await press(() => { git(tree, "commit", "--allow-empty", "-m", "没推"); away(true); });
    away(false); await look();
    assert.equal(await said(), "PR 没更新成：GitHub 上还是旧的一版。", "now it is known");
  } finally { away(false); down(false); }
});

test("one that is there with something left out of it is not said to be whole, until a later Turn has put that in too", async () => {
  const { view, tree } = await started("落下一个文件"), branch = view.branch!;
  await onlyThese([]);
  const own = another({}), look = async () => { later(PR_SCAN); await own.followPullRequests(); }, said = async () => (await row(view.id)).problem;
  let number = 0;
  await own.pullRequest(owner, projectId, view.id, randomUUID());
  await turnOver(view.sessionId, () => { push(tree, branch); number = opens(tree, branch); writeFileSync(join(tree, "left.txt"), "落下的\n"); });
  await own.kick(projectId, view.id);
  const beside = "PR 开好了，还有 1 个文件没提交：left.txt。";
  assert.deepEqual([(await pullRequestOf(view.id))?.number, await said()], [number, beside], "it is there, and that file is not in it");
  await look(); assert.equal(await said(), beside);
  await saidAndDone(view, () => { git(tree, "add", "-A"); push(tree, branch); });
  await look(); assert.equal(await said(), null, "nobody pressed again");
  // What was said of the one before is not said of the next.
  standPr("merged", number); later(MINUTE + 1); await look();
  await problemOf(view.id, "推上去了，但 PR 可能已经关了或者合了。");
  await saidAndDone(view, () => { push(tree, branch); number = opens(tree, branch); });
  await look();
  assert.deepEqual([(await pullRequestOf(view.id))?.number, await said()], [number, null]);
});

test("what was changed after the press is no part of whether the press got there, and nothing is looked into while a Turn is under way", async () => {
  const { view, tree } = await started("接着改"), branch = view.branch!;
  await onlyThese([]);
  const own = another({}), look = async (ms = PR_SCAN) => { later(ms); await own.followPullRequests(); }, said = async () => (await row(view.id)).problem;
  const origin = git(repository, "remote", "get-url", "origin"), away = (yes: boolean) => git(repository, "remote", "set-url", "origin", yes ? join(directory, "nowhere.git") : origin);
  const press = async (work: () => void) => { await own.pullRequest(owner, projectId, view.id, randomUUID()); await turnOver(view.sessionId, work); await own.kick(projectId, view.id); };
  const waits = "还不知道 PR 更新没有：仓库的远端不是 GitHub 上的仓库。会再查。";
  try {
    await press(() => { push(tree, branch); opens(tree, branch); });
    assert.equal(await said(), null);
    await press(() => { push(tree, branch); away(true); });
    assert.equal(await said(), waits);
    away(false);
    // The next words are being worked on: half of it is written.
    await saidAndDone(view, () => writeFileSync(join(tree, "next.txt"), "下一件\n"), async () => { await look(); assert.equal(await said(), waits, "a Turn is under way"); });
    await look();
    assert.equal(await said(), null, "it got there; the file is what came after");
    git(tree, "add", "-A");
    await press(() => { git(tree, "commit", "-m", "没推"); away(true); });
    away(false); writeFileSync(join(tree, "next.txt"), "又改了\n"); await look();
    assert.equal(await said(), "PR 没更新成：GitHub 上还是旧的一版。");
  } finally { away(false); }
});

test("what GitHub says of the checks and of a conflict is there for a project that names nobody to try it, and is asked at once when somebody wants it", async () => {
  const { view } = await started("看检查"), principal = owner;
  await recorded(view.id, 110); await onlyThese([view.id]);
  const passed = { name: "unit", status: "success" as const, detailsUrl: null }, failed = { name: "docs", status: "failure" as const, detailsUrl: null };
  let asked = 0, away = false, now: PullRequestNow = { ...answers("open"), headRefOid: "a".repeat(40) };
  const told: string[] = [], one = another({ pullRequestState: async () => { asked++; if (away) throw new Error("error connecting to api.github.com"); return now; },
    hooks: { announce: async (_: string, id: string) => { told.push(id); } } as unknown as NonNullable<OwnSessionServiceDeps["hooks"]> });
  const checks = async () => (await one.get(principal, projectId, view.id)).checks, press = async () => (await one.askChecks(principal, projectId, view.id)).checks;
  assert.deepEqual(await checks(), { at: null, head: null, items: [], more: 0, conflict: "unknown" }, "not asked yet, which is not the same as none");
  await one.followPullRequests(); const first = await checks();
  assert.deepEqual([first?.head, first?.items, first?.conflict, typeof first?.at], ["a".repeat(40), [], "unknown", "string"]); assert.equal(told.length, 1);
  // Nothing new but the time: nobody is told.
  later(MINUTE + 1); await one.followPullRequests(); assert.equal(told.length, 1); assert.notEqual((await checks())!.at, first!.at);
  now = { ...now, mergeable: false, latest: [passed, failed] }; later(5_000);
  assert.deepEqual([(await press())?.items.map(item => item.name), (await checks())?.conflict, asked], [["docs", "unit"], "conflict", 3], "at once, those that failed first");
  await press(); assert.equal(asked, 3, "just asked"); assert.equal(told.length, 2);
  // No answer: what was said stands, as of when it was said, and pressing again asks again.
  away = true; later(5_000); const before = await checks(), stale = await press();
  assert.deepEqual(stale, { ...before, unread: true }); assert.equal((await pullRequestOf(view.id))?.state, "open");
  await press(); assert.equal(asked, 4, "just asked, and no answer: pressing on asks no more often");
  away = false; later(5_000); await press(); assert.deepEqual([asked, (await checks())?.unread], [5, undefined]);
  // Pressing found that it was merged: that is written, with the checks GitHub told of then, and none is asked about any more. Nor is what was committed since a matter of that one.
  now = { ...answers("merged"), headRefOid: "b".repeat(40), latest: [passed] }; later(5_000); const { at, ...merged } = (await press())!;
  assert.deepEqual([typeof at, merged], ["string", { head: "b".repeat(40), items: [passed], more: 0, conflict: "unknown" }]); assert.equal((await pullRequestOf(view.id))?.state, "merged");
  later(MINUTE + 1); const count = asked; await one.followPullRequests(); assert.deepEqual([asked, await checks()], [count, { at, ...merged }]);
  await assert.rejects(press(), { code: "INVALID_STATE" });
  await assert.rejects(one.askChecks({ ...principal, actorId: "another" }, projectId, view.id), { code: "NOT_FOUND" });
});

test("the stand says of the checks what it was told to, for that commit only; pushed to by the button, it is asked about before the minute is over", async () => {
  const { view, tree } = await started("试验台的检查"), branch = view.branch!, own = another({ pullRequestState: undefined });
  await onlyThese([]);
  let number = 0;
  const press = async (then: () => void, meanwhile?: () => Promise<void>) => { await own.pullRequest(owner, projectId, view.id, randomUUID()); await turnOver(view.sessionId, then, meanwhile); await own.kick(projectId, view.id); };
  const read = async () => { later(PR_SCAN); await own.followPullRequests(); const { items, conflict } = (await own.get(owner, projectId, view.id)).checks!; return [items.map(item => `${item.name} ${item.status}`), conflict]; };
  await press(() => { push(tree, branch); number = opens(tree, branch); });
  assert.deepEqual(await read(), [[], "none"], "nothing has begun yet");
  const stand = (how: string) => { ghSays(repository, "stand", "checks", String(number), how); later(MINUTE + 1); return read(); };
  assert.deepEqual((await stand("failed"))[0]!.slice(0, 3), ["unit failure", "browser (2) cancelled", "integration pending"]);
  assert.equal((await stand("conflict"))[1], "conflict"); assert.equal((await stand("unknown"))[1], "unknown");
  assert.equal((await stand("passed"))[0]!.length, 7);
  const asked = lookups(number);
  assert.equal((await read())[0]!.length, 7); assert.equal(lookups(number), asked, "no minute went by");
  // While it is asked for again it is not looked at, and what is known of it stands.
  await press(() => push(tree, branch), async () => { assert.equal((await read())[0]!.length, 7); assert.equal(lookups(number), asked); });
  assert.deepEqual([await read(), lookups(number)], [[[], "none"], asked + 1], "another commit: they begin anew");
  await read(); assert.equal(lookups(number), asked + 1, "once for each push");
});

test("for a project that names who tries it, pressing is no look: neither twice, nor after no answer, nor while it is asked for; that it was merged is taken further at once", async () => {
  const { view, tree } = await started("按几下都不算数"), branch = view.branch!; await onlyThese([]);
  const tried = { ...config, projects: config.projects.map(value => ({ ...value, acceptorActorId: "tester" })) };
  const looks: Array<[number, string]> = [], from = clock; let away = false, state: OwnSessionPullRequest["state"] = "open";
  const own = another({ configuration: async () => ({ ...await deps.configuration(), ownSessions: tried }),
    work: { look: async (_, __, pr) => { looks.push([clock - from, pr.state]); return true; }, view: async () => null } as unknown as NonNullable<OwnSessionServiceDeps["work"]>,
    pullRequestDetails: async () => { if (away) throw new Error("error connecting to api.github.com"); return { ...answers(state), headRefOid: "a".repeat(40), title: "", body: "", base: "main", mergeCommit: null, createdAt: null, files: [], allFiles: true, size: null }; } });
  let number = 0;
  await own.pullRequest(owner, projectId, view.id, randomUUID());
  await turnOver(view.sessionId, () => { push(tree, branch); number = opens(tree, branch); }); await own.kick(projectId, view.id);
  const scan = async () => { later(PR_SCAN); await own.followPullRequests(); }, press = async (without = false) => { later(5_000); away = without; await own.askChecks(owner, projectId, view.id); away = false; };
  await scan(); assert.equal(looks.length, 0, "just pushed: the look of its own time comes next");
  await scan(); assert.equal(looks.length, 1);
  const first = looks[0]![0];
  await press(); await press(true); await press(); await scan();
  assert.equal(looks.length, 1, "no answer in between does not make the next one a look");
  await own.pullRequest(owner, projectId, view.id, randomUUID());
  await turnOver(view.sessionId, undefined, async () => { for (let n = 0; n < 15; n++) { await press(); await scan(); } });
  assert.equal(looks.length, 1, "what is half pushed is not looked at, however long it takes");
  await own.kick(projectId, view.id); await scan(); await scan();
  assert.equal(looks.length, 2); assert.ok(looks[1]![0] - first >= MINUTE);
  state = "merged"; await press();
  assert.deepEqual([looks.at(-1)![1], (await pullRequestOf(view.id))?.state, looks.length], ["merged", "merged", 3]); assert.ok(number);
});
