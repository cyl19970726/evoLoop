// What is said when the pull request was asked for and is not there: that none was made; where one is open, that it was not brought up to date;
// and once the push went through, that it is the pull request that was not found (own-sessions, checkPullRequest). What was written then is
// said of the working directory as it is when it is read (pull-request-words.ts); what is stored stays.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { at, ok, over, restart, rows, until } from "./own-session-harness.js";

test("no pull request yet, and one that is already open, are told apart", async () => {
  mkdirSync(at("bin"), { recursive: true });
  writeFileSync(at("bin/gh"), `#!/bin/sh
if [ "$2" = create ]; then touch '${at("bin/opened")}'; echo https://github.com/example/app/pull/7; exit; fi
if [ "$2" = view ]; then echo '{"state":"OPEN"}'; exit; fi
if [ -f '${at("bin/unread")}' ]; then exit 1; fi
if [ -f '${at("bin/closed")}' ]; then echo '[]'; exit; fi
if [ -f '${at("bin/opened")}' ]; then echo '[{"number":7,"url":"https://github.com/example/app/pull/7","state":"OPEN"}]'; else echo '[]'; fi
`, { mode: 0o755 });
  const hook = join(at("origin.git"), "hooks", "pre-receive");
  const refuse = () => writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "改三个文件", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const view = () => ok(`/own-sessions/${id}`);
  await over(id);
  const [{ cwd }] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]) as [{ cwd: string }];
  const press = async () => { await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() }); return until("answered", view, value => !!value.problem || !!value.pullRequest); };

  refuse();
  const none = await press();
  assert.equal(none.problem, "没建成 PR：推送没成功，GitHub 不收这次推送，仓库的规矩拦下了。");
  assert.deepEqual(none.pullRequestFailed, { what: "open", known: true, reason: "not_allowed", says: "GitHub 不收这次推送，仓库的规矩拦下了。" });
  assert.equal(none.pullRequest, null);

  rmSync(hook);
  await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() });
  await until("opened", view, value => value.pullRequest?.number === 7);
  await until("idle", view, value => value.activity === "idle");

  refuse();
  writeFileSync(join(cwd, "more.txt"), "又改了一处\n");
  await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() });
  const stale = await until("told", view, value => !!value.problem);
  assert.equal(stale.problem, "PR 没更新成：推送没成功，GitHub 不收这次推送，仓库的规矩拦下了。");
  assert.equal(stale.pullRequestFailed.what, "update");
  assert.equal(stale.pullRequest.number, 7);
  const said = async () => (await view()).problem, stored = async () => (await rows<{ problem: string }>("SELECT problem FROM own_session WHERE own_session_id=$1", [id]))[0]!.problem;
  // Changed again since: it says so. Then the agent, or its owner by hand, gets it there without being asked: nothing is out of date any more.
  writeFileSync(join(cwd, "more.txt"), "又又改了一处\n"); writeFileSync(join(cwd, "extra.txt"), "多一个\n");
  assert.equal(await said(), stale.problem, "why it did not get there is still so");
  assert.equal((await ok("/own-sessions")).find((item: { id: string }) => item.id === id).problem, await said(), "the list says the same");
  const git = (...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
  git("add", "-A"); git("commit", "-q", "-m", "手工提交");
  assert.equal(await said(), stale.problem, "committed and not pushed");
  rmSync(hook); git("push", "-q", "origin", "HEAD");
  assert.equal(await said(), null);
  assert.equal(await stored(), stale.problem);
  git("commit", "-q", "--allow-empty", "-m", "又提交一次，没推"); assert.equal(await said(), "PR 没更新成：GitHub 上还是旧的一版。", "that one was not refused"); git("reset", "-q", "--hard", "HEAD~1");
  writeFileSync(join(cwd, "more.txt"), "推成以后又改了\n"); assert.equal(await said(), "推上去了，但后来又改了 1 个文件，还没推。", "it is not the older version that is there");
  git("checkout", "--", "more.txt"); assert.equal(await said(), null);
  refuse();

  // Pushed this time: that the pull request is not found does not make it out of date.
  rmSync(hook);
  const again = async (text: string) => {
    await until("idle again", view, value => value.activity === "idle");
    writeFileSync(join(cwd, "more.txt"), text);
    await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() });
    return until("told again", view, value => !!value.problem);
  };
  writeFileSync(at("bin/unread"), "");
  assert.equal((await again("第三处\n")).problem, "推上去了，但查不到 PR，服务那台电脑没登录 GitHub，或者现在连不上。");
  rmSync(at("bin/unread")); writeFileSync(at("bin/closed"), "");
  const gone = await again("第四处\n");
  assert.equal(gone.problem, "推上去了，但 PR 可能已经关了或者合了。");
  assert.equal(gone.pullRequest.number, 7, "what became of it is looked up apart from this");

  writeFileSync(join(cwd, "more.txt"), "第五处\n");
  assert.equal(await said(), "推上去了，但后来又改了 1 个文件，还没推。");
  await restart();
  assert.equal(await said(), "推上去了，但后来又改了 1 个文件，还没推。");
  writeFileSync(join(cwd, "more.txt"), "第四处\n");
  assert.deepEqual([await said(), await stored()], [gone.problem, gone.problem], "taken back: nothing was changed since");
  writeFileSync(join(cwd, "more.txt"), "第六处\n"); git("commit", "-q", "-a", "-m", "又提交一次");
  assert.deepEqual([await said(), await stored()], ["推上去了，但后来又有新的提交，还没推。", gone.problem]);
});

test("why there is none is read from what the Turn ran, and said again after a Turn about something else, and after a restart", async () => {
  // The service's own `gh` answers that there is none; the Session's says that it is not logged in.
  const there = at("bin/there"), gh = `#!/bin/sh\nif [ -f '${there}' ]; then echo '[{"number":9,"url":"https://github.com/example/app/pull/9","state":"OPEN"}]'; else echo '[]'; fi\n`;
  writeFileSync(at("bin/gh"), gh, { mode: 0o755 }); writeFileSync(at("switch/login"), "off");
  const id = randomUUID(), view = () => ok(`/own-sessions/${id}`), wanted = { what: "open", known: true, reason: "not_logged_in", says: "会话里没登录 GitHub。" };
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "改三个文件", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  await over(id);
  const press = async () => { await until("idle", view, value => value.activity === "idle"); await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() });
    return until("answered", view, value => !!value.problem || !!value.pullRequest); };
  const told = await press();
  assert.deepEqual([told.problem, told.pullRequestFailed, told.pullRequest], ["没建成 PR：会话里没登录 GitHub。", wanted, null]);
  assert.deepEqual((await ok("/own-sessions")).find((item: { id: string }) => item.id === id).pullRequestFailed, wanted, "the list says the same");
  await restart(); assert.deepEqual((await view()).pullRequestFailed, wanted);
  // It says that it did it, and ran nothing: what is left to say is where its remote is.
  writeFileSync(at("switch/push"), "lie"); assert.equal((await press()).pullRequestFailed.reason, "wrong_repository");
  rmSync(at("switch/push")); rmSync(at("switch/login")); writeFileSync(there, "");
  const made = await press(); assert.deepEqual([made.pullRequest.number, made.problem, made.pullRequestFailed], [9, null, undefined]);
});
