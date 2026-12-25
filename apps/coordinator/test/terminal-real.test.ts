// A real pseudo-terminal and real WebSockets (skipped where node-pty did not install): Chinese, Ctrl-C, a re-run's exit code; a server left
// running in the background is gone, and its port free, once the terminal is closed; and over the wire, who gets in and the tunnel.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { WebSocket } from "ws";
import type { TerminalRecord } from "@evoloop/adapter-postgres/terminal";
import type { GateDeps } from "../src/terminal/gate.ts";
import { TerminalManager, type ManagerDeps, type Attachment } from "../src/terminal/manager.ts";
import { loadPty } from "../src/terminal/pty.ts";
import { endProcesses, listProcesses } from "../src/terminal/processes.ts";
import { attachTerminalUpgrades, registerTerminalRoutes } from "../src/terminal/routes.ts";
import { realPortDeps } from "../src/terminal/tunnel.ts";

const pty = loadPty();
const skip = "problem" in pty ? pty.problem : false;
const projectId = "10000000-0000-4000-8000-000000000001", sessionId = "20000000-0000-4000-8000-000000000001", token = "o".repeat(32);

function realManager(activity?: ManagerDeps["activity"], env: NodeJS.ProcessEnv = process.env) {
  const rows = new Map<string, TerminalRecord>();
  let id = 0;
  return new TerminalManager({ ...(activity ? { activity } : {}), pty: loadPty, host: "test", env, now: () => new Date().toISOString(),
    ids: () => `30000000-0000-4000-8000-${String(++id).padStart(12, "0")}`, listProcesses: () => listProcesses(), endProcesses: targets => endProcesses(targets, 3000),
    stillAllowed: async () => null, onError: error => { throw error; },
    store: {
      claim: async row => { const record = { ...row, pid: null, processStartedAt: null, tty: null, openedAt: row.at, closedAt: null, closeReason: null, exitCode: null, processes: [] };
        rows.set(row.terminalId, record); return { record, created: true }; },
      started: async () => {}, snapshot: async () => {}, close: async () => {}, forSession: async () => [], leftOpen: async () => [],
    } });
}
const collect = () => { const got = { out: "", text: [] as unknown[] }; const a: Attachment = { sendBinary: d => { got.out += d.toString("utf8"); }, sendText: f => got.text.push(f), close: () => {} }; return { a, got }; };
const until = async (what: () => boolean, ms = 15000) => { const end = Date.now() + ms; while (!what() && Date.now() < end) await new Promise(r => setTimeout(r, 50)); return what(); };
const listening = (port: number) => new Promise<boolean>(resolve => { const s = connect({ host: "127.0.0.1", port }); s.once("connect", () => { s.destroy(); resolve(true); }); s.once("error", () => resolve(false)); });
const freePort = () => new Promise<number>(resolve => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });

