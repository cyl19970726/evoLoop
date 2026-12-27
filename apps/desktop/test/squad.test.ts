/** 团队 · 成员 · 组织 · 一个组 (canvas board 57): who of it may write to whom, and whom its things go to first. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamRevision } from "@evoloop/contracts/team";
import { teamFileOf } from "../src/main/team-file";
import { reachOf, rulesOf, type Line } from "../src/shared/squad";
import type { TeamMember } from "../src/shared/team";

const member = (id: string, more: Partial<TeamMember> = {}): TeamMember => ({ id, name: id, roleId: `role-${id}`, chat: null, sessionId: `s-${id}`, state: null, sessionIds: [`s-${id}`], ...more }) as TeamMember;
const names = ["lead", "a1", "a2", "a3", "b1", "b2", "solo"], members = names.map(name => member(name, name === "lead" ? { lead: true } : {}));
const file = (spec: object) => teamFileOf({ spec: { routes: [], members: names.map(name => ({ name, roleId: `role-${name}`, actorId: `as-${name}`, sessionId: `s-${name}` })), notices: { to: "lead", sender: "as-service", level: "all" }, channels: [], ...spec } } as unknown as TeamRevision);
const led = { name: "a", title: "甲组", lead: "a1", members: ["a2", "a3"] }, other = { name: "b", title: "乙组", members: ["b1", "b2"] };
const told = ({ who, at, way, always }: Line) => [who.kind === "you" ? "你" : who.name, at.join("、"), way, always];
const reach = (spec: object, name = "a") => { const all = file(spec), found = reachOf(all.squads.find(one => one.name === name)!, members, all, "as-me"); return { among: found.among, outside: found.outside.map(told) }; };

test("a squad with a leader: the leader with each and with the one above, the others inside a Task they share", () => {
  const { among, outside } = reach({ squads: [led, other] });
  assert.deepEqual(among, [{ between: ["a1", "a2"], always: true }, { between: ["a1", "a3"], always: true }, { between: ["a2", "a3"], always: false }]);
  assert.deepEqual(outside, [["lead", "a1", "both", true]], "the notices of the service are nobody who writes");
  assert.deepEqual(reach({ squads: [led, { ...other, lead: "b1" }] }).outside, [["lead", "a1", "both", true], ["b1", "a1", "both", true]], "the leaders among themselves");
});

test("without a leader a squad brings no line: only what is written of its own; a whole squad that is reached alike is said once", () => {
  assert.deepEqual(reach({ squads: [led, other] }, "b"), { among: [], outside: [] });
  const wide = reach({ squads: [other, { ...led, lead: undefined, members: ["a1", "a2", "a3"] }], channels: [{ between: ["a1", "b1", "b2"], within: "task" }, { from: ["as-b1"], to: "a2" }] });
  assert.deepEqual(wide.outside, [["b1", "a1", "both", false], ["b1", "a2", "in", true], ["b2", "a1", "both", false]]);
  assert.deepEqual(reach({ squads: [other, { ...led, lead: undefined, members: ["a1", "a2", "a3"] }], channels: [{ between: ["a1", "b1", "b2"], within: "task" }] }).outside, [["b", "a1", "both", false]]);
});

test("one way is one way; this person is 你, and one who is not of the team is not made up", () => {
  const { among, outside } = reach({ squads: [{ ...led, lead: undefined, members: ["a1", "a2", "a3"] }], channels: [{ from: ["as-me", "as-stranger", "as-service"], to: "a1" }, { from: ["as-a1"], to: "solo" }, { from: ["as-a2"], to: "a3" }] });
  assert.deepEqual(outside, [["你", "a1", "in", true], ["solo", "a1", "out", true]]); assert.deepEqual(among, [{ from: "a2", to: "a3" }]);
});

test("said twice it is drawn once, at the more of the two", () => {
  assert.deepEqual(reach({ squads: [led], channels: [{ between: ["a1", "a2", "a3", "lead"], within: "task" }, { between: ["a2", "a3"], within: "project" }, { from: ["as-a1"], to: "a2" }] }),
    { among: [{ between: ["a1", "a2", "a3"], always: false }, { between: ["a2", "a3"], always: true }, { between: ["a1", "a2"], always: true }, { between: ["a1", "a3"], always: true }], outside: [["lead", "a1", "both", true], ["lead", "a2、a3", "both", false]] });
});

test("the one above who is written into a squad is outside of it", () => {
  assert.deepEqual(reach({ squads: [{ name: "a", members: ["lead", "a1", "a2"] }], channels: [{ between: ["lead", "a1"], within: "project" }] }), { among: [], outside: [["lead", "a1", "both", true]] });
});

test("when the one above hears of it: as it is written, and what is left out as the service takes it", () => {
  const up = (more?: object) => rulesOf(file({ squads: [{ ...led, ...more && { up: more } }] }).squads[0]!.up!).map(one => [one.key, one.lead, one.above, one.you]);
  assert.deepEqual(up(), [["work", "马上", "4 小时没管", null], ["stuck", "马上", "1 小时没管", null], ["again", "马上", "4 小时没管", null], ["raised", "马上", "马上", null], ["used", "马上", null, null], ["above", null, "马上", null], ["yours", null, "马上", "马上"]]);
  const said = up({ stuck: "30m", again: "2h", done: "now" }); assert.deepEqual([said[1]![2], said[2]![2], said[4]![2]], ["30 分钟没管", "2 小时没管", "马上"]);
  assert.deepEqual(file({ squads: [led, other] }).squads.map(one => [one.decides, one.up === null]), [[["assign", "rework", "close"], false], [[], true]]);
});
