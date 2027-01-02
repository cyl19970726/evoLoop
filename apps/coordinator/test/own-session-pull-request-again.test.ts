// What was said of an own Session's pull request, looked into again after each Turn (apps/coordinator/src/own-sessions/service.ts
// `followPullRequests`): with a real git, a `gh` that says what the test wants, and one Session kept in memory instead of a database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { OwnSessionService, type OwnSessionServiceDeps } from "../src/own-sessions/service.js";

const home = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-pr-again-"))), bin = join(home, "bin"), list = join(home, "list.json"), calls = join(home, "calls"), path = process.env.PATH;
before(() => {
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$1 $2" >> '${calls}'\ncat '${list}'\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
});
after(() => { process.env.PATH = path; rmSync(home, { recursive: true, force: true }); });

const SCAN = 5_000, MINUTE = 60_000, pull = (number: number, state = "open") => ({ number, url: `https://example.invalid/acme/app/pull/${number}`, state });
/** The pull requests that are open. */
const open = (...numbers: number[]) => writeFileSync(list, JSON.stringify(numbers.map(number => ({ ...pull(number, "OPEN"), isCrossRepository: false, headRepositoryOwner: null }))));
const asked = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").length : 0;
let made = 0, clock = Date.parse("2026-01-02T03:00:00Z");
function session(problem: string | null, pullRequest: ReturnType<typeof pull> | null, ran: Array<{ turn: string; at: number; output: string; exitCode: number }> = []) {
  const place = join(home, `s${++made}`), cwd = join(place, "tree"), origin = join(place, "origin.git"); mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q", "--bare", "-b", "main", origin); git("init", "-q", "-b", "main"); git("remote", "add", "origin", origin);
  const commit = (message: string) => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", message); }, push = () => git("push", "-q", "origin", "work");
  commit("start"); git("push", "-q", "origin", "main"); git("checkout", "-qb", "work"); commit("work"); push();
  let row = { projectId: "project", id: `own-${made}`, sessionId: `session-${made}`, mode: "branch_new", repository: { id: "app", name: "app", path: cwd }, branch: "work", cwd, state: "open", removing: false,
    problem, pullRequest, pullRequestMessageId: null, version: 1, createdAt: new Date(0).toISOString(), lastAt: new Date(clock).toISOString() }, turn = 0, now = pullRequest?.state ?? "open";
  const said = () => ({ state: now, headRefOid: "a".repeat(40), mergedAt: null, isDraft: false, mergeable: true, checks: [], latest: [] });
  // As the two queries of the store choose them.
  const store = { get: async () => row, turnsSince: async (_: string, at: string) => ran.filter(value => value.at >= Date.parse(at)).map(value => ({ nativeTurnId: value.turn })).reverse(), modelNow: async () => null, unreadable: async () => ({ stuck: false }), following: async () => row.pullRequest?.state === "open" ? [row] : [],
    unrecorded: async () => row.pullRequest?.state !== "open" || row.problem ? [{ record: row, turn: `turn-${turn}` }] : [],
    update: async (value: typeof row) => { if (value.version !== row.version + 1) return false; row = value; return true; } };
  // What it was asked for has been worked on.
  const within = async (_: string, work: (value: unknown) => unknown) => work({ ownSessions: store, seats: { message: async () => ({ state: "sent", sessionMessageId: "asked" }) },
    sessionMessages: { getSessionMessageProcessing: async () => ({ state: "completed" }) } });
  const service = new OwnSessionService({ uow: { read: within, transaction: within }, canWrite: () => true, now: () => new Date(clock).toISOString(), pullRequestClock: () => clock,
    configuration: async () => ({ ownSessions: { projects: [{ projectId: "project", actorId: "actor", repositories: [{ id: "app", path: cwd, defaultBranch: "main" }] }] } }),
    commands: async (_: string, __: string, turn: string) => ({ commands: ran.filter(value => value.turn === turn).map(value => ({ ...value, text: "git push origin work" })), all: true }),
    pullRequestState: async () => said(), pullRequestDetails: async () => said() } as unknown as OwnSessionServiceDeps);
  return { git, commit, push, write: (text: string, file = "next.txt") => writeFileSync(join(cwd, file), text), drop: (file: string) => rmSync(join(cwd, file)),
    /** The Turn that was asked for the pull request is over, to go on with the Session or to end it. */
    asked: async (state: "open" | "ending") => { row = { ...row, state, pullRequestMessageId: "asked" as never }; await service.kick("project", row.id); return [row.state, row.problem, row.pullRequest?.number ?? null]; }, becomes: (state: string) => { now = state; },
    away: (yes: boolean) => git("remote", "set-url", "origin", yes ? join(place, "nowhere.git") : origin),
    look: async (ms = SCAN) => { clock += ms; await service.followPullRequests(); return row.problem; }, turn: () => { turn++; },
    said: () => row.problem, recorded: () => row.pullRequest && `#${row.pullRequest.number} ${row.pullRequest.state}` };
}
const left = "还有没提交的改动。", waits = "还不知道 PR 更新没有：连不上 GitHub。会再查。", gone = "还不知道 PR 更新没有：仓库的远端不是 GitHub 上的仓库。会再查。", unread = "推上去了，但查不到 PR，服务那台电脑没登录 GitHub，或者现在连不上。";

