#!/usr/bin/env node
// The canvas from the command line, for the agent that draws: open it for the person, look at what was drawn, read what was said, keep versions, and make
// it a Document. No dependency and nothing to build; Chrome is needed only for pictures and the check.
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, openSync, realpathSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CanvasError, Folder, TYPES, canvasRoot, changedBetween, tellThread } from "./lib/folder.mjs";
import { INDEX, blankBoard, boardsOn, freeSpot, isBoard, nameOf, numbers, safePath, tidy, writeIndex } from "./lib/format.mjs";
import { stillPage } from "./lib/page.mjs";
import { serve } from "./lib/server.mjs";

const self = fileURLToPath(import.meta.url), say = (/** @type {string} */ line) => { process.stdout.write(`${line}\n`); };
const HELP = `node canvas.mjs <命令> <画布的文件夹> …

  new DIR --title 名字                    新开一张（已经有 canvas.json 就只是用它）
  tidy DIR [--page 页]                    照现在的行列排整齐
  add DIR 文件 --title 结论 --w 1280 --h 720 [--page 页] [--under 文件]   空出一个位置，文件不在就先写个空的
  open DIR [--show]                       开给人看，回一个地址；--show 顺手在默认浏览器里打开
  status DIR | stop DIR                   开着没有 | 关上
  check DIR [文件…]                       程序先挑毛病；有“必须改”的就退出 1
  shot DIR [文件…] [--wall] [--scale 2]   截图，回图片路径；--wall 是整面墙
  said DIR [--all]                        人说了什么
  wait DIR [--seconds 600]                等人说话，说了就回来
  answer DIR 第几条 "回一句" [--done]      回在原处
  view DIR                                人正看着哪儿、点着什么
  keep DIR "改了什么" | versions DIR | diff DIR [从] [到]
  export DIR --format png|pdf|html|zip --out 路径 [文件…]
  pack DIR --project UUID --author UUID --out 私有.json [--document UUID --expected-version N] [--reason 为什么]
                                          做成 evoLoop 文档的导入请求
`;

