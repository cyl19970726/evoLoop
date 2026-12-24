import { Worker } from "node:worker_threads";

/** What was in a working directory, ignored files and repositories inside it as well: names, sizes and identities, never content. */
export interface Listed { size: number; ino: number; mode: number; birthtimeMs: number }
export const WALK_LIMITS = { files: 200_000, ms: 900 } as const;

// Plain text, because the source runs both compiled and through a loader that a worker does not have.
const program = `const { parentPort, workerData: { root, files, ms } } = require("node:worker_threads"), { readdirSync, lstatSync } = require("node:fs");
const out = [], until = Date.now() + ms, mac = process.platform === "darwin"; let n = 0;
const go = (dir, prefix) => {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (!prefix && item.name === ".git") continue;
    if (item.isDirectory()) { go(dir + "/" + item.name, prefix + item.name + "/"); continue; }
    if (++n > files || n % 500 === 0 && Date.now() > until) throw new Error("too many files");
    const s = lstatSync(dir + "/" + item.name), path = prefix + item.name;
    out.push(mac ? path.normalize("NFC") : path, s.size, s.ino, s.mode & 0o7777, Math.floor(s.birthtimeMs));
  }
};
let whole = true; try { go(root, ""); } catch { whole = false; }
parentPort.postMessage(whole ? out.join("\\0") : null);`;
/** Beside the main thread: 35,000 files take about a fifth of a second. Null when not everything could be listed; half a list proves nothing. */
export function walk(root: string, limits: { files: number; ms: number } = WALK_LIMITS): Promise<string | null> {
  return new Promise(resolve => {
    const worker = new Worker(program, { eval: true, workerData: { root, ...limits }, env: {}, execArgv: [] });
    const timer = setTimeout(() => void worker.terminate(), limits.ms + 200);
    const done = (text: string | null) => { clearTimeout(timer); resolve(text); };
    worker.once("message", done); worker.once("error", () => done(null)); worker.once("exit", () => done(null));
  });
}
export function parseWalk(text: string): Map<string, Listed> {
  const out = new Map<string, Listed>(), all = text ? text.split("\0") : [];
  for (let i = 0; i + 4 < all.length; i += 5) out.set(all[i]!, { size: Number(all[i + 1]), ino: Number(all[i + 2]), mode: Number(all[i + 3]), birthtimeMs: Number(all[i + 4]) });
  return out;
}
