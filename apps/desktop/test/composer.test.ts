/** The box under a chat: what answers, where words said go, and what the two ways to say something while it is busy send. */
import assert from "node:assert/strict";
import test from "node:test";
import type { SessionExecutionProfile } from "@evoloop/contracts/session-recovery";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { DirectInputCapability } from "@evoloop/contracts/direct-input";
import type { ChatSegment, ChatView, OutgoingMessage } from "../src/shared/bridge";
import type { ResourceTypes } from "../src/shared/resources";
import { minute, uuid } from "./fixture/service";
import { client, see, service, signedIn, tempDir } from "./fixture/setup";
import { canInterject, profileOf } from "../src/main/resources";
import { effortSaid, modelName } from "../src/renderer/pages/agent/who";
import { litAmong, offered, rememberedWay, whenBusy, type Busy } from "../src/renderer/pages/agent/ways";
import { inLine, interjected, placesInLine } from "../src/renderer/pages/agent/where";

// ---- Who answers ----------------------------------------------------------------------------------------------------------------------

test("how hard it thinks is one of six words; never set reads 默认, and a word not known is shown as written", () => {
  assert.deepEqual(["minimal", "low", "medium", "high", "xhigh", "max"].map(level => effortSaid(level)),
    [{ word: "最低", bars: 1 }, { word: "低", bars: 1 }, { word: "中", bars: 2 }, { word: "高", bars: 3 }, { word: "很高", bars: 4 }, { word: "最高", bars: 4 }]);
  assert.deepEqual(effortSaid(null), { word: "默认", bars: null });
  assert.deepEqual(effortSaid("ultra"), { word: "ultra", bars: null });
  // A word that happens to name something every object has is still just a word.
  assert.deepEqual(effortSaid("constructor"), { word: "constructor", bars: null });
});

test("a model is called what the new-session page calls it, and by its ID where that does not know it", () => {
  const known = [{ model: "m-1", name: "示例型号 大", runtime: "codex" as const }, { model: "m-1", name: "示例型号 丙", runtime: "claude" as const }];
  assert.equal(modelName("m-1", "codex", known), "示例型号 大");
  assert.equal(modelName("m-1", "claude", known), "示例型号 丙");
  assert.equal(modelName("m-1", undefined, known), "示例型号 大");
  assert.equal(modelName("m-9", "codex", known), "m-9");
  assert.equal(modelName("m-1", "codex", undefined), "m-1");
  assert.equal(modelName(null, "codex", known), null);
});

const profile = (more: Record<string, unknown> = {}, revision: Record<string, unknown> = {}) => ({ activeRevisionId: null, ...more,
  revision: { model: "m-set", reasoningEffort: "high", ...revision } }) as unknown as SessionExecutionProfile;

test("the model and the effort are what the engine last confirmed, else what the Session is set to", () => {
  assert.deepEqual(profileOf(profile({ activeModel: "m-on", activeReasoningEffort: "low" })), { model: "m-on", effort: "low" });
  assert.deepEqual(profileOf(profile()), { model: "m-set", effort: "high" });
  assert.deepEqual(profileOf(profile({ activeModel: null, activeReasoningEffort: null }, { reasoningEffort: undefined })), { model: "m-set", effort: null });
  assert.equal(profileOf(null), undefined);
  assert.equal(profileOf(undefined), undefined);
});

// ---- Whether it takes words into the running Turn ------------------------------------------------------------------------------------

const able = (more: Partial<DirectInputCapability>) => ({ available: false, mode: null, expectedTurnId: null, reasonCode: "READY", observedAt: "", ...more }) as DirectInputCapability;

test("only an input that can be steered counts as going in; the four refusals say no; anything else says neither", () => {
  assert.equal(canInterject(able({ available: true, mode: "steer" })), true);
  for (const reasonCode of ["NATIVE_STEER_UNAVAILABLE", "DIRECT_STEER_DISABLED", "DIRECT_GRANT_MISSING", "TURN_STOPPING"]) assert.equal(canInterject(able({ reasonCode })), false, reasonCode);
  assert.equal(canInterject(able({ available: true, mode: "start" })), null, "idle: words would begin a Turn");
  for (const reasonCode of ["SESSION_INPUT_BUSY", "NATIVE_UNAVAILABLE", "A_NEW_CODE"]) assert.equal(canInterject(able({ reasonCode })), null, reasonCode);
});

// ---- The two ways ------------------------------------------------------------------------------------------------------------------------

const busy = (more: Partial<Busy> = {}): Busy => ({ busy: true, held: false, stopping: false, can: true, ...more });

test("two ways only while it is busy and takes words in; one while it does not, is stopping, or is not yet known to", () => {
  assert.deepEqual(offered(busy()), ["interject", "queue"]);
  for (const only of [busy({ can: false }), busy({ can: null }), busy({ stopping: true })]) assert.deepEqual(offered(only), ["queue"]);
  assert.deepEqual(offered(busy({ busy: false })), []);
  assert.deepEqual(offered(busy({ held: true })), []);
});

