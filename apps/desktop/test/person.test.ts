import assert from "node:assert/strict";
import test from "node:test";
import type { CapabilityTrial } from "@evoloop/contracts/capabilities";
import type { ResourceTypes } from "../src/shared/resources";
import type { GoalMap, GoalMapTask } from "../src/shared/goal-map";
import { checkedLast, joinedAt, joinedWords, sessionsOf, triedOf, weekOf } from "../src/shared/person";
import { tasksAt, tasksOf, turnsOfEach, type DayTurn } from "../src/shared/team-day";

type Trial = Pick<CapabilityTrial, "provider" | "model" | "results">;
const came = (capability: string, outcome: string, at: string) => ({ capability, outcome, code: "", reason: `${capability} ${outcome}`, at }) as CapabilityTrial["results"][number];
const trial = (results: CapabilityTrial["results"], provider: Trial["provider"] = "claude", model: string | null = "opus"): Trial => ({ provider, model, results });
const opus = { provider: "claude", model: "opus" } as const;

test("what it was seen to do: the last trial that settled it, in the order of the list; what was never tried is not there", () => {
  const seen = triedOf([
    trial([came("run-commands", "unsure", "2026-01-03T00:00:00.000Z"), came("open-pages", "lacks", "2026-01-03T00:00:00.000Z")]),
    trial([came("run-commands", "has", "2026-01-02T00:00:00.000Z"), came("open-pages", "has", "2026-01-02T00:00:00.000Z")]),
    trial([came("edit-code", "has", "2026-01-01T00:00:00.000Z"), came("run-commands", "lacks", "2026-01-01T00:00:00.000Z")]),
  ], opus);
  assert.deepEqual(seen.map(({ name, can, at }) => [name, can, at.slice(8, 10)]), [["读写代码", true, "01"], ["跑命令", true, "02"], ["打开页面", false, "03"]]);
  // What came later counts whatever the order they are given in; a name this client has no word for is left out.
  assert.deepEqual(triedOf([trial([came("see-images", "has", "2026-01-01T00:00:00.000Z")]), trial([came("see-images", "lacks", "2026-01-02T00:00:00.000Z"), came("fly", "has", "2026-01-02T00:00:00.000Z")])], opus).map(({ name, can }) => [name, can]), [["看图", false]]);
});

test("a trial with another engine or another model says nothing about the one it runs on now", () => {
  const all = [trial([came("see-images", "has", "2026-01-02T00:00:00.000Z")], "codex", "gpt"), trial([came("see-images", "has", "2026-01-02T00:00:00.000Z")], "claude", "kimi")];
  assert.deepEqual(triedOf(all, opus), []);
  assert.equal(triedOf(all, { provider: "claude", model: "kimi" }).length, 1);
  // Which model is not said, on either side: the engine is what is known.
  assert.equal(triedOf([trial([came("see-images", "has", "2026-01-02T00:00:00.000Z")], "claude", null)], opus).length, 1);
  assert.equal(triedOf(all, { provider: "codex", model: null }).length, 1);
  // One engine runs the models of several houses: a trial that does not say its model is no word on another house's.
  const unnamed = [trial([came("see-images", "has", "2026-01-02T00:00:00.000Z")], "claude", null)];
  assert.deepEqual(triedOf(unnamed, { provider: "claude", model: "kimi-k2" }), []); assert.equal(triedOf(unnamed, { provider: "claude", model: null }).length, 1);
  assert.deepEqual(triedOf([all[1]!], { provider: "claude", model: null }), []);
  // What it runs on now is not known: nor whether any of them is about it.
  assert.deepEqual(triedOf(all, undefined), []);
});

