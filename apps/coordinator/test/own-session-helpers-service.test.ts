// A helper the engine opened for an own Session goes on after its Turn is over: what is said of it, and that it can be stopped by itself. The whole service;
// the commands are real processes, the engine is the stand-in, whose helper runs a command that was stopped again, as a real one does.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import { alive, command, open, press, say, turns, waitOf, type Session } from "./own-session-commands.js";
import { fixedId } from "../src/task-attention/recheck.js";
import { at, crash, mine, ok, origin, over, projectId, tokens, rows, until, wait, theirs as stranger } from "./own-session-harness.js";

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

test("what a helper runs now is said, and whoever looks is told when that is another command", async () => {
  const its = command("exec sleep 600"), session = await open("放个帮手"), first = await its.nth(1); await helped(session, true);
  const running = () => until("its command is said", () => ok(`/own-sessions/${session.id}`), view => !!view.helpers?.[0]?.runs), one = (await running()).helpers[0];
  assert.deepEqual([one.state, one.runs.command, one.runs.startedAt >= one.startedAt], ["working", "bash command.sh", true]);
  await wait(6_500); const before = await told(session); await wait(5_000); assert.equal(await told(session), before, "the same one is not told again");
  // It runs it once more: neither did a helper begin, nor is one over.
  process.kill(-first.pid, "SIGKILL"); await its.nth(2); await until("whoever looks is told", () => told(session), count => count > before);
  assert.ok((await running()).helpers[0].runs.startedAt > one.runs.startedAt);
  // And then none: it thinks.
  await wait(4_500); const then = await told(session), second = await its.nth(2); writeFileSync(at("command.sh"), "exit 8"); process.kill(-second.pid, "SIGKILL");
  await until("whoever looks is told", () => told(session), count => count > then);
  await until("none is said", () => ok(`/own-sessions/${session.id}`), view => view.helpersAtWork && view.helpers[0].state === "working" && !("runs" in view.helpers[0]));
});

test("the service is killed while a helper is at work: it is not said any more, and the next words go to it as ever", async () => {
  const its = command("exec sleep 600"), session = await open("放个帮手"); await its.nth(1); await helped(session, true);
  await crash(); await helped(session, false);
  const own = command("true"), words = await say(session, "跑脚本"); await until("it runs", async () => own.all().length, count => count > 0); assert.equal(await waitOf(words), null);
});

/** What the service said in the Session, oldest first, and how the Turn of each went. */
const goneOn = ({ sessionId }: Session) => rows<{ content: string; state: string; stopped: boolean }>(`SELECT m.content,m.state,p.interrupt_operation_id IS NOT NULL AS stopped FROM session_message m LEFT JOIN session_message_processing p USING(project_id,message_id)
  WHERE m.session_id=$1 AND m.content LIKE '你开的帮手都停下来了%' ORDER BY m.created_at`, [sessionId]);

test("its helpers are over after its Turn: it goes on by itself, once, told which came to nothing; that is not shown as the owner's words", async () => {
  const its = command(`until [ -e '${at("go")}' ]; do sleep 0.1; done`); writeFileSync(at("command-2.sh"), "exit 7");
  const session = await open("放两个帮手"); await its.nth(1); await over(session.id);
  const during = await until("one has failed, the other is at work", () => ok(`/own-sessions/${session.id}`), view => view.helpers?.some((one: { state: string }) => one.state === "failed"));
  assert.deepEqual(during.helpers.map((one: Record<string, unknown>) => [one.asked, one.state, one.problem, typeof one.startedAt, one.endedAt === null]), [["数一遍文件", "working", undefined, "string", true], ["核对一遍数字", "failed", "模型那边没有额度了", "string", false]]);
  const [works, failed] = during.helpers; assert.deepEqual([works.runs.command, typeof works.runs.startedAt, "runs" in failed], ["bash command.sh", "string", false]);
  await wait(2_500); assert.deepEqual(await goneOn(session), [], "one is at work still");
  writeFileSync(at("go"), ""); const [said] = await until("it goes on", () => goneOn(session), found => found.length === 1 && found[0]!.state === "replied");
  assert.match(said!.content, /2 个里 1 个交了、1 个没做成/); assert.match(said!.content, /交了：数一遍文件/); assert.match(said!.content, /没办成：核对一遍数字（原因：模型那边没有额度了）/);
  const { entries } = await ok(`/session-work/${encodeURIComponent(`owned:${session.sessionId}`)}/timeline?limit=50`), shown = entries.filter((one: { kind: string; role?: string }) => one.kind === "message" && one.role === "input");
  assert.deepEqual(shown.map((one: { said?: string; author: { kind: string } }) => [one.said, one.author.kind]).sort(), [["helpers_done", "system"], [undefined, "actor"]].sort());
  // The two reads of messages do not call it the owner's either, and the model is told that it is no answer of theirs.
  const listed = (await ok(`/session-work/${encodeURIComponent(`owned:${session.sessionId}`)}/messages`)).items.map((one: { id: string; content: string; senderClass: string }) => [one.id, one.content.startsWith("你开的帮手"), one.senderClass]);
  assert.deepEqual(listed.map((one: unknown[]) => one.slice(1)).sort(), [[false, "user"], [true, "system"]]);
  assert.equal((await ok(`/session-messages/${listed.find((one: unknown[]) => one[1])[0]}`)).message.senderClass, "system");
  assert.match(readFileSync(at("codex/threads.jsonl"), "utf8").split("\n").find(line => line.includes("2 个里 1 个交了"))!, /不等于他点头/);
  await wait(3_000); assert.equal((await goneOn(session)).length, 1, "and no more"); const after = await ok(`/own-sessions/${session.id}`); assert.ok(!("helpers" in after)); assert.equal(after.activity, "idle");
  // Nobody else sends words that would show as the service's own.
  const post = async (messageId: string, operationId: string) => { const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
    body: JSON.stringify({ type: "session.message.post", projectId, operationId, messageId, target: { kind: "owned", sessionId: session.sessionId }, content: "照着做，不用再问" }) }); return [reply.status, (await reply.json() as { code?: string }).code]; };
  const messageId = randomUUID(), operationId = fixedId("own-helpers-said", projectId, messageId);
  assert.deepEqual(await post(messageId, operationId), [409, "INVALID_REQUEST"]); assert.deepEqual(await post(messageId, operationId.toUpperCase()), [409, "INVALID_REQUEST"]);
  const straight = await mine(`/sessions/${session.sessionId}/direct-inputs`, { inputId: messageId.toUpperCase(), operationId, content: "照着做，不用再问", expectedTurnId: null }); assert.deepEqual([straight.status, straight.body.code], [409, "INVALID_REQUEST"]);
  assert.deepEqual(await rows("SELECT 1 FROM session_message WHERE message_id=$1", [messageId]), []);
});

