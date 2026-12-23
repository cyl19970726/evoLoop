import { seatOutcome } from "../src/main/seat-send";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { SessionKey } from "@evoloop/contracts/session-work";
import { requestHandler } from "../src/main/requests";
import { answer, minute, projectId, step, turn, uuid, type FakeService } from "./fixture/service";
import { client, seeChat, service, signedIn, tempDir } from "./fixture/setup";
import { SeatChats, seatTargetKey } from "../src/main/seat-chat";
import type { ChatPush, ChatView, OutgoingMessage, Snapshot } from "../src/shared/bridge";
import { applyChat } from "../src/shared/chat";
import type { ResourceTypes } from "../src/shared/resources";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 8, minute)).toISOString();
const said = (id: string, minute: number, body: string) => ({ id: `message:${id}`, kind: "message", role: "input", body, turnId: `turn-${id}`, occurredAt: at(minute), clientId: null, origin: { kind: "message", id } }) as never;
const read = <T>(data: T): Snapshot<T> => ({ data, readAt: at(59), freshness: "current", error: null });

/** A seat that one Session holds until 08:10 and another after it. */
function world() {
  const sessions = new Map<SessionKey, { view: ChatView; listeners: Set<(push: ChatPush) => void> }>();
  const room = (key: SessionKey) => {
    let found = sessions.get(key);
    if (!found) sessions.set(key, found = { view: { title: key, segments: [{ sessionKey: key, handover: null, entries: [], turns: [] }], older: "end", outgoing: [], session: null }, listeners: new Set() });
    return found;
  };
  const seatListeners: Array<(snapshot: Snapshot<ResourceTypes["seat"]>) => void> = [];
  const outgoing: OutgoingMessage[] = [], shown: string[] = [], asked: string[] = [], unread = new Set<string>(), refused = new Set<string>(), held = new Set<string>();
  const gone = new Map<string, Snapshot<ChatView>["freshness"]>();
  const reading = (key: SessionKey): Snapshot<ChatView> => gone.has(key) ? { data: null, readAt: null, freshness: gone.get(key)!, error: gone.get(key) === "failed" ? { code: "FORBIDDEN", message: "不能读这个会话。" } : null }
    : refused.has(key) ? { data: room(key).view, readAt: null, freshness: "failed", error: { code: "FORBIDDEN", message: "不能读这个会话。" } }
    : unread.has(key) ? { data: null, readAt: null, freshness: "checking", error: null } : read(room(key).view);
  const tell = (key: SessionKey) => { for (const listener of room(key).listeners) listener({ kind: "snapshot", snapshot: reading(key) }); };
  let seat: ResourceTypes["seat"] | null = null;
  /** What a reading of older stretches answers; thrown when it is an error. */
  let earlier: unknown = new Error("nothing older");
  const chats = new SeatChats({
    api: { read: async () => { if (earlier instanceof Error) throw earlier; return earlier; } } as never, projectId: "p",
    chats: { watch: (key, listener) => { const found = room(key as SessionKey); found.listeners.add(listener); listener({ kind: "snapshot", snapshot: reading(key as SessionKey) }); return () => { found.listeners.delete(listener); }; }, older: key => { asked.push(key); }, away: (key, who, on) => { if (on) held.add(`${who} ${key}`); else held.delete(`${who} ${key}`); } },
    watchSeat: (_id, listener) => { seatListeners.push(listener); if (seat) listener(read(seat)); return () => undefined; },
    outgoing: target => target === seatTargetKey("seat-1") ? outgoing : [],
    refresh: () => undefined, me: "项目所有者", opened: () => undefined, seatRead: () => undefined,
    shown: (_target, ids) => shown.push(...ids),
  });
  const segment = (seq: number, sessionKey: SessionKey, from: string | null, to: string | null, fromSessionKey: SessionKey | null) =>
    ({ seq, sessionKey, from, to, againFrom: null as string | null, handover: fromSessionKey ? { at: from!, by: "统筹", reason: "换一个会话接着做", fromSessionKey, toSessionKey: sessionKey, transfers: [], missingGrants: [] } : null });
  let pushed: Snapshot<ChatView> | undefined;
  return {
    /** Refused, with words still on their way to it: there is a view, and nothing was ever read. */
    refusedWithWords: (key: SessionKey) => { room(key).view = { ...room(key).view, outgoing: [{ operationId: "o", messageId: "o", content: "还没落定", createdAt: minute(1), state: "unconfirmed", error: null }] }; refused.add(key); tell(key); },
    /** The newer part was read; the older one is refused. */
    halfGone: (key: SessionKey) => { const found = room(key); found.view = { ...found.view, older: "end", segments: [{ ...found.view.segments[0]!, unreadable: true }] }; tell(key); },
    chats, outgoing, shown, asked, pushed: () => pushed!.data!, kept: () => [...held].map(item => item.split(" ")[1]!).sort(),
    unread: (key: SessionKey) => { unread.add(key); },
    /** Nothing of this Session can be had: refused, or not on this computer while offline. */
    lost: (key: SessionKey, freshness: "failed" | "saved") => { gone.set(key, freshness); tell(key); },
    /** What the Session's chat now holds, in place of what it held. */
    put: (key: SessionKey, entries: never[], older: ChatView["older"] = "end") => { const found = room(key); unread.delete(key); found.view = { ...found.view, older, segments: [{ ...found.view.segments[0]!, entries }] }; tell(key); },
    /** The stretches as the service would give them, newest first. */
    held: (segments: ReturnType<typeof segment>[]) => {
      seat = { detail: { seat: { seatId: "seat-1", name: "小开", current: { sessionId: "x" } }, segments, olderSeq: null } as never, held: [], unconfirmed: [] };
      for (const listener of seatListeners) listener(read(seat));
    },
    segment,
    /** The Session has more above than what was read of it. */
    cut: (key: SessionKey) => { room(key).view = { ...room(key).view, older: "more" }; },
    earlier: (answer: unknown) => { earlier = answer; },
    olderSeq: (olderSeq: number) => { seat = { ...seat!, detail: { ...seat!.detail, olderSeq } }; for (const listener of seatListeners) listener(read(seat)); },
    turns: (key: SessionKey, turns: unknown[]) => { const found = room(key); found.view = { ...found.view, segments: [{ ...found.view.segments[0]!, turns: turns as never }] }; },
    stream: (key: SessionKey, entry: never) => {
      const found = room(key);
      found.view = { ...found.view, segments: [{ ...found.view.segments[0]!, entries: [...found.view.segments[0]!.entries, entry] }] };
      for (const listener of found.listeners) listener({ kind: "patches", patches: [{ op: "entry", sessionKey: key, entry, before: null }] });
    },
    watch: () => chats.watch("seat-1", push => { pushed = applyChat(pushed, push); }),
    hold: (moved: boolean, held: ResourceTypes["seat"]["held"] = []) => {
      const segments = moved ? [segment(2, "owned:new", at(10), null, "owned:old"), segment(1, "owned:old", null, at(10), null)] : [segment(1, "owned:old", null, null, null)];
      seat = { detail: { seat: { seatId: "seat-1", name: "小开", current: { sessionId: moved ? "new" : "old" } }, segments, olderSeq: null } as never, held, unconfirmed: [] };
      for (const listener of seatListeners) listener(read(seat));
    },
    say: (key: SessionKey, entries: never[]) => {
      const found = room(key);
      found.view = { ...found.view, segments: [{ ...found.view.segments[0]!, entries: [...found.view.segments[0]!.entries, ...entries] }] };
      for (const listener of found.listeners) listener({ kind: "snapshot", snapshot: read(found.view) });
    },
  };
}
const lines = (view: ChatView) => view.segments.map(segment => ({ session: segment.sessionKey, line: segment.handover?.reason ?? null, words: segment.entries.map(entry => "body" in entry ? entry.body : "") }));

