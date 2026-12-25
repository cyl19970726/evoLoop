import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { CLAIM_WINDOW, checkPr, deliveryClaims, evaluatePr, formatPending, loadConfig, makeAdapters, mergePr, pendingMerges, repoRoot, resolveTasks, taskReferences } from "./merge-gate.mjs";

import { attemptLog, auditRequest, githubRequestId } from "./merge-attempt-log.mjs";
import { finishIntent, mergeWithJournal, sweep } from "./merge-worker.mjs";

const T1 = "bcce4633-1111-4222-8333-444455556666"; // the #330 Task: delivered, never accepted
const T2 = "1a886c5b-d5cb-4d62-b026-58d2660f236b"; // an accepted Task
const DOC = "19068463-d1c8-419e-bf61-4d05b9d333a9"; // a Document id, not a Task
const HEAD = "bb46b90a1234567890abcdef1234567890abcdef";

const pr = (over = {}) => ({ number: 339, title: "ci: parallel", state: "OPEN", isDraft: false, baseRefName: "main", headRefName: "ci/x", headRefOid: HEAD,
  body: `Task ${T2.slice(0, 8)}`, statusCheckRollup: [{ name: "app", conclusion: "SUCCESS" }, { name: "docs", conclusion: "SUCCESS" }], ...over });
const delivery = (over = {}) => ({ id: "d1111111-0000-4000-8000-000000000001", createdAt: "2026-11-11T10:00:00Z", submittedByActorId: "dev", technicalEvidence: "新 head:#339 bb46b90a 全绿", reason: "", ...over });
const obs = (over = {}) => ({ id: "o1", deliveryId: "d1111111-0000-4000-8000-000000000001", observer: "requirements-claude-agent", observerKind: "agent", result: "used", createdAt: "2026-11-11T11:00:00Z", ...over });
const taskData = (id, deliveries, observations, consumer = "requirements-claude-agent") => ({ task: { id, title: `Task ${id.slice(0, 8)}` }, proposal: { consumer }, deliveries, observations });
const evaluate = (over = {}) => evaluatePr({ pr: pr(), files: ["scripts/x.mjs"], taskIds: [T1, T2], tasks: new Map([[T2, taskData(T2, [delivery()], [obs()])]]), ...over });

test("Task ids come from the PR description, Document ids are not mistaken for Tasks", () => {
  assert.deepEqual(taskReferences(`Task 1a886c5b and ${DOC} and task: ${T1}`).sort(), [DOC, T1, "1a886c5b"].sort());
  assert.deepEqual(resolveTasks(taskReferences(`Task 1a886c5b ${DOC}`), [T1, T2]), [T2]);
  assert.deepEqual(resolveTasks(["deadbeef"], [T1, T2]), []);
});

test("a Delivery claims a PR head with '#N commit'", () => {
  assert.deepEqual(deliveryClaims("#339 bb46b90a、#342 8fe31bc9(#342 含 #339 提交,base main)"), [{ pr: 339, commit: "bb46b90a" }, { pr: 342, commit: "8fe31bc9" }]);
  assert.deepEqual(deliveryClaims("no pr here abcdef1"), []);
});

// Task 62804062: the two Delivery texts that the gate failed to read on 2026-11-13 (#414 and #413), as they were written.
const REBASE_414 = "#414 rebased onto main 01cf998f, migration 105 kept, all five CI checks green on head 8c8010f.";
const REBASE_413 = "只做 PR #413 变基到 origin/main 8207a373；新 head 4b492a12，其余没有改动。";

test("a rebase Delivery names main's commit first and the new head after it: both are candidates, in the order written", () => {
  assert.deepEqual(deliveryClaims(REBASE_414), [{ pr: 414, commit: "01cf998f" }, { pr: 414, commit: "8c8010f" }]);
  assert.deepEqual(deliveryClaims(REBASE_413), [{ pr: 413, commit: "8207a373" }, { pr: 413, commit: "4b492a12" }]);
  // the old reading took only the first commit after the number, which was main's
  assert.ok(REBASE_414.indexOf("8c8010f") - REBASE_414.indexOf("#414") > 40 && REBASE_414.indexOf("8c8010f") - REBASE_414.indexOf("#414") < CLAIM_WINDOW);
});

test("a claim belongs to the nearest PR number before it: the window stops at the next #N, at a line end and at the window length", () => {
  assert.deepEqual(deliveryClaims("#339 rebased onto main 01cf998f; #342 head 8fe31bc9"), [{ pr: 339, commit: "01cf998f" }, { pr: 342, commit: "8fe31bc9" }]);
  assert.deepEqual(deliveryClaims("#339 on main 01cf998f\nhead bb46b90a"), [{ pr: 339, commit: "01cf998f" }]);
  assert.deepEqual(deliveryClaims(`#339 ${"x".repeat(CLAIM_WINDOW)} bb46b90a`), [], "a commit beyond the window is not about this PR");
});

test("a rebased PR whose Delivery names main first and the new head after it is recognised as accepted (it was refused before)", () => {
  for (const reason of ["#339 rebased onto main 01cf998f, migration kept, all CI checks green on head bb46b90a.", "只做 PR #339 变基到 origin/main 8207a373；新 head bb46b90a，其余没有改动。"]) {
    const result = evaluate({ tasks: new Map([[T2, taskData(T2, [delivery({ technicalEvidence: "", reason })], [obs()])]]) });
    assert.equal(result.verdict, "allow", reason);
    assert.equal(result.accepted.observer, "requirements-claude-agent");
  }
});

test("a Delivery that names only main's commit still does not identify the head", () => {
  const result = evaluate({ tasks: new Map([[T2, taskData(T2, [delivery({ technicalEvidence: "", reason: "#339 rebased onto main 01cf998f, all checks green" })], [obs()])]]) });
  assert.equal(result.verdict, "refuse");
  assert.match(result.reasons.join("\n"), /没有交付写明 "#339 bb46b90a"/);
  assert.match(result.reasons.join("\n"), /01cf998f/, "what the Delivery did say is shown");
});

test("a PR whose current head has a used observation by the designated consumer may merge", () => {
  const result = evaluate();
  assert.equal(result.verdict, "allow");
  assert.equal(result.accepted.observer, "requirements-claude-agent");
});

