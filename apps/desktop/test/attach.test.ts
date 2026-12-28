/** Pictures and files said to a seat: what the box takes, how they go up, and that they go with the words and come back with them. */
import assert from "node:assert/strict";
import test from "node:test";
import { cleared, fitName, goUpAgain, imageTypeOf, pasteAttaches, pastedName, readHanging, refused, turnedBack, writeHanging, type Attached, type Hanging } from "../src/shared/attach";
import { inTurn } from "../src/main/attach";
import { requestHandler } from "../src/main/requests";
import { Store, unsentInCopy } from "../src/main/store";
import { minute, projectId, uuid, type FakeService } from "./fixture/service";
import { client, seeChat, service, signedIn, tempDir } from "./fixture/setup";

const bytes = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap(part => typeof part === "string" ? [...part].map(letter => letter.charCodeAt(0)) : part));
const padded = (head: Uint8Array) => Uint8Array.from([...head, ...new Array(Math.max(0, 32 - head.length)).fill(0)]);
const MB = 1024 * 1024;

// ---- What the box takes ---------------------------------------------------------------------------------------------------------------

test("a picture is known by its header alone: SVG and HEIC are files", () => {
  assert.equal(imageTypeOf(padded(bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a]))), "image/png");
  assert.equal(imageTypeOf(padded(bytes("GIF89a"))), "image/gif");
  assert.equal(imageTypeOf(padded(bytes([0xff, 0xd8, 0xff, 0xe0]))), "image/jpeg");
  assert.equal(imageTypeOf(padded(bytes("RIFF", [0, 0, 0, 0], "WEBP"))), "image/webp");
  assert.equal(imageTypeOf(padded(bytes("<svg xmlns=\"x\"/>"))), null);
  assert.equal(imageTypeOf(padded(bytes([0, 0, 0, 0x18], "ftypheic"))), null);
  assert.equal(imageTypeOf(bytes([0x89], "PNG")), null, "too short to be one");
});

test("what does not go on the box says why in a few words, and the rest goes on", () => {
  const offered = (byteSize: number, more: { folder?: boolean; image?: boolean } = {}) => ({ byteSize, folder: false, image: false, ...more });
  const box = { hanging: 0, takesImages: true as boolean | null, closed: null };
  assert.deepEqual(refused([offered(84 * MB), offered(10 * MB + 1, { image: true }), offered(0), offered(96, { folder: true }), offered(20 * MB)], box),
    ["84 MB，最多 20 MB", "10.1 MB，最多 10 MB", "空的", "文件夹带不了", null]);
  assert.deepEqual(refused([offered(1, { image: true }), offered(1)], { ...box, takesImages: false }), ["它看不了图", null]);
  assert.deepEqual(refused([offered(1, { image: true })], { ...box, takesImages: null }), [null], "not known yet: it goes on");
  // Eight in all: one that is turned away takes no place.
  assert.deepEqual(refused([offered(0), offered(1), offered(1), offered(1)], { ...box, hanging: 6 }), ["空的", null, null, "一次最多 8 个"]);
  assert.deepEqual((["offline", "old-service", "new-session"] as const).map(closed => refused([offered(1)], { ...box, closed })[0]), ["现在离线", "这个服务收不了图", "第一句带不了图"]);
});

test("a paste with words in it is the words; a pasted screenshot is named by the minute", () => {
  assert.equal(pasteAttaches("", ["image.png"]), true);
  assert.equal(pasteAttaches("表里的一格", ["image.png"]), false);
  assert.equal(pasteAttaches("", []), false);
  assert.equal(pasteAttaches("表里的一格", []), false);
  // Files copied as files bring their names as words: the files were meant. Names may come composed or decomposed, one to a line.
  assert.equal(pasteAttaches("订单.csv", ["订单.csv"]), true);
  assert.equal(pasteAttaches("订单.csv\r登录.png\n", ["订单.csv", "登录.png"]), true);
  assert.equal(pasteAttaches("e\u0301.txt", ["\u00e9.txt"]), true);
  assert.equal(pasteAttaches("订单.csv 是这份", ["订单.csv"]), false);
  const when = new Date(2026, 0, 1, 14, 2);
  assert.equal(pastedName("image.png", "image/png", when, []), "截图 14-02.png");
  assert.equal(pastedName("", "image/jpeg", when, []), "截图 14-02.jpg");
  assert.equal(pastedName("image.png", "image/png", when, ["截图 14-02.png", "截图 14-02 (2).png"]), "截图 14-02 (3).png");
  assert.equal(pastedName("设计稿.png", "image/png", when, []), "设计稿.png");
  assert.equal(pastedName("订单.csv", null, when, []), "订单.csv");
  assert.equal(fitName(`${"长".repeat(300)}.csv`).length, 200);
  assert.ok(fitName(`${"长".repeat(300)}.csv`).endsWith(".csv"));
  assert.equal(fitName("   "), "文件");
});

