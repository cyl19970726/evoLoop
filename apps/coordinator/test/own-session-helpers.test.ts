// The helpers an own Session's engine opened, at work after its Turn is over (docs/architecture/own-sessions.md, 帮手还在干): said, and stopped when the
// owner says so. Nothing here is a real process: the numbers belong to none.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "@evoloop/contracts";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { OwnSessionService, type OwnSessionHooks, type OwnSessionServiceDeps } from "../src/own-sessions/service.js";

const record = { projectId: "p", id: "o", seatId: "seat", sessionId: "s", title: "Look", mode: "look", repository: null, branch: null, cwd: "/tmp/own", model: "m", modelName: "M", runtime: "codex",
  state: "open", problem: null, prepared: true, firstMessageId: "first", owner: "me", removing: false, pullRequest: null, version: 1, createdAt: "2026-01-01T00:00:00.000Z", lastAt: "2026-01-01T00:00:00.000Z" } as unknown as OwnSessionRecord;
const since = "2026-01-01T00:00:00.000Z", me = { actorId: "me" } as Principal, tick = () => new Promise(done => setImmediate(done));
type Seen = Awaited<ReturnType<NonNullable<OwnSessionHooks["leftRunning"]>>>[number];
const process = (pid: number, over: Partial<Seen> = {}) => ({ pid, name: "sleep", since, port: null, loose: true, holds: false, owners: false, helpers: true, group: [{ pid, since }], ...over }) as Seen;

function session(hooks: OwnSessionHooks, over: Partial<OwnSessionServiceDeps> = {}) {
  const nudged: number[] = [], service = new OwnSessionService({ now: () => new Date().toISOString(), canWrite: () => true, nudge: () => { nudged.push(Date.now()); }, hooks, records: async () => [],
    uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { stoppedTurn: async () => null, modelNow: async () => null, activity: async () => "idle", waiting: async () => false, lastSaid: async () => null, repliedAt: async () => null } }) }, ...over } as unknown as OwnSessionServiceDeps);
  service.own = async () => record;
  const view = () => (service as unknown as { view(record: OwnSessionRecord): Promise<OwnSession> }).view(record); service.get = view;
  return { service, nudged, view, stop: () => service.stopHelpers(me, "p", "o") };
}

test("one at work is said, and with none there is no such entry; the Session itself is idle all the same", async () => {
  let atWork = true; const s = session({ helpersAtWork: id => id === "s" && atWork }), during = await s.view();
  assert.deepEqual([during.helpersAtWork, during.activity], [true, "idle"]);
  atWork = false; assert.ok(!("helpersAtWork" in await s.view())); assert.ok(!("helpersAtWork" in await session({}).view()), "an engine that does not tell");
});

test("stopped by the owner: the helpers first, then what they left and nothing else; words said meanwhile wait, and go after it", async () => {
  const steps: string[] = [], others = [process(2 ** 30 + 1, { helpers: false }), process(2 ** 30 + 2, { port: 4000 }), process(2 ** 30 + 3, { owners: true })];
  let atWork = true, go = () => {}; const asked = new Promise<void>(done => { go = done; });
  const s = session({ helpersAtWork: () => atWork, commandsStopped: (...of) => { steps.push(`told ${of.join(" ")}`); },
    stopHelpers: async (projectId, sessionId, besideTurn) => { steps.push(`helpers ${projectId} ${sessionId} ${besideTurn}`); await asked; atWork = false; return true; },
    leftRunning: async () => { steps.push("commands"); return steps.filter(step => step === "commands").length > 1 ? others : [process(2 ** 30), ...others]; } });
  assert.equal(await s.service.heldByCommands("p", "s"), null, "words go straight to it while they work");
  const first = s.stop(), second = s.stop(); await tick();
  assert.equal(await s.service.heldByCommands("p", "s"), "COMMANDS_STILL_RUNNING: 正在停它开的帮手，停好就送"); assert.equal(await s.service.heldByCommands("p", "another"), null); assert.equal(s.nudged.length, 0);
  go(); assert.ok(!("helpersAtWork" in await first)); await second;
  assert.deepEqual(steps, ["helpers p s true", "commands", "commands", "told p s"], "asked once, though it was pressed twice, and never again for what is not theirs");
  assert.equal(await s.service.heldByCommands("p", "s"), null); assert.equal(s.nudged.length, 1);
  assert.equal(s.service.toldOfStopped("s"), null, "nothing of its own was stopped");
  await s.stop(); assert.equal(steps.length, 4, "none is at work: nothing is asked");
});

test("one that will not stop: it is answered soon, and says so; no command is touched, and the words go", async () => {
  let looks = 0, tries = 0, end = (_: boolean | Error) => {}; const s = session({ helpersAtWork: () => true, leftRunning: async () => { looks += 1; return []; },
    stopHelpers: () => { tries += 1; return new Promise((done, fail) => { end = value => value instanceof Error ? fail(value) : done(value); }); } });
  const began = Date.now(), answer = await s.stop(); assert.equal(answer.helpersAtWork, true); assert.ok(Date.now() - began < 3_000, "not held up by it");
  assert.match(await s.service.heldByCommands("p", "s") ?? "", /^COMMANDS_STILL_RUNNING: /);
  end(false); await tick(); assert.equal(await s.service.heldByCommands("p", "s"), null); assert.deepEqual([looks, tries, s.nudged.length], [0, 1, 1]);
  // Asked for again it is tried again; an engine that does not answer is no more than one that will not stop.
  const again = s.stop(); await tick(); end(new Error("no answer")); assert.equal((await again).helpersAtWork, true); assert.deepEqual([looks, tries, s.nudged.length], [0, 2, 2]);
  assert.equal(await s.service.heldByCommands("p", "s"), null);
});

test("who looks at it is told; what could not be told is told later, and after a start all that are open are told once", async () => {
  const told: string[] = []; let fails = true;
  const records = [record, { ...record, id: "k", sessionId: "kept", state: "kept" }] as OwnSessionRecord[];
  const s = session({ announce: async (projectId, sessionId) => { if (fails) throw new Error("the database is away"); told.push(`${projectId} ${sessionId}`); } }, { records: async () => records });
  s.service.kick = async () => {};
  s.service.helpersChanged("p", "s"); await tick(); assert.deepEqual(told, []);
  fails = false; await s.service.tick(); await tick(); assert.deepEqual(told.splice(0), ["p s"], "together with those told at the start");
  s.service.helpersChanged("p", "s"); await tick(); assert.deepEqual(told.splice(0), ["p s"]);
  await s.service.tick(); await tick(); assert.deepEqual(told, []);
});
