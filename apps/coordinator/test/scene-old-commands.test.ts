// What the agent began long ago and still runs: found when the Session ends, whatever has been forgotten of its steps meanwhile. All processes here are real.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { listProcesses, tools } from "../src/scene/processes.js";
import { own, projectId, world } from "./scene-world.js";

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const directory = (t: TestContext, name: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), name))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
/** As a command is once its shell is gone: nobody's child. Ended with everything under it. */
const loose = (t: TestContext, script: string, cwd: string) => {
  const pid = Number(execFileSync("/bin/bash", ["-c", `set -m; { ${script}; } >/dev/null 2>&1 </dev/null & echo $!`], { cwd }).toString());
  t.after(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }); return pid;
};
const server = `exec "${process.execPath}" -e "require('net').createServer().listen(0, '127.0.0.1')"`;

/** One Session of either kind, its Turns, and what is found left of it. */
async function session(t: TestContext, place: "in a worktree" | "without a repository") {
  const talk = randomUUID(), bare = place === "without a repository", dir = directory(t, "left-old-"), w = await world(t, undefined, bare ? { session: async (_p, id) => id === talk ? { cwd: dir } : null, latestTurn: async () => null } : {});
  const id = bare ? talk : own, cwd = bare ? dir : w.wt, hold = () => { if (bare) w.state.scene.holdStarts({ mine: (_project, session) => session === talk, tree: () => false, held: async () => null, told: () => null }); }; hold();
  let turns = 0; const kept = join(w.root, "living"), file = join(kept, `${projectId}.${id}`), pids = () => { try { return (JSON.parse(readFileSync(file, "utf8")) as Array<{ pid: number }>).map(one => one.pid); } catch { return []; } };
  const step = (turn: string, item: string, running: boolean) => w.state.scene.onStep(projectId, id, { id: item, turnId: turn, kind: "tool", running, durationMs: running ? null : 0 });
  return { w, id, cwd, kept, file, pids, scene: () => w.state.scene, restart: () => { w.restart(); hold(); },
    /** One Turn; what it does happens inside one step, and `more` steps come after. Over once what still runs was looked at. */
    turn: async (work: () => unknown = () => {}, more = 0) => {
      if (bare) { const turn = `turn-${++turns}`; step(turn, "work", true); await work(); step(turn, "work", false); for (let n = 0; n < more; n += 1) { step(turn, `s${n}`, true); step(turn, `s${n}`, false); } w.state.scene.onTurn(projectId, id, turn, false); }
      else await w.turn(async turn => { await w.command(turn, work); for (let n = 0; n < more; n += 1) { step(turn, `s${n}`, true); step(turn, `s${n}`, false); } }, "startConversationTurn", randomUUID(), true);
      await (w.state.scene as unknown as { remembering?: Map<string, Promise<void>> }).remembering?.get(`${projectId}:${id}`);
    },
    left: async () => (await w.state.scene.leftRunning(projectId, id)).map(one => one.pid) };
}

for (const place of ["in a worktree", "without a repository"] as const) {
  test(`${place}: a service begun before the last 500 steps is still found, also after a restart`, async t => {
    const s = await session(t, place); let web = 0;
    await s.turn(async () => { web = loose(t, server, s.cwd); await wait(300); }, 510);
    assert.deepEqual(await s.left(), [web], "in the Turn that began it"); await wait(2_500);
    await s.turn(undefined, 510); assert.deepEqual(await s.left(), [web], "one Turn later");
    s.restart(); assert.deepEqual(await s.left(), [web], "after a restart");
    await s.turn(); assert.deepEqual(await s.left(), [web], "one more Turn after it");
  });

  test(`${place}: only what lives is kept, and nothing once it is gone`, async t => {
    const s = await session(t, place); let one = 0, other = 0;
    await s.turn(async () => { one = loose(t, "exec sleep 60", s.cwd); other = loose(t, "exec sleep 61", s.cwd); await wait(200); });
    assert.deepEqual(s.pids().sort(), [one, other].sort()); process.kill(one, "SIGKILL"); await wait(100);
    await s.turn(); assert.deepEqual(s.pids(), [other]); process.kill(other, "SIGKILL"); await wait(100);
    await s.turn(); assert.deepEqual(readdirSync(s.kept), []);
  });
}

test("a service begun more than twenty Turns ago is found after a restart", async t => {
  const s = await session(t, "in a worktree"); let web = 0;
  await s.turn(async () => { web = loose(t, server, s.cwd); await wait(300); }); await wait(2_500);
  for (let n = 0; n < 21; n += 1) await s.turn();
  s.restart(); assert.deepEqual(await s.left(), [web]);
});

