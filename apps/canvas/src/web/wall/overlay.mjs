// What stands over the wall and does not grow with it: the boards' names, the frame round what is chosen, the marks of what was said, the lines that help
// to put things straight.
import { PAPER, foundIn, nameOf, numbers, numbered, overlap, ringNow, stands } from "../../board/format.mjs";
import { S, commit, on, pageId, shownBoards, shownNotes } from "../base/store.mjs";
import { differences } from "../../board/differ.mjs";
import { seen, stageBox, toStage, wasSeen } from "./camera.mjs";
import { boxOf, docOf, elOf, elsOf } from "./frames.mjs";
import { SLIM, areaOf, kindOf, titles } from "./notes.mjs";
import { h, iconButton } from "../base/ui.mjs";
import { bounds } from "../../board/format.mjs";

/** @type {HTMLElement} */ let over;
/** @type {HTMLElement} */ let names;
/** @type {HTMLElement} */ let picks;
/** @type {HTMLElement} */ let helps;
/** @type {HTMLElement} */ let pins;
/** @type {HTMLElement} */ let rings;
let asked = 0;
/** Under the pointer, not chosen. @type {null | { board: string, mark: string } | { note: string } | { file: string }} */
let hover = null;
/** @typedef {import("../../board/format.mjs").Box} Area */
/** @type {Map<string, HTMLElement>} */
const nameBoxes = new Map();
const acts = { play: (/** @type {string} */ _file) => {}, open: (/** @type {string} */ _file) => {}, take: (/** @type {HTMLElement} */ _at, /** @type {string} */ _file) => {}, draft: (/** @type {string} */ _key) => {}, pin: (/** @type {number} */ _id) => {} };
export const whenPressed = (/** @type {Partial<typeof acts>} */ given) => Object.assign(acts, given);

export function startOverlay(/** @type {HTMLElement} */ stage) {
  names = h("div"); picks = h("div"); helps = h("div"); rings = h("div"); pins = h("div");
  over = h("div.over", null, names, picks, helps, rings, pins);
  stage.append(over);
  for (const what of ["camera", "index", "select", "select-moved", "page", "drawn", "side", "hover", "fresh", "texts", "live", "said"]) on(what, soon);
}
export const soon = () => { asked ||= requestAnimationFrame(() => { asked = 0; drawNames(); drawPicks(); drawRing(); drawPins(); }); };
export function setHover(/** @type {typeof hover} */ next) { if (JSON.stringify(next) === JSON.stringify(hover)) return; hover = next; soon(); }
export const hovered = () => hover;

