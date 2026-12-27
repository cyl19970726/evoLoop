// The text of one board, read with positions: where each element, attribute and style begins and ends in the file. Every change made on the
// wall is a cut in that text, so what an agent wrote stays as it was written except for the piece that was touched. No dependencies; the same
// file runs in the browser and in Node.

export const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title"]);
const BLOCK = new Set(["address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);
/** An open element on the left ends when one of these begins. */
const ENDS = { li: ["li"], dt: ["dt", "dd"], dd: ["dt", "dd"], tr: ["tr", "tbody", "tfoot"], td: ["td", "th", "tr", "tbody", "tfoot"], th: ["td", "th", "tr", "tbody", "tfoot"], option: ["option", "optgroup"], thead: ["tbody", "tfoot"], tbody: ["tbody", "tfoot"] };
/** …unless one of these stands between them. */
const KEEPS = { li: ["ul", "ol"], dt: ["dl"], dd: ["dl"], tr: ["table"], td: ["table"], th: ["table"], option: ["select"], thead: ["table"], tbody: ["table"] };

/** So deep things go into one another. What is deeper is only the words of the last one: whoever goes from thing to thing has an end. */
const DEEPEST = 512;

export const MARK = "data-cv";

/**
 * @typedef {{ name: string, value: string, start: number, end: number, from: number, to: number, bare: boolean }} Attr  `from`–`to` is the value inside its quotes
 * @typedef {{ type: "text", text: string, start: number, end: number, parent: El }} Txt
 * @typedef {{ type: "el", tag: string, name: string, id: string, attrs: Attr[], kids: Array<El | Txt>, parent: El | null, start: number, openEnd: number, closeStart: number, end: number, raw: boolean }} El
 * @typedef {{ html: string, root: El, scope: El, byId: Map<string, El> }} Doc
 */

/** Read one file. Never throws: what cannot be read is text. @param {string} html @returns {Doc} */
export function parse(html) {
  /** @type {El} */
  const root = { type: "el", tag: "#root", name: "#root", id: "", attrs: [], kids: [], parent: null, start: 0, openEnd: 0, closeStart: html.length, end: html.length, raw: false };
  let at = root, i = 0, textFrom = 0, deep = 0, deepest = 0;
  const flush = (/** @type {number} */ to) => { if (to > textFrom) at.kids.push({ type: "text", text: html.slice(textFrom, to), start: textFrom, end: to, parent: at }); };
  const finish = (/** @type {number} */ closeStart, /** @type {number} */ end) => { at.closeStart = closeStart; at.end = end; at = /** @type {El} */ (at.parent); deep--; };
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) { flush(lt); const e = html.indexOf("-->", lt + 4); i = textFrom = e < 0 ? html.length : e + 3; continue; }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") { flush(lt); const e = html.indexOf(">", lt); i = textFrom = e < 0 ? html.length : e + 1; continue; }
    if (html[lt + 1] === "/") {
      const m = /^<\/([a-zA-Z][^\s/>]*)[^>]*>/.exec(html.slice(lt, lt + 200));
      if (!m) { i = lt + 1; continue; }
      flush(lt); i = textFrom = lt + m[0].length;
      const tag = m[1].toLowerCase();
      let open = at;
      while (open.parent && open.tag !== tag) open = open.parent;
      if (!open.parent) continue; // closes nothing
      while (at !== open) finish(lt, lt);
      finish(lt, i);
      continue;
    }
    const m = /^<([a-zA-Z][^\s/>]*)/.exec(html.slice(lt, lt + 120));
    if (!m) { i = lt + 1; continue; }
    flush(lt);
    const name = m[1], tag = name.toLowerCase(), read = readAttrs(html, lt + m[0].length);
    closeImplied(tag, lt);
    const inSvg = tag === "svg" || within(at, "svg");
    /** @type {El} */
    const el = { type: "el", tag, name, id: "", attrs: read.attrs, kids: [], parent: at, start: lt, openEnd: read.end, closeStart: read.end, end: read.end, raw: RAW.has(tag) && !inSvg };
    at.kids.push(el);
    i = textFrom = read.end;
    if (VOID.has(tag) || read.selfClosed && inSvg) continue;
    if (el.raw) {
      const close = new RegExp(`</${tag}[\\s>/]`, "i").exec(html.slice(i));
      const from = close ? i + close.index : html.length;
      if (from > i) el.kids.push({ type: "text", text: html.slice(i, from), start: i, end: from, parent: el });
      const gt = close ? html.indexOf(">", from) : -1;
      el.closeStart = from; el.end = gt < 0 ? html.length : gt + 1;
      i = textFrom = el.end;
      continue;
    }
    at = el; deepest = Math.max(deepest, ++deep);
  }
  flush(html.length);
  while (at.parent) finish(html.length, html.length);
  if (deepest >= DEEPEST) {
    let row = [root]; for (let i = 0; i < DEEPEST; i++) row = row.flatMap(elements);
    for (const el of row) {
      const left = el.kids.toReversed(), said = /** @type {Txt[]} */ ([]);
      for (let kid = left.pop(); kid; kid = left.pop()) if (kid.type === "text") said.push({ ...kid, parent: el }); else if (!kid.raw) for (const one of kid.kids.toReversed()) left.push(one);
      if (!el.raw) el.kids = said;
    }
  }

  const scope = find(root, el => el.tag === "x-dc") ?? find(root, el => el.tag === "body") ?? root;
  /** @type {Map<string, El>} */
  const byId = new Map();
  const number = (/** @type {El} */ el, /** @type {string} */ prefix) => {
    let n = 0;
    for (const kid of el.kids) if (kid.type === "el") { kid.id = prefix + n++; byId.set(kid.id, kid); number(kid, `${kid.id}.`); }
  };
  number(scope, "");
  return { html, root, scope, byId };

  function closeImplied(/** @type {string} */ tag, /** @type {number} */ pos) {
    for (const [open, by] of Object.entries(ENDS)) {
      if (!by.includes(tag)) continue;
      let el = at;
      const stop = KEEPS[/** @type {keyof typeof KEEPS} */ (open)];
      while (el.parent && el.tag !== open && !stop.includes(el.tag)) el = el.parent;
      if (el.parent && el.tag === open) { while (at !== el) finish(pos, pos); finish(pos, pos); }
    }
    if (BLOCK.has(tag) && at.tag === "p") finish(pos, pos);
  }
}