test("after a change of main Session all from the first stale one go up again, in their order; without bytes it is lost", () => {
  const item = (sessionId: string, here = true) => ({ sessionId, bytes: here });
  assert.deepEqual(goUpAgain([item("new"), item("new")], "new"), { again: [], lost: [] });
  assert.deepEqual(goUpAgain([item("old"), item("old")], "new"), { again: [0, 1], lost: [] });
  // The one already there goes up once more, or the engine would see it first.
  assert.deepEqual(goUpAgain([item("old"), item("new")], "new"), { again: [0, 1], lost: [] });
  assert.deepEqual(goUpAgain([item("new"), item("old", false), item("old"), item("new", false)], "new"), { again: [2], lost: [1] });
  assert.equal(cleared("2026-01-01T00:00:00Z", Date.parse("2026-01-07T23:59:59Z")), false);
  assert.equal(cleared("2026-01-01T00:00:00Z", Date.parse("2026-01-08T00:00:00Z")), true);
});

test("words turned back say what is wrong with what they carried, and which of it", () => {
  const held: Attached[] = [["a", "image", "甲.png"], ["b", "file", "订单.csv"]].map(([mediaId, kind, name]) => ({ mediaId: mediaId!, sessionId: "s", kind: kind as "image" | "file", name: name!, byteSize: 1, width: null, height: null }));
  assert.deepEqual(turnedBack({ code: "MEDIA_NOT_STORED", message: "「订单.csv」已经不在了，这句没有送。重新加一次再发。" }, held), { said: "图没了，重贴", bad: ["b"] });
  assert.deepEqual(turnedBack({ code: "MEDIA_NOT_STORED", message: "这句话带的图或文件已经不在了，没有送出。" }, held), { said: "图没了，重贴", bad: ["a", "b"] });
  assert.deepEqual(turnedBack({ code: "IMAGE_INPUT_UNSUPPORTED", message: "这个会话的引擎看不了图" }, held), { said: "它看不了图", bad: ["a"] });
  // As a service from before pictures says it: the sentence its route gives, closed with a full stop where the answer is put together.
  const unknown = { code: "INVALID_INPUT", message: "请求里带了这个接口不认识的内容。" };
  assert.deepEqual(turnedBack(unknown, held), { said: "这个服务收不了图", bad: ["a", "b"] });
  assert.equal(turnedBack({ code: "INVALID_INPUT", message: "内容太长了，最多 16000 个字。" }, held), null);
  assert.equal(turnedBack(unknown, []), null);
});

test("what hangs on a box reads back as it was written; anything else reads as nothing", () => {
  const one: Hanging = { mediaId: "a", sessionId: "s", kind: "image", name: "甲.png", byteSize: 1, width: 1, height: 1, uploadedAt: "2026-01-01T00:00:00Z" };
  assert.deepEqual(readHanging(writeHanging([one])), [one]);
  assert.equal(writeHanging([]), "");
  assert.deepEqual([readHanging(""), readHanging("不是"), readHanging("{}"), readHanging("[null,{\"mediaId\":1}]")], [[], [], [], []]);
});

