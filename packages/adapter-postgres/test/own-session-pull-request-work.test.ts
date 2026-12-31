// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// From a pull request of an own Session to a Task somebody else tries (docs/architecture/own-sessions.md §7), with the real commands
// against a real database. Only what `gh` says, the clock and whether the tester's Session takes work are given by the test.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import type { AuthConfig, Command, CommandResult, MergeFact, Principal } from "@evoloop/contracts";
import type { OwnSessionPullRequest, OwnSessionWork } from "@evoloop/contracts/own-sessions";
import { ownSessionIsDoingIt, ownSessionIsStuck, ownSessionWasMerged } from "@evoloop/contracts/own-session-store";
import { WorkflowService } from "@evoloop/core";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { liveOwnSessions, pullRequestTaskId } from "../src/own-sessions.ts";
import { readLeaderWorkTask } from "../src/work-index.ts";
import { readGoalMap } from "../../../apps/coordinator/src/goal-map/routes.ts";
import { OwnSessionService, type OwnSessionServiceDeps } from "../../../apps/coordinator/src/own-sessions/service.ts";
import type { PullRequestDetails } from "../../../apps/coordinator/src/own-sessions/git.ts";
import { ownSessionsConfigurationSchema } from "../../../apps/coordinator/src/own-sessions/config.ts";
import { PullRequestWork, type PullRequestWorkDeps } from "../../../apps/coordinator/src/own-sessions/work.ts";
import { taskMethodSource } from "../../../apps/coordinator/src/task-methods/index.ts";
import { postAttentionMessage } from "../../../apps/coordinator/src/session-attention/pump.ts";
import { SeatService, type SeatServiceDeps } from "../../../apps/coordinator/src/seats/service.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^evoloop(?:_[a-z0-9]+)*_test$/.test(decodeURIComponent(new URL(url).pathname.slice(1))))
  throw new Error("Own Session tests require a dedicated evoloop_*_test database");
const schema = `el_ownwork_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });

const projectId = randomUUID();
const permissions = ["task", "document", "session", "management"] as const;
const person = (actorId: string, human = false, held: readonly string[] = permissions) => ({ token: actorId.padEnd(40, "x"), actorId, projectIds: [projectId],
  permissions: [...held], identityKind: human ? "human" : "agent", decisions: true });
const identities = [person("owner", true), person("receiver"), person("lead"), person("notices"), person("tester"), person("reader", false, []), person("colleague", true), person("visitor", true, ["session"])] as unknown as AuthConfig;
const principalOf = (actorId: string): Principal | null => (identities as unknown as Principal[]).find(value => value.actorId === actorId) ?? null;
const owner = { ...principalOf("owner")!, decisions: [{ projectId, permissions: [...permissions] }] } as unknown as Principal;

const directory = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-own-work-")));
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: gitEnv }).trim();
const repository = join(directory, "repo");
const configured = (acceptorActorId?: string) => ownSessionsConfigurationSchema.parse({ projects: [{ projectId, actorId: state.receiver, root: join(directory, "trees"),
  repositories: [{ id: "app", name: "示例", path: repository, defaultBranch: "main" }], ...acceptorActorId ? { acceptorActorId } : {},
  models: [{ model: "gpt-6-sol", name: "Sol", runtime: "codex" }], maxOpen: 50 }] });

/** Everybody's clock: it moves on by itself a little, and further only when a test moves it. */
let moved = 0;
const clock = () => Date.now() + moved, now = () => new Date(clock()).toISOString();
const MINUTE = 60_000;

const uow = new PostgresUnitOfWork(pool);
/** The method pages of this repository, as the service reads them: from the commit it stands at. */
const methods = taskMethodSource(join(import.meta.dirname, "../../.."));
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID },
  hasher: { hash: (value: string) => createHash("sha256").update(value).digest("hex") },
  communicationCheck: async () => {}, memberRegistered: async () => true, sessionLineBusinessActor: async () => "receiver", canReceiveHandoff: async () => true,
  requireInterfaceDeclaration: true, requireInterfaceMethod: true, requireCompletionBoundary: true, requireTaskStage: true,
  taskMethods: { describe: async (name: string) => state.method ? methods.describe(name, projectId) : null, resultReviewer: () => null },
  mergeFacts: async (): Promise<MergeFact> => ({ state: "merged", mainCommit: "f".repeat(40), via: "ancestor", detail: "merged" }) });
/** What a test turns to see the other side of it. */
const state = { acceptor: "tester" as string | undefined, leader: "lead" as string | null, mirrors: 1, unreachable: null as string | null, method: true, hears: "told" as "told" | "never" | "later", lookupFails: false, readable: true, owner: "owner", receiver: "receiver", speaker: "notices", asker: "notices", testerAway: false, testerSession: "", refusesWords: false };
const told: Array<{ about: string; words: string }> = [], asks: Array<{ words: string }> = [], said: string[] = [], ran: string[] = [];
/** What he was to be told at the last look, and what he got of it, then or before. */
const toldNow: Array<{ now: string; got: string }> = [];
const onlyMain = new Set<string>();
const workDeps: PullRequestWorkDeps = { uow, now, principal: async (_, actorId) => principalOf(actorId), leader: async () => state.leader, owner: async () => state.owner, speaker: async () => state.speaker,
  execute: (principal, command) => { ran.push(command.type); return workflow.execute(principal, command as unknown as Command); },
  mirrors: async (_, asked) => { assert.equal(asked, "example.invalid/o/r"); return state.mirrors; }, unreachable: async () => state.unreachable,
  say: async (project, sessionId, words, messageId, operationId) => { if (state.refusesWords) return { ok: false, reason: "FORBIDDEN" }; const answer = await postAttentionMessage(workflow, principalOf(state.speaker), project, sessionId, words, messageId, operationId);
    if (answer.ok) said.push(words); return answer; },
  asker: async () => state.testerAway ? null : state.asker,
  askAcceptor: async (project, actorId, words, messageId, operationId) => { assert.equal(actorId, "tester"); if (state.testerAway) return { ok: false, reason: "NO_ROUTE" };
    const answer = await postAttentionMessage(workflow, principalOf(state.asker), project, state.testerSession, words, messageId, operationId);
    if (answer.ok) asks.push({ words }); return answer; },
  // As onceToLeader does.
  tellLeader: async (_, about, words) => { if (state.hears === "told" && !told.some(value => value.about === about)) told.push({ about, words }); if (state.hears === "told") toldNow.push({ now: words, got: told.find(value => value.about === about)!.words }); return state.hears; },
  leaderHas: async (_, about) => !state.lookupFails && told.some(value => value.about === about),
  onlyMainAdded: async (path, branch, number, from, to, merged) => { assert.deepEqual([path, branch], [repository, "main"]); assert.ok(number > 0); return onlyMain.has(`${from}>${to}${merged ? `@${merged}` : ""}`); } };

const seats = new SeatService({ uow, execute: (principal: Principal, command: unknown) =>
  workflow.execute(principal, command as Parameters<typeof workflow.execute>[1], [], undefined, undefined, true),
  authority: async () => null, revision: async () => "1", identities: async () => identities,
  grants: async () => ({ messagesEnabled: true, ownSessionsMaxOpen: 50, fromTeam: false, hubGrant: () => false }), posted: () => {}, canWrite: () => true, now,
  signer: async () => "receiver" } as unknown as SeatServiceDeps);
/** What `gh` says of each pull request, by its number. */
const says = new Map<number, PullRequestDetails>();
const asked = { state: 0, details: 0 };
const deps: OwnSessionServiceDeps = { uow, canWrite: () => true, now, newId: randomUUID, nudge: () => {}, refresh: async () => {},
  configuration: async () => ({ ownSessions: configured(state.acceptor), ownSessionsError: null, projectOwners: [{ projectId, actorId: "owner" }], messages: true, inputs: true }),
  identities: async () => identities, execute: (principal, command) => workflow.execute(principal, command as Parameters<typeof workflow.execute>[1]),
  say: (principal, project, seatId, request) => seats.send(principal, project, seatId, request),
  unsay: (principal, project, seatId, messageId, request) => seats.cancel(principal, project, seatId, messageId, request),
  records: () => liveOwnSessions(pool), providers: ["codex"], roots: null, pullRequestClock: clock,
  pullRequestState: async (_, pullRequest) => { asked.state++; return says.get(pullRequest.number)!; },
  pullRequestDetails: async (path, pullRequest) => { asked.details++; assert.equal(path, repository); return says.get(pullRequest.number)!; } } as OwnSessionServiceDeps;
let work = new PullRequestWork(workDeps), service = new OwnSessionService({ ...deps, work });
const services = [service];
/** The service comes up again: whatever was only in memory is gone. */
const restart = () => { work = new PullRequestWork(workDeps); services.push(service = new OwnSessionService({ ...deps, work })); };

before(async () => {
  await migrate(url!, schema);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Own Session work',$2)", [projectId, now()]);
  git(directory, "init", "--bare", "--initial-branch=main", "origin.git");
  git(directory, "clone", join(directory, "origin.git"), "repo");
  writeFileSync(join(repository, "README.md"), "一\n");
  git(repository, "add", "-A"); git(repository, "commit", "-m", "start"); git(repository, "push", "origin", "main");
  mkdirSync(join(directory, "trees"), { recursive: true });
  // After each Turn the branch is asked for a pull request opened by hand. The computer's own `gh` cannot say for this remote, and is asked again
  // and again: those of the tests before then take all the places of a look. This one says that there is none, which is asked once for each Turn.
  mkdirSync(join(directory, "bin")); writeFileSync(join(directory, "bin", "gh"), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
  process.env.PATH = `${join(directory, "bin")}:${process.env.PATH}`;
});
after(async () => {
  for (const one of services) await one.stop();
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
  rmSync(directory, { recursive: true, force: true });
});

const body = (extra = "") => `导出的文件名带上日期。\n\n怎么试：打开导出页，点导出；应该看到：下来一份带日期的文件\n在哪用：导出页\n改页面：不改\n碰钱：没有\n退得回去：能\n${extra}`;
const check = (name: string, status: string) => ({ name, status, detailsUrl: null }) as PullRequestDetails["checks"][number];
const green = [check("unit", "success"), check("lint", "skipped")];
const sha = () => createHash("sha1").update(randomUUID()).digest("hex");
const pullRequest = (over: Partial<PullRequestDetails> = {}): PullRequestDetails => ({ state: "open", headRefOid: sha(), mergedAt: null, mergeCommit: null, isDraft: false, title: "导出的文件名带日期",
  body: body(), base: "main", mergeable: true, files: ["packages/x/src/a.ts"], allFiles: true, size: { files: 1, added: 2, removed: 0 }, checks: green, latest: over.checks ?? green, ...over });

let numbers = 100;
/** An own Session that is open, with a pull request recorded for it. */
async function opened(over: Partial<PullRequestDetails> = {}, number = ++numbers) {
  const made = await service.create(owner, projectId, { operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text: "改一下", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  await service.kick(projectId, made.id);
  await pool.query(`UPDATE runtime_session SET state='ready',version=version+1,native_thread_id=$3,native_session_id=$4
    WHERE project_id=$1 AND session_id=$2 AND state='reserved'`, [projectId, made.sessionId, `thread-${made.sessionId}`, `native-${made.sessionId}`]);
  await service.kick(projectId, made.id);
  await seats.deliverHeld(projectId);
  assert.equal((await service.get(owner, projectId, made.id)).state, "open");
  await pool.query("UPDATE session_message SET state='cancelled',version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, made.sessionId]);
  const address = `https://example.invalid/o/r/pull/${number}`;
  await pool.query(`UPDATE own_session SET pull_request_number=$3,pull_request_url=$4,pull_request_state='open',version=version+1 WHERE project_id=$1 AND own_session_id=$2`,
    [projectId, made.id, number, address]);
  // Those of the tests before are out of the way.
  await pool.query("UPDATE own_session SET pull_request_state='merged',version=version+1 WHERE project_id=$1 AND pull_request_number IS NOT NULL AND pull_request_number<>$2 AND pull_request_state<>'merged'", [projectId, number]);
  // Fifty may be open at once.
  await pool.query("UPDATE own_session SET state='ended',version=version+1 WHERE project_id=$1 AND state='open' AND own_session_id IN (SELECT own_session_id FROM own_session WHERE project_id=$1 AND own_session_id<>$2 ORDER BY created_at DESC OFFSET 30)", [projectId, made.id]);
  if (!says.has(number)) says.set(number, pullRequest(over));
  told.length = said.length = ran.length = asks.length = 0;
  return { id: made.id, sessionId: made.sessionId, roleId: (await liveOwnSessions(pool)).find(value => value.id === made.id)!.roleId, number, address, taskId: pullRequestTaskId(projectId, address) };
}
type Opened = Awaited<ReturnType<typeof opened>>;
/** `gh` says this from now on, and it is asked: once for each look, a minute apart as for an open Session. */
async function look(one: Opened, over: Partial<PullRequestDetails> = {}, times = 1, apart = MINUTE): Promise<OwnSessionWork> {
  says.set(one.number, { ...says.get(one.number)!, ...over });
  for (let n = 0; n < times; n++) { moved += apart + 1; toldNow.length = 0; await service.followPullRequests(); }
  const at = await shown(one);
  // One with nobody to try it, or merged without ever being registered, shows none.
  if (!at) return at;
  // Wherever it waits for the Leader, that he was told is said when he was, and only then; and what he got gives the reason that is shown.
  const said = toldNow.filter(words => words.now.includes(`/pull/${one.number}`)), another = at.why?.endsWith("由这个 PR 的另一个会话接着，走到哪看那边。");
  // Which page it was does not make it another reason.
  const reason = (words: string) => words.replace("已经告诉组长。", "").replace(/（[^（）]*\.tsx[^（）]*）/g, ""), why = reason(at.why ?? "");
  assert.equal(at.why?.endsWith("已经告诉组长。") ?? false, at.step === "leader" && said.length > 0 && !another, `${at.step}: ${at.why}`);
  if (at.step === "leader") for (const words of said) assert.ok(!reason(words.now).includes(why) || reason(words.got).includes(why), `he was told something else than: ${why}`);
  return at;
}
const shown = async (one: Opened) => (await service.get(owner, projectId, one.id)).work!;
const recordedState = async (one: Opened) => (await service.get(owner, projectId, one.id)).pullRequest!.state;
const task = (taskId: string) => uow.read(projectId, async reader => ({ task: await reader.getTask(taskId), proposal: await reader.getTaskProposal(taskId),
  deliveries: await reader.listDeliveries(taskId), revisions: await reader.listTaskRevisions(taskId) }));