test("refuses, and says what is missing, when the acceptance is absent, failed, by the wrong person or self-signed", () => {
  const cases = [
    [[], /还没有验收观察/],
    [[obs({ result: "failed" })], /最新观察是 failed/],
    [[obs({ result: "notUsed" })], /最新观察是 notUsed/],
    [[obs({ observer: "someone-else" })], /约定验收者是 requirements-claude-agent/],
    [[obs({ result: "used", createdAt: "2026-11-11T11:00:00Z" }), obs({ id: "o2", result: "failed", createdAt: "2026-11-11T12:00:00Z" })], /最新观察是 failed/],
    [[obs(), obs({ id: "o2", observer: "another-reviewer", observerKind: "agent", result: "failed", createdAt: "2026-11-11T10:00:00Z" })], /最新观察是 failed\(another-reviewer/],
  ];
  for (const [observations, pattern] of cases) {
    const result = evaluate({ tasks: new Map([[T2, taskData(T2, [delivery()], observations)]]) });
    assert.equal(result.verdict, "refuse");
    assert.match(result.reasons.join("\n"), pattern);
  }
});

test("acceptance follows persistent write order when the service clock moves backwards", () => {
  const result = evaluate({ tasks: new Map([[T2, taskData(T2, [delivery()], [
    obs({ id: "o-failed", observer: "another-reviewer", observerKind: "agent", result: "failed", createdAt: "2026-11-11T12:00:00Z" }),
    obs({ id: "o-used", createdAt: "2026-11-11T10:00:00Z" }),
  ])]]) });
  assert.equal(result.verdict, "allow");
  assert.equal(result.accepted.observer, "requirements-claude-agent");
});

test("every task selector blocks a later non-used observation from another permitted observer", () => {
  const observations = [
    obs({ id: "o-used", createdAt: "2026-11-11T11:00:00Z" }),
    obs({ id: "o-failed", observer: "another-reviewer", observerKind: "agent", result: "failed", createdAt: "2026-11-11T10:00:00Z" }),
  ];
  const cases = [
    ["automatic", false, { automatic: true }, true],
    ["legacy text", false, {}, false],
    ["manual", false, manualOptions(), false],
    ["merged automatic", true, {}, true],
    ["merged manual", true, manualOptions(), true],
  ];
  for (const [name, merged, options, withUrl] of cases) {
    const fixed = signedDelivery(339);
    const data = taskData(T2, [fixed], observations, "requirements-claude-agent");
    data.task.currentRevisionId = fixed.taskRevisionId = "current";
    if (merged) data.proposal.completionBoundary = "merged";
    const result = evaluatePr({ pr: pr({ headRefOid: H, ...(withUrl ? { url: prUrl(339) } : {}), mergeStateStatus: "CLEAN" }),
      files: [], taskIds: [T1, T2], options, tasks: new Map([[T2, data]]) });
    assert.equal(result.verdict, "refuse", name);
    assert.equal(result.accepted, undefined, name);
    assert.match(result.reasons.join("\n"), /最新观察是 failed\(another-reviewer/, name);
  }
});

test("the designated consumer who also submitted the Delivery is not an independent acceptance", () => {
  const result = evaluate({ tasks: new Map([[T2, taskData(T2, [delivery()], [obs({ observer: "dev" })], "dev")]]) });
  assert.equal(result.verdict, "refuse");
  assert.match(result.reasons.join("\n"), /不是独立验收/);
});

test("a push after the acceptance changes the head, so the old acceptance no longer counts", () => {
  const result = evaluate({ pr: pr({ headRefOid: "ffffffff1234567890abcdef1234567890abcdef" }) });
  assert.equal(result.verdict, "refuse");
  assert.match(result.reasons.join("\n"), /没有交付写明 "#339 ffffffff".*bb46b90a/s);
});

test("the Delivery must name this PR number, not just any commit", () => {
  const result = evaluate({ pr: pr({ number: 340 }) });
  assert.equal(result.verdict, "refuse");
});

test("REGRESSION #330: a mistyped PR number must not merge a Task's unaccepted PR, with or without --no-task-reason", () => {
  // The merger meant their own documentation PR but typed #330, a code PR whose Task was delivered and never accepted.
  const typo = pr({ number: 330, changedFiles: 1, headRefOid: "cafe0000cafe0000cafe0000cafe0000cafe0000", body: `Task ${T1.slice(0, 8)}`, title: "feat(runtime): run stop request" });
  const tasks = new Map([[T1, taskData(T1, [delivery({ technicalEvidence: "#330 cafe0000 全绿" })], [])]]);
  const files = ["packages/adapter-postgres/migrations/078_run_stop_request.mjs", "docs/architecture/overview.md"];
  const plain = evaluatePr({ pr: typo, files, tasks, taskIds: [T1, T2], options: {} });
  assert.equal(plain.verdict, "refuse");
  assert.match(plain.reasons.join("\n"), /还没有验收观察/);
  const declared = evaluatePr({ pr: typo, files, tasks, taskIds: [T1, T2], options: { noTaskReason: "my doc PR" } });
  assert.equal(declared.verdict, "refuse");
  assert.match(declared.reasons.join("\n"), /只用于文档.*078_run_stop_request/s);
  assert.match(declared.reasons.join("\n"), /输错了 PR 号/);
});

test("a documentation-only PR with no Task needs --no-task-reason and prints a reminder", () => {
  const docs = pr({ number: 347, body: "roadmap", title: "docs: roadmap" });
  const files = ["docs/roadmap.md", "README.md"];
  const refused = evaluatePr({ pr: docs, files, tasks: new Map(), taskIds: [T1, T2], options: {} });
  assert.equal(refused.verdict, "refuse");
  assert.match(refused.reasons.join("\n"), /--no-task-reason/);
  const allowed = evaluatePr({ pr: docs, files, tasks: new Map(), taskIds: [T1, T2], options: { noTaskReason: "release record" } });
  assert.equal(allowed.verdict, "allow");
  assert.match(allowed.warnings.join("\n"), /无 Task 文档\/决定 PR.*release record.*#347/s);
});

test("a code PR without a Task is refused even with --no-task-reason", () => {
  const code = pr({ number: 337, body: "no task mentioned", title: "feat" });
  const result = evaluatePr({ pr: code, files: ["apps/coordinator/src/x.ts"], tasks: new Map(), taskIds: [T1, T2], options: { noTaskReason: "x" } });
  assert.equal(result.verdict, "refuse");
  assert.match(result.reasons.join("\n"), /apps\/coordinator\/src\/x\.ts/);
});

test("draft, closed, wrong base and failing checks are refused even when accepted", () => {
  for (const [over, pattern] of [[{ isDraft: true }, /草稿/], [{ state: "MERGED" }, /不是打开状态/], [{ baseRefName: "dev" }, /目标分支/],
    [{ statusCheckRollup: [{ name: "app", conclusion: "FAILURE" }] }, /app: failure/], [{ statusCheckRollup: [{ name: "app", status: "IN_PROGRESS" }] }, /app: in_progress/],
    [{ statusCheckRollup: [{ name: "app", status: "IN_PROGRESS", conclusion: "" }, { context: "ci/x", state: "PENDING" }] }, /app: in_progress.*ci\/x: pending/]]) {
    const result = evaluate({ pr: pr(over) });
    assert.equal(result.verdict, "refuse");
    assert.match(result.reasons.join("\n"), pattern);
  }
});

const emptyFacts = () => ({ reviews:[], nominatedTasks:[], leaderActorId:"leader" });
const adapterFor = (prs, tasks, log = []) => ({
  reviewFacts: emptyFacts,
  prView(number) {
    const item = prs.find(pr => pr.number === number);
    const files = (item.files ?? []).map(path => ({path}));
    return {...item, files, changedFiles: files.length};
  },
  openNumbers: () => prs.map(pr => pr.number), taskIds: () => [T1, T2], task: id => tasks.get(id),
  merge: (number, head) => { log.push(["merge", number, head]); },
});

test("merge is a preview without --execute and merges exactly the checked head with --execute", async () => {
  const log = [], lines = [];
  const adapter = adapterFor([pr()], new Map([[T2, taskData(T2, [delivery()], [obs()])]]), log);
  const preview = await mergePr({ adapter, number: 339, log: line => lines.push(line) });
  assert.equal(preview.merged, false);
  assert.equal(log.length, 0);
  await mergePr({ adapter, number: 339, execute: true, log: line => lines.push(line) });
  assert.deepEqual(log, [["merge", 339, HEAD]]);
});

test("a push between the check and the merge stops the merge", async () => {
  const log = [];
  const tasks = new Map([[T2, taskData(T2, [delivery()], [obs()])]]);
  const adapter = adapterFor([pr()], tasks, log);
  let reads = 0;
  const original = adapter.prView;
  adapter.prView = number => { reads += 1; const view = original(number); return reads > 1 ? { ...view, headRefOid: "0".repeat(40) } : view; };
  const outcome = await mergePr({ adapter, number: 339, execute: true, log: () => {} });
  assert.equal(outcome.merged, false);
  assert.equal(outcome.headMoved, true);
  assert.equal(log.length, 0);
});

test("--expect-title catches a number that points at a different PR", async () => {
  const log = [];
  const adapter = adapterFor([pr()], new Map([[T2, taskData(T2, [delivery()], [obs()])]]), log);
  const outcome = await mergePr({ adapter, number: 339, options: { expectTitle: "docs:" }, execute: true, log: () => {} });
  assert.equal(outcome.merged, false);
  assert.equal(log.length, 0);
});

test("pending lists only accepted open PRs, longest-waiting first, with the wait", async () => {
  const second = pr({ number: 340, headRefOid: "aaaaaaaa1234567890abcdef1234567890abcdef", body: `Task ${T2.slice(0, 8)}`, title: "second" });
  const t2 = taskData(T2, [delivery(), delivery({ id: "d2", technicalEvidence: "#340 aaaaaaaa" })],
    [obs(), obs({ id: "o9", deliveryId: "d2", createdAt: "2026-11-11T09:00:00Z" })]);
  const unaccepted = pr({ number: 330, changedFiles: 1, headRefOid: "cafe0000cafe0000cafe0000cafe0000cafe0000", body: `Task ${T1.slice(0, 8)}` });
  const adapter = adapterFor([pr(), second, unaccepted], new Map([[T2, t2], [T1, taskData(T1, [], [])]]));
  const now = new Date("2026-11-11T13:00:00Z").getTime();
  const rows = await pendingMerges({ adapter, now });
  assert.deepEqual(rows.map(row => [row.pr, row.waitedMs]), [[340, 4 * 3600e3], [339, 2 * 3600e3]]);
  assert.match(formatPending(rows), /#340 aaaaaaaa 可合并 · 已等 4h00m/);
  const everything = await pendingMerges({ adapter, now, all: true });
  assert.equal(everything.at(-1).pr, 330);
  assert.equal(everything.at(-1).ready, false);
});

test("the config must live outside the repository and name an absolute CLI and a project UUID", () => {
  const ok = JSON.stringify({ cli: ["/opt/evoloop"], project: T2, apiUrl: "http://127.0.0.1:4318" });
  assert.equal(loadConfig(ok, "/etc/merge.json").baseBranch, "main");
  for (const apiUrl of [undefined, "file:///tmp/local", "https://localhost/path", "https://user@localhost"]) {
    assert.throws(() => loadConfig(JSON.stringify({ ...JSON.parse(ok), apiUrl }), "/etc/merge.json"), /apiUrl/);
  }
  assert.throws(() => loadConfig(ok, join(repoRoot, "merge.json")), /outside the repository/);
  assert.throws(() => loadConfig(JSON.stringify({ cli: ["evoloop"], project: T2 }), "/etc/m.json"), /absolute path/);
  assert.throws(() => loadConfig(JSON.stringify({ cli: ["/opt/evoloop"], project: "x" }), "/etc/m.json"), /project UUID/);
});

test("command-line and environment config selectors must name the deployed development config", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-source-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const alternate = join(dir, "alternate.json");
  // An empty config is sufficient: the gate must reject its location before reading it.
  writeFileSync(alternate, "{}");
  for (const command of ["pending", "check", "merge"]) {
    const options = command === "pending" ? [] : ["--pr", "330"];
    for (const selector of [[], ["--config", alternate]]) {
      const result = spawnSync(process.execPath, [join(repoRoot, "scripts/release/merge-gate.mjs"), command, ...options, ...selector], {
        encoding: "utf8", env: { ...process.env, EVOLOOP_MERGE_CONFIG: alternate }
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /开发实例.*固定配置/);
    }
  }
});

test("deployed source gates the merge on its project and acceptance, even with a different ambient API URL", t => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const calls = join(dir, "gh-calls.log");
  const typo = { number: 330, title: "feat(runtime): run stop request", state: "OPEN", isDraft: false, baseRefName: "main", headRefName: "feat/run-stop-request",
    changedFiles: 1, headRefOid: "cafe0000cafe0000cafe0000cafe0000cafe0000", body: `Task ${T1.slice(0, 8)}`, files: [{ path: "packages/adapter-postgres/migrations/078_run_stop_request.mjs" }],
    statusCheckRollup: [{ name: "app", conclusion: "SUCCESS" }] };
  writeFileSync(join(dir, "gh"), `#!/bin/sh\necho "$@" >> ${JSON.stringify(calls)}\ncase "$*" in *"pr merge"*) exit 0;; *) cat ${JSON.stringify(join(dir, "pr.json"))};; esac\n`);
  chmodSync(join(dir, "gh"), 0o755);
  writeFileSync(join(dir, "pr.json"), JSON.stringify(typo));
  writeFileSync(join(dir, "git"), `#!/bin/sh
case "$*" in *" diff "*) node -e 'for (const f of JSON.parse(require("fs").readFileSync(process.argv[1])).files)process.stdout.write(f.path+String.fromCharCode(0))' "${join(dir, "pr.json")}";; *) exit 1;; esac
`);
  chmodSync(join(dir, "git"), 0o755);
  const taskFile = join(dir, "task.json");
  const record = taskData(T1, [delivery({ technicalEvidence: "#330 cafe0000 全绿" })], []);
  writeFileSync(taskFile, JSON.stringify(record));
  writeFileSync(join(dir, "evoloop"), `#!/bin/sh
[ "$EVOLOOP_API_URL" = "http://127.0.0.1:4318" ] || exit 1
case "$1" in get) [ "$2" = "/api/projects/${T2}/merge-review?repository=demo%2Frepo&pr=330" ] || exit 1
echo '{"projectId":"${T2}","repository":"demo/repo","pr":330,"roleId":"b14ec6d9-348a-4737-96c1-42047d023bd8","leaderActorId":"leader","reviews":[{"taskId":"${T1}","head":"${typo.headRefOid}","passed":true,"at":"2026-12-13"}],"nominatedTasks":[]}'
exit 0;; esac
case "$*" in *"--project ${T2}"*) ;; *) exit 1 ;; esac
case "$1" in list) echo '{"items":[{"id":"${T1}"},{"id":"${T2}"}]}';; task) cat ${JSON.stringify(taskFile)};; esac
`);
  chmodSync(join(dir, "evoloop"), 0o755);
  const deploymentPath = "/etc/evoloop/merge-gate.json";
  const fixtureConfig = join(dir, "config.json");
  writeFileSync(fixtureConfig, JSON.stringify({ repo:"demo/repo", cli: [join(dir, "evoloop")], project: T2, apiUrl: "http://127.0.0.1:4318" }));
  // Exercise the CLI with an isolated deployment, without touching the machine's installed gate.
  const runner = join(dir, "runner.mjs");
  writeFileSync(runner, `
    import assert from "node:assert/strict";
import { createHash } from "node:crypto";
    import { readFileSync } from "node:fs";
    import { main } from ${JSON.stringify(import.meta.resolve("./merge-gate.mjs"))};
    await main((path, encoding) => {
      assert.equal(path, ${JSON.stringify(deploymentPath)});
      return readFileSync(${JSON.stringify(fixtureConfig)}, encoding);
    }, ${JSON.stringify(dir)});
  `);
  const invoke = extra => spawnSync(process.execPath, [runner, "merge", "--pr", "330", "--execute", ...extra], {
    encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: join(dir, "xdg-state"), PATH: `${dir}:${process.env.PATH}`, EVOLOOP_API_URL: "http://localhost:9999", EVOLOOP_MERGE_CONFIG: deploymentPath }
  });
  for (const extra of [[], ["--no-task-reason", "my docs PR"]]) {
    const run = invoke(extra);
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stdout, /拒绝合并 PR #330/, run.stderr);
  }
  assert.ok(!readFileSync(calls, "utf8").includes("pr merge"));
  writeFileSync(taskFile, JSON.stringify({ ...record, observations: [obs()] }));
  writeFileSync(join(dir, "pr.json"), JSON.stringify({ ...typo, files: [{ path: "packages/core/src/runtime.ts" }] }));
  // While the real manual command holds its lock in the GitHub writer, run a timer tick on the same host.
  const timerResult = join(dir, "timer-result.json");
  const gh = join(dir, "gh");
  writeFileSync(gh, readFileSync(gh, "utf8").replace('*) exit 0;;', '*) ' + JSON.stringify(process.execPath)
    + " " + JSON.stringify(runner) + " sweep --execute > " + JSON.stringify(timerResult) + ' || exit 2; exit 0;;'));
  const accepted = invoke(["--config", deploymentPath]);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.deepEqual(JSON.parse(readFileSync(timerResult, "utf8")), {busy: true});
  assert.ok(readFileSync(calls, "utf8").includes(`pr merge 330 --repo demo/repo --merge --match-head-commit ${typo.headRefOid}`));
});

// ---- behind-main update, lineage and hand mapping ----

const sha = prefix => prefix.padEnd(40, "0");
const H = sha("abcdef12"), M = sha("1111aaaa"), H2 = sha("2222bbbb"), AUTHOR = sha("3333cccc");
const webflow = (parents, tree = H2) => ({ parents, tree, committerEmail: "noreply@github.com", verified: true });
const handmade = (parents, tree) => ({ parents, tree, committerEmail: "dev@example.com", verified: false });

/** A fake GitHub: commits, which commits are on main, and a PR whose head moves when "Update branch" is requested. */
const world = ({ head = H, behind = true, commits = {}, onMain = [M], afterUpdate = {}, clean = {[`${H}+${M}`]: H2}, checks = [{ name: "app", conclusion: "SUCCESS" }, { name: "docs", conclusion: "SUCCESS" }], tasks, log = [], updateTo = H2 } = {}) => {
  const state = { head, behind, checks };
  const base = { baseRefOid:M, number: 339, title: "ci: parallel", state: "OPEN", isDraft: false, baseRefName: "main", headRefName: "ci/x", body: `Task ${T2.slice(0, 8)}`, changedFiles: 1, files: [{ path: "scripts/x.mjs" }] };
  const view = () => ({ ...base, headRefOid: state.head, mergeStateStatus: state.behind ? "BEHIND" : "CLEAN", statusCheckRollup: state.checks });
  const graph = { [H]: handmade([sha("0000dead")], "t-h"), [M]: webflow([sha("0000dead")]), [H2]: webflow([H, M]), ...commits };
  return { log, state, adapter: {
    reviewFacts: emptyFacts,
    prView: () => view(), openNumbers: () => [339], taskIds: () => [T1, T2],
    task: id => (tasks ?? new Map([[T2, taskData(T2, [delivery({ technicalEvidence: `#339 ${H.slice(0, 8)} 全绿` })], [obs()])]])).get(id),
    commit: async hash => graph[hash] ? { sha: hash, ...graph[hash] } : { sha: hash, parents: [], tree: "x" },
    onMain: async hash => onMain.includes(hash), cleanMergeTree: async (a, b) => clean[`${a}+${b}`] ?? null,
    updateBranch: (number, expected) => { log.push(["update", number, expected]); Object.assign(state, { head: updateTo, behind: false }, afterUpdate); },
    merge: (number, hash) => { log.push(["merge", number, hash]); },
  } };
};
const fast = { headMs: 30, checksMs: 30, intervalMs: 2 };
const quick = () => new Promise(resolvePromise => setTimeout(resolvePromise, 2));
const lines = () => { const out = []; out.log = line => out.push(line); return out; };

test("BEHIND: an accepted PR is reported as needing an update, not as unaccepted, and is not merged without --update-branch", async () => {
  const { adapter, log } = world();
  const out = lines();
  const outcome = await mergePr({ adapter, number: 339, execute: true, log: out.log });
  assert.equal(outcome.merged, false);
  assert.equal(outcome.result.needsUpdate, true);
  assert.match(out.join("\n"), /落后于 main.*--update-branch/);
  assert.equal(log.length, 0);
  const rows = await pendingMerges({ adapter, now: new Date("2026-11-11T13:00:00Z").getTime() });
  assert.equal(rows[0].needsUpdate, true);
  assert.equal(rows[0].ready, false);
  assert.match(formatPending(rows), /#339 abcdef12 已验收，需更新分支 · 已等 2h00m/);
  assert.ok(!/未验收/.test(formatPending(rows)));
});

test("--update-branch asks GitHub to update from the accepted head, waits for checks, and merges only the safe update commit", async () => {
  const { adapter, log } = world();
  const out = lines();
  const outcome = await mergePr({ adapter, number: 339, options: { updateBranch: true }, execute: true, log: out.log, waits: fast, sleep: quick });
  assert.equal(outcome.merged, true);
  assert.deepEqual(log, [["update", 339, H], ["merge", 339, H2]]);
  assert.match(out.join("\n"), /验收头 abcdef12 → 当前头 2222bbbb:只是把 main 合进来的更新/);
});

test("--update-branch without --execute is a preview and requests nothing", async () => {
  const { adapter, log } = world();
  const out = lines();
  const outcome = await mergePr({ adapter, number: 339, options: { updateBranch: true }, log: out.log, waits: fast, sleep: quick });
  assert.equal(outcome.merged, false);
  assert.equal(log.length, 0);
  assert.match(out.join("\n"), /预演.*请求 GitHub 更新分支/);
});

test("checks that fail, never finish, or never start after the update leave the PR unmerged", async () => {
  for (const [checks, pattern] of [
    [[{ name: "app", conclusion: "FAILURE" }, { name: "docs", conclusion: "SUCCESS" }], /更新后的检查没有通过: app: failure/],
    [[{ name: "app", status: "IN_PROGRESS", conclusion: "" }, { name: "docs", conclusion: "SUCCESS" }], /没有完成.*app: in_progress/],
    [[], /检查还没有开始/],
  ]) {
    const { adapter, log } = world({ afterUpdate: { checks } });
    const out = lines();
    const outcome = await mergePr({ adapter, number: 339, options: { updateBranch: true }, execute: true, log: out.log, waits: fast, sleep: quick });
    assert.equal(outcome.merged, false);
    assert.match(out.join("\n"), pattern);
    assert.ok(!log.some(call => call[0] === "merge"));
  }
});

test("if GitHub never produces a new head after the request, nothing is merged", async () => {
  const { adapter, log } = world({ updateTo: H });
  const out = lines();
  const outcome = await mergePr({ adapter, number: 339, options: { updateBranch: true }, execute: true, log: out.log, waits: fast, sleep: quick });
  assert.equal(outcome.merged, false);
  assert.match(out.join("\n"), /PR 头没有变化/);
  assert.ok(!log.some(call => call[0] === "merge"));
});

test("an update that still leaves the PR behind main (main moved again) is not merged", async () => {
  const { adapter, log } = world({ afterUpdate: { behind: true } });
  const out = lines();
  const outcome = await mergePr({ adapter, number: 339, options: { updateBranch: true }, execute: true, log: out.log, waits: fast, sleep: quick });
  assert.equal(outcome.merged, false);
  assert.match(out.join("\n"), /落后于 main/);
  assert.ok(!log.some(call => call[0] === "merge"));
});

// Show the old main until the new head's checks begin, then advance it while CI is running.
function advancingMain(moves, unrelatedHead = false) {
  const {adapter, journal, log} = timerFixture({behind:true});
  const view = adapter.prView;
  const bases = [M, ...Array.from({length:moves}, (_, index) => sha(`f000000${index}`))];
  const heads = [H, H2, sha("b00d0002"), sha("b00d0003")];
  let base = 0, updates = 0, checking = false;
  const audit = [];
  adapter.audit = row => audit.push(row);
  adapter.prView = number => {
    const snapshot = {...view(number), baseRefOid:bases[base], headRefOid:heads[updates],
      mergeStateStatus: updates <= base ? "BEHIND" : "CLEAN",
      statusCheckRollup: checking ? [{name:"app", status:"IN_PROGRESS"}] : allGreen};
    if (unrelatedHead && updates && !checking)
      snapshot.headRefOid = AUTHOR;
    return snapshot;
  };
  adapter.updateBranch = (number, expected) => {
    assert.equal(expected, heads[updates]);
    log.push(["update", number, expected]);
    updates++;
    checking = true;
  };
  adapter.commit = head => {
    const index = heads.indexOf(head);
    return index > 0 ? {sha:head, parents:[heads[index - 1], bases[index - 1]],tree:head}
      : {sha:head, parents:index === 0 ? [] : [H2], tree:head};
  };
  adapter.onMain = (ancestor, head) => bases.includes(ancestor) && (!head || bases.indexOf(ancestor) <= bases.indexOf(head));
  adapter.cleanMergeTree = (first, second) => {
    const index = heads.indexOf(first);
    return bases[index] === second ? heads[index + 1] : null;
  };
  const sleep = async () => {
    checking = false;
    if (base < moves) base++;
  };
  const out = lines();
  const execute = () => auditRequest(adapter, "merge", 339, observed =>
    mergeWithJournal({adapter:observed, journal, mergePr,
      args:{adapter:observed, number:339, options:{updateBranch:true}, waits:fast, sleep, log:out.log}}));
  return {execute, log, audit, out, heads};
}

test("a main advance while CI runs repeats the verified update with a new persisted attempt", async () => {
  const {execute, log, audit, out, heads} = advancingMain(1);
  assert.equal((await execute()).confirmed, true);
  assert.deepEqual(log.slice(0, 3), [["update",339,heads[0]], ["update",339,heads[1]], ["merge",339,heads[2]]]);
  assert.match(out.join("\n"), /主干从 .*重新更新 PR #339/);
  const dispatches = audit.filter(row => row.action === "update" && row.stage === "dispatch");
  const reconciled = audit.filter(row => row.action === "reconcile" && row.originalAction === "update");
  assert.equal(dispatches.length, 2);
  assert.notEqual(dispatches[0].attemptId, dispatches[1].attemptId);
  assert.deepEqual(reconciled.map(row => row.originalAttemptId), dispatches.map(row => row.attemptId));
});

test("main advancing during each CI wait stops at three updates and reports the full candidate head", async () => {
  const {execute, log, out, heads} = advancingMain(3);
  assert.equal((await execute()).merged, false);
  assert.deepEqual(log, heads.slice(0, 3).map(head => ["update",339,head]));
  assert.match(out.join("\n"), new RegExp(`达到 3 次更新上限，当前 PR 头 ${heads[3]}`));
});

test("a different PR head arriving during CI cannot be taken as a completed branch update", async () => {
  const {execute, log, out} = advancingMain(1, true);
  assert.equal((await execute()).merged, false);
  assert.deepEqual(log, [["update",339,H]]);
  assert.match(out.join("\n"), /等待检查期间 PR 头从 .*变为/);
});

test("a head that changes again between the post-update check and the merge stops the merge", async () => {
  const { adapter, log, state } = world();
  let readsSinceUpdate = null;
  const original = adapter.prView, update = adapter.updateBranch;
  adapter.updateBranch = (...args) => { readsSinceUpdate = 0; update(...args); };
  // after the update: 1 read for the new head, 1 for the re-check, 3rd is the read right before merging
  adapter.prView = number => { const view = original(number); if (readsSinceUpdate !== null) readsSinceUpdate += 1; return readsSinceUpdate === 3 ? { ...view, headRefOid: sha("9999ffff") } : view; };
  const outcome = await mergePr({ adapter, number: 339, options: { updateBranch: true }, execute: true, log: () => {}, waits: fast, sleep: quick });
  assert.equal(outcome.merged, false);
  assert.equal(outcome.headMoved, true);
  assert.ok(!log.some(call => call[0] === "merge"));
  assert.ok(state.head === H2);
});

test("author commits or illegal parents after the accepted head are refused and need a new Delivery", async () => {
  const cases = {
    "author commit on top of the accepted head": { head: AUTHOR, behind: false, commits: { [AUTHOR]: handmade([H], "t-author") }, pattern: /不是合并提交/ },
    "author commit on top of a GitHub update": { head: AUTHOR, behind: false, commits: { [AUTHOR]: handmade([H2], "t-author") }, pattern: /不是合并提交/ },
    "merge whose second parent is not on main": { head: H2, behind: false, commits: { [H2]: webflow([H, sha("4444dddd")]) }, pattern: /第二个父提交.*不在 main 上/ },
    "hand-made merge that is not the clean merge": { head: H2, behind: false, commits: { [H2]: handmade([H, M], "t-evil") }, clean: { [`${H}+${M}`]: "t-clean" }, pattern: /无法证明内容只是把 main 合进来/ },
    "hand-made merge when the clean merge cannot be computed": { head: H2, behind: false, commits: { [H2]: handmade([H, M], "t-evil") }, pattern: /无法证明/ },
    "merge with the accepted head as the SECOND parent": { head: H2, behind: false, commits: { [H2]: webflow([M, H]) }, pattern: /第二个父提交.*不在 main 上/ },
  };
  for (const [name, { pattern, ...setup }] of Object.entries(cases)) {
    const { adapter, log } = world(setup);
    const out = lines();
    const outcome = await mergePr({ adapter, number: 339, execute: true, log: out.log });
    assert.equal(outcome.merged, false, name);
    assert.match(out.join("\n"), pattern, name);
    assert.equal(log.length, 0, name);
  }
});

test("a hand-made merge whose content equals the clean merge of H and main is accepted as an equivalent update", async () => {
  const { adapter, log } = world({ head: H2, behind: false, commits: { [H2]: handmade([H, M], "t-clean") }, clean: { [`${H}+${M}`]: "t-clean" } });
  const outcome = await mergePr({ adapter, number: 339, execute: true, log: () => {} });
  assert.equal(outcome.merged, true);
  assert.deepEqual(log, [["merge", 339, H2]]);
});

test("pending shows a PR that was already updated by GitHub as ready, and says it moved since acceptance", async () => {
  const { adapter } = world({ head: H2, behind: false });
  const rows = await pendingMerges({ adapter });
  assert.equal(rows[0].ready, true);
  assert.equal(rows[0].updatedSinceAcceptance, true);
});

test("an unsafe lineage never lets an older acceptance carry over to a later head", () => {
  const result = evaluatePr({ pr: pr({ headRefOid: AUTHOR, mergeStateStatus: "CLEAN" }), files: [], taskIds: [T1, T2], tasks: new Map([[T2, taskData(T2, [delivery({ technicalEvidence: `#339 ${H.slice(0, 8)}` })], [obs()])]]),
    lineage: [{ sha: AUTHOR, safe: false, why: "x" }, { sha: H, safe: false, why: "" }] });
  assert.equal(result.verdict, "refuse");
});

// hand mapping (--delivery / --task)
const manualWorld = (over = {}) => {
  const old = delivery({ technicalEvidence: "基线 deadbeef,没有写 PR 号和头", submittedByActorId: "dev" });
  const tasks = over.tasks ?? new Map([[T2, taskData(T2, [old], [obs()])], [T1, taskData(T1, [delivery({ id: "d9999999-0000-4000-8000-000000000009" })], [])]]);
  return world({ head: H, behind: false, tasks, ...over.world });
};
const manualOptions = (extra = {}) => ({ manual: { deliveryId: "d1111111-0000-4000-8000-000000000001", taskId: T2, ...extra } });

test("hand mapping: a Delivery that does not name the head is accepted only as a loud manual declaration", async () => {
  const { adapter, log } = manualWorld();
  const out = lines();
  const outcome = await mergePr({ adapter, number: 339, options: manualOptions(), execute: true, log: out.log });
  assert.equal(outcome.merged, true);
  assert.match(out.join("\n"), /【人工声明·仅过渡期】.*没有被自动核对,由声明者负责/);
  assert.deepEqual(log, [["merge", 339, H]]);
});

test("hand mapping: a Delivery that does name this PR and head is reported as automatically verified", async () => {
  const { adapter } = manualWorld({ tasks: new Map([[T2, taskData(T2, [delivery({ technicalEvidence: `#339 ${H.slice(0, 8)}` })], [obs()])]]) });
  const { result } = await checkPr({ adapter, number: 339, options: manualOptions() });
  assert.equal(result.verdict, "allow");
  assert.match(result.warnings.join("\n"), /这一项已自动核对/);
});

test("hand mapping refuses a Delivery that belongs to a different Task, or an unknown one", async () => {
  const { adapter, log } = manualWorld();
  const wrongTask = await mergePr({ adapter, number: 339, options: manualOptions({ taskId: T1 }), execute: true, log: () => {} });
  assert.equal(wrongTask.merged, false);
  assert.match(wrongTask.result.reasons.join("\n"), /不属于 Task bcce4633/);
  const unknown = await mergePr({ adapter, number: 339, options: manualOptions({ deliveryId: "d0000000-0000-4000-8000-00000000ffff" }), execute: true, log: () => {} });
  assert.equal(unknown.merged, false);
  assert.equal(log.length, 0);
});

test("hand mapping without --task needs the PR description to name the Task", async () => {
  const noTask = world({ head: H, behind: false });
  noTask.adapter.prView = () => ({ number: 351, title: "fix", state: "OPEN", isDraft: false, baseRefName: "main", headRefName: "x", headRefOid: H, changedFiles: 0, body: "no task id here", mergeStateStatus: "CLEAN", files: [], statusCheckRollup: [{ name: "app", conclusion: "SUCCESS" }] });
  const outcome = await mergePr({ adapter: noTask.adapter, number: 351, options: { manual: { deliveryId: "d1111111-0000-4000-8000-000000000001" } }, execute: true, log: () => {} });
  assert.equal(outcome.merged, false);
  assert.match(outcome.result.reasons.join("\n"), /请加 --task/);
  // naming the Task makes it work, with a warning that the Task was named by hand
  const named = await checkPr({ adapter: noTask.adapter, number: 351, options: manualOptions() });
  assert.equal(named.result.verdict, "allow");
  assert.match(named.result.warnings.join("\n"), /PR 描述里没有 Task 1a886c5b,这是人工指定的归属/);
});

test("hand mapping still needs a used observation from the designated consumer, not the submitter", () => {
  const cases = [
    [[], /还没有验收观察/],
    [[obs({ result: "failed" })], /最新观察是 failed/],
    [[obs({ observer: "someone-else" })], /约定验收者是 requirements-claude-agent/],
  ];
  for (const [observations, pattern] of cases) {
    const result = evaluatePr({ pr: pr({ mergeStateStatus: "CLEAN" }), files: [], taskIds: [T1, T2], options: manualOptions(), tasks: new Map([[T2, taskData(T2, [delivery()], observations)]]) });
    assert.equal(result.verdict, "refuse");
    assert.match(result.reasons.join("\n"), pattern);
  }
  const self = evaluatePr({ pr: pr({ mergeStateStatus: "CLEAN" }), files: [], taskIds: [T1, T2], options: manualOptions(), tasks: new Map([[T2, taskData(T2, [delivery()], [obs({ observer: "dev" })], "dev")]]) });
  assert.equal(self.verdict, "refuse");
  assert.match(self.reasons.join("\n"), /不是独立验收/);
});

test("hand mapping on a BEHIND PR pins the declared head: update succeeds only while nothing but main was added", async () => {
  const good = manualWorld({ world: { behind: true } });
  const done = await mergePr({ adapter: good.adapter, number: 339, options: { ...manualOptions(), updateBranch: true }, execute: true, log: () => {}, waits: fast, sleep: quick });
  assert.equal(done.merged, true);
  assert.deepEqual(good.log, [["update", 339, H], ["merge", 339, H2]]);
  // the head after the update is an author commit on top of the declared head: refused
  const bad = manualWorld({ world: { behind: true, updateTo: AUTHOR, commits: { [AUTHOR]: handmade([H], "t-author") } } });
  const refused = await mergePr({ adapter: bad.adapter, number: 339, options: { ...manualOptions(), updateBranch: true }, execute: true, log: () => {}, waits: fast, sleep: quick });
  assert.equal(refused.merged, false);
  assert.ok(!bad.log.some(call => call[0] === "merge"));
  assert.match(refused.result.reasons.join("\n"), /不在 PR 的更新链上.*不是合并提交/s);
});

// ---- Task b3f61c08: an accepted PR is still refused when another OPEN PR took the same migration number.
const MIG = "packages/adapter-postgres/migrations", SCH = "packages/adapter-postgres/schema";
const withMigrationState = (state, calls) => {
  const prs = [pr({ files: [`${MIG}/111_mine.mjs`, `${SCH}/111_mine.sql`] })];
  const adapter = adapterFor(prs, new Map([[T2, taskData(T2, [delivery()], [obs()])]]));
  adapter.reviewFacts = () => ({ ...emptyFacts(), reviews:[{taskId:T2, head:HEAD, passed:true, at:"2026-12-13"}] });
  adapter.openMigrationState = () => { calls.push("read"); if (state instanceof Error) throw state; return state; };
  return adapter;
};
const other = (number, title, n, name) => ({ number, title, headRefOid: HEAD, isDraft: false, files: [{ path: `${MIG}/${n}_${name}.mjs` }, { path: `${SCH}/${n}_${name}.sql` }] });

test("G1. an accepted PR is refused when another open PR holds its migration number, with both PRs named", async () => {
  const calls = [];
  const adapter = withMigrationState({ prs: [other(339, "mine", "111", "mine"), other(448, "ops alert", "111", "ops")], mainFiles: [] }, calls);
  const { result } = await checkPr({ adapter, number: 339 });
  assert.equal(result.verdict, "refuse");
  assert.ok(result.accepted, "the acceptance itself was fine");
  assert.match(result.reasons.join("\n"), /迁移号 111 同时被多个开放 PR 使用[\s\S]*PR #339[\s\S]*PR #448 ops alert/);
  assert.deepEqual(result.migrationConflicts.map(item => item.number), ["111"]);
});

test("G2. no clash: allowed; a clash between two other PRs does not stop this one; a PR without migration files does not even read the open PRs", async () => {
  const calls = [];
  const clear = withMigrationState({ prs: [other(339, "mine", "111", "mine"), other(500, "x", "120", "x")], mainFiles: [] }, calls);
  assert.equal((await checkPr({ adapter: clear, number: 339 })).result.verdict, "allow");
  const apart = withMigrationState({ prs: [other(339, "mine", "111", "mine"), other(600, "p", "130", "p"), other(601, "q", "130", "q")], mainFiles: [] }, calls);
  assert.equal((await checkPr({ adapter: apart, number: 339 })).result.verdict, "allow");
  const none = adapterFor([pr({ files: ["scripts/x.mjs"] })], new Map([[T2, taskData(T2, [delivery()], [obs()])]]));
  none.openMigrationState = () => { calls.push("should not be read"); return { prs: [], mainFiles: [] }; };
  assert.equal((await checkPr({ adapter: none, number: 339 })).result.verdict, "allow");
  assert.ok(!calls.includes("should not be read"));
});

test("G3. if the open PRs cannot be read, a PR that touches migrations is not let through", async () => {
  const calls = [];
  const adapter = withMigrationState(new Error("gh: HTTP 502"), calls);
  const { result } = await checkPr({ adapter, number: 339 });
  assert.equal(result.verdict, "refuse");
  assert.match(result.reasons.join("\n"), /无法核对其他开放 PR 是否占用同一个迁移号\(gh: HTTP 502\)/);
});

test("architecture gate requests a review for a migration, then merges only with the signed business Task and head", async () => {
  const {adapter,log} = world({behind:false});
  adapter.prFiles = () => [MIG + "/150_add_index.mjs"];
  const facts = emptyFacts();
  adapter.reviewFacts = () => facts;
  adapter.notifyReview = (pr, taskId, leader) => log.push(["notice", pr.headRefOid, taskId, leader]);
  const merge = () => mergePr({adapter,number:339,execute:true,log:()=>{}});
  const blocked = await merge();
  assert.match(blocked.result.reasons.join("\n"), /缺架构审核通过（数据库迁移）/);
  assert.deepEqual(log, [["notice",H,T2,"leader"]]);
  facts.reviews = [{taskId:T1,head:H,passed:true,at:"2026-12-13"}];
  assert.equal((await merge()).merged,false);
  facts.reviews = [{taskId:T2,head:H,passed:true,at:"2026-12-13"}];
  assert.equal((await merge()).merged,true);
  facts.reviews.unshift({taskId:T2,head:H,passed:false,at:"2026-12-14"});
  assert.equal((await merge()).merged,false);
});

test("manual execution rechecks the target, CI and adopted delivery on its final read", async () => {
  for (const change of ["base", "ci", "observation"]) {
    const {adapter, log} = world({behind:false});
    const view = adapter.prView, task = adapter.task;
    let reads = 0;
    adapter.prView = n => {
      const pr = view(n);
      if (++reads !== 3) return pr;
      if (change === "base") return {...pr, baseRefOid:AUTHOR};
      if (change === "ci") return {...pr, statusCheckRollup:[{name:"unit", conclusion:"FAILURE"}]};
      return pr;
    };
    adapter.task = id => {
      const data = task(id);
      return reads === 3 && change === "observation" ? {...data, observations:[]} : data;
    };
    const outcome = await mergePr({adapter, number:339, execute:true, log:()=>{}});
    assert.equal(outcome.result.verdict, "refuse", change);
    assert.deepEqual(log, [], change);
  }
});

test("page copy follows ordinary acceptance unless nominated, including in pending", async () => {
  const {adapter} = world({behind:false});
  adapter.prFiles = () => ["apps/workbench/src/features/tasks/labels.ts"];
  const facts = emptyFacts();
  adapter.reviewFacts = () => facts;
  assert.equal((await pendingMerges({adapter}))[0].ready,true);
  facts.nominatedTasks.push(T2);
  const [row] = await pendingMerges({adapter});
  assert.equal(row.ready,false);
  assert.match(row.blockedBy.join("\n"), /统筹或需求点名/);
});

test("review carries through a clean main update, an author's new commit needs its own review even after new acceptance", async () => {
  for (const head of [H2,AUTHOR]) {
    const {adapter} = world({head,behind:false, commits:{[AUTHOR]:handmade([H],"t-author")},
      clean:{[H+"+"+M]:H2},
      tasks:new Map([[T2,taskData(T2,[delivery({technicalEvidence:"#339 "+head})],[obs()])]])});
    adapter.prFiles = () => ["scripts/release/merge-gate.mjs"];
    adapter.reviewFacts = () => ({...emptyFacts(),reviews:[{taskId:T2,head:H,passed:true,at:"2026-12-13"}]});
    const {result} = await checkPr({adapter,number:339});
    assert.ok(result.accepted);
    assert.equal(result.verdict,head === H2 ? "allow" : "refuse");
  }
});

test("an earlier named review remains valid across nine individually verified main updates", async () => {
  let head = H;
  const commits = {}, clean = {}, onMain = [];
  for (let i = 1; i <= 9; i++) {
    const base = sha("bab" + i), next = sha("dad" + i);
    const tree = "tree-" + i;
    commits[next] = handmade([head, base], tree);
    clean[head + "+" + base] = tree;
    onMain.push(base);
    head = next;
  }
  const tasks = new Map([[T2, taskData(T2, [delivery({ technicalEvidence: "#339 " + head })], [obs()])]]);
  const { adapter } = world({ head, behind: false, commits, clean, onMain, tasks });
  adapter.reviewFacts = () => ({ ...emptyFacts(), reviews: [{ taskId: T2, head: H, passed: true, at: "2026-12-13" }] });
  const check = async () => (await checkPr({ adapter, number: 339 })).result;
  assert.equal((await check()).verdict, "allow");
  delete clean[H + "+" + onMain[0]];
  assert.match((await check()).reasons.join("\n"), /缺架构审核通过/);
});

function noNoticeOperation() {
  throw Object.assign(Error("no journal entry"), {status:1,
    stderr:JSON.stringify({error:{status:404,code:"OPERATION_NOT_FOUND"}})});
}

test("review notices reuse the decision request for a blocked head", async () => {
  const {requestReview} = await import("./architecture-review.mjs");
  const commands = [];
  const cli = (_command,_run,file) => {
    if (_command === "get") return noNoticeOperation();
    const command = JSON.parse(readFileSync(file,"utf8"));
    commands.push(command);
    return {status:"applied", operationId:command.operationId, entityId:command.requestId};
  };
  requestReview(cli,T1,"org/repo","named-leader",pr(),T2);
  requestReview(cli,T1,"org/repo","named-leader",pr(),T2);
  assert.deepEqual(commands[0],commands[1]);
  assert.deepEqual([commands[0].type,commands[0].taskId,commands[0].requestedFrom],["decision.request.create",T2,"named-leader"]);
  // Reviewed without the line on the checks: another request, which says what is missing.
  requestReview(cli,T1,"org/repo","named-leader",pr(),T2,true); requestReview(cli,T1,"org/repo","named-leader",pr(),T2,true);
  const [asked, , more, again] = commands; assert.deepEqual(more, again); assert.notEqual(more.requestId, asked.requestId); assert.notEqual(more.operationId, asked.operationId);
  assert.doesNotMatch(asked.question, /放松检查/); assert.match(more.question, /差“放松检查”那一行[^]*放松检查：没有/);
  requestReview(cli,T1,"org/repo","named-leader",pr({headRefOid:H2}),T2);
  assert.notEqual(commands[0].operationId,commands[4].operationId);
});

test("only matching qualification refusals advance a notice; an uncertain successor keeps its operation", async () => {
  const {requestReview} = await import("./architecture-review.mjs");
  const journal = new Map(), writes = [];
  let mode = "reject";
  function cli(action, target, file) {
    if (action === "get") {
      const row = journal.get(target.split("/").at(-1));
      if (!row) return noNoticeOperation();
      return mode === "mismatch" ? {...row, commandHash: "wrong"} : row;
    }
    if (action === "receipts") throw Error("read unavailable");
    const command = JSON.parse(readFileSync(file, "utf8"));
    writes.push(command);
    if (mode === "unknown") throw Object.assign(Error("response unavailable"), {status:3});
    const actorId = "requester", id = command.operationId;
    const ordered = Object.fromEntries(Object.keys(command).sort().map(key => [key, command[key]]));
    const commandHash = createHash("sha256").update(JSON.stringify({actorId,command:ordered})).digest("hex");
    const result = mode === "apply" ? {status:"applied", operationId:id, entityId:command.requestId}
      : {status:"rejected", operationId:id, code:"INVALID_DECIDER"};
    journal.set(id, {id, actorId, projectId:T1, commandHash, commandType:command.type, result});
    return result;
  }
  const notify = () => requestReview(cli,T1,"org/repo","leader",pr(),T2);
  for (let i = 0; i < 5; i++) assert.throws(notify, /INVALID_DECIDER/);
  assert.equal(new Set(writes.map(command => command.operationId)).size, 5);
  mode = "mismatch";
  assert.throws(notify, /与原命令不符/);
  assert.equal(writes.length, 5);
  mode = "unknown";
  assert.throws(notify, /read unavailable/);
  assert.throws(notify, /read unavailable/);
  mode = "apply";
  notify();
  assert.deepEqual(writes.slice(5), Array(3).fill(writes[5]));
  assert.equal(new Set(writes.map(command => command.requestId)).size, 1);
  notify();
  assert.equal(writes.length, 8, "the applied journal receipt settles the request without another write");
});

test("a lost review-notice receipt is reconciled against its original operation and named request", async () => {
  const {requestReview} = await import("./architecture-review.mjs");
  let command, sends = 0, reads = 0, wrongRequest = false;
  function cli(action, verb, value) {
    if (action === "get") return noNoticeOperation();
    if (action === "command") {
      command = JSON.parse(readFileSync(value,"utf8"));
      sends++;
      throw Object.assign(Error("lost receipt"), {status:3});
    }
    assert.deepEqual([action,verb,value], ["receipts","retry",command.operationId]);
    reads++;
    return {state:"confirmed", operationId:value, result:{status:"applied", operationId:value,
      entityId:wrongRequest ? T1 : command.requestId}};
  }
  const notify = () => requestReview(cli,T1,"org/repo","leader",pr(),T2);
  notify();
  assert.deepEqual([sends,reads],[1,1]);
  wrongRequest = true;
  assert.throws(notify,/原操作回执未核实/);
});

test("published risk families identify production changes and exempt ordinary module, copy and test changes", async () => {
  const {riskReasons} = await import("./architecture-review.mjs");
  for (const path of ["packages/adapter-postgres/schema/150_example.sql","packages/core/src/roles/index.ts",
    "apps/hub/migrations/001_init.sql","apps/hub/src/migrations.ts","apps/coordinator/src/hub/connector.ts",
    "scripts/release/preflight.mjs","apps/coordinator/src/runtime/recovery-authority.ts","apps/coordinator/src/auth.ts",
    "packages/contracts/src/session-messages.ts","packages/connector-wechat/src/main.ts","apps/coordinator/src/message-connectors/retry.ts"]) {
    assert.ok(riskReasons([path]).length,path);
  }
  assert.deepEqual(riskReasons(["packages/core/src/context-budget.ts","apps/workbench/src/features/tasks/labels.ts",
    "packages/core/test/roles.test.ts","scripts/release/merge-gate.test.mjs","docs/development/standards.md"]),[]);
});

const allGreen = ["app", "unit", "integration", "docs", "browser"].map(name => ({ name, conclusion: "SUCCESS" }));

const prUrl = number => `https://github.com/cyl19970726/evoloop/pull/${number}`;
const signedDelivery = (number, fields = {}) => delivery({
  artifactRef: prUrl(number), artifactRevision: H, technicalResult: "passed", technicalEvidence: `#${number} abcdef12`, ...fields,
});

/** A Task that goes by itself, tried in every condition by the one named for it. */
const byItself = data => {
  Object.assign(data.task, { state: "in_progress", currentRevisionId: "rev" });
  Object.assign(data.proposal, { completionBoundary: "used", parts: [{ kind: "pull_request", name: "PR", fromMethod: true }], acceptanceItems: [{ how: "点导出", expect: "有日期" }] });
  for (const delivery of data.deliveries) delivery.taskRevisionId = "rev";
  for (const item of data.observations) if (item.result === "used") item.conditionReview = { taskRevisionId: "rev", format: "perCondition", results: [{ number: 1, condition: "点导出", result: "passed", seen: "有日期" }] };
  return data;
};
const bothLines = "碰钱：没有\n退得回去：能";
const trialBy = (over = {}) => obs({ observer: "dev-check", actorId: "dev-check", ...over });

function timerFixture({ checks = allGreen, observations = [trialBy()], behind = false, press = true } = {}) {
  const record = byItself(taskData(T2, [signedDelivery(339)], observations, "dev-check"));
  const second = byItself(taskData(T1, [signedDelivery(340, {id: "d2"})], [trialBy({ deliveryId: "d2" })], "dev-check"));
  const { adapter, log } = world({ checks, behind, tasks: new Map([[T2, record], [T1, second]]) });
  adapter.repository = () => "cyl19970726/evoLoop"; adapter.ownerAnswer = () => ({ state: "none" });
  const view = adapter.prView;
  const closed = new Map();
  adapter.prView = n => ({ ...view(), number: n, url: prUrl(n), body: `Task ${(n === 340 ? T1 : T2).slice(0, 8)}\n${bothLines}`, ...closed.get(n) });
  adapter.openNumbers = () => [339, 340].filter(n => !closed.has(n));

  adapter.merge = (n, head) => {
    log.push(["merge", n, head]);
    closed.set(n, {state: "MERGED", mergeCommit: {oid: M}, mergedAt: "2026-12-14T12:00:00Z"});
  };
  const reports = [];
  const journal = {
    repo: "cyl19970726/evoloop", baseBranch: "main",
    intent: null,
    remember(intent) { this.intent = intent; },
    publish(...args) { reports.push(args); },
    refresh(number, commit) { log.push(["refresh", number, commit]); },
  };
  const tick = () => sweep({ adapter, journal, checkPr, baseBranch: "main", press, owner: "owner",
    mergePr: args => mergePr({...args, waits: fast, sleep: quick, log: () => {}}) });
  return { adapter, journal, log, reports, tick };
}

test("timer updates one accepted branch and rechecks reviews for the new head before refreshing its mirror and Task", async () => {
  const { tick, adapter, log, reports } = timerFixture({ behind: true });
  const heads = [];
  adapter.prFiles = () => ["apps/hub/src/migrations.ts"];
  adapter.reviewFacts = number => {
    const head = adapter.prView(number).headRefOid;
    heads.push(head);
    return {...emptyFacts(), reviews:[{taskId:T2,head,at:"2026-12-13",passed:true,relaxed:["没有"]}]};
  };
  assert.equal((await tick()).merged, true);
  assert.deepEqual(log, [["update",339,H], ["merge",339,H2], ["refresh",339,M]]);
  assert.ok(heads.includes(H) && heads.includes(H2));
  assert.equal(reports.at(-1)[1], T2);
  assert.ok(reports.at(-1)[2].includes(H2) && reports.at(-1)[2].includes(M));
});

test("timer refuses failed or missing checks, missing acceptance and unavailable or obsolete architecture review", async () => {
  for (const [settings, review, reason] of [
    [{observations: []}, undefined, /还没有验收/],
    [{checks: allGreen.slice(1)}, undefined, /必需检查通过：app/],
    [{checks: [...allGreen, {name:"docs",conclusion:"FAILURE"}]}, undefined, /docs/],
    [{}, emptyFacts, /缺架构审核通过/],
    [{}, () => { throw Error("unavailable"); }, /无法读取.*架构/],
    [{}, () => ({...emptyFacts(), reviews:[{taskId:T2, head:H2, passed:true, at:"2026-12-13"}]}), /缺架构审核通过/],
  ]) {
    const { tick, adapter, reports, log } = timerFixture({ ...settings, behind: true });
    adapter.openNumbers = () => [339];
    if (review) {
      adapter.prFiles = () => ["apps/hub/src/migrations.ts"];
      adapter.reviewFacts = review;
    }
    assert.equal((await tick()).merged, false);
    assert.match(reports[0][2], reason);
    assert.deepEqual(log, []);
  }
});

test("manual and resident entries refuse a later failed observation before updating a branch or merging", async () => {
  const observations = () => [
    obs({ id: "o-used", observer: "dev-check", actorId: "dev-check", createdAt: "2026-11-11T12:00:00Z" }),
    obs({ id: "o-failed", observer: "another-reviewer", observerKind: "agent", actorId: "another-reviewer", result: "failed",
      createdAt: "2026-11-11T10:00:00Z" }),
  ];
  const manual = world({ behind: true, tasks: new Map([[T2, taskData(T2, [signedDelivery(339)], observations(), "dev-check")]]) });
  const manualOptions = { manual: { taskId: T2, deliveryId: "d1111111-0000-4000-8000-000000000001" }, updateBranch: true };
  const manualOutcome = await mergePr({ adapter: manual.adapter, number: 339, options: manualOptions,
    execute: true, log: () => {}, waits: fast, sleep: quick });
  assert.equal(manualOutcome.merged, false);
  assert.match(manualOutcome.result.reasons.join("\n"), /最新观察是 failed\(another-reviewer/);
  assert.deepEqual(manual.log, []);

  const resident = timerFixture({ observations: observations(), behind: true });
  resident.adapter.openNumbers = () => [339];
  const swept = await resident.tick();
  assert.equal(swept.merged, false);
  assert.match(resident.reports.at(-1)[2], /最新观察是 failed\(another-reviewer/);
  assert.deepEqual(resident.log, []);
});

test("a successful update cannot reuse the previous architecture result", async () => {
  const { tick, adapter, log } = timerFixture({ behind: true });
  adapter.prFiles = () => ["apps/hub/src/migrations.ts"];
  adapter.reviewFacts = n => ({...emptyFacts(), reviews:adapter.prView(n).headRefOid === H
    ? [{taskId:T2, head:H, passed:true, at:"2026-12-13", relaxed:["没有"]}] : []});
  assert.equal((await tick()).merged, false);
  assert.deepEqual(log, [["update",339,H]]);
});

test("a mirror outage after merge leaves the exact intent for recovery before another merge", async () => {
  const { tick, adapter, journal, log, reports } = timerFixture();
  adapter.openNumbers = () => log.some(([op]) => op === "merge") ? [] : [339];
  const refresh = journal.refresh;
  journal.refresh = () => { throw Error("offline"); };
  await assert.rejects(tick(), /offline/);
  assert.equal(journal.intent.head, H);
  journal.refresh = refresh;
  await tick();
  assert.equal(journal.intent, null);
  assert.deepEqual(log, [["merge",339,H], ["refresh",339,M]]);
  assert.match(reports.at(-1)[2], /已合并/);
});

test("timer checks the fixed delivery and actual independent signature before updating a branch", async () => {
  const cases = [
    [{artifactRef: "https://github.com/example/other/pull/339"}, {}, null],
    [{artifactRef: prUrl(341)}, {}, null],
    [{artifactRevision: H.slice(0, 8)}, {}, /完整提交/],
    [{artifactRevision: H.slice(0, 8) + "1".repeat(32)}, {}, /要重新交付、重新试/],
    [{technicalResult: "failed"}, {}, /没做成/],
    [{taskRevisionId: "earlier"}, {}, /不属于当前任务修订/],
    [{submittedByActorId: null}, {}, /提交者/],
    [{submittedByActorId: "dev-check"}, {}, /独立验收/],
    [{}, {actorId: "other"}, /签名/],
    [{}, {observerKind: "human"}, /签名/],
  ];
  for (const [deliveryFields, observationFields, expected] of cases) {
    const {adapter, tick, reports, log} = timerFixture({behind: true});
    adapter.openNumbers = () => [339];
    const data = adapter.task(T2);
    Object.assign(data.deliveries[0], deliveryFields);
    Object.assign(data.observations[0], observationFields);
    assert.equal((await tick()).merged, false);
    // Handed in for another PR or repository: this one is nobody's to say anything about.
    if (expected) assert.match(reports[0][2], expected); else assert.deepEqual(reports, []);
    assert.deepEqual(log, []);
  }
});

test("signed delivery identifies the PR and full head without a text claim", async () => {
  const {adapter, tick, log} = timerFixture({behind: true});
  adapter.task(T2).deliveries[0].technicalEvidence = "";
  assert.equal((await tick()).merged, true);
  assert.deepEqual(log, [["update",339,H], ["merge",339,H2], ["refresh",339,M]]);
});

test("timer reconciles a lost merge receipt while GitHub still shows the head open", async () => {
  const {adapter, journal, tick, log, reports} = timerFixture();
  const merge = adapter.merge;
  let requests = 0;
  adapter.openNumbers = () => [339];
  adapter.merge = () => { requests++; throw Error("receipt lost"); };
  await assert.rejects(tick(), /receipt lost/);
  assert.equal(journal.intent.head, H);
  assert.equal((await tick()).waiting, 339);
  assert.match(reports.at(-1)[2], /回执未知/);
  assert.equal(requests, 1);
  merge(339, H); // The original request becomes visible.
  adapter.openNumbers = () => [];
  await tick();
  await tick();
  assert.equal(journal.intent, null);
  assert.deepEqual(log, [["merge",339,H], ["refresh",339,M]]);
  assert.equal(reports.filter(row => row[2].includes("已合并")).length, 1);
});

test("a behind migration PR with a conflict or unreadable inventory yields to a ready PR", async () => {
  for (const unreadable of [false, true]) {
    const {adapter, tick, log, reports} = timerFixture();
    const view = adapter.prView;
    adapter.prView = n => n === 339
      ? {...view(n), changedFiles: 2, files: other(n, "first", "111", "mine").files, mergeStateStatus: "BEHIND"} : view(n);
    adapter.openMigrationState = () => {
      if (unreadable) throw Error("inventory unavailable");
      return {prs: [{...other(339, "first", "111", "mine"), headRefOid: H}, other(448, "other", "111", "other")], mainFiles: []};
    };
    assert.equal((await tick()).merged, true);
    assert.match(reports[0][2], unreadable ? /无法核对/ : /迁移号 111/);
    assert.deepEqual(log, [["merge",340,H], ["refresh",340,M]]);
  }
});

test("a merge command that demonstrably never started can be checked and submitted next tick", async () => {
  const {adapter, journal, tick, log} = timerFixture();
  const merge = adapter.merge;
  adapter.merge = () => { throw Object.assign(Error("missing gh"), {syscall: "spawnSync gh", code: "ENOENT"}); };
  await assert.rejects(tick(), /missing gh/);
  assert.equal(journal.intent, null);
  adapter.merge = merge;
  assert.equal((await tick()).merged, true);
  assert.deepEqual(log, [["merge",339,H], ["refresh",339,M]]);
});

test("unreadable candidate details or incomplete candidate files leave a reason and yield to the next ready PR", async () => {
  for (const failure of ["details", "files"]) {
    const {adapter, tick, reports, log} = timerFixture();
    const view = adapter.prView;
    adapter.prView = number => {
      if (number !== 339) return view(number);
      if (failure === "details") throw Error("detail unavailable");
      return {...view(number), files: [], changedFiles: 2};
    };
    const outcome = await tick();
    assert.equal(outcome.merged, true);
    // Whose it is cannot be told, so it is said to whoever runs the tick and written on nothing.
    assert.match(outcome.unread.map(row => row.why).join(), /PR #339.*(detail unavailable|文件清单不完整)/);
    assert.ok(reports.every(row => row[0] === 340));
    assert.deepEqual(log, [["merge", 340, H], ["refresh", 340, M]]);
  }
});

function cliFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "merge-recover-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const {adapter} = timerFixture();
  const candidate = adapter.prView(339);
  const save = (file, data) => writeFileSync(join(dir, file), JSON.stringify(data));
  const stub = (name, source) => writeFileSync(join(dir, name), source, {mode: 0o700});
  save("package.json", {type:"commonjs"});
  save("pr.json", candidate);
  save("task.json", adapter.task(T2));
  save("config", {repo: "cyl19970726/evoloop", apiUrl: "http://fixture.test", project: T2, cli: [join(dir, "cli")],
    acceptors: ["dev-check"], automation: {stateDir: join(dir, "state"), mirror: dir, progressCli: [join(dir, "cli")], press: true}});
  stub("gh", `#!/bin/sh
case "$1 $2" in
'pr view') cat pr.json ;;
'api --paginate') [ -f merged ] || echo 339 ;;
'pr merge') echo "$*" >> requests; echo 'receipt lost' >&2; exit 1 ;;
*) exit 2 ;;
esac
`);
  stub("cli", `#!/usr/bin/env node
const fs = require('node:fs');
switch(process.argv[2]) {
case 'get': console.log(JSON.stringify({projectId:${JSON.stringify(T2)},repository:'cyl19970726/evoloop',pr:Number(new URL('http://fixture'+process.argv[3]).searchParams.get('pr')),roleId:'b14ec6d9-348a-4737-96c1-42047d023bd8',reviews:[],nominatedTasks:[]})); break;
case 'list': console.log(JSON.stringify({items:[{id:${JSON.stringify(T2)}}, ...(fs.existsSync('additional-task.json') ? [{id:${JSON.stringify(T1)}}] : [])]})); break;
case 'task': console.log(fs.readFileSync(process.argv[3] === ${JSON.stringify(T1)} ? 'additional-task.json' : 'task.json','utf8')); break;
case 'command': {
  const cmd = JSON.parse(fs.readFileSync(process.argv[4],'utf8'));
  fs.appendFileSync('reports', JSON.stringify(cmd) + '\\n');
  console.log(JSON.stringify({status:'applied', operationId:cmd.operationId, entityId:cmd.documentId, version:(cmd.expectedVersion ?? 0)+1}));
  break;
}
default: process.exit(2);
}
`);
  stub("git", `#!/bin/sh
case "$3" in
diff) printf README.md ;;
rev-parse) echo true ;;
fetch|merge-base) echo "$*" >> mirror-log ;;
*) exit 2 ;;
esac
`);
  writeFileSync(join(dir, "entry.mjs"), `
    import {main} from ${JSON.stringify(import.meta.resolve("./merge-gate.mjs"))};
    import {readFileSync} from "node:fs";
    await main(() => readFileSync("config", "utf8"), process.cwd());
  `);
  const invoke = (side, env = {}, flags = []) => spawnSync(process.execPath, ["entry.mjs", ...(side === "timer" ? ["sweep", "--execute"] : [side === "manual" ? "merge" : side, "--pr", "339", ...flags, ...(side === "check" ? [] : ["--execute"])])], {
    cwd: dir, encoding: "utf8", env: {...process.env, ...env, PATH: dir + ":" + process.env.PATH, EVOLOOP_MERGE_CONFIG: "/etc/evoloop/merge-gate.json"},
  });
  return {dir, adapter, candidate, save, stub, invoke};
}

test("the installed timer presses only where the deployment wrote so, and prints what it would do", t => {
  const {dir, invoke} = cliFixture(t), config = JSON.parse(readFileSync(join(dir, "config"), "utf8"));
  for (const press of [undefined, false]) {
    writeFileSync(join(dir, "config"), JSON.stringify({...config, automation:{...config.automation, press}}));
    const said = invoke("timer"); assert.equal(said.status, 0, said.stderr); assert.match(said.stdout, /#339 会合 · /);
    assert.equal(existsSync(join(dir, "requests")), false); assert.match(readFileSync(join(dir, "reports"), "utf8"), /现在只说，不按/);
  }
  writeFileSync(join(dir, "config"), JSON.stringify(config)); invoke("timer"); assert.match(readFileSync(join(dir, "requests"), "utf8"), /pr merge 339/);
});

test("two normal merge commands queue, show the active and waiting PRs, and merge in order", async t => {
  const {dir, stub, save, candidate} = cliFixture(t);
  const nextBase = sha("9867abcd"), secondHead = sha("f005ed12"), updatedHead = sha("ce123abc");
  save("second.json", {...candidate, number:340, url:prUrl(340), title:"second", body:`Task ${T1}`, headRefOid:secondHead});
  save("additional-task.json", taskData(T1, [signedDelivery(340, {artifactRevision:secondHead, technicalEvidence:"#340 f005ed12"})], [obs()]));
  stub("gh", String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const changed = fs.existsSync('merged-339');
const updated = fs.existsSync('updated-340');
const nextBase = '${nextBase}', secondHead = '${secondHead}', updatedHead = '${updatedHead}';
const print = value => console.log(JSON.stringify(value));
if (args[0] === 'pr' && args[1] === 'view') {
  const number = Number(args[2]);
  const pr = JSON.parse(fs.readFileSync(number === 339 ? 'pr.json' : 'second.json'));
  if (number === 340 && changed) {
    pr.baseRefOid = nextBase;
    pr.mergeStateStatus = updated ? 'CLEAN' : 'BEHIND';
    if (updated) pr.headRefOid = updatedHead;
  }
  if (fs.existsSync('merged-' + number)) Object.assign(pr, {state:'MERGED', mergeCommit:{oid:nextBase}, mergedAt:'2026-12-14T12:00:00Z'});
  print(pr);
} else if (args[0] === 'pr' && args[1] === 'merge') {
  const number = Number(args[2]);
  const expected = number === 339 ? '${H}' : updatedHead;
  if (args.at(-1) !== expected) process.exit(4);
  fs.appendFileSync('writes', 'merge ' + number + '\n');
  if (number === 339) {
    const deadline = Date.now() + 8000;
    while (!fs.existsSync('release-first') && Date.now() < deadline)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    if (!fs.existsSync('release-first')) process.exit(5);
  }
  fs.writeFileSync('merged-' + number, '');
} else if (args[0] === 'api' && args[1] === '-X') {
  if (!args.includes('expected_head_sha=' + secondHead) || !changed || updated) process.exit(6);
  fs.appendFileSync('writes', 'update 340\n');
  fs.writeFileSync('updated-340', '');
  process.stdout.write('HTTP/2 202 Accepted\r\nx-github-request-id: 0001:0002\r\n\r\n{}');
} else if (args.at(-1).includes('/compare/')) {
  if (![nextBase + '...' + nextBase, 'main...' + nextBase].some(pair => args.at(-1).endsWith(pair))) process.exit(7);
  print({status:'identical', base_commit:{sha:nextBase}, merge_base_commit:{sha:nextBase}});
} else if (args.at(-1).endsWith('/commits/' + updatedHead)) {
  print({sha:updatedHead, parents:[{sha:secondHead},{sha:nextBase}], commit:{tree:{sha:updatedHead}}});
} else if (args.at(-1).endsWith('/commits/' + secondHead)) {
  print({sha:secondHead, parents:[], commit:{tree:{sha:secondHead}}});
} else process.exit(8);
`);
  stub("git", `#!/bin/sh
case "$3" in
diff) printf README.md ;;
rev-parse) echo true ;;
fetch|merge-base) : ;;
merge-tree) echo '${updatedHead}' ;;
*) exit 2 ;;
esac
`);
  const env = {...process.env, PATH: dir + ":" + process.env.PATH, EVOLOOP_MERGE_CONFIG:"/etc/evoloop/merge-gate.json"};
  const run = (...args) => promisify(execFile)(process.execPath, ["entry.mjs", ...args], {cwd:dir, env, timeout:12000});
  const until = async read => {
    const stop = Date.now() + 5000;
    while (Date.now() < stop) {
      const found = await read();
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve,25));
    }
    assert.fail("timed out reading the merge queue fixture");
  };
  const first = run("merge", "--pr", "339", "--execute");
  first.catch(() => {});
  let second;
  try {
    await Promise.race([until(() => existsSync(join(dir, "writes"))), first.then(() => assert.fail("first merge returned before release"))]);
    second = run("merge", "--pr", "340", "--execute");
    second.catch(() => {});
    const readQueue = async () => JSON.parse((await run("queue", "--json")).stdout);
    const snapshot = await until(async () => {
      const queue = await readQueue();
      return queue.waiting.length === 1 && queue;
    });
    assert.equal(snapshot.active.pr, 339);
    assert.equal(snapshot.waiting[0].pr, 340);
    assert.ok(snapshot.waiting[0].operator);
    assert.deepEqual(JSON.parse((await run("sweep", "--execute")).stdout), {busy:true});
    await new Promise(resolve => setTimeout(resolve, 2200));
    const later = await readQueue();
    assert.equal(later.active.pr, 339);
    assert.equal(later.waiting[0].pr, 340);
    assert.ok(later.active.activeSeconds >= snapshot.active.activeSeconds + 2, JSON.stringify(later.active));
    assert.ok(later.waiting[0].waitSeconds >= snapshot.waiting[0].waitSeconds + 2, JSON.stringify(later.waiting[0]));
    const text = (await run("queue")).stdout;
    const activeSeconds = Number(text.match(/PR #339 .*已处理 (\d+) 秒/)?.[1]);
    const waitingSeconds = Number(text.match(/PR #340 .*排队 (\d+) 秒/)?.[1]);
    assert.ok(activeSeconds >= later.active.activeSeconds, text);
    assert.ok(waitingSeconds >= later.waiting[0].waitSeconds, text);
    assert.equal(readFileSync(join(dir, "writes"),"utf8"), "merge 339\n");
    writeFileSync(join(dir, "release-first"), "");
    const [, finished] = await Promise.all([first, second]);
    assert.match(finished.stdout, /已排队[\s\S]*轮到执行[\s\S]*请求 GitHub 更新[\s\S]*等待检查[\s\S]*已请求合并/);
    const claimedWait = Number(finished.stdout.match(/轮到执行 · 排队 (\d+) 秒/)?.[1]);
    assert.ok(claimedWait >= waitingSeconds, finished.stdout);
    assert.equal(readFileSync(join(dir,"writes"),"utf8"), "merge 339\nupdate 340\nmerge 340\n");
    assert.deepEqual(await readQueue(), {active:null, waiting:[]});
  } finally {
    writeFileSync(join(dir, "release-first"), "");
    await Promise.allSettled([first, second]);
  }
});

function auditFile(dir) {
  const state = join(dir, "state");
  const files = readdirSync(state).filter(name => name.endsWith(".attempts.jsonl"));
  assert.equal(files.length, 1);
  return join(state, files[0]);
}

function auditRows(dir) {
  return readFileSync(auditFile(dir), "utf8").trim().split("\n").map(JSON.parse);
}

test("attempts are scoped by project, instance, repository and target branch", t => {
  const stateDir = mkdtempSync(join(tmpdir(), "gate-scopes-"));
  t.after(() => rmSync(stateDir, {recursive:true, force:true}));
  const config = {project:T1, apiUrl:"https://fixture.test", repo:"one/test", baseBranch:"main", automation:{stateDir}};
  for (const override of [{}, {repo:"ONE/TEST"}, {project:T2}, {apiUrl:"https://other.test"}, {repo:"two/test"}, {baseBranch:"release"}]) {
    const scope = {...config, ...override};
    const append = attemptLog(scope, () => scope.repo, "manual");
    append({pr:339, head:H, action:"check", result:"allowed", reasons:[], requestId:null});
  }
  const counts = readdirSync(stateDir).map(name => readFileSync(join(stateDir,name), "utf8").trim().split("\n").length);
  assert.deepEqual(counts.sort(), [1,1,1,1,2]);
  assert.equal(githubRequestId("HTTP/2.0 200 OK\r\n\r\nx-github-request-id: AA:BB"), null);
  assert.equal(githubRequestId("HTTP/2.0 200 OK\r\nx-github-request-id: private-test-sentinel\r\n\r\n"), null);
});

test("simultaneous appenders leave complete and independently countable records", async t => {
  const stateDir = mkdtempSync(join(tmpdir(), "gate-append-"));
  t.after(() => rmSync(stateDir, {recursive:true, force:true}));
  const run = promisify(execFile);
  const config = {project:T1, apiUrl:"https://fixture.test", baseBranch:"main", automation:{stateDir}};
  const script = `
    import { attemptLog } from ${JSON.stringify(import.meta.resolve("./merge-attempt-log.mjs"))};
    const append = attemptLog(${JSON.stringify(config)}, () => "one/test", "manual");
    for (let i = 0; i < 20; i++) append({pr:Number(process.argv[1]), head:${JSON.stringify(H)}, action:"check",
      stage:"check", sent:false, result:"allowed", reasons:[], requestId:null});
  `;
  await Promise.all([1,2,3,4].map(n => run(process.execPath, ["--input-type=module", "-e", script, String(n)])));
  const [file] = readdirSync(stateDir);
  const rows = readFileSync(join(stateDir,file), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(new Set(rows.map(row => row.attemptId)).size, 80);
  for (const n of [1,2,3,4]) assert.equal(rows.filter(row => row.pr === n).length, 20);
});

test("manual and timer append each request, retaining earlier refusals and only the GitHub header ID", t => {
  const {dir, candidate, invoke, save, stub} = cliFixture(t);
  const secret = "private-test-sentinel";
  save("pr.json", {...candidate, title:secret, isDraft:true});
  assert.equal(invoke("manual").status, 1);
  const first = readFileSync(auditFile(dir), "utf8");
  save("pr.json", {...candidate, mergeStateStatus:"BEHIND"});
  assert.equal(invoke("check").status, 1);
  stub("gh", `#!/bin/sh
case "$1 $2" in
'pr view') cat pr.json ;;
'api --paginate') echo 339 ;;
'api -X') cp updated.json pr.json; printf 'HTTP/2.0 202 Accepted\\r\\nX-Github-Request-Id: AB:CD:EF\\r\\nSet-Cookie: ${secret}\\r\\n\\r\\n${secret}' ;;
'pr merge') cp merged.json pr.json ;;
*) case "$2" in
  */commits/${H2}) echo '{"sha":"${H2}","parents":[{"sha":"${H}"},{"sha":"${M}"}],"commit":{"tree":{"sha":"${H2}"}}}' ;;
  */commits/*) echo '{"sha":"${H}","parents":[],"commit":{"tree":{"sha":"${H}"}}}' ;;
  */compare/*) echo '{"status":"identical","base_commit":{"sha":"${M}"},"merge_base_commit":{"sha":"${M}"}}' ;;
  *) exit 2 ;;
esac ;;
esac
`);
  stub("git", readFileSync(join(dir, "git"), "utf8").replace("diff)", `merge-tree) echo ${H2} ;;\ndiff)`));
  save("updated.json", {...candidate, headRefOid:H2});
  save("merged.json", {...candidate, headRefOid:H2, state:"MERGED", mergedAt:"2026-12-18", mergeCommit:{oid:M}});
  const tick = invoke("timer");
  assert.equal(tick.status, 0, tick.stderr);
  const file = readFileSync(auditFile(dir), "utf8");
  assert.ok(file.startsWith(first));
  assert.ok(!file.includes(secret));
  const rows = auditRows(dir);
  assert.ok(rows.every(row => row.pr === 339 && Number.isFinite(Date.parse(row.time))));
  assert.deepEqual(rows.filter(row => ["merge","update","check"].includes(row.action)).map(row => [row.entry,row.action,row.head,row.result]), [
    ["manual","merge",H,"refused"], ["manual","check",H,"refused"], ["timer","check",H,"refused"],
    ["timer","update",H,"pending"], ["timer","merge",H2,"pending"],
  ]);
  assert.deepEqual(rows[0].reasons, ["draft"]);
  assert.equal(rows.find(row => row.action === "receipt" && row.originalAction === "update").requestId, "AB:CD:EF");
  assert.ok(rows.some(row => row.action === "reconcile" && row.head === H && row.currentHead === H2 && row.result === "updated"));
});

test("audit failure reports a separate diagnostic and leaves the confirmed GitHub result intact", t => {
  const {dir, candidate, invoke, save, stub} = cliFixture(t);
  assert.equal(invoke("check").status, 0);
  const file = auditFile(dir);
  rmSync(file);
  mkdirSync(file);
  save("merged.json", {...candidate, state:"MERGED", mergedAt:"2026-12-18", mergeCommit:{oid:M}});
  stub("gh", `#!/bin/sh
case "$1 $2" in
'pr view') cat pr.json ;;
'pr merge') cp merged.json pr.json ;;
*) exit 2 ;;
esac
`);
  const run = invoke("manual");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /MERGE_AUDIT_WRITE_FAILED/);
  assert.match(readFileSync(join(dir,"reports"), "utf8"), /已合并/);
  const closed = invoke("manual");
  assert.equal(closed.status, 1);
  assert.match(closed.stderr, /MERGE_AUDIT_WRITE_FAILED/);
  assert.match(closed.stdout, /不是打开状态/);

  save("pr.json", candidate);
  save("merged.json", {...candidate, state:"CLOSED"});
  const denied = invoke("manual");
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /MERGE_AUDIT_WRITE_FAILED/);
  assert.match(denied.stderr + denied.stdout, /原头未合并/);
  assert.doesNotMatch(denied.stderr + denied.stdout, /回执未知/);

  save("pr.json", candidate);
  stub("gh", readFileSync(join(dir,"gh"),"utf8").replace("cp merged.json pr.json", "echo lost >> writes; exit 1"));
  assert.equal(invoke("manual").status, 1);
  const retry = invoke("manual");
  assert.match(retry.stderr, /MERGE_AUDIT_WRITE_FAILED/);
  assert.match(retry.stderr, /等待 GitHub/);
  assert.equal(readFileSync(join(dir,"writes"),"utf8"), "lost\n");
});

for (const first of ["manual", "timer"]) {
  test(`${first} sends first: both CLI entry points recover the same lost receipt across restarts`, t => {
    const {dir, candidate, save, invoke} = cliFixture(t);
    const sent = invoke(first);
    assert.equal(sent.status, 1);
    assert.match(sent.stderr, /receipt lost/);
    for (const side of [first === "manual" ? "timer" : "manual", "timer", "timer"]) {
      const retry = invoke(side);
      assert.equal(readFileSync(join(dir, "requests"), "utf8").trim().split("\n").length, 1, "receiver counted merge requests");
      assert.equal(retry.status, side === "manual" ? 1 : 0, retry.stderr);
      assert.match(retry.stdout + retry.stderr, /waiting|等待 GitHub/);
    }
    save("pr.json", {...candidate, state: "MERGED", mergeCommit: {oid: M}, mergedAt: "2026-12-14T05:00:00Z"});
    save("merged", true);
    for (let i = 0; i < 2; i++) {
      const done = invoke("timer");
      assert.equal(done.status, 0, done.stderr);
    }
    const lines = file => readFileSync(join(dir, file), "utf8").trim().split("\n");
    assert.deepEqual(lines("requests"), [`pr merge 339 --repo cyl19970726/evoloop --merge --match-head-commit ${H}`]);
    const reports = lines("reports").map(line => JSON.parse(line));
    const terminal = reports.filter(command => command.body.includes("已合并"));
    assert.equal(terminal.length, 1);
    assert.ok(terminal[0].body.includes(H) && terminal[0].body.includes(M));
    assert.deepEqual(reports.find(cmd => cmd.documentId === terminal[0].documentId).origin, {taskId:T2});
    assert.equal(lines("mirror-log").filter(line => line.includes("fetch --atomic")).length, 1);
  });
}

for (const first of ["manual", "timer"]) {
  test(`${first} updates first: switching callers reconciles the original update before merging`, t => {
    const {dir, candidate, save, invoke, stub} = cliFixture(t);
    const other = first === "manual" ? "timer" : "manual";
    const run = side => invoke(side, {}, ["--update-branch"]);
    const lines = file => readFileSync(join(dir, file), "utf8").trim().split("\n");
    save("pr.json", {...candidate, mergeStateStatus:"BEHIND"});
    stub("gh", `#!/bin/sh
case "$1 $2" in
'api -X') echo "$*" >> updates; echo 'update receipt lost' >&2; exit 1 ;;
'api --paginate') [ -f closed ] || echo 339 ;;
'pr view') cat pr.json ;;
'pr merge') echo "$*" >> merges; echo 'merge receipt lost' >&2; exit 1 ;;
*) case "$2" in
  */commits/${H2}) echo '{"sha":"${H2}","parents":[{"sha":"${H}"},{"sha":"${M}"}],"commit":{"tree":{"sha":"${H2}"}}}' ;;
  */commits/*) echo '{"parents":[],"commit":{"tree":{"sha":"${H}"}}}' ;;
  */compare/*) echo '{"status":"identical","base_commit":{"sha":"${M}"},"merge_base_commit":{"sha":"${M}"}}' ;;
  *) exit 2 ;;
esac ;;
esac
`);
    stub("git", `#!/bin/sh
case "$3" in
diff) printf README.md ;;
merge-tree) echo ${H2} ;;
rev-parse) echo true ;;
fetch|merge-base) echo "$*" >> mirror-log ;;
*) exit 2 ;;
esac
`);
    const sent = run(first);
    assert.match(sent.stderr, /update receipt lost/);
    // Same SHA cannot be both different from B and "identical" to B.
    save("pr.json", {...candidate, headRefOid:H2, baseRefOid:AUTHOR, isDraft:true});
    const originalGh = readFileSync(join(dir,"gh"),"utf8");
    stub("gh", originalGh.replace(`"base_commit":{"sha":"${M}"}`, `"base_commit":{"sha":"${AUTHOR}"}`));
    assert.match(run(other).stdout + readFileSync(join(dir,"reports"),"utf8"), /证据不足/);
    assert.equal(auditRows(dir).filter(row => row.action === "reconcile").at(-1).result, "waiting");
    save("pr.json", {...candidate, mergeStateStatus:"BEHIND"});
    stub("gh",originalGh);
    for (const side of [other, first]) {
      const waiting = run(side);
      assert.match(waiting.stdout + waiting.stderr, /waiting|等待 GitHub/);
    }
    save("pr.json", {...candidate, headRefOid:AUTHOR});
    for (const side of [other, first]) {
      const unproven = run(side);
      assert.match(unproven.stdout + unproven.stderr, /waiting|等待 GitHub/);
    }
    assert.deepEqual(lines("updates"), [`api -X PUT repos/cyl19970726/evoloop/pulls/339/update-branch -f expected_head_sha=${H} --include`]);
    const pending = auditRows(dir);
    assert.ok(pending.some(row => row.action === "receipt" && row.originalAction === "update" && row.result === "unknown" && row.head === H));
    assert.ok(pending.some(row => row.action === "reconcile" && row.result === "waiting" && row.currentHead === H));
    // Confirmed author commit and missing ancestry evidence require different operator diagnostics.
    stub("gh", readFileSync(join(dir,"gh"),"utf8").replace("*/commits/*)", `*/commits/${AUTHOR}) echo '{"sha":"${AUTHOR}","parents":[{"sha":"${H}"}],"commit":{"tree":{"sha":"${AUTHOR}"}}}' ;;\n  */commits/*)`));
    const conflict = run(other);
    assert.equal(conflict.status, 1);
    assert.ok(conflict.stderr.includes(H) && conflict.stderr.includes(AUTHOR));
    assert.match(conflict.stderr, /请发布负责人核对/);
    assert.ok(auditRows(dir).some(row => row.action === "reconcile" && row.result === "conflict"));
    assert.equal(lines("updates").length, 1);
    for (const statusCheckRollup of [
      allGreen.filter(check => check.name !== "browser"),
      allGreen.filter(check => !["browser","app"].includes(check.name)),
      allGreen.map(check => check.name === "browser" ? {...check, conclusion:"", status:"IN_PROGRESS"} : check),
      allGreen.map(check => check.name === "browser" ? {...check, conclusion:"FAILURE"} : check),
    ]) {
      save("pr.json", {...candidate, headRefOid:H2, statusCheckRollup});
      for (const side of [other,first]) run(side);
      assert.ok(!existsSync(join(dir,"merges")), "incomplete or unsuccessful updated-head CI must block both entry points");
    }
    save("pr.json", {...candidate, headRefOid:H2});
    assert.match(run(other).stderr, /merge receipt lost/);
    save("pr.json", {...candidate, headRefOid:H2, state:"MERGED", mergedAt:"2026-12-14T05:00:00Z", mergeCommit:{oid:M}});
    save("closed", true);
    for (let i = 0; i < 2; i++) assert.equal(run("timer").status, 0);
    assert.equal(lines("updates").length, 1);
    assert.deepEqual(lines("merges"), [`pr merge 339 --repo cyl19970726/evoloop --merge --match-head-commit ${H2}`]);
    assert.equal(lines("reports").map(JSON.parse).filter(report => report.body.includes("已合并")).length, 1);
    assert.equal(lines("mirror-log").filter(line => line.includes("fetch --atomic")).length, 1);
  });
}

for (const kind of ["merge","update"]) {
  test(`receiver takes one ${kind} before caller exit: recovery refers to the original dispatch`, t => {
    const {dir,candidate,stub,save,invoke} = cliFixture(t);
    save("pr.json", {...candidate, mergeStateStatus:kind === "update" ? "BEHIND" : "CLEAN"});
    save("terminal", {...candidate, state:"MERGED", mergedAt:"2026-12-18", mergeCommit:{oid:M}});
    stub("gh", `#!/usr/bin/env node
const fs = require("node:fs");
const [cmd,sub] = process.argv.slice(2);
if (cmd === "pr" && sub === "view") console.log(fs.readFileSync("pr.json","utf8"));
else if (sub === "--paginate") console.log("339");
else if (sub === "merge" || sub === "-X") {
  fs.appendFileSync("writes","received\\n");
  if (sub === "merge") fs.copyFileSync("terminal","pr.json");
  process.kill(process.ppid,"SIGKILL"); // Parent is the isolated entry.mjs created by cliFixture.
} else process.exit(2);
`);
    const interrupted = invoke(kind === "merge" ? "timer" : "manual", {}, ["--update-branch"]);
    assert.equal(interrupted.signal,"SIGKILL");
    const before = auditRows(dir);
    const write = before.find(row => row.action === kind && row.stage === "dispatch");
    assert.ok(write && write.result === "pending" && write.sent === null);
    const resumed = invoke(kind === "merge" ? "manual" : "timer");
    assert.equal(resumed.status,0,resumed.stderr);
    const after = auditRows(dir);
    assert.equal(after.filter(row => row.action === kind).length,1);
    assert.ok(after.some(row => row.action === "reconcile" && row.originalAttemptId === write.attemptId &&
      row.result === (kind === "merge" ? "merged" : "waiting")));
    assert.deepEqual(readFileSync(join(dir,"writes"),"utf8").trim().split("\n"),["received"]);
  });
}

for (const side of ["manual","timer"]) {
  test(`a changed journal survives ${side} verification including its pending progress receipt`, t => {
    const {dir,candidate,stub,save,invoke} = cliFixture(t);
    save("pr.json", {...candidate,mergeStateStatus:"BEHIND"});
    const initialGh = readFileSync(join(dir,"gh"),"utf8").replace("'pr merge')", "'api -X') echo update >> requests; exit 1 ;;\n'pr merge')");
    stub("gh",initialGh);
    assert.equal(invoke("manual",{},["--update-branch"]).status,1);
    save("pr.json", {...candidate,headRefOid:H2});
    const journal = join("state",readdirSync(join(dir,"state")).find(file => file.endsWith(".json")));
    const old = JSON.parse(readFileSync(join(dir,journal)));
    const next = {...old, intent:{kind:"merge",number:340,head:AUTHOR,taskId:T2,rejected:true,requestId:"AB:73",attemptId:T1},
      pendingReport:{type:"document.create", projectId:T2, documentId:T1, operationId:DOC, title:"pending", body:"pending"}};
    save("replacement",next);
    stub("gh", `#!/bin/sh
case "$1 $2" in
'pr view') if [ -f seen ]; then mv replacement ${journal}; else touch seen; fi; cat pr.json ;;
*) echo '{"sha":"${H2}","parents":[{"sha":"${H}"}],"commit":{"tree":{"sha":"${H2}"}}}' ;;
esac
`);
    invoke(side);
    assert.deepEqual(JSON.parse(readFileSync(join(dir,journal))),next);
    stub("gh",initialGh);
    save("pr.json",{...candidate,number:340,headRefOid:AUTHOR});
    invoke(side);
    const resumed = JSON.parse(readFileSync(join(dir,journal)));
    assert.deepEqual(resumed.intent,next.intent);
    assert.equal(resumed.pendingReport,null);
    const reports = readFileSync(join(dir,"reports"),"utf8").trim().split("\n").map(JSON.parse);
    assert.equal(reports.filter(report => report.operationId === DOC).length,1);
    assert.match(reports.at(-1).body,/已拒绝.*AB:73/);
    assert.deepEqual(readFileSync(join(dir,"requests"),"utf8").trim().split("\n"),["update"]);
  });
}

test("an explicit GitHub update refusal keeps only the reason and that response's ID", t => {
  const {dir, candidate, invoke, save, stub} = cliFixture(t);
  save("pr.json", {...candidate, mergeStateStatus:"BEHIND"});
  stub("gh", `#!/bin/sh
case "$1 $2" in
'pr view') cat pr.json ;;
'api -X') printf 'HTTP/2.0 422 Unprocessable Entity\\r\\nX-Github-Request-Id: AA:BB\\r\\n\\r\\nprivate-test-sentinel'; exit 1 ;;
*) exit 2 ;;
esac
`);
  assert.equal(invoke("manual", {}, ["--update-branch"]).status, 1);
  const denied = auditRows(dir).find(row => row.action === "receipt" && row.originalAction === "update");
  assert.equal(denied.result, "refused");
  assert.deepEqual(denied.reasons, ["github-refused"]);
  assert.equal(denied.requestId, "AA:BB");
  assert.equal(denied.sent, true);
  assert.ok(!readFileSync(auditFile(dir),"utf8").includes("private-test-sentinel"));
});

test("release owner archives just the matched update once without another GitHub write", t => {
  const {dir, candidate, invoke, save, stub} = cliFixture(t);
  save("pr.json", {...candidate, mergeStateStatus:"BEHIND"});
  stub("gh", `#!/bin/sh
case "$1 $2" in
'api -X') echo update >> writes; exit 1 ;;
'pr merge') echo merge >> writes; exit 1 ;;
'pr view') cat pr.json ;;
*) case "$2" in
  */commits/${AUTHOR}) echo '{"sha":"${AUTHOR}","parents":[{"sha":"${H}"}],"commit":{"tree":{"sha":"${AUTHOR}"}}}' ;;
  *) exit 2 ;;
