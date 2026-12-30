/** What the service says is wrong with how an engine works: where it goes in the list of the team, when it is read again, and when it is over. */
import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { SeatSummary } from "@evoloop/contracts/seats";
import type { ObservedSession, SessionTrouble } from "@evoloop/contracts/session-observation";
import type { TeamView } from "../src/shared/team";
import { circling, troublesNow } from "../src/shared/troubles";
import { teamOf, withSessionState } from "../src/main/team";
import { ownState } from "../src/renderer/shell/state";
import { uuid } from "./fixture/service";
import { client, see, seeLink, service, signedIn, tempDir } from "./fixture/setup";

const since = "2026-01-01T00:00:00Z";
const circles: SessionTrouble = { kind: "compacting_in_circles", since, times: 6, percent: 91, words: "在原地打转：记忆压缩了 6 次，每次压完还占 91%，读几样就又满了。" };
const unknown: SessionTrouble = { kind: "model_unknown", since, model: "example-model", words: "引擎认不出现在用的型号，按默认设置在跑，可能变慢或出错。" };

test("a member has the troubles of the Session its chat reaches, from its seat or from the Session itself", () => {
  const roles = [{ id: "a", state: "active", createdAtUtc: since, proposal: { title: "开发" } }, { id: "b", state: "active", createdAtUtc: "2026-01-02T00:00:00Z", proposal: { title: "体验" } }] as unknown as RoleRecord[];
  const session = (id: string, role: string, troubles?: SessionTrouble[]) => ({ key: `owned:${id}`, target: { kind: "owned", sessionId: id }, runtimeState: "ready", roles: [{ id: role }], lastProgressAt: since, ...troubles ? { troubles } : {} }) as unknown as ObservedSession;
  const seat = { seatId: "s", roleId: "a", name: "小开", createdAt: since, current: { sessionId: "s1" }, troubles: [circles, unknown] } as unknown as SeatSummary;
  const team = (seats: SeatSummary[], own?: SessionTrouble[]) => teamOf(roles, [session("s1", "a"), session("s2", "b", own)], [], seats).members;
  assert.deepEqual(team([seat], [unknown]).map(member => member.troubles), [[circles, unknown], [unknown]]);
  // An older service says nothing, and a member then has no such thing at all.
  assert.deepEqual(team([]).map(member => "troubles" in member), [false, false]);
});

const teamWith = (troubles: SessionTrouble[], state: "working" | "idle" = "working"): TeamView =>
  ({ members: [{ id: "m", name: "开发甲", roleId: "a", chat: null, sessionId: "s1", state, sessionIds: ["s1", "s0"], troubles }] });

test("told of again in the state it had, the list is read again; a state that changed is only written in", () => {
  assert.equal(withSessionState(teamWith([]), "s1", "working"), null);
  assert.equal(withSessionState(teamWith([]), "s1", "idle")!.members[0]!.state, "idle");
  // An earlier Session of the same agent says nothing about the one its chat reaches.
  assert.equal(withSessionState(teamWith([]), "s0", "working")!.members[0]!.state, "working");
});

test("going in circles is over with its Turn, and does not come back with the next one before it is read", () => {
  const rested = withSessionState(teamWith([circles, unknown]), "s1", "idle")!;
  assert.deepEqual(rested.members[0]!.troubles, [unknown]);
  assert.deepEqual(withSessionState(rested, "s1", "working")!.members[0]!.troubles, [unknown]);
  assert.ok(!("troubles" in withSessionState(teamWith([circles]), "s1", "blocked")!.members[0]!));
});

test("nothing is said to be wrong with no connection, nor in circles while it does not work", () => {
  const of = (state: "working" | "idle") => ({ state, troubles: [circles, unknown] });
  assert.deepEqual([troublesNow(of("working"), false), troublesNow(of("idle"), false), troublesNow(of("working"), true)], [[circles, unknown], [unknown], []]);
  assert.deepEqual([circling(of("working"), false), circling(of("idle"), false), circling(of("working"), true), circling({ state: "working", troubles: [unknown] }, false), circling({ state: "working" }, false)], [circles, null, null, null, null]);
});

test("one's own session in circles may be stuck; one whose model is not known looks as it did", () => {
  const own = (more: object) => ownState({ state: "open", activity: "working", ...more } as OwnSession, false, false, "昨天");
  assert.deepEqual(own({ troubles: [circles] }), { dot: "border-[1.5px] border-muted-foreground", side: "可能卡住" });
  assert.deepEqual([own({ troubles: [unknown] }), own({ troubles: [circles], activity: "idle" })], [own({}), own({ activity: "idle" })]);
});

