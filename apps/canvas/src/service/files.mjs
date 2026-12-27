// Files, whole or not at all.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const hash = (/** @type {string | Buffer} */ text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
/** Null where there is none, also where its folder is a file by now. */
export const readBytes = async (/** @type {string} */ path) => readFile(path).catch(error => { if (/^ENO(ENT|TDIR)$/.test(error.code)) return null; throw error; });
export class CanvasError extends Error { constructor(/** @type {string} */ message, /** @type {string} */ code = "BAD") { super(message); this.code = code; } }

// A canvas holds plain files and plain folders. A link in it leads anywhere, and the canvas may come from somebody else: it is not read, not written and
// not taken away, and the person is told which one it is. The folder the canvas lies in may be a link itself. Every path below it goes through `plain`.
export const LINK = "这是个链接，画布里只认普通文件和普通文件夹。要改请改它指的那份";
export const linked = (/** @type {string} */ path) => new CanvasError(`${path}：${LINK}`, "LINK");
/** What lies there, a link as a link; nothing also where its folder is a file by now. */
export const lies = (/** @type {string} */ path) => { try { return lstatSync(path, { throwIfNoEntry: false }); } catch (error) { if (/** @type {any} */ (error).code === "ENOTDIR") return undefined; throw error; } };
/** The first part of this path that is a link. @param {string} root as it is really called @param {string} path @returns {string | null} */
export function linkIn(root, path) {
  let up = "";
  for (const part of path.split("/")) { up = up ? `${up}/${part}` : part; const is = lies(join(root, up)); if (is?.isSymbolicLink()) return up; if (!is) return null; }
  return null;
}
/** Where a path of the canvas is on disk. @param {string} root @param {string} path */
export function plain(root, path) { const link = linkIn(root, path); if (link) throw linked(link); return join(root, path); }
export const readText = async (/** @type {string} */ path) => (await readBytes(path))?.toString("utf8") ?? null;
/** A file that was written this lately may still be being written. */
const SETTLES = 120;
/** A text once nobody is writing it any more. @param {string} path */
export async function atRest(path) {
  // A file's time is finer than the clock's: one of this very moment may seem to be a little ahead of it. One far ahead is of another machine.
  for (let i = 0; i < 20; i++) { const age = await stat(path).then(is => Date.now() - is.mtimeMs, () => SETTLES); if (age >= SETTLES || age < -SETTLES) break; await new Promise(done => setTimeout(done, SETTLES - age + 5)); }
  const text = await readText(path);
  // Some take a file away and write it anew: gone is what is still gone a moment later.
  if (text === null) { await new Promise(done => setTimeout(done, SETTLES)); return readText(path); }
  return text;
}
/** For a file no agent writes. A board or the index is put where the one that was read stands: `Folder.put`. */
export async function writeWhole(/** @type {string} */ path, /** @type {string | Buffer} */ body) {
  await mkdir(dirname(path), { recursive: true });
  const beside = `${path}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  try { await writeFile(beside, body); await rename(beside, path); } catch (error) { await rm(beside, { force: true }); throw error; }
}
export const parsed = (/** @type {string | null} */ text, /** @type {any} */ other) => { if (text === null) return other; try { return JSON.parse(text); } catch { return other; } };
