// What a person changed on the page by hand. An agent writes files from what it read a while ago, so a board it writes anew would take the person's
// words away without either of them seeing it. Each board the person touched is remembered here as the agent knew it and as the person left it, till
// something the agent wrote has the person's change in it. A writing that lacks it gets it put back; what has no place in the new text stays in a
// version, and both are told. All of it runs under the folder's lock.
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { INDEX, nameOf, numbers } from "../board/format.mjs";
import { joinIndex, tellPlaces, withNames } from "../board/places.mjs";
import { differences, tellDifference, tellDifferences } from "../board/differ.mjs";
import { merge } from "../board/merge.mjs";
import { parse, walk, words } from "../board/parse.mjs";
import { hash, parsed, readText, writeWhole } from "./files.mjs";

/** `lost`: for the page. `said`: lines for the agent. @typedef {{ files: Record<string, { told: boolean }>, said: string[], lost: Array<{ file: string, words: string, version: number, at: string }> }} All */

/** A file that was written this lately may still be being written. */
const SETTLES = 120;
/** @param {string} path */
async function atRest(path) {
  for (let i = 0; i < 20; i++) { const age = await stat(path).then(is => Date.now() - is.mtimeMs, () => SETTLES); if (age >= SETTLES || age < 0) break; await new Promise(done => setTimeout(done, SETTLES - age + 5)); }
  return readText(path);
}

export class Hand {
  /** @param {import("./folder.mjs").Folder} folder */
  constructor(folder) { this.folder = folder; this.dir = join(folder.side, "hand"); }
  /** @returns {Promise<All>} */
  async all() { return { files: {}, said: [], lost: [], ...parsed(await readText(join(this.dir, "list.json")), {}) }; }
  /** @param {All} all */
  put(all) { return writeWhole(join(this.dir, "list.json"), `${JSON.stringify(all)}\n`); }
  /** @param {string} path @param {"base" | "mine"} which */
  file(path, which) { return join(this.dir, `${hash(path)}.${which}`); }
  /** @param {All} all @param {string} path */
  async drop(all, path) { delete all.files[path]; await Promise.all([rm(this.file(path, "base"), { force: true }), rm(this.file(path, "mine"), { force: true })]); }

