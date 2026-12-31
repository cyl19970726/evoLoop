// The page: the wall, the bars round it, the keyboard. Everything that is done is done in the other files; here it is put together.
import { boardsOn, nameOf, numbers, reading } from "../board/format.mjs";
import { S, commit, emit, flush, keepHere, load, nothing, on, pageId, redo, refresh, select, shownBoards, shownNotes, take, undo, waited } from "./base/store.mjs";
import { canGoBack, everything, fit, fitAll, fitBoard, moveTo, seeAll, seen, setCamera, zoomMiddle } from "./wall/camera.mjs";
import { callIt, elOf, hit, markOf, startFrames, wordsOf } from "./wall/frames.mjs";
import { startNotes } from "./wall/notes.mjs";
import { chosen, help, rename, setHover, setRing, startOverlay, whenPressed } from "./wall/overlay.mjs";
import { addNote, addPage, align, duplicate, duplicatePage, flip, group, lock, movePage, nudge, removeChosen, removePage, renamePage, step, tidyUp, toPage, ungroup } from "./edit/edit.mjs";
import { holdSpace, measure, paper, startPointer, whenPointed } from "./wall/pointer.mjs";
import { markedWords, stopWriting, writeEl, writeNote } from "./edit/typing.mjs";
import { openDraft, sayAt, sayChosen, saying, showThread, shut, startComments, unsent, takeUp } from "./side/comments.mjs";
import { closePanel, isOpen, openPanel, openTab, startPanel, togglePanel } from "./side/panel.mjs";
import { isPlaying, leave, play, runHere } from "./side/play.mjs";
import { closeFind, finding, openFind } from "./side/find.mjs";
import { canLook, canSwap, copy, copyAs, copyLook, copyNow, dropFiles, paste, pasteLook, pasteNow, save, swap } from "./edit/clip.mjs";
import { compare, keep } from "./side/compare.mjs";
import { crop, cropping, endCrop } from "./edit/crop.mjs";
import { net } from "./base/net.mjs";
import { askLine, clearToast, closeMenu, dialog, h, icon, iconButton, keysSaid, later, menu, menuOpen, toClipboard, toast, unlessPressed, watchPresses, writing } from "./base/ui.mjs";
import { bounds, noteBox } from "../board/format.mjs";
import { kindOf } from "./wall/notes.mjs";

const app = /** @type {HTMLElement} */ (document.getElementById("app"));
/** Only the wall, for a picture of it: nobody is looking, so nobody is told what is looked at. */
const plain = location.search === "?plain";
document.body.classList.toggle("plain", plain);
/** Only this much of it. */
const piece = (() => { const said = plain && new URLSearchParams(location.hash.slice(1)).get("area")?.split(",").map(Number); if (!said || said.length !== 4 || !said.every(Number.isFinite)) return null; const [x, y, w, h] = said; return { x, y, w, h }; })();
const world = h("div.world"), stage = h("div.stage", { tabIndex: 0, role: "application", "aria-label": "画布" }, world);
app.append(stage);
setCamera(stage, world); startFrames(world); startNotes(world); startOverlay(stage); startComments(stage); startPointer(stage);

// ---------------------------------------------------------------------------------------------------------------------
// Bars

/** All of it at once; pressed there, back to where one was. */
const allOrBack = h("button.tb.all", { type: "button", onclick: () => seeAll(true) });
const whichWay = () => { const back = canGoBack(); allOrBack.textContent = back ? "回刚才那里" : "看全部"; allOrBack.title = back ? "回到看全部之前的地方" : `把这一页一眼看全 ${keysSaid("⇧1")}`; };
whichWay(); on("still", whichWay);
const pageName = h("b"), zoomNum = h("span.num"), bars = { left: h("div.bar.left"), right: h("div.bar.right"), tools: h("div.bar.tools", { role: "toolbar", "aria-label": "工具" }), corner: h("div.bar.corner") };
app.append(bars.left, bars.right, bars.tools, bars.corner);
watchPresses(); const drawBars = unlessPressed(() => Object.values(bars), barsAnew);
startPanel(app, () => drawBars());
// The name keeps clear of the bar on the right, whatever that holds.
new ResizeObserver(() => { app.style.setProperty("--bar", `${bars.right.offsetWidth}px`); drawBars(); }).observe(bars.right);
addEventListener("resize", () => drawBars());

