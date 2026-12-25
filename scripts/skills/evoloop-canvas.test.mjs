// The canvas skill (.agents/skills/evoloop-canvas): edits to a board stay cuts in its text, a person's and an agent's edits are put together, nothing
// reaches outside the canvas folder or answers another website, and one real round through the page in a headless Chrome when this machine has one.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const skill = resolve(fileURLToPath(import.meta.url), "../../../.agents/skills/evoloop-canvas"), cli = join(skill, "canvas.mjs"), run = promisify(execFile);
const source = await import(join(skill, "lib/source.mjs")), format = await import(join(skill, "lib/format.mjs"));
const { Folder, hash } = await import(join(skill, "lib/folder.mjs")), { serve } = await import(join(skill, "lib/server.mjs")), { findChrome } = await import(join(skill, "lib/chrome.mjs"));

const made = [];
after(async () => { for (const dir of made) await rm(dir, { recursive: true, force: true }); });
const fresh = async () => { const dir = await mkdtemp(join(tmpdir(), "canvas-")); made.push(dir); return dir; };
const board = inside => `<!doctype html>\n<html><head><style>p > b { color: #a00 }</style></head>\n<body>\n<div style="width:600px;height:300px;font:16px sans-serif">\n  <h1 style="margin:0; color: #111">退款</h1>\n  <p>一共 <b>12</b> 笔</p>\n${inside ?? ""}</div>\n</body></html>\n`;
const idOf = (html, tag) => source.find(source.parse(html).root, el => el.tag === tag).id;

test("an edit is a cut in the text: everything else stays byte for byte", () => {
  const html = board(), h1 = idOf(html, "h1"), p = idOf(html, "p");
  assert.equal(source.setInner(html, h1, "退款三步"), html.replace(">退款<", ">退款三步<"));
  assert.equal(source.setStyle(html, h1, { color: "blue" }), html.replace("color: #111", "color: blue"));
  assert.equal(source.setStyle(source.setStyle(html, p, { color: "blue" }), p, { color: null }), html, "a style put on and taken off leaves nothing");
  assert.ok(!source.remove(html, p).includes("12"));
  assert.equal(source.setAttr(html, h1, "title", "说 \"好\" & <b>").match(/title="([^"]*)"/)[1], "说 &quot;好&quot; &amp; &lt;b>".replace("<b>", "&lt;b>"));
});

test("markup that is not tidy is still read as a browser would", () => {
  const html = `<body><!-- <h1>not this</h1> --><ul><li>甲<li>乙</ul><script>if (a < b) document.write("<h1>nor this</h1>")</script><br><img src=a.png><p>x</body>`, doc = source.parse(html);
  assert.ok(!source.find(doc.root, el => el.tag === "h1"));
  assert.equal([...source.walk(doc.root)].filter(el => el.tag === "li").length, 2);
  for (const el of source.walk(doc.root)) assert.ok(el.start <= el.openEnd && el.openEnd <= el.end, el.tag);
});

test("two edits in different places are put together, in the same place they are not", () => {
  const base = board(), mine = source.setInner(base, idOf(base, "h1"), "退款三步"), theirs = base.replace("<b>12</b>", "<b>13</b>");
  const both = source.merge(base, mine, theirs);
  assert.ok(both.includes("退款三步") && both.includes("<b>13</b>"));
  assert.equal(source.merge(base, mine, source.setInner(base, idOf(base, "h1"), "别的")), null);
  // Asked to take the person's: only the place both touched is theirs, the rest of what the agent wrote stays.
  assert.equal(source.merge(base, mine, source.setInner(theirs, idOf(base, "h1"), "别的"), true), both);
  assert.equal(source.merge(base, base, theirs), theirs);
});

