// Pointing at a place and saying something about it. What was said stays in the folder, where any agent finds it, and its answer comes back to the same place.
import { bounds, nameOf, numbered, numbers, overlap } from "../../board/format.mjs";
import { S, emit, on, select, shownNotes } from "../base/store.mjs";
import { everything, fit, openRoom, stageBox, toStage } from "../wall/camera.mjs";
import { boxOf, callIt, elOf, isDrawn, isGround, markOf, owner, wordsOf } from "../wall/frames.mjs";
import { textOf } from "../edit/edit.mjs";
import { refind } from "../../board/merge.mjs";
import { LIKE, like } from "../../board/follow.mjs";
import { areaOf, kindOf } from "../wall/notes.mjs";
import { begunAt, chosen, found, pinBox, placeOf, ringAt, ringOf, setPin, setRing } from "../wall/overlay.mjs";
import { areaIn, noted, nthOf } from "../wall/ring.mjs";
import { net } from "../base/net.mjs";
import { clamp, h, icon, iconButton, menu, toast, unlessPressed } from "../base/ui.mjs";

/** @typedef {import("../../service/folder.mjs").Thread} Thread */
/** @type {HTMLElement} */ let stage;
/** @type {null | { box: HTMLElement, spot: () => { x: number, y: number } | null, id: number, place: any, over: boolean, about?: () => Area | null, anew?: (thread: Thread) => void }} */
let open = null;
/** What was written and not sent, by place, so that a slip does not lose it. @type {Map<string, string>} */
const drafts = new Map();