test("Enter sends the lit one, ⌘Enter the other this once, and both go straight out while it is idle", () => {
  assert.equal(whenBusy(busy(), "interject", false), "interject");
  assert.equal(whenBusy(busy(), "interject", true), "queue");
  assert.equal(whenBusy(busy(), "queue", false), "queue");
  assert.equal(whenBusy(busy(), "queue", true), "interject");
  assert.equal(whenBusy(busy({ busy: false }), "queue", true), "interject");
  assert.equal(whenBusy(busy({ busy: false }), "queue", false), "interject");
  // Held by a stop, everything waits.
  assert.equal(whenBusy(busy({ held: true }), "interject", false), "queue");
  assert.equal(whenBusy(busy({ busy: false, held: true }), "interject", true), "queue");
});

test("where only one way is offered it takes the words, and what the person chose is not lost", () => {
  for (const state of [busy({ can: false }), busy({ can: null }), busy({ stopping: true })]) {
    assert.equal(litAmong(offered(state), "interject"), "queue");
    assert.equal(whenBusy(state, "interject", false), "queue");
    assert.equal(whenBusy(state, "interject", true), "queue");
  }
});

test("never chosen, words go into the running Turn", () => {
  assert.equal(rememberedWay(null), "interject");
  assert.equal(rememberedWay("garbage"), "interject");
  assert.equal(rememberedWay("interject"), "interject");
  assert.equal(rememberedWay("queue"), "queue");
});

// ---- Where the words went -----------------------------------------------------------------------------------------------------------------

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const input = (id: string, second: number, more: Record<string, unknown> = {}) => ({ id, kind: "message", role: "input", turnId: "t1", clientId: null, nativeItemId: id, state: "completed", occurredAt: at(second), ...more }) as unknown as WorkspaceEntry;
const reply = (id: string, second: number, turnId = "t1") => ({ id, kind: "message", role: "assistant", turnId, occurredAt: at(second) }) as unknown as WorkspaceEntry;
const stretch = (entries: WorkspaceEntry[]) => [{ sessionKey: "owned:s1", handover: null, entries, turns: [] }] as unknown as ChatSegment[];

test("words went into the running Turn when they carry their sender's ID and the Turn had already begun", () => {
  // Read back from the record: the service keeps the native item, under its own ID, with the client ID the sender chose.
  assert.deepEqual([...interjected(stretch([input("native:a", 1), reply("r", 2), input("native:b", 3, { clientId: "x" })]))], ["native:b"]);
  // A Turn a Task began, then words from the person.
  assert.deepEqual([...interjected(stretch([input("native:task", 1, { origin: { kind: "run", id: "run" } }), input("message:x", 3, { clientId: "x", nativeItemId: "in" })]))], ["message:x"]);
  // Words that began a Turn carry an ID too: nothing came before them in it.
  assert.deepEqual([...interjected(stretch([input("native:a", 1, { clientId: "a" })]))], []);
  assert.deepEqual([...interjected(stretch([input("message:a", 1, { clientId: "a", nativeItemId: "n" }), reply("r", 2)]))], []);
  // Another Turn's entries before them do not count.
  assert.deepEqual([...interjected(stretch([reply("r", 1, "t0"), input("native:a", 2, { clientId: "a" })]))], []);
  // An ID that is not the message's own says nothing.
  assert.deepEqual([...interjected(stretch([reply("r", 1), input("message:a", 2, { clientId: "other" })]))], []);
  // Words with no ID, or in no Turn.
  assert.deepEqual([...interjected(stretch([reply("r", 1), input("native:a", 2)]))], []);
  assert.deepEqual([...interjected(stretch([reply("r", 1), input("native:a", 2, { clientId: "a", turnId: null })]))], []);
});

test("the receipt, put in before the record has the words, is taken at its word", () => {
  // Only words that went into a running Turn are given a client ID there (main/outbox.ts), with or without the Turn's ID.
  assert.deepEqual([...interjected(stretch([input("message:a", 2, { clientId: "a", nativeItemId: null, turnId: null })]))], ["message:a"]);
  assert.deepEqual([...interjected(stretch([input("message:a", 2, { clientId: "a", nativeItemId: null })]))], ["message:a"]);
});

// ---- The line ----------------------------------------------------------------------------------------------------------------------------

const out = (messageId: string, second: number, more: Partial<OutgoingMessage> = {}): OutgoingMessage =>
  ({ operationId: `op-${messageId}`, messageId, content: messageId, createdAt: at(second), state: "waiting", error: null, ...more });
const view = (entries: WorkspaceEntry[], outgoing: OutgoingMessage[] = [], older: ChatView["older"] = "end") => ({ segments: stretch(entries), outgoing, older });
const queued = (id: string, second: number) => input(`message:${id}`, second, { state: "pending", turnId: null, nativeItemId: null });

