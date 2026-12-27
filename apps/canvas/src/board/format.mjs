// The index of a canvas, `canvas.json`: which boards there are, where each stands, the pages and the loose notes. The layout of the file follows the
// one Claude's Design canvas documents for its own content, so a folder can go from one to the other as it is. Browser and Node.

/**
 * @typedef {{ x: number, y: number, w: number, h: number, title?: string, page?: string, expand?: string, locked?: boolean, is_interactive?: boolean, radius?: number, guides?: any[], [more: string]: any }} Board
 * @typedef {{ x: number, y: number, text?: string, kind?: string, w?: number, h?: number, page?: string, locked?: boolean, [more: string]: any }} Note
 * @typedef {{ v: number, title?: string, launch?: any, pages: Array<{ id: string, name: string }>, boards: Record<string, Board>, order: string[], notes: Record<string, Note>, [more: string]: any }} Index
 */

export const INDEX = "canvas.json";
/** The folder of what belongs to the canvas but is not drawn: said words, versions, the view. */
export const SIDE = ".canvas";
/** Paper a board can be printed on: how tall a sheet is for its width, and its width in pixels. */
export const PAPER = /** @type {Record<string, { name: string, ratio: number, width: number }>} */ ({ a4: { name: "A4 竖", ratio: 297 / 210, width: 210 / 25.4 * 96 }, "a4-wide": { name: "A4 横", ratio: 210 / 297, width: 297 / 25.4 * 96 } });
export const GAP = { x: 80, y: 120 };
const LIMIT = { min: 40, max: 8000 };
const segment = /^[A-Za-z0-9_\u4e00-\u9fff][A-Za-z0-9_.\-\u4e00-\u9fff]*$/;

