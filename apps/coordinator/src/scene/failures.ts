/** One test that failed, as node names it at the end of a run. `file`: as it is written there. `path`: its name, after those of the groups it stands in. `error`: all it says of why, and where in that file. */
export interface Failure { file: string; at: string; path: string[]; error: string }
const SECTION = "✖ failing tests:", MOST = 500, ERROR = 8000, CHARS = 2_000_000, NAME = /^(.+?)(?: \(\d+(?:\.\d+)?ms\))?(?: # .*)?$/;
/** A line of a stack as node writes it: the same failure goes through other places of the code there than here. */
const STACK = /^\s+at \S.*(?:<anonymous>\)?|(?:file:\/\/|node:|\/).*:\d+:\d+\)?)( \{)?$/;
/** Where node itself left something out of what it says: `... 3 more items`, `[Object]`, `[Map]`; `[ERR_ASSERTION]` is none. */
const SHORT = /\.\.\.(?:$| \d+ more|\s*Skipped lines)|\[(?!ERR_)[A-Z]\w*(?:[: ][^\]\n]*)?\]/m;

/**
 * The tests that failed in the one test run an output tells of. Null where not each of them is named and told from the others: another runner, output that was
 * cut, a run that was broken off, more runs than one, two tests of one name. One that failed only because one in it did is counted by node and not named again;
 * that one is.
 */
export function failuresIn(output: string): Failure[] | null {
  // An error node tells of beside the tests: thrown after its test was over, or too little of the code was run. No test is named for it.
  if (output.length > CHARS || /^ℹ Error\b/m.test(output)) return null;
  const lines = output.split(/\r?\n/), from = lines.indexOf(SECTION);
  const count = (of: string) => { const all = lines.flatMap((line, n) => { const found = /^ℹ (\w+) (\d+)$/.exec(line); return found?.[1] === of ? [{ n, is: Number(found[2]) }] : []; }); return all.length === 1 ? all[0]! : null; };
  const [tests, suites, failed, cancelled] = ["tests", "suites", "fail", "cancelled"].map(count);
  if (from < 0 || from !== lines.lastIndexOf(SECTION) || !tests || !suites || !failed?.is || cancelled?.is !== 0 || failed.is > MOST) return null;
  // Every result stands before the counts, that of a group after those in it, as far in as its beginning.
  const open: Array<{ line: string; name: string; bad: boolean }> = [], bad: Array<{ path: string[]; for: boolean }> = [], seen = new Map<string, number>(); let told = 0;
  for (const line of lines.slice(0, tests.n)) {
    const [, room, mark, words] = /^(\s*)([▶✔✖﹣⚠]) (.+)$/.exec(line) ?? []; if (!mark) continue;
    const name = NAME.exec(words!)![1]!;
    if (mark === "▶") { open.push({ line: `${room}${name}`, name, bad: false }); if (open.length > 100) return null; continue; }
    told++; const at = open.findLastIndex(group => group.line === `${room}${name}`), within = at >= 0 && open[at]!.bad; if (at >= 0) open.splice(at);
    const path = [...open.map(group => group.name), name], key = JSON.stringify(path); seen.set(key, (seen.get(key) ?? 0) + 1);
    if (mark === "✖") { for (const group of open) group.bad = true; bad.push({ path, for: within }); }
  }
  if (told !== tests.is + suites.is) return null;
  const starts = lines.flatMap((line, n) => n > from && line.startsWith("test at ") ? [n] : []), found: Failure[] = [];
  // They are named in the order their results stand in.
  let next = 0;
  for (const [i, n] of starts.entries()) {
    const place = /^test at (.+):(\d+:\d+)$/.exec(lines[n]!), name = lines[n + 1]?.startsWith("✖ ") ? NAME.exec(lines[n + 1]!.slice(2))?.[1] : null, rest = lines.slice(n + 2, starts[i + 1] ?? lines.length);
    if (!place || !name) return null;
    while (bad[next]?.for && bad[next]!.path.at(-1) !== name) next++;
    const path = bad[next++]?.path; if (path?.at(-1) !== name || seen.get(JSON.stringify(path)) !== 1) return null;
    const says = rest.filter(line => !STACK.test(line)).join("\n").trim(), where = rest.find(line => STACK.test(line) && line.includes(`/${place[1]!.split("/").at(-1)}:`))?.match(/(\d+:\d+)\)?(?: \{)?$/)?.[1] ?? "";
    // A file that did not run to its end: only that is said of it, whatever the reason.
    if (!says || says.length > ERROR || SHORT.test(says) || name === place[1]) return null;
    found.push({ file: place[1]!, at: place[2]!, path, error: `${says}\n${where}` });
  }
  return found.length && bad.slice(next).every(one => one.for) ? found : null;
}
