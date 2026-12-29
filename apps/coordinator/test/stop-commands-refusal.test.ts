// What is never stopped as a command, whatever the list of commands says. Nothing real is signalled here: the list of processes and the signals are both put in
// place of the system's, and no system gives out numbers as high as these.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { OwnSessionService, type OwnSessionServiceDeps } from "../src/own-sessions/service.js";
import { listProcesses, startedUpAt, stopCommands, tools, Unclear, type LeftRunning } from "../src/scene/processes.js";

/** The service hangs on a script, that on a program that keeps everything of its user, and that on the first process. */
const keeper = 5_000_001, script = 5_000_002, shell = 5_000_010, child = 5_000_011, other = 5_000_020, late = 5_000_030;
async function machine(t: TestContext, over: { ps?: string; more?: Array<[number, number, string]> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "refusal-")), before = { ...tools }, sent: string[] = [], deaf = new Set<number>();
  t.after(() => { Object.assign(tools, before); rmSync(dir, { recursive: true, force: true }); });
  const line = (pid: number | string, ppid: number, args: string) => `${pid} ${ppid} 501 S ?? Thu Jan 1 10:00:00 2026 ${args}`;
  const rows: Array<[number, number, string]> = [[1, 0, "/sbin/launchd"], [keeper, 1, "/usr/bin/keeper"], [script, keeper, "/bin/sh run.sh"], [process.pid, script, "node service"], [shell, 1, "/bin/sh build"], [child, shell, "sleep 60"], [other, 1, "sleep 61"], ...over.more ?? []];
  writeFileSync(join(dir, "ps"), over.ps ?? `#!/bin/sh\ncat <<'END'\n${rows.map(row => line(...row)).join("\n")}\nEND\necho "$$ ${process.pid} 501 S ?? Thu Jan 1 10:00:00 2026 ps"\n`); chmodSync(join(dir, "ps"), 0o755);
  Object.assign(tools, { ps: join(dir, "ps"), kill: (pid: number, signal: string) => { if (deaf.has(pid)) throw new Error("EPERM"); sent.push(`${signal} ${pid}`); } });
  const all = over.ps ? new Map<number, { since: string }>() : await listProcesses("all");
  const command = (...pids: number[]): LeftRunning => ({ pid: pids[0]!, name: "sleep", since: all.get(pids[0]!)?.since ?? new Date().toISOString(), port: null, owners: false, loose: true, holds: false, group: pids.map(pid => ({ pid, since: all.get(pid)?.since ?? new Date().toISOString() })) }) as LeftRunning;
  return { sent, deaf, command };
}

test("a command that has the first process, this service or anything above it among its processes is not touched, not even in part; the others are stopped", async t => {
  const m = await machine(t);
  for (const wrong of [1, keeper, script, process.pid]) {
    m.sent.length = 0; const bad = m.command(shell, child, wrong), good = m.command(other);
    assert.deepEqual(await stopCommands([bad, good]), [bad], `with ${wrong}`);
    assert.deepEqual(m.sent, [`SIGSTOP ${other}`, `SIGKILL ${other}`], `with ${wrong}`);
    m.sent.length = 0; assert.deepEqual(await stopCommands([bad]), [bad]); assert.deepEqual(m.sent, []);
  }
  m.sent.length = 0; assert.deepEqual(await stopCommands([m.command(shell, child)]), []);
  assert.deepEqual(m.sent, [`SIGSTOP ${shell}`, `SIGSTOP ${child}`, `SIGKILL ${child}`, `SIGKILL ${shell}`]);
});

test("what takes in whoever lost a parent on Linux is not touched either", async t => {
  const m = await machine(t, { more: [[late, 1, "/usr/lib/systemd/systemd --user"]] }), bad = m.command(late, other);
  assert.deepEqual(await stopCommands([bad]), [bad]); assert.deepEqual(m.sent, []);
});

test("what runs cannot be told: nothing is touched", async t => {
  const m = await machine(t, { ps: "#!/bin/sh\nexit 1\n" });
  await assert.rejects(stopCommands([m.command(other)]), Unclear); assert.deepEqual(m.sent, []);
});

