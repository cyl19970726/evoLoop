// The owner's terminals and the preview tunnel (src/terminal/): who gets in and where each is refused, the clean environment, the port
// check, and a terminal's life with a stand-in pseudo-terminal. terminal-real.test.ts runs a real one.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HUB_IDENTITY_HEADER } from "@evoloop/contracts";
import type { TerminalRecord } from "@evoloop/adapter-postgres/terminal";
import { checkUpgrade, type GateDeps } from "../src/terminal/gate.ts";
import { TerminalManager, REPLAY_BYTES, type Attachment, type ManagerDeps } from "../src/terminal/manager.ts";
import { cleanEnvironment, exitMarker, shellEndMarker, shellLaunch, type PtyProcess } from "../src/terminal/pty.ts";
import { endProcesses, inside, KILL_WAIT_MS, terminalProcesses, type ProcessFact } from "../src/terminal/processes.ts";
import { checkPort, type PortDeps } from "../src/terminal/tunnel.ts";

const projectId = "10000000-0000-4000-8000-000000000001", sessionId = "20000000-0000-4000-8000-000000000001", token = "o".repeat(32);
const identities = [{ token, actorId: "owner", projectIds: [projectId], permissions: ["task", "session", "management"] as Array<"task" | "session" | "management"> },
  { token: "m".repeat(32), actorId: "member", projectIds: [projectId], permissions: ["task"] as Array<"task"> }];
function gate(more: Partial<GateDeps> = {}): GateDeps {
  return { identities: async () => identities as never, owner: async () => "owner", settings: async () => ({ terminal: true }),
    ownSession: async () => ({ state: "open", ownerActorId: "owner", cwd: "/work/s1" }), canWrite: () => true, ...more };
}
const ok = { host: "127.0.0.1:4318", authorization: `Bearer ${token}` };

test("who gets in: each refusal at its own step, with its own sentence", async () => {
  const refused = async (headers: Record<string, string>, deps = gate(), use: "terminal" | "tunnel" = "terminal") => {
    const r = await checkUpgrade(deps, headers, use, projectId, sessionId);
    return "status" in r ? [r.status, r.reason] : ["ok", r.cwd];
  };
  assert.deepEqual(await refused(ok), ["ok", "/work/s1"]);
  assert.deepEqual((await refused({ ...ok, origin: "http://evil.example" }))[0], 403, "a web page (it always sends Origin): never");
  assert.deepEqual((await refused({ ...ok, origin: "http://127.0.0.1:4318" }))[0], 403, "even one served from this machine");
  assert.deepEqual(await refused({ ...ok, host: "evoloop.example.com" }), ["ok", "/work/s1"], "no Host check: the HTTPS entry reaches it under its own name");
  assert.match(String((await refused({ ...ok, [HUB_IDENTITY_HEADER]: "signed" }))[1]), /Hub/);
  assert.equal((await refused({ host: ok.host }))[0], 401);
  assert.equal((await refused({ ...ok, authorization: `Bearer ${"x".repeat(32)}` }))[0], 401);
  assert.equal((await refused(ok, gate({ canWrite: () => false })))[0], 503);
  assert.match(String((await refused(ok, gate({ settings: async () => null })))[1]), /没有开“自己开的会话”/);
  assert.match(String((await refused(ok, gate({ settings: async () => ({ terminal: false }) })))[1]), /终端没开/);
  assert.deepEqual(await refused(ok, gate({ settings: async () => ({ terminal: false }) }), "tunnel"), ["ok", "/work/s1"], "the preview needs own Sessions, not terminals");
  assert.match(String((await refused({ ...ok, authorization: `Bearer ${"m".repeat(32)}` }))[1]), /只给项目所有者/);
  assert.match(String((await refused(ok, gate({ ownSession: async () => null })))[1]), /不是你自己开的会话/);
  assert.match(String((await refused(ok, gate({ ownSession: async () => ({ state: "ended", ownerActorId: "owner", cwd: "/w" }) })))[1]), /不是开着的/);
});

