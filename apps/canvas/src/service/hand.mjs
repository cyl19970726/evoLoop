// What a person changed on the page by hand. An agent writes files from what it read a while ago, so a board it writes anew would take the person's
// words away without either of them seeing it. Each board the person touched is remembered here as the agent knew it and as the person left it, till
// something the agent wrote has the person's change in it; and as the person left it, it is in a version since the agent first wrote over it. A writing that lacks it gets it put back; what has no place in the new text stays in a
// version, and both are told. All of it runs under the folder's lock.
import { rm, stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { IDLE, INDEX, blankBoard, blankTable, nameOf, numbers } from "../board/format.mjs";
import { joinIndex, tellPlaces, withNames } from "../board/places.mjs";
import { differences, tellDifference, tellDifferences } from "../board/differ.mjs";
import { merge, tokens } from "../board/merge.mjs";
import { attr, decode, parse, walk, words } from "../board/parse.mjs";
import { atRest, hash, lies, parsed, readText, writeWhole } from "./files.mjs";

/** `over`: put back although the agent knew of it; 0 till it has heard of that too, then when it did. `first`: the person put the board there, and nobody else has written it since. `kept`: as the person last left it, it is in a version. `back`: the text with the person's own put back into it, and what it was put into, for a page that waits on that. `up`: the agent's text that has the person's change in it, while no version can be kept. `made`: the time of the file, when the person last wrote it. `away`: what the person has taken off the wall, as it was remembered, with the hash of its text. `lost`: for the page, `gone` where the whole board went. `said`: lines for the agent. @typedef {{ told: boolean, over?: number, place?: any, first?: boolean, kept?: boolean, up?: string, back?: { hash: string, over: string }, made?: number }} One @typedef {{ files: Record<string, One>, away: Record<string, { text: string, one?: One }>, said: string[], lost: Array<{ file: string, words: string, version: number, at: string, gone?: boolean }> }} All */

/** So often a change is begun again when somebody else has written in the same moment. */
export const TRIES = 40;
/** So many boards that the person has taken away are known again when they come back. */
const AWAY = 24;
/** So many of the person's earlier writings of one board are known again. */
const STEPS = 24;

export class Hand {
  /** @param {import("./folder.mjs").Folder} folder */
  constructor(folder) { this.folder = folder; }
  /** @returns {Promise<All>} */
  async all() { return { files: {}, away: {}, said: [], lost: [], ...parsed(await readText(this.folder.own("hand", "list.json")), {}) }; }
  /** @param {All} all */
  put(all) { return writeWhole(this.folder.own("hand", "list.json"), `${JSON.stringify(all)}\n`); }
  /** @param {string} path @param {"base" | "mine" | "steps"} which */
  file(path, which) { return this.folder.own("hand", `${hash(path)}.${which}`); }
  /** @param {All} all @param {string} path */
  async drop(all, path) { delete all.files[path]; await Promise.all((/** @type {const} */ (["base", "mine", "steps"])).map(which => rm(this.file(path, which), { force: true }))); }

  /**
   * The page wrote this over that. `stood`: its title and its place before it was written, for when an agent takes it from the wall and away; read after,
   * the agent may have been quicker. @param {string} path @param {string | null} was @param {string | null} now @param {any} [stood]
   */
  async wrote(path, was, now, stood) {
    if (was === now) return;
    const all = await this.all(), away = all.away[path], made = await stat(this.folder.at(path)).then(is => is.ctimeMs, () => 0); delete all.away[path];
    if (now === null && path !== INDEX) {
      // It may be brought back in a moment: then it is as it was, the person's or the agent's.
      all.away[path] = { text: hash(was ?? ""), one: all.files[path] }; delete all.files[path];
      for (const old of Object.keys(all.away).slice(0, -AWAY)) { delete all.away[old]; await this.drop(all, old); }
      return this.put(all);
    }
    if (was === null || now === null) {
      if (now !== null && away?.text === hash(now)) { if (away.one) all.files[path] = away.one; return this.put(all); }
      await this.drop(all, path); if (now === null || path === INDEX) return this.put(all);
      // Nothing that an agent would have to hear of now; but it may write the same name without having read what is there.
      await Promise.all([writeWhole(this.file(path, "base"), now), writeWhole(this.file(path, "mine"), now)]); all.files[path] = { told: true, first: true, made };
      return this.put(all);
    }
    // What the agent has in its own already is remembered no longer once the person goes on from there.
    if (away || all.files[path]?.up) await this.drop(all, path);
    const first = !!all.files[path]?.first;
    if (!all.files[path]) await writeWhole(this.file(path, "base"), was);
    const same = await readText(this.file(path, "base")) === now;
    if (same && !first) await this.drop(all, path);
    else {
      // An agent may have read it at any moment between: what the person had then is how its copy is known again.
      const before = all.files[path] ? await readText(this.file(path, "mine")) : null;
      if (before !== null && before !== now) await writeWhole(this.file(path, "steps"), JSON.stringify([...parsed(await readText(this.file(path, "steps")), []), before].slice(-STEPS)));
      await writeWhole(this.file(path, "mine"), now);
      const place = stood ?? all.files[path]?.place;
      all.files[path] = { told: same, made, ...first ? { first } : {}, ...place ? { place } : {} };
    }
    await this.put(all);
  }
  /** Puts back what somebody else's writing has taken away. */
  async guard() {
    await this.folder.late();
    const all = await this.all(), paths = Object.keys(all.files), tries = paths.length + TRIES;
    if (!paths.length) return;
    let any = false, asPut = 0;
    // What the person has put there or changed is kept as it was before anybody else's writing of it counts, whatever that is: once, in one version for all of it.
    const keepNew = async (/** @type {string} */ path) => {
      if (asPut) return asPut;
      const texts = /** @type {Record<string, string>} */ ({}), places = /** @type {Record<string, any>} */ ({});
      for (const [path, one] of Object.entries(all.files)) { const mine = path === INDEX ? null : await readText(this.file(path, "mine")); if (mine !== null) { texts[path] = mine; places[path] = one.place; } }
      return asPut = await this.folder.keepAs(`智能体动${await this.called(path)}之前，使用者${all.files[path].first ? "新放" : "改过"}的样子`, "使用者", texts, places);
    };
    // Once the agent has it in its own, nobody watches what becomes of it: it is there to be found.
    const keepChanged = async (/** @type {string} */ path, /** @type {string} */ base, /** @type {string} */ mine) =>
      path === INDEX ? this.keepList(base, mine) : asPut || (await this.folder.versions()).some(one => one.files[path] === hash(mine)) || keepNew(path);
    for (const path of paths) {
      // A link by now: what the person had stays remembered till a file stands there again.
      if (this.folder.link(path)) continue;
      const [base, mine] = await Promise.all([readText(this.file(path, "base")), readText(this.file(path, "mine"))]), other = lies(this.folder.at(path))?.isDirectory(), quick = other ? null : await readText(this.folder.at(path)), now = other || quick === mine ? quick : await atRest(this.folder.at(path));
      // The list may be half written, or wrong for a moment: it is looked at again when it can be read.
      if (now === mine && now !== null || path === INDEX && now !== null && !parsed(now, null)) continue;
      if (now !== null && all.files[path].up === hash(now) && await this.folder.broken()) continue;
      // The list is gone: what the person wrote on the wall is in a version, and is remembered till one is written anew.
      if (path === INDEX && now === null && base !== null && mine !== null) { if (!all.files[path].kept) { all.files[path].kept = any = true; await this.keepList(base, mine); } continue; }
      if (now === null && base !== null && mine !== null && path !== INDEX) {
        // Till the list can be read no version can be kept, so it waits here.
        const there = await this.folder.read(); if (there.broken) continue;
        any = true;
        const { first, place, made = 0 } = all.files[path], alike = Object.keys(there.files).filter(other => there.files[other].text === mine);
        if (first && bare(mine)) { await this.drop(all, path); continue; }
        if (alike.length) {
          // One that has come there since is this one under another name, and is remembered on under that. Any other says the same and nothing is gone yet; but it is
          // the agent's own board, or another of the person's, and the words may go with that.
          let to = ""; for (const other of alike) if (await stat(this.folder.at(other)).then(is => is.ctimeMs, () => 0) >= made) { to = other; break; }
          if (to && !all.files[to]) await this.renamed(all, path, to); else await (first ? keepNew(path) : this.folder.keepAs(`智能体拿走${path}之前，里面有使用者改的`, "使用者", { [path]: mine }, { [path]: place }));
          await this.drop(all, path); continue;
        }
        const n = first ? await keepNew(path) : await this.folder.keepAs("智能体删掉一块之前，里面有使用者改的", "使用者", { [path]: mine }, { [path]: place }), { index } = await this.folder.version(n), what = first ? quoted(linesOf(mine)) : tellDifferences(base, mine);
        all.lost = [...all.lost, { file: path, words: nameOf(index, path), version: n, at: new Date().toISOString(), gone: true }].slice(-6);
        all.said.push(`你删掉了“${nameOf(index, path)}”（${path}），里面有使用者自己${first ? "新放" : "改"}的${what.length ? `：${few(what)}` : ""}。他那时的样子在第 ${n} 版，要找回：restore ${this.folder.root} ${n} ${path}`);
        await this.drop(all, path); continue;
      }
      any = true;
      if (base === null || mine === null || now === null) { await this.drop(all, path); continue; }
      const from = nearest([base, ...parsed(await readText(this.file(path, "steps")), []), mine], now, path === INDEX), knew = from === mine;
      const { text, back, lost } = path === INDEX ? joinIndex(knew ? base : from, mine, now) : putBack(knew ? base : from, mine, now, knew);
      // It knew, was told that this had been put back, and has written it away once more since: that is meant, and stands. As the person had it stays in a version.
      const { told, over } = all.files[path], first = all.files[path].first && !bare(mine), meant = over && text !== now && await stat(this.folder.at(path)).then(is => Math.max(is.mtimeMs, is.ctimeMs), () => 0) > over;
      // Till the list can be read no version can be kept, so it waits here. With nothing of the person's gone, what they write goes on being saved.
      const broken = await this.folder.broken(), kept = all.files[path].kept || !!all.files[path].first;
      if (broken && (first || meant || lost.length || text === now && !kept)) { if (!first && !meant && !lost.length && text === now) all.files[path].up = hash(now); continue; }
      if (meant) { await this.folder.keepAs(`智能体换掉${path === INDEX ? "" : await this.called(path)}之前，里面有使用者改的`, "使用者", { [path]: mine }); await this.drop(all, path); continue; }
      const n = first ? await keepNew(path) : lost.length ? await this.folder.keepAs(`智能体重画${path === INDEX ? "" : await this.called(path)}之前，里面有使用者改的`, "使用者", { [path]: mine }) : 0;
      if (!kept && !n && !broken) await keepChanged(path, base, mine);
      // Written once more since it was read: that one is what the person's change goes into.
      if (text !== now && !await this.folder.put(path, now, text, true)) { if (paths.length < tries) paths.push(path); continue; }
      // Of what the person had put there; what stands on another board, as the pattern this one was made after, is not gone.
      const less = first ? missing(mine, text) : null, gone = less?.pieces.length && !Object.values((await this.folder.read()).files).some(file => { const too = new Set(missing(mine, file.text).pieces); return !less.pieces.some(piece => too.has(piece)); }) ? less : null, lines = gone ? quoted(gone.lines) : [], name = path !== INDEX && (gone || lost.length || back.length) ? await this.name(path) : "";
      if (gone) all.said.push(`你改${name}时，使用者新放在上面的有些没有了：${few(lines.length ? lines : ["图、手画的线或脚本"])}。他那时的样子在第 ${n} 版。是他让你改的，就不用管。`);
      if (gone?.most) all.lost = [...all.lost, { file: path, words: lines[0] ?? "图、手画的线或脚本", version: n, at: new Date().toISOString() }].slice(-6);
      else if (lost.length) {
        all.lost = [...all.lost, { file: path, words: lost[0].replace(/^(“[^”]*”)：[\w-]+: .*$/s, "$1的样子"), version: n, at: new Date().toISOString() }].slice(-6);
        if (!gone) all.said.push(`你重画${name}时盖掉了使用者自己改的，新画里没有地方放：${few(lost)}。他那时的样子在第 ${n} 版。`);
      }
      if (text === now) { await this.drop(all, path); continue; }
      const places = (await this.folder.read()).index;
      if (back.length) all.said.push(`你写${name}用的是旧稿，盖掉了使用者自己改的，已经替你放回去：${(path === INDEX ? back.map(one => withNames(one, places)) : back).join("；")}。${told ? "是他让你换掉的，就再写一次，这回算数。" : "接着改之前，先读现在的文件。"}`);
      if (told) all.files[path].over = 0;
      // What it is told from now on is the agent's own text.
      delete all.files[path].first; delete all.files[path].up; all.files[path].back = { hash: hash(text), over: hash(now) }; if (kept || !broken) all.files[path].kept = true;
      await Promise.all([writeWhole(this.file(path, "base"), now), writeWhole(this.file(path, "mine"), text), rm(this.file(path, "steps"), { force: true })]);
    }
    if (any) await this.put(all);
  }
  /** What the person wrote on the wall itself is in a version, in one of them: the words count, not where things stand. `still`: the list they may still be in. @param {string} base @param {string} mine @param {string} [still] */
  async keepList(base, mine, still) {
    const had = wordsOf(parsed(base, {})), fresh = [...wordsOf(parsed(mine, {}))].filter(one => !had.has(one)), all = (/** @type {any} */ index) => { const there = wordsOf(index); return fresh.every(word => there.has(word)); };
    if (all({}) || still && all(parsed(still, {})) || (await this.folder.versions()).some(one => all(one.index))) return;
    await this.folder.keepAs("智能体动墙上的东西之前，使用者写的样子", "使用者", { [INDEX]: mine });
  }
  /** The same board under another name: what the person wrote into it goes along. @param {All} all @param {string} path @param {string} to */
  async renamed(all, path, to) {
    if (all.away[to]) { delete all.away[to]; await this.drop(all, to); }
    for (const which of /** @type {const} */ (["base", "mine", "steps"])) { const text = await readText(this.file(path, which)); if (text !== null) await writeWhole(this.file(to, which), text); }
    all.files[to] = all.files[path];
  }
  /** Written by the canvas's own commands, from what stands there: the person's is in it, or was meant to go. @param {string[]} paths */
  async settled(paths) { const settle = await this.settling(paths); for (const path of paths) await settle(path); }
  /** The same for boards still to be written: how each is called is known before, and it is settled when it has been written. @param {string[]} paths @returns {Promise<(path: string) => Promise<void>>} */
  async settling(paths) {
    const { files } = await this.all(), said = new Map();
    for (const path of paths) if (files[path] && !files[path].told) said.set(path, await this.lines(path));
    return async path => { const all = await this.all(); if (!all.files[path]) return; all.said.push(...said.get(path) ?? []); await this.drop(all, path); await this.put(all); };
  }
  /**
   * A command has put `now` where `stood` was. What the person had changed before is remembered on, with the command's change in it: somebody may still write
   * from an older copy. Where that change does not go into it, it stays as it was, and is looked at again with the next guard.
   * @param {string} path @param {string | null} stood @param {string} now @param {(had: string) => string | null} change the command's, made in another text
   */
  async goesOn(path, stood, now, change) {
    const one = (await this.all()).files[path]; if (!one) return;
    const [base, mine, steps] = await Promise.all([readText(this.file(path, "base")), readText(this.file(path, "mine")), readText(this.file(path, "steps"))]); if (base === null || mine === null) return;
    // Somebody's older copy may have come over the person's right before the command read it.
    const under = change(base), over = mine === stood ? now : change(mine); if (under === null || over === null) return;
    // The command stands, and what it wrote over is to be found.
    if (path === INDEX && !one.kept) await this.keepList(base, mine, over);
    if (path === INDEX ? isDeepStrictEqual(parsed(under, 0), parsed(over, 0)) : under === over && !one.first) return this.settled([path]);
    await Promise.all([writeWhole(this.file(path, "base"), under), writeWhole(this.file(path, "mine"), over), writeWhole(this.file(path, "steps"), JSON.stringify(parsed(steps, []).map(change).filter(Boolean)))]);
  }
  /** As the person left it; null where nothing is remembered, or where what stands there has it in it. @param {string} path @param {string | null} [now] */
  async mine(path, now) { const one = (await this.all()).files[path]; return !one || now && one.up === hash(now) ? null : readText(this.file(path, "mine")); }
  /** For the agent, with the next thing it hears. @param {string} line */
  async say(line) { const all = await this.all(); all.said.push(line); await this.put(all); }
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
    if (!out.length && !Object.values(all.files).some(one => !one.told || one.over === 0)) return [];
    for (const one of Object.values(all.files)) if (one.over === 0) one.over = Date.now();
    for (const [path, one] of Object.entries(all.files)) if (!one.told) { out.push(...await this.lines(path)); one.told = true; }
    all.said = []; await this.put(all);
    return out;
  }
}

