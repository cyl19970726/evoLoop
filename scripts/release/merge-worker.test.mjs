import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { makeAdapters } from "./merge-gate.mjs";
import { releaseState } from "./merge-worker.mjs";

test("merge status survives restart and retries the very same document revision after a lost acknowledgement", t => {
  const dir = mkdtempSync(join(tmpdir(), "merge-journal-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const config = {project: "project", repo: "owner/repo", baseBranch: "main", automation: {stateDir: dir, mirror: dir}};
  const commands = [];
  const adapter = { write(command) {
    commands.push(command);
    if (commands.length === 2) throw Error("lost acknowledgement");
    return {status: "applied", operationId: command.operationId, entityId: command.documentId, version: (command.expectedVersion ?? 0) + 1};
  } };
  const journal = releaseState(config, adapter);
  journal.publish(7, "task", "waiting");
  journal.remember({ number: 7, head: "head", taskId: "task" });
  assert.throws(() => journal.publish(7, "task", "merged"), /lost acknowledgement/);
  const recovered = releaseState(config, adapter);
  assert.deepEqual(recovered.intent, journal.intent);
  recovered.publish(7, "task", "merged");
  recovered.publish(7, "task", "merged");
  assert.equal(commands.length, 3);
  assert.deepEqual(commands[0].origin, {taskId: "task"});
  assert.deepEqual(commands[2], commands[1]);
  assert.equal(commands[2].expectedVersion, 1);
});

test("refresh advances the registered bare mirror including the main ref used by Task completion", t => {
  const dir = mkdtempSync(join(tmpdir(), "merge-mirror-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const git = (...args) => execFileSync("git", args, {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]}).trim();
  const upstream = join(dir, "upstream"), mirror = join(dir, "mirror.git");
  git("init", "-b", "main", upstream);
  const commit = message => git("-C", upstream, "-c", "user.name=test", "-c", "user.email=test@example.org",
    "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", message);
  commit("old main");
  git("clone", "--bare", upstream, mirror);
  git("-C", mirror, "update-ref", "refs/remotes/origin/main", "HEAD");
  const old = git("-C", mirror, "rev-parse", "HEAD");
  commit("PR head");
  const head = git("-C", upstream, "rev-parse", "HEAD");
  git("-C", upstream, "update-ref", "refs/pull/7/head", head);
  commit("merged");
  const merged = git("-C", upstream, "rev-parse", "HEAD");
  const config = {project:"project", repo:"owner/repo", baseBranch:"main", automation:{stateDir:join(dir,"state"), mirror}};
  const journal = releaseState(config, {});
  journal.refresh(7, merged);
  assert.notEqual(old, merged);
  assert.equal(git("-C", mirror, "rev-parse", "refs/remotes/origin/main"), merged);
  assert.equal(git("-C", mirror, "rev-parse", "refs/evoloop/pull/7/head"), head);
});

test("deployment adapter binds architecture evidence to the project, repo and full head", () => {
  const config = { project: "project", apiUrl: "http://instance.test", repo: "owner/repo", baseBranch: "main", automation: {architectureCheck: "/release/architecture-check"} };
  let override;
  const adapter = makeAdapters(config, (file, args, {input, env}) => {
    assert.equal(env.EVOLOOP_API_URL, config.apiUrl);
    assert.equal(file, config.automation.architectureCheck);
    assert.deepEqual(args, []);
    return JSON.stringify({...JSON.parse(input), verdict: "not-required", evidence: "fixed-record", ...override});
  });
  assert.equal(adapter.architecture(710, "head", "task").verdict, "not-required");
  for (override of [{projectId:"elsewhere"}, {repo:"other/repo"}, {head:"old"}, {taskId:"wrong"}, {pr:7}])
    assert.equal(adapter.architecture(710, "head", "task"), null);
});
