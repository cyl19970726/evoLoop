// How the state of a recorded pull request is asked of `gh` (apps/coordinator/src/own-sessions/git.ts `pullRequestState`):
// by its address, in the repository while it is there, and given up on when it takes too long or the service stops.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pullRequestState } from "../src/own-sessions/git.js";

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
