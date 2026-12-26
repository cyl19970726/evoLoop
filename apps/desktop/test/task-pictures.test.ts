/**
 * The pictures of a Task: only the attachments its revision fixes, each the same as the revision lists it, shown from this identity's copy when the
 * service cannot be reached, and gone with the copy.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { fixedDocuments, pictureType } from "../src/main/pictures";
import { requestHandler } from "../src/main/requests";
import { Store } from "../src/main/store";
import { picturesNamed } from "../src/renderer/pages/agent/Markdown";
import { external, pictureFor } from "../src/renderer/pages/task/place";
import type { TaskPictures } from "../src/shared/bridge";
import { uuid } from "./fixture/service";
import { client, see, seeLink, service, signedIn, tempDir } from "./fixture/setup";

const png = (seed: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed, 1, 2, 3]);
const svg = new TextEncoder().encode('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>');
const text = new TextEncoder().encode("<html>not a picture</html>");
const asset = (path: string, mediaType: string, bytes: Uint8Array, n: number) => ({ path, mediaType, size: bytes.length, blobId: uuid(800 + n), contentHash: createHash("sha256").update(bytes).digest("hex") });
const taskId = uuid(700), good = uuid(710), bad = uuid(720), content = uuid(730);
const detail = { task: { id: taskId, version: 1 }, links: [], impacts: [], decisions: [],
  revision: { id: uuid(701), taskId, contentDocumentId: content, contentRevisionId: uuid(731), basisSetId: uuid(702),
    visualEvidence: { affectsInterface: true, documents: [{ documentId: good, revisionId: uuid(711) }] } },
  basis: { id: uuid(702), taskId, taskRevisionId: uuid(701), sealed: true, members: [{ documentId: content, revisionId: uuid(731) }, { documentId: bad, revisionId: uuid(721) }] } };
const documents: Record<string, Array<{ listed: Uint8Array; sent: Uint8Array; path: string; mediaType: string }>> = {
  [good]: [{ path: "current/before.png", mediaType: "image/png", listed: png(1), sent: png(1) }, { path: "target/after.svg", mediaType: "image/svg+xml", listed: svg, sent: svg },
    { path: "style.css", mediaType: "text/css", listed: text, sent: text }],
  [bad]: [{ path: "changed.png", mediaType: "image/png", listed: png(2), sent: png(3) }, { path: "page.png", mediaType: "image/png", listed: text, sent: text }],
};

/** The made-up service sends no heartbeat, and reading large pictures can take longer than the silence after which the other tests'
 *  link is given up and made again. Asked in that gap, a picture is "not read yet" and the test fails for no fault of the reading. */
const patient = { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, link: { firstWaitMs: 20, silenceMs: 60_000 } } };
async function open(t: TestContext) {
  const from = await service(t), dir = tempDir(t), app = client(t, dir, undefined, patient);
  /** What was asked of the service: whose list, and which files. */
  const lists: string[] = [], files: string[] = [], cannot = new Set<string>();
  /** Lists that stand on the second page. */
  const older = new Set<string>();
  from.routes = (method, path) => {
    if (method !== "GET") return null;
    if (path === `/tasks/${taskId}`) return { status: 200, body: detail };
    const [, listOf] = /^\/documents\/([^/]+)\/revisions$/.exec(path) ?? [];
    if (listOf) {
      lists.push(listOf);
      const revisionId = listOf === good ? uuid(711) : uuid(721);
      if (older.delete(listOf)) return { status: 200, body: { items: [{ id: uuid(999), assetsManifest: [] }], nextCursor: "next" } };
      return { status: 200, body: { items: [{ id: revisionId, assetsManifest: documents[listOf]!.map((file, n) => asset(file.path, file.mediaType, file.listed, n)) }], nextCursor: null } };
    }
    const [, documentId, blobId] = /^\/documents\/([^/]+)\/revisions\/[^/]+\/assets\/([^/]+)$/.exec(path) ?? [];
    if (!documentId) return null;
    const file = documents[documentId]!.find((_, n) => uuid(800 + n) === blobId)!;
    files.push(file.path);
    if (cannot.has(file.path)) return { status: 409, body: { code: "ORIGINAL_UNAVAILABLE", message: "Fixed resource is unavailable" } };
    return { status: 200, body: { base64: Buffer.from(file.sent).toString("base64") } };
  };
  const spaceId = await signedIn(app, from);
  await seeLink(app, spaceId).until(link => link.state === "online");
  return { from, dir, app, spaceId, lists, files, cannot, older };
}
async function pictures(app: ReturnType<typeof client>, spaceId: string): Promise<TaskPictures> {
  const reply = await requestHandler(app, async () => undefined)("task.pictures", { spaceId, taskId }) as { ok: boolean; value: TaskPictures };
  assert.equal(reply.ok, true);
  return reply.value;
}
const told = (found: TaskPictures) => found.pictures.map(item => [item.path, item.side, item.evidence, item.bytes ? [...item.bytes].length : item.problem]);