test("one box is given one thing at a time: the second starts when the first has its answer, failed or not", async () => {
  const upload = inTurn(), seen: string[] = [];
  let fail!: () => void;
  const first = upload("seat", () => { seen.push("first"); return new Promise<void>((_, refuse) => { fail = () => refuse(new Error("no")); }); });
  const second = upload("seat", async () => { seen.push("second"); return 2; });
  const other = upload("another", async () => { seen.push("another"); return 3; });
  await other;
  assert.deepEqual(seen, ["first", "another"]);
  fail();
  await assert.rejects(first);
  assert.equal(await second, 2);
});

// ---- Through the main process ----------------------------------------------------------------------------------------------------------

/** The stand-in service with one seat that takes pictures: uploads are numbered, words are kept or refused as told. */
function seated(from: FakeService) {
  const seatId = uuid(500), session = uuid(201), state = { refuse: null as null | { status: number; code: string; message: string }, takes: false };
  const messages = new Map<string, Record<string, unknown>>();
  let uploads = 0;
  from.chats.set(`owned:${session}`, { native: [], pending: [], turns: [] });
  const summary = { projectId, seatId, roleId: uuid(101), name: "开发", roleName: "开发", createdAt: minute(0), current: { sessionId: session }, sessionKey: `owned:${session}`, blocked: null, heldCount: 0, takesImages: true };
  from.routes = (method, path, body) => {
    if (path === "/seats") return { status: 200, body: [summary] };
    if (path === `/seats/${seatId}`) return { status: 200, body: { seat: summary, segments: [{ seq: 1, sessionKey: `owned:${session}`, from: null, to: null, handover: null }], olderSeq: null } };
    if (path === `/sessions/${session}/attachments`) {
      uploads += 1;
      return { status: 201, body: { id: uuid(700 + uploads), sessionId: session, kind: "image", name: body!.name, byteSize: 4, width: 1, height: 1 } };
    }
    if (path === `/seats/${seatId}/messages` && method === "GET") return { status: 200, body: [...messages.values()].filter(message => message.state === "held") };
    if (path === `/seats/${seatId}/messages` && method === "POST") {
      if (state.refuse) { const { status, code, message } = state.refuse; return { status, body: { code, message } }; }
      const saved = { seatId, senderActorId: "项目所有者", messageId: body!.messageId, content: body!.content, state: "held", delivery: null, sessionKey: null, sessionMessageId: null,
        held: { code: "RECOVERY_BLOCKED", reason: "会话停住了，放行以后送", actions: [] }, waiting: null, sending: false, unconfirmed: null, createdAt: minute(30), updatedAt: minute(30), version: 1 };
      // A Turn is running and takes what is said into it.
      if (state.takes) Object.assign(saved, { state: "sent", delivery: "interjected", sessionKey: `owned:${session}`, sessionMessageId: body!.messageId, held: null });
      messages.set(body!.messageId, saved);
      return { status: 200, body: saved };
    }
    const [, one] = /\/messages\/([^/]+)$/.exec(path) ?? [];
    return one && messages.has(one) ? { status: 200, body: messages.get(one) } : null;
  };
  return { seatId, session, refuses(refuse: NonNullable<typeof state.refuse>) { state.refuse = refuse; }, takes() { state.takes = true; },
    /** Whether its engine takes pictures, from now on. No event says so. */ sees(takes: boolean) { summary.takesImages = takes; } };
}
const uploaded = (from: FakeService) => from.written.filter(item => item.path.endsWith("/attachments"));

test("a seat whose engine takes pictures now, when it could not before, is known so once its conversation is opened again, and after a restart", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), first = client(t, dir), target = { seatId: seat.seatId };
  seat.sees(false);
  const spaceId = await signedIn(first, from);
  const blind = seeChat(first, spaceId, target);
  await blind.until(item => item.data?.uploadsTo?.takesImages === false, "it cannot see pictures");
  blind.leave();
  seat.sees(true);
  const again = seeChat(first, spaceId, target);
  await again.until(item => item.data?.uploadsTo?.takesImages === true, "read again as the conversation is opened");
  again.leave();
  // And the other way round, kept on this computer across a restart.
  seat.sees(false);
  const still = seeChat(first, spaceId, target);
  await still.until(item => item.data?.uploadsTo?.takesImages === false, "read again");
  still.leave();
  first.stop();
  seat.sees(true);
  const second = client(t, dir), opened = seeChat(second, spaceId, target);
  await second.start();
  await opened.until(item => item.data?.uploadsTo?.takesImages === true, "what this computer kept is not taken for the latest");
});
const said = (from: FakeService) => from.written.filter(item => item.path.endsWith("/messages"));