export function startComments(/** @type {HTMLElement} */ stageEl) {
  stage = stageEl;
  on("camera", stand); on("pressed", () => shut()); on("page", () => shut());
  on("said", unlessPressed(() => [open?.box], () => { if (open?.id) { const thread = S.threads.find(item => item.id === open?.id); if (thread) open.anew?.(thread); else shut(); } }));
}
export function shut() { if (!open) return; const area = /** @type {HTMLTextAreaElement | null} */ (open.box.querySelector("textarea")); if (area?.dataset.key) area.value.trim() ? drafts.set(area.dataset.key, area.value) : drafts.delete(area.dataset.key); const { place } = open; open.box.remove(); open = null; if (area?.dataset.key && place) remember(area.dataset.key, place); setPin(0); setRing(null); }
const SHELF = "canvas-begun";
/** Words that were begun outlive the page itself: it may be shut, or the whole browser. */
function shelve() {
  const field = /** @type {HTMLTextAreaElement | null | undefined} */ (open?.box.querySelector("textarea")), all = new Map([...S.drafts].map(([key, at]) => [key, [drafts.get(key) ?? "", at]]));
  if (open?.place && field?.dataset.key && field.value.trim()) all.set(field.dataset.key, [field.value, open.place]);
  try { if (all.size) localStorage.setItem(SHELF, JSON.stringify({ root: S.root, all: [...all] })); else localStorage.removeItem(SHELF); } catch { /* shown where nothing may be kept */ }
}
/** Those of the last time, once the canvas is read. An older program kept only the place of what they are about. */
export function takeUp() {
  try { const { root, all } = JSON.parse(localStorage.getItem(SHELF) ?? "{}"); if (root !== S.root) return; for (const [key, [text, at]] of all) if (!at.file || S.index.boards[at.file]) { const { mark, things, ...own } = at; drafts.set(key, text); S.drafts.set(key, at.said ? at : { ...own, one: !!mark, said: mark ? [{ el: mark }] : things ?? [] }); } if (S.drafts.size) emit("said"); } catch { /* none, or not of this program */ }
}
/** Counted from the board or the note, so that it goes along with it; and what it is about says, since ids are places. As it is when the box is opened: the board may be another by the time it is shut. @param {Place} at */
function placed(at) {
  const own = at.note ?? at.section, area = own ? S.index.notes[own] && areaOf(own) : at.file ? S.index.boards[at.file] : { x: 0, y: 0 }, { el, things, ...rest } = at;
  return area ? { ...rest, one: !!el, said: noted(at.file, el ? [{ el: markOf(el) }] : things ?? []), x: at.x - area.x, y: at.y - area.y } : null;
}
/** Where words that were begun wait. @param {string} key @param {any} place */
function remember(key, place) {
  if (drafts.has(key)) S.drafts.set(key, place); else S.drafts.delete(key);
  shelve();
}
/** What was spoken of, if it is there still: what has only taken its place is another thing. @param {any} thing @param {string} file */
const still = (thing, file) => { const el = found({ ...thing, file }, true) ?? found({ ...thing, file }); return el && (!thing.quote || like(thing.quote, wordsOf(el).slice(0, 400)) >= LIKE) ? el : null; };
/** @param {string} key */
export async function openDraft(key) {
  // What was begun in the box that is open is put by first: it may be these very words.
  shut();
  const at = S.drafts.get(key), board = at?.file ? S.index.boards[at.file] : null;
  if (!at || !begunAt(at)) return;
  if (board?.page && board.page !== (S.page ?? S.index.pages[0]?.id)) { S.page = board.page; emit("page"); }
  // What it is about is looked for on the board itself, which comes up only where one is looking.
  if (board && !isDrawn(at.file)) fit(board, { most: 1 });
  for (let i = 0; i < 40 && at.file && S.index.boards[at.file] && !isDrawn(at.file); i++) await new Promise(done => setTimeout(done, 50));
  // Somebody who has begun something else by then is not taken away from it.
  const now = begunAt(at); if (!now || open || S.drafts.get(key) !== at) return;
  const { one, said, ...rest } = at; if (at.file && said.some((/** @type {any} */ thing) => thing.el) && !isDrawn(at.file)) return toast(`“${nameOf(S.index, at.file)}”还没画出来，等一下再点`);
  const things = said.flatMap((/** @type {any} */ thing) => { if (thing.file || thing.note) return [thing.file ? { file: thing.file } : { note: thing.note }]; const el = still(thing, at.file); return el ? [{ el: markOf(el) }] : []; });
  const place = { ...rest, el: one && things[0] ? elOf(at.file, things[0].el) : null, ...at.ring ? { things } : {}, x: now.x, y: now.y }, spot = toStage(place.x + (at.ring?.w ?? 0), place.y), room = stageBox();
  if (spot.x < 0 || spot.y < 0 || spot.x > room.width - 320 || spot.y > room.height) fit(at.file ? S.index.boards[at.file] : at.ring ? { x: place.x, y: place.y, ...at.ring } : { x: place.x - 400, y: place.y - 250, w: 800, h: 500 }, { most: 1 });
  S.drafts.delete(key); sayAt(place, key);
}
export const saying = () => !!open;
/** Words written and not sent: in the box that is open, or in one that was shut. */
export const unsent = () => drafts.size > 0 || !!open?.box.querySelector("textarea")?.value.trim();
function stand() {
  if (!open) return;
  const at = open.spot();
  if (!at) return;
  const room = stageBox(), size = open.box.getBoundingClientRect(), { w, h, below } = openRoom(), put = (/** @type {number} */ x, /** @type {number} */ y) => { if (open) Object.assign(open.box.style, { left: `${x}px`, top: `${y}px` }); };
  // Opened from the list, it stands over the list: what it is about is not covered by it.
  if (open.over && (below || w < room.width)) return below ? put(12, h + 8) : put(room.width - 296, 56);
  const most = { x: Math.max(12, w - size.width - 12), y: Math.max(60, h - size.height - 16) }, x = at.x + 30 > most.x ? at.x - size.width - 14 : at.x + 30, y = clamp(at.y - 30, 60, most.y);
  // Where there is no room beside what it is about, it goes under it, or over it: the words one speaks of stay to be read.
  const about = open.about?.(), hides = about && overlap({ x: clamp(x, 12, most.x), y, w: size.width, h: size.height }, about);
  if (hides && about.h < h * 0.5) { const under = about.y + about.h + 10, over = about.y - size.height - 10; if (under <= most.y) return put(clamp(about.x, 12, most.x), under); if (over >= 60) return put(clamp(about.x, 12, most.x), over); }
  if (hides && about.x - size.width - 14 >= 12) return put(about.x - size.width - 14, y);
  put(clamp(x, 12, most.x), y);
}
function put(/** @type {HTMLElement} */ box, /** @type {() => { x: number, y: number } | null} */ spot, id = 0, /** @type {Place | null} */ at = null, /** @type {(() => Area | null) | undefined} */ about = undefined) {
  shut();
  box.addEventListener("pointerdown", event => event.stopPropagation()); box.addEventListener("wheel", event => event.stopPropagation());
  box.addEventListener("keydown", event => { event.stopPropagation(); if (event.key === "Escape") { event.preventDefault(); shut(); stage.focus({ preventScroll: true }); } });
  stage.append(box); open = { box, spot, id, place: at && placed(at), about, over: false }; stand();
  const field = box.querySelector("textarea"); if (field) { grow(field); field.focus({ preventScroll: true }); }
}
const grow = (/** @type {HTMLTextAreaElement} */ field) => { field.style.height = "auto"; field.style.height = `${field.scrollHeight}px`; stand(); };
/** What is on its way, by the place it was written at. `edited`: its words were taken out of the field since, so what stands there is all new. `pressed`: Enter was
 * pressed there again meanwhile, and this stood there then. @type {Map<string, { all: string, edited: boolean, pressed: string | null }>} */
