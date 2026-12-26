// What can be done to what is chosen. Boards and notes are entries of the index; an element is a piece of its board's text, and every change to it is a cut
// in that text (src/board/change.mjs).
import { GAP, blankBoard, boardsOn, freeSpot, pageOf, tidy as tidied } from "../../board/format.mjs";
import { attr, elements, hasHole, parse, styles } from "../../board/parse.mjs";
import { insert, move, outer, remove, setAttr, setInner, setStyle, unwrap, wrap } from "../../board/change.mjs";
import { S, commit, lastDone, pageId, select, shownBoards, shownNotes, takeBack } from "../base/store.mjs";
import { elOf, elsOf, markOf, owner } from "../wall/frames.mjs";
import { chosen } from "../wall/overlay.mjs";
import { areaOf, newId } from "../wall/notes.mjs";
import { toast } from "../base/ui.mjs";

const text = (/** @type {string} */ file) => S.files.get(file)?.text ?? "";
/** Changes to elements of one board, by the file each is written in. @param {string} board @param {string[]} marks @param {(html: string, id: string, mark: string) => string} work */
function each(board, marks, work) {
  const files = /** @type {Record<string, string>} */ ({});
  // From the last to the first, so that taking one away does not shift the places of the others.
  for (const mark of [...marks].sort((a, b) => compare(b, a))) { const { file, id } = owner(board, mark); files[file] = work(files[file] ?? text(file), id, mark); }
  return files;
}
const compare = (/** @type {string} */ a, /** @type {string} */ b) => { const x = a.replace(/^.*#/, "").split(".").map(Number), y = b.replace(/^.*#/, "").split(".").map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? -1) - (y[i] ?? -1); if (d) return d; } return 0; };

/** Where a freely placed element stands in what holds it. A drawing has no offset of its own, so it is asked for its style. @param {Element} el */
export function spotOf(el) {
  const look = getComputedStyle(el), box = el.getBoundingClientRect(), one = /** @type {HTMLElement} */ (el), round = (/** @type {number} */ n) => Math.round(n * 10) / 10;
  return { x: round(look.position === "absolute" ? parseFloat(look.left) || 0 : one.offsetLeft ?? 0), y: round(look.position === "absolute" ? parseFloat(look.top) || 0 : one.offsetTop ?? 0), w: round(one.offsetWidth ?? box.width), h: round(one.offsetHeight ?? box.height) };
}
/** @param {Element} el */
function holderOf(el) { let up = el.parentElement; while (up && getComputedStyle(up).position === "static" && up.parentElement) up = up.parentElement; return up; }

/** One of these is worked out by the board's own data: written over it would be the same for every row, and the data would no longer say it. @param {string} board @param {string} mark @param {string[]} props */
export function workedOut(board, mark, props) {
  const { file, id } = owner(board, mark), said = parse(text(file)).byId.get(id)?.attrs.find(item => item.name === "style")?.value ?? "";
  // `padding` says `padding-top` as well, and the other way round; `flex` says nothing of `flex-direction`.
  const about = (/** @type {string} */ a, /** @type {string} */ b) => a === b || /^(padding|margin|background|font|overflow|outline|text-decoration|border(-(top|right|bottom|left))?)$/.test(a) && b.startsWith(`${a}-`) && !/^border-(radius|collapse|spacing|image)/.test(b) || a === "inset" && /^(left|top|right|bottom)$/.test(b) || a === "gap" && /^(row|column)-gap$/.test(b);
  return /^\s*\{\{/.test(said) || styles(said).some(one => one.value.includes("{{") && props.some(prop => about(one.prop, prop) || about(prop, one.prop)));
}
export const askInstead = () => toast("这里是照数据算出来的，点着它说一句让智能体改");
/** Shown at once and written behind it. False when it was not done. @param {Record<string, string | null>} change @param {string} [label] */
export function style(change, label = "改样子") {
  const board = S.sel.board;
  if (!board || !S.sel.els.length) return false;
  if (S.sel.els.some(mark => workedOut(board, mark, Object.keys(change)))) { askInstead(); return false; }
  const runs = S.sel.els.some(mark => elsOf(board, mark).length > 1 || mark.includes("#"));
  for (const mark of S.sel.els) for (const el of elsOf(board, mark)) for (const [prop, value] of Object.entries(change)) if (value === null || value === "") el.style.removeProperty(prop); else el.style.setProperty(prop, value);
  commit(label, { files: each(board, S.sel.els, (html, id) => setStyle(html, id, change)) }, { merge: `style:${S.sel.els.join()}:${Object.keys(change).join()}`, drawn: !runs || !needsAnew(board) });
  return true;
}
const needsAnew = (/** @type {string} */ board) => /\{\{|<sc-|<dc-import/.test(text(board));
/** @param {string} name @param {string | null} value */
export function attribute(name, value) { const board = S.sel.board; if (board) commit("改属性", { files: each(board, S.sel.els, (html, id) => setAttr(html, id, name, value)) }, { merge: `attr:${name}:${S.sel.els.join()}` }); }

/** Everything chosen that may go. */
export function removeChosen(how = "删掉") {
  const { board, els } = S.sel, picked = chosen(), free = picked.filter(one => !one.locked);
  if (picked.length && !free.length) return toast("锁住了，先解开");
  if (els.length && board) {
    const marks = free.map(one => one.id), files = each(board, marks, remove);
    commit(how, { files }); select({ boards: [] });
    return;
  }
  const files = free.filter(one => one.kind === "board").map(one => one.id), notes = new Set(free.filter(one => one.kind === "note").map(one => one.id));
  for (const id of [...notes]) if (S.index.notes[id].kind === "section") for (const inside of within(id)) (inside.kind === "board" ? files.push(inside.id) : notes.add(inside.id));
  if (!files.length && !notes.size) return;
  commit(files.length ? `${how} ${files.length} 块` : how, { files: Object.fromEntries(files.map(file => [file, null])), index: draft => { for (const file of files) { delete draft.boards[file]; if (draft.launch?.file === file) delete draft.launch; } draft.order = draft.order.filter(path => draft.boards[path]); for (const id of notes) delete draft.notes[id]; } });
  select();
  const one = lastDone();
  if (files.length) toast(files.length === 1 ? `${how}了一块` : `${how}了 ${files.length} 块`, { label: "放回来", run: () => takeBack(one) }, 9000, "undo");
}
/** What lies in a section and goes with it: half its width and half its height are in. @param {string} id */
export function within(id) {
  const area = areaOf(id), out = /** @type {Array<{ kind: "board" | "note", id: string }>} */ ([]);
  const half = (/** @type {{ x: number, y: number, w: number, h: number }} */ box) => Math.min(box.x + box.w, area.x + area.w) - Math.max(box.x, area.x) >= box.w / 2 && Math.min(box.y + box.h, area.y + area.h) - Math.max(box.y, area.y) >= box.h / 2 && !(box.w >= area.w && box.h >= area.h);
  for (const file of shownBoards()) if (!S.index.boards[file].locked && half(S.index.boards[file])) out.push({ kind: "board", id: file });
  for (const note of shownNotes()) if (note !== id && !S.index.notes[note].locked && half(areaOf(note, false))) out.push({ kind: "note", id: note });
  return out;
}

/** A free file name. @param {string} from @param {(path: string) => boolean} [other] taken as well */
export function freeName(from, other = (/** @type {string} */ _path) => false) {
  // `Board` and `board` are one file on a Mac.
  const all = new Set([...S.files.keys(), ...Object.keys(S.index.boards)].map(path => path.toLowerCase())), taken = (/** @type {string} */ path) => all.has(path.toLowerCase()) || other(path);
  const base = from.replace(/(\.dc)?\.html?$/i, "").replace(/-\d+$/, ""), ending = /(\.dc)?\.html?$/i.exec(from)?.[0] ?? ".dc.html";
  if (!taken(base + ending)) return base + ending;
  let n = 2; while (taken(`${base}-${n}${ending}`)) n++;
  return `${base}-${n}${ending}`;
}
/** @param {{ x: number, y: number, w: number, h: number }} at @param {{ title?: string, html?: string }} [given] @returns {string} */
export function addBoard(at, given = {}) {
  const file = freeName(S.files.size ? "Board.dc.html" : "Main.dc.html"), title = given.title ?? "新的一块", w = Math.round(at.w), h = Math.round(at.h);
  commit("加一块", { files: { [file]: given.html ?? blankBoard(title, w, h) }, index: draft => { draft.boards[file] = { x: Math.round(at.x), y: Math.round(at.y), w, h, title, ...draft.pages.length ? { page: pageId() } : {} }; draft.order.push(file); } });
  select({ boards: [file] });
  return file;
}
export function addNote(/** @type {any} */ note, choose = true) {
  const id = newId();
  commit("加一样", { index: draft => { draft.notes[id] = { ...note, x: Math.round(note.x), y: Math.round(note.y), ...draft.pages.length ? { page: pageId() } : {} }; } });
  if (choose) select({ notes: [id] });
  return id;
}
/** Into the board at a point of it; into its ground, placed where the pointer is. @param {string} board @param {string} piece must say `position: absolute` itself @returns {string | null} its mark */
export function addToBoard(board, piece) {
  const html = text(board), doc = parse(html), ground = elements(doc.scope).find(el => el.tag !== "helmet" && el.tag !== "script" && el.tag !== "style");
  if (!ground) return null;
  let next = html;
  const shown = elOf(board, ground.id), all = elements(doc.scope), at = S.index.boards[board];
  // Only what fills the board can hold it; beside things that stand there loose it goes loose as well.
  if (all.filter(el => !/^(helmet|script|style|link)$/.test(el.tag)).length > 1 || shown && !(shown.offsetWidth >= at.w * 0.9 && shown.offsetHeight >= at.h * 0.6)) {
    commit("加一样", { files: { [board]: insert(html, "", all.length, piece) } });
    select({ board, els: [String(all.length)] });
    return String(all.length);
  }
  if (shown && getComputedStyle(shown).position === "static") next = setStyle(next, ground.id, { position: "relative" });
  const n = elements(/** @type {any} */ (parse(next).byId.get(ground.id))).length;
  next = insert(next, ground.id, n, piece);
  commit("加一样", { files: { [board]: next } });
  const mark = `${ground.id}.${n}`;
  select({ board, els: [mark] });
  return mark;
}

/** Copies beside the originals; `by` moves them. */
export function duplicate(by = { x: 0, y: 0 }) {
  const { board, els } = S.sel;
  if (els.length && board) {
    const files = each(board, els, (html, id) => { const at = place(html, id); return at ? insert(html, at.parent, at.index + 1, outer(html, id)) : html; });
    commit("再来一份", { files });
    // Each copy stands behind its own, and behind the copies made of those before it.
    select({ board, els: els.map(mark => { const { file, id } = owner(board, mark), cut = id.lastIndexOf("."), up = id.slice(0, cut + 1), at = Number(id.slice(cut + 1)); return mark.slice(0, mark.length - id.length) + up + (at + 1 + els.filter(other => { const one = owner(board, other); return one.file === file && one.id.slice(0, one.id.lastIndexOf(".") + 1) === up && Number(one.id.slice(up.length)) < at; }).length); }) });
    return;
  }
  const boards = [...S.sel.boards], notes = new Set(S.sel.notes);
  for (const id of [...notes]) if (S.index.notes[id]?.kind === "section") for (const inside of within(id)) inside.kind === "board" ? boards.includes(inside.id) || boards.push(inside.id) : notes.add(inside.id);
  if (!boards.length && !notes.size) return;
  const files = /** @type {Record<string, string>} */ ({}), made = /** @type {string[]} */ ([]), stuck = /** @type {string[]} */ ([]);
  commit("再来一份", {
    files: Object.fromEntries(boards.map(file => { const name = freeName(file, path => path in files); files[name] = text(file); return [name, text(file)]; })),
    index: draft => {
      const names = Object.keys(files);
      boards.forEach((file, i) => { const from = draft.boards[file], spot = by.x || by.y ? { x: from.x + by.x, y: from.y + by.y } : beside(draft, from); draft.boards[names[i]] = { ...from, ...spot, locked: undefined, title: from.title ? `${from.title.replace(/ \d+$/, "")} ${nextNumber(from.title, draft)}` : undefined }; draft.order.push(names[i]); made.push(names[i]); });
      for (const id of notes) { const next = newId(); draft.notes[next] = { ...draft.notes[id], x: draft.notes[id].x + (by.x || by.y ? by.x : 24), y: draft.notes[id].y + (by.x || by.y ? by.y : 24), locked: undefined }; stuck.push(next); }
    },
  });
  select({ boards: made, notes: stuck });
}
function beside(/** @type {any} */ index, /** @type {any} */ from) { const spot = { x: from.x + from.w + GAP.x, y: from.y }, others = boardsOn(index, from.page).map(path => index.boards[path]); return others.some(box => spot.x < box.x + box.w + 40 && box.x < spot.x + from.w + 40 && spot.y < box.y + box.h + 40 && box.y < spot.y + from.h + 40) ? freeSpot(index, from.page, from.w, from.h) : spot; }
function nextNumber(/** @type {string} */ title, /** @type {any} */ index) { const base = title.replace(/ \d+$/, ""), used = new Set(Object.values(index.boards).map((/** @type {any} */ board) => board.title)); let n = 2; while (used.has(`${base} ${n}`)) n++; return n; }

/** Where an element stands among its siblings. @param {string} html @param {string} id */
export function place(html, id) { const el = parse(html).byId.get(id); if (!el?.parent) return null; const doc = parse(html), parent = id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : ""; return { parent, index: Number(id.slice(id.lastIndexOf(".") + 1)), count: elements(parent === "" ? doc.scope : /** @type {any} */ (doc.byId.get(parent))).length }; }

/** Placed by a number of its own, not by what stands before it. @param {Element} el */
export const free = el => { const look = getComputedStyle(el); return /absolute|fixed/.test(look.position) || look.position === "relative" && !!(/** @type {HTMLElement} */ (el).style.left || /** @type {HTMLElement} */ (el).style.top); };
export const PLACE = ["left", "top", "right", "bottom", "inset"];
/** Where each chosen element comes to stand when it goes by this much; null for one that does not go. @param {number} dx @param {number} dy @returns {Array<Record<string, string | null> | null>} */
export function reach(dx, dy) {
  const { board, els } = S.sel;
  return els.map(mark => {
    const el = board ? elOf(board, mark) : null;
    if (!board || !el || !free(el) || el.closest("[data-locked]")) return null;
    if (workedOut(board, mark, PLACE)) { askInstead(); return null; }
    const look = getComputedStyle(el);
    return { ...dx ? { left: `${Math.round((parseFloat(look.left) || 0) + dx)}px`, right: null } : {}, ...dy ? { top: `${Math.round((parseFloat(look.top) || 0) + dy)}px`, bottom: null } : {} };
  });
}
/** Each chosen element by the same distance from where it stands itself; `goes`: worked out before, for copies that are not drawn yet. @param {number} dx @param {number} dy */
export function shiftEls(dx, dy, label = "挪位置", joined = false, goes = reach(dx, dy)) {
  const { board, els } = S.sel;
  if (!board) return;
  const to = /** @type {Map<string, Record<string, string | null>>} */ (new Map());
  for (const [i, mark] of els.entries()) {
    const go = goes[i];
    if (!go) continue;
    to.set(mark, go);
    for (const one of elsOf(board, mark)) for (const [prop, value] of Object.entries(go)) if (value) one.style.setProperty(prop, value); else one.style.removeProperty(prop);
  }
  if (!to.size) return;
  commit(label, { files: each(board, [...to.keys()], (html, id, mark) => setStyle(html, id, to.get(mark) ?? {})) }, { ...joined ? { merge: `shift:${els.join()}` } : {}, drawn: !needsAnew(board) });
}

/** By some distance: boards and notes on the wall, elements that are placed freely inside their board, others one place on among their siblings. */
export function nudge(/** @type {number} */ dx, /** @type {number} */ dy) {
  const { board, els } = S.sel;
  if (els.length && board) {
    const el = elOf(board, els[0]);
    if (!el) return;
    if (free(el) || els.length > 1) return shiftEls(dx, dy, "挪一下", true);
    if (els.length === 1) step(dx + dy > 0 ? 1 : -1);
    return;
  }
  shift(chosenLoose(), dx, dy, "nudge");
}
/** Boards and notes that are chosen, with what lies in chosen sections. */
export function chosenLoose() {
  const boards = new Set([...S.sel.boards].filter(file => !S.index.boards[file]?.locked)), notes = new Set([...S.sel.notes].filter(id => !S.index.notes[id]?.locked));
  for (const id of [...notes]) if (S.index.notes[id]?.kind === "section") for (const inside of within(id)) (inside.kind === "board" ? boards : notes).add(inside.id);
  return { boards: [...boards], notes: [...notes] };
}
/** Those of them that are still there: an agent may have taken one away during the pull. @param {any} draft @param {{ boards: Iterable<string>, notes: Iterable<string> }} what @returns {any[]} */
export const standing = (draft, what) => [...[...what.boards].map(file => draft.boards[file]), ...[...what.notes].map(id => draft.notes[id])].filter(Boolean);
/** @param {{ boards: string[], notes: string[] }} what */
export const shift = (what, /** @type {number} */ dx, /** @type {number} */ dy, merge = "") => commit("挪位置", { index: draft => { for (const at of standing(draft, what)) { at.x = Math.round(at.x + dx); at.y = Math.round(at.y + dy); } } }, merge ? { merge: `${merge}:${what.boards.join()}:${what.notes.join()}` } : {});

/** One place on or back among its siblings; boards and notes to the front or back. @param {1 | -1} by */
export function step(by, all = false) {
  const { board, els } = S.sel;
  if (els.length === 1 && board) {
    const { file, id } = owner(board, els[0]), at = place(text(file), id);
    if (!at) return;
    const to = all ? by > 0 ? at.count - 1 : 0 : at.index + by;
    if (to < 0 || to >= at.count) return;
    commit("换前后", { files: { [file]: move(text(file), id, at.parent, by > 0 ? to + 1 : to) } });
    select({ board, els: [els[0].slice(0, els[0].length - id.length) + (at.parent ? `${at.parent}.` : "") + to] });
    return;
  }
  const picked = S.index.order.filter(path => S.sel.boards.has(path));
  if (picked.length) commit("换前后", { index: draft => {
    if (all) { const rest = draft.order.filter(path => !picked.includes(path)); draft.order = by > 0 ? [...rest, ...picked] : [...picked, ...rest]; return; }
    const list = [...draft.order]; for (const path of by > 0 ? [...picked].reverse() : picked) { const i = list.indexOf(path), j = i + by; if (j >= 0 && j < list.length && !picked.includes(list[j])) [list[i], list[j]] = [list[j], list[i]]; } draft.order = list;
  } });
}
/** @param {string} board @param {string} mark @param {string} parent mark of the new holder, "" for the board @param {number} index */
export function putInto(board, mark, parent, index) {
  const from = owner(board, mark), into = parent === "" ? { file: board, id: "" } : owner(board, parent);
  if (from.file !== into.file) return toast("这一件是从别的块拿来的，挪不进这里");
  const html = text(from.file), piece = outer(html, from.id), next = move(html, from.id, into.id, index);
  if (next === html) return;
  commit("挪位置", { files: { [from.file]: next } });
  // Found again by what it is: the same text, in the holder it was put into.
  const doc = parse(next), found = [...doc.byId.values()].find(el => next.slice(el.start, el.end) === piece && doc.byId.has(el.id) && el.start >= 0 && (el.id.lastIndexOf(".") < 0 ? "" : el.id.slice(0, el.id.lastIndexOf("."))).split(".").length === into.id.split(".").length) ?? [...doc.byId.values()].find(el => next.slice(el.start, el.end) === piece);
  select(found ? { board, els: [mark.slice(0, mark.length - from.id.length) + found.id] } : {});
}

/** @param {"row" | "column" | "grid" | "group"} how */
export function group(how = "group") {
  const { board, els } = S.sel;
  if (!board || !els.length) return;
  const parts = els.map(mark => owner(board, mark)), file = parts[0].file, parents = new Set(parts.map(part => part.id.slice(0, Math.max(0, part.id.lastIndexOf(".")))));
  if (parents.size !== 1 || parts.some(part => part.file !== file)) return toast("不在同一层里，合不到一起");
  const areas = els.map(mark => elOf(board, mark)).filter(el => !!el), free = areas.every(el => /absolute/.test(getComputedStyle(el).position));
  if (free && how === "group" && els.some(mark => workedOut(board, mark, PLACE))) return askInstead();
  let html = text(file), open = `<div data-group style="${how === "row" ? "display: flex; gap: 16px; align-items: center" : how === "column" ? "display: flex; flex-direction: column; gap: 16px" : how === "grid" ? "display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px" : ""}">`;
  if (free) {
    const at = areas.map(spotOf), left = Math.min(...at.map(one => one.x)), top = Math.min(...at.map(one => one.y)), right = Math.max(...at.map(one => one.x + one.w)), bottom = Math.max(...at.map(one => one.y + one.h));
    parts.forEach((part, i) => { html = setStyle(html, part.id, how === "group" ? { left: `${at[i].x - left}px`, top: `${at[i].y - top}px`, right: null, bottom: null } : { position: null, left: null, top: null }); });
    open = open.replace('style="', `style="position: absolute; left: ${left}px; top: ${top}px; width: ${right - left}px; height: ${bottom - top}px${how === "group" ? "" : "; "}`);
  } else if (how === "group") open = "<div data-group>";
  const first = [...parts].sort((a, b) => compare(a.id, b.id))[0].id;
  commit("合到一起", { files: { [file]: wrap(html, parts.map(part => part.id), open, "</div>") } });
  select({ board, els: [els[0].slice(0, els[0].length - parts[0].id.length) + first] });
}
export function ungroup() {
  const { board, els } = S.sel;
  if (!board || els.length !== 1) return;
  const { file, id } = owner(board, els[0]), el = elOf(board, els[0]);
  if (!el?.children.length) return;
  let html = text(file);
  const at = place(html, id), look = getComputedStyle(el);
  if (look.position === "absolute") [...el.children].forEach(kid => { if (getComputedStyle(kid).position === "absolute") html = setStyle(html, owner(board, markOf(kid)).id, { left: `${spotOf(kid).x + spotOf(el).x}px`, top: `${spotOf(kid).y + spotOf(el).y}px` }); });
  const n = el.children.length;
  commit("拆开", { files: { [file]: unwrap(html, id) } });
  if (at) select({ board, els: Array.from({ length: n }, (_, i) => els[0].slice(0, els[0].length - id.length) + (at.parent ? `${at.parent}.` : "") + (at.index + i)) });
}

export function lock(/** @type {boolean} */ to) {
  const { board, els } = S.sel;
  if (board && els.length) return void commit(to ? "锁住" : "解开", { files: each(board, els, (html, id) => setAttr(html, id, "data-locked", to ? "" : null)) });
  commit(to ? "锁住" : "解开", { index: draft => { for (const at of standing(draft, S.sel)) if (to) at.locked = true; else delete at.locked; } });
}
/** @param {"x" | "y"} axis */
export function flip(axis) {
  const { board, els } = S.sel;
  if (!board) return;
  for (const mark of els) { const now = elOf(board, mark)?.style.transform ?? "", part = axis === "x" ? "scaleX(-1)" : "scaleY(-1)"; const rest = now.includes(part) ? now.replace(part, "").trim() : `${now} ${part}`.trim(); style({ transform: rest || null }, "翻过来"); }
}
/** @param {"left" | "center" | "right" | "top" | "middle" | "bottom" | "across" | "down"} how */
export function align(how) {
  const { board, els } = S.sel, all = chosen().filter(one => !one.locked).map(one => one.kind === "note" ? { ...one, area: areaOf(one.id, false) } : one);
  if (all.length < 2) {
    // One free thing lines up with its board.
    if (all.length !== 1 || all[0].kind !== "el" || !board) return;
    const el = elOf(board, els[0]), holder = /** @type {HTMLElement | null} */ (el && holderOf(el));
    if (!el || !holder || getComputedStyle(el).position !== "absolute") return;
    const own = spotOf(el);
    return void style(how === "left" ? { left: "0px", right: null } : how === "center" ? { left: `${Math.round((holder.clientWidth - own.w) / 2)}px`, right: null } : how === "right" ? { left: `${holder.clientWidth - own.w}px`, right: null } : how === "top" ? { top: "0px", bottom: null } : how === "middle" ? { top: `${Math.round((holder.clientHeight - own.h) / 2)}px`, bottom: null } : { top: `${holder.clientHeight - own.h}px`, bottom: null }, "对齐");
  }
  const x = Math.min(...all.map(one => one.area.x)), y = Math.min(...all.map(one => one.area.y)), right = Math.max(...all.map(one => one.area.x + one.area.w)), bottom = Math.max(...all.map(one => one.area.y + one.area.h));
  const by = /** @type {Map<string, { dx: number, dy: number }>} */ (new Map());
  if (how === "across" || how === "down") {
    const side = how === "across" ? "w" : "h", from = how === "across" ? "x" : "y", list = [...all].sort((a, b) => a.area[from] - b.area[from]), room = (how === "across" ? right - x : bottom - y) - list.reduce((sum, one) => sum + one.area[side], 0), gap = room / (list.length - 1);
    let at = how === "across" ? x : y;
    for (const one of list) { by.set(one.id, how === "across" ? { dx: at - one.area.x, dy: 0 } : { dx: 0, dy: at - one.area.y }); at += one.area[side] + gap; }
  } else for (const { id, area } of all) by.set(id, { dx: how === "left" ? x - area.x : how === "center" ? (x + right) / 2 - area.x - area.w / 2 : how === "right" ? right - area.x - area.w : 0, dy: how === "top" ? y - area.y : how === "middle" ? (y + bottom) / 2 - area.y - area.h / 2 : how === "bottom" ? bottom - area.y - area.h : 0 });
  if (board && els.some(mark => workedOut(board, mark, PLACE))) return askInstead();
  if (board && els.length) return void commit("对齐", { files: each(board, els, (html, id) => { const mark = els.find(item => owner(board, item).id === id), el = mark ? elOf(board, mark) : null, go = mark ? by.get(mark) : null; return el && go && getComputedStyle(el).position === "absolute" ? setStyle(html, id, { left: `${Math.round(spotOf(el).x + go.dx)}px`, top: `${Math.round(spotOf(el).y + go.dy)}px`, right: null, bottom: null }) : html; }) });
  commit("对齐", { index: draft => { for (const [id, go] of by) { const at = draft.boards[id] ?? draft.notes[id]; at.x = Math.round(at.x + go.dx); at.y = Math.round(at.y + go.dy); } } });
}
export function tidyUp() {
  const files = S.sel.boards.size > 1 ? [...S.sel.boards] : shownBoards(), at = tidied(files.filter(file => !S.index.boards[file].locked).map(id => ({ id, ...S.index.boards[id] })));
  commit("排整齐", { index: draft => { for (const [id, spot] of Object.entries(at)) Object.assign(draft.boards[id], spot); } });
}

// ---------------------------------------------------------------------------------------------------------------------
// Pages

export function addPage(name = `第 ${S.index.pages.length + 1} 页`) {
  const id = newPageId();
  commit("加一页", { index: draft => { if (!draft.pages.length) firstPage(draft); draft.pages.push({ id, name: draft.pages.some(page => page.name === name) ? `第 ${draft.pages.length + 1} 页` : name }); } });
  return id;
}
const newPageId = () => { let id = ""; do id = `p${Math.random().toString(36).slice(2, 7)}`; while (S.index.pages.some(page => page.id === id)); return id; };
/** Until now everything stood on the one page there was; it gets a name. */
function firstPage(/** @type {any} */ draft) { draft.pages.push({ id: "p1", name: "第 1 页" }); }
/** @param {string} id @param {string} name */
export const renamePage = (id, name) => commit("改页名", { index: draft => { if (!draft.pages.length) firstPage(draft); const page = draft.pages.find(item => item.id === id) ?? draft.pages[0]; page.name = name; } });
/** @param {string} id @param {-1 | 1} by */
export const movePage = (id, by) => commit("换页的先后", { index: draft => {
  const i = draft.pages.findIndex(page => page.id === id), j = i + by;
  if (i < 0 || j < 0 || j >= draft.pages.length) return;
  // What names no page belongs to the first one: named before another becomes the first.
  const first = draft.pages[0].id; for (const item of [...Object.values(draft.boards), ...Object.values(draft.notes)]) item.page ??= first;
  [draft.pages[i], draft.pages[j]] = [draft.pages[j], draft.pages[i]];
} });
export function removePage(/** @type {string} */ id) {
  if (S.index.pages.length < 2) return toast("只剩这一页了");
  const files = boardsOn(S.index, id), name = S.index.pages.find(page => page.id === id)?.name ?? "";
  commit(`删掉“${name}”这一页`, { files: Object.fromEntries(files.map(file => [file, null])), index: draft => {
    const first = draft.pages[0].id; for (const item of [...Object.values(draft.boards), ...Object.values(draft.notes)]) item.page ??= first;
    for (const file of files) delete draft.boards[file];
    draft.order = draft.order.filter(path => draft.boards[path]);
    for (const [key, note] of Object.entries(draft.notes)) if (note.page === id) delete draft.notes[key];
    draft.pages = draft.pages.filter(page => page.id !== id);
  } });
  const one = lastDone();
  toast(`删掉了“${name}”和上面的 ${files.length} 块`, { label: "放回来", run: () => takeBack(one) }, 9000, "undo");
}
/** @param {string} id */
export function duplicatePage(id) {
  const from = S.index.pages.find(page => page.id === id), files = boardsOn(S.index, id), next = newPageId(), made = /** @type {Record<string, string>} */ ({});
  for (const file of files) made[freeName(file, path => path in made)] = text(file);
  commit("再来一页", { files: made, index: draft => {
    if (!draft.pages.length) firstPage(draft);
    const names = Object.keys(made), at = Math.max(0, draft.pages.findIndex(page => page.id === id));
    draft.pages.splice(at + 1, 0, { id: next, name: `${from?.name ?? "第 1 页"} 2` });
    files.forEach((file, i) => { draft.boards[names[i]] = { ...draft.boards[file], page: next }; draft.order.push(names[i]); });
    for (const [key, note] of Object.entries(S.index.notes)) if (pageOf(S.index, note.page) === pageOf(S.index, id)) draft.notes[newId()] = { ...draft.notes[key], page: next };
  } });
  return next;
}
export function toPage(/** @type {string} */ id) { const what = chosenLoose(); commit("挪到别的页", { index: draft => { for (const at of standing(draft, what)) at.page = id; } }); select(); }

/** Whether the words of this element are its own, to be typed over. @param {string} board @param {string} mark */
export function ownWords(board, mark) { const { file, id } = owner(board, mark), html = text(file), el = parse(html).byId.get(id); return !!el && !el.raw && !hasHole(html.slice(el.openEnd, el.closeStart)) && !/<(sc-|dc-import)/.test(html.slice(el.openEnd, el.closeStart)); }
/** @param {string} board @param {string} mark @param {string} inner */
export function setWords(board, mark, inner, drawn = true) { const { file, id } = owner(board, mark); return commit("改字", { files: { [file]: setInner(text(file), id, inner) } }, { drawn: drawn && file === board && !needsAnew(board) }); }
export { text as textOf };

// ---------------------------------------------------------------------------------------------------------------------
// Where a press leads, and tables

/** The link round an element, whether it is one itself or stands alone in one. @param {string} board @param {string} mark */
export function linkOf(board, mark) {
  const { file, id } = owner(board, mark), el = parse(text(file)).byId.get(id);
  if (!el) return null;
  if (el.tag === "a") return { file, id, href: attr(el, "href")?.value ?? "", own: true };
  return el.parent?.tag === "a" && elements(el.parent).length === 1 ? { file, id: el.parent.id, href: attr(el.parent, "href")?.value ?? "", own: false } : null;
}
/** @param {string} to a board, an address, or nothing */
export function leadTo(to) {
  const { board, els } = S.sel;
  if (!board || els.length !== 1) return;
  const { file, id } = owner(board, els[0]), html = text(file), had = linkOf(board, els[0]), front = els[0].slice(0, els[0].length - id.length);
  if (had) {
    if (to) return void commit("点了去哪", { files: { [file]: setAttr(html, had.id, "href", to) } });
    commit("哪也不去", { files: { [file]: had.own ? setAttr(html, had.id, "href", null) : unwrap(html, had.id) } });
    if (!had.own) select({ board, els: [front + had.id] });
    return;
  }
  if (!to) return;
  commit("点了去哪", { files: { [file]: wrap(html, [id], `<a href="${to.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" style="display: contents; color: inherit; text-decoration: none">`, "</a>") } });
  select({ board, els: [`${front}${id}.0`] });
}

/** The cell the chosen thing is in, and its row and column. */
export function cellAt() {
  const { board, els } = S.sel, el = board && els.length === 1 ? elOf(board, els[0]) : null, cell = el?.closest("td, th"), row = cell?.parentElement, table = cell?.closest("table");
  if (!board || !cell || !row || !table || !markOf(cell)) return null;
  return { board, table: markOf(table), row: markOf(row), column: [...row.children].indexOf(cell), rows: table.querySelectorAll("tr").length, columns: row.children.length };
}
/** @param {"row" | "column"} what @param {1 | -1} by one more after it, or it away */
export function changeTable(what, by) {
  const at = cellAt();
  if (!at) return;
  const { file, id } = owner(at.board, at.table), html = text(file), doc = parse(html), table = doc.byId.get(id);
  if (!table) return;
  if (hasHole(html.slice(table.openEnd, table.closeStart)) || /<sc-for/.test(html.slice(table.start, table.end))) return toast("这张表是算出来的，说一句让智能体改");
  const rows = /** @type {any[]} */ ([]), look = (/** @type {any} */ el) => { for (const kid of elements(el)) if (kid.tag === "tr") rows.push(kid); else if (/^(thead|tbody|tfoot)$/.test(kid.tag)) look(kid); };
  look(table);
  const empty = (/** @type {any} */ cell) => `${html.slice(cell.start, cell.openEnd)}<br>${html.slice(cell.closeStart, cell.end)}`, here = owner(at.board, at.row).id;
  let next = html;
  if (what === "row") {
    const row = rows.find(one => one.id === here);
    if (!row || by < 0 && rows.length < 2) return;
    if (by < 0) next = remove(html, row.id);
    else { const spot = place(html, row.id); if (spot) next = insert(html, spot.parent, spot.index + 1, html.slice(row.start, row.openEnd) + elements(row).map(empty).join("").replace(/<th(\s|>)/g, "<td$1").replace(/<\/th>/g, "</td>").replace(/font-weight: ?600; ?|background: ?#f3f4f6;? ?/g, "") + html.slice(row.closeStart, row.end)); }
  } else for (const row of [...rows].reverse()) {
    const cells = elements(row), cell = cells[Math.min(at.column, cells.length - 1)];
    if (!cell || by < 0 && cells.length < 2) continue;
    next = by < 0 ? remove(next, cell.id) : insert(next, row.id, cells.indexOf(cell) + 1, empty(cell));
  }
  commit(by > 0 ? "表格加一格" : "表格去一格", { files: { [file]: next } });
  if (by < 0) select({ boards: [at.board] });
}

/** A box made taller or lower. One that holds only words with as much room above as below keeps them in its middle: the room grows, not the box round it.
 * @param {HTMLElement} el @param {number} tall @param {string} [was] its own style before the hand was on it @returns {Record<string, string>} */
export function tallBy(el, tall, was = el.style.cssText) {
  const now = el.style.cssText; el.style.cssText = was;
  const look = getComputedStyle(el), above = parseFloat(look.paddingTop), below = parseFloat(look.paddingBottom), inner = el.offsetHeight - above - below, room = (tall - inner) / 2, words = [...el.children].every(kid => getComputedStyle(kid).display === "inline" || kid.localName === "br") && !!el.textContent?.trim();
  const pads = words && !el.style.height && above > 0 && Math.abs(above - below) < 1 && room >= 0 && look.boxSizing;
  el.style.cssText = now;
  return pads ? { "padding-top": `${Math.round(room * 10) / 10}px`, "padding-bottom": `${Math.round(room * 10) / 10}px` } : { height: `${tall}px`, ...look.boxSizing !== "border-box" ? { "box-sizing": "border-box" } : {} };
}