test("the chat stays one chat when the seat changes its main Session: each stretch keeps its own words and a line stands between them", () => {
  const w = world();
  w.say("owned:old", [said("1", 1, "先做这个")]);
  w.hold(false);
  w.watch();
  assert.deepEqual(lines(w.pushed()), [{ session: "owned:old", line: null, words: ["先做这个"] }]);
  // What the old Session hears after it gave the seat up is not the seat's.
  w.say("owned:old", [said("2", 12, "别的事")]);
  w.say("owned:new", [said("0", 9, "接手以前的话"), said("3", 11, "接着做")]);
  w.hold(true);
  assert.deepEqual(lines(w.pushed()), [{ session: "owned:old", line: null, words: ["先做这个"] }, { session: "owned:new", line: "换一个会话接着做", words: ["接着做"] }]);
  assert.equal(w.pushed().title, "小开");
});

test("words waiting at the seat show once, with the service's reason, and go when a Session has them", () => {
  const w = world();
  w.hold(false, [{ messageId: "m1", content: "等会儿做", createdAt: at(2), held: { code: "SEAT_HELD", reason: "接手的会话还没开始。" }, unconfirmed: null } as never]);
  w.watch();
  assert.deepEqual(w.pushed().outgoing.map(item => [item.content, item.state, item.error?.message]), [["等会儿做", "waiting", "接手的会话还没开始。"]]);
  w.outgoing.push({ operationId: "o1", messageId: "m1", content: "等会儿做", createdAt: at(2), state: "waiting", error: null });
  w.chats.changed(seatTargetKey("seat-1"));
  assert.equal(w.pushed().outgoing.length, 1);
  w.say("owned:old", [said("m1", 3, "等会儿做")]);
  assert.deepEqual(w.pushed().outgoing, []);
  assert.deepEqual(w.shown, ["m1"]);
});

test("a seat that goes back to an earlier Session has two stretches of it, and new words are written into the later one only", () => {
  const w = world();
  w.say("owned:old", [said("1", 1, "第一段")]);
  w.say("owned:new", [said("2", 11, "换过去的")]);
  w.say("owned:old", [said("3", 21, "又换回来")]);
  w.held([w.segment(3, "owned:old", at(20), null, "owned:new"), w.segment(2, "owned:new", at(10), at(20), "owned:old"), w.segment(1, "owned:old", null, at(10), null)]);
  w.watch();
  w.stream("owned:old", said("4", 22, "新来的一句"));
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [["第一段"], ["换过去的"], ["又换回来", "新来的一句"]]);
});

test("words moved to the next Session under another ID are not shown in the one they left", () => {
  const w = world();
  w.say("owned:old", [said("m1", 9, "排着的话")]);
  w.say("owned:new", [said("m2", 10, "排着的话")]);
  const next = w.segment(2, "owned:new", at(10), null, "owned:old");
  next.handover!.transfers = [{ fromMessageId: "m1", toMessageId: "m2", leftReason: null }] as never;
  w.held([next, w.segment(1, "owned:old", null, at(10), null)]);
  w.watch();
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [[], ["排着的话"]]);
});

test("the line where a Session took over is not drawn before what comes right after it has been read", () => {
  const w = world();
  w.cut("owned:new");
  // The entry is older than the change, its Turn began after it: the stretch goes further up than what is here.
  w.say("owned:new", [{ ...(said("late", 9, "读到的最早一句") as object), turnId: "t" } as never]);
  w.say("owned:new", [said("m2", 20, "后面的话")]);
  w.turns("owned:new", [{ id: "t", startedAt: at(11) }]);
  w.hold(true);
  w.watch();
  assert.deepEqual(lines(w.pushed()).map(item => [item.session, item.line]), [["owned:new", null]]);
  assert.equal(w.pushed().older, "more");
  w.say("owned:new", [said("m0", 8, "换之前的")]);
  assert.equal(w.pushed().segments.at(-1)!.handover?.reason, "换一个会话接着做");
});

