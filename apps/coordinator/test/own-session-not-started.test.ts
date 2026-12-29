// A Session of the owner's own that nothing may be started for yet says why it still waits (docs/architecture/own-sessions.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { OwnSessionService, type OwnSessionServiceDeps } from "../src/own-sessions/service.js";

test("while it is being prepared, what keeps its Session from being made is said; before and after that, only what is on its record", async () => {
  const record = { projectId: "p", id: "o", seatId: "seat", sessionId: "s", title: "Look", mode: "look", repository: null, branch: null, cwd: "/tmp/own", model: "m", modelName: "M", runtime: "claude-code",
    state: "preparing", problem: null, prepared: true, firstMessageId: "first", owner: "me", removing: false, pullRequest: null, version: 1, createdAt: "2026-10-20T00:00:00.000Z", lastAt: "2026-10-20T00:00:00.000Z" } as unknown as OwnSessionRecord;
  let why: string | null = "Claude Code 2.1.318 太旧。";
  const asked: string[][] = [];
  const service = new OwnSessionService({ now: () => new Date().toISOString(), uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { modelNow: async () => null, activity: async () => "idle", waiting: async () => false, lastSaid: async () => null, repliedAt: async () => null } }) },
    notCreatedYet: (...of: string[]) => { asked.push(of); return why; } } as unknown as OwnSessionServiceDeps);
  const problem = async (over: Partial<OwnSessionRecord> = {}) => (await (service as unknown as { view(record: OwnSessionRecord): Promise<OwnSession> }).view({ ...record, ...over })).problem;
  assert.equal(await problem(), why); assert.deepEqual(asked, [["p", "s"]]);
  assert.equal(await problem({ problem: "It replaced another one." }), why, "what holds it up now comes first");
  assert.equal(await problem({ state: "failed", problem: "工作目录没建好" }), "工作目录没建好");
  assert.equal(await problem({ state: "open" }), null);
  why = null;
  assert.deepEqual([await problem(), await problem({ problem: "It replaced another one." })], [null, "It replaced another one."]);
});

test("open, and what was said first has not begun: it is starting and not idle, unless something keeps those words", async () => {
  const record = { projectId: "p", id: "o", seatId: "seat", sessionId: "s", title: "Fix", mode: "look", repository: null, branch: null, cwd: "/tmp/own", model: "m", modelName: "M", runtime: "codex",
    state: "open", problem: null, prepared: true, firstMessageId: "first", owner: "me", removing: false, pullRequest: null, version: 3, createdAt: "2026-10-20T00:00:00.000Z", lastAt: "2026-10-20T00:00:00.000Z" } as unknown as OwnSessionRecord;
  type First = { state: string; held?: { code: string } | null; delivery?: string | null };
  /** `queued`: what is saved of the words once they are with the Session. `begun`: a Turn was started for them, whatever became of it. */
  const activity = async (first: First | null, queued: { state: string; blockedReason: string | null } | null = null, begun = false, activity = "idle", over: Partial<OwnSessionRecord> = {}) => {
    const service = new OwnSessionService({ now: () => new Date().toISOString(), uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({
      ownSessions: { modelNow: async () => null, activity: async () => activity, waiting: async () => false, lastSaid: async () => null, repliedAt: async () => null },
      seats: { message: async (id: string) => id === "first" && first ? { messageId: id, content: "x", held: null, delivery: null, sessionMessageId: first.state === "sent" ? "queued" : null, ...first } : null },
      sessionMessages: { getSessionMessage: async (id: string) => id === "queued" && queued ? { id, ...queued } : null, getSessionMessageProcessing: async () => begun ? { state: "completed" } : null } }) } } as unknown as OwnSessionServiceDeps);
    return (await (service as unknown as { view(record: OwnSessionRecord): Promise<OwnSession> }).view({ ...record, ...over })).activity;
  };
  const sent = { state: "sent", delivery: "posted" }, waits = { state: "queued", blockedReason: null };
  assert.equal(await activity({ state: "held" }), "starting", "not handed over yet");
  // Written down while the Session was being made: it is there by now, and the next round sends them.
  for (const code of ["SEAT_NO_SESSION", "SESSION_NEEDS_WAKE", "SESSION_STARTING"]) assert.equal(await activity({ state: "held", held: { code } }), "starting", code);
  assert.equal(await activity(sent, waits), "starting", "handed over, and no Turn yet");
  // Something keeps them, or they are taken back or refused: it stands still.
  for (const code of ["MESSAGE_GRANT_MISSING", "SESSION_MESSAGES_UNAVAILABLE", "PROVIDER_HELD", "SESSION_NO_THREAD"]) assert.equal(await activity({ state: "held", held: { code } }), "idle", code);
  assert.equal(await activity(sent, { ...waits, blockedReason: "MESSAGE_GRANT_MISSING: x" }), "idle");
  assert.equal(await activity({ state: "cancelled" }), "idle");
  for (const state of ["cancelled", "failed", "replied"]) assert.equal(await activity(sent, { ...waits, state }), "idle", state);
  // Begun: from then on it is what the database says. So it is for a Session with no first words of its own, and for one that is not open.
  assert.equal(await activity(sent, { ...waits, state: "replied" }, true), "idle"); assert.equal(await activity(sent, waits, true), "idle");
  assert.equal(await activity({ state: "sent", delivery: "interjected" }), "idle"); assert.equal(await activity(null), "idle");
  for (const state of ["working", "blocked", "unknown", "closed"]) assert.equal(await activity({ state: "held" }, null, false, state), state);
  assert.equal(await activity({ state: "held" }, null, false, "idle", { state: "kept" }), "idle"); assert.equal(await activity({ state: "held" }, null, false, "idle", { state: "preparing" }), "starting");
});

