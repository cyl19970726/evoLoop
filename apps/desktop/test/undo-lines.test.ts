// Where an undo stands in the conversation: at its moment, also among rows that carry no time of their own (Claude Code's replies and file changes).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatSegment } from "../src/shared/bridge";
import { rowBuilder, type Receipt } from "../src/renderer/pages/agent/rows";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 8, minute)).toISOString();
const message = (id: string, role: "input" | "assistant", turnId: string, occurredAt: string | null) =>
  ({ id, turnId, nativeItemId: id, kind: "message", role, phase: "unknown", state: "completed", body: id, occurredAt, origin: null, clientId: null,
    author: { kind: "actor", id: "owner", label: "owner" }, freshness: "persisted", truncated: false, nativeKind: null, observedAt: at(0) });
const turn = (id: string, from: number) => ({ id, state: "completed", failure: null, startedAt: at(from), completedAt: at(from + 2), origin: null });
const segments = (entries: unknown[], turns: unknown[]) => [{ sessionKey: "owned:s", handover: null, entries, turns }] as unknown as ChatSegment[];
const undone = (minute: number): Receipt => ({ id: "undo:u", at: at(minute), question: "", answer: "", undone: { files: 1, restored: null } });
const order = (parts: ChatSegment[], minute: number, more = false) => rowBuilder()(parts, new Set() as never, [undone(minute)], false, more).map(row => row.id).filter(id => id !== "working");

test("an undo stands before the Turn begun after it, though that Turn's reply says no time", () => {
  const talk = segments([message("q1", "input", "t1", at(0)), message("a1", "assistant", "t1", null), message("q2", "input", "t2", at(4)), message("a2", "assistant", "t2", null)],
    [turn("t1", 0), turn("t2", 10)]);
  const ids = order(talk, 5);
  assert.ok(ids.indexOf("receipt:undo:u") > ids.indexOf("q2") && ids.indexOf("receipt:undo:u") < ids.indexOf("a2"), ids.join(" "));
});

test("an undo from before what has been read waits until that is read, also where nothing read says a time", () => {
  const later = segments([message("a2", "assistant", "t2", null)], [turn("t2", 10)]);
  assert.deepEqual(order(later, 5, true), ["a2"]);
  assert.deepEqual(order(later, 13, true), ["a2", "receipt:undo:u"]);
  // All of it read: there is nowhere earlier for it to wait for.
  assert.deepEqual(order(later, 5), ["receipt:undo:u", "a2"]);
});
