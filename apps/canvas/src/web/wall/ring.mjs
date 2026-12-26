// What lies in a ring drawn on the wall: things of one board, or several boards and notes.
import { stands } from "../../board/format.mjs";
import { S, shownBoards, shownNotes } from "../base/store.mjs";
import { boxOf, docOf, elOf, isGround, markOf, wordsOf } from "./frames.mjs";
import { areaOf, kindOf } from "./notes.mjs";

/** @typedef {import("../../board/format.mjs").Box} Area */
/** @typedef {{ el?: string, file?: string, note?: string }} Thing */
const shared = (/** @type {Area} */ a, /** @type {Area} */ b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
/** A share of the smaller of the two. A ring is drawn by hand: a corner that slips onto the next board does not mean it. */
const meets = (/** @type {Area} */ ring, /** @type {Area} */ box) => shared(ring, box) / (Math.min(ring.w * ring.h, box.w * box.h) || 1);
const ownWords = (/** @type {Element} */ el) => [...el.childNodes].filter(node => node.nodeType === 3 && node.nodeValue?.trim());
/** A line of words is meant when the ring is over some of it, and over half its height: not when it only brushes against it. */
const over = (/** @type {Area} */ ring, /** @type {Area} */ line) => { const wide = Math.min(ring.x + ring.w, line.x + line.w) - Math.max(ring.x, line.x), high = Math.min(ring.y + ring.h, line.y + line.h) - Math.max(ring.y, line.y); return high >= Math.min(ring.h, line.h) * 0.5 && wide >= Math.min(ring.w, line.w) * 0.2 && wide > 0; };

/** @param {Area} ring on the wall @returns {{ file: string | null, things: Thing[] }} */
export function within(ring) {
  const boards = shownBoards().filter(file => meets(ring, S.index.boards[file]) > 0.12);
  // An area is meant when all of it is in the ring, a note when most of it is.
  const notes = shownNotes().filter(id => { const box = areaOf(id); return shared(ring, box) >= box.w * box.h * (kindOf(S.index.notes[id]) === "section" ? 0.98 : 0.5) && box.w * box.h > 0; });
  const [file] = boards, whole = file && shared(ring, S.index.boards[file]) >= S.index.boards[file].w * S.index.boards[file].h * 0.9;
  if (boards.length !== 1 || whole && notes.length) return { file: null, things: [...boards.map(file => ({ file })), ...notes.map(note => ({ note }))] };
  return { file, things: whole ? [] : [...thingsIn(file, ring).map(el => ({ el: markOf(el) })), ...notes.map(note => ({ note }))] };
}
/** Where a thing of a ring stands on the wall, as long as it is there. @param {string | null | undefined} file @param {Thing} thing @returns {Area | null} */
export function areaIn(file, thing) {
  if (thing.el && file) { const el = elOf(file, thing.el); return el && boxOf(file, el); }
  return thing.file ? S.index.boards[thing.file] ?? null : thing.note && S.index.notes[thing.note] ? areaOf(thing.note) : null;
}
/** Which one it is, where several of its kind say the same. @param {Element} el @param {string} quote */
export function nthOf(el, quote) { const all = quote ? [...el.ownerDocument.querySelectorAll(`${el.localName}[data-cv]`)].filter(one => wordsOf(one).slice(0, 400) === quote) : []; return all.length > 1 ? { nth: all.indexOf(el) } : {}; }
/** What is kept of each: what it says, and where it stands, counted from the board the ring is on. @param {string | null | undefined} file @param {Thing[]} things @returns {import("../../board/format.mjs").Ringed[]} */
export function noted(file, things) {
  const from = file ? S.index.boards[file] : { x: 0, y: 0 };
  return things.flatMap(({ el, file: other, note }) => {
    const one = el && file ? elOf(file, el) : null, at = one && file ? boxOf(file, one) : stands(S.index, { file: other, note, x: 0, y: 0 });
    if (!at) return [];
    const place = { x: Math.round(at.x - from.x), y: Math.round(at.y - from.y) };
    return /** @type {import("../../board/format.mjs").Ringed[]} */ ([one ? { el, tag: one.localName, quote: wordsOf(one).slice(0, 400), ...nthOf(one, wordsOf(one).slice(0, 400)), ...place } : other ? { file: other, ...place } : { note, quote: String(S.index.notes[note ?? ""].text ?? S.index.notes[note ?? ""].name ?? "").slice(0, 400), ...place }]);
  });
}

/** The outermost things of a board that are mostly in the ring. @param {string} file @param {Area} ring @returns {Element[]} */
function thingsIn(file, ring) {
  const board = S.index.boards[file];
  const room = (/** @type {Element} */ el) => {
    if (!ownWords(el).length) return boxOf(file, el);
    // Words are where they are written, not as wide as the line they may fill.
    const words = el.ownerDocument.createRange(); words.selectNodeContents(el); const box = words.getBoundingClientRect(); return { x: board.x + box.x, y: board.y + box.y, w: box.width, h: box.height };
  };
  /** Whether the ring is over words of its own, not only over those of a bold word in it. */
  const spoken = (/** @type {Element} */ el) => ownWords(el).some(node => { const words = el.ownerDocument.createRange(); words.selectNodeContents(node); return [...words.getClientRects()].some(box => over(ring, { x: board.x + box.x, y: board.y + box.y, w: box.width, h: box.height })); });
  /** Of a drawing its words; where there are none, its lines and shapes. */
  const drawn = (/** @type {Element} */ svg) => {
    const [words, shapes] = ["text", "path, line, polyline, polygon, rect, circle, ellipse, image, use"].map(what => [...svg.querySelectorAll(what)].filter(one => { const { x, y, w, h } = boxOf(file, one), box = { x, y, w: Math.max(1, w), h: Math.max(1, h) }; return markOf(one) && (shared(ring, box) >= box.w * box.h * 0.5 || what === "text" && over(ring, box)); }));
    return words.length ? words : shapes;
  };
  const go = (/** @type {Element} */ group) => {
    const out = /** @type {Element[]} */ ([]); let all = 0, taken = 0;
    for (const el of group.children) {
      if (/^(style|script|template|br|link|meta)$/.test(el.localName)) continue;
      const box = room(el), in_ = shared(ring, box), share = in_ / (box.w * box.h || 1), drawing = el.localName === "svg";
      if (box.w && box.h) all++;
      if ((share >= 0.6 || spoken(el)) && markOf(el) && !isGround(file, el)) { out.push(el); taken++; continue; }
      const inner = drawing ? drawn(el) : go(el);
      if (inner.length) { if (inner.length === 1 && inner[0] === el) taken++; out.push(...inner); }
      // A picture larger than the ring.
      else if (markOf(el) && !isGround(file, el) && (drawing || !el.children.length && !ownWords(el).length) && in_ > 0.5 * Math.min(ring.w * ring.h, box.w * box.h)) out.push(el);
    }
    // All that a group holds: the group.
    return all > 1 && taken === all && markOf(group) && !isGround(file, group) ? [group] : out;
  };
  const doc = docOf(file);
  return doc?.body ? go(doc.body) : [];
}