const deliveries = async (one: Opened) => (await task(one.taskId)).deliveries;
const run = (actorId: string, command: Record<string, unknown>): Promise<CommandResult> => workflow.execute(principalOf(actorId)!, { projectId, operationId: randomUUID(), ...command } as unknown as Command);
async function apply(actorId: string, command: Record<string, unknown>) {
  const result = await run(actorId, command);
  assert.equal(result.status, "applied", JSON.stringify(result));
}
/** The tester's answer to what was handed in last. */
async function answer(one: Opened, result: "used" | "failed" | "unseen") {
  const last = (await deliveries(one)).at(-1)!, items = (await task(one.taskId)).proposal!.acceptanceItems!.length;
  moved += 1000;
  await apply("tester", { type: "observation.record", taskId: one.taskId, deliveryId: last.id, observer: "tester", observerKind: "agent", result: result === "unseen" ? "notUsed" : result,
    evidence: "照着试了", reason: "试过", conditionResults: Array.from({ length: items }, (_, n) => n || result === "used" ? { number: n + 1, result: "passed", seen: "看到了" }
      : result === "failed" ? { number: 1, result, seen: "没看到日期", reason: "没有日期" } : { number: 1, result: "notChecked", seen: "打不开" }) });
}
const queued = async (one: Opened) => (await pool.query("SELECT message_id,content,sender_actor_id,state FROM session_message WHERE project_id=$1 AND session_id=$2 AND sender_actor_id='notices' ORDER BY created_at", [projectId, one.sessionId])).rows;

test("where nobody is named to try them, a pull request is only shown, as before", async () => {
  state.acceptor = undefined;
  try {
    const one = await opened({ body: "什么都没写", checks: [check("unit", "failure")], mergeable: false }), before = asked.details;
    const events = Number((await pool.query("SELECT count(*) FROM project_event WHERE project_id=$1", [projectId])).rows[0].count);
    for (let n = 0; n < 3; n++) assert.equal(await look(one), undefined);
    const view = await service.get(owner, projectId, one.id);
    assert.equal("work" in view, false);
    assert.equal(asked.details, before, "more was asked than before"); assert.ok(asked.state >= 3);
    assert.equal((await task(one.taskId)).task, null);
    assert.deepEqual([ran, told, said, await queued(one)], [[], [], [], []]);
    assert.equal(Number((await pool.query("SELECT count(*) FROM project_event WHERE project_id=$1", [projectId])).rows[0].count), events, "clients were told of something");
    await look(one, { state: "merged", mergedAt: now() });
    assert.equal(await recordedState(one), "merged");
    assert.deepEqual([ran, told, said], [[], [], []]);
  } finally { state.acceptor = "tester"; }
});

test("it is registered with the page 改软件 of this repository, which has to be there, and asks for the pull request by itself", async () => {
  assert.equal((await methods.describe("method-change-software", projectId))?.title, "改软件", "the page is not in the commit this repository stands at");
  const one = await opened(), at = await look(one), { task: made, proposal, revisions } = await task(one.taskId);
  assert.ok(made, at.why!);
  assert.deepEqual([revisions[0]!.method, proposal!.parts], ["method-change-software", [{ kind: "pull_request", name: "PR", fromMethod: true }]]);
});

test("one that was there before the Session is somebody else's: shown, and nothing is done with it until the owner asks for it here", async () => {
  const one = await opened({ createdAt: "2020-01-01T00:00:00Z", body: "什么都没写", checks: [check("unit", "failure")], mergeable: false });
  const { step, why } = await look(one, {}, 3);
  assert.equal(step, "not_registered"); assert.match(why!, /会话开始以前就开着/);
  assert.equal((await task(one.taskId)).task, null);
  assert.deepEqual([ran, told, said, await queued(one)], [[], [], [], []]);
  assert.equal(await recordedState(one), "open");
  await pool.query("INSERT INTO own_session_operation(project_id,operation_id,own_session_id,action,request_hash,created_at) VALUES($1,$2,$3,'pull_request',$4,$5)",
    [projectId, randomUUID(), one.id, "a".repeat(64), now()]);
  await look(one, { body: body(), checks: green, mergeable: true });
  assert.ok((await task(one.taskId)).task, "asked for here: theirs to have tried");
  const own = await opened({ createdAt: new Date(Date.now() + 60 * MINUTE).toISOString() });
  await look(own);
  assert.ok((await task(own.taskId)).task, "opened after the Session was, in the conversation");
});

test("registered, handed in when its checks passed, tried, merged: one step after another, each once", async () => {
  const one = await opened({ checks: [check("unit", "pending"), check("lint", "success")] });
  assert.equal((await shown(one)).step, "not_registered");
  let at = await look(one);
  const { task: made, proposal, revisions } = await task(one.taskId);
  assert.ok(made, at.why!);
  assert.equal(made!.state, "in_progress"); assert.equal(made!.title, "导出的文件名带日期"); assert.equal(made!.owner, one.roleId);
  assert.deepEqual([proposal!.consumer, proposal!.acceptanceMode, proposal!.acceptanceTarget, proposal!.completionBoundary, revisions[0]!.visualEvidence?.affectsInterface, revisions[0]!.method],
    ["tester", "independent_agent", "named_agent", "used", false, "method-change-software"]);
  assert.deepEqual(proposal!.acceptanceItems, [{ how: "打开导出页，点导出", expect: "下来一份带日期的文件" }, { how: "照 PR 说的走一遍", expect: "说到的都有，没说的没动" }]);
  assert.ok(made!.content.startsWith(`${ownSessionIsDoingIt}\n\n`), made!.content); assert.ok(made!.content.includes(one.address)); assert.match(made!.content, /\n> 导出的文件名带上日期。/);
  // It stays there when the Leader gives the Task to somebody else.
  assert.doesNotMatch(made!.content, /不用派人/); assert.match(made!.content, /^要是没有另外派人，/);
  assert.deepEqual([at.step, at.taskId, at.failures], ["checks_running", one.taskId, 0]);
  // Nobody is asked to find somebody for it, and nobody is reminded of it.
  const listed = (await readLeaderWorkTask(pool, projectId, one.taskId, now()))!;
  assert.equal(listed.phase, "ready"); assert.equal(listed.nextAction, "一个会话在做，等它交付；不用再派人");
  assert.deepEqual(ran, ["task.create", "task.start", "task.attention.followUp.set"]);

  at = await look(one, { checks: green });
  assert.equal((await deliveries(one)).length, 0, "handed in at the first look that saw them passed");
  assert.deepEqual([at.step, at.why], ["checks_running", null]);
  at = await look(one, { checks: [...green, check("late", "pending")] });
  at = await look(one, { checks: [...green, check("late", "success")] });
  assert.equal((await deliveries(one)).length, 0, "another check had just come");
  const head = says.get(one.number)!.headRefOid!;
  at = await look(one);
  const [handed, ...more] = await deliveries(one);
  assert.equal(more.length, 0);
  assert.deepEqual([handed!.artifactRef, handed!.artifactRevision, handed!.actorId, handed!.technicalResult], [one.address, head, "receiver", "passed"]);
  assert.equal(handed!.contentHash, createHash("sha256").update(one.address + head).digest("hex"));
  assert.match(handed!.technicalEvidence, /3 项检查全过：unit、lint、late/);
  assert.equal(at.step, "trying"); assert.equal(at.since, handed!.createdAt);

  const versionThen = (await task(one.taskId)).task!.version;
  await look(one); restart();
  assert.equal((await shown(one)).step, "trying", "known from the Task before gh was asked again");
  await look(one, {}, 3);
  assert.equal((await deliveries(one)).length, 1); assert.equal((await task(one.taskId)).task!.version, versionThen);
  // Handed in, it waits for the tester and no longer for the Session.
  assert.deepEqual((await readLeaderWorkTask(pool, projectId, one.taskId, now()))!.timing.current.waitingFor, { kind: "consumer", id: "tester" });

  await answer(one, "used");
  assert.equal((await shown(one)).step, "to_merge");
  at = await look(one, {}, 2); assert.equal(at.step, "to_merge"); assert.ok(at.since);
  const mergedAt = now();
  at = await look(one, { state: "merged", mergedAt });
  assert.deepEqual([at.step, at.why, at.mergedAt, await recordedState(one)], ["to_install", null, mergedAt, "merged"]);
  assert.equal((await deliveries(one)).length, 1);
  assert.deepEqual([told, said, await queued(one)], [[], [], []], "nothing went wrong, so nobody was told anything");
});

test("passed is the same checks of the same commit, seen so twice, all of them; and a draft is not handed in", async () => {
  // Cancelled counts as failed, whatever the others say.
  const off = await opened({ checks: [check("unit", "cancelled"), check("lint", "success")] });
  assert.equal((await look(off, {}, 3)).step, "checks_failed"); assert.equal((await deliveries(off)).length, 0);
  const pushed = await opened(); await look(pushed); await look(pushed, { headRefOid: sha() });
  assert.equal((await deliveries(pushed)).length, 0, "the second look saw another commit"); await look(pushed); assert.equal((await deliveries(pushed)).length, 1);
  const more = await opened(); await look(more); await look(more, { checks: [...green, check("late", "success")] });
  assert.equal((await deliveries(more)).length, 0, "the second look saw another check"); await look(more); assert.equal((await deliveries(more)).length, 1);
  const draft = await opened(); await look(draft); await look(draft, { isDraft: true }, 3);
  assert.equal((await deliveries(draft)).length, 0, "it was made a draft again"); await look(draft, { isDraft: false }, 2); assert.equal((await deliveries(draft)).length, 1);
});

