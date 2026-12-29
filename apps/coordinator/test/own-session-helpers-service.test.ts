// A helper the engine opened for an own Session goes on after its Turn is over: what is said of it, and that it can be stopped by itself. The whole service;
// the commands are real processes, the engine is the stand-in, whose helper runs a command that was stopped again, as a real one does.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { alive, command, open, press, say, waitOf, type Session } from "./own-session-commands.js";
import { at, crash, mine, ok, over, projectId, rows, until, wait, theirs as stranger } from "./own-session-harness.js";

/** How often whoever looks at the Session was told to read it again. */
const told = async ({ sessionId }: Session) => (await rows("SELECT 1 FROM project_event WHERE project_id=$1 AND kind='session.state' AND object_id=$2", [projectId, sessionId])).length;
const helped = async ({ id }: Session, there: boolean) => until(there ? "its helper is at work, and it is not" : "no helper is at work", () => ok(`/own-sessions/${id}`), view => view.activity === "idle" && view.helpersAtWork === (there || undefined));

test("a helper at work after the Turn is said, and there is no undo; stopped by itself it takes its command with it, and the Session's own Turn and commands go on", async () => {
  const background = command("exec sleep 600"), session = await open("留个命令"), left = await background.nth(1); await over(session.id);
  assert.ok(!("helpersAtWork" in await ok(`/own-sessions/${session.id}`)));
  await wait(2_100); const its = command("exec sleep 600"); await say(session, "放个帮手"); const first = await its.nth(1);
  await helped(session, true); const list = await ok("/own-sessions"); assert.equal((list.items ?? list).find((one: { id: string }) => one.id === session.id).helpersAtWork, true);
  assert.equal((await ok(`/sessions/${session.sessionId}/scene/changes`)).undo.reason, "它开的帮手还在干");
  // What is said now goes straight to it. Its command begins clear of the helper's: when is told to the second, and may be told a second late.
  await wait(2_100); const own = command("exec sleep 600"), words = await say(session, "跑脚本"), running = await own.nth(1);
  assert.equal(await waitOf(words), null); assert.equal((await ok(`/own-sessions/${session.id}`)).helpersAtWork, true);
  const before = await told(session), stop = (body: object = { operationId: randomUUID() }) => mine(`/own-sessions/${session.id}/stop-helpers`, body);
  const wrong = await stop({ operationId: randomUUID(), everything: true }); assert.deepEqual([wrong.status, wrong.body.code], [409, "INVALID_REQUEST"]); assert.equal((await stranger(`/own-sessions/${session.id}/stop-helpers`, { operationId: randomUUID() })).status, 404);
  const answer = await stop(); assert.equal(answer.status, 200);
  await until("its helper has stopped", () => ok(`/own-sessions/${session.id}`), view => !("helpersAtWork" in view));
  await until("the helper's command is gone", async () => alive(first), there => !there);
  await wait(1_000); assert.deepEqual([alive(left), alive(running), its.all().length], [true, true, 1], "its own go on, and the helper does not run its command again");
  assert.equal((await ok(`/own-sessions/${session.id}`)).activity, "working", "its Turn goes on");
  await until("whoever looks is told", () => told(session), count => count > before);
  // Asked for once more there is nothing to stop, and that is no fault.
  assert.equal((await stop()).status, 200); assert.ok(alive(running));
  await press(session); await until("its command is gone", async () => alive(running), there => !there);
});

test("the service is killed while a helper is at work: it is not said any more, and the next words go to it as ever", async () => {
  const its = command("exec sleep 600"), session = await open("放个帮手"); await its.nth(1); await helped(session, true);
  await crash(); await helped(session, false);
  const own = command("true"), words = await say(session, "跑脚本"); await until("it runs", async () => own.all().length, count => count > 0); assert.equal(await waitOf(words), null);
});
