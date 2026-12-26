// Squads in team.yml: what a file may say, what each mistake is told, and the lines a squad with a leader brings.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readTeam, squadChannels, squadDecides, squadPeople, squadsTooEarly, squadUp, teamChannels, teamSchema, type Squad, type Team } from "../src/team-spec.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const member = (name: string, n: number, more: object = {}) => ({ name, roleId: uuid(n), actorId: `${name}-id`, sessionId: uuid(100 + n), ...more });
const plain = {
  members: [member("leader", 1), member("architecture", 2), member("dev", 3), member("dev-2", 4), member("product", 5), member("ops", 6)],
  routes: [], channels: [{ from: ["owner"], to: "dev", steer: true, start: false }], notices: { to: "leader", sender: "notice-bot", level: "all" },
};
const led = { name: "dev", title: "开发组", lead: "architecture", members: ["dev", "dev-2"] };
const problems = (squads: unknown, base: object = plain) => {
  const parsed = teamSchema.safeParse({ ...base, squads });
  return parsed.success ? [] : parsed.error.issues.map(i => i.message);
};
const refused = (squads: unknown, why: RegExp, base?: object) => assert.ok(problems(squads, base).some(m => why.test(m)), `${why} in ${JSON.stringify(problems(squads, base))}`);

test("a squad is a name and its members; the rest may be left out, and is stored as it was written", () => {
  assert.deepEqual(problems([{ name: "dev", members: ["dev"] }]), []);
  assert.deepEqual(problems([led]), []);
  assert.deepEqual(problems([{ ...led, decides: ["assign"], up: { stuck: "30m", again: "2h", done: "now" } }]), []);
  assert.deepEqual(problems([{ ...led, members: ["architecture", "dev"] }]), [], "a leader also listed as a member is one person");
  assert.deepEqual(squadPeople({ ...led, members: ["architecture", "dev"] }), ["architecture", "dev"]);
  const parsed = teamSchema.parse({ ...plain, squads: [led, { name: "helpers", members: ["ops"] }] });
  assert.deepEqual(parsed.squads, [led, { name: "helpers", members: ["ops"] }], "no default is written into the revision");
  // The defaults are filled in where they are used.
  assert.deepEqual([squadDecides(led as Squad), squadUp(led as Squad)], [["assign", "rework", "close"], { stuck: "1h", again: "daily", done: "daily" }]);
  assert.deepEqual([squadDecides({ ...led, decides: [] } as Squad), squadUp({ ...led, up: { stuck: "30m" } } as Squad)], [[], { stuck: "30m", again: "daily", done: "daily" }]);
  assert.deepEqual([squadDecides({ name: "helpers", members: ["ops"] }), squadUp({ name: "helpers", members: ["ops"] })], [[], null], "without a leader nobody decides and nothing waits");
});

test("each mistake is refused in words that say which squad and what is wrong", () => {
  refused([{ ...led, members: ["dev", "nobody"] }], /「开发组」的 nobody 不是团队成员/);
  refused([{ ...led, lead: "nobody" }], /「开发组」的 nobody 不是团队成员/);
  refused([led, { name: "other", members: ["dev"] }], /dev 已经在「开发组」里了：一个人只在一个组/);
  refused([led, { name: "other", members: ["architecture"] }], /architecture 已经在「开发组」里了/);
  refused([{ ...led, members: ["dev", "dev"] }], /「开发组」里有人写了两遍/);
  refused([led, { name: "dev", members: ["ops"] }], /有两个组都叫 dev/);
  refused([led, { name: "other", title: "开发组", members: ["ops"] }], /有两个组都叫「开发组」/);
  refused([{ ...led, lead: "leader" }], /leader 是统筹（notices\.to），不能又当组长/);
  const members = (change: (m: ReturnType<typeof member>) => object) => ({ ...plain, members: plain.members.map(change) });
  refused([led], /组长 architecture 没有绑会话/, members(m => m.name === "architecture" ? { name: m.name, roleId: m.roleId, actorId: m.actorId } : m));
  // The leader's identity signs for someone else as well: whoever shares it could decide too.
  refused([led], /组长 architecture 和别的成员共用一个身份/, members(m => m.name === "ops" ? { ...m, roleId: uuid(2), actorId: "architecture-id" } : m));
  refused([led], /组长 architecture 就是发通知的那个身份/, { ...plain, notices: { ...plain.notices, sender: "architecture-id" } });
  const { channels: _c, ...noChannels } = plain, { notices: _n, ...noNotices } = plain;
  refused([led], /「开发组」有组长，要先写 channels/, noChannels);
  refused([led], /「开发组」有组长，要先写 notices/, noNotices);
  refused([{ name: "helpers", members: ["ops"], decides: ["assign"] }], /组 helpers 没有组长，不能写 decides 和 up/);
  refused([{ name: "helpers", members: ["ops"], up: {} }], /没有组长，不能写 decides 和 up/);
  // Not ways a file may be written at all.
  for (const bad of [[], [{ name: "dev", members: [] }], [{ ...led, up: { stuck: "daily" } }], [{ ...led, up: { stuck: "2d" } }], [{ ...led, decides: ["cancel"] }], [{ ...led, squads: [] }]])
    assert.notDeepEqual(problems(bad), [], JSON.stringify(bad));
});

test("a squad without a leader asks for neither notices nor channels, and brings no line", () => {
  const bare = { members: plain.members, routes: [] };
  assert.deepEqual(problems([{ name: "helpers", title: "群助手", members: ["ops", "dev"] }], bare), []);
  const team = teamSchema.parse({ ...plain, squads: [{ name: "helpers", members: ["ops", "dev", "dev-2"] }] });
  assert.deepEqual(squadChannels(team), []);
  assert.deepEqual(teamChannels(team), team.channels);
  assert.equal(squadsTooEarly(team), null);
});

test("a squad with a leader brings its lines: messages only, and nothing between two squads' members", () => {
  const team = teamSchema.parse({ ...plain, squads: [led, { name: "need", lead: "product", members: ["ops"] }] });
  assert.deepEqual(squadChannels(team), [
    { between: ["architecture", "dev"], within: "project" }, { between: ["architecture", "dev-2"], within: "project" },
    { between: ["dev", "dev-2"], within: "task" }, { from: ["notice-bot"], to: "architecture", steer: false, start: false },
    { between: ["product", "ops"], within: "project" }, { from: ["notice-bot"], to: "product", steer: false, start: false },
    { between: ["leader", "architecture", "product"], within: "project" },
  ]);
  assert.deepEqual(teamChannels(team).slice(0, 1), team.channels, "added to what channels says, never in place of it");
  assert.match(squadsTooEarly(team)!, /还写不进去[\s\S]*dev、need/);
  assert.equal(squadsTooEarly(null), null);
});

test("a team without squads reads as it always did", () => {
  const team = teamSchema.parse(plain);
  assert.equal("squads" in team, false);
  assert.deepEqual([squadChannels(team), teamChannels(team), squadsTooEarly(team)], [[], team.channels, null]);
  assert.deepEqual(teamChannels({ } as Team), []);
});

test("a stored revision with a part this version does not know is said to be unreadable, by that part, and is not a cleared team", () => {
  assert.deepEqual(readTeam(null), { spec: null, unreadable: null });
  assert.deepEqual(readTeam(plain).spec, teamSchema.parse(plain));
  assert.deepEqual(readTeam({ ...plain, future: [{ x: 1 }] }), { spec: null, unreadable: "future" });
  assert.deepEqual(readTeam({ ...plain, squads: [{ ...led, budget: 3 }] }), { spec: null, unreadable: "squads.0.budget" });
});