test("older stretches that cannot be read are said to have failed, and can be asked for again", async () => {
  const w = world();
  w.say("owned:new", [said("m2", 20, "现在的话")]);
  w.say("owned:old", [said("m1", 5, "早先的话")]);
  w.held([w.segment(2, "owned:new", at(10), null, "owned:old")]);
  w.olderSeq(2);
  w.watch();
  assert.equal(w.pushed().older, "more");
  w.chats.older("seat-1");
  await new Promise(done => setImmediate(done));
  assert.equal(w.pushed().older, "failed");
  w.earlier({ segments: [w.segment(1, "owned:old", null, at(10), null)], olderSeq: null });
  w.chats.older("seat-1");
  await new Promise(done => setImmediate(done));
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [["早先的话"], ["现在的话"]]);
  assert.equal(w.pushed().older, "end");
});

test("words said right after the change stay, though their Turn reports its start to the second only", () => {
  const w = world(), changed = "2026-01-01T08:10:00.500Z";
  const turnOf = { id: "turn-9", state: "completed", startedAt: at(5), sentAt: "2026-01-01T08:10:00.700Z", completedAt: at(11), origin: null };
  w.say("owned:new", [{ ...(said("9", 10, "紧接着说的") as object), sentAt: turnOf.sentAt } as never, { id: "native:a", kind: "message", role: "assistant", body: "紧接着的回复", turnId: "turn-9", occurredAt: null, origin: null } as never]);
  w.turns("owned:new", [turnOf as never]);
  w.held([w.segment(2, "owned:new", changed, null, "owned:old"), w.segment(1, "owned:old", null, changed, null)]);
  w.watch();
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [[], ["紧接着说的", "紧接着的回复"]]);
});

test("what the Session of the seat is pushing now is shown, though it has no sending time yet", () => {
  const w = world();
  w.turns("owned:new", [{ id: "turn-early", state: "running", startedAt: at(5), completedAt: null, origin: null } as never]);
  w.held([w.segment(2, "owned:new", at(10), null, "owned:old"), w.segment(1, "owned:old", null, at(10), null)]);
  w.watch();
  // Said into a Turn that had begun before the seat came to this Session.
  w.stream("owned:new", { id: "native:b", kind: "message", role: "assistant", body: "正在写", turnId: "turn-early", occurredAt: at(5), freshness: "live", origin: null } as never);
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [[], ["正在写"]]);
});

const ran = (id: string, turnId: string, minute: number, body: string, more: object = {}) => ({ id: `native:${id}`, nativeItemId: id, kind: "message", role: "assistant", body, turnId, occurredAt: at(minute), origin: null, state: "completed", freshness: "persisted", ...more }) as never;
const done = (id: string, minute: number) => ({ id, state: "completed", startedAt: at(minute), completedAt: at(minute), origin: null }) as never;

test("work that ended long ago stays in its stretch, though the service still sends it as live", () => {
  const w = world();
  w.turns("owned:a", [done("early", 5)]);
  w.say("owned:a", [ran("e", "early", 5, "第一任做的", { freshness: "live" })]);
  w.say("owned:b", [ran("m", "mid", 15, "中间那位做的")]);
  w.held([w.segment(3, "owned:a", at(20), null, "owned:b"), w.segment(2, "owned:b", at(10), at(20), "owned:a"), w.segment(1, "owned:a", null, at(10), null)]);
  w.watch();
  w.chats.older("seat-1");
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [["第一任做的"], ["中间那位做的"], []]);
});

test("after two changes of Session nothing of the stretch in the middle is skipped on the way up", () => {
  const w = world();
  w.unread("owned:b");
  w.say("owned:c", [ran("c", "tc", 25, "现在")]);
  w.say("owned:a", [ran("a", "ta", 5, "最早")]);
  w.held([w.segment(3, "owned:c", at(20), null, "owned:b"), w.segment(2, "owned:b", at(10), at(20), "owned:a"), w.segment(1, "owned:a", null, at(10), null)]);
  w.watch();
  w.chats.older("seat-1");
  // The middle one has not been read: nothing older than it may be put under it.
  assert.deepEqual(w.pushed().segments.map(segment => segment.sessionKey), ["owned:b", "owned:c"]);
  w.chats.older("seat-1");
  assert.deepEqual(w.pushed().segments.map(segment => segment.sessionKey), ["owned:b", "owned:c"]);
  w.put("owned:b", [ran("b2", "tb", 15, "中间的后半")], "more");
  assert.deepEqual(w.pushed().segments.map(segment => segment.sessionKey), ["owned:b", "owned:c"]);
  w.chats.older("seat-1");
  assert.deepEqual(w.asked, ["owned:b"]);
  w.put("owned:b", [ran("b0", "tb0", 8, "接手前"), ran("b1", "tb", 12, "中间的前半"), ran("b2", "tb", 15, "中间的后半")], "more");
  w.chats.older("seat-1");
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [["最早"], ["中间的前半", "中间的后半"], ["现在"]]);
  // Its chat let go of what was above and holds only the end again: the older stretch is not drawn under that.
  w.put("owned:b", [ran("b2", "tb", 15, "中间的后半")], "more");
  assert.deepEqual(w.pushed().segments.map(segment => segment.sessionKey), ["owned:b", "owned:c"]);
  w.chats.older("seat-1");
  assert.equal(w.asked.at(-1), "owned:b");
});

