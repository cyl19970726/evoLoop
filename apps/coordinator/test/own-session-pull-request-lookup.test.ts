// How a recorded pull request is asked of `gh` (apps/coordinator/src/own-sessions/git.ts `pullRequestState`, `pullRequestDetails`):
// by its address, in the repository while it is there, and given up on when it takes too long or the service stops.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pullRequestDetails, pullRequestState } from "../src/own-sessions/git.js";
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

test("it is asked by the recorded address, in the repository, and all four come back", async () => {
  says({ state: "OPEN", headRefOid: "abc123", mergedAt: null, isDraft: true });
  assert.deepEqual(await pullRequestState(repository, url), { state: "open", headRefOid: "abc123", mergedAt: null, isDraft: true });
  assert.deepEqual(asked(), { args: `pr view ${url} --json=state,headRefOid,mergedAt,isDraft`, cwd: repository });
});

test("how much is on the pull request is asked in the same call, and is what the owner is shown of it", async () => {
  const whole = { state: "OPEN", headRefOid: "abc123", mergedAt: null, isDraft: false, title: "导出", body: "", baseRefName: "main", mergeable: "MERGEABLE", statusCheckRollup: [],
    files: [{ path: "src/a.ts" }, { path: "src/b.ts" }, { path: "src/c.ts" }], changedFiles: 3, additions: 12, deletions: 4 };
  const recorded = { number: 7, url, state: "open" as const }, work = (pr: Awaited<ReturnType<typeof pullRequestDetails>> | null) =>
    workOf(recorded, "open", null, { pr, same: null, trouble: null, refusedHead: null, byAnother: false, told: false })!;
  says(whole);
  const pr = await pullRequestDetails(repository, url);
  assert.deepEqual(asked(), { args: `pr view ${url} --json=state,headRefOid,mergedAt,mergeCommit,isDraft,title,body,baseRefName,mergeable,files,changedFiles,additions,deletions,statusCheckRollup`, cwd: repository });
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
  assert.deepEqual(await pullRequestState(repository, url), { state: "merged", headRefOid: "abc123", mergedAt: "2026-01-02T03:04:05Z", isDraft: false });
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