test("a real terminal: Chinese, Ctrl-C, a re-run's exit code; a background server is ended with it and its port freed", { skip }, async () => {
  const m = realManager(), cwd = await mkdtemp(join(tmpdir(), "term-real-"));
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000001", cols: 100, rows: 30 });
    const { a, got } = collect();
    const link = m.attach(projectId, t.id, a);
    link.input(Buffer.from("printf '中文-%s\\n' ok\r"));
    assert.ok(await until(() => got.out.includes("中文-ok")), got.out.slice(-300));
    link.input(Buffer.from("sleep 100\r"));
    await new Promise(r => setTimeout(r, 300));
    link.input(Buffer.from([3]));   // Ctrl-C
    link.input(Buffer.from("echo after-$((40+2))\r"));
    assert.ok(await until(() => got.out.includes("after-42")), "Ctrl-C stopped sleep and the shell goes on");
    // A server in the background (its own process group), then the terminal closed: the port must be free.
    const port = await freePort();
    link.input(Buffer.from(`${JSON.stringify(process.execPath)} -e "require('net').createServer().listen(${port},'127.0.0.1')" &\r`));
    assert.ok(await until(() => false, 0) || await (async () => { for (let i = 0; i < 100; i++) { if (await listening(port)) return true; await new Promise(r => setTimeout(r, 100)); } return false; })(), "the server is up");
    await m.close(projectId, t.id, "closed");
    let free = false;
    for (let i = 0; i < 50 && !free; i++) { free = !(await listening(port)); if (!free) await new Promise(r => setTimeout(r, 100)); }
    assert.ok(free, "the background server was ended with its terminal");
    // A re-run: the command runs, its exit code comes from the marker, and the terminal stays for typing.
    const r = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000002", cols: 100, rows: 30, command: "printf 'run-%s\\n' ok; false" });
    const run = collect();
    const rlink = m.attach(projectId, r.id, run.a);
    assert.ok(await until(() => run.got.text.some(f => (f as { type: string }).type === "commandExit")), run.got.out.slice(-300));
    assert.deepEqual(run.got.text.find(f => (f as { type: string }).type === "commandExit"), { type: "commandExit", code: 1 });
    assert.ok(run.got.out.includes("run-ok") && run.got.out.includes("退出码 1"));
    rlink.input(Buffer.from("echo still-$((1+1))\r"));
    assert.ok(await until(() => run.got.out.includes("still-2")), "the terminal is still there for typing");
    await m.stopAll();
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("over the wire: a web page, a wrong Host, no token are refused before the upgrade; the owner's terminal and a tunnel to a port of the Session work", { skip }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), "term-wire-"));
  const app = Fastify();
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = request.headers.authorization === `Bearer ${token}` ? { actorId: "owner", projectIds: [projectId], permissions: ["task"] } as never : null; });
  const m = realManager();
  let port = 0, sessionCwd = cwd;
  const gate: GateDeps = { identities: async () => [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task"] }] as never, owner: async () => "owner",
    settings: async () => ({ terminal: true }), ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd: sessionCwd }), canWrite: () => true };
  const deps = { gate, manager: m, ports: realPortDeps(() => new Set([port])), log: () => {} };
  registerTerminalRoutes(app, deps);
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as { port: number }).port;
  const detach = attachTerminalUpgrades(app.server, deps);
  const base = `ws://127.0.0.1:${port}/api/projects/${projectId}/sessions/${sessionId}`;
  const status = (path: string, headers: Record<string, string>) => new Promise<number>(resolve => {
    const ws = new WebSocket(`${base}${path}`, { headers });
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("open", () => { ws.close(); resolve(101); });
    ws.once("error", () => {});
  });
  let echo: Server | null = null;
  try {
    const opened = await app.inject({ method: "POST", url: `/api/projects/${projectId}/sessions/${sessionId}/terminals`, headers: { authorization: `Bearer ${token}` },
      payload: { operationId: "40000000-0000-4000-8000-000000000009", cols: 80, rows: 24 } });
    assert.equal(opened.statusCode, 200, opened.body);
    const id = opened.json().id as string;
    assert.equal(await status(`/terminals/${id}/io`, { authorization: `Bearer ${token}`, origin: `http://127.0.0.1:${port}` }), 403, "a web page, even one of this machine");
    assert.equal(await status(`/terminals/${id}/io`, {}), 401, "no Origin and no token: refused");
    assert.equal(await status(`/terminals/30000000-0000-4000-8000-0000000000ff/io`, { authorization: `Bearer ${token}` }), 404);
    // The owner's terminal: ready, then what the shell prints.
    const ws = new WebSocket(`${base}/terminals/${id}/io`, { headers: { authorization: `Bearer ${token}` } });
    let out = "", ready = false;
    ws.on("message", (data, binary) => { if (binary) out += data.toString(); else if (JSON.parse(data.toString()).type === "ready") ready = true; });
    await new Promise(r => ws.once("open", r));
    ws.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
    ws.send(Buffer.from("echo wire-$((6*7))\r"), { binary: true });
    assert.ok(await until(() => ready && out.includes("wire-42")), out.slice(-200));
    ws.close();
    // The tunnel: a dev server started in the Session's directory passes bytes; the same port for another directory does not.
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, ["-e", "const s=require('net').createServer(c=>c.pipe(c)).listen(0,'127.0.0.1',()=>console.log(s.address().port))"],
      { cwd, stdio: ["ignore", "pipe", "inherit"] });
    try {
      // A child that fails to start fails the test at once, not at its time limit.
      const childPort = await new Promise<number>((resolve, reject) => {
        child.stdout!.once("data", d => resolve(Number(String(d).trim())));
        child.once("error", reject);
        child.once("exit", code => reject(new Error(`the dev server exited before listening (${code})`)));
      });
      sessionCwd = await realpath(cwd);
      const tunnel = new WebSocket(`${base}/scene/ports/${childPort}/tunnel`, { headers: { authorization: `Bearer ${token}` } });
      let back = "";
      tunnel.on("message", data => { back += data.toString(); });
      await new Promise(r => tunnel.once("open", r));
      tunnel.send(Buffer.from("ping-through"), { binary: true });
      assert.ok(await until(() => back === "ping-through"), back);
      tunnel.close();
      sessionCwd = await realpath(process.cwd());
      assert.equal(await status(`/scene/ports/${childPort}/tunnel`, { authorization: `Bearer ${token}` }), 403, "not a port of this Session's directory");
    } finally { child.kill(); }
    // A Session working in the directory the service runs in: a port the service itself listens on is never passed through, though it is
    // not in the denied list and its directory is the Session's.
    echo = createServer(socket => socket.pipe(socket));
    await new Promise<void>(r => echo!.listen(0, "127.0.0.1", () => r()));
    const echoPort = (echo.address() as { port: number }).port;
    sessionCwd = await realpath(process.cwd());
    assert.equal(await status(`/scene/ports/${echoPort}/tunnel`, { authorization: `Bearer ${token}` }), 403, "the service itself, in its own directory");
    sessionCwd = cwd;
    assert.equal(await status(`/scene/ports/${port}/tunnel`, { authorization: `Bearer ${token}` }), 403, "the service's own port");
  } finally {
    echo?.close(); await m.stopAll(); detach(); await app.close(); await rm(cwd, { recursive: true, force: true });
  }
});

