/** One test that failed, as node names it at the end of a run. `file`: as it is written there. `error`: all it says of why, and where in that file. */
export interface Failure { file: string; at: string; name: string; error: string }
const SECTION = "✖ failing tests:", MOST = 500, ERROR = 4000, NAME = /^(.+?)(?: \(\d+(?:\.\d+)?ms\))?(?: # .*)?$/;

/**
 * The tests that failed in the one test run an output tells of. Null where not each of them is named: another runner, output that was cut, a run that was
 * broken off, or more runs than one. One that failed only because one in it did is counted by node and not named again; that one is.
 */
export function failuresIn(output: string): Failure[] | null {
  const lines = output.split(/\r?\n/), from = lines.indexOf(SECTION);
  const count = (of: string) => { const all = lines.flatMap((line, n) => { const found = /^ℹ (\w+) (\d+)$/.exec(line); return found?.[1] === of ? [{ n, is: Number(found[2]) }] : []; }); return all.length === 1 ? all[0]! : null; };
  const [tests, suites, failed, cancelled] = ["tests", "suites", "fail", "cancelled"].map(count);
  if (from < 0 || from !== lines.lastIndexOf(SECTION) || !tests || !suites || !failed?.is || cancelled?.is !== 0 || failed.is > MOST) return null;
  // Every result stands before the counts, that of a group after those in it, as far in as its beginning.
  const open: string[] = [], leaves: string[] = []; let told = 0;
  for (const line of lines.slice(0, tests.n)) {
    const [, room, mark, words] = /^(\s*)([▶✔✖﹣⚠]) (.+)$/.exec(line) ?? []; if (!mark) continue;
    const name = NAME.exec(words!)![1]!;
    if (mark === "▶") { open.push(`${room}${name}`); continue; }
    told++; const group = open.lastIndexOf(`${room}${name}`); if (group >= 0) open.splice(group); else if (mark === "✖") leaves.push(name);
  }
  if (told !== tests.is + suites.is) return null;
  const starts = lines.flatMap((line, n) => n > from && line.startsWith("test at ") ? [n] : []), found: Failure[] = [];
  for (const [i, n] of starts.entries()) {
    const place = /^test at (.+):(\d+:\d+)$/.exec(lines[n]!), name = lines[n + 1]?.startsWith("✖ ") ? NAME.exec(lines[n + 1]!.slice(2)) : null, rest = lines.slice(n + 2, starts[i + 1] ?? lines.length);
    if (!place || !name) return null;
    const stack = rest.findIndex(line => /^\s+at .*:\d+:\d+\)?$/.test(line)), says = (stack < 0 ? rest : rest.slice(0, stack)).join("\n").trim();
    const where = stack < 0 ? "" : rest.slice(stack).find(line => line.includes(`/${place[1]!.split("/").at(-1)}:`))?.match(/(\d+:\d+)\)?$/)?.[1] ?? "";
    // A file that did not run to its end: only that is said of it, whatever the reason.
    if (!says || says.length > ERROR || name[1] === place[1]) return null;
    found.push({ file: place[1]!, at: place[2]!, name: name[1]!, error: `${says}\n${where}` });
  }
  const named = found.map(({ name }) => name);
  for (const leaf of leaves) { const n = named.indexOf(leaf); if (n < 0) return null; named.splice(n, 1); }
  return found.length ? found : null;
}
/** Whether an output tells of a test run at all. */
export const tellsOfTests = (output: string): boolean => /^ℹ pass \d+$/m.test(output);
