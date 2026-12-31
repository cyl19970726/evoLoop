/**
 * What a command of the terminal's list is called: what it does, not its words as typed (board 148). Where that cannot be told for sure, the program
 * and the first word to it, as typed. Which list a command stands in is not decided here: the service says whether it has a check in it.
 */

export interface Named {
  name: string;
  /** Two with the same one are the same thing run again: the line without what does not tell one run from another. */
  key: string;
  /** The words as typed, not a phrase. */
  mono: boolean;
  /** The file the name tells, as written, for two names that come out the same. */
  file: string | null;
  /** Only its start is known: two that start alike need not be the same. */
  cut: boolean;
}

/** A command's words, and whether there was more of them than these. */
export interface Words { text: string; cut: boolean }

/**
 * The list is told of a command by a short text of it: a tab for each new line, `…` on a line of its own where it is not the line to run, and no more than
 * its first 110 characters. Back to its lines, and whether there was more.
 */
export function typedAs(command: string): Words {
  const marked = command.endsWith("\t…"), body = marked ? command.slice(0, -2) : command, long = Array.from(body).length;
  const cut = marked ? long >= 110 : body.endsWith("…") && long > 110;
  return { text: body.replaceAll("\t", "\n"), cut };
}
/** The words of a run: as they were written (`text`) where the service gives them, else what its short text of it says. */
export const wordsOf = ({ command, text, textCut }: { command: string; text?: string; textCut?: boolean }): Words => text ? { text, cut: !!textCut } : typedAs(command);
/** Of a conversation's step only the short text is had. */
const read = (command: string | Words): Words => typeof command === "string" ? typedAs(command) : command;

/** One command of a line: its words as the program gets them, where its output goes and its input comes from, the text fed to it, and whether it is piped
 * into the next. `open`: the text ended in the middle of it. */
interface Part { words: string[]; to: string | null; from: string | null; fed: string | null; piped: boolean; open?: true }

/** `<<END`, `<<-'END'`: a text of its own follows, up to a line that says so. */
const heredoc = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\])+)/;