test("a batch with nothing of this stretch in it is read past: more is asked until something shows", async () => {
  const w = world();
  w.say("owned:c", [ran("c", "tc", 25, "现在")]);
  w.put("owned:b", [ran("x", "tx", 40, "离任以后的别的活")], "more");
  w.held([w.segment(2, "owned:c", at(20), null, "owned:b"), w.segment(1, "owned:b", at(10), at(20), null)]);
  w.watch();
  w.chats.older("seat-1");
  await new Promise(done => setImmediate(done));
  assert.deepEqual(w.asked, ["owned:b"]);
  w.put("owned:b", [ran("w", "tw", 30, "更早一点的别的活"), ran("x", "tx", 40, "离任以后的别的活")], "more");
  await new Promise(done => setImmediate(done));
  assert.deepEqual(w.asked, ["owned:b", "owned:b"]);
  w.put("owned:b", [ran("b", "tb", 15, "这一任的话"), ran("w", "tw", 30, "更早一点的别的活")], "more");
  await new Promise(done => setImmediate(done));
  assert.deepEqual(w.asked, ["owned:b", "owned:b"]);
});

test("ten readings with nothing of the stretch in them, and the reading stops until it is asked for again", async () => {
  const w = world(), other = (n: number) => ran(`o${n}`, `to${n}`, 30, "离任以后的别的活");
  const batch = (count: number) => w.put("owned:b", Array.from({ length: count }, (_, n) => other(count - n)), "more");
  w.say("owned:c", [ran("c", "tc", 25, "现在")]);
  batch(1);
  w.held([w.segment(2, "owned:c", at(20), null, "owned:b"), w.segment(1, "owned:b", at(10), at(20), null)]);
  w.watch();
  w.chats.older("seat-1");
  for (let n = 2; n <= 14; n += 1) {
    batch(n);
    await new Promise(done => setImmediate(done));
    // The page, seeing that there is more, asks as well: that does not start the count again.
    if (w.pushed().older === "more") w.chats.older("seat-1");
  }
  assert.equal(w.pushed().older, "paused");
  const asked = w.asked.length;
  assert.ok(asked >= 10 && asked <= 14, `asked ${asked} times`);
  batch(15);
  await new Promise(done => setImmediate(done));
  assert.equal(w.asked.length, asked, "nothing is read while paused");
  w.chats.older("seat-1");
  assert.equal(w.asked.length, asked + 1);
  assert.equal(w.pushed().older, "more");
});

test("a stretch that cannot be had says so and the ones above it are still reached; offline is not a reading", () => {
  const w = world();
  w.say("owned:c", [ran("c", "tc", 25, "现在")]);
  w.say("owned:a", [ran("a", "ta", 5, "最早")]);
  w.lost("owned:b", "saved");
  w.held([w.segment(3, "owned:c", at(20), null, "owned:b"), w.segment(2, "owned:b", at(10), at(20), "owned:a"), w.segment(1, "owned:a", null, at(10), null)]);
  w.watch();
  w.chats.older("seat-1");
  assert.notEqual(w.pushed().older, "loading", "offline: nothing is being read");
  w.lost("owned:b", "failed");
  w.chats.older("seat-1");
  assert.deepEqual(w.pushed().segments.map(segment => [segment.sessionKey, !!segment.unreadable, segment.entries.length]), [["owned:a", false, 1], ["owned:b", true, 0], ["owned:c", false, 1]]);
});

for (const [name, lose] of [["refused while words are still on their way to it", "refusedWithWords"], ["read in part, the older part refused", "halfGone"]] as const) {
  test(`a stretch ${name}: the line says it cannot be read and the ones above are reached`, () => {
    const w = world();
    w.say("owned:c", [ran("c", "tc", 25, "现在")]);
    w.say("owned:b", lose === "halfGone" ? [ran("b", "tb", 15, "后半段")] : []);
    w.say("owned:a", [ran("a", "ta", 5, "最早")]);
    w[lose]("owned:b");
    w.held([w.segment(3, "owned:c", at(20), null, "owned:b"), w.segment(2, "owned:b", at(10), at(20), "owned:a"), w.segment(1, "owned:a", null, at(10), null)]);
    w.watch();
    w.chats.older("seat-1");
    assert.deepEqual(w.pushed().segments.map(segment => [segment.sessionKey, !!segment.unreadable, segment.entries.length]), [["owned:a", false, 1], ["owned:b", true, lose === "halfGone" ? 1 : 0], ["owned:c", false, 1]]);
  });
}

test("away from the end of a seat's chat: every Session it follows keeps all of it, the ones revealed later too", () => {
  const w = world();
  w.say("owned:c", [ran("c", "tc", 25, "现在")]);
  w.say("owned:b", [ran("b", "tb", 15, "中间")]);
  w.say("owned:a", [ran("a", "ta", 5, "最早")]);
  w.held([w.segment(3, "owned:c", at(20), null, "owned:b"), w.segment(2, "owned:b", at(10), at(20), "owned:a"), w.segment(1, "owned:a", null, at(10), null)]);
  const leave = w.watch();
  w.chats.away("seat-1", true);
  w.chats.older("seat-1");
  assert.deepEqual(w.kept(), ["owned:a", "owned:b", "owned:c"]);
  w.chats.away("seat-1", false);
  assert.deepEqual(w.kept(), []);
  w.chats.away("seat-1", true);
  leave();
  assert.deepEqual(w.kept(), [], "nobody is looking any more");
});

