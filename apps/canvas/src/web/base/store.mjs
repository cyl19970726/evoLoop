// What the page knows: the index and every board's text, what is selected, and every change made here with the way back. A change is put in the page at once,
// written to the folder a moment later, and joined with what an agent wrote in the meantime.
import { boardsOn, joinEntry, joinList, onPage } from "../../board/format.mjs";
import { merge, refind } from "../../board/merge.mjs";
import { net } from "./net.mjs";
import { differences } from "../../board/differ.mjs";
import { words } from "../../board/parse.mjs";
import { drop, keep, look, names, openShelf } from "./shelf.mjs";
import { clearToast, toast } from "./ui.mjs";

/** @typedef {import("../../board/format.mjs").Index} Index */
/** @typedef {import("../../service/folder.mjs").Thread} Thread */
/** @typedef {{ key: string, before: any, after: any }} Step  key: `file:<path>`, `boards:<path>`, `notes:<id>`, or a key of the index */

export const S = {
  /** @type {Index} */ index: { v: 3, pages: [], boards: {}, order: [], notes: {} }, indexHash: "", /** As the folder last had it. @type {Index} */ indexBase: { v: 3, pages: [], boards: {}, order: [], notes: {} }, name: "", root: "",
  /** The text shown, and the text and hash the folder last had. @type {Map<string, { text: string, base: string, hash: string | null }>} */ files: new Map(),
  /** @type {Thread[]} */ threads: [], /** @type {any[]} */ versions: [], trouble: /** @type {string[]} */ ([]), broken: false,
  /** @type {string | undefined} */ page: undefined,
  /** What is chosen: whole boards and notes, or elements of one board by their marks. */
  sel: /** @type {{ boards: Set<string>, notes: Set<string>, board: string | null, els: string[] }} */ ({ boards: new Set(), notes: new Set(), board: null, els: [] }),
  cam: { x: 0, y: 0, z: 0.5 },
  tool: "select", shape: "rect",
  /** Since when the changes on a board could be read. */ looked: new Map(/** @type {Array<[string, number]>} */ ([])),
  /** Boards an agent changed that have not been looked at since. */ fresh: new Set(/** @type {string[]} */ ([])),
  /** Their texts as they were looked at last. */ before: new Map(/** @type {Array<[string, string]>} */ ([])),
  /** Words written about a place and not sent: where that is. @type {Map<string, any>} */ drafts: new Map(),
  /** Boards that run where they stand. */ live: new Set(/** @type {string[]} */ ([])),
  /** @type {null | { kind: "el" | "note", id: string, board?: string }} */ writing: null,
  showPins: true, saving: false, away: false,
};

/** @type {Map<string, Set<(data?: any) => void>>} */
const ears = new Map();
/** @param {string} what @param {(data?: any) => void} work */
export const on = (what, work) => { if (!ears.has(what)) ears.set(what, new Set()); ears.get(what)?.add(work); };
/** @param {string} what @param {any} [data] */
export const emit = (what, data) => { for (const work of ears.get(what) ?? []) work(data); };

// ---------------------------------------------------------------------------------------------------------------------
// Selection

export function select(/** @type {{ boards?: string[], notes?: string[], board?: string | null, els?: string[] }} */ next = {}, quiet = false) {
  S.sel.boards = new Set(next.boards ?? []); S.sel.notes = new Set(next.notes ?? []); S.sel.els = next.els ?? []; S.sel.board = S.sel.els.length ? next.board ?? null : null;
  if (!quiet) emit("select");
}
export const nothing = () => !S.sel.boards.size && !S.sel.notes.size && !S.sel.els.length;
/** @returns {string[]} */ export const shownBoards = () => boardsOn(S.index, S.page);
/** @returns {string[]} */ export const shownNotes = () => Object.keys(S.index.notes).filter(id => onPage(S.index, S.index.notes[id], S.page));
export const pageId = () => S.page ?? S.index.pages[0]?.id;

// ---------------------------------------------------------------------------------------------------------------------
// Changes

/** @type {Array<{ label: string, steps: Step[], merge?: string, at: number, sel: any }>} */
let done = [];
/** @type {typeof done} */
let undone = [];
export const lastDone = () => done.at(-1);
const copy = (/** @type {any} */ value) => value === undefined ? undefined : structuredClone(value);
const same = (/** @type {any} */ a, /** @type {any} */ b) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** Where in an index this is, and by what name. @param {any} index @param {string} key @returns {[Record<string, any>, string]} */
const spotIn = (index, key) => { const cut = key.indexOf(":"), kind = key.slice(0, Math.max(cut, 0)); return kind === "boards" || kind === "notes" ? [index[kind], key.slice(cut + 1)] : [index, key]; };
const pick = (/** @type {any} */ index, /** @type {string} */ key) => { const [from, name] = spotIn(index, key); return from[name]; };
const lay = (/** @type {any} */ index, /** @type {string} */ key, /** @type {any} */ value) => { const [into, name] = spotIn(index, key); if (value === undefined) delete into[name]; else into[name] = copy(value); };
const got = (/** @type {string} */ key) => key.startsWith("file:") ? S.files.get(key.slice(5))?.text : pick(S.index, key);
function set(/** @type {string} */ key, /** @type {any} */ value) {
  if (key.startsWith("file:")) {
    const id = key.slice(5), file = S.files.get(id);
    if (value === undefined) { S.files.delete(id); gone.set(id, { hash: file?.hash ?? null, base: file?.base ?? "" }); } else if (file) file.text = value; else { const { hash = null, base = "" } = gone.get(id) ?? {}; S.files.set(id, { text: value, hash, base }); gone.delete(id); }
    dirtyFiles.add(id);
  } else { lay(S.index, key, value); dirtyIndex.add(key); }
}
/** Files taken away here, as the folder had them; `unseen`: written by somebody else in that moment, and never shown here. @type {Map<string, { hash: string | null, base: string, unseen?: boolean }>} */
const gone = new Map();
/** @type {Set<string>} */ const dirtyFiles = new Set();
/** @type {Set<string>} */ const dirtyIndex = new Set();

