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

test("whatever two do to one list at the same time, nothing lands on the wrong card, though cards share their looks, a phrase and a state", () => {
  let seed = 777;
  const any = n => (seed = seed * 48271 % 2147483647) % n, look = "color: #111; top: 1px; left: 2px";
  const html = cards => `<div>${cards.map(card => `<section style="${card.look}"><h3>${card.name}</h3><p>${card.text}</p><i>${card.state}</i></section>`).join("\n")}</div>`;
  const fresh = n => Array.from({ length: n }, (_, k) => ({ name: `第${k}步`, text: `先找到第${k}步的单子，再打款`, state: any(2) ? "未完成" : "已完成", look }));
  const read = text => [...text.matchAll(/<section style="([^"]*)"><h3>([^<]*)<\/h3><p>([^<]*)<\/p><i>([^<]*)<\/i><\/section>/g)].map(([, look, name, text, state]) => ({ look, name, text, state }));
  const cases = new Set(); let whole = 0;
  for (let round = 0; round < 6000; round++) {
    const cards = fresh(2 + any(4)), work = (who, times) => {
      // One that takes a card away and puts a like one in its place has, as far as the text says, written it anew: not both here.
      const list = cards.map(card => ({ ...card })), last = 4 + any(2);
      while (times--) {
        const at = any(list.length || 1), card = list[at], what = any(5) === 4 ? last : any(4);
        if (!card) continue;
        if (what === 0) card.state = card.state === "未完成" ? "已完成" : "未完成"; else if (what === 1) card.look = who === "人" ? card.look.replace("1px", "9px") : card.look.replace("2px", "8px");
        else if (what === 2) card.text = who === "人" ? card.text.replace("先找", "人找") : card.text.replace("打款", "机款");
        else if (what === 3) list.splice(any(list.length), 0, ...list.splice(at, 1)); else if (what === 4) list.splice(at, 1);
        else list.splice(at, 0, { name: `新${who}${times}`, text: "先找到单子，再打款", state: "未完成", look });
      }
      return list;
    };
    const mine = work("人", 1 + any(2)), theirs = work("机", 1 + any(3)), [base, a, b] = [cards, mine, theirs].map(html);
    if (a === b || cases.has(base + a + b)) continue;
    cases.add(base + a + b);
    for (const first of [false, true]) {
      const both = source.merge(base, a, b, first), about = `${first}\n${base}\n${a}\n${b}\n${both}`;
      if (both === null) continue;
      whole++;
      const found = read(both), of = (list, name) => list.filter(one => one.name === name);
      assert.equal(found.length, both.split("<section").length - 1, about);
      for (const was of cards) {
        const [me] = of(mine, was.name), [it] = of(theirs, was.name), own = of(found, was.name);
        if (!me) { assert.equal(own.length, 0, about); continue; }
        if (!it && !own.length) { assert.deepEqual(me, was, about); continue; }
        assert.equal(own.length, 1, about); assert.ok(own[0].text.includes(was.name), about);
        // The person's stands; the agent's is there as well, or, only where the person's is put first, is not.
        for (const what of ["state", "text", "look"]) {
          if (me[what] === was[what]) assert.ok(own[0][what] === it?.[what] || first && own[0][what] === was[what], about);
          else if (what === "state" || !it || it[what] === was[what]) assert.equal(own[0][what], me[what], about);
          else assert.ok(own[0][what].includes(what === "text" ? "人找" : "9px"), about);
        }
      }
    }
  }
  assert.ok(cases.size > 5000 && whole > cases.size / 2, `${whole} of ${cases.size} put together`);
  // Different words of one text, different sides of one style: both stay.
  const base = html(fresh(3));
  assert.equal(source.merge(base, base.replace("先找到第1步", "人找到第1步"), base.replace("第1步的单子，再打款", "第1步的单子，再机款")), base.replace("先找到第1步的单子，再打款", "人找到第1步的单子，再机款"));
  assert.equal(source.merge(base, base.replace("1px", "9px"), base.replace("2px", "8px")), base.replace("1px; left: 2px", "9px; left: 8px"));
  // One card is moved while the other's state is set: which of the two the state is for cannot be told, so it is asked.
  const two = [["收单", "未完成"], ["打款", "未完成"]].map(([name, state]) => ({ name, text: "再打款", state, look }));
  assert.equal(source.merge(html(two), html([two[1], two[0]]), html([two[0], { ...two[1], state: "已完成" }])), null);
  // Moved and reworded by the agent: with the person's put first it would stand twice, or not at all. Then it is the whole board, not a guess.
  const p = (...all) => `<div>${all.map(one => `<p>${one}</p>`).join("")}</div>`;
  assert.equal(source.merge(p("标题", "正文", "末尾"), p("人标题", "正文", "末尾"), p("正文", "机标题", "末尾"), true), null);
  assert.equal(source.merge(p("三天到账", "核对", "联系"), p("三天到账", "核对", "联系", "人加的"), p("核对", "联系", "三天内到账"), true), null);
  // The agent's new one, elsewhere, stays with the person's title.
  assert.equal(source.merge(p("标题", "正文"), p("人标题", "正文"), p("机标题", "正文", "机加的"), true), p("人标题", "正文", "机加的"));
  // Items that are not closed: the colour of the one taken away does not go to the next.
  assert.equal(source.merge("<ul><li>甲<li>乙</ul>", '<ul><li class="red">甲<li>乙</ul>', "<ul><li>乙</ul>"), null);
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

test("a board is called by the number its title starts with, and no two by the same", () => {
  const titles = ["67 · 谁来做", "3 步退款", "2.5 倍", "10:30 开会", "2 · 乙", "67 · 副本", "5、丙", "没有编号"], files = titles.map((_, i) => `b${i}.html`);
  const index = { pages: [], order: files, boards: Object.fromEntries(files.map((file, i) => [file, { x: i * 200, y: 0, w: 100, h: 100, title: titles[i] }])), notes: {} };
  assert.deepEqual([...format.numbers(index)], files.map((file, i) => [file, [67, 1, 3, 4, 2, 6, 5, 7][i]]), "read from left to right");
});

test("what is taken out is kept beside the canvas, and nothing of the same name is lost", async () => {
  const dir = await fresh(); await writeFile(join(dir, "canvas.json"), "{}");
  const folder = await Folder.open(dir), out = name => join(folder.side, "out", name);
  assert.equal(await folder.takeOut("退款.png", Buffer.from("一")), "退款.png");
  assert.equal(await folder.takeOut("退款.png", Buffer.from("一")), "退款.png");
  assert.equal(await folder.takeOut("退款.png", Buffer.from("二")), "退款 2.png");
  assert.equal(await readFile(out("退款.png"), "utf8"), "一"); assert.equal(await readFile(out("退款 2.png"), "utf8"), "二");
  assert.deepEqual(await folder.list(), ["canvas.json"], "no part of the canvas");
  await assert.rejects(folder.taken("../../canvas.json"), /不在了/); assert.equal(await folder.taken("退款.png"), out("退款.png"));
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

test("what a page wrote and someone undid in the same moment is told to the page", { timeout: 20_000 }, async () => {
  const dir = await fresh(), was = board(), heard = [];
  await writeFile(join(dir, "canvas.json"), "{}"); await writeFile(join(dir, "a.dc.html"), was); await writeFile(join(dir, "c.dc.html"), was);
  const made = await serve(new Folder(dir)), { port, origin } = new URL(made.url), stop = new AbortController();
  try {
    const lines = (await fetch(`${origin}/api/events`, { signal: stop.signal })).body.pipeThrough(new TextDecoderStream());
    const hears = (async () => { let text = ""; for await (const more of lines) { text += more; const ends = text.split("\n\n"); text = ends.pop(); for (const one of ends) if (one.startsWith("event: files")) heard.push(JSON.parse(one.slice(one.indexOf("data: ") + 6)).files); } })().catch(() => undefined);
    const { files } = await (await fetch(`${origin}/api/state`)).json(), wrote = was.replace("</", "！</");
    const said = await (await fetch(`${origin}/api/save`, { method: "POST", headers: { "x-canvas": "1", "content-type": "application/json", origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ files: [{ path: "a.dc.html", text: wrote, base: files["a.dc.html"].hash, from: was }, { path: "b.dc.html", text: was, base: null }, { path: "c.dc.html", text: null, base: files["c.dc.html"].hash }] }) })).json();
    assert.equal(said.ok, true, JSON.stringify(said));
    await writeFile(join(dir, "a.dc.html"), was); await rm(join(dir, "b.dc.html")); await writeFile(join(dir, "c.dc.html"), was);
    const last = path => heard.filter(all => path in all).at(-1)?.[path];
    for (let i = 0; i < 100 && !(last("b.dc.html") === null && last("a.dc.html")?.text === was && last("c.dc.html")?.text === was); i++) await new Promise(done => setTimeout(done, 50));
    assert.equal(last("b.dc.html"), null, "the board that is gone"); assert.equal(last("a.dc.html")?.text, was, "the text that is as before"); assert.equal(last("c.dc.html")?.text, was, "the board that is back");
    stop.abort(); await hears;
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
