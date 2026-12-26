// What is said when the pull request was asked for and is not there: that none was made; where one is open, that it was not brought up to date;
// and once the push went through, that it is the pull request that was not found (own-sessions, checkPullRequest).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { at, ok, rows, until } from "./own-session-harness.js";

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
  await until("open and idle", view, value => value.state === "open" && value.activity === "idle");
  const [{ cwd }] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]) as [{ cwd: string }];
  const press = async () => { await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() }); return until("answered", view, value => !!value.problem || !!value.pullRequest); };

  refuse();
  const none = await press();
  assert.equal(none.problem, "没建成 PR：推送没成功，GitHub 上还没有这条分支。");
  assert.equal(none.pullRequest, null);

  rmSync(hook);
  await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() });
  await until("opened", view, value => value.pullRequest?.number === 7);
  await until("idle", view, value => value.activity === "idle");

  refuse();
  writeFileSync(join(cwd, "more.txt"), "又改了一处\n");
  await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() });
  const stale = await until("told", view, value => !!value.problem);
  assert.equal(stale.problem, "PR 没更新成：推送没成功，GitHub 上还是旧的一版。");
  assert.equal(stale.pullRequest.number, 7);

  // Pushed this time: that the pull request is not found does not make it out of date.
  rmSync(hook);
  const again = async (text: string) => {
    await until("idle again", view, value => value.activity === "idle");
    writeFileSync(join(cwd, "more.txt"), text);
    await ok(`/own-sessions/${id}/pull-request`, { operationId: randomUUID() });
    return until("told again", view, value => !!value.problem);
  };
  writeFileSync(at("bin/unread"), "");
  assert.equal((await again("第三处\n")).problem, "推上去了，但查不到 PR（gh 没装、没登录或读不到）。");
  rmSync(at("bin/unread")); writeFileSync(at("bin/closed"), "");
  const gone = await again("第四处\n");
  assert.equal(gone.problem, "推上去了，但没找到开着的 PR，可能已经关了或者合了。");
  assert.equal(gone.pullRequest.number, 7, "what became of it is looked up apart from this");
});
