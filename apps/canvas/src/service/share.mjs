// One canvas in two places: given away, changed on both sides, put together again. Each time it goes out, how it was then is remembered here and goes
// along; what both sides have of that is where they parted, and from there each side's changes can be told.
import { readdir, rm } from "node:fs/promises";
import { basename } from "node:path";
import { INDEX, SIDE, isBoard, nameOf, numbers } from "../board/format.mjs";
import { tellDifferences } from "../board/differ.mjs";
import { merge } from "../board/merge.mjs";
import { joinIndex, withNames } from "../board/places.mjs";
import { CanvasError, hash, linked, parsed, readText, writeWhole } from "./files.mjs";

/** @typedef {import("./folder.mjs").Folder} Folder */
/** @typedef {{ v: 1, at: string, index: import("../board/format.mjs").Index, texts: Record<string, string>, assets: Record<string, string> }} Shared */
const MOST = 8, NAME = /^[0-9a-f]{16}\.json$/;
/** Pictures, fonts, and the parts of a design system, which are no boards of the wall. */
const beside = (/** @type {string} */ path) => path !== INDEX && (!isBoard(path) || path.startsWith("ds/"));

/** @param {Folder} folder @returns {Promise<Map<string, Shared>>} */
async function shared(folder) {
  const dir = folder.own("shared"), out = /** @type {Map<string, Shared>} */ (new Map());
  for (const name of await readdir(dir).catch(() => [])) if (NAME.test(name)) { const said = parsed(await readText(folder.own("shared", name)), null); if (said?.index && said.texts) out.set(name, said); }
  return out;
}
/** Those it had when it was sent, by name alone: what was given to one is not to be read by the next. @param {Folder} folder @returns {Promise<Set<string>>} */
async function known(folder) { const said = parsed(await readText(folder.own("shared", "known.json")), []); return new Set([...await shared(folder)].map(([name]) => name).concat(Array.isArray(said) ? said.filter(name => typeof name === "string" && NAME.test(name)) : [])); }
/** The same canvas has the same name wherever it lies. @param {Folder} folder @returns {Promise<{ name: string, now: Shared }>} */
async function asItIs(folder) {
  const { index, files } = await folder.read(), assets = /** @type {Record<string, string>} */ ({}), said = [...Object.values(files).map(file => file.text), JSON.stringify(index.notes)].join("\n");
  // Files no board speaks of are nobody's business elsewhere, their names neither.
  for (const path of (await folder.list()).sort()) if (beside(path) && said.includes(basename(path))) { const body = await folder.bytes(path); if (body) assets[path] = hash(body); }
  const what = { index, texts: Object.fromEntries(Object.keys(files).sort().map(path => [path, files[path].text])), assets };
  return { name: `${hash(JSON.stringify(what))}.json`, now: { v: 1, at: new Date().toISOString(), ...what } };
}
/** @param {Folder} folder @param {string} name @param {Shared} what */
async function remember(folder, name, what) {
  await folder.ownSide(); await writeWhole(folder.own("shared", name), JSON.stringify(what));
  const old = [...await shared(folder)].sort(([, a], [, b]) => b.at.localeCompare(a.at)).slice(MOST);
  for (const [gone] of old) await rm(folder.own("shared", gone), { force: true });
}
/** What goes along with a canvas that is given away. @param {Folder} folder @param {{ words?: boolean }} [options] @returns {Promise<Array<{ path: string, body: Buffer }>>} */
export async function goesAlong(folder, { words = false } = {}) {
  const { name, now } = await asItIs(folder); await remember(folder, name, now);
  const said = words ? await readText(folder.own("comments.json")) : null;
  const file = (/** @type {string} */ one, /** @type {unknown} */ what) => ({ path: `${SIDE}/shared/${one}`, body: Buffer.from(JSON.stringify(what)) });
  return [file(name, now), file("known.json", [...await known(folder)].sort()), ...said ? [{ path: `${SIDE}/comments.json`, body: Buffer.from(said) }] : []];
}

/**
 * The other side's changes put into this canvas. Where both changed the same place, what stands here stays and it is said what the other had.
 * @param {Folder} folder @param {Folder} other @param {string} who by whom the words of the other side are @returns {Promise<{ came: string[], clash: string[], words: number, version: number }>}
 */
