// The program as someone uses it who has nothing but this folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as format from "../src/board/format.mjs";
import { findChrome } from "../src/picture/chrome.mjs";
import { unzip } from "../src/picture/zip.mjs";
import { Folder, hash } from "../src/service/folder.mjs";
import { serve } from "../src/service/server.mjs";
import { board, fresh, program } from "./kit.mjs";

const run = promisify(execFile), chrome = findChrome(), here = fileURLToPath(new URL("..", import.meta.url));
const env = { ...process.env, ...chrome ? { CANVAS_CHROME: chrome } : {}, ...process.platform === "linux" ? { CANVAS_NO_SANDBOX: "1" } : {} };

test("boards added by several agents in one moment are all there", async () => {
  const dir = join(await fresh(), "一起"), names = ["A", "B", "C", "D"].map(name => `${name}.dc.html`);
  await run(process.execPath, [program, "new", dir, "--title", "一起"]);
  await Promise.all(names.map(name => run(process.execPath, [program, "add", dir, name, "--title", name, "--w", "400", "--h", "300"])));
  const index = JSON.parse(await readFile(join(dir, "canvas.json"), "utf8")), boards = names.map(name => index.boards[name]);
  assert.ok(boards.every(Boolean), Object.keys(index.boards).join());
  for (const [i, one] of boards.entries()) for (const other of boards.slice(i + 1)) assert.ok(!format.overlap(one, other), "none lies on another");
  // The same when a program died holding the lock: they take it away once, and none walks in on another.
  const late = ["E", "F", "G", "H", "I"].map(name => `${name}.dc.html`), lock = join(dir, ".canvas/lock"), old = new Date(Date.now() - 60_000), gone = await run(process.execPath, ["-p", "process.pid"]);
  await writeFile(lock, `${gone.stdout.trim()} left`); await utimes(lock, old, old);
  await Promise.all(late.map(name => run(process.execPath, [program, "add", dir, name, "--title", name, "--w", "400", "--h", "300"])));
  const then = JSON.parse(await readFile(join(dir, "canvas.json"), "utf8"));
  assert.deepEqual([...names, ...late].filter(name => !then.boards[name]), []);
  assert.ok(!existsSync(lock) && !existsSync(`${lock}.old`));
});

test("copied out on its own it is whole: opened, every script of the page is there, and it closes", { timeout: 60_000 }, async () => {
  const alone = join(await fresh(), "canvas"), home = await fresh(), dir = join(await fresh(), "示例");
  await cp(here, alone, { recursive: true, filter: from => !/node_modules|[/\\]test$/.test(from) });
  const canvas = async (...args) => (await run(process.execPath, [join(alone, "bin/canvas.mjs"), ...args], { cwd: home, env: { PATH: process.env.PATH, HOME: home } })).stdout;
  await cp(join(alone, "examples/company"), dir, { recursive: true });
  const url = (await canvas("open", dir)).split("\n")[0];
  try {
    const got = new Map(), take = async path => {
      if (got.has(path)) return;
      const answer = await fetch(new URL(path, url)), text = await answer.text(); got.set(path, answer.status);
      const next = path === "/" ? [...text.matchAll(/(?:src|href)="(\/[^"]+)"/g)] : path.endsWith(".mjs") ? [...text.matchAll(/^import .*?from "([^"]+)";$/gm)] : [];
      await Promise.all(next.map(([, to]) => take(new URL(to, new URL(path, url)).pathname)));
    };
    await take("/");
    assert.deepEqual([...got].filter(([, status]) => status !== 200), []);
    assert.ok(got.size > 20, `only ${got.size} files were read`);
    assert.match(await canvas("status", dir), /开着/);
  } finally { await canvas("stop", dir); }
});

test("what another version of the program has open is taken over at the same address, what this one has open is left", { timeout: 60_000 }, async () => {
  const room = await fresh(), dir = join(room, "画布"), copy = async name => { await cp(here, join(room, name), { recursive: true, filter: from => !/node_modules|[/\\]test$|\.canvas/.test(from) }); return async (...args) => (await run(process.execPath, [join(room, name, "bin/canvas.mjs"), ...args], { env })).stdout; };
  const before = await copy("旧"), now = await copy("新"), pid = async () => JSON.parse(await readFile(join(dir, ".canvas/server.json"), "utf8")).pid;
  await writeFile(join(room, "新/src/web/index.html"), (await readFile(join(room, "新/src/web/index.html"), "utf8")).replace("</head>", '<meta name="from" content="new"></head>'));
  await now("new", dir);
  try {
    const url = (await before("open", dir)).split("\n")[0], first = await pid();
    await before("open", dir); assert.equal(await pid(), first);
    await rm(join(room, "旧"), { recursive: true });
    assert.equal((await now("open", dir)).split("\n")[0], url); assert.notEqual(await pid(), first);
    const page = await fetch(url); assert.equal(page.status, 200); assert.match(await page.text(), /name="from"/);
    const second = await pid(); await now("open", dir); assert.equal(await pid(), second);
    // One from before programs said which they are.
    const said = JSON.parse(await readFile(join(dir, ".canvas/server.json"), "utf8")); delete said.program; await writeFile(join(dir, ".canvas/server.json"), JSON.stringify(said));
    assert.equal((await now("open", dir)).split("\n")[0], url); assert.notEqual(await pid(), second);
  } finally { await now("stop", dir); }
});

