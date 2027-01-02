import { createHash } from "node:crypto";
import { posix } from "node:path";

/** Names a check has, as part of the program or script it runs. */
const named = /test|check|lint|typecheck|build/i;
/** What may have printed a run of node --test's tally: node --test itself, or a script with test in its name. Lint, typecheck, build and check are no test runs. */
const testing = /test/i;
/** Checks that do not have it in their name, and the options with which they check nothing: they only tell something, clean up, or watch and do not end. */
const checkers: Record<string, RegExp> = { tsc: /^(?:-[hvw]|--(?:all|showConfig|listFilesOnly|clean|watch))$/, "vue-tsc": /^(?:-[hvw]|--(?:all|showConfig|listFilesOnly|clean|watch))$/, jest: /^(?:-[hv]|--(?:listTests|clearCache|showConfig|watch|watchAll))$/, mocha: /^(?:-[hVw]|--(?:list-\w+|watch))$/,
  ava: /^(?:-w|--watch|reset-cache)$/, mypy: /^-[hV]$/, pyright: /^(?:-[hw]|--watch)$/, flake8: /^(?:-h|--bug-report)$/, rubocop: /^(?:-[hvVL]|--(?:verbose-version|show-cops|list-target-files))$/, rspec: /^(?:-[hv]|--dry-run)$/ };
