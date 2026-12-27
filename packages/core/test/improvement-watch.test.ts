// What a round reads about whoever has to move: by which name the user knows them, and that it was tried before. The store has its own tests.
import assert from "node:assert/strict";
import test from "node:test";
import type { ImprovementSettings } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import { watchImprovements } from "../src/improvement-watch.js";

const settings: ImprovementSettings = { leaderRoleId: null, owner: "person", timeZone: "Asia/Shanghai", sender: "herald" };
const short = "## 改哪一样\n\n哪一类：做法\n改到谁：night\n\n改成：先写\n\n## 哪天装\n\n2026-11-02\n\n## 谁提的\n\n谁：night\n原话在哪：night 的交接记录";
const roles = { lead: { templateKey: "lead", title: "Lead" }, desk: { roleClass: "business", title: "值班助理" }, bare: { roleClass: "business", title: " " }, vague: { title: "新岗位" }, changing: { roleClass: "business", title: "想改成的" } } as const;
const whole = `## 出自哪件真事\n\n周三的交接\n\n## 什么毛病\n\n没写\n\n${short.replace("改成：先写", "要先问的：没有\n改成：先写")}\n\n## 以前的数\n\n7 次`;
interface World {
  members?: { name: string; roleId: keyof typeof roles; actorId: string; sessionId?: string; primary?: boolean }[];
  /** What the Sessions are called, and the seats there are. */
  called?: Record<string, string>; seats?: { name: string; currentSessionId: string; kind?: "own" }[];
  assigned?: { kind: "owned"; sessionId: string } | { kind: "external"; linkId: string } | null; uses?: { result: "good" | "bad"; deliveryId: string; actorId?: string }[]; state?: "todo" | "in_progress";
  /** Whoever checked the one that was handed in found that it was not done. */
  turnedDown?: boolean;
}
const night = { name: "night", roleId: "desk", actorId: "night-actor", sessionId: "s-night" } as const;
/** What a round sees where one was to be in place long ago. */
async function round({ members = [night], called = {}, seats = [], assigned = null, uses = [], state = "in_progress", turnedDown = false }: World, content = short) {
  const at = "2026-11-01T01:00:00.000Z", task = { id: "t", title: "交接", state, owner: "desk", currentRevisionId: "r3", content, acceptance: "看得到", createdAt: at };
  const revisions = [{ id: "r1", version: 1, state: "in_progress" }, { id: "r2", version: 2, state: "todo" }, { id: "r3", version: 3, state }].map(one => ({ ...one, createdAt: at, actorId: "a", reason: "", content }));
  const delivery = uses.length ? { id: "d1", createdAt: at, now: "none", concluded: false, bad: uses.some(use => use.result === "bad") ? { id: "u1", createdAt: at } : null } : null, role = (id: string) => ({ id, state: id === "changing" ? "candidate" : "active", proposal: roles[id as keyof typeof roles] });
  const reader = {
    team: { current: async () => ({ spec: { members } }), handoff: async () => null }, seats: { list: async () => seats }, sessionLines: { getLiveSessionLineEntryForTask: async () => null },
    liveUse: { improvements: async () => ({ open: [{ taskId: "t", createdAt: at, line: { entries: 0, leftAt: null }, delivery }], freed: [], moved: [] }), onTrial: async () => [], getLiveUsePlan: async () => ({ by: "retro", dueAt: "2026-11-30T01:00:00.000Z", where: "交接记录", version: 1 }), listLiveUses: async () => uses },
    sessionAssignments: { getTaskSessionAssignment: async () => assigned && { state: "assigned", version: 1, target: assigned, recipientActorId: "early-actor", taskRevisionId: "r3", updatedAt: at },
      getSessionProfile: async ({ sessionId }: { sessionId: string }) => ({ displayName: called[sessionId] ?? null }) },
    getRole: async (id: string) => role(id), getLastStandingRevision: async () => ({ state: "active", proposal: { ...roles.changing, title: "原来的" } }), getRuntimeSession: async (id: string) => id === "s-early" ? { id, roleId: "desk" } : id === "s-bare" ? { id, roleId: "bare" } : null,
    getTask: async () => task, getTaskRevision: async () => revisions[2], listTaskRevisions: async () => revisions, getTaskProposal: async () => ({ completionBoundary: "used", parts: [{ kind: "document", name: "装在哪" }] }), decisionRequests: { getDecisionRequest: async () => null }, listObservations: async () => turnedDown ? [{ deliveryId: "d1", result: "notUsed", conditionResults: [{ number: 1, result: "notMet" }] }] : [],
    listDeliveries: async () => uses.length ? [{ id: "d1", createdAt: at, technicalResult: "passed", taskRevisionId: "r1" }] : [], getDelivery: async () => null, listMemberNames: async () => [],
  };
  const watch = await watchImprovements(reader as unknown as Reader, settings, text => text, "2026-11-20T01:00:00.000Z");
  return watch!;
}
const late = async (world: World) => { const { chase } = await round(world); assert.equal(chase.length, 1); return chase[0]!; };