const SHAPES = /** @type {Array<[string, string, string]>} */ ([["rect", "square", "方框"], ["oval", "circle", "圆"], ["line", "line", "线"], ["arrow", "arrow", "箭头"], ["table", "table", "表格"], ["section", "section", "一片"]]);
export function setTool(/** @type {string} */ tool, shape = S.shape) { S.tool = tool; S.shape = shape; if (tool !== "select") setHover(null); emit("tool"); drawBars(); emit("select-moved"); }
function barsAnew() {
  bars.right.replaceChildren(
    iconButton("play", `演示 ${keysSaid("⌘⏎")}`, present),
    iconButton("sliders", "样子、图层、代码", () => togglePanel("look"), { class: isOpen() && !["said", "versions"].includes(openTab()) ? "on" : "" }),
    iconButton("history", "留下的版本", () => togglePanel("versions"), { data: { tab: "versions" }, class: openTab() === "versions" ? "on" : "" }),
    h("span.sep"), allOrBack, h("button.tb", { type: "button", title: "看多大", onclick: (/** @type {Event} */ event) => zoomMenu(/** @type {HTMLElement} */ (event.currentTarget)) }, zoomNum, icon("down", 14)));
  const tool = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ label) => iconButton(name, label, () => setTool(id), { class: S.tool === id ? "on" : "", "aria-pressed": String(S.tool === id) }), shape = SHAPES.find(([id]) => id === S.shape) ?? SHAPES[0];
  bars.tools.replaceChildren(tool("select", "pointer", "选 V"), tool("hand", "hand", "拖着看 H"), h("span.sep"), tool("text", "text", "写字 T"), tool("frame", "frame", "加一块 F"), tool("note", "note", "便签 N"), tool("pen", "pen", "手画 P"),
    iconButton(shape[1], shape[2], () => setTool("shape", S.shape), { class: S.tool === "shape" ? "on" : "" }), iconButton("down", "别的形状", event => menu(event.currentTarget, SHAPES.map(([id, name, label]) => ({ label, icon: name, keys: { rect: "R", oval: "O", line: "L", arrow: "A" }[id], run: () => setTool("shape", id) })), { up: true }), { size: 12, class: "thin" }),
    h("span.sep"), tool("say", "say", "点一处或圈一片，说一句 C"));
  const open = S.threads.filter(thread => thread.state !== "done").length;
  bars.corner.replaceChildren(iconButton("talks", "说过的话", () => togglePanel("said"), { class: openTab() === "said" ? "on" : "" }));
  if (open) bars.corner.firstElementChild?.append(h("span.count", null, String(open)));
  zoomSaid(); stood();
  // Last: how much room is left of the bar on the right is known once that holds what it holds.
  app.style.setProperty("--bar", `${bars.right.offsetWidth}px`);
  pagesBar();
}
/** The pages in a row, where there are several and room for all of them; else the one that is shown is named beside the canvas, and the rest are in its list. */
function pagesBar() {
  const name = h("button.tb", { type: "button", title: "哪一页", onclick: (/** @type {Event} */ event) => pagesMenu(/** @type {HTMLElement} */ (event.currentTarget)) }, pageName, icon("down", 14));
  const now = pageId(), pages = S.index.pages, row = pages.length > 1 ? pages.map(page => h("button.tb.leaf", { type: "button", class: page.id === now ? "on" : "", "aria-current": page.id === now ? "page" : null, onclick: () => { if (page.id !== pageId()) goPage(page.id); stage.focus({ preventScroll: true }); } }, page.name)) : [];
  pageName.replaceChildren(S.name);
  bars.left.classList.toggle("rowed", row.length > 0);
  bars.left.replaceChildren(name, ...row.length ? [h("span.sep"), ...row] : []);
  const last = row.at(-1);
  if (last && last.getBoundingClientRect().right <= bars.left.getBoundingClientRect().right) return;
  bars.left.classList.remove("rowed"); bars.left.replaceChildren(name);
  const page = pages.find(item => item.id === now)?.name;
  pageName.replaceChildren(S.name, ...page ? [h("span.page", null, page)] : []);
}
const zoomSaid = () => { zoomNum.textContent = `${Math.round(S.cam.z * 100)}%`; };
const stood = () => { document.title = `${S.saving ? "… " : ""}${S.name || "画布"}`; };
/** Something of this page is on the screen. The frame of an area is not: inside it the wall may be bare. */
const sights = () => { const at = seen(); return [...shownBoards().map(file => S.index.boards[file]), ...shownNotes().filter(id => kindOf(S.index.notes[id]) !== "section").map(id => noteBox(S.index.notes[id]))].some(one => one.x < at.x + at.w && one.x + one.w > at.x && one.y < at.y + at.h && one.y + one.h > at.y); };
/** Laid out anew from outside, or its pages changed: where one looked there may be nothing now, and then all of it is shown. Not moved from under
 * what one is at. Where the page was left empty, what had been in sight counts till something is put on it: laying out anew may take two writes. */
let saw = false;
on("theirs", () => { saw = sights() || saw && !everything(); }); on("theirs-in", () => { if (saw && !busy() && !sights()) fitAll(0); });
/** What is shown one after another: the boards of the areas that are chosen, or the chosen ones; else the whole page, from the one that is chosen or from the first. */
function present() {
  const all = reading(S.index, S.page), areas = [...S.sel.notes].filter(id => kindOf(S.index.notes[id]) === "section").map(id => S.index.notes[id]), inside = (/** @type {string} */ file) => { const at = S.index.boards[file], x = at.x + at.w / 2, y = at.y + at.h / 2; return areas.some(area => x > area.x && y > area.y && x < area.x + (area.w ?? 0) && y < area.y + (area.h ?? 0)); };
  const files = areas.length || S.sel.boards.size > 1 ? all.filter(file => S.sel.boards.has(file) || inside(file)) : undefined, first = files ? files[0] : [...S.sel.boards][0] ?? S.sel.board ?? all[0];
  if (first) void play(first, { still: true, files }); else toast(files ? "这一片里还没有画" : "这一页还空着");
}

