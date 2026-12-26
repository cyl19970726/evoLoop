// Runs inside a board's own frame, never on the wall itself: fills `{{holes}}`, repeats `<sc-for>`, chooses `<sc-if>`, takes in `<dc-import>` boards and
// calls the board's class. Written from the documented syntax of `.dc.html` files. It is put after parse.mjs in one script, so `parse`,
// `decode`, `attr` and the others are at hand. Talks to the page around it only by messages.
/* global parse, decode, attr, resolvePath */

// The policy of the page keeps every address out but the canvas's own files; this is the one way past it.
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });

const SVG = "http://www.w3.org/2000/svg";
const tell = message => parent.postMessage({ canvas: true, ...message }, "*");
addEventListener("error", event => tell({ type: "trouble", message: String(event.message ?? "出错了") }));
addEventListener("unhandledrejection", event => tell({ type: "trouble", message: String(event.reason?.message ?? event.reason) }));

window.DCLogic = class {
  constructor(props) { this.props = props ?? {}; this.state = {}; this.refs = {}; }
  setState(change, done) {
    const next = typeof change === "function" ? change(this.state, this.props) : change;
    if (next) this.state = { ...this.state, ...next };
    this.__again?.(done);
  }
  forceUpdate(done) { this.__again?.(done); }
  renderVals() { return {}; }
};

const classes = {};
window.canvasLogic = (file, make) => { try { classes[file] = make(); } catch (error) { tell({ type: "trouble", message: `${file}：${error.message}` }); } };

// ---------------------------------------------------------------------------------------------------------------------
// From the file's text and the values to a tree of what should stand there.

