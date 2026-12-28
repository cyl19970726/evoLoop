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
import { findSent, over, riseFor, sentFromBox } from "../src/renderer/pages/agent/sentWords";
import { effortSaid, modelName } from "../src/renderer/pages/agent/who";
import { litAmong, offered, rememberedWay, whenBusy, type Busy } from "../src/renderer/pages/agent/ways";
import { inLine, waitLine, placesInLine, wentIn } from "../src/renderer/pages/agent/where";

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

const profile = (more: Record<string, unknown> = {}, revision: Record<string, unknown> = {}) => ({ activeRevisionId: null, activeModel: null, activeReasoningEffort: null, ...more,
  revision: { model: "m-set", reasoningEffort: "high", ...revision } }) as unknown as SessionExecutionProfile;
const running = (model: string, effort: string | null) => ({ activeRevisionId: "r1", activeModel: model, activeReasoningEffort: effort });

test("the model and the effort are one revision's: the one the engine runs, else the one the Session is set to", () => {
  assert.deepEqual(profileOf(profile(running("m-on", "low"))), { model: "m-on", effort: "low" });
  // Never set on the one in use, and a newer one with a high effort waits: what runs thinks by default.
  assert.deepEqual(profileOf(profile(running("m-on", null), { model: "m-new" })), { model: "m-on", effort: null });
  // Nothing confirmed yet.
  assert.deepEqual(profileOf(profile()), { model: "m-set", effort: "high" });
  assert.deepEqual(profileOf(profile({}, { reasoningEffort: undefined })), { model: "m-set", effort: null });
  // A service that names the revision in use but not what is in it.
  assert.deepEqual(profileOf(profile({ activeRevisionId: "r1", activeModel: undefined, activeReasoningEffort: undefined })), { model: "m-set", effort: "high" });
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

test("words went into a running Turn when the record keeps the ID their sender chose, and only then", () => {
  // Just sent: the receipt this client puts in before the record has the words, filled in only for words that went into a running Turn.
  assert.equal(wentIn(input("message:a", 1, { clientId: "a", nativeItemId: null, turnId: null })), true);
  // Read again: the service keeps the native item, under its own ID, with the sender's.
  assert.equal(wentIn(input("native:b", 2, { clientId: "x" })), true);
  // Said while it was idle, which began a Turn; ordinary words; what a Task began a Turn with: the service gives none of them an ID.
  assert.equal(wentIn(input("native:c", 3)), false);
  assert.equal(wentIn(input("message:d", 4, { state: "pending", turnId: null })), false);
  assert.equal(wentIn(input("native:task", 5, { origin: { kind: "run", id: "run" } })), false);
  assert.equal(wentIn(reply("r", 6)), false);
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

test("only what is really waiting stands in the line: not what was read, is being sent, may not have arrived, or was refused", () => {
  const places = placesInLine(view([input("native:read", 1), queued("b", 3)], [out("no", 2, { state: "refused" }), out("going", 2, { state: "sending" }), out("lost", 2, { state: "unconfirmed" }),
    // Drawn above the Turn it begins.
    out("begun", 2), out("c", 4)]), new Set(["op-begun"]));
  assert.deepEqual([...places], [["b", 1], ["c", 2]]);
});

test("the same message both kept by the service and on its way from here is counted once", () => {
  assert.deepEqual([...placesInLine(view([queued("a", 2)], [out("a", 2), out("b", 3)]), new Set())], [["a", 1], ["b", 2]]);
});

test("what cannot be counted is not numbered: where the conversation is read only in part", () => {
  // Nothing read before the first that waits, and there is more above.
  const partly = placesInLine(view([queued("a", 2), queued("b", 3)], [], "more"), new Set());
  assert.deepEqual([...partly], [["a", null], ["b", null]]);
  assert.equal(inLine(partly.get("a")), "排着");
  // Read back past the first that waits: the count holds.
  assert.deepEqual([...placesInLine(view([reply("r", 1), queued("a", 2)], [], "more"), new Set())], [["a", 1]]);
  // More than a page of them: all read, each has its number; read only in part, none does.
  const sixty = Array.from({ length: 60 }, (_, n) => queued(`w${n}`, 2 + n));
  assert.equal(inLine(placesInLine(view([reply("r", 1), ...sixty]), new Set()).get("w59")), "排第 60");
  assert.equal(inLine(placesInLine(view(sixty.slice(10), [], "more"), new Set()).get("w59")), "排着");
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

test("words just sent rise where they first show, and the bubble that takes their place takes the motion up", () => {
  sentFromBox("op-1", "看一下导出", 1_000);
  // On their way, then in the record while still rising.
  const first = findSent({ operationId: "op-1" }, 1_010)!;
  first.drawn = 1_010;
  assert.equal(findSent({ words: "看一下导出", said: new Date(1_020).toISOString() }, 1_100), first);
  // Over: nothing drawn later moves.
  assert.equal(findSent({ words: "看一下导出", said: new Date(1_020).toISOString() }, 1_010 + riseFor), null);
  sentFromBox("op-2", "再跑一遍", 5_000);
  const second = findSent({ operationId: "op-2" }, 5_001)!;
  over(second);
  assert.equal(findSent({ operationId: "op-2" }, 5_002), null);
  // Never drawn, it is forgotten after a moment; an earlier line of the same words is not these.
  sentFromBox("op-3", "再跑一遍", 60_000);
  assert.equal(findSent({ words: "再跑一遍", said: new Date(1_000).toISOString() }, 60_100), null);
  assert.equal(findSent({ operationId: "op-3" }, 64_000), null);
});

/** Longer than the helper waits: the last asking comes some seconds after the first. */
async function upTo(done: () => boolean, limit = 12_000): Promise<void> {
  for (const end = Date.now() + limit; !done();) {
    assert.ok(Date.now() < end, "waited in vain");
    await new Promise(next => setTimeout(next, 50));
  }
}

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
  // Busy and failing all along: a few more askings and no more, and what was known stays.
  answer = { status: 503, body: { code: "UNAVAILABLE", message: "正在重启。" } }; busyFirst = 2; asked = 0; moved();
  await upTo(() => asked >= 6);
  await new Promise(done => setTimeout(done, 700));
  assert.equal(asked, 6, "not asked on and on");
  assert.equal(read.last!.data!.can, false);
});

test("a Turn just beginning is asked about again until words can go in, though nothing is announced", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  // Dispatching, then the Turn has its ID a few seconds later: the service sends no event for that.
  const began = Date.now();
  from.routes = (_method, path) => path !== `/sessions/${sessionId}/direct-input-capability` ? null
    : Date.now() - began < 2_500 ? capability("SESSION_BUSY") : capability("READY_TO_STEER", { available: true, mode: "steer", expectedTurnId: "run" });
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["interjectable"]>(app, spaceId, { name: "interjectable", id: sessionId });
  await read.until(item => item.data !== null);
  assert.deepEqual(read.last!.data, { can: true });
});

test("with nothing known yet, an answer that says neither reads as not known", async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200);
  from.routes = (_method, path) => path === `/sessions/${sessionId}/direct-input-capability` ? capability("SESSION_INPUT_BUSY") : null;
  const spaceId = await signedIn(app, from), read = see<ResourceTypes["interjectable"]>(app, spaceId, { name: "interjectable", id: sessionId });
  await upTo(() => !!read.last?.data);
  assert.deepEqual(read.last!.data, { can: null });
});

test("words that cannot go say why beside their place; a wait for the Turn before says only its place", () => {
  assert.deepEqual(waitLine(1, "PROVIDER_HELD", "模型服务暂停了，它停着"), { said: "排第 1：模型服务暂停了，它停着", unsaid: "" });
  // A reason this client has no words of its own for is read as the service wrote it.
  assert.deepEqual(waitLine(null, "A_NEW_CODE", "上一条命令还没停下来：npm"), { said: "排着：上一条命令还没停下来：npm", unsaid: "" });
  assert.deepEqual(waitLine(2, "SESSION_BUSY", "对方正忙"), { said: "排第 2", unsaid: "对方正忙" });
  assert.deepEqual(waitLine(3, undefined, ""), { said: "排第 3", unsaid: "" });
});
