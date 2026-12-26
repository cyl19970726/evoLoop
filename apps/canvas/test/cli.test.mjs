// The program as someone uses it who has nothing but this folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as format from "../src/board/format.mjs";
import { findChrome } from "../src/picture/chrome.mjs";
import { Folder, hash } from "../src/service/folder.mjs";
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
  await cp(join(alone, "examples/refund"), dir, { recursive: true });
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
  await assert.rejects(canvas("tidy", join(room, "甲/A.dc.html")), error => /里没有 canvas\.json/.test(error.stderr) && !/at /.test(error.stderr));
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
  assert.deepEqual((await readdir(out, { recursive: true })).sort(), ["canvas", "canvas/Main.dc.html", "canvas/canvas.json", "index.html"], "neither the versions nor what no board uses");
  const page = await readFile(join(out, "index.html"), "utf8");
  assert.match(page, /退款要走三步/); assert.doesNotMatch(page, /<script/, "to be read without a program");
  await canvas("check", out);
  await assert.rejects(canvas("export", dir, "--format", "folder", "--out", out), /已经有东西/);
  assert.match(await canvas("new", out), /canvas 已经是一张画布了/, "what was taken along is one already");
});
