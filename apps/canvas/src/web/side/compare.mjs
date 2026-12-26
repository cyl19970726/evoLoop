// Versions: keeping one, going back to one, and seeing what changed between two of them, picture beside picture.
import { nameOf, noteSize } from "../../board/format.mjs";
import { INKS, KINDS, kindOf } from "../wall/notes.mjs";
import { S, commit, flush, lastDone, takeBack } from "../base/store.mjs";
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
  const then = await net.version(n);
  const files = /** @type {Record<string, string | null>} */ (Object.fromEntries([...S.files.keys()].map(path => [path, null])));
  for (const [path, file] of Object.entries(then.files)) files[path] = /** @type {any} */ (file).text;
  const went = commit(`回到第 ${n} 版`, { files, index: draft => { for (const key of Object.keys(draft)) delete draft[key]; Object.assign(draft, then.index); } });
  if (!went) return void toast(`现在就和第 ${n} 版一样`);
  const one = lastDone();
  toast(`回到第 ${n} 版了`, { label: "退回来", run: () => takeBack(one) }, 9000, "undo");
}
/** @param {number} n */
export async function compare(n) {
  await flush();
  const then = await net.version(n), was = then.files, all = [...new Set([...then.index.order ?? [], ...S.index.order])], pairs = all.filter(path => was[path]?.text !== S.files.get(path)?.text || (then.index.boards[path]?.title ?? "") !== (S.index.boards[path]?.title ?? "") || then.index.boards[path]?.w !== S.index.boards[path]?.w || then.index.boards[path]?.h !== S.index.boards[path]?.h);
  const room = Math.min(innerWidth - 56, 1320) / 2 - 40;
  const view = (/** @type {string} */ path, /** @type {any} */ board, /** @type {number | undefined} */ version, /** @type {boolean} */ here) => {
    if (!here) return h("div.view.none", { style: { height: "160px" } }, version ? "那时还没有" : "现在没有了");
    const z = Math.min(1, room / board.w);
    return h("div.view", { style: { height: `${board.h * z + 2}px`, width: `${board.w * z + 2}px` } }, h("iframe", { loading: "lazy", sandbox: "allow-scripts", tabIndex: -1, title: path, src: net.run(path, "still", { version }), style: { width: `${board.w}px`, height: `${board.h}px`, transform: `scale(${z})` } }));
  };
  // What stands loose on the wall: its words then and now.
  const old = then.index.notes ?? {}, same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a) === JSON.stringify(b), notes = [...new Set([...Object.keys(old), ...Object.keys(S.index.notes)])].filter(id => !same({ ...old[id], x: 0, y: 0 }, { ...S.index.notes[id], x: 0, y: 0 }) || !old[id] !== !S.index.notes[id]);
  const moved = [...Object.keys(then.index.boards).filter(path => S.index.boards[path] && (then.index.boards[path].x !== S.index.boards[path].x || then.index.boards[path].y !== S.index.boards[path].y)), ...Object.keys(old).filter(id => S.index.notes[id] && (old[id].x !== S.index.notes[id].x || old[id].y !== S.index.notes[id].y))].length;
  const said = (/** @type {any} */ note, /** @type {string} */ none) => {
    if (!note) return h("div.view.none", { style: { height: "64px" } }, none);
    const kind = kindOf(note), ink = INKS[note.color]?.[0], text = kind === "title1" || kind === "sticky";
    return h("div.view.loose", { style: { background: kind === "sticky" ? INKS[note.fill]?.[1] ?? "#fdf0b8" : "", color: kind === "sticky" ? "#26241c" : "" } }, h("span", { style: { fontSize: text ? `${Math.max(14, Math.min(40, noteSize(note) / 2))}px` : "14px", fontWeight: kind === "title1" && note.bold !== false || note.bold ? "700" : "", fontStyle: note.italic ? "italic" : "", ...ink ? { color: ink } : {} } }, text ? note.text ?? "" : `${KINDS[kind] ?? "一样东西"}${note.name ? `“${note.name}”` : ""}`));
  };
  const rows = [...pairs.length ? pairs.map(path => h("div.pair", null, h("h3", null, nameOf(S.index.boards[path] ? S.index : then.index, path)), h("div.side", null, h("div.cap", null, `第 ${n} 版`), view(path, then.index.boards[path], n, !!was[path])), h("div.side", null, h("div.cap", null, "现在"), view(path, S.index.boards[path], undefined, S.files.has(path))))) : [],
    ...notes.length ? [h("div.pair", null, h("h3", null, "墙上"), h("div.side", null, h("div.cap", null, `第 ${n} 版`), notes.map(id => said(old[id], "那时还没有"))), h("div.side", null, h("div.cap", null, "现在"), notes.map(id => said(S.index.notes[id], "现在没有了"))))] : [],
    ...moved ? [h("div.pair", null, h("h3", null, `另外有 ${moved} 样换了位置`))] : [],
    ...(then.index.title ?? "") !== (S.index.title ?? "") ? [h("div.pair", null, h("h3", null, `画布的名字：${then.index.title ?? "没有"} → ${S.index.title ?? "没有"}`))] : []];
  dialog(`第 ${n} 版和现在`, rows.length ? rows : [h("p.empty", null, "一样，没有变。")], { wide: true });
}