esac ;;
esac
`);
  assert.equal(invoke("manual", {}, ["--update-branch"]).status, 1);
  const attempt = auditRows(dir).find(row => row.action === "update");
  assert.equal(attempt.sent, null);
  const flags = ["--attempt", attempt.attemptId, "--head", H, "--current-head", AUTHOR,
    "--base-head", M, "--disposition", "superseded", "--evidence", "a".repeat(64)];
  const resolve = () => invoke("resolve-update", {}, flags);
  assert.equal(resolve().status, 1, "cannot resolve an unchanged original head");
  save("pr.json", {...candidate, headRefOid:AUTHOR, baseRefOid:H2});
  assert.equal(resolve().status, 1, "different target head");
  save("pr.json", {...candidate, headRefOid:AUTHOR});
  const stateFile = join(dir,"state",readdirSync(join(dir,"state")).find(name => name.endsWith(".json")));
  const before = JSON.parse(readFileSync(stateFile));
  mkdirSync(stateFile + ".tmp");
  assert.equal(resolve().status, 1, "cannot archive to an unwritable journal");
  assert.deepEqual(JSON.parse(readFileSync(stateFile)), before);
  rmSync(stateFile + ".tmp", {recursive:true});
  const done = resolve();
  assert.equal(done.status, 0, done.stderr);
  const after = JSON.parse(readFileSync(stateFile));
  assert.equal(after.intent, null);
  assert.deepEqual(after.reports, before.reports);
  assert.deepEqual(after.resolvedUpdates[0].intent, before.intent);
  assert.equal(after.resolvedUpdates[0].resolution.evidence, "a".repeat(64));
  assert.ok(after.resolvedUpdates[0].resolution.operator);
  assert.equal(resolve().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(stateFile)), after);
  assert.equal(invoke("manual").status, 1, "original acceptance cannot cover the author's new commit");
  assert.deepEqual(readFileSync(join(dir,"writes"), "utf8").trim().split("\n"), ["update"]);
  const archived = auditRows(dir).filter(row => row.action === "resolve");
  assert.equal(archived.length, 1);
  assert.equal(archived[0].originalAttemptId, attempt.attemptId);
  assert.equal(archived[0].sent, false);
});

test("pinned comparison requires status, base, second parent and common ancestor to agree", () => {
  for (const [parent, common, status, expected] of [
    [M,M,"identical",true], [H,H,"behind",true], [H,M,"ahead",false], [H,H2,"diverged",false],
    [H,H,"identical",null], [M,M,"behind",null], [H,M,"behind",null], [H,H,"ahead",null], [H,H,"diverged",null],
  ]) {
    const comparison = {status, base_commit:{sha:M}, merge_base_commit:{sha:common}};
    const adapter = makeAdapters({repo:"one/test"}, (_gh, args) => {
      assert.ok(args.includes(`repos/one/test/compare/${M}...${parent}`));
      return JSON.stringify(comparison);
    });
    if (expected === null) assert.throws(() => adapter.onMain(parent,M), /比较结果/);
    else assert.equal(adapter.onMain(parent,M), expected);
  }
});

test("pinned update proof distinguishes a different tree, missing evidence, and moving snapshots", async () => {
  for (const scenario of ["changed-tree", "tree-unavailable", "wrong-object", "moving-head", "moving-base", "changed-intent", "clean"]) {
    const {adapter,journal,reports} = timerFixture();
    const intent = {kind:"update", number:339, head:H, taskId:T2};
    journal.remember(intent);
    let reads = 0;
    const view = adapter.prView(339);
    adapter.prView = () => {
      reads++;
      return {...view, headRefOid:reads > 1 && scenario === "moving-head" ? AUTHOR : H2,
        baseRefOid:reads > 1 && scenario === "moving-base" ? AUTHOR : M};
    };
    adapter.commit = () => ({sha:scenario === "wrong-object" ? H : H2, parents:[H,M], tree:H2});
    adapter.onMain = (second,base) => { assert.equal(second,M); assert.equal(base,M); return true; };
    adapter.cleanMergeTree = () => scenario === "tree-unavailable" ? null : scenario === "changed-tree" ? AUTHOR : H2;
    journal.intentMatchesDisk = () => scenario !== "changed-intent";
    if (scenario === "changed-tree") await assert.rejects(finishIntent(adapter,journal), /已改写.*干净合并树不符|已改写.*不符/);
    else await finishIntent(adapter,journal);
    assert.equal(journal.intent, scenario === "clean" ? null : intent);
    if (scenario === "tree-unavailable" || scenario === "wrong-object") assert.match(reports.at(-1)[2], /证据不足/);
    if (scenario === "changed-intent") assert.equal(reports.length, 0);
    if (scenario.startsWith("moving")) assert.match(reports.at(-1)[2], /取证期间/);
  }
});

test("actual merge and sweep re-read the signed review before sending a write", async t => {
  for (const [side, read, verdict] of [
    ["manual",2,"要改"], ["manual",2,"要使用者定"], ["manual",2,"unavailable"], ["manual",2,"通过"],
    ["timer",1,"unavailable"], ["timer",2,"unavailable"], ["timer",3,"unavailable"],
  ]) await t.test(`${side} read ${read}: ${verdict}`, sub => {
    const {dir, adapter, candidate, save, stub, invoke} = cliFixture(sub);
    const config = JSON.parse(readFileSync(join(dir, "config")));
    save("config", {...config, reviewNoticeCli:[join(dir, "notice")]});
    stub("git", readFileSync(join(dir, "git"), "utf8").replace("printf README.md", "printf apps/hub/src/migrations.ts"));
    save("339.json", candidate);
    save("340.json", adapter.prView(340)); save("additional-task.json", adapter.task(T1));
    stub("base-cli", readFileSync(join(dir, "cli"), "utf8"));
    stub("cli", `#!/usr/bin/env node
