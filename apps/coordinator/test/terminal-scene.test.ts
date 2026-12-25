// Terminals and the session scene (S2): the scene is told the owner is at work in a terminal before a line reaches the shell, and done
// once the shell is back in front; a line never waits more than 200 ms, keys are never lost or reordered. Also: what an exited shell is
// held to have left behind, and what closing a terminal will end, by name.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import type { TerminalRecord } from "@evoloop/adapter-postgres/terminal";
import type { GateDeps } from "../src/terminal/gate.ts";
import { BEFORE_LINE_MS, CALM_MS, TerminalManager, type ManagerDeps } from "../src/terminal/manager.ts";
import type { PtyProcess } from "../src/terminal/pty.ts";
import { leftByExitedShell, type ProcessFact } from "../src/terminal/processes.ts";
import { registerTerminalRoutes } from "../src/terminal/routes.ts";

const projectId = "10000000-0000-4000-8000-000000000001", sessionId = "20000000-0000-4000-8000-000000000001", token = "o".repeat(32);
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (what: () => boolean, ms: number) => { const end = Date.now() + ms; while (!what() && Date.now() < end) await delay(20); return what(); };
const opening = (n: number) => ({ operationId: `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`, cols: 80, rows: 24 });
const quiet = { sendBinary: () => {}, sendText: () => {}, close: () => {} };

