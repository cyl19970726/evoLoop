// Copy, paste and drop: boards, notes and elements among canvases, pictures and files from anywhere, cells of a spreadsheet, and copies made for elsewhere.
import { blankBoard, bounds, freeSpot, isBoard } from "../../board/format.mjs";
import { previewSize } from "../../board/page.mjs";
import { parse, styles } from "../../board/parse.mjs";
import { insert, outer, replace, setStyle } from "../../board/change.mjs";
import { S, commit, flush, onItsWay, pageId, select } from "../base/store.mjs";
import { stageBox, toWorld } from "../wall/camera.mjs";
import { docOf, elOf, owner } from "../wall/frames.mjs";
import { addBoard, addNote, addToBoard, askInstead, chosenLoose, spotOf, freeName, place, removeChosen, style, textOf, attribute } from "./edit.mjs";
import { newId } from "../wall/notes.mjs";
import { boardAt, paper, pointerAt } from "../wall/pointer.mjs";
import { net } from "../base/net.mjs";
import { copyWords, toClipboard, toast } from "../base/ui.mjs";

const MARK = "canvas-boards-1 ";
/** The look of an element, kept to be put on another. @type {Record<string, string> | null} */
let look = null;
/** @type {string} */ let kept = "";
/** It did not get to the clipboard: until something may have been copied elsewhere, this is what ⌘V means. */ let onlyHere = false;
addEventListener("blur", () => { onlyHere = false; });
for (const kind of ["copy", "cut"]) addEventListener(kind, () => { onlyHere = false; }, true);

/** What is chosen, as one text that this page and another canvas can read back. */
function packed() {
  const { board, els } = S.sel;
  if (board && els.length) return JSON.stringify({ kind: "els", html: els.map(mark => { const { file, id } = owner(board, mark); return outer(textOf(file), id); }) });
  const what = chosenLoose(), more = [...S.sel.boards].filter(file => !what.boards.includes(file)), files = [...what.boards, ...more], notes = [...new Set([...what.notes, ...S.sel.notes])];
  if (!files.length && !notes.length) return null;
  return JSON.stringify({ kind: "loose", boards: files.map(file => ({ file, at: S.index.boards[file], text: textOf(file) })), notes: notes.map(id => S.index.notes[id]) });
}
const plain = (/** @type {string} */ said) => { const data = JSON.parse(said); return data.kind === "els" ? data.html.join("\n") : data.boards.length ? data.boards.map((/** @type {any} */ one) => one.text).join("\n") : data.notes.map((/** @type {any} */ note) => note.text ?? "").join("\n"); };