/** Programs that are a check with the one or the other word right after them, or only with one of these options. */
const told: Record<string, RegExp> = { vite: /^build$/, next: /^(?:build|lint)$/, nuxt: /^(?:build|typecheck)$/, astro: /^(?:build|check)$/, ng: /^(?:build|test|lint)$/, playwright: /^test$/, ruff: /^check$/, biome: /^(?:check|lint|ci)$/ };
const formatters: Record<string, RegExp> = { prettier: /^(?:-c|--check|-l|--list-different)$/, black: /^--check$/, ruff: /^--check$/ };
const runners = new Set(["npm", "pnpm", "yarn", "bun"]), builders = new Set(["make", "just", "task", "cargo", "go", "gradle", "gradlew", "mvn", "dotnet", "swift", "xcodebuild", "deno", "turbo", "nx", "rake", "mix"]);
/** What a runner is told with a word of its own: where to run, or for which package. */
const placed: Record<string, RegExp> = { npm: /^(--prefix|-C|-w|--workspace)$/, pnpm: /^(--dir|-C|--filter|-F)$/, yarn: /^--cwd$/, bun: /^(--cwd|--filter|-F)$/ };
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
/** Node's own test runner sums up at the very end of its output: "ℹ pass 3" on one line, "ℹ fail 0" on the next. */
const tallyLine = /^\s*ℹ (pass|fail) (\d+)\s*$/;
/** The cancelled count of the same sum: a test that timed out fails with "ℹ fail 0" and "ℹ cancelled 1". */
const cancelLine = /^\s*ℹ cancelled (\d+)\s*$/;
/** What a runner prints after the tally when the run failed though the counts do not say so. */
const runFailed = /^\s*(?:npm (?:error\b|ERR!)|FAILED[ \t])|\bELIFECYCLE\b|ERR_PNPM|\b[Ff]ailures:(?!\s*(?:0\b|none\b))/;
/** Only a tally in the last lines of the output is read, and only its tail: what came after it is another command's say. */
const TALLY_LINES = 12, TALLY_CHARS = 65_536;
const quiet = new Set(["cd", "export", "set", "source", ".", "pushd", "unset", "ulimit"]);
type Joint = "&&" | "||" | "|" | ";" | "&" | "";
/** One command: its words as the program gets them and as they were written, without where its input and output go. */
interface Simple {
  words: string[];
  written: string[];
  then: Joint;
  /** Inside brackets. */
  inner: boolean;
  /** Those it stands in, the innermost. */
  group: Group | null;
  /** A process substitution can supply an argument, even though it looks like a redirection. */
  processSubstitution: boolean;
}
interface Group { outer: Group | null; depth: number }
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
  const read = new Reader(line), all: Simple[] = []; let written: string[] = [], word = "", grouped = false, open = 0, inner = false, within = null as Group | null, group = null as Group | null;
  const push = () => { if (word) written.push(word); word = ""; };
  const close = (then: Joint) => {
    push();
    // Where input and output go is no word of the command; the file may stand apart from the arrow.
    const kept = written.filter((text, n) => !/^(?:\d*|&)[<>]/.test(text) && !/^(?:\d*|&)[<>]+[|&]?$/.test(written[n - 1] ?? ""));
    if (kept.length) all.push({ written: kept, words: kept.map(plain), then, inner, group, processSubstitution: written.some(text => /^[<>]\(/.test(text)) }); else if (all.length && then !== ";" && then !== "") all.at(-1)!.then = then;
    written = []; inner = open !== 0; group = within;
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
    else {
      i++;
      if (c === "#" && !word) { while (i < line.length && line[i] !== "\n") i++; }
      else if (c === "\n") { close(";"); i = read.skipTexts(i); } else if (c === ";") close(";");
      else if (c === "&") { if (next === "&" || next === "|" || next === "!") i++; close(next === "&" ? "&&" : "&"); } else if (c === "|") { if (next === "|" || next === "&") i++; close(next === "|" ? "||" : "|"); }
      else if (c === "(") { push(); grouped = true; open++; within = { outer: within, depth: (within?.depth ?? 0) + 1 }; if (!written.length) { inner = true; group = within; } if (/^[ \t]*\)/.test(line.slice(i, i + 9))) read.broken = true; }
      else if (c === ")") { push(); open--; within = within?.outer ?? null; } else if (/\s/.test(c)) push(); else word += c;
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
    while (words[i] && (/^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/.test(words[i]!) || words[i]!.startsWith("-"))) i++;
    // `timeout -k 5 60 npm test`
    if (/^g?timeout$/.test(words[i] ?? "")) { i++; while (words[i]?.startsWith("-")) i += /^(?:-[ks]|--signal|--kill-after)$/.test(words[i]!) ? 2 : 1; continue; }
    if (!words[i] || !before.has(words[i]!) && !reserved.has(words[i]!)) return i;
  }
}
function isCheck(words: string[], depth = 0): boolean {
  if (depth > 8) return false;
  const from = start(words), rest = words.slice(from);
  // `command -v eslint` only asks where it is.
  if (words.slice(words.lastIndexOf("command", from - 1) + 1, from).some(word => /^-[a-z]*v/i.test(word)) && words.slice(0, from).includes("command")) return false;
  const program = rest[0]?.split("/").at(-1), args = rest.slice(1), given = args.filter(word => !word.startsWith("-"));
  // The last part of a `[[ … && … ]]` is none either.
  if (!program || program === "test" || program === "[" || words.includes("]]")) return false;
  if (["uv", "poetry", "bundle", "pipenv"].includes(program) && ["run", "exec"].includes(given[0] ?? "")) return isCheck(args.slice(args.indexOf(given[0]!) + 1), depth + 1);
  if (runners.has(program)) {
    let said = args.filter((word, i) => !word.startsWith("-") && !placed[program]?.test(args[i - 1] ?? ""));
    if (said[0] === "workspace") said = said.slice(2); else if (said[0] === "workspaces") said = said.slice(1);
    const first = said[0] ?? "";
    if (["exec", "dlx", "x"].includes(first)) return isCheck(args.slice(args.indexOf(first) + 1), depth + 1);
    // All but npm start a program of the project without a word more.
    if (program !== "npm" && [checkers, told, formatters].some(known => Object.hasOwn(known, first))) return isCheck(args.slice(args.indexOf(first)), depth + 1);
    return ["run", "run-script"].includes(first) ? named.test(said[1] ?? "") : named.test(first) || /^p?npm$/.test(program) && first === "t";
  }
  // It only tells of itself. To a script of one's own the same words may mean anything, and so may what stands after `--`.
  const known = Object.hasOwn(checkers, program), own = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  if ((known || !rest[0]!.includes("/")) && !interpreters.has(program) && own.some((word, i) => word === "--help" || word === "--init" || word === "--version" && !/^[^-]/.test(own[i + 1] ?? ""))) return false;
  if (known) return !own.some(word => checkers[program]!.test(word));
  if (Object.hasOwn(told, program) && told[program]!.test(args[0] ?? "")) return true;
  if (Object.hasOwn(formatters, program)) return (program !== "ruff" || args[0] === "format") && args.some(word => formatters[program]!.test(word));
  if (Object.hasOwn(told, program)) return false;
  if (builders.has(program)) return given.some(word => !word.includes("/") && named.test(word)) || program === "go" && given[0] === "vet" || program === "cargo" && given[0] === "clippy";
  if (interpreters.has(program)) {
    if (program === "node" && args.includes("--test")) return true;
    // A program given as text may do anything.
    if (args.slice(0, args.findIndex(word => !word.startsWith("-"))).some(word => (/sh$/.test(program) ? /^-[a-z]*c[a-z]*$/ : /^(?:-[cep]|--eval|--print)$/).test(word))) return false;
    if (given[0]?.split("/").at(-1) === "manage.py") return named.test(given[1] ?? "");
    const module = args.indexOf("-m");
    if (module >= 0 && Object.hasOwn(checkers, args[module + 1] ?? "")) return isCheck(args.slice(module + 1), depth + 1);
    return named.test((module >= 0 ? args[module + 1] : given[0])?.split("/").at(-1) ?? "");
  }
  return named.test(program);
}
/** The shell a line was given to, null when it does not say. */
export type Shell = "zsh" | "bash" | "sh" | "dash" | "ksh" | null;
export const shellOf = (command: string): Shell => (/^(?:\/[\w./-]+\/)?(zsh|bash|sh|dash|ksh)\s+-[a-z]*c[a-z]*\s/.exec(command.trim())?.[1] ?? null) as Shell;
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
const beside = /^--(?:import|require|loader|test-name-pattern|test-skip-pattern|test-reporter|test-reporter-destination|test-timeout)$/;
const literalWord = /^(?:[\p{L}\p{M}\p{N}_@%+=:,./-]|'[^']*'|"[^"$`\\!]*")+$/u;
// A plain assignment may contain quoted text and simple variable references, but cannot execute another command.
const environmentWord = /^(?!NODE_OPTIONS=)[A-Za-z_]\w*=(?:[\w@%+=:,./-]|'[^']*'|"(?:[^"$`\\!]|\$(?:[A-Za-z_]\w*(?!\w)|\{[A-Za-z_]\w*\}))*"|\$(?:[A-Za-z_]\w*(?!\w)|\{[A-Za-z_]\w*\}))*$/;
const nodeFileOptions = new Set(["--import", "--require", "-r", "--loader", "--experimental-loader", "--test-reporter", "--test-reporter-destination", "--test-concurrency", "--test-timeout"]);

