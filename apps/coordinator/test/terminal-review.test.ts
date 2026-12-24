// The independent review of #893, its first four findings, each reproduced: a connection reset while the upgrade is being checked, a frame
// over 1 MB, a terminal's device reused by the next terminal, and output sent to a connection that does not read. Each crashed the service,
// killed the wrong processes or grew memory without end; here each must not.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { WebSocket } from "ws";
import type { TerminalRecord } from "@evoloop/adapter-postgres/terminal";
import type { GateDeps } from "../src/terminal/gate.ts";
import { TerminalManager, type ManagerDeps } from "../src/terminal/manager.ts";
import type { PtyProcess } from "../src/terminal/pty.ts";
import type { ProcessFact } from "../src/terminal/processes.ts";
import { attachTerminalUpgrades, registerTerminalRoutes } from "../src/terminal/routes.ts";

const projectId = "10000000-0000-4000-8000-000000000001", sessionId = "20000000-0000-4000-8000-000000000001", token = "o".repeat(32);
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A stand-in pseudo-terminal: a pid, a device, what it was written, and output on demand. */
function ptys(devices: string[] = []) {
  const made: Array<PtyProcess & { written: string[]; killed: number; emit(d: string): void; exit(c: number): void }> = [];
  let pid = 6000;
  const spawn = () => {
    const data: Array<(d: string) => void> = [], exits: Array<(e: { exitCode: number }) => void> = [];
    const p = { pid: pid++, process: "zsh", written: [] as string[], killed: 0, _pty: devices[made.length] ? `/dev/${devices[made.length]}` : undefined,
      onData: (l: (d: string) => void) => { data.push(l); return { dispose() {} }; }, onExit: (l: (e: { exitCode: number }) => void) => { exits.push(l); return { dispose() {} }; },
      write(d: string) { p.written.push(d); }, resize() {}, kill() { p.killed++; },
      emit(d: string) { for (const l of data) l(d); }, exit(c: number) { for (const l of exits) l({ exitCode: c }); } };
    made.push(p);
    return p;
  };
  return { made, spawn: spawn as never };
}
function manager(more: Partial<ManagerDeps> & { devices?: string[] } = {}) {
  const pty = ptys(more.devices);
  const rows = new Map<string, TerminalRecord>();
  let id = 0;
  const m = new TerminalManager({ pty: () => ({ spawn: pty.spawn }), host: "t", env: { SHELL: "/bin/zsh" }, now: () => new Date().toISOString(),
    ids: () => `30000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    listProcesses: async () => [], endProcesses: async targets => targets.length, stillAllowed: async () => null, onError: error => { throw error; },
    store: { claim: async row => { const record = { ...row, pid: null, processStartedAt: null, tty: null, openedAt: row.at, closedAt: null, closeReason: null, exitCode: null, processes: [] };
      rows.set(row.terminalId, record); return { record, created: true }; }, started: async () => {}, snapshot: async () => {}, close: async () => {},
      forSession: async () => [], leftOpen: async () => [] }, ...more });
  return { m, pty };
}
async function service(t: TestContext, m: TerminalManager, gateMore: Partial<GateDeps> = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const gate: GateDeps = { identities: async () => [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never, owner: async () => "owner",
    settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd }), canWrite: () => true, ...gateMore };
  const deps = { gate, manager: m, ports: { listeners: async () => [], cwdOf: async () => null, denied: () => new Set<number>() }, log: () => {} };
  const app = Fastify();
  app.decorateRequest("principal", null);
  registerTerminalRoutes(app, deps);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const detach = attachTerminalUpgrades(app.server, deps);
  t.after(async () => { detach(); await app.close(); });
  return { port: (app.server.address() as { port: number }).port, cwd };
}

test("review 1: a connection reset while its upgrade is still being checked does not take the service down", async t => {
  const { m } = manager();
  // The check is asynchronous (the identity file is read): slow it, and reset in between, with and without a token.
  const { port } = await service(t, m, { identities: async () => { await delay(150); return [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never; },
    settings: async () => ({ terminal: false }) });
  for (const authorization of ["", `Authorization: Bearer ${token}\r\n`]) {
    const socket = connect({ host: "127.0.0.1", port });
    await new Promise(r => socket.once("connect", r));
    socket.write(`GET /api/projects/${projectId}/sessions/${sessionId}/terminals/30000000-0000-4000-8000-000000000001/io HTTP/1.1\r\nHost: 127.0.0.1\r\n`
      + `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${authorization}\r\n`);
    await delay(20);
    socket.resetAndDestroy();
  }
  await delay(400);
  // Still serving: a normal request is answered.
  const again = await fetch(`http://127.0.0.1:${port}/api/projects/${projectId}/sessions/${sessionId}/terminals`);
  assert.ok(again.status >= 200, "the service is still there");
});

test("review 2: a frame over 1 MB closes that connection, not the service; a large paste sent in frames arrives whole", async t => {
  const { m, pty } = manager();
  const { port, cwd } = await service(t, m);
  const terminal = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000001", cols: 80, rows: 24 });
  const url = `ws://127.0.0.1:${port}/api/projects/${projectId}/sessions/${sessionId}/terminals/${terminal.id}/io`;
  const big = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
  await new Promise(r => big.once("open", r));
  big.on("error", () => {});
  const closed = new Promise<number>(r => big.once("close", code => r(code)));
  big.send(Buffer.alloc(2 * 1024 * 1024, 0x61), { binary: true });
  assert.equal(await closed, 1009, "message too big: that connection only");
  // The paste the client splits into frames (64 KB each) arrives whole.
  const paste = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
  await new Promise(r => paste.once("open", r));
  const text = "粘".repeat(700_000);   // 2.1 MB of UTF-8, a character split across frames
  const bytes = Buffer.from(text, "utf8");
  for (let at = 0; at < bytes.length; at += 64 * 1024) paste.send(bytes.subarray(at, at + 64 * 1024), { binary: true });
  const until = Date.now() + 5000;
  while (pty.made[0]!.written.join("").length < text.length && Date.now() < until) await delay(20);
  assert.equal(pty.made[0]!.written.join(""), text);
  paste.close();
});

test("review 3: a terminal that exited does not end the processes of the next terminal on the same device, nor kill a reused pid", async () => {
  let all: ProcessFact[] = [];
  const ended: number[] = [];
  const { m, pty } = manager({ devices: ["ttys009", "ttys009"], listProcesses: async () => all,
    endProcesses: async targets => { ended.push(...targets.map(x => x.pid)); return targets.length; } });
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  try {
    const at = new Date().toISOString();
    all = [{ pid: 6000, ppid: 1, startedAt: at, tty: "ttys009" }];
    const first = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000001", cols: 80, rows: 24 });
    // The first terminal's shell exits (the owner typed exit); it stays listed with its exit code.
    all = [];
    pty.made[0]!.exit(0);
    await delay(20);
    ended.length = 0;
    // The next terminal gets the same device, and pid 6000 goes to someone else.
    await delay(1600);
    const later = new Date().toISOString();
    all = [{ pid: 6001, ppid: 1, startedAt: later, tty: "ttys009" }, { pid: 6002, ppid: 6001, startedAt: later, tty: "ttys009" }, { pid: 6000, ppid: 1, startedAt: later, tty: null }];
    await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000002", cols: 80, rows: 24 });
    await m.close(projectId, first.id, "closed");
    assert.deepEqual(ended, [], "the next terminal's processes are not the first one's");
    assert.equal(pty.made[0]!.killed, 0, "pid 6000 belongs to someone else now: not signalled");
    await m.closeSession(projectId, sessionId, "session_ended");
    assert.deepEqual(ended.sort(), [6001, 6002], "the next terminal's own, when it is the one ended");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("review 4: a connection that does not read is let go once its backlog is too large, and its output is still there to replay", async t => {
  const { m, pty } = manager();
  const { port, cwd } = await service(t, m);
  const terminal = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000001", cols: 80, rows: 24 });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/projects/${projectId}/sessions/${sessionId}/terminals/${terminal.id}/io`, { headers: { authorization: `Bearer ${token}` } });
  await new Promise(r => ws.once("open", r));
  const closed = new Promise<number>(r => ws.once("close", code => r(code)));
  // The laptop sleeps: nothing is read. A large log keeps coming.
  (ws as unknown as { _socket: { pause(): void } })._socket.pause();
  const chunk = "y".repeat(64 * 1024);
  for (let i = 0; i < 1024; i++) { pty.made[0]!.emit(chunk); if (i % 64 === 0) await delay(1); }
  (ws as unknown as { _socket: { resume(): void } })._socket.resume();
  assert.equal(await Promise.race([closed, delay(5000).then(() => -1)]), 4408, "let go, not buffered without end");
  // Connecting again replays the last 256 KB, with the line saying older output was let go.
  const again = new WebSocket(`ws://127.0.0.1:${port}/api/projects/${projectId}/sessions/${sessionId}/terminals/${terminal.id}/io`, { headers: { authorization: `Bearer ${token}` } });
  let got = 0;
  again.on("message", (data, binary) => { if (binary) got += (data as Buffer).length; });
  await new Promise(r => again.once("open", r));
  await delay(300);
  assert.ok(got > 200 * 1024 && got < 300 * 1024, `replayed ${got}`);
  again.close();
});

test("review 5: the HTTP routes refuse a web page, and a token taken out of the identity file stops working at once", async t => {
  const { m } = manager();
  let current = token;
  const direct = Fastify();
  direct.setErrorHandler((error, _request, reply) => reply.code((error as { code?: string }).code === "FORBIDDEN" ? 403 : 409).send({ code: (error as { code?: string }).code }));
  direct.decorateRequest("principal", null);
  direct.addHook("onRequest", async request => { request.principal = { actorId: "owner", projectIds: [projectId], permissions: ["task"] } as never; });
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  registerTerminalRoutes(direct, { gate: { identities: async () => [{ token: current, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never,
    owner: async () => "owner", settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd }), canWrite: () => true },
    manager: m, ports: { listeners: async () => [], cwdOf: async () => null, denied: () => new Set() }, log: () => {} });
  const get = (headers: Record<string, string>) => direct.inject({ method: "GET", url: `/api/projects/${projectId}/sessions/${sessionId}/terminals`, headers }).then(r => r.statusCode);
  assert.equal(await get({ authorization: `Bearer ${token}` }), 200);
  assert.equal(await get({ authorization: `Bearer ${token}`, origin: "http://localhost:5173" }), 403, "a web page");
  current = "n".repeat(32);   // the owner's token taken out of the identity file
  assert.equal(await get({ authorization: `Bearer ${token}` }), 403, "the old token no longer works");
});

test("review 6: port lookups are shared by the connections asking at once; the look after connecting is never answered from before it", async () => {
  const { sharedLooks } = await import("../src/terminal/tunnel.ts");
  let runs = 0;
  const look = sharedLooks(async (port: number) => { runs++; await delay(30); return [port]; });
  const since = Date.now() - 1000;
  await Promise.all(Array.from({ length: 10 }, () => look(5173, since)));
  assert.equal(runs, 1, "ten connections, one lookup");
  await delay(5);
  const connectedAt = Date.now();
  await look(5173, connectedAt);
  assert.equal(runs, 2, "the look after connecting is a new one");
  await Promise.all(Array.from({ length: 5 }, () => look(5173, connectedAt)));
  assert.equal(runs, 2, "and is shared by the others that connected before it started");
});

test("review 6: a Session's preview connections are capped per identity", async t => {
  const { createServer } = await import("node:net");
  const { MAX_TUNNELS } = await import("../src/terminal/routes.ts");
  const echo = createServer(socket => socket.pipe(socket));
  await new Promise<void>(r => echo.listen(0, "127.0.0.1", () => r()));
  t.after(() => echo.close());
  const echoPort = (echo.address() as { port: number }).port;
  const { m } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const gate: GateDeps = { identities: async () => [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never, owner: async () => "owner",
    settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd }), canWrite: () => true };
  const { realpath } = await import("node:fs/promises");
  const real = await realpath(cwd);
  const deps = { gate, manager: m, ports: { listeners: async () => [process.pid], cwdOf: async () => real, denied: () => new Set<number>() }, log: () => {} };
  const app = Fastify();
  await app.listen({ host: "127.0.0.1", port: 0 });
  const detach = attachTerminalUpgrades(app.server, deps);
  t.after(async () => { detach(); await app.close(); });
  const url = `ws://127.0.0.1:${(app.server.address() as { port: number }).port}/api/projects/${projectId}/sessions/${sessionId}/scene/ports/${echoPort}/tunnel`;
  const open: WebSocket[] = [];
  for (let i = 0; i < MAX_TUNNELS; i++) {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("unexpected-response", (_q, res) => reject(new Error(`refused ${res.statusCode}`))); });
    open.push(ws);
  }
  const over = await new Promise<number>(resolve => {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
    ws.once("unexpected-response", (_q, res) => resolve(res.statusCode ?? 0));
    ws.once("open", () => { ws.close(); resolve(101); });
  });
  assert.equal(over, 409);
  for (const ws of open) ws.close();
  await delay(200);
  const again = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
  await new Promise(r => again.once("open", r));
  again.close();
});

test("review 7: several opens sent together never pass 8; an exited terminal keeps only a little and is let go an hour later", async () => {
  const { m, pty } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  try {
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) =>
      m.open(projectId, sessionId, "owner", cwd, { operationId: `40000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, cols: 80, rows: 24 })));
    assert.deepEqual([results.filter(r => r.status === "fulfilled").length, results.filter(r => r.status === "rejected").length], [8, 2]);
    assert.equal(pty.made.length, 8);
    const first = (results[0] as PromiseFulfilledResult<{ id: string }>).value;
    for (let i = 0; i < 20; i++) pty.made[0]!.emit("z".repeat(10 * 1024));
    pty.made[0]!.exit(0);
    await delay(20);
    const attached: Buffer[] = [];
    const link = m.attach(projectId, first.id, { sendBinary: d => attached.push(d), sendText: () => {}, close: () => {} });
    assert.ok(Buffer.concat(attached).length <= 16 * 1024 + 64, "an exited terminal keeps 16 KB");
    link.detach();
    const real = Date.now;
    try { Date.now = () => real() + 61 * 60_000; await m.sweep(); } finally { Date.now = real; }
    assert.ok(!(await m.list(projectId, sessionId)).some(t => t.id === first.id && t.state === "exited"), "let go an hour after it exited");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("review 8: start times read the same whatever zone the service runs in", async () => {
  const { listProcesses, startTimeOf } = await import("../src/terminal/processes.ts");
  assert.equal(startTimeOf("Thu", "Dec", "24", "08:01:10", "2026"), "2026-12-24T08:01:10.000Z");
  const before = process.env.TZ;
  process.env.TZ = "Pacific/Kiritimati";   // +14: far from any machine's own zone
  try {
    const me = (await listProcesses()).find(p => p.pid === process.pid)!;
    const startedAt = Date.now() - process.uptime() * 1000;
    assert.ok(Math.abs(Date.parse(me.startedAt) - startedAt) < 3000, `${me.startedAt} vs ${new Date(startedAt).toISOString()}`);
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
});

test("a working directory with Chinese in its path: lsof's answer matches it, so the Session's own port is passed through", async t => {
  const { spawn } = await import("node:child_process");
  const { mkdir, realpath } = await import("node:fs/promises");
  const { portListeners, processCwd } = await import("../src/terminal/processes.ts");
  const { checkPort, realPortDeps } = await import("../src/terminal/tunnel.ts");
  const root = await mkdtemp(join(tmpdir(), "term-中文-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const work = join(root, "登录页 修复");
  await mkdir(work);
  // A dev server started in that directory.
  const child = spawn(process.execPath, ["-e", "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))"], { cwd: work, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  const port = await new Promise<number>(resolve => child.stdout!.once("data", d => resolve(Number(String(d).trim()))));
  assert.deepEqual(await portListeners(port), [child.pid]);
  assert.equal(await processCwd(child.pid!), await realpath(work), "the path as it is, not \\xe5… escapes");
  assert.deepEqual(await checkPort(realPortDeps(() => new Set()), work, port), { pids: [child.pid] });
});

test("second review 1: a client that gives up while its port is being looked at gives its preview slot back", async t => {
  const { MAX_TUNNELS } = await import("../src/terminal/routes.ts");
  const { realpath } = await import("node:fs/promises");
  const { createServer } = await import("node:net");
  const echo = createServer(socket => socket.pipe(socket));
  await new Promise<void>(r => echo.listen(0, "127.0.0.1", () => r()));
  t.after(() => echo.close());
  const echoPort = (echo.address() as { port: number }).port;
  const { m } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const real = await realpath(cwd);
  const gate: GateDeps = { identities: async () => [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never, owner: async () => "owner",
    settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd }), canWrite: () => true };
  // The port lookup is slow (lsof): the client gives up (a refresh, a closed page) before it is done.
  const deps = { gate, manager: m, ports: { listeners: async () => { await delay(80); return [process.pid]; }, cwdOf: async () => real, denied: () => new Set<number>() }, log: () => {} };
  const app = Fastify();
  await app.listen({ host: "127.0.0.1", port: 0 });
  const detach = attachTerminalUpgrades(app.server, deps);
  t.after(async () => { detach(); await app.close(); });
  const url = `ws://127.0.0.1:${(app.server.address() as { port: number }).port}/api/projects/${projectId}/sessions/${sessionId}/scene/ports/${echoPort}/tunnel`;
  for (let i = 0; i < MAX_TUNNELS + 6; i++) {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
    ws.on("error", () => {});
    await delay(10);
    ws.terminate();
  }
  await delay(400);
  const status = await new Promise<number>(resolve => {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
    ws.once("open", () => { ws.close(); resolve(101); });
    ws.once("unexpected-response", (_q, res) => resolve(res.statusCode ?? 0));
  });
  assert.equal(status, 101, "the preview still connects: no slot was kept by a client that left");
});

test("second review 4: once connected, the IPv4 socket keeps no fallback that would open another connection over IPv6 on a reset", async t => {
  const { openPort } = await import("../src/terminal/tunnel.ts");
  const { createServer } = await import("node:net");
  const { realpath } = await import("node:fs/promises");
  const server = createServer(() => {});
  await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const cwd = await realpath(process.cwd());
  const socket = await openPort({ listeners: async () => [process.pid], cwdOf: async () => cwd, denied: () => new Set() }, cwd, port, [process.pid]);
  assert.ok(!("status" in socket));
  assert.equal((socket as import("node:net").Socket).listenerCount("error"), 1, "only its own error handler, no fallback left on it");
  (socket as import("node:net").Socket).destroy();
});

test("second review 5: when ps fails, closing a terminal still signals its shell (through the terminal's own handle)", async () => {
  const { m, pty } = manager({ listProcesses: async () => { throw new Error("ps: timed out"); } });
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000001", cols: 80, rows: 24 });
    await m.close(projectId, t.id, "closed");
    assert.equal(pty.made[0]!.killed, 1);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("third review A: a client reset while its permission is still being checked never takes a preview slot", async t => {
  const { MAX_TUNNELS } = await import("../src/terminal/routes.ts");
  const { realpath } = await import("node:fs/promises");
  const { createServer } = await import("node:net");
  const echo = createServer(socket => socket.pipe(socket));
  await new Promise<void>(r => echo.listen(0, "127.0.0.1", () => r()));
  t.after(() => echo.close());
  const echoPort = (echo.address() as { port: number }).port;
  const { m } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const real = await realpath(cwd);
  // The permission check is slow (the identity file is read): the client resets (RST) before it is done.
  const gate: GateDeps = { identities: async () => { await delay(60); return [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never; },
    owner: async () => "owner", settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd }), canWrite: () => true };
  const deps = { gate, manager: m, ports: { listeners: async () => [process.pid], cwdOf: async () => real, denied: () => new Set<number>() }, log: () => {} };
  const app = Fastify();
  await app.listen({ host: "127.0.0.1", port: 0 });
  const detach = attachTerminalUpgrades(app.server, deps);
  t.after(async () => { detach(); await app.close(); });
  const port = (app.server.address() as { port: number }).port;
  const path = `/api/projects/${projectId}/sessions/${sessionId}/scene/ports/${echoPort}/tunnel`;
  for (let i = 0; i < MAX_TUNNELS + 6; i++) {
    const socket = connect({ host: "127.0.0.1", port });
    await new Promise(r => socket.once("connect", r));
    socket.on("error", () => {});
    socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n`
      + `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nAuthorization: Bearer ${token}\r\n\r\n`);
    await delay(10);
    socket.resetAndDestroy();
  }
  await delay(300);
  const status = await new Promise<number>(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${token}` } });
    ws.once("open", () => { ws.close(); resolve(101); });
    ws.once("unexpected-response", (_q, res) => resolve(res.statusCode ?? 0));
  });
  assert.equal(status, 101, "no slot kept by a client reset before it was allowed");
});

