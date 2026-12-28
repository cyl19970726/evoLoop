/** A seat the service tries again by itself, and whom the goal map says a Task waits for, by identity. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { SeatSummary } from "@evoloop/contracts/seats";
import type { GoalMapTask } from "../src/shared/goal-map";
import type { TeamMember, TeamView } from "../src/shared/team";
import { meansOneOf, memberFor, triedBy, whoIs, type Among } from "../src/shared/who";
import { rereads, teamOf, withSessionState } from "../src/main/team";
import { memberNow, triesAt } from "../src/renderer/shell/state";
import { uuid } from "./fixture/service";
import { client, see, seeLink, service, signedIn, tempDir, testCipher } from "./fixture/setup";

const since = "2026-01-01T00:00:00Z", later = "2026-01-01T12:05:00Z";
const roles = [{ id: "dev", state: "active", version: 1, createdAtUtc: since, proposal: { title: "开发" } }] as unknown as RoleRecord[];
const seat = (more: object = {}) => [{ seatId: "seat-1", roleId: "dev", name: "小开", createdAt: since, current: { sessionId: "s1" }, ...more }] as unknown as SeatSummary[];
const board = (state: "idle" | "working") => [{ sessionId: "s1", state: "ready", current: state === "working" ? {} : null, health: { recoveryGate: "open" } }] as never;
const member = (more: Partial<TeamMember> = {}): TeamMember => ({ id: "seat-1", name: "小开", roleId: "dev", chat: null, sessionId: "s1", state: "idle", sessionIds: ["s1"], ...more });
const none = new Set<string>();

test("the time the service tries again is kept with the seat, and dropped as soon as its state changes", () => {
  const team = teamOf(roles, [], board("idle"), seat({ retryAt: later }));
  assert.equal(team.members[0]!.retryAt, later);
  assert.ok(!("retryAt" in teamOf(roles, [], board("idle"), seat()).members[0]!), "an older service says nothing");
  assert.ok(!("retryAt" in withSessionState(team, "s1", "working")!.members[0]!));
});

test("the list is read again when a Session comes to rest, and when something is told of what one that waits was asked", () => {
  const team: TeamView = { members: [member({ retryAt: later })] }, plain: TeamView = { members: [member()] };
  const state = (sessionId: string, next: string) => ({ kind: "session.state", sessionId, state: next }) as never;
  const message = (sessionId: string) => ({ kind: "object.changed", objectType: "message", sessionId }) as never;
  assert.deepEqual([rereads(plain, state("s1", "idle")), rereads(plain, state("s1", "working")), rereads(plain, state("s9", "idle"))], [true, false, false]);
  assert.deepEqual([rereads(team, message("s1")), rereads(plain, message("s1")), rereads(team, message("s9"))], [true, false, false]);
  // A reading under way may bring a wait that has already ended.
  assert.deepEqual([rereads(plain, message("s1"), true), rereads(undefined, message("s1"), true), rereads(plain, state("s1", "working"), true)], [true, true, false]);
});

test("one the service tries again is coming back, not resting; with no connection, at work or stopped it is said as that", () => {
  const said = (more: Partial<TeamMember>, offline = false) => memberNow(member(more), none, none, offline).word;
  assert.equal(said({ retryAt: later }), "正在接上");
  assert.deepEqual([said({}), said({ retryAt: later }, true), said({ retryAt: later, state: "working" }), said({ retryAt: later, state: "blocked" })], ["空闲", "空闲", "运行中", "停住了"]);
});

test("when it is tried again is said on the way over it, and not once that time has passed", () => {
  const zone = "Asia/Shanghai";
  assert.equal(triesAt(later, zone, new Date("2026-01-01T12:00:00Z")), "20:05 再试");
  assert.equal(triesAt(later, zone, new Date("2026-01-01T12:05:00Z")), undefined);
  assert.equal(triesAt(undefined, zone), undefined);
});

const agent = (id: string, name: string, roleId: string) => ({ id, name, roleId, sessionIds: [`s-${id}`] }) as unknown as TeamMember;
/** `written`: the identities of the team file and which of the team they are; `null`: the file is still being read. */
const amongOf = (members: TeamMember[], written: Array<[string, string | null]> | null): Among => {
  const identities = written && new Map(written.map(([identity]) => [identity, new Set(written.flatMap(([each, id]) => each === identity && id ? [id] : []))] as const));
  // As `signers` has it: an identity that any other signs with, in the list or not, is nobody's.
  const signs = new Map((written ?? []).flatMap(([identity, id]) => id && written!.every(([each, other]) => each !== identity || other === id) ? [[identity, id] as const] : []));
  return { actorId: "me", members, lead: undefined, signs,
    onFile: identities && { identities, members: new Set([...identities.values()].flatMap(ids => [...ids])) },
    nameOf: () => null, calledSo: name => { const of = members.filter(each => each.name === name); return of.length === 1 ? of[0]! : null; }, owned: null };
};
const shown = (found: ReturnType<typeof whoIs>) => found && [found.name, found.it];
const open = agent("a", "小开", "dev"), check = agent("b", "小验", "try"), twin = agent("c", "小开", "ops");
const filed = amongOf([open, check], [["actor-b", "b"], ["actor-human", null]]);