test("a folder that holds one canvas is that canvas, one that holds several asks which", async () => {
  const room = await fresh(), canvas = (...args) => run(process.execPath, [program, ...args], { env });
  await canvas("new", join(room, "甲")); await canvas("add", room, "A.dc.html", "--title", "甲的一块");
  assert.ok(existsSync(join(room, "甲/A.dc.html")));
  await canvas("new", join(room, "乙"));
  await assert.rejects(canvas("tidy", room), error => /甲、乙|乙、甲/.test(error.stderr) && error.code === 2);
  await canvas("new", join(room, "project")); await canvas("add", room, "P.dc.html", "--title", "project 的一块");
  assert.ok(existsSync(join(room, "project/P.dc.html")), "where Claude's own canvases have theirs");
  assert.match((await canvas("new", room)).stdout, /project 已经是一张画布了/, "no second one around it");
  await assert.rejects(canvas("tidy", join(room, "甲/A.dc.html")), error => /先写画布的文件夹/.test(error.stderr) && !/at /.test(error.stderr));
  await assert.rejects(canvas("export", room, "P.dc.html", "--format", "folder", "--out", join(room, "带走")), error => error.code === 2 && /整张画布/.test(error.stderr));
});

test("a new canvas is made where it was asked for, whatever lies beside or inside", async () => {
  const canvas = (...args) => run(process.execPath, [program, ...args], { env });
  for (const inside of [["甲"], ["甲", "乙"]]) {
    const wall = join(await fresh(), "墙"); for (const name of inside) await canvas("new", join(wall, name));
    assert.equal((await canvas("new", wall)).stdout.split("\n")[0], wall);
    await canvas("add", wall, "B.dc.html", "--title", "墙自己的一块");
    assert.ok(existsSync(join(wall, "B.dc.html"))); for (const name of inside) assert.ok(!existsSync(join(wall, name, "B.dc.html")), name);
  }
});

test("what a person changed by hand outlives an agent that writes from an older copy; both are told", async () => {
  const dir = join(await fresh(), "护字"), canvas = (...args) => run(process.execPath, [program, ...args], { env }), file = join(dir, "A.dc.html"), text = () => readFile(file, "utf8");
  await canvas("new", dir); await canvas("add", dir, "A.dc.html", "--title", "1 · 别人要用"); await canvas("add", dir, "B.dc.html", "--title", "2 · 旁边");
  const old = board("<p>第一种</p><b>用过</b><p>第二种</p><i>没有试过</i>"); await writeFile(file, old); const list = await readFile(join(dir, "canvas.json"), "utf8");
  const folder = await Folder.open(dir), page = async (path, change) => { const now = await folder.read(), from = now.files[path].text; await folder.save({ files: [{ path, text: change(from), base: now.files[path].hash, from }] }); };
  const mine = html => html.replace("用过</b>", "我们天天用</b>").replace("没有试过", "还没人试过，先别给他"), stands = html => /我们天天用/.test(html) && /还没人试过，先别给他/.test(html) && !/>用过|没有试过/.test(html);
  await page("A.dc.html", mine);
  // The same copy with something else changed; then the board drawn anew altogether, twice from the same words.
  await writeFile(file, old.replace("第一种", "头一种")); const first = (await canvas("keep", dir, "头一回")).stdout;
  assert.match(first, /旧稿[\s\S]*“用过” → “我们天天用”/); assert.ok(stands(await text())); assert.match(await text(), /头一种/);
  const anew = board('<section><h2>一句话装好</h2><ul><li>第一种 <span class="t">用过</span></li><li>第二种 <span class="t">没有试过</span></li></ul></section>');
  await writeFile(file, anew); await canvas("wait", dir, "--seconds", "1").catch(error => { assert.equal(error.code, 3); assert.match(error.stdout, /放回去[\s\S]*再写一次/); }); assert.ok(stands(await text())); assert.match(await text(), /一句话装好/);
  // Told, and written away again: that is meant.
  await writeFile(file, anew); assert.doesNotMatch((await canvas("said", dir)).stdout, /我们天天用/); assert.equal(await text(), anew);
  // Heard of with the next thing the agent asks, once.
  await page("A.dc.html", html => html.replace("一句话装好", "跟它说一句就装好")); const said = (await canvas("said", dir)).stdout;
  assert.match(said, /使用者自己改过第 1 块“1 · 别人要用”（A\.dc\.html）：“一句话装好” → “跟它说一句就装好”/); assert.doesNotMatch((await canvas("said", dir)).stdout, /跟它说一句/);
  // No place for them in what was drawn: how it was is a version, and the agent hears which.
  await page("A.dc.html", html => html.replace("跟它说一句就装好", "说一句就好了")); await writeFile(file, board("<h2>全换了</h2>"));
  const gone = /没有地方放：([^。]*)。他那时的样子在第 (\d+) 版/.exec((await canvas("said", dir)).stdout); assert.match(gone[1], /说一句就好了/); assert.match(await text(), /全换了/);
  assert.match((await folder.version(Number(gone[2]))).texts["A.dc.html"].text, /说一句就好了/); assert.equal((await folder.lost()).at(-1).version, Number(gone[2]));
  // Places as well: what was moved and what was put on the wall, when the agent writes the whole list from its own.
  const now = await folder.read(); now.index.boards["B.dc.html"].x = 4000; now.index.notes.n1 = { kind: "sticky", x: 0, y: 900, text: "先问小张" };
  await folder.save({ index: { value: now.index, base: now.indexHash } }); await writeFile(join(dir, "canvas.json"), list);
  assert.match((await canvas("said", dir)).stdout, /挪了 第 2 块“2 · 旁边”；加了 “先问小张”/); const after = await folder.read(); assert.equal(after.index.boards["B.dc.html"].x, 4000); assert.equal(after.index.notes.n1.text, "先问小张");
});