test("the user reads the name the list of the team has: the seat, else what the Session is called, else the Role; for an agent it stays the name of the team file", async () => {
  const seats = [{ name: "夜班", currentSessionId: "s-night" }], called = { "s-night": "夜班二号", "s-early": "早班" };
  assert.deepEqual((await late({ seats, called })).first, { id: "night-actor", name: "night", shown: "夜班" });
  assert.equal((await late({ called })).first!.shown, "夜班二号"); assert.equal((await late({})).first!.shown, "值班助理"); assert.equal((await late({ members: [{ ...night, roleId: "changing" }], assigned: { kind: "owned", sessionId: "s-night" } })).first!.shown, "原来的", "as it was accepted last");
  // A seat is registered under the name in the team file, which is no name for a person.
  const same = [{ name: "night", currentSessionId: "s-night" }];
  assert.equal((await late({ seats: same, called })).first!.shown, "夜班二号"); assert.equal((await late({ seats: same, called: { "s-night": "night" } })).first!.shown, "值班助理");
  assert.equal((await late({ seats: [{ ...seats[0]!, kind: "own" }], called })).first!.shown, "夜班二号", "a Session somebody keeps for themselves is no seat");
  assert.equal((await late({ members: [{ name: "night", roleId: "desk", actorId: "night-actor" }], seats, called })).first!.shown, "值班助理", "without a Session, the Role");
  assert.equal((await late({ members: [{ ...night, roleId: "bare" }], assigned: { kind: "owned", sessionId: "s-night" } })).first!.shown, null);
  assert.equal((await late({ members: [{ name: "leader", roleId: "lead", actorId: "l", sessionId: "s-lead" }, night], assigned: { kind: "owned", sessionId: "s-lead" }, called: { "s-lead": "总管" } })).first!.shown, "统筹");
});

test("a Session that is not in the team file has a name all the same, and never its id", async () => {
  const assigned = (sessionId: string) => ({ assigned: { kind: "owned" as const, sessionId } });
  assert.deepEqual((await late({ ...assigned("s-early"), called: { "s-early": "早班" } })).first, { id: "s-early", name: "s-early", shown: "早班" });
  assert.equal((await late(assigned("s-early"))).first!.shown, "值班助理"); assert.equal((await late(assigned("s-bare"))).first!.shown, null); assert.equal((await late(assigned("s-gone"))).first!.shown, null);
});

