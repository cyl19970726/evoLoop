// The mouse, the finger and the wheel on the wall: looking around, choosing, moving, changing size, drawing.
import { blankBoard, blankTable, bounds } from "../../board/format.mjs";
import { S, commit, emit, on, select, shownBoards, shownNotes } from "../base/store.mjs";
import { fit, fitBoard, moveTo, pan, stageBox, toStage, toWorld, zoomAt } from "./camera.mjs";
import { boxOf, docOf, elOf, hit, isGround, markOf, owner } from "./frames.mjs";
import { PLACE, addBoard, addNote, addToBoard, askInstead, chosenLoose, duplicate, free, putInto, reach, setWords, shift, shiftEls, style, textOf, workedOut, tallBy } from "../edit/edit.mjs";
import { escapeText, parse } from "../../board/parse.mjs";
import { outer } from "../../board/change.mjs";
import { refind } from "../../board/merge.mjs";
import { anew, areaOf, kindOf } from "./notes.mjs";
import { chosen, help, hovered, rename, setHover, setRing } from "./overlay.mjs";
import { areaIn, within } from "./ring.mjs";
import { canWrite, holder, stopWriting, writeEl, writeNote } from "../edit/typing.mjs";
import { clamp, closeMenu, h, writing } from "../base/ui.mjs";

/** @type {HTMLElement} */ let stage;
const acts = { say: (/** @type {any} */ _at) => {}, menu: (/** @type {PointerEvent | MouseEvent} */ _event) => {}, tool: (/** @type {string} */ _tool, /** @type {string} */ _shape) => {}, picture: (/** @type {any} */ _at) => {} };
export const whenPointed = (/** @type {Partial<typeof acts>} */ given) => Object.assign(acts, given);
let spaceDown = false;
export const holdSpace = (/** @type {boolean} */ to) => { spaceDown = to; look(); };
export const pointerAt = { x: 0, y: 0 };

/** The board under a point of the wall, the front one first. */
export function boardAt(/** @type {number} */ wx, /** @type {number} */ wy) { for (const file of [...shownBoards()].reverse()) { const at = S.index.boards[file]; if (wx >= at.x && wy >= at.y && wx <= at.x + at.w && wy <= at.y + at.h) return file; } return null; }
function noteAt(/** @type {number} */ wx, /** @type {number} */ wy, sections = false) {
  const pad = 5 / S.cam.z;
  for (const id of [...shownNotes()].reverse()) {
    const note = S.index.notes[id], kind = kindOf(note);
    if ((kind === "section") !== sections) continue;
    const area = areaOf(id), inside = wx >= area.x - pad && wy >= area.y - pad && wx <= area.x + area.w + pad && wy <= area.y + area.h + pad;
    if (!inside) continue;
    if (kind === "section") { const edge = 8 / S.cam.z; if (wx < area.x + edge || wy < area.y + edge || wx > area.x + area.w - edge || wy > area.y + area.h - edge) return id; continue; }
    // A line is met on the line, not in the box round it.
    if (kind === "line" || kind === "arrow") { const from = String(note.from ?? "tl"), x1 = from.includes("l") ? 0 : area.w, y1 = from.includes("t") ? 0 : area.h, dx = area.w - 2 * x1, dy = area.h - 2 * y1, px = wx - area.x - x1, py = wy - area.y - y1, t = clamp((px * dx + py * dy) / (dx * dx + dy * dy || 1), 0, 1); if (Math.hypot(px - dx * t, py - dy * t) > 8 / S.cam.z + (note.weight ?? 3)) continue; }
    return id;
  }
  return null;
}
/** Too far off to read: the board is one thing then. */
const small = (/** @type {{ w: number }} */ board) => S.cam.z < 0.2 && board.w * S.cam.z < 480;
/** A group is one thing until something in it is chosen. @param {string} file @param {HTMLElement} el @returns {HTMLElement} */
function grouped(file, el) {
  const inside = S.sel.board === file ? S.sel.els.map(mark => elOf(file, mark)) : [];
  let out = el;
  for (let up = /** @type {HTMLElement | null} */ (el.closest("[data-group]")); up; up = /** @type {HTMLElement | null} */ (up.parentElement?.closest("[data-group]") ?? null)) { const group = up; if (!inside.some(one => one && one !== group && group.contains(one))) out = group; }
  return out;
}
/** What a press here would mean. `deep`: the innermost, through every group. @returns {{ note?: string, section?: string, file?: string, el?: HTMLElement | null, x: number, y: number }} */
export function under(/** @type {number} */ sx, /** @type {number} */ sy, deep = false) {
  const { x, y } = toWorld(sx, sy), note = noteAt(x, y);
  if (note && !S.index.notes[note].behind) return { note, x, y };
  const file = boardAt(x, y);
  if (file) { const at = S.index.boards[file], el = small(at) ? null : hit(file, x - at.x, y - at.y); return { file, el: el && !isGround(file, el) ? deep ? el : grouped(file, el) : null, x, y }; }
  if (note) return { note, x, y };
  const section = noteAt(x, y, true);
  return section ? { section, x, y } : { x, y };
}

export function startPointer(/** @type {HTMLElement} */ stageEl) {
  stage = stageEl;
  stage.addEventListener("wheel", wheel, { passive: false });
  stage.addEventListener("pointerdown", down);
  stage.addEventListener("pointermove", move);
  stage.addEventListener("pointerleave", () => { clearTimeout(later); setHover(null); });
  stage.addEventListener("dblclick", twice);
  stage.addEventListener("contextmenu", event => { event.preventDefault(); if (writingAt(event)) return; const at = under(event.clientX, event.clientY); if (!at.note && !at.file && !at.section) at.section = areaRound(at) ?? undefined; chooseFor(at, event); acts.menu(event); });
  // Safari and the trackpad's pinch, where they come as gestures.
  let from = 1;
  stage.addEventListener("gesturestart", event => { event.preventDefault(); from = S.cam.z; }); stage.addEventListener("gesturechange", event => { event.preventDefault(); const pinch = /** @type {any} */ (event); zoomAt(pinch.clientX, pinch.clientY, from * pinch.scale); });
  on("tool", look); look();
}
const writingAt = (/** @type {Event} */ event) => event.target instanceof HTMLElement && !!event.target.closest("[contenteditable], .say, input, textarea");
function look() { stage.className = `stage${S.tool === "hand" || spaceDown ? " hand" : S.tool === "say" ? " pointing" : S.tool === "text" ? " text" : S.tool !== "select" ? " draw" : ""}`; }
/** A right press on something not chosen chooses it first. */
/** The smallest area a point of the bare wall lies in. @param {{ x: number, y: number }} at */
function areaRound({ x, y }) { return shownNotes().filter(id => kindOf(S.index.notes[id]) === "section").map(id => ({ id, ...areaOf(id) })).filter(one => x >= one.x && y >= one.y && x <= one.x + one.w && y <= one.y + one.h).sort((a, b) => a.w * a.h - b.w * b.h)[0]?.id ?? null; }
function chooseFor(/** @type {ReturnType<typeof under>} */ at, /** @type {MouseEvent} */ event) {
  const name = event.target instanceof HTMLElement ? event.target.closest(".name") : null;
  if (name instanceof HTMLElement) { const file = name.dataset.file ?? ""; if (!S.sel.boards.has(file)) select({ boards: [file] }); return; }
  const called = event.target instanceof HTMLElement ? event.target.closest(".sect") : null;
  if (called instanceof HTMLElement) { const id = called.dataset.section ?? ""; if (!S.sel.notes.has(id)) select({ notes: [id] }); return; }
  if (at.note) { if (!S.sel.notes.has(at.note)) select({ notes: [at.note] }); } else if (at.file) { if (at.el) { const mark = markOf(at.el); if (!(S.sel.board === at.file && S.sel.els.includes(mark))) select({ board: at.file, els: [mark] }); } else if (!S.sel.boards.has(at.file)) select({ boards: [at.file] }); } else if (at.section) { if (!S.sel.notes.has(at.section)) select({ notes: [at.section] }); } else select();
}

