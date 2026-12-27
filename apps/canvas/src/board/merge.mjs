// Two changes to one board made at the same time, put together; and the same element found again in a text someone else changed.
import { VOID, parse } from "./parse.mjs";

/** @typedef {import("./parse.mjs").El} El */
/** @typedef {import("./parse.mjs").Doc} Doc */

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
export const tokens = (/** @type {string} */ html) => html.match(/<[^>]*>|[^<]+|</g) ?? [];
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
export function hunks(from, to) {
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
