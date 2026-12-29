// The helpers an own Session's engine opened, at work after its Turn is over (docs/architecture/own-sessions.md, 帮手还在干): said, and stopped when the
// owner says so. Nothing real is signalled: the list of processes and the signals are both put in place of the system's, and no system gives out numbers
// as high as these.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Principal } from "@evoloop/contracts";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { OwnSessionService, type OwnSessionHooks, type OwnSessionServiceDeps } from "../src/own-sessions/service.js";
import { listProcesses, tools } from "../src/scene/processes.js";

const record = { projectId: "p", id: "o", seatId: "seat", sessionId: "s", title: "Look", mode: "look", repository: null, branch: null, cwd: "/tmp/own", model: "m", modelName: "M", runtime: "codex",
  state: "open", problem: null, prepared: true, firstMessageId: "first", owner: "me", removing: false, pullRequest: null, version: 1, createdAt: "2026-01-01T00:00:00.000Z", lastAt: "2026-01-01T00:00:00.000Z" } as unknown as OwnSessionRecord;
const me = { actorId: "me" } as Principal, tick = () => new Promise(done => setImmediate(done));
type Seen = Awaited<ReturnType<NonNullable<OwnSessionHooks["leftByHelpers"]>>>[number];
/** The commands on the made-up machine, and what was sent to them. */
const [theirs, late] = [5_000_010, 5_000_011], sent: string[] = [], real = { ...tools };
let machine = "", all: Awaited<ReturnType<typeof listProcesses>>;
const command = (pid: number): Seen => { const { since } = all.get(pid)!; return { pid, name: "sleep", since, port: null, loose: true, holds: false, group: [{ pid, since }] }; };
before(async () => {
  machine = mkdtempSync(join(tmpdir(), "helpers-")); const line = (pid: number | string, ppid: number, args: string) => `${pid} ${ppid} 501 S ?? Thu Jan 1 10:00:00 2026 ${args}`;
  const rows = [line(1, 0, "/sbin/launchd"), line(process.pid, 1, "node service"), ...[theirs, late].map(pid => line(pid, 1, "sleep 60"))];
  writeFileSync(join(machine, "ps"), `#!/bin/sh\ncat <<'END'\n${rows.join("\n")}\nEND\necho "${line("$$", process.pid, "ps")}"\n`); chmodSync(join(machine, "ps"), 0o755);
  Object.assign(tools, { ps: join(machine, "ps"), kill: (pid: number, signal: string) => { sent.push(`${signal} ${pid}`); } });
  all = await listProcesses("all"); // Each system tells the start of these in its own way.
});
after(() => { Object.assign(tools, real); rmSync(machine, { recursive: true, force: true }); });
beforeEach(() => { sent.length = 0; });

let activity = "idle";
function session(hooks: OwnSessionHooks, over: Partial<OwnSessionServiceDeps> = {}) {
  const nudged: number[] = [], service = new OwnSessionService({ now: () => new Date().toISOString(), canWrite: () => true, nudge: () => { nudged.push(Date.now()); }, hooks, records: async () => [],
    uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { stoppedTurn: async () => null, modelNow: async () => null, activity: async () => activity, waiting: async () => false, lastSaid: async () => null, repliedAt: async () => null } }) }, ...over } as unknown as OwnSessionServiceDeps);
  service.own = async () => record;
  const view = () => (service as unknown as { view(record: OwnSessionRecord): Promise<OwnSession> }).view(record); service.get = view;
  return { service, nudged, view, stop: () => service.stopHelpers(me, "p", "o") };
}

test("one at work is said, and with none there is no such entry; the Session itself is idle all the same", async () => {
  let atWork = true; const s = session({ helpersAtWork: id => id === "s" && atWork }), during = await s.view();
  assert.deepEqual([during.helpersAtWork, during.activity], [true, "idle"]);
  // From the first, and not only once the Session's own Turn is over: a page would show it as done in between.
  activity = "working"; const beside = await s.view().finally(() => { activity = "idle"; }); assert.deepEqual([beside.helpersAtWork, beside.activity], [true, "working"]);
  atWork = false; assert.ok(!("helpersAtWork" in await s.view())); assert.ok(!("helpersAtWork" in await session({}).view()), "an engine that does not tell");
});

