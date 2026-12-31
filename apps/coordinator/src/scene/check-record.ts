import { dirname, isAbsolute, join, resolve } from "node:path";
import { coversNodeFileTest, type CheckIn, type Given } from "./checks.js";

/** One check, and the directory it ran in; if not `whole`, only how that path ends is known. */
export interface CheckKey { name: string; dir: string; whole: boolean; nodeFile?: CheckIn["nodeFile"]; nodeEnvironment?: string }
/** A check that did not pass, or of which it is not known, and what of it has to pass before it is settled. */
export interface OpenCheck { command: string; passed: false | null; ran: CheckKey[] }
/** A line that ended. `passed`: how the whole line came out — false when any check in it failed, null when any is not known, true when all passed. `ran`:
 * its checks that the exit code spoke for. `others`: those it said nothing of; `passed` on one is what else is known of it (a tally in the output settles one). */
export interface CheckRun { command: string; passed: boolean | null; ran: (CheckKey & { passed?: boolean | null })[]; others: (CheckKey & { passed?: boolean | null })[] }

/** More than anybody runs on one and the same code; the oldest go first. */
const MOST = 100;
const ends = (path: string, end: string) => !end || path === end || path.endsWith(`/${end}`);
const knownNodeFile = ({ nodeFile }: CheckKey) => nodeFile === "whole" || nodeFile === "filtered";
/** Of two that are not both known whole: that they may be one and the same directory. */
export function sameCheck(a: CheckKey, b: CheckKey): boolean {
  if (a.name !== b.name || knownNodeFile(a) && knownNodeFile(b) && a.nodeEnvironment !== b.nodeEnvironment) return false;
  return a.whole && b.whole ? a.dir === b.dir : !b.whole && ends(a.dir, b.dir) || !a.whole && ends(b.dir, a.dir);
}
/**
 * A check of a line that began in `cwd`, null when that is not known. `real`: a path without its second names, null where there is none. One that `passed`
 * ran there, though the directory is gone by now (a working tree made only to compare with); any other may never have got there.
 */
export async function placed({ name, to, sure, nodeFile, nodeEnvironment }: CheckIn, cwd: string | null, passed: boolean, real: (path: string) => Promise<string | null>): Promise<CheckKey> {
  const node = { ...(nodeFile && { nodeFile }), ...(nodeEnvironment && { nodeEnvironment }) };
  if (!sure || cwd === null && !isAbsolute(to)) return { name, whole: false, dir: to.replace(/^(?:\.\.(?:\/|$))+/, ""), ...node };
  const path = resolve(cwd ?? "/", to), dir = await real(path) ?? (passed ? path : null);
  return { name, whole: dir !== null, dir: dir ?? "", ...node };
}
const under = (path: string, dirs: readonly string[]) => dirs.some(dir => path === dir || path.startsWith(`${dir}/`));
/**
 * Whether a check looked only at one of `copies`, where the Session put another state of the code to see how that does, and not at the code: every file or
 * directory it was given is in there, or it was given none and ran in there, on a package of its own. Whenever that is not sure it did look at the code: a
 * failure left out is worse than one too many. `roots`: where the code is.
 */
export async function onlyIn(copies: readonly string[], { dir, whole }: CheckKey, given: readonly Given[] | null, roots: readonly string[], real: (path: string) => Promise<string | null>): Promise<boolean> {
  if (!copies.length || !whole || !given || given.length > 200) return false;
  let found = false;
  for (const { path: word, as } of given) {
    if (word.length > 4096) { if (as === "perhaps") continue; return false; }
    // Up to where a pattern begins.
    const odd = word.search(/[*?[]/), path = resolve(dir, odd < 0 ? word : word.slice(0, word.lastIndexOf("/", odd) + 1)), there = await real(path);
    if (under(there ?? path, copies)) found ||= as === "aimed" && word.includes("/");
    else if (as === "perhaps") { if (there !== null && under(there, roots) && !there.includes("/node_modules/") && !there.endsWith("/node_modules")) return false; } else if (there !== null || word.includes("/")) return false;
  }
  if (found || !under(dir, copies)) return found;
  // Without one there, npm goes on to the one above: that of the code.
  for (let at = dir; under(at, copies); at = dirname(at)) if (await real(join(at, "package.json")) !== null) return true;
  return false;
}
function without(open: OpenCheck[], gone: CheckKey[], matches: (one: CheckKey, other: CheckKey, check: OpenCheck) => boolean): OpenCheck[] {
  return open.flatMap(check => {
    const ran = check.ran.filter(one => !gone.some(other => matches(one, other, check)));
    return ran.length ? [{ ...check, ran }] : [];
  });
}

/**
 * What is said of the checks that ran on one and the same code, once another line has ended. Passing a Node test file can also settle a failed selection
 * in that file. What is known to have failed is said before what is not known.
 */
export function withCheck(before: OpenCheck[], run: CheckRun): { command: string; passed: boolean | null; open: OpenCheck[] } {
  let open = before;
  const add = (command: string, passed: false | null, ran: CheckKey[]) => {
    open = [...without(open, ran, (one, other, check) => (passed === false || check.passed === null) && sameCheck(one, other)), { command, passed, ran }];
  };
  const clear = (gone: CheckKey[]) => {
    open = without(open, gone, (one, other, check) => sameCheck(one, other) ||
      check.passed === false && other.nodeFile === "whole" && one.nodeFile === "filtered" && one.nodeEnvironment === other.nodeEnvironment &&
      other.whole && one.whole && one.dir === other.dir && coversNodeFileTest(other.name, one.name, one.dir));
  };
  // Of those the exit code said nothing of, one settled otherwise (a tally in its output) can clear an open check.
  for (const other of run.others) if (other.passed === true) clear([other]); else add(other.name, other.passed === false ? false : null, [other]);
  // What the code spoke for: those known to have passed clear the open ones; of the rest which failed is not told apart, and they are named together.
  const kept = run.ran.filter(one => one.passed !== true);
  clear(run.ran.filter(one => one.passed === true));
  if (kept.length) add(run.command, run.passed === false || kept.some(one => one.passed === false) ? false : null, kept);
  open = open.slice(-MOST);
  const said = open.findLast(check => check.passed === false) ?? open.at(-1);
  return { command: said?.command ?? run.command, passed: said ? said.passed : true, open };
}