test("a trouble that comes, changes and goes is read each time it is told of, and after a break without being told", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let troubles: SessionTrouble[] = [];
  const seat = () => ({ projectId: uuid(1), seatId: uuid(500), roleId: uuid(100), name: "小开", createdAt: since, current: { sessionId }, sessionKey: `owned:${sessionId}`, ...troubles.length ? { troubles } : {} });
  from.routes = (_method, path) => path === "/seats" ? { status: 200, body: [seat()] } : null;
  const spaceId = await signedIn(app, from), team = see<TeamView>(app, spaceId, { name: "team" }), link = seeLink(app, spaceId);
  const member = () => team.last!.data!.members.find(item => item.id === uuid(500))!;
  await team.until(item => item.freshness === "current");
  await link.until(item => item.state === "online");
  const state = member().state!, told = () => from.emit({ kind: "session.state", sessionId, sessionKey: `owned:${sessionId}`, seatId: uuid(500), state });
  for (const next of [[unknown], [circles, unknown], [{ ...circles, times: 7 }, unknown], [], [unknown]] as SessionTrouble[][]) {
    troubles = next; told();
    await team.until(() => JSON.stringify(member().troubles ?? []) === JSON.stringify(next), `troubles ${next.map(item => item.kind)}`);
  }
  // The service was cut off and has forgotten: no event says so.
  troubles = []; from.drop();
  await team.until(() => member().troubles === undefined, "gone after the break");
});

test("a member with troubles is read again when its state changes too: what was read in between may be from before", async t => {
  // A link that is not begun again within this test: the reading that comes with one would do for it.
  const from = await service(t), app = client(t, tempDir(t), undefined, { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, link: { firstWaitMs: 20, silenceMs: 60_000 } } }), sessionId = uuid(200);
  let troubles: SessionTrouble[] = [unknown];
  from.routes = (_method, path) => path === "/seats" ? { status: 200, body: [{ projectId: uuid(1), seatId: uuid(500), roleId: uuid(100), name: "小开", createdAt: since, current: { sessionId }, sessionKey: `owned:${sessionId}`, ...troubles.length ? { troubles } : {} }] } : null;
  const spaceId = await signedIn(app, from), team = see<TeamView>(app, spaceId, { name: "team" }), link = seeLink(app, spaceId);
  const member = () => team.last!.data!.members.find(item => item.id === uuid(500))!;
  await team.until(item => item.freshness === "current"); await link.until(item => item.state === "online");
  assert.deepEqual(member().troubles, [unknown]);
  const other = member().state === "working" ? "idle" : "working";
  troubles = [];
  from.emit({ kind: "session.state", sessionId, sessionKey: `owned:${sessionId}`, seatId: uuid(500), state: other });
  await team.until(() => member().troubles === undefined, "read again");
});

test("back after a break, what was wrong before it is not said while it is read again; what still is comes back with the reading", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  from.routes = (_method, path) => path === "/seats" ? { status: 200, body: [{ projectId: uuid(1), seatId: uuid(500), roleId: uuid(100), name: "小开", createdAt: since, current: { sessionId }, sessionKey: `owned:${sessionId}`, troubles: [circles] }] } : null;
  const spaceId = await signedIn(app, from), team = see<TeamView>(app, spaceId, { name: "team" }), link = seeLink(app, spaceId);
  const member = () => team.last!.data!.members.find(item => item.id === uuid(500))!;
  await team.until(item => item.freshness === "current"); await link.until(item => item.state === "online");
  assert.deepEqual(member().troubles, [circles]);
  let let_go = () => {};
  from.hold.set("/seats", new Promise<void>(done => { let_go = done; }));
  from.drop();
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  await team.until(item => item.freshness === "checking");
  assert.equal(member().troubles, undefined);
  let_go();
  await team.until(() => JSON.stringify(member().troubles) === JSON.stringify([circles]), "still so");
});

test("the same for one's own sessions", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  from.routes = (_method, path) => path === "/own-sessions" ? { status: 200, body: [{ id: uuid(600), seatId: uuid(700), sessionId, sessionKey: `owned:${sessionId}`, title: "登录页修一下", state: "open", activity: "working", troubles: [circles] }] } : null;
  const spaceId = await signedIn(app, from), own = see<OwnSession[]>(app, spaceId, { name: "ownSessions" }), link = seeLink(app, spaceId);
  await own.until(item => item.freshness === "current"); await link.until(item => item.state === "online");
  assert.deepEqual(own.last!.data![0]!.troubles, [circles]);
  let let_go = () => {};
  from.hold.set("/own-sessions", new Promise<void>(done => { let_go = done; }));
  from.drop();
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  await own.until(item => item.freshness === "checking");
  assert.equal(own.last!.data![0]!.troubles, undefined);
  let_go();
  await own.until(item => JSON.stringify(item.data![0]!.troubles) === JSON.stringify([circles]), "still so");
});

test("a team with nothing wrong is not read again after a break", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from);
  const team = see<TeamView>(app, spaceId, { name: "team" }), link = seeLink(app, spaceId);
  await team.until(item => item.freshness === "current");
  await link.until(item => item.state === "online");
  const reads = () => from.requests.filter(path => path.includes("/work-board")).length, before = reads();
  from.drop();
  await link.until(item => item.state === "offline"); await link.until(item => item.state === "online");
  await new Promise(done => setTimeout(done, 100));
  assert.equal(reads(), before);
});
