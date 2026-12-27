// The boards on the wall. Each stands in a frame of its own in which nothing can run; this page reaches into it to find what is under the pointer and to change
// it. A board whose content its own script makes runs once in a second frame, hidden and of an origin of its own, and only what came out is put on the wall.
import { needsRun, stillParts, stillShell } from "../../board/page.mjs";
import { finder } from "../../board/merge.mjs";
import { S, emit, on, onItsWay, shownBoards } from "../base/store.mjs";
import { seen } from "./camera.mjs";
import { net } from "../base/net.mjs";
import { h } from "../base/ui.mjs";

/** @typedef {{ file: string, box: HTMLElement, frame: HTMLIFrameElement | null, ready: boolean, text: string | null, head: string, run: HTMLIFrameElement | null, live: HTMLIFrameElement | null, trouble: string | null }} Item */
/** @type {Map<string, Item>} */
export const items = new Map();
/** @type {HTMLElement} */ let world;
const KEEP = 90;

export function startFrames(/** @type {HTMLElement} */ worldEl) {
  world = worldEl;
  on("index", place); on("page", place); on("still", near); on("camera", nearSoon);
  on("texts", ({ files, drawn, was }) => { if (was?.size) remark(was); for (const file of files) { const item = items.get(file); if (item && !drawn) fill(item); else if (item) item.text = S.files.get(file)?.text ?? null; for (const other of items.values()) if (other.file !== file && takesIn(other.file, file)) fill(other, true); } place(); });
  addEventListener("message", event => {
    if (!event.data?.canvas) return;
    for (const item of items.values()) {
      if (item.run && event.source === item.run.contentWindow) return heard(item, event.data);
      if (item.live && event.source === item.live.contentWindow) return emit("live", { file: item.file, ...event.data });
    }
  });
}
/** A board that has to run shows its old drawing for a moment longer. Its marks are made to mean the new text at once: a press on it then finds what it shows, not its neighbour. @param {Map<string, string>} was */
function remark(was) {
  const found = /** @type {Map<string, (id: string) => string | null>} */ (new Map());
  // Worked out only for a text that some drawing on the wall needs it for.
  const find = (/** @type {string} */ file, /** @type {string} */ id) => { const before = was.get(file), now = S.files.get(file)?.text; if (before === undefined || now === undefined || now === before) return id; let how = found.get(file); if (!how) found.set(file, how = finder(before, now)); return how(id); };
  for (const item of items.values()) {
    if (!item.ready || !needsRun(S.files.get(item.file)?.text ?? "")) continue;
    // Words that are being typed keep the marks they had when the typing began: it is by those that they are written.
    markAnew([...item.frame?.contentDocument?.querySelectorAll("[data-cv]") ?? []].filter(el => !el.closest("[contenteditable]")), item.file, find);
  }
}
/** @param {Iterable<Element>} els @param {string} board @param {(file: string, id: string) => string | null} find */
export function markAnew(els, board, find) {
  for (const el of els) {
    const { file, id } = owner(board, markOf(el)), to = find(file, id);
    if (to === null) el.removeAttribute("data-cv"); else if (to !== id) el.setAttribute("data-cv", markOf(el).slice(0, markOf(el).length - id.length) + to);
  }
}
const takesIn = (/** @type {string} */ file, /** @type {string} */ part) => (S.files.get(file)?.text ?? "").includes("<dc-import") && (S.files.get(file)?.text ?? "").includes(part.replace(/^.*\//, "").replace(/\.dc\.html$/, ""));

/** Boxes where the index says; one that is gone goes. */
function place() {
  const here = new Set(shownBoards());
  for (const [file, item] of items) if (!here.has(file) || !S.files.has(file)) { items.delete(file); item.box.remove(); }
  let z = 1;
  for (const file of here) {
    const at = S.index.boards[file];
    let item = items.get(file);
    if (!item) { item = { file, box: h("div.board.waiting", { data: { file } }), frame: null, ready: false, text: null, head: "", run: null, live: null, trouble: null }; items.set(file, item); world.append(item.box); }
    Object.assign(item.box.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${at.w}px`, height: `${at.h}px`, zIndex: String(z++), borderRadius: at.radius ? `${at.radius}px` : "" });
    item.box.classList.toggle("frameless", !!at.frameless);
    if (item.frame) Object.assign(item.frame.style, { width: `${at.w}px`, height: `${at.h}px` });
    if (S.live.has(file) !== !!item.live) S.live.has(file) ? runHere(item) : stopHere(item);
  }
  near();
}
let nearTimer = 0;
const nearSoon = () => { nearTimer ||= window.setTimeout(() => { nearTimer = 0; near(); }, 90); };
/** Those in sight or close to it get their content, a few at a time; far ones give theirs up when there are many. */
let queue = 0;
function near() {
  const eye = seen(), wide = { x: eye.x - eye.w * 0.5, y: eye.y - eye.h * 0.5, w: eye.w * 2, h: eye.h * 2 };
  const far = (/** @type {Item} */ item) => { const at = S.index.boards[item.file]; if (!at) return Infinity; const dx = Math.max(wide.x - at.x - at.w, at.x - wide.x - wide.w, 0), dy = Math.max(wide.y - at.y - at.h, at.y - wide.y - wide.h, 0); return Math.hypot(dx, dy); };
  const list = [...items.values()], wanted = list.filter(item => !item.frame && far(item) === 0);
  const middle = { x: eye.x + eye.w / 2, y: eye.y + eye.h / 2 }, off = (/** @type {Item} */ item) => { const at = S.index.boards[item.file]; return Math.hypot(at.x + at.w / 2 - middle.x, at.y + at.h / 2 - middle.y); };
  wanted.sort((a, b) => off(a) - off(b));
  for (const item of wanted.slice(0, 6)) open(item);
  if (wanted.length > 6 && !queue) queue = requestAnimationFrame(() => { queue = 0; near(); });
  const held = list.filter(item => item.frame && !item.live);
  if (held.length > KEEP) for (const item of held.filter(item => far(item) > 0 && S.sel.board !== item.file).sort((a, b) => far(b) - far(a)).slice(0, held.length - KEEP)) close(item);
}
function open(/** @type {Item} */ item) {
  const at = S.index.boards[item.file], frame = /** @type {HTMLIFrameElement} */ (h("iframe", { title: at.title ?? item.file, tabIndex: -1, sandbox: "allow-same-origin", style: { width: `${at.w}px`, height: `${at.h}px` } }));
  frame.addEventListener("load", () => { item.ready = true; fill(item, true); }, { once: true });
  frame.srcdoc = stillShell(net.origin, net.files(item.file));
  item.frame = frame; item.ready = false; item.text = null; item.head = "";
  item.box.prepend(frame);
}
function close(/** @type {Item} */ item) { item.frame?.remove(); item.run?.remove(); item.frame = item.run = null; item.ready = false; item.text = null; item.box.classList.add("waiting"); }

function fill(/** @type {Item} */ item, force = false) {
  const text = S.files.get(item.file)?.text;
  if (!item.ready || text === undefined || !force && item.text === text) return;
  if (S.writing?.kind === "el" && S.writing.board === item.file) return; // what is being typed is not taken away; asked again when it is done
  item.text = text; item.trouble = null;
  if (needsRun(text)) return run(item);
  item.run?.remove(); item.run = null;
  const part = stillParts(text);
  show(item, part.head, part.body, part);
}
function show(/** @type {Item} */ item, /** @type {string} */ head, /** @type {string} */ body, /** @type {{ lang?: string, bodyStyle?: string, bodyClass?: string }} */ more = {}) {
  const doc = item.frame?.contentDocument;
  if (!doc) return;
  if (S.writing?.kind === "el" && S.writing.board === item.file) { item.text = null; return; }
  const kept = [...doc.querySelectorAll("*")].flatMap(el => el.scrollTop || el.scrollLeft ? [[el.getAttribute("data-cv"), el.scrollTop, el.scrollLeft]] : []);
  if (head !== item.head) {
    for (const old of doc.head.querySelectorAll("[data-board]")) old.remove();
    const made = doc.createElement("template"); made.innerHTML = head;
    for (const el of made.content.querySelectorAll("style, link")) el.setAttribute("data-board", "");
    doc.head.append(made.content); item.head = head;
  }
  doc.documentElement.lang = more.lang || "zh-CN";
  doc.body.setAttribute("style", more.bodyStyle ?? ""); doc.body.className = more.bodyClass ?? "";
  doc.body.innerHTML = body;
  item.box.classList.remove("waiting");
  for (const [mark, top, left] of kept) { const el = mark && doc.querySelector(`[data-cv="${CSS.escape(String(mark))}"]`); if (el) { el.scrollTop = Number(top); el.scrollLeft = Number(left); } }
  emit("drawn", item.file);
}
function run(/** @type {Item} */ item) {
  item.run?.remove();
  const at = S.index.boards[item.file];
  const frame = /** @type {HTMLIFrameElement} */ (h("iframe.run", { tabIndex: -1, "aria-hidden": "true", sandbox: "allow-scripts", style: { width: `${at.w}px`, height: `${at.h}px` } }));
  item.run = frame;
  // What the folder has is what runs: a change just made here is on its way there.
  const go = () => { if (item.run === frame) frame.src = `${net.run(item.file, "still")}&at=${Date.now()}`; };
  const wait = () => { if (onItsWay(item.file)) setTimeout(wait, 60); else go(); }; wait();
  document.body.append(frame);
}
function heard(/** @type {Item} */ item, /** @type {any} */ said) {
  if (said.type === "drawn") { const part = stillParts(item.text ?? ""); show(item, said.head, said.body, part); }
  else if (said.type === "settled") { item.run?.remove(); item.run = null; }
  else if (said.type === "trouble") { item.trouble = said.message; item.box.classList.remove("waiting"); emit("trouble"); }
}
function runHere(/** @type {Item} */ item) {
  const at = S.index.boards[item.file];
  item.live = /** @type {HTMLIFrameElement} */ (h("iframe.live", { title: `${at.title ?? item.file}，在用`, sandbox: "allow-scripts allow-forms", style: { width: `${at.w}px`, height: `${at.h}px` }, src: net.run(item.file, "play") }));
  item.box.append(item.live);
}
function stopHere(/** @type {Item} */ item) { item.live?.remove(); item.live = null; }

// ---------------------------------------------------------------------------------------------------------------------
// Into a board

export const docOf = (/** @type {string} */ file) => { const item = items.get(file); return item?.ready ? item.frame?.contentDocument ?? null : null; };
/** What is on it stands there, or is not to come: of a board with a script the page is there first, and nothing on it. */
export const isDrawn = (/** @type {string} */ file) => !!docOf(file) && !items.get(file)?.box.classList.contains("waiting");
/** The marked element at a point of the board, innermost first; null when the board itself is meant. @param {string} file @param {number} x @param {number} y @returns {HTMLElement | null} */
export function hit(file, x, y) {
  const doc = docOf(file);
  if (!doc) return null;
  let over = /** @type {HTMLElement | null} */ (null);
  for (const el of doc.elementsFromPoint(x, y)) {
    const marked = /** @type {HTMLElement | null} */ (el.closest("[data-cv]"));
    if (!marked) continue;
    // Inside a drawing the whole drawing is one thing, unless it is made of words.
    const svg = marked.closest("svg");
    // The empty part of a drawing laid over other things: what is under it is meant.
    if (svg && /** @type {Element} */ (svg) === marked && !svg.parentElement?.closest("svg")) { over ??= marked; continue; }
    if (over && !marked.contains(over)) over = null;
    else if (over) return over;
    if (svg && marked.localName !== "text" && marked.localName !== "tspan") return /** @type {any} */ (svg.closest("[data-cv]"));
    if (marked.localName === "tspan") return /** @type {any} */ (marked.closest("text"));
    return marked;
  }
  return over;
}
/** Every element with that mark; a repeated row has several. @param {string} file @param {string} mark @returns {HTMLElement[]} */
export const elsOf = (file, mark) => /** @type {HTMLElement[]} */ ([...docOf(file)?.querySelectorAll(`[data-cv="${CSS.escape(mark)}"]`) ?? []]);
export const elOf = (/** @type {string} */ file, /** @type {string} */ mark) => elsOf(file, mark)[0] ?? null;
export const markOf = (/** @type {Element} */ el) => el.getAttribute("data-cv") ?? "";
/** Which file an element's text is in, and its id there. @param {string} board @param {string} mark */
export function owner(board, mark) { const cut = mark.lastIndexOf("#"); return cut < 0 ? { file: board, id: mark } : { file: mark.slice(0, cut), id: mark.slice(cut + 1) }; }
/** Its box on the wall. @param {string} file @param {Element} el */
export function boxOf(file, el) {
  const at = S.index.boards[file];
  let box = el.getBoundingClientRect();
  if (!box.width && !box.height && el.children.length) { const all = [...el.children].map(kid => kid.getBoundingClientRect()); const x = Math.min(...all.map(one => one.left)), y = Math.min(...all.map(one => one.top)); box = new DOMRect(x, y, Math.max(...all.map(one => one.right)) - x, Math.max(...all.map(one => one.bottom)) - y); }
  return { x: at.x + box.x, y: at.y + box.y, w: box.width, h: box.height };
}
/** The whole board, or what fills it: choosing that means the board. @param {string} file @param {Element} el @returns {boolean} */
export function isGround(file, el) {
  if (markOf(el).includes("#")) return false;
  const at = S.index.boards[file], box = el.getBoundingClientRect(), up = el.parentElement?.closest("[data-cv]") ?? null;
  if (box.width >= at.w - 2 && box.height >= at.h * 0.9) return !up || isGround(file, up);
  // The one thing everything else lies in, a little short of the edge.
  return !up && el.children.length > 0 && box.width * box.height >= at.w * at.h * 0.5 && ![...el.parentElement?.children ?? []].some(one => one !== el && markOf(one));
}
export const wordsOf = (/** @type {Element} */ el) => (/** @type {HTMLElement} */ (el).innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim() || el.getAttribute("aria-label") || el.getAttribute("alt") || "";
const NAMES = /** @type {Record<string, string>} */ ({ button: "按钮", img: "图片", a: "链接", input: "输入框", textarea: "输入框", select: "选项", svg: "图形", video: "视频", table: "表格", tr: "一行", td: "一格", th: "表头", ul: "列表", ol: "列表", li: "一条", h1: "大标题", h2: "标题", h3: "小标题", p: "一段字", nav: "导航", header: "页头", footer: "页脚", path: "线条", line: "线条", polyline: "线条", rect: "方框", circle: "圆", ellipse: "圆", polygon: "图形" });
/** What a person would call it. @param {Element} el */
export function callIt(el) { const said = wordsOf(el), look = el.localName === "a" ? el.ownerDocument.defaultView?.getComputedStyle(el) : null, name = look && (look.borderTopWidth !== "0px" || !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(look.backgroundColor)) && look.display !== "contents" ? "按钮" : NAMES[el.localName] ?? (el.children.length ? "一组" : said ? "字" : "一块"); return said ? `${name} “${[...said].length > 18 ? `${[...said].slice(0, 18).join("")}…` : said}”` : name; }