/** From here on the wall is a map: what is written on it keeps to its size or shrinks, and two may want one place. */
const FAR = 0.2;
/** The names of areas that have none. @type {Set<string>} */ const crowded = new Set();
/** Those that may be wider than their area, with nothing beside them. @type {Set<string>} */ const roomy = new Set();
const wide = (/** @type {string} */ text, /** @type {number} */ size) => [...text].reduce((sum, one) => sum + (one > "⺀" ? size : size * 0.6), 0);
/** Far off, the smaller of two that want one place is not drawn, nor what is too small to be seen as words. Answers what has a place. */
function roomForWords() {
  const z = S.cam.z, all = titles(), taken = /** @type {Array<{ x: number, y: number, w: number, h: number }>} */ ([]);
  crowded.clear(); roomy.clear();
  const place = (/** @type {{ x: number, y: number, w: number, h: number }} */ box, stays = false) => { if (!stays && taken.some(one => overlap(one, box))) return false; taken.push(box); return true; };
  const chosen = (/** @type {string} */ id) => S.sel.notes.has(id) || S.writing?.id === id, title = (/** @type {typeof all[number]} */ one) => one.box.classList.toggle("crowded", z < FAR && !(chosen(one.id) ? place(one, true) : one.tall >= 4 && place(one)));
  if (z >= FAR) { all.forEach(title); return taken; }
  all.sort((a, b) => b.tall - a.tall);
  for (const one of all) if (one.tall >= 10) title(one);
  const areas = shownNotes().filter(id => kindOf(S.index.notes[id]) === "section" && S.index.notes[id].name).map(id => ({ id, .../** @type {any} */ (S.index.notes[id]) })).sort((a, b) => (b.w ?? 0) * (b.h ?? 0) - (a.w ?? 0) * (a.h ?? 0));
  for (const { id, x, y, w = 100, name } of areas) { const spot = toStage(x, y), all = wide(name, 15) + 8, box = { x: spot.x, y: spot.y - 21, w: all, h: 20 }; if (place(box)) roomy.add(id); else if (!place({ ...box, w: Math.min(all, Math.max(30, w * z)) }, chosen(id))) crowded.add(id); }
  for (const one of all) if (one.tall < 10) title(one);
  return taken;
}
function drawNames() {
  const here = shownBoards(), many = numbers(S.index), at = stageBox(), z = S.cam.z, taken = roomForWords();
  const wanted = new Set(here);
  for (const [file, box] of nameBoxes) if (file[0] !== ":" && !wanted.has(file)) { box.remove(); nameBoxes.delete(file); }
  for (const file of here) {
    const board = S.index.boards[file], spot = toStage(board.x, board.y), w = board.w * z;
    let box = nameBoxes.get(file);
    const out = spot.x > at.width + 40 || spot.x + w < -40 || spot.y > at.height + 60 || spot.y + board.h * z < -60;
    if (out || (board.frameless || w < 24 || w < SLIM && taken.some(one => overlap(one, { x: spot.x, y: spot.y, w: 24, h: 16 }))) && !S.sel.boards.has(file) && !S.fresh.has(file)) { if (box) box.hidden = true; continue; }
    if (!box) { box = makeName(file); nameBoxes.set(file, box); names.append(box); }
    box.hidden = false;
    if (box.dataset.typing) { box.classList.remove("chip"); box.style.transform = `translate(${spot.x}px, ${spot.y - 30}px)`; continue; }
    // Far off it is the number alone, in the board's own corner.
    const title = nameOf(S.index, file), n = many.get(file), chip = w < SLIM || z < FAR && taken.some(one => overlap(one, { x: spot.x, y: spot.y - 24, w, h: 18 })), label = chip ? String(n) : numbered(n, title), what = /** @type {HTMLElement} */ (box.querySelector(".what"));
    if (what.textContent !== label) what.textContent = label;
    box.classList.toggle("on", S.sel.boards.has(file)); box.classList.toggle("fresh", S.fresh.has(file)); box.classList.toggle("slim", w < 130); box.classList.toggle("chip", chip); box.classList.toggle("tiny", w < 40); box.classList.toggle("stay", S.live.has(file));
    /** @type {HTMLElement} */ (box.querySelector(".go")).hidden = !board.is_interactive;
    box.style.transform = `translate(${spot.x}px, ${chip ? spot.y : spot.y - 30}px)`; box.style.width = chip ? "" : `${Math.max(w, 24)}px`;
  }
  for (const id of shownNotes()) {
    const note = S.index.notes[id], key = `:${id}`;
    if (kindOf(note) !== "section") { nameBoxes.get(key)?.remove(); nameBoxes.delete(key); continue; }
    wanted.add(key);
    let box = nameBoxes.get(key);
    if (!box) { box = h("div.sect", { data: { section: id } }); nameBoxes.set(key, box); names.append(box); }
    const spot = toStage(note.x, note.y); box.hidden = crowded.has(id); box.classList.toggle("far", z < FAR);
    if (box.textContent !== String(note.name ?? "")) box.textContent = note.name ?? "";
    box.style.transform = `translate(${spot.x}px, ${spot.y - (z < FAR ? 22 : 32)}px)`; box.style.maxWidth = roomy.has(id) ? "" : `${Math.max(30, (note.w ?? 100) * z) + (z < FAR ? 8 : 0)}px`;
  }
  for (const [key, box] of nameBoxes) if (key[0] === ":" && !wanted.has(key)) { box.remove(); nameBoxes.delete(key); }
}
function makeName(/** @type {string} */ file) {
  return h("div.name", { data: { file } }, h("span.what"),
    iconButton("play", "在这里用", () => acts.play(file), { size: 15, class: "go" }),
    iconButton("expand", "放大看这一块", () => acts.open(file), { size: 15 }),
    iconButton("download", "存成图片、PDF 或网页", (/** @type {Event} */ event) => acts.take(/** @type {HTMLElement} */ (event.currentTarget), file), { size: 15 }));
}
/** @param {string} file */
export function rename(file) {
  const box = nameBoxes.get(file);
  if (!box || S.index.boards[file]?.locked) return;
  const what = /** @type {HTMLElement} */ (box.querySelector(".what")), field = h("input", { type: "text", value: S.index.boards[file].title ?? nameOf(S.index, file), "aria-label": "这一块叫什么" });
  let over_ = false;
  const end = (/** @type {boolean} */ keep) => { if (over_) return; over_ = true; delete box.dataset.typing; const title = field.value.trim(); field.replaceWith(what); if (keep && title) commit("改名", { index: draft => { if (draft.boards[file]) draft.boards[file].title = title; } }); soon(); };
  field.addEventListener("keydown", (/** @type {KeyboardEvent} */ event) => { event.stopPropagation(); if (event.isComposing) return; if (event.key === "Enter") end(true); else if (event.key === "Escape") end(false); });
  field.addEventListener("blur", () => end(true));
  box.dataset.typing = "1"; what.replaceWith(field); field.focus(); field.select();
}