/** What was said to the Session as the service, oldest first; and the Turns that heard it are over. */
const heard = async (one: Opened) => (await queued(one)).map(row => row.content as string);
const setState = (value: Opened, to: string) => pool.query("UPDATE own_session SET state=$3,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, value.id, to]);
/** The step the work list names for it. */
const nextAction = async (one: Opened) => (await readLeaderWorkTask(pool, projectId, one.taskId, now()))!.nextAction;
const turnsAre = async (one: Opened, ...steps: string[]) => { for (const to of steps) await pool.query("UPDATE session_message SET state=$3,version=version+1,updated_at=$4 WHERE project_id=$1 AND session_id=$2 AND sender_actor_id='notices' AND state IN ('queued','processing','unknown')", [projectId, one.sessionId, to, now()]); };
const turnsOver = (one: Opened) => turnsAre(one, "processing", "completed_without_reply");
/** A Turn of the Session about something else, before what the service says is taken up. Returns how it is over. */
async function atSomethingElse(one: Opened, how: "running" | "unknown" = "running") {
  const messageId = randomUUID(), at = now(), change = (table: string, to: string) => pool.query(`UPDATE ${table} SET state=$3,version=version+1,updated_at=$4 WHERE project_id=$1 AND message_id=$2`, [projectId, messageId, to, now()]);
  await pool.query(`INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,sender_actor_id,content,state,version,created_at,updated_at)
    VALUES($1,$2,$3,'owned',$4,'owner','别的事','processing',1,$5,$5)`, [projectId, messageId, randomUUID(), one.sessionId, at]);
  await pool.query(`INSERT INTO session_message_processing(project_id,processing_id,message_id,session_id,operation_id,receiver_actor_id,state,native_turn_id,read_only_policy_fingerprint,version,started_at,updated_at)
    VALUES($1,$2,$3,$4,$5,'receiver',$6,$7,$8,1,$9,$9)`, [projectId, randomUUID(), messageId, one.sessionId, randomUUID(), how, `turn-${messageId}`, "a".repeat(64), at]);
  return async () => { await change("session_message_processing", "completed"); await change("session_message", "completed_without_reply"); };
}
/** Ended, with its worktree gone, so that another one can take the branch. */
const ended = async (value: Opened) => { git(repository, "worktree", "remove", "--force", (await liveOwnSessions(pool)).find(item => item.id === value.id)!.cwd); await setState(value, "ended"); };
const sessionsOf = async (one: Opened) => (await service.list(owner, projectId)).filter(value => value.pullRequest?.number === one.number);
/** One the service opened to go on with it, once it can be spoken to. */
async function ready(one: Opened, id: string, sessionId: string): Promise<Opened> {
  await service.kick(projectId, id);
  await pool.query(`UPDATE runtime_session SET state='ready',version=version+1,native_thread_id=$3,native_session_id=$4 WHERE project_id=$1 AND session_id=$2 AND state='reserved'`,
    [projectId, sessionId, `thread-${sessionId}`, `native-${sessionId}`]);
  await service.kick(projectId, id);
  assert.equal((await service.get(owner, projectId, id)).state, "open");
  return { ...one, id, sessionId };
}
/** What stands on the Task of who has it. */
const written = async (one: Opened) => (await uow.transaction(projectId, async tx => tx.attention?.getFollowUp(one.taskId)))!;

test("sent back: the Session is told what did not hold, and what it pushes is tried again by itself", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed");
  assert.equal((await shown(one)).step, "fixing");
  const head = says.get(one.number)!.headRefOid!; let at = await look(one);
  assert.deepEqual([at.step, at.failures], ["fixing", 1]); assert.match(at.why!, /由服务发给它/);
  const [words, ...more] = await heard(one); assert.equal(more.length, 0);
  assert.match(words!, new RegExp(`没过（提交 ${head.slice(0, 8)}，第 1 次）[^]*- 打开导出页，点导出；应该看到：下来一份带日期的文件\n  看到的：没看到日期。没有日期[^]*过了会自动再试`));
  assert.ok(words!.startsWith(`PR #${one.number}（`), "other Sessions that ended had other pull requests"); assert.equal(words!.includes("照 PR 说的走一遍"), false, "what held is not repeated");
  // Nobody else is asked to have it done again.
  const listed = (await readLeaderWorkTask(pool, projectId, one.taskId, now()))!;
  assert.equal(listed.phase, "rework"); assert.match(listed.nextAction, /会话在改，等它再交，不用另外安排返工$/);
  await look(one, {}, 2); restart(); await look(one, {}, 2);
  assert.equal((await heard(one)).length, 1, "said again"); assert.equal((await deliveries(one)).length, 1);
  // What it pushes in the middle of its Turn is not tried before it is done.
  await look(one, { headRefOid: sha() }, 3); assert.equal((await deliveries(one)).length, 1, "tried while the Session was still at it");
  await turnsOver(one); at = await look(one, { headRefOid: sha() }, 2);
  assert.deepEqual([at.step, at.failures, (await deliveries(one)).length], ["trying", 1, 2]);
  assert.deepEqual([told, (await heard(one)).length], [[], 1]);
});

test("told twice and nothing pushed: then it is the Leader's, and still goes on by itself once something is", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed"); await look(one);
  // What it pushed as its Turn ended may not have been read at the very look that sees it over.
  await turnsOver(one); await look(one); assert.equal((await heard(one)).length, 1); await look(one, {}, 2);
  const first = says.get(one.number)!.headRefOid!, updated = sha(); onlyMain.add(`${first}>${updated}`);
  let said2 = await heard(one); assert.equal(said2.length, 2); assert.match(said2[1]!, /没有新的改动[^]*没看到日期[^]*要是觉得不用改，把为什么写成 PR 上的一条评论/); assert.match(await nextAction(one), /会话在改/);
  // The main line taken in is no change of its own.
  await look(one, { headRefOid: updated }, 2); assert.deepEqual([(await heard(one)).length, told.length], [2, 0]);
  await turnsOver(one); let at = await look(one, {}, 3);
  assert.deepEqual([at.step, told.length], ["leader", 1]); assert.match(at.why!, /说了两次，没有推新的提交/); assert.match(told[0]!.words, /没看到日期[^]*PR 的评论里[^]*task\.reopen/);
  // The work list no longer says that the Session is at it.
  assert.match(await nextAction(one), /接着做不下去，原因由服务发给统筹/); restart(); await look(one); assert.match(await nextAction(one), /接着做不下去/);
  // What the Leader writes there himself is his, also after the service comes up again.
  const { task: it } = await task(one.taskId), before = await written(one);
  await apply("lead", { type: "task.attention.followUp.set", taskId: one.taskId, expectedTaskVersion: it!.version, expectedTaskRevisionId: it!.currentRevisionId, expectedVersion: before.version,
    waitingOn: { kind: "leader", id: null }, decision: "waiting", actionTaken: "我先看一眼 PR 上的评论", evidenceRef: null, nextCheckAt: new Date(clock() + 86_400_000).toISOString(), releaseHandoff: null, reason: "记一笔" });
  // Two Turns are seen over again, one look each, before it comes to the work list.
  await look(one); restart(); await look(one, {}, 4); assert.equal((await written(one)).actionTaken, "我先看一眼 PR 上的评论");
  said2 = await heard(one); assert.equal(said2.length, 2);
  at = await look(one, { headRefOid: sha() }, 2);
  assert.deepEqual([at.step, (await deliveries(one)).length, told.length], ["trying", 2, 1]);
});

test("a Session that is held up does not hold up what was pushed by hand", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed"); await look(one);
  await look(one, { headRefOid: sha() }, 2, 10 * MINUTE); assert.equal((await deliveries(one)).length, 1);
  await look(one, {}, 2, 10 * MINUTE); assert.equal((await deliveries(one)).length, 2);
  // Not held up but at something else of its own: what it pushes on the way is not done, however long that takes.
  await answer(one, "failed"); await look(one); let over = await atSomethingElse(one);
  await look(one, { headRefOid: sha() }, 4, 20 * MINUTE); assert.deepEqual([(await deliveries(one)).length, told], [2, []]);
  await over(); await look(one, {}, 2); assert.deepEqual([(await deliveries(one)).length, told], [3, []]);
});

test("words that nobody takes up, with nothing pushed either, are the Leader's after half an hour, and the work list says so", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed"); assert.equal((await look(one, {}, 2, 10 * MINUTE)).step, "fixing"); assert.equal(told.length, 0);
  let at = await look(one, {}, 5, 20 * MINUTE); assert.deepEqual([at.step, told.length, (await heard(one)).length], ["leader", 1, 1]);
  assert.match(at.why!, /排了半小时还没轮到，会话停着/); assert.match(told[0]!.words, /没看到日期/); assert.match(await nextAction(one), /接着做不下去/);
  await turnsAre(one, "processing"); at = await look(one, {}, 2); assert.equal(at.step, "fixing"); assert.match(await nextAction(one), /会话在改/);
  // A failed check that is not heard, too. While it is at something else it is only late.
  const two = await opened({ checks: [check("unit", "failure")] }), over = await atSomethingElse(two); await look(two, {}, 5, 20 * MINUTE); assert.equal(told.length, 0);
  await over(); at = await look(two); assert.deepEqual([at.step, told.length], ["leader", 1]); assert.match(told[0]!.words, /检查没过/);
  // Nor is it known whether the Turn before is over.
  const three = await opened(); await look(three, {}, 3); await answer(three, "failed"); await look(three); await atSomethingElse(three, "unknown");
  at = await look(three, { headRefOid: sha() }, 3, 20 * MINUTE); assert.deepEqual([at.step, told.length, (await deliveries(three)).length], ["leader", 1, 1]); assert.match(at.why!, /不知道会话上一轮停没停/);
});

test("a Session that is at it for longer than that is waited for: what it pushes on the way is not tried", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed"); await look(one); await turnsAre(one, "processing");
  await look(one, { headRefOid: sha() }, 4, 20 * MINUTE); await look(one, { headRefOid: sha() }, 4, 20 * MINUTE);
  assert.deepEqual([(await deliveries(one)).length, told], [1, []]);
  await turnsAre(one, "completed_without_reply"); await look(one, {}, 2); assert.equal((await deliveries(one)).length, 2);
  // At it for an hour, and then nobody can tell whether it still is: half an hour from there the Leader hears of it, and what was pushed is not tried before it is known.
  await answer(one, "failed"); await look(one); await turnsAre(one, "processing"); await look(one, {}, 3, 20 * MINUTE); await turnsAre(one, "unknown");
  await look(one, { headRefOid: sha() }, 3); assert.deepEqual([(await deliveries(one)).length, told], [2, []]);
  let at = await look(one, {}, 3, 20 * MINUTE); assert.deepEqual([at.step, told.length, (await deliveries(one)).length], ["leader", 1, 2]); assert.match(at.why!, /不知道会话听没听到/);
  await turnsAre(one, "completed_without_reply"); at = await look(one, {}, 3); assert.deepEqual([at.step, (await deliveries(one)).length, told.length], ["trying", 3, 1]);
});

test("what cannot be said to the Session is the Leader's after a while, and is said once it can be", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed"); state.refusesWords = true;
  try {
    assert.equal((await look(one, {}, 2)).step, "fixing"); assert.equal(told.length, 0);
    const at = await look(one, {}, 6, 6 * MINUTE); assert.deepEqual([at.step, told.length], ["leader", 1]); assert.match(at.why!, /一直发不出去（FORBIDDEN）/); assert.match(told[0]!.words, /没看到日期/);
    assert.match(await nextAction(one), /接着做不下去/);
  } finally { state.refusesWords = false; }
  assert.equal((await look(one, {}, 2)).step, "fixing"); assert.equal((await heard(one)).length, 1); assert.match(await nextAction(one), /会话在改/);
});

test("closed and opened again after it did not hold: the same commit is not tried again, and it does not stop there", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed"); await look(one); await turnsOver(one);
  await look(one, { state: "closed" }); await look(one, { state: "open" }, 2, 20 * MINUTE);
  assert.equal((await task(one.taskId)).task!.state, "in_progress");
  let at = await look(one, {}, 3); assert.equal(at.step, "fixing"); assert.match(at.why!, /由服务发给它/); assert.equal((await heard(one)).length, 2);
  await turnsOver(one); at = await look(one, {}, 3); assert.deepEqual([at.step, told.length, (await deliveries(one)).length], ["leader", 1, 1]);
  at = await look(one, { headRefOid: sha() }, 2); assert.deepEqual([at.step, at.failures, (await deliveries(one)).length], ["trying", 1, 2]);
});

test("three times: the Session is not told again, the Leader is told all three, and the new way of doing it goes to the Session", async () => {
  const one = await opened(); await look(one, {}, 3);
  for (let n = 1; n < 3; n++) { await answer(one, "failed"); await look(one); await turnsOver(one); await look(one, { headRefOid: sha() }, 2); assert.equal((await deliveries(one)).length, n + 1); }
  assert.deepEqual([(await heard(one)).length, told.length], [2, 0]);
  await answer(one, "failed"); let at = await look(one, {}, 2);
  assert.deepEqual([at.step, at.failures], ["leader", 3]); assert.match(at.why!, /3 次没过/);
  assert.deepEqual([(await heard(one)).length, told.length], [2, 1]); assert.match(told[0]!.words, /3 次没过[^]*第 1 次[^]*第 2 次[^]*第 3 次[^]*没看到日期[^]*task\.reopen/);
  at = await look(one, { headRefOid: sha() }, 3); assert.deepEqual([at.step, (await deliveries(one)).length], ["leader", 3], "a fourth try without another approach");

  await apply("lead", { type: "task.reopen", taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, reason: "别拼字符串，用现成的日期函数" });
  at = await look(one); assert.equal(at.failures, 0); assert.equal((await task(one.taskId)).task!.state, "in_progress");
  let words = await heard(one); assert.equal(words.length, 3); assert.match(words[2]!, /换个做法[^]*别拼字符串，用现成的日期函数/);
  await look(one, {}, 2); restart(); await look(one, {}, 2);
  assert.deepEqual([(await heard(one)).length, (await deliveries(one)).length], [3, 3], "handed in before the Session had heard of the new way");
  at = await shown(one); assert.equal(at.step, "fixing"); assert.match(at.why!, /等会话听完/);
  await turnsOver(one); at = await look(one, { headRefOid: sha() }, 2);
  assert.deepEqual([at.step, at.failures, (await deliveries(one)).length, told.length], ["trying", 0, 4, 1]);
  words = await heard(one); assert.equal(words.length, 3);
});

test("a Task whose words are put right afterwards has no other approach: the Session hears why it was sent back, not why the words changed", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed");
  const change = async (command: Record<string, unknown>) => apply("lead", { taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, ...command });
  await change({ type: "task.reopen", reason: "用现成的函数" });
  const { task: it } = await task(one.taskId); await change({ type: "task.update", title: "改个标题", content: it!.content, acceptance: it!.acceptance, owner: it!.owner, reason: "标题写错了" });
  await look(one); const words = await heard(one); assert.equal(words.length, 1); assert.match(words[0]!, /换个做法[^]*用现成的函数/); assert.doesNotMatch(words[0]!, /标题写错了/);
});