test("a picture goes up to the seat's Session, a second one only when the first has its answer, and the words name both", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, request = requestHandler(app, async () => undefined), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.data?.uploadsTo?.sessionId === seat.session && item.data.uploadsTo.takesImages === true, "where it goes up, and that it takes pictures");

  let release!: () => void;
  from.late.set(`/sessions/${seat.session}/attachments`, new Promise<void>(done => { release = done; }));
  const put = (name: string) => request("chat.attach", { spaceId, seatId: seat.seatId, name, bytes: bytes([1, 2, 3, 4]) });
  const first = put("甲.png"), second = put("乙.png");
  await new Promise(done => setTimeout(done, 200));
  assert.deepEqual(uploaded(from).map(item => [item.body.name, item.body.dataBase64]), [["甲.png", "AQIDBA=="]], "the second waits");
  release();
  const made = (await Promise.all([first, second])).map(reply => reply.ok ? reply.value as Attached : assert.fail(reply.error.message));
  assert.deepEqual(uploaded(from).map(item => item.body.name), ["甲.png", "乙.png"]);

  await request("draft.write", { spaceId, key: `media:chat:seat:${seat.seatId}`, text: writeHanging(made.map(item => ({ ...item, uploadedAt: minute(29) }))) });
  await request("chat.send", { spaceId, target, content: "两张对着看", whenBusy: "interject", attachments: made, fromBox: true, wait: true });
  assert.deepEqual(said(from)[0]!.body.attachmentIds, made.map(item => item.mediaId));
  assert.equal(app.opened(spaceId)!.store.draft(`media:chat:seat:${seat.seatId}`), "", "nothing hangs on the box any more");
  await chat.until(item => item.data?.outgoing[0]?.attachments?.length === 2, "they stand under the words while these wait");
});

// The service's record has interjected words only when their Turn ends: until then what is on screen is this computer's own note of them.
test("words taken into the running Turn have what they carried under them at once", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, request = requestHandler(app, async () => undefined), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.data?.uploadsTo?.sessionId === seat.session, "the seat's chat is read");
  const carried: Attached[] = [{ mediaId: uuid(701), sessionId: seat.session, kind: "image", name: "甲.png", byteSize: 4, width: 1, height: 1 },
    { mediaId: uuid(702), sessionId: seat.session, kind: "file", name: "订单.csv", byteSize: 9, width: null, height: null }];
  seat.takes();
  await request("chat.send", { spaceId, target, content: "插进去看这张", whenBusy: "interject", attachments: carried, fromBox: true, wait: true });
  const entry = (item: Parameters<Parameters<typeof chat.until>[0]>[0]) => item.data?.segments[0]?.entries.find(one => "body" in one && one.body === "插进去看这张");
  await chat.until(item => !!entry(item), "in the conversation");
  const shown = entry(chat.last!)!;
  // Each says which Session it is read from, beyond what the timeline's own entries say.
  const media = "media" in shown ? shown.media as Array<NonNullable<typeof shown.media>[number] & { sessionKey?: string }> | undefined : undefined;
  assert.deepEqual(media?.map(item => [item.mediaId, item.kind, item.state, item.name, item.sessionKey]),
    [[uuid(701), "image", "stored", "甲.png", `owned:${seat.session}`], [uuid(702), "file", "stored", "订单.csv", `owned:${seat.session}`]]);
});