test("a job that ignores SIGHUP (nohup, disowned) is ended both when the terminal is closed and when its shell exits; its port freed", { skip }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), "term-nohup-"));
  try {
    for (const how of ["close", "exit"] as const) {
      const m = realManager();
      const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: `40000000-0000-4000-8000-00000000010${how === "close" ? 1 : 2}`, cols: 100, rows: 30 });
      const { a } = collect();
      const link = m.attach(projectId, t.id, a);
      const port = await freePort();
      link.input(Buffer.from(`nohup ${JSON.stringify(process.execPath)} -e "process.on('SIGHUP',()=>{});require('net').createServer().listen(${port},'127.0.0.1')" >/dev/null 2>&1 & disown\r`));
      let up = false;
      for (let i = 0; i < 100 && !up; i++) { up = await listening(port); if (!up) await new Promise(r => setTimeout(r, 100)); }
      assert.ok(up, "the server is up");
      if (how === "close") await m.close(projectId, t.id, "closed");
      else { link.input(Buffer.from("exit\r")); await until(() => m.openTerminals(projectId, sessionId).length === 0); await new Promise(r => setTimeout(r, 200)); }
      let free = false;
      for (let i = 0; i < 80 && !free; i++) { free = !(await listening(port)); if (!free) await new Promise(r => setTimeout(r, 100)); }
      assert.ok(free, `after ${how}: the job that ignores SIGHUP was ended too`);
      await m.stopAll();
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("100 terminals opened and closed: this process holds no more terminal masters than before (node-pty 1.1.0 kept one each)", { skip }, async () => {
  const { execFileSync } = await import("node:child_process");
  const { readdir, readlink } = await import("node:fs/promises");
  // This process's own open /dev/ptmx (the master side of each terminal): exact, unlike the whole machine's devices, which other programs
  // open and close all the time.
  const masters = async () => {
    if (process.platform === "linux") {
      const links = await Promise.all((await readdir("/proc/self/fd")).map(fd => readlink(`/proc/self/fd/${fd}`).catch(() => "")));
      return links.filter(l => /\/dev\/(pts\/)?ptmx$/.test(l)).length;
    }
    return execFileSync("lsof", ["-n", "-P", "-p", String(process.pid), "-Fn"]).toString().split("\n").filter(l => l === "n/dev/ptmx").length;
  };
  const machine = () => process.platform === "darwin" ? Number(execFileSync("sh", ["-c", "ls /dev/ttys* 2>/dev/null | wc -l"]).toString().trim()) : 0;
  const m = realManager(), cwd = await mkdtemp(join(tmpdir(), "term-leak-"));
  try {
    const before = await masters(), machineBefore = machine();
    for (let i = 0; i < 100; i++) {
      const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: `40000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`, cols: 80, rows: 24 });
      await m.close(projectId, t.id, "closed");
    }
    await new Promise(r => setTimeout(r, 500));
    const after = await masters();
    assert.equal(after, before, `this process held ${before} terminal masters before, ${after} after 100 terminals`);
    // The whole machine's count moves by itself; only a difference of dozens says something.
    assert.ok(machine() - machineBefore < 30, `the machine's terminal devices: ${machineBefore} before, ${machine()} after`);
  } finally { await m.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});