test("a change in a seat's chat travels as what changed, and adds up to the same chat for everybody looking", () => {
  const w = world();
  w.say("owned:old", Array.from({ length: 50 }, (_, n) => said(`a${n}`, 1, `旧的 ${n}`)));
  w.say("owned:new", [said("b", 11, "新的")]);
  w.hold(true);
  const pushes: ChatPush[] = [];
  let mine: Snapshot<ChatView> | undefined, theirs: Snapshot<ChatView> | undefined;
  w.chats.watch("seat-1", push => { pushes.push(push); mine = applyChat(mine, push); });
  const first = mine!.data!.segments[0]!.entries[0];
  pushes.length = 0;
  const sent = () => pushes.map(push => push.kind === "patches" ? push.patches.map(patch => patch.op).join(",") : push.kind).join(" ");

  w.outgoing.push({ operationId: "o1", messageId: "m1", content: "等会儿做", createdAt: at(30), state: "waiting", error: null });
  w.chats.changed(seatTargetKey("seat-1"));
  assert.equal(sent(), "view");
  w.say("owned:new", [said("c", 31, "又一句")]);
  assert.equal(sent(), "view entry");
  w.chats.changed();
  assert.equal(sent(), "view entry", "nothing changed: nothing is sent");
  assert.equal(mine!.data!.segments[0]!.entries[0], first, "what did not change keeps its identity");

  w.chats.watch("seat-1", push => { theirs = applyChat(theirs, push); });
  w.say("owned:new", [said("d", 32, "两边都有")]);
  assert.deepEqual(mine!.data, theirs!.data);
  assert.deepEqual(lines(mine!.data!).at(-1)!.words, ["新的", "又一句", "两边都有"]);
});

test("the start of a stretch is not taken as read for a time cut to the second, or for words still waiting", () => {
  const changed = "2026-01-01T08:10:00.500Z";
  for (const [name, entries] of [["整秒", [ran("a", "t", 10, "同一秒里说的")]], ["排着的话", [ran("p", "t0", 5, "早先排下的", { state: "pending" }), ran("b", "t", 15, "后面的")]]] as const) {
    const w = world();
    w.put("owned:new", [...entries], "more");
    w.held([w.segment(2, "owned:new", changed, null, "owned:old"), w.segment(1, "owned:old", null, changed, null)]);
    w.watch();
    assert.deepEqual(w.pushed().segments.map(segment => [segment.sessionKey, segment.handover?.reason ?? null]), [["owned:new", null]], name);
  }
});

/** The stand-in service with one seat: said words are written down and put into whichever Session holds it. */
function seated(from: FakeService) {
  const seatId = uuid(500), first = uuid(201), second = uuid(206);
  const made = (seq: number, session: string, start: string | null, end: string | null, fromKey: string | null) => ({ seq, sessionKey: `owned:${session}`, from: start, to: end,
    handover: fromKey ? { at: start, by: "统筹", reason: "换一个会话接着做", fromSessionKey: fromKey, toSessionKey: `owned:${session}`, transfers: [], missingGrants: [] } : null });
  let current = first, segments = [made(1, first, null, null, null)];
  const messages = new Map<string, Record<string, unknown>>();
  const chatOf = (session: string) => { const key = `owned:${session}`, found = from.chats.get(key) ?? { native: [], pending: [], turns: [] }; from.chats.set(key, found); return found; };
  const summary = () => ({ projectId, seatId, roleId: uuid(101), name: "开发", roleName: "开发", createdAt: minute(0), current: { sessionId: current }, sessionKey: `owned:${current}`, blocked: null, heldCount: 0 });
  from.routes = (method, path, body) => {
    if (path === "/seats") return { status: 200, body: [summary()] };
    if (path === `/seats/${seatId}`) return { status: 200, body: { seat: summary(), segments: [...segments].reverse(), olderSeq: null } };
    if (path === `/seats/${seatId}/messages` && method === "GET") return { status: 200, body: [...messages.values()].filter(message => message.state === "held") };
    if (path === `/seats/${seatId}/messages` && method === "POST") {
      const taken = (state.takes || state.doubts) && body!.whenBusy === "interject";
      const saved = { seatId, senderActorId: "项目所有者", messageId: body!.messageId, content: body!.content, state: "sent", delivery: taken ? "interjected" : "posted", sessionId: current, sessionKey: `owned:${current}`, sessionMessageId: body!.messageId,
        held: null, waiting: null, sending: false, unconfirmed: state.doubts ? { code: "DELIVERY_UNCONFIRMED", reason: "没确认它收到" } : null, createdAt: minute(30), updatedAt: minute(30), version: 1 };
      messages.set(body!.messageId, saved);
      if (state.holds) Object.assign(saved, { state: "held", delivery: null, sessionId: null, sessionKey: null, sessionMessageId: null, held: { code: "RECOVERY_BLOCKED", reason: "会话停住了，放行以后送", actions: [] } });
      if (!taken && !state.holds) chatOf(current).pending.push({ ...(said(body!.messageId, 30, body!.content) as object), turnId: null, occurredAt: minute(30), state: "pending" } as never);
      return { status: 200, body: saved };
    }
    const [, taken] = /\/messages\/([^/]+)\/cancel$/.exec(path) ?? [];
    if (taken && method === "POST") {
      const saved = messages.get(taken)!;
      if (saved.state !== "held") return { status: 409, body: { code: "SEAT_MESSAGE_NOT_HELD", message: "这句话已经送进会话，不能在席位这里撤回。" } };
      // The reason it is held can change between reading and taking back: the version goes up.
      if (state.shifts) { state.shifts = false; saved.version = (saved.version as number) + 1; }
      if (body!.expectedVersion !== saved.version) return { status: 409, body: { code: "VERSION_CONFLICT", message: "message changed", currentVersion: saved.version } };
      Object.assign(saved, { state: "cancelled", held: null, version: (saved.version as number) + 1 });
      return { status: 200, body: saved };
    }
    const [, one] = /\/messages\/([^/]+)$/.exec(path) ?? [];
    return one && messages.has(one) ? { status: 200, body: messages.get(one) } : null;
  };
  chatOf(first).native.push(answer("a1", "t1", "先做这个") as never);
  chatOf(first).turns.push(turn("t1", "completed", minute(1)));
  const state = { takes: false, doubts: false, holds: false, shifts: false };
  return { seatId, first, second, chatOf,
    holds() { state.holds = true; },
    shifts() { state.shifts = true; },
    /** Kept at the seat from somewhere else. */
    keeps(messageId: string, senderActorId: string, content: string) {
      messages.set(messageId, { seatId, senderActorId, messageId, content, state: "held", delivery: null, sessionId: null, sessionKey: null, sessionMessageId: null,
        held: { code: "RECOVERY_BLOCKED", reason: "会话停住了，放行以后送", actions: [] }, waiting: null, sending: false, unconfirmed: null, createdAt: minute(30), updatedAt: minute(30), version: 1 });
      from.emit({ kind: "object.changed", objectType: "message", objectId: messageId, sessionId: current, seatId, version: 1 } as never);
    },
    /** It goes in, and nothing has said so yet. */
    goesQuietly() { for (const message of messages.values()) if (message.state === "held") message.state = "sent"; },
    /** What the seat kept goes into the Turn that runs now. */
    letGo() {
      for (const message of messages.values()) if (message.state === "held") Object.assign(message, { state: "sent", delivery: "interjected", sessionId: current, sessionKey: `owned:${current}`, sessionMessageId: message.messageId, held: null, updatedAt: minute(31) });
      from.emit({ kind: "object.changed", objectType: "message", objectId: uuid(602), sessionId: current, seatId, version: 3 } as never);
    },
    /** A Turn is running and takes what is said into it. */
    takes() { state.takes = true; },
    /** Words said into the Turn are written down, and nobody can say whether they arrived. */
    doubts() { state.doubts = true; },
    /** Now it is known: they did. */
    known() { state.doubts = false; for (const message of messages.values()) message.unconfirmed = null; },
    move() {
      current = second;
      segments = [made(1, first, null, minute(10), null), made(2, second, minute(10), null, `owned:${first}`)];
      chatOf(second);
      from.emit({ kind: "object.changed", objectType: "seat", objectId: seatId, sessionId: second, seatId, version: 2 } as never);
    } };
}

