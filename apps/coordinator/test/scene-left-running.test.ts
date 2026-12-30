// What counts as a command the agent left running, and what must never be stopped with it. All processes here are real.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { leftRunning, nameOf } from "../src/scene/processes.js";
import type { SceneChanges } from "@evoloop/contracts/scene";
import { own, projectId, world } from "./scene-world.js";

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const directory = (t: TestContext, name: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), name))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
/** As a command is once its shell is gone: nobody's child. Ended with everything under it. */
const loose = (t: TestContext, script: string, cwd: string) => {
  const pid = Number(execFileSync("/bin/bash", ["-c", `set -m; { ${script}; } >/dev/null 2>&1 </dev/null & echo $!`], { cwd }).toString());
  t.after(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }); return pid;
};
const eventually = async <T>(look: () => Promise<T>, ok: (value: T) => boolean) => { for (let n = 0; ; n += 1) { const value = await look(); if (ok(value) || n > 100) return value; await wait(100); } };
const server = "require('net').createServer().listen(0, '127.0.0.1')";
const startedAfter = (at: number) => ({ startedIn: (_from: number, to: number) => to >= at });

test("a name never carries what was given to the program", () => {
  assert.deepEqual(["python3 -uc KEY='made-up';print(1)", "python3 -Bc import os", "node -pe 1+1", "node --env-file .env server.js", "node --import tsx --test a.test.ts", "node --watch server.js",
    "node --some-new-option words", "python3 -m http.server 80", "python3 -u job.py", "bun run dev"].map(nameOf),
  ["python3", "python3", "node", "server", "a.test", "server", "node", "http.server", "job", "dev"]);
  // An option nobody here knows may take a value or not: then only the program is named, and never what comes after the script.
  assert.deepEqual(["deno run -A main.ts made-up", "node --expose-gc bench.js made-up", "node --unknown bench.js made-up", "python3 -v job.py made-up", "python3 -Z job.py made-up", "python3 - https://host/x made-up",
    "python3 -cKEY='made-up' x", "ruby -I lib job.rb made-up", "node -- server.js made-up", "deno run -r main.ts made-up", "node -r dotenv/config server.js made-up"].map(nameOf),
  ["main", "bench", "node", "job", "python3", "python3", "python3", "ruby", "node", "deno", "server"]);
});

test("in a repository cloned into the directory: its commands are found, and a port held there is seen", async t => {
  const dir = directory(t, "left-nested-"), since = Date.now() - 500, clone = join(dir, "foo"); mkdirSync(clone); execFileSync("git", ["init", "-q", clone]);
  const at = async () => (await leftRunning(dir, { ...startedAfter(since), nested: true })).map(one => [one.name, one.port !== null]);
  const command = loose(t, "exec sleep 60", clone);
  assert.deepEqual(await eventually(at, found => found.length > 0), [["sleep", false]]);
  process.kill(command, "SIGKILL"); await eventually(at, found => !found.length);
  // Begun in the directory itself, as `npm --prefix foo run dev` is; the one that holds the port is at work in the clone.
  loose(t, `(cd foo && exec '${process.execPath}' -e "${server}"); true`, dir);
  assert.equal((await eventually(at, found => found.some(([, port]) => port))).filter(([, port]) => !port).length, 0, "no part of it counts as a command without a port");
});

test("what stays with a browser is no command: what the browser skill leaves to close it, for up to 30 s after it, and what the browser starts to report a crash", async t => {
  const dir = directory(t, "left-browser-"), since = Date.now() - 500, skill = fileURLToPath(new URL("../../../.agents/skills/seat-browser/seat-browser.mjs", import.meta.url)), node = process.execPath, stay = "setInterval(() => {}, 1e3)";
  // It has one of its own for a moment, every time it looks.
  const keeper = loose(t, `exec '${node}' '${skill}' __watchdog '${dir}/.local' ${process.pid}`, dir), crash = loose(t, "exec -a /else/where/chrome_crashpad_handler sleep 60", dir);
  // A command that only speaks of it, one that starts it and goes on, another part of the skill, and a program of the work itself are commands.
  writeFileSync(join(dir, "gen.mjs"), stay); writeFileSync(join(dir, "job.sh"), "sleep 60; true"); mkdirSync(join(dir, "seat-browser")); writeFileSync(join(dir, "seat-browser", "seat-browser.mjs"), stay);
  loose(t, `exec '${node}' -e '${stay}' '${skill}' __watchdog x`, dir); loose(t, `exec '${node}' gen.mjs '${skill}' __watchdog x`, dir); loose(t, `exec bash job.sh '${skill}' __watchdog x`, dir); loose(t, `sleep 60; : '${skill}' __watchdog x`, dir);
  loose(t, `exec '${node}' seat-browser/seat-browser.mjs open x`, dir); loose(t, `exec -a '${dir}/chrome_crashpad_handler' sleep 60`, dir);
  const at = async () => (await leftRunning(dir, startedAfter(since))).map(one => one.name).sort(), wanted = ["chrome_crashpad_handler", "gen", "node", "seat-browser", "sleep", "sleep"], found = await eventually(at, names => names.join() === wanted.join());
  for (const pid of [keeper, crash]) process.kill(pid, 0); assert.deepEqual(found, wanted);
});

