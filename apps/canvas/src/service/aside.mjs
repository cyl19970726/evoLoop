// One file put where another is. The canvas's own programs wait for each other by its lock; an agent that writes files by itself knows nothing of that and
// may write at any moment, also between this program's reading and its writing. So what stands there is first moved aside, whatever it is by then, and
// looked at where nobody else puts one over it. Only when it is what was read does the new one take the place. Otherwise it goes back, and whoever
// wanted to write reads it and begins again.
//
// `.canvas/aside/<when>-<id>/` is one such change. `about.json` says of which file, `old` is what stood there, `new` what is to come. While both are
// there the change is not over, and at its place there may be nothing for a moment. Then `old` stays for some minutes: a program that had the file open
// from before writes into that one, and what it writes there is looked for too. `about.json` alone stays some seconds: who looked just then and saw
// nothing knows by it that it has to look again.
//
// A canvas may come from somebody else, and so may what lies there: only its own names count, and no link does.
import { randomUUID } from "node:crypto";
import { constants, copyFileSync, existsSync, linkSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SIDE, safePath } from "../board/format.mjs";
import { CanvasError, hash, lies, linkIn, linked, plain } from "./files.mjs";

/** `was` and `now` by their hash, null where there was nothing or is to be nothing. `path` is "" where it cannot be told. `hand`: made for the person, by the page's save or by putting theirs back. `stamp`: size and time of what was moved aside. `state`: which of its files are there. `begun`: moved aside, and the change is not over. @typedef {{ dir: string, at: number, path: string, was: string | null, now: string | null, hand: boolean, stamp: string, state: string, begun: boolean }} Change */

/** So long after its change a file that was moved aside is still looked at. One comes with every pause in somebody's typing: so many, and so many bytes. */
export const KEPT = 600_000, MANY = 100, ROOM = 20_000_000;
/** So long who has just looked may need to know that something was changed. */
export const SEEN = 10_000;
const stampOf = (/** @type {string} */ file) => { const is = statSync(file, { throwIfNoEntry: false }); return is ? `${is.size} ${is.mtimeMs}` : ""; };
/** Whether nobody has written into it since it was moved aside: its time is as it was, and is not that of the moving itself. @param {Change} one */
export const untouched = one => !!one.stamp && one.stamp === stampOf(join(one.dir, "old")) && one.at - Number(one.stamp.split(" ")[1]) > 100;
const parts = (/** @type {string} */ dir) => ({ about: join(dir, "about.json"), old: join(dir, "old"), next: join(dir, "new") });
const isText = (/** @type {Buffer} */ had, /** @type {string | Buffer} */ was) => typeof was === "string" ? had.toString("utf8") === was : had.equals(was);

const NAME = /^\d{13}-[0-9a-f]{8}$/, isPlain = (/** @type {string} */ path) => !!lies(path)?.isFile();
/** Gives a file a place where there is none; false when there is one. By a second name, so that who has it open goes on writing into it there. @param {string} from @param {string} to @returns {"same" | "copy" | false} */
export function place(from, to) {
  const none = (/** @type {any} */ error) => { if (error.code === "EEXIST") return /** @type {const} */ (false); throw error; };
  if (!isPlain(from)) throw Object.assign(new Error(`${from} is not a plain file`), { code: "ENOENT" });
  try { linkSync(from, to); return "same"; } catch (error) { if (/** @type {any} */ (error).code === "EEXIST" || !existsSync(from)) return none(error); }
  // Some drives know no second names.
  try { copyFileSync(from, to, constants.COPYFILE_EXCL); return "copy"; } catch (error) { return none(error); }
}

