import assert from "node:assert/strict";
import test from "node:test";
import { inSeatSegment, seatAssignRequest, seatSendRequest } from "../src/seats.js";

const id = "00000000-0000-4000-8000-000000000001";

test("a segment keeps what started inside its window", () => {
  const segment = { from: "2026-01-02T00:00:00.000Z", to: "2026-01-03T00:00:00.000Z" };
  assert.equal(inSeatSegment(segment, "2026-01-01T23:59:59.000Z"), false);
  assert.equal(inSeatSegment(segment, segment.from), true);
  assert.equal(inSeatSegment(segment, segment.to), false);
  assert.equal(inSeatSegment(segment, null), true);
  assert.equal(inSeatSegment({ from: null, to: null }, "2020-01-01T00:00:00.000Z"), true);
});

test("words for a seat interject unless the sender asks to queue", () => {
  assert.equal(seatSendRequest.parse({ operationId: id, messageId: id, content: " 你好 " }).whenBusy, "interject");
  assert.equal(seatSendRequest.safeParse({ operationId: id, messageId: id, content: "  " }).success, false);
});

test("a change of main Session names the tenure it replaces", () => {
  assert.equal(seatAssignRequest.safeParse({ operationId: id, sessionId: id, reason: "换" }).success, false);
});
