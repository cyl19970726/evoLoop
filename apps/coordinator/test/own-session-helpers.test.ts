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
import { tools } from "../src/scene/processes.js";

const record = { projectId: "p", id: "o", seatId: "seat", sessionId: "s", title: "Look", mode: "look", repository: null, branch: null, cwd: "/tmp/own", model: "m", modelName: "M", runtime: "codex",
  state: "open", problem: null, prepared: true, firstMessageId: "first", owner: "me", removing: false, pullRequest: null, version: 1, createdAt: "2026-01-01T00:00:00.000Z", lastAt: "2026-01-01T00:00:00.000Z" } as unknown as OwnSessionRecord;
const me = { actorId: "me" } as Principal, tick = () => new Promise(done => setImmediate(done));
type Seen = Awaited<ReturnType<NonNullable<OwnSessionHooks["leftRunning"]>>>[number];
/** The commands on the made-up machine, and what was sent to them. */
const [theirs, own, served, terminal] = [5_000_010, 5_000_011, 5_000_012, 5_000_013], sent: string[] = [], real = { ...tools }, began = new Date(2026, 0, 1, 10).toISOString();
const command = (pid: number, over: Partial<Seen> = {}) => ({ pid, name: "sleep", since: began, port: null, loose: true, holds: false, owners: false, helpers: true, group: [{ pid, since: began }], ...over }) as Seen;
let machine = "";
before(() => {
  machine = mkdtempSync(join(tmpdir(), "helpers-")); const line = (pid: number | string, ppid: number, args: string) => `${pid} ${ppid} 501 S ?? Thu Jan 1 10:00:00 2026 ${args}`;
  const rows = [line(1, 0, "/sbin/launchd"), line(process.pid, 1, "node service"), ...[theirs, own, served, terminal].map(pid => line(pid, 1, "sleep 60"))];
  writeFileSync(join(machine, "ps"), `#!/bin/sh\ncat <<'END'\n${rows.join("\n")}\nEND\necho "${line("$$", process.pid, "ps")}"\n`); chmodSync(join(machine, "ps"), 0o755);
  Object.assign(tools, { ps: join(machine, "ps"), kill: (pid: number, signal: string) => { sent.push(`${signal} ${pid}`); } });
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

test("stopped by the owner: the helpers first, then what they left and nothing else; words said meanwhile wait, and go after it", async () => {
  const steps: string[] = [], others = [command(own, { helpers: false }), command(served, { port: 4000 }), command(terminal, { owners: true })];
  let atWork = true, left = [command(theirs), ...others], go = () => {}; const asked = new Promise<void>(done => { go = done; });
  const s = session({ helpersAtWork: () => atWork, commandsStopped: (...of) => { steps.push(`told ${of.join(" ")}`); },
    stopHelpers: async (projectId, sessionId, besideTurn) => { steps.push(`helpers ${projectId} ${sessionId} ${besideTurn}`); await asked; atWork = false; return true; },
    leftRunning: async () => { steps.push("commands"); const seen = left; left = others; return seen; } });
  assert.equal(await s.service.heldByCommands("p", "s"), null, "words go straight to it while they work");
  const first = s.stop(), second = s.stop(); await tick();
  assert.equal(await s.service.heldByCommands("p", "s"), "COMMANDS_STILL_RUNNING: 正在停它开的帮手，停好就送"); assert.equal(await s.service.heldByCommands("p", "another"), null); assert.equal(s.nudged.length, 0);
  go(); assert.ok(!("helpersAtWork" in await first)); await second;
  assert.deepEqual(steps, ["helpers p s true", "commands", "commands", "told p s"], "asked once, though it was pressed twice, and never again for what is not theirs");
  assert.deepEqual(sent, [`SIGSTOP ${theirs}`, `SIGKILL ${theirs}`]);
  assert.equal(await s.service.heldByCommands("p", "s"), null); assert.equal(s.nudged.length, 1);
  steps.length = 0; await s.stop(); assert.deepEqual(steps, [], "none is at work: nothing is asked");
  // Nothing of its own was stopped: the model is not told so, neither now nor when its next Turn is stopped and leaves nothing.
  left = []; await (s.service as unknown as { stopLeft(projectId: string, sessionId: string, everything: boolean): Promise<unknown> }).stopLeft("p", "s", false);
  assert.equal(s.service.toldOfStopped("s"), null);
});

test("one that will not stop: it is answered soon, and says so; no command is touched, and the words go", async () => {
  let looks = 0, tries = 0, end = (_: boolean | Error) => {}; const s = session({ helpersAtWork: () => true, leftRunning: async () => { looks += 1; return []; },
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
