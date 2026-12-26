// What a person changed on the page by hand. An agent writes files from what it read a while ago, so a board it writes anew would take the person's
// words away without either of them seeing it. Each board the person touched is remembered here as the agent knew it and as the person left it, till
// something the agent wrote has the person's change in it. A writing that lacks it gets it put back; what has no place in the new text stays in a
// version, and both are told. All of it runs under the folder's lock.
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { INDEX, nameOf, numbers } from "../board/format.mjs";
import { joinIndex, tellPlaces, withNames } from "../board/places.mjs";
import { differences, tellDifference, tellDifferences } from "../board/differ.mjs";
import { merge, tokens } from "../board/merge.mjs";
import { parse, walk, words } from "../board/parse.mjs";
import { hash, parsed, readText, writeWhole } from "./files.mjs";

/** `lost`: for the page, `gone` where the whole board went. `said`: lines for the agent. @typedef {{ files: Record<string, { told: boolean, place?: any }>, said: string[], lost: Array<{ file: string, words: string, version: number, at: string, gone?: boolean }> }} All */

/** So many of the person's earlier writings of one board are known again. */
const STEPS = 24;
/** A file that was written this lately may still be being written. */
const SETTLES = 120;
/** @param {string} path */
async function atRest(path) {
  for (let i = 0; i < 20; i++) { const age = await stat(path).then(is => Date.now() - is.mtimeMs, () => SETTLES); if (age >= SETTLES || age < 0) break; await new Promise(done => setTimeout(done, SETTLES - age + 5)); }
  const text = await readText(path);
  // Some take a file away and write it anew: gone is what is still gone a moment later.
  if (text === null) { await new Promise(done => setTimeout(done, SETTLES)); return readText(path); }
  return text;
}

export class Hand {
  /** @param {import("./folder.mjs").Folder} folder */
  constructor(folder) { this.folder = folder; this.dir = join(folder.side, "hand"); }
  /** @returns {Promise<All>} */
  async all() { return { files: {}, said: [], lost: [], ...parsed(await readText(join(this.dir, "list.json")), {}) }; }
  /** @param {All} all */
  put(all) { return writeWhole(join(this.dir, "list.json"), `${JSON.stringify(all)}\n`); }
  /** @param {string} path @param {"base" | "mine" | "steps"} which */
  file(path, which) { return join(this.dir, `${hash(path)}.${which}`); }
  /** @param {All} all @param {string} path */
  async drop(all, path) { delete all.files[path]; await Promise.all((/** @type {const} */ (["base", "mine", "steps"])).map(which => rm(this.file(path, which), { force: true }))); }