/** The turn of the wheel or the slide of the fingers that is going on: it stays what it began as. */
let roll = { at: -Infinity, sideways: false, notched: false };
/** Whether it is a notch of a mouse's wheel as the machine itself tells it: three of the old measure (`wheelDeltaY`) are not a point there. A notch is 120 of it at 100%: a
 *  browser that shows the page larger or smaller divides both, and the pixel ratio makes 120s of it again; a screen scaled by the system leaves it at 120. @param {WheelEvent} event */
function notched(event) {
  const old = /** @type {any} */ (event).wheelDeltaY, whole = old * devicePixelRatio / 120;
  return !event.deltaX && (event.deltaMode !== 0 || !!Math.round(whole) && (old % 120 === 0 || Math.abs(whole - Math.round(whole)) * 120 <= devicePixelRatio) && Math.abs(old + 3 * event.deltaY) >= 3);
}
/** Up and down brings the wall closer or farther, whatever made it: a wheel at the far end of a remote desktop, or one that rolls smoothly, sends what two fingers send, and
 *  cannot be told from them. Sideways moves it. @param {WheelEvent} event */
function wheel(event) {
  if (event.target instanceof HTMLElement && event.target.closest(".say, .find")) return;
  event.preventDefault(); closeMenu();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
  if (event.ctrlKey || event.metaKey) { const by = clamp(event.deltaY * unit, -120, 120); return zoomAt(event.clientX, event.clientY, S.cam.z * Math.exp(-by * (event.ctrlKey && Math.abs(event.deltaY) < 50 ? 0.01 : 0.0035))); }
  // With ⇧ it goes sideways, whichever way the machine hands it over.
  if (event.shiftKey && !(event.deltaX && event.deltaY)) return pan(-(event.deltaX || event.deltaY) * unit, 0);
  const across = Math.abs(event.deltaX), along = Math.abs(event.deltaY), gap = event.timeStamp - roll.at, begins = gap > 250;
  // A run goes the way it began, until it goes plainly the other: what it began with is often only a tremor of the finger.
  if (begins || Math.max(across, along) >= 2 && (roll.sideways ? along > 2 * across : across > 2 * along)) roll = { at: 0, sideways: across > along, notched: notched(event) };
  roll.at = event.timeStamp;
  if (roll.sideways) return pan(-event.deltaX * unit, -event.deltaY * unit);
  // Not while something is held: it is pulled by how far the hand went on the screen.
  if (pressed || !event.deltaY) return;
  // Each notch the same step, whatever the machine makes of it in points; a wheel spun fast takes three at once at most.
  if (roll.notched) {
    const old = /** @type {any} */ (event).wheelDeltaY, steps = event.deltaMode ? -Math.sign(event.deltaY) : Math.sign(old) * clamp(Math.round(Math.abs(old) / 120), 1, 3);
    return zoomAt(event.clientX, event.clientY, S.cam.z * Math.exp(steps * 0.14));
  }
  // Else by how far it went: one by itself counts in full; those of a stream, as fingers slide and run on, for half, or a flick would go to the end of the range.
  const far = -clamp(event.deltaY * unit, -120, 120) * (gap > 40 ? 0.0035 : 0.0018);
  // The first of a run is a step that can be seen, however little it says.
  zoomAt(event.clientX, event.clientY, S.cam.z * Math.exp(begins && !across ? Math.sign(far) * Math.max(Math.abs(far), 0.07) : far));
}

/** @type {Map<number, { x: number, y: number }>} */
const fingers = new Map();
/** Follows one press to its end: `moved` once it is no longer a click. @param {PointerEvent} event @param {{ moved?: (dx: number, dy: number, event: PointerEvent) => void, up?: (moved: boolean, event: PointerEvent) => void, stop?: () => void }} work */
function follow(event, work) {
  const id = event.pointerId, x = event.clientX, y = event.clientY;
  let gone = false;
  try { stage.setPointerCapture(id); } catch { /* the press is over already */ }
  const onmove = (/** @type {PointerEvent} */ next) => { if (next.pointerId !== id) return; if (!gone && Math.hypot(next.clientX - x, next.clientY - y) < 4) return; gone = true; work.moved?.(next.clientX - x, next.clientY - y, next); };
  const end = (/** @type {PointerEvent} */ next) => { if (next.pointerId !== id) return; quit(); work.up?.(gone && next.type !== "pointercancel", next); };
  const key = (/** @type {KeyboardEvent} */ press) => { if (press.key === "Escape") { press.preventDefault(); press.stopPropagation(); pressed?.(); } };
  const quit = () => { stage.removeEventListener("pointermove", onmove); stage.removeEventListener("pointerup", end); stage.removeEventListener("pointercancel", end); removeEventListener("keydown", key, true); pressed = null; stage.classList.remove("grabbing"); };
  stage.addEventListener("pointermove", onmove); stage.addEventListener("pointerup", end); stage.addEventListener("pointercancel", end); addEventListener("keydown", key, true);
  // Given up half way: what was pulled stands where it stood.
  pressed = () => { quit(); work.stop?.(); help(); emit("index"); };
}
/** @type {null | (() => void)} */ let pressed = null;

function down(/** @type {PointerEvent} */ event) {
  if (writingAt(event)) return;
  const target = /** @type {HTMLElement} */ (event.target);
  if (target.closest(".pin, .name button")) return;
  if (event.pointerType === "touch") {
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const gone = () => fingers.delete(event.pointerId); addEventListener("pointerup", gone, { once: true }); addEventListener("pointercancel", gone, { once: true });
    if (fingers.size === 2) { pressed?.(); return pinch(); }
  }
  if (S.writing) stopWriting();
  stage.focus({ preventScroll: true }); closeMenu();
  emit("pressed");
  if (event.button === 1 || S.tool === "hand" || spaceDown) return drag(event);
  if (event.button !== 0) return;
  if (S.tool !== "select") return S.tool === "say" ? point(event) : draw(event);
  const grip = target.closest("[data-grip]");
  if (grip instanceof HTMLElement) return grip.dataset.grip === "turn" ? turn(event) : resize(event, grip.dataset.grip ?? "se");
  const name = target.closest(".name"), section = target.closest(".sect");
  if (name instanceof HTMLElement) return press(event, { file: name.dataset.file, el: null, ...toWorld(event.clientX, event.clientY) }, true);
  if (section instanceof HTMLElement) return press(event, { section: section.dataset.section, ...toWorld(event.clientX, event.clientY) });
  press(event, under(event.clientX, event.clientY));
}
function pinch() {
  const [a, b] = [...fingers.values()], ids = [...fingers.keys()], start = { ...S.cam }, far = Math.hypot(a.x - b.x, a.y - b.y) || 1, mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, at = stageBox();
  const go = (/** @type {PointerEvent} */ event) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const p = fingers.get(ids[0]), q = fingers.get(ids[1]);
    if (!p || !q) return;
    const z = start.z * Math.hypot(p.x - q.x, p.y - q.y) / far, k = z / start.z, now = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    moveTo({ z, x: now.x - at.left - (mid.x - at.left - start.x) * k, y: now.y - at.top - (mid.y - at.top - start.y) * k });
  };
  const end = () => { if (fingers.size < 2) { removeEventListener("pointermove", go); removeEventListener("pointerup", end); removeEventListener("pointercancel", end); } };
  addEventListener("pointermove", go); addEventListener("pointerup", end); addEventListener("pointercancel", end);
}
function drag(/** @type {PointerEvent} */ event) {
  event.preventDefault();
  const from = { ...S.cam };
  stage.classList.add("grabbing");
  follow(event, { moved: (dx, dy) => moveTo({ ...from, x: from.x + dx, y: from.y + dy }) });
}

