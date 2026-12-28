/** The one number of what waits for the person: the application's icon, the project menu, and the number beside 今天. */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { Client } from "../src/main/client";
import type { ChatView, Snapshot } from "../src/shared/bridge";
import type { GoalMap, GoalMapTask } from "../src/shared/goal-map";
import type { ResourceTypes } from "../src/shared/resources";
import type { TeamView } from "../src/shared/team";
import { settledTasks, sinceStop, stateOfStop, stopWords, todayCount, type StopState } from "../src/shared/waiting";
import { notFromHere } from "../src/renderer/pages/team/GoOn";
import { chatReason, standing as whyStands } from "../src/renderer/pages/today/Stopped";
import { goalMap } from "./fixture/goal-map";
import { otherProjectId, projectId, uuid, type FakeService } from "./fixture/service";
import { client, see, seeApp, seeLink, service, signedIn, tempDir, testCipher, token } from "./fixture/setup";

const stuck = uuid(204);
/** Three Tasks wait, one of them also listed as a decision; one agent is stopped and can be set going. */
async function waits(t: TestContext) {
  const from = await service(t);
  (from.tokens.get(token)! as { decisions?: boolean }).decisions = true;
  const map = goalMap(8, Date.now());
  const task = (n: number): GoalMapTask => ({ ...map.tasks[0]!, id: uuid(700 + n), place: n < 3 ? "waiting_you" : "doing", since: null });
  from.goalMap = { ...map, truncated: false, tasks: [task(0), task(1), task(2), task(3)] };
  from.decisions = [{ ...from.decisions[0]!, taskId: uuid(700) }, from.decisions[1]!];
  from.routes = (_method, path) => path === `/runtime/sessions/${stuck}/recovery` ? { status: 200, body: { gate: { phase: "blocked", causeId: uuid(1), causeState: "failed", version: 1 } } }
    : path === `/sessions/${stuck}/direct-input-capability` ? { status: 200, body: { available: false, mode: null, expectedTurnId: null, reasonCode: "RECOVERY_BLOCKED", detail: "会话停住了。", observedAt: new Date().toISOString(), canRelease: true } } : null;
  return from;
}
/** Two decisions, two Tasks that are not among them, one stop. */
const all = 5;
const tuned = (tallyMs: number) => ({ tuning: { gatherMs: 5, spacingMs: 0, tallyMs, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, link: { firstWaitMs: 20, silenceMs: 2000 } } });
const maps = (from: FakeService, project: string) => from.requests.filter(path => path.startsWith(`/api/projects/${project}/goal-map`)).length;
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
const changed = (from: FakeService, project = projectId) => from.emit({ kind: "object.changed", objectType: "task", objectId: uuid(702), revision: 2, seatId: null, sessionId: null } as never, project);

/** What 今天 and the number beside it work out, from what the pages are given. */
async function beside(app: Client, spaceId: string): Promise<number | null> {
  const current = <T>(name: "decisions" | "goalMap" | "team" | "me") => see<T>(app, spaceId, { name }).until(item => item.freshness === "current", name);
  const decisions = await current<DecisionsForMe>("decisions"), map = await current<GoalMap>("goalMap"), team = await current<TeamView>("team"), me = await current<ResourceTypes["me"]>("me");
  const stops = team.data!.members.filter(member => member.state === "blocked" && member.chat);
  let ready = 0;
  for (const member of stops) {
    const read: Snapshot<ResourceTypes["recovery"]> = await see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: member.sessionId! }).until(item => item.data !== null);
    if (stateOfStop(sinceStop(read), me.data!.mayRelease) === "ready") ready += 1;
  }
  return todayCount(decisions.data, settledTasks(undefined, decisions, map), map, { decisions: false, map: false }, ready);
}

test("a stop one made oneself is not counted as waiting: nothing is to be pressed", async t => {
  const from = await waits(t), others = from.routes!;
  from.routes = (method, path, body) => path === `/runtime/sessions/${stuck}/recovery`
    ? { status: 200, body: { gate: { phase: "blocked", causeId: uuid(1), causeState: "failed", version: 1 }, resumesOnYourWords: true } }
    : others(method, path, body);
  const app = client(t, tempDir(t), testCipher, tuned(5)), seen = seeApp(app), spaceId = await signedIn(app, from);
  await seen.until(item => item.waiting[spaceId] === all - 1, "one fewer");
  assert.equal(await beside(app, spaceId), all - 1);
});

