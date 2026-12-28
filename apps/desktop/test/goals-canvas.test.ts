import assert from "node:assert/strict";
import test from "node:test";
import { placesInOrder, type GoalMap, type GoalMapTask } from "../src/shared/goal-map";
import { withStands } from "../src/shared/steps";
import { byGoal, longestFirst, overview, square, zoomed, type Box } from "../src/renderer/pages/goals/layout";
import { stationOf } from "../src/renderer/pages/goals/stations";
import { stuck } from "../src/renderer/pages/goals/stuck";
import { colourOf, placeOf, waited } from "../src/renderer/pages/goals/look";
import { beside, said } from "../src/renderer/pages/goals/Whole";
import { boxOnScreen, fit, focusOn, fromMini, inSight, keepInSight, maxScale, minScale, miniFrame, miniView, onWheel, toScreen, toWorld, zoomAt, type View } from "../src/renderer/pages/goals/view";
import { goalMap } from "./fixture/goal-map";

const now = Date.UTC(2026, 0, 15, 4), real = goalMap(300, now), size = { w: 940, h: 850 };
const maps: Record<string, GoalMap> = {
  "300 Tasks": real, "600 Tasks": goalMap(600, now), "one Task": goalMap(1, now), "no Tasks": goalMap(0, now), "nothing at all": { ...goalMap(0, now), goals: [], stages: [] },
  "all without a goal": { ...real, tasks: real.tasks.map(task => ({ ...task, goalId: null, stageId: null })) },
  "all in one goal and no stage": { ...real, tasks: real.tasks.map(task => ({ ...task, goalId: real.goals[0]!.id, stageId: null })) },
  "goals and stages that are not in the map": { ...real, tasks: real.tasks.map((task, n) => n % 2 ? { ...task, goalId: "gone" } : { ...task, stageId: "gone" }) },
};
const meet = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const holds = (out: Box, box: Box) => box.x >= out.x - 1e-6 && box.y >= out.y - 1e-6 && box.x + box.w <= out.x + out.w + 1e-6 && box.y + box.h <= out.y + out.h + 1e-6;
const apart = (boxes: Box[], what: string) => boxes.forEach((a, n) => boxes.slice(n + 1).forEach(b => assert.ok(!meet(a, b), `${what}: ${JSON.stringify([a, b])}`)));
const sorted = (ids: string[]) => [...ids].sort(), near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const open = (map: GoalMap) => map.tasks.filter(task => task.place !== "used" && task.place !== "cancelled");

for (const [name, map] of Object.entries(maps)) for (const onlyOpen of [false, true]) {
  const wanted = sorted((onlyOpen ? open(map) : map.tasks).map(task => task.id));
  test(`the whole, ${name}${onlyOpen ? ", only the open ones" : ""}: every Task once, nothing over anything, the counts are the list's`, () => {
    const drawn = overview(map, { onlyOpen }), squares = drawn.rows.flatMap(row => row.squares.map(item => ({ x: item.x, y: item.y, w: square, h: square })));
    assert.deepEqual(sorted(drawn.rows.flatMap(row => row.squares.map(item => item.task.id))), wanted);
    assert.equal(drawn.shown, wanted.length);
    apart([...drawn.rows.map(row => row.card), ...drawn.places.map(item => item.box), drawn.frame], "cards"); apart(drawn.rows.map(row => row.tasksBox), "rows"); apart(squares, "squares");
    for (const row of drawn.rows) { assert.ok(holds(drawn.frame, row.tasksBox)); for (const item of row.squares) assert.ok(holds(row.tasksBox, { x: item.x, y: item.y, w: square, h: square }), "a square stands in its row"); }
    for (const box of [drawn.frame, ...drawn.rows.map(row => row.card), ...drawn.places.map(item => item.box)]) assert.ok(holds(drawn.bounds, box));
    for (const card of drawn.places) {
      assert.equal(card.count, map.tasks.filter(task => task.place === card.place).length, card.place);
      assert.ok(card.rows.length <= 6 && card.rows.every(task => task.place === card.place));
    }
    assert.deepEqual(drawn.places.map(item => item.place), placesInOrder.filter(place => place !== "cancelled" && !(onlyOpen && place === "used")));
    for (const line of [...drawn.lines, ...drawn.stems]) {
      assert.ok(line.width >= 1.5 && line.width <= 12, `a line ${line.width} wide`);
      const row = drawn.rows.find(item => line.key === `stem:${item.goal?.id ?? ""}` || line.key.startsWith(`${item.goal?.id ?? ""}:`))!;
      if (line.place) { const to = drawn.places.find(item => item.place === line.place)!.box; assert.ok(line.y2 >= to.y && line.y2 <= to.y + to.h && line.y1 >= row.card.y && line.y1 <= row.card.y + row.card.h); }
    }
    assert.equal(new Set(drawn.lines.map(line => line.key)).size, drawn.lines.length);
    assert.deepEqual(overview(map, { onlyOpen }), drawn, "the same every time");
  });
  test(`one goal, ${name}${onlyOpen ? ", only the open ones" : ""}: every Task once over all goals, nothing over anything`, () => {
    const rows = byGoal(map), all = rows.map(row => zoomed(map, row.goal?.id ?? null, { onlyOpen })!);
    assert.deepEqual(sorted(all.flatMap(item => item.groups.flatMap(group => group.tasks.map(({ task }) => task.id)))), wanted);
    all.forEach((drawn, n) => {
      const boxes = [drawn.card, ...drawn.before ? [drawn.before.box] : [], ...drawn.after ? [drawn.after.box] : [], ...drawn.groups.flatMap(group => [group.card, ...group.tasks.map(item => item.box)])];
      apart(boxes, "cards"); for (const box of boxes) assert.ok(holds(drawn.bounds, box));
      assert.deepEqual([drawn.before?.goal?.id, drawn.after?.goal?.id], [rows[n - 1]?.goal?.id, rows[n + 1]?.goal?.id]);
      assert.ok(drawn.groups.every((group, at) => group.stage || at === drawn.groups.length - 1), "those in no stage come last");
      if (Math.max(0, ...drawn.groups.map(group => group.tasks.length)) >= 12) assert.ok(drawn.bounds.w > drawn.bounds.h, "wide, not a strip");
    });
  });
}