test("once it was merged or closed, nothing is said any more of its not being up to date", async () => {
  for (const state of ["merged", "closed"]) for (const problem of [`PR 没更新成：${left}`, waits, unread, "推上去了，但 PR 可能已经关了或者合了。"]) {
    const own = session(problem, pull(5)); own.write("没提交"); open(); own.becomes(state);
    // Its branch is gone from GitHub with it: that is no push that failed.
    own.git("push", "-q", "origin", ":work");
    await own.look(2 * MINUTE); await own.look(2 * MINUTE);
    assert.deepEqual([own.recorded(), own.said()], [`#5 ${state}`, null], problem);
  }
  // One written before that was so, and one that says nothing of a pull request.
  const old = session(`PR 没更新成：${left}`, pull(5, "merged")); open(); assert.equal(await old.look(), null);
  const other = session("别的问题。", pull(5)); open(); other.becomes("merged"); await other.look(2 * MINUTE); assert.deepEqual([other.recorded(), other.said()], ["#5 merged", "别的问题。"]);
});

test("while the recorded one is said to be open and is not among the open ones, nothing new is said, until it is known what became of it", async () => {
  const own = session(waits, pull(5)); open(); own.git("push", "-q", "origin", ":work");
  assert.equal(await own.look(), waits);
  own.becomes("merged"); await own.look(2 * MINUTE);
  assert.deepEqual([own.recorded(), own.said()], ["#5 merged", null]);
});

test("one asked for after the last was merged is still said not to be there", async () => {
  const own = session(`没建成 PR：${left}`, pull(5, "merged")); own.write("没提交"); open();
  assert.equal(await own.look(), `没建成 PR：${left}`);
  own.commit("提交了"); own.push(); own.turn();
  assert.equal(await own.look(), "没建成 PR：远端 origin 是这台电脑上的文件夹，不是 GitHub。", "what is missing now");
  open(6); own.turn(); await own.look();
  assert.deepEqual([own.recorded(), own.said()], ["#6 open", null]);
});

test("one that is there is written down also while the remote cannot be asked whether everything is in it", async () => {
  const own = session("没建成 PR：这条分支还没有开着的 PR。", null); open(5); own.away(true);
  assert.equal(await own.look(), gone); assert.equal(own.recorded(), "#5 open");
  const before = asked(); for (let i = 0; i < 6; i++) await own.look();
  assert.equal(asked(), before, "not at every look");
  own.away(false); assert.equal(await own.look(10 * MINUTE), null);
});