/** So long in sight, and a change has been seen. */
const SEEN = 15_000;
/**
 * One change with a way back. `files` gives new texts (null: away with it), `index` changes a copy of the index. Changes with the same `merge` made one
 * right after another count as one. `drawn`: the page already shows it, so the board need not be put in anew.
 * @param {string} label @param {{ files?: Record<string, string | null>, index?: (draft: Index) => void }} change @param {{ merge?: string, drawn?: boolean }} [how]
 */
export function commit(label, change, how = {}) {
  const steps = /** @type {Step[]} */ ([]);
  if (Object.values(change.files ?? {}).some(text => (text?.length ?? 0) > 2 * 1024 * 1024)) { toast("一块最多 2 MB，这个放不进来"); return false; }
  for (const [path, text] of Object.entries(change.files ?? {})) { const before = S.files.get(path)?.text, after = text ?? undefined; if (before !== after) steps.push({ key: `file:${path}`, before, after }); }
  if (change.index) {
    const draft = structuredClone(S.index);
    change.index(draft);
    for (const [kind, from, to] of /** @type {const} */ ([["boards", S.index.boards, draft.boards], ["notes", S.index.notes, draft.notes]]))
      for (const id of new Set([...Object.keys(from), ...Object.keys(to)])) if (!same(from[id], to[id])) steps.push({ key: `${kind}:${id}`, before: copy(from[id]), after: to[id] });
    for (const key of new Set([...Object.keys(S.index), ...Object.keys(draft)])) if (key !== "boards" && key !== "notes" && !same(S.index[key], draft[key])) steps.push({ key, before: copy(S.index[key]), after: draft[key] });
  }
  if (!steps.length) return false;
  // The person's own is not marked as what an agent changed.
  for (const { key, before, after } of steps) if (key.startsWith("file:")) { const path = key.slice(5), had = S.before.get(path); if (had !== undefined && S.fresh.has(path) && typeof before === "string" && typeof after === "string") S.before.set(path, merge(before, had, after) ?? had); }
  const last = done.at(-1), now = Date.now();
  // Joined only when nobody else changed it in between: their change is not to be taken back with these.
  if (how.merge && last?.merge === how.merge && now - last.at < 1200 && !undone.length && steps.every(step => { const had = last.steps.find(item => item.key === step.key); return !had || same(had.after, step.before); })) {
    for (const step of steps) { const had = last.steps.find(item => item.key === step.key); if (had) had.after = step.after; else last.steps.push(step); }
    last.at = now;
  } else done.push({ label, steps, merge: how.merge, at: now, sel: was() });
  if (done.length > 300) done = done.slice(-300);
  undone = [];
  const texts = wasIn(steps);
  for (const step of steps) put(step.key, step.after);
  const turned = turnPage();
  told(steps, how.drawn, texts);
  if (turned) emit("page");
  return true;
}
/** Set by the person. What they write on a board where something of theirs is still on offer is kept as one change, from without to with it. @param {string} key @param {any} value */
function put(key, value) {
  const path = key.startsWith("file:") ? key.slice(5) : "", since = gaveWay.get(path)?.since, was = S.files.get(path)?.text;
  set(key, value);
  if (!since || typeof was !== "string" || typeof value !== "string") return;
  const last = since.at(-1), without = !last ? was : last[1] === was ? last[0] : merge(last[1], last[0], was);
  if (last && without !== null) since.pop();
  if ((without ?? was) !== value) since.push([without ?? was, value]);
}
/** The texts as they are before these steps. @param {Step[]} steps */
const wasIn = steps => new Map(steps.flatMap(({ key }) => { const text = key.startsWith("file:") ? S.files.get(key.slice(5))?.text : undefined; return text === undefined ? [] : [/** @type {[string, string]} */ ([key.slice(5), text])]; }));
const was = () => ({ boards: [...S.sel.boards], notes: [...S.sel.notes], board: S.sel.board, els: [...S.sel.els] });
function told(/** @type {Step[]} */ steps, drawn = false, was = new Map()) {
  const files = steps.filter(step => step.key.startsWith("file:")).map(step => step.key.slice(5));
  soon(); // first, so that a board that has to run knows to wait for its new text
  if (files.length) emit("texts", { files, drawn, was });
  if (steps.some(step => !step.key.startsWith("file:"))) emit("index");
}
function back(/** @type {typeof done} */ from, /** @type {typeof done} */ to, /** @type {"before" | "after"} */ side) {
  const one = from.pop();
  if (!one) return;
  const other = side === "before" ? "after" : "before", stuck = one.steps.filter(step => !same(got(step.key), step[other]));
  // Someone else has changed it since: what they did is not taken back with it. A board that would go stays whole, its text and its place.
  const boardOf = (/** @type {Step} */ step) => step[side] === undefined && /^(file|boards):/.test(step.key) ? step.key.slice(step.key.indexOf(":") + 1) : "", stays = new Set(stuck.map(boardOf).filter(Boolean));
  const free = one.steps.filter(step => !stuck.includes(step) && !stays.has(boardOf(step))), joined = /** @type {Step[]} */ ([]);
  for (const step of stuck) { const now = got(step.key), after = rejoin(step.key, step[other], step[side], now); if (after !== null) joined.push({ key: step.key, before: now, after }); }
  const texts = wasIn([...free, ...joined]), pages = copy(S.index.pages);
  for (const step of free) put(step.key, step[side]);
  for (const step of joined) put(step.key, step.after);
  if (free.length + joined.length) to.push(one);
  // A page goes only when nothing is left on it: what stays keeps its page.
  const kept = pages.filter((/** @type {any} */ page) => !S.index.pages.some(now => now.id === page.id) && [...Object.values(S.index.boards), ...Object.values(S.index.notes)].some(item => item.page === page.id));
  if (kept.length) set("pages", S.index.pages.length ? [...S.index.pages, ...kept] : pages);
  const turned = setRight();
  if (free.length + joined.length) told([...free, ...joined], false, texts);
  if (turned) emit("page");
  const lost = stuck.length - joined.length;
  if (lost) toast(`“${one.label}”有 ${lost} 处后来又被改过，没有退回去`);
  // Places in a text that others changed as well are not where they were.
  const sel = stuck.some(step => step.key === `file:${one.sel.board}`) ? { ...one.sel, boards: [one.sel.board], els: [], board: null } : one.sel;
  select({ boards: sel.boards.filter((/** @type {string} */ path) => S.index.boards[path]), notes: sel.notes.filter((/** @type {string} */ id) => S.index.notes[id]), board: sel.board && S.index.boards[sel.board] ? sel.board : null, els: sel.board && S.index.boards[sel.board] ? sel.els : [] });
}
/** One change more or less, in what has become something else since; null when both are about the same. @param {string} key @param {any} from @param {any} to @param {any} now */
function rejoin(key, from, to, now) {
  if (key.startsWith("file:")) return [from, to, now].every(value => typeof value === "string") ? merge(from, to, now) : null;
  if (key === "order") return joinList(from, to, now);
  if (key === "pages") return joinList(from, to, now, (/** @type {any} */ page) => page.id);
  if (![from, to, now].every(value => value && typeof value === "object")) return null;
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].every(name => same(from[name], to[name]) || same(from[name], now[name])) ? joinEntry(from, to, now) : null;
}
/** Every board has its place in the order, and the page that is shown is one there is. Says whether the page had to be another. */
function setRight() {
  const { index } = S, listed = new Set(index.order);
  index.order = [...index.order.filter(path => index.boards[path]), ...Object.keys(index.boards).filter(path => !listed.has(path))];
  return turnPage();
}
/** The page that is shown is one there is. Says whether it had to be another. */
function turnPage() {
  if (S.page === undefined || S.index.pages.some(page => page.id === S.page)) return false;
  S.page = undefined;
  return true;
}
export const undo = () => { clearToast("undo"); back(done, undone, "before"); };
/** This one change, whatever was done after it. @param {ReturnType<typeof lastDone>} one */
export function takeBack(one) { const at = one ? done.indexOf(one) : -1; if (at < 0) return; done.push(...done.splice(at, 1)); undo(); }
export const redo = () => { clearToast("undo"); back(undone, done, "after"); };

