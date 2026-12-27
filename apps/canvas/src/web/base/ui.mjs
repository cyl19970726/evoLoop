// Small things every part of the page uses: making elements, icons, menus, a line at the bottom that says what happened.
import { icons } from "./icons.mjs";

/**
 * An element with its properties and what stands in it: `on…` are listeners, `style` an object, `data` its dataset; false and null are left out.
 * @param {string} tag @param {Record<string, any> | null} [given] @param {...any} kids @returns {HTMLElement & Record<string, any>}
 */
export function h(tag, given, ...kids) {
  const [name, ...classes] = tag.split("."), el = /** @type {any} */ (document.createElement(name || "div"));
  if (classes.length) el.className = classes.join(" ");
  for (const [key, value] of Object.entries(given ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "style") Object.assign(el.style, value);
    else if (key === "data") Object.assign(el.dataset, value);
    else if (key === "class") el.className += ` ${value}`;
    else if (key in el && key !== "list" && key !== "form" && !key.startsWith("aria")) el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  add(el, kids);
  return el;
}
/** @param {Element} el @param {any[]} kids */
function add(el, kids) { for (const kid of kids) if (Array.isArray(kid)) add(el, kid); else if (kid !== false && kid !== null && kid !== undefined) el.append(kid); }
/** @param {string} name @param {number} [size] */
export function icon(name, size = 18) {
  const box = document.createElement("span");
  box.className = "icon"; box.setAttribute("aria-hidden", "true");
  box.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${icons[name] ?? ""}</svg>`;
  return box;
}
/** @param {string} name @param {string} label @param {(event: any) => void} onclick @param {Record<string, any>} [more] */
export const iconButton = (name, label, onclick, more = {}) => h("button.ib", { type: "button", title: label, "aria-label": label, onclick, ...more }, icon(name, more.size ?? 18));

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
/** “⌘D” on a Mac, “Ctrl D” elsewhere. @param {string} keys */
export const keysSaid = keys => mac ? keys : keys.replace(/⌘/g, "Ctrl ").replace(/⌥/g, "Alt ").replace(/⇧/g, "Shift ").trim();

/** @typedef {{ label?: string, icon?: string, keys?: string, run?: () => void, on?: boolean, off?: boolean, danger?: boolean, line?: boolean, sub?: Item[], el?: HTMLElement } | null | false | ""} Item */
let shown = /** @type {null | { box: HTMLElement, close: () => void }} */ (null);
export const closeMenu = () => shown?.close();
export const menuOpen = () => !!shown;
/** At a button or a point. @param {{ x: number, y: number } | HTMLElement} at @param {Item[]} items @param {{ up?: boolean, right?: boolean, width?: number }} [how] */
export function menu(at, items, how = {}) {
  const again = at instanceof HTMLElement && shown?.box.dataset.for === at.dataset.menu && at.dataset.menu;
  shown?.close();
  if (again) return;
  const box = h("div.menu", { role: "menu", tabIndex: -1, style: how.width ? { width: `${how.width}px` } : {} }, items.map(item => itemOf(item)));
  if (at instanceof HTMLElement) { at.dataset.menu ||= String(Math.random()).slice(2); box.dataset.for = at.dataset.menu; }
  document.body.append(box);
  const spot = at instanceof HTMLElement ? at.getBoundingClientRect() : new DOMRect(at.x, at.y, 0, 0), size = box.getBoundingClientRect();
  // Opened further inside, it grows upwards when there is no more room below.
  box.addEventListener("grown", () => { const now = box.getBoundingClientRect(); box.style.top = `${Math.max(8, Math.min(now.top, innerHeight - now.height - 8))}px`; });
  let x = how.right ? spot.right - size.width : spot.left, y = how.up ? spot.top - size.height - 8 : spot.bottom + (at instanceof HTMLElement ? 8 : 2);
  if (y + size.height > innerHeight - 8) y = Math.max(8, how.up || at instanceof HTMLElement ? spot.top - size.height - 8 : innerHeight - size.height - 8);
  x = Math.max(8, Math.min(x, innerWidth - size.width - 8));
  Object.assign(box.style, { left: `${x}px`, top: `${Math.max(8, y)}px` });
  const before = document.activeElement;
  const away = (/** @type {PointerEvent} */ event) => { if (!(event.target instanceof Node) || !box.contains(event.target) && !(at instanceof HTMLElement && at.contains(event.target))) shown?.close(); };
  const keys = (/** @type {KeyboardEvent} */ event) => {
    const all = /** @type {HTMLElement[]} */ ([...box.querySelectorAll("button:not(:disabled)")]), i = all.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); shown?.close(); if (before instanceof HTMLElement) before.focus(); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") { if (document.activeElement instanceof HTMLInputElement) return; event.preventDefault(); event.stopPropagation(); all[(i + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus(); }
  };
  addEventListener("pointerdown", away, true); addEventListener("keydown", keys, true);
  shown = { box, close: () => { box.remove(); removeEventListener("pointerdown", away, true); removeEventListener("keydown", keys, true); shown = null; } };
  box.focus({ preventScroll: true });
  return box;
}
/** @param {Item} item @returns {any} */
function itemOf(item) {
  if (!item) return null;
  if (item.line) return h("div.menu-line");
  if (item.el) return item.el;
  if (item.sub) {
    const kids = h("div.menu-sub", null, item.sub.map(itemOf));
    return h("div.menu-more", null, h("button.menu-item", { type: "button", onclick: (/** @type {Event} */ event) => { const own = /** @type {HTMLElement} */ (event.currentTarget).parentElement; own?.classList.toggle("open"); own?.closest(".menu")?.dispatchEvent(new Event("grown")); own?.scrollIntoView({ block: "nearest" }); } }, h("span.menu-tick"), h("span.menu-label", null, item.label), icon("right", 14)), kids);
  }
  return h("button.menu-item", { type: "button", role: "menuitem", disabled: item.off, class: item.danger ? "danger" : "", onclick: () => { closeMenu(); item.run?.(); } },
    h("span.menu-tick", null, item.on ? icon("check", 14) : item.icon ? icon(item.icon, 15) : null), h("span.menu-label", null, item.label), item.keys ? h("kbd", null, keysSaid(item.keys)) : null);
}

const lines = h("div.toasts");
/** One of a kind takes the place of the one before it; one that offers something is not pushed away by the next word. @param {string} text @param {{ label: string, run: () => void } | null} [act] @param {number} [ms] @param {string} [kind] */
export function toast(text, act = null, ms = act ? 9000 : 3600, kind = act ? act.label : "said") {
  clearToast(kind);
  const made = h("div.toast", { role: "status" }, h("span", null, text), act ? h("button", { type: "button", onclick: () => { made.remove(); act.run(); } }, act.label) : null);
  made.dataset.kind = kind;
  if (!lines.isConnected) document.body.append(lines);
  lines.append(made); while (lines.children.length > 3) lines.firstElementChild?.remove();
  // Whoever is writing is not looking: what offers something stays till they are done.
  const leave = () => { const at = document.activeElement; if (act && made.isConnected && (writing(at) || at?.localName === "iframe")) setTimeout(leave, 1500); else made.remove(); };
  setTimeout(leave, ms);
  return made;
}
export const clearToast = (/** @type {string} */ kind) => { for (const one of [...lines.children]) if (/** @type {HTMLElement} */ (one).dataset.kind === kind) one.remove(); };
/** Words to the clipboard, under one or more types; says whether they got there. A page shown inside another program may be refused the first way. @param {string | Record<string, string>} said */
export async function toClipboard(said) {
  const all = typeof said === "string" ? { "text/plain": said } : said;
  try { await navigator.clipboard.write([new ClipboardItem(Object.fromEntries(Object.entries(all).map(([type, value]) => [type, new Blob([value], { type })])))]); return true; } catch { /* the other way */ }
  let went = false;
  const put = (/** @type {ClipboardEvent} */ event) => { event.preventDefault(); event.stopImmediatePropagation(); for (const [type, value] of Object.entries(all)) event.clipboardData?.setData(type, value); went = true; };
  addEventListener("copy", put, true);
  try { return document.execCommand("copy") && went; } finally { removeEventListener("copy", put, true); }
}
/** The same from a button: it says how that went. @param {string} said @param {string} [done] */
export const copyWords = async (said, done = "已复制") => { if (await toClipboard(said)) toast(done); else toast(said.length < 200 ? `这里不让复制：${said}` : "这里不让复制", null, 60_000); };
/** A choice that cannot be taken back, or a page over the page. @param {string} title @param {any[]} inside @param {{ wide?: boolean, onclose?: () => void }} [how] */
export function dialog(title, inside, how = {}) {
  const close = () => { back.remove(); removeEventListener("keydown", keys, true); how.onclose?.(); };
  const keys = (/** @type {KeyboardEvent} */ event) => { if (event.key === "Escape" && !menuOpen()) { event.preventDefault(); event.stopPropagation(); close(); } };
  const back = h("div.dialog-back", { onpointerdown: (/** @type {PointerEvent} */ event) => { if (event.target === back) close(); } },
    h(`div.dialog${how.wide ? ".wide" : ""}`, { role: "dialog", "aria-label": title }, h("header", null, h("h2", null, title), iconButton("x", "关上", close)), h("div.dialog-in", null, inside)));
  addEventListener("keydown", keys, true);
  document.body.append(back);
  return close;
}
// A click comes only when the mouse goes down and up on the same element. What is drawn anew in between swallows the press, and nobody is told.
let pressed = /** @type {Node | null} */ (null), press = 0;
/** @type {Set<() => void>} */ const waiting = new Set();
const letGo = () => { pressed = null; const all = [...waiting]; waiting.clear(); for (const draw of all) draw(); };
export function watchPresses() {
  addEventListener("pointerdown", event => { press++; pressed = event.target instanceof Node ? event.target : null; }, true);
  // The click comes in the same go; what waited is drawn after it, unless the next press is there already.
  for (const what of /** @type {const} */ (["pointerup", "pointercancel"])) addEventListener(what, () => { const own = press; setTimeout(() => { if (own === press) letGo(); }); }, true);
  // Let go of where the page did not see it.
  addEventListener("pointermove", event => { if (pressed && !event.buttons) letGo(); }, true); addEventListener("blur", letGo);
}
/** `draw`, but while one of those places is being pressed only once it is let go. Only for buttons that mean the same whenever they are pressed: a wrong thing done is worse than a press lost. @param {() => Array<Element | null | undefined>} places @param {() => void} draw */
export function unlessPressed(places, draw) { const go = () => { if (pressed && places().some(one => one?.contains(pressed))) waiting.add(go); else draw(); }; return go; }
/** @param {(...args: any[]) => void} work @param {number} ms */
export function later(work, ms) { let timer = 0; const go = (/** @type {any[]} */ ...args) => { clearTimeout(timer); timer = window.setTimeout(() => work(...args), ms); }; go.now = () => { clearTimeout(timer); work(); }; return go; }
/** The keyboard is being used to write. @param {EventTarget | null} at */
export const writing = at => at instanceof HTMLElement && (/^(input|textarea|select)$/.test(at.localName) && !/^(checkbox|radio|range|color|button)$/.test(/** @type {any} */ (at).type) || at.isContentEditable);
export const clamp = (/** @type {number} */ n, /** @type {number} */ low, /** @type {number} */ high) => Math.min(high, Math.max(low, n));
/** One line written over a place. @param {{ x: number, y: number, w?: number }} at @param {string} value @param {string} label @returns {Promise<string | null>} */
export const askLine = (at, value, label) => new Promise(done => {
  const field = h("input.ask-line", { type: "text", value, "aria-label": label, style: { left: `${clamp(at.x, 8, innerWidth - 260)}px`, top: `${clamp(at.y, 8, innerHeight - 48)}px`, width: `${Math.max(220, at.w ?? 0)}px` } });
  let over = false;
  const end = (/** @type {boolean} */ keep) => { if (over) return; over = true; field.remove(); done(keep ? field.value : null); };
  field.addEventListener("keydown", (/** @type {KeyboardEvent} */ event) => { event.stopPropagation(); if (event.isComposing) return; if (event.key === "Enter") end(true); else if (event.key === "Escape") end(false); });
  field.addEventListener("blur", () => end(true));
  document.body.append(field); field.focus(); field.select();
});
