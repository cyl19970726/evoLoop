import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { anchored, anchorOf, anchorsOf, moved, remember, restored, reveal, spotsOf } from "../src/renderer/pages/goals/anchor";
import { aimMs, handMs, isCalm, sameMap } from "../src/renderer/pages/goals/calm";
import { isShown, leastWhole, overview, overviewFor, zoomed } from "../src/renderer/pages/goals/layout";
import { toScreen, toWorld } from "../src/renderer/pages/goals/view";
import { middleOf, nowhere, readWhere, viewOf } from "../src/renderer/pages/goals/where";
import { goalMap } from "./fixture/goal-map";

const now = Date.parse("2026-12-23T08:00:00Z"), all = { onlyOpen: false }, map = goalMap(300, now);

describe("where the reader is", () => {
  it("reads back what was written", () => {
    const where = { view: "list" as const, road: null, station: "s", onlyOpen: true, goal: null, task: "a", whole: { x: 1, y: 2, scale: .5, w: 900, h: 700, on: [{ key: "task:a", x: 3, y: 4 }] }, one: null, listTop: 120, only: "waiting_you" };
    assert.deepEqual(readWhere(JSON.stringify(where)), where);
    assert.equal("goal" in readWhere(JSON.stringify(nowhere)), false);
    assert.equal(readWhere('{"view":"list","only":"somewhere"}').only, null);
  });
  it("takes anything else for nothing", () => {
    for (const text of [null, "", "{", "3", "null"]) assert.deepEqual(readWhere(text), nowhere);
    assert.deepEqual(readWhere('{"goal":4,"task":{},"whole":{"x":1,"y":2,"scale":0},"one":{"x":"1"},"listTop":-5,"list":"yes","view":"yes","road":{"x":1},"station":3}'), nowhere);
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
    assert.equal(isCalm(100_000, { movedAt: 100_000 - aimMs + 1, down: false, aiming: true }), false);
    assert.equal(isCalm(100_000, { movedAt: 100_000 - handMs, down: false, aiming: true }), false);
    assert.equal(isCalm(100_000, { movedAt: 100_000 - aimMs, down: false, aiming: true }), true);
    assert.equal(isCalm(100_000, { movedAt: -Infinity, down: true, aiming: false }), false);
  });
  it("knows the same data read again", () => { assert.equal(sameMap(map, goalMap(300, now)), true);
    // A day later the days over are others; a newer service says of each goal that no number is registered.
    assert.equal(sameMap(map, { ...map, today: "2030-01-01" }), false); assert.equal(sameMap(map, { ...map, measures: true }), false); assert.equal(sameMap(map, { ...map, tasks: map.tasks.slice(1) }), false); });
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
    // Too small to read at its narrowest: made to fit the width at the least size there is, and higher for it.
    const small = overviewFor(map, all, 1.3, 760);
    assert.ok(small.bounds.w * leastWhole <= 760 && small.bounds.w < overview(map, all).bounds.w);
    assert.equal(small.rows.reduce((sum, row) => sum + row.squares.length, 0), 300);
    for (const row of small.rows) for (const { x } of row.squares) assert.ok(x >= row.tasksBox.x && x + 17 <= row.tasksBox.x + row.tasksBox.w);
    // A window large enough is drawn as before.
    assert.equal(overviewFor(map, all, 1.3, 4000).bounds.w, overviewFor(map, all, 1.3).bounds.w);
    for (const row of wide.rows) for (const { x } of row.squares) assert.ok(x >= row.tasksBox.x && x + 17 <= row.tasksBox.x + row.tasksBox.w);
    assert.equal(wide.rows.reduce((sum, row) => sum + row.squares.length, 0), 300);
  });
});

