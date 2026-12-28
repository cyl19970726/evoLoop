/** Names a check has, as part of the program or script it runs. */
const named = /test|check|lint|typecheck|build/i;
const runners = new Set(["npm", "pnpm", "yarn", "bun"]), builders = new Set(["make", "just", "task", "cargo", "go", "gradle", "gradlew", "mvn", "dotnet", "swift", "xcodebuild", "deno", "turbo", "nx", "rake", "mix"]);
const interpreters = new Set(["node", "tsx", "python", "python3", "ruby", "bash", "sh", "zsh"]);
/** Programs that only start the one after them. */
const before = new Set(["npx", "bunx", "time", "env", "nice", "caffeinate", "command", "builtin", "exec"]);
/** Words of the shell itself that stand before a command. */
const reserved = new Set(["!", "{", "if", "then", "elif", "else", "while", "until", "do"]);
/** After one of these what follows may never run, or its exit code be another's. */
const ending = new Set(["!", "return", "eval", "trap", "function"]);
/** Programs that pass on what they get and end well. */
const passing = new Set(["tail", "tee", "cat", "sort"]);
/** Longer or deeper than anybody writes: such a line is not read. */
const LIMITS = { chars: 200_000, commands: 1_000, depth: 50 };
const quiet = new Set(["cd", "export", "set", "source", ".", "pushd", "unset", "ulimit"]);
type Joint = "&&" | "||" | "|" | ";" | "&" | "";
/** One command: its words as the program gets them and as they were written, without where its input and output go. */
interface Simple { words: string[]; written: string[]; then: Joint; /** Inside brackets. */ inner: boolean }
interface Line { all: Simple[]; /** Commands in brackets. */ grouped: boolean; /** It ends inside a quote or tells a function, so what runs is not known. */ broken: boolean }

