// Pictures of boards: PNG at once or twice the size, one PDF, one HTML file that stands on its own, a .zip. Drawn by a real Chrome from the running
// board, so what comes out is what is on the wall.
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { BLOCKING, lookAtFiles, lookAtPage } from "./check.mjs";
import { Chrome } from "./chrome.mjs";
import { readText } from "../service/files.mjs";
import { CanvasError, TYPES } from "../service/folder.mjs";
import { PAPER, INDEX, boardsOn, nameOf, numbered, numbers, foundIn, ringNow, safePath } from "../board/format.mjs";
import { needsRun, resolve, stillPage, stillParts } from "../board/page.mjs";
import { zip } from "./zip.mjs";
import { goesAlong } from "../service/share.mjs";

const clean = (/** @type {string} */ name) => name.replace(/[\\/:*?"<>|\n\r]+/g, " ").trim().replace(/^((?:.){80}).*$/su, "$1").toWellFormed() || "画布";

/** @typedef {import("../board/format.mjs").Box} Box */
/** @typedef {import("../board/format.mjs").Ringed} Ringed */
/** So much of the board is seen round a ring. */
const ROOM = 60;

export class Studio {
  /** @param {import("../service/folder.mjs").Folder} folder @param {() => string} origin where the canvas is served @param {string} pass the way to what boards read */
  constructor(folder, origin, pass) { this.folder = folder; this.origin = origin; this.pass = pass; this.chrome = /** @type {Promise<Chrome> | null} */ (null); /** @type {NodeJS.Timeout | null} */ this.idle = null; this.working = 0; }
  /** @template T @param {(chrome: Chrome) => Promise<T>} work @returns {Promise<T>} */
  async with(work) {
    if (this.idle) clearTimeout(this.idle);
    this.working++;
    // One that ended by itself is not asked again.
    if (this.chrome && (await this.chrome.catch(() => null))?.over !== false) this.chrome = null;
    try { this.chrome ??= Chrome.start(); return await work(await this.chrome); }
    finally { if (--this.working === 0) { this.idle = setTimeout(() => void this.close(), 20_000); this.idle.unref(); } }
  }
  async close() { if (this.idle) clearTimeout(this.idle); const chrome = this.chrome; this.chrome = null; if (chrome) await chrome.then(one => one.close(), () => undefined); }

  /** One board, open at its size. @template T @param {string} file @param {{ w: number, h: number, scale?: number, values?: object }} size @param {(page: import("./chrome.mjs").Page) => Promise<T>} work */
  board(file, { w, h, scale = 1, values }, work) {
    return this.with(chrome => chrome.page({ width: w, height: h, scale }, async page => {
      await page.open(`${this.origin()}/run/${this.pass}/${file.split("/").map(encodeURIComponent).join("/")}?mode=play${values ? `&values=${encodeURIComponent(JSON.stringify(values))}` : ""}`);
      return work(page);
    }));
  }
  /** @param {string} file @param {number} [scale] @param {{ el?: string, about?: Pick<import("../service/folder.mjs").Thread, "el" | "tag" | "quote" | "ring" | "things">, type?: "png" | "jpeg" | "webp", clear?: boolean }} [options] `about` is something that was said: the place it is of @returns {Promise<{ body: Buffer, trouble: string[], lost?: boolean }>} */
  async shot(file, scale = 1, { el, about, type = "png", clear } = {}) {
    const { index } = await this.folder.read(), size = index.boards[file];
    if (!size) throw new CanvasError(`没有 ${file} 这一块`, "GONE");
    return this.board(file, { w: size.w, h: size.h, scale }, async page => {
      let clip = { x: 0, y: 0, width: size.w, height: size.h };
      if (el) clip = await page.run(`(() => { const el = document.querySelector('[data-cv=${JSON.stringify(el)}]'); if (!el) return null; const box = el.getBoundingClientRect(); return { x: box.x, y: box.y, width: Math.max(1, box.width), height: Math.max(1, box.height) }; })()`);
      if (!clip) throw new CanvasError(`${file} 里没有 ${el} 这一件`, "GONE");
      let lost = false;
      if (about?.ring || about?.el) {
        // The ring as the person drew it, or one round what they pointed at, with some of the board round it.
        const things = about.things?.filter(thing => !thing.note) ?? (about.el ? [about] : []), stood = /** @type {Array<Array<Box | null>>} */ (await page.run(`(() => { const found = ${foundIn}; return ${JSON.stringify([true, false])}.map(sure => ${JSON.stringify(things)}.map(thing => { const box = found(document, thing, sure)?.getBoundingClientRect(); return box ? { x: box.x, y: box.y, w: box.width, h: box.height } : null; })); })()`));
        const one = stood[0][0] ?? stood[1][0], now = about.ring ? ringNow(about.ring, about.things && /** @type {Ringed[]} */ (things), (thing, sure) => stood[sure ? 0 : 1][things.indexOf(thing)]) : one && { x: one.x - 6, y: one.y - 6, w: one.w + 12, h: one.h + 12 };
        lost = !now;
        const { x, y, w, h } = now ?? about.ring ?? { x: 0, y: 0, w: size.w, h: size.h }, left = Math.max(0, x - ROOM), top = Math.max(0, y - ROOM);
        await page.run(`(() => { const ring = document.createElement("div"); ring.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:2px solid #e4572e;border-radius:10px;left:${x}px;top:${y}px;width:${w}px;height:${h}px"; document.documentElement.append(ring); })()`);
        clip = { x: left, y: top, width: Math.max(1, Math.min(size.w, x + w + ROOM) - left), height: Math.max(1, Math.min(size.h, y + h + ROOM) - top) };
      }
      return { body: await page.shot({ clip, type, clear, ...type === "png" ? {} : { quality: 90 } }), trouble: page.trouble, lost };
    });
  }

  /** The wall as the person sees it, one page of it whole, or a piece of it. @param {string} [page] @param {Box} [piece] @param {boolean} [ring] the piece is a ring somebody drew: it is seen */
  overview(page, piece, ring = false) {
    return this.with(chrome => chrome.page({ width: 1680, height: 1050, scale: 1.5 }, async one => {
      await one.open(`${this.origin()}/?plain#page=${encodeURIComponent(page ?? "")}${piece ? `&area=${[piece.x, piece.y, piece.w, piece.h].join(",")}${ring ? "&ring" : ""}` : ""}`);
      // No more of the empty wall round it than makes a picture.
      const area = /** @type {{ x: number, y: number, w: number, h: number }} */ (await one.run("window.canvasReady")), pad = 40, x = Math.max(0, Math.floor(area.x - pad)), y = Math.max(0, Math.floor(area.y - pad - 20));
      return one.shot({ clip: { x, y, width: Math.min(1680 - x, Math.ceil(area.w + pad * 2)), height: Math.min(1050 - y, Math.ceil(area.h + pad * 2 + 20)) }, type: "png" });
    }));
  }

  /** Every board looked at by the program. @param {string[]} [only] */
  async check(only) {
    const now = await this.folder.read(), many = numbers(now.index), found = lookAtFiles(now), files = [...many.keys()].filter(path => !only?.length || only.includes(path));
    const all = await pool(files, 4, async file => {
      const { w, h } = now.index.boards[file];
      return this.board(file, { w, h }, async page => {
        const seen = /** @type {Array<{ kind: string, say: string, el?: string, like?: string, at?: string }>} */ (await page.run(`(${lookAtPage.toString()})(${JSON.stringify({ w, h, small: 11 })})`));
        return [...seen, ...[...new Set(page.trouble)].map(say => ({ kind: "出错", say }))].map(item => ({ file, ...item }));
      });
    });
    return [...found.filter(item => !only?.length || only.includes(item.file)), ...all.flat()].map(item => ({ ...item, n: many.get(item.file) ?? null, name: now.index.boards[item.file] ? nameOf(now.index, item.file) : item.file, blocking: BLOCKING.has(item.kind) }));
  }

  /**
   * What the page asks to take along. @param {{ format: "png" | "pdf" | "html" | "zip", files?: string[], page?: string, scale?: number, el?: string, type?: "png" | "jpeg", clear?: boolean, all?: boolean, words?: boolean }} ask
   * @returns {Promise<{ name: string, type: string, body: Buffer }>}
   */
  async picture(ask) {
    const now = await this.folder.read(), { index } = now, title = clean(index.title ?? "画布");
    const files = (ask.files?.length ? ask.files : boardsOn(index, ask.page)).filter(path => index.boards[path]);
    if (!files.length) throw new CanvasError("这一页没有画", "EMPTY");
    const scale = Math.min(4, Math.max(1, Number(ask.scale) || 2)), many = numbers(index);
    const order = [...many.keys()]; files.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (ask.format === "zip" && !ask.files?.length) {
      const assets = (await this.folder.list()).filter(path => path !== INDEX && !now.files[path]);
      return { name: `${title}.zip`, type: "application/zip", body: zip([{ name: INDEX, body: this.folder.withUnread(index, await readText(this.folder.at(INDEX))) }, ...Object.entries(now.files).map(([name, file]) => ({ name, body: file.text })), ...await Promise.all(assets.map(async name => ({ name, body: await readFile(this.folder.at(name)) }))), ...(await goesAlong(this.folder, { words: ask.words })).map(({ path, body }) => ({ name: path, body }))]) };
    }
    if (ask.format === "png") {
      const type = ask.type === "jpeg" ? "jpeg" : "png", ending = type === "jpeg" ? "jpg" : "png";
      const shots = await pool(files, 3, async path => ({ name: `${clean(files.length === 1 ? nameOf(index, path) : numbered(many.get(path), nameOf(index, path), " "))}.${ending}`, body: (await this.shot(path, scale, { el: ask.el, type, clear: ask.clear })).body }));
      return shots.length === 1 ? { ...shots[0], type: `image/${type}` } : { name: `${title} 图片.zip`, type: "application/zip", body: zip(shots) };
    }
    if (ask.format === "html") return { name: `${files.length === 1 ? clean(nameOf(index, files[0])) : title}.html`, type: TYPES[".html"], body: Buffer.from(files.length === 1 ? await this.alone(files[0], now.files[files[0]].text) : await this.wall(files, index)) };
    if (ask.format === "pdf") {
      // Each board becomes one sheet of its own size: a PDF page can be any size, so they are laid out as pictures of vectors on named pages.
      const parts = (await Promise.all(files.map(async path => {
        const { w, h, print } = index.boards[path], html = await this.drawn(path), paper = Object.hasOwn(PAPER, String(print)) ? PAPER[print] : null;
        if (!paper) return [{ w, h, z: 1, top: 0, tall: h, html }];
        // Cut into sheets of paper, as the lines on the wall show.
        const z = paper.width / w, sheet = w * paper.ratio;
        return Array.from({ length: Math.max(1, Math.ceil((h - 1) / sheet)) }, (_, i) => ({ w: paper.width, h: paper.width * paper.ratio, z, top: i * sheet, tall: Math.min(sheet, h - i * sheet), html }));
      }))).flat();
      const body = await this.with(chrome => chrome.page({ width: Math.max(...parts.map(part => part.w)), height: Math.max(...parts.map(part => part.h)) }, async page => {
        await page.send("Page.navigate", { url: `${this.origin()}/still` });
        await new Promise(done => setTimeout(done, 60));
        await page.run(`(async () => {
          const parts = ${JSON.stringify(parts).replace(/</g, "\\u003c")};
          document.documentElement.style.margin = document.body.style.margin = "0";
          const style = document.createElement("style");
          style.textContent = parts.map((part, i) => "@page p" + i + " { size: " + part.w + "px " + part.h + "px; margin: 0 }").join("\\n");
          document.head.append(style);
          parts.forEach((part, i) => {
            const box = document.createElement("div");
            box.style.cssText = "page: p" + i + "; width: " + part.w + "px; height: " + part.h + "px; overflow: hidden; break-after: " + (i === parts.length - 1 ? "auto" : "page") + "; break-inside: avoid; position: relative";
            const inside = box.attachShadow({ mode: "open" });
            inside.innerHTML = part.html;
            const board = inside.querySelector(".canvas-body"), hold = document.createElement("div");
            hold.style.cssText = "position: relative; overflow: hidden; height: " + part.tall * part.z + "px";
            board.replaceWith(hold); hold.append(board);
            if (part.z !== 1 || part.top) board.style.cssText += "; position: absolute; left: 0; top: " + -part.top * part.z + "px; transform: scale(" + part.z + "); transform-origin: 0 0";
            document.body.append(box);
          });
          await Promise.all([...document.images].map(img => img.decode().catch(() => 0)));
          await document.fonts.ready;
          return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))));
        })()`);
        const { data } = await page.send("Page.printToPDF", { printBackground: true, preferCSSPageSize: true, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 });
        return Buffer.from(data, "base64");
      }));
      return { name: `${files.length === 1 ? clean(nameOf(index, files[0])) : title}.pdf`, type: "application/pdf", body };
    }
    throw new CanvasError("不会做这种格式", "FORMAT");
  }
  /** What a board looks like once it has run, as markup for a closed-off corner of another page: `body` and `:root` mean that corner. @param {string} file */
  async drawn(file) {
    const { index } = await this.folder.read(), { w, h } = index.boards[file];
    const made = await this.board(file, { w, h }, page => page.run(`(() => {
      const root = document.getElementById("canvas-root") ?? document.body, full = said => { try { return new URL(said, document.baseURI).href; } catch { return said; } };
      // Read from another page, a path of its own would lead elsewhere.
      const inside = text => text.replace(/url\\(\\s*(["']?)([^"')]+)\\1\\s*\\)/g, (whole, quote, said) => /^(data:|blob:|#|[a-z]+:\\/\\/)/i.test(said) ? whole : "url(" + (quote || "'") + full(said) + (quote || "'") + ")");
      for (const el of root.querySelectorAll("[src], [poster], image")) for (const name of ["src", "poster", "href", "xlink:href"]) { const said = el.getAttribute(name); if (said && !/^(data:|blob:|#)/.test(said)) el.setAttribute(name, full(said)); }
      for (const el of document.querySelectorAll("[style*='url(']")) el.setAttribute("style", inside(el.getAttribute("style")));
      for (const el of document.querySelectorAll("style")) if (el.textContent.includes("url(")) el.textContent = inside(el.textContent);
      return { head: [...document.querySelectorAll("head style, head link[rel=stylesheet], body style")].map(el => el.outerHTML).join(""), body: root.innerHTML, style: document.body.getAttribute("style") ?? "" }; })()`));
    const head = made.head.replace(/(^|[},;\s>])(?:html\s*,\s*body|body|html|:root)(?=[\s{,.:>[])/g, "$1.canvas-body");
    return `<style>.canvas-body{width:${w}px;height:${h}px;box-sizing:border-box}</style>${head}<div class="canvas-body" style="${made.style.replace(/"/g, "&quot;")}">${made.body.replace(/<script[\s\S]*?<\/script>/gi, "")}</div>`;
  }
  /** One file with its pictures inside. @param {string} file @param {string} text */
  async alone(file, text) {
    let html = stillPage(text, { title: nameOf((await this.folder.read()).index, file) });
    if (needsRun(text)) { const { index } = await this.folder.read(), { w, h } = index.boards[file]; const body = await this.board(file, { w, h }, page => page.run(`(document.getElementById("canvas-root") ?? document.body).innerHTML`)), part = stillParts(text); html = `<!doctype html>\n<html lang="${part.lang}">\n<head>\n<meta charset="utf-8">\n<title>${nameOf(index, file).replace(/[<&]/g, "")}</title>\n${part.head}\n</head>\n<body>${String(body).replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/ data-cv="[^"]*"/g, "")}</body>\n</html>\n`; }
    return this.withPictures(html, file);
  }
  /** Pictures and fonts of the canvas written into the text itself. @param {string} html @param {string} file */
  async withPictures(html, file) {
    const said = new Set([...html.matchAll(/(?:\bsrc\s*=\s*["']|url\(\s*["']?)([^"')\s]+)/gi)].map(found => found[1]).filter(ref => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)));
    for (const ref of said) {
      const path = resolve(file, ref.split(/[?#]/)[0]), type = TYPES[extname(path).toLowerCase()];
      if (!type || !safePath(path)) continue;
      const body = await readFile(this.folder.at(path)).catch(() => null);
      if (body) html = html.replaceAll(ref, `data:${type.split(";")[0]};base64,${body.toString("base64")}`);
    }
    return html;
  }
  /**
   * The whole wall as one page to read top to bottom, nothing to run: each board a picture in reading order. This is what stands in for the canvas
   * wherever only a document can be shown. @param {string[]} files @param {import("../board/format.mjs").Index} index
   */
  async wall(files, index) {
    const many = numbers(index), shots = await pool(files, 4, async path => ({ path, body: (await this.shot(path, 1, { type: "webp" })).body }));
    const items = shots.map(({ path, body }) => `<section id="b${many.get(path)}"><h2>${esc(numbered(many.get(path), nameOf(index, path)))}</h2><img alt="${esc(nameOf(index, path))}" width="${index.boards[path].w}" src="data:image/webp;base64,${body.toString("base64")}"></section>`);
    return `<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width">\n<title>${esc(index.title ?? "画布")}</title>\n<style>\nbody{margin:0 auto;padding:32px 24px;max-width:1280px;font-family:system-ui,"PingFang SC",sans-serif;color:#1a1d24;background:#eeeff1}\nh1{font-size:28px;margin:0 0 24px}\nh2{font-size:18px;margin:0 0 10px}\nsection{margin:0 0 40px}\nimg{display:block;max-width:100%;height:auto;background:#fff}\n@media (prefers-color-scheme: dark){body{color:#e8eaee;background:#141519}}\n</style>\n</head>\n<body>\n<h1>${esc(index.title ?? "画布")}</h1>\n${items.join("\n")}\n</body>\n</html>\n`;
  }
}
const esc = (/** @type {string} */ text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** @template T, R @param {T[]} items @param {number} most @param {(item: T) => Promise<R>} work @returns {Promise<R[]>} */
export async function pool(items, most, work) {
  const out = /** @type {R[]} */ (new Array(items.length)); let next = 0;
  await Promise.all(Array.from({ length: Math.min(most, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await work(items[i]); } }));
  return out;
}