test("the icon, the project menu and the number beside 今天 are one number, open or not", async t => {
  const from = await waits(t), totals: number[] = [];
  from.tokens.get(token)!.projectIds = [projectId, otherProjectId];
  const dir = tempDir(t), app = client(t, dir, testCipher, { ...tuned(5), onWaiting: total => totals.push(total) }), seen = seeApp(app);
  const first = await signedIn(app, from), second = app.view().spaces[1]!.id;
  await seen.until(item => item.waiting[first] === all && item.waiting[second] === all, "both projects");
  assert.equal(totals.at(-1), 2 * all);
  // Nobody looks at either map: none of it is kept on this computer.
  const stored = () => readdirSync(join(dir, "spaces")).filter(name => name.endsWith(".sqlite")).map(name => {
    const db = new DatabaseSync(join(dir, "spaces", name), { readOnly: true }), found = db.prepare("SELECT count(*) AS n FROM resource WHERE name = 'goalMap'").get()!.n; db.close(); return found;
  });
  assert.deepEqual(stored(), [0, 0]);
  // Written when a page looks, under the time it was read, not the time it was looked at.
  await pause(20);
  const looked = new Date().toISOString();
  see<GoalMap>(app, first, { name: "goalMap" });
  assert.ok(app.opened(first)!.store.resource("goalMap", "")!.readAt < looked);
  assert.equal(await beside(app, first), all);
  await pause(50);
  assert.equal(seen.last!.waiting[first], all);
  assert.equal(totals.at(-1), 2 * all);

  // The one in the background reads the map again for a change, not at once but not lost either.
  app.stop();
  const slow = client(t, dir, testCipher, tuned(400)), again = seeApp(slow);
  await slow.start();
  await again.until(item => item.waiting[second] === all, "read once after connecting");
  const before = maps(from, otherProjectId);
  from.goalMap = { ...from.goalMap!, tasks: from.goalMap!.tasks.slice(0, 2) };
  changed(from, otherProjectId); changed(from, otherProjectId); changed(from, otherProjectId);
  await pause(100);
  assert.equal(maps(from, otherProjectId), before, "held back");
  await again.until(item => item.waiting[second] === all - 1, "and read after the last change");
  assert.equal(maps(from, otherProjectId), before + 1, "once for all of them");
});

test("what the person settles here is off the number at once, and no number is given without a connection or a whole reading", async t => {
  const from = await waits(t), totals: number[] = [], app = client(t, tempDir(t), testCipher, { ...tuned(60_000), onWaiting: total => totals.push(total) }), seen = seeApp(app);
  const spaceId = await signedIn(app, from);
  await seen.until(item => item.waiting[spaceId] === all);
  // Accepted here: the map is read again without waiting out the minute.
  from.goalMap = { ...from.goalMap!, tasks: from.goalMap!.tasks.filter(task => task.id !== uuid(702)) };
  await app.opened(spaceId)!.engine.run({ type: "task.observation.record", operationId: uuid(900) });
  await seen.until(item => item.waiting[spaceId] === all - 1, "off at once");

  from.goalMap = { ...from.goalMap!, truncated: true };
  await app.opened(spaceId)!.engine.run({ type: "task.observation.record", operationId: uuid(901) });
  await seen.until(item => !(spaceId in item.waiting), "not all of it was read: no number");
  assert.equal(totals.at(-1), 0);

  from.goalMap = { ...from.goalMap!, truncated: false };
  await app.opened(spaceId)!.engine.run({ type: "task.observation.record", operationId: uuid(902) });
  await seen.until(item => item.waiting[spaceId] === all - 1);
  await from.close();
  await seeLink(app, spaceId).until(item => item.state !== "online");
  await seen.until(item => !(spaceId in item.waiting), "offline: no number, and none from before");
  assert.equal(totals.at(-1), 0);
});

