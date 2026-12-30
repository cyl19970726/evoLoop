// What a press of "停下" still stands for, while the Turn it was made on ends, its helpers go on, or something new begins.
import assert from "node:assert/strict";
import test from "node:test";
import { stands, type Press } from "../src/renderer/pages/agent/useStop";

const on = (more: Partial<Press> = {}): Press => ({ session: "s", turn: "t1", helpers: false, at: 0, slow: false, trouble: null, ...more });
const working = { session: "s", busy: true, turnId: "t1", helpers: false }, resting = { session: "s", busy: false, turnId: null, helpers: false }, helped = { ...resting, helpers: true };

test("a press on a Turn stands until that is over, and past it while its helpers are still being stopped", () => {
  assert.equal(stands(on(), working), true);
  assert.equal(stands(on({ turn: null }), working), true, "pressed before it was known which Turn it is");
  assert.equal(stands(on(), { ...working, turnId: null }), true);
  assert.equal(stands(on(), { ...working, turnId: "t2" }), false, "another Turn runs");
  assert.equal(stands(on(), resting), false);
  assert.equal(stands(on(), helped), true, "stopping a Turn stops its helpers as well");
  assert.equal(stands(on({ trouble: "那一轮已经结束了。" }), helped), false, "it stopped nothing: the helpers can be stopped by a press of their own");
  assert.equal(stands(on(), { ...helped, session: "other" }), false);
  assert.equal(stands(null, working), false);
});

test("a press on the helpers is not one on the Turn that begins next", () => {
  const press = on({ helpers: true, turn: null });
  assert.equal(stands(press, helped), true);
  assert.equal(stands({ ...press, trouble: "没停成。" }, helped), true, "why it was not stopped stays to be read");
  assert.equal(stands(press, { ...working, helpers: true }), false);
  assert.equal(stands({ ...press, turn: "t1" }, { ...working, helpers: true, turnId: "t2" }), false);
  assert.equal(stands(press, resting), false);
});

test("a press that came just as the Turn ended goes on to its helpers, and stands while that Turn still seems to run", () => {
  const passed = on({ helpers: true });
  assert.equal(stands(passed, { ...working, helpers: true }), true);
  // It broke by itself: none is seen to run any more, and the list does not say yet that the Session stands.
  assert.equal(stands(passed, { ...working, helpers: true, turnId: null }), true);
  assert.equal(stands({ ...passed, trouble: "x" }, { ...working, helpers: true, turnId: null }), true, "and why they could not be stopped stays said");
  assert.equal(stands(passed, { ...working, helpers: true, turnId: "t2" }), false);
  assert.equal(stands(passed, helped), true);
  assert.equal(stands(passed, resting), false);
});
