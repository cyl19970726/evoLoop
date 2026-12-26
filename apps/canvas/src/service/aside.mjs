// One file put where another is. The canvas's own programs wait for each other by its lock; an agent that writes files by itself knows nothing of that and
// may write at any moment, also between this program's reading and its writing. So what stands there is first moved aside, whatever it is by then, and
// looked at where nobody else puts one over it. Only when it is what was read does the new one take the place. Otherwise it goes back, and whoever
// wanted to write reads it and begins again.
//
// `.canvas/aside/<when>-<id>/` is one such change: `about.json` says of which file, `old` is what stood there, `new` what is to come. While `new` is in it the
// change is not over, and at its place there may be nothing for a moment. `old` stays for some seconds after: a program that had the file open from before
// writes into that one, and what it writes there is looked for too.
import { randomUUID } from "node:crypto";
import { constants, copyFileSync, existsSync, linkSync, readFileSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SIDE } from "../board/format.mjs";
import { hash } from "./files.mjs";

/** `was` and `now` by their hash, null where there was nothing or is to be nothing. `begun`: moved aside, and the change is not over. @typedef {{ dir: string, at: number, path: string, was: string | null, now: string | null, begun: boolean }} Change */

/** So long after its change `old` may still be written to. */
export const KEPT = 10_000;
const parts = (/** @type {string} */ dir) => ({ about: join(dir, "about.json"), old: join(dir, "old"), next: join(dir, "new") });

/** Gives a file a place where there is none; false when there is one. By a second name, so that who has it open goes on writing into it there. @param {string} from @param {string} to @returns {"same" | "copy" | false} */
export function place(from, to) {
  const none = (/** @type {any} */ error) => { if (error.code === "EEXIST") return /** @type {const} */ (false); throw error; };
  try { linkSync(from, to); return "same"; } catch (error) { if (/** @type {any} */ (error).code === "EEXIST" || !existsSync(from)) return none(error); }
  // Some drives know no second names.
  try { copyFileSync(from, to, constants.COPYFILE_EXCL); return "copy"; } catch (error) { return none(error); }
}

/** The changes of a canvas that are under way or were made a moment ago, the oldest first. @param {string} root @returns {Change[]} */
export function changes(root) {
  let names = /** @type {string[]} */ ([]); try { names = readdirSync(join(root, SIDE, "aside")).sort(); } catch { return []; }
  return names.flatMap(name => {
    const dir = join(root, SIDE, "aside", name), { about, old, next } = parts(dir);
    try { return [{ dir, at: parseInt(name, 10), ...JSON.parse(readFileSync(about, "utf8")), begun: existsSync(next) && existsSync(old) }]; } catch { return []; }
  });
}
/** Whether a file stands there; one that is just being changed does. @param {string} root @param {string} path */
export const stands = (root, path) => existsSync(join(root, path)) || changes(root).some(one => one.path === path && one.begun) || existsSync(join(root, path));

/**
 * Puts `next` where `was` stands (null: nothing); null as `next` takes it away. False, and nothing is changed, when something else stands there by now.
 * Runs under the lock. @param {string} root @param {string} path @param {string | Buffer | null} was @param {string | Buffer | { file: string } | null} next
 */
export async function put(root, path, was, next) {
  const at = join(root, path), full = await realpath(at).catch(() => at);
  if (was === null && next === null) return !existsSync(full);
  const dir = join(root, SIDE, "aside", `${Date.now()}-${randomUUID().slice(0, 8)}`), { about, old, next: to } = parts(dir);
  if (next !== null) await mkdir(dirname(full), { recursive: true });
  await mkdir(dir, { recursive: true });
  let over = false, back = /** @type {ReturnType<typeof place>} */ (false);
  try {
    const given = next !== null && typeof next === "object" && "file" in next ? next.file : null;
    await writeFile(about, JSON.stringify({ path, was: was === null ? null : hash(was), now: next === null ? null : hash(given ? readFileSync(given) : /** @type {string | Buffer} */ (next)) }));
    if (given) place(given, to); else await writeFile(to, /** @type {string | Buffer | null} */ (next) ?? "");
    // From here to the end of the change nothing is waited for: at its place there is no file meanwhile.
    if (was !== null) {
      try { renameSync(full, old); } catch (error) { if (/** @type {any} */ (error).code === "ENOENT") return false; throw error; }
      const had = readFileSync(old);
      if (typeof was === "string" ? had.toString("utf8") !== was : !had.equals(was)) { back = place(old, full); unlinkSync(to); return false; }
    }
    over = next === null || !!place(to, full); unlinkSync(to);
    return over;
  } finally {
    // What was broken off with nothing at its place is put right by the next one here. What stands at its place again is not kept twice.
    if (back === "same" || !existsSync(old)) await rm(dir, { recursive: true, force: true });
  }
}