test("third review B: a nohup job, then `exit` at once (before any periodic look): the holding sh keeps it on the device until it is ended; its port freed", { skip }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), "term-nohup-quick-"));
  const m = realManager();
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000201", cols: 100, rows: 30 });
    const link = m.attach(projectId, t.id, collect().a);
    const port = await freePort();
    link.input(Buffer.from(`nohup ${JSON.stringify(process.execPath)} -e "process.on('SIGHUP',()=>{});require('net').createServer().listen(${port},'127.0.0.1')" >/dev/null 2>&1 & disown\r`));
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { up = await listening(port); if (!up) await new Promise(r => setTimeout(r, 50)); }
    assert.ok(up, "the server is up");
    link.input(Buffer.from("exit\r"));
    await until(() => m.openTerminals(projectId, sessionId).length === 0);
    let free = false;
    for (let i = 0; i < 80 && !free; i++) { free = !(await listening(port)); if (!free) await new Promise(r => setTimeout(r, 100)); }
    assert.ok(free, "the job was ended with its shell");
  } finally { await m.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});


test("the scene with a real shell: at work while a command runs in front (a sleep, a re-run under zsh -c), done once the prompt is back", { skip }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), "term-calm-"));
  const told: boolean[] = [];
  const m = realManager(async (_p, _s, _t, active) => { told.push(active); });
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000401", cols: 100, rows: 30 });
    const link = m.attach(projectId, t.id, collect().a);
    await new Promise(r => setTimeout(r, 1500));     // the login shell is up
    link.input(Buffer.from("sleep 2\r"));
    await new Promise(r => setTimeout(r, 1500));
    assert.deepEqual(told, [true], "sleep is in front: still at work");
    await until(() => told.length === 2, 6000);
    assert.deepEqual(told, [true, false]);
    told.length = 0;
    await m.open(projectId, sessionId, "owner", cwd, { operationId: "40000000-0000-4000-8000-000000000402", cols: 100, rows: 30, command: "sleep 2" });
    await new Promise(r => setTimeout(r, 1500));
    assert.deepEqual(told, [true], "the re-run has not finished");
    await until(() => told.length === 2, 12000);
    assert.deepEqual(told, [true, false]);
  } finally { await m.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});

