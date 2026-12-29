import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { projectObjectTypes, type StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { ChatView, Snapshot } from "../src/shared/bridge";
import { applyChat } from "../src/shared/chat";
import { listNames, objectNames, refKey, type ResourceTypes } from "../src/shared/resources";
import { externalAddress, parseTopic, requestHandler } from "../src/main/requests";
import { Link } from "../src/main/link";
import type { Api } from "../src/main/api";
import { affectedBy, sources } from "../src/main/resources";
import { sseData } from "../src/main/sse";
import { Store } from "../src/main/store";
import { stateOnBoard, teamOf } from "../src/main/team";
import { projectId, uuid } from "./fixture/service";
import { client, service, signedIn, tempDir } from "./fixture/setup";

const stream = (...parts: Array<string | Uint8Array>) => new ReadableStream<Uint8Array>({ start(controller) { for (const part of parts) controller.enqueue(typeof part === "string" ? new TextEncoder().encode(part) : part); controller.close(); } });
const collect = async (from: ReadableStream<Uint8Array>) => { const all: string[] = []; for await (const data of sseData(from)) all.push(data); return all; };

test("events are read whole however the bytes are cut, comments are skipped, an unfinished one is dropped", async () => {
  const bytes = new TextEncoder().encode("id: 1\nevent: a\ndata: {\"字\":1}\n\n: keep-alive\n\ndata: x\r\ndata: y\r\n\r\ndata: cut off");
  assert.deepEqual(await collect(stream(...[...bytes].map(byte => Uint8Array.of(byte)))), ['{"字":1}', "x\ny"]);
  assert.deepEqual(await collect(stream(bytes)), ['{"字":1}', "x\ny"]);
  const some: string[] = [];
  for await (const data of sseData(stream(bytes), undefined, event => event !== "a")) some.push(data);
  assert.deepEqual(some, ["x\ny"], "an event nobody wants is not handed on, the next one is");
});

test("every kind of object the service reports makes something stale that a page can read", () => {
  const event = (objectType: (typeof projectObjectTypes)[number]) =>
    ({ kind: "object.changed", seq: 1, at: "", objectType, objectId: uuid(1), revision: 3, sessionId: uuid(2), seatId: null }) satisfies StoredProjectEvent;
  const of = (n: number) => [`session:${uuid(n)}`, `recovery:${uuid(n)}`, `inputs:${uuid(n)}`, `interjectable:${uuid(n)}`, `startable:${uuid(n)}`];
  const names = Object.fromEntries(projectObjectTypes.map(type => [type, affectedBy(event(type)).map(item => `${item.ref.name}:${refKey(item.ref)}`)]));
  assert.deepEqual(names, {
    task: [`task:${uuid(1)}`, `taskAssignment:${uuid(1)}`, `taskAssignmentHistory:${uuid(1)}`, `taskLine:${uuid(1)}`, `taskPullRequests:${uuid(1)}`, `taskRevisions:${uuid(1)}`, `taskHandoffs:${uuid(1)}`, `taskWork:${uuid(1)}`, `taskFollowUp:${uuid(1)}`, "tasks:", "openWork:", "closings:", "milestones:", "goalMap:", "ownSessions:"], document: [`document:${uuid(1)}`, "documents:", "docShelf:"], goal: [`goal:${uuid(1)}`, "goals:", "goalMap:"], stage: ["stages:", "milestones:", "decisions:", "goalMap:"],
    role: [`role:${uuid(1)}`, `roleTrials:${uuid(1)}`, `roleStanding:${uuid(1)}`, "roleSkills:", "roleSettings:", "team:", "decisions:", "goalMap:"], discussion: [`discussion:${uuid(1)}`, "decisions:", "goalMap:"], session: [...of(1), "team:"],
    message: [...of(2), "teamDay:"], direct_input: [...of(2), "teamDay:"], run: [...of(2), "teamDay:"], seat: ["ownSessions:", `seat:${uuid(1)}`, "team:", "teamFile:"],
  });
  // Words said to a seat that change are reported as something of its Session's, naming the seat.
  assert.deepEqual(affectedBy({ ...event("message"), seatId: uuid(3) }).map(item => `${item.ref.name}:${refKey(item.ref)}`), [`seat:${uuid(3)}`, "ownSessions:", ...of(2), "teamDay:"]);
  assert.deepEqual(affectedBy({ kind: "session.state", seq: 1, at: "", sessionId: uuid(2), sessionKey: `owned:${uuid(2)}`, seatId: uuid(3), state: "working" }).map(item => item.ref.name), ["ownSessions", "session", "recovery", "inputs", "interjectable", "startable", "teamDay"], "whether one of one's own runs is in their list");
  // Where the pull request of one's own session has got to is read with the list, and goes by its Task: closed or used, the list is read again.
  assert.equal(affectedBy({ ...event("task"), seatId: uuid(3) }).filter(item => item.ref.name === "ownSessions").length, 1, "once, also when the event names a seat");
  assert.deepEqual(Object.keys(sources).sort(), [...listNames, ...objectNames].sort(), "every name has a place it is read from");
});

test("the copy: position and content together or not at all; an event about a version already here changes nothing", t => {
  const store = new Store(join(tempDir(t), "a.sqlite")); t.after(() => store.close());
  store.putResource("document", "d", { body: { v: 3 }, version: 3, stale: false });
  assert.throws(() => store.transaction(() => { store.markStale("document", "d", 4); store.setPosition(7, "t"); throw new Error("stop"); }));
  assert.equal(store.position(), null);
  assert.equal(store.resource("document", "d")!.stale, false);
  assert.equal(store.markStale("document", "d", 3), false);
  assert.equal(store.markStale("document", "d", 4), true);
  store.putResource("document", "d", { body: {}, version: null, stale: false });
  assert.equal(store.markStale("document", "d", 1), true, "a version that is not known is never taken as new enough");
});

test("a copy that cannot be read is made anew instead of stopping the client", t => {
  const path = join(tempDir(t), "a.sqlite");
  writeFileSync(path, "this is not a database, and long enough to be looked at ".repeat(100));
  const store = new Store(path);
  assert.ok(store.rebuilt); assert.equal(store.position(), null); store.close();
  const newer = new DatabaseSync(path); newer.exec("PRAGMA user_version = 99"); newer.close();
  const again = new Store(path); assert.ok(again.rebuilt); again.close();
});

test("the main process checks every request of a page", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from), opened: string[] = [];
  const handle = requestHandler(app, async url => { opened.push(url); });
  const code = async (name: unknown, input: unknown) => { const reply = await handle(name, input); return reply.ok ? "ok" : reply.error.code; };
  assert.equal(await code("no.such", {}), "INVALID_REQUEST");
  assert.equal(await code("constructor", {}), "INVALID_REQUEST");
  assert.equal(await code("draft.read", { spaceId, key: "a", more: 1 }), "INVALID_REQUEST");
  assert.equal(await code("draft.read", { spaceId: "f".repeat(32), key: "a" }), "SPACE_GONE");
  assert.equal(await code("resource.refresh", { spaceId, ref: { name: "task", id: "../../secrets" } }), "INVALID_REQUEST");
  assert.equal(await code("command.run", { spaceId, command: { type: "role.bootstrap" } }), "INVALID_REQUEST");
  assert.equal(await code("draft.write", { spaceId, key: "a", text: "草稿" }), "ok");
  assert.deepEqual(await handle("draft.read", { spaceId, key: "a" }), { ok: true, value: { text: "草稿" } });
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "http://example.com", "https://user:pass@example.com", "x-apple.systempreferences:"]) assert.equal(await code("external.open", { url }), "INVALID_REQUEST", url);
  assert.equal(await code("external.open", { url: "https://example.com/a" }), "ok");
  assert.deepEqual(opened, ["https://example.com/a"]);
  assert.equal(externalAddress("mailto:a@example.com"), "mailto:a@example.com");
  assert.equal(parseTopic({ kind: "resource", spaceId, ref: { name: "tasks", path: "/x" } }), null);
});

