// The side: how what is chosen looks, what lies in what, the text itself, what was said, and the versions kept.
import { PAPER, nameOf, noteSize } from "../../board/format.mjs";
import { parse, props } from "../../board/parse.mjs";
import { outer, replace, setProp, setStyle } from "../../board/change.mjs";
import { merge, refind } from "../../board/merge.mjs";
import { S, commit, emit, lastDone, on, pageId, select, shownBoards, takeBack } from "../base/store.mjs";
import { fit, fitBoard } from "../wall/camera.mjs";
import { boxOf, callIt, docOf, elOf, isGround, items, markOf, owner, wordsOf } from "../wall/frames.mjs";
import { INKS, KINDS, areaOf, kindOf, noteEl } from "../wall/notes.mjs";
import { align, attribute, cellAt, changeTable, flip, group, leadTo, linkOf, putInto, style, textOf, ungroup, workedOut, tallBy } from "../edit/edit.mjs";
import { crop } from "../edit/crop.mjs";
import { chosen, setHover } from "../wall/overlay.mjs";
import { threadList } from "./comments.mjs";
import { versionList } from "./compare.mjs";
import { save } from "../edit/clip.mjs";
import { clearToast, copyWords, h, icon, iconButton, later, toast, unlessPressed } from "../base/ui.mjs";

/** @type {HTMLElement} */ let panel;
/** @type {HTMLElement} */ let tabs;
/** @type {HTMLElement} */ let inside;
let tab = "look", dirty = false;
/** @type {Set<string>} */ const shut = new Set();
const TABS = /** @type {const} */ ([["look", "样子"], ["layers", "图层"], ["code", "代码"]]);
const LISTS = /** @type {Record<string, string>} */ ({ said: "说过的话", versions: "留下的版本" });
let change = () => {};

export function startPanel(/** @type {HTMLElement} */ app, /** @type {() => void} */ changed) {
  change = changed;
  tabs = h("div.tabs"); inside = h("div.panel-in");
  panel = h("aside.panel", { "aria-label": "旁边" }, tabs, inside); app.append(panel);
  panel.addEventListener("pointerleave", () => setHover(null));
  for (const what of ["select", "index", "page", "side", "said"]) on(what, soon);
  on("drawn", (/** @type {string} */ file) => { if (file === S.sel.board || S.sel.boards.has(file)) soon(); });
  on("texts", soon);
}
export const isOpen = () => panel.classList.contains("open");
export const openTab = () => isOpen() ? tab : "";
export function openPanel(/** @type {string} */ to = tab) { tab = to; panel.classList.add("open"); panel.parentElement?.classList.add("with-panel"); draw(); change(); }
export function closePanel() { panel.classList.remove("open"); panel.parentElement?.classList.remove("with-panel"); change(); }
export const togglePanel = (/** @type {string} */ to) => isOpen() && (tab === to || to === "look" && TABS.some(([id]) => id === tab)) ? closePanel() : openPanel(to);
/** Code written and not put in yet, as it stands in the panel: nobody else's change takes it away, and it is there again after a look at another tab. @type {any[] | null} */ let typed = null;
// Of what is inside only the lists: a remark or a version goes by its number. The rest goes by where things stand on a board, and that may be another place by now.
const soon = later(unlessPressed(() => [tabs, LISTS[tab] ? inside : null], () => { if (isOpen()) { if (tab === "code" && typed) return; if (inside.contains(document.activeElement) && /^(input|textarea|select)$/.test(document.activeElement?.localName ?? "") && !/^(checkbox|color)$/.test(/** @type {any} */ (document.activeElement).type)) { dirty = true; return; } draw(); } }), 40);

function draw() {
  dirty = false;
  const top = inside.scrollTop;
  tabs.replaceChildren(...LISTS[tab] ? [h("b", { style: { flex: "1", lineHeight: "30px", paddingLeft: "6px" } }, LISTS[tab])] : TABS.map(([id, label]) => h("button", { type: "button", class: id === tab ? "on" : "", onclick: () => openPanel(id) }, label)), iconButton("x", "收起来", closePanel, { size: 16 }));
  inside.replaceChildren(.../** @type {Node[]} */ ((tab === "layers" ? layers() : tab === "code" ? code() : tab === "said" ? threadList() : tab === "versions" ? versionList() : look()).flat(3).filter(Boolean)));
  inside.scrollTop = top;
  const at = `${tab}:${S.sel.board}:${S.sel.els.join()}`;
  if (tab === "layers" && at !== drawnFor) inside.querySelector(".tree.on")?.scrollIntoView({ block: "nearest" });
  drawnFor = at;
}
let drawnFor = "";

// ---------------------------------------------------------------------------------------------------------------------
// Fields