/** @type {Record<string, (folder: Folder, words: string[], flags: Record<string, any>) => Promise<number | void>>} */
const commands = {
  async add(folder, [file], flags) {
    if (!file || !isBoard(file)) throw new CanvasError("要一个 .dc.html 或 .html 的文件名", "USE");
    const at = await folder.changeIndex(async ({ index, files }) => {
      const w = whole(flags.w, 1280), h = whole(flags.h, 720), had = index.boards[file];
      const page = flags.page ? index.pages.find(one => one.id === flags.page || one.name === flags.page)?.id ?? addPage(index, flags.page) : flags.under ? index.boards[flags.under]?.page : undefined;
      const under = flags.under ? index.boards[flags.under] : null;
      if (flags.under && !under) throw new CanvasError(`没有 ${flags.under} 这一块`, "GONE");
      const spot = under ? { x: under.x, y: under.y + under.h + 120 } : had && (!page || had.page === page) ? { x: had.x, y: had.y } : freeSpot(index, page, w, h);
      index.boards[file] = { ...had, ...spot, w: flags.w || !had ? w : had.w, h: flags.h || !had ? h : had.h, title: flags.title ?? had?.title ?? undefined, ...page ? { page } : {} };
      if (!index.order.includes(file)) index.order.push(file);
      if (!files[file]) { await mkdir(dirname(folder.at(file)), { recursive: true }); await writeFile(folder.at(file), blankBoard(flags.title ?? file.replace(/(\.dc)?\.html?$/, ""), w, h), { flag: "wx" }); }
      return index.boards[file];
    });
    say(`${file} 在 ${at.x},${at.y}，${at.w} × ${at.h}`);
  },
  async tidy(folder, _words, flags) {
    await folder.changeIndex(({ index }) => {
      const page = flags.page ? index.pages.find(one => one.id === flags.page || one.name === flags.page)?.id : index.pages[0]?.id;
      if (flags.page && !page) throw new CanvasError(`没有“${flags.page}”这一页`, "GONE");
      for (const [id, spot] of Object.entries(tidy(boardsOn(index, page).filter(path => !index.boards[path].locked).map(id => ({ id, ...index.boards[id] }))))) Object.assign(index.boards[id], spot);
    });
    say("排好了");
  },
  async open(folder, _words, flags) {
    let now = await running(folder);
    if (!now) {
      await folder.ownSide();
      const was = await lastPort(folder), log = join(folder.side, "server.log"), out = openSync(log, "w");
      // Its working directory is the canvas: that is how evoLoop's client knows which session's work a page on this machine belongs to.
      const child = spawn(process.execPath, [self, "serve", folder.root, ...flags.port ? ["--port", String(flags.port)] : was ? ["--port", String(was), "--or-any"] : []], { cwd: folder.root, detached: true, stdio: ["ignore", out, out] });
      child.unref();
      for (let i = 0; i < 100 && !now; i++) { await pause(80); now = await running(folder); if (child.exitCode !== null) break; }
      if (!now) throw new CanvasError(`没有开起来：${(await readFile(log, "utf8").catch(() => "")).trim().split("\n").at(-1) || "不知道为什么"}`, "START");
    }
    const { index } = await folder.read(), title = index.title ?? basename(folder.root);
    say(now.url);
    say(`${title}：${Object.keys(index.boards).length} 块${index.pages.length > 1 ? `，${index.pages.length} 页` : ""}。改了文件，开着的页面自己会变。`);
    if (flags.show) spawn(process.platform === "darwin" ? "open" : "xdg-open", [now.url], { stdio: "ignore", detached: true }).on("error", () => say("没有打开浏览器，把上面的地址给人")).unref();
  },
  async serve(folder, _words, flags) {
    const idleMs = 8 * 3600_000, start = (/** @type {number} */ port) => serve(folder, { port, idleMs, log: line => process.stderr.write(`${line}\n`), onIdle: () => void end() });
    const port = whole(flags.port, 0);
    const made = await start(port).catch(error => { if (flags["or-any"]) return start(0); throw error; });
    let over = false;
    const end = async () => { if (over) return; over = true; await rm(join(folder.side, "server.json"), { force: true }); await made.close(); process.exit(0); };
    await folder.ownSide();
    await writeFile(join(folder.side, "server.json"), `${JSON.stringify({ url: made.url, port: made.port, pid: process.pid, key: made.key })}\n`);
    await writeFile(join(folder.side, "port.json"), `${JSON.stringify({ port: made.port })}\n`);
    say(made.url);
    process.on("SIGTERM", () => void end()); process.on("SIGINT", () => void end());
    await new Promise(() => undefined);
  },
  async status(folder) { const now = await running(folder); say(now ? `开着：${now.url}` : "没有开"); return now ? 0 : 1; },
  async stop(folder) {
    const now = await running(folder);
    if (!now) return say("本来就没开");
    await fetch(`${now.url}api/stop`, { method: "POST", headers: { "x-canvas": "1" }, body: JSON.stringify({ key: now.key }) }).catch(() => undefined);
    for (let i = 0; i < 50 && await running(folder); i++) await pause(60);
    say("关上了");
  },
  async check(folder, words) {
    const only = await chosen(folder, words), found = await with_(folder, studio => studio.check(only));
    const must = found.filter(item => item.blocking), look = found.filter(item => !item.blocking);
    const line = (/** @type {(typeof found)[number] & { el?: string }} */ item) => `  ${item.n ? `第 ${item.n} 块` : ""}${item.file === INDEX ? "" : `（${item.file}${item.el ? `，元素 ${item.el}` : ""}）`} ${item.kind}：${item.say}`;
    if (must.length) say(`必须改 ${must.length} 处：\n${must.map(line).join("\n")}`);
    if (look.length) say(`看一眼 ${look.length} 处：\n${look.map(line).join("\n")}`);
    if (!found.length) say("程序没挑出毛病。");
    say("程序只看得见裁掉、叠住、太小、看不清；讲没讲清楚，要截图自己看。");
    return must.length ? 1 : 0;
  },
  async shot(folder, words, flags) {
    const dir = resolve(flags.out ?? join(folder.side, "shots")), only = await chosen(folder, words), { index } = await folder.read(), many = numbers(index);
    await folder.ownSide(); await mkdir(dir, { recursive: true });
    await with_(folder, async studio => {
      if (flags.wall || !only.length && !words.length && flags.page) { const at = join(dir, "墙.png"); await writeFile(at, await studio.overview(flags.page)); say(at); if (!only.length) return; }
      const files = only.length ? only : [...many.keys()];
      for (const file of files) { const { body, trouble } = await studio.shot(file, Number(flags.scale) || 1, { el: flags.el }), at = join(dir, `${many.get(file) ?? 0}-${file.replace(/[/\\]/g, "_").replace(/(\.dc)?\.html?$/, "")}${flags.el ? `-${String(flags.el).replace(/[^\w.]/g, "_")}` : ""}.png`); await writeFile(at, body); say(`${at}　${nameOf(index, file)}${trouble.length ? `　出错：${trouble[0]}` : ""}`); }
    });
  },
  async said(folder, _words, flags) {
    const { threads } = await folder.comments(), { index } = await folder.read(), list = threads.filter(thread => flags.all || thread.state !== "done");
    if (!list.length) return say(flags.all ? "还没有人说过什么。" : "没有等着办的话。");
    say(list.map(thread => tellThread(thread, index) + (thread.state === "done" ? "\n  （好了）" : "")).join("\n\n"));
    await folder.told(list.map(thread => thread.id));
  },
  async wait(folder, _words, flags) {
    const until = Date.now() + (Number(flags.seconds) || 600) * 1000;
    for (;;) {
      const { threads } = await folder.comments(), fresh = threads.filter(thread => thread.state !== "done" && !thread.told);
      if (fresh.length) { const { index } = await folder.read(); say(fresh.map(thread => tellThread(thread, index)).join("\n\n")); await folder.told(fresh.map(thread => thread.id)); return 0; }
      const left = until - Date.now();
      if (left <= 0) { say("这段时间没有人说话。"); return 3; }
      await new Promise(done => { const stop = folder.watch(what => { if (what.side) { clearTimeout(timer); stop(); done(undefined); } }), timer = setTimeout(() => { stop(); done(undefined); }, Math.min(left, 30_000)); });
    }
  },
  async answer(folder, [id, text], flags) {
    const n = Number(String(id).replace("#", ""));
    if (!n || !text && !flags.done) throw new CanvasError('用法：answer DIR 第几条 "回一句" [--done]', "USE");
    if (text) await folder.reply(n, text, flags.by ?? "智能体");
    if (flags.done) await folder.settle(n, "done");
    say(`第 ${n} 条${text ? "回了" : ""}${flags.done ? "，标成好了" : ""}`);
  },
  async view(folder) {
    const now = await folder.looking();
    if (!now) return say("还没有人打开看过。");
    const where = (/** @type {any} */ one) => `${one.n ? `第 ${one.n} 块` : ""}“${one.name}”（${one.file}）`, ago = Math.round((Date.now() - Date.parse(now.at)) / 1000);
    say(`${ago < 90 ? `${ago} 秒前` : `${Math.round(ago / 60)} 分钟前`}${now.pageName ? `，在“${now.pageName}”这一页` : ""}，看的大小 ${Math.round(now.zoom * 100)}%`);
    if (now.els?.length) for (const el of now.els) say(`点着：${where(el)}里的 <${el.tag}> ${el.el}${el.quote ? `，写着“${el.quote.slice(0, 200)}”` : ""}`);
    if (now.words) say(`选中的字：${now.words}`);
    if (now.boards?.length) say(`选着：${now.boards.map(where).join("、")}`);
    if (now.notes?.length) say(`选着墙上的：${now.notes.map((/** @type {any} */ note) => `${note.id}${note.text ? `“${String(note.text).slice(0, 60)}”` : `（${note.kind}）`}`).join("、")}`);
    if (now.seen?.length) say(`眼前有：${now.seen.map(where).join("、")}`);
  },
  async keep(folder, [why], flags) { const made = await folder.keep(why ?? "", flags.by ?? "智能体"); say(made ? `第 ${made.n} 版${made.changed ? `：${changeSaid(made.changed)}` : ""}` : "和上一版一样，没有再留"); },
  async versions(folder) { const all = await folder.versions(); say(all.length ? all.map(one => `第 ${one.n} 版　${new Date(one.at).toLocaleString("sv-SE").slice(0, 16)}　${one.by}　${one.say}`).join("\n") : "还没有留过版本。"); },
  async diff(folder, [from, to]) {
    const all = await folder.versions(), a = from ? await folder.version(Number(from)) : all.at(-1);
    if (!a) throw new CanvasError("还没有留过版本", "GONE");
    const now = await folder.read(), b = to ? await folder.version(Number(to)) : { files: Object.fromEntries(Object.entries(now.files).map(([path, file]) => [path, file.hash])) };
    say(`第 ${a.n} 版到${to ? `第 ${to} 版` : "现在"}：${changeSaid(changedBetween(a, b))}`);
  },
  async export(folder, words, flags) {
    if (!flags.out) throw new CanvasError("要 --out 存到哪儿", "USE");
    const only = await chosen(folder, words), made = await with_(folder, studio => studio.picture({ format: flags.format ?? "pdf", files: only.length ? only : undefined, page: flags.page, scale: Number(flags.scale) || 2 }));
    // Several pictures come as one .zip, whatever the ending asked for.
    const ending = extname(flags.out), at = !ending ? join(resolve(flags.out), made.name) : made.type === "application/zip" && ending !== ".zip" ? resolve(`${flags.out.slice(0, -ending.length)}.zip`) : resolve(flags.out);
    await mkdir(dirname(at), { recursive: true }); await writeFile(at, made.body); say(at);
  },
  /** The import request of a Document whose entry is a page of pictures anyone can read, and whose attachments are the canvas itself, to be opened again. */
  async pack(folder, _words, flags) {
    for (const need of ["project", "author", "out"]) if (!flags[need]) throw new CanvasError(`要 --${need}`, "USE");
    if (!!flags.document !== !!flags["expected-version"]) throw new CanvasError("改已有的文档要同时给 --document 和 --expected-version", "USE");
    const { index, files, broken, trouble } = await folder.read(), order = [...numbers(index).keys()], title = flags.title ?? index.title ?? basename(folder.root);
    if (broken) throw new CanvasError(`${trouble[0]}。先把它改对`, "BROKEN");
    if (!order.length) throw new CanvasError("画布还是空的", "EMPTY");
    const page = await with_(folder, studio => studio.wall(order, index)), used = [...order.map(path => files[path].text), JSON.stringify(index.notes)].join("\n");
    const rest = (await folder.list()).filter(path => path !== INDEX && !files[path] && TYPES[extname(path).toLowerCase()] && (used.includes(basename(path)) || order.some(file => files[file].text.includes(path))));
    const assets = [{ path: `target/${INDEX}`, body: Buffer.from(writeIndex(index)) }, ...order.map(path => ({ path: `target/${path}`, body: Buffer.from(files[path].text) })), ...await Promise.all(rest.map(async path => ({ path: `target/${path}`, body: await readFile(folder.at(path)) })))];
    if (assets.length > 50) throw new CanvasError(`一份文档最多带 50 个附件，这张有 ${assets.length} 个。按页拆成几张`, "SIZE");
    const all = page.length + assets.reduce((sum, one) => sum + one.body.length, 0);
    if (all > 16 * 1024 * 1024) throw new CanvasError(`一份文档最多 16 MB，这张有 ${(all / 1024 / 1024).toFixed(1)} MB。先把图压小`, "SIZE");
    const entry = Buffer.from(page), sha = (/** @type {Buffer} */ body) => createHash("sha256").update(body).digest("hex"), uploads = /** @type {Array<{ blobId: string, base64: string }>} */ ([]);
    const put = (/** @type {Buffer} */ body) => { const blobId = randomUUID(); uploads.push({ blobId, base64: body.toString("base64") }); return blobId; };
    const command = {
      projectId: flags.project, operationId: randomUUID(), documentId: flags.document ?? randomUUID(), revisionId: randomUUID(), format: "html", mediaType: "text/html", originalName: "target.html",
      author: flags.author, reason: flags.reason ?? (flags.document ? "画布改了" : "画布"), mode: flags.document ? "revise" : "create", ...flags.document ? { expectedVersion: Number(flags["expected-version"]) } : { title, kind: "spec" },
      source: { storage: "blob", payloadRef: put(entry), contentHash: sha(entry), size: entry.length, entrypoint: "target.html", assets: assets.map(({ path, body }) => ({ path, blobId: put(body), contentHash: sha(body), size: body.length, mediaType: (TYPES[extname(path).toLowerCase()] ?? "application/octet-stream").split(";")[0] })) },
    };
    await writeFile(resolve(flags.out), JSON.stringify({ command, uploads }), { mode: 0o600, flag: "wx" });
    say(`${resolve(flags.out)}\n文档 ${command.documentId}　修订 ${command.revisionId}　${assets.length + 1} 个文件，${(all / 1024 / 1024).toFixed(1)} MB`);
  },
  /** One board as a page that stands on its own, on standard output. */
  async page(folder, [file]) { const { files, index } = await folder.read(); if (!files[file]) throw new CanvasError(`没有 ${file} 这一块`, "GONE"); process.stdout.write(stillPage(files[file].text, { title: nameOf(index, file) })); },
};