/** A direct Node test of one literal file, with options whose effect on file and test selection is known. */
function nodeFileTest({ words, written, processSubstitution }: Simple, at = 0): { file: string; setup: string; filtered: boolean } | null {
  const [program, ...args] = words.slice(at), file = args.pop();
  if (processSubstitution || !program || posix.basename(program) !== "node" || !file || file.startsWith("-") || !/\.[cm]?[jt]s$/.test(file) ||
      /[*?\[\]{}\\\0]/.test(file) || file.split("/").includes("..") || !written.slice(at).every(word => literalWord.test(word))) return null;

  const setup = [program];
  let testMode = false, filtered = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--test" && !testMode) { testMode = true; continue; }
    if (arg === "--" && i === args.length - 1) break;
    const equals = arg.indexOf("="), option = equals === -1 ? arg : arg.slice(0, equals);
    if (option !== "--test-name-pattern" && !nodeFileOptions.has(option)) return null;
    const value = equals === -1 ? args[++i] : arg.slice(equals + 1);
    if (!value || equals === -1 && value.startsWith("-")) return null;
    if (option === "--test-name-pattern") filtered = true;
    else setup.push(option, value);
  }
  return testMode ? { file, setup: JSON.stringify(setup), filtered } : null;
}

/** Compare the program, setup options and literal file in the recorded names. */
export function coversNodeFileTest(whole: string, filtered: string, dir: string): boolean {
  const read = (name: string) => {
    const { all, broken, grouped } = split(name);
    return !broken && !grouped && all.length === 1 ? nodeFileTest(all[0]!) : null;
  };
  const a = read(whole), b = read(filtered);
  return !!a && !a.filtered && !!b && b.filtered && a.setup === b.setup && posix.resolve(dir, a.file) === posix.resolve(dir, b.file);
}

/**
 * What a check was given that may be a file or a directory. What is only loaded before it, and what node takes as a name or writes its report to, is left
 * out. Null: the shell fills something in.
 */