test("a terminal starts from a clean environment: nothing of the service's own", () => {
  const env = cleanEnvironment({ HOME: "/Users/o", USER: "o", SHELL: "/bin/zsh", PATH: "/opt/secret/bin:/usr/bin", LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8",
    EVOLOOP_DATABASE_URL: "postgres://x", EVOLOOP_AUTH_FILE: "/secret", EVOLOOP_INTEGRATIONS_FILE: "/i.json", DATABASE_URL: "postgres://y", NODE_OPTIONS: "--inspect",
    npm_config_token: "t", SSH_AUTH_SOCK: "/agent", GITHUB_TOKEN: "ghp_x", ANTHROPIC_API_KEY: "k" });
  assert.deepEqual(Object.keys(env).sort(), ["COLORTERM", "HOME", "LANG", "LC_ALL", "PATH", "SHELL", "TERM", "USER"]);
  assert.equal(env.PATH, "/usr/bin:/bin:/usr/sbin:/sbin", "the system default only; the login shell adds the owner's own");
  assert.equal(cleanEnvironment({}).LANG, "en_US.UTF-8", "UTF-8 always, for Chinese");
});

test("a re-run: the command goes in through the environment; only the marker with this terminal's random string counts as its exit code", () => {
  // Always under a holding sh that outlives the shell and says when it exited, with this terminal's random string.
  const plain = shellLaunch("/bin/bash", null, "n");
  assert.equal(plain.file, "/bin/sh");
  assert.match(plain.args[1]!, /^trap : INT QUIT; exec 3>&2 2>\/dev\/null; \(exec 2>&3 3>&-; exec '\/bin\/bash' -l -i\); .*evoloop-shell;n;.*exec \/bin\/sleep 86400$/, "Ctrl-C during a re-run does not take the holder down");
  assert.equal(shellLaunch("/Users/a b/it's/zsh", null, "n").args[1]!.split(" -l -i")[0], `trap : INT QUIT; exec 3>&2 2>/dev/null; (exec 2>&3 3>&-; exec '/Users/a b/it'\\''s/zsh'`, "a path quoted as it is");
  const rerun = shellLaunch("/opt/homebrew/bin/fish", "npm test -- login", "abc123");
  assert.deepEqual([rerun.file, rerun.extraEnv], ["/bin/sh", { EVOLOOP_RUN: "npm test -- login" }]);
  assert.match(rerun.args[1]!, /^trap : INT QUIT; exec 3>&2 2>\/dev\/null; \(exec 2>&3 3>&-; exec '\/bin\/zsh' -l -c /, "fish cannot run the wrapper: zsh does, then fish");
  assert.ok(!rerun.args[1]!.includes("npm test"), "never in the script's text");
  assert.match(rerun.args[1]!, /exec "\/opt\/homebrew\/bin\/fish" -l -i'\); /);
  assert.equal(shellEndMarker("x\u001b]777;evoloop-shell;abc123;3\u0007", "abc123"), 3);
  assert.equal(shellEndMarker("x\u001b]777;evoloop-shell;guessed;0\u0007", "abc123"), null);
  assert.equal(exitMarker("x\u001b]777;evoloop-exit;abc123;7\u0007", "abc123"), 7);
  assert.equal(exitMarker("x\u001b]777;evoloop-exit;guessed;0\u0007", "abc123"), null, "a command's own output cannot pass for it");
});

test("the port check: only a port every listener of which runs inside the Session's directory; never the service's, the database's, under 1024", async () => {
  const root = await mkdtemp(join(tmpdir(), "tunnel-"));
  try {
    const work = join(root, "s1"), other = join(root, "s2"), outside = join(root, "elsewhere");
    for (const d of [work, other, outside, join(work, "app")]) await mkdir(d, { recursive: true });
    await symlink(outside, join(work, "link-out"));
    const cwds: Record<number, string> = { 1: join(work, "app"), 2: other, 3: join(work, "link-out"), 4: join(work, "..", "s2") };
    const { realpath } = await import("node:fs/promises");
    const deps = (listening: number[]): PortDeps => ({ listeners: async () => listening, cwdOf: async pid => cwds[pid] ? realpath(cwds[pid]!) : null, denied: () => new Set([4318, 5432]) });
    assert.deepEqual(await checkPort(deps([1]), work, 5173), { pids: [1] });
    for (const [listening, port, what] of [[[2], 5173, "another Session"], [[3], 5173, "a link out of it"], [[4], 5173, "../ out of it"], [[1, 2], 5173, "one listener of two outside"],
      [[], 5173, "nobody listening"], [[1], 4318, "the service itself"], [[1], 5432, "the database"], [[1], 80, "under 1024"]] as Array<[number[], number, string]>)
      assert.ok("status" in await checkPort(deps(listening), work, port), what);
    assert.equal(inside("/a/b", "/a/bc"), false, "by segments, not by prefix");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a terminal's processes: its shell's descendants (a background job's own group included) and anything on its device, never older", () => {
  const all: ProcessFact[] = [
    { pid: 10, ppid: 1, startedAt: "2026-12-24T10:00:00.000Z", tty: "ttys009" },     // the shell
    { pid: 11, ppid: 10, startedAt: "2026-12-24T10:01:00.000Z", tty: "ttys009" },    // npm run dev & (its own process group)
    { pid: 12, ppid: 11, startedAt: "2026-12-24T10:01:01.000Z", tty: null },         // vite under it, no device
    { pid: 13, ppid: 1, startedAt: "2026-12-24T10:02:00.000Z", tty: "ttys009" },     // reparented, still on the device
    { pid: 14, ppid: 1, startedAt: "2026-12-24T09:00:00.000Z", tty: "ttys009" },     // older than the terminal: someone else's
    { pid: 15, ppid: 1, startedAt: "2026-12-24T10:03:00.000Z", tty: "ttys010" },
  ];
  assert.deepEqual(terminalProcesses(all, { pid: 10, startedAt: "2026-12-24T10:00:00.000Z" }, "ttys009", "2026-12-24T10:00:00.000Z").map(p => p.pid).sort(), [10, 11, 12, 13]);
  assert.deepEqual(terminalProcesses(all, { pid: 10, startedAt: "2026-12-24T08:00:00.000Z" }, null, "2026-12-24T10:00:00.000Z"), [], "a reused pid is not the shell");
});

test("Linux's ps may show a start up to 2 s early: the shell inside is still found by its parent, a stranger on the device is not", () => {
  const all: ProcessFact[] = [
    { pid: 10, ppid: 1, startedAt: "2026-12-24T09:59:58.000Z", tty: "pts/3" },    // the holder, opened at 10:00:00
    { pid: 11, ppid: 10, startedAt: "2026-12-24T09:59:58.000Z", tty: "pts/3" },   // the owner's shell in it
    { pid: 12, ppid: 11, startedAt: "2026-12-24T09:59:58.000Z", tty: null },      // what its profile started
    { pid: 13, ppid: 1, startedAt: "2026-12-24T09:59:57.000Z", tty: "pts/3" },    // the previous terminal's, on the same device
    { pid: 14, ppid: 12, startedAt: "2026-12-24T09:00:00.000Z", tty: null },      // an older program a debugger in here holds: macOS shows the debugger as its parent
    { pid: 15, ppid: 14, startedAt: "2026-12-24T09:00:01.000Z", tty: null },      // that program's own child
    { pid: 16, ppid: 1, startedAt: "2026-12-24T09:59:58.000Z", tty: "pts/3" },    // a job whose shell has exited: only its device still says whose it is
  ];
  assert.deepEqual(terminalProcesses(all, { pid: 10, startedAt: "2026-12-24T09:59:58.000Z" }, "pts/3", "2026-12-24T10:00:00.000Z").map(p => p.pid).sort(), [10, 11, 12, 16]);
});

// A stand-in process list for endProcesses: a program that ignores SIGHUP and is still listed for `checksAfterKill` checks after SIGKILL.
function stubborn(checksAfterKill: number) {
  const me = { pid: 4242, ppid: 1, startedAt: "2026-12-24T10:00:00.000Z", tty: null }, signals: string[] = [];
  let killed = false, afterKill = 0;
  const list = async (): Promise<ProcessFact[]> => { if (!killed) return [me]; afterKill++; return afterKill <= checksAfterKill ? [me] : []; };
  const signal = (pid: number, name: NodeJS.Signals) => { assert.equal(pid, me.pid); signals.push(name); if (name === "SIGKILL") killed = true; };
  return { me, signals, list, signal, checks: () => afterKill };
}

test("ending: after SIGKILL, done only once the process is no longer listed (gone at the second check here)", async () => {
  const s = stubborn(1);
  assert.equal(await endProcesses([s.me], 150, s.list, s.signal), 1, "the count is how many were asked for");
  assert.deepEqual(s.signals, ["SIGHUP", "SIGKILL"]);
  assert.equal(s.checks(), 2, "checked again after SIGKILL until it was gone");
});

test("ending: a process still listed 2 s after SIGKILL is not taken for ended; the call fails and names it", async () => {
  const s = stubborn(Infinity), at = Date.now();
  let killedAt = 0;
  const signal = (pid: number, name: NodeJS.Signals) => { s.signal(pid, name); if (name === "SIGKILL") killedAt = Date.now(); };
  await assert.rejects(endProcesses([s.me], 150, s.list, signal), (error: Error) => error.message.includes(`${s.me.pid}@${s.me.startedAt}`));
  const waited = Date.now() - killedAt;
  assert.ok(waited >= KILL_WAIT_MS && waited < KILL_WAIT_MS + 1000, `waited ${waited} ms after SIGKILL, ${Date.now() - at} ms in all`);
});

// A stand-in pseudo-terminal and store.
function fakePty() {
  const spawned: Array<{ file: string; args: string[]; env: Record<string, string>; cwd: string; p: PtyProcess & { emit(data: string): void; exit(code: number): void; written: string[]; killed: string[] } }> = [];
  let next = 5000;
  const spawn = (file: string, args: string[], options: { cwd: string; env: Record<string, string> }) => {
    const data: Array<(d: string) => void> = [], exits: Array<(e: { exitCode: number }) => void> = [];
    const p = { pid: next++, process: file, written: [] as string[], killed: [] as string[],
      onData: (l: (d: string) => void) => { data.push(l); return { dispose() {} }; }, onExit: (l: (e: { exitCode: number }) => void) => { exits.push(l); return { dispose() {} }; },
      write(d: string) { p.written.push(d); }, resize() {}, kill(signal?: string) { p.killed.push(signal ?? "SIGHUP"); },
      emit(d: string) { for (const l of data) l(d); }, exit(code: number) { for (const l of exits) l({ exitCode: code }); } };
    spawned.push({ file, args, env: options.env, cwd: options.cwd, p });
    return p;
  };
  return { spawned, pty: { spawn: spawn as never } };
}
function fakeStore() {
  const rows = new Map<string, TerminalRecord>();
  return { rows, store: {
    claim: async (row: { projectId: string; terminalId: string; sessionId: string; operationId: string; actorId: string; withCommand: boolean; host: string; at: string }) => {
      await new Promise(r => setTimeout(r, 5));
      const found = [...rows.values()].find(r => r.operationId === row.operationId);
      if (found) return found.sessionId === row.sessionId ? { record: found, created: false } : null;
      const record: TerminalRecord = { ...row, pid: null, processStartedAt: null, tty: null, openedAt: row.at, closedAt: null, closeReason: null, exitCode: null, processes: [] };
      rows.set(row.terminalId, record);
      return { record, created: true };
    },
    started: async (_p: string, id: string, process: { pid: number; startedAt: string; tty: string | null }) => { Object.assign(rows.get(id)!, { pid: process.pid, processStartedAt: process.startedAt, tty: process.tty }); },
    snapshot: async (_p: string, id: string, processes: Array<{ pid: number; startedAt: string }>) => { rows.get(id)!.processes = processes; },
    close: async (_p: string, id: string, reason: TerminalRecord["closeReason"], at: string, exitCode: number | null) => {
      const r = rows.get(id)!; if (!r.closedAt) Object.assign(r, { closedAt: at, closeReason: reason, exitCode });
    },
    forSession: async () => [...rows.values()].filter(r => r.closedAt),
    leftOpen: async () => [...rows.values()].filter(r => !r.closedAt),
  } };
}
function manager(more: Partial<ManagerDeps> = {}) {
  const pty = fakePty(), store = fakeStore(), ended: Array<Array<{ pid: number }>> = [];
  let id = 0;
  const access = { refusal: null as string | null };
  const m = new TerminalManager({ pty: () => pty.pty, store: store.store, host: "mini", env: { HOME: "/h", SHELL: "/bin/zsh", EVOLOOP_AUTH_FILE: "/secret" },
    now: () => new Date().toISOString(), ids: () => `30000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    listProcesses: async () => pty.spawned.map(s => ({ pid: s.p.pid, ppid: 1, startedAt: "2026-12-24T10:00:00.000Z", tty: null })),
    endProcesses: async targets => { ended.push(targets); return targets.length; },
    stillAllowed: async () => access.refusal, onError: error => { throw error; }, ...more });
  return { m, pty, store, ended, access };
}
function attachment() {
  const got = { binary: [] as Buffer[], text: [] as unknown[], closed: null as null | [number, string] };
  const a: Attachment = { sendBinary: d => got.binary.push(d), sendText: f => got.text.push(f), close: (c, r) => { got.closed = [c, r]; } };
  return { a, got };
}
const operation = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("one terminal per operation, even sent twice at once; started in the Session's directory from a clean environment", async () => {
  const { m, pty } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-cwd-"));
  try {
    const [a, b] = await Promise.all([m.open(projectId, sessionId, "owner", cwd, { operationId: operation(1), cols: 80, rows: 24 }),
      m.open(projectId, sessionId, "owner", cwd, { operationId: operation(1), cols: 80, rows: 24 })]);
    assert.equal(a.id, b.id);
    assert.equal(pty.spawned.length, 1, "never a second terminal");
    assert.equal((await m.open(projectId, sessionId, "owner", cwd, { operationId: operation(1), cols: 80, rows: 24 })).id, a.id, "the same again later");
    const { realpath } = await import("node:fs/promises");
    assert.equal(pty.spawned[0]!.cwd, await realpath(cwd));
    assert.ok(!("EVOLOOP_AUTH_FILE" in pty.spawned[0]!.env));
    const rerun = await m.open(projectId, sessionId, "owner", cwd, { operationId: operation(2), cols: 80, rows: 24, command: "npm test" });
    assert.deepEqual([rerun.title, rerun.command, pty.spawned[1]!.env.EVOLOOP_RUN], ["npm test", "npm test", "npm test"]);
    await assert.rejects(m.open(projectId, sessionId, "owner", join(cwd, "gone"), { operationId: operation(3), cols: 80, rows: 24 }), { code: "SESSION_UNAVAILABLE" });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("connecting again: the last 256 KB first, a line where older output was let go; a second connection replaces the first; a re-run's exit code from its marker", async () => {
  const { m, pty } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-cwd-"));
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: operation(1), cols: 80, rows: 24, command: "make" });
    const p = pty.spawned[0]!.p, nonce = /evoloop-exit;([0-9a-f]+);/.exec(pty.spawned[0]!.args[1]!)![1]!;
    const first = attachment();
    m.attach(projectId, t.id, first.a);
    p.emit("中文输出\r\n");
    assert.equal(Buffer.concat(first.got.binary).toString("utf8"), "中文输出\r\n");
    p.emit(`退出码 2\r\n\u001b]777;evoloop-exit;${nonce};2\u0007`);
    assert.deepEqual(first.got.text.at(-1), { type: "commandExit", code: 2 });
    // Disconnected, the terminal runs on and its output is kept, the newest 256 KB.
    for (let i = 0; i < 40; i++) p.emit("x".repeat(10 * 1024));
    const second = attachment();
    const link = m.attach(projectId, t.id, second.a);
    assert.deepEqual(first.got.closed, [4409, "另一个连接接走了这个终端"]);
    const ready = second.got.text[0] as { type: string; replayed: number };
    assert.equal(ready.type, "ready");
    const replay = Buffer.concat(second.got.binary).toString("utf8");
    assert.ok(replay.startsWith("\r\n[前面的输出太长，没留]\r\n"));
    assert.ok(ready.replayed <= REPLAY_BYTES + 64 && ready.replayed > REPLAY_BYTES - 11 * 1024);
    assert.deepEqual(second.got.text.at(-1), { type: "commandExit", code: 2 }, "told again to whoever connects");
    link.input(Buffer.from("ls\r")); link.input(Buffer.from([0xe4, 0xb8])); link.input(Buffer.from([0xad]));
    // Typing goes to the shell in order, a line after its look (at most 200 ms).
    for (let i = 0; i < 100 && p.written.length < 3; i++) await new Promise(r => setTimeout(r, 5));
    assert.deepEqual(p.written, ["ls\r", "", "中"], "a character split across frames arrives whole");
    first.a.sendBinary(Buffer.from("late"));   // the replaced connection is not fed any more
    m.attach(projectId, t.id, attachment().a);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("ended: closed, the Session ended or kept, access gone, 24 hours unattended, the service stopped; and after a kill, by pid and start time", async () => {
  const { m, store, ended, access, pty } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-cwd-"));
  try {
    const open = (n: number) => m.open(projectId, sessionId, "owner", cwd, { operationId: operation(n), cols: 80, rows: 24 });
    const a = await open(1), b = await open(2), c = await open(3);
    const watch = attachment();
    m.attach(projectId, a.id, watch.a);
    await m.close(projectId, a.id, "closed");
    assert.deepEqual([store.rows.get(a.id)!.closeReason, watch.got.closed?.[0]], ["closed", 1000]);
    assert.equal(ended.length, 1, "its processes ended with it");
    assert.deepEqual(m.openTerminals(projectId, sessionId).map(t => t.id), [b.id, c.id]);
    await m.sweep();
    assert.deepEqual(store.rows.get(b.id)!.processes.map(x => x.pid), [pty.spawned[1]!.p.pid], "its processes noted for after a kill");
    access.refusal = "终端没开";
    await m.sweep();
    assert.deepEqual([store.rows.get(b.id)!.closeReason, store.rows.get(c.id)!.closeReason], ["access_lost", "access_lost"], "connected or not");
    access.refusal = null;
    const d = await open(4), e = await open(5);
    await m.closeSession(projectId, sessionId, "kept");
    assert.deepEqual([store.rows.get(d.id)!.closeReason, store.rows.get(e.id)!.closeReason], ["kept", "kept"]);
    const f = await open(6);
    await m.stopAll();
    assert.equal(store.rows.get(f.id)!.closeReason, "service_stopped");
    // A service killed with a terminal open: on the next start its shell and the processes noted are ended, then recorded.
    const g = await open(7);
    store.rows.get(g.id)!.processes = [{ pid: 777, startedAt: "2026-12-24T10:05:00.000Z" }];
    const restarted = manager({ store: store.store as never });
    ended.length = 0;
    assert.equal(await restarted.m.recoverAfterRestart(), 1);
    assert.deepEqual(restarted.ended[0]!.map(x => x.pid).sort(), [pty.spawned.at(-1)!.p.pid, 777].sort());
    assert.equal(store.rows.get(g.id)!.closeReason, "service_restarted");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("nobody connected for 24 hours: ended; connected now and then: kept", async () => {
  const { m, store } = manager();
  const cwd = await mkdtemp(join(tmpdir(), "term-cwd-"));
  try {
    const t = await m.open(projectId, sessionId, "owner", cwd, { operationId: operation(1), cols: 80, rows: 24 });
    const real = Date.now;
    try {
      Date.now = () => real() + 23 * 3600_000;
      await m.sweep();
      assert.equal(store.rows.get(t.id)!.closeReason, null, "a night with the laptop closed: still running");
      Date.now = () => real() + 24 * 3600_000 + 1000;
      await m.sweep();
      assert.equal(store.rows.get(t.id)!.closeReason, "unattended");
    } finally { Date.now = real; }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
