import { Worker } from "node:worker_threads";

/** What was in a working directory, ignored files and repositories inside it as well: names, sizes and identities, never content. */
export interface Listed { size: number; ino: number; mode: number; birthtimeMs: number }
/** A directory this service can neither read nor pass through, and what it looked like: as long as that is so, nothing came out of it. */
export interface Closed { path: string; ino: number; ctimeMs: number }
/** Why the list is not whole. `dir`: the directory that cannot be read, or the one with the most files. */
export interface Unlisted { why: "many" | "slow" | "closed" | "opened" | "failed"; dir: string; limit?: number }
export interface Walk { text: string | null; closed: Closed[]; unlisted: Unlisted | null }
export const WALK_LIMITS = { files: 200_000, ms: 900 };

// Plain text, because the source runs both compiled and through a loader that a worker does not have.
const program = `const { parentPort, workerData: { root, files, ms } } = require("node:worker_threads"), { accessSync, constants, readdirSync, lstatSync } = require("node:fs");
const out = [], closed = [], until = Date.now() + ms, mac = process.platform === "darwin", name = path => mac ? path.normalize("NFC") : path; let n = 0;
const may = (dir, what) => { try { accessSync(dir, what); return true; } catch (error) { if (error.code === "ENOENT") throw error; return false; } };
const stop = (why, dir) => Object.assign(new Error(why), { stop: { why, dir } });
const go = (dir, prefix) => {
  if (prefix && !may(dir, constants.R_OK | constants.X_OK)) {
    // Whoever may pass through reaches a file in there by its name, and may have taken it out.
    if (may(dir, constants.X_OK)) throw stop("closed", prefix);
    const s = lstatSync(dir); closed.push({ path: name(prefix.slice(0, -1)), ino: s.ino, ctimeMs: s.ctimeMs }); return;
  }
  let items; try { items = readdirSync(dir, { withFileTypes: true }); } catch (error) { throw error.code === "ENOENT" ? error : stop("closed", prefix); }
  for (const item of items) {
    if (!prefix && item.name === ".git") continue;
    if (item.isDirectory()) { go(dir + "/" + item.name, prefix + item.name + "/"); continue; }
    if (++n > files) throw stop("many", null);
    if (n % 500 === 0 && Date.now() > until) throw stop("slow", null);
    const s = lstatSync(dir + "/" + item.name);
    out.push(name(prefix + item.name), s.size, s.ino, s.mode & 0o7777, Math.floor(s.birthtimeMs));
  }
};
/** Down from the top, each time into the directory with the most files, while it has more than half of all. */
const most = () => {
  let at = "";
  for (;;) {
    const by = new Map();
    for (let i = 0; i < out.length; i += 5) if (out[i].startsWith(at)) { const end = out[i].indexOf("/", at.length); if (end > 0) { const dir = out[i].slice(0, end + 1); by.set(dir, (by.get(dir) || 0) + 1); } }
    const [dir, count] = [...by].sort((a, b) => b[1] - a[1])[0] || ["", 0];
    if (!count || at && count * 10 <= out.length) return at;
    at = dir;
  }
};
let unlisted = null;
try { go(root, ""); } catch (error) { unlisted = error.stop || { why: "failed", dir: "" }; unlisted.dir = name((unlisted.dir === null ? most() : unlisted.dir).replace(/\\/$/, "")); }
if (unlisted && unlisted.why === "many") unlisted.limit = files;
parentPort.postMessage({ text: unlisted ? null : out.join("\\0"), closed, unlisted });`;
/** Beside the main thread: 35,000 files take about a fifth of a second. No text when not everything could be listed; half a list proves nothing. */
export function walk(root: string, limits: { files: number; ms: number } = WALK_LIMITS): Promise<Walk> {
  return new Promise(resolve => {
    const worker = new Worker(program, { eval: true, workerData: { root, ...limits }, env: {}, execArgv: [] }), none = (why: "slow" | "failed"): Walk => ({ text: null, closed: [], unlisted: { why, dir: "" } });
    let late = false; const timer = setTimeout(() => { late = true; void worker.terminate(); }, limits.ms + 200);
    const done = (found: Walk) => { clearTimeout(timer); resolve(found); };
    worker.once("message", done); worker.once("error", () => done(none("failed"))); worker.once("exit", () => done(none(late ? "slow" : "failed")));
  });
}
/** For the owner to read: why nothing new can be undone, and whether another Turn would be any better. */
export function unlistedWords({ why, dir, limit }: Unlisted): string {
  const always = "分不清哪些是新建的，新加和改过的文件都留着。不处理的话每一轮都会这样", most = dir ? `，最多的在 ${dir}` : "";
  if (why === "many") return `开轮前目录里的文件超过 ${limit! % 10_000 ? limit : `${limit! / 10_000} 万`} 个${most}，记不全，${always}`;
  if (why === "slow") return `开轮前目录里的文件太多，来不及记全${most}，分不清哪些是新建的，新加和改过的文件都留着。文件不减少，多半每一轮都会这样`;
  if (why === "closed") return `开轮前读不了目录 ${dir || "（最上面一层）"}，${always}`;
  if (why === "opened") return `开轮前读不了目录 ${dir}，后来它又变过，里面的文件可能搬了出来，分不清哪些是新建的，新加和改过的文件都留着`;
  return "开轮时没能记下目录里原来有哪些文件，分不清哪些是新建的，新加和改过的文件都留着";
}
export function parseWalk(text: string): Map<string, Listed> {
  const out = new Map<string, Listed>(), all = text ? text.split("\0") : [];
  for (let i = 0; i + 4 < all.length; i += 5) out.set(all[i]!, { size: Number(all[i + 1]), ino: Number(all[i + 2]), mode: Number(all[i + 3]), birthtimeMs: Number(all[i + 4]) });
  return out;
}