test("how it stood when somebody said something is kept, to be looked at beside what came of it; which words changed is said", async () => {
  const dir = join(await fresh(), "一轮"), canvas = (...args) => run(process.execPath, [program, ...args], { env });
  await canvas("new", dir); await canvas("add", dir, "A.dc.html", "--title", "甲"); await writeFile(join(dir, "A.dc.html"), board('<p style="color:red">字太多</p>'));
  await (await Folder.open(dir)).say({ text: "短一点" }, "使用者"); await writeFile(join(dir, "A.dc.html"), board('<p style="color:red">改到一半</p>')); await canvas("said", dir);
  assert.match((await canvas("versions", dir)).stdout, /第 1 版　.*使用者　说“短一点”的时候/); assert.doesNotMatch((await canvas("said", dir)).stdout, /第 2 版/);
  await writeFile(join(dir, "A.dc.html"), board('<p style="color:green">字少</p>')); assert.match((await canvas("diff", dir)).stdout, /A\.dc\.html：“字太多” → “字少”（color: green）/);
});

test("a board taken away is found again, and the whole goes back to a version; what somebody changed a moment ago is not lost by either", async () => {
  const dir = join(await fresh(), "撤和退"), canvas = (...args) => run(process.execPath, [program, ...args], { env }), text = name => readFile(join(dir, name), "utf8"), boards = async () => (await (await Folder.open(dir)).read()).index.boards;
  await canvas("new", dir); await canvas("add", dir, "A.dc.html", "--title", "1 · 甲"); await canvas("add", dir, "B.dc.html", "--title", "2 · 乙"); await canvas("add", dir, "C.dc.html", "--title", "丙");
  await writeFile(join(dir, "B.dc.html"), board("<p>乙的话</p>")); const was = (await boards())["B.dc.html"];
  const said = (await canvas("remove", dir, "2")).stdout;
  assert.match(said, /撤掉了 “2 · 乙”[\s\S]*第 1 版/); assert.ok(!existsSync(join(dir, "B.dc.html"))); assert.deepEqual(Object.keys(await boards()).sort(), ["A.dc.html", "C.dc.html"]);
  assert.doesNotMatch((await canvas("versions", dir)).stdout, /第 2 版/);
  // The way back as it was written out.
  await canvas("restore", dir, "1", "2"); assert.match(await text("B.dc.html"), /乙的话/); assert.deepEqual((await boards())["B.dc.html"], was);
  // One board goes back where it stands now; all of them, as everything was, with what came later taken away.
  await writeFile(join(dir, "A.dc.html"), board("<p>后来的甲</p>")); await canvas("add", dir, "D.dc.html", "--title", "丁");
  const index = JSON.parse(await text("canvas.json")); index.boards["A.dc.html"].x += 5000; await writeFile(join(dir, "canvas.json"), JSON.stringify(index));
  const back = Number(/退之前的样子是第 (\d+) 版/.exec((await canvas("restore", dir, "1", "A.dc.html")).stdout)[1]);
  assert.doesNotMatch(await text("A.dc.html"), /后来的甲/); assert.equal((await boards())["A.dc.html"].x, index.boards["A.dc.html"].x); assert.ok((await boards())["D.dc.html"]);
  await canvas("restore", dir, "1"); assert.deepEqual(Object.keys(await boards()).sort(), ["A.dc.html", "B.dc.html", "C.dc.html"]); assert.ok(!existsSync(join(dir, "D.dc.html")));
  await canvas("restore", dir, String(back)); assert.match(await text("A.dc.html"), /后来的甲/); assert.ok(existsSync(join(dir, "D.dc.html")));
  for (const args of [["remove", dir], ["remove", dir, "没有这块"], ["restore", dir], ["restore", dir, "99"], ["restore", dir, "1", "丁"]]) await assert.rejects(canvas(...args), error => error.code === 2 && !/ at /.test(error.stderr), args.slice(2).join(" ") || args[0]);
  // Between the version kept and the taking away, a person writes.
  const folder = await Folder.open(dir), sure = folder.sure.bind(folder); folder.sure = async (...args) => { const made = await sure(...args); await writeFile(join(dir, "C.dc.html"), board("<p>人刚写的</p>")); return made; };
  await assert.rejects(folder.remove(["C.dc.html"], "智能体"), /刚刚又改过/); assert.match(await text("C.dc.html"), /人刚写的/); assert.ok((await boards())["C.dc.html"]);
});

