// What differs between two texts of one board, thing by thing: for the rings round what was changed, and for telling an agent what a person did.
// Browser and Node.
import { attr, elements, parse, styles, words } from "./parse.mjs";

/** @typedef {import("./parse.mjs").El} El */
/** `was` and `now` are one thing before and after; a new one has no `was`, one that is gone no `now`. @typedef {{ was?: El, now?: El, words: boolean, look: boolean }} Difference */

/** The smallest things that differ, in the order they stand. @param {string} was @param {string} now @returns {Difference[]} */
export function differences(was, now) {
  if (was === now) return [];
  const a = parse(was), b = parse(now), out = /** @type {Difference[]} */ ([]), said = /** @type {Map<El, string>} */ (new Map());
  const whole = (/** @type {string} */ html, /** @type {El} */ el) => { let text = said.get(el); if (text === undefined) said.set(el, text = html.slice(el.start, el.end).replace(/\s+/g, " ")); return text; };
  const opening = (/** @type {string} */ html, /** @type {El} */ el) => html.slice(el.start, el.openEnd).replace(/\s+/g, " ");
  const own = (/** @type {El} */ el) => el.kids.map(kid => kid.type === "text" ? kid.text.replace(/\s+/g, " ").trim() : "").filter(Boolean).join("\n");
  const shown = (/** @type {El} */ el) => elements(el).filter(kid => !["script", "helmet", "style", "link", "template"].includes(kid.tag));
  const inside = (/** @type {El} */ x, /** @type {El} */ y) => {
    const from = shown(x), to = shown(y), pairs = alike(from.map(el => whole(was, el)), to.map(el => whole(now, el)));
    let i = 0, j = 0;
    for (const [p, q] of [...pairs, [from.length, to.length]]) {
      // Between two that stayed the same: the same kind of thing at the same place is one that was changed, the rest is new or gone.
      const left = from.slice(i, p), right = to.slice(j, q), twin = left.length === right.length ? (/** @type {El} */ el, /** @type {number} */ k) => right[k].tag === el.tag ? right[k] : undefined : (/** @type {El} */ el) => right.find(one => one.tag === el.tag && !met.has(one) && (opening(now, one) === opening(was, el) || words(one) === words(el) && words(el)));
      const met = /** @type {Set<El>} */ (new Set());
      left.forEach((el, k) => { const other = twin(el, k); if (other) { met.add(other); one(el, other); } else out.push({ was: el, words: true, look: false }); });
      for (const el of right) if (!met.has(el)) out.push({ now: el, words: true, look: false });
      i = p + 1; j = q + 1;
    }
  };
  const one = (/** @type {El} */ x, /** @type {El} */ y) => {
    if (whole(was, x) === whole(now, y)) return;
    const look = opening(was, x) !== opening(now, y), text = own(x) !== own(y);
    if (look || text) out.push({ was: x, now: y, words: text, look });
    if (x.tag !== "svg" || !look) inside(x, y);
  };
  inside(a.scope, b.scope);
  return out;
}
/** Which stand in both lists, in order: the longest such run. @param {string[]} a @param {string[]} b @returns {Array<[number, number]>} */
function alike(a, b) {
  let head = 0; while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0; while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail, m = b.length - head - tail, out = /** @type {Array<[number, number]>} */ (Array.from({ length: head }, (_, i) => [i, i]));
  if (n && m && n * m < 4e6) {
    const long = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) long[i][j] = a[head + i] === b[head + j] ? long[i + 1][j + 1] + 1 : Math.max(long[i + 1][j], long[i][j + 1]);
    for (let i = 0, j = 0; i < n && j < m;) if (a[head + i] === b[head + j]) out.push([head + i++, head + j++]); else if (long[i + 1][j] >= long[i][j + 1]) i++; else j++;
  }
  for (let i = tail; i > 0; i--) out.push([a.length - i, b.length - i]);
  return out;
}

const short = (/** @type {string} */ text, most = 60) => { const said = text.replace(/\s+/g, " ").trim(); return said.length > most ? `${said.slice(0, most)}…` : said; };
/** One difference in words. @param {Difference} one */
export function tellDifference({ was, now, words: text, look }) {
  const old = was ? short(words(was)) : "", fresh = now ? short(words(now)) : "", name = (/** @type {El} */ el, /** @type {string} */ said) => said ? `“${said}”` : `<${el.tag}>`;
  if (!was && now) return `加了 ${name(now, fresh)}`;
  if (was && !now) return `去了 ${name(was, old)}`;
  if (!was || !now) return "";
  const list = (/** @type {El} */ el) => new Map(styles(attr(el, "style")?.value ?? "").map(({ prop, value }) => [prop, value])), a = list(was), b = list(now);
  const turned = look ? [...[...b].filter(([prop, value]) => a.get(prop) !== value).map(([prop, value]) => `${prop}: ${short(value, 40)}`), ...[...a.keys()].filter(prop => !b.has(prop)).map(prop => `去掉 ${prop}`)] : [];
  const how = look ? turned.length ? turned.slice(0, 6).join("；") : "样子变了" : "";
  return text && old !== fresh ? `${name(was, old)} → ${name(now, fresh)}${how ? `（${how}）` : ""}` : `${name(now, fresh)}：${how || "变了"}`;
}
/** All of them, a few written out. @param {string} was @param {string} now @param {number} [most] @returns {string[]} */
export function tellDifferences(was, now, most = 8) {
  const all = differences(was, now), lines = [...new Set(all.map(tellDifference).filter(Boolean))];
  if (!lines.length) return was === now ? [] : ["样式改了"];
  return lines.length > most ? [...lines.slice(0, most), `还有 ${lines.length - most} 处`] : lines;
}