test("a thing moved while another edits is there once afterwards, and so is everything nobody touched", () => {
  const cards = ["收单", "打款", "通知", "归档"], html = list => `<div>${list.map(name => `<section><h3>${name}</h3><p>${name}的说明</p></section>`).join("")}</div>`, base = html(cards);
  for (const from of [0, 1, 2, 3]) for (const to of [0, 1, 2, 3]) for (const edited of cards) for (const first of [false, true]) {
    const order = [...cards]; order.splice(to, 0, ...order.splice(from, 1));
    const both = source.merge(base, base.replace(`<h3>${edited}<`, `<h3>${edited}（人）<`), html(order).replace("<h3>收单<", "<h3>收单（机）<"), first);
    if (both === null) continue;
    for (const name of cards) assert.equal(both.split(`<p>${name}的说明</p>`).length, 2, `${name}: ${from}→${to}, ${edited}`);
    assert.match(both, new RegExp(`<h3>${edited}（人）[^<]*</h3><p>${edited}的说明`), "the words are over the text they were written over");
  }
});

test("a piece is found again after someone wrote around it, and is not mistaken for another when it is gone", () => {
  const was = board(), p = idOf(was, "p"), more = was.replace("  <p>一共", "  <h2>新加的</h2>\n  <p>一共");
  assert.equal(source.refind(was, more, p), idOf(more, "p"));
  assert.notEqual(source.refind(was, more, p), p);
  assert.equal(source.refind(was, source.remove(was, p), p), null);
  // Many at once, four in a row with two of them alike, the first taken away: each finds itself, not its neighbour.
  const row = `<div>${["甲", "乙", "丙", "丙"].map(say => `<p>${say}</p>`).join("")}</div>`, all = html => [...source.walk(source.parse(html).root)].filter(el => el.tag === "p").map(el => el.id), left = source.remove(row, all(row)[0]);
  assert.deepEqual(all(row).map(source.finder(row, left)), [null, ...all(left)]);
});

test("the index is made whole and keeps what it does not know", () => {
  const { index, trouble } = format.readIndex({ v: 3, mine: 1, boards: { "a.html": { x: 5, y: 6, w: 100, h: 100, kept: true }, "gone.html": {} }, order: ["gone.html"] }, ["a.html", "new.html"]);
  assert.equal(index.mine, 1); assert.equal(index.boards["a.html"].kept, true);
  assert.deepEqual(index.order, ["a.html", "new.html"]);
  assert.equal(trouble.length, 2);
  assert.ok(!format.overlap(index.boards["a.html"], index.boards["new.html"]), "a board nobody placed is put where nothing is");
});

test("names and links do not lead out of the folder", async () => {
  for (const bad of ["../a.html", "/etc/passwd", "a/../../b.html", ".canvas/x.html", "a//b.html", "", null, "a\\..\\b.html"]) assert.equal(format.safePath(bad), false, String(bad));
  assert.equal(format.safePath("第一页/退款.dc.html"), true);
  const dir = await fresh(), out = await fresh();
  await writeFile(join(out, "secret.html"), "no"); await writeFile(join(dir, "canvas.json"), "{}"); await symlink(out, join(dir, "way"));
  const folder = new Folder(dir);
  assert.throws(() => folder.at("way/secret.html"), /外面/);
  await assert.rejects(folder.save({ files: [{ path: "way/new.html", text: "x", base: null }] }), /外面/);
  assert.equal(existsSync(join(out, "new.html")), false);
});

test("a person's edit does not undo an agent's, and says so when both touched one place", async () => {
  const dir = await fresh(), base = board();
  await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), base);
  const folder = new Folder(dir), mine = source.setInner(base, idOf(base, "h1"), "退款三步");
  await writeFile(join(dir, "a.dc.html"), base.replace("12", "13"));
  const first = await folder.save({ files: [{ path: "a.dc.html", text: mine, base: hash(base), from: base }] });
  assert.equal(first.ok, true);
  const now = await readFile(join(dir, "a.dc.html"), "utf8");
  assert.ok(now.includes("退款三步") && now.includes("13"));
  await writeFile(join(dir, "a.dc.html"), now.replace("退款三步", "退款四步"));
  const second = await folder.save({ files: [{ path: "a.dc.html", text: now.replace("退款三步", "退款五步"), base: hash(now), from: now }] });
  assert.deepEqual([second.ok, second.clash], [false, ["a.dc.html"]]);
  assert.ok((await readFile(join(dir, "a.dc.html"), "utf8")).includes("退款四步"), "what the agent wrote stays");
});