export const isBoard = (/** @type {string} */ path) => /\.html?$/i.test(path);
/** A path inside the canvas, and nothing else: no way up, no hidden name. @param {unknown} path */
export const safePath = path => typeof path === "string" && path.length <= 240 && path.split("/").every(part => segment.test(part));
export const stem = (/** @type {string} */ path) => path.replace(/^.*\//, "").replace(/(\.dc)?\.html?$/i, "");

const number = (/** @type {unknown} */ value, /** @type {number} */ other) => typeof value === "number" && Number.isFinite(value) ? value : other;
const object = (/** @type {unknown} */ value) => value && typeof value === "object" && !Array.isArray(value) ? /** @type {Record<string, any>} */ (value) : {};
const size = (/** @type {unknown} */ value, /** @type {number} */ other) => Math.min(LIMIT.max, Math.max(LIMIT.min, number(value, other)));

/**
 * What the file says, made whole: keys nobody here knows are kept, a board whose file is there but which is not listed gets a free place, one
 * whose file is gone is left out. `trouble` says what had to be put right. @param {unknown} raw @param {string[]} files board files there are
 * @param {(path: string) => { width?: number, height?: number } | null} [preview] the size a board itself asks for
 */
export function readIndex(raw, files, preview = () => null) {
  const from = object(raw), trouble = /** @type {string[]} */ ([]);
  /** @type {Index} */
  const index = { ...from, v: number(from.v, 3), pages: [], boards: {}, order: [], notes: {} };
  const seen = new Set();
  for (const page of Array.isArray(from.pages) ? from.pages : []) if (typeof page?.id === "string" && !seen.has(page.id)) { seen.add(page.id); index.pages.push({ ...page, name: String(page.name ?? page.id) }); }
  const there = new Set(files);
  for (const [path, entry] of Object.entries(object(from.boards))) {
    if (!there.has(path)) { trouble.push(`${path}：位置表里有，文件没有`); continue; }
    const board = object(entry), said = preview(path) ?? {};
    index.boards[path] = { ...board, x: number(board.x, 0), y: number(board.y, 0), w: size(board.w, said.width ?? 960), h: size(board.h, said.height ?? 640) };
    if (board.page !== undefined && !seen.has(board.page)) { delete index.boards[path].page; trouble.push(`${path}：写的那一页没有，放回第一页`); }
  }
  for (const [id, entry] of Object.entries(object(from.notes))) { const note = object(entry); index.notes[id] = /** @type {Note} */ ({ ...note, x: number(note.x, 0), y: number(note.y, 0) }); if (note.page !== undefined && !seen.has(note.page)) delete index.notes[id].page; for (const key of ["w", "h", "weight", "rotate", "maxW", "radius"]) if (key in note && !(typeof note[key] === "number" && Number.isFinite(note[key]))) delete index.notes[id][key]; }
  index.order = [...new Set([...(Array.isArray(from.order) ? from.order : []).filter(path => index.boards[path]), ...Object.keys(index.boards)])];
  for (const path of files) {
    if (index.boards[path]) continue;
    const said = preview(path) ?? {}, w = size(said.width, 960), h = size(said.height, 640);
    const spot = freeSpot(index, undefined, w, h);
    index.boards[path] = { x: Math.round(spot.x), y: Math.round(spot.y), w, h };
    index.order.push(path);
    trouble.push(`${path}：文件有，位置表里没有，放在最下面一排`);
  }
  return { index, trouble };
}

/** @param {Index} index @param {string | undefined} page undefined: the first */
export const pageOf = (index, page) => page || index.pages[0]?.id;
/** What names a page there is not is on the first one, as when the folder is read: it is seen somewhere. @param {Index} index @param {{ page?: string }} item @param {string | undefined} page */
export const onPage = (index, item, page) => pageOf(index, index.pages.some(one => one.id === item.page) ? item.page : undefined) === pageOf(index, page);
/** @param {Index} index @param {string} [page] @returns {string[]} back to front */
export const boardsOn = (index, page) => index.order.filter(path => index.boards[path] && onPage(index, index.boards[path], page));

/** The size a note takes up when the file does not say. @param {Note} note */
export function noteBox(note) {
  const pt = noteSize(note);
  if (note.kind === "title1") return { x: note.x, y: note.y, w: note.w ?? note.maxW ?? Math.max(200, [...(note.text ?? "")].length * pt * 0.75), h: pt * 1.3 };
  if (note.kind === undefined || note.kind === "sticky") { const w = note.w ?? 240; return { x: note.x, y: note.y, w, h: note.h ?? Math.max(w * 0.6, 80) }; }
  return { x: note.x, y: note.y, w: note.w ?? 160, h: note.h ?? 100 };
}
const NAMED = /** @type {Record<string, number>} */ ({ s: 16, m: 24, l: 36, xl: 56, xxl: 96 });
/** @param {Note} note */
export const noteSize = note => typeof note.size === "number" ? note.size : NAMED[note.size] ?? (note.kind === "title1" ? 72 : 20);

/** @param {Array<{ x: number, y: number, w: number, h: number }>} boxes */
export function bounds(boxes) {
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  return { x, y, w: Math.max(...boxes.map(box => box.x + box.w)) - x, h: Math.max(...boxes.map(box => box.y + box.h)) - y };
}
/** Under everything on the page, at its left edge; the next one beside the last of that row. @param {Index} index @param {string | undefined} page @param {number} w @param {number} h */
export function freeSpot(index, page, w, h) {
  const boxes = boardsOn(index, page).map(path => index.boards[path]);
  const all = bounds([...boxes, ...Object.values(index.notes).filter(note => onPage(index, note, page)).map(noteBox)]);
  if (!all) return { x: 0, y: 0 };
  const last = boxes.at(-1);
  if (last) {
    const spot = { x: last.x + last.w + GAP.x, y: last.y };
    const free = !boxes.some(box => overlap({ ...spot, w, h }, box, 40));
    if (free && spot.x + w - all.x <= Math.max(all.w, 5200)) return spot;
  }
  return { x: all.x, y: all.y + all.h + GAP.y };
}
/** @param {{ x: number, y: number, w: number, h: number }} a @param {{ x: number, y: number, w: number, h: number }} b */
export const overlap = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** @typedef {{ x: number, y: number, w: number, h: number }} Box */
/** What lay in a ring that was drawn to say something about it: where it stood then, and what it was. @typedef {{ el?: string, tag?: string, quote?: string, nth?: number, file?: string, note?: string, x: number, y: number }} Ringed */
/**
 * Where a ring is now. It goes along with the first thing in it that is still there; one that stands at the same place and says something else is asked last.
 * Null when none is there any more. @param {Box} ring @param {Ringed[] | undefined} things @param {(thing: Ringed, sure: boolean) => { x: number, y: number } | null | undefined} now @returns {Box | null}
 */
export function ringNow(ring, things, now) {
  if (!things?.length) return ring;
  for (const sure of [true, false]) for (const thing of things) { const at = now(thing, sure); if (at) return { ...ring, x: ring.x + at.x - thing.x, y: ring.y + at.y - thing.y }; }
  return null;
}
/**
 * What was pointed at, on the board as it is now. Ids are places: where something was put in above, another thing has that id. So what it says is asked first,
 * which of them where several say the same, and only when nobody says it, whether something of its kind stands in its place. It is also run inside a page by itself: it uses nothing from here.
 * @param {Document} doc @param {{ el?: string, tag?: string, quote?: string, nth?: number }} thing @param {boolean} [sure] only what says the same @returns {HTMLElement | null}
 */
export function foundIn(doc, { el, tag, quote, nth }, sure = false) {
  const said = (/** @type {Element} */ one) => (/** @type {HTMLElement} */ (one).innerText ?? one.textContent ?? "").replace(/\s+/g, " ").trim() || one.getAttribute("aria-label") || one.getAttribute("alt") || "", same = (/** @type {Element} */ one) => !!quote && said(one).slice(0, 400) === quote;
  const there = /** @type {HTMLElement | null} */ (el ? doc.querySelector(`[data-cv="${CSS.escape(el)}"]`) : null);
  if (quote && nth !== undefined) { const one = [...doc.querySelectorAll(`${tag ?? "*"}[data-cv]`)].filter(same)[nth]; if (one) return /** @type {HTMLElement} */ (one); }
  if (there && (quote ? same(there) : !tag || there.localName === tag)) return there;
  if (quote) for (const one of doc.querySelectorAll(`${tag ?? "*"}[data-cv]`)) if (same(one)) return /** @type {HTMLElement} */ (one);
  return !sure && there && there.localName === tag ? there : null;
}
/** Where a board or a note stands, for one thing of a ring. @param {any} index @param {Ringed} thing */
export function stands(index, thing) { const one = thing.file ? index.boards[thing.file] : thing.note ? index.notes[thing.note] : null; return one ? { x: one.x ?? 0, y: one.y ?? 0 } : null; }

/** In rows as they stand, evenly apart. @param {Array<{ id: string, x: number, y: number, w: number, h: number }>} items */
export function tidy(items) {
  const rows = /** @type {Array<typeof items>} */ ([]);
  for (const item of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find(list => Math.abs(list[0].y - item.y) < Math.min(list[0].h, item.h) / 2);
    if (row) row.push(item); else rows.push([item]);
  }
  const left = Math.min(...items.map(item => item.x)), out = /** @type {Record<string, { x: number, y: number }>} */ ({});
  let y = Math.min(...items.map(item => item.y));
  for (const row of rows) {
    let x = left;
    for (const item of row.sort((a, b) => a.x - b.x)) { out[item.id] = { x: Math.round(x), y: Math.round(y) }; x += item.w + GAP.x; }
    y += Math.max(...row.map(item => item.h)) + GAP.y;
  }
  return out;
}

/** Row by row, left to right. @template {{ x: number, y: number, h: number }} T @param {T[]} items @returns {T[]} */
function byRows(items) {
  const rows = /** @type {T[][]} */ ([]);
  for (const item of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find(list => Math.abs(list[0].y - item.y) < Math.min(list[0].h, item.h) / 2);
    if (row) row.push(item); else rows.push([item]);
  }
  return rows.flatMap(row => row.sort((a, b) => a.x - b.x));
}
/**
 * The boards as a reader goes through them: row by row, left to right, and where headings stand side by side, all that is under one before the next.
 * This order also numbers those whose title has no number. @param {Index} index @param {string} [page]
 */
export function reading(index, page) {
  const items = boardsOn(index, page).map(path => ({ id: path, ...index.boards[path] }));
  const heads = byRows(Object.values(index.notes).filter(note => note.kind === "title1" && !note.rotate && onPage(index, note, page)).map(note => ({ ...noteBox(note), under: /** @type {typeof items} */ ([]) })));
  const beside = heads.some((one, i) => heads.some((other, k) => k > i && Math.abs(one.y - other.y) < Math.min(one.h, other.h) / 2));
  if (!beside) return byRows(items).map(item => item.id);
  // Of the headings above a board that begin no further right than it does, it belongs to those that stand lowest, and there to the last one.
  const loose = items.filter(item => {
    const above = heads.filter(head => head.y < item.y + item.h / 2 && head.x <= item.x + item.w / 2), low = Math.max(...above.map(head => head.y)), home = above.filter(head => low - head.y < head.h / 2).sort((a, b) => b.x - a.x)[0];
    home?.under.push(item); return !home;
  });
  return [...byRows(loose), ...heads.flatMap(head => byRows(head.under))].map(item => item.id);
}
/** The number a title starts with, “67 · 谁来做”; “3 步退款”, “2.5 倍” and “24-小时客服” have none. @param {string} title */
export const titleNumber = title => Number(/^\s*(\d{1,3})(?:\s*[·•.、:：|)）]|\s+[-–—]+(?=\s))(?!\s*\d)/.exec(title)?.[1] ?? 0) || null;
/** A title with its board's number before it, once. @param {number | undefined} n @param {string} title @param {string} [between] */
export const numbered = (n, title, between = "　") => !n || titleNumber(title) === n ? title : `${n}${between}${title}`;
/**
 * Every board of all pages, in the order they are read, and the number it is called by: the one its title starts with, else the lowest that is free, so
 * that a number means one board and is the one the person sees. @param {Index} index @returns {Map<string, number>}
 */