test("what could not be held is not ended, and nothing under it is looked for", async t => {
  const m = await machine(t, { more: [[late, shell, "sleep 62"]] }); m.deaf.add(shell);
  assert.deepEqual(await stopCommands([m.command(shell, child)]), []);
  assert.deepEqual(m.sent, [`SIGSTOP ${child}`, `SIGKILL ${child}`]);
  // It can be held: what was begun under it meanwhile goes with it.
  m.deaf.clear(); m.sent.length = 0; await stopCommands([m.command(shell, child)]);
  assert.deepEqual(m.sent, [`SIGSTOP ${shell}`, `SIGSTOP ${child}`, `SIGSTOP ${late}`, `SIGKILL ${late}`, `SIGKILL ${child}`, `SIGKILL ${shell}`]);
});

test("a Session whose commands could be anything does not end, and says that it could not be told; nor does its next Turn begin", async t => {
  const m = await machine(t), told: string[] = []; let seen: LeftRunning[] = [m.command(shell, script, process.pid)];
  // Begun in the Turn that was stopped: one from before it has some seconds to end by itself, as a service that starts itself again.
  const since = seen[0]!.since;
  const service = new OwnSessionService({ now: () => since, nudge: () => {}, hooks: { leftRunning: async () => seen, commandsStopped: () => { told.push("stopped"); } },
    uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { stoppedTurn: async () => ({ id: "turn-1", startedAt: since }) } }) } } as unknown as OwnSessionServiceDeps);
  const inside = service as unknown as { stopLeft(p: string, s: string, everything: boolean, within: number): Promise<{ stopped: boolean; left: unknown[] | null; helpers: boolean }>; interrupt(): Promise<string>; stopWork(record: object, principal: object, everything: boolean): Promise<boolean>; deps: { newId(): string } };
  assert.deepEqual(await inside.stopLeft("p", "s", true, 300), { stopped: false, left: null, helpers: false }); assert.deepEqual(m.sent, []);
  assert.equal(service.toldOfStopped("s"), null, "the model is not told of commands that were stopped");
  // Refused, and at the last look what runs could not be told: that is not one that cannot be stopped, and its number is not given.
  const { ps } = tools, look = service as unknown as { deps: { hooks: { leftRunning(): Promise<LeftRunning[]> } } }, { leftRunning } = look.deps.hooks; let looks = 0;
  look.deps.hooks.leftRunning = async () => { if (++looks === 2) tools.ps = "/usr/bin/false"; return seen; };
  assert.equal((await inside.stopLeft("p", "s", true, 700)).left, null); assert.ok(looks > 2); assert.deepEqual(m.sent, []);
  tools.ps = ps; look.deps.hooks.leftRunning = leftRunning; service.toldOfStopped("s");
  inside.interrupt = async () => "none"; inside.deps.newId = () => "press";
  await assert.rejects(inside.stopWork({ projectId: "p", sessionId: "s" }, {}, true), /没看清它开的命令停没停。会话没有结束，改动都还在/);
  assert.match(await service.heldByCommands("p", "s") ?? "", /^COMMANDS_STILL_RUNNING: /);
  // As every round of the service asks.
  const asked = async (enough: (why: string | null) => boolean) => { for (let n = 0; n < 120; n += 1) { const why = await service.heldByCommands("p", "s"); if (enough(why)) return why; await new Promise(go => setTimeout(go, 100)); } return "never"; };
  assert.match(await asked(why => !why?.includes("正在停")) ?? "", /没看清上一轮开的命令停没停/); assert.deepEqual([m.sent, told], [[], []]);
  // Told rightly the next time: it goes on by itself.
  seen = []; assert.equal(await asked(why => why === null), null); assert.deepEqual(m.sent, []);
});

test("when the machine was started: by its clock, and not told rather than wrong", async t => {
  const { uptime } = tools; t.after(() => { tools.uptime = uptime; });
  tools.uptime = () => 100; assert.ok(Math.abs(startedUpAt() - (Date.now() - 100_000)) < 1_000);
  for (const none of [() => 0, () => NaN, () => -5, () => { throw new Error("not told"); }]) { tools.uptime = none; assert.ok(Number.isNaN(startedUpAt()), String(none)); }
});
