/** A Document in web format, shown in a view of its own: what of it is read, what its address answers with, what may be asked for from inside it. */
import assert from "node:assert/strict";
import test from "node:test";
import { ServiceError, UnreachableError } from "../src/main/api";
import type { WebdocHost } from "../src/main/webdoc-host";
import { allowedFrom, answerWebdoc, blockedFrom, readWebdoc, type ReadOriginal, type Webdoc } from "../src/main/webdoc-source";
import { requestHandler } from "../src/main/requests";
import { client, seeLink, service, signedIn, tempDir } from "./fixture/setup";
import { uuid } from "./fixture/service";

const project = uuid(1), documentId = uuid(901), revisionId = uuid(902);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const page = '<!doctype html><link rel="stylesheet" href="look.css"><img src="shots/one.png"><img src="shots/two.png">';
/** The same page as it is handed to the view: its link says first what it is. */
const given = page.replace("<link", '<link rel="stylesheet"');
const manifest = [{ path: "look.css", mediaType: "text/css", blobId: uuid(911) }, { path: "shots/one.png", mediaType: "image/png", blobId: uuid(912) }];
const revision = { entrypoint: "target.html", format: "html", payloadRef: uuid(910), assetsManifest: manifest };
const base = `/documents/${documentId}/revisions/${revisionId}`;
const whole = { status: "available", body: page, revision,
  assets: [{ path: "look.css", mediaType: "text/css", base64: Buffer.from("img{max-width:100%}").toString("base64") }, { path: "shots/one.png", mediaType: "image/png", base64: png.toString("base64") }] };

/** The service's answers by the end of the path; an Error is thrown. */
function reads(answers: Record<string, unknown>): { read: ReadOriginal; asked: string[] } {
  const asked: string[] = [];
  return { asked, read: async <T>(path: string) => {
    asked.push(path);
    const key = Object.keys(answers).find(end => path.endsWith(end));
    if (!key) throw new ServiceError(404, "NOT_FOUND", "not here");
    if (answers[key] instanceof Error) throw answers[key];
    return answers[key] as T;
  } };
}
const opened = async (read: ReadOriginal): Promise<Webdoc> => {
  const got = await readWebdoc(read, project, documentId, revisionId);
  assert.ok("files" in got, JSON.stringify(got));
  return got;
};
const at = (doc: Webdoc, path: string, method = "GET") => answerWebdoc(doc, `evoloop-webdoc://here/${path}`, method);
const text = (body: Uint8Array | string) => typeof body === "string" ? body : Buffer.from(body).toString();