/** What is written in the list: on the wall itself, and the names. @param {any} index @returns {Set<string>} */
const wordsOf = index => new Set([index?.title, ...[index?.pages, index?.boards, index?.notes].flatMap(all => Object.values(all ?? {})).flatMap(one => [one?.name, one?.title, one?.text])].filter(one => typeof one === "string" && one.trim()));
/** What its scripts are, but for the one every new board has. @param {string} text */
const scripts = text => [...walk(parse(text).root)].flatMap(el => { const inside = el.tag === "script" ? text.slice(el.openEnd, el.closeStart).trim() : ""; return inside && inside !== IDLE ? [inside] : []; });
/** Whether this is a board just as the page lays out a new one, with nothing on it or with the table to be filled in; of whatever name and size. @param {string} text */
export function bare(text) {
  const plain = (/** @type {string} */ one) => one.replace(/<title>[^<]*/, "<title>").replace(/\d+(?=px|[,}])/g, "0"), it = plain(text);
  return [blankBoard("", 0, 0), blankBoard("", 0, 0, `\n${blankTable}\n`)].some(one => plain(one) === it);
}
/** What a board says, one piece of text after the other. @param {string} text */
function linesOf(text) {
  const read = /** @type {(el: import("../board/parse.mjs").El) => string[]} */ (el => el.raw ? [] : el.kids.flatMap(kid => kid.type === "el" ? read(kid) : kid.text.trim() ? [decode(kid.text).replace(/\s+/g, " ").trim()] : []));
  return read(parse(text).scope);
}
/** Small pieces of a text: words and numbers, Chinese two signs at a time. @param {string} text */
const pieces = text => (text.toLowerCase().match(/\p{Script=Han}+|[^\P{L}\p{Script=Han}]+|\p{N}+/gu) ?? []).flatMap(run => { const signs = [...run]; return /^\p{Script=Han}{2}/u.test(run) ? signs.slice(1).map((sign, i) => signs[i] + sign) : [run]; });
/** All that is on a board in small pieces: what it says, which pictures and drawn lines it shows, what its scripts are made of. @param {string} text */
function things(text) {
  return new Set([...linesOf(text).flatMap(pieces), ...[...walk(parse(text).scope)].flatMap(el => [attr(el, "src")?.value, attr(el, "d")?.value].flatMap(one => one ? [one.toLowerCase()] : [])), ...scripts(text).flatMap(pieces)]);
}
/**
 * What was on this board and is not in that text: `pieces` of it, the `lines` they stand in, and whether that is `most` of it. It says how loud to be, never
 * whether to keep: an agent that has read the board may say it in other words, and one that has not may use the same. @param {string} text @param {string} now
 */
export function missing(text, now) {
  const had = things(text), there = things(now), said = linesOf(now).join("").replace(/\s/g, "").toLowerCase(), gone = new Set([...had].filter(piece => !there.has(piece) && !(/\p{Script=Han}/u.test(piece) && said.includes(piece))));
  return { pieces: [...gone], lines: [...new Set(linesOf(text).filter(line => pieces(line).some(piece => gone.has(piece))))], most: gone.size > 0 && gone.size * 2 >= had.size };
}
/** A few of them, for a sentence. @param {string[]} all */
const few = all => [...all.slice(0, 8), ...all.length > 8 ? [`还有 ${all.length - 8} 处`] : []].join("；");
/** @param {string[]} lines */
const quoted = lines => lines.map(line => `“${line.length > 60 ? `${line.slice(0, 60)}…` : line}”`);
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
