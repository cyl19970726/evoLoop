// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The owner opens a new Session of their own that goes on from another one: the whole service, with real git and a stand-in engine. What git carries and what it does
// not is own-session-carried.test.ts. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { at, crash, mine, ok, over, restart, rows, tell, theirs, until, working } from "./own-session-harness.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=试验", "-c", "user.email=test@example.test", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
const POINTS = "接着「旧的那个」做。先看明白，说一下你打算怎么接着做，我说了再动手。", BUSY = "OWN_SESSION_CONTINUED_BUSY";
const asking = (continues: string, more = {}) => ({ operationId: randomUUID(), id: randomUUID(), messageId: randomUUID(), text: POINTS, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol", continues, ...more });
const place = async (id: string) => (await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]))[0]!.cwd;
const read = (cwd: string, name: string) => readFileSync(join(cwd, name), "utf8"), refs = () => git(at("app"), "for-each-ref", "--format=%(refname)", "refs/evoloop/carried");
const look = (cwd: string) => [git(cwd, "status", "--porcelain", "-uall"), git(cwd, "rev-parse", "HEAD"), git(cwd, "symbolic-ref", "HEAD"), git(cwd, "ls-files", "--stage")];
let id: string, sessionId: string, cwd: string, before: string[];

test("while a Turn runs there it is refused under a name of its own, and nothing is left of it", async () => {
  ({ id, sessionId } = await working()); cwd = await place(id); const request = asking(id), { status, body } = await mine("/own-sessions", request);
  assert.deepEqual([status, body.code, body.message], [409, BUSY, "它正跑着一轮。等它这一轮完，或者先停下。"]);
  assert.equal((await mine(`/own-sessions/${request.id}`)).status, 404); assert.equal(refs(), ""); tell("完"); await over(id);
});

test("what that one has now is here, committed or not as it was there; that one goes on as it is", async () => {
  writeFileSync(join(cwd, "done.js"), "1\n"); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "done there");
  writeFileSync(join(cwd, "src/money.js"), "half done\n"); writeFileSync(join(cwd, "新的.txt"), "new\n"); before = look(cwd);
  // Under the name that one has now, whatever is said first here.
  const { version } = await ok(`/own-sessions/${id}`); await ok(`/own-sessions/${id}/rename`, { operationId: randomUUID(), expectedVersion: version, title: "旧的那个" });
  const request = asking(id), first = await ok("/own-sessions", request); assert.deepEqual([first.mode, first.firstMessage?.text ?? POINTS, first.title], ["branch_new", POINTS, "旧的那个"]);
  const view = await over(request.id), here = await place(request.id);
  assert.notEqual(here, cwd); assert.match(git(here, "symbolic-ref", "--short", "HEAD"), /^own\//); assert.equal(git(here, "rev-parse", "HEAD"), before[1]);
  assert.deepEqual([read(here, "done.js"), read(here, "src/money.js"), read(here, "新的.txt")], ["1\n", "half done\n", "new\n"]);
  assert.deepEqual(git(here, "-c", "core.quotepath=false", "status", "--porcelain", "-uall").split("\n").sort(), [" M src/money.js", "?? 新的.txt"]);
  assert.equal(view.problem, null); assert.deepEqual(look(cwd), before); assert.equal(refs(), "", "what was kept for it is gone");
  const ending = await ok(`/own-sessions/${request.id}/ending`); assert.equal(ending.unpushed, 1, "the commit made there is on no remote either"); assert.ok(ending.changes);
  // The branch that one is on goes on by itself.
  writeFileSync(join(here, "src/money.js"), "here\n"); assert.equal(read(cwd, "src/money.js"), "half done\n");
});

test("pressed twice there is one; asked for with something else under the same number it is refused", async () => {
  const request = asking(id), [one, two] = await Promise.all([mine("/own-sessions", request), mine("/own-sessions", request)]);
  assert.deepEqual([one.status, two.status, one.body.id, two.body.id], [200, 200, request.id, request.id]); await over(request.id);
  assert.equal((await rows("SELECT 1 FROM agent_seat_message WHERE message_id=$1", [request.messageId])).length, 1);
  assert.equal((await mine("/own-sessions", { ...request, text: "别的" })).body.code, "OPERATION_REUSED");
  // Its branch is named after it, so that is what is found first on the same day.
  assert.match((await mine("/own-sessions", { ...asking(id), id: request.id })).body.code, /^(BRANCH_TAKEN|ALREADY_EXISTS)$/); assert.equal(refs(), "");
});

test("killed right after it was asked for: the uncommitted work is there once the service is back, also when that one went on meanwhile", async () => {
  const request = asking(id); await ok("/own-sessions", request); await crash(() => { assert.equal(refs(), `refs/evoloop/carried/${request.id}`, "it was not made yet"); writeFileSync(join(cwd, "src/money.js"), "later there\n"); });
  await over(request.id); const here = await place(request.id); assert.equal(read(here, "src/money.js"), "half done\n"); assert.ok(existsSync(join(here, "新的.txt"))); assert.equal(refs(), "");
  writeFileSync(join(cwd, "src/money.js"), "half done\n");
});

test("what cannot come along is said, and stays said", async () => {
  git(cwd, "init", "-q", "里面的"); writeFileSync(join(cwd, "里面的/f"), "1"); const request = asking(id); await ok("/own-sessions", request);
  assert.match((await over(request.id)).problem, /^没带过来：里面的。/); await restart(); assert.match((await ok(`/own-sessions/${request.id}`)).problem, /^没带过来/);
});

test("refused: somebody else's, one that is not there, a talk or a look, and one that was ended with its directory", async () => {
  assert.equal((await theirs("/own-sessions", asking(id))).status, 403); assert.deepEqual(await mine("/own-sessions", asking(randomUUID())).then(({ status, body }) => [status, body.code]), [404, "NOT_FOUND"]);
  await rows("UPDATE own_session SET owner_actor_id='另一个人' WHERE own_session_id=$1", [id]); const theirOwn = await mine("/own-sessions", asking(id)); await rows("UPDATE own_session SET owner_actor_id='项目所有者' WHERE own_session_id=$1", [id]); assert.equal(theirOwn.body.code, "NOT_FOUND");
  assert.equal((await mine("/own-sessions", asking(id, { mode: "look" }))).body.code, "INVALID_REQUEST");
  const talk = randomUUID(); await ok("/own-sessions", { operationId: randomUUID(), id: talk, messageId: randomUUID(), text: "聊聊", mode: "talk", model: "gpt-6-sol" }); await over(talk);
  assert.deepEqual(await mine("/own-sessions", asking(talk)).then(({ status, body }) => [status, body.code, body.message]), [409, "INVALID_STATE", "要接着的那个会话不在这个仓库里。"]);
  const { tree } = await ok(`/own-sessions/${id}/ending`), { version } = await ok(`/own-sessions/${id}`); assert.equal((await mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: version, how: "discard", expectedTree: tree })).status, 200);
  await until("it has ended", () => ok(`/own-sessions/${id}`), value => value.state === "ended"); assert.match((await mine("/own-sessions", asking(id))).body.message, /结束了，没有目录可以接着做/); assert.equal(refs(), "");
  assert.equal((await rows("SELECT 1 FROM own_session WHERE session_id=$1", [sessionId])).length, 1);
});