test("Tasks without a goal: a row of their own, the last; none when there are none", () => {
  const rows = overview(real, { onlyOpen: false }).rows, loose = real.tasks.filter(task => !task.goalId);
  assert.ok(loose.length > 0 && rows.at(-1)!.goal === null); assert.equal(rows.at(-1)!.shown, loose.length);
  assert.ok(overview({ ...real, tasks: real.tasks.filter(task => task.goalId) }, { onlyOpen: false }).rows.every(row => row.goal));
  assert.equal(zoomed({ ...real, tasks: [] }, null, { onlyOpen: false }), null); assert.equal(zoomed(real, "gone", { onlyOpen: false }), null);
});

test("the numbers of a goal are of all its Tasks, also while only the open ones are shown", () => {
  const [all, some] = [overview(real, { onlyOpen: false }), overview(real, { onlyOpen: true })], id = real.goals[0]!.id, its = real.tasks.filter(task => task.goalId === id);
  assert.deepEqual(some.rows.map(row => row.numbers), all.rows.map(row => row.numbers));
  assert.deepEqual([all.rows[0]!.numbers.used, all.rows[0]!.numbers.handedOver, all.rows[0]!.numbers.all],
    [its.filter(task => task.place === "used").length, its.filter(task => task.place === "handed_over").length, its.filter(task => task.place !== "cancelled").length]);
});