test("an engine begun by way of a wrapper is no command, and only this directory's commands under it are", async t => {
  const dir = directory(t, "left-engine-"), other = directory(t, "left-other-"), since = Date.now() - 500;
  writeFileSync(join(other, "engine.mjs"), `import { spawn } from "node:child_process"; process.stdin.resume();
for (const [cwd, long] of [[${JSON.stringify(dir)}, "61"], [${JSON.stringify(other)}, "62"]]) spawn("sleep", [long], { cwd, stdio: "ignore", detached: true });
// One it talks with, as it does with a helper.
spawn("cat", [], { cwd: ${JSON.stringify(dir)}, stdio: ["pipe", "pipe", "ignore"] });`);
  writeFileSync(join(other, "wrapper.mjs"), `import { spawn } from "node:child_process"; spawn(process.execPath, [${JSON.stringify(join(other, "engine.mjs"))}], { stdio: "inherit" });`);
  const wrapper = spawn(process.execPath, [join(other, "wrapper.mjs")], { cwd: other, stdio: ["pipe", "pipe", "pipe"], detached: true });
  t.after(() => { const all = execFileSync("/bin/ps", ["-ax", "-o", "pid=,ppid="]).toString().trim().split("\n").map(line => line.trim().split(/\s+/).map(Number)), group = [wrapper.pid!];
    for (let i = 0; i < group.length; i += 1) group.push(...all.filter(([, parent]) => parent === group[i]).map(([pid]) => pid!)); for (const pid of group) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
  const found = await eventually(() => leftRunning(dir, { ...startedAfter(since), nested: true }), all => all.length > 0);
  assert.deepEqual(found.map(one => [one.name, one.group.length]), [["sleep", 1]]);
});

// Only listed, never stopped: on failure these are all programs of the machine the test runs on.
test("the machine was started again in the middle of a Turn: only what is at work here is a command, and not the whole machine with it", async t => {
  // Everything that runs began in the time of that Turn, the very first process as well.
  const groups = async (dir: string, servicePid?: number) => (await leftRunning(dir, { startedIn: () => true, nested: true, ...(servicePid ? { servicePid } : {}) })).map(one => one.group.length > 3 ? `${one.group.length} processes from ${one.group[0]!.pid}` : one.group.map(({ pid }) => pid));
  const number = join(directory(t, "left-number-"), "pid"), pid = async () => eventually(async () => existsSync(number) ? Number(readFileSync(number, "utf8")) : 0, found => found > 0);
  const alone = directory(t, "left-machine-"), command = loose(t, "exec sleep 60", alone);
  assert.deepEqual(await groups(alone), [[command]]);
  // Nor when the way up from the service is not whole, as when one on it ends while the list is made.
  assert.deepEqual(await groups(alone, 2 ** 30), [[command]]);
  // Nor when they were taken down as the agent's once.
  assert.deepEqual((await leftRunning(alone, { startedIn: () => false, known: () => true, nested: true })).map(one => one.group.length > 3 ? `${one.group.length} processes` : one.group.map(({ pid }) => pid)), [[command]]);
  // On Linux what lost its parent may be taken in by a user's own systemd, and hangs on that then.
  const under = directory(t, "left-systemd-"); loose(t, `exec -a systemd /bin/bash -c 'sleep 60 & echo $! > "${number}"; wait'`, under); const taken = await pid();
  assert.deepEqual(await groups(under), [[taken]]); rmSync(number);
  // The service hangs on a script that keeps it going, with whatever else that script began.
  const kept = directory(t, "left-script-"); loose(t, `sleep 60 & echo $! > "${number}"; sleep 61 & wait`, kept); const service = await pid();
  assert.deepEqual(await groups(kept, service), []);
});

test("a Session without a repository: what a step began is the agent's, and not what began beside it", async t => {
  const talk = randomUUID(), dir = directory(t, "left-talk-"), turn: { now: { from: number; to: number | null } | null } = { now: null };
  const w = await world(t, undefined, { session: async (_p, id) => id === talk ? { cwd: dir } : null, latestTurn: async () => turn.now });
  w.state.scene.holdStarts({ mine: (_project, session) => session === talk, tree: () => false, held: async () => null });
  const look = async () => (await w.state.scene.leftRunning(projectId, talk)).map(one => [one.name, one.port, one.owners]);
  const step = (id: string, running: boolean) => w.state.scene.onStep(projectId, talk, { id, turnId: "turn", kind: "tool", running, durationMs: null });
  assert.deepEqual(await look(), [], "it never had a Turn");
  // The system tells when a process began by the second: this service did well before.
  (w.state.scene as unknown as { since: number }).since = Date.now() - 5_000; turn.now = { from: Date.now() - 60_000, to: null };
  const theirs = loose(t, "exec sleep 60", dir); await wait(300);
  assert.deepEqual(await look(), [], "the Turn went on, but no step of the agent's");
  process.kill(theirs, "SIGKILL"); await wait(2_500);
  step("a", true); const command = loose(t, "exec sleep 60", dir); await wait(100);
  assert.deepEqual(await look(), [["sleep", null, false]]);
  // Its Turn is stopped: the step is cut off, and what it began last may not show yet.
  process.kill(command, "SIGKILL"); const theirsToo = loose(t, "exec -a tmux sleep 60", dir); await wait(100);
  w.state.scene.onTurn(projectId, talk, "turn", false); turn.now.to = Date.now();
  await assert.rejects(look(), /just now/, "also beside what is not the agent's");
  await wait(2_100);
  assert.deepEqual(await look(), [["tmux", null, true]]);
  process.kill(theirsToo, "SIGKILL");
});

test("a Session with a repository whose record cannot be read for a moment: what it left is not known, and not nothing", async t => {
  let away = false; const w = await world(t, undefined, { own: (_p, id) => id === own && !away ? { worktree: w.wt, base: "main" } : null });
  w.state.scene.holdStarts({ mine: (_project, session) => session === own, tree: () => true, held: async () => null });
  await w.turn(id => w.command(id, async () => { loose(t, "exec sleep 60", w.wt); await wait(100); }), "startConversationTurn", randomUUID(), true);
  const names = async () => (await w.state.scene.leftRunning(projectId, own)).map(one => one.name);
  assert.deepEqual(await names(), ["sleep"]);
  away = true; await assert.rejects(names());
  away = false; assert.deepEqual(await names(), ["sleep"]);
});

test("what the owner may have begun is said to be theirs: begun while a terminal was at work, or what holds terminals itself", async t => {
  const talk = randomUUID(), dir = directory(t, "left-owner-"), w = await world(t, undefined, { session: async (_p, id) => id === talk ? { cwd: dir } : null, latestTurn: async () => ({ from: Date.now(), to: null }) });
  w.state.scene.holdStarts({ mine: (_project, session) => session === talk, tree: () => false, held: async () => null });
  const look = async () => (await w.state.scene.leftRunning(projectId, talk)).map(one => [one.name, one.owners]);
  w.state.scene.onStep(projectId, talk, { id: "a", turnId: "turn", kind: "tool", running: true, durationMs: null });
  const holds = loose(t, "exec -a tmux sleep 60", dir); await wait(200);
  assert.deepEqual(await look(), [["tmux", true]]);
  process.kill(holds, "SIGKILL");
  await w.state.scene.terminalActive(projectId, talk, "terminal", true);
  const daemon = loose(t, "exec sleep 60", dir); await wait(200);
  await w.state.scene.terminalActive(projectId, talk, "terminal", false);
  assert.deepEqual(await look(), [["sleep", true]]);
  process.kill(daemon, "SIGKILL"); await wait(1_500);
  loose(t, "exec sleep 60", dir); await wait(200);
  assert.deepEqual(await look(), [["sleep", false]], "the terminal is done");
});

test("a Session without a repository, after a restart: the Turn that was cut off counts to the start of the service and not longer", async t => {
  const talk = randomUUID(), dir = directory(t, "left-again-"), w = await world(t, undefined, { session: async (_p, id) => id === talk ? { cwd: dir } : null, latestTurn: async () => ({ from: began, to: null }) });
  w.state.scene.holdStarts({ mine: (_project, session) => session === talk, tree: () => false, held: async () => null });
  const scene = w.state.scene as unknown as { since: number }, began = Date.now() - 1_000;
  loose(t, "exec sleep 60", dir); await wait(1_200); scene.since = Date.now(); await wait(1_200);
  const later = loose(t, "exec sleep 61", dir); await wait(100);
  const found = await w.state.scene.leftRunning(projectId, talk);
  assert.equal(found.length, 1); assert.notEqual(found[0]!.pid, later);
  // Nothing of it is left: that is known although nobody ever wrote down that the Turn ended.
  process.kill(found[0]!.pid, "SIGKILL"); await wait(200);
  assert.deepEqual(await w.state.scene.leftRunning(projectId, talk), []);
});

for (const place of ["in a worktree", "without a repository"] as const) test(`${place}: what a command of a helper began is the agent's, though no step of the Session's ran; one just cut off may not show yet`, async t => {
  const talk = randomUUID(), dir = directory(t, "left-helper-"), w = await world(t, undefined, place === "without a repository" ? { session: async (_p, id) => id === talk ? { cwd: dir } : null, latestTurn: async () => null } : {});
  if (place === "without a repository") w.state.scene.holdStarts({ mine: (_project, session) => session === talk, tree: () => false, held: async () => null });
  const id = place === "without a repository" ? talk : own, cwd = place === "without a repository" ? dir : w.wt;
  const names = async (helpers: Array<[number, number | null]>) => { w.state.scene.followHelpers(async () => helpers); return (await w.state.scene.leftRunning(projectId, id)).map(one => one.name); }, from = Date.now() - 100;
  await assert.rejects(names([[from, from + 2_000]]), /cut off just now/);
  loose(t, "exec sleep 60", cwd); await wait(200);
  assert.deepEqual(await names([]), [], "the owner's, for all that is known"); assert.deepEqual(await names([[from - 9_000, from - 5_000]]), []);
  assert.deepEqual(await names([[from, null]]), ["sleep"]); assert.deepEqual(await names([[from, from + 2_000]]), ["sleep"]);
  // While the Session waits for its helpers it begins nothing itself; on record it is a step all the same.
  const waits = (running: boolean) => id === own ? w.report("turn", "wait", "tool", running ? "running" : "completed", null, "collabAgentToolCall")
    : w.state.scene.onStep(projectId, id, { id: "wait", turnId: "turn", kind: "tool", running, durationMs: null, helpers: true });
  waits(true); loose(t, "exec sleep 62", cwd); await wait(200); waits(false); assert.deepEqual((await names([])).filter(name => name !== "sleep"), []); assert.ok((await names([])).length);
});

// Side by side: most of it is waiting.
test("only what surely a helper began, with a command from before, is stopped with the helpers", { concurrency: 2 }, t => Promise.all((["in a worktree", "without a repository"] as const).map(place => t.test(place, async t => {
  const talk = randomUUID(), dir = directory(t, "left-by-helper-"), alone = place === "without a repository", w = await world(t, undefined, alone ? { session: async (_p, id) => id === talk ? { cwd: dir } : null, latestTurn: async () => null } : {});
  if (alone) w.state.scene.holdStarts({ mine: (_project, session) => session === talk, tree: () => false, held: async () => null, told: () => null });
  const id = alone ? talk : own, cwd = alone ? dir : w.wt, scene = w.state.scene, ran: Array<[number, number | null]> = []; scene.followHelpers(async () => ran);
  type Say = (step: string, running: boolean, helpers?: boolean) => void;
  const whole = async (work: (say: Say) => Promise<void>) => { const as = (turnId: string): Say => (step, running, helpers = false) => !alone && helpers ? w.report(turnId, `${turnId} ${step}`, "tool", running ? "running" : "completed", null, "collabAgentToolCall")
      : scene.onStep(projectId, id, { id: `${turnId} ${step}`, turnId, kind: "tool", running, durationMs: null, helpers });
    if (!alone) return void await w.turn(turnId => work(as(turnId)), "startConversationTurn", randomUUID(), true);
    const turnId = randomUUID(); await work(as(turnId)); scene.onTurn(projectId, id, turnId, false); };
  // Each begins clear of the others: when is told to the second, and may be told a second late.
  const clear = () => wait(2_100), theirs = async (before: number) => (await scene.leftByHelpers(projectId, id, before)).map(one => one.pid).sort((a, b) => begun.indexOf(a) - begun.indexOf(b));
  const begun: number[] = [], begin = (script: string) => { const pid = loose(t, script, cwd); begun.push(pid); return pid; };
  let waited = 0, itself = 0, lateToo = 0, at = 0;
  await whole(async say => {
    say("spawn", true, true); say("spawn", false, true); await clear();
    // While the Session waits for its helpers it begins nothing itself.
    say("wait", true, true); ran.push([Date.now(), null]); waited = begin("exec sleep 60"); at = Date.now();
    await assert.rejects(theirs(at), /a helper was stopped just now/, "whose it is may not be told yet"); await clear();
    assert.deepEqual(await theirs(at), [waited]); say("wait", false, true);
  });
  // The records of a Turn do not say which of its steps were such: they are read once somebody looks, and here nobody has.
  await clear();
  await whole(async say => {
    // Told late, as on a machine that is busy: the process is a second older than its step.
    for (const until = Math.ceil(Date.now() / 1_000) * 1_000 + 800; Date.now() < until;) await wait(5);
    itself = begin("exec sleep 61"); await wait(600); say("command", true); await wait(100); say("command", false);
    assert.deepEqual(await theirs(Date.now()), [waited], "its own goes on, though a helper ran a command then too"); await clear();
    // The helpers have stopped by now, and another is opened.
    at = Date.now(); ran[0]![1] = at + 2_000; await wait(300); ran.push([Date.now(), null]); lateToo = begin("exec sleep 62"); await clear();
    assert.deepEqual(await theirs(at), [waited], "what another one began since goes on"); assert.deepEqual(await theirs(Date.now()), [waited, lateToo], "but not once that one was stopped as well");
  });
  await clear(); ran.push([Date.now(), null]); const service = begin(`exec '${process.execPath}' -e "${server}"`); await clear();
  assert.deepEqual(await theirs(Date.now()), [waited, lateToo], "a service on a port goes on");
  // One that was only just begun when its helper was stopped may not show yet, whatever else runs.
  process.kill(waited, "SIGKILL"); await wait(200); assert.deepEqual(await theirs(at), []); ran[0]![1] = Date.now() + 1_000; await assert.rejects(theirs(at), /a helper was stopped just now/); await wait(1_100); assert.deepEqual(await theirs(at), []);
  for (const pid of [itself, lateToo, service]) process.kill(pid, 0);
}))));

test("while a helper is at work there is no undo and no taking back; nor while a command one left still runs", async t => {
  const w = await world(t), helpers = { ran: [] as Array<[number, number | null]>, atWork: false }, told: string[][] = [];
  w.state.scene.followHelpers(async () => helpers.ran, (project, session) => project === projectId && session === own && helpers.atWork);
  const off = w.state.scene.subscribe(event => { if (event.sessionId === own) told.push(event.what); }); t.after(off);
  const seen = async () => { const { body } = await w.get<SceneChanges>("changes"); return { tree: body.tree, undo: body.undo.available ? "offered" : body.undo.reason }; };
  const turnId = await w.turn(() => { writeFileSync(join(w.wt, "made.txt"), "one\n"); });
  assert.equal((await seen()).undo, "offered");
  helpers.atWork = true; told.length = 0; w.state.scene.helpersChanged(projectId, own); assert.deepEqual(told, [["changes"]]);
  const during = await seen(); assert.equal(during.undo, "它开的帮手还在干");
  const ask = () => ({ operationId: randomUUID(), turnId, expectedTree: during.tree }), refused = await w.post("undo", ask());
  assert.deepEqual([refused.status, refused.body.code, refused.body.message], [409, "UNDO_UNAVAILABLE", "它开的帮手还在干"]); assert.equal(readFileSync(join(w.wt, "made.txt"), "utf8"), "one\n");
  // They have stopped, and what one of them began runs on. It began in none of the Session's own steps: when is known to the second only.
  await wait(2_100); helpers.atWork = false; const from = Date.now() - 100, pid = loose(t, "exec sleep 60", w.wt); helpers.ran = [[from, null]]; await wait(200);
  assert.match((await seen()).undo!, /^它开的命令还在跑：sleep（进程 \d+）。/);
  // One that was only just begun when its helper was stopped may not show yet.
  process.kill(pid, "SIGKILL"); await wait(200); helpers.ran = [[from, Date.now() + 1_500]]; assert.match((await seen()).undo!, /^没看清它开的命令停没停/); await wait(1_600);
  const last = await seen(); assert.equal(last.undo, "offered");
  const undone = await w.post<{ undoId: string; tree: string }>("undo", { ...ask(), expectedTree: last.tree }); assert.equal(undone.status, 200); assert.ok(!existsSync(join(w.wt, "made.txt")));
  helpers.atWork = true; const back = () => w.post(`undo/${undone.body.undoId}/restore`, { operationId: randomUUID(), expectedTree: undone.body.tree }), not = await back();
  assert.deepEqual([not.status, not.body.message], [409, "它开的帮手还在干"]); assert.ok(!existsSync(join(w.wt, "made.txt")));
  helpers.atWork = false; assert.equal((await back()).status, 200); assert.ok(existsSync(join(w.wt, "made.txt")));
});
