import { isAbsolute, resolve } from "node:path";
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
