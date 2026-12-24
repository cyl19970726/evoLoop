/** Whether sessions of one's own may be opened here is the service's set-up: no event says it changed, so it is asked again after every connection. */
import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSessionOptions } from "@evoloop/contracts/own-sessions";
import { client, see, seeChat, service, signedIn, tempDir } from "./fixture/setup";
import { uuid, type FakeService } from "./fixture/service";

/** What the service answers, changed as an instance is set up anew. */
function setUp(from: FakeService): { allowed: boolean; down: boolean } {
  const state = { allowed: false, down: false };
  from.routes = (method, path) => method === "GET" && path === "/own-sessions/options"
    ? state.down ? { status: 500, body: { code: "INTERNAL", message: "测试里让它失败。" } }
      : { status: 200, body: { allowed: state.allowed, reason: null, repositories: [], models: [], terminal: false } }
    : method === "GET" && path === "/own-sessions" ? { status: 200, body: [] } : null;
  return state;
}
const allowed = (item: { data: OwnSessionOptions | null }) => item.data?.allowed;

test("allowed or no longer: taken up at the next connection, and words typed stay", async t => {
  const from = await service(t), state = setUp(from), app = client(t, tempDir(t)), spaceId = await signedIn(app, from);
  const options = see<OwnSessionOptions>(app, spaceId, { name: "ownOptions" });
  await options.until(item => item.freshness === "current" && allowed(item) === false);
  state.allowed = true;
  from.drop();
  await options.until(item => item.freshness === "current" && allowed(item) === true);

  const store = app.opened(spaceId)!.store;
  store.typed("new-session", "还没发出去的话");
  state.allowed = false;
  from.drop();
  await options.until(item => item.freshness === "current" && allowed(item) === false);
  assert.equal(store.draft("new-session"), "还没发出去的话");
});

test("a reading that fails takes nothing away", async t => {
  const from = await service(t), state = setUp(from);
  state.allowed = true;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), options = see<OwnSessionOptions>(app, spaceId, { name: "ownOptions" });
  await options.until(item => item.freshness === "current" && allowed(item) === true);
  state.down = true;
  from.drop();
  await options.until(item => item.freshness === "failed");
  assert.equal(allowed(options.last!), true);
});

test("opened again it is asked again; opened without the service, what was allowed last is still shown", async t => {
  const dir = tempDir(t), from = await service(t), state = setUp(from), first = client(t, dir), spaceId = await signedIn(first, from);
  await see<OwnSessionOptions>(first, spaceId, { name: "ownOptions" }).until(item => item.freshness === "current" && allowed(item) === false);
  first.stop();

  state.allowed = true;
  const again = client(t, dir), options = see<OwnSessionOptions>(again, spaceId, { name: "ownOptions" });
  await again.start();
  await options.until(item => item.freshness === "current" && allowed(item) === true);
  again.stop();

  await from.close();
  const offline = client(t, dir), shown = see<OwnSessionOptions>(offline, spaceId, { name: "ownOptions" });
  await offline.start();
  await shown.until(item => item.freshness === "saved");
  assert.equal(allowed(shown.last!), true);
});

test("its conversation says whether it works or is held, though it is nobody of the team", async t => {
  const from = await service(t), sessionId = uuid(800), seatId = uuid(700), sessionKey = `owned:${sessionId}` as const, state = { activity: "idle" };
  from.routes = (method, path) => method !== "GET" ? null
    : path === "/own-sessions/options" ? { status: 200, body: { allowed: true, reason: null, repositories: [], models: [], terminal: false } }
    : path === "/own-sessions" ? { status: 200, body: [{ id: uuid(600), seatId, sessionId, sessionKey, title: "登录页修一下", activity: state.activity }] }
    : path === `/seats/${seatId}` ? { status: 200, body: { seat: { seatId, name: "登录页修一下", current: { sessionId } }, segments: [{ seq: 1, sessionKey, from: null, to: null, againFrom: null, handover: null }], olderSeq: null } }
    : path === `/seats/${seatId}/messages` ? { status: 200, body: [] } : null;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from);
  // As the sidebar does.
  see(app, spaceId, { name: "ownSessions" });
  const chat = seeChat(app, spaceId, { seatId }), now = () => chat.last?.data?.session;
  await chat.until(() => now() === "idle");
  const become = async (activity: "idle" | "working" | "blocked") => {
    state.activity = activity;
    from.emit({ kind: "session.state", sessionId, sessionKey, seatId, state: activity });
    await chat.until(() => now() === activity);
  };
  await become("working");
  await become("blocked");
  await become("idle");
  // A Turn begins: said at once, before the list is read again.
  from.send({ kind: "chat.turn", at: "", sessionId, sessionKey, seatId, turn: { id: "t", state: "running", startedAt: null, completedAt: null, origin: null } });
  await chat.until(() => now() === "working");
});

test("an answer not put together as agreed is taken as not read: what was read stays, and it is logged once", async t => {
  const from = await service(t), state = { body: [] as unknown }, logged: unknown[][] = [];
  from.routes = (method, path) => method === "GET" && path === "/own-sessions" ? { status: 200, body: state.body } : null;
  t.mock.method(console, "warn", (...said: unknown[]) => { logged.push(said); });
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from);
  state.body = { items: [] };
  const list = see<unknown>(app, spaceId, { name: "ownSessions" });
  await list.until(item => item.freshness === "failed");
  assert.equal(list.last!.data, null);
  assert.equal(list.last!.error?.code, "SERVICE_SHAPE");
  const one = { id: uuid(600), seatId: uuid(700), sessionId: uuid(800), title: "只留在内存的名字" };
  state.body = [one];
  from.drop();
  await list.until(item => item.freshness === "current");
  state.body = { items: [one] };
  from.drop();
  await list.until(item => item.freshness === "failed");
  assert.deepEqual(list.last!.data, [one]);
  assert.deepEqual(logged, [["服务回的内容和合同对不上：ownSessions"]]);
  // And the rest of the project goes on.
  await see(app, spaceId, { name: "team" }).until(item => item.freshness === "current");
});