const going = new Map();
/** Says what stands in a field. Only what was said goes out of it: what was typed on meanwhile, or changed, stays.
 * @param {string} key @param {string} all @param {(text: string) => Promise<Thread | void>} send @returns {Promise<void>} */
async function carry(key, all, send) {
  const on = { all, edited: false, pressed: /** @type {string | null} */ (null) }, after = (/** @type {string} */ now) => !on.edited && now.startsWith(all) ? now.slice(all.length) : now;
  going.set(key, on);
  let made, sent = false;
  try {
    made = await send(all.trim()); sent = true;
    const box = /** @type {HTMLTextAreaElement | null | undefined} */ (open?.box.querySelector("textarea")), here = box?.dataset.key === key ? box : null;
    // The box may have been shut meanwhile, or opened anew with the same words in it.
    const now = here ? here.value : drafts.get(key) ?? "", rest = after(now), to = made ? `thread:${made.id}` : key;
    // Its thread may have been opened by then, for others tell of it too, and be open still or shut: what was typed on goes before what was written there.
    const there = !made ? "" : box?.dataset.key === to ? box.value : drafts.get(to) ?? "", both = there.trim() ? `${rest}\n${there}` : rest;
    drafts.delete(key); S.drafts.delete(key); if (rest.trim()) drafts.set(to, both);
    // The box of a new one is gone once it is said: what was typed on is the next word on it. Another box is left alone.
    // The hand may be in the middle of a word there.
    if (made && rest.trim() && box?.dataset.key === to) { if (there.trim()) box.setRangeText(`${rest}\n`, 0, 0, "preserve"); else box.value = both; grow(box); }
    if (made) { const id = made.id; if (here) open = shutWith(); if (!S.threads.some(item => item.id === id)) S.threads = [...S.threads, made]; emit("said"); emit("bars"); if (here && rest.trim()) showThread(id); }
    else if (here) { here.value = rest; grow(here); }
    shelve();
  } catch (error) { toast(`没有说上：${/** @type {Error} */ (error).message}`); }
  const { pressed } = on; going.delete(key);
  if (!sent || pressed === null) return;
  // Enter was pressed again while this was on its way: what had been typed by then is said next, unless more was typed since, which waits to be sent.
  const more = after(pressed), next = made ? `thread:${made.id}` : key, field = /** @type {HTMLTextAreaElement | null | undefined} */ (open?.box.querySelector("textarea"));
  const left = field?.dataset.key === next ? field.value : drafts.get(next), id = made?.id;
  if (more.trim() && left === more) await carry(next, more, id ? async text => { await net.reply(id, text); } : send);
}
function writer(/** @type {string} */ key, /** @type {string} */ label, /** @type {(text: string) => Promise<Thread | void>} */ send) {
  // The hand stays in the field, whatever was pressed to send.
  const go = async () => { const all = field.value; if (!all.trim()) return; field.focus({ preventScroll: true }); const on = going.get(key); if (on) { on.pressed = all; return; } button.disabled = true; await carry(key, all, send); button.disabled = false; };
  /** A change that begins at this place reaches into the words that are on their way. */
  const touched = (/** @type {number | null} */ from) => { const on = going.get(key); if (on && from !== null && from < on.all.length) on.edited = true; };
  const field = /** @type {HTMLTextAreaElement} */ (/** @type {unknown} */ (h("textarea", { rows: 2, placeholder: label, "aria-label": label, value: drafts.get(key) ?? "", data: { key }, onbeforeinput: () => touched(field.selectionStart), oninput: () => { touched(field.value.startsWith(going.get(key)?.all ?? "") ? null : 0); grow(field); shelve(); }, onkeydown: (/** @type {KeyboardEvent} */ event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void go(); } } })));
  const button = h("button.tb.main", { type: "button", onclick: () => void go() }, icon("send", 15), "说");
  return { field, button };
}