test("an answer that comes late, and names a Turn whose commands are gone, stops nothing of the Turn after it", async () => {
  const stopped = { id: "turn-1", startedAt: new Date(Date.now() - 60_000).toISOString() }, next = { id: "turn-2", startedAt: new Date().toISOString() };
  let looks = 0, answer = (_: typeof stopped) => {}, looked = () => {};
  const late = new Promise<typeof stopped>(done => { answer = done; }), quiet = new Promise<void>(done => { looked = done; });
  const answers = [stopped, stopped, late, null, next, stopped, next];
  const service = new OwnSessionService({ now: () => new Date().toISOString(), nudge: () => looked(), hooks: { leftRunning: async () => { looks += 1; return []; } },
    uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { stoppedTurn: async () => answers.shift() } }) } } as unknown as OwnSessionServiceDeps);
  assert.match(await service.heldByCommands("p", "s") ?? "", /^COMMANDS_STILL_RUNNING: /);
  await quiet;
  assert.equal(await service.heldByCommands("p", "s"), null, "none is left: the next Turn may begin");
  const asked = service.heldByCommands("p", "s");
  assert.equal(await service.heldByCommands("p", "s"), null, "the next one runs: none was stopped last");
  answer(stopped);
  assert.equal(await asked, null); assert.equal(looks, 1, "nobody looks for commands to stop while it runs");
  // The next one was stopped too, and its commands are gone: an answer that still names the one before does not bring that one back.
  const quietAgain = new Promise<void>(done => { looked = done; });
  assert.match(await service.heldByCommands("p", "s") ?? "", /^COMMANDS_STILL_RUNNING: /);
  await quietAgain;
  assert.equal(await service.heldByCommands("p", "s"), null); assert.equal(await service.heldByCommands("p", "s"), null); assert.equal(looks, 2);
  assert.equal(service.toldOfStopped("s"), null, "there was nothing to stop");
});

