import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { anchored, anchorsOf, reveal } from "../src/renderer/pages/goals/anchor";
import { aimMs, handMs, isCalm, sameMap } from "../src/renderer/pages/goals/calm";
import { overview, overviewFor, zoomed } from "../src/renderer/pages/goals/layout";
import { toScreen, toWorld } from "../src/renderer/pages/goals/view";
import { middleOf, nowhere, readWhere, viewOf } from "../src/renderer/pages/goals/where";
import { goalMap } from "./fixture/goal-map";

const now = Date.parse("2026-12-23T08:00:00Z"), all = { onlyOpen: false }, map = goalMap(300, now);

describe("where the reader is", () => {
  it("reads back what was written", () => {
    const where = { list: true, onlyOpen: true, goal: null, task: "a", whole: { x: 1, y: 2, scale: .5 }, one: null, listTop: 120 };
    assert.deepEqual(readWhere(JSON.stringify(where)), where);
    assert.equal("goal" in readWhere(JSON.stringify(nowhere)), false);
  });
  it("takes anything else for nothing", () => {
    for (const text of [null, "", "{", "3", "null"]) assert.deepEqual(readWhere(text), nowhere);
    assert.deepEqual(readWhere('{"goal":4,"task":{},"whole":{"x":1,"y":2,"scale":0},"one":{"x":"1"},"listTop":-5,"list":"yes"}'), nowhere);
  });
  it("shows the same middle in a window of another size", () => {
    const small = { w: 900, h: 700 }, large = { w: 1600, h: 1000 }, view = { x: -120, y: 40, scale: .8 }, next = viewOf(middleOf(view, small), large);
    const middle = toWorld(view, { x: 450, y: 350 }), again = toWorld(next, { x: 800, y: 500 });
    assert.ok(Math.abs(middle.x - again.x) < 1e-9 && Math.abs(middle.y - again.y) < 1e-9); assert.equal(next.scale, .8);
  });
});

describe("new data on the canvas", () => {
  const view = { x: 10, y: -30, scale: .75 };
  it("changes no view when nothing moved", () => { const anchors = anchorsOf(overview(map, all)); assert.equal(anchored(view, anchors, anchorsOf(overview(goalMap(300, now), all)), { x: 100, y: 700 }), view); });
  it("keeps the row under the pointer where it is, though rows above grew", () => {
    const first = map.goals[0]!.id, more = { ...map, tasks: [...map.tasks, ...Array.from({ length: 80 }, (_, n) => ({ ...map.tasks[0]!, id: `new-${n}`, goalId: first }))] };
    const before = overview(map, all), after = overview(more, all), row = before.rows[3]!, moved = after.rows[3]!;
    assert.notEqual(row.card.y, moved.card.y);
    const next = anchored(view, anchorsOf(before), anchorsOf(after), { x: row.card.x + 20, y: row.card.y + 20 });
    assert.deepEqual(toScreen(next, moved.card), toScreen(view, row.card));
  });
  it("holds on to the next thing when what was there is gone", () => {
    const goal = map.goals[0]!.id, before = zoomed(map, goal, all)!, gone = before.groups[1]!.tasks[0]!, after = zoomed({ ...map, tasks: map.tasks.filter(task => task.id !== gone.task.id) }, goal, all)!;
    const next = anchored(view, anchorsOf(before), anchorsOf(after), { x: gone.box.x + 5, y: gone.box.y + 5 }), was = new Map(anchorsOf(before).map(item => [item.key, item.box]));
    assert.ok(anchorsOf(after).some(({ key, box }) => { const old = was.get(key)!, a = toScreen(next, box), b = toScreen(view, old); return Math.hypot(a.x - b.x, a.y - b.y) < 1e-9; }));
  });
  it("waits while the hand is on it, and not for ever", () => {
    assert.equal(isCalm(100_000, { movedAt: 100_000 - handMs + 1, down: false, aiming: false }), false);
    assert.equal(isCalm(100_000, { movedAt: 100_000 - handMs, down: false, aiming: false }), true);
    assert.equal(isCalm(100_000, { movedAt: 100_000 - handMs, down: false, aiming: true }), false);
    assert.equal(isCalm(100_000, { movedAt: 100_000 - aimMs, down: false, aiming: true }), true);
    assert.equal(isCalm(100_000, { movedAt: -Infinity, down: true, aiming: false }), false);
  });
  it("knows the same data read again", () => { assert.equal(sameMap(map, goalMap(300, now)), true); assert.equal(sameMap(map, { ...map, tasks: map.tasks.slice(1) }), false); });
});

describe("bringing something into sight", () => {
  const size = { w: 1000, h: 700 }, room = { top: 20, right: 350, bottom: 60, left: 20 }, view = { x: 0, y: 0, scale: 1 };
  it("leaves alone what is in sight", () => assert.equal(reveal(view, { x: 30, y: 30, w: 100, h: 50 }, size, room), view));
  it("moves no more than it must", () => {
    assert.deepEqual(reveal(view, { x: 600, y: 30, w: 100, h: 50 }, size, room), { x: -50, y: 0, scale: 1 });
    assert.deepEqual(reveal(view, { x: 30, y: -40, w: 100, h: 50 }, size, room), { x: 0, y: 60, scale: 1 });
  });
  it("shows the beginning of what is too large", () => assert.equal(reveal(view, { x: 100, y: 30, w: 900, h: 50 }, size, room).x, -80));
});

describe("the whole in a window of its shape", () => {
  it("grows as wide as the window, and keeps every Task", () => {
    const narrow = overviewFor(map, all, .5), wide = overviewFor(map, all, 2);
    assert.equal(narrow.bounds.w, overview(map, all).bounds.w);
    assert.ok(wide.bounds.w / wide.bounds.h >= 2 || wide.bounds.w - narrow.bounds.w >= 600);
    for (const row of wide.rows) for (const { x } of row.squares) assert.ok(x >= row.tasksBox.x && x + 17 <= row.tasksBox.x + row.tasksBox.w);
    assert.equal(wide.rows.reduce((sum, row) => sum + row.squares.length, 0), 300);
  });
});
