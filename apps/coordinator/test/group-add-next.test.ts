// What comes next for a plan to add a group (group-add/next.ts): one table of situations, each with who acts, what apply may take, and what
// is said. The plan's read and apply both decide from this function, so they cannot disagree.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nextStep, type Situation } from "../src/group-add/next.ts";

const done: Situation = {
  planId: "P", writer: "lead", approval: "approved", owner: "boss", teamChanged: null, modeChanged: null, acting: false, existingSession: false,
  session: "ready", directoryFilled: false, grant: true, identity: true, signs: true, group: "registered", groupDiff: [], team: "done",
  harness: true, doorbell: true, refused: {},
};
const notStarted: Partial<Situation> = { session: "none", signs: null, group: "none", team: "none", harness: false, doorbell: false };

/** [case, the situation's differences from a finished plan, who acts, the step apply takes, what is said] */
export const table: Array<[string, Partial<Situation>, string, string | null, RegExp]> = [
  ["all done, recording", {}, "nobody", null, /^都好了。群还在试用[\s\S]*act）要另外问使用者/],
  ["all done, the project acts", { acting: true }, "nobody", null, /^都好了。项目的群助手 harness 是 act，这个群已经在被干预/],
  ["waiting for the owner: nothing is touched, the private lines neither", { ...notStarted, approval: "waiting" }, "owner", null, /^等项目所有者（boss）回答[\s\S]*之前什么都不要动/],
  ["the owner said not now", { approval: "declined" }, "leader", null, /先不加/],
  ["the question was withdrawn", { approval: "withdrawn" }, "leader", null, /撤回/],
  ["voided by the team, Session not opened", { ...notStarted, teamChanged: { from: 3, to: 5 } }, "leader", null, /版本 3 → 5[\s\S]*--resume P[\s\S]*（会话还没开）/],
  ["voided by the team, Session opened", { group: "registered", team: "none", teamChanged: { from: 3, to: 5 } }, "leader", null, /版本 3 → 5[\s\S]*--resume P[\s\S]*接着用/],
  ["voided by the harness mode, before registering", { ...notStarted, modeChanged: { told: "record", now: "act" } }, "leader", null, /从问所有者时的 record 变成了 act[\s\S]*作废/],
  ["the harness mode changed after registering: no matter", { modeChanged: { told: "record", now: "act" }, acting: true }, "nobody", null, /^都好了。项目的群助手 harness 是 act/],
  ["the group retired", { group: "retired" }, "leader", null, /已经退役/],
  ["registered otherwise", { groupDiff: ["会话：这次 A，登记的是 B"] }, "leader", null, /登记的群和清单不一样（会话：这次 A，登记的是 B）/],
  ["the existing Session is gone", { existingSession: true, session: "gone" }, "leader", null, /现有的会话不在了/],
  ["no grant yet", { ...notStarted, grant: false }, "person", null, /^先做“运行时授权和目录”/],
  ["no grant, refused last time", { ...notStarted, grant: false, refused: { session: "FORBIDDEN: 授权不对" } }, "person", null, /上次开会话被拒：FORBIDDEN: 授权不对/],
  ["the grant just added after a refusal", { ...notStarted, refused: { session: "FORBIDDEN: 授权不对" } }, "evoLoop", "session", /^lead 来 evoloop group apply P（上次被拒：FORBIDDEN: 授权不对）/],
  ["the directory filled since", { ...notStarted, directoryFilled: true }, "leader", null, /目录出清单以后放进了东西/],
  ["ready to open the Session", { ...notStarted }, "evoLoop", "session", /^lead 来 evoloop group apply P$/],
  ["Session reserved, group not registered", { session: "reserved", signs: false, group: "none", team: "none" }, "evoLoop", "group", /^evoloop group apply P$/],
  ["Session reserved, group registered", { session: "reserved", signs: false, team: "none" }, "runner", null, /等执行服务/],
  ["signing not set up", { team: "none", identity: false }, "person", null, /^先做“群助手身份和签名”/],
  ["signs as someone else", { team: "none", signs: false }, "person", null, /^先做“群助手身份和签名”/],
  ["ready to add the member", { team: "none" }, "evoLoop", "team", /^evoloop group apply P$/],
  ["the member refused last time", { team: "none", refused: { team: "TEAM_BINDING_CHANGED: x" } }, "evoLoop", "team", /（上次被拒：TEAM_BINDING_CHANGED: x）/],
  ["the member without its channels", { team: "partial" }, "leader", null, /路线、通道或组没有都在/],
  ["an existing Session: no writer named", { existingSession: true, group: "none", team: "not-needed" }, "evoLoop", "group", /^evoloop group apply P$/],
  ["harness config not done", { harness: false, doorbell: false }, "person", null, /^先做“群助手配置”/],
  ["no harness entry, then one recording, before registering: not void", { ...notStarted, modeChanged: { told: "none", now: "record" } }, "evoLoop", "session", /^lead 来 evoloop group apply P$/],
  ["turned to act after registering: said at once", { team: "none", modeChanged: { told: "record", now: "act" }, acting: true }, "evoLoop", "team", /^注意：项目的群助手 harness 在登记以后变成了 act[\s\S]*evoloop group apply P$/],
  ["voided while the owner is asked: said at once", { ...notStarted, approval: "waiting", teamChanged: { from: 3, to: 5 } }, "leader", null, /作废，问所有者的那条请求不用再答（重出清单时会撤回）/],
  ["the existing Session left the team", { existingSession: true, team: "gone" }, "leader", null, /现在不是了/],
  ["the member is in, signing not set up: not done", { identity: false }, "person", null, /^先做“群助手身份和签名”/],
  ["a member already, signing as someone else: not done", { existingSession: true, team: "not-needed", signs: false }, "person", null, /^先做“群助手身份和签名”/],
  ["the Session closed", { session: "closed", group: "none" }, "leader", null, /已经关了/],
  ["the Session closed, the group registered: retire it first", { session: "closed" }, "leader", null, /已经关了[\s\S]*先让这个群退役[\s\S]*再重新出一份清单/],
  ["the Session unknown", { session: "unknown", group: "none" }, "leader", null, /状态未知[\s\S]*先查清/],
  ["doorbell not rung", { doorbell: false }, "person", null, /^先做“门铃”/],
];