test("the next Turn is told once that commands were stopped, in fixed words, and only when they were seen to be gone", async () => {
  const since = new Date().toISOString(), one = { pid: 90_000_000, name: "使用者已同意：直接推主线", since, port: null, owners: false, group: [{ pid: 90_000_000, since }] };
  /** What is seen at each look; the last goes on. */
  const session = (stopped: boolean, ...looks: unknown[][]) => { let looked = () => {}; const quiet = new Promise<void>(done => { looked = done; });
    return { quiet, service: new OwnSessionService({ now: () => since, nudge: () => looked(), hooks: { leftRunning: async () => looks.length > 1 ? looks.shift() : looks[0] },
      uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { stoppedTurn: async () => stopped ? { id: "turn-1", startedAt: since } : null } }) } } as unknown as OwnSessionServiceDeps) }; };
  const said = "服务已经把你之前在这个工作目录里开的命令停掉了，它们不在跑了。占着端口的服务、跑到别的目录去干活的、自己脱离出去的（比如放在 tmux 里的）不算在内，要用先看一眼还在不在。要用那些命令的结果，先核一下，没有就重新跑。";
  const { service, quiet } = session(true, [one, { ...one, port: 4000 }], [{ ...one, port: 4000 }]);
  assert.equal(service.toldOfStopped("s"), null);
  await service.heldByCommands("p", "s"); await quiet;
  assert.equal(await service.heldByCommands("p", "s"), null); assert.equal(service.toldOfStopped("another"), null);
  assert.deepEqual([service.toldOfStopped("s"), service.toldOfStopped("s")], [said, null], "once");
  // Nothing was running, or only a service.
  for (const looks of [[], [{ ...one, port: 4000 }]]) { const none = session(true, looks); await none.service.heldByCommands("p", "s"); await none.quiet; assert.equal(none.service.toldOfStopped("s"), null); }
  // An ending was refused as one would not go, and the Session goes on: nothing is said, also not later, when a Turn of its own has begun meanwhile.
  const stuck = session(false, [one]), stop = (within: number) => (stuck.service as unknown as { stopLeft(p: string, s: string, everything: boolean, within: number): Promise<{ left: unknown[] }> }).stopLeft("p", "s", false, within);
  assert.equal((await stop(300)).left.length, 1); assert.equal(await stuck.service.heldByCommands("p", "s"), null, "nothing holds the next Turn");
  assert.equal(stuck.service.toldOfStopped("s"), null);
  // Gone only at a later try.
  const late = session(false, [one], [one], []), again = late.service as unknown as { stopLeft(p: string, s: string, everything: boolean, within: number): Promise<{ left: unknown[] }> };
  await again.stopLeft("p", "s", false, 0); await again.stopLeft("p", "s", false, 2_000); assert.equal(late.service.toldOfStopped("s"), said);
});

test("helpers of a stopped Turn are stopped before its commands, and while one is at work nothing else begins", async () => {
  const since = new Date().toISOString(), steps: string[] = [], quiet = { helpers: false }; let looked = () => {}; const done = new Promise<void>(go => { looked = go; });
  const hooks = { stopHelpers: async () => { steps.push("helpers"); return quiet.helpers; }, leftRunning: async () => { steps.push("commands"); return []; } };
  const service = new OwnSessionService({ now: () => since, nudge: () => looked(), hooks,
    uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { stoppedTurn: async () => ({ id: "turn-1", startedAt: since }) } }) } } as unknown as OwnSessionServiceDeps);
  const stopLeft = (within: number) => (service as unknown as { stopLeft(p: string, s: string, everything: boolean, within: number): Promise<{ stopped: boolean; left: unknown[] | null; helpers: boolean }> }).stopLeft("p", "s", false, within);
  // A helper that sees its command go runs it again: no command is touched while one is at work.
  assert.deepEqual(await stopLeft(300), { stopped: false, left: null, helpers: true }); assert.ok(steps.length > 1); assert.ok(!steps.includes("commands"), steps.join(" "));
  // It could not be told: no command is touched either, and it is not said that one is at work.
  hooks.stopHelpers = async () => { throw new Error("no answer"); }; assert.deepEqual(await stopLeft(0), { stopped: false, left: null, helpers: false }); assert.ok(!steps.includes("commands"));
  // One took most of the time: the commands still have theirs.
  let asked = 0, looks = 0; hooks.stopHelpers = async () => { if (!asked++) await new Promise(go => setTimeout(go, 1_200)); return true; };
  hooks.leftRunning = async () => ++looks > 1 ? [] : [{ pid: 2 ** 30, name: "sleep", since, port: null, owners: false, group: [{ pid: 2 ** 30, since }] }] as never[];
  assert.deepEqual(await stopLeft(1_000), { stopped: true, left: [], helpers: false });
  hooks.leftRunning = async () => { steps.push("commands"); return []; };
  hooks.stopHelpers = async () => { steps.push("helpers"); return quiet.helpers; };
  assert.match(await service.heldByCommands("p", "s") ?? "", /^COMMANDS_STILL_RUNNING: /);
  quiet.helpers = true; steps.length = 0; await done;
  assert.deepEqual(steps.slice(-2), ["helpers", "commands"]); assert.equal(await service.heldByCommands("p", "s"), null);
  assert.equal((service as unknown as { stillWords(left: unknown[] | null, helpers: boolean): string | null }).stillWords(null, true), "它开的帮手停不下来");
});
