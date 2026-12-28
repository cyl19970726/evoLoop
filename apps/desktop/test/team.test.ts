import assert from "node:assert/strict";
import test from "node:test";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { SeatSummary } from "@evoloop/contracts/seats";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import { teamOf } from "../src/main/team";
import { knownName } from "../src/renderer/pages/task/side";
import type { GoalMap } from "../src/shared/goal-map";
import { nameOf, rowFor, signedWaits, withWaits, type TeamMember } from "../src/shared/team";
import { memberFor, type Among } from "../src/shared/who";

const role = (id: string, title: string, second: number, templateKey?: string) =>
  ({ id, state: "active", createdAtUtc: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(), proposal: { title, ...(templateKey ? { templateKey } : {}) } }) as unknown as RoleRecord;

test("the team keeps one order however the service lists the roles: the lead first, the rest as they were registered", () => {
  const roles = [role("a", "后来的", 9), role("b", "先来的", 1), role("c", "统筹", 5, "lead")];
  for (const listed of [roles, [...roles].reverse()]) assert.deepEqual(teamOf(listed, [], []).members.map(member => member.name), ["统筹", "先来的", "后来的"]);
});

const session = (id: string, roleId: string, at: number, runtimeState = "idle") => ({ key: `owned:${id}`, target: { kind: "owned", sessionId: id }, runtimeState,
  roles: [{ id: roleId }], lastProgressAt: new Date(Date.UTC(2026, 0, 1, 0, 0, at)).toISOString() }) as unknown as ObservedSession;

test("two Sessions of one role moving in turn do not move the chat, until the chosen one is closed", () => {
  const roles = [role("a", "开发", 1)];
  let team = teamOf(roles, [session("s1", "a", 10), session("s2", "a", 5)], []);
  assert.deepEqual(team.members[0]!.chat, { sessionKey: "owned:s1" });
  for (const [first, second] of [[20, 30], [50, 40], [60, 70]] as const) {
    team = teamOf(roles, [session("s1", "a", first), session("s2", "a", second)], [], [], team);
    assert.deepEqual(team.members[0]!.chat, { sessionKey: "owned:s1" });
    assert.equal(team.members[0]!.sessionId, "s1");
  }
  team = teamOf(roles, [session("s1", "a", 80, "closed"), session("s2", "a", 75)], [], [], team);
  assert.deepEqual(team.members[0]!.chat, { sessionKey: "owned:s2" });
});

test("a role with a seat chats with the seat, whichever Session moved last and after the main Session changed", () => {
  const roles = [role("a", "开发", 1)], sessions = [session("s1", "a", 10), session("s2", "a", 99)];
  const seat = (sessionId: string) => [{ seatId: "seat-1", roleId: "a", name: "小开", createdAt: "2026-01-01T00:00:00Z", current: { sessionId } }] as unknown as SeatSummary[];
  const before = teamOf(roles, sessions, [], seat("s1"));
  assert.deepEqual(before.members.map(member => [member.id, member.name, member.chat, member.sessionId]), [["seat-1", "小开", { seatId: "seat-1" }, "s1"]]);
  const after = teamOf(roles, sessions, [], seat("s2"), before);
  assert.deepEqual(after.members.map(member => [member.id, member.chat, member.sessionId]), [["seat-1", { seatId: "seat-1" }, "s2"]]);
  // What the Session before still asks stays with the seat.
  assert.deepEqual(after.members[0]!.sessionIds, ["s2", "s1"]);
});

test("each row says whose engine answers in the Session it reaches, and nothing where the service does not say", () => {
  const roles = [role("a", "开发", 1), role("b", "体验", 2), role("c", "新来的", 3)];
  const runs = (id: string, roleId: string, provider?: "codex" | "claude") => ({ ...session(id, roleId, 10), ...provider ? { runtime: { provider, model: null } } : {} }) as ObservedSession;
  const seat = [{ seatId: "seat-1", roleId: "a", name: "小开", createdAt: "2026-01-01T00:00:00Z", current: { sessionId: "s1" } }] as unknown as SeatSummary[];
  const members = teamOf(roles, [runs("s1", "a", "claude"), runs("s2", "b", "codex"), runs("s3", "c")], [], seat).members;
  assert.deepEqual(members.map(member => [member.id, member.runtime?.provider]), [["seat-1", "claude"], ["b", "codex"], ["c", undefined]]);
});