/** Reads just enough of the shell to see where a command ends, and that what is quoted, in a here-document or in `$(…)` is none. */
class Reader {
  broken = false;
  private depth = 0;
  private texts: { end: string; tabs: boolean }[] = [];
  constructor(readonly line: string) {}
  /** Past the quote that opens at `i`. */
  quoted(i: number, escapes = this.line[i] !== "'"): number {
    const { line } = this, quote = line[i]!;
    for (i++; i < line.length; i++) {
      if (line[i] === quote) return i + 1;
      if (line[i] === "\\" && escapes) i++; else if (quote === '"' && line[i] === "$" && line[i + 1] === "(") i = this.inside(i + 2) - 1; else if (quote === '"' && line[i] === "`") i = this.quoted(i) - 1;
    }
    this.broken = true; return line.length;
  }
  /** Past the bracket that closes the one before `i`. */
  inside(i: number): number {
    const { line } = this, outer = this.texts, sum = line[i] === "(";
    if (this.depth >= LIMITS.depth) { this.broken = true; return line.length; }
    this.texts = []; this.depth++;
    try {
      for (let depth = 1; i < line.length;) {
        const c = line[i]!;
        if (c === "\\") i += 2; else if (c === "$" && line[i + 1] === "'") i = this.quoted(i + 1, true); else if (c === "'" || c === '"' || c === "`") i = this.quoted(i); else if (c === "\n") i = this.skipTexts(i + 1);
        else if (c === "<" && line[i + 1] === "<" && !sum) i = this.text(i); else { i++; if (c === "(") depth++; else if (c === ")" && !--depth) return i; }
      }
    } finally { this.texts = outer; this.depth--; }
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
  const read = new Reader(line), all: Simple[] = []; let written: string[] = [], word = "", grouped = false, open = 0, inner = false, asking = false, arm = -1;
  const push = () => {
    // From `[[` to `]]` is one question: the `&&` in it joins no commands.
    if (asking) asking = word !== "]]"; else if (word === "[[") asking = written.length === arm || start(written) === written.length;
    if (word) written.push(word); word = "";
  };
  const close = (then: Joint) => {
    push(); if (asking && then) { written.push(then); return; }
    // Where input and output go is no word of the command; the file may stand apart from the arrow.
    const kept = written.filter((text, n) => !/^(?:\d*|&)[<>]/.test(text) && !/^(?:\d*|&)[<>]+[|&]?$/.test(written[n - 1] ?? ""));
    if (kept.length) all.push({ written: kept, words: kept.map(plain), then, inner }); else if (all.length && then !== ";" && then !== "") all.at(-1)!.then = then;
    written = []; inner = open !== 0; arm = -1;
  };
  for (let i = 0; i < line.length;) {
    const c = line[i]!, next = line[i + 1], from = i;
    if (c === "\\" && next === "\n") {
      // The line goes on in the next one, as if nothing stood here; an operator in two halves is not put together.
      i += 2; if (/[&|<>;]/.test(line[from - 1] ?? "") && /[&|<>;]/.test(line[i] ?? "") || line[from - 1] === "$" && line[i] === "(") read.broken = true;
      continue;
    }
    if (c === "$" && next === "'") i = read.quoted(i + 1, true); else if (c === "'" || c === '"' || c === "`") i = read.quoted(i); else if (c === "\\") i += 2; else if ((c === "$" || c === "<" || c === ">") && next === "(") i = read.inside(i + 2);
    else if (c === "<" || c === ">") { if (!/^(?:\d+|&|\d*[<>]+)$/.test(word)) push(); if (c === "<" && next === "<") { i = read.text(i); word = line.slice(from, i); if (word !== "<<<") push(); continue; } i++; }
    else if (c === "&" && (/[<>]$/.test(word) || next === ">")) { if (next === ">") push(); i++; }
    // A list that is only kept, or a pattern.
    else if (c === "(" && word && next !== ")" && !reserved.has(word)) i = read.inside(i + 1);
    // Arithmetic.
    else if (c === "(" && next === "(" && !word && !asking) i = read.inside(i + 1);
    else {
      i++;
      if (asking && (c === "(" || c === ")")) word += c;
      else if (c === "#" && !word) { while (i < line.length && line[i] !== "\n") i++; }
      else if (c === "\n") { close(";"); i = read.skipTexts(i); } else if (c === ";") close(";");
      else if (c === "&") { if (next === "&" || next === "|" || next === "!") i++; close(next === "&" ? "&&" : "&"); } else if (c === "|") { if (next === "|" || next === "&") i++; close(next === "|" ? "||" : "|"); }
      else if (c === "(") { push(); grouped = true; open++; if (!written.length) inner = true; if (/^[ \t]*\)/.test(line.slice(i, i + 9))) read.broken = true; }
      else if (c === ")") { push(); if (open-- <= 0) arm = written.length; } else if (/\s/.test(c)) push(); else word += c;
      continue;
    }
    word += line.slice(from, i);
  }
  close("");
  return { all, grouped, broken: read.broken || asking };
}
/** Where the program is, after what is set for it and what only starts it. */
function start(words: string[]): number {
  for (let i = 0; ; i++) {
    while (words[i] && (/^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/.test(words[i]!) || words[i]!.startsWith("-"))) i++;
    if (!words[i] || !before.has(words[i]!) && !reserved.has(words[i]!)) return i;
  }
}
function isCheck(words: string[], depth = 0): boolean {
  if (depth > 8) return false;
  const from = start(words), rest = words.slice(from);
  // `command -v eslint` only asks where it is.
  if (words.slice(words.lastIndexOf("command", from - 1) + 1, from).some(word => /^-[a-z]*v/i.test(word)) && words.slice(0, from).includes("command")) return false;
  const program = rest[0]?.split("/").at(-1), args = rest.slice(1), given = args.filter(word => !word.startsWith("-"));
  if (!program || program === "test" || program === "[" || rest[0]!.startsWith("((")) return false;
  if (["uv", "poetry", "bundle", "pipenv"].includes(program) && ["run", "exec"].includes(given[0] ?? "")) return isCheck(args.slice(args.indexOf(given[0]!) + 1), depth + 1);
  if (runners.has(program)) return ["exec", "dlx", "x"].includes(given[0] ?? "") ? isCheck(args.slice(args.indexOf(given[0]!) + 1), depth + 1) : named.test((["run", "run-script"].includes(given[0] ?? "") ? given[1] : given[0]) ?? "");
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
  if (command.length > LIMITS.chars) return null;
  const { all, grouped, broken } = split(command), at = all.findLastIndex(simple => isCheck(simple.words));
  if (at < 0) return null;
  if (all.length > LIMITS.commands) return { name: nameOf(all[at]!), passed: null };
  const lead = all.slice(0, at), errexit = lead.some(({ words }) => words.some(word => /err_?exit/i.test(word)) || words.includes("set") && words.some(word => /^-[a-z]*e/.test(word)));
  // Checks that each had to pass for the next to run are one: which of them failed is not known.
  let first = at; while (all[first - 1]?.then === "|") first--;
  const names = [at];
  for (let i = first - 1; i >= 0 && all[i]!.then === "&&" && !["|", "||"].includes(all[i - 1]?.then ?? ""); i--) if (isCheck(all[i]!.words)) names.unshift(i); else if (!quiet.has(all[i]!.words[0]!)) break;
  const name = names.map(i => nameOf(all[i]!)).join(" && "), others = lead.filter((simple, i) => !names.includes(i) && !quiet.has(simple.words[0]!));
  const unsure = { name, passed: null };
  const own = all[at]!.words;
  if (broken || unsettled(all, at) || own.slice(0, start(own)).some(word => reserved.has(word))) return unsure;
  const last = all.at(-1)!, after = all.slice(at + 1), pipefail = pipefails(lead, first);
  let end = at; while (pipefail && all[end]!.then === "|" && all[end + 1]) end++;
  // What stands after `check &&` runs only once the check passed. In brackets a pipe may take the exit code of it all.
  const more = all.slice(end + 1), chained = more.length > 0 && all[end]!.then === "&&" && more.slice(0, -1).every(({ then }) => then === "&&" || then === "|" && !grouped);
  if (last.then !== "" && last.then !== ";" || more.length && !chained) return unsure;
  // `a || npm test` ends well when `a` does.
  if (exitCode === 0) return all[first - 1]?.then === "||" || grouped && lead.some(({ then }) => then === "||") ? unsure : { name, passed: true };
  // It may be what ran before or after it that failed, or what its output went to.
  if (chained) return unsure;
  if (after.some(({ words }) => !passing.has(words[0]!)) || lead.some(({ words }) => words.includes("exit"))) return unsure;
  if (others.length && (grouped || errexit || first < at && lead.some(({ words }) => words.some(word => /pipe_?fail/i.test(word))))) return unsure;
  for (let i = first - 1; i >= 0 && all[i]!.then !== ";" && all[i]!.then !== "&"; i--) if (all[i]!.then !== "||" && !names.includes(i) && !quiet.has(all[i]!.words[0]!)) return unsure;
  return { name, passed: false };
}
/** Whether something up to the check turns the exit code round or may end the line before it. */
function unsettled(all: Simple[], at: number): boolean {
  // In a `case` a command may stand anywhere; else only first, after what starts it.
  const cased = all.slice(0, at).some(({ words }) => words[start(words)] === "case");
  return all.slice(0, at + 1).some(({ words }, i) => {
    const program = start(words), spots = cased ? words : words.slice(0, program + 1);
    if (spots.some(word => ending.has(word)) || spots.includes("exec") && i < at && (cased || program < words.length)) return true;
    // An `exit` with another code than 0 is seen in the exit code.
    return spots.includes("exit") && !/^(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])$/.test(words[words.indexOf("exit") + 1] ?? "");
  });
}
/** Whether `set -o pipefail` holds for sure: said last, outside brackets and blocks, and not only on a condition. */
function pipefails(lead: Simple[], first: number): boolean {
  const at = lead.findLastIndex(({ words }) => words.some(word => /pipe_?fail/i.test(word))), said = lead[at];
  if (!said || said.inner || said.words[0] !== "set" || lead.slice(0, at).some(({ words }) => reserved.has(words[0]!) || ["case", "for", "select"].includes(words[0]!))) return false;
  const k = said.words.lastIndexOf("pipefail"), options = said.words.slice(1, k).filter((word, n, all) => !/^[-+][a-z]*o$/.test(all[n - 1] ?? ""));
  if (k < 0 || !/^-[a-z]*o$/.test(said.words[k - 1]!) || !options.every(word => /^[-+][a-z]+$/.test(word)) || !["&&", ";"].includes(said.then)) return false;
  const alone = !lead[at - 1] || lead[at - 1]!.then === ";";
  return alone || lead.slice(0, first).every(({ then }) => then === "&&");
}
