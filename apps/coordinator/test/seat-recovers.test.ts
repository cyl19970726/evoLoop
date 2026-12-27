import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { SeatBlock } from "@evoloop/contracts/seats";
import { pausedForOf, recoveryHold } from "@evoloop/contracts/session-messages";
import { recoveryBlock } from "../src/seats/blocks.js";
import { SeatService } from "../src/seats/service.js";

const projectId = randomUUID(), seatId = randomUUID(), sessionId = randomUUID(), messageId = randomUUID();
const owner = { actorId: "owner", projectIds: [projectId], permissions: ["session"] as const };
type Gate = Parameters<typeof recoveryHold>[0];
const itself: Gate = { phase: "blocked", selfReleasing: true }, somebody: Gate = { phase: "blocked" };

/** One message at a seat whose Session is stopped by `gate`: kept at the seat with `held`, or queued in that Session. */
const read = (gate: Gate, readOnly: boolean, held: SeatBlock | null, more: { wait?: string; retrying?: string } = {}) => {
  const row = { projectId, seatId, messageId, senderActorId: "owner", content: "x", context: null, state: held ? "held" : "sent", delivery: held ? null : "posted",
    sessionId: held ? null : sessionId, sessionMessageId: held ? null : messageId, held, waitCode: null, version: 1, createdAt: "t", updatedAt: "t" };
  const reader = { sessionMessages: { getSessionMessage: async () => ({ state: "queued", blockedReason: more.wait ?? null }) },
    seats: { message: async () => row, get: async () => ({ seatId, currentSessionId: sessionId }), attachments: async () => [], unsettled: async () => null,
      busy: async () => false, retrying: async () => more.retrying ? { blockedReason: more.retrying } : null,
      stop: async (_session: string, only?: boolean) => ({ held: recoveryHold({ ...gate, readOnly: only === true }), ...pausedForOf(gate.providerHold) }) } };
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

test("words kept at a seat are written down again when only what goes with the reason changed", async () => {
  const saved: SeatBlock[] = [], paused = recoveryBlock(recoveryHold({ phase: "blocked", providerHold: "quota_exhausted" })!), soon = recoveryBlock(recoveryHold(itself)!);
  const keep = (held: SeatBlock, block: SeatBlock) => Object.assign(Object.create(SeatService.prototype), { save: async (_row: unknown, change: { held: SeatBlock }) => { saved.push(change.held); } }).keep({ held }, block);
  await keep(paused, paused); await keep(soon, soon); assert.deepEqual(saved, []);
  const { pausedFor: _pausedFor, ...nameless } = paused, { recovers: _recovers, ...silent } = soon;
  await keep(nameless, paused); await keep(silent, soon); assert.deepEqual(saved, [paused, soon]);
});

test("words that wait in a Session whose own gate is open say it too: sent again by itself, and what the model service is paused for", async () => {
  const open: Gate = { phase: "open" };
  const retrying = "RATE_LIMITED: x", again = (await read(open, false, null, { retrying })).waiting!;
  assert.deepEqual([again.code, again.canRelease, again.recovers], ["RATE_LIMITED", false, true]);
  assert.equal("recovers" in (await read(open, true, null, { retrying })).waiting!, false);
  // Not while the model service is paused since, nor when the one that is sent again, or this one, now needs somebody: all of them wait behind that.
  for (const providerHold of ["authentication_failed", "quota_exhausted"]) assert.equal("recovers" in (await read({ ...open, providerHold }, false, null, { retrying })).waiting!, false, providerHold);
  assert.equal("recovers" in (await read(open, false, null, { retrying: "MESSAGE_BUDGET_EXHAUSTED: x" })).waiting!, false);
  assert.equal("recovers" in (await read(open, false, null, { retrying, wait: "MESSAGE_GRANT_MISSING: x" })).waiting!, false);
  for (const readOnly of [false, true]) for (const [providerHold, pausedFor] of [["quota_exhausted", "quota"], ["authentication_failed", "login"]] as const) {
    const waits = (await read({ ...open, providerHold }, readOnly, null, { wait: "PROVIDER_HELD: x" })).waiting!;
    assert.deepEqual([waits.code, waits.pausedFor, "canRelease" in waits, "recovers" in waits], ["PROVIDER_HELD", pausedFor, false, false]);
  }
  // The pause is over, and the message still has the reason it was saved with.
  assert.equal("pausedFor" in (await read(open, false, null, { wait: "PROVIDER_HELD: x" })).waiting!, false);
});