test("stopped by the owner: the helpers first, then what they left, also what shows late; words said meanwhile wait, and go after it", async () => {
  const steps: string[] = []; let atWork = true, over = 0; const befores: number[] = [];
  // What is there at each look; it cannot be told at the second.
  const looks: Array<Seen[] | null> = [[command(theirs)], null, [command(late)], []];
  let go = () => {}; const asked = new Promise<void>(done => { go = done; });
  const s = session({ helpersAtWork: () => atWork, commandsStopped: (...of) => { steps.push(`told ${of.join(" ")}`); },
    stopHelpers: async (projectId, sessionId, besideTurn) => { steps.push(`helpers ${projectId} ${sessionId} ${besideTurn}`); await asked; atWork = false; over = Date.now(); return true; },
    leftRunning: async () => { throw new Error("not asked for: the Session's own go on"); },
    leftByHelpers: async (projectId, sessionId, before) => { steps.push(`commands ${projectId} ${sessionId}`); befores.push(before); const seen = looks.shift(); if (!seen) throw new Error("not told yet"); return seen; } });
  assert.equal(await s.service.heldByCommands("p", "s"), null, "words go straight to it while they work");
  const first = s.stop(), second = s.stop(); await tick();
  assert.equal(await s.service.heldByCommands("p", "s"), "COMMANDS_STILL_RUNNING: 正在停它开的帮手，停好就送"); assert.equal(await s.service.heldByCommands("p", "another"), null); assert.equal(s.nudged.length, 0);
  go(); assert.ok(!("helpersAtWork" in await first)); await second;
  assert.deepEqual(steps, ["helpers p s true", ...Array<string>(4).fill("commands p s"), "told p s"], "the helpers are asked once, though it was pressed twice");
  assert.ok(befores.every(before => before === befores[0] && before >= over && before < over + 150), "theirs are those begun until they had stopped, however long it takes");
  assert.deepEqual(sent, [theirs, late].flatMap(pid => [`SIGSTOP ${pid}`, `SIGKILL ${pid}`]));
  assert.equal(await s.service.heldByCommands("p", "s"), null); assert.equal(s.nudged.length, 1);
  steps.length = 0; await s.stop(); assert.deepEqual(steps, [], "none is at work: nothing is asked");
  assert.equal(s.service.toldOfStopped("s"), null, "nothing of its own was stopped");
});

test("one that will not stop: it is answered soon, and says so; no command is touched, and the words go", async () => {
  let looks = 0, tries = 0, end = (_: boolean | Error) => {}; const s = session({ helpersAtWork: () => true, leftByHelpers: async () => { looks += 1; return []; },
    stopHelpers: () => { tries += 1; return new Promise((done, fail) => { end = value => value instanceof Error ? fail(value) : done(value); }); } });
  const from = Date.now(), answer = await s.stop(); assert.equal(answer.helpersAtWork, true); assert.ok(Date.now() - from < 3_000, "not held up by it");
  assert.match(await s.service.heldByCommands("p", "s") ?? "", /^COMMANDS_STILL_RUNNING: /);
  end(false); await tick(); assert.equal(await s.service.heldByCommands("p", "s"), null); assert.deepEqual([looks, tries, s.nudged.length], [0, 1, 1]);
  // Asked for again it is tried again; an engine that does not answer is no more than one that will not stop.
  const again = s.stop(); await tick(); end(new Error("no answer")); assert.equal((await again).helpersAtWork, true); assert.deepEqual([looks, tries, s.nudged.length], [0, 2, 2]);
  assert.equal(await s.service.heldByCommands("p", "s"), null);
});

test("who looks at it is told once; what could not be told is told later", async () => {
  const told: string[] = []; let fails = true;
  const s = session({ announce: async (projectId, sessionId) => { if (fails) throw new Error("the database is away"); told.push(`${projectId} ${sessionId}`); } });
  s.service.helpersChanged("p", "s"); await tick(); assert.deepEqual(told, []);
  fails = false; await s.service.tick(); await tick(); assert.deepEqual(told.splice(0), ["p s"]);
  s.service.helpersChanged("p", "s"); await tick(); assert.deepEqual(told.splice(0), ["p s"]);
  await s.service.tick(); await tick(); assert.deepEqual(told, []);
});