/** @typedef {{ file?: string, el?: HTMLElement | null, note?: string, section?: string, x: number, y: number, words?: string, ring?: { w: number, h: number }, things?: import("../wall/ring.mjs").Thing[] }} Place */
/** @param {Place} at @param {string} [again] the name under which its words wait */
export function sayAt(at, again = "") {
  shut();
  // A ring is drawn from its corner. Round one thing, it is that thing one speaks of.
  const ring = at.ring ? { x: at.x, y: at.y, ...at.ring } : null, things = (ring && at.things || []).filter(thing => areaIn(at.file, thing)), [only] = things.length === 1 ? things : [];
  const note = at.note ?? at.section ?? only?.note, board = at.file ? S.index.boards[at.file] : null, el = at.el ?? (only?.el ? elOf(at.file ?? "", only.el) : null);
  let about = "整面墙", spot = { x: at.x, y: at.y }, quote = "";
  const thread = /** @type {any} */ ({ page: S.page ?? S.index.pages[0]?.id });
  if (note) { const area = areaOf(note), item = S.index.notes[note]; Object.assign(thread, { note, quote: String(item.text ?? item.name ?? "").slice(0, 400) }); about = item.text ?? item.name ?? "墙上的一样东西"; spot = { x: area.x + area.w, y: area.y }; }
  else if (board && at.file) {
    const label = numbered(numbers(S.index).get(at.file), nameOf(S.index, at.file));
    thread.file = at.file; about = label;
    if (el && !isGround(at.file, el)) {
      const area = boxOf(at.file, el);
      quote = wordsOf(el).slice(0, 400);
      Object.assign(thread, { el: markOf(el), tag: el.localName, quote, ...nthOf(el, quote), ...at.words ? { words: at.words } : {}, spot: { x: clamp((at.x - area.x) / (area.w || 1), 0, 1), y: clamp((at.y - area.y) / (area.h || 1), 0, 1) } });
      about = at.words ? `“${at.words}”` : callIt(el); if (!ring) select({ board: at.file, els: [markOf(el)] });
    } else thread.spot = { x: clamp((at.x - board.x) / board.w, 0, 1), y: clamp((at.y - board.y) / board.h, 0, 1) };
  } else thread.spot = spot;
  if (ring) {
    const from = board ?? { x: 0, y: 0 };
    Object.assign(thread, { ring: { ...ring, x: Math.round(ring.x - from.x), y: Math.round(ring.y - from.y) }, things: noted(at.file, things), spot: undefined });
    spot = { x: ring.x + ring.w, y: ring.y }; if (things.length > 1) about = `${board ? `${about}　` : ""}圈着 ${things.length} 样`; else if (!things.length && !board) about = "墙上的一片";
  }
  if (thread.file) delete thread.page;
  const spotted = JSON.stringify([thread.file, thread.el, thread.note, thread.file ? 0 : Math.round(spot.x), ...ring ? [thread.ring.x, thread.ring.y, ring.w, ring.h] : []]);
  // Ids are places. The words begun on this very thing may wait under the one it had; and under the one it has, those on another.
  const one = !ring && thread.el, begun = one && [...S.drafts].find(([, had]) => had.one && had.file === at.file && still(had.said[0], had.file) === el)?.[0], key = again || begun || (one && S.drafts.has(spotted) ? JSON.stringify([spotted, Date.now()]) : spotted);
  const own = thread.el ? owner(thread.file, thread.el) : null, html = own ? textOf(own.file) : "";
  const texts = new Map((thread.things ?? []).flatMap((/** @type {any} */ thing) => { const from = thing.el && owner(thread.file, thing.el).file; return from ? [[from, textOf(from)]] : []; }));
  // For when the element is gone by then: the same point, counted on the board.
  const onBoard = board ? { x: clamp((at.x - board.x) / board.w, 0, 1), y: clamp((at.y - board.y) / board.h, 0, 1) } : thread.spot;
  const { field, button } = writer(key, "想说什么", async text => {
    // What was put in above it while this was written has moved it.
    const moved = (/** @type {any} */ thing) => { if (!thing.el) return thing; const { file, id } = owner(thread.file, thing.el), then = texts.get(file), text = S.files.get(file)?.text, to = then === undefined || text === undefined ? null : refind(then, text, id); return { ...thing, el: to === null ? undefined : thing.el.slice(0, -id.length) + to }; };
    const now = own ? S.files.get(own.file)?.text : undefined, to = own && now !== undefined ? refind(html, now, own.id) : null;
    return net.say({ ...thread, ...own ? to === null ? { el: undefined, spot: onBoard } : { el: thread.el.slice(0, -own.id.length) + to } : {}, ...ring ? { things: thread.things.map(moved) } : {}, text });
  });
  put(h("div.say", { role: "dialog", "aria-label": "说一句" }, h("div.at", null, about), field, h("div.acts", null, h("span", { style: { flex: "1" } }), button)), () => toStage(spot.x, spot.y), 0, at, () => onStage(ring ?? (el && board && at.file && !isGround(at.file, el) ? boxOf(at.file, el) : note && S.index.notes[note] ? areaOf(note) : null)));
  if (ring) setRing(() => ({ area: ring, things: things.flatMap(thing => areaIn(at.file, thing) ?? []) }));
}
/** @typedef {{ x: number, y: number, w: number, h: number }} Area */
const onStage = (/** @type {Area | null} */ area) => { if (!area) return null; const at = toStage(area.x, area.y); return { ...at, w: area.w * S.cam.z, h: area.h * S.cam.z }; };
/** What is round a point of the bare wall: the area it lies in, else all of it. @param {{ x: number, y: number }} at */
const roundIt = at => { const [area] = shownNotes().filter(id => kindOf(S.index.notes[id]) === "section").map(id => areaOf(id)).filter(one => at.x >= one.x && at.y >= one.y && at.x <= one.x + one.w && at.y <= one.y + one.h).sort((a, b) => a.w * a.h - b.w * b.h); return bounds([area ?? everything(), { ...at, w: 1, h: 1 }].filter(one => !!one)); };
const shutWith = () => { open?.box.remove(); setRing(null); return null; };
/** About what is chosen, or about the whole board. */
export function sayChosen(words = "") {
  const all = chosen(), [one] = all;
  if (!one) return false;
  // Several are one ring round them all.
  if (all.length > 1) { const box = /** @type {Area} */ (bounds(all.map(item => item.area))), pad = 8; sayAt({ file: one.kind === "el" ? S.sel.board ?? undefined : undefined, things: all.map(item => item.kind === "el" ? { el: item.id } : item.kind === "note" ? { note: item.id } : { file: item.id }), x: box.x - pad, y: box.y - pad, ring: { w: box.w + pad * 2, h: box.h + pad * 2 } }); }
  else if (one.kind === "note") sayAt({ note: one.id, x: one.area.x, y: one.area.y });
  else if (one.kind === "board") sayAt({ file: one.id, x: one.area.x + one.area.w, y: one.area.y });
  else sayAt({ file: S.sel.board ?? undefined, el: elOf(S.sel.board ?? "", one.id), x: one.area.x + one.area.w, y: one.area.y, words });
  return true;
}

