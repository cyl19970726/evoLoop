// Ending an own Session while its agent is at work: it is stopped first, its Turn and the commands it left, and only then is
// anything kept or thrown away.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ownSessionPullRequestText } from "@evoloop/contracts/own-sessions";
import { mine, ok, rows, until, wait } from "./own-session-harness.js";

const count = (path: string) => existsSync(path) ? readdirSync(path).length : 0;
const size = (path: string) => existsSync(path) ? statSync(path).size : 0;

async function started(text: string) {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const view = await until("at work", () => ok(`/own-sessions/${id}`), value => value.state === "open" && value.activity === "working");
  const [record] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]);
  return { id, cwd: record!.cwd, sessionId: view.sessionId as string };
}
/** Whether an engine Turn was ever started for these words, and the gate of the Session. */
const turns = async (sessionId: string, content: string) => (await rows(`SELECT p.state FROM session_message m JOIN session_message_processing p
  ON p.project_id=m.project_id AND p.message_id=m.message_id WHERE m.session_id=$1 AND m.content=$2`, [sessionId, content])).length;
const gate = async (sessionId: string) => (await ok(`/runtime/sessions/${sessionId}/recovery`)).gate?.phase ?? null;
const end = async (id: string, how: "keep" | "discard" | "pull_request", expectedTree: string | null) => {
  const view = await ok(`/own-sessions/${id}`);
  return mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree, how });
};
/** Nothing writes and no Turn runs: what is there now is there two writes later. */
const atRest = async (id: string, read: () => number) => {
  await until("stopped", () => ok(`/own-sessions/${id}`), value => value.activity !== "working");
  const before = read();
  await wait(4_500);
  assert.equal(read(), before, "it was still being written");
};

test("put aside while the agent writes: it is stopped before the Session counts as kept", async () => {
  const session = await started("慢慢改"), files = join(session.cwd, "慢");
  await until("writing", async () => count(files), value => value >= 2);
  const reply = await end(session.id, "keep", null);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(reply.body.state, "kept");
  assert.notEqual(reply.body.activity, "working");
  await atRest(session.id, () => count(files));
  assert.ok(count(files) < 20, "it ran to its own end instead of being stopped");
});

test("thrown away while the agent writes: stopped, refused once with what it still changed, then done", async () => {
  const session = await started("慢慢改"), files = join(session.cwd, "慢");
  await until("writing", async () => count(files), value => value >= 2);
  const seen = await ok(`/own-sessions/${session.id}/ending`), then = count(files);
  await until("writing on", async () => count(files), value => value > then);
  const refused = await end(session.id, "discard", seen.tree);
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.code, "CHANGES_MOVED");
  assert.match(refused.body.message, /停下前它又改了 \d+ 个文件：.*慢\/.*它现在停了/);
  await atRest(session.id, () => count(files));
  const again = await ok(`/own-sessions/${session.id}/ending`);
  const done = await end(session.id, "discard", again.tree);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  await until("ended", () => ok(`/own-sessions/${session.id}`), value => value.state === "ended");
  assert.equal(existsSync(session.cwd), false);
});

test("a command the agent left running is ended before the Session is kept, and before its worktree goes", async () => {
  const kept = await started("跑长命令"), log = join(kept.cwd, "后台命令.log");
  await until("the command writes", async () => size(log), value => value > 0);
  const reply = await end(kept.id, "keep", null);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  await atRest(kept.id, () => size(log));

  const gone = await started("跑长命令"), second = join(gone.cwd, "后台命令.log");
  await until("the command writes", async () => size(second), value => value > 0);
  const seen = await ok(`/own-sessions/${gone.id}/ending`), then = size(second);
  await until("writing on", async () => size(second), value => value > then);
  const refused = await end(gone.id, "discard", seen.tree);
  assert.equal(refused.body.code, "CHANGES_MOVED", JSON.stringify(refused.body));
  await atRest(gone.id, () => size(second));
  const again = await ok(`/own-sessions/${gone.id}/ending`);
  const done = await end(gone.id, "discard", again.tree);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  await until("ended", () => ok(`/own-sessions/${gone.id}`), value => value.state === "ended");
  assert.equal(existsSync(gone.cwd), false);
});

test("kept with words waiting: nothing goes on by itself, and pressing to go on releases the stop once", async () => {
  const session = await started("慢慢改"), files = join(session.cwd, "慢");
  const view = await ok(`/own-sessions/${session.id}`);
  await ok(`/seats/${view.seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "读几个文件", whenBusy: "queue" });
  await until("writing", async () => count(files), value => value >= 1);
  const reply = await end(session.id, "keep", null);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  await atRest(session.id, () => count(files));
  assert.equal(await gate(session.sessionId), "blocked");
  assert.equal(await turns(session.sessionId, "读几个文件"), 0, "words that only wait must not release the stop");

  await ok(`/own-sessions/${session.id}/resume`, { operationId: randomUUID() });
  await until("the waiting words go", () => turns(session.sessionId, "读几个文件"), value => value === 1);
  assert.notEqual(await gate(session.sessionId), "blocked");
});

test("committing and opening a pull request while the agent writes: stopped, then the words are taken up", async () => {
  const session = await started("慢慢改"), files = join(session.cwd, "慢");
  await until("writing", async () => count(files), value => value >= 2);
  const seen = await ok(`/own-sessions/${session.id}/ending`), then = count(files);
  await until("writing on", async () => count(files), value => value > then);
  const refused = await end(session.id, "pull_request", seen.tree);
  assert.equal(refused.body.code, "CHANGES_MOVED", JSON.stringify(refused.body));
  await atRest(session.id, () => count(files));
  const again = await ok(`/own-sessions/${session.id}/ending`);
  const done = await end(session.id, "pull_request", again.tree);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  // Pressing it is what releases their own stop: the words for the pull request get a Turn without anything else pressed.
  await until("asked", () => turns(session.sessionId, ownSessionPullRequestText), value => value === 1);
});