// A revision of a Role is a new proposal: the Role reads as a candidate until it is decided, and its agents go on working under the text before it.
const pending = (id: string, title: string, second: number, state: string, trialStartedAtUtc: string | null, templateKey?: string) =>
  ({ ...role(id, title, second, templateKey), state, trialStartedAtUtc }) as RoleRecord;
const names = (roles: RoleRecord[]) => teamOf(roles, [], []).members.map(member => member.name);
const agreed = "2026-01-01T00:00:00.000Z";

test("the lead with a revision not yet decided stays in the team, still first", () => {
  assert.deepEqual(names([role("a", "开发", 1), pending("c", "统筹", 5, "candidate", agreed, "lead")]), ["统筹", "开发"]);
});

test("any other Role with a revision not yet decided stays in the team, with its chat", () => {
  const { members } = teamOf([pending("a", "开发", 1, "candidate", agreed)], [session("s1", "a", 10)], []);
  assert.deepEqual(members.map(member => [member.name, member.chat]), [["开发", { sessionKey: "owned:s1" }]]);
});

test("a revision put aside leaves the Role in the team", () => {
  assert.deepEqual(names([pending("a", "开发", 1, "deferred", agreed)]), ["开发"]);
});

test("a Role never agreed to is not in the team, nor one that is leaving, left or refused", () => {
  assert.deepEqual(names([pending("a", "新提的", 1, "candidate", null), pending("b", "先放着的新职责", 2, "deferred", null),
    pending("c", "要退的", 3, "retirement-pending", agreed), pending("d", "退了的", 4, "retired", agreed), pending("e", "被拒的", 5, "rejected", null)]), []);
});

test("a Role that several seats share is called by the Role, never by the first of them", () => {
  const roles = [role("a", "群助手", 1), role("b", "复盘", 2)], sessions = [session("s1", "a", 10), session("s2", "a", 5), session("other", "a", 1), session("s3", "b", 1)];
  const seat = (number: number, name: string) => ({ seatId: `seat-${number}`, roleId: "a", name, createdAt: `2026-01-0${number}T00:00:00Z`, current: { sessionId: `s${number}` } });
  const { members } = teamOf(roles, sessions, [], [seat(1, "甲 群助手"), seat(2, "乙 群助手")] as unknown as SeatSummary[]);
  // A Session is one row's; a Role with one row is that row's.
  assert.deepEqual(["s2", "b"].map(id => [rowFor(id, members)?.name, nameOf(id, members)]), [["乙 群助手", "乙 群助手"], ["复盘", "复盘"]]);
  // Of the two, neither is named: the Role is, and nobody is there to open.
  assert.deepEqual([rowFor("a", members), nameOf("a", members)], [undefined, "群助手"]);
  // A list kept from before has no Role names: still not a number.
  assert.equal(nameOf("a", members.map(({ roleName: _, ...member }) => member)), "智能体");
  // A Session that no seat holds is nobody's here.
  assert.deepEqual([rowFor("other", members), nameOf("other", members)], [undefined, undefined]);
});