test("a message's place in line counts what anybody sent before it and nobody has read", () => {
  const places = placesInLine(view([reply("r", 1), queued("a", 2), queued("b", 4)], [out("mine", 3), out("later", 5)]), new Set());
  assert.deepEqual([...places], [["a", 1], ["mine", 2], ["b", 3], ["later", 4]]);
  assert.equal(inLine(places.get("mine")), "排第 2");
});

test("what was read, refused, or is being read stands in no line", () => {
  const places = placesInLine(view([input("native:read", 1), queued("b", 3)], [out("no", 2, { state: "refused" }), out("begun", 2, { state: "sending" }), out("c", 4, { state: "sending" })]), new Set(["op-begun"]));
  assert.deepEqual([...places], [["b", 1], ["c", 2]]);
});

test("the same message both kept by the service and on its way from here is counted once", () => {
  assert.deepEqual([...placesInLine(view([queued("a", 2)], [out("a", 2), out("b", 3)]), new Set())], [["a", 1], ["b", 2]]);
});

test("what cannot be counted is not numbered: read only in part, or behind words that may never have arrived", () => {
  // Nothing read before the first that waits, and there is more above.
  const partly = placesInLine(view([queued("a", 2), queued("b", 3)], [], "more"), new Set());
  assert.deepEqual([...partly], [["a", null], ["b", null]]);
  assert.equal(inLine(partly.get("a")), "排着");
  // Read back past the first that waits: the count holds.
  assert.deepEqual([...placesInLine(view([reply("r", 1), queued("a", 2)], [], "more"), new Set())], [["a", 1]]);
  // One that nobody knows about: what comes after it is not numbered, what came before still is.
  assert.deepEqual([...placesInLine(view([queued("a", 2)], [out("u", 3, { state: "unconfirmed" }), out("c", 4)]), new Set())], [["a", 1], ["u", null], ["c", null]]);
});

// ---- Read from the service -------------------------------------------------------------------------------------------------------------

test("the model and effort of a Session come with why it is held, from the one reading of its recovery", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  from.routes = (_method, path) => path === `/runtime/sessions/${sessionId}/recovery`
    ? { status: 200, body: { gate: null, executionProfile: { activeRevisionId: "r", activeModel: "m-on", activeReasoningEffort: "high", revision: { model: "m-set", reasoningEffort: "low" } } } } : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["recovery"]>(app, spaceId, { name: "recovery", id: sessionId });
  await read.until(item => !!item.data);
  assert.deepEqual(read.last!.data!.profile, { model: "m-on", effort: "high" });
});

const capability = (reasonCode: string, more: object = {}) => ({ status: 200, body: { available: false, mode: null, expectedTurnId: null, reasonCode, observedAt: minute(1), ...more } });

test("whether words can go in is asked again for what says neither, and an answer that says neither keeps what was known", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  let answer: ReturnType<typeof capability> | { status: number; body: object } = capability("READY", { available: true, mode: "steer", expectedTurnId: "run" }), asked = 0, busyFirst = 0;
  from.routes = (_method, path) => path !== `/sessions/${sessionId}/direct-input-capability` ? null : (asked += 1, busyFirst-- > 0 ? capability("SESSION_INPUT_BUSY") : answer);
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["interjectable"]>(app, spaceId, { name: "interjectable", id: sessionId });
  await read.until(item => item.data?.can === true);
  const moved = () => from.emit({ kind: "session.state", sessionId, seatId: null, state: "working" } as never);
  // Busy for a moment, then a plain no.
  answer = capability("DIRECT_STEER_DISABLED"); busyFirst = 2; asked = 0; moved();
  await read.until(item => item.data?.can === false);
  assert.equal(asked, 3);
  // Busy all along: three askings, and what was known stays.
  answer = capability("SESSION_INPUT_BUSY"); busyFirst = 0; asked = 0; moved();
  await read.until(() => asked >= 3);
  await new Promise(done => setTimeout(done, 700));
  assert.equal(asked, 3, "not asked on and on");
  assert.equal(read.last!.data!.can, false);
  // A service that fails to answer keeps it too.
  answer = { status: 503, body: { code: "UNAVAILABLE", message: "正在重启。" } }; asked = 0; moved();
  await read.until(() => asked >= 3);
  await new Promise(done => setTimeout(done, 700));
  assert.equal(read.last!.data!.can, false);
});

test("with nothing known yet, an answer that says neither reads as not known", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  from.routes = (_method, path) => path === `/sessions/${sessionId}/direct-input-capability` ? capability("SESSION_INPUT_BUSY") : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["interjectable"]>(app, spaceId, { name: "interjectable", id: sessionId });
  await read.until(item => item.data !== null);
  assert.deepEqual(read.last!.data, { can: null });
});
