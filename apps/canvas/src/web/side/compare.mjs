// Versions: keeping one, going back to one, and seeing what changed between two of them, picture beside picture.
import { boardsOn, bounds, nameOf, noteSize, numbers, overlap } from "../../board/format.mjs";
import { differences } from "../../board/differ.mjs";
import { tellPlaces } from "../../board/places.mjs";
import { INKS, KINDS, kindOf } from "../wall/notes.mjs";
import { S, commit, flush, lastDone, onItsWay, select, takeBack } from "../base/store.mjs";
import { fitBoard } from "../wall/camera.mjs";
import { net } from "../base/net.mjs";
import { clock } from "./comments.mjs";
import { dialog, h, icon, iconButton, menu, toast } from "../base/ui.mjs";

export async function keep(say = "") { if (!await flush()) return void toast("刚才改的还没存上，先不留版"); const made = await net.keep(say); toast(made.n ? `留下了第 ${made.n} 版` : "和上一版一样，没有再留"); }

export function versionList() {
  const list = /** @type {any[]} */ ([...S.versions].reverse());
  return [h("button.tb.main", { type: "button", style: { margin: "8px 0", width: "100%", justifyContent: "center" }, onclick: () => void keep() }, icon("history", 16), "把现在这样留一版"),
    list.length ? null : h("p.empty", null, "还没有留过版本。"),
    ...list.map(version => h("div", { style: { display: "flex", alignItems: "center" } }, h("button.list-row", { type: "button", style: { flex: "1" }, onclick: () => void compare(version.n) }, h("b", null, `第 ${version.n} 版　${clock(version.at)}　${version.by}`), version.say ? h("span", null, version.say) : null),
      iconButton("more", "更多", event => menu(event.currentTarget, [{ label: "和现在对着看", icon: "compare", run: () => void compare(version.n) }, { label: "回到这一版", icon: "reset", run: () => void backTo(version.n) }], { right: true }), { size: 16 })))];
}
/** Everything as it was then, as one change that can be undone. @param {number} n */
export async function backTo(n) {
  // How it is now stays in the list as well: the way back from here is not only the word that goes away in a moment.
  if (await flush()) await net.keep(`回到第 ${n} 版之前`); else if (onItsWay()) return void toast("刚才改的还没存上，先不回去");
  const then = await net.version(n);
  const files = /** @type {Record<string, string | null>} */ (Object.fromEntries([...S.files.keys()].map(path => [path, null])));
  for (const [path, file] of Object.entries(then.files)) files[path] = /** @type {any} */ (file).text;
  const went = commit(`回到第 ${n} 版`, { files, index: draft => { for (const key of Object.keys(draft)) delete draft[key]; Object.assign(draft, then.index); } });
  if (!went) return void toast(`现在就和第 ${n} 版一样`);
  const one = lastDone();
  toast(`回到第 ${n} 版了`, { label: "退回来", run: () => takeBack(one) }, 9000, "undo");
}
/** The wall small, as it was and as it is, for each page something moved on: those that moved are filled. @param {string[]} moved @param {import("../../board/format.mjs").Index} then @param {number} n */
function mapsOf(moved, then, n) {
  const many = numbers(S.index), pages = [...new Set(moved.map(path => S.index.boards[path].page))];
  return pages.flatMap(page => {
    const here = moved.filter(path => S.index.boards[path].page === page), area = /** @type {{ x: number, y: number, w: number, h: number }} */ (bounds(here.flatMap(path => [then.boards[path], S.index.boards[path]]))), pad = Math.max(area.w, area.h) * 0.02 + 40;
    const view = { x: area.x - pad, y: area.y - pad, w: area.w + pad * 2, h: area.h + pad * 2 }, one = view.w / 1200;
    return [then, S.index].map((index, i) => {
      const drawn = boardsOn(index, page).filter(path => overlap(index.boards[path], view)).map(path => { const at = index.boards[path], n = many.get(path) ?? ""; return `<g class="${here.includes(path) ? "went" : "stays"}"><rect x="${at.x}" y="${at.y}" width="${at.w}" height="${at.h}" rx="${4 * one}"/><text x="${at.x + at.w / 2}" y="${at.y + at.h / 2}" font-size="${Math.min(at.w * 0.42, at.h * 0.5, 26 * one)}">${n}</text></g>`; });
      const map = h("div.map"); map.innerHTML = `<svg viewBox="${view.x} ${view.y} ${view.w} ${view.h}" role="img" aria-label="${here.map(path => `第 ${many.get(path)} 块`).join("、")}换了位置">${drawn.join("")}</svg>`;
      return h("div.strip", null, h("div.cap", null, i ? "现在" : `第 ${n} 版`), map);
    });
  });
}
/** @param {number} n */
export async function compare(n) {
  if (!await flush() && onItsWay()) return void toast("刚才改的还没存上，先不比");
  const then = await net.version(n), was = then.files, all = [...new Set([...then.index.order ?? [], ...S.index.order])], pairs = all.filter(path => was[path]?.text !== S.files.get(path)?.text || (then.index.boards[path]?.title ?? "") !== (S.index.boards[path]?.title ?? "") || then.index.boards[path]?.w !== S.index.boards[path]?.w || then.index.boards[path]?.h !== S.index.boards[path]?.h);
  const narrow = innerWidth <= 720, room = (/** @type {boolean} */ big) => (Math.min(innerWidth - 56, 1320) - (narrow ? 42 : 80)) / (big || narrow ? 1 : 2);
  const view = (/** @type {string} */ path, /** @type {any} */ board, /** @type {number | undefined} */ version, /** @type {boolean} */ here, /** @type {string[]} */ rings) => {
    if (!here) return h("div.view.none", { style: { height: "160px" } }, version ? "那时还没有" : "现在没有了");
    const frame = h("iframe", { loading: "lazy", sandbox: "allow-scripts", tabIndex: -1, title: path, src: net.run(path, "still", { version, rings }), style: { width: `${board.w}px`, height: `${board.h}px` } }), box = h("div.view", { title: "放大、缩小" }, frame);
    const lay = (/** @type {boolean} */ big) => { const z = Math.min(big ? 1.5 : 1, room(big) / board.w); Object.assign(box.style, { height: `${board.h * z + 2}px`, width: `${board.w * z + 2}px` }); frame.style.transform = `scale(${z})`; };
    lay(false); /** @type {any} */ (box).lay = lay;
    return box;
  };
  /** The two of one board beside each other, what differs ringed in both; a press shows them large, one above the other. */
  const pair = (/** @type {string} */ path) => {
    const all = was[path] && S.files.has(path) ? differences(was[path].text, S.files.get(path)?.text ?? "") : [], ids = (/** @type {"was" | "now"} */ side) => [...new Set(all.flatMap(one => one[side]?.id ?? []))].slice(0, 60);
    const box = h("div.pair", { onclick: (/** @type {Event} */ event) => { if (!(event.target instanceof Element) || !event.target.closest(".view")) return; const big = box.classList.toggle("big"); for (const one of box.querySelectorAll(".view")) /** @type {any} */ (one).lay?.(big); } }, h("h3", null, nameOf(S.index.boards[path] ? S.index : then.index, path), was[path] ? h("button.tb.edge", { type: "button", onclick: () => oneBack(path) }, icon("reset", 14), S.files.has(path) ? "这一块换回来" : "把这一块放回来") : null),
      h("div.side", null, h("div.cap", null, `第 ${n} 版`), view(path, then.index.boards[path], n, !!was[path], ids("was"))), h("div.side", null, h("div.cap", null, "现在"), view(path, S.index.boards[path], undefined, S.files.has(path), ids("now"))));
    return box;
  };
  let close = () => {};
  /** One board as it was in that version, the others as they are now. */
  const oneBack = (/** @type {string} */ path) => {
    commit(`第 ${n} 版的一块`, { files: { [path]: was[path].text }, index: draft => { const at = then.index.boards[path], here = /** @type {any} */ (draft.boards[path]); if (!at) return; if (here) { for (const key of ["title", "w", "h"]) if (at[key] === undefined) delete here[key]; else here[key] = at[key]; } else { draft.boards[path] = { ...at }; if (at.page && !draft.pages.some(page => page.id === at.page)) delete draft.boards[path].page; if (!draft.order.includes(path)) draft.order.push(path); } } });
    const one = lastDone(); close();
    if (S.index.boards[path]) { select({ boards: [path] }); fitBoard(path); } toast(`${nameOf(S.index, path)}：换成了第 ${n} 版的`, { label: "退回来", run: () => takeBack(one) }, 9000, "undo");
  };
  // What stands loose on the wall: its words then and now.
  const old = then.index.notes ?? {}, same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a) === JSON.stringify(b), notes = [...new Set([...Object.keys(old), ...Object.keys(S.index.notes)])].filter(id => !same({ ...old[id], x: 0, y: 0 }, { ...S.index.notes[id], x: 0, y: 0 }) || !old[id] !== !S.index.notes[id]);
  const moved = Object.keys(S.index.boards).filter(path => { const from = then.index.boards[path], to = S.index.boards[path]; return from && (from.page ?? "") === (to.page ?? "") && ["x", "y", "w", "h"].some(key => Math.round(from[key]) !== Math.round(to[key])); });
  const words = tellPlaces(then.index, S.index, S.index, 200).filter(one => /^挪了|^改了大小/.test(one) && !/第 \d+ 块/.test(one)).length;
  const said = (/** @type {any} */ note, /** @type {string} */ none) => {
    if (!note) return h("div.view.none", { style: { height: "64px" } }, none);
    const kind = kindOf(note), ink = INKS[note.color]?.[0], text = kind === "title1" || kind === "sticky";
    return h("div.view.loose", { style: { background: kind === "sticky" ? INKS[note.fill]?.[1] ?? "#fdf0b8" : "", color: kind === "sticky" ? "#26241c" : "" } }, h("span", { style: { fontSize: text ? `${Math.max(14, Math.min(40, noteSize(note) / 2))}px` : "14px", fontWeight: kind === "title1" && note.bold !== false || note.bold ? "700" : "", fontStyle: note.italic ? "italic" : "", ...ink ? { color: ink } : {} } }, text ? note.text ?? "" : `${KINDS[kind] ?? "一样东西"}${note.name ? `“${note.name}”` : ""}`));
  };
  const rows = [...pairs.length ? pairs.map(pair) : [],
    ...notes.length ? [h("div.pair", null, h("h3", null, "墙上"), h("div.side", null, h("div.cap", null, `第 ${n} 版`), notes.map(id => said(old[id], "那时还没有"))), h("div.side", null, h("div.cap", null, "现在"), notes.map(id => said(S.index.notes[id], "现在没有了"))))] : [],
    ...moved.length || words ? [h("div.pair", null, h("h3", null, `换了位置：${[moved.length ? `${moved.length} 块` : "", words ? `${words} 处字` : ""].filter(Boolean).join("，")}`), ...mapsOf(moved, then.index, n))] : [],
    ...(then.index.title ?? "") !== (S.index.title ?? "") ? [h("div.pair", null, h("h3", null, `画布的名字：${then.index.title ?? "没有"} → ${S.index.title ?? "没有"}`))] : []];
  close = dialog(`第 ${n} 版和现在`, rows.length ? rows : [h("p.empty", null, "一样，没有变。")], { wide: true });
}