/** @param {string} html @param {number} i @returns {{ attrs: Attr[], end: number, selfClosed: boolean }} */
function readAttrs(html, i) {
  /** @type {Attr[]} */
  const attrs = [];
  for (;;) {
    while (i < html.length && /[\s/]/.test(html[i])) { if (html[i] === "/" && html[i + 1] === ">") return { attrs, end: i + 2, selfClosed: true }; i++; }
    if (i >= html.length) return { attrs, end: html.length, selfClosed: false };
    if (html[i] === ">") return { attrs, end: i + 1, selfClosed: false };
    const start = i;
    while (i < html.length && !/[\s=>]/.test(html[i]) && !(html[i] === "/" && html[i + 1] === ">")) i++;
    const name = html.slice(start, i);
    let j = i;
    while (/\s/.test(html[j] ?? "")) j++;
    if (html[j] !== "=") { attrs.push({ name, value: "", start, end: i, from: i, to: i, bare: true }); continue; }
    j++;
    while (/\s/.test(html[j] ?? "")) j++;
    const quote = html[j];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, j + 1), to = close < 0 ? html.length : close;
      attrs.push({ name, value: decode(html.slice(j + 1, to)), start, end: Math.min(to + 1, html.length), from: j + 1, to, bare: false });
      i = Math.min(to + 1, html.length);
    } else {
      const from = j;
      while (j < html.length && !/[\s>]/.test(html[j])) j++;
      attrs.push({ name, value: decode(html.slice(from, j)), start, end: j, from, to: j, bare: true });
      i = j;
    }
  }
}

const within = (/** @type {El | null} */ el, /** @type {string} */ tag) => { for (; el; el = el.parent) if (el.tag === tag) return true; return false; };
/** @param {El} el @param {(el: El) => boolean} test @returns {El | null} */
export function find(el, test) {
  for (const kid of el.kids) if (kid.type === "el") { if (test(kid)) return kid; const deep = find(kid, test); if (deep) return deep; }
  return null;
}
/** Every element under `el`, in order. @param {El} el @returns {Generator<El>} */
export function* walk(el) { for (const kid of el.kids) if (kid.type === "el") { yield kid; yield* walk(kid); } }
/** @param {El} el */
export const elements = el => /** @type {El[]} */ (el.kids.filter(kid => kid.type === "el"));
/** @param {El} el @param {string} name */
export const attr = (el, name) => el.attrs.find(item => item.name.toLowerCase() === name.toLowerCase());

const NAMED = /** @type {Record<string, string>} */ ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" });
/** @param {string} text */
export const decode = text => text.includes("&") ? text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
  if (code[0] !== "#") return NAMED[code.toLowerCase()] ?? whole;
  const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
}) : text;
/** @param {string} text */
export const escapeText = text => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00a0/g, "&nbsp;");
/** @param {string} text */
export const escapeAttr = text => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
/** @param {string} text */
export const hasHole = text => /\{\{[^}]*\}\}/.test(text);