test("since when it is in the team, only where something says so", () => {
  const seat = (createdAt: string, current: object | null, segments: object[]) => ({ detail: { seat: { createdAt, current }, segments, olderSeq: null } }) as unknown as ResourceTypes["seat"];
  const role = { createdAtUtc: "2025-12-20T00:00:00.000Z" }, own = { id: "s", roleId: "r" };
  assert.equal(joinedAt({ id: "r", roleId: "r" }, role, null), role.createdAtUtc); assert.equal(joinedAt({ id: "r", roleId: "r" }, null, null), null);
  assert.equal(joinedAt(own, role, null), null, "a seat of its own: since when the role is there says nothing of it");
  assert.equal(joinedAt(own, role, seat("2026-01-05T00:00:00.000Z", { seq: 1, startedAt: "2026-01-02T00:00:00.000Z" }, [{ to: null }])), "2026-01-02T00:00:00.000Z", "written down later than it began");
  assert.equal(joinedAt(own, role, seat("2026-01-01T00:00:00.000Z", { seq: 1, startedAt: "2026-01-02T00:00:00.000Z" }, [{ to: null }])), "2026-01-01T00:00:00.000Z");
  assert.equal(joinedAt(own, role, seat("2026-01-01T00:00:00.000Z", { seq: 2, startedAt: "2026-01-04T00:00:00.000Z" }, [{ to: null }, { to: "2026-01-04T00:00:00.000Z" }])), "2026-01-01T00:00:00.000Z");
  assert.equal(joinedAt(own, role, seat("2026-01-05T00:00:00.000Z", { seq: 2, startedAt: "2026-01-04T00:00:00.000Z" }, [{ to: null }, { to: "2026-01-04T00:00:00.000Z" }])), null, "it had changed its Session before it was written down");
  const now = Date.parse("2026-01-10T01:00:00.000Z"), zone = "Asia/Shanghai";
  assert.equal(joinedWords("2026-01-01T03:00:00.000Z", now, zone), "入队 9 天");
  assert.equal(joinedWords("2026-01-09T15:59:00.000Z", now, zone), "入队 1 天", "a minute before midnight there"); assert.equal(joinedWords("2026-01-09T16:00:00.000Z", now, zone), "今天入队");
});

test("the Tasks of today: each once, the last one heard of first, as many as the number in the list", () => {
  const turn = (id: string, sessionId: string, last: string, taskId: string | null, title: string | null, more: Partial<DayTurn> = {}): DayTurn => ({ id, sessionId, from: last, to: last, last, taskId, title, ...more });
  const turns = [turn("1", "a", "10", "t1", "旧名字"), turn("2", "a", "11", "t2", "第二件"), turn("3", "old", "12", "t1", "新名字"), turn("4", "a", "13", "t1", null), turn("5", "a", "14", null, null), turn("6", "a", "15", "t3", "还没开始", { waits: true }),
    turn("7", "b", "16", "t4", "别人的"), turn("8", "gone", "17", "t5", "没人认得的")];
  const each = turnsOfEach({ turns, owners: { old: "A", gone: null, a: "B" } }, [{ id: "A", sessionIds: ["a"] }, { id: "B", sessionIds: ["b"] }]);
  assert.deepEqual([...each].map(([id, all]) => [id, all.map(item => item.id)]), [["A", ["1", "2", "3", "4", "5", "6"]], ["B", ["7"]]], "who has the Session now counts before who had it");
  assert.deepEqual(tasksAt(each.get("A")!).map(({ id, title }) => [id, title]), [["t1", "新名字"], ["t2", "第二件"]]);
  assert.equal(tasksOf(each.get("A")!), 2);
});

const task = (id: string, place: GoalMapTask["place"], since: string | null, more: Partial<GoalMapTask> = {}): GoalMapTask => ({ id, place, since, workSessionId: "a", ...more }) as GoalMapTask;
const mapOf = (tasks: GoalMapTask[], truncated = false) => ({ tasks, truncated }) as GoalMap;