test("an agent whose identity is written down is known by it, and a person of the same name is not taken for it", () => {
  assert.deepEqual(shown(whoIs(filed, null, "小林", "me")), ["你", "你"]);
  assert.deepEqual(shown(whoIs(filed, null, "别名", "actor-b")), ["小验", "它"]);
  assert.deepEqual(shown(whoIs(filed, null, "小验", "actor-person")), ["小验", "小验"]);
  // Written down and not in the list, as a person is: by name, whoever is called so.
  assert.deepEqual(shown(whoIs(filed, null, "小开", "actor-human")), ["小开", "小开"]);
  // Who has it by the row is who has it, whatever else is said of whom it waits for.
  assert.deepEqual(shown(whoIs(filed, "s-a", "别名", "actor-b")), ["小开", "它"]);
});

test("one whose identity is not written is known by a name only one such goes by", () => {
  assert.deepEqual(shown(whoIs(filed, null, "小开", "actor-a")), ["小开", "它"]);
  assert.deepEqual(shown(whoIs(amongOf([open, check, twin], []), null, "小开", "actor-a")), ["小开", "小开"]);
});

test("while the team file is being read, and where the map gives no identity, names are compared as before", () => {
  const reading = amongOf([open, check], null);
  assert.deepEqual(shown(whoIs(reading, null, "小验", "actor-person")), ["小验", "它"]);
  assert.deepEqual([shown(whoIs(filed, null, "小验")), shown(whoIs(filed, null, "小验", null))], [["小验", "它"], ["小验", "它"]]);
});

test("who of those that stand still the map means: by the identity, else as above", () => {
  const title = (roleId: string) => roleId === "dev" ? "开发" : undefined;
  const means = (among: Among, of: TeamMember, called?: string, identity?: string | null) => meansOneOf(among, [of], called, identity, title);
  assert.deepEqual([means(filed, check, "别名", "actor-b"), means(filed, check, "小验", "actor-person"), means(filed, open, "小开", "actor-a")], [true, false, true]);
  // No team file: nobody has an identity written.
  const bare = amongOf([open, check], []), two = amongOf([open, check, twin], []);
  assert.deepEqual([means(bare, open, "小开", "actor-a"), means(two, open, "小开", "actor-a"), means(bare, open, "小开", "me")], [true, false, false]);
  assert.deepEqual([means(filed, open, "开发"), means(filed, open, "小验"), means(filed, open), means(amongOf([open], null), open, "小开", "actor-person")], [true, false, true, true]);
});