const literal = { true: true, false: false, null: null, undefined: undefined };
function look(path, scope) {
  const name = path.trim();
  if (Object.hasOwn(literal, name)) return literal[name];
  if (/^-?\d+(\.\d+)?$/.test(name)) return Number(name);
  if (/^(['"]).*\1$/.test(name)) return name.slice(1, -1);
  let value = scope;
  for (const part of name.split(".")) { if (value === null || value === undefined) return undefined; value = value[part]; }
  return value;
}
const whole = /^\s*\{\{([^}]*)\}\}\s*$/;
const say = value => value === null || value === undefined || value === false || value === true ? "" : typeof value === "object" ? "" : String(value);
const filled = (text, scope) => { const one = whole.exec(text); return one ? look(one[1], scope) : text.replace(/\{\{([^}]*)\}\}/g, (_, path) => say(look(path, scope))); };
const camel = name => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function tree(kids, scope, at) {
  const out = [];
  for (const kid of kids) {
    if (kid.type === "text") { const text = decode(kid.text).replace(/\{\{([^}]*)\}\}/g, (_, path) => say(look(path, scope))); if (text) out.push({ text }); continue; }
    if (kid.tag === "helmet" || kid.tag === "script") continue;
    if (kid.tag === "sc-if") { if (filled(attr(kid, "value")?.value ?? "", scope)) out.push(...tree(kid.kids, scope, at)); continue; }
    if (kid.tag === "sc-for") {
      const list = filled(attr(kid, "list")?.value ?? "", scope), as = attr(kid, "as")?.value || "item";
      let n = 0;
      for (const item of Array.isArray(list) ? list : []) { const inner = Object.create(scope); inner[as] = item; inner.$index = n++; out.push(...tree(kid.kids, inner, at)); }
      continue;
    }
    const given = {};
    for (const item of kid.attrs) if (!/^hint-/.test(item.name) && item.name !== "data-cv") given[item.name] = item.bare && item.value === "" ? true : filled(item.value, scope);
    const mark = at.top ? kid.id : `${at.file}#${kid.id}`;
    if (kid.tag === "dc-import") {
      const file = resolvePath(at.file, `${given.name}.dc.html`), props = {};
      for (const [name, value] of Object.entries(given)) if (name !== "name") props[camel(name)] = value;
      out.push({ file, props, mark });
      continue;
    }
    out.push({ tag: kid.name, given, kids: kid.raw ? [{ text: kid.kids.map(item => item.text).join("") }] : tree(kid.kids, scope, at), mark });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// From that tree to the page, changing only what differs, so that focus, scroll and what was typed stay.

const eventNames = { doubleclick: "dblclick" };
function listen(dom, name, work) {
  let type = name.slice(2).toLowerCase();
  type = eventNames[type] ?? type;
  if (type === "change" && /^(input|textarea)$/.test(dom.localName) && !/^(checkbox|radio|file|range|color)$/.test(dom.type ?? "")) type = "input";
  dom.__on ??= {};
  if (!(type in dom.__on)) dom.addEventListener(type, event => { const now = dom.__on[type]; if (typeof now === "function") { event.persist ??= () => undefined; event.nativeEvent ??= event; now(event); } });
  dom.__on[type] = work;
}
function put(dom, name, value, was) {
  if (name === "ref") { if (typeof value === "function") value(dom); else if (value && typeof value === "object") value.current = dom; return; }
  if (/^on[A-Z]/.test(name)) return listen(dom, name, value);
  if (name === "className") name = "class";
  if (name === "htmlFor") name = "for";
  if (name === "style" && value && typeof value === "object") value = Object.entries(value).map(([prop, set]) => `${prop.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}: ${typeof set === "number" && !/opacity|zIndex|flex|weight|lineHeight|order/i.test(prop) ? `${set}px` : set}`).join("; ");
  if (name === "value" && "value" in dom && dom.localName !== "li" && dom.localName !== "button") { const text = say(value); if (dom.value !== text) dom.value = text; if (dom.localName === "input") dom.setAttribute("value", text); return; }
  if (name === "checked") { dom.checked = !!value; dom.toggleAttribute("checked", !!value); return; }
  if (name === "defaultValue") { if (was === undefined) dom.value = say(value); return; }
  if (value === was) return;
  if (value === false || value === null || value === undefined) dom.removeAttribute(name);
  else dom.setAttribute(name, value === true ? "" : String(value));
}
function build(node, svg) {
  if ("text" in node) return document.createTextNode(node.text);
  if (node.file) {
    const box = document.createElement("div");
    box.style.display = "contents"; box.dataset.cv = node.mark;
    node.made = mount(node.file, node.props, box, false);
    return box;
  }
  const inside = svg || node.tag.toLowerCase() === "svg";
  const dom = inside ? document.createElementNS(SVG, node.tag) : document.createElement(node.tag);
  dom.setAttribute("data-cv", node.mark);
  for (const [name, value] of Object.entries(node.given)) if (name !== "value" && name !== "ref") put(dom, name, value);
  for (const kid of node.kids) dom.append(build(kid, inside && node.tag !== "foreignObject"));
  if ("value" in node.given) put(dom, "value", node.given.value);
  if ("ref" in node.given) put(dom, "ref", node.given.ref);
  return dom;
}
const alike = (a, b) => "text" in a ? "text" in b : a.file ? a.file === b.file : !("text" in b) && !b.file && a.tag === b.tag;
function drop(node) { node.made?.end(); for (const kid of node.kids ?? []) drop(kid); }
function sync(parent, olds, news, svg) {
  for (let i = 0; i < news.length; i++) {
    const old = olds[i], now = news[i], dom = parent.childNodes[i];
    if (!old || !dom) { parent.append(build(now, svg)); continue; }
    if (!alike(old, now)) { drop(old); dom.replaceWith(build(now, svg)); continue; }
    if ("text" in now) { if (old.text !== now.text) dom.data = now.text; continue; }
    if (now.file) { now.made = old.made; now.made.give(now.props); continue; }
    for (const name of Object.keys(old.given)) if (!(name in now.given)) put(dom, name, undefined, old.given[name]);
    if (dom.getAttribute("data-cv") !== now.mark) dom.setAttribute("data-cv", now.mark);
    const inside = svg || now.tag.toLowerCase() === "svg";
    if (now.tag !== "textarea") sync(dom, old.kids, now.kids, inside);
    for (const [name, value] of Object.entries(now.given)) put(dom, name, value, old.given[name]);
  }
  for (let i = olds.length - 1; i >= news.length; i--) { drop(olds[i]); parent.childNodes[i]?.remove(); }
}

let boards = {};
function mount(file, props, box, top) {
  const board = boards[file];
  if (!board) { box.textContent = `没有 ${file} 这一块`; return { give() {}, end() {} }; }
  const Logic = classes[file] ?? window.DCLogic, doc = board.doc ??= parse(board.html);
  const it = new Logic(props);
  it.props = props; it.state ??= {};
  let olds = [], waiting = false, dead = false, first = true, before = { props, state: it.state };
  const after = [];
  const draw = () => {
    waiting = false;
    if (dead) return;
    let vals = {};
    try { vals = it.renderVals?.() ?? {}; } catch (error) { tell({ type: "trouble", message: `${file}：${error.message}` }); }
    const scope = Object.assign(Object.create({ ...it.props, props: it.props, state: it.state }), vals);
    const news = tree(doc.scope.kids, scope, { file, top });
    sync(box, olds, news, false);
    olds = news;
    const was = before; before = { props: it.props, state: it.state };
    if (first) { first = false; queueMicrotask(() => it.componentDidMount?.()); } else it.componentDidUpdate?.(was.props, was.state);
    for (const done of after.splice(0)) done();
  };
  it.__again = done => { if (done) after.push(done); if (!waiting) { waiting = true; queueMicrotask(draw); } };
  draw();
  return { give(next) { it.props = next; draw(); }, end() { dead = true; it.componentWillUnmount?.(); for (const node of olds) drop(node); } };
}

window.canvasRun = ({ file, parts, mode, values }) => {
  boards = parts;
  const said = Object.fromEntries(Object.entries(parts[file].props).filter(([name, item]) => name[0] !== "$" && item && item.default !== undefined).map(([name, item]) => [name, item.default]));
  const box = document.createElement("div");
  box.style.display = "contents"; box.id = "canvas-root";
  document.body.append(box);
  mount(file, { ...said, ...values }, box, true);
  window.canvasPage({ mode, file });
};

// ---------------------------------------------------------------------------------------------------------------------
// The page around it: where a link leads, and what the board looks like once it has run.

window.canvasPage = ({ mode, file }) => {
  // Shown big, a board that stands still leads on and hears keys as well.
  addEventListener("click", event => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link || event.defaultPrevented) return;
    const href = link.getAttribute("href");
    if (href.startsWith("#")) { if (href.length > 1) { event.preventDefault(); document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ behavior: "smooth" }); } return; }
    event.preventDefault();
    if (/^https?:/i.test(href)) tell({ type: "open", href });
    else if (/\.html?([?#]|$)/i.test(href)) tell({ type: "go", file: resolvePath(file, href.replace(/[?#].*/, "")) });
  });
  addEventListener("keydown", event => { if (!event.defaultPrevented && !/^(input|textarea|select)$/i.test(event.target?.localName ?? "") && !event.target?.isContentEditable) tell({ type: "key", key: event.key, held: event.metaKey || event.ctrlKey || event.altKey }); });
  // Only looked at: two clicks on something mean it is to be written on, and that is done on the wall.
  if (mode === "still") addEventListener("dblclick", event => tell({ type: "twice", x: event.pageX, y: event.pageY }));
  if (mode === "play") { addEventListener("load", () => tell({ type: "ready" })); return; }
  let sent = "", timer = 0;
  const begun = performance.now();
  const send = () => {
    timer = 0;
    const root = document.getElementById("canvas-root") ?? document.body, copy = root.cloneNode(true);
    for (const item of copy.querySelectorAll("script")) item.remove();
    const drawn = [...root.querySelectorAll("canvas")];
    [...copy.querySelectorAll("canvas")].forEach((item, i) => { try { const img = document.createElement("img"); img.src = drawn[i].toDataURL(); for (const { name, value } of [...item.attributes]) if (name !== "width" && name !== "height") img.setAttribute(name, value); const box = drawn[i].getBoundingClientRect(); img.style.width ||= `${box.width}px`; img.style.height ||= `${box.height}px`; item.replaceWith(img); } catch { /* its picture came from elsewhere */ } });
    const head = [...document.head.querySelectorAll("style, link[rel=stylesheet]")].map(item => item.outerHTML).join("\n"), text = `${head}\0${copy.innerHTML}`;
    if (text !== sent) { sent = text; tell({ type: "drawn", head, body: copy.innerHTML }); }
  };
  const soon = () => { if (!timer && performance.now() - begun < 3000) timer = setTimeout(send, 120); };
  // A frame out of sight is not drawn, and is not asked for one: a moment later will do.
  const start = () => { requestAnimationFrame(() => requestAnimationFrame(send)); setTimeout(send, 90); new MutationObserver(soon).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true }); setTimeout(() => { send(); tell({ type: "settled" }); }, 2500); };
  if (document.readyState === "complete") start(); else addEventListener("load", start);
};
