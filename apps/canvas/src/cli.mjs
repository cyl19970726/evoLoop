// The canvas from the command line, for the agent that draws and for whoever wants to open one: open it, look at what was drawn, read what was said, keep
// versions, take it along. No dependency and nothing to build; Chrome is needed only for pictures and the check.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, openSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { after, areaCalled, areasOf, carry, closeAfter, inTheWay, placeIn } from "./board/areas.mjs";
import { LINK } from "./service/files.mjs";
import { CanvasError, Folder, changedBetween, hash, ownCanvas, tellThread } from "./service/folder.mjs";
import { INDEX, blankBoard, boardsOn, freeSpot, isBoard, nameOf, numbers, ringNow, stands, tidy, writeIndex } from "./board/format.mjs";
import { tellDifferences } from "./board/differ.mjs";
import { search } from "./board/parse.mjs";
import { stillPage } from "./board/page.mjs";
import { tellPlaces } from "./board/places.mjs";
import { unzip } from "./picture/zip.mjs";
import { takeIn } from "./service/share.mjs";
import { bundle } from "./picture/bundle.mjs";
import { tellFaults } from "./picture/check.mjs";
import { serve } from "./service/server.mjs";

const program = fileURLToPath(new URL("../bin/canvas.mjs", import.meta.url)), say = (/** @type {string} */ line) => { process.stdout.write(`${line}\n`); };
const HELP = `node canvas.mjs <命令> <画布的文件夹> …

  new DIR --title 名字                    新开一张（已经有 canvas.json 就只是用它）
  tidy DIR [--page 页]                    照现在的行列排整齐
  add DIR 文件 --title 名字 --w 1440 --h 900 [--page 页] [--in 哪一片 | --after 第几块 | --under 文件]   空出一个位置，文件不在就先写个空的
  add DIR 已有的文件 --title 新标题           改标题，别的不动；改大小用 --w --h
  list DIR [字]                           有哪几片、哪几块；给了字，就说在哪几块里
  move DIR 第几块… --in 哪一片 | --after 第几块 [--close]   挪过去，头上的字跟着走；--close 把空出来的补上
  remove DIR 第几块…                      撤掉，先留一版，找得回
  open DIR [--show]                       开给人看，回一个地址；--show 顺手在默认浏览器里打开
  status DIR | stop DIR [--now]           开着没有 | 关上；人还开着看，就等他关了页面再停，--now 是立刻
  check DIR [文件…]                       程序先挑毛病；有“必须改”的就退出 1
  shot DIR [文件…] [--wall] [--in 哪一片] [--said 第几条] [--version 第几版] [--scale 2] [--out 文件夹]   截图，回图片路径，再截会换掉旧的；--wall 是整面墙，--in 是墙上的一片，--said 是那一条话圈着的地方
  said DIR [--all]                        人说了什么
  wait DIR [--seconds 600]                等人说话，说了就回来；没人说，到时候退出 3
  answer DIR 第几条 "回一句" [--done]      回在原处
  view DIR                                人正看着哪儿、点着什么
  keep DIR "改了什么" | versions DIR | diff DIR [从] [到]
  restore DIR 第几版 [第几块…]             退回那一版，或只退几块；现在的先留一版
  export DIR --format png|pdf|html|zip --out 路径 [文件…]
  export DIR --format folder --out 新文件夹 [--words]    index.html 谁都能看，canvas/ 里是画布本身，能再打开；说过的话要带就加 --words
  merge DIR 对方发来的文件夹或.zip [--by 名字]    两边各改了一阵，合到一起；改在同一处的留这边的，列出来给人定
`;

