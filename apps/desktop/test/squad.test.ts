/** 团队 · 成员 · 组织 · 一个组 (canvas board 57): who of it may write to whom, and whom its things go to first. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamRevision } from "@evoloop/contracts/team";
import { resourceFits } from "../src/main/shapes";
import { teamFileOf } from "../src/main/team-file";
import { layOut } from "../src/renderer/pages/team/reach-lines";
import { peopleOf, reachOf, rulesOf, type Line } from "../src/shared/squad";
import type { TeamMember } from "../src/shared/team";

const member = (id: string, more: Partial<TeamMember> = {}): TeamMember => ({ id, name: id, roleId: `role-${id}`, chat: null, sessionId: `s-${id}`, state: null, sessionIds: [`s-${id}`], ...more }) as TeamMember;
const names = ["lead", "a1", "a2", "a3", "b1", "b2", "solo"], members = names.map(name => member(name, name === "lead" ? { lead: true } : {}));
const file = (spec: object) => teamFileOf({ spec: { routes: [], members: names.map(name => ({ name, roleId: `role-${name}`, actorId: `as-${name}`, sessionId: `s-${name}` })), notices: { to: "lead", sender: "as-service", level: "all" }, channels: [], ...spec } } as unknown as TeamRevision, true);
const led = { name: "a", title: "甲组", lead: "a1", members: ["a2", "a3"] }, other = { name: "b", title: "乙组", members: ["b1", "b2"] };
const told = ({ who, at, way, always }: Line) => [who.kind === "lead" ? "统筹" : who.name, at.join("、"), way, always];
const reach = (spec: object, name = "a") => { const all = file(spec), found = reachOf(all.squads.find(one => one.name === name)!, members, all)!; return { among: found.among, outside: found.outside.map(told) }; };
const plain = { ...led, lead: undefined, members: ["a1", "a2", "a3"] };

test("a squad with a leader: the leader with each, the others inside a Task they share; and the one above with every one of them, for whom no line is needed", () => {
  const { among, outside } = reach({ squads: [led, other] });
  assert.deepEqual(among, [{ leader: "a1", at: ["a2", "a3"], way: "both", always: true }, { between: ["a2", "a3"], always: false }]);
  assert.deepEqual(outside, [["统筹", "a1、a2、a3", "both", true]], "the notices of the service are nobody who writes");
  assert.deepEqual(reach({ squads: [led, { ...other, lead: "b1" }] }).outside, [["统筹", "a1、a2、a3", "both", true], ["b1", "a1", "both", true]], "the leaders among themselves");
});

test("without a leader a squad brings no line: only what is written of its own; a whole squad that is reached alike is said once", () => {
  assert.deepEqual(reach({ squads: [led, other] }, "b"), { among: [], outside: [["统筹", "b1、b2", "both", true]] });
  const wide = reach({ squads: [other, plain], channels: [{ between: ["a1", "b1", "b2"], within: "task" }, { from: ["as-b1"], to: "a2" }] });
  assert.deepEqual(wide.outside.slice(1), [["b1", "a1", "both", false], ["b1", "a2", "in", true], ["b2", "a1", "both", false]]);
  assert.deepEqual(reach({ squads: [other, plain], channels: [{ between: ["a1", "b1", "b2"], within: "task" }] }).outside.slice(1), [["b", "a1", "both", false]]);
});

test("a sender is written by name or by what it signs with; one way is one way, and one who is not of the team is not made up", () => {
  for (const sign of [(name: string) => name, (name: string) => `as-${name}`]) {
    const { among, outside } = reach({ squads: [plain], channels: [{ from: ["as-me", "as-stranger", "as-service"], to: "a1" }, { from: [sign("a1")], to: "solo" }, { from: [sign("solo")], to: "a2" }, { from: [sign("a2")], to: "a3" }] });
    assert.deepEqual(outside.slice(1), [["solo", "a1", "out", true], ["solo", "a2", "in", true]]); assert.deepEqual(among, [{ from: "a2", to: "a3" }]);
  }
});

test("at any time one way and only inside a Task the other way is not at any time both ways", () => {
  assert.deepEqual(reach({ squads: [plain], channels: [{ between: ["a1", "solo"], within: "task" }, { from: ["solo"], to: "a1" }] }).outside.slice(1), [["solo", "a1", "in", true], ["solo", "a1", "both", false]]);
  assert.deepEqual(reach({ squads: [plain], channels: [{ between: ["a1", "a2"], within: "task" }, { from: ["a1"], to: "a2" }] }).among, [{ between: ["a1", "a2"], always: false }, { from: "a1", to: "a2" }]);
});

test("of two seats that sign alike neither writes to the other, and both may what one may; to one without a Session nobody writes at any time", () => {
  const as = (more: Record<string, object>) => ({ members: names.map(name => ({ name, roleId: `role-${name}`, actorId: `as-${name}`, sessionId: `s-${name}`, ...more[name] })) });
  const alike = as({ a3: { actorId: "as-a2", roleId: "role-a2" } });
  assert.deepEqual(reach({ ...alike, squads: [plain], channels: [{ between: ["a1", "a2", "a3"], within: "task" }, { between: ["a2", "solo"], within: "project" }] }),
    { among: [{ between: ["a1", "a2"], always: false }, { between: ["a1", "a3"], always: false }], outside: [["统筹", "a1、a2、a3", "both", true], ["solo", "a2", "both", true], ["solo", "a3", "out", true], ["solo", "a3", "both", false]] });
  assert.deepEqual(reach({ ...as({ solo: { sessionId: undefined } }), squads: [plain], channels: [{ between: ["a1", "solo"], within: "project" }] }).outside.slice(1), [["solo", "a1", "in", true], ["solo", "a1", "both", false]]);
});

test("said twice it is drawn once, at the more of the two", () => {
  assert.deepEqual(reach({ squads: [led], channels: [{ between: ["a1", "a2", "a3", "lead"], within: "task" }, { between: ["a2", "a3"], within: "project" }, { from: ["as-a1"], to: "a2" }] }),
    { among: [{ leader: "a1", at: ["a2", "a3"], way: "both", always: true }, { between: ["a2", "a3"], always: true }], outside: [["统筹", "a1、a2、a3", "both", true]] });
});

test("the one above who is written into a squad is outside of it; with no word of who may write to whom, none is said", () => {
  assert.deepEqual(reach({ squads: [{ name: "a", members: ["lead", "a1", "a2"] }], channels: [{ between: ["lead", "a1"], within: "task" }] }), { among: [], outside: [["统筹", "a1、a2", "both", true]] });
  const silent = file({ squads: [plain], channels: undefined }); assert.equal(silent.lines, null); assert.equal(reachOf(silent.squads[0]!, members, silent), null);
  const { lines, ...before } = silent; assert.deepEqual([resourceFits("teamFile", silent), resourceFits("teamFile", before), resourceFits("teamFile", { ...silent, leadersHear: undefined })], [true, false, false], "one kept from before is read again");
});

/** Not the drawing, but what it must never do: two lines that are not one share no piece of the way and no end, and each end stands at whom it is of. */
test("no two lines lie on one another, and each ends at whom it is of, whatever is written", () => {
  let seed = 7; const random = (n: number) => { seed = Math.imul(seed, 1103515245) + 12345 & 0x7fffffff; return (seed >> 16) % n; }, some = (n: number) => { const left = [...names]; return Array.from({ length: n }, () => left.splice(random(left.length), 1)[0]!); };
  let drawn = 0;
  for (let round = 0; round < 400; round += 1) {
    const lead = random(2) ? "a1" : undefined, all = file({ squads: [{ ...plain, lead }, ...random(2) ? [other] : []], channels: Array.from({ length: random(6) }, () => random(3) ? { between: some(2 + random(2)), within: random(2) ? "task" : "project" } : (([from, to]) => ({ from: [from], to }))(some(2) as [string, string])) });
    const people = peopleOf(all.squads[0]!, members, all), found = reachOf(all.squads[0]!, members, all)!, map = layOut(found, lead ?? null, people, [640, 700, 1000, 1136, 1500][random(5)]!);
    for (const net of map.nets) for (const [x1, y1, x2, y2] of net.parts) assert.ok((x1 === x2 || y1 === y2) && [x1, y1, x2, y2].every(Number.isFinite) && Math.min(y1, y2) >= 0 && Math.max(y1, y2) <= map.high, `round ${round}`);
    map.nets.forEach((one, n) => map.nets.slice(n + 1).forEach(next => { for (const a of one.parts) for (const b of next.parts) {
      const [i, k] = a[0] === a[2] && a[1] !== a[3] ? [0, 1] as const : [1, 0] as const, along = (part: typeof a) => part[i] === part[i + 2 as 2 | 3]; if (!along(a) || !along(b)) continue;
      const reachOver = Math.min(Math.max(a[k], a[k + 2 as 2 | 3]), Math.max(b[k], b[k + 2 as 2 | 3])) - Math.max(Math.min(a[k], a[k + 2 as 2 | 3]), Math.min(b[k], b[k + 2 as 2 | 3]));
      assert.ok(reachOver < 0 || Math.abs(a[i] - b[i]) >= 2, `round ${round}: ${JSON.stringify([one.says, a, next.says, b])}`);
    } }));
    for (const [n, line] of found.outside.entries()) {
      const net = map.nets.find(each => each.says === `outside:${n}`)!, box = map.outer[map.rowOf[n]!]!, whole = line.at.length === people.length && people.length > 1; drawn += 1;
      const there = net.tips.filter(tip => tip.x > map.edge + 4), here = net.tips.filter(tip => tip.x <= map.edge + 4);
      assert.equal(there.length, line.way === "in" ? 0 : 1, `round ${round}`); assert.equal(here.length, line.way === "out" ? 0 : whole ? 1 : line.at.length, `round ${round}: ${JSON.stringify([line, net, map.edge])}`); assert.ok(there.every(({ y }) => y > box && y < box + 52));
      if (!whole) assert.deepEqual(new Set(here.map(({ y, x }) => line.at.find(name => { const at = map.at.get(name)!; return y > at.y && y < at.y + 52 && Math.abs(x - at.x - map.wide) < 8; }))), new Set(line.way === "out" ? [] : line.at), `round ${round}`);
    }
  }
  assert.ok(drawn > 600, `drawn ${drawn}`);
});

test("when the one above hears of it: as it is written, and what is left out as the service takes it", () => {
  const up = (more?: object) => rulesOf(file({ squads: [{ ...led, ...more && { up: more } }] }).squads[0]!.up!).map(one => [one.key, one.lead, one.above, one.you]);
  assert.deepEqual(up(), [["work", "马上", "4 小时没管", null], ["stuck", "马上", "1 小时没管", null], ["again", "马上", "4 小时没管", null], ["raised", "马上", "马上", null], ["used", "马上", null, null], ["above", null, "马上", null], ["yours", null, "马上", "马上"]]);
  const said = up({ stuck: "30m", again: "2h", done: "now" }); assert.deepEqual([said[1]![2], said[2]![2], said[4]![2]], ["30 分钟没管", "2 小时没管", "马上"]);
  assert.deepEqual(file({ squads: [led, other] }).squads.map(one => [one.decides, one.up === null]), [[["assign", "rework", "close"], false], [[], true]]);
});