function pagesMenu(/** @type {HTMLElement} */ at) {
  const now = pageId(), all = S.index.pages.length ? S.index.pages : [{ id: "", name: S.name }];
  menu(at, [
    ...all.map((page, i) => ({ el: h("div.row-page", null, h("button.menu-item", { type: "button", onclick: () => { closeMenu(); goPage(page.id); } }, h("span.menu-tick", null, page.id === now || !page.id ? icon("check", 14) : null), h("span.menu-label", null, page.name)),
      iconButton("more", `“${page.name}”这一页`, event => { const spot = event.currentTarget.getBoundingClientRect(); closeMenu(); menu({ x: spot.left, y: spot.bottom }, [{ label: "改名", icon: "text", run: () => void namePage(page) }, { label: "再来一页", icon: "copy", run: () => goPage(duplicatePage(page.id || now || "")) }, { label: "往前挪", icon: "up", off: i === 0, run: () => movePage(page.id, -1) }, { label: "往后挪", icon: "down", off: i === all.length - 1, run: () => movePage(page.id, 1) }, { label: "复制这一页的地址", icon: "link", run: () => void address({ page: page.id }) }, { line: true }, { label: "删掉这一页", icon: "trash", danger: true, off: all.length < 2, run: () => { removePage(page.id); goPage(S.index.pages[0]?.id); } }]); }, { size: 15 })) })),
    { line: true }, { label: "加一页", icon: "plus", run: () => { const id = addPage(); goPage(id); const page = S.index.pages.find(one => one.id === id); if (page) void namePage(page); } }, { line: true },
    { label: "改画布的名字", icon: "text", run: () => void nameCanvas() },
    { label: "找和换", icon: "search", keys: "⌘F", run: () => openFind(stage) },
    { label: "排整齐", icon: "grid", run: tidyUp },
    { label: "留一版", icon: "history", run: () => void keep() }, { label: "留下的版本", run: () => openPanel("versions") },
    { label: "存出去", icon: "download", sub: saveItems(shownBoards(), true) },
    { label: "快捷键", icon: "keyboard", keys: "⌘/", run: shortcuts },
  ], { width: 260 });
}
async function namePage(/** @type {{ id: string, name: string }} */ page) { const at = bars.left.getBoundingClientRect(), name = (await askLine({ x: at.left, y: at.bottom + 8 }, page.name, "这一页叫什么"))?.trim(); if (name && name !== page.name) renamePage(page.id, name); }
async function nameCanvas() { const at = bars.left.getBoundingClientRect(), name = (await askLine({ x: at.left, y: at.bottom + 8 }, S.index.title ?? S.name, "这张画布叫什么"))?.trim(); if (name && name !== S.index.title) commit("改画布的名字", { index: draft => { draft.title = name; } }); }
export function goPage(/** @type {string | undefined} */ id) { if (S.writing) stopWriting(); shut(); S.page = id || undefined; select({}, true); emit("page"); emit("select"); fitAll(0); drawBars(); }
const saveItems = (/** @type {string[]} */ files, whole = false) => [
  { label: "PNG 两倍大", run: () => void save({ format: "png", scale: 2, files }) }, { label: "PNG 原大", run: () => void save({ format: "png", scale: 1, files }) }, { label: "PDF", run: () => void save({ format: "pdf", files }) }, { label: "HTML 网页", run: () => void save({ format: "html", files }) },
  ...whole ? [{ label: "整个画布（能再打开）", run: () => void save({ format: "zip" }) }] : []];
function zoomMenu(/** @type {HTMLElement} */ at) {
  menu(at, [{ label: "放大", icon: "plus", keys: "⌘+", run: () => zoomMiddle(S.cam.z * 1.5) }, { label: "缩小", icon: "minus", keys: "⌘−", run: () => zoomMiddle(S.cam.z / 1.5) }, { line: true }, { label: "看全部", icon: "expand", keys: "⇧1", run: () => seeAll() }, { label: "看选中的", keys: "⇧2", off: nothing(), run: seeChosen }, { label: "50%", run: () => zoomMiddle(0.5) }, { label: "100%", keys: "⇧0", run: () => zoomMiddle(1) }, { label: "200%", run: () => zoomMiddle(2) }, { line: true }, { label: "显示说过的话", on: S.showPins, run: () => { S.showPins = !S.showPins; emit("said"); } }], { right: true, width: 220 });
}
const seeChosen = () => { const area = bounds(chosen().map(one => one.area)); if (area) fit(area, { most: 2, pad: 90 }); };
async function address(/** @type {{ page?: string, file?: string }} */ to) { const url = `${net.origin}/#${to.file ? `board=${encodeURIComponent(to.file)}` : `page=${encodeURIComponent(to.page ?? "")}`}`; if (await toClipboard(url)) toast(/^(127\.|localhost)/.test(location.hostname) ? "地址已复制，只有这台电脑打得开" : "地址已复制", to.file ? { label: "要发给别人，复制图片", run: () => { select({ boards: [/** @type {string} */ (to.file)] }); void copyAs("png"); } } : null, 9000); else toast(url); }

