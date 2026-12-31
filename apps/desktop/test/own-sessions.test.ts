/** Whether sessions of one's own may be opened here is the service's set-up: no event says it changed, so it is asked again after every connection. */
import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSessionOptions } from "@evoloop/contracts/own-sessions";
import { requestHandler } from "../src/main/requests";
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
  // The engine is lost: what was told so far is void and no end of that Turn will come. It is not running for all that.
  from.send({ kind: "chat.reset", at: "", sessionId, sessionKey, seatId });
  await chat.until(() => now() === "idle", "nothing of it runs any more");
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

test("a session is made once however often it is asked, and the list is read again while one is on the way", async t => {
  const from = await service(t), made = { id: uuid(600), seatId: uuid(700), sessionId: uuid(800), state: "preparing" as string };
  const sent: unknown[] = [], listed = { items: [] as unknown[] };
  let answers = false;
  from.routes = (method, path, body) => {
    if (method === "GET" && path === "/own-sessions") return { status: 200, body: listed.items };
    if (method === "GET" && path === "/own-sessions/branches") return { status: 200, body: [{ name: "fix/登录", lastAt: "2026-12-01T00:00:00Z", checkedOutAt: null }] };
    if (method !== "POST" || !path.startsWith("/own-sessions")) return null;
    sent.push([path, body]);
    listed.items = [made];
    return answers ? { status: 200, body: made } : { status: 200, body: { saved: true } };
  };
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  const list = see<Array<{ state: string }>>(app, spaceId, { name: "ownSessions" });
  await list.until(item => item.freshness === "current");
  const create = { operationId: uuid(1), id: made.id, messageId: uuid(2), text: "修一下", mode: "talk", model: "opus" };
  const first = await ask("own.create", { spaceId, create }) as { ok: boolean; error?: { code: string } };
  assert.equal(first.error?.code, "SERVICE_SHAPE");
  answers = true;
  assert.deepEqual(await ask("own.create", { spaceId, create }), { ok: true, value: made });
  assert.deepEqual(sent, [["/own-sessions", create], ["/own-sessions", create]]);
  await list.until(item => item.data?.[0]?.state === "preparing");
  // No event says it is ready: it is read again all the same.
  listed.items = [{ ...made, state: "open" }];
  await list.until(item => item.data?.[0]?.state === "open");
  const branches = await ask("own.branches", { spaceId, repository: "app", q: "" }) as { value: Array<{ name: string }> };
  assert.equal(branches.value[0]!.name, "fix/登录");
  // A request the contract does not allow never leaves.
  assert.equal((await ask("own.create", { spaceId, create: { ...create, mode: "look" } }) as { ok: boolean }).ok, false);
  assert.equal(sent.length, 2);
});

