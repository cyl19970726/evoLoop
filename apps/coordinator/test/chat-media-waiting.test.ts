// Pictures and files uploaded before there is a Session: kept for whoever uploaded them, held for one Session, handed over under the same IDs, cleared away.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MediaFiles } from "../src/chat-media/files.js";
import { WaitingUploads, type WaitingUploadsDeps } from "../src/chat-media/waiting.js";

const project = randomUUID(), me = "所有者";
const png = (width: number, height: number, more = 0) => {
  const bytes = Buffer.alloc(33 + more);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8); bytes.write("IHDR", 12); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  return bytes;
};
const sent = (name: string, bytes: Buffer) => ({ name, dataBase64: bytes.toString("base64") });
async function made(t: TestContext, more: Partial<WaitingUploadsDeps> = {}) {
  const root = await mkdtemp(join(tmpdir(), "evoloop-waiting-")); t.after(() => rm(root, { recursive: true, force: true }));
  let at = Date.UTC(2026, 11, 31);
  const uploads = new WaitingUploads({ waiting: new MediaFiles(join(root, "waiting")), files: new MediaFiles(root), now: () => new Date(at += 1000).toISOString(), canWrite: () => true,
    storedBytes: async () => 0, freeBytes: async () => 1e12, thumbnail: async (_from, to) => { writeFileSync(to, "small"); return true; }, ...more });
  const lie = join(root, "waiting", project);
  /** As if everything there had been written this many hours ago. */
  const age = (hours: number, ending = "") => { for (const name of readdirSync(lie)) if (name.endsWith(ending)) utimesSync(join(lie, name), new Date(), new Date(Date.now() - hours * 3600_000)); };
  return { root, uploads, lie, age };
}
const code = (expected: string) => (error: any) => { assert.equal(error.code, expected, error.message); return true; };

test("what is uploaded is read by whoever uploaded it and by nobody else", async t => {
  const { uploads } = await made(t), big = png(800, 600), one = await uploads.upload(project, me, sent("页面.png", big)), two = await uploads.upload(project, me, sent("说明.txt", Buffer.from("照这个改")));
  assert.deepEqual([one.kind, one.width, one.height, one.sessionId, one.hasThumbnail, one.mediaType], ["image", 800, 600, null, true, "image/png"]);
  assert.deepEqual([two.kind, two.byteSize, two.hasThumbnail], ["file", 12, false]);
  assert.equal((await uploads.bytes(project, me, one.id, "thumb"))!.bytes.toString(), "small");
  assert.deepEqual((await uploads.bytes(project, me, one.id, "original"))!.bytes, big);
  assert.equal((await uploads.bytes(project, me, two.id, "thumb"))!.bytes.toString(), "照这个改");
  for (const [where, who, id] of [[project, "别人", one.id], [randomUUID(), me, one.id], [project, me, randomUUID()]] as const) assert.equal(await uploads.bytes(where, who, id, "original"), null);
});

test("the limits are those of an upload to a Session, and what is refused leaves nothing behind", async t => {
  const { uploads, lie } = await made(t, { limits: { projectBytes: 11 * 1048576 } });
  await assert.rejects(uploads.upload(project, me, { name: "空", dataBase64: "====" }), code("MEDIA_EMPTY"));
  await assert.rejects(uploads.upload(project, me, sent("大.png", png(10, 10, 10 * 1048576))), code("MEDIA_REFUSED"));
  await uploads.upload(project, me, sent("一.bin", Buffer.alloc(8 * 1048576)));
  // Two at once: only one of them fits.
  const both = await Promise.allSettled([2, 2].map((size, n) => uploads.upload(project, me, sent(`${n}.bin`, Buffer.alloc(size * 1048576)))));
  assert.deepEqual(both.map(value => value.status), ["fulfilled", "rejected"]);
  assert.equal((both[1] as PromiseRejectedResult).reason.code, "MEDIA_QUOTA");
  assert.equal(readdirSync(lie).length, 4);
  for (const [limit, expected] of [[{ storedBytes: async () => 9 * 1024 ** 3 }, "MEDIA_QUOTA"], [{ freeBytes: async () => 1024 }, "MEDIA_DISK_LOW"], [{ canWrite: () => false }, "FORBIDDEN"]] as const)
    await assert.rejects((await made(t, limit)).uploads.upload(project, me, sent("a.txt", Buffer.from("a"))), code(expected));
});