test("the Document and its registered files are answered at their own paths, under a policy that runs and fetches nothing", async () => {
  const doc = await opened(reads({ [`${base}/original`]: whole }).read);
  assert.equal(doc.entry, "target.html");
  const entry = at(doc, "target.html");
  assert.equal(entry.status, 200);
  assert.equal(entry.headers["Content-Type"], "text/html; charset=utf-8");
  assert.equal(text(entry.body), given);
  const policy = entry.headers["Content-Security-Policy"]!;
  for (const rule of ["default-src 'none'", "script-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "sandbox"])
    assert.ok(policy.includes(rule), rule);
  assert.equal(entry.headers["X-DNS-Prefetch-Control"], "off");
  assert.equal(at(doc, "look.css").headers["Content-Type"], "text/css");
  assert.deepEqual(Buffer.from(at(doc, "shots/one.png").body as Uint8Array), png);
  assert.equal(at(doc, "shots/one.png").lacking, undefined);
});

test("what the Document asks for and is not there is named; a picture is answered with a picture saying so", async () => {
  const doc = await opened(reads({ [`${base}/original`]: whole }).read);
  const gone = at(doc, "shots/two.png");
  assert.equal(gone.status, 200);
  assert.equal(gone.headers["Content-Type"], "image/svg+xml");
  assert.ok(text(gone.body).includes("这张图没读到"));
  assert.deepEqual(gone.lacking, { path: "shots/two.png", picture: true });
  // A picture by what is asked for, when its name has no ending.
  const bare = answerWebdoc(doc, "evoloop-webdoc://here/shots/one", "GET", "image/avif,image/webp,*/*");
  assert.deepEqual([bare.status, bare.headers["Content-Type"], bare.lacking], [200, "image/svg+xml", { path: "shots/one", picture: true }]);
  const style = at(doc, "look2.css");
  assert.deepEqual([style.status, style.lacking], [404, { path: "look2.css", picture: false }]);
  // The browser asks for this by itself; the Document did not.
  assert.equal(at(doc, "favicon.ico").lacking, undefined);
  assert.equal(at(doc, "%2e%2e/%2e%2e/etc/hosts").status, 404);
  assert.equal(at(doc, "target.html", "POST").status, 404);
});

test("a file's type that cannot go in a header is not put there", async () => {
  const odd = { ...whole, assets: [{ path: "a.bin", mediaType: "图/片", base64: "AA==" }] };
  const doc = await opened(reads({ [`${base}/original`]: odd }).read);
  assert.equal(at(doc, "a.bin").headers["Content-Type"], "application/octet-stream");
});

test("with one registered picture unreadable, the rest is read piece by piece and that one is named", async () => {
  const { read, asked } = reads({
    [`${base}/original`]: { status: "unavailable", reason: "hash_mismatch", revision },
    [`${base}/body?limit=8192`]: { body: page.slice(0, 20), nextCursor: "20" },
    [`${base}/body?limit=8192&cursor=20`]: { body: page.slice(20), nextCursor: null },
    [`${base}/assets/${uuid(911)}`]: { base64: Buffer.from("img{}").toString("base64") },
    [`${base}/assets/${uuid(912)}`]: new ServiceError(409, "ORIGINAL_UNAVAILABLE", "Original hash mismatch"),
  });
  const doc = await opened(read);
  assert.equal(text(at(doc, "target.html").body), given);
  assert.equal(text(at(doc, "look.css").body), "img{}");
  const lost = at(doc, "shots/one.png");
  assert.ok(text(lost.body).includes("这张图没读到"));
  assert.equal(lost.lacking?.path, "shots/one.png");
  assert.equal(asked.length, 5);
});

test("a service that could not give one file just now is not a file that is gone", async () => {
  const down = new ServiceError(503, "RESULT_UNCONFIRMED", "try again");
  const got = await readWebdoc(reads({
    [`${base}/original`]: { status: "unavailable", reason: "hash_mismatch", revision },
    [`${base}/body?limit=8192`]: { body: page, nextCursor: null },
    [`${base}/assets/${uuid(911)}`]: { base64: "" },
    [`${base}/assets/${uuid(912)}`]: down,
  }).read, project, documentId, revisionId);
  assert.deepEqual(got, { problem: "服务现在读不出这份文档，过一会儿再试。", offline: false });
});

test("what cannot be opened says why, and sends nobody elsewhere", async () => {
  const said = async (answer: unknown, online = false) => {
    const got = await readWebdoc(reads({ [`${base}/original`]: answer }).read, project, documentId, revisionId, () => online);
    return "problem" in got ? got.problem : "opened";
  };
  assert.equal(await said(new ServiceError(403, "FORBIDDEN", "no")), "你没有看这份文档的权限。");
  assert.equal(await said(new ServiceError(404, "NOT_FOUND", "no")), "服务上找不到这份文档。");
  assert.equal(await said(new ServiceError(503, "RESULT_UNCONFIRMED", "no")), "服务现在读不出这份文档，过一会儿再试。");
  // Connected, and yet no answer in time: that is not the network being gone.
  assert.equal(await said(new UnreachableError("no answer"), true), "这份文档这次没读完，再试一次。");
  assert.equal(await said({ status: "unavailable", reason: "bundle_too_large", revision }), "这份文档超过 16 MB，这里打不开。");
  assert.equal(await said({ status: "unavailable", reason: "missing_payload", revision: { ...revision, payloadRef: null } }), "这份文档的原件读不到。");
  assert.equal(await said(new UnreachableError("no answer")), "现在连不上服务，连上以后自己读。");
  await assert.rejects(readWebdoc(reads({ [`${base}/original`]: new ServiceError(401, "UNAUTHENTICATED", "no") }).read, project, documentId, revisionId), ServiceError);
});

test("every link says again, in front, whether it is a stylesheet, and every frame is emptied; no tag is renamed", async () => {
  const sheets = ['<link rel="stylesheet" href="look.css">', "<link href='a.css' rel=stylesheet media=\"print\" />", '<LINK REL="stylesheet" TYPE="text/css" HREF="a.css">',
    '<link rel="stylesheet" id="main" integrity="sha256-x" title="t" data-x href="look.css">', '<link data-a=">" rel="STYLESHEET dns-prefetch" href="look.css">'];
  const others = ['<link rel="dns-prefetch" href="https://x.example">', '<LINK/rel=dns-prefetch href=//x.example>', '<link rel="dns-&#112;refetch" href="https://x.example">',
    '<link rel="preconnect" href="https://x.example">', '<link data-a=">" rel="dns-prefetch" href="https://x.example">', '<link\nrel="prefetch" href="https://x.example">',
    // Read by a browser these are a `type` that goes on to the next real space, and then a real `rel`.
    '<link type=a\u00a0media="x rel=dns-prefetch href=https://x.example x">', '<link type=a\u000bmedia="x rel=dns-prefetch href=https://x.example x">',
    '<link rel="icon" href="i.png">'];
  const rest = ['<iframe srcdoc="&lt;link rel=dns-prefetch href=https://x.example&gt;"></iframe>', "<p>文字里的 link 不算</p>"];
  const body = ["<head>", ...sheets, ...others, "</head>", ...rest].join("\n");
  const doc = await opened(reads({ [`${base}/original`]: { ...whole, body } }).read);
  const served = text(at(doc, "target.html").body);
  const front = (tag: string, words: string) => tag.replace(/^<(link|iframe)/i, found => `${found} ${words}`);
  assert.equal(served, ["<head>", ...sheets.map(tag => front(tag, 'rel="stylesheet"')), ...others.map(tag => front(tag, 'rel="off"')), "</head>", front(rest[0]!, 'srcdoc=""'), rest[1]!].join("\n"));
});

test("a picture or stylesheet from outside, stopped by the policy, is named", () => {
  assert.deepEqual(blockedFrom(`Loading the image 'https://x.example/a.png' violates the following Content Security Policy directive: "img-src 'self' data:". The action has been blocked.`), { path: "https://x.example/a.png", picture: true });
  assert.deepEqual(blockedFrom(`Loading the stylesheet 'http://x.example/a.css' violates the following Content Security Policy directive: "style-src 'self'".`), { path: "http://x.example/a.css", picture: false });
  assert.equal(blockedFrom(`Framing 'http://x.example/' violates the following Content Security Policy directive: "frame-src 'none'".`), null);
  assert.equal(blockedFrom("Blocked script execution in 'evoloop-webdoc://d1/target.html' because the document's frame is sandboxed."), null);
  // Written without a scheme it takes the view's own, and is outside all the same; fonts and sounds too.
  assert.deepEqual(blockedFrom(`Loading the image 'evoloop-webdoc://cdn.example.com/a.png' violates the following Content Security Policy directive: "img-src 'self' data:".`), { path: "//cdn.example.com/a.png", picture: true });
  assert.deepEqual(blockedFrom(`Loading the font 'https://x.example/f.woff2' violates the following Content Security Policy directive: "font-src 'self' data:".`), { path: "https://x.example/f.woff2", picture: false });
  // Said of sound and film with two spaces (seen in Electron).
  assert.deepEqual(blockedFrom(`Loading media from  'https://x.example/a.mp4' violates the following Content Security Policy directive: "media-src 'self' data:".`), { path: "https://x.example/a.mp4", picture: false });
});

test("from inside the Document only its own address is asked for", () => {
  const own = "evoloop-webdoc://abc";
  assert.equal(allowedFrom(own, `${own}/shots/one.png`), true);
  assert.equal(allowedFrom(own, "data:image/png;base64,AA=="), true);
  for (const url of ["https://example.com/a.png", "http://127.0.0.1:4318/api", "evoloop-webdoc://other/target.html", "evoloop-webdoc://abcd/x", "evoloop-desktop://app/index.html", "file:///etc/hosts", "ws://example.com/"])
    assert.equal(allowedFrom(own, url), false, url);
});

test("once the project is left, nothing more of a Document is read", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from), engine = app.opened(spaceId)!.engine;
  await seeLink(app, spaceId).until(view => view.state === "online", "the link");
  await app.logout(spaceId, true);
  const before = from.requests.length;
  const got = await engine.webdoc(documentId, revisionId);
  assert.ok("problem" in got);
  assert.deepEqual(from.requests.slice(before).filter(path => path.includes("/original")), []);
});