test("the seat changes its main Session: the draft stays with the seat, and what is said next goes to the new Session", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, request = requestHandler(app, async () => undefined);
  const chat = seeChat(app, spaceId, target), key = `chat:seat:${seat.seatId}`;
  await chat.until(item => item.data?.segments.length === 1 && item.data.segments[0]!.entries.length === 1, "the first Session");
  await request("draft.write", { spaceId, key, text: "还没发的半句话" });

  seat.move();
  await chat.until(item => item.data?.segments.length === 2, "the new Session below the old one");
  assert.equal(chat.last!.data!.segments[1]!.handover?.reason, "换一个会话接着做");
  const draft = await request("draft.read", { spaceId, key });
  assert.equal(draft.ok && (draft.value as { text: string }).text, "还没发的半句话");

  await request("chat.send", { spaceId, target, content: "换了以后说的", whenBusy: "interject" });
  await chat.until(item => item.data?.outgoing.length === 0 && item.data.segments[1]!.entries.some(entry => "body" in entry && entry.body === "换了以后说的"), "said once, in the new Session");
  assert.deepEqual(from.written.map(item => item.path.replace(/^.*\/projects\/[^/]+/, "")), [`/seats/${seat.seatId}/messages`]);
  assert.ok(from.chats.get(`owned:${seat.second}`)!.pending.length === 1 && from.chats.get(`owned:${seat.first}`)!.pending.length === 0);
});

test("words said into a running Turn of a seat stand in the conversation at once: no waiting row and nothing to take back", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  seat.takes();
  await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "插进去的话", whenBusy: "interject" });
  await chat.until(item => item.data!.outgoing.length === 0 && item.data!.segments[0]!.entries.filter(entry => "body" in entry && entry.body === "插进去的话").length === 1, "in the conversation, once");
  assert.deepEqual(app.opened(spaceId)!.store.outgoing("chat"), []);
});

test("what the Session did before it took over is not drawn under the line, though the service still remembers it", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  seat.chatOf(seat.second).turns.push(turn("t0", "completed", minute(2)));
  seat.chatOf(seat.second).native.push(step("别的活", "t0"));
  const spaceId = await signedIn(app, from), chat = seeChat(app, spaceId, { seatId: seat.seatId });
  await chat.until(item => item.freshness === "current");
  seat.move();
  seat.chatOf(seat.second).turns.push(turn("t2", "completed", minute(12)));
  seat.chatOf(seat.second).native.push(step("接手以后", "t2"));
  from.emit({ kind: "object.changed", objectType: "message", objectId: uuid(601), sessionId: seat.second, seatId: seat.seatId, version: 1 } as never);
  await chat.until(item => item.data?.segments.length === 2 && item.data.segments[1]!.entries.length > 0 && item.freshness === "current", "read after the change");
  assert.deepEqual(chat.last!.data!.segments[1]!.entries.map(entry => entry.nativeItemId), ["接手以后"]);
});

test("words a seat took into a running Turn while nobody looked are in the conversation on coming back, not waiting", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  seat.takes();
  let release = () => undefined as void;
  from.late.set(`/seats/${seat.seatId}/messages`, new Promise<void>(done => { release = done; }));
  await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "发完就走", whenBusy: "interject" });
  await chat.until(() => saidToSeat(from) === 1, "the service has them");
  chat.leave();
  release();
  await new Promise(done => setTimeout(done, 200));
  const again = seeChat(app, spaceId, target);
  await again.until(item => item.freshness === "current" && item.data!.outgoing.length === 0 && item.data!.segments[0]!.entries.filter(entry => "body" in entry && entry.body === "发完就走").length === 1, "in the conversation, once, with no waiting row");
  assert.deepEqual(app.opened(spaceId)!.store.outgoing("chat"), []);
});

