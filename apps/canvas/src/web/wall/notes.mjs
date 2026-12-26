// What lies loose on the wall: titles, stickers, shapes, lines, pictures, areas. Each is one entry of `notes` in the index.
import { noteBox, noteSize, safePath } from "../../board/format.mjs";
import { S, on, shownBoards, shownNotes } from "../base/store.mjs";
import { net } from "../base/net.mjs";
import { h } from "../base/ui.mjs";

export const INKS = /** @type {Record<string, [string, string]>} */ ({ gray: ["#5f646d", "#e6e7ea"], red: ["#c0332f", "#fadcda"], orange: ["#b85a10", "#fce3cc"], green: ["#1c7a45", "#d3efdd"], teal: ["#0f7480", "#cfecef"], blue: ["#1f5fcf", "#d8e5fb"], purple: ["#6d3fc4", "#e6dcf8"], pink: ["#b83280", "#f9dbea"] });
/** What a person would call it. */
export const KINDS = /** @type {Record<string, string>} */ ({ title1: "墙上的标题", sticky: "便签", rect: "方框", oval: "圆", line: "线", arrow: "箭头", pen: "手画", image: "图片", video: "视频", section: "一片", link: "链接" });
export const kindOf = (/** @type {any} */ note) => note.kind === "title1" ? "title1" : note.text !== undefined || !note.kind ? "sticky" : note.kind;
/** @type {Map<string, HTMLElement>} */
const boxes = new Map();
/** @type {HTMLElement} */ let world;
export function startNotes(/** @type {HTMLElement} */ worldEl) { world = worldEl; on("index", draw); on("page", draw); on("camera", () => raise()); }
/** Drawn anew from the index, whatever a pull that was given up left of it. @param {string} id */
export const anew = id => { delete boxes.get(id)?.dataset.key; };
export const noteEl = (/** @type {string} */ id) => boxes.get(id) ?? null;

