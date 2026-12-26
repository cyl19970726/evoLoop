// The list of places when two have changed it: what a person moved, named or put on the wall, and the same said in words. Browser and Node.
import { nameOf, numbers } from "./format.mjs";

const read = (/** @type {string} */ text) => { try { return JSON.parse(text); } catch { return null; } };
const same = (/** @type {unknown} */ x, /** @type {unknown} */ y) => JSON.stringify(x) === JSON.stringify(y);

/** @typedef {Record<string, Record<string, any>>} Things */
const PLACE = ["x", "y", "w", "h"];
/** The same for the list of places: what the person moved, named or put on the wall stands where the agent's list has it as it was before. @param {string} base @param {string} mine @param {string} now */
export function joinIndex(base, mine, now) {
  const [b, p, a] = [base, mine, now].map(text => read(text)), back = /** @type {string[]} */ ([]);
  if (!b || !p || !a) return { text: now, back, lost: [] };
  for (const kind of ["boards", "notes"]) {
    const [had, own, has] = [b, p, a].map(from => /** @type {Things} */ (from[kind] ?? {})), call = (/** @type {string} */ id) => kind === "boards" ? `{${id}}` : own[id]?.text ?? own[id]?.name ?? had[id]?.text ? `“${String(own[id]?.text ?? own[id]?.name ?? had[id]?.text).replace(/\s+/g, " ").slice(0, 40)}”` : `一样${({ line: "线", arrow: "箭头", pen: "手画", rect: "方框", oval: "圆" })[String(own[id]?.kind ?? had[id]?.kind)] ?? "东西"}`;
    for (const id of new Set([...Object.keys(had), ...Object.keys(own)])) {
      if (same(had[id], own[id])) continue;
      if (!own[id]) { if (has[id] && same(has[id], had[id])) { delete has[id]; back.push(`去了 ${call(id)}`); } continue; }
      if (!had[id]) { if (!has[id]) { has[id] = own[id]; back.push(`加了 ${call(id)}`); } continue; }
      if (!has[id]) continue;
      const turned = Object.keys({ ...had[id], ...own[id] }).filter(key => !same(had[id][key], own[id][key]) && same(has[id][key], had[id][key]));
      if (!turned.length) continue;
      for (const key of turned) if (own[id][key] === undefined) delete has[id][key]; else has[id][key] = own[id][key];
      back.push(turned.every(key => PLACE.includes(key)) ? `${turned.includes("w") || turned.includes("h") ? "改了大小" : "挪了"} ${call(id)}` : turned.includes("title") ? `${call(id)} 改名“${own[id].title}”` : `改了 ${call(id)}`);
    }
    if (Object.keys(has).length) a[kind] = has;
  }
  if (Array.isArray(a.order)) for (const path of Object.keys(a.boards ?? {})) if (!a.order.includes(path) && p.order?.includes(path)) a.order.push(path);
  if (b.title !== p.title && a.title === b.title) { a.title = p.title; back.push(`画布改名“${p.title}”`); }
  if (!same(b.pages, p.pages) && same(a.pages, b.pages)) { a.pages = p.pages; back.push("改了页"); }
  return { text: back.length ? `${JSON.stringify(a, null, 2)}\n` : now, back, lost: [] };
}
/** What moved, came or went on the wall between two lists of places. @param {any} was @param {any} now @param {import("../board/format.mjs").Index} index where the names are taken from @param {number} [most] @returns {string[]} */
export function tellPlaces(was, now, index, most = 12) { const all = joinIndex(JSON.stringify(was), JSON.stringify(now), JSON.stringify(was)).back.map(said => withNames(said, index)); return all.length > most ? [...all.slice(0, most), `还有 ${all.length - most} 样`] : all; }
/** @param {string} said @param {import("../board/format.mjs").Index} index */
export const withNames = (said, index) => said.replace(/\{([^}]+)\}/g, (_, path) => { const n = numbers(index).get(path); return n ? `第 ${n} 块“${nameOf(index, path)}”` : path; });