function press(/** @type {PointerEvent} */ event, /** @type {ReturnType<typeof under>} */ at, byName = false) {
  const more = event.shiftKey || event.metaKey || event.ctrlKey;
  if (at.file && at.el) {
    const file = at.file, mark = markOf(at.el), was = S.sel.board === file && S.sel.els.includes(mark), inside = !was && S.sel.board === file && S.sel.els.length === 1 && S.sel.els[0] !== mark ? elOf(file, S.sel.els[0]) : null;
    if (more) { select({ board: file, els: S.sel.board === file ? was ? S.sel.els.filter(one => one !== mark) : [...S.sel.els, mark] : [mark] }); return; }
    // What is chosen is moved by a pull on anything in it; a pull on what is not chosen moves the wall, so that looking around changes nothing.
    if (was || inside?.contains(at.el)) return follow(event, { ...moveEl(event, file, was ? mark : S.sel.els[0]), ...finishing(file, was ? mark : S.sel.els[0], () => { if (!was) select({ board: file, els: [mark] }); else if (S.sel.els.length > 1) select({ board: file, els: [mark] }); else again(file, at); }) });
    if (S.sel.boards.has(file)) return moveLoose(event, () => select({ board: file, els: [mark] }));
    // Chosen by a click, not by the pull: the next pull then does not tear out what the last one came upon.
    return look_(event, () => select({ board: file, els: [mark] }));
  }
  if (at.file) {
    const file = at.file, was = S.sel.boards.has(file);
    if (!byName && (event.shiftKey || S.sel.board === file)) return lassoIn(event, file, at.x, at.y, () => { if (!more) select({ boards: [file] }); else select({ boards: was ? [...S.sel.boards].filter(one => one !== file) : [...S.sel.boards, file], notes: [...S.sel.notes] }); });
    if (more) { select({ boards: was ? [...S.sel.boards].filter(one => one !== file) : [...S.sel.boards, file], notes: [...S.sel.notes] }); return; }
    S.fresh.delete(file);
    if (!was && byName) select({ boards: [file] });
    // Its name always carries it; its ground only once it is chosen.
    if (was || byName) return moveLoose(event, () => { if (S.sel.boards.size + S.sel.notes.size > 1) select({ boards: [file] }); });
    return look_(event, () => select({ boards: [file] }));
  }
  const note = at.note ?? at.section;
  if (note) {
    const was = S.sel.notes.has(note);
    if (more) { select({ boards: [...S.sel.boards], notes: was ? [...S.sel.notes].filter(one => one !== note) : [...S.sel.notes, note] }); return; }
    if (!was) select({ notes: [note] });
    return moveLoose(event, () => { if (S.sel.boards.size + S.sel.notes.size > 1) select({ notes: [note] }); });
  }
  // A finger on empty ground looks around; the mouse draws a box round things.
  if (event.pointerType === "touch") { const from = { ...S.cam }; return follow(event, { moved: (dx, dy) => moveTo({ ...from, x: from.x + dx, y: from.y + dy }), up: moved => { if (!moved) select(); } }); }
  lasso(event, more);
}