test("the team until seats are in: active roles, the Session that moved last, the board's state", () => {
  const board = (state: string, more: object = {}) => ({ state, current: null, health: { recoveryGate: "open", gateCause: null, providerHeld: false }, ...more }) as never;
  assert.equal(stateOnBoard(board("creating")), "starting");
  assert.equal(stateOnBoard(board("unknown")), "unknown");
  assert.equal(stateOnBoard(board("ready", { current: {}, health: { recoveryGate: "blocked" } })), "blocked");
  assert.equal(stateOnBoard(board("ready", { current: {}, health: { recoveryGate: "retrying" } })), "working");
  const role = (n: number, state = "active") => ({ projectId, id: uuid(n), state, proposal: { title: `角色${n}` } }) as never;
  const session = (n: number, roleId: number, lastProgressAt: string | null, runtimeState = "ready") =>
    ({ key: `owned:${uuid(n)}`, target: { kind: "owned", sessionId: uuid(n) }, runtimeState, lastProgressAt, roles: [{ id: uuid(roleId) }] }) as never;
  const { members } = teamOf([role(1), role(2, "retired"), role(3)], [session(11, 1, "2026-12-01"), session(12, 1, "2026-12-02"), session(13, 1, "2026-12-03", "closed")], []);
  assert.deepEqual(members.map(({ name, sessionId, sessionIds, chat }) => ({ name, sessionId, sessionIds, chat })), [
    { name: "角色1", sessionId: uuid(12), sessionIds: [uuid(12), uuid(11)], chat: { sessionKey: `owned:${uuid(12)}` } },
    { name: "角色3", sessionId: null, sessionIds: [], chat: null },
  ]);
});

