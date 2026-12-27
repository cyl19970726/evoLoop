import assert from "node:assert/strict";
import { test } from "node:test";
import { toRedo } from "../src/shared/goal-map";
import type { StandsAt, Waits } from "../src/shared/steps";

test("sent back is 返工 only where it is still to be made again: not while the last Run's end is not known, nor while it first waits for somebody", () => {
  const row = (id: string, waits: Waits, more: Partial<StandsAt> = {}) => ({ id, at: { back: true, waits, ...more } });
  const rows = [row("again", "again"), row("assign", "assign"), row("work", "work"), row("queued", "turn"), row("unsure", "unsure"),
    row("to-take", "take", { person: true }), row("in-hand", "turn", { person: true }), row("held", "held"), row("check", "check"), row("task", "task"),
    row("never", "work", { back: false }), { id: "not-told" }];
  assert.deepEqual(toRedo(rows), ["again", "assign", "work", "queued"]);
});
