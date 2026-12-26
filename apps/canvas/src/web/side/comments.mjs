// Pointing at a place and saying something about it. What was said stays in the folder, where any agent finds it, and its answer comes back to the same place.
import { nameOf, numbered, numbers } from "../../board/format.mjs";
import { S, emit, on, select } from "../base/store.mjs";
import { fit, stageBox, toStage } from "../wall/camera.mjs";
import { boxOf, callIt, elOf, isGround, markOf, owner, wordsOf } from "../wall/frames.mjs";
import { textOf } from "../edit/edit.mjs";
import { refind } from "../../board/merge.mjs";
import { areaOf } from "../wall/notes.mjs";
import { chosen, pinBox, placeOf, setPin } from "../wall/overlay.mjs";
import { net } from "../base/net.mjs";
import { clamp, h, icon, iconButton, menu, toast } from "../base/ui.mjs";

/** @type {HTMLElement} */ let stage;
/** @type {null | { box: HTMLElement, spot: () => { x: number, y: number } | null, id: number, at: Place | null, over: boolean }} */
let open = null;
/** What was written and not sent, by place, so that a slip does not lose it. @type {Map<string, string>} */
const drafts = new Map();

export function startComments(/** @type {HTMLElement} */ stageEl) {
  stage = stageEl;
  on("camera", stand); on("pressed", () => shut()); on("page", () => shut());
  on("said", () => { if (open?.id) { const thread = S.threads.find(item => item.id === open?.id); if (thread) showThread(thread.id); else shut(); } });
}
export function shut() { if (!open) return; const area = /** @type {HTMLTextAreaElement | null} */ (open.box.querySelector("textarea")); if (area?.dataset.key) area.value.trim() ? drafts.set(area.dataset.key, area.value) : drafts.delete(area.dataset.key); const { at } = open; open.box.remove(); open = null; if (area?.dataset.key && at) remember(area.dataset.key, at); setPin(0); }
/** Where words that were begun wait: counted from the board or the note, so they go along with it. @param {string} key @param {Place} at */
function remember(key, at) {
  const own = at.note ?? at.section, area = own ? S.index.notes[own] && areaOf(own) : at.file ? S.index.boards[at.file] : { x: 0, y: 0 }, { el, ...rest } = at;
  if (!drafts.has(key) || !area) { S.drafts.delete(key); return; }
  S.drafts.set(key, { ...rest, mark: el ? markOf(el) : null, x: at.x - area.x, y: at.y - area.y });
}
/** @param {string} key */
export function openDraft(key) {
  const at = S.drafts.get(key), own = at?.note ?? at?.section, area = own ? S.index.notes[own] && areaOf(own) : at?.file ? S.index.boards[at.file] : { x: 0, y: 0 };
  if (!at || !area) return;
  if (at.file && S.index.boards[at.file].page && S.index.boards[at.file].page !== (S.page ?? S.index.pages[0]?.id)) { S.page = S.index.boards[at.file].page; emit("page"); }
  const { mark, ...rest } = at, text = drafts.get(key) ?? "", place = { ...rest, el: mark ? elOf(at.file, mark) : null, x: area.x + at.x, y: area.y + at.y }, spot = toStage(place.x, place.y), room = stageBox();
  if (spot.x < 0 || spot.y < 0 || spot.x > room.width - 320 || spot.y > room.height) fit(at.file ? S.index.boards[at.file] : { x: place.x - 400, y: place.y - 250, w: 800, h: 500 }, { most: 1 });
  S.drafts.delete(key); drafts.delete(key); sayAt(place);
  // What it was about may have been drawn anew since: the words come along all the same.
  const field = open?.box.querySelector("textarea"); if (field && !field.value) { field.value = text; grow(field); }
}
export const saying = () => !!open;
/** Words written and not sent: in the box that is open, or in one that was shut. */
export const unsent = () => drafts.size > 0 || !!open?.box.querySelector("textarea")?.value.trim();
function stand() {
  if (!open) return;
  const at = open.spot();
  if (!at) return;
  const room = stageBox(), size = open.box.getBoundingClientRect(), right = document.querySelector(".panel.open") ? 292 : 0;
  // Opened from the list, it stands over the list: what it is about is not covered by it.
  if (open.over && right) { open.box.style.left = `${room.width - 296}px`; open.box.style.top = "56px"; return; }
  open.box.style.left = `${clamp(at.x + 30 + size.width > room.width - right - 12 ? at.x - size.width - 14 : at.x + 30, 12, Math.max(12, room.width - right - size.width - 12))}px`;
  open.box.style.top = `${clamp(at.y - 30, 60, Math.max(60, room.height - size.height - 16))}px`;
}
function put(/** @type {HTMLElement} */ box, /** @type {() => { x: number, y: number } | null} */ spot, id = 0, /** @type {Place | null} */ at = null) {
  shut();
  box.addEventListener("pointerdown", event => event.stopPropagation()); box.addEventListener("wheel", event => event.stopPropagation());
  box.addEventListener("keydown", event => { event.stopPropagation(); if (event.key === "Escape") { event.preventDefault(); shut(); stage.focus({ preventScroll: true }); } });
  stage.append(box); open = { box, spot, id, at, over: false }; stand();
  const field = box.querySelector("textarea"); if (field) { grow(field); field.focus({ preventScroll: true }); }
}
const grow = (/** @type {HTMLTextAreaElement} */ field) => { field.style.height = "auto"; field.style.height = `${field.scrollHeight}px`; stand(); };
function writer(/** @type {string} */ key, /** @type {string} */ label, /** @type {(text: string) => Promise<void>} */ send) {
  const go = async () => { const text = field.value.trim(); if (!text) return; button.disabled = true; try { await send(text); drafts.delete(key); S.drafts.delete(key); field.value = ""; } catch (error) { toast(`没有说上：${/** @type {Error} */ (error).message}`); } button.disabled = false; };
  const field = /** @type {HTMLTextAreaElement} */ (/** @type {unknown} */ (h("textarea", { rows: 2, placeholder: label, "aria-label": label, value: drafts.get(key) ?? "", data: { key }, oninput: () => grow(field), onkeydown: (/** @type {KeyboardEvent} */ event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void go(); } } })));
  const button = h("button.tb.main", { type: "button", onclick: () => void go() }, icon("send", 15), "说");
  return { field, button };
}

