import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { SeatBlock } from "@evoloop/contracts/seats";
import { recoveryHold } from "@evoloop/contracts/session-messages";
import { recoveryBlock } from "../src/seats/blocks.js";
import { SeatService } from "../src/seats/service.js";

const projectId = randomUUID(), seatId = randomUUID(), sessionId = randomUUID(), messageId = randomUUID();
const owner = { actorId: "owner", projectIds: [projectId], permissions: ["session"] as const };
type Gate = Parameters<typeof recoveryHold>[0];
const itself: Gate = { phase: "blocked", selfReleasing: true }, somebody: Gate = { phase: "blocked" };

/** One message at a seat whose Session is stopped by `gate`: kept at the seat with `held`, or queued in that Session. */
const read = (gate: Gate, readOnly: boolean, held: SeatBlock | null) => {
  const row = { projectId, seatId, messageId, senderActorId: "owner", content: "x", context: null, state: held ? "held" : "sent", delivery: held ? null : "posted",
    sessionId: held ? null : sessionId, sessionMessageId: held ? null : messageId, held, waitCode: null, version: 1, createdAt: "t", updatedAt: "t" };
  const reader = { sessionMessages: { getSessionMessage: async () => ({ state: "queued", blockedReason: null }) },
    seats: { message: async () => row, get: async () => ({ seatId, currentSessionId: sessionId }), attachments: async () => [], unsettled: async () => null,
      recoveryHold: async (_session: string, only?: boolean) => recoveryHold({ ...gate, readOnly: only === true }) } };
  return new SeatService({ uow: { read: async (_project: string, work: (value: unknown) => unknown) => work(reader) }, readOnly } as never)
    .message(owner as never, projectId, seatId, messageId);
};

test("words at a seat say when what stopped them gets going by itself, and not where the service can only be read", async () => {
  assert.equal((await read(itself, false, null)).waiting!.recovers, true);
  assert.equal("recovers" in (await read(somebody, false, null)).waiting!, false);
  assert.equal("recovers" in (await read(itself, true, null)).waiting!, false);
  // Kept while the service could still write, with the marks of then.
  const kept = recoveryBlock(recoveryHold(itself)!);
  assert.equal(kept.recovers, true); assert.equal("recovers" in recoveryBlock(recoveryHold(somebody)!), false);
  assert.equal((await read(itself, false, kept)).held!.recovers, true);
  const reading = (await read(itself, true, kept)).held!;
  assert.equal("recovers" in reading, false); assert.match(reading.reason, /要等装上新版才会恢复/);
  // Kept by a service that did not know of it: nothing is made up.
  const { recovers: _recovers, ...older } = kept;
  assert.equal("recovers" in (await read(itself, false, older)).held!, false);
});

test("words at a seat say what the model service is paused for, also where the service can only be read", async () => {
  for (const [providerHold, pausedFor] of [["quota_exhausted", "quota"], ["authentication_failed", "login"]] as const) {
    const gate: Gate = { phase: "blocked", providerHold }, kept = recoveryBlock(recoveryHold(gate)!);
    assert.equal(kept.pausedFor, pausedFor);
    for (const readOnly of [false, true]) {
      assert.equal((await read(gate, readOnly, null)).waiting!.pausedFor, pausedFor);
      assert.equal((await read(gate, readOnly, kept)).held!.pausedFor, pausedFor);
    }
  }
  assert.equal("pausedFor" in recoveryBlock(recoveryHold(somebody)!), false); assert.equal("pausedFor" in (await read(somebody, false, null)).waiting!, false);
});