test("what stands before ending is read as it is now, and ending is sent as the person chose", async t => {
  const from = await service(t), id = uuid(600), sent: unknown[] = [];
  const stands = { changes: { files: 3, added: 24, removed: 9 }, unpushed: 0, checks: null, services: [], terminals: [], tree: "abc" };
  const session = { id, seatId: uuid(700), sessionId: uuid(800), state: "kept" };
  let answer: unknown = stands;
  from.routes = (method, path, body) => method === "GET" && path === `/own-sessions/${id}/ending` ? { status: 200, body: answer }
    : method === "POST" && path === `/own-sessions/${id}/end` ? (sent.push(body), { status: 200, body: session })
      : method === "GET" && path === `/own-sessions/${id}` ? { status: 200, body: session }
      : method === "GET" && path === `/own-sessions/${uuid(9)}` ? { status: 404, body: { code: "NOT_FOUND", message: "没有这个会话。" } }
      : method === "GET" && path === "/own-sessions" ? { status: 200, body: [] } : null;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  await see(app, spaceId, { name: "ownSessions" }).until(item => item.freshness === "current");
  assert.deepEqual(await ask("own.ending", { spaceId, id }), { ok: true, value: stands });
  // A service that lists the repositories inside the worktree, and one from before that says nothing of them.
  answer = { ...stands, repositories: ["tools/inner"] };
  assert.deepEqual(await ask("own.ending", { spaceId, id }), { ok: true, value: answer });
  for (const bad of [{ ...stands, repositories: "tools/inner" }, { ...stands, moreRepositories: "3" }, { ...stands, submoduleCommits: "sub" }, { changes: null }]) {
    answer = bad;
    assert.equal((await ask("own.ending", { spaceId, id }) as { error: { code: string } }).error.code, "SERVICE_SHAPE");
  }
  const end = { operationId: uuid(1), expectedVersion: 2, expectedTree: "abc", how: "keep" };
  assert.deepEqual(await ask("own.end", { spaceId, id, end }), { ok: true, value: session });
  assert.equal((await ask("own.end", { spaceId, id, end: { ...end, how: "delete" } }) as { ok: boolean }).ok, false);
  assert.deepEqual(sent, [end]);
  const dropping = { ...end, operationId: uuid(2), how: "discard", dropUnsent: [uuid(3)] };
  assert.equal((await ask("own.end", { spaceId, id, end: dropping }) as { ok: boolean }).ok, true);
  assert.deepEqual(sent.at(-1), dropping);
  // Asked whether it was made: a session, none under this ID, or not to be known.
  assert.deepEqual(await ask("own.find", { spaceId, id }), { ok: true, value: session });
  assert.deepEqual(await ask("own.find", { spaceId, id: uuid(9) }), { ok: true, value: null });
  from.broken.set(`/own-sessions/${id}`, { status: 503, code: "UNAVAILABLE" });
  assert.equal((await ask("own.find", { spaceId, id }) as { ok: boolean }).ok, false);
  // The longest first words there can be are written down with their request, however JSON has to write them.
  const text = JSON.stringify({ sent: { body: { text: "\u0001".repeat(16_000) } } });
  assert.deepEqual(await ask("place.write", { spaceId, page: "new-session", text }), { ok: true, value: null });
  assert.deepEqual(await ask("place.read", { spaceId, page: "new-session" }), { ok: true, value: { text } });
});

test("its helpers are told to stop by the Session, and the list is read again: whether they have is not said by the answer", async t => {
  const from = await service(t), id = uuid(600), sent: unknown[] = [], session = { id, seatId: uuid(700), sessionId: uuid(800), state: "open", activity: "idle", helpersAtWork: true };
  let listed: unknown[] = [session];
  from.routes = (method, path, body) => method === "POST" && path === `/own-sessions/${id}/stop-helpers` ? (sent.push(body), listed = [{ ...session, helpersAtWork: undefined }], { status: 200, body: session })
    : method === "GET" && path === "/own-sessions" ? { status: 200, body: listed } : null;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {}), list = see(app, spaceId, { name: "ownSessions" });
  const helped = await list.until(item => item.freshness === "current");
  assert.equal((helped.data as Array<{ helpersAtWork?: true }>)[0]!.helpersAtWork, true);
  assert.deepEqual(await ask("own.stopHelpers", { spaceId, id, operationId: uuid(1) }), { ok: true, value: session });
  assert.deepEqual(sent, [{ operationId: uuid(1) }]);
  await list.until(item => item.freshness === "current" && !(item.data as Array<{ helpersAtWork?: true }>)[0]!.helpersAtWork);
});

test("GitHub is asked once more about the checks of a pull request, and what it says is read with the list", async t => {
  const from = await service(t), id = uuid(600), sent: unknown[] = [], session = { id, seatId: uuid(700), sessionId: uuid(800), state: "open", activity: "idle", checks: { at: null } };
  let listed: unknown[] = [session];
  const told = { ...session, checks: { at: "2026-01-01T00:00:00Z" } };
  from.routes = (method, path, body) => method === "POST" && path === `/own-sessions/${id}/checks` ? (sent.push(body), listed = [told], { status: 200, body: told })
    : method === "GET" && path === "/own-sessions" ? { status: 200, body: listed } : null;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {}), list = see(app, spaceId, { name: "ownSessions" });
  await list.until(item => item.freshness === "current");
  assert.deepEqual(await ask("own.checks", { spaceId, id, operationId: uuid(1) }), { ok: true, value: told });
  assert.deepEqual(sent, [{ operationId: uuid(1) }]);
  await list.until(item => item.freshness === "current" && !!(item.data as Array<{ checks: { at: string | null } }>)[0]!.checks.at);
});

