// Typing over words where they stand: in a board's own frame, or in a note.
import { S, commit, emit, lastDone, select, takeBack } from "../base/store.mjs";
import { stageBox, toStage } from "../wall/camera.mjs";
import { boxOf, elOf, items, markAnew, markOf, owner, wordsOf } from "../wall/frames.mjs";
import { needsRun } from "../../board/page.mjs";
import { parse, words } from "../../board/parse.mjs";
import { finder, refind } from "../../board/merge.mjs";
import { ownWords, setWords, textOf } from "./edit.mjs";
import { noteEl } from "../wall/notes.mjs";
import { askLine, copyWords, toast } from "../base/ui.mjs";

/** @type {null | ((keep: boolean) => void)} */
let finish = null;
export const stopWriting = (keep = true) => { const end = finish; finish = null; end?.(keep); };
/** The words marked while typing. */
export const markedWords = () => { if (S.writing?.kind !== "el" || !S.writing.board) return ""; return items.get(S.writing.board)?.frame?.contentDocument?.getSelection()?.toString().trim() ?? ""; };

/** The element whose own words these are: the innermost that holds text directly. @param {Element} el */
export function holder(el) {
  const direct = (/** @type {Element} */ one) => [...one.childNodes].some(node => node.nodeType === 3 && /** @type {Text} */ (node).data.trim());
  if (direct(el)) { let at = el; while (at.parentElement && getComputedStyle(at).display.startsWith("inline") && getComputedStyle(at).display !== "inline-block" && direct(at.parentElement) && markOf(at.parentElement)) at = at.parentElement; return at; }
  const all = [...el.querySelectorAll("*")].filter(direct);
  return all.length === 1 ? all[0] : null;
}