// ---------------------------------------------------------------------------------------------------------------------

const CORNERS = /** @type {const} */ ([["nw", 0, 0], ["n", 50, 0], ["ne", 100, 0], ["e", 100, 50], ["se", 100, 100], ["s", 50, 100], ["sw", 0, 100], ["w", 0, 50]]);
const CURSOR = /** @type {Record<string, string>} */ ({ nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" });
/** @param {{ x: number, y: number, w: number, h: number }} area on the wall @param {string} [look] */
function frameOf(area, look = "") {
  const at = toStage(area.x, area.y);
  return h(`div.pick${look}`, { style: { transform: `translate(${at.x}px, ${at.y}px)`, width: `${area.w * S.cam.z}px`, height: `${area.h * S.cam.z}px` } });
}
/** Where each chosen thing stands. */
export function chosen() {
  const out = /** @type {Array<{ kind: "board" | "note" | "el", id: string, area: { x: number, y: number, w: number, h: number }, locked: boolean }>} */ ([]);
  for (const file of S.sel.boards) if (S.index.boards[file]) out.push({ kind: "board", id: file, area: S.index.boards[file], locked: !!S.index.boards[file].locked });
  for (const id of S.sel.notes) if (S.index.notes[id]) out.push({ kind: "note", id, area: areaOf(id), locked: !!S.index.notes[id].locked });
  if (S.sel.board && S.index.boards[S.sel.board]) for (const mark of S.sel.els) { const el = elOf(S.sel.board, mark); if (el) out.push({ kind: "el", id: mark, area: boxOf(S.sel.board, el), locked: el.hasAttribute("data-locked") }); }
  return out;
}
/** What an agent changed on a board since it was looked at. @type {Map<string, { from: string, text: string, ids: string[] }>} */ const newer = new Map();
function drawNewer() {
  const eye = seen();
  for (const file of S.fresh) {
    const board = S.index.boards[file], from = S.before.get(file), text = S.files.get(file)?.text;
    if (!board || text === undefined || !shownBoards().includes(file) || !overlap(board, eye)) continue;
    let known = newer.get(file);
    if (from !== undefined && (known?.from !== from || known.text !== text)) newer.set(file, known = { from, text, ids: [...new Set(differences(from, text).flatMap(one => one.now?.id ?? []))] });
    if (board.w * S.cam.z >= 260 && !S.looked.has(file)) S.looked.set(file, Date.now());
    // From far off, or drawn anew: the board. Else each thing that is not as it was.
    const whole = from === undefined || !known || !known.ids.length || known.ids.length > 24 || board.w * S.cam.z < 260, areas = whole ? [board] : (known?.ids ?? []).flatMap(id => { const el = elOf(file, id); return el ? [boxOf(file, el)] : []; });
    for (const area of areas) picks.append(frameOf(area, ".newer"));
  }
}
function drawPicks() {
  picks.textContent = "";
  const was = wasSeen(); if (was) { const box = frameOf(was, ".stood"); box.append(h("b", null, "刚才在这里")); picks.append(box); }
  drawNewer();
  // Words being written: a frame round them, or it looks as if nothing came of the double-click.
  if (S.writing) { const el = S.writing.kind === "el" && S.writing.board ? elOf(S.writing.board, S.writing.id) : null; if (el && S.writing.board) picks.append(frameOf(boxOf(S.writing.board, el), ".typing")); return; }
  const all = chosen();
  if (hover && S.tool !== "hand") {
    if ("mark" in hover) { const el = elOf(hover.board, hover.mark); if (el && !(S.sel.board === hover.board && S.sel.els.includes(hover.mark))) picks.append(frameOf(boxOf(hover.board, el), ".hover")); }
    else if ("note" in hover) { if (S.index.notes[hover.note] && !S.sel.notes.has(hover.note)) picks.append(frameOf(areaOf(hover.note), ".hover")); }
    else if (S.index.boards[hover.file] && !S.sel.boards.has(hover.file)) picks.append(frameOf(S.index.boards[hover.file], ".hover"));
  }
  const showSize = all.length === 1;
  for (const one of all) {
    if (one.kind === "el" && S.sel.board) for (const more of elsOf(S.sel.board, one.id).slice(1)) picks.append(frameOf(boxOf(S.sel.board, more), ".also"));
    const box = frameOf(one.area, `${one.kind === "board" ? ".board-pick" : ""}${one.locked ? ".locked" : ""}`);
    if (showSize) {
      const kind = one.kind === "note" ? kindOf(S.index.notes[one.id]) : "", w = one.area.w * S.cam.z, tall = one.area.h * S.cam.z;
      if (!one.locked && S.tool === "select" && kind !== "title1") for (const [corner, x, y] of CORNERS) {
        if ((w < 24 || tall < 24) && corner !== "se" || (w < 60 && (corner === "n" || corner === "s")) || (tall < 60 && (corner === "e" || corner === "w")) || kind === "sticky" && corner.length === 2 && corner !== "se") continue;
        box.append(h("div.grip", { data: { grip: corner }, style: { left: `${x}%`, top: `${y}%`, cursor: CURSOR[corner] } }));
      }
      if (!one.locked && (one.kind === "note" && !["title1", "sticky", "section", "link"].includes(kind))) box.append(h("div.turn", { data: { grip: "turn" }, title: "转" }));
      if (w > 40) box.append(h(one.kind === "board" && S.cam.z < 0.5 ? "div.size.in" : "div.size", null, `${Math.round(one.area.w)} × ${Math.round(one.area.h)}`));
    }
    picks.append(box);
  }
  if (all.length > 1) { const area = bounds(all.map(one => one.area)); if (area) picks.append(frameOf(area, ".also")); }
  for (const file of shownBoards()) layGuides(file);
}
/** Columns and rows a board is laid out on, when it says so. */
function layGuides(/** @type {string} */ file) {
  const board = S.index.boards[file];
  if (Object.hasOwn(PAPER, String(board.print))) { const sheet = board.w * PAPER[board.print].ratio, from = toStage(board.x, board.y); for (let y = sheet; y < board.h - 1; y += sheet) picks.append(h("div.cut", { style: { left: `${from.x}px`, top: `${from.y + y * S.cam.z}px`, width: `${board.w * S.cam.z}px` } })); }
  if (!Array.isArray(board.guides)) return;
  const at = toStage(board.x, board.y), z = S.cam.z, box = h("div.lay", { style: { left: `${at.x}px`, top: `${at.y}px`, width: `${board.w * z}px`, height: `${board.h * z}px` } });
  for (const guide of board.guides.slice(0, 6)) {
    if (guide?.hidden) continue;
    const color = typeof guide.color === "string" && /^[#\w(),.% /-]+$/.test(guide.color) ? guide.color : "rgb(255 0 0 / 10%)";
    if (guide.kind === "grid") { const step = Math.max(2, Number(guide.size) || 8) * z; if (step >= 4) box.append(h("i", { style: { inset: "0", backgroundImage: `linear-gradient(${color} 1px, transparent 1px), linear-gradient(90deg, ${color} 1px, transparent 1px)`, backgroundSize: `${step}px ${step}px` } })); continue; }
    const across = guide.kind !== "rows", full = across ? board.w : board.h, margin = Number(guide.margin) || 0, gutter = Number(guide.gutter ?? (across ? 24 : 8)) || 0, size = Number(guide.size) || (across ? 80 : 8), offset = Number(guide.offset) || 0;
    const count = typeof guide.count === "number" ? guide.count : Math.floor((full - offset * 2 + gutter) / (size + gutter)), stretch = !guide.align || guide.align === "stretch" ? typeof guide.count === "number" : false;
    const wide = stretch ? (full - margin * 2 - gutter * (count - 1)) / count : size, all = count * wide + (count - 1) * gutter;
    const start = stretch ? margin : guide.align === "center" ? (full - all) / 2 : guide.align === "end" ? full - offset - all : offset;
    for (let i = 0; i < Math.min(count, 200); i++) { const from = (start + i * (wide + gutter)) * z; box.append(h("i", { style: across ? { left: `${from}px`, width: `${wide * z}px`, top: "0", bottom: "0", background: color } : { top: `${from}px`, height: `${wide * z}px`, left: "0", right: "0", background: color } })); }
  }
  picks.append(box);
}
/** Lines that show what a thing lines up with, distances, the lasso, where something will drop. @param {HTMLElement[]} els */
export function help(...els) { helps.textContent = ""; helps.append(...els); }

// ---------------------------------------------------------------------------------------------------------------------

/** Where a word was said, now: by the element, or by its words when the board was drawn anew. @param {import("../../service/folder.mjs").Thread} thread */
export function placeOf(thread) {
  const ring = ringAt(thread);
  if (ring) return { x: ring.x + ring.w, y: ring.y };
  if (thread.note && S.index.notes[thread.note]) { const area = areaOf(thread.note); return { x: area.x + area.w, y: area.y }; }
  if (!thread.file) return thread.spot && (!thread.page || thread.page === pageId()) ? { x: thread.spot.x, y: thread.spot.y } : null;
  const board = S.index.boards[thread.file];
  if (!board) return null;
  const el = found(thread);
  if (el) {
    const area = boxOf(thread.file, el);
    // A line of words: the mark stands after them, not on them.
    if (thread.quote && area.h * S.cam.z < 60) { const words = el.ownerDocument.createRange(); words.selectNodeContents(el); const box = words.getBoundingClientRect(); return { x: Math.min(board.x + box.right, board.x + board.w) + 6 / S.cam.z, y: board.y + box.top + 13 / S.cam.z }; }
    return { x: Math.min(area.x + area.w * (thread.spot && el === elOf(thread.file, thread.el ?? "") ? thread.spot.x : 1), board.x + board.w), y: area.y + area.h * (thread.spot ? thread.spot.y : 0) };
  }
  return { x: board.x + board.w * (thread.el ? 1 : thread.spot?.x ?? 1), y: board.y + board.h * (thread.el ? 0 : thread.spot?.y ?? 0) };
}
/** @typedef {Pick<import("../../service/folder.mjs").Thread, "file" | "page" | "ring" | "things">} Drawn */
/** One thing of a ring, where it is now. @param {Drawn} thread @param {import("../../board/format.mjs").Ringed} thing @param {boolean} [sure] @returns {Area | null} */
function thingAt({ file }, thing, sure) {
  if (thing.file) return S.index.boards[thing.file] ?? null;
  if (thing.note) return S.index.notes[thing.note] ? areaOf(thing.note) : null;
  const el = file ? found({ ...thing, file }, sure) : null; return el && file ? boxOf(file, el) : null;
}
/** Where a ring that was drawn round something is now. `guess`: nothing there says what was ringed any more. @param {Drawn} thread @returns {Area & { guess?: boolean } | null} */
export function ringAt(thread) {
  const board = thread.file ? S.index.boards[thread.file] : { x: 0, y: 0 };
  if (!thread.ring || !board || !thread.file && thread.page && thread.page !== pageId()) return null;
  // A board and a note are counted from their corner, however high the note is drawn.
  let guess = false; const now = ringNow(thread.ring, thread.things, (thing, sure) => { guess = !sure; const at = stands(S.index, thing) ?? thingAt(thread, thing, sure); return at && { x: at.x - board.x, y: at.y - board.y }; }) ?? thread.ring;
  return { ...now, x: now.x + board.x, y: now.y + board.y, guess };
}
/** Where words that were begun wait now: they go along with what they are about, as what was said does. Where a thing stood then, an older program did not keep. @param {any} begun @returns {Area | null} */
export function begunAt({ file, note, section, x, y, ring, said }) {
  const own = note ?? section, area = own ? S.index.notes[own] && areaOf(own) : file ? S.index.boards[file] : { x: 0, y: 0 }, size = { w: ring?.w ?? 0, h: ring?.h ?? 0 };
  return area ? !own && said?.length ? ringAt({ file, ring: { x, y, ...size }, things: said.filter((/** @type {any} */ thing) => thing.x !== undefined) }) : { x: area.x + x, y: area.y + y, ...size } : null;
}
/** And what of it is still there. @param {Drawn} thread @returns {{ area: Area & { guess?: boolean }, things: Area[] } | null} */
export function ringOf(thread) { const area = ringAt(thread); return area && { area, things: (thread.things ?? []).flatMap(thing => thingAt(thread, thing) ?? []) }; }
/** The ring that is spoken of now. @type {null | (() => { area: Area & { guess?: boolean }, things: Area[] } | null)} */ let ringed = null;
export function setRing(/** @type {typeof ringed} */ next) { ringed = next; soon(); }
function drawRing() {
  rings.textContent = "";
  const now = ringed?.();
  if (now) rings.append(...now.things.map(area => frameOf(area, ".in-ring")), frameOf(now.area, now.area.guess ? ".ring.guess" : ".ring"));
}
/** What was found, as long as the board is as it was: it is asked for again with every step of the wall. @type {WeakMap<Document, Map<string, { text?: string, el: HTMLElement }>>} */ const known = new WeakMap();
/** @param {{ file: string | null, el?: string, tag?: string, quote?: string, nth?: number }} thread */
export function found(thread, sure = false) {
  const { file, el, tag, quote, nth } = thread, doc = file && (el || quote) ? docOf(file) : null, text = file ? S.files.get(file)?.text : undefined;
  if (!doc) return null;
  const all = known.get(doc) ?? new Map(), key = JSON.stringify([el, tag, quote, nth, sure]), had = all.get(key);
  if (had && had.text === text && had.el.isConnected) return had.el;
  const one = foundIn(doc, thread, sure); if (one) { all.set(key, { text, el: one }); known.set(doc, all); }
  return one;
}
let current = 0;
export function setPin(/** @type {number} */ id) { current = id; soon(); }
/** @type {Map<number, HTMLElement>} */ const pinBoxes = new Map(); /** @type {Map<string, HTMLElement>} */ const begunBoxes = new Map();
function drawPins() {
  const here = new Set(), page = new Set(shownBoards()), loose = new Set(shownNotes());
  if (S.showPins) for (const thread of S.threads) {
    if (thread.state === "done" && thread.id !== current) continue;
    if (thread.file ? !page.has(thread.file) : thread.note ? !loose.has(thread.note) : false) continue;
    const spot = placeOf(thread);
    if (!spot) continue;
    here.add(thread.id);
    let pin = pinBoxes.get(thread.id);
    if (!pin) { pin = h("button.pin", { type: "button", data: { pin: String(thread.id) }, onclick: () => acts.pin(thread.id) }); pinBoxes.set(thread.id, pin); pins.append(pin); }
    pin.textContent = String(thread.id); pin.title = thread.text; pin.setAttribute("aria-label", `第 ${thread.id} 条：${thread.text}`);
    pin.className = `pin${thread.state === "done" ? " done" : ""}${thread.id === current ? " on" : ""}${thread.state !== "done" && thread.told && (thread.replies.at(-1)?.by ?? thread.by) === "使用者" ? " busy" : ""}`;
    const at = toStage(spot.x, spot.y);
    pin.style.transform = `translate(${at.x - 4}px, ${at.y}px)`;
  }
  for (const [id, pin] of pinBoxes) if (!here.has(id)) { pin.remove(); pinBoxes.delete(id); }
  // Words begun and left: they wait where they were begun.
  const begun = new Set();
  if (S.showPins) for (const [key, place] of S.drafts) {
    const own = place.note ?? place.section, now = (own ? loose.has(own) : !place.file || page.has(place.file)) && begunAt(place);
    if (!now) continue;
    const at = toStage(now.x + now.w, now.y);
    begun.add(key); let pin = begunBoxes.get(key);
    if (!pin) { pin = h("button.pin.begun", { type: "button", title: "写了一半，还没说出去", "aria-label": "写了一半，还没说出去", onclick: () => acts.draft(key) }, "…"); begunBoxes.set(key, pin); pins.append(pin); }
    pin.style.transform = `translate(${at.x - 4}px, ${at.y}px)`;
  }
  for (const [key, pin] of begunBoxes) if (!begun.has(key)) { pin.remove(); begunBoxes.delete(key); }
}
export const pinBox = (/** @type {number} */ id) => pinBoxes.get(id)?.getBoundingClientRect() ?? null;