const pause = (/** @type {number} */ ms) => new Promise(done => setTimeout(done, ms));
const whole = (/** @type {unknown} */ said, /** @type {number} */ other) => Number.isFinite(Number(said)) && said !== undefined && said !== "" ? Math.round(Number(said)) : other;
const changeSaid = (/** @type {{ added: string[], changed: string[], removed: string[] }} */ change) => [change.changed.length && `改了 ${change.changed.join("、")}`, change.added.length && `加了 ${change.added.join("、")}`, change.removed.length && `去了 ${change.removed.join("、")}`].filter(Boolean).join("；") || "没有变";
const addPage = (/** @type {import("./lib/format.mjs").Index} */ index, /** @type {string} */ name) => { const id = `p${randomUUID().slice(0, 6)}`; if (!index.pages.length && Object.keys(index.boards).length) index.pages.push({ id: "p1", name: "第 1 页" }); index.pages.push({ id, name }); return id; };
/** In a repository, and not left out of it. @param {string} root @returns {Promise<boolean>} */
const followsCommits = root => new Promise(done => { const real = realpathSync(root); execFile("git", ["-C", real, "check-ignore", "-q", join(real, INDEX)], error => done(error?.code === 1)); });
/** By file, by name or by number. @param {Folder} folder @param {string[]} words */
async function chosen(folder, words) {
  if (!words.length) return [];
  const { index } = await folder.read(), many = [...numbers(index)];
  return words.map(word => { const found = index.boards[word] ? word : many.find(([path, n]) => String(n) === word || path.replace(/(\.dc)?\.html?$/, "") === word || nameOf(index, path) === word)?.[0]; if (!found) throw new CanvasError(`没有“${word}”这一块`, "GONE"); return found; });
}
async function lastPort(/** @type {Folder} */ folder) { try { return JSON.parse(await readFile(join(folder.side, "port.json"), "utf8")).port; } catch { return 0; } }
/** The service of this very canvas, if it is up. @param {Folder} folder @returns {Promise<{ url: string, port: number, key: string } | null>} */
async function running(folder) {
  try {
    const now = JSON.parse(await readFile(join(folder.side, "server.json"), "utf8"));
    if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(now.url)) return null;
    const answer = await fetch(`${now.url}api/who`, { signal: AbortSignal.timeout(1500) });
    return (await answer.json()).root === folder.root ? now : null;
  } catch { return null; }
}
/** A service of its own for one picture or check; what is open for the person is left alone. @template T @param {Folder} folder @param {(studio: import("./lib/studio.mjs").Studio) => Promise<T>} work */
async function with_(folder, work) { const made = await serve(folder); try { return await work(made.studio); } finally { await made.close(); } }