test("the log of one check is read by the address of that check, each time, and one not put together as agreed is not taken", async t => {
  const from = await service(t), id = uuid(600), asked: string[] = [], log = { lines: ["it failed"], cut: true };
  let answer: unknown = log;
  from.routes = (method, path, _body, query) => method === "GET" && path === `/own-sessions/${id}/checks/log` ? (asked.push(query!.get("url")!), { status: 200, body: answer })
    : method === "GET" && path === "/own-sessions" ? { status: 200, body: [] } : null;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {}), url = "https://example.test/checks/1?job=2&try=3";
  await see(app, spaceId, { name: "ownSessions" }).until(item => item.freshness === "current");
  assert.deepEqual(await ask("own.checkLog", { spaceId, id, url }), { ok: true, value: log });
  assert.deepEqual(asked, [url]);
  answer = { cut: true };
  assert.equal((await ask("own.checkLog", { spaceId, id, url }) as { ok: boolean }).ok, false);
});

test("another AI is asked to look: each request goes where the service takes it, is answered by how it stands, and the list is read again", async t => {
  const from = await service(t), id = uuid(600), sent: unknown[] = [], session = { id, seatId: uuid(700), sessionId: uuid(800), state: "open", activity: "idle" };
  const reviews = { review: { id: uuid(1), state: "waiting", by: { model: "m", name: "示例模型" }, findings: [], untried: [] }, before: null, reviewers: [], blocked: null };
  let listed: unknown[] = [session], shape: unknown = reviews;
  from.routes = (method, path, body) => path.startsWith(`/own-sessions/${id}/review`) ? (sent.push([method, path.slice(`/own-sessions/${id}`.length), body]), listed = method === "GET" ? listed : [{ ...session, review: reviews.review }], { status: 200, body: shape })
    : method === "GET" && path === "/own-sessions" ? { status: 200, body: listed } : null;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {}), list = see(app, spaceId, { name: "ownSessions" });
  await list.until(item => item.freshness === "current");
  const well = { ok: true, value: reviews };
  assert.deepEqual(await ask("own.review", { spaceId, id }), well);
  assert.deepEqual(await ask("own.askReview", { spaceId, id, operationId: uuid(1), model: "m" }), well);
  await list.until(item => item.freshness === "current" && !!(item.data as Array<{ review?: unknown }>)[0]!.review);
  assert.deepEqual(await ask("own.skipReview", { spaceId, id, operationId: uuid(2), reviewId: uuid(1), findings: [uuid(3)], skip: true }), well);
  assert.deepEqual(await ask("own.stopReview", { spaceId, id, operationId: uuid(4) }), well);
  assert.deepEqual(await ask("own.fixReview", { spaceId, id, operationId: uuid(5), reviewId: uuid(1), findings: [uuid(3)] }), well);
  assert.deepEqual(await ask("own.fixReview", { spaceId, id, operationId: uuid(6), reviewId: uuid(1) }), well);
  assert.deepEqual(sent.map(one => (one as unknown[])[0]), ["GET", "POST", "POST", "POST", "POST", "POST"]);
  assert.deepEqual(sent.slice(1).map(one => (one as unknown[]).slice(1)), [["/review", { operationId: uuid(1), model: "m" }],
    ["/review/skip", { operationId: uuid(2), reviewId: uuid(1), findings: [uuid(3)], skip: true }], ["/review/stop", { operationId: uuid(4) }],
    ["/review/fix", { operationId: uuid(5), reviewId: uuid(1), findings: [uuid(3)] }], ["/review/fix", { operationId: uuid(6), reviewId: uuid(1) }]]);
  // Not put together as the contract says: not read, rather than taken for nothing found.
  shape = { review: { id: uuid(1) }, reviewers: [] };
  assert.equal((await ask("own.review", { spaceId, id }) as { ok: boolean }).ok, false);
});