/** A click on words that are chosen already goes into them, as a double-click does. @param {string} file @param {ReturnType<typeof under>} at */
function again(file, at) {
  const board = S.index.boards[file];
  if (at.el && board && canWrite(file, at.el)) writeEl(file, markOf(at.el), { x: at.x - board.x, y: at.y - board.y });
}
/** A pull on what is not chosen looks around. @param {PointerEvent} event @param {() => void} click */
function look_(event, click) {
  const from = { ...S.cam };
  follow(event, { moved: (dx, dy) => { stage.classList.add("grabbing"); moveTo({ ...from, x: from.x + dx, y: from.y + dy }); }, up: moved => { if (!moved) click(); } });
}
/** A box drawn round things of one board: those that lie side by side where it was begun. @param {PointerEvent} event @param {string} file @param {number} wx @param {number} wy @param {() => void} click */
function lassoIn(event, file, wx, wy, click) {
  const board = S.index.boards[file], doc = docOf(file), had = event.shiftKey && S.sel.board === file ? [...S.sel.els] : [];
  let hold = /** @type {Element | null} */ (hit(file, wx - board.x, wy - board.y) ?? doc?.body ?? null);
  // One thing that fills it is only its ground.
  for (;;) { const kids = [...hold?.children ?? []].filter(kid => markOf(kid)); if (kids.length === 1 && kids[0].children.length && isGround(file, kids[0]) ) hold = kids[0]; else break; }
  const start = toWorld(event.clientX, event.clientY), kids = [...hold?.children ?? []].filter(kid => markOf(kid) && !/^(style|script|br)$/.test(kid.localName));
  follow(event, {
    moved: (_dx, _dy, now) => {
      const end = toWorld(now.clientX, now.clientY), area = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y) }, a = toStage(area.x, area.y);
      help(h("div.lasso", { style: { left: `${a.x}px`, top: `${a.y}px`, width: `${area.w * S.cam.z}px`, height: `${area.h * S.cam.z}px` } }));
      const els = [...new Set([...had, ...kids.filter(kid => { const box = boxOf(file, kid); return box.x < area.x + area.w && area.x < box.x + box.w && box.y < area.y + area.h && area.y < box.y + box.h; }).map(markOf)])];
      select(els.length ? { board: file, els } : { boards: [] });
    },
    up: moved => { help(); if (!moved) click(); },
  });
}
function lasso(/** @type {PointerEvent} */ event, /** @type {boolean} */ more) {
  const start = toWorld(event.clientX, event.clientY), had = more ? { boards: [...S.sel.boards], notes: [...S.sel.notes] } : { boards: [], notes: [] };
  follow(event, {
    moved: (_dx, _dy, now) => {
      const end = toWorld(now.clientX, now.clientY), area = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y) }, a = toStage(area.x, area.y);
      help(h("div.lasso", { style: { left: `${a.x}px`, top: `${a.y}px`, width: `${area.w * S.cam.z}px`, height: `${area.h * S.cam.z}px` } }));
      const meets = (/** @type {{ x: number, y: number, w: number, h: number }} */ box) => box.x < area.x + area.w && area.x < box.x + box.w && box.y < area.y + area.h && area.y < box.y + box.h, holds = (/** @type {{ x: number, y: number, w: number, h: number }} */ box) => box.x >= area.x && box.y >= area.y && box.x + box.w <= area.x + area.w && box.y + box.h <= area.y + area.h;
      select({ boards: [...new Set([...had.boards, ...shownBoards().filter(file => meets(S.index.boards[file]))])], notes: [...new Set([...had.notes, ...shownNotes().filter(id => kindOf(S.index.notes[id]) === "section" ? holds(areaOf(id)) : meets(areaOf(id)))])] });
    },
    up: moved => { help(); if (!moved && !more) select(); },
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Moving boards and notes, with lines where they come to stand straight with others

function moveLoose(/** @type {PointerEvent} */ event, /** @type {() => void} */ click) {
  const what = chosenLoose(), areas = [...what.boards.map(file => S.index.boards[file]), ...what.notes.map(id => areaOf(id, false))], whole = bounds(areas.map(area => ({ ...area })));
  if (!whole) return follow(event, { up: moved => { if (!moved) click(); } });
  const others = near(what), els = [...what.boards.map(file => /** @type {HTMLElement | null} */ (stage.querySelector(`.board[data-file="${CSS.escape(file)}"]`))), ...what.notes.map(id => /** @type {HTMLElement | null} */ (stage.querySelector(`.note[data-note="${CSS.escape(id)}"]`)))].filter(el => !!el);
  const old = els.map(el => el.style.translate);
  let by = { x: 0, y: 0 };
  follow(event, {
    moved: (dx, dy, now) => {
      let x = dx / S.cam.z, y = dy / S.cam.z;
      if (now.shiftKey) Math.abs(x) > Math.abs(y) ? y = 0 : x = 0;
      const snap = now.metaKey || now.ctrlKey ? { x: 0, y: 0, lines: [] } : straighten({ x: whole.x + x, y: whole.y + y, w: whole.w, h: whole.h }, others);
      by = { x: Math.round(x + snap.x), y: Math.round(y + snap.y) };
      for (const el of els) el.style.translate = `${by.x}px ${by.y}px`;
      help(...snap.lines, ...distance({ ...whole, x: whole.x + by.x, y: whole.y + by.y }, others));
      emit("moving", { what, by });
    },
    up: (moved, now) => {
      help(); els.forEach((el, i) => { el.style.translate = old[i]; });
      emit("moving", null);
      if (!moved) return click();
      if (now.altKey) duplicate(by); else shift(what, by.x, by.y);
    },
    stop: () => { els.forEach((el, i) => { el.style.translate = old[i]; }); emit("moving", null); },
  });
}
const near = (/** @type {{ boards: string[], notes: string[] }} */ but) => { const all = [...shownBoards().filter(file => !but.boards.includes(file)).map(file => S.index.boards[file]), ...shownNotes().filter(id => !but.notes.includes(id)).map(id => areaOf(id, false))], eye = stageBox(), a = toWorld(eye.left, eye.top), b = toWorld(eye.right, eye.bottom); return all.filter(box => box.x < b.x && box.x + box.w > a.x && box.y < b.y && box.y + box.h > a.y); };
/** How far to go so that an edge or the middle stands in line with another's. @param {{ x: number, y: number, w: number, h: number }} box @param {Array<{ x: number, y: number, w: number, h: number }>} others @param {{ x?: Array<"a" | "m" | "b">, y?: Array<"a" | "m" | "b"> }} [sides] */
function straighten(box, others, sides = {}) {
  const reach = 6 / S.cam.z, out = { x: 0, y: 0, lines: /** @type {HTMLElement[]} */ ([]) };
  for (const axis of /** @type {const} */ (["x", "y"])) {
    const size = axis === "x" ? "w" : "h", mine = /** @type {Record<string, number>} */ ({ a: box[axis], m: box[axis] + box[size] / 2, b: box[axis] + box[size] });
    let best = /** @type {null | { by: number, at: number, other: any }} */ (null);
    for (const other of others) for (const side of sides[axis] ?? ["a", "m", "b"]) for (const at of [other[axis], other[axis] + other[size] / 2, other[axis] + other[size], ...side === "a" ? [other[axis] + other[size] + (axis === "x" ? 80 : 120)] : side === "b" ? [other[axis] - (axis === "x" ? 80 : 120)] : []]) { const by = at - mine[side]; if (Math.abs(by) <= reach && (!best || Math.abs(by) < Math.abs(best.by))) best = { by, at, other }; }
    if (!best) continue;
    out[axis] = best.by;
    const cross = axis === "x" ? "y" : "x", span = axis === "x" ? "h" : "w", from = Math.min(box[cross], best.other[cross]), to = Math.max(box[cross] + box[span], best.other[cross] + best.other[span]);
    const a = axis === "x" ? toStage(best.at, from) : toStage(from, best.at), long = (to - from) * S.cam.z;
    out.lines.push(h("div.guide", { style: axis === "x" ? { left: `${a.x}px`, top: `${a.y}px`, width: "1px", height: `${long}px` } : { left: `${a.x}px`, top: `${a.y}px`, height: "1px", width: `${long}px` } }));
  }
  return out;
}
/** The space to the next one beside it, said in numbers. */
function distance(/** @type {{ x: number, y: number, w: number, h: number }} */ box, /** @type {Array<{ x: number, y: number, w: number, h: number }>} */ others) {
  const out = [], row = others.filter(other => other.y < box.y + box.h && box.y < other.y + other.h), column = others.filter(other => other.x < box.x + box.w && box.x < other.x + other.w);
  const left = row.filter(other => other.x + other.w <= box.x).sort((a, b) => b.x + b.w - a.x - a.w)[0], above = column.filter(other => other.y + other.h <= box.y).sort((a, b) => b.y + b.h - a.y - a.h)[0];
  if (left) out.push(gap(left.x + left.w, box.x, (Math.max(left.y, box.y) + Math.min(left.y + left.h, box.y + box.h)) / 2, true));
  if (above) out.push(gap(above.y + above.h, box.y, (Math.max(above.x, box.x) + Math.min(above.x + above.w, box.x + box.w)) / 2, false));
  return out;
}
function gap(/** @type {number} */ from, /** @type {number} */ to, /** @type {number} */ cross, /** @type {boolean} */ flat) { const a = flat ? toStage(from, cross) : toStage(cross, from), long = (to - from) * S.cam.z; return h("div.guide", { style: flat ? { left: `${a.x}px`, top: `${a.y}px`, width: `${long}px`, height: "1px" } : { left: `${a.x}px`, top: `${a.y}px`, height: `${long}px`, width: "1px" } }, h("b", null, String(Math.round(to - from)))); }

/** With ⌥ held: how far what is chosen stands from what is pointed at. */
export function measure() {
  const [one] = chosen(), at = hovered();
  if (!one || !at) return help();
  const el = "mark" in at ? elOf(at.board, at.mark) : null, other = "mark" in at ? el && boxOf(at.board, el) : "note" in at ? areaOf(at.note) : S.index.boards[at.file];
  if (!other) return help();
  const a = one.area, out = /** @type {HTMLElement[]} */ ([]), mx = (Math.max(a.y, other.y) + Math.min(a.y + a.h, other.y + other.h)) / 2, my = (Math.max(a.x, other.x) + Math.min(a.x + a.w, other.x + other.w)) / 2, holds = other.x <= a.x && other.y <= a.y && other.x + other.w >= a.x + a.w && other.y + other.h >= a.y + a.h;
  const flat = (/** @type {number} */ from, /** @type {number} */ to) => { if (to - from >= 1) out.push(gap(from, to, holds ? a.y + a.h / 2 : mx, true)); }, tall = (/** @type {number} */ from, /** @type {number} */ to) => { if (to - from >= 1) out.push(gap(from, to, holds ? a.x + a.w / 2 : my, false)); };
  if (holds) { flat(other.x, a.x); flat(a.x + a.w, other.x + other.w); tall(other.y, a.y); tall(a.y + a.h, other.y + other.h); } else { flat(other.x + other.w, a.x); flat(a.x + a.w, other.x); tall(other.y + other.h, a.y); tall(a.y + a.h, other.y); }
  help(...out);
}

// ---------------------------------------------------------------------------------------------------------------------
// Moving an element: freely when it is placed freely, else to another place among those beside it or into another box

/** @type {null | { parent: string, index: number }} */ let drop = null;
/** @type {null | { x: number, y: number }} */ let gone = null;
/** Shown where it stood before the pull. */ let back = () => {};
function moveEl(/** @type {PointerEvent} */ _event, /** @type {string} */ file, /** @type {string} */ mark) {
  const el = elOf(file, mark);
  drop = null; gone = null; back = () => {};
  if (!el || el.closest("[data-locked]")) return {};
  // Several chosen ones go together.
  const loose = /absolute|fixed/.test(getComputedStyle(el).position), all = loose ? S.sel.els.map(one => elOf(file, one)).filter(one => !!one && free(one) && !one.closest("[data-locked]")).map(one => { const it = /** @type {HTMLElement} */ (one), look = getComputedStyle(it); return { el: it, left: parseFloat(look.left) || 0, top: parseFloat(look.top) || 0, old: it.style.cssText }; }) : [], area = boxOf(file, el), board = S.index.boards[file];
  const doc = docOf(file), others = loose && el.parentElement ? [board, ...[...el.parentElement.children].filter(one => !all.some(item => item.el === one) && one.getBoundingClientRect().width).map(one => boxOf(file, one))] : [];
  const old = el.style.cssText;
  if (loose && workedOut(file, mark, PLACE)) { let said = false; return { moved: () => { if (!said) askInstead(); said = true; } }; }
  back = () => { for (const one of all) one.el.style.cssText = one.old; };
  return {
    moved: (/** @type {number} */ dx, /** @type {number} */ dy, /** @type {PointerEvent} */ now) => {
      const x = dx / S.cam.z, y = dy / S.cam.z;
      if (loose) {
        const snap = now.metaKey ? { x: 0, y: 0, lines: [] } : straighten({ ...area, x: area.x + x, y: area.y + y }, others);
        gone = { x: x + snap.x, y: y + snap.y };
        for (const one of all) Object.assign(one.el.style, { left: `${Math.round(one.left + gone.x)}px`, top: `${Math.round(one.top + gone.y)}px`, right: "auto", bottom: "auto" });
        help(...snap.lines); emit("hover"); return;
      }
      el.style.translate = `${x}px ${y}px`; el.style.opacity = "0.6";
      const at = toWorld(now.clientX, now.clientY); drop = null;
      let into = /** @type {Element | null} */ (doc?.elementsFromPoint(at.x - board.x, at.y - board.y).find(one => !el.contains(one) && one.hasAttribute("data-cv") && !one.closest("svg") && !/^(img|input|button|a|video|select|textarea)$/.test(one.localName)) ?? null);
      // Words are no holder: beside them, then.
      while (into && into !== el.parentElement && !into.children.length && into.textContent?.trim() && into.parentElement?.hasAttribute("data-cv")) into = into.parentElement;
      if (into && getComputedStyle(into).display.startsWith("inline") && into.parentElement?.hasAttribute("data-cv")) into = into.parentElement;
      if (!into || markOf(into).includes("#") !== mark.includes("#")) return help();
      const style_ = getComputedStyle(into), kids = [...into.children].filter(one => one.hasAttribute("data-cv")), flow = kids.filter(one => one !== el && !/absolute|fixed/.test(getComputedStyle(one).position));
      const flat = /flex/.test(style_.display) ? style_.flexDirection.startsWith("row") : /grid/.test(style_.display) ? style_.gridTemplateColumns.split(" ").length > 1 : false, px = at.x - board.x, py = at.y - board.y;
      const next = flow.find(one => { const box = one.getBoundingClientRect(); return flat ? py < box.bottom && px < box.left + box.width / 2 || py < box.top : py < box.top + box.height / 2; }), last = flow.at(-1);
      // Counted in the file, where a repeated row is one thing however many of it are drawn.
      const up = markOf(into), spot = (/** @type {Element} */ kid) => Number(markOf(kid).slice(up ? up.length + 1 : 0).split(".")[0]);
      drop = { parent: up, index: next ? spot(next) : Math.max(-1, ...kids.map(spot).filter(Number.isFinite)) + 1 };
      const beside = (next ?? last)?.getBoundingClientRect(), room = into.getBoundingClientRect(), a = toStage(board.x + (beside ? flat ? next ? beside.left - 4 : beside.right + 2 : beside.left : room.left + 4), board.y + (beside ? flat ? beside.top : next ? beside.top - 4 : beside.bottom + 2 : room.top + 4));
      help(h("div.drop", { style: { left: `${a.x}px`, top: `${a.y}px`, width: flat ? "3px" : `${(beside?.width ?? room.width - 8) * S.cam.z}px`, height: flat ? `${(beside?.height ?? room.height - 8) * S.cam.z}px` : "3px" } }));
    },
    stop: () => { el.style.cssText = old; for (const one of all) one.el.style.cssText = one.old; drop = null; gone = null; },
  };
}
const finishing = (/** @type {string} */ file, /** @type {string} */ mark, /** @type {() => void} */ click, start = textOf(owner(file, mark).file)) => ({
  up: (/** @type {boolean} */ moved, /** @type {PointerEvent} */ now) => {
    help();
    const el = elOf(file, mark);
    if (el) { el.style.translate = ""; el.style.opacity = getOpacity(file, mark); }
    if (!moved) return click();
    const by = gone, to = drop, id = owner(file, mark);
    gone = null; drop = null;
    if (by) back();
    // Written anew by someone else during the pull: what was found then is found again, and a place among others is not guessed.
    if (textOf(id.file) !== start) { if (by && refind(start, textOf(id.file), id.id) !== null) shiftEls(by.x, by.y); else emit("texts", { files: [file], drawn: false }); return; }
    if (by && now.altKey) { const goes = reach(by.x, by.y); duplicate(); return shiftEls(by.x, by.y, "再来一份", false, goes); }
    if (by) return shiftEls(by.x, by.y);
    if (to) putInto(file, mark, to.parent, to.index);
  },
});
function getOpacity(/** @type {string} */ file, /** @type {string} */ mark) { const { file: own, id } = owner(file, mark), el = parse(textOf(own)).byId.get(id); return /(?:^|;)\s*opacity\s*:\s*([^;]+)/.exec(el?.attrs.find(one => one.name === "style")?.value ?? "")?.[1] ?? ""; }

// ---------------------------------------------------------------------------------------------------------------------
// Size and turn

function resize(/** @type {PointerEvent} */ event, /** @type {string} */ corner) {
  const [one] = chosen();
  if (!one || one.locked) return;
  const west = corner.includes("w"), east = corner.includes("e"), north = corner.includes("n"), south = corner.includes("s"), from = { ...one.area }, ratio = from.w / (from.h || 1), kind = one.kind === "note" ? kindOf(S.index.notes[one.id]) : "", keep = kind === "image" || kind === "video", file = S.sel.board;
  const el = one.kind === "el" && file ? elOf(file, one.id) : null, look = el ? getComputedStyle(el) : null, loose = !!look && /absolute|fixed/.test(look.position), was = el ? { left: parseFloat(look?.left ?? "") || 0, top: parseFloat(look?.top ?? "") || 0 } : null, old = el?.style.cssText;
  const least = one.kind === "board" ? 40 : 4, others = one.kind === "el" ? [] : near({ boards: one.kind === "board" ? [one.id] : [], notes: one.kind === "note" ? [one.id] : [] });
  let next = from;
  const box = one.kind === "board" ? stage.querySelector(`.board[data-file="${CSS.escape(one.id)}"]`) : one.kind === "note" ? stage.querySelector(`.note[data-note="${CSS.escape(one.id)}"]`) : null;
  follow(event, {
    moved: (dx, dy, now) => {
      let x = dx / S.cam.z, y = dy / S.cam.z;
      const edge = { x: from.x + (west ? x : 0), y: from.y + (north ? y : 0), w: from.w + (east ? x : west ? -x : 0), h: from.h + (south ? y : north ? -y : 0) };
      const snap = others.length && !now.metaKey ? straighten(edge, others, { x: west ? ["a"] : east ? ["b"] : [], y: north ? ["a"] : south ? ["b"] : [] }) : { x: 0, y: 0, lines: [] };
      x += snap.x; y += snap.y;
      let w = from.w + (east ? x : west ? -x : 0), tall = from.h + (south ? y : north ? -y : 0);
      if (now.altKey) { w = from.w + (east ? x : west ? -x : 0) * 2; tall = from.h + (south ? y : north ? -y : 0) * 2; }
      if ((keep !== now.shiftKey) && corner.length === 2) { if (w / ratio > tall) tall = w / ratio; else w = tall * ratio; }
      w = Math.max(least, Math.round(w)); tall = Math.max(least, Math.round(tall));
      if (one.kind === "board") { w = Math.min(8000, w); tall = Math.min(8000, tall); }
      next = { w, h: tall, x: now.altKey ? from.x + (from.w - w) / 2 : west ? from.x + from.w - w : from.x, y: now.altKey ? from.y + (from.h - tall) / 2 : north ? from.y + from.h - tall : from.y };
      if (el && was) { if (east || west) el.style.width = `${w}px`; if (north || south) for (const [prop, value] of Object.entries(tallBy(el, tall, old ?? ""))) el.style.setProperty(prop, value); if (loose) { if (west) el.style.left = `${was.left + from.w - w}px`; if (north) el.style.top = `${was.top + from.h - tall}px`; } emit("hover"); }
      else if (box instanceof HTMLElement) { Object.assign(box.style, { left: `${next.x}px`, top: `${next.y}px`, width: `${w}px`, height: kind === "sticky" ? "" : `${tall}px` }); if (one.kind === "board") { const frame = box.querySelector("iframe"); if (frame) Object.assign(frame.style, { width: `${w}px`, height: `${tall}px` }); } help(...snap.lines, h("div.pick", { style: { transform: `translate(${toStage(next.x, next.y).x}px, ${toStage(next.x, next.y).y}px)`, width: `${w * S.cam.z}px`, height: `${tall * S.cam.z}px` } }, h("div.size", null, `${w} × ${tall}`))); }
    },
    up: moved => {
      help();
      if (!moved) return;
      if (one.kind === "el" && was) { if (!style({ ...east || west ? { width: `${next.w}px`, ...look?.boxSizing !== "border-box" ? { "box-sizing": "border-box" } : {} } : {}, ...north || south && el ? tallBy(/** @type {HTMLElement} */ (el), next.h, old ?? "") : {}, ...loose && west ? { left: `${was.left + from.w - next.w}px` } : {}, ...loose && north ? { top: `${was.top + from.h - next.h}px` } : {} }, "改大小") && el && old !== undefined) el.style.cssText = old; return; }
      commit("改大小", { index: draft => { const at = one.kind === "board" ? draft.boards[one.id] : draft.notes[one.id]; if (!at) return; at.x = Math.round(next.x); at.y = Math.round(next.y); at.w = next.w; if (kind !== "sticky" || north || south) at.h = next.h; if (kind === "link") at.h = Math.max(40, next.h - 44); } });
    },
    stop: () => { if (el && old !== undefined) el.style.cssText = old; else anew(one.id); },
  });
}
function turn(/** @type {PointerEvent} */ event) {
  const [one] = chosen();
  if (one?.kind !== "note") return;
  const middle = toStage(one.area.x + one.area.w / 2, one.area.y + one.area.h / 2), at = stageBox(), box = /** @type {HTMLElement | null} */ (stage.querySelector(`.note[data-note="${CSS.escape(one.id)}"]`));
  let deg = Number(S.index.notes[one.id].rotate) || 0;
  follow(event, { moved: (_dx, _dy, now) => { deg = Math.round(Math.atan2(now.clientY - at.top - middle.y, now.clientX - at.left - middle.x) * 180 / Math.PI + 90); if (now.shiftKey) deg = Math.round(deg / 15) * 15; if (box) box.style.transform = `rotate(${deg}deg)`; }, stop: () => anew(one.id), up: moved => { if (moved) commit("转一下", { index: draft => { const to = ((deg % 360) + 360) % 360; if (!draft.notes[one.id]) return; if (to) draft.notes[one.id].rotate = to; else delete draft.notes[one.id].rotate; } }); } });
}

// ---------------------------------------------------------------------------------------------------------------------
// Making new things

function point(/** @type {PointerEvent} */ event) {
  // The name over a board means the board, that of an area the area.
  const on_ = event.target instanceof Element ? event.target : null, file = /** @type {HTMLElement | null} */ (on_?.closest(".name"))?.dataset.file, section = /** @type {HTMLElement | null} */ (on_?.closest(".sect"))?.dataset.section, at = file || section ? { ...file ? { file, el: null } : { section }, ...toWorld(event.clientX, event.clientY) } : under(event.clientX, event.clientY);
  // Pressed and pulled, it draws a ring round what is meant.
  const start = toWorld(event.clientX, event.clientY);
  let ring = { ...start, w: 0, h: 0 };
  follow(event, {
    moved: (_dx, _dy, now) => {
      const end = toWorld(now.clientX, now.clientY); setHover(null);
      ring = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.max(1, Math.abs(end.x - start.x)), h: Math.max(1, Math.abs(end.y - start.y)) };
      const area = ring, { file, things } = within(ring); setRing(() => ({ area, things: things.flatMap(thing => areaIn(file, thing) ?? []) }));
    },
    stop: () => setRing(null),
    // A hand that shook meant the place.
    up: moved => { setRing(null); if (!moved || Math.max(ring.w, ring.h) * S.cam.z < 10) return acts.say(at); const { file, things } = within(ring); acts.say({ file: file ?? undefined, things, x: ring.x, y: ring.y, ring: { w: ring.w, h: ring.h } }); },
  });
}