test("Ctrl-C (and Ctrl-\\) during a re-run stops the command only (a shell loop too): exit code 130 (131) reported, the terminal stays for typing", { skip }, async () => {
  const m = realManager(), cwd = await mkdtemp(join(tmpdir(), "term-int-"));
  try {
    // A program, and a loop the shell runs itself (only builtins): both stop.
    for (const [key, code, n, command] of [[3, 130, 1, "sleep 30"], [28, 131, 2, "sleep 30"], [3, 130, 3, "while :; do :; done"]] as const) {
      const r = await m.open(projectId, sessionId, "owner", cwd, { operationId: `40000000-0000-4000-8000-00000000050${n}`, cols: 100, rows: 30, command });
      const run = collect();
      const link = m.attach(projectId, r.id, run.a);
      await new Promise(res => setTimeout(res, 1500));
      link.input(Buffer.from([key]));
      assert.ok(await until(() => run.got.text.some(f => (f as { type: string }).type === "commandExit"), 8000), `no exit code; ${JSON.stringify(run.got.text)} ${run.got.out.slice(-200)}`);
      assert.deepEqual(run.got.text.find(f => (f as { type: string }).type === "commandExit"), { type: "commandExit", code });
      assert.ok(!run.got.text.some(f => (f as { type: string }).type === "exit"), "the terminal did not end");
      link.input(Buffer.from("echo still-$((2+3))\r"));
      assert.ok(await until(() => run.got.out.includes("still-5")), "still there for typing");
    }
  } finally { await m.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});

test("a shell killed with kill -9 (plain, or a re-run's): its exit is told, and none of the launch script reaches the page", { skip }, async () => {
  const { execFileSync } = await import("node:child_process");
  const cwd = await mkdtemp(join(tmpdir(), "term-kill9-"));
  const m = realManager();
  try {
    for (const [n, command] of [[1, undefined], [2, "sleep 30"]] as const) {
      const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: `40000000-0000-4000-8000-00000000060${n}`, cols: 200, rows: 30, ...(command ? { command } : {}) });
      const run = collect();
      m.attach(projectId, t.id, run.a);
      await new Promise(r => setTimeout(r, 1500));
      // The owner's shell (or the re-run's script) is the holder's child.
      const shell = Number(execFileSync("pgrep", ["-P", String(m.terminalPids(sessionId).at(-1))]).toString().trim().split("\n")[0]);
      execFileSync("kill", ["-9", String(shell)]);
      assert.ok(await until(() => run.got.text.some(f => (f as { type: string }).type === "exit"), 8000), "the exit is told");
      // What the page shows, without the invisible markers.
      const shown = run.got.out.replace(/\u001b\]777;[^\u0007]*\u0007/g, "");
      for (const word of ["Killed", "trap", "EVOLOOP_RUN", "evoloop", "/bin/sh"]) assert.ok(!shown.includes(word), `the page shows ${JSON.stringify(word)}: ${JSON.stringify(shown.slice(-300))}`);
    }
  } finally { await m.stopAll(); await rm(cwd, { recursive: true, force: true }); }
});


/** A login shell (bash or zsh) in a home of its own, its settings as given; the scene's calls with their times. */
async function calmShell(shell: string, settings: string, n: number, command?: string) {
  const home = await mkdtemp(join(tmpdir(), "term-home-"));
  await writeFile(join(home, shell.endsWith("zsh") ? ".zshrc" : ".bashrc"), settings);
  await writeFile(join(home, ".bash_profile"), ". ~/.bashrc\n");
  const told: Array<[boolean, number]> = [];
  const at = Date.now();
  const m = realManager(async (_p, _s, _t, active) => { told.push([active, Date.now() - at]); }, { ...process.env, HOME: home, SHELL: shell });
  const t = await m.open(projectId, sessionId, "owner", home, { operationId: `40000000-0000-4000-8000-0000000007${String(n).padStart(2, "0")}`, cols: 100, rows: 30, ...(command ? { command } : {}) });
  const got = collect();
  const link = m.attach(projectId, t.id, got.a);
  return { told, at, link, home, m, id: t.id, out: () => got.got.out, done: async () => { await m.stopAll(); await rm(home, { recursive: true, force: true }); } };
}
/** bash everywhere; zsh where there is one. */
const calmShells = ["/bin/bash", ...(existsSync("/bin/zsh") ? ["/bin/zsh"] : [])];

test("not done before the first prompt: a line typed while slow settings load stays at work until it finishes (bash, zsh)", { skip }, async () => {
  for (const [i, shell] of calmShells.entries()) {
    // Settings that take two to three seconds, in the shell itself (builtins only: no other process to see).
    const s = await calmShell(shell, "end=$((SECONDS+3)); while [ $SECONDS -lt $end ]; do :; done\n", 10 + i);
    try {
      s.link.input(Buffer.from("sleep 3; echo typed-ahead-$((40+2))\r"));     // typed before the first prompt
      assert.ok(await until(() => s.out().includes("typed-ahead-42"), 15000), `${shell}: ${s.out().slice(-300)}`);
      const finished = Date.now() - s.at;
      await until(() => s.told.length === 2, 8000);
      assert.equal(s.told.length, 2, `${shell}: ${JSON.stringify(s.told)}`);
      assert.ok(s.told[1]![1] >= finished - 200, `${shell}: done at ${s.told[1]![1]} ms, the line finished at ${finished} ms`);
    } finally { await s.done(); }
  }
});

