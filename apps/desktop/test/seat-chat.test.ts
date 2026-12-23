import assert from "node:assert/strict";
import test from "node:test";
import type { SessionKey } from "@evoloop/contracts/session-work";
import { requestHandler } from "../src/main/requests";
import { answer, minute, projectId, turn, uuid, type FakeService } from "./fixture/service";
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
  const outgoing: OutgoingMessage[] = [], shown: string[] = [];
  let seat: ResourceTypes["seat"] | null = null;
  /** What a reading of older stretches answers; thrown when it is an error. */
  let earlier: unknown = new Error("nothing older");
  const chats = new SeatChats({
    api: { read: async () => { if (earlier instanceof Error) throw earlier; return earlier; } } as never, projectId: "p",
    chats: { watch: (key, listener) => { const found = room(key as SessionKey); found.listeners.add(listener); listener({ kind: "snapshot", snapshot: read(found.view) }); return () => { found.listeners.delete(listener); }; }, older: () => undefined },
    watchSeat: (_id, listener) => { seatListeners.push(listener); if (seat) listener(read(seat)); return () => undefined; },
    outgoing: () => outgoing,
    refresh: () => undefined,
    shown: (_target, ids) => shown.push(...ids),
  });
  const segment = (seq: number, sessionKey: SessionKey, from: string | null, to: string | null, fromSessionKey: SessionKey | null) =>
    ({ seq, sessionKey, from, to, againFrom: null as string | null, handover: fromSessionKey ? { at: from!, by: "统筹", reason: "换一个会话接着做", fromSessionKey, toSessionKey: sessionKey, transfers: [], missingGrants: [] } : null });
  let pushed: Snapshot<ChatView> | undefined;
  return {
    chats, outgoing, shown, pushed: () => pushed!.data!,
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
  const turnOf = { id: "turn-9", state: "completed", startedAt: at(10), sentAt: "2026-01-01T08:10:00.700Z", completedAt: at(11), origin: null };
  w.say("owned:new", [{ ...(said("9", 10, "紧接着说的") as object), sentAt: turnOf.sentAt } as never, { id: "native:a", kind: "message", role: "assistant", body: "紧接着的回复", turnId: "turn-9", occurredAt: null, origin: null } as never]);
  w.turns("owned:new", [turnOf as never]);
  w.held([w.segment(2, "owned:new", changed, null, "owned:old"), w.segment(1, "owned:old", null, changed, null)]);
  w.watch();
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [[], ["紧接着说的", "紧接着的回复"]]);
});

test("what the Session of the seat is pushing now is shown, though it has no sending time yet", () => {
  const w = world();
  w.held([w.segment(2, "owned:new", at(10), null, "owned:old"), w.segment(1, "owned:old", null, at(10), null)]);
  w.watch();
  // Said into a Turn that had begun before the seat came to this Session.
  w.stream("owned:new", { id: "native:b", kind: "message", role: "assistant", body: "正在写", turnId: "turn-early", occurredAt: at(5), freshness: "live", origin: null } as never);
  assert.deepEqual(lines(w.pushed()).map(item => item.words), [[], ["正在写"]]);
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
    if (path === `/seats/${seatId}/messages` && method === "GET") return { status: 200, body: [] };
    if (path === `/seats/${seatId}/messages` && method === "POST") {
      const taken = state.takes && body!.whenBusy === "interject";
      const saved = { seatId, messageId: body!.messageId, content: body!.content, state: "sent", delivery: taken ? "interjected" : "posted", sessionId: current, sessionKey: `owned:${current}`, sessionMessageId: body!.messageId,
        held: null, waiting: null, sending: false, unconfirmed: null, createdAt: minute(30), updatedAt: minute(30), version: 1 };
      messages.set(body!.messageId, saved);
      if (!taken) chatOf(current).pending.push({ ...(said(body!.messageId, 30, body!.content) as object), turnId: null, occurredAt: minute(30), state: "pending" } as never);
      return { status: 200, body: saved };
    }
    const [, one] = /\/messages\/([^/]+)$/.exec(path) ?? [];
    return one && messages.has(one) ? { status: 200, body: messages.get(one) } : null;
  };
  chatOf(first).native.push(answer("a1", "t1", "先做这个") as never);
  chatOf(first).turns.push(turn("t1", "completed", minute(1)));
  const state = { takes: false };
  return { seatId, first, second,
    /** A Turn is running and takes what is said into it. */
    takes() { state.takes = true; },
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