test("a Document's revision gives its own attachments and no other document's", async t => {
  const { app, spaceId, lists, files } = await open(t);
  const reply = await requestHandler(app, async () => undefined)("document.pictures", { spaceId, documentId: bad, revisionId: uuid(721) }) as { ok: boolean; value: TaskPictures };
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.value.pictures.map(item => item.path), ["changed.png", "page.png"]);
  assert.deepEqual([lists, files.sort()], [[bad], ["changed.png", "page.png"]]);
});

test("only what the revision fixes is read, and only what is the same as it lists is handed to the page", async t => {
  const { app, spaceId, lists, files, older } = await open(t);
  older.add(good);
  const found = await pictures(app, spaceId);
  assert.deepEqual(told(found), [["current/before.png", "current", true, 12], ["target/after.svg", "target", true, svg.length],
    ["changed.png", null, false, "这张图和登记的对不上，没有显示。"], ["page.png", null, false, "这个附件不是能显示的图片。"]]);
  assert.equal(found.unread, false);
  assert.deepEqual(lists, [good, good, bad], "page by page until it is found, and never the body's own document");
  assert.deepEqual(files.splice(0).sort(), ["changed.png", "current/before.png", "page.png", "target/after.svg"], "nothing that is no picture");
  // A fixed revision does not change: neither its list nor a picture is read again. One that came out wrong is asked for again.
  await pictures(app, spaceId);
  assert.deepEqual([lists.length, files], [3, ["changed.png"]]);
});

test("offline, what was read is shown and the rest is unread; signed out, it is gone", async t => {
  const { from, dir, app, spaceId } = await open(t);
  const page = see(app, spaceId, { name: "task", id: taskId });
  await page.until(item => item.data !== null);
  await pictures(app, spaceId);
  app.stop();
  from.stranger = { status: 502, body: "gateway" };
  const again = client(t, dir);
  await again.start();
  await seeLink(again, spaceId).until(link => link.state !== "online");
  const offline = await pictures(again, spaceId);
  // Each stands for itself: the one that came wrong has nothing here, and takes neither the good ones nor the other with it.
  assert.deepEqual(told(offline).map(item => [item[0], item[3]]), [["current/before.png", 12], ["target/after.svg", svg.length],
    ["changed.png", "这张图还没读到。"], ["page.png", "这个附件不是能显示的图片。"]]);
  // Every list is on this computer: a name that is not in one is known not to be attached.
  assert.deepEqual([offline.unread, offline.unlisted], [true, false]);
  assert.equal((await again.logout(spaceId, false)).ok, true);
  assert.deepEqual(readdirSync(join(dir, "spaces")).filter(name => name.startsWith(spaceId)), []);
});

test("a good picture beside a wrong one is kept for offline, and past the limit a picture is named and said to be left out", async t => {
  const { from, dir, app, spaceId, files } = await open(t), before = documents[bad]!;
  t.after(() => { documents[bad] = before; });
  const many = Array.from({ length: 30 }, (_, n) => ({ path: `shots/${n}.png`, mediaType: "image/png", listed: png(10 + n), sent: png(10 + n) }));
  documents[bad] = [{ path: "changed.png", mediaType: "image/png", listed: png(2), sent: png(3) }, ...many];
  const page = see(app, spaceId, { name: "task", id: taskId });
  await page.until(item => item.data !== null);
  const found = await pictures(app, spaceId);
  // Thirty are taken up, by the lists: two of the other document, the one that then comes wrong, and twenty-seven more.
  assert.equal(found.pictures.filter(item => item.bytes).length, 29);
  assert.deepEqual(told(found).slice(-4).map(item => [item[0], item[3]]), [["shots/26.png", 12], ["shots/27.png", "图太多，这张没取。"], ["shots/28.png", "图太多，这张没取。"], ["shots/29.png", "图太多，这张没取。"]]);
  // What is not shown is not asked for.
  assert.equal(files.length, 30);
  assert.ok(!files.some(path => /shots\/2[789]\.png/.test(path)));
  app.stop();
  from.stranger = { status: 502, body: "gateway" };
  const again = client(t, dir);
  await again.start();
  await seeLink(again, spaceId).until(link => link.state !== "online");
  const offline = await pictures(again, spaceId);
  assert.equal(offline.pictures.filter(item => item.bytes).length, 29);
  assert.equal(offline.pictures.find(item => item.path === "changed.png")!.problem, "这张图还没读到。");
  assert.equal(files.length, 30);
});

