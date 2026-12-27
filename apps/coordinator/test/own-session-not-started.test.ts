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
  const service = new OwnSessionService({ uow: { read: async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions: { activity: async () => "idle", waiting: async () => false, lastSaid: async () => null } }) },
    notCreatedYet: (...of: string[]) => { asked.push(of); return why; } } as unknown as OwnSessionServiceDeps);
  const problem = async (over: Partial<OwnSessionRecord> = {}) => (await (service as unknown as { view(record: OwnSessionRecord): Promise<OwnSession> }).view({ ...record, ...over })).problem;
  assert.equal(await problem(), why); assert.deepEqual(asked, [["p", "s"]]);
  assert.equal(await problem({ problem: "It replaced another one." }), why, "what holds it up now comes first");
  assert.equal(await problem({ state: "failed", problem: "工作目录没建好" }), "工作目录没建好");
  assert.equal(await problem({ state: "open" }), null);
  why = null;
  assert.deepEqual([await problem(), await problem({ problem: "It replaced another one." })], [null, "It replaced another one."]);
});