type Fake = PtyProcess & { written: string[]; killed: number; process: string; exit(c: number): void; emit(d: string): void };
function manager(more: Partial<ManagerDeps> = {}) {
  const made: Fake[] = [];
  let pid = 7000, id = 0;
  const spawn = () => {
    const exits: Array<(e: { exitCode: number }) => void> = [], data: Array<(d: string) => void> = [];
    const p = { pid: pid++, process: "zsh", written: [] as string[], killed: 0, _pty: "/dev/ttys900",
      onData: (l: (d: string) => void) => { data.push(l); return { dispose() {} }; }, emit(d: string) { for (const l of data) l(d); }, onExit: (l: (e: { exitCode: number }) => void) => { exits.push(l); return { dispose() {} }; },
      write(d: string) { p.written.push(d); }, resize() {}, kill() { p.killed++; }, exit(c: number) { for (const l of exits) l({ exitCode: c }); } };
    made.push(p as never);
    return p;
  };
  const m = new TerminalManager({ pty: () => ({ spawn: spawn as never }), host: "t", env: { SHELL: "/bin/zsh" }, now: () => new Date().toISOString(),
    ids: () => `30000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    listProcesses: async () => [], endProcesses: async targets => targets.length, stillAllowed: async () => null, onError: error => { throw error; },
    store: { claim: async row => { const record: TerminalRecord = { ...row, pid: null, processStartedAt: null, tty: null, openedAt: row.at, closedAt: null, closeReason: null, exitCode: null, processes: [] } as never;
      return { record, created: true }; }, started: async () => {}, snapshot: async () => {}, close: async () => {}, forSession: async () => [], leftOpen: async () => [] }, ...more });
  return { m, made };
}
async function folder() { return mkdtemp(join(tmpdir(), "term-scene-")); }

test("the first key waits for the scene to hear the owner is at work; keys after it keep their order", async () => {
  const told: boolean[] = [];
  const { m, made } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); if (active) await delay(60); } });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(1));
    const link = m.attach(projectId, t.id, quiet);
    link.input(Buffer.from("npm run dev")); link.input(Buffer.from("\r")); link.input(Buffer.from("x"));
    await delay(20);
    assert.deepEqual(made[0]!.written, [], "the first key waits (not yet at work); what follows waits behind it");
    await delay(80);
    assert.deepEqual(made[0]!.written, ["npm run dev", "\r", "x"]);
    assert.deepEqual(told, [true]);
    // A line while still at work is not announced again.
    link.input(Buffer.from("\r"));
    await delay(30);
    assert.deepEqual(told, [true]);
    await m.stopAll();
    assert.deepEqual(told, [true, false], "the terminal ends: done");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a scene that does not answer, or fails, never holds a line more than 200 ms", async () => {
  for (const activity of [() => new Promise<void>(() => {}), async () => { throw new Error("scene down"); }]) {
    const { m, made } = manager({ activity });
    const cwd = await folder();
    try {
      const t = await m.open(projectId, sessionId, "owner", cwd, opening(2));
      const link = m.attach(projectId, t.id, quiet);
      const at = Date.now();
      link.input(Buffer.from("ls\r"));
      while (made[0]!.written.length === 0 && Date.now() - at < 2000) await delay(5);
      const waited = Date.now() - at;
      assert.deepEqual(made[0]!.written, ["ls\r"]);
      assert.ok(waited <= BEFORE_LINE_MS + 80, `waited ${waited} ms`);
      await m.stopAll();
    } finally { await rm(cwd, { recursive: true, force: true }); }
  }
});

test("a paste of many lines waits once", async () => {
  let calls = 0;
  const { m, made } = manager({ activity: async (_p, _s, _t, active) => { if (active) { calls++; await delay(40); } } });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(3));
    m.attach(projectId, t.id, quiet).input(Buffer.from("a\rb\rc\r"));
    const at = Date.now();
    while (made[0]!.written.length === 0) await delay(5);
    assert.deepEqual(made[0]!.written, ["a\rb\rc\r"]);
    assert.ok(Date.now() - at < 120);
    assert.equal(calls, 1);
    await m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

/** The holder and the owner's shell inside it, as ps would list them, for the terminal the fake pty made last. */
function shells(made: Fake[], more: (holder: number) => Array<{ pid: number; ppid: number; name?: string }> = () => []) {
  const later = new Date(Date.now() + 1000).toISOString();
  return async () => {
    const holder = made.at(-1)?.pid;
    return holder === undefined ? [] : [{ pid: holder, ppid: 1, startedAt: later, tty: "ttys900" }, { pid: holder + 1000, ppid: holder, startedAt: later, tty: "ttys900" },
      ...more(holder).map(p => ({ pid: p.pid, ppid: p.ppid, startedAt: later, tty: "ttys900" }))];
  };
}

test("the shell's own process group back in front for half a second: the scene hears the owner is done, once; not by the program's name", async () => {
  const told: boolean[] = [];
  let front = false;
  const asked: number[] = [];
  const made: Fake[] = [];
  const { m, made: madeHere } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); }, listProcesses: shells(made),
    calmTickMs: 100, shellState: async pid => { asked.push(pid); return { front, asleep: true, editing: true, others: [] }; } });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(4));
    made.push(...madeHere);
    const link = m.attach(projectId, t.id, quiet);
    link.input(Buffer.from("npm run dev\r"));      // the shell is not in front: the command it started is (whatever its name)
    await delay(CALM_MS + 400);
    assert.deepEqual(told, [true], "still at work while the command is in front");
    assert.equal(asked.at(-1), madeHere[0]!.pid + 1000, "asked about the owner's shell inside the holder");
    front = true;                                   // back at the prompt
    await delay(CALM_MS + 400);
    assert.deepEqual(told, [true, false]);
    await m.stopAll();
    assert.deepEqual(told, [true, false]);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a re-run is at work until its exit marker, even with the shell's group in front (zsh -c runs it under the shell's name)", async () => {
  const told: boolean[] = [];
  const made: Fake[] = [];
  const { m, made: madeHere } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); }, listProcesses: shells(made), calmTickMs: 100, shellState: async () => ({ front: true, asleep: true, editing: true, others: [] }) });
  const cwd = await folder();
  try {
    await m.open(projectId, sessionId, "owner", cwd, { ...opening(9), command: "npm test" });
    made.push(...madeHere);
    await delay(CALM_MS + 500);
    assert.deepEqual(told, [true], "the command has not finished");
    // The command finishes: the marker as the launch script prints it, with this terminal's random string.
    madeHere[0]!.emit(`\n退出码 0\n\u001b]777;evoloop-exit;${(m as unknown as { live: Map<string, { nonce: string }> }).live.values().next().value!.nonce};0\u0007`);
    await delay(CALM_MS + 1500);
    assert.deepEqual(told, [true, false]);
    await m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("another line starts the half second again", async () => {
  const told: boolean[] = [];
  const made: Fake[] = [];
  const { m, made: madeHere } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); }, listProcesses: shells(made), calmTickMs: 100, shellState: async () => ({ front: true, asleep: true, editing: true, others: [] }) });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(10));
    made.push(...madeHere);
    const link = m.attach(projectId, t.id, quiet);
    link.input(Buffer.from("ls\r"));
    await delay(CALM_MS - 100);
    link.input(Buffer.from("ls\r"));
    // Without the restart, the half second since the first line would be over by now (the watch runs every 250 ms).
    await delay(CALM_MS - 50);
    assert.deepEqual(told, [true], "not done: a line came in between");
    await delay(600);
    assert.deepEqual(told, [true, false]);
    await m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("held-down Enter: 300 lines go through at once, the processes looked at in the background at most once a second", async () => {
  let looks = 0;
  for (const activity of [undefined, async () => { await delay(30); }]) {
    looks = 0;
    const { m, made } = manager({ ...(activity ? { activity } : {}), listProcesses: async () => { looks++; await delay(40); return []; } });
    const cwd = await folder();
    try {
      const t = await m.open(projectId, sessionId, "owner", cwd, opening(activity ? 12 : 11));
      looks = 0;
      const link = m.attach(projectId, t.id, quiet);
      const at = Date.now();
      for (let i = 0; i < 300; i++) link.input(Buffer.from("\r"));
      while (made[0]!.written.length < 300 && Date.now() - at < 5000) await delay(5);
      assert.equal(made[0]!.written.length, 300);
      assert.ok(Date.now() - at < 500, `${Date.now() - at} ms for 300 lines`);
      assert.ok(looks <= 2, `${looks} looks`);
      await m.stopAll();
    } finally { await rm(cwd, { recursive: true, force: true }); }
  }
});

test("without a scene, a line goes straight on; a re-run is at work from the start; the shells of a Session's open terminals", async () => {
  const told: boolean[] = [];
  const plain = manager();
  const withScene = manager({ activity: async (_p, _s, _t, active) => { told.push(active); } });
  const cwd = await folder();
  try {
    const a = await plain.m.open(projectId, sessionId, "owner", cwd, opening(5));
    plain.m.attach(projectId, a.id, quiet).input(Buffer.from("ls\r"));
    await delay(20);
    assert.deepEqual(plain.made[0]!.written, ["ls\r"]);
    await withScene.m.open(projectId, sessionId, "owner", cwd, { ...opening(6), command: "npm test" });
    await delay(10);
    assert.deepEqual(told, [true]);
    const b = await withScene.m.open(projectId, sessionId, "owner", cwd, opening(7));
    assert.deepEqual(withScene.m.terminalPids(sessionId), [withScene.made[0]!.pid, withScene.made[1]!.pid]);
    await withScene.m.close(projectId, b.id, "closed");
    assert.deepEqual(withScene.m.terminalPids(sessionId), [withScene.made[0]!.pid]);
    assert.deepEqual(withScene.m.terminalPids("20000000-0000-4000-8000-000000000009"), []);
    await plain.m.stopAll(); await withScene.m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("what an exited shell left: what descends from it or from what was seen as its, started before it exited; never a new window's", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 24, 10, 0, s)).toISOString();
  const opened = at(0), exitedAt = Date.parse(at(30));
  const shell = { pid: 100, startedAt: at(0) };
  const all: ProcessFact[] = [
    { pid: 200, ppid: 1, startedAt: at(5), tty: "ttys9" },      // nohup'd server, seen at the last look, now nobody's child
    { pid: 300, ppid: 200, startedAt: at(12), tty: null },      // its worker, started after that look
    { pid: 600, ppid: 100, startedAt: at(29), tty: "ttys9" },   // still names the shell as parent
    { pid: 700, ppid: 1, startedAt: at(29), tty: "ttys9" },     // detached in the shell's last moments, never seen: not found (see the document)
    { pid: 800, ppid: 1, startedAt: at(31), tty: "ttys9" },     // a new terminal window's shell, on the same device
    { pid: 801, ppid: 800, startedAt: at(32), tty: "ttys9" },   // and what it runs
    { pid: 900, ppid: 1, startedAt: at(1), tty: null },         // someone else's
  ];
  const left = leftByExitedShell(all, shell, [{ pid: 200, startedAt: at(5) }], opened, exitedAt).map(p => p.pid);
  assert.deepEqual(left, [200, 300, 600]);
  // A pid that was seen, now someone else's (another start time), is not ours.
  assert.deepEqual(leftByExitedShell([{ pid: 200, ppid: 1, startedAt: at(20), tty: null }], shell, [{ pid: 200, startedAt: at(5) }], opened, exitedAt), []);
});

test("what closing a terminal will end too, by name, for the page to say first", async () => {
  const shellStart = new Date().toISOString();
  let shellPid = 0;
  const later = new Date(Date.now() + 1000).toISOString();
  // The holder, the owner's shell in it, a server the shell started; its name is the executable's, never its title or arguments.
  const { m, made } = manager({ listProcesses: async () => shellPid ? [
    { pid: shellPid, ppid: 1, startedAt: shellStart, tty: "ttys900" },
    { pid: shellPid + 1, ppid: shellPid, startedAt: later, tty: "ttys900" },
    { pid: shellPid + 500, ppid: shellPid + 1, startedAt: later, tty: "ttys900" },
  ] : [], names: async pids => new Map(pids.map(pid => [pid, "node"])) });
  const cwd = await folder();
  const app = Fastify();
  try {
    app.decorateRequest("principal", null);
    app.addHook("onRequest", async request => { request.principal = request.headers.authorization === `Bearer ${token}` ? { actorId: "owner", projectIds: [projectId], permissions: ["task"] } as never : null; });
    const gate: GateDeps = { identities: async () => [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never, owner: async () => "owner",
      settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd }), canWrite: () => true };
    registerTerminalRoutes(app, { gate, manager: m, ports: { listeners: async () => [], cwdOf: async () => null, denied: () => new Set<number>() }, log: () => {} });
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(8));
    shellPid = made[0]!.pid;
    const res = await app.inject({ method: "GET", url: `/api/projects/${projectId}/sessions/${sessionId}/terminals/${t.id}/running`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { items: [{ pid: shellPid + 500, name: "node" }] });
    const missing = await app.inject({ method: "GET", url: `/api/projects/${projectId}/sessions/${sessionId}/terminals/30000000-0000-4000-8000-000000000099/running`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(missing.json().code, "NOT_FOUND", "the service answers it 404 (this bare app has no error handler)");
    await m.stopAll();
  } finally { await app.close(); await rm(cwd, { recursive: true, force: true }); }
});

test("a program's name is its executable's file name, not a title it set or its arguments", async () => {
  const { spawn } = await import("node:child_process");
  const { basename } = await import("node:path");
  const { executableNames } = await import("../src/terminal/processes.ts");
  const child = spawn(process.execPath, ["-e", "process.title='login pw=hunter2';setInterval(()=>{},1000)", "--", "--password=hunter2"], { stdio: "ignore" });
  try {
    await delay(300);
    const names = await executableNames([child.pid!]);
    assert.equal(names.get(child.pid!), basename(process.execPath));
  } finally { child.kill("SIGKILL"); }
});

test("a shell's state from ps and stty: in front, asleep, in its line editor, the rest of its group; any failure is not knowing", async () => {
  const { shellState } = await import("../src/terminal/processes.ts");
  // ps -o pid,pgid,tpgid,stat,tty,lstart (run in UTC); stty -a of its terminal.
  const answers = (rows: string[], stty = "speed 38400 baud; lflags: -icanon -isig iexten -echo") => async (file: string) => file === "stty" ? stty : rows.join("\n");
  const shell = "100 100 100 Ss+ ttys9 Thu Dec 24 10:00:00 2026";
  const noKernel = async () => null;
  assert.deepEqual(await shellState(100, answers([shell, "120 100 100 S+ ttys9 Thu Dec 24 10:00:31 2026", "121 121 100 S ttys9 Thu Dec 24 10:00:31 2026"]), noKernel),
    { front: true, asleep: true, editing: true, others: [{ id: "120@2026-12-24T10:00:31.000Z", pid: 120, startedAt: "2026-12-24T10:00:31.000Z", slack: process.platform === "linux" ? 3000 : 1000 }] });
  assert.equal((await shellState(100, answers([shell], "lflags: icanon isig iexten echo"), noKernel))!.editing, false, "canonical: its settings loading, x=$(sleep 2), sleep 2 & wait");
  assert.equal((await shellState(100, async file => { if (file === "stty") throw new Error("no"); return shell; }, noKernel))!.editing, null, "stty failed: cannot tell");
  assert.equal((await shellState(100, answers(["100 100 100 Ss+ ?? Thu Dec 24 10:00:00 2026"]), noKernel))!.editing, null, "no terminal");
  // Linux: ps counts from the second the machine started and may be 2 s early; the kernel's own time is taken, to a tenth.
  const kernel = Date.UTC(2026, 11, 24, 10, 0, 32, 640);
  assert.deepEqual((await shellState(100, answers([shell, "120 100 100 S+ ttys9 Thu Dec 24 10:00:30 2026"]), async () => kernel))!.others,
    [{ id: "120@2026-12-24T10:00:30.000Z", pid: 120, startedAt: "2026-12-24T10:00:32.640Z", slack: 200 }]);
  assert.equal((await shellState(100, answers(["100 100 140 Ss ttys9 Thu Dec 24 10:00:00 2026"]), noKernel))!.front, false, "a command in front");
  assert.equal((await shellState(100, answers(["100 100 100 Rs+ ttys9 Thu Dec 24 10:00:00 2026"]), noKernel))!.asleep, false, "a loop of its own");
  assert.equal(await shellState(100, answers([]), noKernel), null, "not there");
  assert.equal(await shellState(100, async () => { throw new Error("ps: timed out"); }), null, "ps failed or ran out of time: cannot tell, never idle");
});

test("done: a program the settings left in the shell's group never holds it back; what this line started there does", async () => {
  const told: boolean[] = [];
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  let others: Array<{ id: string; pid: number; startedAt: string; slack: number }> = [{ id: "9001@a", pid: 9001, startedAt: at(-60_000), slack: 1000 }];    // left by the settings
  const made: Fake[] = [];
  const { m, made: madeHere } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); }, listProcesses: shells(made), calmTickMs: 100,
    shellState: async () => ({ front: true, asleep: true, editing: true, others }) });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(20));
    made.push(...madeHere);
    const link = m.attach(projectId, t.id, quiet);
    // Its first prompt is seen before anything is typed (watched from the start): the settings' program there is theirs.
    const settings = { id: "9001@b", pid: 9001, startedAt: at(-30_000), slack: 1000 };
    others = [settings];
    await delay(500);
    link.input(Buffer.from("ls\r"));
    assert.ok(await until(() => told.length === 2, 3000), JSON.stringify(told));
    // x=$(sleep 3): started in the shell's group after the line: at work until it is gone.
    told.length = 0;
    link.input(Buffer.from("x=$(sleep 3)\r"));
    others = [settings, { id: "9002@c", pid: 9002, startedAt: at(0), slack: 1000 }];
    await delay(1200);
    assert.deepEqual(told, [true], "sleep is the line's work");
    others = [settings];
    assert.ok(await until(() => told.length === 2, 3000), JSON.stringify(told));
    await m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("Enter pressed while a line still runs does not move its start: x=$(sleep 7; touch end), Enter at 3 s, still at work", async () => {
  const told: boolean[] = [];
  let others: Array<{ id: string; pid: number; startedAt: string; slack: number }> = [];
  const made: Fake[] = [];
  const { m, made: madeHere } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); }, listProcesses: shells(made), calmTickMs: 100,
    shellState: async () => ({ front: true, asleep: true, editing: true, others }) });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(21));
    made.push(...madeHere);
    const link = m.attach(projectId, t.id, quiet);
    link.input(Buffer.from("ls\r"));
    assert.ok(await until(() => told.length === 2, 3000), "the first prompt, and done");
    told.length = 0;
    link.input(Buffer.from("x=$(sleep 7; touch end)\r"));
    others = [{ id: "9100@d", pid: 9100, startedAt: new Date().toISOString(), slack: 1000 }];          // the subshell, in the shell's group, from this line
    await delay(2500);
    link.input(Buffer.from("\r"));                                          // an Enter while it runs
    await delay(1800);
    assert.deepEqual(told, [true], "the subshell is still this line's work");
    others = [];
    assert.ok(await until(() => told.length === 2, 3000));
    await m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a run cut short is not used: stopped at its time limit or past its output limit; a plain non-zero exit with output is (lsof)", async () => {
  const { usable } = await import("../src/terminal/processes.ts");
  const failed = (more: object) => Object.assign(new Error("failed"), more);
  assert.equal(usable(null, ""), true);
  assert.equal(usable(failed({ code: 1 }), "p1\nn/x\n"), true, "lsof: one process could not be read, the rest listed");
  assert.equal(usable(failed({ code: 1 }), ""), false);
  assert.equal(usable(failed({ killed: true, signal: "SIGTERM", code: null }), "half a lis"), false, "its time limit");
  assert.equal(usable(failed({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }), "too much"), false, "its output limit");
});

test("a line typed before the first prompt: only what started before it is the settings' own; the rest may be the line's (later, not early)", async () => {
  const told: boolean[] = [];
  const made: Fake[] = [];
  let others: Array<{ id: string; pid: number; startedAt: string; slack: number }> = [];
  const { m, made: madeHere } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); }, listProcesses: shells(made), calmTickMs: 100,
    shellState: async () => ({ front: true, asleep: true, editing: true, others }) });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(22));
    made.push(...madeHere);
    others = [{ id: "9200@e", pid: 9200, startedAt: new Date(Date.now() - 30_000).toISOString(), slack: 1000 }];
    // Typed at once, before two looks have seen the first prompt; then something starts in the shell's group.
    m.attach(projectId, t.id, quiet).input(Buffer.from("x=$(sleep 7)\r"));
    await delay(20);
    others = [...others, { id: "9201@f", pid: 9201, startedAt: new Date().toISOString(), slack: 1000 }];
    await delay(1500);
    assert.deepEqual(told, [true], "what started after the line is not taken for the settings' own");
    others = others.slice(0, 1);                 // it ends; the settings' own stays
    assert.ok(await until(() => told.length === 2, 3000), JSON.stringify(told));
    await m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("an idle terminal: any key says at work (an answer to [yn] needs no Enter); the terminal's own reports and arrows do not", async () => {
  const { onlyReports } = await import("../src/terminal/manager.ts");
  for (const report of ["\u001b[I", "\u001b[O", "\u001b[12;40R", "\u001b[A", "\u001bOB", "\u001b]11;rgb:0000/0000/0000\u0007", "\u001b[<0;10;5M", "\u001b[I\u001b[O"]) assert.equal(onlyReports(report), true, JSON.stringify(report));
  for (const key of ["y", "q", "\u001b[Ay", "\u0003", "ls"]) assert.equal(onlyReports(key), false, JSON.stringify(key));
  assert.equal(onlyReports("\u001b[M !!\u001b[M\"##"), true, "mouse reports of the old kind");
  // Pasted, and nothing a terminal reports: told at once however long it is.
  const from = performance.now();
  for (const run of ["\u001b[M".repeat(50_000) + "x", "\u001b[M".repeat(44) + "x", "\u001b[A".repeat(50_000) + "x"]) assert.equal(onlyReports(run), false);
  assert.ok(performance.now() - from < 1_000, "a long run is read in one pass");
  const told: boolean[] = [];
  const made: Fake[] = [];
  const { m, made: madeHere } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); }, listProcesses: shells(made), calmTickMs: 100,
    shellState: async () => ({ front: true, asleep: true, editing: true, others: [] }) });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(23));
    made.push(...madeHere);
    const link = m.attach(projectId, t.id, quiet);
    await delay(500);
    for (const report of ["\u001b[I", "\u001b[12;40R", "\u001b[O"]) link.input(Buffer.from(report));
    await delay(300);
    assert.deepEqual(told, [], "the terminal's own reports are not the owner at work");
    link.input(Buffer.from("y"));
    await delay(50);
    assert.deepEqual(told, [true], "one key, no Enter");
    assert.deepEqual(madeHere[0]!.written.slice(-1), ["y"], "and it goes on to the shell");
    await m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("closed twice, or closed while its exited shell's processes are still being ended: done only once they are", async () => {
  for (const how of ["twice", "after exit"] as const) {
    const told: Array<[boolean, number]> = [];
    let ended = 0;
    const at = Date.now();
    const made: Fake[] = [];
    const { m, made: madeHere } = manager({ activity: async (_p, _s, _t, active) => { told.push([active, Date.now() - at]); }, listProcesses: shells(made), calmTickMs: 100,
      shellState: async () => ({ front: false, asleep: true, editing: false, others: [] }),
      endProcesses: async targets => { await delay(400); ended = Date.now() - at; return targets.length; } });
    const cwd = await folder();
    try {
      const t = await m.open(projectId, sessionId, "owner", cwd, opening(how === "twice" ? 24 : 25));
      made.push(...madeHere);
      m.attach(projectId, t.id, quiet).input(Buffer.from("npm run dev\r"));
      await delay(100);
      if (how === "twice") { const first = m.close(projectId, t.id, "closed"); await delay(50); await m.close(projectId, t.id, "closed").catch(() => {}); await first; }
      else { madeHere[0]!.exit(0); await delay(50); await m.close(projectId, t.id, "closed").catch(() => {}); }
      await delay(500);
      const done = told.find(([active]) => !active);
      assert.ok(done, `${how}: told done`);
      assert.ok(done![1] >= ended, `${how}: done at ${done![1]} ms, processes ended at ${ended} ms`);
    } finally { await m.stopAll(); await rm(cwd, { recursive: true, force: true }); }
  }
});