// ---------------------------------------------------------------------------------------------------------------------
// To the folder and back

let timer = 0, tries = 0, seq = 0;
/** Boards that could not be saved, or only once the index can be read again, till they have been sent again and the answer is there: what stands in the folder by then, "" where that is not known, and whether they can be sent. @type {Map<string, { hash: string | null, ready: boolean }>} */ const held = new Map();
const heldBack = (/** @type {string} */ path) => held.get(path)?.ready === false;
/** After which save the index was last found good. */ let good = -1;
/** What an index that cannot be read holds up, as it was said last. @type {"" | "places" | "boards"} */ let heldUp = "";
/** @type {HTMLElement | null} */ let heldLine = null;
/** Says so for as long as it is so. */
function sayList() {
  const now = [...dirtyFiles].some(heldBack) ? "boards" : S.broken ? "places" : "";
  // Other lines may have pushed it away.
  if (now === heldUp && (now !== "boards" || heldLine?.isConnected)) return;
  heldUp = now; clearToast("broken");
  if (now === "boards") heldLine = toast("画布的清单坏了，你写的先留在这一页，改好了会自己存", null, 2 ** 31 - 1, "broken");
  else if (now) toast(`${S.trouble[0] ?? "canvas.json 读不懂"}。改好之前，挪动先不存`, null, 600_000, "broken");
}
/** After which save each text was read that stands here as the folder's. @type {Map<string, number>} */ const readAt = new Map();
/** The write that is under way; true when it went well. @type {Promise<boolean> | null} */ let running = null;
/** On its way to the folder: as good as not written, until the answer is there. @type {Map<string, string | null>} */ const sendingFiles = new Map();
/** @type {Set<string>} */ const sendingIndex = new Set();
const soon = () => { clearTimeout(timer); timer = window.setTimeout(() => void write(), 220); keeping ||= window.setTimeout(keepHere, 100); if (!S.saving) { S.saving = true; emit("saving"); } };
// While the index cannot be read, the boards are written and the places wait.
const waiting = () => [...dirtyFiles].some(path => !heldBack(path)) || !S.broken && !dirtyFiles.size && dirtyIndex.size > 0;
/** A text is still on its way to the folder: what runs there runs the old one. For one board: what is held back of others is not waited for. @param {string} [path] */
export const onItsWay = path => sendingFiles.size > 0 || [...dirtyFiles].some(one => path === undefined || one === path || !heldBack(one));
/** Everything done so far is in the folder; false when it could not be put there. */
export async function flush() {
  clearTimeout(timer);
  // Once in any case: the timer that is gone may have been all that would have said how it stands.
  for (let i = 0; i < 100 && (!i || running || waiting()); i++) if (!await (running ?? write())) return false;
  return !dirtyIndex.size && !dirtyFiles.size;
}
/** @returns {Promise<boolean>} */
async function write() {
  if (running) return running;
  running = once();
  const went = await running;
  running = null; keepHere();
  if (went && waiting()) return write();
  if (went && !dirtyIndex.size && !dirtyFiles.size && S.saving) { S.saving = false; emit("saving"); }
  sayList();
  return went;
}
/** As much at a time as the service takes in one go; the places come with the last. */
async function once() {
  const paths = /** @type {string[]} */ ([]); let size = 0;
  // Taken back by the person, and as the folder has it: there is nothing to save any more.
  for (const [path, { hash }] of held) { const file = S.files.get(path); if (file && file.text === file.base && file.hash === hash) { held.delete(path); dirtyFiles.delete(path); } }
  for (const path of dirtyFiles) { if (heldBack(path)) continue; const file = S.files.get(path); size += (file?.text.length ?? 0) + (file?.base.length ?? 0); if (paths.length && size > 5e6) break; paths.push(path); }
  const keys = S.broken || paths.length < dirtyFiles.size ? [] : [...dirtyIndex];
  // What did not go the last time may have arrived all the same, or was taken back; what waits for the index has a line of its own.
  if (!paths.length && !keys.length) { clearToast("save"); return true; }
  for (const path of paths) { sendingFiles.set(path, S.files.get(path)?.text ?? null); dirtyFiles.delete(path); }
  for (const key of keys) { sendingIndex.add(key); dirtyIndex.delete(key); }
  const index = copy(S.index), sent = new Map(sendingFiles), bases = new Map(paths.map(path => [path, S.files.get(path)?.base ?? ""]));
  let late = false;
  try {
    const said = await net.save({
      files: paths.map(path => { const file = S.files.get(path); return { path, text: sent.get(path), base: file ? file.hash : gone.get(path)?.hash ?? null, from: file?.base, ...!file && gone.get(path)?.unseen ? { unseen: true } : {} }; }).filter(file => file.text !== null || file.base !== null),
      ...keys.length ? { index: { base: S.indexHash, value: index, gone: keys.filter(key => key.startsWith("boards:") && !index.boards[key.slice(7)]).map(key => key.slice(7)) } } : {},
    });
    seq = Math.max(seq, said.seq ?? 0);
    sendingFiles.clear(); sendingIndex.clear();
    for (const path of paths) held.delete(path);
    const clash = new Set(said.clash);
    for (const path of paths) if (clash.has(path)) dirtyFiles.add(path);
    // Not saved, and it goes by itself as soon as it can; the index may have been found good since, before this answer came. That counts once: another run of the service may count from the start.
    const back = Object.entries(said.held ?? {}), ready = good >= said.seq;
    for (const [path, there] of back) { dirtyFiles.add(path); held.set(path, { hash: /** @type {string | null} */ (there), ready }); }
    if (back.length) good = -1;
    for (const [path, why] of Object.entries(said.refused ?? {})) toast(`${path}：${why}，没有存上`, null, 9000);
    for (const [path, hash] of Object.entries(said.hashes)) {
      const file = S.files.get(path), text = sent.get(path);
      if (hash === null) { gone.delete(path); if (file) { file.hash = null; file.base = ""; } continue; }
      if (!file) { gone.set(path, { hash: /** @type {string} */ (hash), base: said.texts?.[path] ?? /** @type {string} */ (text) }); continue; }
      // Read since from the folder, with this in it: the answer is the older word.
      if ((readAt.get(path) ?? 0) >= (said.seq ?? 0)) continue;
      const real = said.texts?.[path], had = file.text;
      // What the service put in with it may have been read here meanwhile, and stand here already.
      const both = typeof real === "string" && merge(bases.get(path) ?? "", /** @type {string} */ (text), file.base) === real;
      file.hash = /** @type {string} */ (hash); file.base = real ?? /** @type {string} */ (text);
      if (typeof real === "string") { file.text = had === text ? real : both ? had : merge(/** @type {string} */ (text), had, real) ?? had; if (file.text !== had) { const texts = new Map([[path, had]]), lost = follow(texts); emit("texts", { files: [path], drawn: false, was: texts }); if (lost) emit("select"); } }
    }
    if (keys.length && !clash.has("canvas.json")) { S.indexHash = said.indexHash; S.indexBase = index; } else for (const key of keys) dirtyIndex.add(key);
    clearToast("save");
    if (said.ok) tries = 0; else { if (++tries > 6) throw new Error(`${said.clash.join("、")} 一直有人在改`); late = true; }
  } catch (error) {
    // It may have been written all the same: what the folder has is not known, and till it is, what was written here gives way to nothing.
    for (const path of paths) { dirtyFiles.add(path); if (S.files.has(path)) held.set(path, { hash: "", ready: true }); }
    for (const key of keys) dirtyIndex.add(key);
    sendingFiles.clear(); sendingIndex.clear();
    if (!S.away) toast(`没有存上：${/** @type {Error} */ (error).message}`, { label: "再存", run: () => { tries = 0; void write(); } }, 60_000, "save");
    return false;
  }
  if (late) await refresh().catch(() => undefined);
  return true;
}
/** What was written here and gave way to an agent's: offered back, all of it at once. `left`: the text that was left standing; `want`: the same with the person's in the places both had touched, or, where the two cannot be told apart (`whole`), the person's alone; `since`: what the person has written on that board after it, before and after. @type {Map<string, { left: string, want: string, whole: boolean, since: Array<[string, string]> }>} */
const gaveWay = new Map();
function giveWay(/** @type {string} */ path, /** @type {string} */ base, /** @type {string} */ had, /** @type {string} */ theirs) {
  // What gave way a moment ago and is still on offer goes with it; in the same words the newer stands.
  const before = gaveWay.get(path), mine = before ? merge(before.left, had, before.want, true) ?? had : had, both = merge(base, mine, theirs, true);
  gaveWay.set(path, { left: theirs, want: both ?? mine, whole: both === null, since: [] });
}
/** @type {HTMLElement | null} */
let offer = null;
function offerMine() {
  // The words themselves are said: whoever wrote them is to see what is about to be gone.
  const [only] = gaveWay.values(), mine = only && !only.whole ? differences(only.left, only.want).map(one => one.now ? words(one.now).replace(/\s+/g, " ").trim() : "").find(Boolean) : "";
  offer = toast(`同一处刚有人改过，留下的是那边的${gaveWay.size > 1 ? `，一共 ${gaveWay.size} 块` : mine ? `。你写的是“${[...mine].slice(0, 30).join("")}”` : ""}`, { label: "用我的", run: () => {
    // What either did on the board since stays, where it can be told apart. What does not is said, and comes back with one press.
    const files = /** @type {Record<string, string>} */ ({}); let all = false, own = false, gone = 0;
    for (const [path, { left, want, whole, since }] of gaveWay) {
      const now = S.files.get(path)?.text;
      if (now === undefined) { gone++; continue; }
      const both = merge(left, want, now), most = both ?? merge(left, want, now, true), made = most ?? want;
      files[path] = made; all ||= whole || most === null;
      // What was written since stands when writing it once more changes nothing.
      own ||= since.some(([was, wrote]) => merge(was, wrote, made) !== made);
    }
    const none = gone === gaveWay.size;
    gaveWay.clear();
    if (none) return void toast("那块画板已经不在了，没有地方放你的");
    if (!commit("用我的", { files })) return;
    const one = lastDone(), lost = `${own ? "你后来改的和" : ""}智能体${all ? "这次" : "在同一处"}改的没有留下`;
    toast(`${all ? "整块" : ""}换回了你${own ? "先前写" : ""}的，${lost}`, { label: "退回来", run: () => takeBack(one) }, 30_000, "mine");
  } }, 60_000, "mine");
}
/** Everything the folder has now, put together with what is here. */
export async function refresh() {
  const now = await net.state();
  // Another run of the service counts from the start.
  if (now.moved) { seq = now.seq; good = -1; readAt.clear(); }
  take({ ...now, files: { ...now.files, ...Object.fromEntries([...S.files].filter(([path, file]) => !now.files[path] && file.hash).map(([path]) => [path, null])) } });
  return now;
}
/** What is chosen inside a board, found again in its new text. Says whether something else is chosen now. @param {Map<string, string>} was the texts before */
function follow(was) {
  const { board, els } = S.sel;
  if (!board || !els.length || S.writing?.board === board) return false;
  const now = els.flatMap(mark => {
    const cut = mark.lastIndexOf("#"), file = cut < 0 ? board : mark.slice(0, cut), before = was.get(file), text = S.files.get(file)?.text;
    if (before === undefined) return [mark];
    const id = text === undefined ? null : refind(before, text, mark.slice(cut + 1));
    return id === null ? [] : [mark.slice(0, cut + 1) + id];
  });
  if (same(now, els)) return false;
  select({ board, els: now }, true);
  return true;
}