/** @param {string} label @param {...any} kids */
const field = (label, ...kids) => h("div.f", null, h("label", null, label), h("div.in", null, kids));
const two = (/** @type {string} */ label, /** @type {any[]} */ ...kids) => h("div.f.two", null, h("label", null, label), h("div.in", null, kids));
/** A number that is written, stepped with the arrows, and left as it is when nothing sensible is written. @param {number | string} value @param {string} label @param {(value: string) => void} put @param {{ unit?: string, min?: number, step?: number, sign?: string }} [how] */
function number(value, label, put, how = {}) {
  const el = h("input", { type: "text", inputMode: "decimal", value: value === "" ? "" : `${value}`, title: label, "aria-label": label });
  const done = () => { const said = el.value.trim(); if (said === String(value)) return; if (said === "") return put(""); const n = parseFloat(said); if (!Number.isFinite(n)) { el.value = String(value); return; } put(/[%a-z]$/i.test(said) ? said : `${Math.max(how.min ?? -Infinity, n)}${how.unit ?? "px"}`); };
  el.addEventListener("keydown", (/** @type {KeyboardEvent} */ event) => {
    event.stopPropagation();
    if (event.key === "Enter") { done(); el.blur(); } else if (event.key === "Escape") { el.value = String(value); el.blur(); }
    else if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); const n = (parseFloat(el.value) || 0) + (event.key === "ArrowUp" ? 1 : -1) * (how.step ?? 1) * (event.shiftKey ? 10 : 1); el.value = String(Math.max(how.min ?? -Infinity, Math.round(n * 100) / 100)); done(); value = el.value; }
  });
  el.addEventListener("blur", () => { done(); if (dirty) setTimeout(() => soon(), 0); });
  return how.sign ? h("label.n", null, h("i", null, how.sign), el) : el;
}
/** @param {string} value @param {string} label @param {(value: string) => void} put @param {boolean} [long] */
function words(value, label, put, long = false) {
  const el = h(long ? "textarea" : "input", { ...long ? { rows: 3 } : { type: "text" }, value, "aria-label": label });
  el.addEventListener("keydown", (/** @type {KeyboardEvent} */ event) => { event.stopPropagation(); if (event.isComposing) return; if (event.key === "Enter" && !long) el.blur(); else if (event.key === "Escape") { el.value = value; el.blur(); } });
  el.addEventListener("blur", () => { if (el.value !== value) put(el.value); if (dirty) setTimeout(() => soon(), 0); });
  return el;
}
/** @param {Array<[string, string | HTMLElement, string]>} choices value, what is shown, what it is called @param {string} now @param {(value: string) => void} put */
const seg = (choices, now, put) => h("div.seg", { role: "group" }, choices.map(([value, shown, label]) => h("button", { type: "button", title: label, "aria-label": label, "aria-pressed": String(value === now), class: value === now ? "on" : "", onclick: () => put(value) }, shown)));
const pick = (/** @type {Array<[string, string]>} */ choices, /** @type {string} */ now, /** @type {(value: string) => void} */ put, /** @type {string} */ label) => h("select", { "aria-label": label, onchange: (/** @type {Event} */ event) => put(/** @type {HTMLSelectElement} */ (event.currentTarget).value) }, choices.some(([value]) => value === now) ? null : h("option", { value: now }, now || "—"), choices.map(([value, shown]) => h("option", { value, selected: value === now }, shown)));
/** A colour that is picked or written. @param {string} now @param {string} label @param {(value: string) => void} put */
function color(now, label, put) {
  const hex = toHex(now), clear = !now || now === "transparent" || /^rgba\([^)]*,\s*0\)$/.test(now) || /\/\s*0\)/.test(now);
  return [h("div.swatch", null, h("i", { style: { background: clear ? "" : now } }), h("input", { type: "color", value: hex, "aria-label": label, oninput: (/** @type {Event} */ event) => put(/** @type {HTMLInputElement} */ (event.currentTarget).value) })), words(clear ? "" : /^rgb\(/.test(now) ? hex : now, label, value => put(value)), clear ? null : iconButton("x", `去掉${label}`, () => put(""), { size: 14, style: { width: "24px", height: "28px" } })];
}
function toHex(/** @type {string} */ said) { const found = /rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)/.exec(said); return found ? `#${found.slice(1, 4).map(n => Number(n).toString(16).padStart(2, "0")).join("")}` : /^#[0-9a-f]{6}$/i.test(said) ? said : /^#[0-9a-f]{3}$/i.test(said) ? `#${[...said.slice(1)].map(c => c + c).join("")}` : "#ffffff"; }
const check = (/** @type {string} */ label, /** @type {boolean} */ on_, /** @type {(on: boolean) => void} */ put) => h("label.check", null, h("input", { type: "checkbox", checked: on_, onchange: (/** @type {Event} */ event) => put(/** @type {HTMLInputElement} */ (event.currentTarget).checked) }), label);
const px = (/** @type {string} */ value) => { const n = parseFloat(value); return Number.isFinite(n) ? Math.round(n * 100) / 100 : ""; };

// ---------------------------------------------------------------------------------------------------------------------
// How it looks