/** Reads just enough of the shell to see where a command ends: quotes, `$(…)`, redirections and here-documents. */
function parts(line: string): Part[] {
  const all: Part[] = [];
  const fresh = (): Part => ({ words: [], to: null, from: null, fed: null, piped: false });
  let part = fresh(), word: string | null = null, arrow: "out" | "in" | "other" | null = null;
  const texts: { part: Part; end: string; tabs: boolean }[] = [];
  const push = () => {
    if (word === null) return;
    if (arrow === "out") part.to = word; else if (arrow === "in") part.from = word; else if (!arrow) part.words.push(word);
    word = null; arrow = null;
  };
  const close = (piped: boolean) => {
    push();
    arrow = null;
    if (part.words.length || part.to !== null) { part.piped = piped; all.push(part); part = fresh(); }
  };
  const add = (text: string) => { word = (word ?? "") + text; };
  /** Past the bracket that closes the one opened before `at`. */
  const bracket = (at: number): number => {
    for (let depth = 1; at < line.length; at++) {
      const c = line[at];
      if (c === "\\") at++; else if (c === "'" || c === '"') { const end = line.indexOf(c, at + 1); at = end < 0 ? line.length : end; }
      else if (c === "(") depth++; else if (c === ")" && !--depth) return at + 1;
      else if (c === "<" && line[at + 1] === "<" && line[at + 2] !== "<") {
        // What is fed is prose as often as not: its quotes and brackets are not the shell's.
        const found = heredoc.exec(line.slice(at));
        if (!found) continue;
        const end = new RegExp(`\\n\\t*${found[2]!.replace(/['"\\]/g, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\n|\\)|$)`, "g");
        end.lastIndex = at + found[0].length;
        at = (end.exec(line) ? end.lastIndex : line.length) - 1;
      }
    }
    return line.length;
  };
  for (let i = 0; i < line.length;) {
    const c = line[i]!, next = line[i + 1];
    if (c === "\\") { if (next !== "\n" && next !== undefined) add(next); i += 2; }
    else if (c === "'") { const end = line.indexOf("'", i + 1); add(line.slice(i + 1, end < 0 ? undefined : end)); i = end < 0 ? line.length : end + 1; }
    else if (c === '"') {
      let text = "";
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === "\\" && /["\\$`\n]/.test(line[i + 1] ?? "")) { if (line[++i] !== "\n") text += line[i]; }
        else if (line[i] === "$" && line[i + 1] === "(") { const end = bracket(i + 2); text += line.slice(i, end); i = end - 1; }
        else text += line[i];
      }
      add(text); i++;
    } else if (c === "$" && next === "(") { const end = bracket(i + 2); add(line.slice(i, end)); i = end; }
    else if (c === "`") { const end = line.indexOf("`", i + 1); add(line.slice(i, end < 0 ? undefined : end + 1)); i = end < 0 ? line.length : end + 1; }
    else if (c === "<" && next === "<" && line[i + 2] !== "<") {
      const found = heredoc.exec(line.slice(i));
      push();
      if (found) { texts.push({ part, tabs: found[1] === "-", end: found[2]!.replace(/['"\\]/g, "") }); i += found[0].length; } else i += 2;
    } else if (c === "<") { push(); arrow = "in"; i += next === "<" ? 3 : 1; }
    else if (c === ">" || c === "&" && next === ">") {
      // `2>file` says where trouble goes, not where the output does; `>&2` goes to no file.
      const other = word !== null && /^\d+$/.test(word) && word !== "1";
      if (word !== null && /^\d+$/.test(word)) word = null; else push();
      i += c === "&" ? 2 : 1;
      if (line[i] === ">" || line[i] === "|") i++;
      if (line[i] === "&") { i++; while (/[\d-]/.test(line[i] ?? "")) i++; } else arrow = other ? "other" : "out";
    } else if (c === "\n") {
      close(false); i++;
      for (const { part: fed, end, tabs } of texts.splice(0)) {
        const rows: string[] = [];
        while (i < line.length) {
          const stop = line.indexOf("\n", i), row = line.slice(i, stop < 0 ? undefined : stop);
          i = stop < 0 ? line.length : stop + 1;
          if ((tabs ? row.replace(/^\t+/, "") : row) === end) break;
          rows.push(row);
        }
        fed.fed = rows.join("\n");
      }
    } else if (c === "|") { close(next !== "|"); i += next === "|" || next === "&" ? 2 : 1; }
    else if (c === ";" || c === "&") { close(false); i += next === c ? 2 : 1; }
    // `apps/*(/)`: a bracket set against a pattern is part of it.
    else if (c === "(" && /\*/.test(word ?? "")) { const end = bracket(i + 1); add(line.slice(i, end)); i = end; }
    else if (c === "(" || c === ")") { close(false); i++; }
    else if (c === "#" && word === null) { while (i < line.length && line[i] !== "\n") i++; }
    else if (/\s/.test(c)) { push(); i++; }
    else { add(c); i++; }
  }
  push();
  if (part.words.length) part.open = true;
  close(false);
  return all;
}

const base = (path: string): string => path.replace(/\/+$/, "").split("/").at(-1) || path;
/** `zsh -lc '…'`: the text it was given. */
const shelled = (words: string[]): string | null => /^(?:bash|zsh|sh|dash)$/.test(base(words[0] ?? "")) && /^-[a-z]*c[a-z]*$/.test(words[1] ?? "") ? words[2] ?? null : null;
/** Without what is set for the program and what only starts it: names and values, `env`, `time`, `timeout 60`, `npx`. */
function bare(words: string[]): string[] {
  for (let i = 0; ; i++) {
    const word = words[i];
    if (word === undefined) return [];
    if (/^[A-Za-z_]\w*\+?=/.test(word) || /^(?:!|\{|\}|do|then|else|elif|if|env|time|nice|caffeinate|command|builtin|exec|nohup|npx|bunx)$/.test(word) || i > 0 && word.startsWith("-")) continue;
    // `env -u NAME`, `nice -n 10`: the option's own word.
    if (i > 1 && /^(?:env -u|nice -n)$/.test(`${words[i - 2]} ${words[i - 1]}`)) continue;
    if (/^g?timeout$/.test(word)) { while (words[i + 1]?.startsWith("-")) i += /^(?:-[ks]|--signal|--kill-after)$/.test(words[i + 1]!) ? 2 : 1; i++; continue; }
    return words.slice(i);
  }
}
/** What says nothing of what the line is for. */
const quiet = /^(?:cd|pushd|popd|export|set|unset|source|\.|ulimit|sleep|true|exit|wait|for|while|until|done|fi|esac|case|\[|\[\[|test|echo|printf)$/;
/** What only picks from or passes on what it is piped. */
const filters = /^(?:tail|head|grep|egrep|rg|tee|sort|uniq|wc|cat|less|more|awk|sed|cut|tr|column|jq)$/;

/** Every command of a line, what a shell was given to run in its place. */
function stages(command: string, depth = 0): Part[] {
  return parts(command).flatMap((part): Part[] => {
    const words = bare(part.words), inner = shelled(words);
    if (inner === null || depth >= 3) return [{ ...part, words }];
    const within = stages(inner, depth + 1), last = within.at(-1);
    // `zsh -lc '…' | head`: what is piped is the last of them.
    if (last && part.piped) last.piped = true;
    return within;
  }).filter(part => part.words.length);
}

/** One of the things a line does: the command that tells it, and all that makes it this one and no other. */
/** `end`: the last of its pipe, whose exit code is the pipe's. */
interface Item { part: Part; run: Part[]; end: Part }

/** The things a line does, in their order. A pipe is one thing. */
function done(command: string): Item[] {
  const read = stages(command), items: Item[] = [];
  for (let i = 0; i < read.length; i++) {
    const chain = [read[i]!];
    while (read[i]!.piped && i + 1 < read.length) chain.push(read[++i]!);
    const source = /^(?:cat|echo|printf)$/.test(base(chain[0]!.words[0]!));
    // `cat x | python3 -` is told by what it is fed to.
    const part = chain.length > 1 && source && !filters.test(base(chain[1]!.words[0]!)) ? chain[1]! : chain[0]!;
    // What only shortens or keeps what comes out does not make it another.
    let end = chain.length;
    while (!source && end > 1 && /^(?:tail|head|tee)$/.test(base(chain[end - 1]!.words[0]!))) end--;
    items.push({ part, run: chain.slice(0, end), end: chain.at(-1)! });
  }
  return items;
}
/** Those that tell what the line is for, all of them if none does. */
function telling(items: Item[]): Item[] {
  const kept = items.filter(tells);
  return kept.length ? kept : items;
}
const tells = ({ part }: Item): boolean => part.to !== null && part.to !== "/dev/null" || !quiet.test(part.words[0]!);

/** What may stand before a search without its failing passing for the search's, and after it without taking over its exit code. */
const before = /^(?:cd|export|echo|printf|true)$/, after = /^(?:echo|printf|true)$/;
/** What only reads: where it pipes into the search, a 1 is not a crash of its own gone unseen. */
const reads = /^(?:cat|ls|find|ps|echo|printf|grep|egrep|fgrep|rg|head|tail|sort|uniq|awk|sed|cut|tr|wc)$/;
/** And of git, what of it only reads. */
const gitReads = /^(?:log|diff|show|status|ls-files|grep|branch)$/;

/** grep and rg end with 1 when there is nothing to find: that is no failure. Only where the exit code is surely the search's own; in doubt it stays one. */
export function foundNothing(command: string | Words, exitCode: number | null): boolean {
  if (exitCode !== 1) return false;
  const { text, cut } = read(command);
  // Of one that was cut it is not known what came after; `!` turns the code around; with `pipefail` it can be another's of the pipe; the code of
  // `v=$(…)` is that of what ran in it.
  if (cut || /(?:^|[\s;&|({'"])!\s|pipefail|\w=["']?(?:\$\(|`)/.test(text)) return false;
  const whole = done(text), kept = telling(whole), [one] = kept;
  if (kept.length !== 1 || !one) return false;
  const at = whole.indexOf(one), program = (part: Part) => base(part.words[0]!);
  if (!whole.slice(0, at).every(item => item.run.length === 1 && before.test(program(item.part))) || !whole.slice(at + 1).every(item => after.test(program(item.part)))) return false;
  const git = (part: Part): string => {
    const rest = part.words.slice(1);
    return program(part) === "git" ? rest.find((word, i) => !word.startsWith("-") && !/^-[Cc]$/.test(rest[i - 1] ?? "")) ?? "" : "";
  };
  if (!one.run.slice(0, -1).every(part => reads.test(program(part)) || gitReads.test(git(part)))) return false;
  return /^(?:grep|egrep|fgrep|rg|ag)$/.test(program(one.end)) || git(one.end) === "grep";
}

/** A test file's name is what it tests. */
const tested = (path: string): string => base(path).replace(/\.(?:test|spec)\.[cm]?[jt]sx?$/, "").replace(/\.py$/, "");
const isTest = (path: string): boolean => /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.(?:py|go)$/.test(path);
/** An option of the test programs whose value is the next word. */
const valued = /^--(?:import|require|loader|test-name-pattern|test-skip-pattern|test-reporter|test-reporter-destination|test-concurrency|test-timeout|config|project|reporter|root|dir|prefix)$/;
/** The same written short: theirs only, `-r` and `-t` of `cp` or `ls` take nothing. */
const shortly = /^-[rckt]$/;
/** `go test`'s own, written with one dash, that take the next word. */
const goes = /^-(?:run|count|timeout|p|parallel|cpu|tags|bench|benchtime|coverprofile)$/;
/** The words that are neither options nor their values. */
const given = (words: string[], testing = false): string[] =>
  words.filter((word, i) => !word.startsWith("-") && !valued.test(words[i - 1] ?? "") && !(testing && shortly.test(words[i - 1] ?? "")));
/** Which tests of all are picked by name, when the options say so. `timed`: of this program `-t` is how long one may take. */
function picked(words: string[], timed = false): string | null {
  for (const [i, word] of words.entries()) {
    const [, joined] = /^(?:--testNamePattern|--test-name-pattern|--testPathPattern|--grep|--tests|--filter|-run|-Dtest)=(.+)$/.exec(word) ?? [];
    if (joined) return joined;
    if (timed && word === "-t") continue;
    if (/^(?:--testNamePattern|--test-name-pattern|--testPathPattern|--grep|--tests|--filter|-run|-k|-t|-g|-m)$/.test(word) && words[i + 1] && !words[i + 1]!.startsWith("-")) return words[i + 1]!;
  }
  return null;
}
/** Asked about itself, a program checks nothing. */
const asking = /^--(?:version|help|init|collect-only|co|listTests|list-tests|showConfig|list)$/;

/** An option of `rg --files` whose value is the next word. */
const listed = /^(?:-[gtTdjEM]|--(?:glob|iglob|type|type-not|type-add|type-clear|max-depth|maxdepth|sort|sortr|color|colors|ignore-file|threads|max-filesize|max-columns|encoding|path-separator))$/;

const placed = /^(?:-C|--prefix|--cwd|--dir|-F|--filter|--workspace)$/;

interface Told { name: string; check?: true; mono?: true; file?: string }

function tests(named: string[], pick: string | null = null): Told {
  if (pick !== null && !named.length) return { name: `测“${pick}”`, check: true };
  if (!named.length || named.some(word => word.includes("*"))) return { name: "全部测试", check: true };
  return { name: `测 ${tested(named[0]!)}${named.length > 1 ? ` 等 ${named.length} 个` : ""}`, check: true, file: named[0]! };
}
const typed: Told = { name: "查类型", check: true }, linted: Told = { name: "查写法", check: true }, built: Told = { name: "打包", check: true };

/** The file a script writes, when it is one for sure. */
function written(script: string): string | null {
  if (!/\.write(?:_text|_bytes)?\s*\(|open\([^)]*,\s*["'](?:w|a|r\+)/.test(script)) return null;
  const files = new Set([...script.matchAll(/["']([\w.@~/-]*[\w-]\.(?:[cm]?[jt]sx?|json|md|py|css|html|ya?ml|toml|txt|sql|sh|rs|go|swift))["']/g)].map(found => found[1]!));
  return files.size === 1 ? [...files][0]! : null;
}

function patched(text: string): Told | null {
  const files = [...text.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map(found => found[1]!.trim());
  return !files.length ? null : { name: `写 ${base(files[0]!)}${files.length > 1 ? ` 等 ${files.length} 个` : ""}`, file: files[0]! };
}

function told({ words, to, fed }: Part): Told {
  const program = base(words[0]!), rest = words.slice(1), plain = given(rest), [first = ""] = plain, pick = picked(rest, program === "mocha");
  const writes = to !== null && to !== "/dev/null" && /^(?:cat|echo|printf)$/.test(program) ? to : program === "tee" ? plain[0] ?? null : null;
  if (writes) return { name: `${isTest(writes) ? "写测试" : "写"} ${isTest(writes) ? tested(writes) : base(writes)}`, file: writes };
  if (program === "apply_patch") { const patch = patched(fed ?? rest.join("\n")); if (patch) return patch; }
  const about = rest.find(word => asking.test(word));
  if (about) return { name: [program, ...given(rest), about].join(" "), mono: true };
  // `bun test` is bun's own runner, not a script of the package.
  if (/^(?:npm|pnpm|yarn|bun)$/.test(program) && !(program === "bun" && first === "test")) {
    // Where it runs, or for which package, is told with a word of its own. `-w` takes one with npm only: with pnpm it says the root.
    const where = (word: string) => placed.test(word) || program === "npm" && word === "-w";
    const [first = "", second = ""] = given(rest.filter((word, i) => !where(word) && !where(rest[i - 1] ?? "")));
    const run = /^(?:run|run-script)$/.test(first), script = run ? second : first === "t" ? "test" : first;
    // `npm test -- login`: what stands after `--` picks the tests.
    if (/^test(?::|$)/.test(script)) {
      // npm hands on only what stands after `--`; the others also what stands after the script's name.
      const passed = rest.includes("--") ? rest.slice(rest.indexOf("--") + 1) : program === "npm" ? [] : rest.slice(rest.indexOf(run ? second : first) + 1);
      return tests(given(passed, true), picked(passed));
    }
    if (/^(?:type-?check|tsc)(?::|$)/.test(script)) return typed;
    if (/^lint(?::|$)/.test(script)) return linted;
    if (/^build(?::|$)/.test(script)) return built;
    if (!run && /^(?:tsc|vue-tsc|eslint|oxlint|biome|prettier|jest|vitest|playwright|vite|next|node|tsx)$/.test(script)) return told({ words: rest.slice(rest.indexOf(script)), to, from: null, fed, piped: false });
    return { name: [program, first, run ? second : ""].filter(Boolean).join(" "), mono: true };
  }
  const tester = /^(?:jest|vitest|mocha|ava|pytest|rspec)$/.test(program);
  if (tester || program === "playwright" && first === "test") return tests(given(program === "mocha" ? rest.filter((word, i) => word !== "-t" && rest[i - 1] !== "-t") : rest, true).filter(word => !/^(?:run|watch|test)$/.test(word)), pick);
  if (/^(?:node|tsx)$/.test(program) && rest.includes("--test")) return tests(plain, pick);
  if (/^(?:node|tsx)$/.test(program) && isTest(first)) return tests([first]);
  if (/^(?:tsc|vue-tsc|pyright|mypy)$/.test(program)) return typed;
  if (/^(?:eslint|oxlint|rubocop|flake8)$/.test(program) || program === "biome" && /^(?:check|lint|ci)$/.test(first) || program === "ruff" && first === "check"
    || program === "prettier" && rest.some(word => /^(?:-c|--check|-l|--list-different)$/.test(word)) || program === "cargo" && first === "clippy" || program === "go" && first === "vet") return linted;
  if (/^(?:vite|next|cargo|go|swift)$/.test(program) && first === "build" || program === "xcodebuild" && !plain.includes("test") || program === "make" && (!first || first === "build")) return built;
  if (/^(?:cargo|go|swift|deno|bun|make|gradle|gradlew|mvn)$/.test(program) && plain.includes("test")) {
    const after = rest.slice(rest.indexOf("test") + 1).filter((_, i, all) => !(program === "go" && goes.test(all[i - 1] ?? "")));
    // `./...` and `.` are all of them; `./pkg/...` is that package.
    return tests(given(after, true).map(word => word.replace(/\/?\.\.\.$/, "")).filter(word => word && word !== "." && !(pick === word)), pick);
  }
  if (/^python3?$/.test(program)) {
    const module = rest.indexOf("-m");
    if (module >= 0 && /^(?:pytest|unittest)$/.test(rest[module + 1] ?? "")) return tests(given(rest.slice(module + 2), true), picked(rest.slice(module + 2)));
    if (module >= 0 && rest[module + 1] === "mypy") return typed;
    const at = rest.indexOf("-c"), script = at >= 0 ? rest[at + 1] : fed;
    if (script != null) { const file = written(script); return file ? { name: `Python 改 ${base(file)}`, file } : { name: "跑一段 Python" }; }
  }
  if (/^(?:grep|egrep|fgrep|rg|ag)$/.test(program) || program === "git" && first === "grep") {
    const from = program === "git" ? rest.slice(rest.indexOf("grep") + 1) : rest;
    const marked = from.findIndex(word => word === "-e" || word === "--regexp");
    const pattern = marked >= 0 ? from[marked + 1] : from.find((word, i) => !word.startsWith("-") && !/^(?:-[ABCgtm]|--(?:glob|type|include|exclude|max-count|context))$/.test(from[i - 1] ?? ""));
    if (pattern && !from.includes("--files")) return { name: `找“${pattern}”` };
  }
  // `rg --files` only lists what there is, like `ls`.
  const lists = program === "rg" && rest.includes("--files") ? given(rest.filter((_, i) => !listed.test(rest[i - 1] ?? ""))) : null;
  if (program === "find" && rest.includes("-name")) return { name: `找“${rest[rest.indexOf("-name") + 1] ?? ""}”` };
  if (lists || /^(?:ls|find|tree)$/.test(program)) {
    const said = (program === "find" ? (rest[0]?.startsWith("-") ? "" : rest[0] ?? "") : (lists ?? plain)[0] ?? "").replace(/(?<=\*)\([^)]*\)$/, "");
    // With a pattern it is the folder the pattern stands in that is looked into.
    const at = said.includes("*") ? said.slice(0, said.lastIndexOf("/") + 1) : said;
    return !at || at === "." ? { name: "看当前文件夹" } : { name: `看文件夹 ${at.replace(/(?<=.)\/$/, "")}`, file: at };
  }
  // What `sed` is given first is what to do, not a file.
  if (program === "sed" && rest.some(word => /^-[a-z]*i/.test(word)) && plain.length > 1) return { name: `写 ${base(plain.at(-1)!)}`, file: plain.at(-1)! };
  if (/^(?:cat|head|tail|nl)$/.test(program) || program === "sed" && rest[0] === "-n") {
    const files = program === "sed" ? plain.slice(1) : plain.filter(word => !/^\d+$/.test(word));
    if (files.length === 1 && !files[0]!.startsWith("$")) return { name: `读 ${base(files[0]!)}`, file: files[0]! };
  }
  return asTyped(words);
}

/** An address as it is said: where and what, without how it is reached, who asks and what is asked of it. */
const isAddress = (word: string): boolean => /^https?:\/\//i.test(word);
function address(word: string): string {
  const at = URL.canParse(word) ? new URL(word) : null;
  return at ? at.host + (at.pathname === "/" ? "" : at.pathname) : word.replace(/^https?:\/\//i, "").replace(/[?#].*$/, "").replace(/^[^/]*@/, "");
}
/** The first word to a program: not an option, nor the word that goes with one (board 148) — an address is a word to it wherever it stands. */
function firstWord(words: string[]): string | undefined {
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!, next = words[i + 1];
    if (isAddress(word)) return address(word);
    if (!word.startsWith("-")) return word;
    // A value in quotes can begin with a dash too.
    if (!word.includes("=") && next !== undefined && !isAddress(next) && (!next.startsWith("-") || next.includes(" "))) i++;
  }
  return undefined;
}

/** Not sure: as typed, the program and the first word to it. */
function asTyped(words: string[]): Told {
  const program = base(words[0]!), rest = words.slice(1);
  // Of a script, and of what is run by it, the script and the word to it: their own options take nothing as a rule.
  if (/^(?:node|tsx|python3?|ruby|bash|zsh|sh)$/.test(program)) {
    const [script, word] = given(rest).map(each => isAddress(each) ? address(each) : each);
    return { name: [program, script === undefined ? "" : base(script), word].filter(Boolean).join(" "), mono: true };
  }
  const first = program === "git" ? rest.filter((word, i) => !word.startsWith("-") && !/^-[Cc]$/.test(rest[i - 1] ?? ""))[0] : firstWord(rest);
  return { name: [program, first].filter(Boolean).join(" "), mono: true };
}

/** Of one the text ended in: its last word may be half a word, and what it was given may go on. Only what does not hang on that is said. */
function started(part: Part): Told {
  const whole = told(part);
  if (whole === typed || whole === linted || whole === built || whole.name === "跑一段 Python") return whole;
  const words = part.words.slice(0, Math.max(1, part.words.length - 1)), one = told({ ...part, words });
  return one === typed || one === linted || one === built || one.name.startsWith("找“") ? one : asTyped(words);
}

export function namedCommand(command: string | Words): Named {
  const { text, cut } = read(command), kept = telling(done(text));
  if (!kept.length) return { name: text.trim().split("\n", 1)[0]!, key: text.trim(), mono: true, file: null, cut };
  const all = kept.map(({ part }) => cut && part.open ? started(part) : told(part));
  // Of several things on one line the check is what it is told by, else the last.
  const one = all.findLast(each => each.check) ?? all.at(-1)!;
  const key = JSON.stringify(kept.map(({ run }, i) => run.map(({ words, to, from, fed }) => [words, all[i]!.file === to ? to : null, from, fed])));
  return { name: one.name, key, mono: !!one.mono, file: one.file ?? null, cut };
}

const folderOf = (file: string | null): string => { const folder = file?.split("/").at(-2) ?? ""; return folder === "." ? "" : folder; };

/** Two that come out under one name and are not the same: each with the folder its file is in, where that tells them apart. What is still the same is told apart by its time. */
export function apart<Item extends Named>(items: Item[]): Item[] {
  const folders = new Map<string, Set<string>>();
  for (const { name, file } of items) folders.set(name, (folders.get(name) ?? new Set()).add(folderOf(file)));
  return items.map(item => {
    const folder = folderOf(item.file);
    return !folder || folders.get(item.name)!.size < 2 ? item : { ...item, name: item.name.replace(/^(写测试|写|测|读|Python 改) /, `$1 ${folder}/`) };
  });
}