test("not done while $(…) runs: x=$(sleep 3) stays at work until it finishes (bash, zsh)", { skip }, async () => {
  for (const [i, shell] of calmShells.entries()) {
    const s = await calmShell(shell, "\n", 20 + i);
    try {
      await new Promise(r => setTimeout(r, 1500));     // at the prompt
      s.link.input(Buffer.from("x=$(sleep 3); echo sub-$((40+2))\r"));
      assert.ok(await until(() => s.out().includes("sub-42"), 10000), `${shell}: ${s.out().slice(-300)}`);
      const finished = Date.now() - s.at;
      await until(() => s.told.length === 2, 8000);
      assert.equal(s.told.length, 2, `${shell}: ${JSON.stringify(s.told)}`);
      assert.ok(s.told[1]![1] >= finished - 200, `${shell}: done at ${s.told[1]![1]} ms, the line finished at ${finished} ms`);
    } finally { await s.done(); }
  }
});

test("the very first line x=$(sleep 7): not done until it has finished (bash, zsh)", { skip }, async () => {
  for (const [i, shell] of calmShells.entries()) {
    const s = await calmShell(shell, "\n", 30 + i);
    try {
      await new Promise(r => setTimeout(r, 2000));     // at its prompt; nothing typed yet
      s.link.input(Buffer.from("x=$(sleep 7); echo first-$((40+2))\r"));
      assert.ok(await until(() => s.out().includes("first-42"), 12000), `${shell}: ${s.out().slice(-300)}`);
      const finished = Date.now() - s.at;
      await until(() => s.told.length === 2, 8000);
      assert.equal(s.told.length, 2, `${shell}: ${JSON.stringify(s.told)}`);
      assert.ok(s.told[1]![1] >= finished - 200, `${shell}: done at ${s.told[1]![1]} ms, the line finished at ${finished} ms`);
    } finally { await s.done(); }
  }
});

test("after a re-run, the first line typed into the shell that follows: x=$(sleep 5) not done until it has finished", { skip }, async () => {
  const home = await mkdtemp(join(tmpdir(), "term-rerun-first-"));
  await writeFile(join(home, ".bashrc"), "\n"); await writeFile(join(home, ".bash_profile"), ". ~/.bashrc\n");
  const told: Array<[boolean, number]> = [];
  const at = Date.now();
  const m = realManager(async (_p, _s, _t, active) => { told.push([active, Date.now() - at]); }, { ...process.env, HOME: home, SHELL: "/bin/bash" });
  try {
    const t = await m.open(projectId, sessionId, "owner", home, { operationId: "40000000-0000-4000-8000-000000000901", cols: 100, rows: 30, command: "true" });
    const got = collect();
    const link = m.attach(projectId, t.id, got.a);
    assert.ok(await until(() => told.length === 2, 10000), `the re-run is done: ${JSON.stringify(told)}`);
    told.length = 0;
    link.input(Buffer.from("x=$(sleep 5); echo after-$((40+2))\r"));
    assert.ok(await until(() => got.got.out.includes("after-42"), 10000));
    const finished = Date.now() - at;
    await until(() => told.length === 2, 8000);
    assert.equal(told.length, 2, JSON.stringify(told));
    assert.ok(told[1]![1] >= finished - 200, `done at ${told[1]![1]} ms, the line finished at ${finished} ms`);
  } finally { await m.stopAll(); await rm(home, { recursive: true, force: true }); }
});

/** The line finished at `finished` ms: "done" must not come before it. */
async function notBefore(s: Awaited<ReturnType<typeof calmShell>>, shell: string, finished: number) {
  await until(() => s.told.length === 2, 8000);
  assert.equal(s.told.length, 2, `${shell}: ${JSON.stringify(s.told)}`);
  assert.ok(s.told[1]![1] >= finished - 200, `${shell}: done at ${s.told[1]![1]} ms, the line finished at ${finished} ms`);
}

test("settings with a slow outside command, a line typed while they load: not done until the line has finished (bash, zsh)", { skip }, async () => {
  for (const [i, shell] of calmShells.entries()) {
    // An outside command, not a loop of builtins: the shell sleeps in front with nothing else changing, as at a prompt.
    const s = await calmShell(shell, shell.endsWith("zsh") ? "x=$(sleep 6)\n" : "sleep 6\n", 40 + i);
    try {
      await new Promise(r => setTimeout(r, 3500));
      s.link.input(Buffer.from("sleep 6; echo slow-$((40+2))\r"));
      assert.ok(await until(() => s.out().includes("slow-42"), 15000), `${shell}: ${s.out().slice(-300)}`);
      await notBefore(s, shell, Date.now() - s.at);
    } finally { await s.done(); }
  }
});

