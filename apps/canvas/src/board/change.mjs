// Changes to one board. Each takes the file's text and gives the new text; an id that is not there gives the text unchanged.
import { parse, find, elements, attr, escapeAttr, apply, styles } from "./parse.mjs";

/** @typedef {import("./parse.mjs").El} El */
/** @typedef {import("./parse.mjs").Doc} Doc */
/** @typedef {import("./parse.mjs").Cut} Cut */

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
