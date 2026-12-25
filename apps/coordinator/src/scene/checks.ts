/** Names a check has, as part of the program or script it runs. */
const named = /test|check|lint|typecheck|build/i;
const runners = new Set(["npm", "pnpm", "yarn", "bun"]), builders = new Set(["make", "just", "task", "cargo", "go", "gradle", "gradlew", "mvn", "dotnet", "swift", "xcodebuild", "deno", "turbo", "nx", "rake", "mix"]);
const interpreters = new Set(["node", "tsx", "python", "python3", "ruby", "bash", "sh", "zsh"]);
/** Programs that only start the one after them. */
const before = new Set(["npx", "bunx", "time", "env", "nice", "caffeinate", "command", "exec"]);
const quiet = new Set(["cd", "export", "set", "source", ".", "pushd", "unset", "ulimit"]);
type Joint = "&&" | "||" | "|" | ";" | "&" | "";
/** One command: its words as the program gets them and as they were written, without where its input and output go. */
interface Simple { words: string[]; written: string[]; then: Joint }
interface Line { all: Simple[]; /** Commands in brackets. */ grouped: boolean; /** It ends inside a quote, so where its commands end is not known. */ broken: boolean }

/** Reads just enough of the shell to see where a command ends, and that what is quoted, in a here-document or in `$(…)` is none. */
class Reader {
  broken = false;
  private texts: { end: string; tabs: boolean }[] = [];
  constructor(readonly line: string) {}
  /** Past the quote that opens at `i`. */
  quoted(i: number): number {
    const { line } = this, quote = line[i]!;
    for (i++; i < line.length; i++) {
      if (line[i] === quote) return i + 1;
      if (quote === "'") continue;
      if (line[i] === "\\") i++; else if (quote === '"' && line[i] === "$" && line[i + 1] === "(") i = this.inside(i + 2) - 1; else if (quote === '"' && line[i] === "`") i = this.quoted(i) - 1;
    }
    this.broken = true; return line.length;
  }
  /** Past the bracket that closes the one before `i`. */
  inside(i: number): number {
    const { line } = this, outer = this.texts, sum = line[i] === "("; this.texts = [];
    try {
      for (let depth = 1; i < line.length;) {
        const c = line[i]!;
        if (c === "\\") i += 2; else if (c === "'" || c === '"' || c === "`") i = this.quoted(i); else if (c === "\n") i = this.skipTexts(i + 1);
        else if (c === "<" && line[i + 1] === "<" && !sum) i = this.text(i); else { i++; if (c === "(") depth++; else if (c === ")" && !--depth) return i; }
      }
    } finally { this.texts = outer; }
    this.broken = true; return line.length;
  }
  /** Past `<<END` at `i`, whose text starts on the next line. */
  text(i: number): number {
    if (this.line[i + 2] === "<") return i + 3;
    const found = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\])+)/.exec(this.line.slice(i));
    if (!found) return i + 2;
    this.texts.push({ tabs: found[1] === "-", end: found[2]!.replace(/['"\\]/g, "") }); return i + found[0].length;
  }
  /** Past the texts that start at `i`, the first of a line. */
  skipTexts(i: number): number {
    for (const { end, tabs } of this.texts.splice(0)) for (;;) {
      if (i >= this.line.length) { this.broken = true; return i; }
      const stop = this.line.indexOf("\n", i), row = this.line.slice(i, stop < 0 ? undefined : stop); i = stop < 0 ? this.line.length : stop + 1;
      if ((tabs ? row.replace(/^\t+/, "") : row) === end) break;
    }
    return i;
  }
}
/** What a word is once its quotes are gone. */
const plain = (written: string) => written.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g, (_, single?: string, double?: string, one?: string) => single ?? double?.replace(/\\(["\\$`\n])/g, (_all, c: string) => c === "\n" ? "" : c) ?? (one === "\n" ? "" : one!));

/** A shell line cut into its commands and what joins them. */
function split(line: string): Line {
  const read = new Reader(line), all: Simple[] = []; let written: string[] = [], word = "", grouped = false;
  const push = () => { if (word) written.push(word); word = ""; };
  const close = (then: Joint) => {
    push();
    // Where input and output go is no word of the command; the file may stand apart from the arrow.
    const kept = written.filter((text, n) => !/^(?:\d*|&)[<>]/.test(text) && !/^(?:\d*|&)[<>]+[|&]?$/.test(written[n - 1] ?? ""));
    if (kept.length) all.push({ written: kept, words: kept.map(plain), then }); else if (all.length && then !== ";" && then !== "") all.at(-1)!.then = then;
    written = [];
  };
  for (let i = 0; i < line.length;) {
    const c = line[i]!, next = line[i + 1], from = i;
    if (c === "'" || c === '"' || c === "`") i = read.quoted(i); else if (c === "\\") i += 2; else if ((c === "$" || c === "<" || c === ">") && next === "(") i = read.inside(i + 2);
    else if (c === "<" || c === ">") { if (!/^(?:\d+|&|\d*[<>]+)$/.test(word)) push(); if (c === "<" && next === "<") { i = read.text(i); word = line.slice(from, i); if (word !== "<<<") push(); continue; } i++; }
    else if (c === "&" && (/[<>]$/.test(word) || next === ">")) { if (next === ">") push(); i++; }
    else {
      i++;
      if (c === "#" && !word) { while (i < line.length && line[i] !== "\n") i++; }
      else if (c === "\n") { close(";"); i = read.skipTexts(i); } else if (c === ";") close(";");
      else if (c === "&") { if (next === "&") i++; close(next === "&" ? "&&" : "&"); } else if (c === "|") { if (next === "|" || next === "&") i++; close(next === "|" ? "||" : "|"); }
      else if (c === "(" || c === ")") { push(); grouped = true; } else if (/\s/.test(c)) push(); else word += c;
      continue;
    }
    word += line.slice(from, i);
  }
  close("");
  return { all, grouped, broken: read.broken };
}
/** Where the program is, after what is set for it and what only starts it. */
function start(words: string[]): number {
  for (let i = 0; ; i++) {
    while (words[i] && (/^[A-Za-z_]\w*=/.test(words[i]!) || words[i]!.startsWith("-"))) i++;
    if (!words[i] || !before.has(words[i]!)) return i;
  }
}
function isCheck(words: string[]): boolean {
  const rest = words.slice(start(words));
  const program = rest[0]?.split("/").at(-1), args = rest.slice(1), given = args.filter(word => !word.startsWith("-"));
  if (!program || program === "test" || program === "[") return false;
  if (["uv", "poetry", "bundle", "pipenv"].includes(program) && ["run", "exec"].includes(given[0] ?? "")) return isCheck(args.slice(args.indexOf(given[0]!) + 1));
  if (runners.has(program)) return ["exec", "dlx", "x"].includes(given[0] ?? "") ? isCheck(args.slice(args.indexOf(given[0]!) + 1)) : named.test((["run", "run-script"].includes(given[0] ?? "") ? given[1] : given[0]) ?? "");
  if (builders.has(program)) return given.some(word => !word.includes("/") && named.test(word));
  if (interpreters.has(program)) {
    if (program === "node" && args.includes("--test")) return true;
    // A program given as text may do anything.
    if (args.slice(0, args.findIndex(word => !word.startsWith("-"))).some(word => (/sh$/.test(program) ? /^-[a-z]*c[a-z]*$/ : /^(?:-[cep]|--eval|--print)$/).test(word))) return false;
    const module = args.indexOf("-m");
    return named.test((module >= 0 ? args[module + 1] : given[0])?.split("/").at(-1) ?? "");
  }
  return named.test(program);
}
/** The words inside `zsh -lc '...'`, or the command as it is. The text may be quoted in several pieces. */
export function innerCommand(command: string): string {
  const all = command.trim(), shell = /^(?:\/[\w./-]+\/)?(?:bash|zsh|sh|dash|ksh|fish)\s+-[a-z]*c[a-z]*\s+(?=['"])/.exec(all)?.[0], text = shell && all.slice(shell.length);
  return text && /^(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s'"\\;&|<>()])+$/.test(text) ? plain(text).trim() : all;
}
/** The check as it was written, without what is set for it: that is long, or nobody's business. */
function nameOf({ words, written }: Simple): string {
  let i = 0; const program = start(words);
  while (i < program && !["npx", "bunx"].includes(words[i]!)) i++;
  return written.slice(i).join(" ");
}
/**
 * Whether a command has a check in it, its name, and how it ended. `passed` is null when the exit code belongs to something else: `npm test | tail`
 * ends as `tail` does, and `|| true` always ends well.
 */
export function checkOf(command: string, exitCode: number): { name: string; passed: boolean | null } | null {
  const { all, grouped, broken } = split(command), at = all.findLastIndex(simple => isCheck(simple.words));
  if (at < 0) return null;
  const errexit = all.slice(0, at).some(({ words }) => words[0] === "set" && words.some(word => word === "errexit" || /^-[a-z]*e/.test(word)));
  const pipefail = all.slice(0, at).some(({ words }) => words[0] === "set" && words.includes("pipefail"));
  // Checks that each had to pass for the next to run are one: which of them failed is not known.
  let first = at; while (all[first - 1]?.then === "|") first--;
  const piped = first < at, names = [at];
  for (let i = first - 1; i >= 0 && all[i]!.then === "&&" && !["|", "||"].includes(all[i - 1]?.then ?? ""); i--) if (isCheck(all[i]!.words)) names.unshift(i); else if (!quiet.has(all[i]!.words[0]!)) break;
  const name = names.map(i => nameOf(all[i]!)).join(" && "), others = all.slice(0, at).filter((simple, i) => !names.includes(i) && !quiet.has(simple.words[0]!));
  const unsure = { name, passed: null };
  if (broken) return unsure;
  for (let i = at; i < all.length; i++) {
    const { then } = all[i]!;
    if (i === all.length - 1 ? then === "&" || then === "||" : !(then === "|" && pipefail)) return unsure;
  }
  // It may never have run: `a || npm test` ends well when `a` does, and `exit` ends the line.
  const exits = all.slice(0, at).filter(({ words }) => words.slice(0, 2).includes("exit"));
  if (exitCode === 0) return all[first - 1]?.then === "||" || grouped && all.slice(0, at).some(({ then }) => then === "||") || exits.some(({ words }) => !/^[1-9]\d*$/.test(words[words.indexOf("exit") + 1] ?? "")) ? unsure : { name, passed: true };
  // It may be what ran before it that failed.
  if (exits.length || others.length && (grouped || errexit || piped && pipefail)) return unsure;
  for (let i = first - 1; i >= 0 && all[i]!.then !== ";" && all[i]!.then !== "&"; i--) if (all[i]!.then !== "||" && !names.includes(i) && !quiet.has(all[i]!.words[0]!)) return unsure;
  return { name, passed: false };
}
