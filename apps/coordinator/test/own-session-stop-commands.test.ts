// "停下" in an own Session: the engine ends the Turn and leaves its commands running, so the service stops them, and no next Turn
// begins while one of them still runs. The commands here are real processes; the engine is the stand-in, which leaves them as the real one does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import test, { afterEach } from "node:test";
import { at, crash, mine, ok, origin, over, projectId, rows, theirs as stranger, tokens, until, wait } from "./own-session-harness.js";

/** With when it started: an id is given to somebody else once its process is gone. */
const startOf = (pid: number) => { try { const [stat, ...start] = execFileSync("/bin/ps", ["-o", "stat=,lstart=", "-p", String(pid)]).toString().trim().split(/\s+/); return stat!.startsWith("Z") ? "" : start.join(" "); } catch { return ""; } };
const begun: Array<{ pid: number; start: string }> = [];
const alive = ({ pid, start }: { pid: number; start: string }) => startOf(pid) === start;
const outOfReach = (pid: number | null) => pid === null ? rmSync(at("out-of-reach"), { force: true }) : writeFileSync(at("out-of-reach"), String(pid));
afterEach(() => { outOfReach(null); for (const one of begun.splice(0)) if (alive(one)) try { process.kill(-one.pid, "SIGKILL"); } catch { /* it ended meanwhile */ } });

let number = 0;
/** What the agent's next command does; each start of it writes down its process. */
const command = (does: string) => {
  const file = at(`stop-${number += 1}.pids`);
  writeFileSync(at("command.sh"), `echo $$ >> '${file}'; ${does}`);
  // Only what is written to its end: the file is there, and empty, before its first line is.
  const all = () => existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1).map(Number) : [];
  return { all, nth: async (n: number) => {
    const pid = (await until("the command runs", async () => all(), value => value.length >= n))[n - 1]!, one = { pid, start: startOf(pid) };
    assert.notEqual(one.start, "", "the command is there"); begun.push(one); return one;
  } };
};
const server = `exec '${process.execPath}' -e "require('net').createServer().listen(0, '127.0.0.1'); setInterval(() => {}, 1000)"`;

async function open(text: string, mode: "branch_new" | "talk" = "branch_new") {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text, mode, ...(mode === "talk" ? {} : { repositoryId: "app" }), model: "gpt-6-sol" });
  const view = await until("open", () => ok(`/own-sessions/${id}`), value => value.state === "open");
  return { id, seatId: view.seatId as string, sessionId: view.sessionId as string };
}
type Session = Awaited<ReturnType<typeof open>>;
const say = async ({ seatId }: Session, content: string) => { const messageId = randomUUID();
  await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId, content, whenBusy: "queue" }); return messageId; };
const turns = async ({ sessionId }: Session, content: string) => (await rows(`SELECT 1 FROM session_message m JOIN session_message_processing p
  ON p.project_id=m.project_id AND p.message_id=m.message_id WHERE m.session_id=$1 AND m.content=$2`, [sessionId, content])).length;
/** What the button does: the running Turn is asked to stop, and it does. */
async function press({ sessionId }: Session) {
  const running = () => rows<{ message_id: string; processing_id: string; native_turn_id: string; mv: number; pv: number }>(`SELECT p.message_id,p.processing_id,p.native_turn_id,m.version AS mv,p.version AS pv
    FROM session_message_processing p JOIN session_message m USING(project_id,message_id) WHERE p.session_id=$1 AND p.state='running' AND p.native_turn_id IS NOT NULL`, [sessionId]);
  await until("a Turn runs", running, found => found.length === 1);
  await until("the stop is taken", async () => {
    const [turn] = await running();
    const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
      body: JSON.stringify({ type: "session.message.interrupt", operationId: randomUUID(), projectId, messageId: turn!.message_id, sessionId, processingId: turn!.processing_id,
        nativeTurnId: turn!.native_turn_id, expectedMessageVersion: turn!.mv, expectedProcessingVersion: turn!.pv, reason: "使用者按了停下" }) });
    return await reply.json() as { status: string };
  }, value => value.status === "applied");
  await until("the Turn is over", running, found => found.length === 0);
}
const waitOf = async (messageId: string) => (await rows<{ reason: string | null }>("SELECT blocked_reason AS reason FROM session_message WHERE message_id=$1 OR message_id=(SELECT session_message_id FROM agent_seat_message WHERE message_id=$1)", [messageId]))[0]?.reason ?? null;