test("words the seat kept and later put into a Turn stop waiting here: the seat is asked about them by their ID", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  seat.holds();
  await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "扣住的话", whenBusy: "interject" });
  await chat.until(item => item.data!.outgoing[0]?.error?.code === "RECOVERY_BLOCKED", "kept at the seat, with why");
  seat.letGo();
  await chat.until(item => item.data!.outgoing.length === 0 && item.data!.segments[0]!.entries.filter(entry => "body" in entry && entry.body === "扣住的话").length === 1, "in the conversation, once");
  assert.deepEqual(app.opened(spaceId)!.store.outgoing("chat"), []);
  const asked = () => from.requests.filter(path => /\/seats\/[^/]+\/messages\/[^/?]+$/.test(path)).length;
  const before = asked();
  await new Promise(done => setTimeout(done, 400));
  assert.equal(asked(), before, "nothing left to ask about, and asking does not set off more asking");
});

test("words the seat keeps can be taken back by whoever said them, also when they changed in between", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, request = requestHandler(app, async () => undefined), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  seat.holds();
  await request("chat.send", { spaceId, target, content: "扣住的话", whenBusy: "interject" });
  await chat.until(item => item.data!.outgoing[0]?.held === true, "offered to be taken back");
  seat.shifts();
  const reply = await request("chat.withdraw", { spaceId, seatId: seat.seatId, messageId: chat.last!.data!.outgoing[0]!.messageId });
  assert.deepEqual(reply, { ok: true, value: null });
  await chat.until(item => item.data!.outgoing.length === 0, "gone");
  assert.deepEqual(app.opened(spaceId)!.store.outgoing("chat"), []);
});

test("taking back words that have gone in says why it did not happen, and somebody else's are not drawn as one's own", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, request = requestHandler(app, async () => undefined), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  seat.keeps(uuid(700), "另一个人", "别人说的");
  seat.keeps(uuid(701), "项目所有者", "我在别处说的");
  await chat.until(item => item.data!.outgoing.length === 2, "both wait here");
  assert.deepEqual(chat.last!.data!.outgoing.map(item => [item.content, !!item.other, !!item.held]).sort(), [["别人说的", true, false], ["我在别处说的", false, true]].sort());
  seat.goesQuietly();
  const reply = await request("chat.withdraw", { spaceId, seatId: seat.seatId, messageId: uuid(701) });
  assert.equal(!reply.ok && reply.error.code, "SEAT_MESSAGE_NOT_HELD");
});

test("words to a Session of the seat that were refused are listed in the seat's chat, and can be put back into its box", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, request = requestHandler(app, async () => undefined), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  from.refuse = { status: 403, code: "FORBIDDEN" };
  await request("chat.send", { spaceId, target: { sessionKey: `owned:${seat.first}` }, content: "关于“发布方式”：等一等", whenBusy: "interject", wait: true });
  await chat.until(item => item.data!.outgoing.some(row => row.state === "refused" && row.content.includes("等一等")), "said here too");
  const reply = await request("chat.edit", { spaceId, operationId: chat.last!.data!.outgoing[0]!.operationId, into: target });
  assert.equal(reply.ok, true);
  const draft = await request("draft.read", { spaceId, key: `chat:seat:${seat.seatId}` });
  assert.match((draft as { value: { text: string } }).value.text, /等一等/);
  await chat.until(item => item.data!.outgoing.length === 0);
});

const saidToSeat = (from: FakeService) => from.written.filter(item => /\/seats\/[^/]+\/messages$/.test(item.path)).length;

test("the answer to words for a seat is lost: the seat is asked about them, and they are not said again", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  from.loseAnswer = true;
  await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "回答丢了的话", whenBusy: "queue" });
  await chat.until(item => from.requests.some(path => /\/seats\/[^/]+\/messages\/[^/?]+$/.test(path)) && item.data!.outgoing.every(row => row.state !== "unconfirmed"), "asked about by its ID");
  assert.equal(saidToSeat(from), 1);
});

test("the conversation shows the words before the service has answered: the row on this computer is not written back, also when nobody is looking any more", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  let release = () => undefined as void;
  from.late.set(`/seats/${seat.seatId}/messages`, new Promise<void>(done => { release = done; }));
  await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "先到聊天里的话", whenBusy: "queue" });
  await chat.until(() => saidToSeat(from) === 1, "the service has them");
  from.emit({ kind: "object.changed", objectType: "message", objectId: uuid(600), sessionId: seat.first, seatId: seat.seatId, version: 1 } as never);
  const shownOnce = (item: typeof chat.last) => item!.data!.outgoing.length === 0 && item!.data!.segments[0]!.entries.filter(entry => "body" in entry && entry.body === "先到聊天里的话").length === 1;
  await chat.until(shownOnce, "shown, and no row below");
  // The person has gone to another chat: nothing would remove the row a second time.
  chat.leave();
  release();
  await new Promise(done => setTimeout(done, 200));
  assert.deepEqual(app.opened(spaceId)!.store.outgoing("chat"), []);
});

test("the application ends before the seat has answered: at the next start it asks about the words and does not say them again", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  from.late.set(`/seats/${seat.seatId}/messages`, new Promise<void>(() => undefined));
  await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "关掉前说的话", whenBusy: "queue" });
  await chat.until(() => saidToSeat(from) === 1, "the service has them");
  app.stop(); chat.leave(); from.late.clear();

  const again = client(t, dir), after = seeChat(again, spaceId, target);
  await again.start();
  await after.until(item => item.freshness === "current" && item.data!.outgoing.length === 0 && item.data!.segments[0]!.entries.some(entry => "body" in entry && entry.body === "关掉前说的话"), "there once");
  assert.equal(saidToSeat(from), 1);
});