export function draw() {
  const here = new Set(shownNotes());
  for (const [id, box] of boxes) if (!here.has(id)) { boxes.delete(id); box.remove(); }
  let z = 1000;
  for (const id of here) {
    const note = S.index.notes[id], key = JSON.stringify(note);
    let box = boxes.get(id);
    if (!box) { box = h("div"); boxes.set(id, box); world.append(box); }
    box.style.zIndex = kindOf(note) === "section" ? "0" : String(note.behind ? 0 : z++);
    if (box.dataset.key === key || S.writing?.kind === "note" && S.writing.id === id) continue;
    box.dataset.key = key; box.dataset.note = id;
    paint(box, note);
  }
  raise(true);
}
/** Narrower than this on the screen, a board is called by its number alone, which stands in its corner. */
export const SLIM = 100;
/** The titles on the wall as they stand on the screen, without asking the page again. @returns {Array<{ box: HTMLElement, id: string, x: number, y: number, w: number, h: number, tall: number }>} */
export const titles = () => [...boxes].flatMap(([id, box]) => { const note = S.index.notes[id], z = S.cam.z; return note?.kind === "title1" && !note.rotate ? [{ box, id, x: S.cam.x + note.x * z, y: S.cam.y + (note.y - (raised.get(id) ?? 0)) * z, w: Number(box.dataset.wide) * z, h: Number(box.dataset.tall) * z, tall: Number(box.dataset.tall) * z / 1.25 }] : []; });
/** How far a title stands above its place: the names over the boards keep their size when the wall is small, and need the room. @type {Map<string, number>} */
const raised = new Map();
let seenAt = 0;
function raise(again = false) {
  if (!again && seenAt === S.cam.z) return;
  seenAt = S.cam.z;
  const boards = shownBoards().map(file => S.index.boards[file]);
  for (const [id, box] of boxes) {
    const note = S.index.notes[id];
    if (note?.kind !== "title1") continue;
    if (again || !box.dataset.tall) { box.dataset.tall = String(box.offsetHeight); box.dataset.wide = String(box.offsetWidth); }
    const foot = note.y + Number(box.dataset.tall), over = boards.filter(one => one.x < note.x + Number(box.dataset.wide) && one.x + one.w > note.x);
    const below = Math.min(...over.map(one => one.y).filter(y => y >= foot - 8)), above = Math.max(...over.map(one => one.y + one.h).filter(y => y <= note.y));
    // Where the names have gone into the boards there is no need.
    const need = over.some(one => one.y === below && one.w * S.cam.z < SLIM) ? 0 : 32 / S.cam.z, up = Math.max(0, Math.min(foot + need - below, note.y - above));
    if (up === (raised.get(id) ?? 0)) continue;
    raised.set(id, up); box.style.marginTop = up ? `${-up}px` : "";
  }
}
/** Its real size on the wall: titles are as wide as their words. `seen`: where it is shown, which for a title may be above its place. @param {string} id */
export function areaOf(id, seen = true) {
  const note = S.index.notes[id], box = noteBox(note), el = boxes.get(id);
  if (note.kind === "title1" && el) return { x: note.x, y: note.y - (seen ? raised.get(id) ?? 0 : 0), w: el.offsetWidth, h: el.offsetHeight };
  if (note.kind === "link") return { ...box, h: note.h ? note.h + 44 : box.h };
  if (note.h === undefined && el) return { ...box, h: el.offsetHeight };
  return box;
}
function paint(/** @type {HTMLElement} */ box, /** @type {any} */ note) {
  const kind = kindOf(note), size = noteBox(note), ink = INKS[note.color];
  box.className = `note ${kind}`; const over = box.style.zIndex; box.removeAttribute("style"); raised.delete(box.dataset.note ?? ""); box.style.zIndex = over || "1";
  Object.assign(box.style, { left: `${note.x}px`, top: `${note.y}px`, transform: note.rotate ? `rotate(${note.rotate}deg)` : "" });
  if (ink) box.style.setProperty("--n-ink", dark() && (kind === "title1" || kind === "section") ? ink[1] : ink[0]);
  if (kind === "title1") {
    box.textContent = note.text ?? "";
    let pt = noteSize(note);
    Object.assign(box.style, { fontSize: `${pt}px`, fontWeight: note.bold === false ? "400" : "700", fontStyle: note.italic ? "italic" : "" });
    // One line that shrinks to the width it was given.
    if (note.maxW && box.scrollWidth > note.maxW) { pt = Math.max(12, Math.floor(pt * note.maxW / box.scrollWidth)); box.style.fontSize = `${pt}px`; }
    return;
  }
  if (kind === "sticky") {
    const fill = INKS[note.fill];
    box.textContent = note.text ?? "";
    Object.assign(box.style, { width: `${size.w}px`, minHeight: `${note.h ?? 0}px`, maxHeight: note.h ? `${note.h}px` : "", fontSize: `${noteSize(note)}px`, fontWeight: note.bold ? "700" : "", fontStyle: note.italic ? "italic" : "" });
    if (fill) box.style.setProperty("--n-fill", fill[1]);
    if (ink) box.style.color = ink[0];
    return;
  }
  Object.assign(box.style, { width: `${size.w}px`, height: `${size.h}px` });
  box.textContent = "";
  const color = ink?.[0] ?? "#5f646d";
  if (kind === "section") return;
  if (kind === "image" || kind === "video") { const media = h(kind === "video" ? "video" : "img", { src: sourceOf(note.src), alt: note.alt ?? "", ...kind === "video" ? { muted: true, controls: false } : {}, draggable: false }); if (note.css && typeof note.css === "object") Object.assign(media.style, note.css); box.append(media); return; }
  if (kind === "link") { const href = String(note.href ?? ""); box.append(h("b", { style: { fontSize: `${Math.max(16, size.h / 16)}px` } }, note.title ?? note.name ?? href.replace(/^https?:\/\//, "").slice(0, 80)), h("span", { style: { fontSize: `${Math.max(14, size.h / 22)}px`, color: "var(--dim)" } }, href)); return; }
  const css = note.css && typeof note.css === "object" ? note.css : {};
  if (kind === "rect" || kind === "oval") { Object.assign(box.style, { background: "transparent", border: `${note.weight ?? 3}px solid ${color}`, borderRadius: kind === "oval" ? "50%" : `${note.radius ?? 0}px` }, css); return; }
  box.innerHTML = `<svg viewBox="0 0 ${Number(size.w) || 1} ${Number(size.h) || 1}" preserveAspectRatio="none">${lineSvg(note, size, css.stroke ?? color)}</svg>`;
}
const dark = () => matchMedia("(prefers-color-scheme: dark)").matches;
const sourceOf = (/** @type {unknown} */ src) => typeof src === "string" && safePath(src) ? net.files("") + src.split("/").map(encodeURIComponent).join("/") : "";
/** A line, an arrow or a drawn stroke, in its own box. `from`: the corner it starts in. @param {any} note @param {{ w: number, h: number }} size @param {string} color */
export function lineSvg(note, size, color) {
  const weight = Number(note.weight) || 3, ink = String(color).replace(/[^\w#(),.% -]/g, "");
  if (note.kind === "pen") { const d = `${note.d ?? ""} ${note.d1 ?? ""}`.trim(); return /^[MLC0-9. -]*$/.test(d) ? `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` : ""; }
  const { a, b } = ends(note, size), turn = Math.atan2(b.y - a.y, b.x - a.x), head = Math.max(12, weight * 4.5);
  const wing = (/** @type {number} */ by) => `${b.x - head * Math.cos(turn + by)} ${b.y - head * Math.sin(turn + by)}`;
  return `<path d="M${a.x} ${a.y} L${b.x} ${b.y}${note.kind === "arrow" ? ` M${wing(0.5)} L${b.x} ${b.y} L${wing(-0.5)}` : ""}" fill="none" stroke="${ink}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round"/>`;
}
/** @param {any} note @param {{ w: number, h: number }} size */
export function ends(note, size) {
  const from = String(note.from ?? "tl"), left = from.includes("l"), top = from.includes("t");
  return { a: { x: left ? 0 : size.w, y: top ? 0 : size.h }, b: { x: left ? size.w : 0, y: top ? size.h : 0 } };
}
export function newId(prefix = "n") { let id; do id = `${prefix}${Math.random().toString(36).slice(2, 8)}`; while (S.index.notes[id]); return id; }