/** @typedef {{ file?: string, el?: HTMLElement | null, note?: string, section?: string, x: number, y: number, words?: string }} Place */
/** @param {Place} at */
export function sayAt(at) {
  const note = at.note ?? at.section, board = at.file ? S.index.boards[at.file] : null, el = at.el ?? null;
  let about = "整面墙", spot = { x: at.x, y: at.y }, quote = "";
  const thread = /** @type {any} */ ({ page: S.page ?? S.index.pages[0]?.id });
  if (note) { const area = areaOf(note), item = S.index.notes[note]; Object.assign(thread, { note, quote: String(item.text ?? item.name ?? "").slice(0, 400) }); about = item.text ?? item.name ?? "墙上的一样东西"; spot = { x: area.x + area.w, y: area.y }; }
  else if (board && at.file) {
    const label = numbered(numbers(S.index).get(at.file), nameOf(S.index, at.file));
    thread.file = at.file; about = label;
    if (el && !isGround(at.file, el)) {
      const area = boxOf(at.file, el);
      quote = wordsOf(el).slice(0, 400);
      Object.assign(thread, { el: markOf(el), tag: el.localName, quote, ...at.words ? { words: at.words } : {}, spot: { x: clamp((at.x - area.x) / (area.w || 1), 0, 1), y: clamp((at.y - area.y) / (area.h || 1), 0, 1) } });
      about = at.words ? `“${at.words}”` : callIt(el); select({ board: at.file, els: [markOf(el)] });
    } else thread.spot = { x: clamp((at.x - board.x) / board.w, 0, 1), y: clamp((at.y - board.y) / board.h, 0, 1) };
  } else thread.spot = spot;
  if (thread.file) delete thread.page;
  const key = JSON.stringify([thread.file, thread.el, thread.note, thread.file ? 0 : Math.round(spot.x)]);
  const own = thread.el ? owner(thread.file, thread.el) : null, html = own ? textOf(own.file) : "";
  // For when the element is gone by then: the same point, counted on the board.
  const onBoard = board ? { x: clamp((at.x - board.x) / board.w, 0, 1), y: clamp((at.y - board.y) / board.h, 0, 1) } : thread.spot;
  const { field, button } = writer(key, "想说什么", async text => {
    // What was put in above it while this was written has moved it.
    const now = own ? S.files.get(own.file)?.text : undefined, to = own && now !== undefined ? refind(html, now, own.id) : null;
    const made = await net.say({ ...thread, ...own ? to === null ? { el: undefined, spot: onBoard } : { el: thread.el.slice(0, -own.id.length) + to } : {}, text }); if (made?.id) { drafts.delete(key); S.drafts.delete(key); open = shutWith(); if (!S.threads.some(item => item.id === made.id)) { S.threads = [...S.threads, made]; emit("said"); } emit("bars"); }
  });
  put(h("div.say", { role: "dialog", "aria-label": "说一句" }, h("div.at", null, about), field, h("div.acts", null, h("span", { style: { flex: "1" } }), button)), () => toStage(spot.x, spot.y), 0, at);
}
const shutWith = () => { open?.box.remove(); return null; };
/** About what is chosen, or about the whole board. */
export function sayChosen(words = "") {
  const [one] = chosen();
  if (!one) return false;
  if (one.kind === "note") sayAt({ note: one.id, x: one.area.x, y: one.area.y });
  else if (one.kind === "board") sayAt({ file: one.id, x: one.area.x + one.area.w, y: one.area.y });
  else sayAt({ file: S.sel.board ?? undefined, el: elOf(S.sel.board ?? "", one.id), x: one.area.x + one.area.w, y: one.area.y, words });
  return true;
}

