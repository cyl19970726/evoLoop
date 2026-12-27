import assert from "node:assert/strict";
import test from "node:test";
import { teamSchema } from "@evoloop/contracts/team-spec";
import { composeTeams, compositionReport, type TeamComposition } from "../src/team-composition.js";

const P = "00000000-0000-4000-8000-000000000001", Q = "00000000-0000-4000-8000-000000000002";
const role = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const session = (n: number) => `00000000-0000-4000-8000-0000000002${String(n).padStart(2, "0")}`;
const team = teamSchema.parse({
  members: [
    { name: "leader", roleId: role(1), actorId: "lead", sessionId: session(1) },
    { name: "dev", roleId: role(2), actorId: "dev", sessionId: session(2) },
    { name: "check", roleId: role(3), actorId: "check", sessionId: session(3) },
    { name: "check-2", roleId: role(3), actorId: "check-2", sessionId: session(4) },
  ],
  routes: [],
  channels: [
    { between: ["dev", "check"], within: "task" },
    { between: ["dev", "leader"], within: "project" },
    { from: ["owner", "leader"], to: "dev", steer: true },
  ],
  notices: { to: "leader", sender: "notice-bot", level: "immediate" },
});
const sessions = new Map([1, 2, 3, 4].map(n => [session(n), { cwd: "/work", roleId: role(n === 4 ? 3 : n) }]));
const composition: TeamComposition = { projectId: P, team, sessions };
const other = { projectId: Q, sessionId: session(9), senderActorId: "x", receiverActorId: "y", receiverRoleId: role(9), cwd: "/q", enabled: true, senderKind: "local" as const };
const config = () => ({
  sessionMessages: { enabled: true, grants: [other, { ...other, projectId: P, senderActorId: "stale" }] },
  directInputs: { enabled: true, grants: [{ projectId: P, sessionId: session(2), senderActorId: "stale", canSteer: true, canStart: true }] },
  leaderResultNotices: { enabled: true, targets: [{ projectId: P, sessionId: session(9), receiverRoleId: role(9), receiverActorId: "old", senderActorId: "old-bot" }] },
  residentQueue: { roleActors: [{ projectId: P, roleId: role(9), actorId: "old" }, { projectId: Q, roleId: role(9), actorId: "q" }] },
  flowCheckSenders: [{ projectId: P, sender: "flow-dispatcher" }],
});

test("a team with channels and notices replaces its project's private grants, target and Role actors, and only its project's", () => {
  const out = composeTeams(config(), [composition]);
  const grants = out.sessionMessages.grants.filter(g => g.projectId === P).map(g => `${g.senderActorId}>${g.receiverActorId}`).sort();
  assert.deepEqual(grants, ["dev>lead", "flow-dispatcher>check", "flow-dispatcher>check-2", "flow-dispatcher>dev", "flow-dispatcher>lead",
    "lead>dev", "owner>dev"]);
  assert.ok(out.sessionMessages.grants.includes(other));
  assert.deepEqual(out.directInputs.grants.map(g => [g.senderActorId, g.canSteer, g.canStart]), [["owner", true, false], ["lead", true, false]]);
  assert.deepEqual(out.leaderResultNotices.targets, [{ projectId: P, sessionId: session(1), receiverRoleId: role(1), receiverActorId: "lead",
    senderActorId: "notice-bot", level: "immediate" }]);
  // check and check-2 share a Role and neither is primary: the team decides only lead and dev; the private entry of a
  // Role the team does not decide stays.
  assert.deepEqual(out.residentQueue.roleActors.filter(r => r.projectId === P).map(r => `${r.roleId}=${r.actorId}`).sort(),
    [`${role(1)}=lead`, `${role(2)}=dev`, `${role(9)}=old`]);
  assert.ok(out.residentQueue.roleActors.some(r => r.projectId === Q));
  assert.deepEqual([...out.teamTaskChannels.get(P)!].sort(), ["check\ndev", "dev\ncheck", "dev\nlead", "lead\ndev"]);
  assert.deepEqual(compositionReport([composition]), [{ projectId: P, messages: "team", notices: "team",
    roleActors: { [role(1)]: "team", [role(2)]: "team", [role(3)]: "private" } }]);
});