test("a picture gone from this computer that the service cannot give takes none of the good ones with it", async t => {
  const { dir, app, spaceId, lists, files, cannot } = await open(t);
  await pictures(app, spaceId);
  app.stop();
  const copy = new DatabaseSync(join(dir, "spaces", `${spaceId}.sqlite`));
  copy.prepare("DELETE FROM picture WHERE hash = ?").run(createHash("sha256").update(png(1)).digest("hex"));
  copy.close();
  cannot.add("current/before.png");
  files.length = lists.length = 0;
  const again = client(t, dir);
  await again.start();
  await seeLink(again, spaceId).until(link => link.state === "online");
  const found = await pictures(again, spaceId);
  assert.deepEqual(told(found).map(item => [item[0], item[3]]), [["current/before.png", "服务读不出这张图。"], ["target/after.svg", svg.length],
    ["changed.png", "这张图和登记的对不上，没有显示。"], ["page.png", "这个附件不是能显示的图片。"]]);
  assert.deepEqual([files.sort(), lists, found.unread], [["changed.png", "current/before.png"], [], false]);
});

test("large pictures past the size limit are not asked for, and those shown do not push each other out of what is kept", async t => {
  const { app, spaceId, files } = await open(t), before = documents[bad]!;
  t.after(() => { documents[bad] = before; });
  const large = (seed: number) => { const bytes = new Uint8Array(9 * 1024 * 1024); bytes.set(png(seed)); return bytes; };
  documents[bad] = [1, 2, 3, 4, 5].map(n => { const bytes = large(20 + n); return { path: `large/${n}.png`, mediaType: "image/png", listed: bytes, sent: bytes }; });
  const found = await pictures(app, spaceId);
  assert.deepEqual(found.pictures.slice(2).map(item => item.bytes ? "shown" : item.problem), ["shown", "shown", "shown", "图太多，这张没取。", "图太多，这张没取。"]);
  assert.equal(files.length, 5);
  files.length = 0;
  await pictures(app, spaceId);
  assert.deepEqual(files, [], "all that is shown is still here");
});

test("a file made to keep a pattern busy is answered at once, and a drawing may open with long comments", () => {
  const bytes = (words: string) => new TextEncoder().encode(words);
  const hostile = ["<!---->".repeat(146), `${"<!---->".repeat(146_000)}<sv`, "<!--".repeat(100_000), "<!DOCTYPE [".repeat(100_000), "<?".repeat(100_000), " \n".repeat(500_000)];
  for (const words of hostile) {
    const file = bytes(words), started = performance.now();
    assert.equal(pictureType(file), null);
    assert.ok(performance.now() - started < 100, `${words.slice(0, 12)}… took ${Math.round(performance.now() - started)} ms`);
  }
  assert.deepEqual([
    `<!-- ${"a licence ".repeat(400)} -->\n<svg/>`,
    `\ufeff<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [<!ENTITY a ">">]>\n<SVG >`,
    "<svgfoo/>", "<!-- <svg> -->", "text <svg/>",
  ].map(words => pictureType(bytes(words))), ["image/svg+xml", "image/svg+xml", null, null, null]);
});

test("pictures kept on this computer go with what came from the service, and the least lately used go first", t => {
  const store = new Store(join(tempDir(t), "copy.sqlite"));
  t.after(() => store.close());
  store.putPicture("a", new Uint8Array(40), 100);
  store.putPicture("b", new Uint8Array(40), 100);
  store.putPicture("c", new Uint8Array(40), 100);
  assert.deepEqual(["a", "b", "c"].map(hash => store.picture(hash)?.length ?? 0), [0, 40, 40]);
  store.keepOnlyOwnWords();
  assert.equal(store.picture("c"), null);
  store.putPicture("d", new Uint8Array(1));
  store.deleteContent();
  assert.equal(store.picture("d"), null);
});

test("a picture is what its bytes say, and a place in the words finds one attachment or none", () => {
  assert.deepEqual([png(1), new Uint8Array([0xff, 0xd8, 0xff, 0]), new TextEncoder().encode("GIF89a.."), new TextEncoder().encode("RIFF0000WEBPVP8 "), svg, text,
    new TextEncoder().encode("BM....")].map(pictureType), ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", null, null]);
  assert.deepEqual(fixedDocuments({ ...detail, basis: { ...detail.basis, id: uuid(799) } } as never).map(item => item.documentId), [good], "a basis of another revision says nothing");
  const all = [{ path: "current/a.png", evidence: true }, { path: "target/a.png", evidence: true }, { path: "shots/b 1.png", evidence: false }];
  assert.deepEqual(["current/a.png", "./target/a.png", "b%201.png", "a.png", "other/b 1.png", "no.png"].map(src => pictureFor(src, all)?.path ?? null),
    ["current/a.png", "target/a.png", "shots/b 1.png", null, null, null]);
  assert.deepEqual(["https://example.com/a.png", "//example.com/a.png", "data:image/png;base64,AA", "current/a.png"].map(external), [true, true, true, false]);
  assert.deepEqual(picturesNamed("前面 ![甲](a.png)\n\n- ![乙](b.png)\n\n`![丙](c.png)`"), ["a.png", "b.png"]);
});