test("a chat grows by patches and unchanged entries keep their identity", () => {
  const entry = (id: string, body: string) => ({ kind: "message", role: "assistant", id, body }) as never;
  const before = { data: { title: "", older: "end", outgoing: [], session: null, segments: [{ sessionKey: "s", handover: null, turns: [], entries: [entry("a", "一"), entry("b", "二")] }] }, readAt: null, freshness: "current", error: null } as Snapshot<ChatView>;
  const after = applyChat(before, { kind: "patches", patches: [{ op: "text", sessionKey: "s", entryId: "b", text: "三" }, { op: "entry", sessionKey: "s", entry: entry("c", "四"), before: null }] })!;
  assert.deepEqual(after.data!.segments[0]!.entries.map(item => (item as { body: string }).body), ["一", "二三", "四"]);
  assert.equal(after.data!.segments[0]!.entries[0], before.data!.segments[0]!.entries[0]);
});

test("trying again: 1, 2, 4 seconds, then every 5 while somebody looks and every 30 while nobody does", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let tries = 0, looking = true;
  const link = new Link({ open: async () => { tries += 1; throw new Error("nobody there"); }, position: () => null, heardAt: () => null, onFrame: () => undefined, onView: () => undefined, onRefused: () => undefined,
    random: () => 0.5, longestWaitMs: () => looking ? 5000 : 30_000 });
  const settle = () => new Promise(done => setImmediate(done));
  const waits = async (count: number) => { const found: number[] = []; for (let n = 0; n < count; n += 1) { const before = tries; let waited = 0; for (; tries === before; waited += 500) { t.mock.timers.tick(500); await settle(); } found.push(waited); } return found; };
  link.start(); await settle();
  assert.deepEqual(await waits(5), [1000, 2000, 4000, 5000, 5000]);
  looking = false;
  assert.deepEqual((await waits(3)).slice(1), [30_000, 30_000]);
  link.stop();
});

test("what this identity may do: release, speak, accept; what the service does not say is not known", async () => {
  const me = async (more: object) => await sources.me.read({ read: async () => ({ principal: { actorId: "a", projectIds: [uuid(1)], permissions: ["session"], identityKind: "human", ...more } }) } as unknown as Api, uuid(1), "") as ResourceTypes["me"];
  const buttons = async (more: object) => { const { mayRelease, mayMessage } = await me(more); return { mayRelease, mayMessage }; };
  assert.deepEqual(await buttons({}), { mayRelease: true, mayMessage: true });
  assert.deepEqual(await buttons({ identityKind: "agent", decisions: true }), { mayRelease: true, mayMessage: true });
  for (const other of [{ identityKind: "agent" }, { actorId: "worker-1" }]) assert.deepEqual(await buttons(other), { mayRelease: false, mayMessage: true });
  for (const other of [{ permissions: ["task"] }, { projectIds: [uuid(2)] }]) assert.deepEqual(await buttons(other), { mayRelease: false, mayMessage: false });
  const accept = async (more: object) => { const { actorId, identityKind, mayAccept } = await me({ permissions: ["task"], ...more }); return [actorId, identityKind, mayAccept]; };
  assert.deepEqual(await accept({}), ["a", "human", true]);
  assert.deepEqual(await accept({ identityKind: undefined }), ["a", null, null]);
  assert.deepEqual(await accept({ permissions: ["session"], identityKind: undefined }), ["a", null, false]);
  assert.deepEqual(await accept({ projectIds: [uuid(2)] }), ["a", "human", false]);
});
