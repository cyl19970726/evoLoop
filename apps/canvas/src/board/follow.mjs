// Where a thing of a board went after the board was written anew, for what somebody said about it. `refind` in merge.mjs is asked before something is changed, so it
// would rather know nothing; here the words may be others by now, as long as that is told. Ids are places and prove nothing by themselves. Browser and Node.
import { hunks } from "./merge.mjs";
import { parse } from "./parse.mjs";

/** @typedef {import("./parse.mjs").El} El */
/** From here on two texts are the same one, changed. */ export const LIKE = 0.5; const CLEAR = 0.15;
/** How much two texts share, from 0 to 1, by the pairs of letters in them. @param {string} a @param {string} b */
export function like(a, b) {
  if (a === b) return 1;
  const pairs = (/** @type {string} */ text) => { const all = /** @type {Map<string, number>} */ (new Map()), set = ` ${text.slice(0, 2000)} `; for (let i = 0; i < set.length - 1; i++) { const pair = set.slice(i, i + 2); all.set(pair, (all.get(pair) ?? 0) + 1); } return all; };
  const one = pairs(a), other = pairs(b); let both = 0, all = 0;
  for (const [pair, n] of one) { both += Math.min(n, other.get(pair) ?? 0); all += n; }
  for (const n of other.values()) all += n;
  return 2 * both / all;
}
/**
 * For many things of one text. Null: it is not there any more, or nobody can tell which it is now. `changed`: it is there and says something else.
 * @param {string} was @param {string} now @returns {(id: string) => { id: string, changed: boolean } | null}
 */
export function follower(was, now) {
  if (was === now) return id => ({ id, changed: false });
  const old = parse(was), doc = parse(now), places = /** @type {Map<El, El | null>} */ (new Map());
  /** What it says; a picture says how it is written. @param {string} html @param {El} el */
  const says = (html, el) => { const text = html.slice(el.start, el.end); return text.replace(/<(style|script)\b.*?<\/\1>|<[^>]*>/gis, " ").replace(/\s+/g, " ").trim() || text; };
  const before = (/** @type {El} */ el) => says(was, el), after = (/** @type {El} */ el) => says(now, el), inside = (/** @type {El} */ el) => /** @type {El[]} */ (el.kids.filter(kid => kid.type === "el"));
  /** Which of `next` the one at `at` of `kin` is. Those that are clearly one another are sure. One alone between two of them is the one that was there; of several, as many as there were, each is taken in its order only if it still says something like it, or all the others do. @param {El[]} kin @param {El[]} next @param {number} at */
  const among = (kin, next, at) => {
    if (kin.length * next.length > 2500) return kin.length === next.length && like(before(kin[at]), after(next[at])) >= LIKE ? next[at] : null;
    const said = next.map(after), share = kin.map(kid => { const text = before(kid); return said.map(one => like(text, one)); });
    const sure = share.map((row, i) => { const most = Math.max(...row), to = row.indexOf(most); return most >= LIKE && row.every((one, k) => k === to || most - one >= CLEAR) && share.every((other, k) => k === i || most - other[to] >= CLEAR) ? to : -1; });
    if (sure[at] >= 0) return next[sure[at]];
    let from = at, to = at; while (from >= 0 && sure[from] < 0) from--; while (to < kin.length && sure[to] < 0) to++;
    const low = from < 0 ? -1 : sure[from], high = to < kin.length ? sure[to] : next.length, left = next.map((_, k) => k).filter(k => k > low && k < high && !sure.includes(k));
    const one = left.length === to - from - 1 ? left[at - from - 1] : -1; return one >= 0 && (share[at][one] >= LIKE || left.every((k, i) => k === one || share[from + 1 + i][k] >= LIKE)) ? next[one] : null;
  };
  /** Between the neighbours that stayed as they were. @param {El} el @param {El} bed */
  const between = (el, bed) => {
    const names = /** @type {Map<string, string>} */ (new Map()), name = (/** @type {string} */ text) => { if (!names.has(text)) names.set(text, `<${names.size}>`); return names.get(text) ?? ""; };
    const mine = inside(/** @type {El} */ (el.parent)), theirs = inside(bed), at = mine.indexOf(el); let by = 0;
    for (const cut of hunks(mine.map(kid => name(was.slice(kid.start, kid.end))), theirs.map(kid => name(now.slice(kid.start, kid.end))))) {
      if (cut.start > at) break;
      const n = cut.text.split("<").length - 1;
      if (cut.end <= at) { by += n - (cut.end - cut.start); continue; }
      const kin = mine.slice(cut.start, cut.end).filter(kid => kid.tag === el.tag), next = theirs.slice(cut.start + by, cut.start + by + n).filter(kid => kid.tag === el.tag);
      const found = next.length ? among(kin, next, kin.indexOf(el)) : null;
      // Figures taken anew say nothing alike: in a row of a table where as many cells came as went, and at the same place, the column tells.
      return found ?? (/^t[dh]$/.test(el.tag) && mine.length === theirs.length && kin.length === next.length ? next[kin.indexOf(el)] : null);
    }
    return theirs[at + by] ?? null;
  };
  const all = /** @type {Map<import("./parse.mjs").Doc, Map<string, El[]>>} */ (new Map()), alike = (/** @type {import("./parse.mjs").Doc} */ from, /** @type {(el: El) => string} */ said) => { let map = all.get(from); if (!map) { all.set(from, map = new Map()); for (const el of from.byId.values()) { const key = said(el) + el.tag, list = map.get(key); if (list) list.push(el); else map.set(key, [el]); } } return map; };
  /** @param {El} el @returns {El | null} */
  const place = el => {
    if (!el.parent) return doc.root;
    const known = places.get(el); if (known !== undefined) return known;
    const text = before(el), then = alike(old, before).get(text + el.tag) ?? [], there = alike(doc, after).get(text + el.tag) ?? [];
    // The only one that says so, then and now, wherever it stands.
    const bed = then.length === 1 && there.length === 1 ? null : place(el.parent), found = bed ? between(el, bed) : then.length === 1 && there.length === 1 ? there[0] : null;
    places.set(el, found); return found;
  };
  return id => { const el = old.byId.get(id), found = el && place(el); return el && found ? { id: found.id, changed: after(found) !== before(el) } : null; };
}