describe("the whole in a window narrower than the board's columns", () => {
  // 760 and 800 wide, less the sidebar and the room around the canvas; and the widths up to where the board's own columns fit.
  const widths = [496, 536, 640, 700];
  it("keeps all three columns in sight, side by side", () => {
    for (const width of widths) {
      const drawn = overviewFor(map, all, width / 560, width), goals = drawn.rows[0]!.card, frame = drawn.frame;
      assert.ok(drawn.bounds.w * leastWhole <= width, `${width}: the whole is ${drawn.bounds.w} wide`);
      assert.ok(goals.x + goals.w < frame.x, `${width}: the goals lie over the Tasks`);
      // Where a place says its name, how long the longest has stood (into three digits), and how many (into two).
      for (const { box } of drawn.places) assert.ok(box.x > frame.x + frame.w && box.x + box.w <= drawn.bounds.w && box.w >= 222, `${width}: ${box.x} ${box.w}`);
      for (const row of drawn.rows) for (const { x } of row.squares) assert.ok(x >= row.tasksBox.x && x + 17 <= row.tasksBox.x + row.tasksBox.w, `${width}: a square out of its row`);
      assert.equal(drawn.rows.reduce((sum, row) => sum + row.squares.length, 0), 300);
    }
  });
  it("gives a goal's card a second line where its title no longer fits on one", () => {
    const one = { ...map, tasks: [], goals: [{ ...map.goals[0]!, outcome: "网上点单每天都走得通一遍" }] };
    assert.ok(overviewFor(one, all, .9, 496).rows[0]!.card.h > overviewFor(one, all, 2, 2000).rows[0]!.card.h);
  });
});