export function showThread(/** @type {number} */ id, go = false) {
  const thread = S.threads.find(item => item.id === id);
  if (!thread) return;
  if (thread.page && S.index.pages.some(page => page.id === thread.page) && (S.page ?? S.index.pages[0]?.id) !== thread.page && !thread.file) { S.page = thread.page; emit("page"); }
  if (thread.file && S.index.boards[thread.file]?.page && S.index.boards[thread.file].page !== (S.page ?? S.index.pages[0]?.id)) { S.page = S.index.boards[thread.file].page; emit("page"); }
  if (go) { const at = placeOf(thread), board = thread.file ? S.index.boards[thread.file] : null; if (board) fit(board, { most: 1 }); else if (at) fit({ x: at.x - 400, y: at.y - 250, w: 800, h: 500 }); }
  const { field, button } = writer(`thread:${id}`, "再说一句", async text => { await net.reply(id, text); });
  const done = thread.state === "done";
  const box = h("div.say", { role: "dialog", "aria-label": `第 ${id} 条` },
    h("div", { style: { display: "flex", alignItems: "center", gap: "4px", marginBottom: "6px" } }, h("div.at", { style: { flex: "1", margin: "0" } }, `第 ${id} 条　${thread.words || thread.quote ? `“${(thread.words || thread.quote || "").slice(0, 40)}”` : thread.file ? nameOf(S.index, thread.file) : "整面墙"}`),
      iconButton(done ? "reset" : "check", done ? "再打开" : "这一条好了", () => { void net.settle(id, done ? "open" : "done"); if (!done) shut(); }, { size: 16 }),
      iconButton("more", "更多", event => menu(event.currentTarget, [{ label: "拿掉这一条", icon: "trash", danger: true, run: () => { void net.unsay(id); shut(); } }], { right: true }), { size: 16 })),
    h("div.thread", null, said(thread.by, thread.at, thread.text), (thread.replies ?? []).map(reply => said(reply.by, reply.at, reply.text))),
    field, h("div.acts", null, h("span", { style: { flex: "1" } }), button));
  put(box, () => { const pin = pinBox(id), at = placeOf(thread); if (pin && !go) { const room = stageBox(); return { x: pin.left - room.left, y: pin.top - room.top + 26 }; } return at ? toStage(at.x, at.y) : null; }, id);
  if (go && open) { open.over = true; stand(); }
  setPin(id);
  const list = box.querySelector(".thread"); if (list) list.scrollTop = list.scrollHeight;
}
const said = (/** @type {string} */ by, /** @type {string} */ at, /** @type {string} */ text) => h("div.said", null, h("span.who", null, `${by}　${clock(at)}`), h("p", null, text));
export function clock(/** @type {string} */ at) { const then = new Date(at), now = new Date(), time = then.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }); return then.toDateString() === now.toDateString() ? time : `${then.getMonth() + 1} 月 ${then.getDate()} 日 ${time}`; }

/** All that was said, the open ones first. */
export function threadList() {
  const all = [...S.threads].sort((a, b) => Number(a.state === "done") - Number(b.state === "done") || b.id - a.id);
  if (!all.length && !S.drafts.size) return [h("p.empty", null, "还没有人说过什么。按 C，再点一处，就能说。")];
  return [...[...S.drafts].map(([key, { file }]) => h("button.list-row", { type: "button", onclick: () => openDraft(key) }, h("b", null, `还没说出去　${file ? nameOf(S.index, file) : "墙上"}`), h("span", null, drafts.get(key) ?? ""))), ...all.map(thread => { const last = thread.replies?.at(-1); return h("button.list-row", { type: "button", class: thread.state === "done" ? "done" : "", onclick: () => showThread(thread.id, true) }, h("b", null, `第 ${thread.id} 条　${thread.file ? nameOf(S.index, thread.file) : "墙上"}${thread.state === "done" ? "　好了" : ""}`), h("span", null, thread.text), last ? h("span.answer", null, `${last.by}：${last.text}`) : null); })];
}