test("another approach and nothing pushed for it: said once more, then the Leader's again", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed");
  await apply("lead", { type: "task.reopen", taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, reason: "用现成的函数" });
  await look(one); await turnsOver(one); await look(one, {}, 4);
  assert.equal((await deliveries(one)).length, 1); const words = await heard(one); assert.equal(words.length, 2); assert.match(words[1]!, /还是退回过的那个提交[^]*用现成的函数[^]*把为什么写成 PR 上的一条评论/);
  await turnsOver(one); const at = await look(one, {}, 3);
  assert.deepEqual([at.step, told.length, (await heard(one)).length], ["leader", 1, 2]); assert.match(at.why!, /新做法说了两次/);
  // Pushed by somebody else while the Session is held up: it waits for half an hour and not for ever.
  const held = await opened(); await look(held, {}, 3); await answer(held, "failed");
  await apply("lead", { type: "task.reopen", taskId: held.taskId, expectedVersion: (await task(held.taskId)).task!.version, reason: "用现成的函数" });
  await look(held, { headRefOid: sha() }, 2, 10 * MINUTE); assert.equal((await deliveries(held)).length, 1);
  await look(held, {}, 3, 10 * MINUTE); assert.equal((await deliveries(held)).length, 2);
});

test("the Session was ended: another one on the same branch goes on, told by the service and not by the owner, and only one", async () => {
  const one = await opened(); await look(one, {}, 3);
  const all = () => sessionsOf(one);
  await ended(one); await answer(one, "failed");
  const at = await look(one, {}, 1, 60 * MINUTE); assert.equal(at.step, "fixing"); assert.match(at.why!, /另开一个接着改/);
  await look(one, {}, 2, 60 * MINUTE); restart(); await look(one, {}, 2, 60 * MINUTE);
  const other = (await all()).filter(value => value.id !== one.id); assert.equal(other.length, 1);
  const [next] = other, before = (await all()).find(value => value.id === one.id)!;
  assert.deepEqual([next!.branch, next!.mode, next!.title, next!.firstMessage, next!.pullRequest!.state], [before.branch, "branch_existing", "接着改：导出的文件名带日期", null, "open"]);
  assert.deepEqual([(await heard(one)).length, told], [0, []]);
  const second = await ready(one, next!.id, next!.sessionId);
  await look(second, {}, 2); const words = await heard(second); assert.equal(words.length, 1);
  assert.match(words[0]!, /^原来开这个 PR 的会话已经结束了，由你在同一条分支（own\/[^）]+）上接着改[^]*没看到日期/);
  // The one that was ended says and hands in nothing any more, however often it is looked at.
  await look(second, { headRefOid: sha() }, 3, 20 * MINUTE / 3); assert.equal((await deliveries(one)).length, 1);
  await turnsOver(second); await look(second, {}, 2); assert.equal((await deliveries(one)).length, 2);
  // Ended with another thing to change: another Session for that. Ended without having changed it: no more for the same thing.
  await answer(one, "failed"); await ended(second); await look(second, {}, 2, 60 * MINUTE);
  const [last] = (await all()).filter(value => ![one.id, second.id].includes(value.id)); assert.deepEqual([(await all()).length, told.length], [3, 0]);
  // It is only being ended: waited for. It was never made: that is said, and not that it is over.
  const third = { ...one, id: last!.id, sessionId: last!.sessionId };
  await setState(third, "ending"); await look(second, {}, 2, 60 * MINUTE); assert.deepEqual([(await all()).length, told], [3, []]);
  await setState(third, "failed"); let over = await look(second, {}, 2, 60 * MINUTE); assert.equal(over.step, "leader"); assert.match(over.why!, /没建起来[^]*重试/); assert.equal(told.length, 1);
  await setState(third, "preparing"); await ended(await ready(one, last!.id, last!.sessionId)); over = await look(second, {}, 3, 60 * MINUTE);
  assert.deepEqual([(await all()).length, over.step], [3, "leader"]); assert.match(over.why!, /另开过一个会话，也结束了/);
  // Each of the three is looked at, and the Leader hears of the one thing once for each reason: it was never made, and then that one is over too.
  await look(third, {}, 2, 60 * MINUTE); await look(one, {}, 2, 60 * MINUTE); assert.equal(told.length, 2); assert.match(told[0]!.words, /没建起来/); assert.match(told[1]!.words, /另开过一个会话，也结束了/);
});

test("ended after it had heard: what it pushed is tried, another goes on where nothing was, and the one that is over takes no step of the other's", async () => {
  // It heard, pushed, and was ended.
  const pushed = await opened(); await look(pushed, {}, 3); await answer(pushed, "failed"); await look(pushed); await turnsOver(pushed); await ended(pushed);
  await look(pushed, { headRefOid: sha() }, 3); assert.deepEqual([(await deliveries(pushed)).length, (await sessionsOf(pushed)).length, told], [2, 1, []]);
  // The same for another way of doing it.
  await answer(pushed, "failed"); const anew = await opened(); await look(anew, {}, 3); await answer(anew, "failed");
  await apply("lead", { type: "task.reopen", taskId: anew.taskId, expectedVersion: (await task(anew.taskId)).task!.version, reason: "用现成的函数" });
  await look(anew); await turnsOver(anew); await ended(anew); await look(anew, { headRefOid: sha() }, 3); assert.deepEqual([(await deliveries(anew)).length, (await sessionsOf(anew)).length, told], [2, 1, []]);
  // Ended before it heard of that: whoever pushed something did not know of it either, and another Session hears it first.
  const early = await opened(); await look(early, {}, 3); await answer(early, "failed");
  await apply("lead", { type: "task.reopen", taskId: early.taskId, expectedVersion: (await task(early.taskId)).task!.version, reason: "用现成的函数" });
  await ended(early); await look(early, { headRefOid: sha() }, 3); assert.deepEqual([(await deliveries(early)).length, (await sessionsOf(early)).length, told], [1, 2, []]);

  const one = await opened(); await look(one, {}, 3); await answer(one, "failed"); await look(one); await turnsOver(one); await ended(one); await look(one, {}, 2);
  const next = (await sessionsOf(one)).find(value => value.id !== one.id)!, two = await ready(one, next.id, next.sessionId); await look(two); assert.equal((await heard(two)).length, 1);
  // The other is at it: half of what it does is not handed in for the one that is over, which only says where to look.
  await look(two, { headRefOid: sha() }, 4, 5 * MINUTE); assert.equal((await deliveries(one)).length, 1); assert.match((await shown(one)).why ?? "", /另一个会话接着/);
  await turnsOver(two); await look(two, {}, 2); assert.equal((await deliveries(one)).length, 2);
  // Told twice for nothing it is the Leader's, and stays so on the work list, whichever of them is looked at.
  await answer(one, "failed"); await look(two); await turnsOver(two); await look(two, {}, 2); await turnsOver(two); await look(two, {}, 2);
  assert.equal(told.length, 1); const { version } = await written(one); await look(one, {}, 4); assert.equal((await written(one)).version, version); assert.match(await nextAction(one), /接着做不下去/);
});

test("words that were taken back before anybody heard them are said again", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed"); await look(one);
  const taken = (from = one) => pool.query("UPDATE session_message SET state='cancelled',version=version+1,updated_at=$3 WHERE project_id=$1 AND session_id=$2 AND state='queued'", [projectId, from.sessionId, now()]);
  for (let n = 2; n < 4; n++) { await taken(); await look(one, {}, 2); assert.deepEqual((await queued(one)).map(row => row.state), [...Array<string>(n - 1).fill("cancelled"), "queued"]); }
  restart(); await look(one, {}, 2); const words = await heard(one); assert.equal(words.length, 3); assert.equal(words[0], words[2]);
  await turnsOver(one); await look(one, {}, 2); assert.equal((await heard(one)).length, 4); assert.equal(told.length, 0, "heard once, and not twice");
  // Whoever takes them back every time has decided so: the Leader hears of it, and it is not said for ever. What is pushed is tried all the same.
  for (let n = 0; n < 5; n++) { await taken(); await look(one); }
  assert.deepEqual([(await heard(one)).length, told.length, (await shown(one)).step], [6, 1, "leader"]); assert.match(told[0]!.words, /收回了三次/);
  await look(one, { headRefOid: sha() }, 3); assert.equal((await deliveries(one)).length, 2);
  // Even when it never heard a word of it.
  const deaf = await opened(); await look(deaf, {}, 3); await answer(deaf, "failed"); for (let n = 0; n < 4; n++) { await look(deaf); await taken(deaf); }
  assert.deepEqual([(await heard(deaf)).length, told.length, (await deliveries(deaf)).length], [3, 1, 1]);
  await look(deaf, { headRefOid: sha() }, 3); assert.equal((await deliveries(deaf)).length, 2);
});

test("the Session was set aside, or none may be opened: the Leader is told once, with what was to be said", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed");
  await pool.query("UPDATE own_session SET state='kept',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, one.id]);
  const at = await look(one, {}, 3, 60 * MINUTE);
  assert.equal(at.step, "leader"); assert.match(at.why!, /会话是放着的/); assert.equal(told.length, 1); assert.match(told[0]!.words, /没看到日期/);
  assert.equal((await service.list(owner, projectId)).filter(value => value.pullRequest?.number === one.number).length, 1);
  // Taken up again, it is told after all.
  await pool.query("UPDATE own_session SET state='open',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, one.id]);
  assert.equal((await look(one, {}, 2)).step, "fixing"); assert.equal((await heard(one)).length, 1);
  // Put away again with that still waiting in it: nobody hears it there, and it did hear nothing.
  const queuedThen = await opened(); await look(queuedThen, {}, 3); await answer(queuedThen, "failed"); await look(queuedThen); await setState(queuedThen, "kept");
  assert.equal((await look(queuedThen, {}, 2)).step, "leader"); assert.equal(told.length, 1);
  // Put away after it heard: nobody is at it either.
  const heardThen = await opened({ checks: [check("unit", "failure")] }); await look(heardThen, {}, 2); await turnsOver(heardThen); await look(heardThen, {}, 2); assert.equal(told.length, 0); await setState(heardThen, "kept");
  assert.equal((await look(heardThen, {}, 2)).step, "leader"); assert.equal(told.length, 1);
  // Two of them put away: neither stands in for the other.
  const keptOne = await opened(), keptTwo = await opened({}, keptOne.number); await look(keptOne, {}, 4); await answer(keptOne, "failed"); await setState(keptOne, "kept"); await setState(keptTwo, "kept");
  await look(keptOne, {}, 2); assert.deepEqual([(await shown(keptOne)).step, (await shown(keptTwo)).step, told.length], ["leader", "leader", 1]);
});

test("tried, then only the main line taken in: not tried again; anything else is", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "used");
  const first = says.get(one.number)!.headRefOid!, updated = sha(), again = sha(); onlyMain.add(`${first}>${updated}`); onlyMain.add(`${first}>${again}`);
  assert.equal((await look(one, { headRefOid: updated }, 3)).step, "to_merge"); assert.equal((await deliveries(one)).length, 1);
  assert.equal((await look(one, { headRefOid: again }, 3)).step, "to_merge"); assert.equal((await deliveries(one)).length, 1, "the main line taken in a second time");
  const at = await look(one, { headRefOid: sha() }, 2);
  assert.equal(at.step, "trying"); assert.equal((await deliveries(one)).length, 2);
});

test("part of it could not be looked at: the tester is asked once more, and then it is the Leader's", async () => {
  state.testerSession = (await opened()).sessionId;
  const one = await opened(); await look(one, {}, 3); await answer(one, "unseen");
  let at = await look(one, { headRefOid: sha() }, 3);
  assert.deepEqual([at.step, at.failures, asks.length, told, (await heard(one)).length], ["trying", 0, 1, [], 0]); assert.match(at.why!, /再看一次/);
  assert.match(asks[0]!.words, new RegExp(`${one.taskId}[^]*${(await deliveries(one))[0]!.id}[^]*没看成：打不开[^]*同一份交付再看一次`));
  // A service that starts again may ask with the same number; the tester's Session has the words once.
  const asked = async () => (await queued({ ...one, sessionId: state.testerSession })).filter(row => row.content.includes(one.taskId)).length;
  restart(); await look(one); assert.equal(await asked(), 1);
  await answer(one, "unseen"); at = await look(one, {}, 2);
  assert.deepEqual([at.step, await asked(), told.length, (await deliveries(one)).length], ["leader", 1, 1, 1]); assert.match(at.why!, /看了两次/); assert.match(told[0]!.words, /打不开/);

  // Seen the second time.
  const seen = await opened(); await look(seen, {}, 3); await answer(seen, "unseen"); await look(seen); await answer(seen, "used");
  at = await look(seen); assert.deepEqual([at.step, asks.length, told], ["to_merge", 1, []]);
  // It answered the message and wrote nothing down.
  const silent = await opened(); await look(silent, {}, 3); await answer(silent, "unseen"); await look(silent);
  await turnsOver({ ...silent, sessionId: state.testerSession }); at = await look(silent, {}, 3);
  assert.deepEqual([at.step, told.length], ["leader", 1]); assert.match(at.why!, /没有新的结论/);
  const lost = await opened(); await look(lost, {}, 3); await answer(lost, "unseen"); await look(lost); await turnsAre({ ...lost, sessionId: state.testerSession }, "processing", "unknown");
  at = await look(lost, {}, 3, 20 * MINUTE); assert.deepEqual([at.step, told.length], ["leader", 1]); assert.match(at.why!, /不知道它听没听到/);
  // It cannot be reached: tried again later, and after a while the Leader hears of it.
  state.testerAway = true;
  try { const gone = await opened(); await look(gone, {}, 3); await answer(gone, "unseen"); at = await look(gone, {}, 6, 6 * MINUTE); assert.deepEqual([at.step, told.length], ["leader", 1]); assert.match(at.why!, /发不出去（NO_ROUTE）/);
    const away = await opened(); await look(away, {}, 3); await answer(away, "unseen"); at = await look(away, {}, 2); assert.deepEqual([at.step, asks.length, told], ["trying", 0, []]);
    state.testerAway = false; await look(away, {}, 2, 6 * MINUTE); assert.equal(asks.length, 1); } finally { state.testerAway = false; }
  // Asked after all, and not seen that time either: he is told that as well, not only that it could not be asked.
  state.testerAway = true; const later = await opened();
  try { await look(later, {}, 3); await answer(later, "unseen"); await look(later, {}, 6, 6 * MINUTE); assert.equal(told.length, 1); } finally { state.testerAway = false; }
  await look(later, {}, 2, 60 * MINUTE); assert.equal(asks.length, 1); await answer(later, "unseen"); at = await look(later, {}, 3);
  assert.deepEqual([at.step, told.length], ["leader", 2]); assert.match(told[1]!.words, /看了两次，还是没看成/);
  // Nor is it asked in the name of a person, or of the owner, whom the way its work comes by can name on its own.
  for (const asker of ["owner", "visitor"]) {
    const theirs = await opened(); await look(theirs, {}, 3); await answer(theirs, "unseen"); state.asker = asker;
    try { at = await look(theirs, {}, 6, 6 * MINUTE); assert.deepEqual([at.step, told.length, asks.length], ["leader", 1, 0]); assert.match(at.why!, /配置里的派活身份是真人或者项目所有者/); } finally { state.asker = "notices"; }
    await look(theirs, {}, 2, 60 * MINUTE); assert.equal(asks.length, 1);
  }
});