/** @param {number} id @param {boolean} [go] take one there @param {boolean} [over] it stands over the list, and stays there when an answer comes */
export function showThread(id, go = false, over = go) {
  const thread = S.threads.find(item => item.id === id);
  if (!thread) return;
  if (thread.page && S.index.pages.some(page => page.id === thread.page) && (S.page ?? S.index.pages[0]?.id) !== thread.page && !thread.file) { S.page = thread.page; emit("page"); }
  if (thread.file && S.index.boards[thread.file]?.page && S.index.boards[thread.file].page !== (S.page ?? S.index.pages[0]?.id)) { S.page = S.index.boards[thread.file].page; emit("page"); }
  if (go) { const at = placeOf(thread), board = thread.file ? S.index.boards[thread.file] : null; if (board) fit(board, { most: 1 }); else if (ringAt(thread)) fit(ringAt(thread)); else if (thread.note && S.index.notes[thread.note]) fit(areaOf(thread.note)); else if (at) fit(roundIt(at)); }
  // What was begun in the box that is open is put by first: it may be of this very remark.
  shut();
  const { field, button } = writer(`thread:${id}`, "再说一句", async text => { await net.reply(id, text); }), now = () => S.threads.find(item => item.id === id) ?? thread;
  const top = (/** @type {Thread} */ thread) => { const done = thread.state === "done"; return [
    h("div", { style: { display: "flex", alignItems: "center", gap: "4px", marginBottom: "6px" } }, h("div.at", { style: { flex: "1", margin: "0" } }, `第 ${id} 条　${thread.words || thread.quote ? `“${(thread.words || thread.quote || "").slice(0, 40)}”` : thread.things?.length ? `圈着 ${thread.many ?? thread.things.length} 样` : thread.file ? nameOf(S.index, thread.file) : thread.ring ? "墙上的一片" : "整面墙"}`),
      iconButton(done ? "reset" : "check", done ? "再打开" : "这一条好了", () => { void net.settle(id, done ? "open" : "done"); if (!done) shut(); }, { size: 16 }),
      iconButton("more", "更多", event => menu(event.currentTarget, [{ label: "拿掉这一条", icon: "trash", danger: true, run: () => { void net.unsay(id); shut(); } }], { right: true }), { size: 16 })),
    h("div.thread", null, said(thread.by, thread.at, thread.text), (thread.replies ?? []).map(reply => said(reply.by, reply.at, reply.text)), standing(thread))]; };
  const box = h("div.say", { role: "dialog", "aria-label": `第 ${id} 条` }, top(thread), field, h("div.acts", null, h("span", { style: { flex: "1" } }), button)), last = () => { const list = box.querySelector(".thread"); if (list) list.scrollTop = list.scrollHeight; };
  put(box, () => { const pin = pinBox(id), at = placeOf(now()); if (pin && !go) { const room = stageBox(); return { x: pin.left - room.left, y: pin.top - room.top + 26 }; } return at ? toStage(at.x, at.y) : null; }, id, null, () => { const thread = now(), el = found(thread), ring = ringAt(thread); return onStage(ring ? ring : el && thread.file ? boxOf(thread.file, el) : null); });
  // More was said: only that is drawn anew. Where one is writing stays as it is, with the words, the caret and a word half spelt.
  if (open) open.anew = thread => { const at = document.activeElement; top(thread).forEach((one, i) => box.children[i].replaceWith(one)); if (at && at !== document.body && !at.isConnected) field.focus({ preventScroll: true }); last(); stand(); };
  if (over && open) { open.over = true; stand(); }
  setPin(id); if (thread.ring) setRing(() => ringOf(now())); last();
}
const said = (/** @type {string} */ by, /** @type {string} */ at, /** @type {string} */ text) => h("div.said", null, h("span.who", null, `${by}　${clock(at)}`), h("p", null, text));
export function clock(/** @type {string} */ at) { const then = new Date(at), now = new Date(), time = then.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }); return then.toDateString() === now.toDateString() ? time : `${then.getMonth() + 1} 月 ${then.getDate()} 日 ${time}`; }