test("an index that cannot be read is left as it is, and the boards are still saved", async () => {
  const dir = await fresh(), base = board(), broken = `{ "v": 3, "boards": { "a.dc.html": { "x": 7 } },, }`;
  await writeFile(join(dir, "canvas.json"), broken); await writeFile(join(dir, "a.dc.html"), base);
  const folder = new Folder(dir), text = base.replace("12", "14");
  const said = await folder.save({ files: [{ path: "a.dc.html", text, base: hash(base), from: base }], index: { value: { v: 3, boards: {}, order: [], notes: {}, pages: [] }, base: null } }).catch(error => ({ error }));
  assert.equal(await readFile(join(dir, "canvas.json"), "utf8"), broken);
  assert.equal(await readFile(join(dir, "a.dc.html"), "utf8"), text, JSON.stringify(said));
  await assert.rejects(folder.keep("第一版"), /读不懂/);
});

test("boards added by several agents in one moment are all there", async () => {
  const dir = join(await fresh(), "一起"), names = ["A", "B", "C", "D"].map(name => `${name}.dc.html`);
  await run(process.execPath, [cli, "new", dir, "--title", "一起"]);
  await Promise.all(names.map(name => run(process.execPath, [cli, "add", dir, name, "--title", name, "--w", "400", "--h", "300"])));
  const index = JSON.parse(await readFile(join(dir, "canvas.json"), "utf8")), boards = names.map(name => index.boards[name]);
  assert.ok(boards.every(Boolean), Object.keys(index.boards).join());
  for (const [i, one] of boards.entries()) for (const other of boards.slice(i + 1)) assert.ok(!format.overlap(one, other), "none lies on another");
  // The same when a program died holding the lock: they take it away once, and none walks in on another.
  const late = ["E", "F", "G", "H", "I"].map(name => `${name}.dc.html`), lock = join(dir, ".canvas/lock"), old = new Date(Date.now() - 60_000), gone = await run(process.execPath, ["-p", "process.pid"]);
  await writeFile(lock, `${gone.stdout.trim()} left`); await utimes(lock, old, old);
  await Promise.all(late.map(name => run(process.execPath, [cli, "add", dir, name, "--title", name, "--w", "400", "--h", "300"])));
  const then = JSON.parse(await readFile(join(dir, "canvas.json"), "utf8"));
  assert.deepEqual([...names, ...late].filter(name => !then.boards[name]), []);
  assert.ok(!existsSync(lock) && !existsSync(`${lock}.old`));
});