test("heartbeat: a client's ping is answered; a connection silent past the limit is let go, one that answers pings is kept", async t => {
  const { m } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-review-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const gate: GateDeps = { identities: async () => [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never, owner: async () => "owner",
    settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd }), canWrite: () => true };
  const app = Fastify();
  await app.listen({ host: "127.0.0.1", port: 0 });
  const detach = attachTerminalUpgrades(app.server, { gate, manager: m, ports: { listeners: async () => [], cwdOf: async () => null, denied: () => new Set<number>() }, log: () => {},
    heartbeat: { everyMs: 50, silentMs: 300 } });
  t.after(async () => { detach(); await m.stopAll(); await app.close(); });
  const opened = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000301", cols: 80, rows: 24 });
  const url = `ws://127.0.0.1:${(app.server.address() as { port: number }).port}/api/projects/${projectId}/sessions/${sessionId}/terminals/${opened.id}/io`;
  const connectTo = (autoPong: boolean) => new Promise<{ ws: WebSocket; texts: unknown[]; closed: Promise<number> }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` }, autoPong });
    const texts: unknown[] = [];
    ws.on("message", (d, binary) => { if (!binary) texts.push(JSON.parse(d.toString())); });
    const closed = new Promise<number>(r => ws.once("close", code => r(code)));
    ws.once("open", () => resolve({ ws, texts, closed }));
    ws.once("error", reject);
  });
  // The machine the service runs on sleeps (here: nothing runs for longer than the limit): on waking, it pings before it judges.
  const sleeper = await connectTo(true);
  const until = Date.now() + 800;
  while (Date.now() < until) { /* asleep */ }
  await delay(400);
  assert.equal(sleeper.ws.readyState, WebSocket.OPEN, "kept: it answered the ping sent on waking");
  sleeper.ws.close();
  await sleeper.closed;
  const answering = await connectTo(true);
  answering.ws.send(JSON.stringify({ type: "ping", id: "beat-1" }));
  await delay(700);
  assert.ok(answering.texts.some(f => JSON.stringify(f) === JSON.stringify({ type: "pong", id: "beat-1" })), "the ping is answered");
  assert.equal(answering.ws.readyState, WebSocket.OPEN, "answering protocol pings keeps it, with nothing else said for longer than the limit");
  answering.ws.close();
  await answering.closed;
  const silent = await connectTo(false);
  const at = Date.now();
  const code = await Promise.race([silent.closed, delay(3000).then(() => -1)]);
  assert.notEqual(code, -1, "the silent connection was let go");
  assert.ok(Date.now() - at < 1500, `let go after ${Date.now() - at} ms`);
});