/** Whether a person can write here: its own words, on their own, not locked, not made by a script. @param {string} board @param {Element} start */
export function canWrite(board, start) {
  const el = holder(start), own = el && markOf(el);
  return !!el && !!own && !el.closest("[data-locked]") && ownWords(board, own) && !madeByScript(board, own, el);
}
/** @param {string} board @param {string} mark @param {{ x: number, y: number } | null} [at] a point of the board, where the caret goes; without one everything is marked */
export function writeEl(board, mark, at = null) {
  stopWriting();
  const start = elOf(board, mark), el = /** @type {HTMLElement | null} */ (start && (holder(start) ?? (start.children.length || start.closest("svg") ? null : start)));
  if (!el || !start) return false;
  const own = markOf(el);
  if (el.closest("[data-locked]")) { toast("锁住了，先解开"); return false; }
  if (!own || !ownWords(board, own) || madeByScript(board, own, el)) { toast("这几个字是算出来的，点着它说一句让智能体改"); return false; }
  const item = items.get(board), doc = el.ownerDocument;
  if (!item?.frame) return false;
  const svg = !!el.closest("svg");
  if (svg) return writeSvg(board, own, el);
  const before = el.innerHTML, { file, id: place } = owner(board, own), html = textOf(file);
  // A title, a button, a cell: one line, and Enter is the end of it. In a text of several it is a new line.
  const lines = doc.createRange(); lines.selectNodeContents(el); const oneLine = lines.getBoundingClientRect().height < parseFloat(getComputedStyle(el).fontSize) * 2.2;
  S.writing = { kind: "el", id: own, board };
  select({ board, els: [own] });
  el.contentEditable = "true"; el.style.outline = "none";
  item.box.classList.add("writing");
  item.frame.focus(); el.focus({ preventScroll: true });
  const range = at ? doc.caretRangeFromPoint?.(at.x, at.y) : null, marked = doc.getSelection();
  if (range && el.contains(range.startContainer)) { marked?.removeAllRanges(); marked?.addRange(range); } else marked?.selectAllChildren(el);
  const keys = (/** @type {KeyboardEvent} */ event) => {
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229) return;
    const cmd = event.metaKey || event.ctrlKey;
    if (event.key === "Escape" || event.key === "Enter" && cmd) { event.preventDefault(); stopWriting(); }
    else if (event.key === "Enter") { event.preventDefault(); if (oneLine && !event.shiftKey) stopWriting(); else doc.execCommand("insertLineBreak"); }
    else if (cmd && event.altKey && event.code === "KeyM") { event.preventDefault(); emit("say-words", { board, mark: own, words: markedWords() }); }
    else if (cmd && event.key.toLowerCase() === "z" || cmd && /^[bicxvau]$/i.test(event.key)) { if (/^[biu]$/i.test(event.key)) { event.preventDefault(); doc.execCommand("styleWithCSS", false, "true"); doc.execCommand({ b: "bold", i: "italic", u: "underline" }[event.key.toLowerCase()] ?? "bold"); } }
    else if (event.key === "Tab") { event.preventDefault(); stopWriting(); }
  };
  // Words come in as words: nothing of the look they had elsewhere.
  const paste = (/** @type {ClipboardEvent} */ event) => { event.preventDefault(); doc.execCommand("insertText", false, event.clipboardData?.getData("text/plain") ?? ""); };
  const drop = (/** @type {Event} */ event) => event.preventDefault();
  const away = () => setTimeout(() => { if (finish === end && !document.querySelector(".menu, .say") && document.activeElement !== item.frame) stopWriting(); }, 0);
  const input = () => emit("select-moved");
  doc.addEventListener("keydown", keys, true); el.addEventListener("paste", paste); el.addEventListener("drop", drop); item.frame.addEventListener("blur", away); el.addEventListener("input", input);
  const end = (/** @type {boolean} */ keep) => {
    doc.removeEventListener("keydown", keys, true); el.removeEventListener("paste", paste); el.removeEventListener("drop", drop); item.frame?.removeEventListener("blur", away); el.removeEventListener("input", input);
    el.removeAttribute("contenteditable"); el.style.outline = ""; if (!el.getAttribute("style")) el.removeAttribute("style");
    doc.getSelection()?.removeAllRanges();
    item.box.classList.remove("writing"); S.writing = null;
    document.querySelector(/** @type {any} */ (".stage"))?.focus({ preventScroll: true });
    // The file may have changed meanwhile: the words go into the element they were typed in, wherever it stands now.
    const now = S.files.get(file)?.text, to = now === undefined ? null : refind(html, now, place), mark = own.slice(0, own.length - place.length) + to, wrote = keep && el.innerHTML !== before;
    const made = wrote && to !== null ? clean(el, html) : "";
    if (now !== undefined && now !== html) { const find = finder(html, now); if (!wrote) el.innerHTML = before; markAnew([el, ...el.querySelectorAll("[data-cv]")], board, (from, id) => from === file ? find(id) : id); }
    if (to === null) { if (wrote) homeless(wordsOf(el)); el.innerHTML = before; select(S.index.boards[board] ? { boards: [board] } : {}, true); }
    else {
      // Somebody else wrote here meanwhile, and what is written last stands: whoever wrote it is to know what went for it.
      const was = parse(html).byId.get(place), there = now !== undefined && now !== html ? parse(now).byId.get(to) : null, theirs = wrote && was && there && bare(words(there)) !== bare(words(was)) && bare(words(there)) !== bare(wordsOf(el)) ? words(there).replace(/\s+/g, " ").trim() : "";
      const went = !wrote || setWords(board, mark, made, now === html);
      if (wrote ? !went : now === html) el.innerHTML = before;
      if (mark !== own) select({ board, els: [mark] }, true);
      if (theirs && went) { const one = lastDone(); toast(`你写的时候，这里刚被改成“${[...theirs].slice(0, 30).join("")}”，留下的是你的`, { label: "用那边的", run: () => takeBack(one) }, 30_000, "theirs"); }
    }
    emit("texts", { files: [board], drawn: false });
    emit("select");
  };
  finish = end;
  emit("select");
  return true;
}
const bare = (/** @type {string} */ said) => said.replace(/\s+/g, "");
/** Words whose place is gone are not lost with it. @param {string} said */
function homeless(said) {
  if (said.trim()) toast(`这里刚被智能体换掉了。你写的是“${[...said].slice(0, 24).join("")}”`, { label: "复制", run: () => void copyWords(said) }, 60_000);
}
/** Its words on the wall are not those in its file: a script put them there. @param {string} board @param {string} mark @param {Element} el */
function madeByScript(board, mark, el) {
  const { file, id } = owner(board, mark), html = textOf(file), from = needsRun(html) ? parse(html).byId.get(id) : null;
  return !!from && bare(words(from)) !== bare(el.textContent ?? "");
}
/** What the browser made while typing, as an agent would have written it: a tag that was there before keeps its writing. @param {Element} el @param {string} html the file's text */
function clean(el, html) {
  // In a document that is nowhere, so that nothing in it runs or complains.
  const blank = document.implementation.createHTMLDocument(""), copy = /** @type {Element} */ (blank.importNode(el, true)), from = parse(html), kept = /** @type {string[]} */ ([]);
  for (const one of copy.querySelectorAll("*")) {
    const mark = one.getAttribute("data-cv") ?? "", was = from.byId.get(mark.slice(mark.lastIndexOf("#") + 1));
    one.removeAttribute("data-cv"); one.removeAttribute("contenteditable");
    if (was) {
      const open = html.slice(was.start, was.openEnd), read = blank.createElement("template"); read.innerHTML = open;
      const old = read.content.firstElementChild, acts = [...old?.attributes ?? []].filter(item => /^on/i.test(item.name));
      for (const item of acts) old?.removeAttribute(item.name);
      if (old && old.attributes.length === one.attributes.length && [...old.attributes].every(item => one.getAttribute(item.name) === item.value)) { for (const item of [...one.attributes]) one.removeAttribute(item.name); one.setAttribute("data-kept", String(kept.push(open) - 1)); }
      else for (const item of acts) one.setAttribute(item.name, item.value);
    } else if (one.localName === "span" && !one.attributes.length) one.replaceWith(...one.childNodes);
  }
  for (const one of [...copy.querySelectorAll("div")]) if (!one.attributes.length && !el.querySelector("div[data-cv]")) one.replaceWith(blank.createElement("br"), ...one.childNodes);
  return copy.innerHTML.replace(/(<br>\s*)+$/, "").replace(/\u200b/g, "").replace(/<[\w-]+ data-kept="(\d+)">/g, (_whole, n) => kept[Number(n)]);
}
/** Words inside a drawing cannot be typed into: a field stands over them. @param {string} board @param {string} mark @param {HTMLElement} el */
function writeSvg(board, mark, el) {
  const area = boxOf(board, el), at = toStage(area.x, area.y), stage = stageBox(), { file, id } = owner(board, mark), html = textOf(file), said = el.textContent?.trim() ?? "";
  void askLine({ x: at.x + stage.left - 10, y: at.y + stage.top - 8, w: area.w * S.cam.z + 40 }, said, "改字").then(made => {
    if (made === null || made === said) return;
    const now = S.files.get(file)?.text, to = now === undefined ? null : refind(html, now, id);
    if (to === null) homeless(made); else setWords(board, mark.slice(0, mark.length - id.length) + to, made.replace(/&/g, "&amp;").replace(/</g, "&lt;"), false);
  });
  return true;
}