export function numbers(index) {
  const pages = index.pages.length ? index.pages.map(page => page.id) : [undefined], all = [...new Set(pages.flatMap(page => reading(index, page)))], own = new Map(), taken = new Set();
  for (const path of all) { const n = titleNumber(nameOf(index, path)); if (n && !taken.has(n)) { own.set(path, n); taken.add(n); } }
  let next = 1;
  return new Map(all.map(path => { if (own.has(path)) return [path, own.get(path)]; while (taken.has(next)) next++; return [path, next++]; }));
}
/** @param {Index} index @param {string} path */
export const nameOf = (index, path) => index.boards[path]?.title || stem(path);
/** Two lists changed from one: mine in its order, with what they put in and without what they took away. @template T @param {T[]} base @param {T[]} mine @param {T[]} theirs @param {(one: T) => string} [key] @returns {T[]} */
export function joinList(base, mine, theirs, key = String) {
  const had = new Map(base.map(one => [key(one), one])), own = new Set(mine.map(key)), other = new Map(theirs.map(one => [key(one), one]));
  const out = mine.filter(one => other.has(key(one)) || !had.has(key(one))).map(one => { const was = had.get(key(one)), said = other.get(key(one)); return said !== undefined && JSON.stringify(was) === JSON.stringify(one) ? said : one; });
  theirs.forEach((one, i) => {
    if (own.has(key(one)) || had.has(key(one))) return;
    const before = theirs.slice(0, i).reverse().find(item => out.some(kept => key(kept) === key(item)));
    out.splice(before === undefined ? out.length : out.findIndex(kept => key(kept) === key(before)) + 1, 0, one);
  });
  return out;
}
/** One entry changed by both: field by field, mine where both changed the same. @param {any} base @param {any} mine @param {any} theirs */
export function joinEntry(base, mine, theirs) {
  if (![base, mine, theirs].every(one => one && typeof one === "object" && !Array.isArray(one))) return mine;
  const out = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) if (JSON.stringify(base[key]) !== JSON.stringify(mine[key])) { if (mine[key] === undefined) delete out[key]; else out[key] = mine[key]; }
  return out;
}
/** A stable text of the index: the same content is the same bytes. @param {Index} index */
export const writeIndex = index => `${JSON.stringify(index, null, 2)}\n`;

