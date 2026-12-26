import assert from "node:assert/strict";
import test from "node:test";
import type { CapabilityTrial } from "@evoloop/contracts/capabilities";
import type { ResourceTypes } from "../src/shared/resources";
import { joinedAt, joinedWords, triedOf } from "../src/shared/person";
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
  assert.equal(triedOf(all, { provider: "codex", model: null }).length, 1); assert.equal(triedOf(all, undefined).length, 1);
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