test("an identity is called by the team file: the one who signs with it, the duty all who sign with it share, 系统 for the service's notices", () => {
  const seat = (name: string, roleId: string, roleName: string) => ({ id: `seat-${name}`, name, roleId, roleName, sessionIds: [`s-${name}`] }) as unknown as TeamMember;
  // A role without a seat is one row under the role's own name, with no other name for it.
  const bare = (roleId: string, name: string) => ({ id: roleId, name, roleId, sessionIds: [] }) as unknown as TeamMember;
  const members = [seat("甲群助手", "r-group", "群助手"), seat("乙群助手", "r-group", "群助手"), bare("r-lead", "统筹"), bare("r-check", "复核")];
  const written = (name: string, roleId: string, actorId: string) => ({ name, roleId, actorId, sessionId: null });
  const file = { sender: "notifier", members: [written("lead", "r-lead", "leader"), written("a", "r-group", "group-assistant"), written("b", "r-group", "group-assistant"),
    written("e", "r-check", "checker"), written("f", "r-check", "checker"), written("需求", "r-need", "requirements"), written("c", "r-group", "mixed"), written("d", "r-lead", "mixed")] };
  // The row's name, not the name the file has for it.
  assert.equal(nameOf("leader", members, file), "统筹");
  assert.equal(nameOf("group-assistant", members, file), "群助手");
  assert.equal(nameOf("checker", members, file), "复核");
  // Written down and with no row: by the name written.
  assert.equal(nameOf("requirements", members, file), "需求");
  assert.equal(nameOf("notifier", members, file), "系统");
  // Signed by those of different duties, or by nobody written, or the file not read: not told.
  for (const id of ["mixed", "stranger"]) assert.equal(nameOf(id, members, file), undefined);
  assert.equal(nameOf("leader", members, null), undefined);
  // What a page already tells stays as it was.
  assert.equal(nameOf("s-乙群助手", members, file), "乙群助手");
  assert.equal(knownName("group-assistant", "me", members, file), "群助手");
  assert.equal(knownName("notifier", "me", members, file), "系统");
  assert.equal(knownName("stranger", "me", members, file), "stranger");
  assert.equal(knownName("leader", "me", members), "leader");

  // The map writes the identity where the service has no name for it: the list says who that is. A name the service has stays.
  const map = { tasks: [{ id: "1", waitingOn: "leader", waitingActorId: "leader" }, { id: "2", waitingOn: "王工", waitingActorId: "requirements" }, { id: "3", waitingOn: "stranger", waitingActorId: "stranger" }] } as unknown as GoalMap;
  assert.deepEqual(withWaits(map, signedWaits(map, members, file)).tasks.map(task => task.waitingOn), ["统筹", "王工", "stranger"]);
  // Nothing to say: the very same map, so that nothing is drawn again.
  assert.equal(withWaits(map, signedWaits(map, members, null)), map);
});

test("an identity that reads as a name stands as it is: the name in the file is not put in its place", () => {
  const members = [{ id: "seat-lead", name: "统筹", roleId: "r-lead", sessionIds: ["s-lead"] }] as unknown as TeamMember[];
  // Written down under the role of the lead, with no line in the list.
  const file = { sender: "notifier", members: [{ name: "lead", roleId: "r-lead", actorId: "leader", sessionId: "s-lead", primary: true as const }, { name: "check-a", roleId: "r-lead", actorId: "走查", sessionId: "s-other" }] };
  assert.equal(nameOf("走查", members, file), undefined);
  assert.equal(knownName("走查", "me", members, file), "走查");
  assert.equal(nameOf("leader", members, file), "统筹");
});

test("an identity several sign with is nobody's by name, though a seat is called as their duty is", () => {
  const rows = [{ id: "seat-1", name: "群助手", roleId: "r-group", roleName: "群助手", sessionIds: [] }, { id: "seat-2", name: "乙群助手", roleId: "r-group", roleName: "群助手", sessionIds: [] }] as unknown as TeamMember[];
  const among = { members: rows, signs: new Map<string, string>(), onFile: { identities: new Map([["group-assistant", new Set(["seat-1", "seat-2"])]]), members: new Set(["seat-1", "seat-2"]) },
    nameOf: () => "群助手", calledSo: (name: string | null | undefined) => rows.find(row => row.name === name) ?? null } as unknown as Among;
  assert.equal(memberFor(among, "group-assistant", null, null), null);
});
