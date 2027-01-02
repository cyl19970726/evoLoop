// How a recorded pull request is asked of `gh` (apps/coordinator/src/own-sessions/git.ts `pullRequestState`, `pullRequestDetails`):
// by its address, in the repository while it is there, and given up on when it takes too long or the service stops.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { checkLog, openPullRequest, pullRequestDetails, pullRequestFacts, pullRequestState } from "../src/own-sessions/git.js";
import { endOfLog, PullRequestChecks } from "../src/own-sessions/checks.js";
import { PullRequestWork, workOf, type PullRequestWorkDeps } from "../src/own-sessions/work.js";

const home = realpathSync(mkdtempSync(join(tmpdir(), "evoloop-pr-lookup-")));
const bin = join(home, "bin"), answer = join(home, "answer.json"), called = join(home, "called"), repository = join(home, "repo");
const url = "https://example.invalid/acme/app/pull/7";
const path = process.env.PATH;
before(() => {
  mkdirSync(bin); mkdirSync(repository);
  // Says what is in answer.json, or sleeps when it says "sleep"; writes down what it was asked and where.
  writeFileSync(join(bin, "gh"), `#!/bin/sh
printf '%s\\n%s\\n' "$*" "$(pwd -P)" > '${called}'
if [ "$(cat '${answer}')" = sleep ]; then exec sleep 30; fi
cat '${answer}'
`, { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
});
after(() => { process.env.PATH = path; rmSync(home, { recursive: true, force: true }); });
const says = (value: unknown) => writeFileSync(answer, typeof value === "string" ? value : JSON.stringify(value));
const asked = () => { const [args, cwd] = readFileSync(called, "utf8").trim().split("\n"); return { args, cwd }; };

test("it is asked by the recorded address, in the repository, and all of it comes back", async () => {
  says({ state: "OPEN", headRefOid: "abc123", mergedAt: null, isDraft: true });
  assert.deepEqual(await pullRequestState(repository, url), { state: "open", headRefOid: "abc123", mergedAt: null, isDraft: true, base: null, mergeable: null, checks: [], latest: [] });
  assert.deepEqual(asked(), { args: `pr view ${url} --json=state,headRefOid,baseRefName,mergedAt,isDraft,mergeable,statusCheckRollup`, cwd: repository });
});

test("how much is on the pull request is asked in the same call, and is what the owner is shown of it", async () => {
  const whole = { state: "OPEN", headRefOid: "abc123", mergedAt: null, isDraft: false, title: "导出", body: "", baseRefName: "main", mergeable: "MERGEABLE", statusCheckRollup: [],
    files: [{ path: "src/a.ts" }, { path: "src/b.ts" }, { path: "src/c.ts" }], changedFiles: 3, additions: 12, deletions: 4 };
  const recorded = { number: 7, url, state: "open" as const }, work = (pr: Awaited<ReturnType<typeof pullRequestDetails>> | null) =>
    workOf(recorded, "open", null, { pr, same: null, trouble: null, refusedHead: null, byAnother: false, told: false })!;
  says(whole);
  const pr = await pullRequestDetails(repository, url);
  assert.deepEqual(asked(), { args: `pr view ${url} --json=state,createdAt,headRefOid,mergedAt,mergeCommit,isDraft,title,body,baseRefName,mergeable,files,changedFiles,additions,deletions,statusCheckRollup`, cwd: repository });
  assert.deepEqual(work(pr).size, { files: 3, added: 12, removed: 4 });
  // Not looked at since the service started: not known, and nothing stands in for it.
  assert.equal(work(null).size, null);
  // Only the first hundred are named, all of them are counted.
  says({ ...whole, changedFiles: 250 });
  const many = await pullRequestDetails(repository, url);
  assert.deepEqual([many.allFiles, work(many).size], [false, { files: 250, added: 12, removed: 4 }]);
  // One number short is no answer to it: a part of it would be read as the whole.
  for (const missing of ["changedFiles", "additions", "deletions"]) {
    says({ ...whole, [missing]: null });
    assert.equal(work(await pullRequestDetails(repository, url)).size, null, missing);
  }
  says({ ...whole, changedFiles: 0, files: [], additions: 0, deletions: 0 });
  assert.deepEqual(work(await pullRequestDetails(repository, url)).size, { files: 0, added: 0, removed: 0 });
});

test("other numbers at the same step are told to the clients once, by the next look when this one could not read", async () => {
  const at = Date.parse("2026-01-02T03:00:00Z"), minute = 60_000; let now = at, announced = 0, away = false;
  // Another Task handed this pull request in: it is shown and nothing is done, so a look is only what is read and told.
  const task = { id: "task", state: "in_progress", version: 1, currentRevisionId: "revision" };
  const record = { projectId: "project", id: "own", state: "open", pullRequest: { number: 7, url, state: "open" } } as unknown as Parameters<PullRequestWork["view"]>[0];
  const reader = { ownSessions: { get: async () => record, list: async () => [record], deliveredBy: async () => { if (away) throw new Error("connection lost"); return "task"; }, announce: async () => { announced++; } },
    getTask: async (id: string) => id === "task" ? task : null, listTaskRevisions: async () => [], listDeliveries: async () => [], listObservations: async () => [], getTaskProposal: async () => null };
  const uow = { read: async (_: string, work: (value: unknown) => unknown) => work(reader), transaction: async (_: string, work: (value: unknown) => unknown) => work(reader) };
  const work = new PullRequestWork({ uow, now: () => new Date(now).toISOString() } as unknown as PullRequestWorkDeps);
  const look = async (additions: number, conclusion = "FAILURE", head = "a") => {
    says({ state: "OPEN", headRefOid: head.repeat(40), mergedAt: null, isDraft: false, title: "导出", body: "", baseRefName: "main", mergeable: "MERGEABLE", files: [{ path: "src/a.ts" }], changedFiles: 1, additions, deletions: 0,
      statusCheckRollup: [{ __typename: "CheckRun", name: "unit", status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion }] });
    now += minute; await work.look(record, {} as Parameters<PullRequestWork["look"]>[1], await pullRequestDetails(repository, url), async () => null);
  };
  const shown = async () => { const { step, since, size } = (await work.view(record))!; return [step, since, size?.added, announced]; };
  await look(1, ""); await look(1);
  const since = new Date(at + 2 * minute).toISOString();
  assert.deepEqual(await shown(), ["checks_failed", since, 1, 2]);
  await look(1); assert.deepEqual(await shown(), ["checks_failed", since, 1, 2], "told of nothing new");
  await look(5, "FAILURE", "b"); assert.deepEqual(await shown(), ["checks_failed", since, 5, 3]);
  away = true; await assert.rejects(look(9, "FAILURE", "c"), /connection lost/); away = false;
  assert.equal(announced, 3);
  await look(9, "FAILURE", "c"); assert.deepEqual(await shown(), ["checks_failed", since, 9, 4], "nobody was told of what was read while it could not be written");
  await look(9, "FAILURE", "c"); assert.equal(announced, 4);
});

test("a repository that was moved or deleted still gets an answer, asked from the temporary directory", async () => {
  says({ state: "CLOSED", headRefOid: "abc123", mergedAt: null, isDraft: false });
  assert.equal((await pullRequestState(join(home, "gone"), url)).state, "closed");
  assert.equal(asked().cwd, realpathSync(tmpdir()));
});

test("a merge time alone says merged", async () => {
  says({ headRefOid: "abc123", mergedAt: "2026-01-02T03:04:05Z", isDraft: false });
  assert.deepEqual(await pullRequestState(repository, url), { state: "merged", headRefOid: "abc123", mergedAt: "2026-01-02T03:04:05Z", isDraft: false, base: null, mergeable: null, checks: [], latest: [] });
});

test("a state it does not know is not taken for any state", async () => {
  says({ state: "SOMETHING_NEW", headRefOid: null, mergedAt: null, isDraft: false });
  await assert.rejects(pullRequestState(repository, url), /认不得/);
  says("not json");
  await assert.rejects(pullRequestState(repository, url));
});

test("a gh that takes too long is killed at the time limit", async () => {
  says("sleep");
  const began = Date.now();
  await assert.rejects(pullRequestState(repository, url, 200));
  assert.ok(Date.now() - began < 5000, `waited ${Date.now() - began} ms`);
});

test("stopping the service kills a gh that hangs", async () => {
  says("sleep");
  const halt = new AbortController(), began = Date.now();
  const lookup = pullRequestState(repository, url, 60_000, halt.signal);
  setTimeout(() => halt.abort(), 200);
  await assert.rejects(lookup);
  assert.ok(Date.now() - began < 5000, `waited ${Date.now() - began} ms`);
});

test("of the open pull requests of a branch it is the recorded one, and one from a fork only where that fork is the user's own", async () => {
  const cwd = join(home, "listed"), pull = (number: number, over: object = {}) => ({ number, url: `https://example.invalid/acme/app/pull/${number}`, state: "OPEN", isCrossRepository: false, headRepositoryOwner: { login: "acme" }, ...over });
  const found = async (origin: string | null, list: unknown[], recorded?: number) => {
    rmSync(cwd, { recursive: true, force: true }); execFileSync("git", ["init", "-q", cwd]);
    if (origin) execFileSync("git", ["-C", cwd, "remote", "add", "origin", origin]);
    says(list);
    return (await openPullRequest(cwd, "work", recorded))?.number ?? null;
  };
  assert.equal(await found("git@github.com:acme/app.git", [pull(9), pull(5)]), 9);
  assert.equal(await found("git@github.com:acme/app.git", [pull(9), pull(5)], 5), 5, "the one that is followed already");
  const fork = pull(9, { isCrossRepository: true, headRepositoryOwner: { login: "Sam" } });
  assert.equal(await found("git@github.com:acme/app.git", [fork]), null, "somebody else's branch of the same name");
  for (const origin of ["git@github.com:sam/app.git", "https://github.com/Sam/app", "ssh://git@github.com/sam/app.git"]) assert.equal(await found(origin, [fork]), 9, origin);
  assert.equal(await found(null, [fork]), null);
  assert.equal(await found("git@github.com:sam/app.git", [pull(3), fork]), 9, "a branch by that name in the repository the fork was made from");
  assert.equal(await found("git@github.com:acme-before/app.git", [pull(9)]), 9, "the owner goes by another name now");
});

test("a repository without a remote is not one that GitHub did not answer for", async () => {
  const cwd = join(home, "alone"); execFileSync("git", ["init", "-q", "-b", "work", cwd]);
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-q", "--allow-empty", "-m", "start"]);
  const facts = async (recorded: number | null = null) => { const { missing, known } = await pullRequestFacts(cwd, "work", { recorded }); return [missing, known]; };
  assert.deepEqual(await facts(), ["这个仓库没有叫 origin 的远端。", true]);
  // A remote that is no repository of GitHub's: there is no pull request, and nothing to wait for.
  execFileSync("git", ["-C", cwd, "remote", "add", "origin", join(home, "nowhere.git")]);
  assert.deepEqual(await facts(), ["仓库的远端不是 GitHub 上的仓库。", true]);
  assert.deepEqual(await facts(7), ["仓库的远端不是 GitHub 上的仓库。", false], "one was there before: what became of it is not known");
  // Nobody answers at that address: nothing is known.
  execFileSync("git", ["-C", cwd, "remote", "set-url", "origin", "http://127.0.0.1:1/acme/app.git"]);
  assert.deepEqual(await facts(), ["服务那台电脑连不上 GitHub。", false]);
});

test("of a check that ran again on the same commit only the latest counts; the same name in another workflow is another check", async () => {
  const run = (name: string, conclusion: string, startedAt: string, workflowName = "CI") => ({ __typename: "CheckRun", name, workflowName, status: conclusion ? "COMPLETED" : "QUEUED", conclusion, startedAt, detailsUrl: "" });
  says({ state: "OPEN", headRefOid: "abc", mergedAt: null, isDraft: false, mergeable: "CONFLICTING", statusCheckRollup: [run("unit", "SUCCESS", "2026-01-01T00:02:00Z"), run("unit", "FAILURE", "2026-01-01T00:01:00Z"),
    run("unit", "FAILURE", "2026-01-01T00:01:00Z", "Nightly"), run("docs", "CANCELLED", "2026-01-01T00:01:00Z"), run("docs", "", "0001-01-01T00:00:00Z"), { __typename: "StatusContext", context: "docs", state: "SUCCESS" }] });
  const now = await pullRequestState(repository, url);
  assert.deepEqual(now.latest!.map(check => [check.name, check.status]), [["unit", "success"], ["unit", "failure"], ["docs", "pending"], ["docs", "success"]]);
  assert.deepEqual([now.checks.length, now.mergeable], [6, false], "what a pull request is handed in by goes on seeing all of them");
  // Begun by the push and by the pull request, one failed and the other, a second later, did not; a cancelled one gave way; tried again in the same run.
  const of = (id: number, name: string, conclusion: string, startedAt: string) => ({ ...run(name, conclusion, startedAt), detailsUrl: `https://github.com/acme/app/actions/runs/${id}/job/${startedAt.slice(17, 19)}` });
  says({ state: "OPEN", headRefOid: "abc", mergedAt: null, isDraft: false, statusCheckRollup: [of(1, "unit", "FAILURE", "2026-01-01T00:01:00Z"), of(2, "unit", "SUCCESS", "2026-01-01T00:01:01Z"),
    of(1, "docs", "CANCELLED", "2026-01-01T00:01:00Z"), of(2, "docs", "SUCCESS", "2026-01-01T00:01:01Z"), of(1, "e2e", "FAILURE", "2026-01-01T00:01:00Z"), of(1, "e2e", "SUCCESS", "2026-01-01T00:09:00Z")] });
  assert.deepEqual((await pullRequestState(repository, url)).latest!.map(check => [check.name, check.status]), [["unit", "failure"], ["docs", "success"], ["e2e", "success"]]);
});

test("when the checks ended is when the last of them did, and nothing is said while one is not over or GitHub leaves one out", async () => {
  const run = (name: string, completedAt: string, conclusion = "SUCCESS", startedAt = "2026-01-01T00:01:00Z") => ({ __typename: "CheckRun", name, workflowName: "CI", status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, startedAt, completedAt, detailsUrl: "" });
  const said = async (...statusCheckRollup: unknown[]) => { says({ state: "OPEN", headRefOid: "abc", mergedAt: null, isDraft: false, mergeable: "MERGEABLE", statusCheckRollup }); return (await pullRequestState(repository, url)).doneAt; };
  const unit = run("unit", "2026-01-01T00:05:00Z", "FAILURE"), docs = run("docs", "2026-01-01T00:03:00Z", "SKIPPED");
  assert.equal(await said(unit, docs), "2026-01-01T00:05:00.000Z"); assert.equal(await said(docs, { __typename: "StatusContext", context: "site", state: "SUCCESS", startedAt: "2026-01-01T00:07:00Z" }), "2026-01-01T00:07:00.000Z");
  assert.equal(await said(run("unit", "2026-01-01T00:09:00Z", "SUCCESS", "2026-01-01T00:06:00Z"), unit, docs), "2026-01-01T00:09:00.000Z", "it ran again");
  assert.deepEqual([await said(unit, run("web", "0001-01-01T00:00:00Z", "")), await said(unit, run("web", "0001-01-01T00:00:00Z")), await said()], [undefined, undefined, undefined]);
  const of = (id: number, one: ReturnType<typeof run>) => ({ ...one, detailsUrl: `https://github.com/acme/app/actions/runs/${id}/job/1` });
  assert.deepEqual([await said(of(1, unit), of(2, run("unit", "0001-01-01T00:00:00Z", ""))), await said(of(1, unit), of(2, run("unit", "2026-01-01T00:04:00Z")))], [undefined, "2026-01-01T00:05:00.000Z"], "begun by the push and by the pull request");
  const checks = new PullRequestChecks(), heard = (more: { doneAt?: string }) => checks.heard("one", 7, { headRefOid: "abc", mergeable: true, latest: [], ...more }, "2026-01-01T00:00:00.000Z");
  heard({ doneAt: "2026-01-01T00:05:00.000Z" }); assert.equal(heard({ doneAt: "2026-01-01T00:05:00.000Z" }), false, "nothing new"); checks.unread("one", 7); assert.equal(checks.shown("one", 7).doneAt, "2026-01-01T00:05:00.000Z"); heard({}); assert.equal("doneAt" in checks.shown("one", 7), false);
});

test("the worst checks are listed first and never among those only counted; no address that is none; another pull request starts anew", () => {
  const checks = new PullRequestChecks(), check = (name: string, status: "success" | "failure" | "pending" | "skipped" | "cancelled", detailsUrl: string | null = null) => ({ name, status, detailsUrl });
  const said = (latest: ReturnType<typeof check>[], mergeable: boolean | null = true) => checks.heard("one", 7, { headRefOid: "abc", mergeable, latest }, "2026-01-01T00:00:00.000Z");
  assert.equal(said([check("d", "skipped"), check("c", "success"), check("b", "pending"), check("e", "cancelled"), check("a", "failure", "https://example.invalid/1"), check("f", "failure", "javascript:alert(1)")]), true);
  const { items, more, conflict } = checks.shown("one", 7);
  assert.deepEqual(items.map(item => item.name), ["a", "f", "e", "b", "c", "d"]); assert.deepEqual([items[0]!.detailsUrl, items[1]!.detailsUrl, more, conflict], ["https://example.invalid/1", null, 0, "none"]);
  said([...Array.from({ length: 100 }, (_, n) => check(`p${n}`, "success")), check("late", "failure"), check(`长${"长".repeat(400)}`, "pending")], null);
  const many = checks.shown("one", 7); assert.deepEqual([many.items.length, many.more, many.items[0]!.name, many.conflict], [60, 42, "late", "unknown"]); assert.equal(many.items[1]!.name.length, 200);
  assert.equal(checks.unread("one", 7), true); assert.equal(checks.unread("one", 7), false, "said once"); assert.equal(checks.shown("one", 7).at, "2026-01-01T00:00:00.000Z");
  assert.equal(checks.shown("one", 8).at, null); checks.keepOnly(new Set()); assert.equal(checks.shown("one", 7).at, null);
});

test("a draft is said to be one until GitHub says that it is none; where it does not answer, what was said stands", () => {
  const checks = new PullRequestChecks(), heard = (isDraft: boolean | undefined, latest: [] | null = []) => checks.heard("one", 7, { headRefOid: "abc", mergeable: true, latest, base: "main", ...isDraft === undefined ? {} : { isDraft } }, "2026-01-01T00:00:00.000Z"), draft = () => checks.shown("one", 7).draft;
  heard(false); assert.equal("draft" in checks.shown("one", 7), false);
  assert.equal(heard(true), true, "a page is told"); assert.equal(draft(), true); assert.equal(heard(true), false);
  checks.unread("one", 7); assert.equal(draft(), true); heard(false, null); assert.equal(draft(), true, "the checks were not to be seen: all of it is as of the time before");
  assert.equal(heard(false), true); assert.equal("draft" in checks.shown("one", 7), false); heard(true); heard(undefined); assert.equal(draft(), undefined);
});

test("what one was merged with is kept when it is asked for no more, the last of many; not where it was not read then", () => {
  const checks = new PullRequestChecks(), now = (latest: [] | null, headRefOid = "abc") => ({ headRefOid, mergeable: true, base: "main", latest }), at = "2026-01-01T00:00:00Z", gone = () => checks.keepOnly(new Set());
  checks.heard("one", 7, now([]), at); assert.equal(checks.merged("one", 7), null, "it is open yet");
  // It may be on record as open until what follows from it is done: what is said of the open one stays as it was, and so does what is decided by it.
  const open = checks.shown("one", 7); checks.heardMerged("one", 7, { ...now([], "def"), mergeable: null, doneAt: at }, "2026-01-01T00:01:00Z");
  assert.deepEqual([checks.shown("one", 7), checks.base("one", 7)], [open, "main"]); assert.deepEqual([checks.merged("one", 7)?.head, checks.merged("one", 7)?.conflict, checks.merged("one", 7)?.doneAt], ["def", "unknown", at]);
  checks.unread("one", 7); assert.equal(checks.merged("one", 7)?.unread, undefined); gone(); assert.deepEqual([checks.merged("one", 7)?.head, checks.shown("one", 7).at], ["def", null]);
  checks.heardMerged("two", 9, now(null), at); assert.equal(checks.merged("two", 9), null);
  // Another pull request of that Session has nothing of it, and takes its place when it is merged as well.
  assert.equal(checks.merged("one", 8), null); checks.heardMerged("one", 8, now([]), at); assert.deepEqual([checks.merged("one", 7), checks.merged("one", 8)?.head], [null, "abc"]);
  for (let i = 0; i < 501; i++) checks.heardMerged(`many${i}`, 1, now([]), at);
  assert.deepEqual([0, 1, 500].map(i => !!checks.merged(`many${i}`, 1)), [false, true, true]);
});
test("a login that may not see the checks still learns whether it was merged, and says that the checks were not read", async () => {
  const gh = join(bin, "gh"), before = readFileSync(gh);
  writeFileSync(gh, `#!/bin/sh\ncase "$*" in *statusCheckRollup*) echo 'GraphQL: Resource not accessible by personal access token (repository.pullRequest.statusCheckRollup)' >&2; exit 1;; esac\ncat '${answer}'\n`);
  try {
    says({ state: "MERGED", headRefOid: "abc", mergedAt: "2026-01-02T03:04:05Z", isDraft: false });
    const now = await pullRequestState(repository, url), checks = new PullRequestChecks();
    assert.deepEqual([now.state, now.latest], ["merged", null]);
    checks.heard("one", 7, now, "2026-01-01T00:00:00.000Z"); assert.deepEqual(checks.shown("one", 7), { at: null, head: null, items: [], more: 0, conflict: "unknown", unread: true });
  } finally { writeFileSync(gh, before); }
});

test("the log of a check is asked of its own repository alone, and by an older `gh` as well", async () => {
  says("line"); const job = "https://example.invalid/acme/app/actions/runs/5/job/42";
  assert.equal(await checkLog(repository, url, job), "line"); assert.deepEqual(asked(), { args: "api --allow-escape-sequences --hostname=example.invalid repos/acme/app/actions/jobs/42/logs", cwd: repository });
  says("untouched"); rmSync(called);
  for (const other of ["https://example.invalid/acme/other/actions/runs/5/job/42", "https://ci.invalid/acme/app/actions/runs/5/job/42", `${job}/../43`, `${job}?x=1`, "https://example.invalid/acme/app/pull/7/checks"]) assert.equal(await checkLog(repository, url, other), null, other);
  assert.throws(asked, "nobody was asked");
  const now = readFileSync(join(bin, "gh"), "utf8"); writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$*" in *--allow*) echo 'unknown flag: --allow-escape-sequences' >&2; exit 1;; esac\necho old\n`);
  try { assert.equal(await checkLog(repository, url, job), "old\n"); } finally { writeFileSync(join(bin, "gh"), now); }
});

test("of a log the lines before it failed are shown, not the cleaning up after it", () => {
  const at = "2026-12-31T02:42:52.3687295Z ", line = (text: string) => `${at}${text}`, after = Array.from({ length: 120 }, () => line("Post job cleanup."));
  const long = endOfLog(`\uFEFF${[...Array.from({ length: 150 }, (_, index) => line(`步骤 ${index}`)), line("\u001b[31m✖\u001b[0m 减号\u0007"), line("##[error]Process completed with exit code 1."), ...after].join("\r\n")}\n`);
  assert.deepEqual([long.lines.length, long.cut, long.lines[0], ...long.lines.slice(-2)], [100, true, "步骤 52", "✖ 减号", "error: Process completed with exit code 1."]);
  assert.deepEqual(endOfLog([line("##[group]装"), line("##[error]src/a.ts(3,1): 错了"), line("##[error]Process completed with exit code 2."), line("##[error]收尾也报了一句")].join("\n")), { cut: false, lines: ["装", "error: src/a.ts(3,1): 错了", "error: Process completed with exit code 2."] });
  // Named far above the end, by a run that went on after them.
  const buried = endOfLog([...after, line("\u001b[31m✖\u001b[0m failing tests:"), line("✖ 减号"), line("  Error: ¥-5"), ...Array.from({ length: 1400 }, (_, n) => line(`别的 ${n}`)), line("##[error]Process completed with exit code 1."), ...after].join("\n"));
  assert.deepEqual([buried.lines.length, buried.cut, ...buried.lines.slice(0, 4)], [100, true, "✖ failing tests:", "✖ 减号", "  Error: ¥-5", "别的 0"]);
  assert.deepEqual(endOfLog([line("一"), line("二"), ""].join("\n")), { cut: false, lines: ["一", "二"] }); assert.deepEqual(endOfLog(""), { cut: false, lines: [] });
  // A key that the end of a long line would cut in two, and one with something invisible in it.
  const token = `ghp_${"aB3".repeat(12)}`; for (const hidden of [`${"x".repeat(485)} ${token}`, `${token.slice(0, 9)}\u200B${token.slice(9)}`, `x ${token.slice(0, 2)}\u001b[0m${token.slice(2)}`]) assert.doesNotMatch(endOfLog(line(hidden)).lines[0]!, /ghp_a|aB3/);
  // A line nobody ends, of what a terminal is told and never gets the end of: the service answers nobody while it looks.
  const began = performance.now(); endOfLog(Array.from({ length: 100 }, () => line("\u001b]".repeat(40_000))).join("\n")); assert.ok(performance.now() - began < 2_000); assert.deepEqual(endOfLog(line("好\u001b(B\u001b[m 了")).lines, ["好 了"]);
  const [key, wide] = endOfLog([line("GH_TOKEN=abcdefg npm test"), line("x".repeat(100_000))].join("\n")).lines; assert.equal(key, "[redacted] npm test"); assert.equal(wide!.length, 501);
});
