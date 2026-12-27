/** How the pull request of a Task stands, as the client keeps it. A check or a merge tells no event, so the copy here is not taken for the latest. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { client, see, service, signedIn, tempDir, testCipher } from "./fixture/setup";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const taskId = uuid(1), path = `/tasks/${taskId}/pull-requests`, ref = { name: "taskPullRequests", id: taskId } as const;
/** Nothing is read again by time, or by the silence of the stand-in, which is taken for a broken connection. */
const patient = { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, untoldMs: 3_600_000, link: { firstWaitMs: 20, silenceMs: 60_000 } } };
/** Null: the service did not get to read it. */
type State = "open" | "merged" | null;
const answer = (state: State) => ({ projectId: uuid(9), note: null, items: [{ number: 12, fetchedAt: "2026-01-01T00:00:00.000Z", stale: !state, error: state ? null : "读取失败",
  snapshot: state && { number: 12, url: "https://code.example/a/b/pull/12", title: "改导出", state, checks: [], headSha: "a".repeat(40) } }] });
type Read = { data?: unknown; freshness: string };
const stateIn = (read: Read) => (read.data as ReturnType<typeof answer> | null | undefined)?.items[0]?.snapshot?.state ?? null;
const stands = (state: State) => (read: Read) => read.freshness === "current" && stateIn(read) === state;

test("a merge tells no event: asked again when a page begins to look, when the window is seen again and when the connection was gone", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let now: State = "open";
  from.routes = (method, at) => method === "GET" && at === path ? { status: 200, body: answer(now) } : null;
  const spaceId = await signedIn(app, from), first = see(app, spaceId, ref);
  await first.until(stands("open")); first.leave(); now = "merged";
  const read = see(app, spaceId, ref);
  await read.until(stands("merged"), "asked again as the page begins to look");
  now = "open"; app.setVisible(false); app.setVisible(true);
  await read.until(stands("open"), "asked again as the window is seen");
  now = "merged"; from.drop();
  await read.until(stands("merged"), "asked again once connected");
});

test("opened again after the client was closed, it does not go on saying what it said before", async t => {
  const from = await service(t), dir = tempDir(t), app = client(t, dir, testCipher, patient); let now: State = "open";
  from.routes = (method, at) => method === "GET" && at === path ? { status: 200, body: answer(now) } : null;
  const spaceId = await signedIn(app, from);
  await see(app, spaceId, ref).until(stands("open"));
  app.stop(); now = "merged";
  const again = client(t, dir, testCipher, patient);
  await again.start();
  await see(again, spaceId, ref).until(stands("merged"));
});

test("the service did not get to read it the first time: asked again while it is looked at", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let now: State = null;
  from.routes = (method, at) => method === "GET" && at === path ? { status: 200, body: answer(now) } : null;
  const read = see(app, await signedIn(app, from), ref);
  await read.until(item => !!item.data);
  now = "open";
  await read.until(stands("open"), "asked again by itself");
});

/** The list of one's own sessions as the service gives it, each on the one Task and at a step of its own. */
const sessions = (...steps: string[]) => steps.map((step, index) => ({ id: uuid(600 + index), seatId: uuid(700 + index), sessionId: uuid(800 + index), sessionKey: `owned:${uuid(800 + index)}`, title: "改导出",
  activity: "idle", work: { taskId, step, failures: 0, why: null, since: null, mergedAt: null } }));
const moved = (at: number) => ({ kind: "session.state" as const, sessionId: uuid(800 + at), sessionKey: `owned:${uuid(800 + at)}` as const, seatId: uuid(700 + at), state: "idle" as const });
const options = { status: 200, body: { allowed: true, reason: null, repositories: [], models: [], terminal: false } };
type Listed = { data?: Array<{ work: { step: string } }> | null };

test("the session page says it was merged: the Task's reading is asked for again, and once more when the service has let go of its last answer", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, { tuning: { ...patient.tuning, followMs: 80 } });
  let step = "to_merge", held = 0, now: State = "open";
  from.routes = (method, at) => {
    if (method !== "GET") return null;
    if (at === "/own-sessions/options") return options;
    if (at === "/own-sessions") return { status: 200, body: sessions(step) };
    // For a while the service answers with what it read before.
    return at === path ? { status: 200, body: answer(held-- > 0 ? "open" : now) } : null;
  };
  const spaceId = await signedIn(app, from), own = see(app, spaceId, { name: "ownSessions" }), read = see(app, spaceId, ref);
  await own.until((item: Listed) => item.data?.[0]?.work.step === "to_merge"); await read.until(stands("open"));
  step = "to_install"; now = "merged"; held = 1;
  from.emit(moved(0));
  await read.until(stands("merged"), "asked once more");
});

test("two sessions on one Task, each at a step of its own: the list read again with nothing changed asks nothing of the Task", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, { tuning: { ...patient.tuning, followMs: 10 } });
  let listed = 0, asked = 0;
  from.routes = (method, at) => {
    if (method !== "GET") return null;
    if (at === "/own-sessions/options") return options;
    if (at === "/own-sessions") { listed++; return { status: 200, body: sessions("checks_running", "trying") }; }
    if (at === path) { asked++; return { status: 200, body: answer("open") }; }
    return null;
  };
  const spaceId = await signedIn(app, from), own = see(app, spaceId, { name: "ownSessions" }), read = see(app, spaceId, ref);
  await own.until((item: Listed) => !!item.data); await read.until(stands("open"));
  const before = { listed, asked };
  from.emit(moved(1));
  for (let tries = 0; listed === before.listed && tries < 100; tries++) await new Promise(done => setTimeout(done, 20));
  await new Promise(done => setTimeout(done, 100));
  assert.ok(listed > before.listed, "the list was read again");
  assert.equal(asked, before.asked);
});
