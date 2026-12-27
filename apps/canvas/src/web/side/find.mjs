// Looking for words on this page or everywhere, and putting others in their place.
import { boardsOn, nameOf, numbered, numbers, onPage } from "../../board/format.mjs";
import { S, commit, emit, on, pageId, select, shownBoards } from "../base/store.mjs";
import { search } from "../../board/parse.mjs";
import { fit, fitBoard } from "../wall/camera.mjs";
import { areaOf, kindOf } from "../wall/notes.mjs";
import { boxOf, elOf } from "../wall/frames.mjs";
import { h, icon, iconButton, later, toast, unlessPressed } from "../base/ui.mjs";

/** @type {HTMLElement | null} */ let box = null;
export const finding = () => !!box;
let again = () => {};
on("texts", () => again()); on("index", () => again());
export function closeFind() { again = () => {}; box?.remove(); box = null; document.querySelector(/** @type {any} */ (".stage"))?.focus({ preventScroll: true }); }
export function openFind(/** @type {HTMLElement} */ stage) {
  if (box) { const field = box.querySelector("input"); field?.focus(); field?.select(); return; }
  let hits = /** @type {Array<{ file?: string, id?: string, start?: number, end?: number, hit?: string, note?: string, name?: string, page?: string, title?: boolean, called?: boolean }>} */ ([]), at = -1, all = false, exact = false;
  const what = h("input", { type: "text", placeholder: "找字，或打第几块", "aria-label": "找什么" }), other = h("input", { type: "text", placeholder: "换成", "aria-label": "换成什么" }), count = h("span.num"), where = h("span.where"), rows = h("div.hits");
  let drawRows = () => {}; const rowsSoon = unlessPressed(() => [rows], () => drawRows());
  const look = (stay = false, still = false) => {
    const said = what.value; hits = [];
    if (said) {
      const has = has_, n = Number(/^\s*第?\s*(\d{1,3})\s*[块号]?\s*$/.exec(said)?.[1] ?? 0), many = numbers(S.index), called = n ? [...many].find(([, one]) => one === n)?.[0] : undefined;
      // A number is first of all the board that is called by it; then names, which say most about where a thing is; then the words on the boards.
      if (called) hits.push({ name: called, called: true });
      for (const file of all ? S.index.order : boardsOn(S.index, S.page)) if (has(S.index.boards[file].title) && file !== called) hits.push({ name: file });
      for (const file of all ? S.index.order : boardsOn(S.index, S.page)) for (const hit of search(S.files.get(file)?.text ?? "", said, { exact })) hits.push({ file, ...hit });
      for (const [id, note] of Object.entries(S.index.notes)) if ((all || onPage(S.index, note, S.page)) && (has(note.text) || has(note.name))) hits.push({ note: id });
      for (const page of S.index.pages) if ((all || page.id === pageId()) && has(page.name)) hits.push({ page: page.id });
      if (has(S.index.title)) hits.push({ title: true });
    }
    at = hits.length ? stay ? Math.min(Math.max(at, 0), hits.length - 1) : 0 : -1;
    show(still);
  };
  const show = (still = false) => {
    count.textContent = what.value ? hits.length ? `${at + 1} / ${hits.length}` : "没有" : "";
    // Which boards they are on, to go to one without passing all before it.
    const on_ = /** @type {Map<string, number[]>} */ (new Map()); hits.forEach((one, i) => { const file = one.name ?? one.file; if (file) on_.set(file, [...on_.get(file) ?? [], i]); });
    drawRows = () => { rows.hidden = on_.size < 2; rows.replaceChildren(...rows.hidden ? [] : [...on_].map(([file, many]) => h("button.menu-item", { type: "button", class: many.includes(at) ? "on" : "", onclick: () => { const first = hits.findIndex(one => (one.name ?? one.file) === file); if (first >= 0) { at = first; show(); } } }, h("span.menu-label", null, numbered(numbers(S.index).get(file), nameOf(S.index, file))), h("span.num", null, many.length > 1 ? `${many.length} 处` : "")))); rows.querySelector(".on")?.scrollIntoView({ block: "nearest" }); };
    rowsSoon();
    const hit = hits[at], on = hit?.name ?? hit?.file;
    where.textContent = on ? numbered(numbers(S.index).get(on), nameOf(S.index, on)) : hit?.note ? S.index.notes[hit.note].name || "墙上" : hit?.page ? "页的名字" : hit?.title ? "画布的名字" : "";
    if (still || !hit || hit.title) return;
    if (hit.page) { if (hit.page !== pageId()) { S.page = hit.page; emit("page"); } return; }
    if (hit.name) { if (!shownBoards().includes(hit.name)) { S.page = S.index.boards[hit.name].page; emit("page"); } select({ boards: [hit.name] }); return fitBoard(hit.name); }
    if (hit.note) { select({ notes: [hit.note] }); const note = S.index.notes[hit.note]; if (kindOf(note) === "section") return fit(areaOf(hit.note)); return fit({ x: note.x - 300, y: note.y - 200, w: (note.w ?? 300) + 600, h: (note.h ?? 60) + 400 }); }
    const board = S.index.boards[hit.file ?? ""];
    if (!shownBoards().includes(hit.file ?? "")) { S.page = board.page; emit("page"); }
    select({ board: hit.file, els: hit.id ? [hit.id] : [] });
    const el = elOf(hit.file ?? "", hit.id ?? ""), area = el ? boxOf(hit.file ?? "", el) : board;
    fit({ x: area.x - 260, y: area.y - 180, w: area.w + 520, h: area.h + 360 }, { most: 1 });
  };
  const go = (/** @type {number} */ by) => { if (hits.length) { at = (at + by + hits.length) % hits.length; show(); } };
  const cut = (/** @type {typeof hits} */ list) => {
    const files = /** @type {Record<string, string>} */ ({}), notes = new Set(list.flatMap(hit => hit.note ? [hit.note] : [])), put = other.value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    let n = 0;
    // From the last to the first, and only where the words still stand.
    for (const hit of [...list].reverse()) if (hit.file && hit.start !== undefined) { const text = files[hit.file] ?? S.files.get(hit.file)?.text ?? ""; if (!search(S.files.get(hit.file)?.text ?? "", what.value, { exact }).some(one => one.start === hit.start && one.end === hit.end)) continue; n++; files[hit.file] = text.slice(0, hit.start) + put + text.slice(hit.end); }
    commit("替换", { files, index: draft => {
      for (const id of notes) if (draft.notes[id]) { for (const key of /** @type {const} */ (["text", "name"])) if (has_(draft.notes[id][key])) { draft.notes[id][key] = swap(draft.notes[id][key] ?? ""); n++; } }
      for (const hit of list) if (hit.name && has_(draft.boards[hit.name]?.title)) { draft.boards[hit.name].title = swap(draft.boards[hit.name].title ?? ""); n++; } else if (hit.page) { for (const page of draft.pages) if (page.id === hit.page) { page.name = swap(page.name); n++; } } else if (hit.title) { draft.title = swap(draft.title ?? ""); n++; }
    } });
    look(true);
    return n;
  };
  // A wide space is a space.
  const plain = (/** @type {string} */ text) => (exact ? text : text.toLowerCase()).replace(/\s/g, " "), has_ = (/** @type {unknown} */ text) => typeof text === "string" && plain(text).includes(plain(what.value));
  const swap = (/** @type {string} */ text) => { const said = plain(what.value), low = plain(text); let out = "", from = 0; for (let i = low.indexOf(said); i >= 0; i = low.indexOf(said, from)) { out += text.slice(from, i) + other.value; from = i + said.length; } return out + text.slice(from); };
  const soon = later(() => look(), 160);
  what.addEventListener("input", soon);
  // Someone writes meanwhile: the places are looked up again, and the wall stays where it is.
  again = () => look(true, true);
  const pick = (/** @type {HTMLElement} */ button, /** @type {() => boolean} */ flip) => { button.addEventListener("click", () => { button.classList.toggle("on", flip()); look(); }); return button; };
  box = h("div.bar.find", { role: "search", onpointerdown: (/** @type {Event} */ event) => event.stopPropagation() },
    h("div.line", null, icon("search", 16), what, count, iconButton("up", "上一处", () => go(-1), { size: 16 }), iconButton("down", "下一处", () => go(1), { size: 16 }), iconButton("x", "关上", closeFind, { size: 16 })),
    h("div.line", null, h("span", { style: { width: "16px" } }), other, h("button.tb.edge", { type: "button", onclick: () => { if (hits[at]) cut([hits[at]]); } }, "换"), h("button.tb.edge", { type: "button", onclick: () => { if (hits.length) toast(`换了 ${cut(hits)} 处`); } }, "全换")),
    h("div.line", null, h("span", { style: { width: "16px" } }), pick(h("button.tb.edge", { type: "button" }, "每一页"), () => all = !all), pick(h("button.tb.edge", { type: "button" }, "分大小写"), () => exact = !exact), where), rows);
  box.addEventListener("keydown", event => { event.stopPropagation(); if (event.isComposing) return; if (event.key === "Escape") { event.preventDefault(); closeFind(); } else if (event.key === "Enter" && event.target === what) { event.preventDefault(); go(event.shiftKey ? -1 : 1); } else if (event.key.toLowerCase() === "f" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); what.select(); } });
  stage.parentElement?.append(box); what.focus();
}
