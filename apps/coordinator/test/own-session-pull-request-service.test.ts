// The pull request of an own Session on the whole built service: nothing happens while nobody is named to try it, and once somebody is,
// it becomes a Task that reaches the tester's own Session. The parts are tested by themselves in
// packages/adapter-postgres/test/own-session-pull-request-work.test.ts; here it is how main.ts puts them together. Waits a real minute:
// checks count as passed when two looks in a row, a minute apart, saw them so.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import type { OwnSessionWork } from "@evoloop/contracts/own-sessions";
import { as, at, leader, ok, origin, over, projectId, restart, rows, serviceLog, tokens, until, wait } from "./own-session-harness.js";

const tester = "只管任务和文档的席位", sender = "requirements", address = (number: number) => `https://github.com/example/app/pull/${number}`;
const configuration = () => JSON.parse(readFileSync(at("integrations.json"), "utf8"));
const body = "导出的文件名带上日期。\n\n怎么试：打开导出页，点导出；应该看到：下来一份带日期的文件\n在哪用：导出页\n改页面：不改\n碰钱：没有\n退得回去：能\n";
/** What `gh pr view` answers of it from now on. */
const says = (number: number, check: string, mergeable = "MERGEABLE", head = String(number % 10).repeat(40)) => writeFileSync(at(`gh/${number}.json`), JSON.stringify({ state: "OPEN", headRefOid: head, mergedAt: null, isDraft: false,
  title: `导出的文件名带日期 ${number}`, body, baseRefName: "main", mergeable, files: [{ path: "src/money.js" }], changedFiles: 1, additions: 7, deletions: 2,
  statusCheckRollup: [{ __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: check, detailsUrl: job(number) }] }));
const job = (number: number) => `${address(number).replace(/pull\/\d+$/, "")}actions/runs/${number}/job/${number}`;
const calls = () => existsSync(at("gh/calls")) ? readFileSync(at("gh/calls"), "utf8").trim().split("\n") : [];
const tasks = async () => Number((await rows("SELECT count(*) AS n FROM task WHERE project_id=$1", [projectId]))[0]!.n);
const heard = async (sessionId: string) => (await rows<{ content: string }>("SELECT content FROM session_message WHERE project_id=$1 AND session_id=$2 ORDER BY created_at", [projectId, sessionId])).map(row => row.content);

