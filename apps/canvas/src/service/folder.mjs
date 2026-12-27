// A canvas on disk: one folder with canvas.json and one file per board. What was said about it, its versions and what is being looked at lie in
// `.canvas/` beside them. Every write is whole or not at all, and one made from an older text is refused, also when the newer one came between the reading
// and the writing: so an agent and a person can work at once.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, realpathSync, statSync, watch } from "node:fs";
import { mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { INDEX, SIDE, isBoard, joinList, nameOf, numbers, readIndex, safePath, writeIndex } from "../board/format.mjs";
import { previewSize } from "../board/page.mjs";
import { follower } from "../board/follow.mjs";
import { merge } from "../board/merge.mjs";
import { SEEN, changes, half, onlyHand, past, place, put, stands, untouched } from "./aside.mjs";
import { CanvasError, LINK, atRest, hash, linkIn, linked, parsed, plain, readBytes, readText, writeWhole } from "./files.mjs";
import { Hand, TRIES } from "./hand.mjs";

export { CanvasError, hash };
export const TYPES = /** @type {Record<string, string>} */ ({ ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8" });
export const LIMITS = { board: 2 * 1024 * 1024, asset: 16 * 1024 * 1024, boards: 400 };

const here = (/** @type {string} */ path) => stands(path, INDEX);
/** The folder that is a canvas itself: it holds the index, or its `project/` does, as Claude's own canvases have it, or the `canvas/` beside the page of what was taken along. Not one of these two that is a link: the folder may have come from somebody else. @param {string} dir */
export function ownCanvas(dir) {
  const at = resolve(dir), own = [at, ...within(at).filter(name => !linkIn(at, name)).map(name => join(at, name))].find(here);
  return own ? realpathSync(own) : null;
}
const within = (/** @type {string} */ at) => ["project", ...existsSync(join(at, "index.html")) ? ["canvas"] : []];
/** The canvas that is meant by a folder: its own, or the only one right inside. @param {string} dir */
export function canvasRoot(dir) {
  const at = resolve(dir), own = ownCanvas(at);
  if (own) return own;
  const inside = statSync(at, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(at, { withFileTypes: true }).filter(one => one.isDirectory() && !one.name.startsWith(".") && here(join(at, one.name))) : [];
  if (inside.length > 1) throw new CanvasError(`${at} 里有几张画布：${inside.map(one => one.name).join("、")}。说是哪一张`, "WHICH");
  if (inside.length) return realpathSync(join(at, inside[0].name));
  const link = within(at).find(name => linkIn(at, name)); if (link) throw linked(join(at, link));
  return null;
}
/** A lock whose program is gone, or that is held for longer than any work here takes. */
const left = async (/** @type {string} */ lock) => { const [said, age] = await Promise.all([readText(lock), stat(lock).then(is => Date.now() - is.mtimeMs, () => 0)]); return said !== null && (age > 1000 && !alive(parseInt(said, 10)) || age > 30_000); };
/** One program at a time takes such a lock away, and looks at it again first: another may have done so and hold a new one by now. @param {string} lock */
async function clearLeft(lock) {
  const door = `${lock}.old`, held = await open(door, "wx").catch(error => { if (error.code === "EEXIST") return null; throw error; });
  if (!held) { if (await stat(door).then(is => Date.now() - is.mtimeMs > 5000, () => false)) await rm(door, { force: true }); await new Promise(done => setTimeout(done, 15)); return; }
  try { if (await left(lock)) await rm(lock, { force: true }); } finally { await held.close(); await rm(door, { force: true }); }
}
const alive = (/** @type {number} */ pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (error) { return /** @type {any} */ (error).code === "EPERM"; } };

/** @typedef {{ id: number, file: string | null, note?: string, el?: string, tag?: string, quote?: string, nth?: number, words?: string, page?: string, spot?: { x: number, y: number }, ring?: import("../board/format.mjs").Box, things?: import("../board/format.mjs").Ringed[], many?: number, version: number, hash?: string, by: string, at: string, text: string, state: "open" | "done", replies: Array<{ by: string, at: string, text: string }>, told?: string }} Thread */

export class Folder {
  /** @param {string} dir */
  static async open(dir) {
    const root = canvasRoot(dir);
    if (!root) throw new CanvasError(`${resolve(dir)} 里没有 ${INDEX}。新开一张用 new`, "NO_CANVAS");
    const folder = new Folder(root); plain(root, INDEX); folder.own();
    // A program was ended in the middle of a change: what it had moved aside goes back before anybody looks.
    if (changes(folder.root).some(one => one.begun)) await folder.guard().catch(() => undefined);
    return folder;
  }
  /** @param {string} root */
  constructor(root) { this.root = realpathSync(root); this.hand = new Hand(this); this.born = statSync(this.root).ino; /** @type {Promise<unknown>} */ this.turn = Promise.resolve(); /** How often it was saved here: news read before a save is older than that save. */ this.saves = 0; }

  /** Where a path of the canvas is on disk; one that leads out of the folder is refused by its name, and one over a link. @param {string} path */
  at(path) { if (!safePath(path)) throw new CanvasError(`文件名不行：${path}`, "PATH"); return plain(this.root, path); }
  /** Where something of the canvas's own is, beside the boards. @param {string[]} names */
  own(...names) { return plain(this.root, [SIDE, ...names].join("/")); }
  /** @param {string} path */
  link(path) { return linkIn(this.root, path); }
  /** Moved or renamed while it was open: at the old place there is nothing any more, and nothing is to be made there. */
  async gone() { return (await stat(this.root).catch(() => null))?.ino !== this.born; }
  /** A file of the canvas, null when there is none. Where one is just being put in the place of another there is none for a moment: that is waited for. @param {string} path @returns {Promise<Buffer | null>} */
  async bytes(path) {
    const full = this.at(path);
    for (let seen = /** @type {string | null} */ (null), late = Date.now() + 2000; ;) {
      const got = await readBytes(full); if (got) return got;
      const all = changes(this.root).filter(one => one.path === path), now = all.map(one => `${one.dir} ${one.state}`).join(), begun = all.findLast(one => one.begun);
      // Looked for twice, and nothing was in the middle of a change, began one or ended one in between: there is none.
      if (!begun && now === seen) return null;
      // The program that began it is gone, and none has put it right yet.
      if (begun && Date.now() > late) return readBytes(join(begun.dir, "old"));
      seen = now; if (begun) await new Promise(done => setTimeout(done, 3));
    }
  }
  /** @param {string} path @returns {Promise<string | null>} */
  async text(path) { return (await this.bytes(path))?.toString("utf8") ?? null; }
  /** Puts `next` where the text that was read stands; null takes it away. False, and nothing is changed, when somebody has written another by now. Runs under the lock. @param {string} path @param {string | Buffer | null} was @param {string | Buffer | null} next @param {boolean} [hand] for the person */
  async put(path, was, next, hand) { this.at(path); return put(this.root, path, was, next, hand); }
  /**
   * What a program wrote into a file it had open from before another took its place. And what a program that is gone has left half done. Runs under the
   * lock, before the person's own is looked after.
   */
  async late() {
    const all = changes(this.root), gone = past(all);
    // One that cannot be put right holds up nothing else; in the end it is kept.
    for (const one of all) try { await this.mend(one, all, gone.has(one)); } catch { if (gone.has(one)) await this.apart(one, "有一份挪到旁边的放不回去").catch(() => undefined); }
  }
  /** @param {import("./aside.mjs").Change} one @param {import("./aside.mjs").Change[]} all @param {boolean} over its time */
  async mend(one, all, over) {
    const old = join(one.dir, "old"), full = join(this.root, one.path), link = this.link(one.path), away = () => rm(one.dir, { recursive: true, force: true });
    if (!one.path) return over ? one.state[0] === "1" ? this.apart(one, "有一份挪到旁边的，不知道是哪一块的") : away() : undefined;
    if (one.begun) {
      const lost = `换 ${one.path} 换到一半程序就停了，原处${link ? "是个链接，" : ""}放不回去`; if (link) return this.apart(one, lost);
      try {
        if (existsSync(full)) { await atRest(full); const stands = await readBytes(full); if (stands && half(one, stands)) await rm(full); }
        if (!existsSync(full) && place(old, full) === "same") return away();
      } catch { return this.apart(one, lost); }
      if (!existsSync(full)) return this.apart(one, lost);
      await rm(join(one.dir, "new"), { force: true });
    } else if (untouched(one)) return over ? away() : undefined;
    const had = await readBytes(old);
    if (!had || [had, had.toString("utf8")].some(text => hash(text) === one.was)) return over ? away() : undefined;
    if (link) return this.apart(one, `${one.path} 现在是个链接，晚到的一份放不进去`);
    await atRest(old); const came = await readBytes(old) ?? had, now = await readBytes(full);
    if (now?.equals(came)) return away();
    // Over what the person wrote, and nobody since: it stands as if it had been written a moment later, and the person's own is put back into it next.
    if (now && onlyHand(all, one, hash(now)) && await this.hand.mine(one.path) === now.toString("utf8") && await put(this.root, one.path, now, { file: old })) return away();
    return this.apart(one, `有两个程序同时在写 ${one.path}，画布上留了一份`);
  }
  /** @param {import("./aside.mjs").Change} one @param {string} why */
  async apart(one, why) { await this.beside(one, why); await rm(one.dir, { recursive: true, force: true }); }
  /** What found no place on the canvas is kept, and the agent is told where. The file itself: a program may still be writing into it. @param {{ path: string, dir: string } | { path: string, body: string }} what @param {string} why */
  async beside(what, why) {
    const name = `${"dir" in what ? basename(what.dir) : hash(what.body)}-${basename(what.path) || "old"}`, full = this.own("replaced", name);
    if ("dir" in what) { await mkdir(dirname(full), { recursive: true }); place(join(what.dir, "old"), full); } else await writeWhole(full, what.body);
    await this.hand.say(`${why}，另一份放在 ${SIDE}/replaced/${name}`);
  }
  /** One thing after another within this program. @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  inTurn(work) { const next = /** @type {Promise<any>} */ (this.turn).then(work, work); this.turn = /** @type {Promise<any>} */ (next).catch(() => undefined); return next; }
  /** A write that starts from what is there: no other program of the canvas (the page's service, a command of the agent's) does one meanwhile. @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  alone(work) {
    return this.inTurn(async () => {
      if (await this.gone()) throw new CanvasError("画布的文件夹挪走了，或改了名", "MOVED");
      await this.ownSide();
      // What gives way in a change is put there: asked before anything is changed.
      this.own("replaced");
      const lock = this.own("lock"), late = Date.now() + 10_000, mine = `${process.pid} ${randomUUID()}`;
      for (;;) {
        const held = await open(lock, "wx").catch(error => { if (error.code === "EEXIST") return null; throw error; });
        if (held) { await held.writeFile(mine); await held.close(); break; }
        // Left behind by a program that is gone.
        if (await left(lock)) { await clearLeft(lock); continue; }
        if (Date.now() > late) throw new CanvasError("另一个程序一直在写这张画布", "BUSY");
        await new Promise(done => setTimeout(done, 12 + Math.random() * 20));
      }
      try { return await work(); } finally { if (await readText(lock) === mine) await rm(lock, { force: true }); }
    });
  }

  /** The folder in this one that is a canvas by itself and holds this path: its boards are that one's, not this one's. @param {string} path @returns {string | null} */
  another(path) { const parts = path.split("/"); for (let n = 1; n < parts.length; n++) { const sub = parts.slice(0, n).join("/"); if (this.holds(sub)) return sub; } return null; }
  /** Whether another canvas lies in this folder. By its own list: one that is a link says nothing, and is named like any other. @param {string} sub */
  holds(sub) { const own = this.link(`${sub}/${INDEX}`) ? null : ownCanvas(join(this.root, sub)); return !!own && !linkIn(own, INDEX); }
  /** Every file but the side folder and what is another canvas's. @returns {Promise<string[]>} */
  /** @param {string[]} [odd] gets the boards whose name will not do @param {string[]} [links] */
  async list(odd = [], links = []) {
    const out = /** @type {string[]} */ ([]);
    const go = async (/** @type {string} */ sub) => {
      for (const item of await readdir(join(this.root, sub), { withFileTypes: true })) {
        const path = sub ? `${sub}/${item.name}` : item.name;
        if (item.name.startsWith(".") || item.name === "node_modules") continue;
        if (item.isSymbolicLink()) { links.push(path); continue; }
        if (!safePath(path)) { if (item.isFile() && isBoard(item.name)) odd.push(path); continue; }
        if (item.isDirectory()) { if (!this.holds(path)) await go(path); } else if (item.isFile()) out.push(path);
      }
    };
    await go("");
    // Not seen when it was just being put in the place of another.
    const seen = new Set(out); for (const path of new Set(changes(this.root).filter(one => one.begun || Date.now() - one.at < SEEN).map(one => one.path))) if (path && !seen.has(path) && !this.link(path) && await this.bytes(path)) out.push(path);
    return out.sort();
  }
  /** Whether the list is one that cannot be read. */
  async broken() { try { JSON.parse(await this.text(INDEX) ?? "{}"); return false; } catch { return true; } }
  async read() {
    const odd = /** @type {string[]} */ ([]), links = /** @type {string[]} */ ([]), all = await this.list(odd, links), files = /** @type {Record<string, { text: string, hash: string, over?: string }>} */ ({});
    // The parts of an installed design system are shown inside boards, not as boards.
    const boards = all.filter(path => isBoard(path) && !path.startsWith("ds/")).slice(0, LIMITS.boards), own = (await this.hand.all()).files;
    /** There, and not read: not to be taken for gone. */
    const unread = /** @type {Record<string, string>} */ (Object.fromEntries([...links.map(path => [path, LINK]), ...all.filter(path => isBoard(path) && !path.startsWith("ds/") && !boards.includes(path)).map(path => [path, `排在 ${LIMITS.boards} 块以后`])]));
    await Promise.all(boards.map(async path => { const text = await this.text(path); if (text !== null && text.length <= LIMITS.board) files[path] = { text, hash: hash(text), ...own[path]?.back?.hash === hash(text) ? { over: own[path].back.over } : {} }; else if (text !== null) unread[path] = "超过 2 MB"; }));
    const raw = await this.text(INDEX), trouble = /** @type {string[]} */ ([]);
    let said = /** @type {any} */ ({});
    try { said = JSON.parse(raw ?? "{}"); } catch (error) { trouble.push(`${INDEX} 读不懂：${/** @type {Error} */ (error).message}`); }
    // Listed from when the boards of a canvas inside this one were taken for its own.
    if (said.boards && typeof said.boards === "object") for (const path of Object.keys(said.boards)) if (this.another(path)) delete said.boards[path];
    const made = readIndex(said, Object.keys(files), path => previewSize(files[path].text));
    const listed = said.boards && typeof said.boards === "object" ? said.boards : {};
    return { root: this.root, index: made.index, unplaced: Object.keys(made.index.boards).filter(path => !listed[path]), raw, indexHash: hash(raw ?? ""), files, unread, odd, trouble: [...trouble, ...odd.map(path => `${path}：文件名里只能有字母、数字、汉字、- 和 _，改个名才放得上墙`), ...Object.entries(unread).map(([path, why]) => `${path}：${why}${why === LINK ? "" : "，画不出来"}`), ...made.trouble.filter(say => !unread[say.split("：")[0]])], broken: trouble.length > 0 };
  }
  /** The index as text; what it lists and this program could not read (a file still to be written, one that is too big) stays listed. @param {any} value @param {string | null} raw @param {string[]} gone taken away on purpose */
  withUnread(value, raw, gone = []) {
    const boards = { ...value.boards };
    for (const [path, board] of Object.entries(listed(raw))) if (!boards[path] && !gone.includes(path)) boards[path] = board;
    return writeIndex({ ...value, boards });
  }
  /** An agent's change to the index. What somebody else wrote there meanwhile stays; where both changed the same, the command's stands and theirs is kept beside. @template T @param {(now: Awaited<ReturnType<Folder["read"]>>) => Promise<T> | T} work changes `now.index` @returns {Promise<T>} */
  changeIndex(work) {
    return this.alone(async () => {
      await this.hand.guard();
      const now = await this.read();
      if (now.broken) throw new CanvasError(`${now.trouble[0]}。先把它改对`, "BROKEN");
      const was = structuredClone(now.index), out = await work(now);
      // A board that lies there and is not listed has no place yet, and none was taken from it.
      for (const path of now.unplaced) if (!now.index.boards[path]) delete was.boards[path];
      const gone = Object.keys(was.boards).filter(path => !now.index.boards[path]);
      let { raw, index } = now, both = /** @type {string[]} */ ([]), text = "";
      for (let tries = 0; !await this.put(INDEX, raw, text = this.withUnread(index, raw, gone)); tries++) {
        // Written from an older copy, perhaps, or only half of it: the person's own goes back into it first.
        await atRest(join(this.root, INDEX)); await this.hand.guard();
        const then = await this.read(); if (then.broken) throw new CanvasError(`${then.trouble[0]}。先把它改对`, "BROKEN");
        if (tries > TRIES) throw new CanvasError(`${INDEX} 一直有人在写`, "BUSY");
        // One that nobody has listed is as it was: its place there is only a guess.
        for (const path of then.unplaced) if (was.boards[path]) then.index.boards[path] = was.boards[path]; else delete then.index.boards[path];
        raw = then.raw; both = []; index = joinBoth(was, then.index, now.index, both);
      }
      if (both.length && raw !== null) await this.beside({ path: INDEX, body: raw }, `改 ${INDEX} 的时候别的程序也在改，同一处（${both.map(id => now.index.boards[id] ? `“${nameOf(now.index, id)}”` : now.index.pages.find(page => page.id === id)?.name ?? { order: "先后次序", pages: "页的次序", title: "画布的名字" }[id] ?? id).join("、")}）留的是命令改的`);
      // What the person has moved is remembered on, beside what the command has changed: somebody may still write the list from an older copy.
      await this.hand.goesOn(INDEX, raw, text, had => { const list = parsed(had, null); return list && writeIndex(joinBoth(was, list, now.index, [])); });
      return out;
    });
  }

  /**
   * Files with the text they were made from. One that has changed since is put together when the two changes touch different places; one where they do
   * not is not written and is named in `clash`, one that cannot be a board in `refused`, one that can only be written when the list can be read again in `held`, with the hash of what stands there. The others are written all the same.
   * `unseen`: taken away without having seen what stands there; a version of that is kept.
   * @param {{ files?: Array<{ path: string, text: string | null, base: string | null, from?: string, unseen?: boolean }>, index?: { value: any, base: string, gone?: string[] } }} given
   */
  save(given) {
    return this.alone(async () => {
      await this.hand.guard();
      const clash = /** @type {string[]} */ ([]), refused = /** @type {Record<string, string>} */ ({}), held = /** @type {Record<string, string | null>} */ ({}), hashes = /** @type {Record<string, string | null>} */ ({}), texts = /** @type {Record<string, string>} */ ({});
      const wasIndex = await readText(join(this.root, INDEX)), places = parsed(wasIndex, {})?.boards ?? {};
      for (const { path, text, base, from, unseen } of given.files ?? []) {
        if (!isBoard(path) || !safePath(path)) { refused[path] = "这个文件名不行"; continue; }
        const other = this.another(path);
        if (other) { refused[path] = `那是另一张画布“${other}”的`; continue; }
        const link = this.link(path); if (link) { refused[path] = link === path ? LINK : linked(link).message; continue; }
        if (text !== null && text.length > LIMITS.board) { refused[path] = "超过 2 MB"; continue; }
        for (let tries = 0; ; tries++) {
          let now = await readText(this.at(path)); const known = () => now === text || (now === null ? base === null : base === hash(now));
          // Not what this was made from: written since the guard above looked, perhaps from an older copy, and perhaps only half of it is there yet.
          if (!known()) { await this.hand.guard(); now = await atRest(this.at(path)); }
          // An agent has written over what the person had, and no version can be kept of that yet: till then nothing more goes over it, and this waits.
          const mine = await this.hand.mine(path, now);
          if (mine !== null && mine !== now && mine !== text && text !== now) {
            if ((await this.read()).broken) { held[path] = now === null ? null : hash(now); break; }
            // It can be read, but could not a moment ago when the guard looked; or somebody has written since. That is kept first.
            if (tries === TRIES) { clash.push(path); break; }
            await this.hand.guard(); continue;
          }
          const both = known() ? text : now !== null && text !== null && typeof from === "string" && hash(from) === base ? merge(from, text, now) : null, apart = both === null && !known();
          if (unseen && text === null && now !== null && !apart) {
            if ((await this.read()).broken) { held[path] = hash(now); break; }
            await this.keepAs(`使用者拿掉${await this.hand.called(path)}的时候，别人刚写过，这是那份`, "使用者", { [path]: now });
          }
          if (!apart && (both === now || await this.put(path, now, both, true))) {
            hashes[path] = both === null ? null : hash(both); if (both !== null && both !== text) texts[path] = both;
            await this.hand.wrote(path, now, both, places[path]); break;
          }
          // Somebody wrote it in this very moment: read again, and put together with that.
          if (!apart && tries < TRIES) continue;
          // What gives way is kept: the page offers it back for a minute only. While that cannot be, it waits.
          if (text !== null && now !== null && (await this.read()).broken) { held[path] = hash(now); break; }
          if (text !== null && now !== null) await this.keepAs(`${await this.hand.called(path)}同一处两边都改了，这是没留下的那份`, "使用者", { [path]: text });
          clash.push(path); break;
        }
      }
      const index = given.index && given.index.base === hash(wasIndex ?? "") && parsed(wasIndex ?? "{}", null) ? given.index : null;
      if (given.index && !index) clash.push(INDEX);
      let indexHash;
      if (index) {
        const text = this.withUnread(index.value, wasIndex, index.gone);
        if (text === wasIndex || await this.put(INDEX, wasIndex, text, true)) { indexHash = hash(text); await this.hand.wrote(INDEX, wasIndex, text); } else clash.push(INDEX);
      }
      return { ok: !clash.length, seq: ++this.saves, clash, refused, held, hashes, indexHash, texts };
    });
  }
  /** A picture, video or font, under its content's name. @param {string} name @param {Buffer} body */
  async addAsset(name, body) {
    const kind = extname(name).toLowerCase();
    if (!TYPES[kind] || /html|javascript/.test(TYPES[kind])) throw new CanvasError(`${kind || name} 这种文件不能放上来`, "TYPE");
    if (body.length > LIMITS.asset) throw new CanvasError("文件超过 16 MB", "SIZE");
    const path = `assets/${hash(body)}${kind}`;
    await writeWhole(this.at(path), body);
    return path;
  }

  /** What a person did by hand and somebody's older copy has taken away is put back. */
  guard() { return this.alone(() => this.hand.guard()); }
  /** What the agent has not heard yet of what the person did by hand. @returns {Promise<string[]>} */
  byHand() { return this.alone(async () => { await this.hand.guard(); return this.hand.tell(); }); }
  /** What of it found no place, for the page. It is put down a moment after its version: whoever writes just now is waited for, holding up nobody, and after ten seconds it is read as it stands. */
  async lost() {
    const lock = this.own("lock"), late = Date.now() + 10_000;
    let held = await readText(lock);
    while (held !== null && Date.now() < late && !await left(lock)) {
      await new Promise(done => setTimeout(done, 20));
      const now = await readText(lock);
      // Empty: taken this very moment, and by whom is still to be written.
      if (held && now !== held) break;
      held = now;
    }
    return (await this.hand.all()).lost;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // What was said

  async ownSide() { if (!existsSync(this.own(".gitignore"))) { await mkdir(this.own(), { recursive: true }); await writeFile(this.own(".gitignore"), "*\n"); } }
  /** @returns {Promise<{ next: number, threads: Thread[], broken?: boolean }>} */
  async comments() { const raw = await readText(this.own("comments.json")), said = parsed(raw, null); return { ...raw?.trim() && !said ? { broken: true } : {}, next: said?.next ?? 1, threads: Array.isArray(said?.threads) ? said.threads : [] }; }
  /** @template T @param {(all: { next: number, threads: Thread[] }) => T} change @returns {Promise<T>} */
  changeComments(change) {
    return this.alone(async () => {
      const { broken, ...all } = await this.comments(), out = change(all);
      // What cannot be read is not written over: somebody may still mend it.
      if (broken) await rename(this.own("comments.json"), this.own(`comments-读不懂-${Date.now()}.json`));
      await writeWhole(this.own("comments.json"), `${JSON.stringify({ v: 1, ...all }, null, 2)}\n`);
      return out;
    });
  }
  /** @param {Partial<Thread> & { text: string }} given @param {string} by */
  async say(given, by) {
    const text = String(given.text ?? "").trim().slice(0, 4000);
    if (!text) throw new CanvasError("没有写话", "EMPTY");
    // How it stood then: what is done about it is looked at beside that, whether or not anybody thought of keeping one.
    if (by === "使用者") await this.keep(`说“${text.replace(/\s+/g, " ").slice(0, 24)}”的时候`, by).catch(() => undefined);
    const version = (await this.versions()).at(-1)?.n ?? 0, file = given.file && safePath(given.file) ? given.file : null, now = file ? await this.text(file) : null;
    return this.changeComments(all => {
      /** @type {Thread} */
      const thread = { id: all.next++, file, version, by, at: new Date().toISOString(), text, state: "open", replies: [] };
      if (now) thread.hash = hash(now);
      if (typeof given.note === "string") thread.note = given.note.slice(0, 60);
      if (!file && typeof given.page === "string") thread.page = given.page.slice(0, 60);
      for (const key of /** @type {const} */ (["el", "tag", "quote", "words"])) if (typeof given[key] === "string" && given[key]) thread[key] = given[key].slice(0, key === "quote" || key === "words" ? 400 : 200);
      const nth = (/** @type {any} */ one) => Number.isInteger(one.nth) && one.nth >= 0 ? { nth: one.nth } : {}; Object.assign(thread, nth(given));
      if (given.spot && Number.isFinite(given.spot.x) && Number.isFinite(given.spot.y)) thread.spot = { x: given.spot.x, y: given.spot.y };
      const { x, y, w, h } = given.ring ?? { x: NaN, y: NaN, w: NaN, h: NaN };
      if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) {
        thread.ring = { x: Math.round(x), y: Math.round(y), w: Math.ceil(w), h: Math.ceil(h) };
        const things = (Array.isArray(given.things) ? given.things : []).filter((/** @type {any} */ thing) => thing && Number.isFinite(thing.x) && Number.isFinite(thing.y));
        if (things.length) thread.things = things.slice(0, 12).map((/** @type {any} */ thing) => ({ ...Object.fromEntries(["el", "tag", "quote", "file", "note"].filter(key => typeof thing[key] === "string" && thing[key]).map(key => [key, thing[key].slice(0, key === "quote" ? 400 : 200)])), ...nth(thing), x: thing.x, y: thing.y }));
        if (things.length > 12) thread.many = things.length;
      }
      all.threads.push(thread);
      return thread;
    });
  }
  /** What was pointed at, by its ids of now: followed from the board as it was when this was said, where that is kept. `changed`: some of it says something else since, or is gone. @param {Thread} thread @returns {Promise<{ thread: Thread, changed: boolean }>} */
  async since(thread) {
    const { file, version, hash: then } = thread, now = file ? await readText(this.at(file)) : null;
    if (now === null) return { thread, changed: false };
    const kept = hash(now) === then ? now : version ? (await this.version(version).catch(() => null))?.texts[file ?? ""]?.text : undefined, go = kept !== undefined && hash(kept) === then ? follower(kept, now) : null; let changed = false;
    // How it stood is not known any more: its words are left to go by, and what has none cannot be found.
    const follow = (/** @type {any} */ one) => { if (!one.el || one.el.includes("#") || !go && one.quote) return one; const to = go?.(one.el) ?? null; if (!to || to.changed) changed = true; return { ...one, el: to?.id ?? "", quote: undefined, nth: undefined }; };
    return { thread: { ...follow(thread), ...thread.things ? { things: thread.things.map(follow) } : {} }, changed };
  }
  /** @param {number} id @param {(thread: Thread, all: { threads: Thread[] }) => void} work */
  onThread(id, work) { return this.changeComments(all => { const thread = all.threads.find(item => item.id === id); if (!thread) throw new CanvasError(`没有第 ${id} 条`, "GONE"); work(thread, all); return thread; }); }
  /** @param {number} id @param {string} text @param {string} by */
  reply(id, text, by) { return this.onThread(id, thread => { thread.replies.push({ by, at: new Date().toISOString(), text: text.trim().slice(0, 4000) }); if (by === "使用者") { thread.state = "open"; delete thread.told; } }); }
  /** @param {number} id @param {"open" | "done"} state */
  settle(id, state) { return this.onThread(id, thread => { thread.state = state; if (state === "open") delete thread.told; }); }
  /** An agent has read them: it is not told again until something new is said. @param {number[]} ids */
  told(ids) { return ids.length ? this.changeComments(all => { for (const thread of all.threads) if (ids.includes(thread.id)) thread.told = new Date().toISOString(); }) : Promise.resolve(); }
  /** @param {number} id */
  unsay(id) { return this.onThread(id, (thread, all) => { all.threads.splice(all.threads.indexOf(thread), 1); }); }

  // -------------------------------------------------------------------------------------------------------------------
  // Versions: each a list of texts kept by their content, so an unchanged board costs nothing

  /** @returns {Promise<Array<{ n: number, say: string, by: string, at: string, index: any, files: Record<string, string> }>>} */
  async versions() {
    const names = (await readdir(this.own("versions")).catch(() => [])).filter(name => /^\d+\.json$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b));
    return (await Promise.all(names.map(async name => parsed(await readText(this.own("versions", name)), null)))).filter(Boolean);
  }
  /** Null when nothing changed since the last one. @param {string} say @param {string} by */
  keep(say, by) { return this.alone(async () => { await this.hand.guard(); return this.kept(say, by); }); }
  /** The canvas with some boards as they were a moment ago, for what is about to lose them; runs under the lock. @param {string} say @param {string} by @param {Record<string, string>} texts @param {Record<string, any>} [places] where they stood, for those the list has no more @returns {Promise<number>} */
  async keepAs(say, by, texts, places) { return (await this.kept(say, by, texts, places))?.n ?? (await this.versions()).at(-1)?.n ?? 0; }
  /** @param {string} say @param {string} by @param {Record<string, string>} [instead] @param {Record<string, any>} [places] */
  async kept(say, by, instead = {}, places = {}) {
    const now = await this.read(), all = await this.versions(), last = all.at(-1);
    if (now.broken) throw new CanvasError(`${now.trouble[0]}。先把它改对，再留版本`, "BROKEN");
    // The list is no board: as it was, it is the version's own list.
    for (const [path, text] of Object.entries(instead)) if (path !== INDEX) now.files[path] = { text, hash: hash(text) }; else if (parsed(text, null)) now.index = readIndex(parsed(text, {}), Object.keys(now.files), one => previewSize(now.files[one].text)).index;
    // One whose file is gone has no place any more: it had one, in the list still, as it was remembered, or in the last version it was in.
    const lost = Object.keys(instead).filter(path => path !== INDEX && !now.index.boards[path]), listed = lost.length ? parsed(await readText(join(this.root, INDEX)), {})?.boards : null;
    for (const path of lost) {
      const had = listed?.[path] ?? places[path] ?? all.findLast(one => one.index.boards[path])?.index.boards[path];
      now.index = readIndex({ ...now.index, boards: { ...now.index.boards, ...had ? { [path]: had } : {} } }, [...Object.keys(now.index.boards), path], one => previewSize(now.files[one].text)).index;
    }
    const files = Object.fromEntries(Object.entries(now.files).map(([path, file]) => [path, file.hash]));
    if (last && JSON.stringify(last.files) === JSON.stringify(files) && writeIndex(last.index) === writeIndex(now.index)) return null;
    for (const file of Object.values(now.files)) { const at = this.own("texts", file.hash); if (!existsSync(at)) await writeWhole(at, file.text); }
    const made = { n: (last?.n ?? 0) + 1, say: say.trim().slice(0, 240), by, at: new Date().toISOString(), index: now.index, files };
    await writeWhole(this.own("versions", `${made.n}.json`), `${JSON.stringify(made, null, 1)}\n`);
    return { ...made, changed: last ? changedBetween(last, made) : null };
  }
  /** What stands there now is in a version from here on. @param {string} say @param {string} by @returns {Promise<{ n: number, files: Record<string, string> }>} */
  async sure(say, by) { const made = await this.keep(say, by) ?? (await this.versions()).at(-1); if (!made) throw new CanvasError("没有留下版本，什么都没动", "GONE"); return made; }
  /** Boards off the canvas, their files too. @param {string[]} paths @param {string} by @returns {Promise<number>} the version they are still in */
  async remove(paths, by) {
    for (const path of paths) this.at(path);
    const { n, files } = await this.sure(`撤掉 ${paths.join("、")} 之前`, by), stays = /** @type {string[]} */ ([]);
    await this.changeIndex(async now => {
      for (const path of paths) if (now.files[path] && now.files[path].hash !== files[path]) throw new CanvasError(`${path} 刚刚又改过，没有撤。看一眼再说`, "BUSY");
      const settle = await this.hand.settling(paths);
      for (const path of paths) if (await this.put(path, now.files[path]?.text ?? await readText(this.at(path)), null)) { delete now.index.boards[path]; await settle(path); } else stays.push(path);
      now.index.order = now.index.order.filter(path => now.index.boards[path]);
    });
    if (stays.length) throw new CanvasError(`${stays.join("、")} 刚刚又改过，没有撤${stays.length < paths.length ? "，别的都撤了" : ""}。看一眼再说`, "BUSY");
    return n;
  }
  /** The canvas as it was in a version, or some of its boards: their text as it was, where they stand now if they still stand. @param {number} n @param {string[]} paths @param {string} by @returns {Promise<number>} the version of how it was before this */
  async restore(n, paths, by) {
    const then = await this.version(n), gone = paths.find(path => !then.texts[path]);
    if (gone) throw new CanvasError(`第 ${n} 版里没有 ${gone}`, "GONE");
    for (const path of paths.length ? paths : Object.keys(then.texts)) this.at(path);
    const before = await this.sure(`退回第 ${n} 版之前`, by), stays = /** @type {string[]} */ ([]);
    await this.changeIndex(async now => {
      for (const [path, file] of Object.entries(now.files)) if ((!paths.length || paths.includes(path)) && file.hash !== before.files[path]) throw new CanvasError(`${path} 刚刚又改过，没有退。看一眼再说`, "BUSY");
      const { boards } = now.index, settle = await this.hand.settling(paths.length ? paths : Object.keys(now.files));
      const to = async (/** @type {string} */ path, /** @type {string | null} */ text) => { const was = now.files[path]?.text ?? await readText(this.at(path)); if (was === text || await this.put(path, was, text)) await settle(path); else stays.push(path); };
      for (const path of paths.length ? paths : Object.keys(then.texts)) await to(path, then.texts[path].text);
      if (!paths.length) {
        for (const path of Object.keys(now.files)) if (!then.texts[path]) await to(path, null);
        now.index = then.index;
        for (const path of stays) if (!then.texts[path]) { now.index.boards[path] = boards[path]; now.index.order.push(path); }
      } else for (const path of paths) if (!now.index.boards[path]) { now.index.boards[path] = then.index.boards[path]; now.index.order.push(path); }
    });
    if (stays.length) throw new CanvasError(`${stays.join("、")} 刚刚又改过，没有退${stays.length < (paths.length || Object.keys({ ...before.files, ...then.texts }).length) ? `，别的都退回了第 ${n} 版` : ""}。看一眼再说`, "BUSY");
    return before.n;
  }
  /** @param {number} n */
  async version(n) {
    const found = (await this.versions()).find(item => item.n === n);
    if (!found) throw new CanvasError(`没有第 ${n} 版`, "GONE");
    const files = /** @type {Record<string, { text: string, hash: string }>} */ ({});
    for (const [path, key] of Object.entries(found.files)) { const text = /^[0-9a-f]{16}$/.test(key) ? await readText(this.own("texts", key)) : null; if (text !== null) files[path] = { text, hash: key }; }
    return { ...found, texts: files };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // What the person has in front of them

  /** @param {any} view */
  async look(view) { if (await this.gone()) return; await this.ownSide(); await writeWhole(this.own("view.json"), `${JSON.stringify({ ...view, at: new Date().toISOString() })}\n`); }
  async looking() { return parsed(await readText(this.own("view.json")), null); }

  /** What stands there, by its size and its time: nothing is read, so it may be looked at every second. */
  async glance() {
    const mark = async (/** @type {string} */ path) => { const at = await stat(path).catch(() => null); return `${path} ${at?.ino} ${at?.size} ${at?.mtimeMs}`; };
    // What was moved aside counts too, and once more when its time is over: then it is looked at for the last time, and goes.
    const all = changes(this.root), gone = past(all), aside = all.filter(one => one.state !== "00").map(one => join(one.dir, gone.has(one) ? "over" : "old"));
    const [files, side] = await Promise.all([[...[INDEX, ...await this.list()].map(path => join(this.root, path)), ...aside], ["comments.json", "versions"].map(name => this.own(name))].map(async all => (await Promise.all(all.map(mark))).join("\n")));
    return { files, side };
  }
  /**
   * Calls `tell` a moment after anything in the folder changed. The system says so at once, as a rule; on a Mac whose watching program had grown
   * too big it has taken ten seconds, on some drives it never does. So the folder is looked at every second as well. @param {(what: { side: boolean, files: boolean }) => void} tell
   */
  watch(tell) {
    let timer = /** @type {NodeJS.Timeout | null} */ (null), what = { side: false, files: false }, over = false, looking = false;
    let was = /** @type {{ files: string, side: string } | null} */ (null);
    // One look after the other, each against the one before: a change is told once, and what changes after a look is found by the next.
    let turn = this.glance().then(now => { was = now; }).catch(() => undefined);
    const look = () => turn = turn.then(async () => {
      const now = over ? null : await this.glance().catch(() => null);
      if (now && now.files !== was?.files) what.files = true;
      if (now && now.side !== was?.side) what.side = true;
      was = now ?? was;
      if (over || !what.files && !what.side) return;
      const said = what; what = { side: false, files: false }; tell(said);
    });
    const seen = (/** @type {string | null} */ name) => {
      if (name && (/\.tmp$/.test(name) || /^\.canvas[/\\]((view|server|port)\.json|server\.log|lock|shots|out|hand|aside)/.test(name))) return;
      if (name?.startsWith(SIDE)) what.side = true; else what.files = true;
      timer ??= setTimeout(() => { timer = null; void look(); }, 70);
    };
    const often = setInterval(async () => { if (looking) return; looking = true; await look(); looking = false; }, 1000); often.unref();
    const ears = this.hearing(); ears.add(seen);
    return () => { over = true; if (timer) clearTimeout(timer); clearInterval(often); ears.delete(seen); };
  }
  /** @typedef {(name: string | null) => void} Ear @type {Set<Ear> | null} */ #ears = null;
  /**
   * Who is told when the system says that something changed. The system is asked once and never told to stop. To stop takes a fifth
   * of a millisecond as a rule; but on a Mac whose own watching program (fseventsd) had grown to many gigabytes it held up the whole program for a second,
   * at times for nine. What the system still says then reaches nobody. It keeps no program from ending; that is said at the start, since `unref` leaves out
   * the folders that Linux comes to watch later.
   */
  hearing() {
    if (this.#ears) return this.#ears;
    const ears = this.#ears = /** @type {Set<Ear>} */ (new Set());
    try { const watcher = watch(this.root, { recursive: true, persistent: false }, (_event, name) => { for (const ear of [...ears]) ear(name === null ? null : String(name)); }); watcher.on("error", () => undefined); } catch { /* No more of them to be had on this machine: looking every second is enough. */ }
    return ears;
  }
  /** What the person took out of the canvas, kept beside it as well: not every page that shows the canvas can save a file. @param {string} name @param {Buffer} body @returns {Promise<string>} its name there */
  async takeOut(name, body) {
    await this.ownSide();
    const end = extname(name);
    for (let n = 1; ; n++) {
      const as = n > 1 ? `${name.slice(0, name.length - end.length)} ${n}${end}` : name, at = this.own("out", as), had = await readFile(at).catch(() => null);
      // The disk may take two ways of writing a name for one: it is told as it stands there.
      if (had?.equals(body)) return basename(await realpath(at));
      if (!had) { await writeWhole(at, body); return as; }
    }
  }
  /** Where that is on disk. @param {string} name */
  async taken(name) { const all = await readdir(this.own("out")).catch(() => /** @type {string[]} */ ([])); if (!all.includes(name)) throw new CanvasError("这个文件不在了", "GONE"); return this.own("out", name); }
  async size(/** @type {string} */ path) { return (await stat(this.at(path))).size; }
}

/** The boards an index lists, as it is written. @param {string | null} raw @returns {Record<string, any>} */
const listed = raw => { const said = parsed(raw, null)?.boards; return said && typeof said === "object" ? said : {}; };
/** The index as a command made it, and what somebody else changed in the older one meanwhile. @param {any} was @param {any} theirs @param {any} ours @param {string[]} both gets what both changed: that is as the command has it @returns {any} */
function joinBoth(was, theirs, ours, both) {
  const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a) === JSON.stringify(b), plain = (/** @type {any} */ one) => one && typeof one === "object" && !Array.isArray(one), byId = (/** @type {any[]} */ all, /** @type {string} */ id) => all.find(one => one.id === id);
  /** A list in the order of whoever has changed that; what either has put in or taken out is so. */
  const row = (/** @type {any[]} */ was, /** @type {any[]} */ theirs, /** @type {any[]} */ ours, /** @type {(one: any) => string} */ key, /** @type {string} */ at) => {
    const ids = (/** @type {any[]} */ all) => all.map(key), moved = (/** @type {any[]} */ all, from = was) => !same(ids(from).filter(id => ids(all).includes(id)), ids(all).filter(id => ids(from).includes(id)));
    if (moved(ours) && moved(theirs) && moved(theirs, ours)) both.push(at);
    return moved(theirs) && !moved(ours) ? joinList(was, theirs, ours, key) : joinList(was, ours, theirs, key);
  };
  const each = /** @type {(was: any, theirs: any, ours: any, at: string) => any} */ ((was, theirs, ours, at) => {
    if (same(theirs, was) || same(theirs, ours)) return ours;
    if (same(ours, was)) return theirs;
    if (plain(theirs) && plain(ours)) return Object.fromEntries(Object.keys({ ...ours, ...theirs }).map(key => [key, each(was?.[key], theirs[key], ours[key], /^(boards|notes)$/.test(at) ? key : at || key)]).filter(([, value]) => value !== undefined));
    if (at === "order" && [was, theirs, ours].every(Array.isArray)) return row(was, theirs, ours, String, at);
    if (at === "pages" && [was, theirs, ours].every(Array.isArray)) return row(was, theirs, ours, page => page.id, at).map(page => byId(ours, page.id) && byId(theirs, page.id) ? each(byId(was, page.id), byId(theirs, page.id), byId(ours, page.id), page.id) : page);
    if (!both.includes(at)) both.push(at);
    return ours;
  });
  return each(was, theirs, ours, "");
}

/** Boards that differ between two versions. @param {{ files: Record<string, string> }} from @param {{ files: Record<string, string> }} to */
export function changedBetween(from, to) {
  return { added: Object.keys(to.files).filter(path => !(path in from.files)), changed: Object.keys(to.files).filter(path => path in from.files && from.files[path] !== to.files[path]), removed: Object.keys(from.files).filter(path => !(path in to.files)) };
}

/** What a ring was drawn round. @param {Thread} thread @param {import("../board/format.mjs").Index} index */
function tellRing(thread, index) {
  const { ring, things = [], many = things.length } = thread, board = thread.file ? index.boards[thread.file] : null, of = numbers(index);
  if (!ring) return [];
  const whole = board && !things.length && ring.x <= board.w * 0.06 && ring.y <= board.h * 0.06 && ring.x + ring.w >= board.w * 0.94 && ring.y + ring.h >= board.h * 0.94;
  const lines = [`  圈着：${whole ? "整块" : `${thread.file ? "这一块里" : "墙上"}从 (${ring.x}, ${ring.y}) 起、${ring.w} × ${ring.h} 的一片${many ? `，里面有 ${many} 样` : thread.file ? "，没有圈住哪一样" : "，是空的墙"}`}。看图：shot --said ${thread.id}`];
  // One thing is told of already, as if it had been pointed at.
  if (!thread.el && !thread.note) for (const thing of things) {
    const said = thing.quote ? `：${thing.quote.replace(/\s+/g, " ").slice(0, 120)}` : "";
    lines.push(`    ${thing.file ? `${of.get(thing.file) ? `第 ${of.get(thing.file)} 块` : "已经不在的一块"}“${nameOf(index, thing.file)}”（${thing.file}）` : thing.note ? `便条 ${thing.note}${said}` : `<${thing.tag ?? "?"}>${thing.el ? ` 元素 ${thing.el}` : ""}${said}`}`);
  }
  if (many > things.length) lines.push(`    还有 ${many - things.length} 样`);
  return lines;
}

/** One thing said, as an agent reads it. @param {Thread} thread @param {import("../board/format.mjs").Index} index */
export function tellThread(thread, index) {
  const lines = [];
  if (thread.file) {
    const n = numbers(index).get(thread.file);
    lines.push(`#${thread.id} ${n ? `第 ${n} 块` : "已经不在的一块"}“${nameOf(index, thread.file)}”（${thread.file}${thread.version ? `，说的时候是第 ${thread.version} 版` : ""}）`);
  } else lines.push(`#${thread.id} ${thread.note ? `画布上的便条 ${thread.note}` : thread.ring ? "墙上的一片" : "整张画布"}`);
  if (thread.el) lines.push(`  指着：<${thread.tag ?? "?"}> 元素 ${thread.el}`);
  if (thread.quote) lines.push(`  原文：${thread.quote.replace(/\s+/g, " ")}`);
  if (thread.ring) lines.push(...tellRing(thread, index));
  if (thread.words) lines.push(`  选中的字：${thread.words.replace(/\s+/g, " ")}`);
  lines.push(`  ${thread.by}说：${thread.text}`);
  for (const reply of thread.replies) lines.push(`  ${reply.by}回：${reply.text}`);
  return lines.join("\n");
}