test("the page asks for a Document by its revision; leaving the project drops what was open", async t => {
  const calls: unknown[][] = [];
  const host = new Proxy({}, { get: (_target, name: string) => (...args: unknown[]) => { calls.push([name, ...args]); return name === "watch" ? () => undefined : name === "still" ? Promise.resolve(null) : undefined; } }) as WebdocHost;
  const from = await service(t), app = client(t, tempDir(t), undefined, { webdoc: host }), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  const of = { spaceId, documentId, revisionId }, rect = { x: 850, y: 195, width: 590, height: 700 };
  assert.deepEqual(await ask("webdoc.show", { ...of, rect, zoom: 1 }), { ok: true, value: null });
  assert.deepEqual(await ask("webdoc.hide", of), { ok: true, value: null });
  assert.equal((await ask("webdoc.show", { ...of, rect, zoom: 10 }) as { ok: boolean }).ok, false);
  assert.deepEqual(await ask("webdoc.retry", of), { ok: true, value: null });
  const [show, hide, again] = calls;
  assert.deepEqual(again, ["retry", of]);
  assert.deepEqual(show!.slice(0, 3), ["show", of, { rect, zoom: 1 }]);
  assert.equal(typeof show![3], "function");
  assert.deepEqual(hide, ["hide", of]);
  await app.logout(spaceId, true);
  assert.deepEqual(calls.at(-1), ["drop", spaceId]);
});
