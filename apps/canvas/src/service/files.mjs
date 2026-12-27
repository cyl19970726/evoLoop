// Files, whole or not at all.
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, sep } from "node:path";

export const hash = (/** @type {string | Buffer} */ text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
/** Null where there is none, also where its folder is a file by now. */
export const readBytes = async (/** @type {string} */ path) => readFile(path).catch(error => { if (/^ENO(ENT|TDIR)$/.test(error.code)) return null; throw error; });
/** Whether a path, there already or not, lies in this folder: by where its links lead. @param {string} root as it is really called @param {string} full */
export function within(root, full) {
  let up = full, real = "";
  // By what of it there is. Asked in one go: a file may be taken away between two questions.
  while (!real) try { real = realpathSync(up); } catch { up = dirname(up); }
  return real === root || real.startsWith(root + sep);
}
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