test("a request over only by this computer's clock: its Task does not come up as waiting, and no number is given", async t => {
  const from = await waits(t), app = client(t, tempDir(t), testCipher, tuned(5)), seen = seeApp(app);
  from.decisions = [{ ...from.decisions[0]!, expiresAt: new Date(Date.now() - 1000).toISOString() }, from.decisions[1]!];
  const spaceId = await signedIn(app, from);
  const decisions = see<DecisionsForMe>(app, spaceId, { name: "decisions" }), map = see<GoalMap>(app, spaceId, { name: "goalMap" });
  await seeLink(app, spaceId).until(item => item.state === "online");
  await pause(400);
  assert.equal(seen.last!.waiting[spaceId], undefined, JSON.stringify(seen.last!.waiting));
  // What a page holds last is what was taken off here, said to be on its way: not the answer as it came.
  assert.deepEqual(decisions.last!.data!.items.map(item => item.id), [from.decisions[1]!.id]);
  assert.equal(decisions.last!.freshness, "checking");
  assert.equal(settledTasks(undefined, decisions.last!, map.last!), null);
  // The copy on this computer is out of date too: closed now and opened again, nothing is made of it before the service has been asked.
  assert.equal(app.opened(spaceId)!.store.resource("decisions", "")!.stale, true);
  assert.equal(todayCount(decisions.last!.data, settledTasks(undefined, decisions.last!, map.last!), map.last!, { decisions: false, map: false }, 0), null);
});

test("a project that is opened keeps its number while its map is read", async t => {
  const from = await waits(t), app = client(t, tempDir(t), testCipher, tuned(5)), seen = seeApp(app);
  from.tokens.get(token)!.projectIds = [projectId, otherProjectId];
  await signedIn(app, from);
  const second = app.view().spaces[1]!.id;
  await seen.until(item => item.waiting[second] === all);
  let release = () => undefined as void;
  from.hold.set("/goal-map", new Promise<void>(done => { release = done; }));
  const before = seen.all.length, map = see<GoalMap>(app, second, { name: "goalMap" });
  assert.ok((await app.select(second)).ok);
  await pause(50);
  // Something changes while the page is still waiting for its first answer.
  changed(from, otherProjectId);
  await pause(100);
  assert.deepEqual(seen.all.slice(before).map(item => item.waiting[second]).filter(value => value !== all), []);
  release();
  await map.until(item => item.freshness === "current");
  await pause(50);
  assert.equal(seen.last!.waiting[second], all);
});

// Passing between looked at and not, and between connected and not. Each ends with the three places giving what the service says.
async function two(t: TestContext) {
  const from = await waits(t), totals: number[] = [];
  from.tokens.get(token)!.projectIds = [projectId, otherProjectId];
  const app = client(t, tempDir(t), testCipher, { ...tuned(300), onWaiting: total => totals.push(total) }), seen = seeApp(app);
  const first = await signedIn(app, from), second = app.view().spaces[1]!.id;
  await seen.until(item => item.waiting[first] === all && item.waiting[second] === all, "both at the start");
  /** The page of the goals, open on the project that is in front. */
  const look = async (spaceId: string) => { assert.ok((await app.select(spaceId)).ok); return see<GoalMap>(app, spaceId, { name: "goalMap" }); };
  /** One Task fewer waits, in both. */
  const accept = () => { from.goalMap = { ...from.goalMap!, tasks: from.goalMap!.tasks.filter(task => task.id !== uuid(702)) }; };
  const held = () => { let release = () => undefined as void; from.late.set("/goal-map", new Promise<void>(done => { release = done; })); return () => { from.late.delete("/goal-map"); release(); }; };
  const asked = async (project: string, more: number) => { const until = maps(from, project) + more; while (maps(from, project) < until) await pause(5); };
  const settled = async (current: string, number: number) => {
    await seen.until(item => item.waiting[first] === number && item.waiting[second] === number, `${number} in both, of the menu`);
    assert.equal(totals.at(-1), 2 * number, "the icon");
    assert.equal(await beside(app, current), number, "beside 今天");
    // And it stays: nothing late takes it back.
    await pause(450);
    assert.deepEqual([seen.last!.waiting[first], seen.last!.waiting[second], totals.at(-1)], [number, number, 2 * number]);
  };
  return { from, app, seen, first, second, look, accept, held, asked, settled };
}