for (const code of ["MEDIA_NOT_STORED", "IMAGE_INPUT_UNSUPPORTED", "INVALID_REQUEST"]) {
  test(`words turned back with ${code} give the words and what they carried back to the box`, async t => {
    const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
    const spaceId = await signedIn(app, from), target = { seatId: seat.seatId }, request = requestHandler(app, async () => undefined);
    await seeChat(app, spaceId, target).until(item => item.data?.uploadsTo?.sessionId === seat.session, "the seat's chat is read");
    const one: Attached = { mediaId: uuid(701), sessionId: seat.session, kind: "image", name: "甲.png", byteSize: 4, width: 1, height: 1 };
    seat.refuses({ status: 400, code, message: "服务的原话" });
    const sent = await request("chat.send", { spaceId, target, content: "带着图的话", attachments: [one], fromBox: true, wait: true });
    const value = sent.ok ? sent.value as { operationId: string; state?: string; error?: { code: string; message: string } } : assert.fail(sent.error.message);
    assert.deepEqual([value.state, value.error], ["refused", { code, message: "服务的原话" }]);
    const back = await request("chat.edit", { spaceId, operationId: value.operationId });
    // What hangs on the box again is answered as it was written down, so that the page need not read it back.
    const hung = readHanging(app.opened(spaceId)!.store.draft(`media:chat:seat:${seat.seatId}`));
    assert.deepEqual(back, { ok: true, value: { text: "带着图的话", attachments: hung } });
    assert.deepEqual(hung.map(({ uploadedAt: _, ...item }) => item), [one]);
  });
}

// What the sign-out box says is counted and named from what is written down on this computer.
test("the words on a box and what hangs there are one thing not yet sent, to whoever the box talks to", t => {
  const path = `${tempDir(t)}/a.sqlite`, store = new Store(path);
  const box = (seat: number) => `chat:seat:${uuid(seat)}`, hung = writeHanging([{ mediaId: uuid(701), sessionId: uuid(201), kind: "image", name: "甲.png", byteSize: 4, width: 1, height: 1, uploadedAt: minute(29) }]);
  store.putResource("team", "", { body: { members: [{ name: "开发甲", chat: { seatId: uuid(500) } }, { name: "开发乙", chat: { seatId: uuid(501) } }] }, version: 1, stale: false });
  store.setDraft(box(500), "照这张改");
  store.setDraft(`media:${box(500)}`, hung);
  // Nobody's words: a note of what was stopped from here names nobody, and keeps nobody's name from being said.
  store.setDraft(`stopped:${uuid(201)}`, "[\"t1\"]");
  assert.equal(store.unsent().unsent, 1);
  assert.deepEqual(store.addressees(), { with: ["开发甲"], unnamed: false });
  // A picture alone on another box is words to that one too.
  store.setDraft(`media:${box(501)}`, hung);
  assert.equal(store.unsent().unsent, 2);
  assert.deepEqual(store.addressees(), { with: ["开发甲", "开发乙"], unnamed: false });
  store.close();
  // The same of a copy nobody has open.
  assert.deepEqual(unsentInCopy(path), { unsent: 2, unreadable: false, with: ["开发甲", "开发乙"], unnamed: false });
});

// Pressed to wait for an upload, the words go later: where they go is asked again then, of the service.
test("where a seat's words would go is read from the service when it is asked", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), request = requestHandler(app, async () => undefined);
  await seeChat(app, spaceId, { seatId: seat.seatId }).until(item => item.data?.uploadsTo?.sessionId === seat.session, "the seat's chat is read");
  assert.deepEqual(await request("chat.uploadsTo", { spaceId, seatId: seat.seatId }), { ok: true, value: { sessionId: seat.session } });
});

test("a Session's own chat takes no pictures, and nothing larger than the service keeps leaves the computer", async t => {
  const dir = tempDir(t), from = await service(t), seat = seated(from), app = client(t, dir);
  const spaceId = await signedIn(app, from), request = requestHandler(app, async () => undefined);
  const one: Attached = { mediaId: uuid(701), sessionId: seat.session, kind: "image", name: "甲.png", byteSize: 4, width: 1, height: 1 };
  const own = await request("chat.send", { spaceId, target: { sessionKey: `owned:${seat.session}` }, content: "话", attachments: [one] });
  assert.equal(own.ok ? "" : own.error.message, "这里带不了图和文件。");
  const large = await request("chat.attach", { spaceId, seatId: seat.seatId, name: "大.bin", bytes: new Uint8Array(20 * MB + 1) });
  assert.equal(large.ok ? "" : large.error.message, "页面发来的请求不对。");
  assert.deepEqual(from.written, []);
});