test("a number that somebody else's process has now is not the command that had it", async t => {
  const s = await session(t, "in a worktree"); await s.turn(); await wait(2_500);
  const theirs = loose(t, "exec sleep 60", s.cwd); await wait(100); assert.deepEqual(await s.left(), []);
  const since = Date.parse((await listProcesses([theirs])).get(theirs)!.since), write = (at: number) => { mkdirSync(s.kept, { recursive: true }); writeFileSync(s.file, JSON.stringify([{ pid: theirs, since: new Date(at).toISOString() }])); };
  write(since - 1_000); s.restart(); assert.deepEqual(await s.left(), [], "begun a second later than the one on record");
  write(since); s.restart(); assert.deepEqual(await s.left(), [theirs], "that very one");
});

test("what runs could not be told at the end of a Turn: what was known stays, and is asked again at the next one", async t => {
  const s = await session(t, "in a worktree"), { ps } = tools; t.after(() => { tools.ps = ps; }); let web = 0, later = 0;
  await s.turn(async () => { web = loose(t, server, s.cwd); await wait(300); });
  const no = join(directory(t, "left-ps-"), "ps"); writeFileSync(no, "#!/bin/sh\nexit 1\n", { mode: 0o755 }); tools.ps = no;
  await s.turn(async () => { later = loose(t, "exec sleep 60", s.cwd); await wait(300); }, 510); tools.ps = ps;
  assert.deepEqual(s.pids(), [web]); assert.deepEqual((await s.left()).sort(), [web, later].sort());
  await s.turn(undefined, 510); assert.deepEqual(s.pids().sort(), [web, later].sort());
});

test("what a command began stays the agent's when the command itself is gone", async t => {
  const s = await session(t, "in a worktree"), number = join(s.w.root, "..", "number"); let shell = 0;
  // The worker comes when no step runs any more, as a service that starts itself again does.
  await s.turn(async () => { shell = loose(t, `sleep 3; "${process.execPath}" -e "setInterval(() => {}, 1000)" & echo $! > "${number}"; wait`, s.cwd); await wait(200); }); await wait(5_500);
  await s.turn(); const worker = Number(readFileSync(number, "utf8")); assert.ok(s.pids().includes(worker));
  process.kill(shell, "SIGKILL"); t.after(() => { try { process.kill(worker, "SIGKILL"); } catch { /* gone */ } }); await wait(200);
  assert.deepEqual(await s.left(), [worker]); s.restart(); assert.deepEqual(await s.left(), [worker]);
});

test("what may be the owner's own is still said to be after a restart", async t => {
  const s = await session(t, "in a worktree"); let daemon = 0;
  const owners = async () => (await s.scene().leftRunning(projectId, s.id)).map(one => [one.pid, one.owners]);
  await s.turn(async () => { await s.scene().terminalActive(projectId, s.id, "terminal", true); daemon = loose(t, "exec sleep 60", s.cwd); await wait(200); await s.scene().terminalActive(projectId, s.id, "terminal", false); });
  assert.deepEqual(await owners(), [[daemon, true]]); s.restart(); assert.deepEqual(await owners(), [[daemon, true]]);
});

test("in what holds terminals only what the agent began itself is kept: a window the owner opened in it is theirs", async t => {
  const s = await session(t, "in a worktree"), number = join(s.w.root, "..", "number"); let holds = 0;
  await s.turn(async () => { holds = loose(t, `exec -a tmux "${process.execPath}" -e "setTimeout(() => { require('fs').writeFileSync('${number}', String(require('child_process').spawn('sleep', ['60'], { stdio: 'ignore', detached: true }).pid)) }, 3000); setInterval(() => {}, 1000)"`, s.cwd); await wait(300); });
  await wait(5_500); await s.turn(); const theirs = Number(readFileSync(number, "utf8")); t.after(() => { try { process.kill(theirs, "SIGKILL"); } catch { /* gone */ } });
  assert.deepEqual(s.pids(), [holds]); process.kill(holds, "SIGKILL"); await wait(200); assert.deepEqual(await s.left(), []);
});

test("an undo is offered as before: a command of so long ago does not stand in its way", async t => {
  const s = await session(t, "in a worktree"); await s.turn(async () => { loose(t, "exec sleep 60", s.cwd); await wait(300); }); await wait(2_500);
  await s.turn(() => { s.w.put("a.txt", "agent\n"); }, 510); await wait(2_100);
  const { body } = await s.w.get<{ undo: { available: boolean; reason?: string } }>("changes"); assert.equal(body.undo.available, true, body.undo.reason);
  assert.equal((await s.left()).length, 1);
});