/** Whether the agent has it, till it answers. @param {Thread} thread */
export const stands = thread => thread.state === "done" || (thread.replies.at(-1)?.by ?? thread.by) !== "使用者" ? "" : thread.told ? "它看到了，在办" : "它还没看到";
const standing = (/** @type {Thread} */ thread) => { const how = stands(thread); return how ? h("span.standing", { class: thread.told ? "busy" : "" }, how) : null; };
/** All that was said, the open ones first. */
export function threadList() {
  const all = [...S.threads].sort((a, b) => Number(a.state === "done") - Number(b.state === "done") || b.id - a.id);
  if (!all.length && !S.drafts.size) return [h("p.empty", null, "还没有人说过什么。按 C，点一处或圈一片，就能说。")];
  return [...[...S.drafts].map(([key, { file }]) => h("button.list-row", { type: "button", onclick: () => openDraft(key) }, h("b", null, `还没说出去　${file ? nameOf(S.index, file) : "墙上"}`), h("span", null, drafts.get(key) ?? ""))), ...all.map(thread => { const last = thread.replies?.at(-1); return h("button.list-row", { type: "button", class: thread.state === "done" ? "done" : "", onclick: () => showThread(thread.id, true) }, h("b", null, `第 ${thread.id} 条　${thread.file ? nameOf(S.index, thread.file) : "墙上"}${thread.state === "done" ? "　好了" : ""}`), h("span", null, thread.text), last ? h("span.answer", null, `${last.by}：${last.text}`) : null, standing(thread)); })];
}