/** @param {string} id @param {boolean} [fresh] just made: gone again when nothing is written */
export function writeNote(id, fresh = false) {
  stopWriting();
  const note = S.index.notes[id], el = noteEl(id);
  if (!note || !el || note.locked || !(note.text !== undefined || !note.kind)) return false;
  const before = note.text ?? "";
  S.writing = { kind: "note", id };
  select({ notes: [id] });
  el.contentEditable = "plaintext-only";
  el.focus({ preventScroll: true });
  document.getSelection()?.selectAllChildren(el);
  const keys = (/** @type {KeyboardEvent} */ event) => { event.stopPropagation(); if (!event.isComposing && (event.key === "Escape" || event.key === "Enter" && (event.metaKey || event.ctrlKey || note.kind === "title1"))) { event.preventDefault(); stopWriting(); } };
  const away = () => stopWriting();
  el.addEventListener("keydown", keys); el.addEventListener("blur", away);
  finish = () => {
    el.removeEventListener("keydown", keys); el.removeEventListener("blur", away);
    const now = el.innerText.replace(/\n$/, "");
    if (!S.index.notes[id]) { S.writing = null; emit("index"); emit("select"); if (now !== before) homeless(now); return; }
    el.removeAttribute("contenteditable"); delete el.dataset.key; S.writing = null;
    document.querySelector(/** @type {any} */ (".stage"))?.focus({ preventScroll: true });
    if (!now.trim() && (fresh || !before)) { commit("删掉", { index: draft => { delete draft.notes[id]; } }); select(); }
    else if (now !== before) commit("改字", { index: draft => { draft.notes[id].text = now; } }); else emit("index");
    emit("select");
  };
  emit("select");
  return true;
}