test("an identity several of the team sign with says it is one of them, not which", () => {
  const second = agent("d", "验收乙", "try"), shared = amongOf([open, check, second], [["act", "b"], ["act", "d"], ["actor-a", "a"]]);
  const means = (of: TeamMember) => meansOneOf(shared, [of], "验收", "act", () => "验收");
  assert.deepEqual([means(check), means(second), means(open)], [true, true, false]);
  // One of those who share it has no line in the list: the other is still one the map may mean.
  assert.equal(meansOneOf(amongOf([open, check], [["act", "b"], ["act", null]]), [check], "验收", "act", () => "验收"), true);
  // Which of them is not told, so it goes by the name the map gives.
  assert.deepEqual([shown(whoIs(shared, null, "验收", "act")), memberFor(shared, "role-gone", "act", "验收")], [["验收", "验收"], null]);
});

test("a try waits for whom the map gives the identity of", () => {
  const place = (waitingActorId: string | null) => ({ place: "waiting_other", waitingActorId }) as GoalMapTask;
  const who = (waitingActorId: string | null, heard: string) => shown(triedBy(filed, { by: "role-gone", from: "s-a" }, place(waitingActorId), heard));
  assert.deepEqual([who("actor-b", "别名"), who("actor-person", "小验"), who(null, "小验")], [["小验", "它"], ["小验", "小验"], ["小验", "它"]]);
  assert.equal(triedBy(filed, { by: "me", from: "s-a" }, place("actor-b"), "别名")?.name, "小验", "the row has the one here, the map the one asked");
  assert.deepEqual([memberFor(filed, "role-gone", "actor-b", "小开")?.id, memberFor(filed, "role-gone", "actor-person", "小验")?.id, memberFor(filed, "role-gone", null, "小开")?.id], ["b", undefined, "a"]);
});

test("read from the service: the time comes with the seat, goes when the state changes, and the list is read again", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let retryAt: string | undefined = "2099-01-01T00:00:00Z";
  const read = () => ({ projectId: uuid(1), seatId: uuid(500), roleId: uuid(100), name: "小开", createdAt: since, current: { sessionId }, sessionKey: `owned:${sessionId}`, ...retryAt ? { retryAt } : {} });
  from.routes = (_method, path) => path === "/seats" ? { status: 200, body: [read()] } : null;
  const spaceId = await signedIn(app, from), team = see<TeamView>(app, spaceId, { name: "team" }), link = seeLink(app, spaceId);
  const one = () => team.last!.data!.members.find(item => item.id === uuid(500))!;
  await team.until(item => item.freshness === "current"); await link.until(item => item.state === "online");
  assert.equal(one().retryAt, retryAt);
  // What it was asked is taken back: nothing is said of the Session's state.
  retryAt = undefined;
  from.emit({ kind: "object.changed", objectType: "message", objectId: uuid(900), revision: 2, sessionId, seatId: null });
  await team.until(() => one().retryAt === undefined, "taken back");
  retryAt = "2099-01-02T00:00:00Z";
  from.emit({ kind: "session.state", sessionId, sessionKey: `owned:${sessionId}`, seatId: uuid(500), state: "idle" });
  await team.until(() => one().retryAt === retryAt, "read once it rests");
});

test("closed before the list is read again: it is read once the client is back", async t => {
  const from = await service(t), dir = tempDir(t), first = client(t, dir), sessionId = uuid(200);
  let retryAt = "2099-01-01T00:00:00Z";
  from.routes = (_method, path) => path === "/seats" ? { status: 200, body: [{ projectId: uuid(1), seatId: uuid(500), roleId: uuid(100), name: "小开", createdAt: since, current: { sessionId }, sessionKey: `owned:${sessionId}`, retryAt }] } : null;
  const spaceId = await signedIn(first, from), team = see<TeamView>(first, spaceId, { name: "team" }), link = seeLink(first, spaceId);
  const one = (of: typeof team) => of.last?.data?.members.find(item => item.id === uuid(500));
  await team.until(item => item.freshness === "current"); await link.until(item => item.state === "online");
  const told = (state: string) => from.emit({ kind: "session.state", sessionId, sessionKey: `owned:${sessionId}`, seatId: uuid(500), state } as never);
  told("working");
  await team.until(() => one(team)?.state === "working", "at work");
  let let_go = () => {};
  from.hold.set("/seats", new Promise<void>(done => { let_go = done; }));
  retryAt = "2099-01-02T00:00:00Z";
  told("idle");
  await team.until(() => one(team)?.state === "idle", "at rest");
  first.stop();
  from.hold.delete("/seats"); let_go();
  const back = client(t, dir), again = see<TeamView>(back, spaceId, { name: "team" });
  await back.start();
  await again.until(() => one(again)?.retryAt === retryAt, "read once back");
});

