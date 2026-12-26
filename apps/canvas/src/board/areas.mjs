// The areas a wall is divided into, and putting boards into them, beside others, in rows without holes. Browser and Node.
import { GAP, bounds, boardsOn, nameOf, noteBox, onPage, overlap, reading } from "./format.mjs";

/** @typedef {import("./format.mjs").Index} Index */
/** @typedef {{ x: number, y: number, w: number, h: number }} Box */
/** @typedef {{ id: string, name: string, box: Box, boards: string[], areas: Area[] }} Area */

const holds = (/** @type {Box} */ area, /** @type {Box} */ box) => { const x = box.x + box.w / 2, y = box.y + box.h / 2; return x > area.x && y > area.y && x < area.x + area.w && y < area.y + area.h; };
const size = (/** @type {Box} */ box) => box.w * box.h;

/** The areas of a page, one in another as they lie, each with the boards that are in it and in no smaller one; `loose` are in none. @param {Index} index @param {string} [page] @returns {{ areas: Area[], loose: string[] }} */
export function areasOf(index, page) {
  const all = Object.entries(index.notes).filter(([, note]) => note.kind === "section" && onPage(index, note, page)).map(([id, note]) => ({ id, name: String(note.name ?? ""), box: noteBox(note), boards: /** @type {string[]} */ ([]), areas: /** @type {Area[]} */ ([]) })).sort((a, b) => size(a.box) - size(b.box));
  const loose = reading(index, page).filter(path => { const home = all.find(area => holds(area.box, index.boards[path])); home?.boards.push(path); return !home; }), top = all.filter((area, i) => { const home = all.slice(i + 1).find(other => holds(other.box, area.box)); home?.areas.push(area); return !home; });
  const sorted = (/** @type {Area[]} */ list) => { list.sort((a, b) => Math.abs(a.box.y - b.box.y) < 40 ? a.box.x - b.box.x : a.box.y - b.box.y); for (const area of list) sorted(area.areas); return list; };
  return { areas: sorted(top), loose };
}
/** @param {Index} index @param {string} said its name, whole or the only one with these words @returns {Area | null} */
export function areaCalled(index, said) {
  const all = /** @type {Area[]} */ ([]), go = (/** @type {Area[]} */ list) => { for (const area of list) { all.push(area); go(area.areas); } };
  for (const page of index.pages.length ? index.pages.map(one => one.id) : [undefined]) go(areasOf(index, page).areas);
  const whole = all.filter(area => area.name === said), some = whole.length ? whole : all.filter(area => area.name.includes(said));
  return some.length === 1 ? some[0] : null;
}
/** The boards that stand in one row with this one, itself too, from left to right. @param {Index} index @param {string} path */
function rowOf(index, path) {
  const at = index.boards[path], home = holdsMost(index, path);
  return boardsOn(index, at.page).filter(one => Math.abs(index.boards[one].y - at.y) < Math.min(index.boards[one].h, at.h) / 2 && holdsMost(index, one) === home).sort((a, b) => index.boards[a].x - index.boards[b].x);
}
/** The smallest area it lies in. @param {Index} index @param {string} path */
function holdsMost(index, path) { const at = index.boards[path]; return Object.entries(index.notes).filter(([, note]) => note.kind === "section" && onPage(index, note, at.page) && holds(noteBox(note), at)).sort(([, a], [, b]) => size(noteBox(a)) - size(noteBox(b)))[0]?.[0] ?? null; }
/** How far apart they stand in that row. @param {Index} index @param {string} path */
function gapAt(index, path) {
  const row = rowOf(index, path).map(one => index.boards[one]), gaps = row.slice(1).map((one, i) => one.x - row[i].x - row[i].w).filter(gap => gap > 0 && gap <= 400).sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : GAP.x;
}
/** @param {Index} index @param {string} path */
export const after = (index, path) => { const at = index.boards[path]; return { x: at.x + at.w + gapAt(index, path), y: at.y }; };
/** What is in the way of a box: the name of a board or of an area it would stand half in. @param {Index} index @param {string | undefined} page @param {Box} box @param {string[]} [but] */
export function inTheWay(index, page, box, but = []) {
  const board = boardsOn(index, page).find(path => !but.includes(path) && overlap(index.boards[path], box, 10));
  if (board) return `“${nameOf(index, board)}”`;
  const inside = (/** @type {Box} */ area) => box.x >= area.x && box.y >= area.y && box.x + box.w <= area.x + area.w && box.y + box.h <= area.y + area.h;
  const area = Object.values(index.notes).find(note => note.kind === "section" && onPage(index, note, page) && overlap(noteBox(note), box) && !inside(noteBox(note)));
  return area ? `“${area.name ?? "一片"}”的边` : null;
}
/** A place in an area: after the last of its own boards, or at its beginning. @param {Index} index @param {Area} area */
export function placeIn(index, area) {
  const last = area.boards.at(-1);
  if (last) return after(index, last);
  const heads = bounds(Object.values(index.notes).filter(note => note.kind === "title1" && holds(area.box, noteBox(note))).map(noteBox));
  return { x: area.box.x + 60, y: (heads ? heads.y + heads.h : area.box.y) + 60 };
}
/** What stands right over a board and speaks of it. @param {Index} index @param {string} path */
function headsOf(index, path) {
  const at = index.boards[path];
  return Object.entries(index.notes).filter(([, note]) => { if (note.kind === "section" || !onPage(index, note, at.page)) return false; const box = noteBox(note); return box.x >= at.x - 20 && box.x < at.x + at.w && box.y + box.h <= at.y + 10 && box.y + box.h > at.y - 160; }).map(([id]) => id);
}
/** With what stands right over it. @param {Index} index @param {string} path @param {{ x: number, y: number }} to */
export function carry(index, path, to) {
  const at = index.boards[path], dx = Math.round(to.x - at.x), dy = Math.round(to.y - at.y), heads = headsOf(index, path);
  at.x += dx; at.y += dy;
  for (const id of heads) { index.notes[id].x += dx; index.notes[id].y += dy; }
}
/** Out of its row, and the ones after it close the hole. @param {Index} index @param {string} path */
export function closeAfter(index, path) {
  const at = index.boards[path], by = at.w + gapAt(index, path), next = rowOf(index, path).filter(one => index.boards[one].x > at.x);
  return () => { for (const one of next) carry(index, one, { x: index.boards[one].x - by, y: index.boards[one].y }); };
}