test("only this page may write: other sites and other names for this machine get nothing", async () => {
  const dir = await fresh();
  await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), board());
  const made = await serve(new Folder(dir)), { port } = new URL(made.url);
  const ask = (method, path, headers, body) => new Promise((done, fail) => { const one = request({ host: "127.0.0.1", port, method, path, headers }, back => { back.resume(); back.on("end", () => done(back.statusCode)); }); one.on("error", fail); one.end(body); });
  try {
    const own = { "x-canvas": "1", "content-type": "application/json", host: `127.0.0.1:${port}` };
    assert.equal(await ask("GET", "/api/state", { host: `127.0.0.1:${port}` }), 200);
    assert.equal(await ask("GET", "/api/state", { host: `evil.example:${port}` }), 403, "a name that was turned to this machine");
    assert.equal(await ask("POST", "/api/save", { ...own, origin: "http://evil.example" }, "{}"), 403);
    assert.equal(await ask("POST", "/api/save", { ...own, origin: "null" }, "{}"), 403, "a board's own frame");
    assert.equal(await ask("POST", "/api/save", { host: own.host, "content-type": "text/plain" }, "{}"), 403, "a plain form from anywhere");
    const { pass } = await (await fetch(`${made.url}api/state`)).json(), files = `/files/${pass}`;
    assert.equal(await ask("GET", `${files}/a.dc.html`, { host: own.host }), 200);
    assert.equal(await ask("GET", "/files/a.dc.html", { host: own.host }) >= 400, true, "without the word only this page has");
    assert.equal(await ask("GET", `${files}/%2e%2e/%2e%2e/etc/passwd`, { host: own.host }) >= 400, true);
    assert.equal(await ask("GET", `${files}/.canvas/comments.json`, { host: own.host }) >= 400, true);
  } finally { await made.close(); }
});

const chrome = findChrome();
test("a canvas from nothing to a document", { skip: chrome ? false : "no Chrome on this machine", timeout: 120_000 }, async () => {
  const dir = join(await fresh(), "退款"), out = join(await fresh(), "import.json"), canvas = async (...args) => (await run(process.execPath, [cli, ...args], { env: { ...process.env, EVOLOOP_CHROME: chrome, ...process.platform === "linux" ? { EVOLOOP_CANVAS_NO_SANDBOX: "1" } : {} } })).stdout;
  await canvas("new", dir, "--title", "退款改版");
  await canvas("add", dir, "Main.dc.html", "--title", "退款要走三步", "--w", "600", "--h", "300");
  await writeFile(join(dir, "Main.dc.html"), board());
  await canvas("add", dir, "Wide.dc.html", "--title", "太宽", "--w", "600", "--h", "300");
  await writeFile(join(dir, "Wide.dc.html"), board(`<p style="position:absolute;left:560px;top:200px;white-space:nowrap">这一行写到外面去了</p>`));
  await assert.rejects(canvas("check", dir), error => /Wide\.dc\.html/.test(error.stdout) && !/Main\.dc\.html/.test(error.stdout), "the board with clipped words is named, the sound one is not");
  await rm(join(dir, "Wide.dc.html"));
  const index = JSON.parse(await readFile(join(dir, "canvas.json"), "utf8"));
  delete index.boards["Wide.dc.html"]; await writeFile(join(dir, "canvas.json"), JSON.stringify(index));
  await canvas("check", dir);
  const shot = (await canvas("shot", dir, "1")).split("　")[0].trim();
  assert.deepEqual([...(await readFile(shot)).subarray(1, 4)], [...Buffer.from("PNG")]);
  await canvas("keep", dir, "第一版");
  await writeFile(join(dir, "Main.dc.html"), board().replace("12", "15"));
  assert.match(await canvas("diff", dir), /改了 Main\.dc\.html/);
  await canvas("pack", dir, "--project", "p", "--author", "a", "--out", out);
  const { command, uploads } = JSON.parse(await readFile(out, "utf8"));
  assert.equal(command.source.entrypoint, "target.html");
  assert.deepEqual(command.source.assets.map(one => one.path), ["target/canvas.json", "target/Main.dc.html"]);
  assert.equal(uploads.length, 3);
  const page = Buffer.from(uploads.find(one => one.blobId === command.source.payloadRef).base64, "base64").toString();
  assert.match(page, /退款要走三步/); assert.doesNotMatch(page, /<script/, "the page in the document needs no script");
  // What `original` writes out opens as the canvas it was.
  const back = await fresh();
  for (const { path, blobId } of command.source.assets) { await mkdir(join(back, path, ".."), { recursive: true }); await writeFile(join(back, path), Buffer.from(uploads.find(one => one.blobId === blobId).base64, "base64")); }
  await canvas("check", back);
});