const fs = require("node:fs"), cp = require("node:child_process");
if (process.argv[2] !== "get") {
  cp.execFileSync("./base-cli", process.argv.slice(2), {stdio:"inherit"});
} else {
  const pr = Number(new URL("http://test"+process.argv[3]).searchParams.get("pr"));
  const reads = pr === 339 ? (fs.existsSync("reads") ? Number(fs.readFileSync("reads")) : 0) + 1 : 0;
  if (pr === 339) fs.writeFileSync("reads", String(reads));
  const verdict = reads === ${read} ? ${JSON.stringify(verdict)} : "通过";
  if (verdict === "unavailable") { console.error("review temporarily unavailable"); process.exit(1); }
  const approved = {taskId:pr === 340 ? ${JSON.stringify(T1)} : ${JSON.stringify(T2)},head:${JSON.stringify(H)},at:"2026-12-13",passed:true,verdict:"通过",relaxed:["没有"]};
  const reviews = verdict === "通过" ? [approved] : [{...approved, at:"2026-12-14", passed:false, verdict},approved];
  console.log(JSON.stringify({projectId:${JSON.stringify(T2)},repository:"cyl19970726/evoloop",pr,roleId:"b14ec6d9-348a-4737-96c1-42047d023bd8",leaderActorId:"leader",reviews,nominatedTasks:[]}));
}
`);
    stub("notice", `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "get") {
  console.error(JSON.stringify({error:{status:404,code:"OPERATION_NOT_FOUND"}}));
  process.exit(1);
}
const cmd = JSON.parse(fs.readFileSync(process.argv[4]));
fs.appendFileSync("notices", JSON.stringify(cmd)+"\\n");
console.log(JSON.stringify({status:"applied", operationId:cmd.operationId, entityId:cmd.requestId}));
`);
    stub("gh", `#!/usr/bin/env node