/** The changes of a canvas that are under way or were made a moment ago, the oldest first. @param {string} root @returns {Change[]} */
export function changes(root) {
  const all = plain(root, `${SIDE}/aside`); let items = /** @type {import("node:fs").Dirent[]} */ ([]); try { items = readdirSync(all, { withFileTypes: true }).filter(item => NAME.test(item.name)); } catch { return []; }
  const own = (/** @type {import("node:fs").Dirent | import("node:fs").Stats | undefined} */ is, /** @type {string} */ name) => { if (is?.isSymbolicLink()) throw linked(`${SIDE}/aside/${name}`); return is; };
  return items.filter(item => own(item, item.name)?.isDirectory()).map(item => item.name).sort().map(name => {
    const dir = join(all, name), { about } = parts(dir), [old, next] = ["old", "new", "about.json"].map(file => own(lies(join(dir, file)), `${name}/${file}`)?.isFile() ? "1" : "0"), state = old + next;
    let said = /** @type {any} */ (null); try { said = JSON.parse(readFileSync(about, "utf8")); } catch { /* It is just being written, or never was. */ }
    const { path, was = null, now = null, hand, stamp } = said ?? {};
    return { dir, at: parseInt(name, 10) || 0, path: safePath(path) ? path : "", was, now, hand: hand === true, stamp: String(stamp ?? ""), state, begun: state === "11" };
  });
}
/** Those whose time is over, or for whom there is no room. @param {Change[]} all @returns {Set<Change>} */
export function past(all) {
  const out = /** @type {Set<Change>} */ (new Set()); let many = 0, room = 0;
  for (const one of all.toReversed()) { const age = Date.now() - one.at, none = one.state === "00"; if (!none) { many++; room += parseInt(one.stamp, 10) || 0; } if (age > KEPT || age > SEEN && (none || many > MANY || room > ROOM)) out.add(one); }
  return out;
}
/** Whether a file stands there; one that is just being changed does. @param {string} root @param {string} path */
export function stands(root, path) {
  // Asked of folders that are perhaps no canvas at all: what is wrong in one is said when it is opened.
  const held = () => { try { return changes(root); } catch { return []; } };
  for (let i = 0; i < 4; i++) { if (lies(join(root, path))) return true; const all = held().filter(one => one.path === path); if (!all.length) return false; if (all.some(one => one.begun)) return true; }
  return false;
}
/** That `at` is the last of an unbroken row of changes from this one on, each made for the person: neither an agent nor a command has written the file in between. @param {Change[]} all @param {Change} one @param {string} at its hash */
export function onlyHand(all, one, at) {
  let { now, hand } = one; for (const two of all.slice(all.indexOf(one) + 1)) if (two.path === one.path) { hand &&= two.hand && two.was === now; now = two.now; }
  return hand && now === at;
}
/** Whether what stands there is only the beginning of what was to be put there: a program was ended while it copied. Where a file can have two names that does not happen, and it is somebody's own. @param {Change} one @param {Buffer} stands */
export function half(one, stands) {
  const { old, next } = parts(one.dir), twin = join(one.dir, "twin"); try { linkSync(old, twin); unlinkSync(twin); return false; } catch { /* None here. */ }
  return [old, next].map(file => readFileSync(file)).some(whole => stands.length < whole.length && whole.subarray(0, stands.length).equals(stands));
}

/**
 * Puts `next` where `was` stands (null: nothing); null as `next` takes it away. False, and nothing is changed, when something else stands there by now.
 * Runs under the lock; `Folder.put` has seen that no part of the path is a link, and it is seen again right before a file is moved or put. @param {string} root @param {string} path @param {string | Buffer | null} was @param {string | Buffer | { file: string } | null} next @param {boolean} [hand] for the person
 */
export async function put(root, path, was, next, hand = false) {
  const full = join(root, path);
  if (was === null && next === null) return !existsSync(full);
  const dir = plain(root, `${SIDE}/aside/${Date.now()}-${randomUUID().slice(0, 8)}`), { about, old, next: to } = parts(dir), given = next !== null && typeof next === "object" && "file" in next ? next.file : null;
  const say = (/** @type {string | Buffer | null} */ was, stamp = stampOf(full)) => JSON.stringify({ path, hand, stamp, was: was === null ? null : hash(was), now: next === null ? null : hash(given ? readFileSync(given) : /** @type {string | Buffer} */ (next)) });
  if (next !== null) await mkdir(dirname(full), { recursive: true });
  await mkdir(dir, { recursive: true });
  let moved = false;
  try {
    await writeFile(about, say(was)); if (given) place(given, to); else await writeFile(to, /** @type {string | Buffer | null} */ (next) ?? "");
    // From here to the end of the change nothing is waited for: at its place there is no file meanwhile.
    if (was !== null) {
      plain(root, path); try { renameSync(full, old); moved = true; } catch (error) {
        const { code } = /** @type {any} */ (error); if (code === "ENOENT") return false;
        throw code === "EXDEV" ? new CanvasError(`${SIDE} 在另一块盘上，${path} 没有存，原来的没动。让它和画布在同一块盘上`, "DRIVE") : error;
      }
      // Made one in this very moment: it goes back as it is.
      if (!isPlain(old)) throw linked(path);
      const had = readFileSync(old);
      if (!isText(had, was)) {
        // Known from here on: only what is written into it later is news. `new` goes first: it never looks again as it did before anything was moved.
        plain(root, path); const back = place(old, full); writeFileSync(about, say(had, stampOf(old)));
        unlinkSync(to); if (back === "same") unlinkSync(old); return false;
      }
    }
    plain(root, path); const over = next === null || !!place(to, full); unlinkSync(to);
    return over;
  } catch (error) {
    // Its folder has become a link: nothing goes through it, also not what stood there. It stays here as a change that is not over, and is kept and said.
    if (moved && linkIn(root, path)) throw error;
    // Whatever went wrong, it is not to be that nothing stands there. A new name takes no room on a full drive.
    if (moved && !existsSync(full)) { try { if (place(old, full) === "same") unlinkSync(old); } catch { if (!existsSync(full)) renameSync(old, full); } }
    rmSync(to, { force: true });
    throw error;
  } finally { if (!moved) await rm(dir, { recursive: true, force: true }); }
}
