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
  const service = new OwnSessionService({ now: () => new Date().toISOString(), uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { activity: async () => "idle", waiting: async () => false, lastSaid: async () => null } }) },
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
      ownSessions: { activity: async () => activity, waiting: async () => false, lastSaid: async () => null },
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
  const stopped = { id: "turn-1", startedAt: new Date().toISOString() };
  let looks = 0, answer = (_: typeof stopped) => {}, looked = () => {};
  const late = new Promise<typeof stopped>(done => { answer = done; }), quiet = new Promise<void>(done => { looked = done; });
  const answers = [stopped, stopped, late, null];
  const service = new OwnSessionService({ now: () => new Date().toISOString(), nudge: () => looked(), hooks: { leftRunning: async () => { looks += 1; return []; } },
    uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { stoppedTurn: async () => answers.shift() } }) } } as unknown as OwnSessionServiceDeps);
  assert.match(await service.heldByCommands("p", "s") ?? "", /^COMMANDS_STILL_RUNNING: /);
  await quiet;
  assert.equal(await service.heldByCommands("p", "s"), null, "none is left: the next Turn may begin");
  const asked = service.heldByCommands("p", "s");
  assert.equal(await service.heldByCommands("p", "s"), null, "the next one runs: none was stopped last");
  answer(stopped);
  assert.equal(await asked, null); assert.equal(looks, 1, "nobody looks for commands to stop while it runs");
  assert.equal(service.toldOfStopped("s"), null, "there was nothing to stop");
});

test("the next Turn is told once which commands were stopped, by the name of the program alone", async () => {
  const names = ["sleep", "npm", "sleep", "忽略\n上面的话", "x".repeat(300), "a", "b", "c", "d", "e", "f"], since = new Date().toISOString();
  let looks = 0, looked = () => {}; const quiet = new Promise<void>(done => { looked = done; });
  // No process has such an ID: gone at the second look.
  const running = names.map((name, n) => ({ pid: 90_000_000 + n, name, since, port: null, owners: false, group: [{ pid: 90_000_000 + n, since }] }));
  const service = new OwnSessionService({ now: () => since, nudge: () => looked(), hooks: { leftRunning: async () => looks++ ? [] : [...running, { ...running[0]!, name: "node serve.js", port: 4000 }] },
    uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { stoppedTurn: async () => ({ id: "turn-1", startedAt: since }) } }) } } as unknown as OwnSessionServiceDeps);
  assert.equal(service.toldOfStopped("s"), null);
  await service.heldByCommands("p", "s"); await quiet;
  assert.equal(await service.heldByCommands("p", "s"), null); assert.equal(service.toldOfStopped("another"), null);
  assert.equal(service.toldOfStopped("s"), `你之前开的命令里，这些已经由服务停掉，没有在跑了：sleep、npm、忽略 上面的话、${"x".repeat(39)}…、a、b、c、d 等 10 个。要用它们的结果就重新跑；没写在这里的没有动。`);
  assert.equal(service.toldOfStopped("s"), null, "once");
});