const fs=require("node:fs"); const [cmd,sub,number]=process.argv.slice(2);
if (cmd === "pr" && sub === "view") {
  const pr=JSON.parse(fs.readFileSync(number+".json"));
  if (fs.existsSync("merged-"+number)) Object.assign(pr,{state:"MERGED",mergedAt:"2026-12-14",mergeCommit:{oid:pr.headRefOid}});
  console.log(JSON.stringify(pr));
} else if (sub === "--paginate") console.log("339\\n340");
else if (sub === "merge") {fs.appendFileSync("writes",number+"\\n");fs.writeFileSync("merged-"+number,"");}
else process.exit(2);
`);
    const run = invoke(side);
    const lines = name => existsSync(join(dir,name)) ? readFileSync(join(dir,name),"utf8").trim().split("\n") : [];
    assert.equal(run.status, side === "manual" && verdict !== "通过" ? 1 : 0, run.stderr);
    assert.deepEqual(lines("writes"), side === "timer" ? ["340"] : verdict === "通过" ? ["339"] : []);
    const notices = lines("notices").map(JSON.parse);
    assert.deepEqual(notices.map(n => [n.taskId,n.requestedFrom]), verdict !== "通过" && read > 1 ? [[T2,"leader"]] : []);
    if (side === "timer") {
      const reports = lines("reports").map(JSON.parse).filter(r => r.body.includes("PR #339"));
      assert.deepEqual(reports[0].origin, {taskId:T2});
      assert.equal(reports.at(-1).documentId, reports[0].documentId);
      assert.match(reports.at(-1).body,/review temporarily unavailable/);
    } else if (verdict !== "通过") assert.ok((run.stdout + run.stderr).includes(verdict));
  });
});

test("if details become unreadable on the final check, the next ready PR can still merge", async () => {
  const {adapter, tick, reports, log} = timerFixture();
  const view = adapter.prView;
  let reads = 0;
  adapter.prView = n => {
    if (n === 339 && ++reads === 4) throw Error("final detail unavailable");
    return view(n);
  };
  assert.equal((await tick()).merged, true);
  assert.ok(reports.some(([number, taskId, body]) => number === 339 && taskId === T2 && body.includes("final detail unavailable")));
  assert.deepEqual(log, [["merge", 340, H], ["refresh", 340, M]]);
});

test("ready and final read failures revise the discovered Task progress and merge its eligible successor", async t => {
  const {dir, adapter, candidate, save, stub, invoke} = cliFixture(t);
  const realGit = execFileSync("which", ["git"], {encoding:"utf8"}).trim();
  const git = (...args) => execFileSync(realGit, args, {cwd:dir, encoding:"utf8"}).trim();
  git("init", "--quiet", "-b", "main");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "fixture");
  git("commit", "--allow-empty", "-qm", "base");
  git("switch", "-qc", "topic");
  writeFileSync(join(dir, "feature"), "feature");
  git("add", "feature");
  git("commit", "-qm", "feature");
  const accepted = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  writeFileSync(join(dir, "other"), "main change");
  git("add", "other");
  git("commit", "-qm", "main");
  const base = git("rev-parse", "HEAD");
  git("switch", "-q", "topic");
  git("merge", "-q", "--no-edit", "main");
  const head = git("rev-parse", "HEAD");
  assert.equal(git("merge-tree", "--write-tree", accepted, base), git("rev-parse", "HEAD^{tree}"));

  const task = adapter.task(T2);
  task.deliveries.find(d => d.artifactRef === prUrl(339)).artifactRevision = accepted;
  save("task.json", task);
  save("additional-task.json", adapter.task(T1));
  save("first.json", {...candidate, headRefOid:head, body:`Tasks ${T1} and ${T2}\n${bothLines}`});
  save("second.json", adapter.prView(340));
  // Git objects come from the isolated checkout. The merge request receiver is a local log.
  stub("git", `#!/bin/sh