test("a member without a live Session gets no grant, and a team without channels or notices changes nothing", () => {
  const out = composeTeams(config(), [{ ...composition, sessions: new Map([...sessions].filter(([id]) => id !== session(2))) }]);
  assert.ok(!out.sessionMessages.grants.some(g => g.receiverActorId === "dev"));
  assert.deepEqual(out.directInputs.grants, []);
  const plain = { projectId: P, team: teamSchema.parse({ members: team.members, routes: [] }), sessions };
  const untouched = composeTeams(config(), [plain]);
  assert.deepEqual(untouched.sessionMessages, config().sessionMessages);
  assert.equal(untouched.teamTaskChannels.size, 0);
  assert.deepEqual(compositionReport([plain]), []);
});

test("team.yml refuses a channel to an unbound member and notices sent by the receiver itself", () => {
  const members = [{ name: "a", roleId: role(1), actorId: "a", sessionId: session(1) }, { name: "b", roleId: role(2), actorId: "b" }];
  assert.throws(() => teamSchema.parse({ members, routes: [], channels: [{ from: ["owner"], to: "b" }] }), /bound to a Session/);
  assert.throws(() => teamSchema.parse({ members, routes: [], channels: [{ between: ["a", "zz"], within: "task" }] }), /registered member/);
  assert.throws(() => teamSchema.parse({ members, routes: [], notices: { to: "a", sender: "a" } }), /another identity/);
});

test("a Role three members share keeps its private queue actor unless the team marks one primary", () => {
  const shared = [
    { name: "leader", roleId: role(1), actorId: "lead", sessionId: session(1) },
    { name: "impl", roleId: role(2), actorId: "dev-impl", sessionId: session(2) },
    { name: "impl-hard", roleId: role(2), actorId: "dev-impl-hard", sessionId: session(3) },
    { name: "check", roleId: role(2), actorId: "dev-check", sessionId: session(4) },
  ];
  const base = () => ({ residentQueue: { roleActors: [{ projectId: P, roleId: role(2), actorId: "dev-impl" }] }, flowCheckSenders: [] });
  const compose = (members: typeof shared) => {
    const t = { projectId: P, team: teamSchema.parse({ members, routes: [], notices: { to: "leader", sender: "notice-bot" } }), sessions };
    return { out: composeTeams(base(), [t]), report: compositionReport([t])[0]! };
  };
  const kept = compose(shared);
  assert.deepEqual(kept.out.residentQueue.roleActors.filter(r => r.roleId === role(2)), [{ projectId: P, roleId: role(2), actorId: "dev-impl" }]);
  assert.equal(kept.report.roleActors[role(2)], "private");
  const primary = compose(shared.map(m => m.name === "impl-hard" ? { ...m, primary: true } : m));
  assert.deepEqual(primary.out.residentQueue.roleActors.filter(r => r.roleId === role(2)).map(r => r.actorId), ["dev-impl-hard"]);
  assert.equal(primary.report.roleActors[role(2)], "team");
  assert.throws(() => teamSchema.parse({ members: shared.map(m => m.roleId === role(2) ? { ...m, primary: true } : m), routes: [] }), /one primary/);
});