function givenTo({ words }: Simple): Given[] | null {
  const from = start(words), program = words[from]!, name = program.split("/").at(-1)!, given: Given[] = [], add = (path: string, as: Given["as"]) => { if (path) given.push({ path, as }); };
  // `ROOT=../web npm test`, `npx --prefix=../web vitest`
  for (const word of words.slice(0, from)) if (word.includes("=")) add(word.slice(word.indexOf("=") + 1), word.startsWith("-") ? "other" : "perhaps");
  if (program.includes("/") && !/(?:^|\/)node_modules\//.test(program)) add(program, program.startsWith("/") ? "perhaps" : "other");
  // What a script of the project looks at is written there: a file given to it is only one more.
  const direct = !runners.has(name) && !builders.has(name) && !["uv", "poetry", "bundle", "pipenv"].includes(name), loaded = (word: string) => beside.test(word) || word === "-r" && /^(?:node|tsx|mocha)$/.test(name);
  for (let i = from + 1; i < words.length; i++) {
    const word = words[i]!, prior = words[i - 1]!, set = /^(?:-[^=]*|[A-Za-z_]\w*)=/.exec(word)?.[0], value = set ? word.slice(set.length) : /^-[A-Za-z][./]/.test(word) ? word.slice(2) : word.startsWith("-") ? null : word;
    if (value === null || loaded(prior) || set && loaded(set.slice(0, -1))) continue;
    if (/^~|[$`{\0]/.test(value)) return null;
    add(value, direct && value === word && (!prior.startsWith("-") || prior.includes("=") || /^(?:--test|--check|-p|--project)$/.test(prior)) ? "aimed" : "other");
  }
  return given;
}
/** Whether a program lets all that it gets through, but for its beginning, and says nothing else: `tail -60`, not `tail old.log`. */
const wholeEnd = ({ words: [program, ...rest] }: Simple) => program === "tee" || program === "tail" && rest.every(word => /^[-+]?[\dnc]*$/.test(word)) || program === "cat" && !rest.length;
/** What stands beside a test run and neither changes a file it may read nor says what another run said. */
const asides = new Set(["cd", "pushd", "export", "set", "unset", "ulimit", "pwd", "date", "mkdir", "exit", "true"]);
/**
 * Node's own test run that a line starts by itself, and to files it names: what it says of each test is known to be that run's, on the code as it is found
 * before and after the line. Not one behind a script, where something else may fail as well, nor one whose end another program may cut off, nor beside
 * anything that may put the code away and back (`git stash; node --test …; git stash pop`).
 */
function testRunOf({ all, broken }: Line, i: number, given: readonly Given[] | null): { tests?: TestRun } {
  let end = i; while (all[end]!.then === "|") if (all[end + 1] && wholeEnd(all[end + 1]!)) end++; else return {};
  if (broken || all.some(({ words }, n) => words.some(word => /\$\(|`|[<>]\(/.test(word)) || (n < i || n > end) && !asides.has(words[0]!) && !(words.length === 1 && /^\w+=/.test(words[0]!)))) return {};
  const { words } = all[i]!, from = start(words), args = words.slice(from + 1), first = args.findIndex(word => !word.startsWith("-") && word === given?.find(({ as }) => as === "aimed")?.path);
  if (!given || !/^(?:node|tsx)$/.test(words[from]!.split("/").at(-1)!) || first < 0 || !args.slice(0, first).includes("--test")) return {};
  const to = words.flatMap((word, n) => word === "--test-reporter-destination" ? words[n + 1] ?? [] : word.startsWith("--test-reporter-destination=") ? word.slice(28) : []).filter(to => to !== "stdout" && to !== "stderr");
  return to.length > 1 || to.some(path => !path || /^~|[$`\0]/.test(path)) ? {} : { tests: { files: given.flatMap(({ path, as }) => as === "aimed" ? [path] : []), ...to.length ? { report: to[0]! } : {} } };
}
/**
 * The directories a line that ended well put another state of the code into: `git archive HEAD | tar -x -C dir`, `git worktree add dir`, `git clone . dir`.
 * As they are written; `to` as for a check. Only what is surely one: whatever else is done there is work on the code.
 */
export function copiesIn(command: string, shell: Shell = null): Array<{ path: string; to: string }> {
  if (command.length > LIMITS.chars || !/\bgit\b/.test(command)) return [];
  const { all, grouped, broken } = split(command), positional = (names: RegExp, from: string[]) => from.filter((word, n) => !word.startsWith("-") && !names.test(from[n - 1] ?? ""));
  if (all.length > LIMITS.commands || grouped || broken || all.some(({ words, then }) => then === "||" || then === "&" || reserved.has(words[0]!))) return [];
  const program = ({ words }: Simple) => { const from = start(words); return { name: words[from]?.split("/").at(-1) ?? "", args: words.slice(from + 1) }; };
  // After it only what is not begun where it failed.
  const last = all.findLastIndex(({ then }) => then === ";");
  return all.flatMap((simple, i) => {
    if (i <= last || simple.then === "|") return [];
    const { name, args } = program(simple), prior = all[i - 1]; let path: string | undefined;
    if (name === "git") {
      if (args[0] === "worktree" && args[1] === "add") path = positional(/^(?:-[bB]|--reason)$/, args.slice(2))[0];
      else if (args[0] === "clone") path = positional(/^(?:-[bocuj]|--(?:branch|origin|config|upload-pack|jobs|depth|reference|template))$/, args.slice(1))[1];
    } else if (/^(?:g|bsd)?tar$/.test(name) && prior?.then === "|") {
      const packed = program(prior), modes = args.filter((word, n) => /^-[A-Za-z]+$/.test(word) || !n && /^[a-z]+$/.test(word)).join(""), n = args.findIndex(word => /^(?:-[A-Za-z]*C|--directory)$/.test(word));
      if (packed.name === "git" && packed.args.includes("archive") && !packed.args.some(word => /^(?:-o|--output|--prefix)/.test(word)) && /x/.test(modes) && !/[ctru]/.test(modes) && args.filter(word => /^(?:-[A-Za-z]*C|--directory)/.test(word)).length === 1) path = n >= 0 ? args[n + 1] : undefined;
    }
    const at = wentTo(all, i, shell);
    return path && path.length <= 4096 && at.sure && !/^~|[$`*?[\]{}\0\n]/.test(path) ? [{ path, to: at.to }] : [];
  });
}
/** One check of a line, and the directory the line went to before it, from where it began ("") or from the root. If not `sure`, only how that path ends is known. */
export interface CheckIn {
  name: string;
  to: string;
  sure: boolean;
  given?: Given[] | null;
  tests?: TestRun;
  nodeFile?: "whole" | "filtered" | "unknown";
  /** Digest of the inline assignments as written, without saving their values. */
  nodeEnvironment?: string;
}
/** `report`: the one file node was told to write what it says to. */
export interface TestRun { files: string[]; report?: string }
/** `aimed`: the check looks at it. `other`: it may, or writes there, or it is no path at all. `perhaps`: only worth a thought where it stands in the code. */
export interface Given { path: string; as: "aimed" | "other" | "perhaps" }
/** A check of a line with what is known of how it came out: true or false where said, null where not. */
export interface SettledIn extends CheckIn { passed: boolean | null }
/**
 * Whether a command has a check in it, its name, and how it ended. `passed` is the last check's own verdict as the exit code tells it — null when the code
 * belongs to something else (`npm test | tail` ends as `tail` does), was not reported, or the tally shows no tests ran. `line` is the whole line's: false
 * when any check in it is known to have failed, null when any is not known, true when all passed. The end of `output` can also tell how a test run ended.
 * `ran`: the checks the exit code spoke for. `others`: those it said nothing of, with what else is known of them (a tally settles one).
 * `errexit`: whether `set -e` holds where the line ran. `shell`: which one ran it, null when that is not known.
 * `told`: whether `exitCode` was really reported. A caller that has no code passes 0 and `false`: what the code says is then ignored, only the output speaks.
 */
export function checkOf(command: string, exitCode: number, errexit = true, shell: Shell = null, output: string | null = null, told = true): { name: string; passed: boolean | null; line: boolean | null; ran: SettledIn[]; others: SettledIn[] } | null {
  if (command.length > LIMITS.chars) return null;
  const line = split(command), { all, grouped } = line, at = all.findLastIndex(simple => isCheck(simple.words));
  if (at < 0) return null;
  const one = (i: number): CheckIn => { const given = givenTo(all[i]!); return { name: nameOf(all[i]!), ...wentTo(all, i, shell), given, ...testRunOf(line, i, given) }; };
  if (all.length > LIMITS.commands) return { name: nameOf(all[at]!), passed: null, line: null, ran: [{ ...one(at), passed: null }], others: [] };
  const { names, passed: came } = cameOut(line, at, exitCode), sure = new Set(names);
  const checks = all.flatMap((simple, i) => i <= at && isCheck(simple.words) ? [i] : []);
  // What each check came to, as far as it is known. The code speaks for the last check and those that had to pass for it; a tally in the output speaks
  // only for the checks that run tests, matched in the order they ran — the last tally is the last test run's, not the last check's.
  const verdicts = new Map<number, boolean | null>(checks.map(i => [i, null]));
  if (told) {
    verdicts.set(at, came);
    // What had to pass for the last one to run has passed with it: of those the code spoke, and of the ones before it where `set -e` holds.
    if (came === true) {
      let from = names[0]!; while (!grouped && all[from - 1]?.then === "&&" && !["|", "||"].includes(all[from - 2]?.then ?? "")) from--;
      for (let i = 0; i < at; i++) if (i >= from && all[i]!.then !== "|" || errexit && stops(all, i)) { sure.add(i); if (checks.includes(i)) verdicts.set(i, true); }
    }
  }
  if (output) {
    const tallies = talliesIn(output);
    if (tallies.length) {
      // A pair is the test run's own say, and only when the counts agree — one pair for each test run in the line. A pair cut away by a pipe, or printed
      // by something that is no test run (an old log), settles nothing: then none is read.
      const runs = checks.filter(i => testing.test(nameOf(all[i]!)));
      if (tallies.length === runs.length) {
        // One that runs its test over and over — in a loop, through xargs or find -exec, or in every workspace — prints a tally for each run, and a pipe may
        // have kept only the last: "passed" is not to be believed then. "failed" is. What the exit code said of such a line stands — it speaks for all runs.
        const many = new Set(runsThroughOthers(all) ? runs : runs.filter(i => runsMoreThanOnce(all, i)));
        for (const [n, i] of runs.entries()) {
          const tally = tallies[n] ?? null;
          if (tally === "no-tests") {
            // Going through the runner without running a test cannot settle an earlier failure. One tally cannot say that of several runs.
            if (!many.has(i) && verdicts.get(i) === true) verdicts.set(i, null);
          } else if (verdicts.get(i) === null) verdicts.set(i, many.has(i) && tally === true ? null : tally);
        }
      }
    }
  }
  // Only the exit code speaks for the last check here, and a run with no tests cannot supply a pass.
  const passed = !told || came === true && verdicts.get(at) === null ? null : came;
  const settled = (i: number): SettledIn => {
    const check = { ...one(i), passed: verdicts.get(i) ?? null };
    const simple = all[i]!, { words, written } = simple, program = start(words);
    if (posix.basename(words[program] ?? "") !== "node" || !words.includes("--test")) return check;
    // Match the original assignments. NODE_OPTIONS can supply its own test filters, and a wrapper can run something else.
    const assignments = written.slice(0, program);
    const onlyChangedDirectory = all.slice(0, i).every(({ words, then }) => words[0] === "cd" && words.length === 2 && then === "&&");
    const file = !line.broken && !grouped && onlyChangedDirectory && assignments.every(word => environmentWord.test(word)) ? nodeFileTest(simple, program) : null;
    if (!file) return { ...check, nodeFile: "unknown" };
    const nodeEnvironment = assignments.length ? createHash("sha256").update(JSON.stringify(assignments)).digest("hex") : undefined;
    return { ...check, nodeFile: file.filtered ? "filtered" : "whole", ...(nodeEnvironment && { nodeEnvironment }) };
  };
  // The shell found no such program, so nothing was checked. One that runs others may end like that as well.
  if (exitCode === 127 && passed === false && checks.length === 1 && !starts(all[at]!.words)) return null;
  // Of several it may be the one that is not there; nor is `timeout` on every machine.
  const missing = exitCode === 127 && passed === false && names.some(i => !starts(all[i]!.words) || all[i]!.words.slice(0, start(all[i]!.words)).some(word => /^g?timeout$/.test(word)));
  const whole = checks.some(i => verdicts.get(i) === false) ? false : checks.some(i => verdicts.get(i) === null) ? null : true;
  return { name: names.map(i => nameOf(all[i]!)).join(" && "), passed: missing ? null : passed, line: missing ? null : whole, ran: checks.filter(i => sure.has(i)).map(settled), others: checks.filter(i => !sure.has(i)).map(settled) };
}
/** Whether the check at `at` may have run more than once: in a loop, through xargs or find -exec that run tests, in every workspace, or across packages
 * with turbo or nx. Of such a run a tally says nothing — a pipe may have kept only the last one — except that it failed. */
function runsMoreThanOnce(all: Simple[], at: number): boolean {
  const own = all[at]!.words, program = own[start(own)];
  // Every workspace of its own: `npm test --workspaces`, `pnpm -r test`.
  if (runners.has(program!) && own.some(word => ["--workspaces", "-ws", "workspaces", "--recursive", "-r"].includes(word) || word.startsWith("--workspaces=") || word.startsWith("--recursive="))) return true;
  // The task in every package: `turbo test`, `nx run app:test`.
  if ((program === "turbo" || program === "nx") && own.slice(start(own) + 1).some(word => testing.test(word))) return true;
  // Inside the body of a loop: between `do` and `done`.
  let loops = 0;
  for (let i = 0; i <= at; i++) {
    const first = all[i]!.words[0]!;
    if (first === "done") loops = Math.max(0, loops - 1);
    else if (first === "do" || ["for", "while", "until"].includes(first) && all[i]!.words.includes("do")) loops++;
    if (i === at) return loops > 0;
  }
  return false;
}
/** Whether the line passes tests on to xargs or find -exec, which run them once for each of several inputs. */
function runsThroughOthers(all: Simple[]): boolean {
  return all.some(({ words }) => {
    if (words.includes("xargs")) {
      const rest = words.slice(words.indexOf("xargs") + 1), given = rest.filter(word => !word.startsWith("-"));
      return rest.includes("--test") || runners.has(given[0]!) && named.test(given[1] ?? "");
    }
    if (words[start(words)] === "find") {
      const at = words.findIndex(word => word === "-exec" || word === "-execdir" || word === "-ok");
      return at >= 0 && words.slice(at + 1).includes("node") && words.slice(at + 1).includes("--test");
    }
    return false;
  });
}
type TallyVerdict = boolean | "no-tests" | null;
/** Every "ℹ pass N" with the "ℹ fail N" and the "ℹ cancelled N" that follow it in the output, in the order the runs went, true for a run that passed.
 * The last pair counts only near the end: what stood after it is another command's text, and an echo of such lines is not a tally. */
function talliesIn(output: string): TallyVerdict[] {
  if (!output) return [];
  const from = output.length - TALLY_CHARS, tail = from > 0 ? output.slice(output.indexOf("\n", from) + 1) : output;
  const lines = tail.split("\n"), tallies: { endAt: number; passed: TallyVerdict }[] = [];
  for (let at = 0; at < lines.length; at++) {
    const pass = tallyLine.exec(lines[at]!);
    if (!pass || pass[1] !== "pass") continue;
    let failAt = -1;
    for (let next = at + 1; next < Math.min(lines.length, at + 4); next++) { const fail = tallyLine.exec(lines[next]!); if (fail?.[1] === "fail") { failAt = next; break; } if (fail) break; }
    if (failAt < 0) continue;
    // The run is told whole only with its cancelled count: one that timed out fails with "ℹ fail 0" and "ℹ cancelled 1"; without that count nothing is said.
    let endAt = failAt, cancelled: number | null = null;
    for (let next = failAt + 1; next < Math.min(lines.length, failAt + 4); next++) { const said = cancelLine.exec(lines[next]!); if (said) { cancelled = Number(said[1]); endAt = next; break; } if (tallyLine.exec(lines[next]!)) break; }
    const failed = Number(tallyLine.exec(lines[failAt]!)![2]!), passed = Number(pass[2]!);
    tallies.push({ endAt, passed: cancelled === null ? null : failed > 0 || cancelled > 0 ? false : passed > 0 ? true : "no-tests" });
    at = endAt;
  }
  if (tallies.length && tallies.at(-1)!.endAt < lines.length - TALLY_LINES) {
    // A run that failed says so again at the end: node names its failing tests right after the summary ("✖ failing tests:"), and that part is longer than
    // the few last lines looked at. Only that is read this way, and only "failed": a run that passed names none.
    const last = tallies.at(-1)!;
    if (last.passed !== false || !failedSaid(last.endAt, lines)) tallies.pop();
  }
  // What the runner printed after the tally says the run failed though the counts do not: "npm error …", "npm ERR! …", a FAILED line, ELIFECYCLE, ERR_PNPM, "failures: …".
  const last = tallies.at(-1);
  if (last && lines.slice(last.endAt + 1).some(line => runFailed.test(line))) last.passed = false;
  return tallies.map(one => one.passed);
}
/** Whether what stands after the summary is node naming its own failing tests: only its own "ℹ" lines and blank lines between, then "✖ failing tests:".
 * What that part says is not read: it is there only to say whose the summary is. */
function failedSaid(endAt: number, lines: string[]): boolean {
  for (let at = endAt + 1; at < lines.length; at++) {
    const line = lines[at]!;
    if (!line.trim() || /^\s*ℹ /.test(line)) continue;
    return /^✖ failing tests:/.test(line);
  }
  return false;
}
/**
 * How the checks in a command came out, for a line on a page: false when any check in it failed, null when any is not known, true when all passed. The exit
 * code decides when it is told; with no code, only what the output says of the test runs is read — a code that was not reported is never guessed as 0, which
 * would say "passed" of a run that failed. Null: no check in the line, or how it came out is not known.
 */
export function readOf(command: string, exitCode: number | null, output: string | null, errexit = true, shell: Shell = null): boolean | null {
  return checkOf(innerCommand(command), exitCode ?? 0, errexit, shell, output, exitCode !== null)?.line ?? null;
}
/** Whether it runs programs that it looks for itself, or stands under a path: a script, where a line in it may not have been found. */
function starts(words: string[]): boolean {
  const from = start(words), program = words[from]!;
  return program.includes("/") || /sh$/.test(program) || runners.has(program) || builders.has(program) || ["uv", "poetry", "bundle", "pipenv"].includes(program) || words.slice(0, from).some(word => word === "npx" || word === "bunx");
}
/** Whether the line would have ended at this command, had it failed: `set -e` holds for sure, and it stands by itself. */
function stops(all: Simple[], i: number): boolean {
  const at = all.slice(0, i).findLastIndex(({ words }) => words.includes("set") || words.some(word => /err_?exit/i.test(word))), said = all[at], alone = (n: number) => ["", ";"].includes(all[n]!.then) && (n === 0 || all[n - 1]!.then === ";");
  return !!said && !said.inner && said.words[0] === "set" && alone(at) && said.words.slice(1).every(word => /^-[a-z]+$/.test(word) || word === "pipefail" || word === "errexit") && said.words.some((word, n) => /^-[a-z]*e/.test(word) || word === "errexit" && /^-[a-z]*o$/.test(said.words[n - 1]!)) &&
    alone(i) && all.slice(0, i + 1).every(({ words, inner }) => !inner && !reserved.has(words[0]!) && !["case", "for", "select"].includes(words[0]!));
}
const moves = ({ words }: Simple) => words.some(word => ["cd", "pushd", "popd", "chdir"].includes(word));
/**
 * Whether command `j` runs in the background, by itself, once command `i` starts; null when that hangs on the shell, and it is not known which. Of `a && b &`
 * bash leaves all there, zsh only the last of it.
 */
function behind(all: Simple[], j: number, i: number, shell: Shell): boolean | null {
  const own = all[j]!.group, under = (n: number) => { let one = all[n]!.group; while (one && one !== own && one.outer !== own) one = one.outer; return one === own ? null : one; };
  let last = true;
  for (let n = j; n < i; n++) {
    if (under(n) && under(n) === under(n + 1)) continue;
    const { then } = all[n]!;
    if (then === "&") return last || (shell === null ? null : shell !== "zsh"); else if (then === ";" || then === "") return false; else if (then !== "|") last = false;
  }
  return false;
}
/** Where the line is when command `i` starts. */
function wentTo(all: Simple[], i: number, shell: Shell): { to: string; sure: boolean } {
  const lost = { to: "", sure: false }, { inner, group } = all[i]!;
  // Under an `if` it may not have gone there, and in a loop also what stands below holds for the next round.
  if (inner !== !!group || (group?.depth ?? 0) > LIMITS.depth || all.some(moves) && all.some(({ words }) => reserved.has(words[0]!) || ["case", "for", "select"].includes(words[0]!))) return lost;
  const holds = (outer: Group | null, from: Group | null) => { for (let one = from; ; one = one.outer) if (one === outer) return true; else if (!one || one.depth > LIMITS.depth) return false; };
  let at = { to: "", sure: true };
  for (let j = 0; j < i; j++) {
    const { words, then, group: own } = all[j]!, prior = all[j - 1];
    if (!moves(all[j]!) || !holds(own, group)) continue;
    const away = behind(all, j, i, shell); if (away) continue;
    // It stands by itself, or what comes after it only runs once it went.
    const first = !prior || !holds(own, prior.group), free = first || prior.then === ";" || prior.then === "&", chained = prior?.then === "&&" && all.slice(j, i).every(one => one.then === "&&");
    const on = then === "&&" || then === ";" || then === "||" && ["exit", "return"].includes(all[j + 1]?.words[0] ?? ""), to = words[1] ?? "";
    if (away === null || !on || !free && !chained || words.length !== 2 || words[0] !== "cd" && words[0] !== "pushd" || /^[-+]/.test(to)) { at = lost; continue; }
    // What the shell puts in is not known; what is written after it is.
    const parts = to.split("/"), odd = parts.findLastIndex(part => /[$`*?[\]{}()~]/.test(part)), next = odd >= 0 ? posix.join("", ...parts.slice(odd + 1)) : to.startsWith("/") ? to : posix.join(at.to, to);
    at = { to: next === "." ? "" : next.replace(/(?<=.)\/$/, ""), sure: odd < 0 && (at.sure || to.startsWith("/")) };
  }
  return at;
}
/** Which checks the end of the line is about, the last at `at`, and how they came out. */
function cameOut({ all, grouped, broken }: Line, at: number, exitCode: number): { names: number[]; passed: boolean | null } {
  const lead = all.slice(0, at), errexit = lead.some(({ words }) => words.some(word => /err_?exit/i.test(word)) || words.includes("set") && words.some(word => /^-[a-z]*e/.test(word)));
  // Checks that each had to pass for the next to run are one: which of them failed is not known.
  let first = at; while (all[first - 1]?.then === "|") first--;
  const names = [at];
  // Where brackets go into the pipe, what stands before it may be of those.
  for (let i = first - 1; i >= 0 && !(grouped && first < at) && all[i]!.then === "&&" && !["|", "||"].includes(all[i - 1]?.then ?? ""); i--) if (isCheck(all[i]!.words)) names.unshift(i); else if (!quiet.has(all[i]!.words[0]!)) break;
  const others = lead.filter((simple, i) => !names.includes(i) && !quiet.has(simple.words[0]!));
  const unsure = { names, passed: null };
  const own = all[at]!.words;
  if (broken || unsettled(all, at) || own.slice(0, start(own)).some(word => reserved.has(word))) return unsure;
  const last = all.at(-1)!, after = all.slice(at + 1), pipefail = pipefails(lead, first);
  let end = at; while (pipefail && all[end]!.then === "|" && all[end + 1]) end++;
  // What stands after `check &&` runs only once the check passed. Only said of a plain list: with brackets of any kind, an `if` or a `[[` in the line `&&` may join something else.
  const more = all.slice(end + 1), plainly = !grouped && !all.some(({ words }) => reserved.has(words[0]!) || words.includes("[["));
  const chained = plainly && more.length > 0 && all[end]!.then === "&&" && more.slice(0, -1).every(({ then }) => then === "&&" || then === "|");
  if (last.then !== "" && last.then !== ";" || more.length && !chained) return unsure;
  // `a || npm test` ends well when `a` does.
  if (exitCode === 0) return all[first - 1]?.then === "||" || grouped && lead.some(({ then }) => then === "||") ? unsure : { names, passed: true };
  // It may be what ran before or after it that failed, or what its output went to.
  if (chained) return unsure;
  if (after.some(({ words }) => !passing.has(words[0]!)) || lead.some(({ words }) => words.includes("exit"))) return unsure;
  if (others.length && (grouped || errexit || first < at && lead.some(({ words }) => words.some(word => /pipe_?fail/i.test(word))))) return unsure;
  for (let i = first - 1; i >= 0 && all[i]!.then !== ";" && all[i]!.then !== "&"; i--) if (all[i]!.then !== "||" && !names.includes(i) && !quiet.has(all[i]!.words[0]!)) return unsure;
  return { names, passed: false };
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