case "$3" in
  diff) [ ! -f fail-files ] || exit 1; printf README.md ;;
  fetch) exit 0 ;;
  merge-tree) shift 2; exec "$FIXTURE_GIT" "$@" ;;
  rev-parse) echo true ;;
  merge-base) exit 0 ;;
  *) exit 2 ;;
esac
`);
  stub("gh", `#!/usr/bin/env node
const fs = require("node:fs");
const git = (...args) => require("node:child_process").execFileSync(process.env.FIXTURE_GIT, args, {encoding:"utf8"}).trim();
const [cmd, sub, value] = process.argv.slice(2);
const emit = value => console.log(JSON.stringify(value));
function readEvidence(kind) {
  if (process.env.FAIL_KIND !== kind) return;
  const n = (fs.existsSync("count") ? Number(fs.readFileSync("count")) : 0) + 1;
  fs.writeFileSync("count", String(n));
  if (n === Number(process.env.FAIL_READ)) { if (kind === "files") { fs.writeFileSync("fail-files",""); return; } console.error("fixture evidence unavailable"); process.exit(1); }
}
if (cmd === "pr" && sub === "view") {
  const pr = JSON.parse(fs.readFileSync(value === "339" ? "first.json" : "second.json"));
  if (pr.number === 340 && fs.existsSync("fail-files")) fs.unlinkSync("fail-files");
  if (pr.number === 339) {
    readEvidence("details");
    readEvidence("files");
  }
  if (pr.number === 340 && fs.existsSync("done")) Object.assign(pr,{state:"MERGED",mergedAt:"2026-12-14T00:00:00Z",mergeCommit:{oid:pr.headRefOid}});
  emit(pr);
} else if (sub === "--paginate") console.log("339\\n340");
else if (cmd === "api" && sub.includes("/commits/")) {
  const sha = sub.split("/").pop();
  if (sha === ${JSON.stringify(head)}) readEvidence("commit");
  const parents = git("show","-s","--format=%P",sha);
  emit({sha, parents:parents ? parents.split(" ").map(sha=>({sha})) : [], commit:{tree:{sha:git("show","-s","--format=%T",sha)}}});
} else if (cmd === "api" && sub.includes("/compare/")) {
  readEvidence("compare");
  git("merge-base","--is-ancestor",sub.split("...").pop(),"main"); emit({status:"behind"});
} else if (cmd === "pr" && sub === "merge") {
  fs.appendFileSync("writes", "merge "+value+"\\n"); fs.writeFileSync("done","");
} else { fs.appendFileSync("writes",process.argv.slice(2).join(" ")+"\\n"); process.exit(2); }
`);
  for (const kind of ["commit", "compare", "details", "files"]) {
    for (const read of [2,3]) {
      await t.test(kind + " on " + (read === 2 ? "ready recheck" : "final recheck"), () => {
        for (const path of ["state", "count", "done", "reports", "writes", "fail-files"]) rmSync(join(dir,path), {force:true,recursive:true});
        const run = invoke("timer", {FIXTURE_GIT:realGit,FAIL_KIND:kind,FAIL_READ:String(read)});
        assert.equal(run.status, 0, run.stderr);
        assert.equal(readFileSync(join(dir,"writes"),"utf8"), "merge 340\n");
        const reports = readFileSync(join(dir,"reports"),"utf8").trim().split("\n").map(JSON.parse);
        const blocked = reports.filter(item => item.body.includes("PR #339")).at(-1);
        const original = reports.find(item => item.body.includes("PR #339"));
        assert.deepEqual(original.origin, {taskId:T2});
        assert.equal(blocked.documentId, original.documentId);
        assert.match(blocked.body, {commit:/无法读取提交/, compare:/无法核对父提交/, details:/详情或文件/, files:/详情或文件/}[kind]);
        if (kind === "commit" || kind === "compare") assert.ok(blocked.body.includes(kind === "commit" ? head : base));
        assert.equal(reports.filter(item => item.body.includes("已合并")).length, 1);
      });
    }
  }
});

test("the read-only list and sweep both consider the eligible PR after 200 blocked candidates", async () => {
  const {adapter, tick, log} = timerFixture();
  adapter.openNumbers = () => [...Array.from({length:200}, (_, i) => i + 1), 340];
  const view = adapter.prView;
  adapter.prView = n => ({...view(n), isDraft:n !== 340});
  const rows = await pendingMerges({adapter, all:true});
  assert.equal(rows.length, 201);
  assert.ok(rows.some(row => row.pr === 340 && row.ready));
  assert.equal((await tick()).merged, true);
  assert.deepEqual(log, [["merge",340,H],["refresh",340,M]]);
});

test("a nominated PR without a pass reaches the same named reviewer request from manual and timer", async () => {
  const {adapter, tick, log} = timerFixture();
  adapter.openNumbers = () => [339];
  adapter.reviewFacts = () => ({...emptyFacts(), nominatedTasks:[T2]});
  const {requestReview} = await import("./architecture-review.mjs");
  const notices = [];
  adapter.notifyReview = (pr, task, leader) => requestReview((action, __, file) => {
    if (action === "get") return noNoticeOperation();
    const command = JSON.parse(readFileSync(file, "utf8"));
    notices.push(command);
    return {status:"applied", operationId:command.operationId, entityId:command.requestId};
  }, T1, "cyl19970726/evoloop", leader, pr, task);
  assert.equal((await tick()).merged, false);
  assert.equal(notices.length, 1, "timer notified the named recipient");
  assert.equal((await mergePr({adapter,number:339,execute:true,log:()=>{}})).merged, false);
  assert.deepEqual(notices[1], notices[0]);
  assert.deepEqual([notices[0].requestedFrom, notices[0].taskId], ["leader", T2]);
  assert.deepEqual(log, []);
});


test("sweep forwards the fixed review request for a blocked candidate and reports unconfirmed notices", async () => {
  const {adapter, journal, reports} = timerFixture();
  adapter.openNumbers = () => [339];
  const requests = [];
  adapter.notifyReview = (pr, task, leader) => {
    requests.push([pr.number, pr.headRefOid, task, leader]);
    throw Error("notice receipt unavailable");
  };
  const checked = async () => ({pr:adapter.prView(339),result:{
    verdict:"refuse",goesByItself:T2,reasons:["缺架构审核通过"],awaitingReview:{tasks:[T2],leader:"leader"},
  }});
  const result = await sweep({adapter,journal,baseBranch:"main",press:true,checkPr:checked,
    mergePr:() => assert.fail("awaiting review")});
  assert.equal(result.merged,false);
  assert.deepEqual(requests,[[339,H,T2,"leader"]]);
  assert.match(reports[0][2],/缺架构审核通过[\s\S]*待架构审核提示未确认/);
});

test("merge-boundary Task uses the newest delivery's PR and full revision on automatic matching and explicit selection", async () => {
  const url = "https://github.com/example/repo/pull/339";
  const original = delivery({ artifactRef: url, artifactRevision: H, technicalResult: "passed", technicalEvidence: "" });
  const signature = {actorId: "requirements-claude-agent"};
  const record = taskData(T2, [original], [obs(signature)]);
  record.proposal.completionBoundary = "merged";
  record.task.currentRevisionId = original.taskRevisionId = "current-revision";
  const { adapter } = world({ behind: false, tasks: new Map([[T2, record]]) });
  const view = adapter.prView;
  let head = H;
  adapter.prView = () => ({ ...view(), url, headRefOid: head });
  const inspect = async (options = {}) => (await checkPr({ adapter, number: 339, options })).result;
  assert.equal((await inspect()).verdict, "allow");
  head = H2; // A verified main-only update of the accepted H.
  assert.equal((await inspect()).accepted.headSha, H);
  head = AUTHOR;
  assert.equal((await inspect()).verdict, "refuse");
  assert.equal((await inspect({manual: {deliveryId: original.id}})).verdict, "refuse");
  const second = {...original, id: "replacement", artifactRevision: AUTHOR};
  record.deliveries.push(second);
  assert.equal((await inspect()).verdict, "refuse");
  record.observations.push(obs({ ...signature, deliveryId: second.id }));
  assert.equal((await inspect()).accepted.deliveryId, second.id);
  head = H;
  assert.equal((await inspect({manual: {deliveryId: original.id}})).verdict, "refuse");
});

test("both merge-boundary entry points require the current accepted delivery and clean tree evidence at each step", async () => {
  const url = "https://github.com/example/repo/pull/339";
  const accepted = delivery({ artifactRef: url + "/changes/" + M + "?view=split#diff-abc", artifactRevision: H, technicalResult: "passed", taskRevisionId: "revision-1" });
  const signed = obs({ actorId: "requirements-claude-agent" });
  const data = taskData(T2, [accepted], [obs({result: "failed", createdAt: "2026-11-12T00:00:00Z"}), signed]);
  data.proposal.completionBoundary = "merged";
  data.proposal.acceptanceMode = "independent_agent";
  data.task.currentRevisionId = accepted.taskRevisionId;
  const parent = sha("aaaa0001"), tip = sha("aaaa0002");
  const {adapter, log} = world({head: tip, behind: false, tasks: new Map([[T2, data]]),
    commits: {[tip]: webflow([H2, parent], "tree-2")}, onMain: [M, parent]});
  const view = adapter.prView;
  adapter.prView = n => ({...view(n), url});
  const trees = new Map([[`${H}+${M}`, H2], [`${H2}+${parent}`, "tree-2"]]);
  adapter.cleanMergeTree = (first, second) => trees.get(`${first}+${second}`) ?? null;
  for (const mapping of [{}, {manual: {taskId: T2, deliveryId: accepted.id}}]) {
    const options = {...mapping, updateBranch: true};
    const check = async () => (await checkPr({adapter, number: 339, options})).result;
    assert.equal((await check()).accepted?.headSha, H, "later write wins even after a clock rollback");
    const blocked = async pattern => {
      const {merged, result} = await mergePr({adapter, number: 339, options, execute: true, log: () => {}});
      assert.equal(merged, false);
      assert.match(result.reasons.join(" "), pattern);
      assert.deepEqual(log, []);
    };
    for (const tree of [null, "different-tree"]) {
      trees.set(`${H}+${M}`, tree);
      await blocked(/合并树/);
    }
    trees.set(`${H}+${M}`, H2);
    data.task.currentRevisionId = "revised-conditions";
    await blocked(/当前任务修订/);
    data.task.currentRevisionId = accepted.taskRevisionId;
    data.observations.push({...signed, actorId: "another-actor"});
    await blocked(/本人/);
    data.observations.pop();
    data.deliveries.unshift({...accepted, artifactRef: url.replace("example", "other") + "/files#diff-def"});
    await blocked(/不同的仓库或 PR/);
    data.deliveries[0].artifactRef = "#339";
    await blocked(/核对任务绑定/);
    data.deliveries.shift();
  }

});

test("both fixed delivery selectors follow every proved first parent across eight and more main updates", async () => {
  const url = "https://github.com/example/repo/pull/339";
  const original = delivery({ artifactRef: url + "#diff-abc", artifactRevision: H,
    technicalResult: "passed", taskRevisionId: "current" });
  const record = taskData(T2, [original], [obs({actorId: "requirements-claude-agent"})]);
  record.proposal.completionBoundary = "merged";
  record.task.currentRevisionId = original.taskRevisionId;
  const tips = [H], commits = {}, onMain = [], clean = {};
  for (let i = 1; i <= 10; i++) {
    const parent = sha("f" + i.toString(16)), tip = sha("e" + i.toString(16));
    const first = tips.at(-1);
    commits[tip] = webflow([first, parent], "tree-" + i);
    clean[first + "+" + parent] = commits[tip].tree;
    tips.push(tip);
    onMain.push(parent);
  }
  const {adapter, state, log} = world({behind: false, tasks: new Map([[T2, record]]), commits, onMain, clean});
  const view = adapter.prView;
  adapter.prView = () => ({...view(), url});
  for (const options of [{}, {manual: {taskId: T2, deliveryId: original.id}}]) {
    for (const tip of tips) {
      state.head = tip;
      const {result} = await checkPr({adapter, number: 339, options});
      assert.equal(result.verdict, "allow", result.reasons.join(" "));
      assert.equal(result.accepted.headSha, H);
    }
    const oldest = H + "+" + onMain[0];
    const expected = clean[oldest];
    delete clean[oldest];
    const attempt = await mergePr({adapter, number: 339, execute: true, options, log: () => {}});
    assert.equal(attempt.merged, false);
    assert.deepEqual(log, []);
    clean[oldest] = expected;
  }
});
