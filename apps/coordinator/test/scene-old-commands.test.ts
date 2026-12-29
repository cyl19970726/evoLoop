// What the agent began long ago and still runs: found when the Session ends, whatever has been forgotten of its steps meanwhile. All processes here are real.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { leftRunning, listProcesses, tools } from "../src/scene/processes.js";
import { sceneWorld } from "./scene-fixture.js";
import { own, projectId, world } from "./scene-world.js";

/** Says nothing, as `ps` does now and then on a machine that is short of everything. */
const silent = (t: TestContext) => { const { ps } = tools, no = join(directory(t, "left-ps-"), "ps"); writeFileSync(no, "#!/bin/sh\nexit 1\n", { mode: 0o755 }); t.after(() => { tools.ps = ps; }); return (on: boolean) => { tools.ps = on ? no : ps; }; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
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
  const talk = randomUUID(), bare = place === "without a repository", dir = directory(t, "left-old-"), begun: number[] = [], w = await world(t, undefined, bare ? { session: async (_p, id) => id === talk ? { cwd: dir } : null,
    latestTurn: async (_p, _s, before) => { const from = begun.findLast(at => at < before); return from === undefined ? null : { from, to: null }; } } : {});
  const id = bare ? talk : own, cwd = bare ? dir : w.wt, hold = () => { if (bare) w.state.scene.holdStarts({ mine: (_project, session) => session === talk, tree: () => false, held: async () => null, told: () => null }); }; hold();
  let turns = 0; const kept = join(w.root, "living"), file = join(kept, `${projectId}.${id}`), pids = () => { try { return (JSON.parse(readFileSync(file, "utf8")) as Array<{ pid: number }>).map(one => one.pid); } catch { return []; } };
  const step = (turn: string, item: string, running: boolean) => w.state.scene.onStep(projectId, id, { id: item, turnId: turn, kind: "tool", running, durationMs: running ? null : 0 });
  return { w, id, cwd, kept, file, pids, scene: () => w.state.scene,
    /** The service begins anew, now: in here its process is the same one. */
    restart: () => { w.restart(); hold(); (w.state.scene as unknown as { since: number }).since = Date.now(); },
    /** One Turn; what it does happens inside one step, and `more` steps come after. Over once what still runs was looked at. */
    turn: async (work: (turn: string) => unknown = () => {}, more = 0, over = () => {}) => {
      if (bare) { const turn = `turn-${++turns}`; begun.push(Date.now()); step(turn, "work", true); await work(turn); step(turn, "work", false); for (let n = 0; n < more; n += 1) { step(turn, `s${n}`, true); step(turn, `s${n}`, false); } w.state.scene.onTurn(projectId, id, turn, false); }
      else await w.turn(async turn => { await w.command(turn, () => work(turn)); for (let n = 0; n < more; n += 1) { step(turn, `s${n}`, true); step(turn, `s${n}`, false); } }, "startConversationTurn", randomUUID(), true).catch(error => { if (existsSync(cwd)) throw error; });
      await (w.state.scene as unknown as { remembering?: Map<string, Promise<void>> }).remembering?.get(`${projectId}:${id}`); over();
    },
    /** One without a repository that the service does not see the end of. */
    cut: async (work: () => unknown) => { begun.push(Date.now()); step(`turn-${++turns}`, "work", true); await work(); w.restart(); hold(); (w.state.scene as unknown as { since: number }).since = Date.now(); },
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

test("the record that tells of a service is dropped at the end of the first Turn after a restart: it is looked at before", async t => {
  const s = await session(t, "in a worktree"); let web = 0;
  await s.turn(async () => { web = loose(t, server, s.cwd); await wait(300); }); await wait(2_500);
  for (let n = 0; n < 19; n += 1) await s.turn();
  // As by a version that kept no such list.
  rmSync(s.file); s.restart(); await s.turn(); assert.deepEqual(s.pids(), [web]); assert.deepEqual(await s.left(), [web]);
});

test("without a repository: a Turn that ended with the machine began nothing that runs now: what the owner began before the service was back is theirs", async t => {
  const s = await session(t, "without a repository"); let theirs = 0, booted = 0;
  await s.cut(async () => { await wait(100); booted = Date.now(); await wait(1_100); theirs = loose(t, "exec sleep 60", s.cwd); await wait(1_200); });
  const scene = s.scene() as unknown as { booted: number };
  // The machine was not started again, or it is not told when: as ever, all of that time counts.
  for (const at of [scene.booted, NaN]) { scene.booted = at; assert.deepEqual(await s.left(), [theirs], String(at)); }
  scene.booted = booted; assert.deepEqual(await s.left(), []); await wait(2_500);
  await s.turn(); assert.deepEqual(s.pids(), [], "nor is it taken down as the agent's for good"); assert.deepEqual(await s.left(), []); assert.ok(alive(theirs));
});

test("in a worktree: the same, by the record of the Turn; one that a restart of the service alone cut off counts as before", async t => {
  const w = sceneWorld(t), first = w.marks(); assert.ok(await first.begin("cut-off")); await wait(50); const at = Date.now(), booted = at - 25;
  const later = (when: { since: number; booted?: number }) => Object.assign(w.marks() as unknown as { since: number; booted: number; stepAt(): Promise<(from: number, to: number) => boolean> }, when);
  assert.equal((await later({ since: at + 1_000 }).stepAt())(at + 500, at + 600), true);
  assert.equal((await later({ since: at + 1_000, booted }).stepAt())(at + 500, at + 600), false);
  // The machine was not started again, or it is not told when: not one answer is another.
  const [ever, now, untold] = await Promise.all([{ booted: -Infinity }, {}, { booted: NaN }].map(when => later({ since: at + 1_000, ...when }).stepAt()));
  for (let from = at - 3_000; from < at + 2_000; from += 50) for (const long of [0, 100, 1_000]) assert.deepEqual([now!(from, from + long), untold!(from, from + long)], [ever!(from, from + long), ever!(from, from + long)], `${from - at} for ${long}`);
});

for (const place of ["in a worktree", "without a repository"] as const) test(`${place}: a service of the Turn before that is started anew in this one, and whose end is told only now, is found as the new one`, async t => {
  const s = await session(t, place); let first = "", old = 0, anew = 0;
  const serve = (running: boolean) => s.scene().onStep(projectId, s.id, { id: "serve", turnId: first, kind: "tool", running, durationMs: null });
  await s.turn(async turn => { first = turn; serve(true); old = loose(t, server, s.cwd); await wait(300); }); assert.deepEqual(s.pids(), [old]); await wait(2_500);
  await s.turn(async () => { process.kill(old, "SIGKILL"); serve(false); await wait(100); anew = loose(t, server, s.cwd); await wait(300); });
  assert.deepEqual(s.pids(), [anew]); assert.deepEqual(await s.left(), [anew]);
  await wait(2_500); await s.turn(undefined, 510); s.restart(); assert.deepEqual(await s.left(), [anew], "after more steps and a restart");
});

test("without a repository: what the Turn began that a restart cut off is found at the end of the next one as well", async t => {
  const s = await session(t, "without a repository"); let web = 0;
  await s.cut(async () => { web = loose(t, server, s.cwd); await wait(1_200); }); assert.deepEqual(await s.left(), [web]);
  await wait(2_500); await s.turn(); assert.deepEqual(s.pids(), [web]); assert.deepEqual(await s.left(), [web]);
});

for (const place of ["in a worktree", "without a repository"] as const) test(`${place}: a directory that is away for a moment is not one in which nothing runs`, async t => {
  const s = await session(t, place); let web = 0, later = 0;
  await s.turn(async () => { web = loose(t, server, s.cwd); await wait(300); }); await wait(2_500);
  const away = `${s.cwd}-away`; t.after(() => rmSync(away, { recursive: true, force: true }));
  // Without waiting for the rest of the end: nothing in there can be asked while it is away.
  await s.turn(async () => { later = loose(t, "exec sleep 60", s.cwd); await wait(2_500); renameSync(s.cwd, away); }, 510, () => { renameSync(away, s.cwd); });
  assert.deepEqual(s.pids(), [web]); assert.deepEqual((await s.left()).sort(), [web, later].sort());
  await s.turn(); assert.deepEqual(s.pids().sort(), [web, later].sort());
});

test("a command that is at work elsewhere for a moment is still known when it is back", async t => {
  const s = await session(t, "in a worktree"), other = directory(t, "left-other-"); let web = 0;
  await s.turn(async () => { web = loose(t, `exec "${process.execPath}" -e "let there = false; process.on('SIGUSR2', () => process.chdir((there = !there) ? '${other}' : '${s.cwd}')); setInterval(() => {}, 1000)"`, s.cwd); await wait(600); }); await wait(2_500);
  process.kill(web, "SIGUSR2"); await wait(200); await s.turn(undefined, 510); assert.deepEqual(await s.left(), []);
  process.kill(web, "SIGUSR2"); await wait(200); assert.deepEqual(await s.left(), [web]);
});

test("one on record is found under a program that is nobody's child as well: the engine of a service that was killed", async t => {
  const dir = directory(t, "left-engine-"), number = join(directory(t, "left-number-"), "pid"); loose(t, `sleep 60 & echo $! > "${number}"; wait`, dir); await wait(300);
  const pid = Number(readFileSync(number, "utf8")), found = async (known: boolean) => (await leftRunning(dir, { startedIn: () => false, known: one => known && one === pid })).map(one => one.pid);
  assert.deepEqual(await found(false), []); assert.deepEqual(await found(true), [pid]);
});

test("a number that somebody else's process has now is not the command that had it", async t => {
  const s = await session(t, "in a worktree"); await s.turn(); await wait(2_500);
  const theirs = loose(t, "exec sleep 60", s.cwd); await wait(100); assert.deepEqual(await s.left(), []);
  const since = Date.parse((await listProcesses([theirs])).get(theirs)!.since), write = (at: number) => { mkdirSync(s.kept, { recursive: true }); writeFileSync(s.file, JSON.stringify([{ pid: theirs, since: new Date(at).toISOString() }])); };
  write(since - 1_000); s.restart(); assert.deepEqual(await s.left(), [], "begun a second later than the one on record");
  write(since); s.restart(); assert.deepEqual(await s.left(), [theirs], "that very one");
});

test("a file that makes no sense is as none, one that cannot be read is not: and at the start of the service those of which nothing lives go", async t => {
  const s = await session(t, "in a worktree"); let web = 0; await s.turn(async () => { web = loose(t, server, s.cwd); await wait(300); });
  const gone = `${s.file}-of-another`; writeFileSync(gone, JSON.stringify([{ pid: web, since: new Date(0).toISOString() }]));
  await s.scene().sweep(); assert.deepEqual(readdirSync(s.kept), [s.file.slice(s.kept.length + 1)]); assert.deepEqual(s.pids(), [web]);
  for (const text of ["", "{", "null", '{"pid":1}', "[null]", '[{"pid":"1","since":"now"}]']) { writeFileSync(s.file, text); assert.deepEqual(await s.left(), [web], text); }
  await s.scene().sweep(); assert.deepEqual(readdirSync(s.kept), []);
  writeFileSync(s.file, "[]"); chmodSync(s.file, 0); await s.scene().sweep(); await assert.rejects(s.left()); assert.equal(readdirSync(s.kept).length, 1);
});

test("what runs could not be told at the end of a Turn: what was known stays, and is asked again at the next one", async t => {
  const s = await session(t, "in a worktree"), mute = silent(t); let web = 0, later = 0;
  await s.turn(async () => { web = loose(t, server, s.cwd); await wait(300); });
  mute(true); await s.turn(async () => { later = loose(t, "exec sleep 60", s.cwd); await wait(300); }, 510); mute(false);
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

test("what holds terminals is not kept: stopped with everything in it, it may by then be full of the owner's windows", async t => {
  const s = await session(t, "in a worktree"); let holds = 0, web = 0;
  await s.turn(async () => { holds = loose(t, `exec -a tmux "${process.execPath}" -e "require('child_process').spawn('sleep', ['60'], { stdio: 'ignore' }); setInterval(() => {}, 1000)"`, s.cwd); web = loose(t, server, s.cwd); await wait(500); });
  assert.equal((await s.left()).length, 2, "found by its step"); assert.deepEqual(s.pids(), [web]); await wait(2_500);
  await s.turn(undefined, 510); assert.deepEqual(await s.left(), [web]); assert.ok(alive(holds));
});

/** The page is open: read after each Turn. Whether an undo is offered then. */
const offered = async (s: Awaited<ReturnType<typeof session>>) => { const { body } = await s.w.get<{ undo: { available: boolean; reason?: string } }>("changes"); return body.undo.available ? "offered" : body.undo.reason!; };
for (const told of [true, false]) test(`an undo is offered as before: a command of more than 500 steps ago does not stand in its way, also when what runs could ${told ? "" : "not "}be told at the end of the Turn`, async t => {
  const s = await session(t, "in a worktree"), mute = silent(t); await s.turn(async () => { s.w.put("a.txt", "agent 0\n"); loose(t, "exec sleep 60", s.cwd); await wait(300); }); assert.match(await offered(s), /命令还在跑/); await wait(2_500);
  mute(!told); await s.turn(() => { s.w.put("a.txt", "agent\n"); }, 510); mute(false); await wait(2_100);
  assert.equal(await offered(s), "offered"); assert.equal((await s.left()).length, 1);
});
for (const [before, after] of [[0, 21], [10, 12]] as const) test(`an undo is offered as before: ${before} Turns, a restart and ${after} more after the one that began a command`, async t => {
  const s = await session(t, "in a worktree"); await s.turn(async () => { loose(t, "exec sleep 60", s.cwd); await wait(300); }); await wait(2_500);
  for (let n = 0; n < before; n += 1) await s.turn();
  s.restart(); for (let n = 1; n < after; n += 1) await s.turn();
  await s.turn(() => { s.w.put("a.txt", "agent\n"); }); await wait(2_100); assert.equal(await offered(s), "offered"); assert.equal((await s.left()).length, 1);
});
