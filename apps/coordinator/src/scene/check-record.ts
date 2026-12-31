import { isAbsolute, relative, resolve } from "node:path";
import type { CheckIn } from "./checks.js";

/** One check, and the directory it ran in; if not `whole`, only how that path ends is known. */
export interface CheckKey { name: string; dir: string; whole: boolean }
/** A check that did not pass, or of which it is not known, and what of it has to pass before it is settled. */
export interface OpenCheck { command: string; passed: false | null; ran: CheckKey[] }
/** A line that ended. `passed`: how the whole line came out — false when any check in it failed, null when any is not known, true when all passed. `ran`:
 * its checks that the exit code spoke for. `others`: those it said nothing of; `passed` on one is what else is known of it (a tally in the output settles one). */
export interface CheckRun { command: string; passed: boolean | null; ran: (CheckKey & { passed?: boolean | null })[]; others: (CheckKey & { passed?: boolean | null })[] }

/** More than anybody runs on one and the same code; the oldest go first. */
const MOST = 100;
const ends = (path: string, end: string) => !end || path === end || path.endsWith(`/${end}`);
/** Of two that are not both known whole: that they may be one and the same directory. */
const same = (a: CheckKey, b: CheckKey) => a.name === b.name && (a.whole && b.whole ? a.dir === b.dir : !b.whole && ends(a.dir, b.dir) || !a.whole && ends(b.dir, a.dir));
/**
 * A check of a line that began in `cwd`, null when that is not known. `real`: a path without its second names, null where there is none. One that `passed`
 * ran there, though the directory is gone by now (a working tree made only to compare with); any other may never have got there.
 */
export async function placed({ name, to, sure }: CheckIn, cwd: string | null, passed: boolean, real: (path: string) => Promise<string | null>): Promise<CheckKey> {
  if (!sure || cwd === null && !isAbsolute(to)) return { name, whole: false, dir: to.replace(/^(?:\.\.(?:\/|$))+/, "") };
  const path = resolve(cwd ?? "/", to), dir = await real(path) ?? (passed ? path : null); return { name, whole: dir !== null, dir: dir ?? "" };
}
/** The files a working tree is made of, without those Git is told to leave alone. */
export interface Files { root: string; /** Which of these paths, from its root, are files or directories of it. */ has(paths: string[]): Promise<Set<string>>; /** What stands in a directory of the disk. */ names(dir: string): Promise<string[]>; /** A path without its second names, null where there is none. */ real(path: string): Promise<string | null> }
const tails = (path: string) => { const parts = path.split("/").filter(Boolean); return parts.slice(1).map((_, n) => parts.slice(n + 1).join("/")); };
/**
 * Whether a check looked at a copy of the code and not at the code: `git archive HEAD | tar -x -C .local/before`, to see whether a test failed before as well.
 * What it was given is no file of the tree, but ends like one that is; or it was given nothing, and ran in a directory that is none of the tree and has in it
 * what the tree has. A script written beside the code to try it out is no such copy.
 */
export async function ofCopy({ dir, whole }: CheckKey, aims: readonly string[], { root, has, names, real }: Files): Promise<boolean> {
  const below = (path: string) => { const way = relative(root, path); return way === ".." || way.startsWith("../") ? null : way; };
  const given = await Promise.all(aims.slice(0, 50).map(async aim => { const at = resolve(whole ? dir : root, aim), path = await real(at) ?? at; return { path, own: below(path) }; }));
  const known = await has([...new Set(given.flatMap(({ path, own }) => [...own ? [own] : [], ...tails(own ?? path)]))]);
  if (given.some(({ own }) => own === "" || own !== null && known.has(own))) return false;
  if (given.some(({ path, own }) => tails(own ?? path).some(tail => tail.includes("/") && known.has(tail)))) return true;
  const here = whole ? below(dir) : null;
  if (given.length || !here || (await has([here])).size) return false;
  return (await has([...tails(here), ...(await names(dir)).slice(0, 500)])).size > 0;
}
const without = (open: OpenCheck[], gone: CheckKey[], from: (check: OpenCheck) => boolean = () => true): OpenCheck[] =>
  open.flatMap(check => { const ran = from(check) ? check.ran.filter(one => !gone.some(other => same(one, other))) : check.ran; return ran.length ? [{ ...check, ran }] : []; });

/**
 * What is said of the checks that ran on one and the same code, once another line has ended. One that did not pass is said until it has run again itself
 * and passed: `npm run build` that passes says nothing of the `npm test` before it. What is known to have failed is said before what is not known.
 */
export function withCheck(before: OpenCheck[], run: CheckRun): { command: string; passed: boolean | null; open: OpenCheck[] } {
  let open = before;
  const add = (command: string, passed: false | null, ran: CheckKey[]) => { open = [...without(open, ran, check => passed === false || check.passed === null), { command, passed, ran }]; };
  // Of those the exit code said nothing of, one settled otherwise (a tally in its output) clears the open one of the same name; the rest stay open under theirs.
  for (const other of run.others) if (other.passed === true) open = without(open, [other]); else add(other.name, other.passed === false ? false : null, [other]);
  // What the code spoke for: those known to have passed clear the open ones; of the rest which failed is not told apart, and they are named together.
  const kept = run.ran.filter(one => one.passed !== true);
  open = without(open, run.ran.filter(one => one.passed === true));
  if (kept.length) add(run.command, run.passed === false || kept.some(one => one.passed === false) ? false : null, kept);
  open = open.slice(-MOST);
  const said = open.findLast(check => check.passed === false) ?? open.at(-1);
  return { command: said?.command ?? run.command, passed: said ? said.passed : true, open };
}
