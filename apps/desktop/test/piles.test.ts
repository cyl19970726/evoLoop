import assert from "node:assert/strict";
import { test } from "node:test";
import { pileOf, type GoalMap, type GoalMapTask } from "../src/shared/goal-map";
import { withPiles, type AtThem } from "../src/shared/piles";
import type { StandsAt } from "../src/shared/steps";

const now = Date.parse("2026-12-20T12:00:00Z"), ago = (days: number): string => new Date(now - days * 86_400_000).toISOString();
const task = (id: string, more: Partial<GoalMapTask> = {}): GoalMapTask => ({ id, title: id, goalId: null, stageId: null, place: "waiting_other", since: ago(10),
  waitingOn: null, waitingTaskId: null, owner: null, forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null, working: false, ...more });
const row = (id: string, since: string | null, more: Partial<StandsAt> = {}) => ({ id, at: { step: "试", waits: "try", since, by: null, from: null, back: false, ...more } satisfies StandsAt });
const map = (tasks: GoalMapTask[]): GoalMap => ({ tasks }) as unknown as GoalMap;
const nobody: AtThem = { asked: new Map(), atIt: new Set() };
/** Each record read, and nothing written in it. */
const unwritten = (ids: string[]) => new Map<string, string | null>(ids.map(id => [id, null]));
const piles = (out: GoalMap) => Object.fromEntries(out.tasks.map(each => [each.id, pileOf(each)]));

test("left alone: three days at its step with nobody at it, and only what waits for others, was sent back or is under way", () => {
  const tasks = [task("waits"), task("sent", { place: "rework" }), task("begun", { place: "doing", again: "broke" }),
    task("yours", { place: "waiting_you" }), task("fresh", { place: "doing" }), task("todo", { place: "not_started" }), task("handed", { place: "handed_over" }),
    task("used", { place: "used" }), task("busy", { place: "doing", working: true }), task("outside", { working: undefined }), task("unknown"), task("norow"),
    task("later"), task("agreed"), task("past")];
  const later = unwritten(tasks.map(each => each.id)).set("later", ago(-2));
  const out = withPiles(map(tasks), [
    row("waits", ago(3)), row("sent", ago(4)), row("begun", ago(5)), row("yours", ago(9)), row("fresh", ago(2.9)), row("todo", ago(9)), row("handed", ago(9)),
    row("used", ago(9)), row("busy", ago(9)), row("outside", ago(9)), row("unknown", null),
    row("later", ago(9)), row("agreed", ago(9), { dueAt: ago(-1) }), row("past", ago(9), { dueAt: ago(1) }),
  ], nobody, later, now);
  assert.deepEqual(piles(out), {
    waits: "stale", sent: "stale", begun: "stale", yours: "waiting_you", fresh: "doing", todo: "not_started", handed: "handed_over",
    used: "used", busy: "doing", outside: "waiting_other", unknown: "waiting_other", norow: "waiting_other",
    later: "waiting_other", agreed: "waiting_other", past: "stale",
  });
});

test("not left alone: asked of the person by a card, with a Turn on it, taken by a person, set to begin later, or not yet read", () => {
  const tasks = [task("carded", { place: "rework" }), task("tried"), task("taken"), task("theirs", { place: "doing" }), task("redoes", { place: "rework" }), task("asked_only"), task("starts"), task("unread"), task("none")];
  const out = withPiles(map(tasks), [
    row("carded", ago(5)), row("tried", ago(5)), row("taken", ago(5), { waits: "turn", person: true }), row("theirs", ago(5), { waits: "work", person: true }),
    // Sent back, and a person has it: their row says it is to be made again, whether or not they have said they took it. One only asked has not.
    row("redoes", ago(5), { waits: "again", person: true }), row("asked_only", ago(5), { waits: "take", person: true }),
    { ...row("starts", ago(5)), planned: { startAt: ago(-3) } }, row("unread", ago(5)), row("none", ago(5)),
  ], { asked: new Map([["carded", ago(1)]]), atIt: new Set(["tried"]) }, unwritten(["carded", "tried", "taken", "theirs", "redoes", "asked_only", "starts", "none"]), now);
  assert.deepEqual(piles(out), { carded: "rework", tried: "waiting_other", taken: "waiting_other", theirs: "doing", redoes: "rework", asked_only: "stale", starts: "waiting_other", unread: "waiting_other", none: "stale" });
});

test("until it is known who is at what and what is asked of the person, nothing is left alone", () => {
  const out = withPiles(map([task("waits")]), [row("waits", ago(9))], null, unwritten(["waits"]), now);
  assert.deepEqual([piles(out).waits, out.tasks[0]!.since], ["waiting_other", ago(9)]);
});

test("the days of an open Task are told by since when it stands at its step, not by a clock of the map's own", () => {
  const out = withPiles(map([task("told"), task("untold"), task("norow"), task("yours", { place: "waiting_you" }), task("used", { place: "used" })]),
    [row("told", ago(4)), row("untold", null), row("yours", ago(1)), row("used", ago(1))], nobody, new Map(), now);
  assert.deepEqual(out.tasks.map(each => each.since), [ago(4), null, ago(10), ago(10), ago(10)]);
});

test("nothing is changed where no Task is to be moved or dated anew", () => {
  const same = map([task("a", { place: "used" })]);
  assert.equal(withPiles(same, [], nobody, new Map(), now), same);
});