async function main() {
  const { positionals, values } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, strict: true, options: { ...Object.fromEntries(["title", "w", "h", "page", "under", "port", "scale", "el", "out", "seconds", "by", "format", "project", "author", "document", "expected-version", "reason"].map(name => [name, { type: /** @type {const} */ ("string") }])), ...Object.fromEntries(["show", "wall", "all", "done", "or-any", "help"].map(name => [name, { type: /** @type {const} */ ("boolean") }])) } });
  const [name, dir, ...words] = positionals;
  if (!name || values.help || name === "help") { process.stdout.write(HELP); return name || values.help ? 0 : 2; }
  if (name === "new") {
    if (!dir) throw new CanvasError("要一个文件夹", "USE");
    const root = resolve(dir), had = existsSync(root) ? canvasRoot(root) : null;
    if (had) return say(`${had} 已经是一张画布了`), 0;
    await mkdir(root, { recursive: true });
    await writeFile(join(root, INDEX), writeIndex({ v: 3, title: String(values.title || basename(root)), pages: [], boards: {}, order: [], notes: {} }), { flag: "wx" });
    await new Folder(realpathSync(root)).ownSide();
    say(root);
    if (await followsCommits(root)) say("这个文件夹会跟着 git 提交。不想交上去就放到 git 不收的地方，比如工作目录的 .local/canvas/ 下面");
    return 0;
  }
  const work = commands[name];
  if (!work) { process.stderr.write(`没有 ${name} 这个命令\n\n${HELP}`); return 2; }
  return await work(await Folder.open(dir ?? "."), words, values) || 0;
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) main().then(code => { process.exitCode = code; }, error => { const known = error instanceof CanvasError || error?.code?.startsWith?.("ERR_PARSE_ARGS"); process.stderr.write(`${known ? error.message : error.stack}\n`); process.exitCode = 2; });
export { commands, safePath };