test("what the description lacks is asked for once; without an answer it is registered with the one item that always stands", async () => {
  const one = await opened({ body: "改了导出。" });
  let at = await look(one);
  assert.equal(at.step, "not_registered"); assert.match(at.why!, /还缺：怎么试、在哪用、改页面、碰钱、退得回去/);
  const [message, ...more] = await queued(one);
  assert.equal(more.length, 0); assert.match(message.content, /还缺：怎么试、在哪用、改页面、碰钱、退得回去[^]*怎么试：〔/); assert.equal(message.state, "queued");
  assert.ok(message.content.includes(one.address));
  await look(one); restart(); at = await look(one);
  assert.equal((await queued(one)).length, 1, "asked again"); assert.equal((await task(one.taskId)).task, null);
  // Its Turn is over: the description is read once more, and what is there then counts.
  await turnsOver(one);
  await look(one); assert.equal((await task(one.taskId)).task, null, "registered with what was read before the Turn was over");
  await look(one, { body: body() });
  assert.equal((await task(one.taskId)).proposal!.acceptanceItems!.length, 2);

  const silent = await opened({ body: "怎么试：打开 A；应该看到：甲\n改页面：不改\n说完了" });
  await look(silent);
  await turnsOver(silent);
  await look(silent); assert.equal((await task(silent.taskId)).task, null, "registered at the very look that saw the Turn over");
  await look(silent);
  assert.deepEqual((await task(silent.taskId)).proposal!.acceptanceItems, [{ how: "打开 A", expect: "甲" }, { how: "照 PR 说的走一遍", expect: "说到的都有，没说的没动" }]);
  // Never answered at all.
  const never = await opened({ body: "改页面：不改" });
  await look(never, {}, 2, 10 * MINUTE); assert.equal((await task(never.taskId)).task, null);
  await look(never, {}, 2, 10 * MINUTE);
  assert.deepEqual((await task(never.taskId)).proposal!.acceptanceItems, [{ how: "照 PR 说的走一遍", expect: "说到的都有，没说的没动" }]);
  // Whether a page changes is the one line it cannot do without.
  const unsaid = await opened({ body: body().replace("改页面：不改\n", "") });
  await look(unsaid, {}, 5, 10 * MINUTE); assert.match((await shown(unsaid)).why!, /没写清改不改页面/); assert.equal((await task(unsaid.taskId)).task, null);
  await look(unsaid, { body: body() }); assert.equal((await task(unsaid.taskId)).task!.state, "in_progress");
});

// The last one may not write Tasks, and is a person all the same.
for (const [who, speaker] of [["another person", "colleague"], ["the owner", "owner"], ["a person who may only speak", "visitor"]] as const)
  test(`what the service says would be said by ${who}: nothing is registered and not a word is said in the Session`, async () => {
    const all = async () => (await pool.query("SELECT message_id FROM session_message WHERE project_id=$1 AND session_id=$2", [projectId, one.sessionId])).rowCount;
    // Its description lacks lines: asking for them comes first.
    const one = await opened({ body: "改了导出。" }), before = await all(); state.speaker = speaker;
    try {
      const at = await look(one, {}, 3); assert.equal(at.step, "not_registered"); assert.match(at.why!, /配置里的发话身份是真人或者项目所有者[^]*请配成一个智能体/);
      assert.deepEqual([(await task(one.taskId)).task, await all(), ran, said, told], [null, before, [], [], []]);
    } finally { state.speaker = "notices"; }
    await look(one); assert.match((await queued(one))[0].content, /还缺/);
  });

test("what cannot be registered yet says why to the owner, does nothing, and is registered once that is gone", async () => {
  const one = await opened();
  const refusals: Array<[RegExp, Partial<PullRequestDetails>, Partial<typeof state>]> = [
    [/草稿/, { isDraft: true }, {}], [/不是合进 main 的，是合进 other 的/, { base: "other" }, {}],
    [/这个 PR 改了页面/, { body: body().replace("不改", "改") }, {}], [/动了页面文件（apps\/x\/A\.tsx 等 2 个）/, { files: ["apps/x/A.tsx", "b.ts", "c.css"] }, {}],
    [/看不全有没有动页面/, { allFiles: false }, {}], [/有 0 个对得上/, {}, { mirrors: 0 }], [/有 2 个对得上/, {}, { mirrors: 2 }],
    [/试的人就是做的人/, {}, { acceptor: "receiver" }], [/试的人不对/, {}, { acceptor: "nobody" }], [/试的人不对/, {}, { acceptor: "owner" }], [/试的人不对/, {}, { acceptor: "reader" }],
    [/现在收不到活：没开/, {}, { unreachable: "没开" }], [/没有配组长/, {}, { leader: null }],
    [/收话身份是真人或者项目所有者/, {}, { receiver: "colleague" }], [/组长是真人或者项目所有者/, {}, { leader: "owner" }], [/组长是真人或者项目所有者/, {}, { leader: "colleague" }], [/组长是真人或者项目所有者/, {}, { owner: "lead" }], [/动了页面文件（apps\/desktop\/src\/renderer\/words\.ts）/, { files: ["a.ts", "apps/desktop/src/renderer/words.ts"] }, {}], [/动了页面文件（logo\.svg）/, { files: ["logo.svg"] }, {}] ];
  const good = { ...says.get(one.number)! }, usual = { ...state };
  for (const [why, over, turned] of refusals) {
    Object.assign(state, turned);
    const at = await look(one, { ...good, ...over });
    assert.deepEqual([at.step, at.taskId], ["not_registered", null], String(why)); assert.match(at.why!, why);
    Object.assign(state, usual);
  }
  assert.deepEqual([(await task(one.taskId)).task, ran, said, told], [null, [], [], []]);
  // Its checks were seen passed often enough meanwhile.
  assert.equal((await look(one, good)).step, "trying"); assert.equal((await task(one.taskId)).task!.state, "in_progress");
  // Registered already, and then the one who hands in, or speaks, is made a person or the owner: nothing is done under that name.
  for (const turned of [{ receiver: "colleague" }, { owner: "receiver" }, { speaker: "colleague" }]) {
    const later = await opened({ checks: [check("unit", "pending")] }); assert.equal((await look(later)).step, "checks_running");
    Object.assign(state, turned);
    try { const at = await look(later, { checks: green }, 3); assert.equal(at.step, "leader"); assert.match(at.why!, "speaker" in turned ? /发话身份是真人或者项目所有者/ : /收话身份是真人或者项目所有者/); assert.equal((await deliveries(later)).length, 0); }
    finally { Object.assign(state, usual); }
    assert.equal((await look(later)).step, "trying");
  }
});

test("a failed check or a conflict that was heard and nothing pushed for it: said once more, then the Leader's, and still goes on by itself once it is gone", async () => {
  for (const [over, first, second, words] of [[{ checks: [check("unit", "failure"), check("lint", "success")] }, /的检查没过（提交/, /没有新的提交，检查还是没过[^]*unit/, /检查没过/],
    [{ mergeable: false }, /和主线冲突了/, /没有新的提交，和主线还是冲突/, /和主线冲突/]] as const) {
    const one = await opened({ ...over, checks: "checks" in over ? [...over.checks] : green }); let at = await look(one, {}, 2); const { step } = at;
    assert.ok(["checks_failed", "conflict"].includes(step)); assert.equal((await heard(one)).length, 1); assert.match((await heard(one))[0]!, first);
    // Still at it, for as long as it takes: nothing more is said. What it pushed as its Turn ended may not have been read at the look that sees it over.
    await turnsAre(one, "processing"); await look(one, {}, 4, 20 * MINUTE); assert.equal((await heard(one)).length, 1);
    await turnsAre(one, "completed_without_reply"); await look(one); assert.equal((await heard(one)).length, 1);
    at = await look(one, {}, 2); assert.deepEqual([at.step, (await heard(one)).length, told.length], [step, 2, 0]); assert.match((await heard(one))[1]!, second); assert.match((await heard(one))[1]!, /要是觉得不用改，把为什么写成 PR 上的一条评论/);
    assert.match(await nextAction(one), /一个会话在做/);
    await turnsOver(one); at = await look(one, {}, 3); assert.deepEqual([at.step, (await heard(one)).length, told.length], ["leader", 2, 1]);
    assert.match(at.why!, /说了两次，没有推新的提交/); assert.match(told[0]!.words, words); assert.match(told[0]!.words, /PR 的评论里[^]*task\.reopen/); assert.match(await nextAction(one), /接着做不下去，原因由服务发给统筹/);
    restart(); await look(one, {}, 4); assert.deepEqual([(await heard(one)).length, told.length], [2, 1]);
    // The Leader's new way is said to it; nothing pushed for that either is the Leader's again.
    await apply("lead", { type: "task.reopen", taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, reason: "先把测试改对" });
    await look(one, {}, 2); assert.match((await heard(one))[2]!, /换个做法[^]*先把测试改对/); assert.equal(told.length, 1);
    await turnsOver(one); at = await look(one, {}, 3); assert.deepEqual([at.step, (await heard(one)).length, told.length], ["leader", 3, 2]);
    assert.match(told[1]!.words, /上次写的新做法它听过了/);
    // Another new way that nobody takes up: he is told that, and not that nothing came of it; that he is told once it was heard.
    await apply("lead", { type: "task.reopen", taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, reason: "拆成两个 PR" });
    at = await look(one, {}, 4, 10 * MINUTE); assert.deepEqual([at.step, (await heard(one)).length, told.length], ["leader", 4, 3]); assert.match(at.why!, /排了半小时还没轮到/); assert.match(told[2]!.words, /没轮到[^]*拆成两个 PR/);
    await turnsOver(one); at = await look(one, {}, 3); assert.deepEqual([at.step, (await heard(one)).length, told.length], ["leader", 4, 4]); assert.match(at.why!, /说了两次，没有推新的提交/); await look(one, {}, 3); assert.equal(told.length, 4);
    // Whether it merges is being worked out again: nothing has moved, and he is reminded on the day it was to be.
    const before = await written(one); await look(one, { mergeable: null }, 2, 10 * MINUTE); restart(); await look(one, {}, 1, 10 * MINUTE);
    await look(one, { mergeable: !("mergeable" in over) }, 2); assert.deepEqual([await written(one), told.length], [before, 4]);
    // The Turn that was to hear his new way failed: that it heard it is not said.
    await apply("lead", { type: "task.reopen", taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, reason: "换个库" });
    await look(one); await turnsAre(one, "processing", "failed"); await look(one, {}, 3); assert.equal(told.length, 5); assert.match(told[4]!.words, /那一轮没跑成，它可能没听到/); assert.doesNotMatch(told[4]!.words, /它听过了/);
    // The same commit: the check was run again, or what it was in conflict with is gone.
    at = await look(one, { checks: green, mergeable: true }, 2); assert.deepEqual([at.step, (await deliveries(one)).length, told.length], ["trying", 1, 5]);
  }
});

test("the Leader has it, and another Session has the pull request by then: the one that is over says to look there, not that nobody was told", async () => {
  const one = await opened(); await look(one, {}, 3);
  for (let n = 1; n <= 3; n++) { await answer(one, "failed"); await look(one); await turnsOver(one); if (n < 3) await look(one, { headRefOid: sha() }, 2); }
  const two = await opened({}, one.number); await ended(one); await look(two, {}, 2);
  assert.match((await shown(two)).why!, /3 次没过，要换个做法。已经告诉组长。$/); assert.match((await shown(one)).why!, /3 次没过，要换个做法。由这个 PR 的另一个会话接着/);
  // The same for what could not be looked at twice.
  const first = await opened(); await look(first, {}, 3); await answer(first, "unseen"); await look(first); await answer(first, "unseen");
  const next = await opened({}, first.number); await ended(first); await look(next, {}, 2);
  assert.match((await shown(next)).why!, /看了两次，还是没看成。已经告诉组长。$/); assert.match((await shown(first)).why!, /看了两次，还有没看成的。由这个 PR 的另一个会话接着/);
});