export async function takeIn(folder, other, who) {
  const [ours, theirs, given] = await Promise.all([shared(folder), known(other), other.read()]);
  if (given.broken) throw new CanvasError(`对方的 ${given.trouble[0]}`, "BROKEN");
  const [, base] = [...ours].filter(([name]) => theirs.has(name)).sort(([, a], [, b]) => b.at.localeCompare(a.at))[0] ?? [];
  if (!base) throw new CanvasError("认不出两边是从哪一版分开的：对方那份要是用 export --format folder 或 zip 从这张画布带出去的，才合得起来", "APART");
  const { n } = await folder.sure("合进对方改的之前", "智能体"), came = /** @type {string[]} */ ([]), clash = /** @type {string[]} */ ([]), had = await folder.list(), brought = await other.list(), listed = parsed(await folder.text(INDEX), {})?.boards ?? {}, sent = parsed(await other.text(INDEX), {})?.boards ?? {};
  const called = (/** @type {string} */ path) => { const title = listed[path]?.title ?? sent[path]?.title; return title ? `“${title}”（${path}）` : path; };
  const label = (/** @type {string} */ path, /** @type {import("../board/format.mjs").Index} */ index) => { const at = numbers(index).get(path); return at ? `第 ${at} 块“${nameOf(index, path)}”` : path; };
  let left = /** @type {string[]} */ ([]);
  await folder.changeIndex(async now => {
    const wrote = /** @type {Array<{ path: string, own: string | null, text: string | null, say?: string, into?: string[] }>} */ ([]), his = /** @type {Record<string, string>} */ ({}), met = /** @type {string[]} */ ([]);
    const joined = joinIndex(JSON.stringify(base.index), JSON.stringify(given.index), JSON.stringify(now.index)), index = /** @type {import("../board/format.mjs").Index} */ (JSON.parse(joined.text));
    // There and not read, on either side, is not gone: nothing is done to it, and a person looks.
    const link = (/** @type {string} */ path) => { const here = folder.link(path), there = here ? null : other.link(path); return here || there ? `${here ? "你" : "对方"}那边的 ${linked(here ?? there ?? "").message}` : ""; };
    left = [...new Set([...Object.keys(now.unread), ...Object.keys(given.unread), ...Object.keys({ ...base.texts, ...given.files }).filter(link)])];
    for (const path of left) {
      if (link(path)) { if (now.index.boards[path]) index.boards[path] = now.index.boards[path]; else delete index.boards[path]; clash.push(`${called(path)}没有动。${link(path)}`); continue; }
      const [mine, other_] = await Promise.all([readText(folder.at(path)), readText(other.at(path))]), why = now.unread[path] ? `你这边的${now.unread[path]}` : `对方那边的${given.unread[path]}`;
      if (now.unread[path]) delete index.boards[path]; else if (now.index.boards[path]) index.boards[path] = now.index.boards[path]; else delete index.boards[path];
      if (other_ === mine || other_ === (base.texts[path] ?? null)) continue;
      clash.push(`${called(path)}：${why}，读不了，两边都没动。${other_ === null ? "对方那边没有这一块" : mine === null ? "你这边没有这一块，没有放进来" : base.texts[path] === undefined ? "两边的不一样" : "对方改过"}`);
    }
    for (const path of given.odd) clash.push(`${path}：对方这一块的文件名不行，没有放进来。让他把名字改成只有字母、数字、汉字、- 和 _`);
    for (const path of new Set([...Object.keys(base.texts), ...Object.keys(given.files)])) {
      if (left.includes(path)) continue;
      const was = base.texts[path] ?? null, own = now.files[path]?.text ?? null, new_ = given.files[path]?.text ?? null;
      if (new_ === was || new_ === own) { if (own !== null && !index.boards[path]) index.boards[path] = now.index.boards[path]; if (own === null) delete index.boards[path]; continue; }
      if (own === was) {
        if (new_ === null) delete index.boards[path]; else index.boards[path] ??= given.index.boards[path];
        wrote.push({ path, own, text: new_, say: new_ === null ? `撤掉了 ${label(path, now.index)}` : was === null ? `加了 ${label(path, given.index)}` : `改了 ${label(path, now.index)}：${tellDifferences(was, new_).join("；")}` }); continue;
      }
      if (new_ === null) { index.boards[path] ??= now.index.boards[path]; clash.push(`${label(path, now.index)}：对方撤掉了，你这边改过。留着没撤`); continue; }
      if (own === null) { index.boards[path] ??= given.index.boards[path]; wrote.push({ path, own, text: new_, say: `${label(path, given.index)}：你这边撤掉了，对方改过。先放回来了`, into: clash }); continue; }
      const both = merge(was ?? "", own, new_), text = both ?? merge(was ?? "", own, new_, true) ?? own;
      const say = `改了 ${label(path, now.index)}：${tellDifferences(was ?? "", new_).join("；")}`;
      if (text !== own) wrote.push({ path, own, text, ...both === null ? {} : { say } }); else if (both !== null) came.push(say);
      if (both === null) { his[path] = new_; met.push(`${label(path, now.index)}：两边改了同一处，留的是你这边的。对方改的是：${tellDifferences(was ?? "", new_).join("；")}`); }
    }
    if (met.length) { const kept = await folder.keepAs(`${who}那边的 ${met.length} 块，和这边改了同一处`, who, his); clash.push(...met.map(one => `${one}。他那份在第 ${kept} 版`)); }
    const settle = await folder.hand.settling(wrote.map(({ path }) => path));
    for (const { path, own, text, say, into = came } of wrote) {
      if (await folder.put(path, own, text)) { if (own === null || text === null) await settle(path); else await folder.hand.goesOn(path, own, text, had => merge(own, text, had)); if (say) into.push(say); continue; }
      // Written here in this very moment: that stays, and the other side's comes the next time.
      left.push(path); if (now.index.boards[path]) index.boards[path] = now.index.boards[path];
      clash.push(`${label(path, now.index)}：你这边刚刚又改过，对方的没有放进来。再合一次`);
    }
    for (const path of brought.filter(beside)) {
      // No version holds pictures: the one that gives way is put beside the canvas.
      const asideOf = async (/** @type {string} */ name, /** @type {Buffer} */ what) => { const as = `${name}-${basename(path)}`; await writeWhole(folder.own("replaced", as), what); return `${SIDE}/replaced/${as}`; };
      if (link(path)) { clash.push(`${path} 没有放进来。${link(path)}`); continue; }
      const body = await other.bytes(path), stood = had.includes(path) ? await folder.bytes(path) : null; if (!body) continue; const own = stood && hash(stood), new_ = hash(body);
      if (own === new_ || base.assets[path] === new_) continue;
      const may = own === null || own === base.assets[path], kept = may && stood && own ? await asideOf(own, stood) : "";
      if (may && await folder.put(path, stood, body)) { if (kept) came.push(`换了 ${path}，原来的留在 ${kept}`); } else clash.push(`${path}：${base.assets[path] ? "两边都换了这个文件" : "两边的这个文件不一样"}，留的是你这边的，对方的放在 ${await asideOf(new_, body)}`);
    }
    index.order = [...new Set([...index.order ?? [], ...Object.keys(index.boards)])].filter(path => index.boards[path]);
    const walls = joined.back.filter(one => !/^(加了|去了) \{/.test(one) && !left.some(path => one.includes(`{${path}}`))).map(one => withNames(one, index)); if (walls.length) came.push(`墙上：${walls.slice(0, 12).join("；")}${walls.length > 12 ? `；还有 ${walls.length - 12} 样` : ""}`);
    now.index = index;
  });
  const words = await takeWords(folder, other, who), at = await asItIs(other);
  // What was left lying is still where the two parted.
  for (const path of left) {
    if (base.texts[path] === undefined) delete at.now.texts[path]; else at.now.texts[path] = base.texts[path];
    if (base.index.boards[path]) at.now.index.boards[path] = base.index.boards[path]; else delete at.now.index.boards[path];
  }
  await remember(folder, at.name, at.now);
  return { came, clash, words, version: n };
}
/** What was said on the other side, after what was said here; one that is here already gets the answers it has not. @param {Folder} folder @param {Folder} other @param {string} who */
async function takeWords(folder, other, who) {
  const { threads } = await other.comments(); if (!threads.length) return 0;
  const by = (/** @type {string} */ name) => name === "使用者" ? who : name, same = (/** @type {{ at: string, text: string }} */ a, /** @type {{ at: string, text: string }} */ b) => a.at === b.at && a.text === b.text;
  return folder.changeComments(all => {
    let many = 0;
    for (const { told: _told, ...one } of threads) {
      const here = all.threads.find(two => same(one, two)), answers = one.replies.map(reply => ({ ...reply, by: by(reply.by) }));
      if (!here) { all.threads.push({ ...one, id: all.next++, by: by(one.by), version: 0, replies: answers }); many++; continue; }
      const fresh = answers.filter(reply => !here.replies.some(two => same(reply, two)));
      if (fresh.length) { here.replies.push(...fresh); here.replies.sort((a, b) => a.at.localeCompare(b.at)); delete here.told; many++; }
      if (one.state === "done" && here.state !== "done") here.state = "done";
    }
    return many;
  });
}