/** An own Session with a pull request recorded for it, as its own button records it. */
async function opened(number: number, check: string) {
  says(number, check);
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "改一下导出", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const view = await over(id);
  await rows("UPDATE own_session SET pull_request_number=$3,pull_request_url=$4,pull_request_state='open',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, id, number, address(number)]);
  return { id, sessionId: view.sessionId as string, number };
}
const work = async (id: string): Promise<OwnSessionWork | undefined> => (await ok(`/own-sessions/${id}`)).work;

/** The tester and the Leader as an instance has them: a Session each, a CLI that signs as the tester, and who sends to whom. */
async function team() {
  const [role] = await rows<{ role_id: string }>("SELECT role_id FROM role_definition WHERE project_id=$1 AND role_id NOT IN (SELECT role_id FROM own_session_role)", [projectId]), roleId = role!.role_id;
  const seats = { leader: { id: randomUUID(), cwd: at("work/leader") }, tester: { id: randomUUID(), cwd: at("work/tester") } }, both = Object.values(seats);
  for (const { cwd } of both) mkdirSync(cwd, { recursive: true });
  execFileSync("git", ["clone", "-q", at("origin.git"), at("mirror")], { stdio: "ignore" });
  execFileSync("git", ["-C", at("mirror"), "remote", "set-url", "origin", "https://github.com/example/app.git"]);
  writeFileSync(at("bin/header"), `authorization: Bearer ${tokens.seat}\n`, { mode: 0o600 });
  writeFileSync(at("bin/cli"), `#!/bin/sh\nexec /usr/bin/curl -sf -H '@${at("bin/header")}' "${origin}$2"\n`, { mode: 0o755 });
  const now = configuration(), [mine] = now.ownSessions.projects;
  writeFileSync(at("integrations.json"), JSON.stringify({ ...now,
    runtime: { ...now.runtime, grants: both.map(({ cwd }) => ({ projectId, actorId: leader, roleId, authorizationScope: "project", cwd, model: "gpt-6-sol" })),
      materialCli: [{ projectId, sessionId: seats.tester.id, sessionActorId: leader, cliActorId: tester, command: at("bin/cli") }] },
    sessionMessages: { ...now.sessionMessages, grants: [{ projectId, sessionId: seats.leader.id, senderActorId: sender, receiverActorId: leader, receiverRoleId: roleId, cwd: seats.leader.cwd, enabled: true },
      { projectId, sessionId: seats.tester.id, senderActorId: sender, receiverActorId: tester, receiverRoleId: roleId, cwd: seats.tester.cwd, enabled: true }] },
    leaderResultNotices: { enabled: true, targets: [{ projectId, sessionId: seats.leader.id, receiverRoleId: roleId, receiverActorId: leader, senderActorId: sender }] },
    automaticAcceptance: [{ projectId, sessionId: seats.tester.id, recipient: tester, sender }],
    repositories: [{ projectId, repositoryId: "app", root: at("mirror"), allowedPaths: ["src"] }],
    ownSessions: { projects: [{ ...mine, acceptorActorId: tester }] } }), { mode: 0o600 });
  await restart();
  for (const { id, cwd } of both) {
    const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.leader}` },
      body: JSON.stringify({ projectId, operationId: randomUUID(), type: "runtime.session.reserve", sessionId: id, roleId, cwd, authorizationScope: "project", model: "gpt-6-sol" }) }).then(value => value.json());
    assert.equal(reply.status, "applied", JSON.stringify(reply));
  }
  await until("both Sessions are ready", () => rows<{ state: string }>("SELECT state FROM runtime_session WHERE project_id=$1 AND session_id=ANY($2)", [projectId, both.map(value => value.id)]), value => value.every(row => row.state === "ready"));
  return { leader: seats.leader.id, tester: seats.tester.id };
}

test("nobody is named to try it: the pull request is only looked at, as before", async () => {
  mkdirSync(at("bin"), { recursive: true }); mkdirSync(at("gh"), { recursive: true });
  writeFileSync(at("bin/gh"), `#!/bin/sh\necho "$1 $2 $4" >> '${at("gh/calls")}'\nif [ "$1" = api ]; then [ -f '${at("gh/fails")}' ] && { /bin/cat '${at("gh/fails")}' >&2; exit 1; }; exec /bin/cat '${at("gh/logs.json")}'; fi\nexec /bin/cat '${at("gh")}'/"\${3##*/}".json\n`, { mode: 0o755 });
  const before = await tasks(), one = await opened(11, "SUCCESS"), said = await heard(one.sessionId);
  await until("it was looked at", async () => calls(), value => value.some(line => line.startsWith("pr view")));
  await wait(2000);
  // The other one is whether it is logged in at all.
  assert.deepEqual([...new Set(calls())].sort(), ["pr list --json=number", "pr view --json=state,headRefOid,baseRefName,mergedAt,isDraft,mergeable,statusCheckRollup"], "one question, and nothing beside it");
  const view = await ok(`/own-sessions/${one.id}`);
  assert.equal("work" in view, false); assert.equal(view.pullRequest.state, "open");
  const { at: when, ...checks } = view.checks;
  assert.deepEqual([typeof when, checks], ["string", { head: "1".repeat(40), items: [{ name: "unit", status: "success", detailsUrl: job(11) }], more: 0, conflict: "none" }]);
  // Asked for, it is asked at once, and what comes back says it: also that all that is committed is there, until there is more.
  const git = (...args: string[]) => execFileSync("git", ["-C", at("app"), "-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { encoding: "utf8" }).trim(), branch = `refs/heads/${view.branch}`, tip = git("rev-parse", branch);
  says(11, "FAILURE", "CONFLICTING", tip); await wait(3000);
  const now = (await ok(`/own-sessions/${one.id}/checks`, { operationId: randomUUID() })).checks;
  assert.deepEqual([now.items[0].status, now.conflict, now.head, now.pushed], ["failure", "conflict", tip, true]);
  git("update-ref", branch, git("commit-tree", `${tip}^{tree}`, "-p", tip, "-m", "more")); const { checks: ahead } = await ok(`/own-sessions/${one.id}`); assert.deepEqual(["pushed" in ahead, ahead.unpushed], [false, true], "at once, without GitHub being asked"); git("update-ref", branch, tip); assert.equal("unpushed" in (await ok(`/own-sessions/${one.id}`)).checks, false);
  assert.equal((await as(tokens.other)(`/own-sessions/${one.id}/checks`, { operationId: randomUUID() })).status, 404);
  // Once it is merged, what it was merged with stays: nobody asks for it again. Of one that was closed nothing is.
  const ended = async (number: number, state: "merged" | "closed") => {
    const it = await opened(number, "SUCCESS"), told = JSON.parse(readFileSync(at(`gh/${number}.json`), "utf8")); await until("it was read", () => ok(`/own-sessions/${it.id}`), value => !!value.checks?.at);
    writeFileSync(at(`gh/${number}.json`), JSON.stringify({ ...told, state: state.toUpperCase(), mergedAt: state === "merged" ? "2026-01-02T03:04:05Z" : null, mergeable: "UNKNOWN" })); await wait(3000); await ok(`/own-sessions/${it.id}/checks`, { operationId: randomUUID() });
    await until(`it is known to be ${state}`, () => ok(`/own-sessions/${it.id}`), value => value.pullRequest.state === state);
    // Two scans later it is still there.
    await wait(11_000); return (await ok(`/own-sessions/${it.id}`)).checks;
  };
  const merged = await ended(14, "merged"); assert.deepEqual([merged.items, merged.conflict, "pushed" in merged, "unpushed" in merged], [[{ name: "unit", status: "success", detailsUrl: job(14) }], "unknown", false, false]);
  assert.equal(await ended(15, "closed"), undefined);
  // The log of one that is shown, and of no other.
  const log = (address: string, who = as(tokens.owner)) => who(`/own-sessions/${one.id}/checks/log?url=${encodeURIComponent(address)}`);
  assert.deepEqual([(await log(job(12))).status, (await log(job(11), as(tokens.other))).status], [404, 404]);
  for (const [said, status, words] of [["gh: Not Found (HTTP 404)", 404, /还没有这份日志/], ["gh: Bad credentials (HTTP 401)", 409, /重新登录/], ["error connecting", 409, /过一会儿再试/]] as const) {
    writeFileSync(at("gh/fails"), said); const answer = await log(job(11)); assert.deepEqual([answer.status, words.test(answer.body.message)], [status, true], JSON.stringify(answer.body));
  }
  rmSync(at("gh/fails")); writeFileSync(at("gh/logs.json"), "2026-01-01T00:00:00.0Z 减号错了\n2026-01-01T00:00:01.0Z ##[error]Process completed with exit code 1.\n收尾\n");
  assert.deepEqual((await log(job(11))).body, { lines: ["减号错了", "error: Process completed with exit code 1."], cut: false });
  assert.deepEqual([await tasks(), await heard(one.sessionId)], [before, said]);
});

test("somebody is: it becomes a Task, and once the checks passed twice the tester's own Session is given it", async () => {
  const seats = await team(), before = await tasks();
  const [green, red] = [await opened(12, "SUCCESS"), await opened(13, "FAILURE")];
  const failed = await until("the failed one is registered", () => work(red.id), value => value?.step === "checks_failed");
  assert.equal(failed!.why, "没过的：unit。");
  await until("its Session was told of the check", () => heard(red.sessionId), value => value.some(words => /检查没过.*unit/.test(words)));
  const registered = await until("the other is registered", () => work(green.id), value => !!value?.taskId);
  assert.equal(registered!.step, "checks_running");
  assert.deepEqual(registered!.size, { files: 1, added: 7, removed: 2 });
  const [task] = await rows("SELECT state FROM task WHERE project_id=$1 AND task_id=$2", [projectId, registered!.taskId]);
  assert.equal(task!.state, "in_progress");
  // The one from before is looked at as soon as the service is up, when the tester's Session is not there yet to be given anything: registered a minute later.
  for (let tries = 0; await tasks() < before + 3 && tries < 90; tries++) await wait(1000);
  assert.equal(await tasks(), before + 3, `one for each of the three pull requests that are open\n${serviceLog().slice(-1500)}`);
  let now = registered;
  for (let tries = 0; now?.step !== "trying" && tries < 100; tries++) { await wait(1000); now = await work(green.id); }
  assert.equal(now?.step, "trying", `${JSON.stringify(now)}\n${serviceLog().slice(-1500)}`);
  const given = await until("the tester's Session is given it", () => heard(seats.tester), value => value.some(words => words.includes(registered!.taskId!)));
  assert.equal(given.filter(words => words.includes(registered!.taskId!)).length, 1);
  assert.equal((await heard(green.sessionId)).some(words => /检查没过/.test(words)), false);
  assert.equal((await as(tokens.other)(`/own-sessions/${green.id}`)).status, 404, "it is still nobody else's");
});