/** Taken away here in the moment an agent wrote it anew: it stays away, and what comes back is what the agent wrote. @param {string} path @param {string} text */
function rewritten(path, text) {
  // The last thing done to it here: a making that was undone, else a taking away.
  const last = (/** @type {typeof done} */ list) => [...list].reverse().find(one => one.steps.some(step => step.key === `file:${path}`)), unmade = last(undone), one = unmade ?? last(done);
  const then = unmade ? "after" : "before", step = one?.steps.find(item => item.key === `file:${path}`);
  if (!one || !step || step[unmade ? "before" : "after"] !== undefined || step[then] === text) return;
  step[then] = text;
  toast("你拿掉的那一块，智能体刚好改过", { label: "放回来", run: () => {
    // All that went with it comes back with it, as by the way back, whatever was done since.
    if (!unmade) return takeBack(one);
    if (done.includes(one)) return;
    undone = [...undone.filter(item => item !== one), one]; redo();
  } }, 30_000, "undo");
}

/** What the folder has now, put together with what is not written yet. @param {{ seq?: number, files?: Record<string, { text: string, hash: string, over?: string } | null>, index?: Index, indexHash?: string, trouble?: string[], broken?: boolean }} news */
export function take(news) {
  // Read before the last save here: what it says of that is old.
  if (news.seq !== undefined && news.seq < seq) return void refresh().catch(() => undefined);
  if (!offer?.isConnected) gaveWay.clear();
  let gave = false;
  const changed = /** @type {string[]} */ ([]), kept = /** @type {string[]} */ ([]), was = /** @type {Map<string, string>} */ (new Map());
  for (const [path, theirs] of Object.entries(news.files ?? {})) {
    const mine = S.files.get(path), ours = dirtyFiles.has(path) || sendingFiles.has(path), wait = held.get(path);
    if (theirs === null) {
      if (!mine) continue;
      if (!ours) { S.files.delete(path); changed.push(path); continue; }
      // Taken away here and put back since: this is only word of the taking away.
      if (mine.hash === null || sendingFiles.get(path) === null) { mine.hash = null; mine.base = ""; dirtyFiles.add(path); continue; }
      // Taken away or renamed while it was being changed here: what was done here is not lost with it.
      mine.hash = null; mine.base = ""; dirtyFiles.add(path); kept.push(path);
      continue;
    }
    if (mine?.hash === theirs.hash) continue;
    // Taken away here, and only waiting for the list when they wrote it: it is there anew, as if it had been away already. But when it is the canvas itself that
    // has put a word of the person's back into what they had taken away, it goes, and what is in it stays in a version.
    if (!mine && wait && wait.hash !== "" && wait.hash !== theirs.hash && theirs.over !== wait.hash && !sendingFiles.has(path)) { gone.delete(path); held.delete(path); dirtyFiles.delete(path); dirtyIndex.delete(`boards:${path}`); }
    if (!mine) { if (gone.has(path)) { const had = gone.get(path), anew = had?.hash !== theirs.hash; if (anew) rewritten(path, theirs.text); gone.set(path, { hash: theirs.hash, base: theirs.text, unseen: anew || had?.unseen }); continue; } S.files.set(path, { text: theirs.text, base: theirs.text, hash: theirs.hash }); changed.push(path); continue; }
    readAt.set(path, news.seq ?? 0);
    if (sendingFiles.get(path) === theirs.text) { mine.base = theirs.text; mine.hash = theirs.hash; continue; }
    // What was on its way from here is in it already: they wrote after that, and it is from there that the two go apart.
    const sent = sendingFiles.get(path), base = typeof sent === "string" && merge(mine.base, sent, theirs.text) === theirs.text ? sent : mine.base;
    const had = mine.text, both = !ours && had === mine.base ? theirs.text : merge(base, had, theirs.text);
    if (wait) wait.hash = theirs.hash;
    // No version of it is kept yet, and it would be offered back for a minute only: it gives way when it has been sent, and goes once more if it is on its way.
    if (both === null && wait) { dirtyFiles.add(path); continue; }
    if (both === null) {
      dirtyFiles.delete(path);
      giveWay(path, base, had, theirs.text); gave = true;
    } else if (ours && !sendingFiles.has(path)) dirtyFiles.add(path);
    if ((both ?? theirs.text) !== had) { changed.push(path); was.set(path, had); }
    Object.assign(mine, { text: both ?? theirs.text, base: theirs.text, hash: theirs.hash });
  }
  if (gave) offerMine();
  const lost = follow(was);
  let turned = false, moved = false;
  if (news.index && !news.broken) {
    // The list can be read again: only now it can be told what became of what had waited for it.
    if (stale.size) { emit("theirs"); const waits = [...stale].map(([key, base]) => ({ key, base, mine: pick(S.index, key) })); stale.clear(); moved = true; for (const { key } of waits) lay(S.indexBase, key, pick(news.index, key)); settle(waits, news.index); }
    const base = S.indexBase, next = copy(news.index);
    for (const key of new Set([...dirtyIndex, ...sendingIndex])) {
      const [kind, id] = /^(boards|notes):/.test(key) ? [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)] : [key, ""];
      if (kind === "boards" || kind === "notes") {
        const mine = /** @type {any} */ (S.index[kind])[id];
        const into = /** @type {Record<string, any>} */ (next[kind]), had = /** @type {Record<string, any>} */ (base[kind])[id];
        if (mine === undefined) delete into[id];
        else if (kind === "notes" || S.files.has(id)) into[id] = had && into[id] ? joinEntry(had, mine, into[id]) : copy(mine);
      } else if (key === "order") next.order = joinList(base.order, S.index.order, next.order);
      else if (key === "pages") next.pages = joinList(base.pages, S.index.pages, next.pages, page => page.id);
      else if (S.index[key] === undefined) delete next[key]; else next[key] = copy(S.index[key]);
    }
    for (const path of kept) if (S.index.boards[path]) { next.boards[path] = copy(S.index.boards[path]); dirtyIndex.add(`boards:${path}`); }
    S.indexBase = copy(news.index); S.indexHash = news.indexHash ?? S.indexHash;
    if (!same(next, S.index)) {
      emit("theirs");
      S.index = next; moved = true; turned = setRight();
      select({ boards: [...S.sel.boards].filter(path => S.index.boards[path]), notes: [...S.sel.notes].filter(id => S.index.notes[id]), board: S.sel.board, els: S.sel.board && S.index.boards[S.sel.board] ? S.sel.els : [] }, true);
    }
  }
  if (news.trouble) S.trouble = news.trouble;
  if (news.broken !== undefined) { S.broken = news.broken; if (!S.broken) { good = news.seq ?? seq; for (const one of held.values()) one.ready = true; } sayList(); }
  if (kept.length) toast(`智能体拿掉了 ${kept.join("、")}，你刚改过，先留着`, null, 9000);
  // What was there to be read for a while has been seen: the marks are for what came since.
  if (changed.length) for (const [path, since] of S.looked) if (Date.now() - since > SEEN) { S.looked.delete(path); S.fresh.delete(path); }
  for (const path of changed) if (S.files.has(path)) { if (!S.fresh.has(path)) { const had = was.get(path); if (had === undefined) S.before.delete(path); else S.before.set(path, had); } S.fresh.add(path); } else S.fresh.delete(path);
  if (moved) emit("index");
  if (turned) emit("page");
  if (moved) emit("theirs-in");
  if (changed.length) emit("texts", { files: changed, drawn: false, theirs: true, was });
  if (lost) emit("select");
  if (!running && (dirtyFiles.size || dirtyIndex.size || S.saving)) soon();
}
export async function load() {
  const now = await net.state();
  S.index = now.index; S.indexBase = copy(now.index); S.indexHash = now.indexHash; seq = now.seq; S.name = now.name; S.root = now.root; S.threads = now.threads; S.versions = now.versions; S.trouble = now.trouble; S.broken = now.broken; heldUp = now.broken ? "places" : "";
  S.files = new Map(Object.entries(now.files).map(([path, file]) => [path, { text: /** @type {any} */ (file).text, base: /** @type {any} */ (file).text, hash: /** @type {any} */ (file).hash }]));
  S.page = now.index.pages.some((/** @type {any} */ page) => page.id === (now.index.launch?.page ?? now.page)) ? now.index.launch?.page ?? now.page : undefined;
  return now;
}