test("held for a Session all or none, shown in the order they came, and handed over under the same IDs as often as it takes", async t => {
  const { uploads, root, lie } = await made(t), session = randomUUID();
  const file = await uploads.upload(project, me, sent("a.txt", Buffer.from("一"))), picture = await uploads.upload(project, me, sent("b.png", png(800, 600)));
  await assert.rejects(uploads.hold(project, me, session, [file.id, randomUUID()], true), code("NOT_FOUND"));
  await assert.rejects(uploads.hold(project, "别人", session, [file.id], true), code("NOT_FOUND"));
  await assert.rejects(uploads.hold(project, me, session, [file.id, picture.id], false), code("IMAGE_INPUT_UNSUPPORTED"));
  assert.deepEqual(await uploads.place(project, session), []);
  // Not known yet whether it takes pictures: that is said once there is a Session.
  await uploads.hold(project, me, session, [picture.id, file.id, file.id], null);
  assert.deepEqual((await uploads.shown(project, session)).map(value => [value.mediaId, value.name]), [[file.id, "a.txt"], [picture.id, "b.png"]]);
  for (let again = 0; again < 2; again++) {
    const placed = await uploads.place(project, session);
    assert.deepEqual(placed.map(value => value.id), [file.id, picture.id]);
    assert.equal(readFileSync(join(root, placed[0]!.storageKey), "utf8"), "一");
    assert.equal(readFileSync(join(root, placed[1]!.thumbKey!), "utf8"), "small");
    // A copy that broke off is not taken for a whole one.
    writeFileSync(join(root, placed[0]!.storageKey), "");
  }
  rmSync(join(lie, picture.id));
  await assert.rejects(uploads.place(project, session), (error: any) => error.code === "MEDIA_NOT_STORED" && error.message === "「b.png」已经不在了。结束这个会话，重新开一个再带。");
  await uploads.release(project, session);
  assert.deepEqual([await uploads.shown(project, session), await uploads.place(project, session)], [[], []]);
});

test("once they are in a Session they are kept here no longer and count for nothing, but what another Session waits for stays", async t => {
  let slow: Promise<void> | null = null;
  const { uploads, lie } = await made(t, { limits: { projectBytes: 3 * 1048576 }, thumbnail: async () => { await slow; return false; } }), one = randomUUID(), two = randomUUID();
  const both = await uploads.upload(project, me, sent("a.bin", Buffer.alloc(1048576))), only = await uploads.upload(project, me, sent("b.bin", Buffer.alloc(1048576)));
  await uploads.hold(project, me, one, [both.id, only.id], true); await uploads.hold(project, me, two, [both.id], true);
  // At the same time, and neither finds half of what the other writes.
  for (let again = 0; again < 20; again++) await Promise.all([uploads.place(project, one), uploads.place(project, two)]);
  await (await uploads.handedOver(project, one)).cleared;
  assert.deepEqual([await uploads.bytes(project, me, only.id, "original"), (await uploads.shown(project, two)).length], [null, 1]);
  await uploads.upload(project, me, sent("c.bin", Buffer.alloc(1048576 + 1000)));
  // Somebody else's upload takes its time: asked for again meanwhile, the Session has nothing left to take, and not half of it.
  let go!: () => void; slow = new Promise(done => { go = done; });
  const other = uploads.upload(project, me, sent("d.png", png(800, 600))), { cleared } = await uploads.handedOver(project, two);
  assert.deepEqual([await uploads.place(project, two), readdirSync(lie).includes(both.id)], [[], true]);
  go(); await Promise.all([other, cleared]);
  assert.equal(readdirSync(lie).length, 4, "the two nobody sent yet, and what is known of them");
});

test("nobody sent it for a day: it goes; held for a Session that is not made yet it stays, however long that takes", async t => {
  const { uploads, lie, age } = await made(t), session = randomUUID();
  const sentOne = await uploads.upload(project, me, sent("a.txt", Buffer.from("一"))), unsent = await uploads.upload(project, me, sent("b.png", png(800, 600)));
  await uploads.hold(project, me, session, [sentOne.id], true);
  age(20);
  assert.equal(await uploads.sweep(async () => true), 0);
  assert.ok(await uploads.bytes(project, me, unsent.id, "original"));
  age(30);
  const fresh = await uploads.upload(project, me, sent("c.txt", Buffer.from("三")));
  assert.equal(await uploads.sweep(async (_, id) => id === session), 1);
  assert.deepEqual([await uploads.bytes(project, me, unsent.id, "original"), existsSync(join(lie, `${unsent.id}.thumb`))], [null, false]);
  assert.equal((await uploads.shown(project, session)).length, 1);
  // Its Session is made, or never was: one held a moment ago may still be on its way.
  age(0, ".held");
  await uploads.sweep(async () => false);
  assert.equal((await uploads.shown(project, session)).length, 1);
  age(2, ".held");
  assert.equal(await uploads.sweep(async () => false), 1);
  assert.deepEqual(await uploads.shown(project, session), []);
  assert.ok(await uploads.bytes(project, me, fresh.id, "original"));
});