  /** The page wrote this over that. @param {string} path @param {string | null} was @param {string | null} now */
  async wrote(path, was, now) {
    if (was === now) return;
    const all = await this.all();
    if (was === null || now === null) { if (!all.files[path]) return; await this.drop(all, path); return this.put(all); }
    if (!all.files[path]) await writeWhole(this.file(path, "base"), was);
    if (await readText(this.file(path, "base")) === now) await this.drop(all, path);
    else { await writeWhole(this.file(path, "mine"), now); all.files[path] = { told: false }; }
    await this.put(all);
  }
  /** Puts back what somebody else's writing has taken away. */
  async guard() {
    const all = await this.all(), paths = Object.keys(all.files);
    if (!paths.length) return;
    let any = false;
    for (const path of paths) {
      const [base, mine] = await Promise.all([readText(this.file(path, "base")), readText(this.file(path, "mine"))]), quick = await readText(this.folder.at(path)), now = quick === mine ? quick : await atRest(this.folder.at(path));
      // The list may be half written, or wrong for a moment: it is looked at again when it can be read.
      if (now === mine && now !== null || path === INDEX && now !== null && !parsed(now, null)) continue;
      any = true;
      if (base === null || mine === null || now === null) { await this.drop(all, path); continue; }
      const { text, back, lost } = path === INDEX ? joinIndex(base, mine, now) : putBack(base, mine, now), name = path === INDEX ? "" : await this.name(path);
      if (lost.length) {
        const n = await this.folder.keepAs(`智能体重画${name}之前，里面有使用者改的`, "使用者", { [path]: mine });
        all.lost = [...all.lost, { file: path, words: lost[0], version: n, at: new Date().toISOString() }].slice(-6);
        all.said.push(`你重画${name}时盖掉了使用者自己改的，新画里没有地方放：${lost.join("；")}。他那时的样子在第 ${n} 版。`);
      }
      if (text === now) { await this.drop(all, path); continue; }
      const told = all.files[path].told, places = (await this.folder.read()).index;
      if (back.length) all.said.push(`你写${name}用的是旧稿，盖掉了使用者自己改的，已经替你放回去：${(path === INDEX ? back.map(one => withNames(one, places)) : back).join("；")}。${told ? "是他让你换掉的，就再写一次，这回算数。" : "接着改之前，先读现在的文件。"}`);
      await writeWhole(this.folder.at(path), text);
      // Knowing of it and writing it away again is meant: the next time it stands.
      if (told) await this.drop(all, path); else await Promise.all([writeWhole(this.file(path, "base"), now), writeWhole(this.file(path, "mine"), text)]);
    }
    if (any) await this.put(all);
  }
  /** Written by the canvas's own commands, from what stands there: the person's is in it, or was meant to go. @param {string[]} paths */
  async settled(paths) {
    const all = await this.all(), mine = paths.filter(path => all.files[path]);
    if (!mine.length) return;
    for (const path of mine) { if (!all.files[path].told) all.said.push(...await this.lines(path)); await this.drop(all, path); }
    await this.put(all);
  }
  /** @param {string} path */
  async name(path) { const { index } = await this.folder.read(), n = numbers(index).get(path); return n ? `第 ${n} 块“${nameOf(index, path)}”（${path}）` : path; }
  /** @param {string} path */
  async lines(path) {
    const [base, mine] = await Promise.all([readText(this.file(path, "base")), readText(this.file(path, "mine"))]);
    if (base === null || mine === null) return [];
    if (path === INDEX) { const said = tellPlaces(parsed(base, {}), parsed(mine, {}), (await this.folder.read()).index); return said.length ? [`使用者在墙上动过：${said.join("；")}`] : []; }
    return [`使用者自己改过${await this.name(path)}：${tellDifferences(base, mine).join("；")}`];
  }
  /** What the agent has not heard yet of what the person did by hand; it has now. @returns {Promise<string[]>} */
  async tell() {
    const all = await this.all(), out = [...all.said];
    if (!out.length && !Object.values(all.files).some(one => !one.told)) return [];
    for (const [path, one] of Object.entries(all.files)) if (!one.told) { out.push(...await this.lines(path)); one.told = true; }
    all.said = []; await this.put(all);
    return out;
  }
}

/** The person's changes in a text the agent wrote without them. @param {string} base @param {string} mine @param {string} now @returns {{ text: string, back: string[], lost: string[] }} */
export function putBack(base, mine, now) {
  const all = differences(base, mine), whole = merge(base, mine, now);
  if (whole !== null) return { text: whole, back: whole === now ? [] : all.map(tellDifference).filter(Boolean).slice(0, 8), lost: [] };
  let text = now; const back = /** @type {string[]} */ ([]), lost = /** @type {string[]} */ ([]);
  for (const one of all) {
    // This one change alone, in the text both began from.
    const only = one.was && one.now ? base.slice(0, one.was.start) + mine.slice(one.now.start, one.now.end) + base.slice(one.was.end) : null, next = (only === null ? null : merge(base, only, text)) ?? byWords(one, text, mine);
    if (next === null) lost.push(tellDifference(one)); else if (next !== text) { text = next; back.push(tellDifference(one)); }
  }
  return { text, back, lost };
}
/** The board is another one now, but the words the person changed stand in it once: there they are changed too. Null when there is no such place. @param {import("../board/differ.mjs").Difference} one @param {string} text @param {string} mine @returns {string | null} */
function byWords(one, text, mine) {
  const doc = parse(text), said = (/** @type {import("../board/parse.mjs").El} */ el) => words(el).replace(/\s+/g, " ").trim(), all = [...walk(doc.scope)].filter(el => !el.raw);
  // The agent has it already, in its own way.
  if (one.now && said(one.now) && !one.look && all.some(el => said(el) === said(/** @type {any} */ (one.now)))) return text;
  if (!one.was) return null;
  const was = said(one.was), there = was ? all.filter(el => said(el) === was && !el.kids.some(kid => kid.type === "el" && said(kid) === was)) : [];
  if (!one.now) return there.length ? null : text;
  if (there.length !== 1 || one.look || one.now.kids.some(kid => kid.type === "el" && kid.tag !== "br")) return null;
  return text.slice(0, there[0].openEnd) + mine.slice(one.now.openEnd, one.now.closeStart) + text.slice(there[0].closeStart);
}