test("it waits for the Leader: that he was told is said once he was, not when there is nobody to tell, and since when it waits stays", async () => {
  const one = await opened(), pages = { files: ["apps/x/A.tsx"] }; await look(one);
  try {
    state.hears = "never"; const nobody = await look(one, pages, 2); assert.equal(nobody.step, "leader"); assert.match(nobody.why!, /后来动了/); assert.ok(nobody.since);
    state.hears = "later"; assert.deepEqual(await look(one, {}, 2), nobody);
    state.hears = "told"; assert.deepEqual(await look(one, {}, 2), { ...nobody, why: `${nobody.why}已经告诉组长。` });
  } finally { state.hears = "told"; }
  // None of the service's identities can be used, or the Leader himself cancelled it: of that nobody was told, whatever he was told before.
  state.speaker = "owner"; try { const no = await look(one); assert.equal(no.step, "leader"); assert.match(no.why!, /发话身份/); assert.doesNotMatch(no.why!, /已经告诉/); } finally { state.speaker = "notices"; }
  await look(one);
  await apply("lead", { type: "task.cancel", taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, reason: "不做了" });
  let at = await shown(one); assert.match(at.why!, /后来动了/); at = await look(one); assert.deepEqual([at.step, at.why], ["leader", "任务取消了，要接着做得由组长重开。"]);
});

test("nothing was pushed for what was said twice, but the Session is at something else by then: the Leader is told once that is over too, and only of what is so then", async () => {
  // A failed check, a conflict, what did not hold when it was tried, and the Leader's new way of doing it.
  for (const about of ["checks", "conflict", "back", "approach"] as const) {
    const wrong = about === "checks" ? { checks: [check("unit", "failure")] } : { mergeable: about !== "conflict" }, one = await opened(wrong);
    if (about === "back" || about === "approach") { await look(one, {}, 3); await answer(one, "failed"); }
    if (about === "approach") await apply("lead", { type: "task.reopen", taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, reason: "用现成的函数" });
    await look(one, {}, 2); await turnsOver(one); await look(one, {}, 4); assert.equal((await heard(one)).length, 2, about); await turnsOver(one);
    let over = await atSomethingElse(one), at = await look(one, {}, 4, 20 * MINUTE); assert.notEqual(at.step, "leader", about); assert.equal(told.length, 0, about); assert.match(await nextAction(one), about === "back" ? /会话在改/ : /一个会话在做/);
    // What it pushed as that ended may not have been read at the look that sees it over.
    await over(); at = await look(one); assert.notEqual(at.step, "leader", about); assert.equal(told.length, 0, about);
    at = await look(one); assert.deepEqual([at.step, told.length], ["leader", 1], about); assert.match(at.why!, /说了两次，没有推新的提交/);
    // He knows by now: what it is at after that takes nothing back.
    const before = await written(one); over = await atSomethingElse(one); assert.deepEqual([await look(one, {}, 3), await written(one)], [at, before], about);
    // Whether he does cannot be read for once: the work list keeps what it says.
    state.lookupFails = true; try { await look(one); assert.deepEqual(await written(one), before, about); } finally { state.lookupFails = false; }
    // Nor does a restart meanwhile, or a look at which it is not known how the checks or the main line stand; and he is not told again.
    restart(); let still = await look(one, {}, 4); assert.deepEqual([still.step, still.why, await written(one), told.length], ["leader", at.why, before, 1], about);
    if (about === "conflict") await look(one, { mergeable: null }); if (about === "checks") await look(one, { checks: [check("unit", "pending")] });
    still = await look(one, wrong); assert.deepEqual([still.step, still.why, told.length], ["leader", at.why, 1], about); assert.match(await nextAction(one), /接着做不下去/);
    await over(); at = await look(one, { checks: green, mergeable: true, headRefOid: sha() }, 3); assert.deepEqual([at.step, told.length], ["trying", 1], about);
  }
  // At something else already when it is first seen that it heard, and over with that by the next look: that one may have come too early for what it pushed.
  const quick = await opened({ checks: [check("unit", "failure")] }); await look(quick, {}, 2); await turnsOver(quick); await look(quick, {}, 3); await turnsOver(quick);
  const over = await atSomethingElse(quick); await look(quick); await over(); assert.deepEqual([(await look(quick)).step, told.length], ["checks_failed", 0]); assert.deepEqual([(await look(quick)).step, told.length], ["leader", 1]);
  // Nobody knows whether it is at anything: not waited for.
  const lost = await opened({ checks: [check("unit", "failure")] }); await look(lost, {}, 2); await turnsOver(lost); await look(lost, {}, 3); await turnsOver(lost); await atSomethingElse(lost, "unknown");
  assert.deepEqual([(await look(lost, {}, 2)).step, told.length], ["leader", 1]);
});

test("five commits on end whose checks fail: the Session is not told of the fifth, the Leader is; one that passes, or his new way, begins the count anew", async () => {
  const bad = (name: string) => ({ headRefOid: sha(), mergeable: true, checks: [check(name, "failure")] }), one = await opened(bad("first"));
  await look(one, {}, 2); for (const name of ["second", "third"]) await look(one, bad(name), 2);
  // A conflict is none of the five, and neither is one that has not run to its end; the same commit again is the same one.
  await look(one, { ...bad("in conflict"), mergeable: false }, 2); await look(one, { ...bad("half"), checks: [check("half", "failure"), check("late", "pending")] }, 2);
  let at = await look(one, bad("fourth"), 3); assert.deepEqual([at.step, (await heard(one)).length, told.length], ["checks_failed", 5, 0]);
  at = await look(one, bad("fifth"), 2); assert.deepEqual([at.step, (await heard(one)).length, told.length], ["leader", 5, 1]); assert.match(at.why!, /连着 5 个提交检查都没过/);
  assert.match(told[0]!.words, /连着 5 个提交检查都没过[^]*first[^]*second[^]*third[^]*fourth[^]*fifth[^]*task\.reopen/); assert.doesNotMatch(told[0]!.words, /half|in conflict/); assert.match(await nextAction(one), /接着做不下去/);
  at = await look(one, bad("sixth"), 2); assert.deepEqual([at.step, (await heard(one)).length, told.length], ["leader", 5, 1]);
  // Left alone is left alone, with a conflict on top of it, too.
  at = await look(one, { mergeable: false }, 3); assert.deepEqual([at.step, (await heard(one)).length, told.length], ["leader", 5, 1]); assert.match(await nextAction(one), /接着做不下去/);
  await apply("lead", { type: "task.reopen", taskId: one.taskId, expectedVersion: (await task(one.taskId)).task!.version, reason: "先在本机跑通再推" });
  await look(one); await turnsOver(one); at = await look(one, bad("seventh"), 3); let words = await heard(one); assert.equal(words.length, 7); assert.match(words[5]!, /先在本机跑通再推/); assert.match(words[6]!, /检查没过[^]*seventh/); assert.equal(told.length, 1);
  // All passed at one of them, though it was no more than a draft then: the count begins anew, and another five are another word to the Leader. Seen once it is not
  // known to have passed: other checks may only have begun after that look, and these fail.
  for (const name of ["a", "b"]) await look(one, bad(name)); await look(one, { checks: green, headRefOid: sha(), isDraft: true }, 2); for (const name of ["c", "d"]) await look(one, { ...bad(name), isDraft: false });
  const late = sha(); await look(one, { checks: green, headRefOid: late }); await look(one, { ...bad("e"), headRefOid: late }); at = await look(one, bad("f"));
  assert.deepEqual([at.step, told.length, (await heard(one)).length], ["checks_failed", 1, 13]); at = await look(one, bad("g"), 2); assert.deepEqual([at.step, told.length, (await heard(one)).length], ["leader", 2, 13]);
  // What passes is handed in all the same.
  at = await look(one, { checks: green, headRefOid: sha() }, 2); words = await heard(one); assert.deepEqual([at.step, (await deliveries(one)).length, words.length], ["trying", 1, 13]);
});