test("which areas and boards there are, where words stand; boards go into an area or beside another, and what lies over them goes along", async () => {
  const dir = join(await fresh(), "墙"), canvas = (...args) => run(process.execPath, [program, ...args], { env }), at = async () => JSON.parse(await readFile(join(dir, "canvas.json"), "utf8")); await canvas("new", dir);
  for (const [i, name] of ["甲", "乙", "丙", "丁"].entries()) { await writeFile(join(dir, `${i}.dc.html`), board()); await canvas("add", dir, `${i}.dc.html`, "--title", name, "--w", "600", "--h", "300"); }
  const index = await at(); for (const [i, x] of [[0, 100], [1, 780], [2, 1460], [3, 100]].values()) Object.assign(index.boards[`${i}.dc.html`], { x, y: i === 3 ? 900 : 100 });
  index.notes = { up: { kind: "section", x: 0, y: 0, w: 2400, h: 500, name: "现在的" }, low: { kind: "section", x: 0, y: 800, w: 2400, h: 500, name: "旧稿" }, over: { kind: "title1", x: 100, y: 40, text: "先看这块", size: 24 } };
  await writeFile(join(dir, "canvas.json"), JSON.stringify(index));
  assert.match((await canvas("list", dir)).stdout, /现在的\n  第 1 块“甲”.*\n  第 2 块“乙”.*\n  第 3 块“丙”.*\n旧稿\n  第 4 块“丁”/);
  await writeFile(join(dir, "1.dc.html"), board().replace("退款", "预览怎么开")); assert.match((await canvas("list", dir, "预览")).stdout, /^第 2 块“乙”（1\.dc\.html）　1 处：“预览怎么开”\n$/);
  await canvas("keep", dir, "挪之前"); await canvas("move", dir, "1", "--in", "旧稿", "--close");
  const { boards, notes } = await at(); assert.deepEqual([boards["0.dc.html"], boards["1.dc.html"], boards["2.dc.html"]].map(({ x, y }) => [x, y]), [[780, 900], [100, 100], [780, 100]], "beside the last there, the hole closed"); assert.deepEqual([notes.over.x, notes.over.y], [780, 840], "what is over it goes along");
  assert.match((await canvas("diff", dir)).stdout, /挪了.*“甲”/); assert.match((await canvas("keep", dir, "挪了")).stdout, /墙上：挪了/);
  await assert.rejects(canvas("add", dir, "New.dc.html", "--title", "新的", "--w", "600", "--h", "300", "--after", "乙"), error => error.code === 2 && /会压到“丙”/.test(error.stderr));
  await canvas("add", dir, "New.dc.html", "--title", "新的", "--w", "600", "--h", "300", "--in", "现在的"); assert.deepEqual([(await at()).boards["New.dc.html"].x, (await at()).boards["New.dc.html"].y], [1460, 100]);
  await assert.rejects(canvas("move", dir, "1", "--in", "没有这片"), error => error.code === 2 && /没有哪一片叫/.test(error.stderr));
});
test("a picture taken before its board was changed is not left to be taken for how it is now", { skip: chrome ? false : "no Chrome on this machine", timeout: 60_000 }, async () => {
  const dir = join(await fresh(), "旧图"), canvas = async (...args) => (await run(process.execPath, [program, ...args], { env })).stdout, there = async () => (await readdir(join(dir, ".canvas/shots"))).sort(), old = async (name, ago) => { const at = new Date(Date.now() - ago); await utimes(join(dir, name), at, at); };
  await canvas("new", dir); for (const name of ["A", "B"]) { await writeFile(join(dir, `${name}.dc.html`), board()); await canvas("add", dir, `${name}.dc.html`, "--w", "600", "--h", "300"); } for (const name of ["A.dc.html", "B.dc.html", "canvas.json"]) await old(name, 60_000);
  await canvas("shot", dir, "--wall"); await canvas("shot", dir); assert.deepEqual(await there(), ["1-A.png", "2-B.png", "墙.png"]);
  await writeFile(join(dir, "B.dc.html"), board("<p>改了</p>")); for (const name of await there()) await old(join(".canvas/shots", name), 30_000);
  assert.match(await canvas("shot", dir, "1"), /去掉了 2 张改动以前拍的图：(2-B\.png、墙\.png|墙\.png、2-B\.png)/); assert.deepEqual(await there(), ["1-A.png"]);
  // What somebody drew a ring round: that place, with a little of the board round it, now and as it was.
  const folder = await Folder.open(dir), size = async said => { const bytes = await readFile(said.trim()); return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]; }; await folder.say({ file: "A.dc.html", text: "这儿太挤", ring: { x: 100, y: 50, w: 200, h: 100 } }, "使用者"); await folder.say({ text: "两块放一起", ring: { x: -10, y: -10, w: 620, h: 320 }, things: [{ file: "A.dc.html", x: 0, y: 0 }] }, "使用者");
  assert.deepEqual(await size(await canvas("shot", dir, "--said", "1")), [320, 210]); const [wide, high] = await size(await canvas("shot", dir, "--said", "2")); assert.ok(wide > high * 1.4 && wide > 1200, `${wide} ${high}`); await assert.rejects(canvas("shot", dir, "--said", "9"), /没有第 9 条/);
  await rm(join(dir, "A.dc.html")); await assert.rejects(canvas("shot", dir, "--said", "1"), /已经不在了：A\.dc\.html。看当时的：shot --said 1 --version 1/); assert.deepEqual(await size(await canvas("shot", dir, "--said", "1", "--version", "1")), [320, 210]);
});
test("the board changed since: the picture of what was said is still of the thing it was said about, and says so when that is gone", { skip: chrome ? false : "no Chrome on this machine", timeout: 60_000 }, async () => {
  Object.assign(process.env, env); const dir = await fresh(), line = (text, high = 40) => `<p style="margin:0;height:${high}px">${text}</p>`, put = lines => writeFile(join(dir, "A.dc.html"), `<!doctype html>\n<html><body>\n${lines.join("\n")}\n</body></html>\n`);
  await put([line("甲"), line("打开"), line("打开"), line("乙")]); await writeFile(join(dir, "canvas.json"), JSON.stringify({ v: 3, title: "后来改了", pages: [], order: ["A.dc.html"], boards: { "A.dc.html": { x: 0, y: 0, w: 600, h: 500, title: "甲" } }, notes: {} })); const folder = await Folder.open(dir), service = await serve(folder), ring = { x: 100, y: 45, w: 200, h: 30 };
  try {
    // By the person: how it stood is kept, so the second of two that say the same is told from the first. By an agent it is not kept: only the words are left to go by.
    const [button, last, press, empty] = [await folder.say({ file: "A.dc.html", text: "大一点", ring: { ...ring, y: 85 }, things: [{ el: "2", tag: "p", quote: "打开", x: 0, y: 80 }] }, "使用者"), await folder.say({ file: "A.dc.html", text: "短一点", ring: { ...ring, y: 125 }, things: [{ el: "3", tag: "p", quote: "乙", x: 0, y: 120 }] }, "智能体"), await folder.say({ file: "A.dc.html", text: "只点了一下", el: "0", tag: "p", quote: "甲", spot: { x: 0.5, y: 0.5 } }, "智能体"), await folder.say({ file: "A.dc.html", text: "这儿空着", ring }, "智能体")];
    /** How high a picture is tells where the ring is: 60 of the board above it and below, or as much as there is. */
    const seen = async (...all) => Promise.all(all.map(async thread => { const { thread: now, changed } = await folder.since(thread), { body, lost } = await service.studio.shot("A.dc.html", 1, { about: now }); return [body.readUInt32BE(20), lost ? "gone" : changed ? "changed" : "same"]; }));
    assert.deepEqual(await seen(button, last, press, empty), [[150, "same"], [150, "same"], [106, "same"], [135, "same"]]);
    await put([line("插进来的", 20), line("又一段", 25), line("甲"), line("打开"), line("打开"), line("乙")]); assert.deepEqual(await seen(button, last, press, empty), [[150, "same"], [150, "same"], [151, "same"], [135, "same"]]);
    // Near the top how high it is shows which one is ringed: the second of the same words, and the last line, not what stands in its old place.
    await put([line("甲", 3), line("打开", 4), line("打开", 5), line("乙", 8), line("丙", 8)]); assert.deepEqual(await seen(button, last), [[7 + 5 + 30 + 60, "same"], [12 + 5 + 30 + 60, "same"]]);
    // Written anew as was asked for, with more above it: still that one, and it is told. Taken away: what stands in its place now is not it, and that is told.
    await put([line("插进来的", 1), line("又一段", 1), line("甲", 1), line("打开", 1), line("点这里打开它", 1), line("乙", 30)]); assert.deepEqual(await seen(button, press), [[4 + 5 + 30 + 60, "changed"], [2 + 1 + 6 + 60, "same"]]);
    await put([line("插进来的", 1), line("又一段", 1), line("甲", 1), line("打开", 1), line("乙", 30)]); assert.deepEqual(await seen(button, empty), [[150, "gone"], [135, "same"]]);
    await writeFile(join(dir, "A.dc.html"), "<!doctype html>\n<html><body>\n<h2>全都重画了</h2>\n</body></html>\n"); assert.deepEqual(await seen(button, last, press, empty), [[150, "gone"], [150, "gone"], [500, "gone"], [135, "same"]]);
    assert.match((await run(process.execPath, [program, "shot", dir, "--said", "1"], { env })).stdout, /说-1\.png　当时指着的已经找不到了，图上是原来的位置/);
    await put([line("甲", 1), line("打开", 1), line("点这里打开它", 1), line("乙", 30)]); assert.match((await run(process.execPath, [program, "shot", dir, "--said", "1"], { env })).stdout, /说-1\.png　当时指着的后来改过，图上是现在在那儿的/);
  } finally { await service.close(); }
});