test("one that is open with the last commit in it is made, and what was left beside it is named; nothing is said once that is gone", async () => {
  const beside = "PR 开好了，还有 1 个文件没提交：done.log。";
  for (const state of ["open", "ending"] as const) for (const recorded of [null, pull(5)]) {
    const own = session(null, recorded); open(5); own.write("记一笔", "done.log");
    // Ending with it would take that file away: the Session stays.
    assert.deepEqual(await own.asked(state), ["open", beside, 5], state);
    assert.equal(await own.look(), beside, "looked at again after a Turn");
    own.write("又一个", "b.log"); own.turn(); assert.equal(await own.look(), "PR 开好了，还有 2 个文件没提交：b.log、done.log。");
    own.drop("b.log"); own.drop("done.log"); own.turn(); assert.equal(await own.look(), null);
  }
  // The words of before are looked into again and become these.
  for (const [problem, recorded] of [[`PR 没更新成：${left}`, pull(5)], [`没建成 PR：${left}`, null]] as const) {
    const own = session(problem, recorded); open(5); own.write("记一笔", "done.log");
    assert.deepEqual([await own.look(), own.recorded()], [beside, "#5 open"]);
    own.becomes("merged"); open(); await own.look(2 * MINUTE); assert.deepEqual([own.recorded(), own.said()], ["#5 merged", null]);
  }
  // Committed since and not pushed, with that file still there: not all of it is in there now, and pressing again says the same.
  const since = session(beside, pull(5)); open(5); since.write("记一笔", "done.log"); since.git("commit", "-q", "--allow-empty", "-m", "又一件");
  assert.equal(await since.look(), `PR 没更新成：${left}`); assert.deepEqual(await since.asked("open"), ["open", `PR 没更新成：${left}`, 5]);
  since.push(); since.turn(); assert.equal(await since.look(), beside);
  // Whether that is so was not to be asked: what was said stays, and it is asked again.
  since.away(true); since.turn(); assert.equal(await since.look(), beside);
  since.git("commit", "-q", "--allow-empty", "-m", "再一件"); since.away(false); assert.equal(await since.look(10 * MINUTE), `PR 没更新成：${left}`);
  // Not in it, or none at all: what is not committed is still what is missing.
  const behind = session(null, pull(5)); open(5); behind.commit("没推"); behind.write("记一笔", "done.log");
  assert.deepEqual(await behind.asked("open"), ["open", `PR 没更新成：${left}`, 5]);
  const none = session(null, null); open(); none.write("记一笔", "done.log");
  assert.deepEqual(await none.asked("ending"), ["open", `没建成 PR：${left}`, null]);
});

test("a commit made after the press does not make it a push that failed", async () => {
  for (const problem of [waits, unread]) {
    const own = session(problem, pull(5)); open(5); own.commit("下一件");
    assert.equal(await own.look(), "PR 没更新成：GitHub 上还是旧的一版。", problem);
    // Said as it is read: with something uncommitted on top, and gone as soon as it is all there.
    own.push(); own.turn(); assert.equal(await own.look(), null);
  }
});

test("whatever kept it from being brought up to date is looked at again after each Turn", async () => {
  const own = session("PR 没更新成：工作目录不在分支 work 上。", pull(5)); open(5); own.git("checkout", "-q", "main");
  assert.equal(await own.look(), "PR 没更新成：工作目录不在分支 work 上。");
  const before = asked(); await own.look(); assert.equal(asked(), before, "once for a Turn");
  own.git("checkout", "-q", "work"); own.turn();
  assert.equal(await own.look(), null);
});

