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

test("the session page and the Task's page say the same: when one of the two readings moves, the other is asked again", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient), sessionId = uuid(800), seatId = uuid(700), sessionKey = `owned:${sessionId}` as const;
  let merged = false, now: State = "open";
  from.routes = (method, at) => method !== "GET" ? null
    : at === "/own-sessions/options" ? { status: 200, body: { allowed: true, reason: null, repositories: [], models: [], terminal: false } }
    : at === "/own-sessions" ? { status: 200, body: [{ id: uuid(600), seatId, sessionId, sessionKey, title: "改导出", activity: "idle",
      work: { taskId, step: merged ? "to_install" : "to_merge", failures: 0, why: null, since: null, mergedAt: merged ? "2026-01-01T00:00:00.000Z" : null } }] }
    : at === path ? { status: 200, body: answer(now) } : null;
  const spaceId = await signedIn(app, from), own = see<Array<{ work: { step: string } }>>(app, spaceId, { name: "ownSessions" }), read = see(app, spaceId, ref);
  const step = (of: string) => (item: { data?: Array<{ work: { step: string } }> | null }) => item.data?.[0]?.work.step === of;
  await own.until(step("to_merge")); await read.until(stands("open"));
  // Something of the session happens: the list is read again, and says it was merged.
  merged = true; now = "merged";
  from.emit({ kind: "session.state", sessionId, sessionKey, seatId, state: "idle" });
  await own.until(step("to_install")); await read.until(stands("merged"), "the Task's reading follows the list");
  // The other way about: only the Task's reading is asked for again as the window is seen.
  merged = false; now = "open"; app.setVisible(false); app.setVisible(true);
  await read.until(stands("open"));
  await own.until(step("to_merge"), "the list follows the Task's reading");
});