test("boards written first and added one by one stand in the order they are added, beside what is named; a board may be told by its place on the disk", async () => {
  const dir = join(await fresh(), "先写后加"), canvas = (...args) => run(process.execPath, [program, ...args], { env }), xs = async () => { const { boards, order } = JSON.parse(await readFile(join(dir, "canvas.json"), "utf8")); return order.map(path => [path[0], boards[path].x, boards[path].w]); };
  await canvas("new", dir); for (const name of ["A", "B", "C", "Z"]) await writeFile(join(dir, `${name}.dc.html`), board("", { w: 390, h: 844 }));
  await canvas("add", dir, "Z.dc.html", "--title", "先来的", "--w", "390", "--h", "844"); await canvas("add", dir, "B.dc.html", "--after", "Z.dc.html", "--w", "390", "--h", "844"); await canvas("add", dir, join(dir, "A.dc.html"), "--w", "390", "--h", "844");
  const now = await xs(); assert.deepEqual(now.map(([name]) => name), ["Z", "B", "A"]); assert.ok(now[0][1] < now[1][1] && now[1][1] < now[2][1], JSON.stringify(now));
  await assert.rejects(canvas("shot", join(dir, "A.dc.html")), error => /先写画布的文件夹，再写哪一块：shot .*先写后加 A\.dc\.html/.test(error.stderr));
});
test("given away and changed on both sides, it is put together again: nothing of either is lost, what clashes is said, and it goes on from there", { timeout: 60_000 }, async () => {
  const room = await fresh(), mine = join(room, "我的"), theirs = join(room, "他的"), canvas = (...args) => run(process.execPath, [program, ...args], { env }), text = (dir, name) => readFile(join(dir, name), "utf8"), swap = async (dir, name, a, b) => { const was = await text(dir, name); assert.ok(was.includes(a)); await writeFile(join(dir, name), was.replace(a, b)); }, names = async dir => Object.entries(JSON.parse(await text(dir, "canvas.json")).boards).map(([path, one]) => `${path} ${one.title}`).sort();
  const page = (...lines) => `<!doctype html>\n<html><body>\n<div>\n${lines.map(line => `<p>${line}</p>`).join("\n")}\n</div>\n</body></html>\n`, open = dir => Folder.open(dir), take = async (dir, zip) => { for (const { name, body } of unzip(await readFile(zip))) { await mkdir(dirname(join(dir, name)), { recursive: true }); await writeFile(join(dir, name), body); } };
  await canvas("new", mine, "--title", "两边"); for (const [name, title] of [["A", "甲"], ["B", "乙"], ["C", "丙"], ["D", "丁"]]) { await writeFile(join(mine, `${name}.dc.html`), page("一", "二", "三")); await canvas("add", mine, `${name}.dc.html`, "--title", title); }
  await (await open(mine)).say({ text: "只给自己看的", file: "A.dc.html" }, "使用者");
  const out = join(room, "去.zip"), back = join(room, "回.zip"); assert.match((await canvas("export", mine, "--format", "zip", "--out", out)).stdout, /1 条话没有带/); await take(theirs, out); assert.equal((await (await open(theirs)).comments()).threads.length, 0);
  // Over there.
  await swap(theirs, "A.dc.html", "一", "他改的一"); await swap(theirs, "B.dc.html", "二", "他改的二"); await swap(theirs, "D.dc.html", "三", "他改的丁"); await writeFile(join(theirs, "E.dc.html"), page("他加的")); await canvas("add", theirs, "E.dc.html", "--title", "戊"); await canvas("move", theirs, "C.dc.html", "--after", "E.dc.html"); await (await open(theirs)).say({ text: "这里再大一点", file: "B.dc.html" }, "使用者"); await canvas("export", theirs, "--format", "zip", "--out", back, "--words");
  // Here, meanwhile.
  await swap(mine, "A.dc.html", "三", "我改的三"); await swap(mine, "B.dc.html", "二", "我改的二"); await canvas("remove", mine, "D.dc.html");
  const said = (await canvas("merge", mine, back, "--by", "小李")).stdout;
  assert.equal(await text(mine, "A.dc.html"), page("他改的一", "二", "我改的三")); assert.equal(await text(mine, "B.dc.html"), page("一", "我改的二", "三")); assert.match(await text(mine, "D.dc.html"), /他改的丁/);
  assert.deepEqual(await names(mine), ["A.dc.html 甲", "B.dc.html 乙", "C.dc.html 丙", "D.dc.html 丁", "E.dc.html 戊"]); assert.equal(JSON.parse(await text(mine, "canvas.json")).boards["C.dc.html"].x, JSON.parse(await text(theirs, "canvas.json")).boards["C.dc.html"].x);
  assert.match(said, /加了 .*戊/); assert.match(said, /要人定的 2 处/); assert.match(said, /乙”：两边改了同一处，留的是你这边的。对方改的是：“二” → “他改的二”/); assert.match(said, /丁”：你这边撤掉了，对方改过/); assert.match(said, /合之前的样子是第 \d+ 版/);
  const { threads } = await (await open(mine)).comments(); assert.deepEqual(threads.map(one => [one.id, one.by, one.text]), [[1, "使用者", "只给自己看的"], [2, "小李", "这里再大一点"]]);
  assert.match((await canvas("merge", mine, back)).stdout, /没有新的改动/); assert.equal((await (await open(mine)).comments()).threads.length, 2, "taken in once");
  // The other goes on from what was sent, and only that comes.
  await swap(theirs, "A.dc.html", "他改的一", "他又改的一"); await rm(back); await canvas("export", theirs, "--format", "zip", "--out", back); await canvas("merge", mine, back); assert.equal(await text(mine, "A.dc.html"), page("他又改的一", "二", "我改的三")); assert.match(await text(mine, "B.dc.html"), /我改的二/);
  const again = join(room, "文件夹"); await swap(theirs, "A.dc.html", "二", "第三回改的二"); await writeFile(join(theirs, "没用到的.png"), "x"); await canvas("export", theirs, "--format", "folder", "--out", again); await canvas("merge", mine, again); assert.match(await text(mine, "A.dc.html"), /第三回改的二/);
  for (const name of await readdir(join(again, "canvas/.canvas/shared"))) assert.doesNotMatch(await readFile(join(again, "canvas/.canvas/shared", name), "utf8"), /没用到的/);
  const other = join(room, "别的"); await canvas("new", other); await assert.rejects(canvas("merge", mine, other), error => error.code === 2 && /认不出两边是从哪一版分开的/.test(error.stderr));
});
test("moved while it is open: it ends, makes nothing at the old place, and opens at the same address from the new one", { timeout: 60_000 }, async () => {
  const room = await fresh(), old = join(room, "旧名字"), dir = join(room, "归档", "新 名字"), canvas = (...args) => run(process.execPath, [program, ...args], { env }), url = said => said.stdout.split("\n")[0];
  await canvas("new", old); await canvas("add", old, "A.dc.html", "--title", "甲"); const was = url(await canvas("open", old));
  try {
    await mkdir(join(room, "归档")); await rename(old, dir); const save = () => fetch(`${was}api/say`, { method: "POST", headers: { "x-canvas": "1", "content-type": "application/json", origin: was.slice(0, -1) }, body: JSON.stringify({ text: "还在吗" }) }).then(answer => answer.ok, () => false);
    assert.equal(await save(), false, "nothing is taken in for a place that is gone"); assert.equal(url(await canvas("open", dir)), was); assert.equal(existsSync(old), false); assert.equal(await save(), true);
    assert.match((await canvas("said", dir)).stdout, /还在吗/);
  } finally { await canvas("stop", dir, "--now").catch(() => undefined); }
});
test("what was said and can no longer be read is told and kept beside, not written over; names that will not do are told", async () => {
  const dir = join(await fresh(), "坏了"), canvas = (...args) => run(process.execPath, [program, ...args], { env }), side = join(dir, ".canvas");
  await canvas("new", dir); await writeFile(join(side, "comments.json"), '{"v":1,"next":3,"thre'); await writeFile(join(dir, "a b.dc.html"), board());
  const said = await canvas("said", dir); assert.match(said.stderr, /comments\.json 读不懂/); assert.match(said.stderr, /a b\.dc\.html：文件名里只能有/);
  await (await Folder.open(dir)).say({ text: "新的一句" }, "使用者"); const kept = (await readdir(side)).find(name => /^comments-读不懂-/.test(name)); assert.equal(await readFile(join(side, kept), "utf8"), '{"v":1,"next":3,"thre');
  assert.match((await canvas("said", dir)).stdout, /新的一句/);
});
test("a canvas inside another keeps its boards to itself; a plain folder's are the outer one's as ever", async () => {
  const canvas = (...args) => run(process.execPath, [program, ...args], { env }), wall = join(await fresh(), "墙"), index = async () => JSON.parse(await readFile(join(wall, "canvas.json"), "utf8"));
  const boards = async () => Object.keys((await (await Folder.open(wall)).read()).index.boards).sort();
  await canvas("new", join(wall, "甲")); await canvas("add", join(wall, "甲"), "A.dc.html", "--title", "甲的一块");
  await canvas("new", wall); await canvas("add", wall, "B.dc.html", "--title", "墙的一块"); await canvas("add", wall, "散的/C.dc.html", "--title", "也是墙的");
  // What was taken along of a canvas is one too, with its page beside it.
  await cp(join(wall, "甲"), join(wall, "带走/canvas"), { recursive: true }); await writeFile(join(wall, "带走/index.html"), "<p>一页</p>");
  assert.deepEqual(await boards(), ["B.dc.html", "散的/C.dc.html"]); assert.deepEqual(Object.keys((await index()).boards).sort(), ["B.dc.html", "散的/C.dc.html"]);
  await assert.rejects(canvas("add", wall, "甲/D.dc.html"), error => error.code === 2 && /甲 是另一张画布/.test(error.stderr) && !existsSync(join(wall, "甲/D.dc.html")));
  // One of the first version, which listed them: the entry is passed over without a word, and the wall cannot write there.
  const had = await index(), was = await readFile(join(wall, "甲/A.dc.html"), "utf8"); had.boards["甲/A.dc.html"] = { ...had.boards["B.dc.html"], y: 2000 }; had.order.push("甲/A.dc.html"); await writeFile(join(wall, "canvas.json"), JSON.stringify(had));
  const folder = await Folder.open(wall), now = await folder.read(); assert.deepEqual([Object.keys(now.index.boards).sort(), now.trouble], [["B.dc.html", "散的/C.dc.html"], []]);
  const said = await folder.save({ files: [{ path: "甲/A.dc.html", text: null, base: hash(was) }] });
  assert.match(said.refused["甲/A.dc.html"], /另一张画布“甲”/); assert.equal(await readFile(join(wall, "甲/A.dc.html"), "utf8"), was);
  assert.equal(Object.keys((await (await Folder.open(join(wall, "甲"))).read()).index.boards).length, 1, "it is there in its own");
});

