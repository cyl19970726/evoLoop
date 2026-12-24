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
const opening = (n: number) => ({ operationId: `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`, cols: 80, rows: 24 });
const quiet = { sendBinary: () => {}, sendText: () => {}, close: () => {} };

type Fake = PtyProcess & { written: string[]; killed: number; process: string; exit(c: number): void };
function manager(more: Partial<ManagerDeps> = {}) {
  const made: Fake[] = [];
  let pid = 7000, id = 0;
  const spawn = () => {
    const exits: Array<(e: { exitCode: number }) => void> = [];
    const p = { pid: pid++, process: "zsh", written: [] as string[], killed: 0, _pty: "/dev/ttys900",
      onData: () => ({ dispose() {} }), onExit: (l: (e: { exitCode: number }) => void) => { exits.push(l); return { dispose() {} }; },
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

test("a line waits for the scene to hear the owner is at work; keys before and after it keep their order", async () => {
  const told: boolean[] = [];
  const { m, made } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); if (active) await delay(60); } });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(1));
    const link = m.attach(projectId, t.id, quiet);
    link.input(Buffer.from("npm run dev")); link.input(Buffer.from("\r")); link.input(Buffer.from("x"));
    await delay(20);
    assert.deepEqual(made[0]!.written, ["npm run dev"], "the line waits; what follows waits behind it");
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

test("the shell back in front for half a second: the scene hears the owner is done, once", async () => {
  const told: boolean[] = [];
  const { m, made } = manager({ activity: async (_p, _s, _t, active) => { told.push(active); } });
  const cwd = await folder();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, opening(4));
    const link = m.attach(projectId, t.id, quiet);
    made[0]!.process = "node";            // what the line started is in front
    link.input(Buffer.from("npm run dev\r"));
    await delay(CALM_MS + 400);
    assert.deepEqual(told, [true], "still at work while the program is in front");
    made[0]!.process = "zsh";             // back at the prompt
    await delay(CALM_MS + 400);
    assert.deepEqual(told, [true, false]);
    await m.stopAll();
    assert.deepEqual(told, [true, false]);
  } finally { await rm(cwd, { recursive: true, force: true }); }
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
  const { m, made } = manager({ listProcesses: async () => shellPid ? [
    { pid: shellPid, ppid: 1, startedAt: shellStart, tty: "ttys900", name: "zsh" },
    { pid: shellPid + 500, ppid: shellPid, startedAt: new Date(Date.now() + 1000).toISOString(), tty: "ttys900", name: "node" },
  ] : [] });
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