/** One agent of the team, resting until the time `given` answers, or not waiting at all. */
async function resting(t: TestContext, given: () => string | undefined) {
  const from = await service(t), sessionId = uuid(200);
  const app = client(t, tempDir(t), testCipher, { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, overAgainMs: 100, link: { firstWaitMs: 20, silenceMs: 2000 } } });
  from.routes = (_method, path) => path === "/seats" ? { status: 200, body: [{ projectId: uuid(1), seatId: uuid(500), roleId: uuid(100), name: "小开", createdAt: since, current: { sessionId }, sessionKey: `owned:${sessionId}`, ...given() ? { retryAt: given() } : {} }] } : null;
  const spaceId = await signedIn(app, from), team = see<TeamView>(app, spaceId, { name: "team" }), link = seeLink(app, spaceId);
  await team.until(item => item.freshness === "current"); await link.until(item => item.state === "online");
  return { from, app, spaceId, team, sessionId, one: () => team.last!.data!.members.find(item => item.id === uuid(500))!, reads: () => from.requests.filter(path => path.endsWith("/seats")).length,
    message: () => from.emit({ kind: "object.changed", objectType: "message", objectId: uuid(900), revision: 2, sessionId, seatId: null }),
    atRest: () => from.emit({ kind: "session.state", sessionId, sessionKey: `owned:${sessionId}`, seatId: uuid(500), state: "idle" }) };
}
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

test("the time it is to be tried passes with nothing said: the list is read once more, a while after, and once for each time given", async t => {
  const first = Date.now() + 1_500, second = first + 700, iso = (at: number) => new Date(at).toISOString();
  let given = first;
  const { one, reads, team } = await resting(t, () => iso(given)), before = reads();
  given = second;
  await team.until(() => one().retryAt === iso(second), "read after the first time");
  await pause(1_200);
  assert.equal(reads(), before + 2);
  await pause(500);
  assert.equal(reads(), before + 2, "not again for a time already asked about");
});

test("with the copy unwritable, what is told of one that waits still has the list read again", async t => {
  let given: string | undefined = "2099-01-01T00:00:00Z";
  const { app, spaceId, message, team, one } = await resting(t, () => given);
  (app.opened(spaceId)!.store as unknown as { setPosition: () => void }).setPosition = () => { throw Object.assign(new Error("database or disk is full"), { errcode: 13 }); };
  given = undefined;
  message();
  await team.until(() => one().retryAt === undefined, "read again");
});

test("told of a message while the list is being read: what that reading brings may be from before, and it is read once more", async t => {
  let given: string | undefined = "2099-01-01T00:00:00Z", let_go = () => {};
  const { from, message, atRest, reads, team, one } = await resting(t, () => given);
  from.late.set("/seats", new Promise<void>(done => { let_go = done; }));
  const before = reads();
  atRest();
  while (reads() === before) await pause(5);
  await pause(20);
  // The answer on its way was made with the wait still there.
  given = undefined;
  message();
  await pause(50);
  from.late.delete("/seats"); let_go();
  await team.until(item => item.freshness === "current" && one().retryAt === undefined, "read once more");
  assert.equal(reads(), before + 2);
});