test("stopped: its own command is gone, a service on a port and another Session's command go on; the next words run it once", async () => {
  const other = command("exec sleep 600"), beside = await open("跑脚本"), theirs = await other.nth(1);
  const service = command(server), session = await open("留个命令"), served = await service.nth(1);
  await over(session.id);
  const own = command("sleep 600; echo later >> later.txt");
  await say(session, "跑脚本");
  const first = await own.nth(1);
  await press(session);
  await until("its command is gone", async () => alive(first), there => !there);
  assert.ok(alive(served), "the service on a port goes on");
  assert.ok(alive(theirs), "the other Session's command goes on");
  await say(session, "跑脚本");
  const second = await own.nth(2);
  assert.deepEqual([alive(first), alive(second)], [false, true], "one of them runs, not two");
  // The model still sees it as running: it is told once, ahead of that Turn, and only the Session it was stopped in.
  const [{ thread }] = await rows<{ thread: string }>("SELECT native_thread_id AS thread FROM runtime_session WHERE session_id=$1", [session.sessionId]) as [{ thread: string }];
  const told = readFileSync(at("codex/threads.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { kind: string; threadId: string; text: string }).filter(line => line.kind === "ahead");
  assert.deepEqual(told.map(line => line.threadId), [thread]); assert.match(told[0]!.text, /^服务已经把你之前在这个工作目录里开的命令停掉了，它们不在跑了。/);
  assert.equal(await turns(beside, "跑脚本"), 1);
  await press(session); await press(beside);
  await until("both are gone", async () => alive(second) || alive(theirs), there => !there);
  assert.ok(alive(served));
});

test("a Session without a repository: its command is stopped as well, and its service on a port goes on", async () => {
  const session = await open("你好", "talk"); await over(session.id);
  // The stand-in runs commands only where git answers; the Session has no repository all the same.
  const [{ cwd }] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [session.id]) as [{ cwd: string }];
  execFileSync("git", ["init", "-q", cwd]);
  const service = command(server); await say(session, "留个命令"); const served = await service.nth(1);
  await over(session.id);
  const own = command("exec sleep 600"); await say(session, "跑脚本");
  const first = await own.nth(1);
  await press(session);
  await until("its command is gone", async () => alive(first), there => !there);
  assert.ok(alive(served));
  // Ended, its directory stays: what still runs there is stopped, and the service goes on.
  const last = command("exec sleep 600"); await say(session, "留个命令"); const left = await last.nth(1);
  await over(session.id);
  await until("ended", async () => { const view = await ok(`/own-sessions/${session.id}`);
    if (view.state === "open") await mine(`/own-sessions/${session.id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree: null, how: "plain" }); return view; }, view => view.state === "ended");
  assert.deepEqual([alive(left), alive(served)], [false, true]); assert.ok(existsSync(cwd));
});

test("a service of an earlier Turn that is just starting itself again is not taken for a command; a command of an earlier Turn goes as well", async () => {
  // Gives its port back when it is told to, and has one again three seconds later, as one that watches its files does.
  const again = at("again"), service = command(`exec '${process.execPath}' -e "const { existsSync, rmSync } = require('fs'); let server; const up = () => { server = require('net').createServer().listen(0, '127.0.0.1'); }; up();
setInterval(() => { if (server && existsSync('${again}')) { server.close(); server = null; rmSync('${again}'); setTimeout(up, 3000); } }, 50)"`);
  const session = await open("留个命令"), served = await service.nth(1);
  await over(session.id);
  const earlier = command("exec sleep 600"); await say(session, "留个命令"); const quiet = await earlier.nth(1);
  // When a process began is told in whole seconds: closer together the two Turns cannot be told apart by it.
  await over(session.id); await wait(1_500);
  const own = command("exec sleep 600"); await say(session, "跑脚本"); const first = await own.nth(1);
  writeFileSync(again, ""); await until("it lets go of its port", async () => existsSync(again), there => !there);
  await press(session); await say(session, "读几个文件");
  await until("the command of the Turn is gone", async () => alive(first), there => !there);
  assert.ok(alive(quiet), "one from before is watched for a while first"); assert.equal(await turns(session, "读几个文件"), 0, "and the words wait for it");
  await until("that one is gone as well", async () => alive(quiet), there => !there);
  await until("they go", () => turns(session, "读几个文件"), found => found === 1);
  assert.ok(alive(served), "the service goes on");
});

test("one that cannot be stopped: the next words are not sent and say which program; once it is gone they go by themselves, once", async () => {
  const own = command("exec sleep 600"), session = await open("跑脚本"), first = await own.nth(1);
  outOfReach(first.pid);
  await press(session);
  const words = await say(session, "读几个文件");
  assert.equal(await until("the reason is told", () => waitOf(words), reason => !!reason && reason.includes("sleep")), "COMMANDS_STILL_RUNNING: 上一条命令还没停下来：sleep");
  // Longer than it is tried for at once, and than it takes until it is tried again.
  await wait(9_000);
  assert.ok(alive(first)); assert.equal(await turns(session, "读几个文件"), 0, "nothing begins beside it");
  const shown = await ok(`/seats/${session.seatId}/messages/${words}`);
  assert.deepEqual(shown.waiting, { code: "COMMANDS_STILL_RUNNING", reason: "上一条命令还没停下来：sleep", canRelease: false, recovers: true });
  // The other way a Turn begins: said straight to the engine.
  const straight = await mine(`/sessions/${session.sessionId}/direct-inputs`, { operationId: randomUUID(), inputId: randomUUID(), content: "直接说的", expectedTurnId: null });
  assert.notEqual(straight.status, 200); assert.match(straight.body.message, /上一条命令还没停下来：sleep/);
  assert.equal(await turns(session, "直接说的"), 0);
  outOfReach(null);
  await until("they go", () => turns(session, "读几个文件"), found => found > 0);
  assert.ok(!alive(first), "not before the command was gone");
  await over(session.id); await wait(3_000);
  assert.equal(await turns(session, "读几个文件"), 1);
  assert.equal(await waitOf(words), null);
});

test("the service is started again between the stop and the end of the command: it goes on stopping, and nothing begins before", async () => {
  const own = command("exec sleep 600"), session = await open("跑脚本"), first = await own.nth(1);
  outOfReach(first.pid);
  await press(session);
  const words = await say(session, "读几个文件");
  await until("it is held", () => waitOf(words), reason => !!reason?.startsWith("COMMANDS_STILL_RUNNING:"));
  await crash();
  assert.ok(alive(first), "the command goes on over the restart");
  await wait(5_000);
  assert.equal(await turns(session, "读几个文件"), 0, "nothing begins beside it after the restart either");
  outOfReach(null);
  await until("the command is gone", async () => alive(first), there => !there);
  await until("they go", () => turns(session, "读几个文件"), found => found === 1);
  await over(session.id); assert.equal(await turns(session, "读几个文件"), 1);
});

for (const mode of ["branch_new", "talk"] as const) test(`killed right after the stop, with nothing said: the command is stopped after the start (${mode})`, async () => {
  const session = await open("你好", mode); await over(session.id);
  if (mode === "talk") execFileSync("git", ["init", "-q", (await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [session.id]))[0]!.cwd]);
  const own = command("exec sleep 600"); await say(session, "跑脚本"); const first = await own.nth(1);
  outOfReach(first.pid);
  await press(session);
  await crash(); outOfReach(null);
  await until("the command is gone", async () => alive(first), there => !there);
});

test("stopped: the helper it opened stops too, and does not run its command again", async () => {
  const session = await open("先说一句"); await over(session.id);
  const own = command("exec sleep 600");
  await say(session, "开个帮手");
  const first = await own.nth(1);
  await press(session);
  await until("its command is gone", async () => alive(first), there => !there);
  const words = await say(session, "跑脚本"), next = await own.nth(2);
  await until("the next Turn has begun", () => turns(session, "跑脚本"), count => count === 1); assert.equal(await waitOf(words), null);
  // Were the helper at work it would have begun another by now.
  await wait(1_000); assert.equal(own.all().length, 2, "one of the helper, one of the next Turn"); assert.ok(alive(next));
});

/** How often whoever looks at the Session was told to read it again. */
const told = async ({ sessionId }: Session) => (await rows("SELECT 1 FROM project_event WHERE project_id=$1 AND kind='session.state' AND object_id=$2", [projectId, sessionId])).length;
const helped = async ({ id }: Session, there: boolean) => until(there ? "its helper is at work, and it is not" : "no helper is at work", () => ok(`/own-sessions/${id}`), view => view.activity === "idle" && view.helpersAtWork === (there || undefined));

test("a helper at work after the Turn is said, and there is no undo; stopped by itself it takes its command with it, and the Session's own Turn and commands go on", async () => {
  const background = command("exec sleep 600"), session = await open("留个命令"), left = await background.nth(1); await over(session.id);
  assert.ok(!("helpersAtWork" in await ok(`/own-sessions/${session.id}`)));
  // Told apart by when each began, to the second.
  await wait(2_100); const its = command("exec sleep 600"); await say(session, "放个帮手"); const first = await its.nth(1);
  await helped(session, true); const list = await ok("/own-sessions"); assert.equal((list.items ?? list).find((one: { id: string }) => one.id === session.id).helpersAtWork, true);
  assert.equal((await ok(`/sessions/${session.sessionId}/scene/changes`)).undo.reason, "它开的帮手还在干");
  // What is said now goes straight to it.
  await wait(1_100); const own = command("exec sleep 600"), words = await say(session, "跑脚本"), running = await own.nth(1);
  assert.equal(await waitOf(words), null); assert.equal((await ok(`/own-sessions/${session.id}`)).helpersAtWork, true);
  const before = await told(session), stop = (body: object = { operationId: randomUUID() }) => mine(`/own-sessions/${session.id}/stop-helpers`, body);
  assert.equal((await stop({ operationId: randomUUID(), everything: true })).status, 400); assert.equal((await stranger(`/own-sessions/${session.id}/stop-helpers`, { operationId: randomUUID() })).status, 404);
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

test("the service is killed while a helper is at work: it is not said any more, and whoever looks is told so", async () => {
  const its = command("exec sleep 600"), session = await open("放个帮手"); await its.nth(1); await helped(session, true);
  const before = await told(session); await crash();
  await helped(session, false); await until("told after the start", () => told(session), count => count > before);
  // And the next words go to it as ever.
  const own = command("true"), words = await say(session, "跑脚本"); await until("it runs", async () => own.all().length, count => count > 0); assert.equal(await waitOf(words), null);
});