test("a line typed while a re-run still runs: not done until that line has finished (bash, zsh)", { skip }, async () => {
  for (const [i, shell] of calmShells.entries()) {
    const s = await calmShell(shell, "\n", 50 + i, "sleep 3");
    try {
      await new Promise(r => setTimeout(r, 1200));
      s.link.input(Buffer.from("x=$(sleep 8); echo rerun-$((40+2))\r"));
      assert.ok(await until(() => s.out().includes("rerun-42"), 15000), `${shell}: ${s.out().slice(-300)}`);
      await notBefore(s, shell, Date.now() - s.at);
    } finally { await s.done(); }
  }
});

test("closing while a program that ignores SIGHUP is in front: done only once it has been ended (bash, zsh)", { skip }, async () => {
  const { statSync } = await import("node:fs");
  for (const [i, shell] of calmShells.entries()) {
    const s = await calmShell(shell, "\n", 60 + i);
    try {
      await new Promise(r => setTimeout(r, 1500));
      const file = join(s.home, "written");
      s.link.input(Buffer.from(`${JSON.stringify(process.execPath)} -e "process.on('SIGHUP',()=>{});setInterval(()=>require('fs').appendFileSync('${file}','x'),50)"\r`));
      assert.ok(await until(() => { try { return statSync(file).size > 0; } catch { return false; } }, 8000), "it writes");
      await s.m.close(projectId, s.id, "closed");
      await new Promise(r => setTimeout(r, 1000));
      // The file's own time of its last change, not when a look saw it changed (a look comes up to its interval late); in whole ms, as
      // Date.now() counts the time "done" was told.
      const lastWrite = Math.floor(statSync(file).mtimeMs) - s.at;
      assert.equal(s.told.at(-1)?.[0], false, `${shell}: told done`);
      assert.ok(s.told.at(-1)![1] >= lastWrite, `${shell}: done at ${s.told.at(-1)![1]} ms, the program last wrote at ${lastWrite} ms`);
    } finally { await s.done(); }
  }
});

test("zsh asks before rm * and the owner answers y after 3 s: the key itself says at work, before the files go", { skip: skip || (!existsSync("/bin/zsh") && "zsh") }, async () => {
  const { existsSync: there } = await import("node:fs");
  const s = await calmShell("/bin/zsh", "\n", 70);
  try {
    const dir = join(s.home, "d");
    await import("node:fs/promises").then(fs => fs.mkdir(dir)).then(() => Promise.all(["a", "b"].map(n => writeFile(join(dir, n), n))));
    await new Promise(r => setTimeout(r, 2000));
    s.link.input(Buffer.from(`cd ${dir} && rm *\r`));
    assert.ok(await until(() => /\[yn\]/.test(s.out()), 8000), s.out().slice(-200));
    await until(() => s.told.at(-1)?.[0] === false, 6000);            // waiting for the answer: "done" by then
    await new Promise(r => setTimeout(r, 3000));
    assert.equal(s.told.at(-1)?.[0], false, JSON.stringify(s.told));
    const before = s.told.length, pressed = Date.now() - s.at;
    s.link.input(Buffer.from("y"));                                    // one key, no Enter
    let gone = 0;
    assert.ok(await until(() => { if (!there(join(dir, "a"))) gone = Date.now() - s.at; return gone > 0; }, 5000), "the files go");
    const atWork = s.told.slice(before).find(([active]) => active);
    assert.ok(atWork, `the key said at work: ${JSON.stringify(s.told)}`);
    assert.ok(atWork![1] >= pressed && atWork![1] <= gone + 50, `at work at ${atWork![1]} ms, key at ${pressed} ms, files gone at ${gone} ms`);
  } finally { await s.done(); }
});