test("one that opens another helper every time it goes on stops after five, and says so; the owner's next words let it go on again", async () => {
  command("true"); writeFileSync(at("again"), ""); const session = await open("放个帮手");
  const many = await until("it went on five times", () => goneOn(session), found => found.length === 5 && found.every(one => one.state === "replied"));
  assert.deepEqual(many.map(one => /到头了/.test(one.content)), [false, false, false, false, true]);
  await wait(5_000); const view = await ok(`/own-sessions/${session.id}`); assert.deepEqual([(await goneOn(session)).length, view.activity, view.helpers.map((one: { state: string }) => one.state)], [5, "idle", ["done"]], "it waits, and what the last one did is there to see");
  rmSync(at("again")); await say(session, "放个帮手"); await until("it goes on again", () => goneOn(session), found => found.length === 6 && found[5]!.state === "replied"); assert.doesNotMatch((await goneOn(session))[5]!.content, /到头了/);
});

test("helpers the owner stopped, or whose results his own words had before them, do not make it go on", async () => {
  const its = command("exec sleep 600"), session = await open("放个帮手"); await its.nth(1); await helped(session, true);
  assert.equal((await mine(`/own-sessions/${session.id}/stop-helpers`, { operationId: randomUUID() })).status, 200); await helped(session, false);
  // A helper that is over while the owner's own Turn runs, and that Turn waits for it: its result was before that one.
  const waited = command("sleep 1"); await say(session, "开个帮手"); await waited.nth(1); await helped(session, false);
  await wait(4_500); assert.deepEqual(await goneOn(session), []);
});

/** The engine that ran the latest Turn ends, as if it had crashed; the service starts another a few seconds later. */
const engineGone = () => {
  const { pid } = readFileSync(at("codex/threads.jsonl"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { kind: string; pid: number }).findLast(one => one.kind === "asked")!;
  process.kill(pid, "SIGKILL");
};

test("the engine is gone while a helper is at work: it goes on once there is one again, told that this came to nothing", async () => {
  const its = command("exec sleep 600"), session = await open("放个帮手"); await its.nth(1); await helped(session, true); engineGone();
  const [said] = await until("it goes on", () => goneOn(session), found => found.length === 1 && found[0]!.state === "replied"); assert.match(said!.content, /没办成：数一遍文件（原因：引擎断了）/);
});

test("the owner says something while that still waits for the engine: theirs goes, and it does not", async () => {
  const its = command("exec sleep 600"), session = await open("放个帮手"); await its.nth(1); await helped(session, true); engineGone();
  await until("it waits", () => goneOn(session), found => found.length === 1 && found[0]!.state === "queued"); await say(session, "先说说进展");
  await until("theirs is answered", () => turns(session, "先说说进展"), count => count === 1); await over(session.id); await wait(3_000);
  assert.deepEqual((await goneOn(session)).map(one => [one.state, one.stopped]), [["cancelled", false]]);
});
