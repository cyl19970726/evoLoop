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
}

/** One command of a line: its words as the program gets them, where its output goes, the text fed to it, and whether it is piped into the next. */
interface Part { words: string[]; to: string | null; fed: string | null; piped: boolean }

/** Reads just enough of the shell to see where a command ends: quotes, `$(…)`, redirections and here-documents. */
function parts(line: string): Part[] {
  const all: Part[] = [];
  let part: Part = { words: [], to: null, fed: null, piped: false }, word: string | null = null, arrow: "out" | "other" | null = null;
  const texts: { part: Part; end: string; tabs: boolean }[] = [];
  const push = () => {
    if (word === null) return;
    if (arrow === "out") part.to = word; else if (!arrow) part.words.push(word);
    word = null; arrow = null;
  };
  const close = (piped: boolean) => {
    push();
    arrow = null;
    if (part.words.length || part.to !== null) { part.piped = piped; all.push(part); part = { words: [], to: null, fed: null, piped: false }; }
  };
  const add = (text: string) => { word = (word ?? "") + text; };
  /** Past the bracket that closes the one opened before `at`. */
  const bracket = (at: number): number => {
    for (let depth = 1; at < line.length; at++) {
      const c = line[at];
      if (c === "\\") at++; else if (c === "'" || c === '"') { const end = line.indexOf(c, at + 1); at = end < 0 ? line.length : end; }
      else if (c === "(") depth++; else if (c === ")" && !--depth) return at + 1;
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
      const found = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\])+)/.exec(line.slice(i));
      push();
      if (found) { texts.push({ part, tabs: found[1] === "-", end: found[2]!.replace(/['"\\]/g, "") }); i += found[0].length; } else i += 2;
    } else if (c === "<") { push(); arrow = "other"; i += next === "<" ? 3 : 1; }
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
    else if (c === "(" || c === ")") { close(false); i++; }
    else if (c === "#" && word === null) { while (i < line.length && line[i] !== "\n") i++; }
    else if (/\s/.test(c)) { push(); i++; }
    else { add(c); i++; }
  }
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
    if (/^g?timeout$/.test(word)) { while (words[i + 1]?.startsWith("-")) i += /^(?:-[ks]|--signal|--kill-after)$/.test(words[i + 1]!) ? 2 : 1; i++; continue; }
    return words.slice(i);
  }
}
/** What says nothing of what the line is for. */
const quiet = /^(?:cd|pushd|popd|export|set|unset|source|\.|ulimit|sleep|true|exit|wait|for|while|until|done|fi|esac|case|\[|\[\[|test|echo|printf)$/;
/** What only picks from or passes on what it is piped. */
const filters = /^(?:tail|head|grep|egrep|rg|tee|sort|uniq|wc|cat|less|more|awk|sed|cut|tr|column|jq)$/;

/** The commands of a line that tell what it is for, the whole line's if none does. */
function telling(command: string, depth = 0): Part[] {
  const read = parts(command).flatMap((part): Part[] => {
    const words = bare(part.words), inner = shelled(words);
    return inner !== null && depth < 3 ? telling(inner, depth + 1) : [{ ...part, words }];
  }).filter(part => part.words.length);
  const first: Part[] = [];
  for (let i = 0; i < read.length; i++) {
    let at = i;
    while (read[i]!.piped && i + 1 < read.length) i++;
    // `cat x | python3 -` is told by what it is fed to.
    if (at < i && /^(?:cat|echo|printf)$/.test(base(read[at]!.words[0]!)) && !filters.test(base(read[at + 1]!.words[0]!))) at++;
    first.push(read[at]!);
  }
  const kept = first.filter(part => part.to !== null && part.to !== "/dev/null" || !quiet.test(part.words[0]!));
  return kept.length ? kept : first;
}

/** A test file's name is what it tests. */
const tested = (path: string): string => base(path).replace(/\.(?:test|spec)\.[cm]?[jt]sx?$/, "").replace(/\.py$/, "");
const isTest = (path: string): boolean => /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]*\.py$|_test\.(?:py|go)$/.test(path);
/** An option of the test programs whose value is the next word. */
const valued = /^(?:--(?:import|require|loader|test-name-pattern|test-skip-pattern|test-reporter|test-reporter-destination|test-concurrency|test-timeout|config|project|reporter|root|dir|prefix)|-[rckt])$/;
/** The words that are neither options nor their values. */
const given = (words: string[]): string[] => words.filter((word, i) => !word.startsWith("-") && !valued.test(words[i - 1] ?? ""));

const placed = /^(?:-C|--prefix|--cwd|--dir|-F|--filter|-w|--workspace)$/;

interface Told { name: string; check?: true; mono?: true; file?: string }

function tests(named: string[]): Told {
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
  const program = base(words[0]!), rest = words.slice(1), plain = given(rest), [first = ""] = plain;
  const writes = to !== null && to !== "/dev/null" && /^(?:cat|echo|printf)$/.test(program) ? to : program === "tee" ? plain[0] ?? null : null;
  if (writes) return { name: `${isTest(writes) ? "写测试" : "写"} ${isTest(writes) ? tested(writes) : base(writes)}`, file: writes };
  if (program === "apply_patch") { const patch = patched(fed ?? rest.join("\n")); if (patch) return patch; }
  if (/^(?:npm|pnpm|yarn|bun)$/.test(program)) {
    // Where it runs, or for which package, is told with a word of its own.
    const [first = "", second = ""] = given(rest.filter((word, i) => !placed.test(word) && !placed.test(rest[i - 1] ?? "")));
    const run = /^(?:run|run-script)$/.test(first), script = run ? second : first === "t" ? "test" : first;
    // `npm test -- login`: what stands after `--` picks the tests.
    if (/^test(?::|$)/.test(script)) return tests(rest.includes("--") ? given(rest.slice(rest.indexOf("--") + 1)) : []);
    if (/^(?:type-?check|tsc)(?::|$)/.test(script)) return typed;
    if (/^lint(?::|$)/.test(script)) return linted;
    if (/^build(?::|$)/.test(script)) return built;
    if (!run && /^(?:tsc|vue-tsc|eslint|oxlint|biome|prettier|jest|vitest|playwright|vite|next|node|tsx)$/.test(script)) return told({ words: rest.slice(rest.indexOf(script)), to, fed, piped: false });
    return { name: [program, first, run ? second : ""].filter(Boolean).join(" "), mono: true };
  }
  const tester = /^(?:jest|vitest|mocha|ava|pytest|rspec)$/.test(program);
  if (tester || program === "playwright" && first === "test") return tests(plain.filter(word => !/^(?:run|watch|test)$/.test(word)));
  if (/^(?:node|tsx)$/.test(program) && rest.includes("--test")) return tests(plain);
  if (/^(?:node|tsx)$/.test(program) && isTest(first)) return tests([first]);
  if (/^(?:tsc|vue-tsc|pyright|mypy)$/.test(program)) return typed;
  if (/^(?:eslint|oxlint|rubocop|flake8)$/.test(program) || program === "biome" && /^(?:check|lint|ci)$/.test(first) || program === "ruff" && first === "check"
    || program === "prettier" && rest.some(word => /^(?:-c|--check|-l|--list-different)$/.test(word)) || program === "cargo" && first === "clippy" || program === "go" && first === "vet") return linted;
  if (/^(?:vite|next|cargo|go|swift)$/.test(program) && first === "build" || program === "xcodebuild" && !plain.includes("test") || program === "make" && (!first || first === "build")) return built;
  if (/^(?:cargo|go|swift|deno|bun|make|gradle|gradlew|mvn)$/.test(program) && plain.includes("test")) return tests(plain.slice(plain.indexOf("test") + 1).filter(word => !word.startsWith(".")));
  if (/^python3?$/.test(program)) {
    const module = rest.indexOf("-m");
    if (module >= 0 && /^(?:pytest|unittest)$/.test(rest[module + 1] ?? "")) return tests(given(rest.slice(module + 2)));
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
  if (program === "find" && rest.includes("-name")) return { name: `找“${rest[rest.indexOf("-name") + 1] ?? ""}”` };
  if (/^(?:ls|find|tree)$/.test(program)) {
    const said = program === "find" ? (rest[0]?.startsWith("-") ? "" : rest[0] ?? "") : plain[0] ?? "";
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
  // Not sure: as typed. Options of the program that take a value are not the word to it.
  const spoken = program === "git" ? rest.filter((word, i) => !word.startsWith("-") && !/^-[Cc]$/.test(rest[i - 1] ?? "")) : plain;
  const script = /^(?:node|tsx|python3?|ruby|bash|zsh|sh)$/.test(program) && spoken[0] !== undefined;
  return { name: [program, script ? base(spoken[0]!) : spoken[0], script ? spoken[1] : ""].filter(Boolean).join(" "), mono: true };
}

export function namedCommand(command: string): Named {
  const kept = telling(command);
  if (!kept.length) return { name: command.trim(), key: command.trim(), mono: true, file: null };
  const all = kept.map(told);
  // Of several things on one line the check is what it is told by, else the last.
  const one = all.findLast(each => each.check) ?? all.at(-1)!;
  const key = JSON.stringify(kept.map(({ words, to, fed }, i) => [words, all[i]!.file === to ? to : null, fed]));
  return { name: one.name, key, mono: !!one.mono, file: one.file ?? null };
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