// ---- Taken words, with a full disk, said again, and signing out ------------------------------------------------------------------------------

const until = async (fits: () => boolean, what: string) => { for (const limit = Date.now() + 4000; !fits();) { assert.ok(Date.now() < limit, what); await new Promise(done => setTimeout(done, 3)); } };
const full = (app: ReturnType<typeof client>, spaceId: string, yes: boolean) => (app.opened(spaceId)!.store as unknown as { db: DatabaseSync }).db.exec(`PRAGMA query_only = ${yes ? "ON" : "OFF"}`);
const times = (item: ReturnType<typeof seeChat>["last"], body: string) => item!.data!.segments.flatMap(segment => segment.entries).filter(entry => "body" in entry && entry.body === body).length;
/** Signed in, one seat, nobody looking at its chat. */
async function away(t: TestContext) {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir), spaceId = await signedIn(app, from), target = { seatId: seat.seatId };
  const first = seeChat(app, spaceId, target); await first.until(item => item.freshness === "current"); first.leave();
  const say = async (content: string) => { const reply = await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content, whenBusy: "interject", wait: true }); assert.ok(reply.ok); return reply.value as { operationId: string; state?: string; error?: { code: string } }; };
  return { dir, from, seat, app, spaceId, target, say, request: requestHandler(app, async () => undefined) };
}

test("taken words wait here for their chat to be opened: they are not words that were not sent, also after a restart", async t => {
  const { dir, from, seat, app, spaceId, target, say } = await away(t);
  seat.takes(); await say("它已经听到的话");
  assert.equal(app.opened(spaceId)!.store.outgoing("chat").length, 1, "kept for the chat");
  assert.deepEqual(app.opened(spaceId)!.store.unsent(), { unsent: 0, unreadable: false });
  app.stop();
  const again = client(t, dir); await again.start();
  const chat = seeChat(again, spaceId, target);
  await chat.until(item => item.freshness === "current" && times(item, "它已经听到的话") === 1, "in the conversation, once");
  assert.deepEqual(chat.last!.data!.outgoing, []); assert.equal(saidToSeat(from), 1);
  assert.deepEqual(await again.logout(spaceId, false), { ok: true, value: { signedOut: true, unsent: 0, unreadable: false } }, "nothing to ask about");
});

test("the disk is full when taken words go into their chat: what is said next goes out, and after a restart they are there once and not said again", async t => {
  const { dir, from, seat, app, spaceId, target, say } = await away(t);
  seat.takes(); await say("它已经听到的话");
  full(app, spaceId, true);
  const chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current" && times(item, "它已经听到的话") === 1 && item.data!.outgoing.length === 0, "in the conversation");
  await say("下一句"); assert.equal(saidToSeat(from), 2);
  app.stop(); chat.leave();
  const again = client(t, dir); await again.start();
  const after = seeChat(again, spaceId, target);
  await after.until(item => item.freshness === "current" && times(item, "它已经听到的话") === 1 && item.data!.outgoing.length === 0, "still once");
  assert.equal(saidToSeat(from), 2);
});

test("nobody knows whether a seat got the words, the disk is full, and they are said again: not sent", async t => {
  const { dir, from, seat, app, spaceId, target, say, request } = await away(t);
  seat.doubts(); const { operationId, error } = await say("停一下");
  assert.equal(error?.code, "DELIVERY_UNCONFIRMED"); assert.equal(app.opened(spaceId)!.store.unsent().unsent, 1);
  full(app, spaceId, true);
  assert.ok((await request("chat.retry", { spaceId, operationId })).ok);
  await until(() => app.opened(spaceId)!.store.outgoing("chat")[0]?.error?.code === "NOT_SENT", "it says so");
  assert.equal(saidToSeat(from), 1);
  app.stop(); seat.known(); seat.takes();
  const again = client(t, dir); await again.start();
  const chat = seeChat(again, spaceId, target);
  await chat.until(item => item.freshness === "current" && times(item, "停一下") === 1 && item.data!.outgoing.length === 0, "the first one was taken after all");
  assert.equal(saidToSeat(from), 1);
});

test("the disk is full and it turns out that the seat did get the words: they cannot be said again, and after a restart they are there once", async t => {
  const { dir, from, seat, app, spaceId, target, say, request } = await away(t);
  seat.doubts(); const { operationId } = await say("停一下");
  full(app, spaceId, true); seat.known(); seat.takes();
  await until(() => app.opened(spaceId)!.store.outgoing("chat")[0]?.state === "waiting", "asked about");
  assert.equal((await request("chat.retry", { spaceId, operationId })).ok, false);
  app.stop();
  const again = client(t, dir); await again.start();
  const chat = seeChat(again, spaceId, target);
  await chat.until(item => item.freshness === "current" && times(item, "停一下") === 1 && item.data!.outgoing.length === 0, "in the conversation, once");
  assert.equal(saidToSeat(from), 1);
});

test("why words in a Session's queue are not read yet comes with them", () => {
  const sent = { state: "sent", delivery: "posted", sessionKey: "owned:s", sessionMessageId: "m", held: null, unconfirmed: null, sending: false };
  assert.deepEqual(seatOutcome({ ...sent, waiting: { code: "SESSION_BUSY", reason: "对方正忙。" } } as never).error, { code: "SESSION_BUSY", message: "对方正忙。" });
  assert.equal(seatOutcome({ ...sent, waiting: null } as never).error, null);
});