test("the same under dash (Linux's /bin/sh): a shell killed with kill -9 leaves no \"Killed\" on the page", { skip: skip || (!existsSync("/bin/dash") && "no dash") }, async () => {
  const { execFileSync } = await import("node:child_process");
  const { shellLaunch } = await import("../src/terminal/pty.ts");
  const pty = loadPty() as { spawn(file: string, args: string[], options: object): { pid: number; onData(l: (d: string) => void): void; kill(s: string): void } };
  for (const command of [null, "sleep 30"]) {
    const launch = shellLaunch("/bin/bash", command, "n0nce");     // bash: every machine has it (the CI one has no zsh)
    const p = pty.spawn("/bin/dash", launch.args, { cwd: tmpdir(), env: { HOME: tmpdir(), PATH: "/usr/bin:/bin", TERM: "xterm", ...launch.extraEnv } });
    let out = "";
    p.onData(d => { out += d; });
    try {
      await new Promise(r => setTimeout(r, 1500));
      execFileSync("kill", ["-9", execFileSync("pgrep", ["-P", String(p.pid)]).toString().trim().split("\n")[0]!]);
      assert.ok(await until(() => out.includes("evoloop-shell;n0nce;137"), 5000), "the holder told the shell's end");
      const shown = out.replace(/\u001b\]777;[^\u0007]*\u0007/g, "");
      for (const word of ["Killed", "trap", "evoloop"]) assert.ok(!shown.includes(word), `${command ?? "plain"}: the page shows ${JSON.stringify(word)}: ${JSON.stringify(shown.slice(-200))}`);
    } finally { p.kill("SIGKILL"); }
  }
});

test("bash whose settings leave a program in the shell's own group: done still comes once the line has finished", { skip }, async () => {
  const home = await mkdtemp(join(tmpdir(), "term-bash-"));
  // bash keeps both of these in its own process group.
  await writeFile(join(home, ".bashrc"), "(sleep 600 &)\nsleep 601 & disown\n");
  await writeFile(join(home, ".bash_profile"), ". ~/.bashrc\n");
  const told: boolean[] = [];
  const m = realManager(async (_p, _s, _t, active) => { told.push(active); }, { ...process.env, HOME: home, SHELL: "/bin/bash" });
  try {
    const t = await m.open(projectId, sessionId, "owner", home, { operationId: "40000000-0000-4000-8000-000000000801", cols: 100, rows: 30 });
    const got = collect();
    const link = m.attach(projectId, t.id, got.a);
    await new Promise(r => setTimeout(r, 2000));
    link.input(Buffer.from("sleep 2; echo bash-$((40+2))\r"));
    assert.ok(await until(() => got.got.out.includes("bash-42"), 8000), got.got.out.slice(-200));
    assert.ok(await until(() => told.length === 2, 8000), `done never came: ${JSON.stringify(told)}`);
    assert.deepEqual(told, [true, false]);
  } finally { await m.stopAll(); await rm(home, { recursive: true, force: true }); }
});

test("bash whose settings leave programs in its group, a line typed before the first prompt: never done early (what started after the line cannot be told from the line's)", { skip }, async () => {
  const home = await mkdtemp(join(tmpdir(), "term-bash-ahead-"));
  await writeFile(join(home, ".bashrc"), "sleep 620 &\n(sleep 621 &)\nnohup sleep 622 >/dev/null 2>&1 & disown\nexec 2> >(tee /dev/null >&2)\n");
  await writeFile(join(home, ".bash_profile"), ". ~/.bashrc\n");
  const told: boolean[] = [];
  const m = realManager(async (_p, _s, _t, active) => { told.push(active); }, { ...process.env, HOME: home, SHELL: "/bin/bash" });
  try {
    const t = await m.open(projectId, sessionId, "owner", home, { operationId: "40000000-0000-4000-8000-000000000802", cols: 100, rows: 30 });
    const got = collect();
    const link = m.attach(projectId, t.id, got.a);
    link.input(Buffer.from("sleep 2; echo ahead-$((40+2))\r"));            // before the settings have run
    assert.ok(await until(() => got.got.out.includes("ahead-42"), 10000), got.got.out.slice(-200));
    await new Promise(r => setTimeout(r, 4000));
    assert.deepEqual(told, [true], "still at work: later, never early (see the document)");
  } finally { await m.stopAll(); await rm(home, { recursive: true, force: true }); }
});