test("the text goes along with those names in it, and only where a name is all that is written", async () => {
  const { content: text, acceptance } = await late({ called: { "s-night": "夜班" } });
  assert.equal(text, short.replace("改到谁：night", "改到谁：夜班").replace("谁：night\n", "谁：夜班\n")); assert.match(text, /night 的交接记录/); assert.equal(acceptance, "看得到");
  // Whoever is in the team without a name to show is not said to be missing; whoever left it is.
  assert.match((await late({ members: [{ ...night, roleId: "bare" }] })).content, /改到谁：night\n/);
  assert.match((await late({ members: [{ ...night, name: "day-2" }] })).content, /改到谁：night（团队里没有）\n/);
});

test("found bad the last time and put back, it is another try; found good after that, or never judged, it is not", async () => {
  const use = (result: "good" | "bad") => ({ result, deliveryId: "d1" });
  for (const state of ["todo", "in_progress"] as const) {
    assert.equal((await late({ uses: [use("bad")], state })).triedBad, true); assert.equal((await late({ uses: [use("good"), use("bad")], state })).triedBad, true);
    assert.equal((await late({ uses: [use("bad"), use("good")], state })).triedBad, false); assert.equal((await late({ state })).triedBad, false);
  }
});

test("asked for a yes, they read the same names: in the text, and in why it is they who are asked", async () => {
  const { ask, chase } = await round({ members: [{ ...night, roleId: "vague" }], state: "todo" }, whole);
  assert.deepEqual([ask.length, chase.length, ask[0]!.why], [1, 0, "认不出「新岗位」是什么岗位"]); assert.match(ask[0]!.content, /改到谁：新岗位\n[^]*\n谁：新岗位\n/);
});

test("where one identity stands there twice, it is the one that is written to; by a name or a Session, that one; of a record, the Role", async () => {
  const members = [{ ...night, name: "check-a", sessionId: "s-a" }, { ...night, name: "check-b", sessionId: "s-b", primary: true }], called = { "s-a": "核对一号", "s-b": "核对二号" };
  const handed = await late({ members, called, assigned: { kind: "owned", sessionId: "s-a" } }); assert.deepEqual([handed.first!.name, handed.first!.shown], ["check-a", "核对一号"]);
  const byName = await late({ members: members.map(member => ({ ...member, actorId: "early-actor" })), called, assigned: { kind: "external", linkId: "link" } }); assert.deepEqual([byName.first!.name, byName.first!.shown], ["check-b", "核对二号"]);
  const { ask } = await round({ members, called, state: "todo", uses: [{ result: "bad", deliveryId: "d1", actorId: "night-actor" }] }, whole.replace("改到谁：night", "改到谁：check-a").replace("哪一类：做法", "哪一类：规矩"));
  assert.match(ask[0]!.content, /改到谁：核对一号\n/); assert.equal(ask[0]!.last!.foundBy, "值班助理", "the record does not say which of them it was");
  const alone = await round({ called: { "s-night": "夜班二号" }, state: "todo", uses: [{ result: "bad", deliveryId: "d1", actorId: "night-actor" }] }, whole.replace("哪一类：做法", "哪一类：规矩"));
  assert.equal(alone.ask[0]!.last!.foundBy, "夜班二号", "one alone goes by its own name");
});

test("asked once more, whoever is not known has no id shown, and one of the team without a name to show is not said to be missing", async () => {
  const { ask } = await round({ members: [{ ...night, roleId: "bare" }], state: "todo", uses: [{ result: "bad", deliveryId: "d1", actorId: "gone-actor" }] }, whole);
  assert.deepEqual([ask[0]!.last!.foundBy, ask[0]!.last!.reopened!.by], ["约好的人", null]); assert.match(ask[0]!.content, /改到谁：night\n/);
});

test("what was found not done the last time is not said of this try", async () => {
  const uses = [{ result: "bad" as const, deliveryId: "d1" }];
  assert.deepEqual([(await late({ uses, turnedDown: true })).turnedDown, (await late({ uses, turnedDown: true })).triedBad], [false, true]);
  assert.equal((await late({ uses: [{ result: "good", deliveryId: "d1" }], turnedDown: true })).turnedDown, true);
});