test("a canvas from nothing to a folder to give away, and back", { skip: chrome ? false : "no Chrome on this machine", timeout: 120_000 }, async () => {
  const dir = join(await fresh(), "退款"), out = join(await fresh(), "带走"), canvas = async (...args) => (await run(process.execPath, [program, ...args], { env })).stdout;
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
  await writeFile(join(dir, "unused.png"), "x");
  await canvas("export", dir, "--format", "folder", "--out", out);
  assert.deepEqual((await readdir(out, { recursive: true })).filter(name => !name.includes(".canvas")).sort(), ["canvas", "canvas/Main.dc.html", "canvas/canvas.json", "index.html"], "not what no board uses"); assert.deepEqual(await readdir(join(out, "canvas/.canvas")), ["shared"], "neither the versions nor what was said");
  const page = await readFile(join(out, "index.html"), "utf8");
  assert.match(page, /退款要走三步/); assert.doesNotMatch(page, /<script/, "to be read without a program");
  await canvas("check", out);
  await assert.rejects(canvas("export", dir, "--format", "folder", "--out", out), /已经有东西/);
  assert.match(await canvas("new", out), /canvas 已经是一张画布了/, "what was taken along is one already");
});
/** A canvas here, and there as it was sent: `mine` and `theirs`, and what `merge` says when what stands there comes back by `how`. */
async function apart(boards, more = {}) {
  const room = await fresh(), mine = join(room, "我的"), theirs = join(room, "他的"), canvas = async (...args) => (await run(process.execPath, [program, ...args], { env })).stdout, page = (...lines) => `<!doctype html>\n<html><body>\n<div>\n${lines.map(line => `<p>${line}</p>`).join("\n")}\n</div>\n</body></html>\n`; let n = 0;
  await canvas("new", mine, "--title", "两边"); for (const [path, body] of Object.entries(more)) { await mkdir(dirname(join(mine, path)), { recursive: true }); await writeFile(join(mine, path), body); }
  for (const [name, title] of boards) { await writeFile(join(mine, `${name}.dc.html`), page(...Object.keys(more).map(path => `<img src="${path}">`), "一", "二", "三")); await canvas("add", mine, `${name}.dc.html`, "--title", title); }
  const give = async (dir, to) => { await canvas("export", dir, "--format", "zip", "--out", to); return to; }, take = async (zip, dir) => { for (const { name, body } of unzip(await readFile(zip))) { await mkdir(dirname(join(dir, name)), { recursive: true }); await writeFile(join(dir, name), body); } };
  await take(await give(mine, join(room, "去.zip")), theirs);
  const back = async how => { const out = join(room, `回${++n}${how === "zip" ? ".zip" : ""}`); if (how === "zip") await give(theirs, out); else await canvas("export", theirs, "--format", "folder", "--out", out); return canvas("merge", mine, how === "zip" ? out : join(out, "canvas")); };
  return { mine, theirs, page, canvas, back, title: async (dir, path) => JSON.parse(await readFile(join(dir, "canvas.json"), "utf8")).boards[path]?.title };
}
const HUGE = `<!-- ${"长".repeat(2 * 1024 * 1024 + 10)} -->`;
test("a board too big to be read is there all the same: whichever side has it, putting together leaves both as they are and says so", { timeout: 60_000 }, async () => {
  for (const how of ["zip", "folder"]) {
    const { mine, theirs, page, back, title } = await apart([["A", "甲"], ["B", "乙"], ["C", "丙"]]), at = (dir, name) => join(dir, `${name}.dc.html`), text = (dir, name) => readFile(at(dir, name), "utf8");
    await writeFile(at(mine, "A"), page("我写的") + HUGE); await writeFile(at(theirs, "A"), page("他改的", "二", "三")); await writeFile(at(theirs, "B"), page("他写的") + HUGE); await writeFile(at(theirs, "C"), page("一", "他改的丙", "三"));
    const said = await back(how);
    assert.match(await text(mine, "A"), /我写的/, "mine is not written over"); assert.equal(await text(mine, "B"), page("一", "二", "三"), "mine is not taken away"); assert.match(await text(mine, "C"), /他改的丙/, "the rest comes");
    assert.deepEqual([await title(mine, "A.dc.html"), await title(mine, "B.dc.html")], ["甲", "乙"]); assert.doesNotMatch(said, /撤掉了/); assert.match(said, /要人定的 2 处/);
    assert.match(said, /“甲”（A\.dc\.html）：你这边的超过 2 MB，读不了.*对方改过/); assert.match(said, /“乙”（B\.dc\.html）：对方那边的超过 2 MB，读不了/);
    // Made short again on either side, each is judged from where the two parted, not from what was left lying.
    await writeFile(at(mine, "A"), page("一", "二", "我写的")); await writeFile(at(theirs, "B"), page("一", "二", "他写的")); const then = await back(how);
    assert.equal(await text(mine, "A"), page("他改的", "二", "我写的")); assert.equal(await text(mine, "B"), page("一", "二", "他写的")); assert.doesNotMatch(then, /要人定/); assert.match(then, /改了 第 2 块“乙”/);
  }
});
test("where both changed one place, what the other had is a version too, and his picture is there beside mine", { timeout: 60_000 }, async () => {
  const { mine, theirs, page, canvas, back, title } = await apart([["A", "甲"], ["B", "乙"]], { "assets/图.png": "旧的图" }), img = "<img src=\"assets/图.png\">", at = (dir, name) => join(dir, `${name}.dc.html`), text = (dir, name) => readFile(at(dir, name), "utf8");
  await writeFile(at(mine, "A"), page(img, "一", "我的二", "三")); await writeFile(at(theirs, "A"), page(img, "他的一", "他的二", "三")); await writeFile(join(mine, "assets/图.png"), "我换的图"); await writeFile(join(theirs, "assets/图.png"), "他换的图");
  const said = await back("zip"), n = /他那份在第 (\d+) 版/.exec(said)?.[1], kept = /assets\/图\.png：两边都换了这个文件，留的是你这边的，对方的放在 (\S+)/.exec(said)?.[1]; assert.ok(n && kept, said);
  assert.match(await text(mine, "A"), /他的一[\s\S]*我的二/); assert.equal(await readFile(join(mine, "assets/图.png"), "utf8"), "我换的图"); assert.equal(await readFile(join(mine, kept), "utf8"), "他换的图");
  await canvas("restore", mine, n, "1"); assert.equal(await text(mine, "A"), await text(theirs, "A")); assert.equal(await text(mine, "B"), await text(theirs, "B")); assert.equal(await title(mine, "A.dc.html"), "甲");
});
test("a picture the other side changed under the same name: the one that was here is kept, and it is said where", { timeout: 60_000 }, async () => {
  const { mine, theirs, back } = await apart([["A", "甲"]], { "assets/图.png": "旧的图" }); await writeFile(join(theirs, "assets/图.png"), "他换的图");
  const said = await back("zip"); assert.equal(await readFile(join(mine, "assets/图.png"), "utf8"), "他换的图");
  const kept = /换了 assets\/图\.png，原来的留在 (\S+)/.exec(said); assert.ok(kept, said); assert.equal(await readFile(join(mine, kept[1]), "utf8"), "旧的图");
});