function draw(/** @type {PointerEvent} */ event) {
  const tool = S.tool, shape = S.shape, start = toWorld(event.clientX, event.clientY), file = tool === "frame" || tool === "note" || shape === "section" && tool === "shape" ? null : boardAt(start.x, start.y);
  const points = [start], a = toStage(start.x, start.y);
  let area = { x: start.x, y: start.y, w: 0, h: 0 }, from = "tl";
  follow(event, {
    moved: (_dx, _dy, now) => {
      const end = toWorld(now.clientX, now.clientY);
      if (tool === "pen") {
        points.push(end);
        const d = points.map((p, i) => { const s = toStage(p.x, p.y); return `${i ? "L" : "M"}${s.x.toFixed(1)} ${s.y.toFixed(1)}`; }).join(" "), svg = h("div", { style: { position: "absolute", inset: "0" } });
        svg.innerHTML = `<svg style="width:100%;height:100%;overflow:visible"><path d="${d}" fill="none" stroke="var(--blue)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        return help(svg);
      }
      let w = end.x - start.x, tall = end.y - start.y;
      if (now.shiftKey) { if (shape === "line" || shape === "arrow") { if (Math.abs(w) > Math.abs(tall) * 2) tall = 0; else if (Math.abs(tall) > Math.abs(w) * 2) w = 0; else tall = Math.sign(tall || 1) * Math.abs(w); } else { const side = Math.max(Math.abs(w), Math.abs(tall)); w = Math.sign(w || 1) * side; tall = Math.sign(tall || 1) * side; } }
      from = `${tall < 0 ? "b" : "t"}${w < 0 ? "r" : "l"}`;
      area = { x: Math.min(start.x, start.x + w), y: Math.min(start.y, start.y + tall), w: Math.abs(w), h: Math.abs(tall) };
      if (tool === "shape" && (shape === "line" || shape === "arrow")) { const svg = h("div", { style: { position: "absolute", inset: "0" } }), b = toStage(start.x + w, start.y + tall); svg.innerHTML = `<svg style="width:100%;height:100%;overflow:visible"><path d="M${a.x} ${a.y} L${b.x} ${b.y}" stroke="var(--blue)" stroke-width="2.5" stroke-linecap="round"/></svg>`; return help(svg); }
      const s = toStage(area.x, area.y);
      help(h("div.pick", { style: { transform: `translate(${s.x}px, ${s.y}px)`, width: `${area.w * S.cam.z}px`, height: `${area.h * S.cam.z}px`, borderRadius: shape === "oval" && tool === "shape" ? "50%" : "" } }, h("div.size", null, `${Math.round(area.w)} × ${Math.round(area.h)}`)));
    },
    up: (moved, now) => { help(); make(tool, shape, file, moved && (area.w > 3 || area.h > 3 || points.length > 2) ? area : null, start, from, points); if (!now.shiftKey || tool !== "pen") acts.tool("select", shape); },
  });
}
/** Typing begins once the new words stand there: a board that has to run is drawn a moment later. What is typed until then is kept for them; a press anywhere ends the wait. */
function writeNew(/** @type {string} */ file) {
  let said = "", left = 60;
  const stop = () => { clearInterval(timer); removeEventListener("keydown", keys, true); removeEventListener("pointerdown", end, true); };
  // Never drawn in time, or left before that: what was typed goes in all the same.
  const end = () => { stop(); if (said && S.sel.board === file && S.sel.els.length === 1 && outer(textOf(file), S.sel.els[0]).endsWith(">写在这里</div>")) setWords(file, S.sel.els[0], escapeText(said), false); };
  const keys = (/** @type {KeyboardEvent} */ event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.key === "Escape" || writing(document.activeElement)) return end();
    if (event.key.length === 1) said += event.key; else if (event.key === "Backspace") said = said.slice(0, -1); else return;
    event.preventDefault(); event.stopImmediatePropagation();
  };
  const timer = setInterval(() => {
    if (S.writing || S.sel.board !== file || S.sel.els.length !== 1 || writing(document.activeElement) || !left--) return end();
    const mark = S.sel.els[0], el = elOf(file, mark);
    if (el?.textContent !== "写在这里") return;
    stop(); writeEl(file, mark);
    if (said) el.ownerDocument.execCommand("insertText", false, said);
  }, 60);
  addEventListener("keydown", keys, true); addEventListener("pointerdown", end, true);
}
/** A sticker that can be read where it is made, however far away the wall is. @param {number} w */
export const paper = w => { const size = Math.max(20, Math.round(16 / S.cam.z)); return { w: Math.round(w * size / 20), ...size > 20 ? { size } : {} }; };
/** Words new on a board: as large as fits the board, and readable from here while there is nothing else to go by. @param {string} file @param {number} base */
function sizeOn(file, base) { const board = S.index.boards[file], empty = !docOf(file)?.body.innerText.trim(); return Math.round(empty ? Math.max(base, Math.min(base * 8, base * 0.8 / S.cam.z)) : base * Math.max(1, board.w / 1440)); }
/** @param {string} tool @param {string} shape @param {string | null} file the board drawn on @param {{ x: number, y: number, w: number, h: number } | null} area null: only a press @param {{ x: number, y: number }} at @param {string} from @param {Array<{ x: number, y: number }>} points */
function make(tool, shape, file, area, at, from, points) {
  const board = file ? S.index.boards[file] : null, inside = (/** @type {{ x: number, y: number, w: number, h: number }} */ box) => board ? `position: absolute; left: ${Math.round(box.x - board.x)}px; top: ${Math.round(box.y - board.y)}px; width: ${Math.round(box.w)}px; height: ${Math.round(box.h)}px` : "";
  if (tool === "frame") { const box = area && area.w > 40 && area.h > 40 ? area : { x: at.x, y: at.y, w: 960, h: 640 }, made = addBoard(box); setTimeout(() => rename(made), 60); return; }
  if (tool === "note") { const id = addNote({ x: area ? area.x : at.x, y: area ? area.y : at.y, ...paper(240), ...area ? { w: Math.round(Math.max(120, area.w)) } : {}, text: "", fill: "orange" }); setTimeout(() => writeNote(id, true), 30); return; }
  if (tool === "text") {
    if (file && board) { const mark = addToBoard(file, `<div style="position: absolute; left: ${Math.round(at.x - board.x)}px; top: ${Math.round(at.y - board.y)}px;${area && area.w > 40 ? ` width: ${Math.round(area.w)}px;` : ""} font-size: ${sizeOn(file, 20)}px; line-height: 1.5">写在这里</div>`); if (mark) writeNew(file); return; }
    const id = addNote({ kind: "title1", x: at.x, y: at.y, text: "写在这里", size: Math.max(16, Math.round(28 / S.cam.z)) }); setTimeout(() => writeNote(id, true), 30); return;
  }
  if (tool === "pen") {
    if (points.length < 2) return;
    const box = bounds(points.map(p => ({ ...p, w: 0, h: 0 }))); if (!box) return;
    const size = { x: box.x, y: box.y, w: Math.max(4, Math.min(8000, box.w)), h: Math.max(4, Math.min(8000, box.h)) }, d = smooth(points.map(p => ({ x: p.x - size.x, y: p.y - size.y }))), weight = Math.max(2, Math.round(3 / S.cam.z));
    if (file) return void addToBoard(file, `<svg aria-hidden="true" viewBox="0 0 ${Math.round(size.w)} ${Math.round(size.h)}" style="${inside(size)}; overflow: visible"><path d="${d}" fill="none" stroke="#d9480f" stroke-width="${Math.min(weight, 8)}" stroke-linecap="round" stroke-linejoin="round"></path></svg>`);
    return void addNote({ kind: "pen", ...size, w: Math.round(size.w), h: Math.round(size.h), d, color: "orange", weight });
  }
  const line = shape === "line" || shape === "arrow", box = area ?? { x: at.x, y: at.y, w: shape === "table" ? 480 : shape === "section" ? 1200 : line ? 200 : 160, h: shape === "table" ? 160 : shape === "section" ? 800 : line ? 0 : 120 };
  if (shape === "table") {
    if (file && board) return void addToBoard(file, blankTable.replace('style="', `style="position: absolute; left: ${Math.round(box.x - board.x)}px; top: ${Math.round(box.y - board.y)}px; `).replace("width: 100%", `width: ${Math.round(Math.max(200, box.w))}px`).replace("font-size: 15px", `font-size: ${sizeOn(file, 15)}px`));
    return void addBoard({ ...box, w: Math.max(320, box.w), h: Math.max(180, box.h) }, { title: "表格", html: blankBoard("表格", Math.round(Math.max(320, box.w)), Math.round(Math.max(180, box.h)), `\n${blankTable}\n`) });
  }
  if (shape === "section") { const id = addNote({ kind: "section", x: box.x, y: box.y, w: Math.round(Math.max(120, box.w)), h: Math.round(Math.max(120, box.h)), name: "一片" }); return void setTimeout(() => emit("name-section", id), 60); }
  if (line) {
    const size = { x: box.x, y: box.y, w: Math.max(1, Math.round(box.w)), h: Math.max(1, Math.round(box.h)) }, weight = Math.max(2, Math.round(3 / S.cam.z));
    if (file) { const x1 = from.includes("l") ? 0 : size.w, y1 = from.includes("t") ? 0 : size.h, x2 = size.w - x1, y2 = size.h - y1, turned = Math.atan2(y2 - y1, x2 - x1), wing = (/** @type {number} */ by) => `${(x2 - 14 * Math.cos(turned + by)).toFixed(1)} ${(y2 - 14 * Math.sin(turned + by)).toFixed(1)}`; return void addToBoard(file, `<svg aria-hidden="true" viewBox="0 0 ${size.w} ${size.h}" style="${inside(size)}; overflow: visible"><path d="M${x1} ${y1} L${x2} ${y2}${shape === "arrow" ? ` M${wing(0.5)} L${x2} ${y2} L${wing(-0.5)}` : ""}" fill="none" stroke="#5f646d" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></path></svg>`); }
    return void addNote({ kind: shape, ...size, from, color: "gray", weight });
  }
  if (file) return void addToBoard(file, `<div style="${inside(box)}; box-sizing: border-box; border: 2px solid #1f5fcf${shape === "oval" ? "; border-radius: 50%" : "; border-radius: 8px"}"></div>`);
  addNote({ kind: shape, x: box.x, y: box.y, w: Math.round(box.w), h: Math.round(box.h), color: "blue", weight: Math.max(2, Math.round(3 / S.cam.z)) });
}
/** A drawn stroke with fewer points and round corners. @param {Array<{ x: number, y: number }>} points */
function smooth(points) {
  const kept = points.filter((p, i) => i === 0 || i === points.length - 1 || Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) > 1.5 / S.cam.z), f = (/** @type {number} */ n) => String(Math.max(0, Math.round(n * 10) / 10));
  if (kept.length < 3) return kept.map((p, i) => `${i ? "L" : "M"}${f(p.x)} ${f(p.y)}`).join(" ");
  let d = `M${f(kept[0].x)} ${f(kept[0].y)}`;
  for (let i = 0; i < kept.length - 1; i++) { const p0 = kept[Math.max(0, i - 1)], p1 = kept[i], p2 = kept[i + 1], p3 = kept[Math.min(kept.length - 1, i + 2)]; d += ` C${f(p1.x + (p2.x - p0.x) / 6)} ${f(p1.y + (p2.y - p0.y) / 6)} ${f(p2.x - (p3.x - p1.x) / 6)} ${f(p2.y - (p3.y - p1.y) / 6)} ${f(p2.x)} ${f(p2.y)}`; }
  return d;
}

// ---------------------------------------------------------------------------------------------------------------------

let last = 0, later = 0;
function move(/** @type {PointerEvent} */ event) {
  pointerAt.x = event.clientX; pointerAt.y = event.clientY;
  clearTimeout(later);
  if (pressed || S.writing || event.buttons) return;
  // Not on every move, but always on the last one.
  if (performance.now() - last < 24) { later = window.setTimeout(() => move(event), 24); return; }
  last = performance.now();
  const target = /** @type {HTMLElement} */ (event.target), name = target.closest?.(".name");
  if (target.closest?.(".say, .pin")) return setHover(null);
  if (name instanceof HTMLElement) return setHover({ file: name.dataset.file ?? "" });
  if (S.tool !== "select" && S.tool !== "say" || spaceDown) return setHover(null);
  const at = under(event.clientX, event.clientY);
  setHover(at.note ? { note: at.note } : at.section ? { note: at.section } : at.file ? at.el ? { board: at.file, mark: markOf(at.el) } : { file: at.file } : null);
  if (event.altKey) measure();
}
function twice(/** @type {MouseEvent} */ event) {
  if (writingAt(event) || S.tool !== "select") return;
  // The press was held by the wall, which the event then names: what lies there is asked for anew.
  const target = document.elementFromPoint(event.clientX, event.clientY) ?? stage, name = target.closest(".name"), section = target.closest(".sect");
  if (target.closest("button")) return;
  if (name instanceof HTMLElement) return target.closest(".what") && !name.classList.contains("chip") ? rename(name.dataset.file ?? "") : fitBoard(name.dataset.file ?? "");
  if (section instanceof HTMLElement) return void emit("name-section", section.dataset.section);
  // Through every group, to the very thing.
  const at = under(event.clientX, event.clientY, true);
  if (at.note) return void (writeNote(at.note) || ["image", "video"].includes(S.index.notes[at.note].kind ?? "") && acts.picture({ note: at.note }) || S.index.notes[at.note].kind === "link" && emit("open-link", S.index.notes[at.note].href));
  if (!at.file) return at.section ? fit(areaOf(at.section)) : undefined;
  const board = S.index.boards[at.file];
  if (at.el) {
    if (at.el.localName === "img" || at.el.localName === "video" || at.el.hasAttribute("data-picture-slot")) return acts.picture({ board: at.file, mark: markOf(at.el) });
    if (holder(at.el) || !at.el.children.length) return void writeEl(at.file, markOf(at.el), { x: at.x - board.x, y: at.y - board.y });
    if (at.el.closest("[data-group]")) return select({ board: at.file, els: [markOf(at.el)] });
  }
  fitBoard(at.file);
}