test("a project opened while its map is being read for the number", async t => {
  const at = await two(t), release = at.held();
  // Answered: the request is gone, and its Task no longer waits. The map is asked for after that, and is not in yet.
  at.from.goalMap = { ...at.from.goalMap!, tasks: at.from.goalMap!.tasks.map(task => task.id === uuid(700) ? { ...task, place: "doing" as const } : task) };
  at.from.decisions = [at.from.decisions[1]!];
  for (const project of [otherProjectId, projectId]) at.from.emit({ kind: "decision.changed", decisionType: "decision_request", objectId: uuid(301), revision: 2, state: "answered", sessionId: null, seatId: null }, project);
  await at.asked(otherProjectId, 1);
  await at.seen.until(item => item.waiting[at.second] === all - 1, "one fewer before the map is in");
  const from = at.seen.all.length - 1;
  await at.look(at.second);
  await pause(100);
  // The map from before the answer is not taken for the newest: the Task of what was answered is not counted again.
  assert.deepEqual(at.seen.all.slice(from).map(item => item.waiting[at.second]).filter(value => value !== all - 1), []);
  release();
  await at.settled(at.second, all - 1);
});

test("a project left while its map is being read for its page", async t => {
  const at = await two(t), map = await at.look(at.second);
  await map.until(item => item.freshness === "current");
  const release = at.held();
  changed(at.from, otherProjectId);
  await at.asked(otherProjectId, 1);
  at.accept(); changed(at.from, otherProjectId); changed(at.from);
  map.leave();
  assert.ok((await at.app.select(at.first)).ok);
  release();
  await at.settled(at.first, all - 1);
});

test("a project opened without a connection, its map unchanged or not, and connected again", async t => {
  for (const meanwhile of [false, true]) {
    const at = await two(t);
    // Looked at once before, so there is a copy of it on this computer.
    const before = await at.look(at.second);
    await before.until(item => item.freshness === "current");
    before.leave();
    assert.ok((await at.app.select(at.first)).ok);
    at.from.stranger = { status: 503, body: "" };
    at.from.drop();
    await seeLink(at.app, at.second).until(item => item.state !== "online");
    await at.seen.until(item => !(at.second in item.waiting), "no number without a connection");
    await at.look(at.second);
    if (meanwhile) { at.accept(); changed(at.from, otherProjectId); changed(at.from); }
    at.from.stranger = null;
    await at.settled(at.second, meanwhile ? all - 1 : all);
  }
});

test("answered, and gone to the other project before it is done", async t => {
  const at = await two(t), map = await at.look(at.first);
  await map.until(item => item.freshness === "current");
  // Its map is being read when the answer is given.
  const release = at.held();
  changed(at.from);
  await at.asked(projectId, 1);
  at.accept(); changed(at.from, otherProjectId);
  const done = at.app.opened(at.first)!.engine.run({ type: "task.observation.record", operationId: uuid(900) });
  map.leave();
  assert.ok((await at.app.select(at.second)).ok);
  release();
  await done;
  await at.settled(at.second, all - 1);
});

/** A Task handed over that the person is to use, the day not yet come when it was read. */
const agreed = (from: FakeService, useDueAt: string): GoalMapTask => ({ ...from.goalMap!.tasks[0]!, id: uuid(704), place: "handed_over", forYou: false, closed: false, useDueAt });

/** No silence long enough to connect again within a test: whatever is read again was asked for by the client itself. */
const quiet = (more: object = {}) => ({ tuning: { ...tuned(5).tuning, link: { firstWaitMs: 20, silenceMs: 600_000 }, ...more } });

test("the day agreed for real use comes with nothing else happening: the map is read again then, and the Task counted", async t => {
  const from = await waits(t), app = client(t, tempDir(t), testCipher, quiet()), seen = seeApp(app), spaceId = await signedIn(app, from);
  await seen.until(item => item.waiting[spaceId] === all);
  await pause(300);
  // Agreed while the client is open: only the map is read again for it, and nothing after that says the day has come.
  const soon = Date.now() + 1500, before = from.goalMap!.tasks, task = agreed(from, new Date(soon).toISOString());
  const map: GoalMap = { ...from.goalMap!, asOf: new Date().toISOString(), tasks: [...before, task] };
  let given = false;
  from.goalMap = { ...map, toJSON: () => { given = true; return map; } } as GoalMap;
  from.emit({ kind: "object.changed", objectType: "goal", objectId: uuid(6000), revision: 2, seatId: null, sessionId: null } as never);
  // The next map is put in place once this one has been given: however long that takes, it is this one that says the day.
  for (let tries = 0; !given; tries += 1) { assert.ok(tries < 1000, "the map is read again for the event"); await pause(5); }
  const read = maps(from, projectId);
  from.goalMap = { ...map, asOf: new Date(soon + 1).toISOString(), tasks: [...before, { ...task, forYou: true }] };
  await seen.until(item => item.waiting[spaceId] === all + 1, "its day has come");
  assert.ok(Date.now() >= soon, "read at the day, not before");
  assert.equal(maps(from, projectId), read + 1, "once");
});