// ---------------------------------------------------------------------------------------------------------------------
// What waits, kept by the browser too: the page may be closed by force, or be gone at once

/** Where this page keeps its own. The name is held for as long as the page is there, so that no other takes it for one that was left. */ let shelf = "", keeping = 0, turn = 0, lies = false;
const nowhere = () => undefined;
/** What was taken up while the list could not be read, as it was before the person changed it: what stands in for the list then is made up, and tells nothing. @type {Map<string, any>} */ const stale = new Map();
/** Just as it waits, or not at all: what was taken back since is not to come again. */
export function keepHere() {
  clearTimeout(keeping); keeping = 0;
  if (!shelf) return;
  const files = [...new Set([...dirtyFiles, ...sendingFiles.keys()])].map(path => ({ path, ...S.files.get(path) ?? { ...gone.get(path), text: null } }));
  // The place of a board goes along: the board may have been taken away by the time.
  const index = [...new Set([...dirtyIndex, ...sendingIndex, ...files.map(({ path }) => `boards:${path}`)])].map(key => ({ key, mine: pick(S.index, key), base: stale.has(key) ? stale.get(key) : pick(S.indexBase, key) }));
  const now = ++turn;
  if (files.length || index.length) { lies = true; keep(shelf, { files, index }).catch(() => { if (now === turn) return drop(shelf); }).catch(nowhere); }
  else if (lies) { lies = false; drop(shelf).catch(nowhere); }
}
/** Goes on with what the last page of this canvas could not save. It waits here as it waited there, and is saved in the same way. */
export async function waited() {
  try {
    await openShelf();
    const mine = `${S.root}\0`, own = mine + crypto.randomUUID();
    void navigator.locks.request(own, () => new Promise(() => undefined)).catch(() => { shelf = ""; }); shelf = own;
    // What came while it was opening is kept as well.
    if (S.saving) keepHere();
    for (const name of await names(mine)) {
      if (name === own) continue;
      // A page that is still open has its own; one that is just going has a moment for it.
      if (!await navigator.locks.request(name, { signal: AbortSignal.timeout(300) }, () => true).catch(() => false)) continue;
      // One after the other: they may be of the same board.
      if (S.saving && !await flush()) return;
      const left = await look(name);
      if (Array.isArray(left?.files) && Array.isArray(left.index)) goOn(left);
      keepHere(); await drop(name);
    }
  } catch { /* shown where nothing may be kept */ }
}
/** Puts the page where the other one was, and then takes in what the folder has by now, as if that were news.
 * @param {{ files: Array<{ path: string, text: string | null, base: string, hash: string | null, unseen?: boolean }>, index: Waits }} left */
