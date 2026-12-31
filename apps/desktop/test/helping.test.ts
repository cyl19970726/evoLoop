import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSessionHelper } from "@evoloop/contracts/own-sessions";
import type { WorkspaceEntry, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import { afterHelpers, goingOn, handedIn, pickUpMs } from "../src/renderer/pages/agent/helping";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const helper = (id: string, state: OwnSessionHelper["state"], ended: number | null = 10): OwnSessionHelper =>
  ({ id, asked: id, state, startedAt: at(1), endedAt: state === "working" ? null : at(ended!) });
const turn = (more: Partial<WorkspaceTurn> = {}) => ({ id: "t1", state: "completed", failure: null, completedAt: at(5), ...more }) as unknown as WorkspaceTurn;
const words = (more: Record<string, unknown> = {}) => ({ id: "q", kind: "message", role: "input", state: "completed", body: "做", ...more }) as unknown as WorkspaceEntry;
const served = (more: Record<string, unknown> = {}) => words({ id: "s", said: "helpers_done", ...more });
const now = Date.parse(at(11));

test("all over after its Turn: it is said to be going on, for a short while", () => {
  const list = [helper("a", "done"), helper("b", "failed", 8)];
  assert.deepEqual(afterHelpers(list, turn(), [words()], now), { is: "coming", until: Date.parse(at(10)) + pickUpMs });
  assert.equal(afterHelpers(list, turn(), [words()], Date.parse(at(10)) + pickUpMs), null);
  assert.equal(handedIn(list), 1);
});

test("nothing is said while one works, when one was stopped, when it saw them all, or when its Turn did not get done", () => {
  for (const list of [[], [helper("a", "done"), helper("b", "working")], [helper("a", "done"), helper("b", "stopped")], [helper("a", "done", 4)]])
    assert.equal(afterHelpers(list, turn(), [words()], now), null);
  for (const bad of [turn({ state: "interrupted" }), turn({ failure: {} as never }), turn({ state: "running", completedAt: null }), null])
    assert.equal(afterHelpers([helper("a", "done")], bad, [words()], now), null);
});

test("after five times in a row it is the person's to say, until they have", () => {
  const five = [words(), ...[1, 2, 3, 4, 5].map(n => served({ id: `s${n}` }))];
  assert.deepEqual(afterHelpers([helper("a", "done")], turn(), five, now + 600_000), { is: "yours" });
  assert.equal(afterHelpers([helper("a", "done")], turn(), [...five, words({ id: "q2" })], now + 600_000), null);
  // One the service took back for the person's own words is not counted.
  assert.equal(afterHelpers([helper("a", "done")], turn(), [...five.slice(0, 5), served({ outcome: "cancelled" })], now + 600_000), null);
});

test("it goes on with what they answered when the last words that went in are the service's", () => {
  assert.equal(goingOn([words(), served()]), true);
  assert.equal(goingOn([served(), words()]), false);
  assert.equal(goingOn([words(), served({ outcome: "cancelled" })]), false);
  assert.equal(goingOn([]), false);
});