describe("coming back to a drawing that changed", () => {
  const size = { w: 1192, h: 852 }, room = { top: 24, right: 350, bottom: 68, left: 24 }, scale = .85, shape = (size.w - 16) / (size.h - 76);
  /** The view with this card at a place where it can be read beside the card of the Task. */
  const on = (box: { x: number; y: number }) => ({ scale, x: 300 - box.x * scale, y: 330 - box.y * scale });
  const boxOf = (drawn: NonNullable<ReturnType<typeof zoomed>>, id: string) => drawn.groups.flatMap(group => group.tasks).find(item => item.task.id === id)?.box;
  const open = map.tasks.filter(task => task.goalId && task.place === "waiting_you");

  it("the chosen Task stands where it stood after it was dealt with on its page", () => {
    assert.ok(open.length > 10);
    let away = 0;
    for (const task of open) {
      const before = zoomed(map, task.goalId, all, shape)!, view = on(boxOf(before, task.id)!), kept = remember(view, size, anchorsOf(before), anchorOf(task.id));
      const after = zoomed({ ...map, tasks: map.tasks.map(item => item.id === task.id ? { ...item, place: "used" as const, since: new Date(now).toISOString() } : item) }, task.goalId, all, shape)!, box = boxOf(after, task.id)!;
      const at = toScreen(restored(readWhere(JSON.stringify({ ...nowhere, one: kept })).one!, size, anchorsOf(after), anchorOf(task.id), room), box);
      assert.ok(Math.hypot(at.x - 300, at.y - 330) < 1e-6);
      const old = toScreen(viewOf(kept, size), box);
      if (old.x < 0 || old.y < 0 || old.x > size.w || old.y > size.h) away += 1;
    }
    assert.ok(away > 0, "by the coordinates alone some would be out of the window");
  });
  it("and after the reader shows only what is open, or all again", () => {
    for (const [from, to] of [[all, { onlyOpen: true }], [{ onlyOpen: true }, all]] as const) {
      let elsewhere = 0;
      for (const task of map.tasks.filter(task => task.goalId && isShown(task, { onlyOpen: true }))) {
        const before = zoomed(map, task.goalId, from, shape)!, after = zoomed(map, task.goalId, to, shape)!, kept = remember(on(boxOf(before, task.id)!), size, anchorsOf(before), anchorOf(task.id)), box = boxOf(after, task.id)!;
        const at = toScreen(restored(kept, size, anchorsOf(after), anchorOf(task.id), room), box);
        assert.ok(Math.hypot(at.x - 300, at.y - 330) < 1e-6);
        const old = toScreen(viewOf(kept, size), box);
        if (Math.hypot(old.x - 300, old.y - 330) > 1) elsewhere += 1;
      }
      assert.ok(elsewhere > 0);
    }
  });
  it("without a chosen one it is the card in the middle, and when that is gone the next one", () => {
    const goal = map.goals[0]!.id, before = zoomed(map, goal, all, shape)!, card = before.groups[1]!.tasks[1]!, view = { scale, x: size.w / 2 - (card.box.x + 20) * scale, y: size.h / 2 - (card.box.y + 20) * scale }, kept = remember(view, size, anchorsOf(before), null);
    assert.equal(kept.on[0]!.key, anchorOf(card.task.id));
    const less = zoomed({ ...map, tasks: map.tasks.filter(task => task.id !== card.task.id) }, goal, all, shape)!, next = kept.on[1]!, box = anchorsOf(less).find(item => item.key === next.key)!.box, at = toScreen(restored(kept, size, anchorsOf(less), null, room), box);
    assert.ok(Math.hypot(at.x - size.w / 2 - next.x, at.y - size.h / 2 - next.y) < 1e-6);
  });
  it("a chosen one the reader moved away from does not come back into the window", () => {
    const task = open[0]!, drawn = zoomed(map, task.goalId, all, shape)!, box = boxOf(drawn, task.id)!, view = { scale, x: -4000 - box.x * scale, y: 100 }, kept = remember(view, size, anchorsOf(drawn), anchorOf(task.id));
    assert.notEqual(kept.on[0]!.key, anchorOf(task.id));
    const same = restored(kept, size, anchorsOf(drawn), anchorOf(task.id), room);
    assert.ok(Math.abs(same.x - view.x) < 1e-6 && Math.abs(same.y - view.y) < 1e-6);
  });
  it("in a smaller window all of the chosen one is shown, beside its card", () => {
    const task = open[0]!, drawn = zoomed(map, task.goalId, all, shape)!, box = boxOf(drawn, task.id)!, kept = remember({ scale, x: 780 - box.x * scale, y: 700 - box.y * scale }, size, anchorsOf(drawn), anchorOf(task.id)), small = { w: 900, h: 600 };
    const at = toScreen(restored(kept, small, anchorsOf(drawn), anchorOf(task.id), room), box);
    assert.ok(at.x >= 24 - 1e-6 && at.x + box.w * scale <= small.w - 350 + 1e-6 && at.y >= 24 && at.y + box.h * scale <= small.h - 68 + 1e-6);
  });
});

describe("a press meant for what was there", () => {
  const drawn = overview(map, all), same = overview(goalMap(300, now), all);
  it("nothing moved", () => { assert.equal(moved(spotsOf(drawn), spotsOf(same)), false); });
  it("two squares of one row, or two names under a place, change places though no row does", () => {
    const goal = map.goals[0]!.id, task = map.tasks.find(item => item.goalId === goal && item.place === "doing")!, after = overview({ ...map, tasks: map.tasks.map(item => item === task ? { ...item, place: "waiting_other" as const } : item) }, all);
    assert.equal(moved(anchorsOf(drawn).filter(item => item.key.startsWith("goal:")), anchorsOf(after).filter(item => item.key.startsWith("goal:"))), false);
    assert.equal(moved(spotsOf(drawn), spotsOf(after)), true);
    const you = drawn.places[0]!, first = you.rows[0]!, other = overview({ ...map, tasks: map.tasks.map(item => item === first ? { ...item, since: new Date(now).toISOString() } : item) }, all);
    assert.equal(moved(anchorsOf(drawn), anchorsOf(other)), false); assert.equal(moved(spotsOf(drawn), spotsOf(other)), true);
  });
});
