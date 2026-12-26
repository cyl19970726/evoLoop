// The text of one board, read with positions: where each element, attribute and style begins and ends in the file. Every change made on the
// wall is a cut in that text, so what an agent wrote stays as it was written except for the piece that was touched. No dependencies; the same
// file runs in the browser and in Node.

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title"]);
const BLOCK = new Set(["address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);
/** An open element on the left ends when one of these begins. */
const ENDS = { li: ["li"], dt: ["dt", "dd"], dd: ["dt", "dd"], tr: ["tr", "tbody", "tfoot"], td: ["td", "th", "tr", "tbody", "tfoot"], th: ["td", "th", "tr", "tbody", "tfoot"], option: ["option", "optgroup"], thead: ["tbody", "tfoot"], tbody: ["tbody", "tfoot"] };
/** …unless one of these stands between them. */
const KEEPS = { li: ["ul", "ol"], dt: ["dl"], dd: ["dl"], tr: ["table"], td: ["table"], th: ["table"], option: ["select"], thead: ["table"], tbody: ["table"] };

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
  let at = root, i = 0, textFrom = 0;
  const flush = (/** @type {number} */ to) => { if (to > textFrom) at.kids.push({ type: "text", text: html.slice(textFrom, to), start: textFrom, end: to, parent: at }); };
  const finish = (/** @type {number} */ closeStart, /** @type {number} */ end) => { at.closeStart = closeStart; at.end = end; at = /** @type {El} */ (at.parent); };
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
    at = el;
  }
  flush(html.length);
  while (at.parent) finish(html.length, html.length);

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

// ---------------------------------------------------------------------------------------------------------------------
// Changes. Each takes the file's text and gives the new text; an id that is not there gives the text unchanged.

/** @param {string} html @param {string} id @param {(el: El, doc: Doc) => Cut[] | null} work */
const on = (html, id, work) => { const doc = parse(html), el = doc.byId.get(id), cuts = el && work(el, doc); return cuts ? apply(html, cuts) : html; };

/** Null takes the attribute away. @param {string} html @param {string} id @param {string} name @param {string | null} value */
export const setAttr = (html, id, name, value) => on(html, id, el => {
  const had = attr(el, name);
  if (value === null) {
    if (!had) return null;
    let start = had.start; while (/\s/.test(html[start - 1])) start--;
    return [{ start, end: had.end, text: "" }];
  }
  if (had) return [{ start: had.start, end: had.end, text: `${had.name}="${escapeAttr(value)}"` }];
  const nameEnd = el.start + 1 + el.name.length;
  const last = el.attrs.at(-1)?.end ?? nameEnd;
  return [{ start: last, end: last, text: ` ${name}="${escapeAttr(value)}"` }];
});

/** Null takes a property away. The others keep their order and their writing. @param {string} html @param {string} id @param {Record<string, string | null>} change */
export function setStyle(html, id, change) {
  const doc = parse(html), el = doc.byId.get(id);
  if (!el) return html;
  let text = attr(el, "style")?.value ?? "";
  for (const [prop, value] of Object.entries(change)) {
    const had = styles(text).filter(item => item.prop === prop), clean = value?.replace(/"/g, "'") ?? null;
    if (had.length) {
      const last = /** @type {NonNullable<typeof had[0]>} */ (had.at(-1));
      const lead = /^\s*/.exec(text.slice(last.start))?.[0] ?? "";
      text = clean === null || clean === "" ? text.slice(0, last.start) + text.slice(last.end) : `${text.slice(0, last.start)}${lead}${prop}: ${clean}${text[last.end - 1] === ";" ? ";" : ""}${text.slice(last.end)}`;
      // Said more than once: from the last to the first, so that the places of the others hold.
      if (clean === null || clean === "") for (const more of styles(text).filter(item => item.prop === prop).reverse()) text = text.slice(0, more.start) + text.slice(more.end);
    } else if (clean) text = `${text.trimEnd().replace(/;?$/, text.trim() ? "; " : "")}${prop}: ${clean}`;
  }
  return setAttr(html, id, "style", text.trim() ? text.trim() : null);
}

/** @param {string} html @param {string} id @param {string} inner */
export const setInner = (html, id, inner) => on(html, id, el => [{ start: el.openEnd, end: el.closeStart, text: inner }]);
/** @param {string} html @param {string} id @param {string} outer */
export const replace = (html, id, outer) => on(html, id, el => [{ start: el.start, end: el.end, text: outer }]);
/** With the line it stood on, when nothing else was on it. @param {string} html @param {string} id */
export const remove = (html, id) => on(html, id, el => {
  let start = el.start, end = el.end;
  while (/[ \t]/.test(html[start - 1] ?? "")) start--;
  if (html[start - 1] === "\n" && /[\r\n]/.test(html[end] ?? "\n")) start--; else start = el.start;
  return [{ start, end, text: "" }];
});
/** As the `index`th element inside `parent` ("" is the board itself). @param {string} html @param {string} parent @param {number} index @param {string} piece */
export function insert(html, parent, index, piece) {
  const doc = parse(html), into = parent === "" ? doc.scope : doc.byId.get(parent);
  if (!into) return html;
  const kids = elements(into), next = kids[index], prev = kids[index - 1] ?? kids.at(-1);
  if (next) return apply(html, [{ start: next.start, end: next.start, text: piece + lead(html, next.start) }]);
  if (prev) return apply(html, [{ start: prev.end, end: prev.end, text: lead(html, prev.start) + piece }]);
  return apply(html, [{ start: into.closeStart, end: into.closeStart, text: piece }]);
}
/** The line break and indent an element stands after. @param {string} html @param {number} at */
const lead = (html, at) => /\n[ \t]*$/.exec(html.slice(0, at))?.[0] ?? "";
/** @param {string} html @param {string} id */
export const outer = (html, id) => { const el = parse(html).byId.get(id); return el ? html.slice(el.start, el.end) : ""; };
/** @param {string} html @param {string} id @param {string} parent @param {number} index as it stands before anything moves */
export function move(html, id, parent, index) {
  const doc = parse(html), el = doc.byId.get(id), into = parent === "" ? doc.scope : doc.byId.get(parent);
  if (!el || !into || parent === id || parent.startsWith(`${id}.`)) return html;
  const kids = elements(into), here = kids.indexOf(el);
  if (here >= 0 && (index === here || index === here + 1)) return html;
  const piece = html.slice(el.start, el.end), next = kids[index], prev = kids.at(-1);
  const at = next ? next.start : prev && prev !== el ? prev.end : into.closeStart;
  const put = next ? piece + lead(html, next.start) : (prev && prev !== el ? lead(html, prev.start) : "") + piece;
  let start = el.start, end = el.end;
  while (/[ \t]/.test(html[start - 1] ?? "")) start--;
  if (html[start - 1] === "\n") start--; else start = el.start;
  if (at > start && at < end) return html;
  if (at === el.end && start !== el.start) end = el.end;
  return apply(html, [{ start, end, text: "" }, { start: at, end: at, text: put }]);
}
/** Several siblings into one box. @param {string} html @param {string[]} ids @param {string} open like `<div style="…">` @param {string} close */
export function wrap(html, ids, open, close) {
  const doc = parse(html), els = ids.map(id => doc.byId.get(id)).filter(el => !!el).sort((a, b) => a.start - b.start);
  if (!els.length || els.some(el => el.parent !== els[0].parent)) return html;
  const pieces = els.map(el => html.slice(el.start, el.end)).join(lead(html, els[0].start));
  const cuts = els.slice(1).map(el => { let start = el.start; while (/[ \t]/.test(html[start - 1] ?? "")) start--; if (html[start - 1] === "\n") start--; else start = el.start; return { start, end: el.end, text: "" }; });
  return apply(html, [{ start: els[0].start, end: els[0].end, text: open + pieces + close }, ...cuts]);
}
/** @param {string} html @param {string} id */
export const unwrap = (html, id) => on(html, id, el => [{ start: el.start, end: el.end, text: html.slice(el.openEnd, el.closeStart).trim() }]);

/** What the board says can be turned: its `data-props`. @param {string} html @returns {Record<string, any>} */
export function props(html) {
  const script = find(parse(html).root, el => el.tag === "script" && !!attr(el, "data-dc-script"));
  try { return JSON.parse((script && attr(script, "data-props")?.value) || "{}"); } catch { return {}; }
}
/** @param {string} html @param {string} name @param {unknown} value */
export function setProp(html, name, value) {
  const doc = parse(html), script = find(doc.root, el => el.tag === "script" && !!attr(el, "data-dc-script")), had = script && attr(script, "data-props");
  if (!had) return html;
  let all; try { all = JSON.parse(had.value); } catch { return html; }
  if (!all[name]) return html;
  all[name].default = value;
  const text = JSON.stringify(all).replace(/&/g, "&amp;").replace(/'/g, "&#39;").replace(/</g, "&lt;");
  return apply(html, [{ start: had.start, end: had.end, text: `${had.name}='${text}'` }]);
}

/** Every place the words stand in what a reader sees. @param {string} html @param {string} needle @param {{ exact?: boolean }} [options] */
export function search(html, needle, { exact = false } = {}) {
  if (!needle) return [];
  const doc = parse(html), out = /** @type {Array<{ id: string, start: number, end: number, before: string, hit: string, after: string }>} */ ([]);
  const want = exact ? needle : needle.toLowerCase();
  const look = (/** @type {El} */ el) => {
    for (const kid of el.kids) {
      if (kid.type === "el") { if (!kid.raw && kid.tag !== "helmet") look(kid); continue; }
      const text = exact ? kid.text : kid.text.toLowerCase(), raw = exact ? escapeText(needle) : escapeText(want), holes = [...kid.text.matchAll(/\{\{[\s\S]*?\}\}/g)];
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

/**
 * Two changes to the same text made at the same time: both are kept when they touch different places, null when they do not. Compared tag by tag and
 * text by text; within one tag or one text, only when something they both left alone stands between the two. Where one has moved things about, the
 * whole stretch they were moved in is one place: which words belong to which thing there cannot be told from the text.
 * `first`: where both touched the same, mine stands. Null then too, when what is left of theirs may have belonged with what gave way: something taken
 * out here and put in there, in other words, would stand twice or not at all. @param {string} base @param {string} mine @param {string} theirs
 */
export function merge(base, mine, theirs, first = false) {
  if (mine === base || mine === theirs) return theirs;
  if (theirs === base) return mine;
  const from = tokens(base), a = settled(from, hunks(from, tokens(mine))), all = settled(from, hunks(from, tokens(theirs))), out = /** @type {string[]} */ ([]);
  const alike = (/** @type {Hunk} */ one, /** @type {Hunk | undefined} */ two) => one.start === two?.start && one.end === two.end && one.text === two.text;
  const here = moved(from, a), there = moved(from, all), sure = first && all.every(cut => alone(from, cut) && !inStretch(cut, there));
  /** The other did nothing there, or both did all the same. */
  const clear = (/** @type {typeof here} */ place, /** @type {Hunk[]} */ other) => {
    const [x, y] = [a, all].map(list => list.filter(cut => place && cut.start <= place.end && cut.end >= place.start)), same = x.filter(cut => y.some(two => alike(cut, two))).length;
    return !same && !other.some(cut => inStretch(cut, place)) || same === x.length && same === y.length;
  };
  if (!clear(there, a) || !clear(here, all) && !sure) return null;
  const b = clear(here, all) ? all : all.filter(cut => !inStretch(cut, here));
  /** Theirs that are kept, and theirs that give way: whether any puts in more than it takes out, or takes out more. */
  const kept = { adds: false, takes: false }, gave = { any: false, takes: false };
  const more = (/** @type {Hunk} */ cut) => things(tokens(cut.text)) - things(from.slice(cut.start, cut.end));
  const giveUp = (/** @type {Hunk} */ cut) => { gave.any = true; gave.takes ||= more(cut) < 0; };
  for (const cut of all) if (!b.includes(cut)) giveUp(cut);
  let at = 0, i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const one = a[i], two = b[j];
    if (one && alike(one, two)) { i++; j++; out.push(...from.slice(at, one.start), one.text); at = one.end; continue; }
    if (one && two && touch(one, two)) {
      const both = one.start === two.start && one.end === two.end && one.end - one.start === 1 && inOne(from[one.start], one.text, two.text);
      if (!both || a[i + 1] && touch(a[i + 1], two) || b[j + 1] && touch(one, b[j + 1])) { if (!sure) return null; giveUp(two); j++; continue; }
      out.push(...from.slice(at, one.start), both); at = one.end; i++; j++; continue;
    }
    const isMine = !two || one && (one.start < two.start || one.start === two.start && one.end < two.end), next = isMine ? one : two;
    if (isMine) i++; else { j++; const by = more(two); kept.adds ||= by > 0; kept.takes ||= by < 0; }
    out.push(...from.slice(at, next.start), next.text); at = next.end;
  }
  if (gave.any && (kept.takes || gave.takes && kept.adds)) return null;
  const made = out.join("") + from.slice(at).join("");
  return loose(made) > Math.max(loose(mine), loose(theirs)) ? null : made;
}
/** Elements and texts, without the room between them. @param {string[]} list */
const things = list => list.filter(one => tagOf(one) || !one.startsWith("<") && one.trim()).length;
/**
 * The stretch something was moved in: what was taken out in one place and put in at another, with all that stands beside it from the one to the other.
 * So is one where tags were put in or taken out that do not close each other: what is left of two things then reads as one. Null when there is none. @param {string[]} from @param {Hunk[]} cuts @returns {{ start: number, end: number } | null}
 */
function moved(from, cuts) {
  const telling = (/** @type {string} */ one) => one.startsWith("<") ? /\s\w/.test(one) : !!one.trim(), put = cuts.map(cut => new Set(tokens(cut.text).filter(telling))), gone = cuts.map(cut => from.slice(cut.start, cut.end).filter(telling));
  const into = new Set(put.flatMap(set => [...set])), out = new Set(gone.flat()), both = cuts.filter((cut, i) => !alone(from, cut) || gone[i].some(one => into.has(one)) || [...put[i]].some(one => out.has(one)));
  if (!both.length) return null;
  // One that is not whole things may as well be read a little further up or down: `甲<li>` out of `<li>甲<li>乙` is `<li>甲`.
  const reach = both.map(cut => {
    const list = cut.start === cut.end ? tokens(cut.text) : cut.text ? [] : from.slice(cut.start, cut.end), n = list.length;
    let { start, end } = cut;
    if (n && !nested(list)) { for (let k = 1; k <= 60 && start > 0 && from[start - 1] === (k <= n ? list[n - k] : from[start - 1 + n]); k++) start--; for (let k = 0; k < 60 && end < from.length && from[end] === (k < n ? list[k] : from[end - n]); k++) end++; }
    return { start, end };
  });
  let start = Math.min(...reach.map(cut => cut.start)), end = Math.max(...reach.map(cut => cut.end));
  const step = (/** @type {string} */ one) => one.startsWith("</") ? -1 : tagOf(one) && !one.endsWith("/>") && !VOID.has(tagOf(one)) ? 1 : 0;
  /** How many things it closes that it did not open, and leaves open. */
  const ends = (/** @type {string[]} */ list) => { let closed = 0, open = 0; for (const one of list) { const by = step(one); if (by < 0 && !open) closed++; else open += by; } return [closed, open]; };
  let [closed, open] = ends(from.slice(start, end));
  // What was put in may reach further out than the place it was put in.
  const more = Math.max(0, ...both.flatMap(cut => { const [x, y] = ends(tokens(cut.text)); return [x - closed, y - open]; }));
  closed += more; open += more;
  for (let deep = 0; closed && start > 0;) { const by = step(from[--start]); if (by > 0 && !deep) closed--; else deep -= by; }
  for (let deep = 0; open && end < from.length;) { const by = step(from[end++]); if (by < 0 && !deep) open--; else deep += by; }
  return { start, end };
}
const inStretch = (/** @type {Hunk} */ cut, /** @type {{ start: number, end: number } | null} */ place) => !!place && cut.start < place.end && cut.end > place.start;
/** Whole things only, one after another or in one another. @param {string[]} list */
function nested(list) {
  let depth = 0;
  for (const one of list) { if (one.startsWith("</")) depth--; else if (tagOf(one) && !one.endsWith("/>") && !VOID.has(tagOf(one))) depth++; if (depth < 0) return false; }
  return !depth;
}
/**
 * What was put in or taken out, read as whole things. With the same tags all round, `新</p><p>` put in before `二` is the same as `<p>新</p>` before its
 * paragraph; read the second way it does not touch those words, and two who put in the same are seen to have. @param {string[]} from @param {Hunk[]} cuts
 */
function settled(from, cuts) {
  return cuts.map((cut, i) => {
    const list = cut.start === cut.end ? tokens(cut.text) : from.slice(cut.start, cut.end), low = cuts[i - 1]?.end ?? 0, high = cuts[i + 1]?.start ?? from.length;
    if (cut.start !== cut.end && cut.text) return cut;
    let best = nested(list) ? { list, by: 0 } : null;
    for (let by = -1, now = list; by >= -60 && cut.start + by >= low && now[now.length - 1] === from[cut.start + by]; by--) { now = [now[now.length - 1], ...now.slice(0, -1)]; if (nested(now)) best = { list: now, by }; }
    if (!best) for (let by = 1, now = list; by <= 60 && cut.end + by <= high && now[0] === from[cut.end + by - 1]; by++) { now = [...now.slice(1), now[0]]; if (nested(now)) { best = { list: now, by }; break; } }
    return best ? { start: cut.start + best.by, end: cut.end + best.by, text: cut.text && best.list.join("") } : cut;
  });
}
/** A change that holds without the others made with it: whole things put in or taken out, or the same tags with something else in them. @param {string[]} from @param {Hunk} cut */
function alone(from, cut) {
  const was = from.slice(cut.start, cut.end), now = tokens(cut.text);
  return was.length === now.length && was.every((one, i) => tagOf(one) === tagOf(now[i]) && one.startsWith("</") === now[i].startsWith("</")) || nested(was) && nested(now);
}
/**
 * The same element after someone else changed the text round it. Ids are places, so one put in above moves them all: the opening tag is followed from
 * the old text to the new one. Null when it is gone. @param {string} was @param {string} now @param {string} id @returns {string | null}
 */
export const refind = (was, now, id) => finder(was, now)(id);
/** The same for many elements of one text: what they share is worked out once. @param {string} was @param {string} now @returns {(id: string) => string | null} */
export function finder(was, now) {
  if (was === now) return id => id;
  const old = parse(was), doc = parse(now), written = (/** @type {Doc} */ from) => { const all = /** @type {Map<string, El[]>} */ (new Map()); for (const el of from.byId.values()) { const said = from.html.slice(el.start, el.end), list = all.get(said); if (list) list.push(el); else all.set(said, [el]); } return all; };
  const before = written(old), after = written(doc), opens = new Map([...doc.byId.values()].map(el => [el.start, el]));
  const from = tokens(was), cuts = hunks(from, tokens(now)), ends = [0];
  for (const token of from) ends.push(ends[ends.length - 1] + token.length);
  return id => {
    const el = old.byId.get(id);
    if (!el) return null;
    const text = was.slice(el.start, el.end), same = after.get(text) ?? [];
    if (same.length === 1 && before.get(text)?.length === 1) return same[0].id;
    // The token its opening tag is.
    let i = 0, high = from.length; while (i < high) { const mid = i + high >> 1; if (ends[mid] < el.start) i = mid + 1; else high = mid; }
    let shift = 0, spot = -1;
    for (const cut of cuts) {
      if (cut.start > i) break;
      if (cut.end > i) {
        // The tag itself was written anew: it is the one that came for it, when that is the same kind of tag.
        let place = ends[cut.start] + shift, more = from.slice(cut.start, i).filter(one => tagOf(one) === el.tag).length;
        for (const one of tokens(cut.text)) { if (tagOf(one) === el.tag && more-- === 0) { spot = place; break; } place += one.length; }
        if (spot < 0) return null;
        break;
      }
      shift += cut.text.length - (ends[cut.end] - ends[cut.start]);
    }
    const found = opens.get(spot < 0 ? el.start + shift : spot);
    if (found?.tag !== el.tag) return null;
    const said = now.slice(found.start, found.end);
    // Its neighbour, moved up into the place it left, is not it.
    return said !== text && before.get(said)?.some(one => one !== el) ? null : found.id;
  };
}
const tagOf = (/** @type {string} */ token) => /^<([a-z][\w-]*)/i.exec(token)?.[1].toLowerCase() ?? "";
/** @typedef {{ start: number, end: number, text: string }} Hunk */
const tokens = (/** @type {string} */ html) => html.match(/<[^>]*>|[^<]+|</g) ?? [];
/** Both on the same tokens, or one put in right where the other changed something. */
const touch = (/** @type {Hunk} */ a, /** @type {Hunk} */ b) => a.start < b.end && b.start < a.end || a.start === b.start && a.end === b.end || (a.start === a.end || b.start === b.end) && a.start <= b.end && b.start <= a.end;
/** Within one tag or text. @param {string} base @param {string} mine @param {string} theirs */
function inOne(base, mine, theirs) {
  const a = changed(base, mine), b = changed(base, theirs), [first, last] = a.start <= b.start ? [a, b] : [b, a], between = base.slice(first.end, last.start);
  if (last.start <= first.end || /^[\w.#%-]*$/.test(between)) return null;
  // Most of it written anew is another text, not this one with a change in it.
  if (Math.max(a.end - a.start, b.end - b.start) > base.length / 2) return null;
  return base.slice(0, first.start) + first.text + between + last.text + base.slice(last.end);
}
/** @param {string} from @param {string} to */
function changed(from, to) {
  let start = 0, end = 0;
  const most = Math.min(from.length, to.length);
  while (start < most && from[start] === to[start]) start++;
  while (end < most - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  return { start, end: from.length - end, text: to.slice(start, to.length - end) };
}
/** Tags left open and closings of nothing. */
function loose(/** @type {string} */ html) {
  const open = new Map();
  let bad = 0;
  for (const [, close, name, self] of html.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/gi, "").matchAll(/<(\/?)([a-z][\w-]*)[^>]*?(\/?)>/gi)) {
    const tag = name.toLowerCase();
    if (self || VOID.has(tag)) continue;
    const n = (open.get(tag) ?? 0) + (close ? -1 : 1);
    if (n < 0) bad++; else open.set(tag, n);
  }
  for (const n of open.values()) bad += n;
  return bad;
}
/** Where two runs of tokens differ (Myers), as cuts in the first. @param {string[]} from @param {string[]} to @returns {Hunk[]} */
function hunks(from, to) {
  let head = 0, tail = 0;
  const most = Math.min(from.length, to.length);
  while (head < most && from[head] === to[head]) head++;
  while (tail < most - head && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
  const n = from.length - head - tail, m = to.length - head - tail, whole = [{ start: head, end: head + n, text: to.slice(head, head + m).join("") }];
  if (!n || !m) return whole;
  const cap = Math.min(n + m, 800), size = 2 * cap + 3, mid = cap + 1, trail = /** @type {Int32Array[]} */ ([]);
  let reach = new Int32Array(size), steps = -1;
  search: for (let d = 0; d <= cap; d++) {
    trail.push(reach.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || k !== d && reach[mid + k - 1] < reach[mid + k + 1] ? reach[mid + k + 1] : reach[mid + k - 1] + 1, y = x - k;
      while (x < n && y < m && from[head + x] === to[head + y]) { x++; y++; }
      reach[mid + k] = x;
      if (x >= n && y >= m) { steps = d; break search; }
    }
  }
  if (steps < 0) return whole;
  const out = /** @type {Hunk[]} */ ([]);
  let x = n, y = m;
  const put = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => {
    const text = to.slice(head + y0, head + y1).join(""), last = out[0];
    if (last && last.start === head + x1) { last.start = head + x0; last.text = text + last.text; } else out.unshift({ start: head + x0, end: head + x1, text });
  };
  for (let d = steps; d > 0; d--) {
    const was = trail[d], k = x - y, up = k === -d || k !== d && was[mid + k - 1] < was[mid + k + 1], k0 = up ? k + 1 : k - 1, x0 = was[mid + k0], y0 = x0 - k0, x1 = up ? x0 : x0 + 1, y1 = up ? y0 + 1 : y0;
    // The run of equal tokens after this step parts it from the one before.
    put(x0, y0, x1, y1);
    x = x0; y = y0;
  }
  return out;
}
