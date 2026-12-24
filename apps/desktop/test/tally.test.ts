/** Reading the goal map for the number alone (main/tally.ts), with each answer let go by hand. */
import assert from "node:assert/strict";
import test from "node:test";
import { Tally } from "../src/main/tally";
import type { GoalMap } from "../src/shared/goal-map";
import { goalMap } from "./fixture/goal-map";

const pause = (ms = 15) => new Promise(done => setTimeout(done, ms));
/** A map with this many Tasks waiting. */
const waiting = (count: number): GoalMap => { const map = goalMap(8); return { ...map, truncated: false, tasks: map.tasks.map((task, n) => ({ ...task, place: n < count ? "waiting_you" as const : "doing" as const })) }; };
function tally() {
  const asked: Array<(map: GoalMap) => void> = [];
  const made = new Tally({ read: () => new Promise<GoalMap>(done => asked.push(done)), link: () => ({ state: "online", chat: true }), mayRead: () => true, changed: () => undefined, onUnauthenticated: () => undefined,
    everyMs: () => 60_000, gatherMs: 1 });
  return { made, asked, count: () => made.snapshot().data?.tasks.length };
}

test("an answer that arrives after a page had the map does not take the place of what the page read", async t => {
  const { made, asked, count } = tally();
  t.after(() => made.close());
  made.stale(true); await pause();
  assert.equal(asked.length, 1);
  made.rest(); made.wake({ truncated: false, tasks: [{ id: "a", place: "waiting_you", since: null }] });
  asked[0]!(waiting(3)); await pause();
  assert.equal(count(), 1);
  assert.equal(made.snapshot().freshness, "current");
});

test("what is done while an answer is on its way is read right after it, not a minute later", async t => {
  const { made, asked, count } = tally();
  t.after(() => made.close());
  made.stale(true); await pause();
  made.stale(true);
  asked[0]!(waiting(3)); await pause();
  assert.equal(asked.length, 2);
  asked[1]!(waiting(2)); await pause();
  assert.equal(count(), 2);
  // A change that is not the person's own waits its turn.
  made.stale(); await pause();
  assert.equal(asked.length, 2);
});