test("the longest standing first, one of which it is not known last, equal ones as the service gave them", () => {
  const [a, b, c, d] = real.tasks.slice(0, 4).map((task, n) => ({ ...task, since: [null, "2026-01-02T00:00:00Z", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"][n]! })) as typeof real.tasks;
  assert.deepEqual(longestFirst([a!, b!, c!, d!]).map(task => task.id), [c!, b!, d!, a!].map(task => task.id));
  const you = overview(goalMap(600, now), { onlyOpen: false }).places[0]!;
  assert.deepEqual([you.place, you.rows.length, you.left], ["waiting_you", 6, 30]);
});

test("making it larger keeps what is under the pointer there, within limits", () => {
  const view = { x: -120, y: 45, scale: 0.62 }, point = { x: 333, y: 210 }, under = toWorld(view, point);
  for (const factor of [1.25, 0.8, 100, 0.0001]) { const next = zoomAt(view, point, factor), there = toScreen(next, under); near(there.x, point.x); near(there.y, point.y); assert.ok(next.scale >= minScale && next.scale <= maxScale); }
  assert.equal(zoomAt({ ...view, scale: maxScale }, point, 2).scale, maxScale);
});

test("the whole fits into the window and is never larger than drawn; one box is made large enough to read", () => {
  for (const map of Object.values(maps)) {
    const { bounds } = overview(map, { onlyOpen: false }), view = fit(bounds, size);
    assert.ok(view.scale <= 1); assert.ok(holds({ x: 0, y: 0, ...size }, boxOnScreen(view, bounds)));
  }
  const room = { top: 0, right: 0, bottom: 60, left: 0 }, { bounds, rows } = overview(real, { onlyOpen: false });
  assert.ok(holds({ x: 0, y: 0, w: size.w, h: size.h - 60 }, boxOnScreen(fit(bounds, size, room), bounds)));
  assert.equal(focusOn(rows[0]!.card, size).scale, 1.4);
});

test("however far it is dragged, some of it stays on the screen", () => {
  const { bounds } = overview(real, { onlyOpen: false }), window = { x: 0, y: 0, ...size };
  for (const scale of [minScale, 0.5, maxScale]) for (const x of [-1e6, 0, 1e6]) for (const y of [-1e6, 0, 1e6]) {
    const view = keepInSight({ x, y, scale }, bounds, size); assert.ok(meet(boxOnScreen(view, bounds), window), JSON.stringify(view));
    assert.equal(keepInSight(view, bounds, size), view, "what is in sight is left alone");
  }
});

test("the small map: the frame is what is on the screen; a press there brings that place to the middle", () => {
  const { bounds } = overview(real, { onlyOpen: false }), mini = { w: 196, h: 110 }, small = miniView(bounds, mini), view: View = { x: -300, y: -500, scale: 1.4 };
  assert.ok(holds({ x: 0, y: 0, ...mini }, boxOnScreen(small, bounds)));
  assert.ok(holds({ x: 0, y: 0, ...mini }, miniFrame(small, view, size, mini)));
  const frame = miniFrame(small, view, size, mini), seen = boxOnScreen(small, inSight(view, size)); near(frame.w, seen.w); near(frame.h, seen.h);
  const point = { x: 90, y: 40 }, next = fromMini(small, point, view, size), middle = toScreen(next, toWorld(small, point));
  near(middle.x, size.w / 2); near(middle.y, size.h / 2); assert.equal(next.scale, view.scale);
});

test("two fingers move it, two fingers apart make it larger where the pointer is", () => {
  const view = { x: 10, y: 20, scale: 1 }, point = { x: 100, y: 100 };
  assert.deepEqual(onWheel(view, { deltaX: 5, deltaY: -7, deltaMode: 0, ctrlKey: false }, point), { x: 5, y: 27, scale: 1 });
  const larger = onWheel(view, { deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true }, point), still = toScreen(larger, toWorld(view, point));
  assert.ok(larger.scale > 1); near(still.x, point.x); near(still.y, point.y);
  assert.ok(onWheel(view, { deltaX: 0, deltaY: -120, deltaMode: 0, ctrlKey: true }, point).scale < 1.3, "one notch of a mouse wheel is a step");
  assert.equal(onWheel(view, { deltaX: 0, deltaY: 1, deltaMode: 1, ctrlKey: false }, point).y, 4);
});

test("what is stuck: only what there is, with the Tasks it is about", () => {
  const list = stuck(real, now), of = (id: string) => list.find(item => item.id === id)!, at = (place: string) => real.tasks.filter(task => task.place === place);
  assert.equal(of("waiting_you").title, `${at("waiting_you").length} 件等你`); assert.match(of("waiting_you").more!, /^最久的等了 \d+ 天$/);
  assert.equal(of("handed_over").title, `${at("handed_over").length} 件交了，还没真用`); assert.equal(of("handed_over").taskIds.length, at("handed_over").length);
  const late = at("rework").filter(task => task.since && now - Date.parse(task.since) > 86_400_000);
  assert.equal(list.filter(item => item.taskId).length, 3); assert.deepEqual(sorted(list.filter(item => item.place === "rework").flatMap(item => item.taskIds)), sorted(late.map(task => task.id)));
  assert.equal(of("rework").title, `还有 ${late.length - 3} 件返工超过一天`);
  assert.equal(of("no_goal").taskIds.length, real.tasks.filter(task => !task.goalId && task.place !== "cancelled").length);
  // Stages to be reviewed are there with or without Tasks, one line for a goal, and it leads there.
  const due = real.goals.filter(goal => real.stages.some(stage => stage.goalId === goal.id && stationOf(real, stage).state === "counting")), reviews = list.filter(item => item.goalId);
  assert.ok(due.length > 0); assert.deepEqual(reviews.map(item => [item.goalId, item.taskIds.length]), due.map(goal => [goal.id, 0]));
  // Being looked back on is not the person's to do: it is said as it stands, in no colour of theirs.
  for (const item of reviews) { assert.match(item.title, /统筹在数$/); assert.equal(item.place, null); }
  assert.deepEqual(stuck({ ...goalMap(0, now), stages: [] }, now), []);
  assert.equal(stuck({ ...real, truncated: true }, now)[0]!.title, `至少 ${at("waiting_you").length} 件等你`);
});

test("卡住的 lists as counted the stages the road says are counted, read whole or not", () => {
  const made = goalMap(1, now), goal = made.goals[0]!, stage = { ...made.stages[0]!, goalId: goal.id, reviewForYou: true, status: "in_progress" as const };
  const reviews = (truncated: boolean, more: Partial<GoalMap["stages"][number]> = {}) => stuck({ ...made, goals: [goal], stages: [{ ...stage, ...more }], tasks: [], truncated }, now).filter(item => item.goalId).length;
  // A Task still open may be among those not read: the road says it is going on, and so does this.
  assert.deepEqual([reviews(false), reviews(true)], [1, 0]);
  // Past its day it is counted, whatever of the Tasks was read.
  assert.equal(reviews(true, { reviewForYou: false, status: "overdue_awaiting_review" }), 1);
});

test("what nobody has been making for more than a day is among what is stuck, and says what it is: not 返工", () => {
  const days = (n: number) => new Date(now - n * 86_400_000).toISOString(), made = goalMap(1, now), one = made.tasks[0]!;
  const task = (id: string, again: GoalMapTask["again"], since: string | null): GoalMapTask => ({ ...one, id, title: id, goalId: made.goals[0]!.id, place: "doing", owner: "开发甲", forYou: false, closed: false, since, ...again && { again } });
  const all = { ...made, stages: [], tasks: [task("断了", "broke", days(2)), task("停了", "broke", days(3)), task("没过", "check", days(4)), task("昨天断的", "broke", days(.5)), task("在做", undefined, days(9)), task("又一件", "broke", days(1.5)), task("没派", "nobody", days(1.2))] };
  const list = stuck(withStands(all, [{ taskId: "停了", cause: "连不上模型" }], null), now);
  assert.deepEqual(list.map(item => [item.title, item.more, item.place, item.taskId]), [["没过", "检查没过，等重交，4 天", "rework", "没过"], ["停了", "停住了：连不上模型，3 天", "rework", "停了"],
    ["断了", "没做成，等重做，2 天", "rework", "断了"], ["还有 2 件没人在做超过一天", null, "rework", null]]);
  // On the canvas each is grey, however long.
  assert.deepEqual([...new Set(all.tasks.map(each => colourOf(each)))].sort(), ["doing", "not_started"]);
});

test("what was not read to the end is never called a whole number", () => {
  const numbers = { used: 0, handedOver: 2, all: 9, at: {} as never };
  assert.deepEqual(said(numbers, true, true), { words: "共至少 9", behind: false });
  assert.deepEqual(said({ ...numbers, used: 3 }, true, true), { words: "真用过至少 3，共至少 9", behind: false });
  assert.equal(said({ ...numbers, all: 0 }, true, true).words, "没读到它的任务");
});

test("a goal is behind when at least five were handed over and less than half of them really used", () => {
  const of = (used: number, handedOver: number, ofGoal = true) => said({ used, handedOver, all: 41, at: {} as never }, false, ofGoal);
  assert.deepEqual(of(3, 9), { words: "交了 12 件，真用过 3 件", behind: true });
  assert.deepEqual(of(0, 5), { words: "交了 5 件，真用过 0 件", behind: true });
  assert.deepEqual(of(0, 4), { words: "41 件，还没有一件真用过", behind: false });
  assert.deepEqual(of(1, 3), { words: "真用过 1，交了 3，共 41", behind: false });
  assert.equal(of(3, 3).behind, false, "half of them is not less than half");
  assert.equal(of(2, 3).behind, true);
  assert.deepEqual(of(0, 30, false), { words: "41 件，还没有一件真用过", behind: false });
});

test("one saying for real use still to come: the person's turn is 等你去用, anybody else's or not yet due is 交了，还没真用", () => {
  const task = (more: Partial<GoalMapTask>) => ({ place: "handed_over", closed: false, forYou: false, since: new Date(now - 2 * 86_400_000).toISOString(), waitingOn: null, ...more }) as GoalMapTask;
  assert.equal(placeOf(task({ forYou: true })), "等你去用");
  assert.equal(placeOf(task({})), "交了，还没真用");
  assert.equal(placeOf(task({ closed: true })), "关了，没有真用记录");
  assert.equal(placeOf(task({ place: "waiting_you", forYou: true })), "等你");
  // At the end of a line under 交了，还没真用: the turn where it is the person's, else since when.
  assert.equal(beside(task({ forYou: true }), now), "等你去用");
  assert.equal(beside(task({}), now), "2 天");
  assert.equal(beside(task({ closed: true }), now), "2 天");
  assert.equal(beside(task({ place: "waiting_other", waitingOn: "开发甲" }), now), "等开发甲 2 天");
});

test("when it is the person's turn to use it, the time beside it is since it was handed over, and says so", () => {
  assert.equal(waited({ place: "handed_over", forYou: true }, "10 天"), "交了 10 天");
  assert.equal(waited({ place: "handed_over", forYou: false }, "10 天"), "已 10 天");
  assert.equal(waited({ place: "waiting_you", forYou: true }, "10 天"), "已 10 天");
});