test("the last seven days: what was really used and what was handed over, each on its own day by the project's zone; what is being redone is so now", () => {
  const now = Date.parse("2026-01-07T04:00:00.000Z"), zone = "Asia/Shanghai", mine = new Set(["a", "before"]);
  const week = weekOf(mapOf([task("1", "used", "2026-01-07T03:00:00.000Z"), task("2", "used", "2026-01-05T16:00:00.000Z"), task("3", "used", "2026-01-05T15:59:00.000Z", { workSessionId: "before" }),
    task("4", "handed_over", "2026-01-05T17:00:00.000Z"), task("5", "used", "2025-12-31T16:00:00.000Z"), task("6", "used", "2025-12-31T15:59:00.000Z"), task("7", "handed_over", null),
    task("8", "rework", "2025-11-01T00:00:00.000Z"), task("9", "used", "2026-01-07T03:00:00.000Z", { workSessionId: "somebody" }), task("10", "used", "2026-01-07T03:00:00.000Z", { workSessionId: null }),
    task("11", "doing", "2026-01-07T03:00:00.000Z")]), mine, now, zone, new Set(["8", "11"]))!;
  assert.deepEqual(week.days, [["2026-01-01", "四", 1, 0], ["2026-01-02", "五", 0, 0], ["2026-01-03", "六", 0, 0], ["2026-01-04", "日", 0, 0], ["2026-01-05", "一", 1, 0], ["2026-01-06", "二", 1, 1], ["2026-01-07", "三", 1, 0]]
    .map(([day, name, used, handed]) => ({ day, name, used, handed })));
  assert.deepEqual([week.used, week.handed, week.rework], [4, 1, 1]);
  // One whose Run broke off is on the map as one that was sent back, which nobody did.
  const redone = (back: ReadonlySet<string> | null) => weekOf(mapOf([task("1", "rework", null), task("2", "rework", null)]), mine, now, zone, back)!.rework;
  assert.deepEqual([redone(new Set(["2"])), redone(new Set()), redone(null)], [1, 0, null], "not read which were sent back, there is no number");
});

test("a service that does not say whom a Task was given to: nothing is counted, and it is not said that nobody did anything or looked", () => {
  const old = mapOf([task("1", "used", "2026-01-07T03:00:00.000Z")].map(({ workSessionId: _, ...rest }) => rest as GoalMapTask)), now = Date.parse("2026-01-07T04:00:00.000Z");
  assert.equal(weekOf(old, new Set(["a"]), now, "UTC", new Set()), null); assert.equal(checkedLast(old, new Set(["a"])), null);
});

test("not all Tasks were read: neither a number nor who looked last, for the rest may say otherwise", () => {
  const cut = mapOf([task("1", "used", "2026-01-07T03:00:00.000Z", { checkedBy: { id: "p", name: "甲", at: "2026-01-02T00:00:00.000Z" } })], true), now = Date.parse("2026-01-07T04:00:00.000Z");
  assert.equal(weekOf(cut, new Set(["a"]), now, "UTC", new Set()), null); assert.equal(checkedLast(cut, new Set(["a"])), null);
});

test("who looked at its work last, over all its Tasks, whatever became of them", () => {
  const by = (id: string, name: string | null, at: string) => ({ checkedBy: { id, name, at } });
  const all = mapOf([task("1", "used", null, by("p", "甲", "2026-01-02T00:00:00.000Z")), task("2", "rework", null, by("q", "乙", "2026-01-03T00:00:00.000Z")), task("3", "doing", null, { checkedBy: null }),
    task("4", "used", null, { ...by("r", "丙", "2026-01-04T00:00:00.000Z"), workSessionId: "somebody" })]);
  assert.equal(checkedLast(all, new Set(["a"]))?.name, "乙"); assert.equal(checkedLast(all, new Set(["none"])), null);
});

test("the Sessions of one agent: those its seat had, one after the other; not one that somebody else has now, and none told when not all are known", () => {
  const seat = (keys: string[], olderSeq: number | null = null) => ({ detail: { segments: keys.map(key => ({ sessionKey: `owned:${key}`, from: "2026-01-01T00:00:00.000Z" })), olderSeq } }) as unknown as ResourceTypes["seat"];
  const one = { id: "s", roleId: "r", sessionId: "a", sessionIds: ["a", "helper"] }, team = [one, { id: "other", roleId: "r", sessionId: "lent", sessionIds: ["lent"] }];
  // A Session beside the seat's is told of only while it is open: counted then, the number would fall when it is closed.
  assert.deepEqual([...sessionsOf(one, seat(["a", "before", "lent"]), team)!].sort(), ["a", "before"]);
  assert.deepEqual([...sessionsOf({ ...one, sessionId: "new" }, seat(["a"]), team)!].sort(), ["a", "new"], "changed since its seat was read");
  assert.equal(sessionsOf(one, null, team), null, "its seat was not read");
  // What a Session of long ago did may be used only yesterday.
  assert.equal(sessionsOf(one, seat(["a", "before"], 1), team), null, "it had more, and not all were read");
  // Without a seat nothing says which Sessions it had that are closed.
  assert.equal(sessionsOf({ id: "r", roleId: "r", sessionId: "a" }, null, team), null);
});