  /**
   * The page wrote this over that. `stood`: its title and its place before it was written, for when an agent takes it from the wall and away; read after,
   * the agent may have been quicker. @param {string} path @param {string | null} was @param {string | null} now @param {any} [stood]
   */
  async wrote(path, was, now, stood) {
    if (was === now) return;
    const all = await this.all();
    if (was === null || now === null) { if (!all.files[path]) return; await this.drop(all, path); return this.put(all); }
    if (!all.files[path]) await writeWhole(this.file(path, "base"), was);
    if (await readText(this.file(path, "base")) === now) await this.drop(all, path);
    else {
      // An agent may have read it at any moment between: what the person had then is how its copy is known again.
      const before = all.files[path] ? await readText(this.file(path, "mine")) : null;
      if (before !== null && before !== now) await writeWhole(this.file(path, "steps"), JSON.stringify([...parsed(await readText(this.file(path, "steps")), []), before].slice(-STEPS)));
      await writeWhole(this.file(path, "mine"), now);
      const place = stood ?? all.files[path]?.place;
      all.files[path] = { told: false, ...place ? { place } : {} };
    }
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
      if (now === null && base !== null && mine !== null && path !== INDEX) {
        // Till the list can be read no version can be kept, so it waits here.
        const there = await this.folder.read(); if (there.broken) continue;
        any = true;
        // Under another name now, with the person's words in it: nothing is gone.
        if (Object.values(there.files).some(file => file.text === mine)) { await this.drop(all, path); continue; }
        const n = await this.folder.keepAs("智能体删掉一块之前，里面有使用者改的", "使用者", { [path]: mine }, { [path]: all.files[path].place }), { index } = await this.folder.version(n), what = tellDifferences(base, mine);
        all.lost = [...all.lost, { file: path, words: nameOf(index, path), version: n, at: new Date().toISOString(), gone: true }].slice(-6);
        all.said.push(`你删掉了“${nameOf(index, path)}”（${path}），里面有使用者自己改的：${what.join("；")}。他那时的样子在第 ${n} 版，要找回：restore ${this.folder.root} ${n} ${path}`);
        await this.drop(all, path); continue;
      }
      any = true;
      if (base === null || mine === null || now === null) { await this.drop(all, path); continue; }
      const from = nearest([base, ...parsed(await readText(this.file(path, "steps")), []), mine], now, path === INDEX), knew = from === mine;
      const { text, back, lost } = path === INDEX ? joinIndex(knew ? base : from, mine, now) : putBack(knew ? base : from, mine, now, knew), name = path === INDEX ? "" : await this.name(path);
      if (lost.length) {
        const n = await this.folder.keepAs(`智能体重画${path === INDEX ? "" : await this.called(path)}之前，里面有使用者改的`, "使用者", { [path]: mine });
        all.lost = [...all.lost, { file: path, words: lost[0].replace(/^(“[^”]*”)：[\w-]+: .*$/s, "$1的样子"), version: n, at: new Date().toISOString() }].slice(-6);
        all.said.push(`你重画${name}时盖掉了使用者自己改的，新画里没有地方放：${lost.join("；")}。他那时的样子在第 ${n} 版。`);
      }
      if (text === now) { await this.drop(all, path); continue; }
      const told = all.files[path].told, places = (await this.folder.read()).index;
      if (back.length) all.said.push(`你写${name}用的是旧稿，盖掉了使用者自己改的，已经替你放回去：${(path === INDEX ? back.map(one => withNames(one, places)) : back).join("；")}。${told ? "是他让你换掉的，就再写一次，这回算数。" : "接着改之前，先读现在的文件。"}`);
      await writeWhole(this.folder.at(path), text);
      // Knowing of it and writing it away again is meant: the next time it stands.
      if (told) await this.drop(all, path); else await Promise.all([writeWhole(this.file(path, "base"), now), writeWhole(this.file(path, "mine"), text), rm(this.file(path, "steps"), { force: true })]);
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
  /** As a person reads it. @param {string} path */
  async called(path) { return (await this.name(path)).replace(/（[^（）]*）$/, ""); }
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

/** Which of these the agent wrote its own from: the one that has most in common with it, the oldest of those that have as much. @param {string[]} all @param {string} now @param {boolean} index */
export function nearest(all, now, index = false) {
  const count = (/** @type {string} */ text) => { const out = /** @type {Map<string, number>} */ (new Map()); for (const one of index ? text.split(/[\s,{}[\]:]+/) : tokens(text)) out.set(one, (out.get(one) ?? 0) + 1); return out; };
  const there = count(now); let best = all[0], least = Infinity;
  for (const text of all) { const here = count(text); let far = 0; for (const [one, n] of here) far += Math.abs(n - (there.get(one) ?? 0)); for (const [one, n] of there) if (!here.has(one)) far += n; if (far < least) { best = text; least = far; } }
  return best;
}
/** The person's changes in a text the agent wrote without them. `knew`: it wrote from what the person had left; words it then changed to others are changed knowingly. @param {string} base @param {string} mine @param {string} now @returns {{ text: string, back: string[], lost: string[] }} */
export function putBack(base, mine, now, knew = false) {
  const all = differences(base, mine), whole = merge(base, mine, now);
  if (whole !== null) return { text: whole, back: whole === now ? [] : all.map(tellDifference).filter(Boolean).slice(0, 8), lost: [] };
  let text = now; const back = /** @type {string[]} */ ([]), lost = /** @type {string[]} */ ([]), again = new Set(knew ? differences(mine, now).filter(one => one.was && one.now).map(one => one.was?.start) : []);
  for (const one of all) {
    // This one change alone, in the text both began from.
    const only = one.was && one.now ? base.slice(0, one.was.start) + mine.slice(one.now.start, one.now.end) + base.slice(one.was.end) : null, next = (only === null ? null : merge(base, only, text)) ?? byWords(one, text, mine);
    if (next === null) { if (!one.now || !again.has(one.now.start)) lost.push(tellDifference(one)); } else if (next !== text) { text = next; back.push(tellDifference(one)); }
  }
  return { text, back, lost };
}
/** The board is another one now, but the words the person changed stand in it once: there they are changed too. Null when there is no such place. @param {import("../board/differ.mjs").Difference} one @param {string} text @param {string} mine @returns {string | null} */
function byWords(one, text, mine) {
  const doc = parse(text), said = (/** @type {import("../board/parse.mjs").El} */ el) => words(el).replace(/\s+/g, " ").trim(), all = [...walk(doc.scope)].filter(el => !el.raw);
  // The agent has it already, in its own way.
  if (one.now && said(one.now) && !one.look && all.some(el => said(el) === said(/** @type {any} */ (one.now)))) return text;
  // Or just as the person left it, somewhere else on the board now.
  if (one.now) {
    const tag = mine.slice(one.now.start, one.now.openEnd), like = (/** @type {string} */ whole, /** @type {import("../board/parse.mjs").El[]} */ els) => els.filter(el => whole.slice(el.start, el.openEnd) === tag && said(el) === said(/** @type {any} */ (one.now))).length;
    if (like(text, all) >= like(mine, [...walk(parse(mine).scope)])) return text;
  }
  if (!one.was) return null;
  const was = said(one.was), there = was ? all.filter(el => said(el) === was && !el.kids.some(kid => kid.type === "el" && said(kid) === was)) : [];
  if (!one.now) return there.length ? null : text;
  if (there.length !== 1 || one.look || one.now.kids.some(kid => kid.type === "el" && kid.tag !== "br")) return null;
  return text.slice(0, there[0].openEnd) + mine.slice(one.now.openEnd, one.now.closeStart) + text.slice(there[0].closeStart);
}
