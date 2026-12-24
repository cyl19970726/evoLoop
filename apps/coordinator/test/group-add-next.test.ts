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
  ["the member without its channels", { team: "partial" }, "leader", null, /路线或通道没有都在/],
  ["an existing Session: no writer named", { existingSession: true, group: "none", team: "not-needed" }, "evoLoop", "group", /^evoloop group apply P$/],
  ["harness config not done", { harness: false, doorbell: false }, "person", null, /^先做“群助手配置”/],
  ["doorbell not rung", { doorbell: false }, "person", null, /^先做“门铃”/],
];

for (const [name, change, who, run, say] of table)
  test(`next step: ${name}`, () => {
    const next = nextStep({ ...done, ...change });
    assert.deepEqual([next.who, next.run], [who, run]);
    assert.match(next.say, say);
    if (next.run === null) assert.doesNotMatch(next.say, /^(\S+ 来 )?evoloop group apply/, "never told to apply when apply would do nothing");
  });