function look() {
  const all = chosen();
  if (!all.length) return wallLook();
  if (S.sel.els.length) return elLook(all.length);
  if (S.sel.boards.size === 1 && !S.sel.notes.size) return boardLook([...S.sel.boards][0]);
  if (S.sel.notes.size === 1 && !S.sel.boards.size) return noteLook([...S.sel.notes][0]);
  return [h("p.what-is", null, `${all.length} 样`), alignRow(true), saves([...S.sel.boards])];
}
const alignRow = (/** @type {boolean} */ many) => [field("对齐", seg([["left", icon("alignLeft", 15), "左边对齐"], ["center", icon("alignCenter", 15), "左右居中"], ["right", icon("alignRight", 15), "右边对齐"]], "", value => align(/** @type {any} */ (value))), seg([["top", "上", "上边对齐"], ["middle", "中", "上下居中"], ["bottom", "下", "下边对齐"]], "", value => align(/** @type {any} */ (value)))), many ? field("匀开", seg([["across", icon("row", 15), "横着匀开"], ["down", icon("column", 15), "竖着匀开"]], "", value => align(/** @type {any} */ (value)))) : null];
function wallLook() {
  const files = shownBoards();
  return [h("p.what-is", null, S.index.pages.find(page => page.id === pageId())?.name ?? S.name), h("div", { style: { marginTop: "8px" } }, files.map(file => h("button.list-row", { type: "button", onclick: () => { select({ boards: [file] }); fitBoard(file); }, onmouseenter: () => setHover({ file }) }, h("span", null, nameOf(S.index, file))))), files.length ? saves(files) : h("p.empty", null, "这一页还空着。")];
}
const SIZES = /** @type {Array<[string, string]>} */ ([["1440x900", "电脑 1440 × 900"], ["1280x800", "电脑 1280 × 800"], ["1920x1080", "幻灯片 1920 × 1080"], ["768x1024", "平板 768 × 1024"], ["390x844", "手机 390 × 844"], ["794x1123", "A4 竖"], ["1123x794", "A4 横"], ["1080x1080", "方图 1080"], ["1080x1440", "竖图 1080 × 1440"]]);
function boardLook(/** @type {string} */ file) {
  const board = S.index.boards[file], put = (/** @type {Record<string, any>} */ given, merge = "") => commit("改这一块", { index: draft => { const at = draft.boards[file]; if (at) for (const [key, value] of Object.entries(given)) if (value === undefined || value === "" || value === false) delete at[key]; else at[key] = value; } }, merge ? { merge: `${merge}:${file}` } : {});
  const whole = (/** @type {string} */ key, /** @type {number} */ least = -1e6) => (/** @type {string} */ value) => { const n = Math.round(parseFloat(value)); if (Number.isFinite(n)) put({ [key]: Math.min(8000, Math.max(least, n)) || 0 }, key); };
  const doc = docOf(file), ground = /** @type {HTMLElement | null} */ (doc?.body.querySelector(":scope [data-cv]")), high = doc?.body ? Math.max(doc.body.scrollHeight, ground?.scrollHeight ?? 0) : 0, guides = Array.isArray(board.guides) ? board.guides : [];
  const mark = ground ? markOf(ground) : "", tune = props(textOf(file)), named = Object.entries(tune).filter(([key]) => !key.startsWith("$"));
  return [
    h("p.what-is", null, nameOf(S.index, file)),
    items.get(file)?.trouble ? h("p", { style: { color: "var(--red)" } }, items.get(file)?.trouble) : null,
    named.length ? [h("h3", null, "调节"), named.map(([key, spec]) => tuning(file, key, spec))] : null,
    h("h3", null, "这一块"),
    field("名字", words(board.title ?? "", "名字", value => put({ title: value.trim() }))),
    two("大小", number(board.w, "宽", whole("w", 40), { min: 40, sign: "宽" }), number(board.h, "高", whole("h", 40), { min: 40, sign: "高" })),
    field("常用", pick(SIZES, `${board.w}x${board.h}`, value => { const [w, tall] = value.split("x").map(Number); if (w && tall) put({ w, h: tall }); }, "常用大小")),
    high > board.h + 2 ? field("", h("button.tb.edge", { type: "button", onclick: () => put({ h: Math.min(8000, high) }) }, `放到装得下：${high}`)) : null,
    two("位置", number(board.x, "横", whole("x"), { sign: "横" }), number(board.y, "竖", whole("y"), { sign: "竖" })),
    ground && !workedOut(file, mark, ["background-color"]) ? field("底色", color(getComputedStyle(ground).backgroundColor, "底色", value => { const { file: own, id } = owner(file, mark); commit("改底色", { files: { [own]: setStyle(textOf(own), id, { "background-color": value || null }) } }, { merge: `ground:${file}` }); })) : null,
    field("圆角", number(board.radius ?? 0, "圆角", whole("radius", 0), { min: 0 })),
    check("不要边和底", !!board.frameless, value => put({ frameless: value })),
    check("能点能用", !!board.is_interactive, value => put({ is_interactive: value })),
    field("打印", pick([["", "一块一张纸"], ...Object.entries(PAPER).map(([key, one]) => /** @type {[string, string]} */ ([key, `按 ${one.name} 分页`]))], board.print ?? "", value => put({ print: value }), "打印")),
    h("h3", null, "参考线"),
    guides.map((/** @type {any} */ guide, /** @type {number} */ i) => two(guide.kind === "grid" ? "格子" : guide.kind === "rows" ? "横条" : "竖栏", number(guide.kind === "grid" ? guide.size ?? 8 : guide.count ?? 12, guide.kind === "grid" ? "格子大小" : "几条", value => put({ guides: guides.map((/** @type {any} */ one, /** @type {number} */ j) => j === i ? { ...one, [guide.kind === "grid" ? "size" : "count"]: Math.max(1, Math.round(parseFloat(value) || 1)) } : one) }, "guides"), { min: 1 }), guide.kind === "grid" ? null : number(guide.gutter ?? 24, "间隔", value => put({ guides: guides.map((/** @type {any} */ one, /** @type {number} */ j) => j === i ? { ...one, gutter: Math.max(0, parseFloat(value) || 0) } : one) }, "guides"), { min: 0 }), iconButton("trash", "去掉", () => put({ guides: guides.length > 1 ? guides.filter((/** @type {any} */ _one, /** @type {number} */ j) => j !== i) : undefined }), { size: 15 }))),
    field("加", seg([["columns", icon("row", 15), "竖栏"], ["rows", icon("column", 15), "横条"], ["grid", icon("grid", 15), "格子"]], "", value => put({ guides: [...guides, value === "grid" ? { kind: "grid", size: 8 } : value === "rows" ? { kind: "rows", count: 8, gutter: 16, margin: 0 } : { kind: "columns", count: 12, gutter: 24, margin: 48 }] }))),
    saves([file]),
  ];
}
/** A control the board itself declares. @param {string} file @param {string} key @param {any} spec */
function tuning(file, key, spec) {
  const label = spec?.label ?? key, now = spec?.default, put = (/** @type {any} */ value) => commit("调节", { files: { [file]: setProp(textOf(file), key, value) } }, { merge: `tune:${file}:${key}` }), kind = spec?.editor ?? spec?.tsType ?? typeof now;
  if (kind === "boolean" || typeof now === "boolean") return check(label, !!now, put);
  if (kind === "color") return field(label, color(String(now ?? ""), label, put));
  if (kind === "enum" || Array.isArray(spec?.options)) return field(label, pick((spec.options ?? []).map((/** @type {any} */ value) => [String(value), String(value)]), String(now), put, label));
  if (kind === "range" || kind === "number" || kind === "int" || kind === "float" || typeof now === "number") return field(label, h("input", { type: "range", min: spec.min ?? 0, max: spec.max ?? 100, step: spec.step ?? 1, value: now, "aria-label": label, style: { flex: "1", accentColor: "var(--blue)" }, oninput: (/** @type {Event} */ event) => put(Number(/** @type {HTMLInputElement} */ (event.currentTarget).value)) }), h("span", { style: { width: "42px", textAlign: "right" } }, `${now}${spec.unit ?? ""}`));
  return field(label, words(String(now ?? ""), label, put, kind === "textarea"));
}
const saves = (/** @type {string[]} */ files) => files.length ? [h("h3", null, "存出去"), h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px" } }, /** @type {Array<[string, any]>} */ ([["PNG", { format: "png", scale: 2 }], ["PDF", { format: "pdf" }], ["HTML", { format: "html" }]]).map(([label, ask]) => h("button.tb.edge", { type: "button", onclick: () => void save({ ...ask, files }) }, icon("download", 14), label)))] : null;

const FONTS = /** @type {Array<[string, string]>} */ ([["", "跟着外层"], ['system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif', "黑体"], ['"Songti SC", "Noto Serif CJK SC", SimSun, Georgia, serif', "宋体"], ['"Kaiti SC", STKaiti, KaiTi, serif', "楷体"], ["ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", "等宽"]]);
const SHADOWS = /** @type {Array<[string, string]>} */ ([["", "没有"], ["0 1px 3px rgba(20, 24, 32, 0.16)", "浅"], ["0 6px 18px rgba(20, 24, 32, 0.16)", "中"], ["0 18px 48px rgba(20, 24, 32, 0.22)", "深"]]);
function elLook(/** @type {number} */ count) {
  const file = S.sel.board ?? "", el = elOf(file, S.sel.els[0]);
  if (!el) return [h("p.empty", null, "这一件已经不在了。")];
  const now = getComputedStyle(el), own = el.style, put = (/** @type {Record<string, string | null>} */ given) => style(given), only = count === 1, svg = !!el.closest("svg"), texts = !svg && !!wordsOf(el), free = /absolute|fixed/.test(now.position), kids = !svg && el.children.length > 0, flex = /flex/.test(now.display), grid = /grid/.test(now.display);
  const turned = /rotate\((-?[\d.]+)deg\)/.exec(own.transform)?.[1] ?? "0", border = px(now.borderTopWidth), blur = /blur\(([\d.]+)px\)/.exec(own.filter)?.[1] ?? "0", gradient = /linear-gradient\((-?[\d.]+)deg,\s*(.+?\)?|#\w+)(?:\s+[\d.]+%)?,\s*(rgb[^)]+\)|#\w+)/.exec(own.backgroundImage || own.background || "");
  // The size is that of the box one sees, its padding and its line too.
  const sized = (/** @type {"width" | "height"} */ side, /** @type {string} */ value) => ({ [side]: value || null, ...value && !svg && now.boxSizing !== "border-box" ? { "box-sizing": "border-box" } : {} });
  const lead = only ? linkOf(file, S.sel.els[0]) : null, cell = cellAt();
  return [
    h("p.what-is", null, only ? callIt(el) : `${count} 件`),
    !only || free ? alignRow(!only) : null,
    texts ? [h("h3", null, "字"),
      field("字体", pick(FONTS, own.fontFamily.replace(/'/g, '"'), value => put({ "font-family": value || null }), "字体")),
      two("大小", number(px(now.fontSize), "字号", value => put({ "font-size": value || null }), { min: 6 }), pick([["400", "常规"], ["500", "中"], ["600", "半粗"], ["700", "粗"], ["800", "特粗"]], now.fontWeight, value => put({ "font-weight": value }), "粗细")),
      field("颜色", color(now.color, "字的颜色", value => put({ color: value || null }))),
      field("样式", seg([["left", icon("alignLeft", 15), "靠左"], ["center", icon("alignCenter", 15), "居中"], ["right", icon("alignRight", 15), "靠右"]], now.textAlign.replace("start", "left").replace("end", "right"), value => put({ "text-align": value })), h("div.seg", { style: { flex: "none", width: "66px" } }, h("button", { type: "button", title: "斜体", class: now.fontStyle === "italic" ? "on" : "", onclick: () => put({ "font-style": now.fontStyle === "italic" ? null : "italic" }) }, icon("italic", 15)), h("button", { type: "button", title: "下划线", class: now.textDecorationLine.includes("underline") ? "on" : "", onclick: () => put({ "text-decoration": now.textDecorationLine.includes("underline") ? "none" : "underline" }) }, icon("underline", 15)))),
      two("间距", number(now.lineHeight === "normal" ? "" : Math.round(parseFloat(now.lineHeight) / parseFloat(now.fontSize) * 100) / 100, "行距", value => put({ "line-height": value || null }), { unit: "", min: 0.6, step: 0.05, sign: "行" }), number(px(now.letterSpacing) || 0, "字距", value => put({ "letter-spacing": value || null }), { step: 0.5, sign: "字" }))] : null,
    h("h3", null, "位置和大小"),
    two("大小", number(svg ? px(now.width) : /** @type {HTMLElement} */ (el).offsetWidth, "宽", value => put(sized("width", value)), { min: 0, sign: "宽" }), number(svg ? px(now.height) : /** @type {HTMLElement} */ (el).offsetHeight, "高", value => put(value ? tallBy(/** @type {HTMLElement} */ (el), parseFloat(value)) : sized("height", "")), { min: 0, sign: "高" })),
    svg && el.localName !== "svg" ? null : field("放法", seg([["flow", "跟着排", "跟着前后的东西排"], ["free", "自由放", "想放哪放哪"]], free ? "free" : "flow", value => { if (value === "flow") put({ position: null, left: null, top: null, right: null, bottom: null }); else if (!free) { const box = /** @type {HTMLElement} */ (el), holder = /** @type {HTMLElement | null} */ (el.offsetParent); void holder; put({ position: "absolute", left: `${box.offsetLeft}px`, top: `${box.offsetTop}px`, width: `${box.offsetWidth}px`, "box-sizing": "border-box" }); } })),
    free ? two("位置", number(px(now.left), "离左边", value => put({ left: value || null, right: null }), { sign: "横" }), number(px(now.top), "离上边", value => put({ top: value || null, bottom: null }), { sign: "竖" })) : null,
    two("转", number(turned, "转多少度", value => put({ transform: `${own.transform.replace(/\s*rotate\([^)]*\)/, "")} ${parseFloat(value) ? `rotate(${parseFloat(value)}deg)` : ""}`.trim() || null }), { unit: "" }), seg([["x", icon("flipV", 15), "左右翻"], ["y", icon("flipH", 15), "上下翻"]], "", value => flip(/** @type {any} */ (value)))),
    kids ? [h("h3", null, "里面怎么排"),
      field("排法", seg([["block", icon("layers", 15), "一块块往下"], ["row", icon("row", 15), "横着排"], ["column", icon("column", 15), "竖着排"], ["grid", icon("grid", 15), "排成格"]], flex ? now.flexDirection.startsWith("row") ? "row" : "column" : grid ? "grid" : "block", value => put(value === "block" ? { display: null, "flex-direction": null, "grid-template-columns": null } : value === "grid" ? { display: "grid", "flex-direction": null, "grid-template-columns": "repeat(2, minmax(0, 1fr))", gap: own.gap || "16px" } : { display: "flex", "flex-direction": value === "column" ? "column" : null, "grid-template-columns": null, gap: own.gap || "16px" }))),
      flex || grid ? two("间隔", number(px(now.rowGap) || 0, "间隔", value => put({ gap: value || null }), { min: 0 }), grid ? number(now.gridTemplateColumns.split(" ").length, "几列", value => put({ "grid-template-columns": `repeat(${Math.max(1, Math.round(parseFloat(value) || 1))}, minmax(0, 1fr))` }), { min: 1 }) : pick([["normal", "撑满"], ["flex-start", "靠前"], ["center", "居中"], ["flex-end", "靠后"], ["baseline", "对字脚"]], now.alignItems, value => put({ "align-items": value === "normal" ? null : value }), "对齐")) : null,
      flex ? field("分布", pick([["normal", "靠前"], ["center", "居中"], ["flex-end", "靠后"], ["space-between", "两头撑开"], ["space-evenly", "匀开"]], now.justifyContent, value => put({ "justify-content": value === "normal" ? null : value }), "分布")) : null] : null,
    svg ? null : [two("内边距", number(px(now.paddingTop) || 0, "上下", value => put({ "padding-top": value || null, "padding-bottom": value || null }), { min: 0, sign: "上下" }), number(px(now.paddingLeft) || 0, "左右", value => put({ "padding-left": value || null, "padding-right": value || null }), { min: 0, sign: "左右" })),
      h("h3", null, "底和边"),
      field("底色", color(now.backgroundColor, "底色", value => put({ "background-color": value || null, ...own.background && !own.backgroundColor ? { background: null } : {} }))),
      gradient ? field("渐变", color(gradient[2], "从", value => put({ "background-image": value ? `linear-gradient(${gradient[1]}deg, ${value}, ${gradient[3]})` : null })), number(gradient[1], "角度", value => put({ "background-image": `linear-gradient(${parseFloat(value) || 0}deg, ${gradient[2]}, ${gradient[3]})` }), { unit: "" })) : null,
      gradient ? field("", color(gradient[3], "到", value => put({ "background-image": value ? `linear-gradient(${gradient[1]}deg, ${gradient[2]}, ${value})` : null }))) : field("", h("button.tb.edge", { type: "button", onclick: () => put({ "background-image": `linear-gradient(135deg, ${toHex(now.backgroundColor)}, #dbe6fb)` }) }, "加渐变")),
      two("边", number(border || 0, "边的粗细", value => put(parseFloat(value) ? { border: `${parseFloat(value)}px ${now.borderTopStyle === "none" ? "solid" : now.borderTopStyle} ${toHex(now.borderTopColor)}` } : { border: null, "border-width": null }), { min: 0 }), pick([["none", "没有"], ["solid", "实线"], ["dashed", "虚线"], ["dotted", "点线"]], now.borderTopStyle, value => put(value === "none" ? { border: null } : { border: `${border || 1}px ${value} ${toHex(now.borderTopColor)}` }), "边的样子")),
      border ? field("边的颜色", color(now.borderTopColor, "边的颜色", value => put({ "border-color": value || null }))) : null,
      field("圆角", number(px(now.borderTopLeftRadius) || 0, "圆角", value => put({ "border-radius": value || null }), { min: 0 })),
      field("影子", pick(SHADOWS, own.boxShadow ? SHADOWS.find(([value]) => value && sameShadow(value, own.boxShadow))?.[0] ?? own.boxShadow : "", value => put({ "box-shadow": value || null }), "影子"))],
    two("效果", number(Math.round(parseFloat(now.opacity) * 100), "看得见几成", value => put({ opacity: parseFloat(value) >= 100 ? null : String(Math.max(0, parseFloat(value) || 0) / 100) }), { unit: "", min: 0, sign: "显" }), number(blur, "模糊", value => put({ filter: parseFloat(value) ? `blur(${parseFloat(value)}px)` : null }), { unit: "", min: 0, sign: "糊" })),
    el.localName === "img" && only ? [h("h3", null, "图片"), field("说明", words(el.getAttribute("alt") ?? "", "这张图是什么", value => attribute("alt", value))), field("装法", pick([["fill", "拉满"], ["cover", "裁满"], ["contain", "装下"]], now.objectFit, value => put({ "object-fit": value === "fill" ? null : value }), "怎么装")), field("", h("button.tb.edge", { type: "button", onclick: () => void crop({ board: file, mark: S.sel.els[0] }) }, "裁"), h("button.tb.edge", { type: "button", onclick: () => emit("replace-picture") }, "换一张"))] : null,
    cell && only ? [h("h3", null, "表格"), field("行", h("div.seg", null, h("button", { type: "button", onclick: () => changeTable("row", 1) }, icon("plus", 14), "下面加"), h("button", { type: "button", disabled: cell.rows < 2, onclick: () => changeTable("row", -1) }, icon("minus", 14), "去掉"))), field("列", h("div.seg", null, h("button", { type: "button", onclick: () => changeTable("column", 1) }, icon("plus", 14), "右边加"), h("button", { type: "button", disabled: cell.columns < 2, onclick: () => changeTable("column", -1) }, icon("minus", 14), "去掉")))] : null,
    only && !svg ? [h("h3", null, "点了去哪"),
      field("", pick([["", "哪也不去"], ...S.index.order.filter(path => path !== file).map(path => /** @type {[string, string]} */ ([path, nameOf(S.index, path)])), ...lead && !S.index.boards[lead.href] && lead.href ? [/** @type {[string, string]} */ ([lead.href, lead.href])] : []], lead?.href ?? "", leadTo, "点了去哪")),
      field("网址", words(/^[a-z]+:/i.test(lead?.href ?? "") ? lead?.href ?? "" : "", "网址", value => leadTo(/^(https?:|mailto:|tel:)/i.test(value.trim()) || !value.trim() ? value.trim() : `https://${value.trim()}`)))] : null,
    h("h3", null, "合起来"),
    field("", h("div.seg", null, h("button", { type: "button", title: "合到一起 ⌘G", onclick: () => group("group") }, "合"), h("button", { type: "button", title: "横着排成一组", onclick: () => group("row") }, icon("row", 15)), h("button", { type: "button", title: "竖着排成一组", onclick: () => group("column") }, icon("column", 15)), h("button", { type: "button", title: "拆开 ⇧⌘G", disabled: !only || !kids, onclick: ungroup }, "拆"))),
    only ? [h("h3", null, "存出去"), h("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap" } }, /** @type {Array<[string, any]>} */ ([["PNG 2×", { scale: 2 }], ["PNG 4×", { scale: 4 }], ["透明底", { scale: 2, clear: true }], ["JPEG", { scale: 2, type: "jpeg" }]]).map(([label, ask]) => h("button.tb.edge", { type: "button", onclick: () => void save({ format: "png", files: [file], el: S.sel.els[0], ...ask }) }, label)))] : null,
  ];
}
const sameShadow = (/** @type {string} */ a, /** @type {string} */ b) => { const el = document.createElement("i"); el.style.boxShadow = a; return el.style.boxShadow === b; };
function noteLook(/** @type {string} */ id) {
  const note = S.index.notes[id], kind = kindOf(note), put = (/** @type {Record<string, any>} */ given) => commit("改样子", { index: draft => { const at = draft.notes[id]; if (at) for (const [key, value] of Object.entries(given)) if (value === undefined || value === "" || value === false) delete at[key]; else at[key] = value; } }, { merge: `note:${id}:${Object.keys(given).join()}` }), n = (/** @type {string} */ key, least = -1e6) => (/** @type {string} */ value) => { const said = parseFloat(value); if (Number.isFinite(said)) put({ [key]: Math.max(least, Math.round(said)) }); };
  /** The first is what it is when nothing is said. */
  const dots = (/** @type {string} */ key, /** @type {number} */ shade, /** @type {[string, string] | null} */ plain = null) => h("div.dots", null, plain ? h("button", { type: "button", title: plain[0], "aria-label": plain[0], class: note[key] ? "" : "on", style: { background: plain[1] }, onclick: () => put({ [key]: undefined }) }) : null, Object.entries(INKS).map(([name, inks]) => h("button", { type: "button", title: COLORS[name], "aria-label": COLORS[name], class: note[key] === name ? "on" : "", style: { background: inks[shade] }, onclick: () => put({ [key]: note[key] === name ? undefined : name }) })));
  const text = kind === "title1" || kind === "sticky", line = ["line", "arrow", "pen", "rect", "oval"].includes(kind), area = areaOf(id);
  return [h("p.what-is", null, KINDS[kind] ?? "一样东西"),
    text ? [field("大小", number(Math.round(parseFloat(noteEl(id)?.style.fontSize ?? "") || noteSize(note)), "字号", value => { const said = parseFloat(value); if (Number.isFinite(said)) put({ size: Math.max(6, Math.round(said)), maxW: undefined }); }, { min: 6 }), h("div.seg", { style: { flex: "none", width: "66px" } }, h("button", { type: "button", title: "粗", class: (kind === "title1" ? note.bold !== false : note.bold) ? "on" : "", onclick: () => put({ bold: kind === "title1" ? note.bold === false ? undefined : 0 : !note.bold }) }, icon("bold", 15)), h("button", { type: "button", title: "斜", class: note.italic ? "on" : "", onclick: () => put({ italic: !note.italic }) }, icon("italic", 15)))), field("字色", dots("color", 0, ["黑", kind === "sticky" ? "#26241c" : "var(--ink)"]))] : null,
    kind === "sticky" ? field("纸", dots("fill", 1, ["黄", "#fdf0b8"])) : null,
    line || kind === "section" ? field("颜色", dots("color", 0)) : null,
    kind === "section" ? field("名字", words(note.name ?? "", "名字", value => put({ name: value }))) : null,
    line ? field("粗细", number(note.weight ?? 3, "粗细", n("weight", 1), { min: 1 })) : null,
    kind === "image" || kind === "video" ? [field("说明", words(note.alt ?? "", kind === "video" ? "这段片子是什么" : "这张图是什么", value => put({ alt: value }))), field("", h("button.tb.edge", { type: "button", onclick: () => void crop({ note: id }) }, "裁"), h("button.tb.edge", { type: "button", onclick: () => emit("replace-picture") }, "换一张"))] : null,
    kind === "link" ? [field("地址", words(note.href ?? "", "地址", value => put({ href: value.trim() }))), field("名字", words(note.title ?? "", "名字", value => put({ title: value })))] : null,
    two("位置", number(note.x, "横", n("x"), { sign: "横" }), number(note.y, "竖", n("y"), { sign: "竖" })),
    kind === "title1" ? null : two("大小", number(Math.round(area.w), "宽", n("w", 1), { min: 1, sign: "宽" }), kind === "sticky" ? null : number(Math.round(area.h), "高", n("h", 1), { min: 1, sign: "高" })),
    line || kind === "image" ? field("转", number(note.rotate ?? 0, "转多少度", value => put({ rotate: Math.round(parseFloat(value) || 0) || undefined }), { unit: "" })) : null];
}
const COLORS = /** @type {Record<string, string>} */ ({ gray: "灰", red: "红", orange: "橙", green: "绿", teal: "青", blue: "蓝", purple: "紫", pink: "粉" });

// ---------------------------------------------------------------------------------------------------------------------
// What lies in what

function layers() {
  const files = S.sel.board ? [S.sel.board] : S.sel.boards.size ? [...S.sel.boards] : [];
  if (!files.length) return shownBoards().slice().reverse().map(file => h("div.tree", { onclick: () => { select({ boards: [file] }); fitBoard(file); }, onmouseenter: () => setHover({ file }) }, h("span.fold"), h("span.t", null, nameOf(S.index, file))));
  return files.flatMap(file => { const doc = docOf(file); return [h("div.tree", { class: S.sel.boards.has(file) ? "on" : "", onclick: () => select({ boards: [file] }) }, h("span.fold", null, icon("right", 12)), h("b.t", null, nameOf(S.index, file))), ...doc ? [...doc.body.children].flatMap(el => rowsOf(file, el, 1)) : []]; });
}
/** @param {string} file @param {Element} el @param {number} deep @returns {HTMLElement[]} */
function rowsOf(file, el, deep) {
  const mark = markOf(el), kids = [...el.children].filter(kid => kid.localName !== "br");
  if (/^(style|script|link|template)$/.test(el.localName)) return [];
  if (!mark) return kids.flatMap(kid => rowsOf(file, kid, deep));
  const key = `${file}:${mark}`, svg = el.localName === "svg", open = !svg && kids.length && (deep < 3 ? !shut.has(key) : shut.has(key)) || S.sel.board === file && S.sel.els.some(one => one !== mark && one.startsWith(`${mark}.`));
  const row = h("div.tree", { draggable: true, style: { paddingLeft: `${deep * 12}px` }, class: S.sel.board === file && S.sel.els.includes(mark) ? "on" : "", onmouseenter: () => setHover({ board: file, mark }),
    onclick: (/** @type {MouseEvent} */ event) => { if (event.shiftKey || event.metaKey) select({ board: file, els: S.sel.board === file && S.sel.els.includes(mark) ? S.sel.els.filter(one => one !== mark) : [...S.sel.board === file ? S.sel.els : [], mark] }); else select(isGround(file, el) ? { boards: [file] } : { board: file, els: [mark] }); }, ondblclick: () => fit(boxOf(file, el), { most: 2, pad: 120 }),
    ondragstart: (/** @type {DragEvent} */ event) => event.dataTransfer?.setData("text/x-layer", JSON.stringify({ file, mark })), ondragover: (/** @type {DragEvent} */ event) => { if (event.dataTransfer?.types.includes("text/x-layer")) { event.preventDefault(); row.style.boxShadow = event.offsetY > 14 ? "inset 0 -2px var(--blue)" : "inset 0 2px var(--blue)"; } }, ondragleave: () => { row.style.boxShadow = ""; },
    ondrop: (/** @type {DragEvent} */ event) => { event.preventDefault(); row.style.boxShadow = ""; const said = JSON.parse(event.dataTransfer?.getData("text/x-layer") || "null"); if (said?.file !== file || said.mark === mark || mark.startsWith(`${said.mark}.`)) return; const cut = mark.lastIndexOf("."), at = Number(mark.slice(cut + 1)); if (Number.isFinite(at)) putInto(file, said.mark, cut < 0 ? "" : mark.slice(0, cut), at + (event.offsetY > 14 ? 1 : 0)); } },
    h("span.fold", { onclick: (/** @type {Event} */ event) => { event.stopPropagation(); if (shut.has(key)) shut.delete(key); else shut.add(key); draw(); } }, !svg && kids.length ? icon("right", 12) : null), h("span.t", null, callIt(el)));
  if (!open) row.classList.add("shut");
  return [row, ...open ? kids.flatMap(kid => rowsOf(file, kid, deep + 1)) : []];
}

// ---------------------------------------------------------------------------------------------------------------------
// The text itself

function code() {
  if (typed) return typed;
  const board = S.sel.board, mark = S.sel.els[0], file = board && mark ? owner(board, mark).file : [...S.sel.boards][0];
  if (!file) return [h("p.empty", null, "先点一样东西。")];
  let html = textOf(file), id = board && mark ? owner(board, mark).id : null, said = id ? outer(html, id) : html;
  const area = h("textarea", { spellcheck: false, value: said, "aria-label": "代码", style: { height: "calc(100vh - 170px)", width: "100%" } });
  const put = (first = false) => {
    if (area.value === said) return;
    if (!S.files.has(file)) return void toast("这一块已经拿掉了", { label: "复制", run: () => void copyWords(area.value) });
    // Put together with what was written into the file since this was opened.
    const mine = id ? replace(html, id, area.value) : area.value, now = textOf(file), both = merge(html, mine, now, first), made = both ?? (first ? mine : null);
    // Kept in the field until one of the two is chosen; what is written there meanwhile goes in with it.
    if (made === null) return void toast("智能体刚改了同一处，还没有放进去", { label: "用我的", run: () => put(true) });
    if (made !== now && !commit("改代码", { files: { [file]: made } })) return;
    if (first && both === null) { const one = lastDone(); toast("整块换成了你的，智能体这次改的没有留下", { label: "退回来", run: () => takeBack(one) }, 30_000); }
    typed = null;
    // What is written next starts from here, in this same field: were it another, the keys would go to the wall.
    const start = id ? parse(html).byId.get(id)?.start ?? -1 : 0, own = id ? parse(mine).byId.get(id) : null, to = own && own.start >= start && own.start < start + area.value.length ? refind(mine, made, own.id) : null;
    // Emptied, or no longer a thing of its own: nothing is chosen then, and no key does anything to the board.
    if (id && to === null) { select({}); drawPanel(); return; }
    html = made; id = to;
    said = id ? outer(html, id) : html;
    if (area.isConnected) area.focus({ preventScroll: true });
    if (area.value === said) return;
    const at = area.selectionStart; area.value = said; area.setSelectionRange(Math.min(at, said.length), Math.min(at, said.length));
  };
  area.addEventListener("input", () => { typed = area.value === said ? null : all; });
  area.addEventListener("keydown", (/** @type {KeyboardEvent} */ event) => { event.stopPropagation(); if (event.key === "Enter" && (event.metaKey || event.ctrlKey) || event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); put(); } else if (event.key === "Tab") { event.preventDefault(); area.setRangeText("  ", area.selectionStart, area.selectionEnd, "end"); } });
  const all = [h("p.what-is", null, id && board && elOf(board, mark) ? callIt(/** @type {Element} */ (elOf(board, mark))) : file), area, h("div", { style: { display: "flex", gap: "6px", marginTop: "8px" } }, h("button.tb.main", { type: "button", onclick: () => put() }, "放进去"), h("button.tb.edge", { type: "button", onclick: () => { typed = null; clearToast("用我的"); drawPanel(); } }, "不要了"))];
  return all;
}
const drawPanel = () => draw();