const cell = "border: 1px solid #d6d9df; padding: 0.6em 0.8em; height: 1.5em; text-align: left", row = (/** @type {string} */ tag, /** @type {string[]} */ words) => `<tr>${words.map(word => `<${tag} style="${cell}${tag === "th" ? "; font-weight: 600; background: #f3f4f6" : ""}">${word}</${tag}>`).join("")}</tr>`;
/** The table that the page lays out for one to fill in. */
export const blankTable = `<table style="border-collapse: collapse; width: 100%; font-size: 15px; background: #ffffff; color: #1a1d24">\n<tbody>\n${row("th", ["一列", "二列", "三列"])}\n${row("td", ["", "", ""])}\n${row("td", ["", "", ""])}\n</tbody>\n</table>`;
/** The script of a board that works nothing out. */
export const IDLE = `class Component extends DCLogic {
renderVals() { return {}; }
}`;
/** A new board's file. @param {string} title @param {number} w @param {number} h @param {string} [inside] */
export const blankBoard = (title, w, h, inside = "") => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${title.replace(/[<&]/g, "")}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<style>
body{margin:0}
</style>
</helmet>
<div style="width: ${w}px; height: ${h}px; box-sizing: border-box; position: relative; background: #ffffff; color: #1a1d24; font-family: 'PingFang SC', system-ui, sans-serif">${inside}</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":${w},"height":${h}}}'>
${IDLE}
</script>
</body>
</html>
`;