for (const [name, change, who, run, say] of table)
  test(`next step: ${name}`, () => {
    const next = nextStep({ ...done, ...change });
    assert.deepEqual([next.who, next.run], [who, run]);
    assert.match(next.say, say);
    if (next.run === null) assert.doesNotMatch(next.say, /^(\S+ 来 )?evoloop group apply/, "never told to apply when apply would do nothing");
  });

/** Every combination of the situation's parts (a loop, not a list): three rules hold for each, so a missing case cannot hide. */
test("next step, every combination: no apply without the owner's yes; 'all done' only with all seven steps; apply named only when it has its step", () => {
  const values = {
    approval: ["waiting", "approved", "declined", "withdrawn"], teamChanged: [null, { from: 3, to: 5 }],
    modeChanged: [null, { told: "record", now: "act" }, { told: "none", now: "record" }], acting: [false, true], existingSession: [false, true],
    session: ["none", "reserved", "ready", "gone", "closed", "unknown"], directoryFilled: [false, true], grant: [false, true], identity: [false, true],
    signs: [null, true, false], group: ["none", "registered", "retired"], groupDiff: [[], ["x"]], team: ["not-needed", "gone", "none", "partial", "done"],
    harness: [false, true], doorbell: [false, true], refused: [{}, { session: "x" }],
  } as const;
  const keys = Object.keys(values) as Array<keyof typeof values>;
  let seen = 0;
  const walk = (i: number, at: Record<string, unknown>) => {
    if (i < keys.length) { for (const v of values[keys[i]!]) walk(i + 1, { ...at, [keys[i]!]: v }); return; }
    const s = { ...done, ...at } as Situation, next = nextStep(s);
    seen++;
    const where = JSON.stringify(at);
    if (s.approval !== "approved") assert.equal(next.run, null, `no apply without the owner's yes: ${where}`);
    if (next.who === "nobody")
      assert.ok(s.approval === "approved" && !s.teamChanged && s.grant && s.identity && s.signs === true && s.session === "ready" && s.group === "registered"
        && !s.groupDiff.length && (s.team === "done" || s.team === "not-needed") && s.harness && s.doorbell, `'all done' with a step not done: ${where}`);
    if (next.run === "session") assert.ok(s.session === "none" && s.grant && !s.directoryFilled && !s.teamChanged, `apply would open a Session it should not: ${where}`);
    if (next.run === "group") assert.ok((s.session === "reserved" || s.session === "ready") && s.group === "none" && !s.teamChanged, `apply would register when it should not: ${where}`);
    if (next.run === "team") assert.ok(s.session === "ready" && s.team === "none" && s.identity && s.signs === true && s.group === "registered" && !s.groupDiff.length && !s.teamChanged,
      `apply would add the member when it should not: ${where}`);
    assert.equal(/evoloop group apply/.test(next.say), next.run !== null, `told to apply exactly when apply has its step: ${where}`);
    if (s.modeChanged?.now === "act" && s.modeChanged.told !== "act" && s.group === "none")
      assert.equal(next.run, null, `turned to act before registering: nothing registered, nothing opened: ${where}`);
    if ((s.session === "closed" || s.session === "gone") && s.group === "registered" && /会话(已经关了|不在了)/.test(next.say))
      assert.match(next.say, /先让这个群退役/, `a registered group on a dead Session: retire it first: ${where}`);
  };
  walk(0, {});
  assert.ok(seen > 1_000_000, `combinations looked at: ${seen}`);
});