test("once a push went through, why one before it did not is not said of what was committed later", async () => {
  const rule = "PR 没更新成：推送没成功，GitHub 不收这次推送，仓库的规矩拦下了。", old = "PR 没更新成：GitHub 上还是旧的一版。";
  const ran: Parameters<typeof session>[2] = [], own = session(null, pull(5), ran); open(5);
  const turn = (output: string, exitCode: number) => ran!.push({ turn: `t${ran!.length}`, at: Date.now(), output, exitCode }), refused = "remote: error: GH013: Repository rule violations found for refs/heads/work.\nerror: failed to push some refs to 'x'\n";
  own.commit("被拒的"); turn(refused, 1); assert.deepEqual(await own.asked("open"), ["open", rule, 5]);
  own.turn(); assert.equal(await own.look(), rule, "a Turn about something else"); await new Promise(done => setTimeout(done, 5));
  // By hand, and one more commit that nobody pushed. Looked at once more, for the service was started again, the refusal is still of the push before.
  own.push(); own.commit("再一次"); own.turn(); assert.equal(await own.look(), old); own.turn(); assert.equal(await own.look(), old);
  // Refused again it is so again, and stays.
  await new Promise(done => setTimeout(done, 5)); turn(refused, 1); own.turn(); assert.equal(await own.look(), rule); own.turn(); assert.equal(await own.look(), rule);
  own.push(); own.turn(); assert.equal(await own.look(), null);
});

test("where git did not see the push go, what is there tells that it did; and what somebody else put there does not", async () => {
  const rule = "PR 没更新成：推送没成功，GitHub 不收这次推送，仓库的规矩拦下了。", old = "PR 没更新成：GitHub 上还是旧的一版。", refused = "remote: error: GH013: Repository rule violations found for refs/heads/work.\nerror: failed to push some refs to 'x'\n";
  const begun = async () => { const own = session(null, pull(5), [{ turn: "t0", at: Date.now(), output: refused, exitCode: 1 }]); open(5); own.commit("被拒的"); assert.deepEqual(await own.asked("open"), ["open", rule, 5]); await new Promise(done => setTimeout(done, 5)); return own; };
  const again = async (own: Awaited<ReturnType<typeof begun>>) => { own.turn(); const first = await own.look(); own.turn(); assert.equal(await own.look(), first, "and looked at once more"); return first; };
  // Pushed to its address: git's copy is of the time before.
  const address = await begun(); address.git("push", "-q", address.git("remote", "get-url", "origin"), "work"); address.commit("再一次"); assert.equal(await again(address), old);
  // Deleted there, refused, and then the same pushed after all.
  const gone = session(null, pull(5), [{ turn: "t0", at: Date.now(), output: refused, exitCode: 1 }]); gone.git("--git-dir", gone.git("remote", "get-url", "origin"), "update-ref", "-d", "refs/heads/work"); open(5);
  assert.deepEqual(await gone.asked("open"), ["open", rule, 5]); await new Promise(done => setTimeout(done, 5)); gone.push(); gone.commit("再一次"); assert.equal(await again(gone), old);
  // Somebody else's, taken in here: what was refused is still not there.
  const other = await begun(), theirs = other.git("commit-tree", "HEAD^{tree}", "-p", "HEAD~1", "-m", "别人的");
  other.git("push", "-q", other.git("remote", "get-url", "origin"), `${theirs}:refs/heads/work`); other.git("fetch", "-q", "origin"); other.git("merge", "-q", "-m", "并", "origin/work"); assert.equal(await again(other), rule);
  // It got there, and somebody else's on top of it, before anybody looked.
  const both = await begun(); both.push(); both.commit("再一次");
  both.git("push", "-q", both.git("remote", "get-url", "origin"), `${both.git("commit-tree", "HEAD^{tree}", "-p", "HEAD~1", "-m", "别人的")}:refs/heads/work`); both.git("fetch", "-q", "origin"); both.git("merge", "-q", "-m", "并", "origin/work"); assert.equal(await again(both), old);
  // Nobody's push but another's made the branch there, from where this one was begun.
  const first = session(null, null, [{ turn: "t0", at: Date.now(), output: refused, exitCode: 1 }]); first.git("push", "-q", "origin", ":work"); open();
  assert.deepEqual(await first.asked("open"), ["open", rule.replace("PR 没更新成", "没建成 PR"), null]); await new Promise(done => setTimeout(done, 5));
  first.git("push", "-q", "origin", "main:work"); first.commit("再一次"); assert.equal(await again(first), rule.replace("PR 没更新成", "没建成 PR"));
});
