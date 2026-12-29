// The service is started again while a Turn runs, killed or stopped as usual: the Turn has no end on record, and the command
// its agent was running is still found and stopped by a later press.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import { at, crash, mine, ok, origin, over, projectId, restart, rows, tokens, until } from "./own-session-harness.js";

const alive = (pid: number) => { try { return !execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)]).toString().trim().startsWith("Z"); } catch { return false; } };
/** An id is given to somebody else once its process is gone. With when it started, it is that very process or none. */
const startOf = (pid: number) => { try { return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)]).toString().trim(); } catch { return ""; } };

let number = 0;
for (const [restarted, again] of [["killed", crash], ["stopped as usual", restart]] as const)
  for (const how of ["keep", "discard"] as const) test(`${how}: a command of a Turn under way when the service was ${restarted} is stopped`, async t => {
    // Writes seldom: that it is at work does not show in the files for long stretches.
    const file = at(`running-${number += 1}.pid`), id = randomUUID();
    writeFileSync(at("command.sh"), `echo $$ > '${file}'; echo a > a.txt; for i in 1 2 3 4 5 6 7; do sleep 12; echo $i >> a.txt; done`);
    await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "跑脚本", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
    await until("at work", () => ok(`/own-sessions/${id}`), value => value.state === "open" && value.activity === "working");
    const [record] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]);
    const pid = Number(await until("the command runs", async () => existsSync(file) ? readFileSync(file, "utf8").trim() : "", value => !!value));
    const started = startOf(pid);
    // By now it should be gone.
    t.after(() => { if (started && startOf(pid) === started) try { process.kill(-pid, "SIGKILL"); } catch { /* it ended meanwhile */ } });
    await again();
    assert.ok(alive(pid), "the command goes on over the restart");
    await until(how, async () => {
      const view = await ok(`/own-sessions/${id}`);
      const expectedTree = how === "keep" ? null : (await ok(`/own-sessions/${id}/ending`)).tree;
      return (await mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree, how })).body;
    }, value => value.state === (how === "keep" ? "kept" : "ending") || value.state === "ended");
    assert.ok(!alive(pid), "the Session counts as put aside or ending while its command runs");
    if (how === "discard") {
      await until("ended", () => ok(`/own-sessions/${id}`), value => value.state === "ended");
      assert.equal(existsSync(record!.cwd), false);
    }
  });

for (const how of ["keep", "discard"] as const) test(`${how}: a service on a port, begun in a Turn whose record is gone since, ${how === "keep" ? "goes on" : "is stopped with its worktree"}`, async t => {
  const file = at(`old-${how}.pid`), id = randomUUID();
  writeFileSync(at("command.sh"), `nohup '${process.execPath}' -e "require('net').createServer().listen(0, '127.0.0.1')" > /dev/null 2>&1 & echo $! > '${file}'; echo a > a.txt; sleep 1`);
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "跑脚本", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const rests = async () => { const view = await ok(`/own-sessions/${id}`); return { ...view, rests: view.state === "open" && view.activity === "idle" }; };
  const pid = Number(await until("the service runs", async () => existsSync(file) ? readFileSync(file, "utf8").trim() : "", value => !!value)), started = startOf(pid);
  t.after(() => { if (started && startOf(pid) === started) try { process.kill(pid, "SIGKILL"); } catch { /* it ended meanwhile */ } });
  const { seatId } = await until("the Turn is over", rests, value => value.rests);
  for (const content of ["还在吗", "再说一句"]) {
    const messageId = randomUUID(); await ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId, content, whenBusy: "queue" });
    await until("answered", async () => (await rows<{ state: string }>("SELECT state FROM session_message_processing WHERE message_id=$1", [messageId]))[0]?.state, value => value === "completed"); await until("at rest", rests, value => value.rests);
  }
  // As twenty Turns later, or when the copies of the Session took too much room: only its latest Turn is on record.
  await restart(async () => {
    let dropped = 0;
    for (const name of readdirSync(at("scene"))) if (existsSync(at(`scene/${name}/worktree`))) {
      const git = (...args: string[]) => execFileSync("git", ["--git-dir", at(`scene/${name}/git`), ...args]).toString();
      for (const ref of git("for-each-ref", "--format=%(refname)", "refs/turns/").trim().split("\n").filter(Boolean).slice(0, -1)) { git("update-ref", "-d", ref); dropped += 1; }
    }
    assert.ok(dropped >= 2, "there were records to drop");
  });
  const view = await until("known again", rests, value => value.rests), expectedTree = how === "keep" ? null : (await ok(`/own-sessions/${id}/ending`)).tree;
  const reply = await mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree, how });
  assert.equal(reply.status, 200, JSON.stringify(reply.body)); assert.equal(alive(pid), how === "keep");
});

test("without a repository: a command of the Turn that a restart cut off is stopped at the ending, also one Turn later", async t => {
  const file = at("talk-cut.pid"), id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "你好", mode: "talk", model: "gpt-6-sol" });
  const { seatId } = await over(id), say = (content: string) => ok(`/seats/${seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content });
  // The stand-in runs commands only where git answers; the Session has no repository all the same.
  const [record] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]); execFileSync("git", ["init", "-q", record!.cwd]);
  writeFileSync(at("command.sh"), `echo $$ > '${file}'; exec sleep 600`); await say("跑脚本");
  const pid = Number(await until("the command runs", async () => existsSync(file) ? readFileSync(file, "utf8").trim() : "", value => !!value)), started = startOf(pid);
  t.after(() => { if (started && startOf(pid) === started) try { process.kill(pid, "SIGKILL"); } catch { /* it ended meanwhile */ } });
  await crash(); assert.ok(alive(pid), "the command goes on over the restart");
  // A Turn that was cut off counts as failed, and its owner says to go on.
  const { sessionId } = await until("the Turn counts as failed", () => ok(`/own-sessions/${id}`), value => value.state === "open" && value.activity === "blocked");
  // As when it could not be told just after the start what runs: it is told by the time of that Turn, not of the latest one.
  const kept = at(`scene/living/${projectId}.${sessionId}`); await until("looked at after the start", async () => existsSync(kept), value => value); rmSync(kept);
  const { gate } = await ok(`/runtime/sessions/${sessionId}/recovery`), reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
    body: JSON.stringify({ type: "runtime.session.recovery.resume", operationId: randomUUID(), projectId, sessionId, expectedVersion: gate.version, expectedCauseId: gate.causeId, resumeMessageId: gate.resumeMessageId, evidenceRef: "fixture://grant", reason: "接着做" }) }), said = await reply.json() as { status?: string };
  assert.equal(said.status, "applied", JSON.stringify(said)); await say("还在吗"); const view = await over(id); assert.ok(alive(pid));
  await until("ended", async () => { const now = await ok(`/own-sessions/${id}`); if (now.state === "open") await mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree: null, how: "plain" }); return now; }, now => now.state === "ended");
  assert.equal(alive(pid), false);
});