/** The words of an element as a reader sees them. @param {El} el @returns {string} */
export function words(el) {
  if (el.raw) return "";
  let out = "";
  for (const kid of el.kids) {
    if (kid.type === "text") out += decode(kid.text).replace(/\s+/g, " ");
    else if (kid.tag === "br") out += "\n";
    else { const inner = words(kid); out += BLOCK.has(kid.tag) || kid.tag === "li" || kid.tag === "td" || kid.tag === "th" || kid.tag === "tr" ? ` ${inner} ` : inner; }
  }
  return out.replace(/[ \t]+/g, " ").trim();
}

/** The scope's inside with every element marked by its id, scripts and inline handlers left out: what a frame shows. @param {Doc} doc @param {string} [file] */
export function annotate(doc, file) {
  const { html, scope } = doc, cuts = /** @type {Cut[]} */ ([]), prefix = file ? `${file}#` : "";
  for (const el of walk(scope)) {
    if (el.tag === "script" || el.tag === "helmet") { cuts.push({ start: el.start, end: el.end, text: "" }); continue; }
    const nameEnd = el.start + 1 + el.name.length;
    cuts.push({ start: nameEnd, end: nameEnd, text: ` ${MARK}="${escapeAttr(prefix + el.id)}"` });
    for (const item of el.attrs) if (/^on/i.test(item.name) || item.name.toLowerCase() === MARK) cuts.push({ start: item.start, end: item.end, text: "" });
  }
  // What lies inside a piece that is left out has no cuts of its own.
  const gone = cuts.filter(cut => cut.text === "" && cut.end - cut.start > 0 && html[cut.start] === "<");
  const kept = cuts.filter(cut => !gone.some(big => big !== cut && cut.start >= big.start && cut.end <= big.end));
  return apply(html, kept, scope.openEnd, scope.closeStart);
}

/** @typedef {{ start: number, end: number, text: string }} Cut */
/** @param {string} html @param {Cut[]} cuts @param {number} [from] @param {number} [to] */
export function apply(html, cuts, from = 0, to = html.length) {
  let out = "", at = from;
  for (const cut of [...cuts].sort((a, b) => a.start - b.start || a.end - b.end)) { if (cut.start < at) continue; out += html.slice(at, cut.start) + cut.text; at = cut.end; }
  return out + html.slice(at, to);
}

/** One style text as its declarations, with positions; brackets and quotes keep their semicolons. @param {string} text */
export function styles(text) {
  const out = /** @type {Array<{ prop: string, value: string, start: number, end: number }>} */ ([]);
  let start = 0, depth = 0, quote = "";
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ""; if (i < text.length) continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "(") depth++; else if (c === ")") depth--;
    if (i < text.length && (c !== ";" || depth > 0)) continue;
    const piece = text.slice(start, i), colon = piece.indexOf(":");
    if (colon > 0) out.push({ prop: piece.slice(0, colon).trim().toLowerCase(), value: piece.slice(colon + 1).trim(), start, end: Math.min(i + 1, text.length) });
    start = i + 1;
  }
  return out;
}

/** What the board says can be turned: its `data-props`. @param {string} html @returns {Record<string, any>} */
export function props(html) {
  const script = find(parse(html).root, el => el.tag === "script" && !!attr(el, "data-dc-script"));
  try { return JSON.parse((script && attr(script, "data-props")?.value) || "{}"); } catch { return {}; }
}
/** Every place the words stand in what a reader sees. @param {string} html @param {string} needle @param {{ exact?: boolean }} [options] */
export function search(html, needle, { exact = false } = {}) {
  if (!needle) return [];
  const doc = parse(html), out = /** @type {Array<{ id: string, start: number, end: number, before: string, hit: string, after: string }>} */ ([]);
  // A wide space, as Chinese is set with, is a space as good as the one on the keys.
  const plain = (/** @type {string} */ text) => (exact ? text : text.toLowerCase()).replace(/\s/g, " "), want = plain(needle);
  const look = (/** @type {El} */ el) => {
    for (const kid of el.kids) {
      if (kid.type === "el") { if (!kid.raw && kid.tag !== "helmet") look(kid); continue; }
      const text = plain(kid.text), raw = escapeText(want), holes = [...kid.text.matchAll(/\{\{[\s\S]*?\}\}/g)];
      for (let at = text.indexOf(raw); at >= 0; at = text.indexOf(raw, at + raw.length)) {
        const end = at + raw.length;
        // Names inside a hole are the script's, not words a reader sees.
        if (holes.some(hole => at < hole.index + hole[0].length && hole.index < end)) continue;
        out.push({ id: el.id, start: kid.start + at, end: kid.start + end, before: decode(kid.text.slice(Math.max(0, at - 24), at)).trimStart(), hit: decode(kid.text.slice(at, end)), after: decode(kid.text.slice(end, end + 32)) });
      }
    }
  };
  look(doc.scope);
  return out;
}
