/** One check, and the directory it ran in below the working tree (as `../other` when outside it); null when that is not known. */
export interface CheckKey { name: string; dir: string | null }
/** A check that did not pass, or of which it is not known, and what of it has to pass before it is settled. */
export interface OpenCheck { command: string; passed: false | null; ran: CheckKey[] }
/** A line that ended. `ran`: its checks that came out as `passed` says. `others`: those of which its exit code tells nothing. */
export interface CheckRun { command: string; passed: boolean | null; ran: CheckKey[]; others: CheckKey[] }

/** More than anybody runs on one and the same code; the oldest go first. */
const MOST = 100;
const same = (a: CheckKey, b: CheckKey) => a.name === b.name && (a.dir === null || b.dir === null || a.dir === b.dir);
const without = (open: OpenCheck[], gone: CheckKey[], from: (check: OpenCheck) => boolean = () => true): OpenCheck[] =>
  open.flatMap(check => { const ran = from(check) ? check.ran.filter(one => !gone.some(other => same(one, other))) : check.ran; return ran.length ? [{ ...check, ran }] : []; });

/**
 * What is said of the checks that ran on one and the same code, once another line has ended. One that did not pass is said until it has run again itself
 * and passed: `npm run build` that passes says nothing of the `npm test` before it. What is known to have failed is said before what is not known.
 */
export function withCheck(before: OpenCheck[], run: CheckRun): { command: string; passed: boolean | null; open: OpenCheck[] } {
  let open = before;
  const add = (command: string, passed: false | null, ran: CheckKey[]) => { open = [...without(open, ran, check => passed === false || check.passed === null), { command, passed, ran }]; };
  for (const other of run.others) add(other.name, null, [other]);
  if (run.passed === true) open = without(open, run.ran); else add(run.command, run.passed, run.ran);
  open = open.slice(-MOST);
  const said = open.findLast(check => check.passed === false) ?? open.at(-1);
  return { command: said?.command ?? run.command, passed: said ? said.passed : true, open };
}