test("a service whose clock is behind is asked again in a while for a day it has not reached, not without end", async t => {
  const from = await waits(t), due = new Date(Date.now() - 1000).toISOString();
  from.goalMap = { ...from.goalMap!, asOf: new Date(Date.now() - 3_600_000).toISOString(), tasks: [...from.goalMap!.tasks, agreed(from, due)] };
  const app = client(t, tempDir(t), testCipher, quiet({ overAgainMs: 150 })), seen = seeApp(app), spaceId = await signedIn(app, from);
  await seen.until(item => item.waiting[spaceId] === all);
  const first = maps(from, projectId);
  await pause(1200);
  const more = maps(from, projectId) - first;
  // After 150, 300 and 600 more, not every 150.
  assert.ok(more >= 2 && more <= 4, `asked ${more} more times`);
  assert.equal(seen.last!.waiting[spaceId], all, "and the number stays meanwhile");
});

test("that an agent stands still is one sentence, with what stopped it where that is known", () => {
  assert.deepEqual([stopWords("连不上模型"), stopWords("停了，没有给出原因"), stopWords(null), stopWords(undefined)], ["停住了：连不上模型", "停住了：没有给出原因", "停住了", "停住了"]);
});

test("under it, where it cannot be set going from here, what it waits for: never to press what is not there, nor twice what stopped it", () => {
  const says = (state: StopState | null, why: string | null, cause: string | null = "连不上模型") => notFromHere({ state, why, cause });
  assert.deepEqual([says("ready", "它停住了，要你点“让它接着做”。"), says("provider", "模型额度用完了，它停着，要先等额度恢复。"), says("provider", null), says("stuck", "它停住了：上一轮结果不明，要先核对。"), says("unreleasable", "它停住了，要你点“让它接着做”。"), says("unreleasable", "连不上模型。")],
    [null, "模型额度用完了，它停着，要先等额度恢复。", null, "上一轮结果不明，要先核对。", null, null]);
  assert.deepEqual([says("outdated", null), says("unpermitted", "它停住了，要你点“让它接着做”。"), says(null, null, null), says(null, null)], ["服务版本旧，这里没法接着做，请先升级服务", "要统筹来点“接着做”。", "没读到原因", null]);
});

test("a stop whose record was read but not what can be done about it still says what broke it", () => {
  // The engine cannot say whether words may go in, as with its login gone: the record's category is read all the same.
  assert.equal(whyStands({ state: null, why: null, cause: "模型账号的登录失效了" }), "模型账号的登录失效了");
  assert.equal(whyStands({ state: null, why: null, cause: null }), "没读到原因");
});

test("why it stands, as read in its chat: it stays said while the chat is read again, and a copy from before is not taken", () => {
  const data = { segments: [{ entries: [{ turnId: "t1" }], turns: [{ id: "t1", state: "failed", failure: { category: "authentication_failed" } }] }] } as unknown as ChatView;
  // Still being read for the first time: nothing is claimed yet.
  assert.equal(chatReason({ data: null, freshness: "checking" }, undefined).words, null);
  // A saved copy that was never read current may be of an earlier stop.
  assert.equal(chatReason({ data, freshness: "saved" }, undefined).words, "没读到原因");
  const first = chatReason({ data, freshness: "current" }, undefined);
  assert.equal(first.words, "模型账号的登录失效了");
  for (const freshness of ["checking", "saved"] as const) assert.equal(chatReason({ data, freshness }, first.kept).words, "模型账号的登录失效了");
  assert.equal(chatReason({ data, freshness: "failed" }, first.kept).words, "没读到原因");
});