function goOn({ files, index }) {
  const there = copy(S.index), news = /** @type {Record<string, { text: string, hash: string } | null>} */ ({}), was = new Map();
  for (const { path, text, base, hash, unseen } of files) {
    const now = S.files.get(path);
    if (text !== null) { if (now) was.set(path, now.text); news[path] = now ? { text: now.text, hash: /** @type {string} */ (now.hash) } : null; S.files.set(path, { text, base, hash }); dirtyFiles.add(path); held.set(path, { hash: "", ready: true }); }
    // Taking away is another thing by now, when somebody has written on it since: then it stays, and its place with it.
    else if (now?.hash === hash) { S.files.delete(path); gone.set(path, { hash, base, unseen }); dirtyFiles.add(path); }
  }
  if (!S.broken) settle(index, there);
  else {
    for (const { key, base, mine } of index) {
      if (key.startsWith("boards:") && S.files.has(key.slice(7)) === (mine === undefined)) continue;
      stale.set(key, base); lay(S.index, key, mine); if (!same(mine, base)) dirtyIndex.add(key);
    }
    setRight();
  }
  take({ files: news, index: there, indexHash: S.indexHash, broken: S.broken });
  emit("index"); emit("texts", { files: files.map(({ path }) => path), drawn: false, was });
}
/** What was changed in the index and not saved, with what it was before. @typedef {Array<{ key: string, base?: any, mine?: any }>} Waits */
/** Puts what waited together with what is there by now. Of what both have changed the later stands, and that is not what waited. @param {Waits} waits @param {Index} there */
function settle(waits, there) {
  const lost = /** @type {Waits} */ ([]);
  for (const { key, base, mine } of waits) {
    const now = pick(there, key), board = key.startsWith("boards:"), has = board && S.files.has(key.slice(7)); let stands;
    if (mine === undefined) stands = (board ? has : !same(now, base)) ? now : undefined;
    else if (now === undefined) stands = (board ? has : !same(mine, base)) ? mine : undefined;
    // A new board whose place never got there has been given one meanwhile, by nobody.
    else if (same(now, base) || board && base === undefined) stands = mine;
    // Changed and changed back: that gives way without a word.
    else if (same(mine, base)) stands = now;
    else {
      const both = rejoin(key, base, mine, now); stands = both ?? joinEntry(base, now, mine);
      if (both === null && !same(joinEntry(base, mine, now), stands)) lost.push({ key, base, mine });
    }
    lay(S.index, key, stands);
    // The list may name a board still that is gone: here it has only those there are.
    if (same(stands, pick(S.indexBase, key)) && !(board && !has && mine === undefined)) dirtyIndex.delete(key); else dirtyIndex.add(key);
  }
  offerLeft(lost);
}
/** What gave way and is on offer. */ let left = /** @type {Waits} */ ([]);
/** @type {HTMLElement | null} */ let leftLine = null;
function offerLeft(/** @type {Waits} */ more) {
  if (!more.length) return;
  const lost = left = [...leftLine?.isConnected ? left : [], ...more];
  const wrote = (/** @type {any} */ one) => typeof one === "string" ? one : one?.text ?? "", [said] = lost.filter(({ base, mine }) => wrote(mine) !== wrote(base)).map(({ mine }) => wrote(mine).replace(/\s+/g, " ").trim());
  leftLine = toast(`上次没存上的，有 ${lost.length} 处后来又有人改过，留下的是后来的${said ? `。你写的是“${[...said].slice(0, 30).join("")}”` : ""}`, { label: "用我的", run: () => {
    // A board that is gone does not come back by its place.
    commit("用我的", { index: draft => { for (const { key, base, mine } of lost) { const now = pick(draft, key); if (now !== undefined || !key.startsWith("boards:")) lay(draft, key, now === undefined ? mine : joinEntry(base, mine, now)); } } });
  } }, 600_000, "left");
}