function chosenMenu(/** @type {MouseEvent} */ event) {
  const at = { x: event.clientX, y: event.clientY }, els = S.sel.els.length > 0, boards = [...S.sel.boards], one = boards.length === 1 && !S.sel.notes.size ? boards[0] : null, locked = chosen().some(item => item.locked);
  const pages = S.index.pages.filter(page => page.id !== pageId());
  if (nothing()) return void menu(at, [{ label: "贴上", keys: "⌘V", run: () => void pasteNow() }, { label: "说一句", icon: "say", run: () => { const spot = stage.getBoundingClientRect(); sayAt({ x: (at.x - spot.left - S.cam.x) / S.cam.z, y: (at.y - spot.top - S.cam.y) / S.cam.z }); } }, { line: true }, { label: "看全", keys: "⇧1", run: () => fitAll() }, { label: "排整齐", icon: "grid", run: tidyUp }, { label: "复制这一页的地址", icon: "link", run: () => void address({ page: pageId() }) }]);
  menu(at, [
    { label: "说一句", icon: "say", keys: "⌥⌘M", run: () => sayChosen() }, { line: true },
    { label: "复制", icon: "copy", keys: "⌘C", run: () => void copyNow() }, { label: "剪下", keys: "⌘X", run: () => void copyNow(true) }, { label: "贴上", keys: "⌘V", run: () => void pasteNow() }, canSwap() && { label: "换成复制的", run: swap }, { label: "再来一份", keys: "⌘D", run: () => duplicate() },
    { label: "复制成", sub: [{ label: "图片", run: () => void copyAs("png") }, { label: "SVG", run: () => void copyAs("svg") }, { label: "HTML", run: () => void copyAs("html") }] },
    !boards.length && { label: "复制样子", keys: "⌥⌘C", run: copyLook }, !boards.length && canLook() && { label: "贴样子", keys: "⌥⌘V", run: pasteLook },
    { line: true },
    one && { label: "在这里用", icon: "play", on: S.live.has(one), run: () => runHere(one) }, one && { label: "放大看", icon: "expand", run: () => void play(one, { still: true }) }, one && { label: "改名", run: () => rename(one) }, one && { label: "打开时先看这一块", on: S.index.launch?.file === one, run: () => commit("打开时先看这一块", { index: draft => { if (draft.launch?.file === one) delete draft.launch; else draft.launch = { view: "canvas", file: one, ...draft.boards[one].page ? { page: draft.boards[one].page } : {} }; } }) }, one && { label: "复制这一块的地址", icon: "link", keys: "⌥⌘L", run: () => void address({ file: one }) },
    { label: "放到最前", keys: "⌘]", run: () => step(1, true) }, { label: "放到最后", keys: "⌘[", run: () => step(-1, true) },
    els && { label: "合到一起", keys: "⌘G", run: () => group() }, els && S.sel.els.length === 1 && { label: "拆开", keys: "⇧⌘G", run: ungroup }, els && { label: "左右翻", icon: "flipV", run: () => flip("x") }, els && { label: "上下翻", icon: "flipH", run: () => flip("y") },
    chosen().length > 1 && { label: "对齐", sub: /** @type {any[]} */ ([["左边", "left"], ["左右居中", "center"], ["右边", "right"], ["上边", "top"], ["上下居中", "middle"], ["下边", "bottom"], ["横着匀开", "across"], ["竖着匀开", "down"]].map(([label, how]) => ({ label, run: () => align(/** @type {any} */ (how)) }))) },
    (boards.length > 1 || [...S.sel.notes].some(id => kindOf(S.index.notes[id]) === "section")) && { label: "只演示这些", icon: "play", keys: "⌘⏎", run: present },
    boards.length > 1 && { label: "排整齐", icon: "grid", run: tidyUp },
    !els && pages.length > 0 && { label: "挪到别的页", sub: pages.map(page => ({ label: page.name, run: () => toPage(page.id) })) },
    { label: locked ? "解开" : "锁住", icon: locked ? "unlock" : "lock", keys: "⇧⌘L", run: () => lock(!locked) },
    boards.length > 0 && { label: "存出去", icon: "download", sub: saveItems(boards) },
    { line: true }, { label: "删掉", icon: "trash", danger: true, keys: "⌫", run: removeChosen },
  ]);
}