test("one identity may sign for several seats of one Role, each with its own Session; the channels reach each seat", () => {
  const seats = (second: Record<string, unknown>) => teamSchema.safeParse({ routes: [], members: [
    { name: "check", roleId: role(3), actorId: "check", sessionId: session(3) },
    { name: "check-2", roleId: role(3), actorId: "check", sessionId: session(4), ...second },
  ], channels: [{ from: ["lead"], to: "check" }, { from: ["lead", "owner"], to: "check-2" }] });
  const shared = seats({});
  assert.ok(shared.success, JSON.stringify(shared.error?.issues));
  assert.equal(seats({ roleId: role(2) }).success, false, "one identity in two Roles");
  assert.equal(seats({ sessionId: undefined }).success, false, "a shared identity on a member without a Session");
  assert.equal(seats({ sessionId: session(3) }).success, false, "two seats on one Session");
  const out = composeTeams(config(), [{ projectId: P, team: shared.data!, sessions: new Map([3, 4].map(n => [session(n), { cwd: "/work", roleId: role(3) }])) }]);
  const reached = out.sessionMessages.grants.filter(g => g.projectId === P).map(g => `${g.senderActorId}>${g.sessionId.slice(-2)}`).sort();
  assert.deepEqual(reached, ["flow-dispatcher>03", "flow-dispatcher>04", "lead>03", "lead>04", "owner>04"]);
  assert.deepEqual(out.residentQueue.roleActors.filter(r => r.projectId === P && r.roleId === role(3)), [{ projectId: P, roleId: role(3), actorId: "check" }]);
});

test("a squad with a leader adds its lines to the project's grants; one without a leader changes nothing", () => {
  const grantsOf = (spec: object) => { const out = composeTeams(config(), [{ ...composition, team: teamSchema.parse(spec) }]);
    return { all: out, sent: out.sessionMessages.grants.filter(g => g.projectId === P).map(g => `${g.senderActorId}>${g.receiverActorId}`).sort(), pairs: [...out.teamTaskChannels.get(P)!].sort() }; };
  const before = grantsOf(team);
  assert.deepEqual(grantsOf({ ...team, squads: [{ name: "all", members: ["dev", "check", "check-2"] }] }).all, before.all, "only says who belongs together");

  const led = grantsOf({ ...team, squads: [{ name: "checks", lead: "check", members: ["check-2", "dev"] }] });
  assert.deepEqual(led.sent.filter(line => !before.sent.includes(line)),
    ["check-2>check", "check>check-2", "check>dev", "check>lead", "dev>check", "lead>check", "notice-bot>check"]);
  assert.deepEqual(before.sent.filter(line => !led.sent.includes(line)), [], "what channels says stays");
  assert.ok(led.pairs.includes("check-2\ndev") && led.pairs.includes("dev\ncheck-2"), "two members of one squad, inside a shared Task");
  assert.ok(!led.sent.includes("check-2>dev"), "and not at any time");
  assert.deepEqual(led.all.directInputs, before.all.directInputs, "nobody gains steering");
  assert.deepEqual(led.all.leaderResultNotices, before.all.leaderResultNotices, "the notices still go where they went");
});

test("a project whose team cannot be read keeps the private file, and lets nobody through as a pair inside a shared Task", () => {
  const out = composeTeams(config(), [], new Set([P]));
  assert.deepEqual([out.sessionMessages, out.directInputs, out.leaderResultNotices, out.residentQueue],
    [config().sessionMessages, config().directInputs, config().leaderResultNotices, config().residentQueue]);
  assert.deepEqual([...out.teamTaskChannels].map(([id, pairs]) => [id, [...pairs]]), [[P, []]], "no pair, which is not the same as no team");
  assert.deepEqual([out, composeTeams(config(), [composition])].map(value => [...value.teamGrants]), [[], [P]], "what is missing is to be put right in the private file, where the grants stand now");
  assert.equal(composeTeams(config(), []).teamTaskChannels.size, 0, "a project without a team stays as it was");
  assert.deepEqual([...composeTeams(config(), [composition], new Set([Q])).teamTaskChannels.get(P)!].sort(),
    [...composeTeams(config(), [composition]).teamTaskChannels.get(P)!].sort(), "one that can be read loses nothing");
});