test("a failed check and a conflict are said to the Session, once for each commit, and not while others still run", async () => {
  const failing = [check("unit", "failure"), check("docs", "cancelled"), check("lint", "success")], one = await opened({ checks: [...failing, check("browser", "pending")] });
  let at = await look(one, {}, 2);
  assert.equal(at.step, "checks_failed"); assert.match(at.why!, /没过的：unit、docs。/); assert.equal((await queued(one)).length, 0);
  await look(one, { checks: failing }, 2); restart(); await look(one, {}, 2);
  assert.equal((await queued(one)).length, 1); assert.match((await queued(one))[0].content, /检查没过（提交 [0-9a-f]{8}）：unit、docs。/);
  at = await look(one, { headRefOid: sha() }, 2); assert.equal((await queued(one)).length, 2, "another commit that failed");
  at = await look(one, { mergeable: false, checks: green }, 3);
  assert.equal(at.step, "conflict"); assert.equal((await queued(one)).length, 3); assert.match((await queued(one))[2].content, /和主线冲突了/);
  at = await look(one, { mergeable: null }, 3); assert.equal((await deliveries(one)).length, 0, "handed in before it was known whether it can be merged");
  at = await look(one, { mergeable: true, checks: [] }, 3); assert.deepEqual([at.step, at.why], ["checks_running", "PR 上还没有检查。"]); assert.equal((await deliveries(one)).length, 0);
  assert.equal((await look(one, { checks: green }, 2)).step, "trying"); assert.equal(told.length, 0);

  // What the service said still waits when the owner ends the Session: it goes with the owner's own words, or the Session would never be over.
  const busy = await opened(); await look(busy, { checks: failing }, 2);
  const seen = await service.ending(owner, projectId, busy.id); assert.ok(seen.unsent.some(word => word.text.startsWith(`PR #${busy.number} 的检查没过`)));
  await service.end(owner, projectId, busy.id, { operationId: randomUUID(), expectedVersion: (await service.get(owner, projectId, busy.id)).version, expectedTree: seen.tree, how: "discard", dropUnsent: seen.unsent.map(word => word.messageId) });
  await service.kick(projectId, busy.id); assert.deepEqual((await queued(busy)).map(row => row.state), ["cancelled"]);
  await pool.query("UPDATE runtime_session SET state='closed',close_verified_at=now(),version=version+1 WHERE project_id=$1 AND session_id=$2 AND state='closing'", [projectId, busy.sessionId]);
  await service.kick(projectId, busy.id); assert.equal((await service.get(owner, projectId, busy.id)).state, "ended");
  // And another one goes on with what was taken back, as with what was heard and not done.
  await look(busy, {}, 3); assert.deepEqual([(await sessionsOf(busy)).length, told], [2, []]);
  const idle = await opened({ mergeable: false }); await look(idle, {}, 2); await turnsOver(idle); await look(idle, {}, 2); assert.equal((await sessionsOf(idle)).length, 1);
  await ended(idle); await look(idle, {}, 3); assert.deepEqual([(await sessionsOf(idle)).length, told], [2, []]);

  // Ended while its worktree still has the branch: nobody can go on there, and the Leader is told. With the branch free, another goes on.
  const over = await opened(); await look(over);
  await pool.query("UPDATE own_session SET state='ended',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, over.id]);
  at = await look(over, { checks: failing }, 2, 60 * MINUTE);
  assert.equal(at.step, "leader"); assert.match(at.why!, /没有人接着改/); assert.deepEqual([told.length, (await queued(over)).length], [1, 0]);
  git(repository, "worktree", "remove", "--force", (await liveOwnSessions(pool)).find(item => item.id === over.id)!.cwd);
  at = await look(over, {}, 1, 60 * MINUTE); assert.equal(at.step, "checks_failed");
  assert.equal((await service.list(owner, projectId)).filter(value => value.pullRequest?.number === over.number).length, 2);
});

test("closed without being merged: the Task is cancelled before that is written, and reopened with the pull request", async () => {
  const one = await opened(); await look(one);
  // Nobody can cancel it now: the pull request stays recorded as open, so that it is looked at again.
  state.leader = null;
  try { await look(one, { state: "closed" }); assert.deepEqual([(await task(one.taskId)).task!.state, await recordedState(one)], ["in_progress", "open"]); } finally { state.leader = "lead"; }
  let at = await look(one, { state: "closed" });
  assert.deepEqual([at.step, (await task(one.taskId)).task!.state, await recordedState(one)], ["closed", "cancelled", "closed"]);
  at = await look(one, { state: "open" }, 2, 10 * MINUTE);
  assert.deepEqual([(await task(one.taskId)).task!.state, await recordedState(one), at.step], ["in_progress", "open", "trying"]);
  // What the Leader cancelled stays cancelled.
  const { version } = (await task(one.taskId)).task!;
  await apply("lead", { type: "task.cancel", taskId: one.taskId, expectedVersion: version, reason: "不做了" });
  at = await look(one, {}, 3); assert.deepEqual([(await task(one.taskId)).task!.state, at.step], ["cancelled", "leader"]);
  await look(one, { state: "closed" }); assert.equal(await recordedState(one), "closed");
  // Closed, and merged after all before it was looked at again.
  const back = await opened(); await look(back); await look(back, { state: "closed" }); assert.equal((await task(back.taskId)).task!.state, "cancelled"); told.length = 0;
  at = await look(back, { state: "merged", mergedAt: now() }, 1, 10 * MINUTE);
  assert.deepEqual([(await task(back.taskId)).task!.state, at.step, at.why, told.length, await recordedState(back)], ["todo", "to_install", "没等试完就合了。", 1, "merged"], "open again, and the Leader decides");
  // So does one that had been tried through: opened again, the Task is a new one to be handed in, and nobody hands it in any more.
  const right = await opened(); await look(right, {}, 2); await answer(right, "used"); assert.equal((await look(right)).step, "to_merge"); await look(right, { state: "closed" }); told.length = 0;
  at = await look(right, { state: "merged", mergedAt: now() }, 1, 10 * MINUTE);
  assert.deepEqual([(await task(right.taskId)).task!.state, at.step, at.why, told.length, await recordedState(right)], ["todo", "to_install", "试过以后任务重开或者改过，那一次不算数了。", 1, "merged"]);
  // Cancelling is refused: it is looked at until the Leader has heard of it, for afterwards nobody looks.
  const stuck = await opened(), held = workDeps.execute; await look(stuck);
  workDeps.execute = async (principal, command) => command.type === "task.cancel" ? { status: "rejected", operationId: command.operationId, code: "FORBIDDEN", message: "不许" } as CommandResult : held(principal, command);
  state.hears = "later";
  try {
    await look(stuck, { state: "closed" }, 2); assert.deepEqual([await recordedState(stuck), told.length], ["open", 0]);
    state.hears = "told"; await look(stuck); assert.deepEqual([await recordedState(stuck), told.length], ["closed", 1]); assert.match(told[0]!.words, /取消被拒[^]*请你来取消/);
  } finally { workDeps.execute = held; state.hears = "told"; }
  // Closed before it was ever registered.
  const early = await opened({ state: "closed" }); ran.length = 0;
  at = await look(early); assert.deepEqual([at.step, at.taskId, ran, await recordedState(early)], ["closed", null, [], "closed"]);
});

test("merged before it was tried through: the Leader is told once, and the Task stays", async () => {
  const one = await opened(); await look(one, {}, 3);
  const at = await look(one, { state: "merged", mergedAt: now() });
  assert.deepEqual([at.step, at.why, (await task(one.taskId)).task!.state], ["to_install", "没等试完就合了。", "in_progress"]);
  assert.equal(told.length, 1); assert.match(told[0]!.words, /没等试完就合了/);
  // Tried, and then something else was merged than what was tried; with the main line alone taken in it is what was tried.
  for (const only of [false, true]) {
    const two = await opened(); await look(two, {}, 2); await answer(two, "used"); assert.equal((await look(two)).step, "to_merge");
    const from = says.get(two.number)!.headRefOid!, to = sha(), mergeCommit = sha(); if (only) onlyMain.add(`${from}>${to}@${mergeCommit}`);
    const merged = await look(two, { state: "merged", mergedAt: now(), headRefOid: to, mergeCommit });
    assert.deepEqual([merged.step, merged.why, told.length], ["to_install", only ? null : "试过以后又推了新的，新的没试就合了。", only ? 0 : 1]);
  }
  // What was found while it was open is asked again: by then the main line can have what came in with it. Not known as which commit it was merged: not taken for tried.
  for (const mergeCommit of [sha(), null]) {
    const three = await opened(); await look(three, {}, 2); await answer(three, "used"); await look(three);
    const from = says.get(three.number)!.headRefOid!, to = sha(); onlyMain.add(`${from}>${to}`);
    assert.equal((await look(three, { headRefOid: to })).step, "to_merge");
    assert.deepEqual([(await look(three, { state: "merged", mergedAt: now(), mergeCommit })).why, told.length], ["试过以后又推了新的，新的没试就合了。", 1]);
  }
  // The Leader cannot be told yet: it is not written that it was merged, and so it is looked at again.
  const late = await opened(); await look(late, {}, 3); state.hears = "later";
  try { await look(late, { state: "merged", mergedAt: now() }); assert.deepEqual([await recordedState(late), told.length], ["open", 0]); } finally { state.hears = "told"; }
  await look(late); assert.deepEqual([await recordedState(late), told.length], ["merged", 1]);
  const never = await opened({ state: "merged", mergedAt: now() });
  // Nothing is left to be said of it: it is shown as the pull request it is, like every one from before who tries was named.
  assert.deepEqual([await look(never), await recordedState(never), ran], [undefined, "merged", []]);
});

test("merged and not handed in: once the Leader was told, nobody is said to be at it any more, on the work list and on the goal map", async () => {
  const merged = () => ({ state: "merged" as const, mergedAt: now() });
  const working = async (one: Opened) => (await readGoalMap(pool, projectId, owner)).tasks.find(item => item.id === one.taskId)!.working;
  const said = async (one: Opened) => { const { version, actionTaken, waitingOn } = await written(one); return { version, words: actionTaken, waitsFor: waitingOn?.kind, next: await nextAction(one), working: await working(one) }; };

  // Not told yet: what stands there stays, and it is looked at again.
  const never = await opened({ checks: [check("unit", "pending")] }); await look(never);
  const before = await said(never);
  assert.deepEqual([before.words, before.waitsFor, before.next, before.working], [ownSessionIsDoingIt, "session", "一个会话在做，等它交付；不用再派人", true]);
  state.hears = "later";
  try { await look(never, merged(), 2); assert.deepEqual([await said(never), await recordedState(never), told.length], [before, "open", 0]); } finally { state.hears = "told"; }
  // Somebody else wrote to the Task just then: it is done at the next look, and he is not told twice.
  const held = workDeps.execute; let lost = 0;
  workDeps.execute = async (principal, command) => { if (!lost && command.type === "task.attention.followUp.set") { lost++; return { status: "rejected", operationId: command.operationId, code: "VERSION_CONFLICT", message: "changed" } as CommandResult; } return held(principal, command); };
  try { await look(never); assert.deepEqual([lost, await said(never), await recordedState(never), told.length], [1, before, "open", 1]); } finally { workDeps.execute = held; }
  await look(never);
  const after = { version: before.version + 1, words: ownSessionWasMerged, waitsFor: "leader", next: "PR 已经合了，任务还没交付好，等统筹收", working: false };
  assert.deepEqual([await said(never), await recordedState(never), told.length, (await task(never.taskId)).task!.state], [after, "merged", 1, "in_progress"]);
  assert.match(told[0]!.words, /没等试完就合了。任务还开着，请定怎么收/);

  // Sent back, and merged before it was handed in again; whether the Session was at it, or was stuck and the Leader had it.
  for (const stuck of [false, true]) {
    const back = await opened(); await look(back, {}, 3); await answer(back, "failed"); await look(back);
    if (stuck) { await turnsOver(back); await look(back, {}, 3); await turnsOver(back); await look(back, {}, 3); }
    const was = await said(back); assert.deepEqual([was.words, was.working], stuck ? [ownSessionIsStuck, false] : [ownSessionIsDoingIt, true]);
    await look(back, merged()); const is = await said(back);
    assert.deepEqual([is.words, is.waitsFor, is.working, await recordedState(back)], [ownSessionWasMerged, "leader", false, "merged"]);
    assert.match(is.next, /不需要再验收；PR 已经合了，任务还没交付好，等统筹收$/);
  }

  // What an earlier service had written of it, calling the Leader by another name, are the service's own words too.
  const from = await opened({ checks: [check("unit", "pending")] }); await look(from); const { task: earlier } = await task(from.taskId);
  await apply("lead", { type: "task.attention.followUp.set", taskId: from.taskId, expectedTaskVersion: earlier!.version, expectedTaskRevisionId: earlier!.currentRevisionId, expectedVersion: (await written(from)).version,
    waitingOn: { kind: "leader", id: null }, decision: "waiting", actionTaken: "会话接着做不下去，原因由服务发给组长，等组长定。", evidenceRef: null, nextCheckAt: new Date(clock() + 86_400_000).toISOString(), releaseHandoff: null, reason: "记一笔" });
  assert.deepEqual([(await said(from)).next, (await said(from)).working], ["会话接着做不下去，原因由服务发给统筹：等统筹定换什么做法，或者取消", false]);
  await look(from, merged()); assert.deepEqual([(await said(from)).words, await recordedState(from)], [ownSessionWasMerged, "merged"]);

  // That the Session is at it was once said of every Task: it still counts, and it is not written over.
  const once = await opened({ checks: [check("unit", "pending")] }); await look(once); const { task: at } = await task(once.taskId);
  await apply("lead", { type: "task.attention.followUp.set", taskId: once.taskId, expectedTaskVersion: at!.version, expectedTaskRevisionId: at!.currentRevisionId, expectedVersion: (await written(once)).version,
    waitingOn: { kind: "session", id: null }, decision: "waiting", actionTaken: "做的人是使用者自己开的会话，不用派人：检查过了由服务交付，再派给写明的验收人。", evidenceRef: null, nextCheckAt: new Date(clock() + 86_400_000).toISOString(), releaseHandoff: null, reason: "记一笔" });
  const stood = await said(once); assert.deepEqual([stood.next, stood.working], ["一个会话在做，等它交付；不用再派人", true]);
  await look(once, {}, 2); assert.deepEqual(await said(once), stood);

  // What the Leader wrote there himself is his.
  const his = await opened({ checks: [check("unit", "pending")] }); await look(his); const { task: it } = await task(his.taskId);
  await apply("lead", { type: "task.attention.followUp.set", taskId: his.taskId, expectedTaskVersion: it!.version, expectedTaskRevisionId: it!.currentRevisionId, expectedVersion: (await written(his)).version,
    waitingOn: { kind: "user", id: null }, decision: "waiting", actionTaken: "先放一放", evidenceRef: null, nextCheckAt: new Date(clock() + 86_400_000).toISOString(), releaseHandoff: null, reason: "记一笔" });
  const own = await said(his), left = async (one: Opened) => (await readLeaderWorkTask(pool, projectId, one.taskId, now()))!.ownSessionLeft; assert.equal(await left(his), null);
  await look(his, merged()); assert.deepEqual([await said(his), await recordedState(his), told.length], [{ ...own, next: "PR 已经合了，任务还没交付好，等统筹收；跟进里写的：先放一放" }, "merged", 1]);
  // That it was merged the Session's own record says, but not since when: the service never wrote it on the Task. No other wording of the Task changes it.
  assert.deepEqual(await left(his), { why: "merged", at: null });
  const reworded = (await task(his.taskId)).task!; await apply("lead", { type: "task.update", taskId: his.taskId, expectedVersion: reworded.version, title: "换个题目", content: reworded.content, owner: reworded.owner, reason: "改字" });
  assert.deepEqual([await left(his), await working(his)], [{ why: "merged", at: null }, false]);
  // The Session has gone on to another pull request: of this one its record says nothing any more, what the service wrote does.
  const since = (await left(never))!; assert.ok(since.at); await pool.query("UPDATE own_session SET pull_request_number=pull_request_number+100000,pull_request_url=pull_request_url||'00000',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, never.id]);
  await apply("lead", { type: "task.attention.followUp.set", taskId: never.taskId, expectedTaskVersion: (await task(never.taskId)).task!.version, expectedTaskRevisionId: (await task(never.taskId)).task!.currentRevisionId, expectedVersion: (await written(never)).version,
    waitingOn: { kind: "leader", id: null }, decision: "waiting", actionTaken: "我来收", evidenceRef: null, nextCheckAt: new Date(clock() + 86_400_000).toISOString(), releaseHandoff: null, reason: "记一笔" });
  assert.deepEqual(await left(never), since);

  // Nobody can ever be told: it is not looked at again, so what stands there is put right all the same.
  const alone = await opened({ checks: [check("unit", "pending")] }); await look(alone); state.hears = "never";
  try { await look(alone, merged()); assert.deepEqual([(await said(alone)).words, await recordedState(alone), told.length], [ownSessionWasMerged, "merged", 0]); } finally { state.hears = "told"; }

  // Handed in, tried or not: as it was.
  for (const tried of [false, true]) {
    const handed = await opened(); await look(handed, {}, 3); if (tried) { await answer(handed, "used"); await look(handed); }
    const stands = await said(handed); assert.equal(stands.working, false);
    await look(handed, merged()); assert.deepEqual([await said(handed), await recordedState(handed), told.length], [stands, "merged", tried ? 0 : 1]);
  }
});

test("a Task that handed the same pull request in already is shown and left alone", async () => {
  const taskId = randomUUID(), one = await opened({ checks: [check("unit", "failure")] });
  await apply("lead", { type: "task.create", taskId, title: "派出去的", content: "照着做。", owner: one.roleId, taskSize: "small", completionBoundary: "used", affectsInterface: false, consumer: "tester",
    method: "method-change-software", acceptanceItems: [{ how: "看", expect: "有" }], noStageReason: "测试" });
  await apply("lead", { type: "task.start", taskId, expectedVersion: 1, reason: "开工" });
  await apply("receiver", { type: "delivery.record", taskId, expectedVersion: 2, artifactRef: `${one.address}/files`, artifactRevision: says.get(one.number)!.headRefOid!, contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "跑过", reason: "交" });
  ran.length = 0;
  const at = await look(one, {}, 3);
  assert.equal(at.taskId, taskId); assert.deepEqual([(await task(one.taskId)).task, ran, said, told, await queued(one)], [null, [], [], [], []]);
  await look(one, { state: "closed" }); assert.equal((await task(taskId)).task!.state, "in_progress"); assert.deepEqual(ran, []);
  // Closed as delivered says nothing of its use: the pull request is still open, and its checks are what they are.
  const handed = randomUUID(), third = await opened({ checks: [check("unit", "failure")] });
  await apply("lead", { type: "task.create", taskId: handed, title: "手登的", content: "照着做。", owner: third.roleId, taskSize: "small", completionBoundary: "delivered", affectsInterface: false, consumer: "tester",
    acceptanceItems: [{ how: "看", expect: "有" }], noStageReason: "测试" });
  await apply("lead", { type: "task.start", taskId: handed, expectedVersion: 1, reason: "开工" });
  await apply("receiver", { type: "delivery.record", taskId: handed, expectedVersion: 2, artifactRef: third.address, artifactRevision: says.get(third.number)!.headRefOid!, contentHash: "c".repeat(64), technicalResult: "passed", technicalEvidence: "跑过", reason: "交" });
  await answer({ ...third, taskId: handed }, "used"); const last = await task(handed); await apply("lead", { type: "task.close", taskId: handed, expectedVersion: last.task!.version, deliveryId: last.deliveries.at(-1)!.id, acceptanceResult: "met", acceptanceEvidence: "看过", reason: "收了" });
  const theirsNow = await look(third); assert.deepEqual([(await task(handed)).task!.state, theirsNow.taskId, theirsNow.step], ["done", handed, "checks_failed"]);
  // Another pull request whose number begins the same, or is in another repository, is not that one.
  const other = await opened({}, one.number * 10); assert.equal((await shown(other)).taskId, null);
  const same = await opened(), theirs = randomUUID();
  await apply("lead", { type: "task.create", taskId: theirs, title: "别的仓库的", content: "照着做。", owner: one.roleId, taskSize: "small", completionBoundary: "used", affectsInterface: false, consumer: "tester",
    method: "method-change-software", acceptanceItems: [{ how: "看", expect: "有" }], noStageReason: "测试" });
  await apply("lead", { type: "task.start", taskId: theirs, expectedVersion: 1, reason: "开工" });
  await apply("receiver", { type: "delivery.record", taskId: theirs, expectedVersion: 2, artifactRef: same.address.replace("/o/r/", "/o/other/"), artifactRevision: sha(), contentHash: "b".repeat(64), technicalResult: "passed", technicalEvidence: "跑过", reason: "交" });
  assert.equal((await look(same)).taskId, same.taskId);
});

test("a refused step is shown, said to the Leader once, and tried again later and later", async () => {
  state.method = false;
  const one = await opened();
  let at = await look(one);
  assert.equal(at.step, "not_registered"); assert.match(at.why!, /登记被拒/); assert.equal(told.length, 1); assert.match(told[0]!.words, /原因去掉以后，服务会自己再试/);
  const tried = () => ran.filter(type => type === "task.create").length;
  const count = tried(); await look(one, {}, 60);
  assert.ok(tried() - count >= 2 && tried() - count <= 3, `${tried() - count} tries in an hour`); assert.equal(told.length, 1);
  state.method = true;
  at = await look(one, {}, 8, 10 * MINUTE); assert.equal((await task(one.taskId)).task!.state, "in_progress");
  // Refused often, put right, and the service comes up again: what was refused before does not answer for what is asked now.
  state.method = false; const two = await opened();
  try { await look(two, {}, 12, 40 * MINUTE); assert.equal((await task(two.taskId)).task, null); } finally { state.method = true; }
  restart(); await look(two); assert.equal((await task(two.taskId)).task!.state, "in_progress");
});

test("what anybody else wrote on a Task of a Session it waits for is not taken for the service's own words", async () => {
  const one = await opened(), taskId = randomUUID(), follow = async (words: string) => { const { task: it } = await task(taskId);
    const before = await uow.transaction(projectId, async tx => tx.attention?.getFollowUp(taskId));
    await apply("lead", { type: "task.attention.followUp.set", taskId, expectedTaskVersion: it!.version, expectedTaskRevisionId: it!.currentRevisionId, expectedVersion: before?.version ?? 0,
      waitingOn: { kind: "session", id: null }, decision: "waiting", actionTaken: words, evidenceRef: null, nextCheckAt: new Date(clock() + 86_400_000).toISOString(), releaseHandoff: null, reason: "记一笔" });
    return (await readLeaderWorkTask(pool, projectId, taskId, now()))!.nextAction; };
  await apply("lead", { type: "task.create", taskId, title: "等一句话", content: "照着做。", owner: one.roleId, taskSize: "small", completionBoundary: "delivered", affectsInterface: false, consumer: "tester",
    acceptanceItems: [{ how: "看", expect: "有" }], noStageReason: "测试" });
  await apply("lead", { type: "task.start", taskId, expectedVersion: 1, reason: "开工" });
  const unsaid = (await readLeaderWorkTask(pool, projectId, taskId, now()))!.nextAction;
  assert.equal(await follow("等那个会话回话再派"), unsaid); assert.equal(await follow(ownSessionIsDoingIt), "一个会话在做，等它交付；不用再派人");
});

test("a configuration that cannot be read just then is an answer that did not come", async () => {
  const one = await opened(), held = deps.configuration; let reads = 0;
  // Read once to know what is to be looked at, and once more for this one.
  (deps as { configuration: unknown }).configuration = async () => { if (++reads > 1) throw new Error("half written"); return held(); };
  try { restart(); moved += MINUTE; await service.followPullRequests(); } finally { (deps as { configuration: unknown }).configuration = held; }
  assert.ok(reads > 1); assert.equal((await task(one.taskId)).task, null);
  restart(); assert.equal((await look(one)).step, "checks_running");
});

test("what lost against another writer is done at the next look, and nobody hears of it", async () => {
  const one = await opened(); await look(one);
  const held = workDeps.execute; let once = true;
  workDeps.execute = async (principal, command) => { if (once && command.type === "delivery.record") { once = false; return { status: "rejected", operationId: command.operationId, code: "VERSION_CONFLICT", message: "changed" } as CommandResult; } return held(principal, command); };
  try { await look(one); assert.equal(once, false); assert.equal((await deliveries(one)).length, 0); await look(one); } finally { workDeps.execute = held; }
  assert.equal((await deliveries(one)).length, 1); assert.equal(told.length, 0);
});

test("a step that is refused again in other words: the same thing to the Leader; for another reason he is told once more", async () => {
  const one = await opened(), held = workDeps.execute; await look(one); let message = "提交 1a2b 不能交付", code = "FORBIDDEN";
  workDeps.execute = async (principal, command) => command.type === "delivery.record" ? { status: "rejected", operationId: command.operationId, code, message } as CommandResult : held(principal, command);
  try {
    let at = await look(one, {}, 3); assert.deepEqual([at.step, at.why, told.length], ["leader", "交付被拒：提交 1a2b 不能交付。已经告诉组长。", 1]);
    message = "提交 3c4d 不能交付"; at = await look(one, { headRefOid: sha() }, 3, 10 * MINUTE); assert.deepEqual([at.why, told.length], ["交付被拒：提交 3c4d 不能交付。已经告诉组长。", 1]);
    message = "收话身份停用了。"; code = "INVALID_STATE"; at = await look(one, {}, 3, 10 * MINUTE); assert.deepEqual([at.why, told.length], ["交付被拒：收话身份停用了。已经告诉组长。", 2]); assert.match(told[1]!.words, /收话身份停用了/);
  } finally { workDeps.execute = held; }
});

test("a page changed after it was registered is not handed in: the Leader decides", async () => {
  const one = await opened(); await look(one);
  const at = await look(one, { files: ["a.ts", "apps/x/A.tsx"] }, 3);
  assert.equal(at.step, "leader"); assert.match(at.why!, /后来动了（apps\/x\/A\.tsx）/); assert.equal((await deliveries(one)).length, 0);
  assert.equal(told.length, 1); assert.match(told[0]!.words, /画稿/);
  // Another page is the same thing to him; that the words say it now is not.
  await look(one, { files: ["a.ts", "apps/x/B.tsx"] }, 2); assert.equal(told.length, 1);
  await look(one, { files: ["a.ts"], body: body().replace("不改", "改") }, 2); assert.equal(told.length, 2); assert.match(told[1]!.words, /现在正文写了改/);
});

test("two Sessions with the same pull request have one Task between them", async () => {
  const one = await opened(), two = await opened({}, one.number);
  await look(one, {}, 4);
  assert.deepEqual([(await shown(two)).taskId, (await shown(one)).step, (await shown(two)).step], [one.taskId, "trying", "trying"]);
  assert.equal((await deliveries(one)).length, 1); assert.equal(ran.filter(type => type === "task.create").length, 1);
  // One of them is being ended, and then it is: what did not hold is said to the other, and no third one is opened.
  await answer(one, "failed");
  for (const state of ["ending", "ended"]) {
    await pool.query("UPDATE own_session SET state=$3,version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, one.id, state]); await look(one, {}, 2, state === "ending" ? 10 * MINUTE : 60 * MINUTE);
    assert.deepEqual([(await service.list(owner, projectId)).filter(value => value.pullRequest?.number === one.number).length, (await heard(one)).length, (await heard(two)).length, told], [2, 0, 1, []], state);
    if (state === "ending") await turnsAre(two, "processing");
  }
});

test("one that is being ended is waited for: another is opened once it is over, not beside it", async () => {
  const one = await opened(); await look(one, {}, 3); await answer(one, "failed");
  await pool.query("UPDATE own_session SET state='ending',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, one.id]);
  await look(one, {}, 2, 10 * MINUTE);
  assert.deepEqual([(await service.list(owner, projectId)).filter(value => value.pullRequest?.number === one.number).length, told], [1, []]);
});

test("how much is on the pull request is what GitHub says of it, not what lies in the working directory", async () => {
  const one = await opened({ size: { files: 3, added: 12, removed: 4 }, checks: [check("unit", "pending")] }), { cwd } = (await liveOwnSessions(pool)).find(value => value.id === one.id)!;
  for (const name of ["a", "b", "c", "d"]) writeFileSync(join(cwd, `${name}.txt`), "没推\n");
  const both = async () => { const { changes, work } = await service.get(owner, projectId, one.id); return [changes?.files, work!.size]; };
  assert.deepEqual(await both(), [4, null], "not read yet, and what is here does not stand in for it");
  await look(one);
  assert.deepEqual(await both(), [4, { files: 3, added: 12, removed: 4 }]);
  // Another commit was pushed and its checks fail as well: the clients hear of the numbers, and since when they fail stays.
  const before = await look(one, { checks: [check("unit", "failure")] }); assert.equal(before.step, "checks_failed"); assert.ok(before.since);
  const events = async () => Number((await pool.query("SELECT count(*) FROM project_event WHERE project_id=$1 AND session_id=$2 AND object_type='seat'", [projectId, one.sessionId])).rows[0].count);
  const heard = await events();
  let at = await look(one, { headRefOid: sha(), size: { files: 5, added: 20, removed: 4 } });
  assert.deepEqual([at.step, at.since, at.size], [before.step, before.since, { files: 5, added: 20, removed: 4 }]);
  assert.ok(await events() > heard, "the clients still show the old numbers");
  // A look that failed knows nothing new: it stays what was read last.
  let failed = 0; service["deps"].pullRequestDetails = async () => { failed++; throw new Error("no network"); };
  try { at = await look(one); assert.deepEqual([failed, at.size?.files], [1, 5]); } finally { service["deps"].pullRequestDetails = deps.pullRequestDetails!; }
  // Merged, it is not asked about again: what was read last stays, until the service is started anew.
  at = await look(one, { state: "merged", mergedAt: now() }, 1, 10 * MINUTE);
  assert.deepEqual([at.step, at.size, await recordedState(one)], ["to_install", { files: 5, added: 20, removed: 4 }, "merged"]);
  restart();
  assert.deepEqual([(await shown(one)).step, (await shown(one)).size], ["to_install", null]);
  // So with one that was closed.
  const shut = await opened(); await look(shut);
  assert.deepEqual([(await look(shut, { state: "closed" })).size, await recordedState(shut)], [{ files: 1, added: 2, removed: 0 }, "closed"]);
});

test("the clients hear of every step, and of nothing in between", async () => {
  const one = await opened({ checks: [check("unit", "pending")] });
  const events = async () => Number((await pool.query("SELECT count(*) FROM project_event WHERE project_id=$1 AND session_id=$2 AND object_type='seat'", [projectId, one.sessionId])).rows[0].count);
  const version = async () => (await service.get(owner, projectId, one.id)).version;
  await look(one); const before = await events(), held = await version();
  await look(one, {}, 3); assert.equal(await events(), before);
  await look(one, { checks: green }, 2); assert.ok(await events() > before); assert.equal(await version(), held, "whoever is renaming it loses its version");
});