/** @type {Record<string, (folder: Folder, words: string[], flags: Record<string, any>) => Promise<number | void>>} */
const commands = {
  async add(folder, [file], flags) {
    if (!file || !isBoard(file)) throw new CanvasError("要一个 .dc.html 或 .html 的文件名", "USE");
    const other = folder.another(file);
    if (other) throw new CanvasError(`${other} 是另一张画布，要加就加到那一张：add ${join(folder.root, other)}`, "USE");
    const at = await folder.changeIndex(async ({ index, files, unplaced }) => {
      // Boards that lie there and were not put anywhere yet are shown where there is room: they are in nobody's way, and are given a place each in its turn.
      const loose = unplaced.includes(file) ? index.boards[file] : null; for (const path of unplaced) delete index.boards[path]; index.order = index.order.filter(path => index.boards[path]);
      const w = whole(flags.w, loose?.w ?? 1440), h = whole(flags.h, loose?.h ?? 900), had = index.boards[file], beside = flags.after ? picked(index, [flags.after])[0] : null, area = flags.in ? called(index, flags.in) : null;
      const page = beside ? index.boards[beside].page : area ? index.notes[area.id].page : flags.page ? index.pages.find(one => one.id === flags.page || one.name === flags.page)?.id ?? addPage(index, flags.page) : flags.under ? index.boards[flags.under]?.page : undefined;
      const under = flags.under ? index.boards[flags.under] : null;
      if (flags.under && !under) throw new CanvasError(`没有 ${flags.under} 这一块`, "GONE");
      const spot = beside || area ? free(index, page, { ...beside ? after(index, beside) : placeIn(index, /** @type {any} */ (area)), w, h }, [file]) : under ? { x: under.x, y: under.y + under.h + 120 } : had && (!page || had.page === page) ? { x: had.x, y: had.y } : freeSpot(index, page, w, h);
      index.boards[file] = { ...had, ...spot, w: flags.w || !had ? w : had.w, h: flags.h || !had ? h : had.h, title: flags.title ?? had?.title ?? undefined, ...page ? { page } : {} };
      if (!index.order.includes(file)) index.order.push(file);
      if (!files[file]) { await mkdir(dirname(folder.at(file)), { recursive: true }); await writeFile(folder.at(file), blankBoard(flags.title ?? file.replace(/(\.dc)?\.html?$/, ""), w, h), { flag: "wx" }); }
      return index.boards[file];
    });
    say(`${file} 在 ${at.x},${at.y}，${at.w} × ${at.h}`);
  },
  async list(folder, words) {
    const { index, files } = await folder.read(), many = numbers(index), said = words.join(" ").toLowerCase(), line = (/** @type {string} */ path) => `第 ${many.get(path)} 块“${nameOf(index, path)}”（${path}）`;
    if (said) {
      const found = [...many.keys()].map(path => ({ path, hits: search(files[path]?.text ?? "", said), named: nameOf(index, path).toLowerCase().includes(said) })).filter(one => one.hits.length || one.named).sort((a, b) => Number(b.named) - Number(a.named) || b.hits.length - a.hits.length);
      for (const { path, hits, named } of found) { const [hit] = hits, around = hit ? `${hit.before}${hit.hit}${hit.after}`.replace(/\s+/g, " ").trim() : ""; say(`${line(path)}${named ? "　标题里就有" : ""}${hits.length ? `　${hits.length} 处${named ? "" : `：“${around.length > 50 ? `${around.slice(0, 50)}…` : around}”`}` : ""}`); }
      const notes = Object.values(index.notes).filter(note => String(note.text ?? note.name ?? "").toLowerCase().includes(said));
      if (notes.length) say(`墙上的字：${notes.slice(0, 12).map(note => `“${String(note.text ?? note.name).replace(/\s+/g, " ").slice(0, 40)}”`).join("、")}${notes.length > 12 ? ` 等 ${notes.length} 处` : ""}`);
      return found.length || notes.length ? undefined : say("没有");
    }
    for (const page of index.pages.length ? index.pages : [{ id: undefined, name: "" }]) {
      if (index.pages.length > 1) say(`【${page.name}】`);
      const { areas, loose } = areasOf(index, page.id), go = (/** @type {typeof areas} */ list, /** @type {string} */ deep) => { for (const area of list) { say(`${deep}${area.name || "没有名字的一片"}`); for (const path of area.boards) say(`${deep}  ${line(path)}`); go(area.areas, `${deep}  `); } };
      go(areas, "");
      if (loose.length && areas.length) say("不在哪一片里");
      for (const path of loose) say(`${areas.length ? "  " : ""}${line(path)}`);
    }
  },
  async move(folder, words, flags) {
    const said = await folder.changeIndex(({ index }) => {
      const paths = picked(index, words);
      if (!paths.length || !flags.after === !flags.in) throw new CanvasError("用法：move DIR 第几块… --after 第几块，或 --in 哪一片", "USE");
      let last = flags.after ? picked(index, [flags.after])[0] : null; const area = flags.in ? called(index, flags.in) : null;
      if (last && paths.includes(last)) throw new CanvasError("不能挪到它自己后面", "USE");
      for (const path of paths) {
        // The hole it leaves is closed first: where it goes may be in the same row.
        const board = index.boards[path], close = flags.close ? closeAfter(index, path) : null, page = last ? index.boards[last].page : index.notes[/** @type {any} */ (area).id].page, was = { x: board.x, y: board.y };
        carry(index, path, { x: -1e7, y: -1e7 }); close?.();
        const to = last ? after(index, last) : placeIn(index, called(index, String(flags.in)));
        if (page === undefined) delete board.page; else board.page = page;
        try { free(index, page, { ...to, w: board.w, h: board.h }, [path]); } catch (error) { Object.assign(board, was); throw error; }
        carry(index, path, to); last = path;
      }
      return paths.map(path => `“${nameOf(index, path)}” 在 ${index.boards[path].x},${index.boards[path].y}`);
    });
    say(said.join("\n"));
  },
  async tidy(folder, _words, flags) {
    await folder.changeIndex(({ index }) => {
      const page = flags.page ? index.pages.find(one => one.id === flags.page || one.name === flags.page)?.id : index.pages[0]?.id;
      if (flags.page && !page) throw new CanvasError(`没有“${flags.page}”这一页`, "GONE");
      for (const [id, spot] of Object.entries(tidy(boardsOn(index, page).filter(path => !index.boards[path].locked).map(id => ({ id, ...index.boards[id] }))))) Object.assign(index.boards[id], spot);
    });
    say("排好了");
  },
  async remove(folder, words, flags) {
    const paths = await chosen(folder, words);
    if (!paths.length) throw new CanvasError("要撤哪一块", "USE");
    const { index } = await folder.read(), names = paths.map(path => `“${nameOf(index, path)}”`).join("、"), n = await folder.remove(paths, flags.by ?? "智能体");
    say(`撤掉了 ${names}。原来的在第 ${n} 版里，要找回：restore ${folder.root} ${n} ${paths.join(" ")}`);
  },
  async restore(folder, [n, ...words], flags) {
    if (!Number(n)) throw new CanvasError("要退回第几版。有哪些版，用 versions 看", "USE");
    // By the numbers and names of that version: a board taken away has none now.
    const then = await folder.version(Number(n)), was = await folder.restore(Number(n), picked(then.index, words), flags.by ?? "智能体");
    say(`${words.length ? words.join("、") : "整张画布"}退回了第 ${n} 版。退之前的样子是第 ${was} 版`);
  },
  async open(folder, _words, flags) {
    let now = await running(folder);
    // Opened by another version of this program, or by a copy of it elsewhere: that one would go on giving the page it had, or none if it is gone.
    if (now && now.program !== await mark()) { await close(folder, now); now = await running(folder); }
    if (now) await ask(now, "stay");
    if (!now) {
      await folder.ownSide();
      const was = await lastPort(folder), log = folder.own("server.log"), out = openSync(log, "w");
      // Its working directory is the canvas: a program that lists what is served on this machine can tell by it whose work this is.
      const child = spawn(process.execPath, [program, "serve", folder.root, ...flags.port ? ["--port", String(flags.port)] : was ? ["--port", String(was), "--or-any"] : []], { cwd: folder.root, detached: true, stdio: ["ignore", out, out] });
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
    const which = await mark(), idleMs = 8 * 3600_000, start = (/** @type {number} */ port) => serve(folder, { port, idleMs, log: line => process.stderr.write(`${line}\n`), onIdle: () => void end() });
    const port = whole(flags.port, 0);
    const made = await start(port).catch(error => { if (flags["or-any"]) return start(0); throw error; });
    let over = false;
    const end = async () => { if (over) return; over = true; await rm(folder.own("server.json"), { force: true }); await made.close(); process.exit(0); };
    await folder.ownSide();
    await writeFile(folder.own("server.json"), `${JSON.stringify({ url: made.url, port: made.port, pid: process.pid, key: made.key, program: which })}\n`);
    await writeFile(folder.own("port.json"), `${JSON.stringify({ port: made.port })}\n`);
    say(made.url);
    process.on("SIGTERM", () => void end()); process.on("SIGINT", () => void end());
    await new Promise(() => undefined);
  },
  async status(folder) { const now = await running(folder); say(now ? `开着：${now.url}` : "没有开"); return now ? 0 : 1; },
  async stop(folder, _words, flags) {
    const now = await running(folder);
    if (!now) return say("本来就没开");
    if (now.eyes && !flags.now) { await ask(now, "alone"); return say("有人正开着看，先不关：他关了页面，它自己就停。非要现在关，加 --now"); }
    await close(folder, now);
    say("关上了");
  },
  async check(folder, words) {
    const only = await chosen(folder, words), found = await with_(folder, studio => studio.check(only));
    const must = found.filter(item => item.blocking), look = found.filter(item => !item.blocking);
    const lines = (/** @type {typeof found} */ some) => tellFaults(some).map(line => `  ${line}`).join("\n");
    if (must.length) say(`必须改 ${must.length} 处：\n${lines(must)}`);
    if (look.length) say(`看一眼 ${look.length} 处：\n${lines(look)}`);
    if (!found.length) say("程序没挑出毛病。");
    say("程序只看得见裁掉、叠住、撑破、太小、看不清；讲没讲清楚，要截图自己看。");
    return must.length ? 1 : 0;
  },
  async shot(folder, words, flags) {
    /** @type {import("./service/folder.mjs").Thread | undefined} */ const about = flags.about ?? (flags.said ? (await folder.comments()).threads.find(thread => thread.id === Number(flags.said)) : undefined);
    if (flags.said && !about) throw new CanvasError(`没有第 ${flags.said} 条`, "GONE");
    if (flags.version) return await asOf(folder, Number(flags.version), then => commands.shot(then, words, { ...flags, about, version: undefined, own: (/** @type {string} */ name) => folder.own("shots", `第 ${flags.version} 版`, name) }));
    const own = flags.own ?? ((/** @type {string} */ name) => folder.own("shots", name)), to = (/** @type {string} */ name) => flags.out ? join(resolve(flags.out), name) : own(name), dir = dirname(to("x")), only = await chosen(folder, words), { index } = await folder.read(), many = numbers(index);
    await folder.ownSide(); await mkdir(dir, { recursive: true }); if (!flags.out && !flags.own) await oldAway(folder, dir, many);
    await with_(folder, async studio => {
      if (about) {
        const { ring, file, things } = about, at = to(`说-${about.id}.png`);
        if (file && !index.boards[file]) throw new CanvasError(`第 ${about.id} 条说的那一块已经不在了：${file}。看当时的：shot --said ${about.id} --version ${about.version}`, "GONE");
        const now = !file && ring ? ringNow(ring, things, thing => stands(index, thing)) : null, later = file ? await folder.since(about) : null, { body, lost } = file && later ? await studio.shot(file, Number(flags.scale) || 1, { about: later.thread }) : { body: await studio.overview(about.page, now ?? ring, !!ring), lost: !!ring && !now };
        await writeFile(at, body); return say(`${at}${lost ? "　当时指着的已经找不到了，图上是原来的位置，不一定还是它" : later?.changed ? "　当时指着的后来改过，图上是现在在那儿的" : ""}`);
      }
      if (flags.wall || !only.length && !words.length && flags.page) { const at = to("墙.png"); await writeFile(at, await studio.overview(flags.page)); say(at); if (!only.length) return; }
      if (flags.in) { const area = called(index, flags.in), at = to(`${area.name.replace(/[/\\:]/g, "_")}.png`); await writeFile(at, await studio.overview(index.notes[area.id].page, area.box)); say(at); if (!only.length) return; }
      const files = only.length ? only : [...many.keys()];
      for (const file of files) { const { body, trouble } = await studio.shot(file, Number(flags.scale) || 1, { el: flags.el }), at = to(`${pictureOf(file, many)}${flags.el ? `-${String(flags.el).replace(/[^\w.]/g, "_")}` : ""}.png`); await writeFile(at, body); say(`${at}　${nameOf(index, file)}${trouble.length ? `　出错：${trouble[0]}` : ""}`); }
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
      if (left <= 0) { const open = threads.filter(thread => thread.state !== "done" && thread.replies.at(-1)?.by !== "智能体"); say(`这段时间没有人说话。${open.length ? `说过还没回的：${open.map(thread => `#${thread.id}`).join("、")}，用 said 看。` : ""}`); return 3; }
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
  async keep(folder, [why], flags) {
    const before = (await folder.versions()).at(-1), made = await folder.keep(why ?? "", flags.by ?? "智能体"), places = made && before ? tellPlaces(before.index, made.index, made.index) : [];
    say(made ? `第 ${made.n} 版${made.changed ? `：${[anyChange(made.changed) || !places.length ? changeSaid(made.changed) : "", places.length ? `墙上：${places.join("、")}` : ""].filter(Boolean).join("；")}` : ""}` : "和上一版一样，没有再留");
  },
  async versions(folder) { const all = await folder.versions(); say(all.length ? all.map(one => `第 ${one.n} 版　${new Date(one.at).toLocaleString("sv-SE").slice(0, 16)}　${one.by}　${one.say}`).join("\n") : "还没有留过版本。"); },
  async diff(folder, [from, to]) {
    const all = await folder.versions(), a = from ? await folder.version(Number(from)) : all.at(-1);
    if (!a) throw new CanvasError("还没有留过版本", "GONE");
    const now = await folder.read(), b = to ? await folder.version(Number(to)) : { files: Object.fromEntries(Object.entries(now.files).map(([path, file]) => [path, file.hash])), index: now.index, texts: now.files }, was = (await folder.version(a.n)).texts, texts = /** @type {Record<string, { text: string }>} */ (/** @type {any} */ (b).texts), change = changedBetween(a, b), places = tellPlaces(a.index, b.index, b.index);
    say(`第 ${a.n} 版到${to ? `第 ${to} 版` : "现在"}：${places.length && !anyChange(change) ? "字和样子没有变" : changeSaid(change)}`);
    for (const path of change.changed) if (was[path] && texts[path]) say(`  ${path}：${tellDifferences(was[path].text, texts[path].text).join("；")}`);
    if (places.length) say(`  墙上：${places.join("；")}`);
  },
  async export(folder, words, flags) {
    if (!flags.out) throw new CanvasError("要 --out 存到哪儿", "USE");
    if (flags.format === "folder") {
      if (words.length || flags.page) throw new CanvasError("文件夹里是整张画布，不能只挑几块。只给几块，用 png、pdf、html", "USE");
      const to = resolve(flags.out);
      if ((await readdir(to).catch(() => [])).length) throw new CanvasError(`${to} 里已经有东西了，换个新文件夹`, "USE");
      const files = await with_(folder, studio => bundle(folder, studio, flags.words));
      for (const { path, body } of files) { await mkdir(dirname(join(to, path)), { recursive: true }); await writeFile(join(to, path), body, { flag: "wx" }); }
      say(to); return wordsStay(folder, flags);
    }
    const only = await chosen(folder, words), made = await with_(folder, studio => studio.picture({ format: flags.format ?? "pdf", files: only.length ? only : undefined, page: flags.page, scale: Number(flags.scale) || 2, words: flags.words }));
    // Several pictures come as one .zip, whatever the ending asked for.
    const ending = extname(flags.out), at = !ending ? join(resolve(flags.out), made.name) : made.type === "application/zip" && ending !== ".zip" ? resolve(`${flags.out.slice(0, -ending.length)}.zip`) : resolve(flags.out);
    await mkdir(dirname(at), { recursive: true }); await writeFile(at, made.body); say(at);
    if (flags.format === "zip") await wordsStay(folder, flags);
  },
  async merge(folder, [from], flags) {
    if (!from) throw new CanvasError("用法：merge 我的画布 对方发来的文件夹或 .zip", "USE");
    const at = resolve(from), room = /\.zip$/i.test(at) ? await mkdtemp(join(tmpdir(), "canvas-from-")) : null;
    try {
      if (room) for (const { name, body } of unzip(await readFile(at))) { const to = join(room, name); if (!to.startsWith(room + sep) || /(^|[\\/])\.canvas[\\/]aside[\\/]/i.test(name)) continue; await mkdir(dirname(to), { recursive: true }); await writeFile(to, body); }
      const other = await Folder.open(room ?? at);
      if (other.root === folder.root) throw new CanvasError("这就是同一张画布", "USE");
      const { came, clash, words, version } = await takeIn(folder, other, flags.by ?? "对方");
      say(came.length ? `对方的已经合进来：\n${came.map(one => `  ${one}`).join("\n")}` : "对方的画没有新的改动。");
      if (words) say(`对方说的话 ${words} 条，记在“${flags.by ?? "对方"}”名下，用 said 看`);
      if (clash.length) say(`要人定的 ${clash.length} 处：\n${clash.map(one => `  ${one}`).join("\n")}`);
      say(`合之前的样子是第 ${version} 版`);
    } finally { if (room) await rm(room, { recursive: true, force: true }); }
  },
  /** One board as a page that stands on its own, on standard output. */
  async page(folder, [file]) { const { files, index } = await folder.read(); if (!files[file]) throw new CanvasError(`没有 ${file} 这一块`, "GONE"); process.stdout.write(stillPage(files[file].text, { title: nameOf(index, file) })); },
};

const pictureOf = (/** @type {string} */ file, /** @type {Map<string, number>} */ many) => `${many.get(file) ?? 0}-${file.replace(/[/\\]/g, "_").replace(/(\.dc)?\.html?$/, "")}`;
/** Pictures taken before what they show was changed: whoever opens one takes it for how it is now. @param {Folder} folder @param {string} dir @param {Map<string, number>} many */
async function oldAway(folder, dir, many) {
  const at = async (/** @type {string} */ path) => (await stat(path).catch(() => null))?.mtimeMs ?? 0, times = new Map(await Promise.all([...many.keys()].map(async file => /** @type {[string, number]} */ ([`${pictureOf(file, many)}.png`, await at(folder.at(file))])))), last = Math.max(await at(folder.at(INDEX)), ...times.values()), gone = [];
  for (const name of await readdir(dir)) if (name.endsWith(".png") && await at(join(dir, name)) < (times.get(name) ?? last)) { await rm(join(dir, name), { force: true }); gone.push(name); }
  if (gone.length) say(`去掉了 ${gone.length} 张改动以前拍的图：${gone.join("、")}`);
}
/** What was said on a canvas may not be meant for the one who gets it. @param {Folder} folder @param {Record<string, any>} flags */
const wordsStay = async (folder, flags) => { const { threads } = await folder.comments(); if (threads.length && !flags.words) say(`说过的 ${threads.length} 条话没有带。要一起给，加 --words`); const { unread, odd } = await folder.read(); for (const [path, why] of Object.entries(unread)) say(why === LINK ? `${path} 没有带：${why}` : `${path} ${why}，图里没有，文件带上了`); for (const path of odd) say(`${path} 没有带：文件名里只能有字母、数字、汉字、- 和 _`); };
/** After these an agent reads what came of it. */
const NEEDS = ["check", "shot", "said", "wait", "answer", "keep", "diff"];
const pause = (/** @type {number} */ ms) => new Promise(done => setTimeout(done, ms));
const whole = (/** @type {unknown} */ said, /** @type {number} */ other) => Number.isFinite(Number(said)) && said !== undefined && said !== "" ? Math.round(Number(said)) : other;
const anyChange = (/** @type {{ added: string[], changed: string[], removed: string[] }} */ change) => change.changed.length + change.added.length + change.removed.length > 0;
const changeSaid = (/** @type {{ added: string[], changed: string[], removed: string[] }} */ change) => [change.changed.length && `改了 ${change.changed.join("、")}`, change.added.length && `加了 ${change.added.join("、")}`, change.removed.length && `去了 ${change.removed.join("、")}`].filter(Boolean).join("；") || "没有变";
const addPage = (/** @type {import("./board/format.mjs").Index} */ index, /** @type {string} */ name) => { const id = `p${randomUUID().slice(0, 6)}`; if (!index.pages.length && Object.keys(index.boards).length) index.pages.push({ id: "p1", name: "第 1 页" }); index.pages.push({ id, name }); return id; };
/** In a repository, and not left out of it. @param {string} root @returns {Promise<boolean>} */
const followsCommits = root => new Promise(done => { const real = realpathSync(root); execFile("git", ["-C", real, "check-ignore", "-q", join(real, INDEX)], error => done(error?.code === 1)); });
/** @param {import("./board/format.mjs").Index} index @param {string} said */
function called(index, said) { const area = areaCalled(index, said); if (!area) throw new CanvasError(`没有哪一片叫“${said}”，或者不止一片。有哪几片，用 list 看`, "GONE"); return area; }
/** @param {import("./board/format.mjs").Index} index @param {string | undefined} page @param {{ x: number, y: number, w: number, h: number }} box @param {string[]} but */
function free(index, page, box, but) { const what = inTheWay(index, page, box, but); if (what) throw new CanvasError(`放不下：会压到${what}。换个地方，或先腾出 ${box.w} × ${box.h}`, "FULL"); return { x: Math.round(box.x), y: Math.round(box.y) }; }
/** The canvas as it was in a version, in a folder of its own for as long as the work takes. @template T @param {Folder} folder @param {number} n @param {(then: Folder) => Promise<T>} work */
async function asOf(folder, n, work) {
  const { index, texts } = await folder.version(n), dir = await mkdtemp(join(tmpdir(), "canvas-then-"));
  try {
    for (const path of await folder.list()) if (!isBoard(path) && path !== INDEX) { const body = await folder.bytes(path); if (body) { await mkdir(dirname(join(dir, path)), { recursive: true }); await writeFile(join(dir, path), body); } }
    for (const [path, { text }] of Object.entries(texts)) { await mkdir(dirname(join(dir, path)), { recursive: true }); await writeFile(join(dir, path), text); }
    await writeFile(join(dir, INDEX), writeIndex(index));
    return await work(new Folder(realpathSync(dir)));
  } finally { await rm(dir, { recursive: true, force: true }); }
}
/** By file, by name or by number. @param {Folder} folder @param {string[]} words */
async function chosen(folder, words) {
  if (!words.length) return [];
  return picked((await folder.read()).index, words);
}
/** @param {import("./board/format.mjs").Index} index @param {string[]} words */
function picked(index, words) {
  const many = [...numbers(index)];
  return words.map(word => { const found = index.boards[word] ? word : many.find(([path, n]) => String(n) === word || path.replace(/(\.dc)?\.html?$/, "") === word || nameOf(index, path) === word)?.[0]; if (!found) throw new CanvasError(`没有“${word}”这一块`, "GONE"); return found; });
}
async function lastPort(/** @type {Folder} */ folder) { try { return JSON.parse(await readFile(folder.own("port.json"), "utf8")).port; } catch { return 0; } }
/** Which program this is: where it lies and every file of it. */
async function mark() {
  const at = dirname(fileURLToPath(import.meta.url)), names = (await readdir(at, { recursive: true })).filter(name => extname(name)).sort();
  return hash([at, ...await Promise.all(names.map(async name => `${name} ${hash(await readFile(join(at, name)))}`))].join("\n"));
}
/** @param {{ url: string, key: string }} now @param {"alone" | "stay"} when it ends once nobody looks, or stays after all */
const ask = (now, when) => fetch(`${now.url}api/stop`, { method: "POST", headers: { "x-canvas": "1" }, body: JSON.stringify({ key: now.key, when }) }).catch(() => undefined);
/** Asks it to end, and waits till it has: its address is free then. @param {Folder} folder @param {{ url: string, key: string, pid?: number }} now */
async function close(folder, now) {
  await fetch(`${now.url}api/stop`, { method: "POST", headers: { "x-canvas": "1" }, body: JSON.stringify({ key: now.key }) }).catch(() => undefined);
  const there = () => { try { return now.pid ? process.kill(now.pid, 0) : false; } catch { return false; } };
  for (let i = 0; i < 60 && (there() || await running(folder)); i++) await pause(50);
}
/** The service of this very canvas, if it is up. @param {Folder} folder @returns {Promise<{ url: string, port: number, key: string, pid?: number, program?: string, eyes?: number } | null>} */
async function running(folder) {
  try {
    const now = JSON.parse(await readFile(folder.own("server.json"), "utf8"));
    if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(now.url)) return null;
    const answer = await fetch(`${now.url}api/who`, { signal: AbortSignal.timeout(1500) });
    const who = await answer.json();
    // Its folder was moved from under it: it ends, and the address is free for the new place.
    if (who.root !== folder.root && !existsSync(who.root)) await close(folder, now);
    return who.root === folder.root ? { ...now, eyes: who.eyes } : null;
  } catch { return null; }
}
/** A service of its own for one picture or check; what is open for the person is left alone. @template T @param {Folder} folder @param {(studio: import("./picture/studio.mjs").Studio) => Promise<T>} work */
async function with_(folder, work) { const made = await serve(folder); try { return await work(made.studio); } finally { await made.close(); } }

/** @param {Folder} folder @returns {Promise<string[]>} */
async function unread(folder) {
  const [{ trouble }, { broken }] = await Promise.all([folder.read(), folder.comments()]);
  return [...trouble.filter(say => /读不懂|文件名里只能有|这是个链接/.test(say)), ...broken ? [".canvas/comments.json 读不懂，说过的话都看不到了；修好它，或等下一句话时它会改名留在旁边"] : []];
}
/** @param {string[]} args @returns {Promise<number>} what the program ends with */
export const main = args => run(args).catch(error => { const known = error instanceof CanvasError || error?.code?.startsWith?.("ERR_PARSE_ARGS"), said = /EACCES|EPERM|EROFS/.test(error?.code) ? `这里写不进去：${error.path ?? ""}。换个能写的地方，或把权限打开` : error?.code === "ENOSPC" ? "磁盘满了，没有写成" : known ? error.message : error.stack; process.stderr.write(`${said}\n`); return 2; });
// Read by something that has seen enough, such as `head`.
process.stdout.on("error", error => { if (/** @type {any} */ (error).code === "EPIPE") process.exit(); throw error; });
async function run(/** @type {string[]} */ args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, strict: true, options: { ...Object.fromEntries(["title", "w", "h", "page", "under", "port", "scale", "el", "out", "seconds", "by", "format", "in", "after", "version", "said"].map(name => [name, { type: /** @type {const} */ ("string") }])), ...Object.fromEntries(["show", "wall", "all", "done", "or-any", "now", "close", "words", "help"].map(name => [name, { type: /** @type {const} */ ("boolean") }])) } });
  const [name, dir, ...words] = positionals;
  if (!name || values.help || name === "help") { process.stdout.write(HELP); return name || values.help ? 0 : 2; }
  if (name === "new") {
    if (!dir) throw new CanvasError("要一个文件夹", "USE");
    const root = resolve(dir);
    const had = ownCanvas(root);
    if (had) return say(`${had} 已经是一张画布了`), 0;
    await mkdir(root, { recursive: true });
    await writeFile(join(root, INDEX), writeIndex({ v: 3, title: String(values.title || basename(root)), pages: [], boards: {}, order: [], notes: {} }), { flag: "wx" });
    await new Folder(realpathSync(root)).ownSide();
    say(root);
    if (await followsCommits(root)) say("这个文件夹会跟着 git 提交。不想交上去，就换到 git 不收的地方");
    return 0;
  }
  const work = commands[name];
  if (!work) { process.stderr.write(`没有 ${name} 这个命令\n\n${HELP}`); return 2; }
  if (dir && isBoard(dir)) throw new CanvasError(`先写画布的文件夹，再写哪一块：${name} ${dirname(dir)} ${basename(dir)}`, "USE");
  const folder = await Folder.open(dir ?? ".");
  if (folder.root !== realpathSync(resolve(dir ?? "."))) process.stderr.write(`用的是里面的 ${folder.root}\n`);
  // What cannot be read is said, whatever was asked for.
  if (name !== "serve") for (const wrong of await unread(folder)) process.stderr.write(`${wrong}\n`);
  if (NEEDS.includes(name)) await folder.guard();
  // A board may be told by where it lies on the disk.
  const real = (/** @type {string} */ path) => { try { return realpathSync(path); } catch { return resolve(path); } }, named = words.map(word => { const at = isBoard(word) && !existsSync(join(folder.root, word)) ? real(word) : ""; return at.startsWith(folder.root + sep) ? at.slice(folder.root.length + 1).split(sep).join("/") : word; });
  const end = await work(folder, named, values) || 0;
  // What the person did by hand goes with the next thing the agent hears, whatever it asked for.
  if (NEEDS.includes(name)) for (const line of await folder.byHand()) say(`\n${line}`);
  return end;
}