/** @param {ClipboardEvent} event @param {boolean} cut */
export function copy(event, cut) {
  const said = packed();
  if (!said || !event.clipboardData) return;
  event.preventDefault(); kept = said; onlyHere = false;
  event.clipboardData.setData("text/plain", plain(said));
  event.clipboardData.setData("text/html", `<meta charset="utf-8"><!--${MARK}${btoa(unescape(encodeURIComponent(said)))}-->`);
  if (cut) removeChosen("剪下");
}
/** From a menu, where there is no event to write into. */
export async function copyNow(cut = false) {
  const said = packed();
  if (!said) return;
  kept = said;
  onlyHere = !await toClipboard({ "text/plain": plain(said), "text/html": `<meta charset="utf-8"><!--${MARK}${btoa(unescape(encodeURIComponent(said)))}-->` });
  if (onlyHere) toast("这里只能贴回这张画布，带不出去");
  if (cut) removeChosen("剪下");
}
/** What was copied takes the place of the one thing chosen. */
const keptPieces = () => { const data = kept ? JSON.parse(kept) : null; return data?.kind === "els" ? /** @type {string[]} */ (data.html) : null; };
export const canSwap = () => !!S.sel.board && S.sel.els.length === 1 && keptPieces()?.length === 1;
export function swap() {
  const { board, els } = S.sel, pieces = keptPieces();
  if (!board || els.length !== 1 || pieces?.length !== 1) return;
  const { file, id } = owner(board, els[0]), el = elOf(board, els[0]);
  if (!el) return;
  // It stands where the other stood, not where it was copied.
  const html = textOf(file), next = replace(html, id, pieces[0].trim()), said = (/** @type {string} */ text) => parse(text).byId.get(id)?.attrs.find(item => item.name === "style")?.value ?? "";
  const stood = styles(said(html)), copied = styles(said(next)), one = (/** @type {typeof stood} */ from, /** @type {string} */ prop) => from.findLast(item => item.prop === prop)?.value ?? null, free = (/** @type {string | null} */ position) => /^(absolute|fixed)$/.test(position ?? "");
  const SPOT = ["left", "top", "right", "bottom", "inset"], to = /** @type {Record<string, string | null>} */ ({});
  if (free(getComputedStyle(el).position)) {
    const spot = spotOf(el);
    Object.assign(to, { position: "absolute" }, SPOT.some(prop => one(stood, prop)) ? Object.fromEntries(SPOT.map(prop => [prop, one(stood, prop)])) : { left: `${spot.x}px`, top: `${spot.y}px`, right: null, bottom: null, inset: null });
    // Free things inside what was copied still go by it.
  } else if (free(one(copied, "position"))) Object.assign(to, { position: "relative" }, Object.fromEntries(SPOT.map(prop => [prop, null])));
  for (const prop of ["translate", "grid-area", "grid-column", "grid-row", "order"]) if (one(stood, prop) !== one(copied, prop)) to[prop] = one(stood, prop);
  if (Object.keys(to).length && [html, next].some(text => /^\s*\{\{/.test(said(text)))) return askInstead();
  commit("换成复制的", { files: { [file]: setStyle(next, id, to) } });
  select({ board, els });
}
/** @param {ClipboardEvent} event */
export async function paste(event) {
  const data = event.clipboardData;
  if (!data) return;
  event.preventDefault();
  if (onlyHere && kept) return arrive(JSON.parse(kept), middle());
  const files = [...data.files], html = data.getData("text/html"), text = data.getData("text/plain");
  await put(files, html, text, null);
}
export async function pasteNow() {
  if (kept) return arrive(JSON.parse(kept), middle());
  try { const items = await navigator.clipboard.read(), files = /** @type {File[]} */ ([]); let html = "", text = ""; for (const item of items) for (const type of item.types) { const blob = await item.getType(type); if (type.startsWith("image/")) files.push(new File([blob], `图片.${type.slice(6).replace("jpeg", "jpg").replace("svg+xml", "svg")}`, { type })); else if (type === "text/html") html = await blob.text(); else if (type === "text/plain") text = await blob.text(); } await put(files, html, text, null); }
  catch { toast("按 ⌘V 贴"); }
}
const middle = () => { const at = stageBox(), inside = pointerAt.x > at.left && pointerAt.x < at.right && pointerAt.y > at.top && pointerAt.y < at.bottom && pointerAt.x > 0; return inside ? toWorld(pointerAt.x, pointerAt.y) : toWorld(at.left + at.width / 2, at.top + at.height / 2); };

/** @param {File[]} files @param {string} html @param {string} text @param {{ x: number, y: number } | null} at */
async function put(files, html, text, at) {
  const mine = new RegExp(`<!--${MARK}([A-Za-z0-9+/=]+)-->`).exec(html);
  if (mine) { try { return arrive(JSON.parse(decodeURIComponent(escape(atob(mine[1])))), at ?? middle()); } catch { /* not ours after all */ } }
  if (files.length) return dropFiles(files, at ?? middle(), !at);
  if (/^\s*<svg[\s>][\s\S]*<\/svg>\s*$/i.test(text)) return dropFiles([new File([text], "图形.svg", { type: "image/svg+xml" })], at ?? middle(), !at);
  const rows = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map(row => row.split("\t"));
  if (rows.length > 1 && rows[0].length > 1 || rows.length === 1 && rows[0].length > 2) return putTable(rows, at ?? middle());
  const spot = at ?? middle();
  if (/^https?:\/\/\S+$/.test(text.trim())) return void addNote({ kind: "link", href: text.trim(), x: spot.x, y: spot.y, w: 420, h: 160 });
  if (!text.trim()) return;
  if (/^\s*(<!doctype html|<html|<x-dc)/i.test(text)) return void addBoard({ x: spot.x, y: spot.y, w: 960, h: 640 }, { title: /<title>([^<]+)/i.exec(text)?.[1] ?? "贴进来的一块", html: text });
  const { board, els } = S.sel;
  if (board && els.length === 1) return void addToBoard(board, `<div style="position: absolute; left: ${Math.max(0, Math.round(spot.x - S.index.boards[board].x))}px; top: ${Math.max(0, Math.round(spot.y - S.index.boards[board].y))}px; font-size: 16px; line-height: 1.6; white-space: pre-wrap">${text.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;")}</div>`);
  addNote({ x: spot.x, y: spot.y, ...paper(320), text: text.trim().slice(0, 4000), fill: "orange" });
}
/** What was copied here or on another canvas. @param {any} data @param {{ x: number, y: number }} at */
function arrive(data, at) {
  if (data.kind === "els") {
    const file = S.sel.board ?? [...S.sel.boards][0] ?? boardAt(at.x, at.y);
    if (!file || !S.index.boards[file]) return void addBoard({ x: at.x, y: at.y, w: 640, h: 400 }, { title: "贴进来的一块", html: blankBoard("贴进来的一块", 640, 400, `\n${data.html.join("\n")}\n`) });
    if (S.sel.board && S.sel.els.length) {
      const { file: own, id } = owner(S.sel.board, S.sel.els[0]), html = textOf(own), spot = place(html, id);
      if (spot) { let next = html; data.html.forEach((/** @type {string} */ piece, /** @type {number} */ i) => { next = insert(next, spot.parent, spot.index + 1 + i, piece); }); commit("贴上", { files: { [own]: next } }); const before = S.sel.els[0].slice(0, S.sel.els[0].length - id.length) + (spot.parent ? `${spot.parent}.` : ""); return select({ board: S.sel.board, els: data.html.map((/** @type {string} */ _piece, /** @type {number} */ i) => before + (spot.index + 1 + i)) }); }
    }
    for (const piece of data.html) addToBoard(file, piece);
    return;
  }
  const all = [...data.boards.map((/** @type {any} */ one) => one.at), ...data.notes], whole = bounds(all.map(item => ({ x: item.x, y: item.y, w: item.w ?? 200, h: item.h ?? 60 })));
  if (!whole) return;
  const files = /** @type {Record<string, string>} */ ({}), made = /** @type {string[]} */ ([]), stuck = /** @type {string[]} */ ([]);
  for (const one of data.boards) { const name = freeName(one.file, path => path in files); files[name] = one.text; made.push(name); }
  const spot = data.boards.length ? freeSpot(S.index, S.page, whole.w, whole.h) : { x: at.x, y: at.y }, dx = Math.round(spot.x - whole.x), dy = Math.round(spot.y - whole.y);
  commit("贴上", { files, index: draft => {
    const page = draft.pages.length ? { page: pageId() } : { page: undefined };
    data.boards.forEach((/** @type {any} */ one, /** @type {number} */ i) => { draft.boards[made[i]] = { ...one.at, ...page, x: one.at.x + dx, y: one.at.y + dy, locked: undefined }; draft.order.push(made[i]); });
    for (const note of data.notes) { const id = newId(); draft.notes[id] = { ...note, ...page, x: note.x + dx, y: note.y + dy, locked: undefined }; stuck.push(id); }
  } });
  select({ boards: made, notes: stuck });
}
/** Cells copied out of a spreadsheet become a real table. @param {string[][]} rows @param {{ x: number, y: number }} at */
function putTable(rows, at) {
  const cell = "border: 1px solid #d6d9df; padding: 8px 12px; text-align: left; vertical-align: top", esc = (/** @type {string} */ text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;"), wide = Math.max(...rows.map(row => row.length));
  const number = Array.from({ length: wide }, (_, i) => rows.slice(1).some(row => row[i]) && rows.slice(1).every(row => !row[i] || /^[-+¥$€]?[\d,.]+%?$/.test(row[i].trim())));
  const table = `<table style="border-collapse: collapse; width: 100%; font-size: 15px; line-height: 1.5; background: #ffffff; color: #1a1d24">\n<tbody>\n${rows.slice(0, 200).map((row, i) => `<tr>${Array.from({ length: wide }, (_, j) => `<${i ? "td" : "th"} style="${cell}${i ? "" : "; font-weight: 600; background: #f3f4f6"}${number[j] ? "; text-align: right; font-variant-numeric: tabular-nums" : ""}">${esc(row[j] ?? "")}</${i ? "td" : "th"}>`).join("")}</tr>`).join("\n")}\n</tbody>\n</table>`;
  // Into a board only where it is pointed at or worked in; a new one otherwise.
  const over = boardAt(at.x, at.y), board = over && (S.sel.board === over || S.sel.boards.has(over)) ? over : null;
  if (board) return void addToBoard(board, table.replace('style="', `style="position: absolute; left: ${Math.round(at.x - S.index.boards[board].x)}px; top: ${Math.round(at.y - S.index.boards[board].y)}px; `).replace("width: 100%", `width: ${Math.min(S.index.boards[board].w - 80, wide * 160)}px`));
  const w = Math.min(1600, Math.max(480, wide * 170 + 48)), h = Math.min(4000, rows.length * 40 + 60);
  const spot = over ? freeSpot(S.index, S.page, w, h) : at;
  addBoard({ x: spot.x, y: spot.y, w, h }, { title: "表格", html: blankBoard("表格", w, h, `\n${table}\n`) });
}
/** @param {File[]} files @param {{ x: number, y: number }} at @param {boolean} [into] the picture chosen gives way to it */
export async function dropFiles(files, at, into = false) {
  let x = at.x;
  for (const file of files) {
    try {
      if (/\.html?$/i.test(file.name)) { const text = await file.text(), name = isBoard(file.name) ? file.name.replace(/[^\w.\u4e00-\u9fff-]+/g, "-") : "Board.dc.html"; const size = sizeOf(text); addBoard({ x, y: at.y, ...size }, { title: /<title>([^<]+)/i.exec(text)?.[1] ?? name.replace(/(\.dc)?\.html?$/i, ""), html: text }); x += size.w + 80; continue; }
      if (/\.(tsv|csv|txt)$/i.test(file.name)) { const text = await file.text(); if (/\.txt$/i.test(file.name)) addNote({ x, y: at.y, ...paper(420), text: text.slice(0, 4000), fill: "orange" }); else putTable(text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map(row => /\.csv$/i.test(file.name) ? csv(row) : row.split("\t")), { x, y: at.y }); continue; }
      if (!/^(image|video)\//.test(file.type)) { toast(`${file.name} 这种文件放不上来`); continue; }
      const path = await net.upload(file, file.name || `图片.${file.type.slice(6)}`), video = file.type.startsWith("video/"), size = await natural(path, video);
      const { board, els } = S.sel, picked = into && board && els.length === 1 ? elOf(board, els[0]) : null;
      if (picked && picked.localName === (video ? "video" : "img")) { attribute("src", relative(board ?? "", path)); continue; }
      const one = into && S.sel.notes.size === 1 ? [...S.sel.notes][0] : null;
      if (one && ["image", "video"].includes(S.index.notes[one]?.kind ?? "")) { commit("换图", { index: draft => { draft.notes[one].src = path; draft.notes[one].kind = video ? "video" : "image"; } }); continue; }
      const on = boardAt(x, at.y), most = on ? S.index.boards[on].w * 0.6 : 960, k = Math.min(1, most / size.w), w = Math.round(size.w * k), h = Math.round(size.h * k);
      if (on && !video) addToBoard(on, `<img src="${relative(on, path)}" alt="" style="position: absolute; left: ${Math.round(x - S.index.boards[on].x)}px; top: ${Math.round(at.y - S.index.boards[on].y)}px; width: ${w}px; height: ${h}px">`);
      else addNote({ kind: video ? "video" : "image", src: path, name: file.name, x, y: at.y, w, h });
      x += w + 40;
    } catch (error) { toast(`${file.name || "图片"} 没有放上来：${/** @type {Error} */ (error).message}`); }
  }
}
const relative = (/** @type {string} */ board, /** @type {string} */ path) => "../".repeat(board.split("/").length - 1) + path;
const csv = (/** @type {string} */ row) => { const out = []; let cell = "", inside = false; for (let i = 0; i < row.length; i++) { const c = row[i]; if (inside) { if (c === '"' && row[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') inside = false; else cell += c; } else if (c === '"') inside = true; else if (c === ",") { out.push(cell); cell = ""; } else cell += c; } return [...out, cell]; };
const natural = (/** @type {string} */ path, /** @type {boolean} */ video) => new Promise(done => { const el = document.createElement(video ? "video" : "img"); const end = () => done({ w: /** @type {any} */ (el).naturalWidth || /** @type {any} */ (el).videoWidth || 400, h: /** @type {any} */ (el).naturalHeight || /** @type {any} */ (el).videoHeight || 300 }); el.addEventListener("load", end); el.addEventListener("loadedmetadata", end); el.addEventListener("error", end); el.src = net.files("") + path; });
function sizeOf(/** @type {string} */ text) { const said = previewSize(text); return { w: said?.width ?? 1280, h: said?.height ?? 800 }; }

// ---------------------------------------------------------------------------------------------------------------------

const LOOK = ["font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-align", "color", "background", "background-color", "background-image", "border", "border-top", "border-right", "border-bottom", "border-left", "border-radius", "box-shadow", "opacity", "padding", "gap", "filter"];
export function copyLook() {
  const { board, els } = S.sel, el = board ? elOf(board, els[0]) : null;
  if (!el) { const id = [...S.sel.notes][0], note = S.index.notes[id]; if (note) { look = { note: JSON.stringify(Object.fromEntries(["color", "fill", "size", "bold", "italic", "weight", "css"].flatMap(key => note[key] !== undefined ? [[key, note[key]]] : []))) }; toast("样子记下了"); } return; }
  look = Object.fromEntries(LOOK.map(prop => [prop, el.style.getPropertyValue(prop)]).filter(([, value]) => value));
  toast("样子记下了");
}
export const canLook = () => !!look;
export function pasteLook() {
  if (!look) return;
  if (look.note) return void commit("贴样子", { index: draft => { for (const id of S.sel.notes) Object.assign(draft.notes[id], JSON.parse(/** @type {any} */ (look).note)); } });
  if (S.sel.els.length) style(look, "贴样子");
}

/** A picture is made of what the folder has: without what was just written it is not to be called done. @param {string[]} [files] these boards, else all of them */
async function saved(files) {
  if (await flush() || !(files ? files.some(file => onItsWay(file)) : onItsWay())) return true;
  toast("刚才改的还没存上，等存上了再做");
  return false;
}
/** Copies for elsewhere: a picture, a drawing that can be made larger, or the text. @param {"png" | "svg" | "html"} how */
export async function copyAs(how) {
  const { board, els } = S.sel, file = board ?? [...S.sel.boards][0];
  if (!file) return;
  if (how === "html") { const said = board && els.length ? els.map(mark => { const at = owner(board, mark); return outer(textOf(at.file), at.id); }).join("\n") : textOf(file); return copyWords(said, "HTML 已复制"); }
  if (how === "svg") {
    // A drawing that fills its board is the board's ground: with the board chosen, that one is meant.
    const el = board && els.length === 1 ? elOf(board, els[0]) : null, large = docOf(file)?.querySelector("svg"), svg = el ? el.localName === "svg" ? el : el.querySelector("svg") : large && large.getBoundingClientRect().width * large.getBoundingClientRect().height > S.index.boards[file].w * S.index.boards[file].h / 2 ? large : null;
    if (!svg) return toast(el ? "这一件不是图形，没有 SVG" : "这一块不是一张图形，没有 SVG");
    const copyOf = /** @type {Element} */ (svg.cloneNode(true)); copyOf.setAttribute("xmlns", "http://www.w3.org/2000/svg"); for (const one of [copyOf, ...copyOf.querySelectorAll("*")]) one.removeAttribute("data-cv");
    return copyWords(copyOf.outerHTML, "SVG 已复制");
  }
  if (!await saved([file])) return;
  try { await navigator.clipboard.write([new ClipboardItem({ "image/png": net.picture({ format: "png", files: [file], el: board && els.length === 1 ? els[0] : undefined, scale: 2 }).then(made => made.blob) })]); toast("图片已复制"); }
  catch (error) {
    // Refused where the page is shown inside another program: a picture has no second way there.
    if (/** @type {Error} */ (error).name === "NotAllowedError") toast("这里不让复制图片", { label: "存成图片", run: () => void save({ format: "png", files: [file], el: board && els.length === 1 ? els[0] : undefined }) });
    else toast(`没有复制上：${/** @type {Error} */ (error).message}`);
  }
}
/** Made by the service, kept beside the canvas, and given to the browser to save: it never says whether it did, and a page shown inside another program often may not. @param {any} ask */
export async function save(ask) {
  if (!await saved(ask.files)) return;
  toast(ask.format === "pdf" ? "在做 PDF" : ask.format === "zip" ? "在打包" : "在画图", null, 60_000);
  try {
    const { blob, name, kept } = await net.picture({ page: S.page ?? S.index.pages[0]?.id, keep: true, ...ask }), url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
    if (kept) toast(`存好了：${kept}`, { label: "看它在哪", run: () => void net.where(kept).catch(error => toast(error.message, null, 60_000)) }, 15_000, "said");
    else toast(`交给浏览器去存了：${name}。没看到文件，就在浏览器里打开 ${location.origin} 再存`, null, 20_000);
  } catch (error) { toast(`没有做出来：${/** @type {Error} */ (error).message}`); }
}