function shortcuts() {
  const rows = /** @type {Array<[string, Array<[string, string]>]>} */ ([
    ["看", [["拖着看", "空格 + 拖、按住滚轮拖、两指左右滑"], ["近一点、远一点", "滚轮、两指上下滑、捏合"], ["看全部", "⇧1"], ["看选中的", "⇧2"], ["原大", "⇧0"], ["下一块、上一块", "Tab"], ["演示", "⌘⏎"]]],
    ["工具", [["选", "V"], ["拖着看", "H"], ["写字", "T"], ["加一块", "F"], ["便签", "N"], ["手画", "P"], ["方框、圆", "R  O"], ["线、箭头", "L  A"], ["说一句", "C"]]],
    ["改", [["改字", "双击 / ⏎"], ["选外面一层", "Esc"], ["退回去", "⌘Z"], ["再做一次", "⇧⌘Z"], ["再来一份", "⌘D"], ["挪一点、挪多点", "方向键 / ⇧"], ["放前、放后", "⌘]  ⌘["], ["合、拆", "⌘G  ⇧⌘G"], ["锁住", "⇧⌘L"], ["复制样子、贴样子", "⌥⌘C  ⌥⌘V"], ["量距离", "按住 ⌥"], ["不吸附", "拖时按住 ⌘"]]],
    ["说和找", [["就选中的说一句", "⌥⌘M"], ["找和换", "⌘F"], ["复制这一块的地址", "⌥⌘L"], ["旁边的面板", "⌘\\"]]],
  ]);
  dialog("快捷键", [h("div.cols", null, rows.map(([name, list]) => [h("h3", null, name), list.map(([what, keys]) => h("div", null, h("span", null, what), h("kbd", null, keysSaid(keys))))]))]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Keyboard

const inBoard = () => S.sel.board && S.sel.els.length === 1 ? elOf(S.sel.board, S.sel.els[0]) : null;
function keydown(/** @type {KeyboardEvent} */ event) {
  if (isPlaying() || cropping() || document.querySelector(".dialog-back") || event.isComposing) return;
  const cmd = event.metaKey || event.ctrlKey, key = event.key.length === 1 ? event.key.toLowerCase() : event.key, typing = writing(event.target) || !!S.writing;
  if (cmd && key === "f" && !event.shiftKey) { event.preventDefault(); if (S.writing) stopWriting(); return openFind(stage); }
  if (cmd && key === "s") { event.preventDefault(); return void flush().then(() => keep()); }
  if (typing || menuOpen()) return;
  const stop = () => event.preventDefault();
  if (event.key === "Alt") { measure(); return; }
  if (cmd) {
    if (key === "z") { stop(); return event.shiftKey ? redo() : undo(); }
    if (key === "y") { stop(); return redo(); }
    if (key === "a") { stop(); return S.sel.board && S.sel.els.length ? siblings() : select({ boards: shownBoards(), notes: shownNotes().filter(id => !S.index.notes[id].locked) }); }
    if (key === "d") { stop(); return duplicate(); }
    if (event.code === "KeyG") { stop(); return event.shiftKey ? ungroup() : group(); }
    if (event.code === "KeyL" && event.shiftKey) { stop(); return lock(!chosen().some(one => one.locked)); }
    if (event.code === "KeyL" && event.altKey) { stop(); const file = [...S.sel.boards][0] ?? S.sel.board; return void address(file ? { file } : { page: pageId() }); }
    if (event.code === "KeyM" && event.altKey) { stop(); if (!sayChosen()) setTool("say"); return; }
    if (event.code === "KeyC" && event.altKey) { stop(); return copyLook(); }
    if (event.code === "KeyV" && event.altKey) { stop(); return pasteLook(); }
    if (key === "]" || key === "[") { stop(); return step(key === "]" ? 1 : -1, !event.altKey); }
    if (event.key === "Enter") { stop(); return present(); }
    if (key === "/") { stop(); return shortcuts(); }
    if (key === "\\") { stop(); return togglePanel("look"); }
    if (key === "=" || key === "+") { stop(); return zoomMiddle(S.cam.z * 1.25); }
    if (key === "-") { stop(); return zoomMiddle(S.cam.z / 1.25); }
    if (key === "0") { stop(); return zoomMiddle(1); }
    return;
  }
  if (event.shiftKey && event.code === "Digit1") { stop(); return seeAll(); }
  if (event.shiftKey && event.code === "Digit2") { stop(); return seeChosen(); }
  if (event.shiftKey && event.code === "Digit0") { stop(); return zoomMiddle(1); }
  if (event.key === " ") { stop(); return holdSpace(true); }
  if (event.key === "Escape") { stop(); return outward(); }
  if (event.key === "Backspace" || event.key === "Delete") { stop(); return removeChosen(); }
  if (event.key.startsWith("Arrow")) { stop(); const by = event.shiftKey ? 10 : 1; if (nothing()) return moveTo({ ...S.cam, x: S.cam.x - (event.key === "ArrowRight" ? 80 : event.key === "ArrowLeft" ? -80 : 0), y: S.cam.y - (event.key === "ArrowDown" ? 80 : event.key === "ArrowUp" ? -80 : 0) }); return nudge(event.key === "ArrowRight" ? by : event.key === "ArrowLeft" ? -by : 0, event.key === "ArrowDown" ? by : event.key === "ArrowUp" ? -by : 0); }
  if (event.key === "Enter") { stop(); return event.shiftKey ? outward() : inward(); }
  if (event.key === "Tab") { if (event.target !== stage) return; if (nextOne(event.shiftKey ? -1 : 1)) stop(); return; }
  if (event.altKey) return;
  const tool = /** @type {Record<string, [string, string?]>} */ ({ v: ["select"], h: ["hand"], t: ["text"], f: ["frame"], n: ["note"], s: ["note"], p: ["pen"], r: ["shape", "rect"], o: ["shape", "oval"], l: ["shape", "line"], a: ["shape", "arrow"], c: ["say"] })[key];
  if (tool) { stop(); setTool(tool[0], tool[1]); }
}
/** From an element to what holds it, from there to its board, from there to nothing. */
function outward() {
  help();
  if (saying()) return shut();
  if (S.tool !== "select") return setTool("select");
  if (finding()) return closeFind();
  if (S.sel.els.length && S.sel.board) { const up = elOf(S.sel.board, S.sel.els[0])?.parentElement?.closest("[data-cv]"), mark = up ? markOf(up) : ""; return mark && mark.includes(".") ? select({ board: S.sel.board, els: [mark] }) : select({ boards: [S.sel.board] }); }
  if (!nothing()) return select();
  if (isOpen()) closePanel();
}
function inward() {
  const el = inBoard();
  if (el && S.sel.board) { if (writeEl(S.sel.board, S.sel.els[0])) return; const kid = el.querySelector("[data-cv]"); if (kid) select({ board: S.sel.board, els: [markOf(kid)] }); return; }
  const [note] = S.sel.notes; if (note) { if (kindOf(S.index.notes[note]) === "section") return nameSection(note); return void writeNote(note); }
  const [file] = S.sel.boards; if (file) { const first = document.querySelector(`.board[data-file="${CSS.escape(file)}"] iframe`), kid = /** @type {HTMLIFrameElement | null} */ (first)?.contentDocument?.body.querySelector("[data-cv] [data-cv]"); if (kid) select({ board: file, els: [markOf(kid)] }); }
}
function siblings() { const el = inBoard()?.parentElement; if (el && S.sel.board) select({ board: S.sel.board, els: [...el.children].map(markOf).filter(Boolean) }); }
function nextOne(/** @type {number} */ by) {
  const el = inBoard();
  if (el?.parentElement && S.sel.board) { const all = [...el.parentElement.children].filter(one => markOf(one)), next = all[(all.indexOf(el) + by + all.length) % all.length]; select({ board: S.sel.board, els: [markOf(next)] }); return true; }
  const all = [...numbers(S.index).keys()].filter(file => shownBoards().includes(file)), at = all.indexOf([...S.sel.boards][0] ?? ""), next = all[at < 0 ? by > 0 ? 0 : -1 : at + by];
  // Past the last one the keyboard goes on to the bars.
  if (!next) { select(); return false; }
  select({ boards: [next] }); fitBoard(next); return true;
}
addEventListener("keydown", keydown);
addEventListener("keyup", event => { if (event.key === " ") holdSpace(false); if (event.key === "Alt") help(); });
addEventListener("blur", () => { holdSpace(false); help(); });
addEventListener("copy", event => { if (!writing(event.target) && !S.writing && !isPlaying()) copy(event, false); });
addEventListener("cut", event => { if (!writing(event.target) && !S.writing && !isPlaying()) copy(event, true); });
addEventListener("paste", event => { if (!writing(event.target) && !S.writing && !isPlaying()) void paste(event); });
stage.addEventListener("dragover", event => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"; });
stage.addEventListener("drop", event => { event.preventDefault(); const files = [...event.dataTransfer?.files ?? []], at = stage.getBoundingClientRect(), spot = { x: (event.clientX - at.left - S.cam.x) / S.cam.z, y: (event.clientY - at.top - S.cam.y) / S.cam.z }; if (files.length) void dropFiles(files, spot); else { const text = event.dataTransfer?.getData("text/plain"); if (text) addNote({ x: spot.x, y: spot.y, ...paper(320), text: text.slice(0, 4000), fill: "orange" }); } });

// ---------------------------------------------------------------------------------------------------------------------
// What the parts tell each other

whenPressed({ play: file => { runHere(file); }, open: file => void play(file, { still: true }), take: (at, file) => menu(at, [...saveItems([file]), { line: true }, { label: "这一页全部", sub: saveItems(shownBoards()) }, S.sel.boards.size > 1 && { label: `选中的 ${S.sel.boards.size} 块`, sub: saveItems([...S.sel.boards]) }, { label: "整个画布（能再打开）", run: () => void save({ format: "zip" }) }]), pin: id => showThread(id), draft: openDraft });
whenPointed({ say: at => { sayAt(at); setTool("select"); }, menu: chosenMenu, tool: (tool, shape) => setTool(tool, shape), picture: at => { void crop(at).then(done => { if (!done) replacePicture(at); }); return true; } });
function replacePicture(/** @type {any} */ _at) {
  // On a board a picture is one kind of element and a film another; on the wall one may take the other's place.
  const kind = S.sel.board && S.sel.els.length === 1 ? elOf(S.sel.board, S.sel.els[0])?.localName : "", spot = stage.getBoundingClientRect();
  const pick = h("input", { type: "file", accept: kind === "video" ? "video/*" : kind ? "image/*" : "image/*,video/*" });
  pick.addEventListener("change", () => { const file = pick.files?.[0]; if (file) void dropFiles([file], { x: (spot.width / 2 - S.cam.x) / S.cam.z, y: (spot.height / 2 - S.cam.y) / S.cam.z }, true); });
  pick.click(); return true;
}
on("replace-picture", () => replacePicture(null));
on("say-words", ({ words }) => { const said = words || markedWords(); stopWriting(); sayChosen(said); });
on("name-section", (/** @type {string} */ id) => nameSection(id));
/** From looking at a board big, to the wall where it can be spoken of and written on. */
on("on-wall", (/** @type {{ file: string, say?: boolean, at?: { x: number, y: number } }} */ { file, say, at }) => {
  if (S.index.boards[file].page && S.index.boards[file].page !== pageId()) goPage(S.index.boards[file].page);
  select({ boards: [file] }); fitBoard(file, 0);
  if (say) { setTool("say"); return toast("点一处或圈一片，就能说"); }
  const el = at && hit(file, at.x, at.y); if (el) writeEl(file, markOf(el), at);
});
/** What the person did by hand and an agent's new drawing had no place for: said once, with the way to how it was. */
let lostTill = new Date().toISOString();
function tellLost(/** @type {Array<{ words: string, version: number, at: string, gone?: boolean }>} */ all) {
  const fresh = all.filter(one => one.at > lostTill), last = fresh.at(-1);
  if (!last) return;
  lostTill = last.at; toast(last.gone ? `智能体删掉了“${last.words}”，里面有你改过的` : `智能体重画了这一块，你改的没有地方放：${last.words}`, { label: "看那时的", run: () => void compare(last.version) }, 60_000, "lost");
}
function nameSection(/** @type {string} */ id) { const note = S.index.notes[id], at = stage.getBoundingClientRect(); if (note) void askLine({ x: note.x * S.cam.z + S.cam.x + at.left, y: note.y * S.cam.z + S.cam.y + at.top - 38 }, String(note.name ?? ""), "这一片叫什么").then(name => { if (name !== null && name.trim() !== note.name) commit("改名", { index: draft => { if (draft.notes[id]) draft.notes[id].name = name.trim(); } }); }); }
on("pressed", () => endCrop());
on("open-link", (/** @type {string} */ href) => { if (/^https?:/.test(href)) window.open(href, "_blank", "noopener"); });
on("live", said => { if (said.type === "open") leave(said.href); if (said.type === "go" && S.index.boards[said.file]) fitBoard(said.file); if (said.type === "key" && said.key === "Escape") { S.live.delete(said.file); emit("page"); stage.focus(); } });
on("moving", now => { for (const box of document.querySelectorAll(".over .name, .over .sect")) /** @type {HTMLElement} */ (box).style.translate = now && (now.what.boards.includes(/** @type {HTMLElement} */ (box).dataset.file) || now.what.notes.includes(/** @type {HTMLElement} */ (box).dataset.section)) ? `${now.by.x * S.cam.z}px ${now.by.y * S.cam.z}px` : ""; });
on("camera", zoomSaid); on("index", () => whichWay()); on("saving", stood); on("side", drawBars); on("said", drawBars); on("index", () => { S.name = S.index.title || S.name; drawBars(); }); on("page", () => drawBars());
on("camera", () => stage.style.setProperty("--z", String(S.cam.z)));

/** What is in front of the person, for the agent: “this one here” then means something. */
const tellView = later(() => {
  if (plain || document.visibilityState !== "visible") return;
  const eye = seen(), many = numbers(S.index), about = (/** @type {string} */ file) => ({ file, n: many.get(file), name: nameOf(S.index, file) });
  void net.view({ page: pageId() ?? null, pageName: S.index.pages.find(page => page.id === pageId())?.name ?? null, zoom: Math.round(S.cam.z * 100) / 100,
    seen: shownBoards().filter(file => { const at = S.index.boards[file]; return at.x < eye.x + eye.w && at.x + at.w > eye.x && at.y < eye.y + eye.h && at.y + at.h > eye.y; }).slice(0, 24).map(about),
    boards: [...S.sel.boards].map(about), notes: [...S.sel.notes].map(id => ({ id, kind: kindOf(S.index.notes[id]), text: S.index.notes[id].text ?? S.index.notes[id].name ?? "" })),
    els: S.sel.board ? S.sel.els.map(mark => { const el = elOf(S.sel.board ?? "", mark); return { ...about(S.sel.board ?? ""), el: mark, tag: el?.localName, is: el ? callIt(el) : "", quote: el ? wordsOf(el).slice(0, 400) : "" }; }) : [], words: markedWords(), version: /** @type {any} */ (S.versions.at(-1))?.n ?? 0 });
}, 500);
for (const what of ["select", "still", "page"]) on(what, tellView);
document.addEventListener("visibilitychange", tellView);

// ---------------------------------------------------------------------------------------------------------------------

function goTo(/** @type {string} */ hash) {
  const said = new URLSearchParams(hash.replace(/^#/, "")), file = said.get("board"), page = said.get("page"), pin = Number(said.get("said"));
  if (file && S.index.boards[file]) { goPage(S.index.boards[file].page); select({ boards: [file] }); fitBoard(file, 0); return true; }
  if (page && S.index.pages.some(one => one.id === page)) { goPage(page); return true; }
  if (pin && S.threads.some(thread => thread.id === pin)) { showThread(pin, true); return true; }
  return false;
}
addEventListener("hashchange", () => goTo(location.hash));

/** The service was started again, maybe by a newer program: this page is of the one before. */
let old = false;
/** Something is being written, shown or held. Words left in a closed box move nothing: only an open one counts. */
function busy() { return !!S.writing || saying() || writing(document.activeElement) || isPlaying() || cropping() || !!document.querySelector(".dialog-back, .stage:active"); }
/** Whatever a new start of the page would take away. */
const inHand = () => S.saving || unsent() || busy();
/** Takes the page anew once nothing is in hand; till then it goes on as it is. It comes back to where it stood. */
function anew() {
  if (inHand()) return void setTimeout(anew, 400);
  try { sessionStorage.setItem("canvas-stood", JSON.stringify({ page: S.page, cam: S.cam, saw: sights() })); } catch { /* shown where nothing may be kept */ }
  location.reload();
}
function asItStood() {
  try {
    const { page, cam, saw: had } = JSON.parse(sessionStorage.getItem("canvas-stood") ?? "{}"); sessionStorage.removeItem("canvas-stood");
    if (!cam) return false;
    if (page && S.index.pages.some(one => one.id === page)) goPage(page);
    moveTo(cam); if (had && !sights()) fitAll(0); return true;
  } catch { return false; }
}
addEventListener("beforeunload", event => { if (S.writing) stopWriting(); if (S.saving) { void flush(); keepHere(); event.preventDefault(); } });

addEventListener("unhandledrejection", event => { const said = event.reason instanceof Error ? event.reason.message : String(event.reason); if (said && !S.away) toast(said, null, 9000); });

/** The folder of this canvas is no longer where it was. */
let moved = false;
/** @type {Set<string>} */ const drawnOnce = new Set();
on("drawn", (/** @type {string} */ file) => drawnOnce.add(file));
try {
  await load();
  emit("index"); emit("page"); drawBars();
  if (!asItStood() && !goTo(location.hash)) { const many = boardsOn(S.index, S.page).length > 8, first = plain || many ? undefined : S.index.launch?.file; if (first && S.index.boards[first]) fitBoard(first, 0); else { const all = everything(), [top] = reading(S.index, S.page); if (top && !many && innerWidth < 720) fitBoard(top, 0); else if (all) fit(all, { ms: 0 }); else moveTo({ x: innerWidth / 2 - 400, y: innerHeight / 2 - 260, z: 0.8 }); } }
  if (piece) { fit(piece, { ms: 0, most: 2 }); if (new URLSearchParams(location.hash.slice(1)).has("ring")) setRing(() => ({ area: piece, things: [] })); }
  const wrong = S.trouble.find(say => !/文件有，位置表里没有/.test(say));
  if (wrong && !plain) toast(wrong, null, 9000);
  if (!boardsOn(S.index, S.page).length && !shownNotes().length) toast("还空着。按 F 加一块，或让智能体来画");
  net.listen((kind, data) => {
    if (kind === "files") take(data);
    else if (kind === "side") { const before = S.threads; S.threads = data.threads; S.versions = data.versions; emit("side"); emit("said"); for (const thread of S.threads) { const had = before.find(one => one.id === thread.id), last = thread.replies.at(-1); if (last && last.by !== "使用者" && last.at !== had?.replies.at(-1)?.at) toast(`${last.by} 回了第 ${thread.id} 条：${last.text.length > 120 ? `${last.text.slice(0, 120)}…` : last.text}`, { label: "看", run: () => showThread(thread.id, true) }); } }
    else if (kind === "lost") tellLost(data.lost);
    else if (kind === "moved") { S.away = moved = true; toast("画布的文件夹挪走了，或改了名。跟智能体说“把画布再打开”，这一页自己会接上", null, 600_000, "away"); }
    else if (kind === "away") { S.away = true; if (!moved) toast("画布关了。跟智能体说“把画布再打开”，这一页自己会接上", null, 600_000, "away"); }
    else { S.away = moved = false; clearToast("away"); toast("又连上了"); void refresh().then(async now => { S.threads = now.threads; S.versions = now.versions; emit("side"); emit("said"); await flush(); if (now.moved && !old) { old = true; anew(); } }); }
  });
  stage.focus({ preventScroll: true });
  // It listens already: what is written meanwhile is not missed. And the page is the person's: what they have begun by then keeps the focus.
  /** @type {any} */ (window).canvasReady = (async () => { if (!plain) { await waited(); takeUp(); } return allDrawn(); })();
} catch (error) { app.replaceChildren(h("div.gone", null, `打不开这张画布：${/** @type {Error} */ (error).message}`)); }
/** Once every board of the page is on the wall, whether by its text or by its script. */
async function allDrawn() {
  await new Promise(done => setTimeout(done, 200));
  for (let i = 0; i < 80; i++) { if (shownBoards().every(file => drawnOnce.has(file))) break; await new Promise(done => setTimeout(done, 80)); }
  await new Promise(done => setTimeout(done, 200));
  const all = piece ?? everything();
  return all ? { x: all.x * S.cam.z + S.cam.x, y: all.y * S.cam.z + S.cam.y, w: all.w * S.cam.z, h: all.h * S.cam.z } : { x: 0, y: 0, w: innerWidth, h: innerHeight };
}
