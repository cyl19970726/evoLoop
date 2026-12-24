/** Names a check has, as part of the program or script it runs. */
const named = /test|check|lint|typecheck|build/i;
const runners = new Set(["npm", "pnpm", "yarn", "bun"]), builders = new Set(["make", "just", "task", "cargo", "go", "gradle", "gradlew", "mvn", "dotnet", "swift", "xcodebuild", "deno", "turbo", "nx", "rake", "mix"]);
const interpreters = new Set(["node", "tsx", "python", "python3", "ruby", "bash", "sh", "zsh"]);
/** Programs that only start the one after them. */
const before = new Set(["npx", "bunx", "time", "env", "nice", "caffeinate", "command", "exec"]);
const quiet = new Set(["cd", "export", "set", "source", ".", "pushd", "unset", "ulimit"]);
type Joint = "&&" | "||" | "|" | ";" | "&" | "";
interface Simple { words: string[]; then: Joint }

/** A shell line cut into its commands and what joins them. Only enough of the shell to see where one ends. */
function split(line: string): Simple[] {
  const out: Simple[] = []; let words: string[] = [], word = "", open = false, quote = "";
  const push = () => { if (open) words.push(word); word = ""; open = false; };
  const close = (then: Joint) => { push(); if (words.length) out.push({ words, then }); else if (out.length && then !== ";" && then !== "") out.at(-1)!.then = then; words = []; };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!, next = line[i + 1];
    if (quote) { if (c === quote) quote = ""; else if (c === "\\" && quote === '"' && next) { word += next; i++; } else word += c; continue; }
    if (c === "'" || c === '"') { quote = c; open = true; } else if (c === "\\" && next) { if (next !== "\n") { word += next; open = true; } i++; }
    else if (c === "&" && next === "&") { close("&&"); i++; } else if (c === "|" && next === "|") { close("||"); i++; } else if (c === "|") { close("|"); if (next === "&") i++; }
    else if (c === ";" || c === "\n") close(";"); else if (c === "&" && (line[i - 1] === ">" || next === ">")) { word += c; open = true; } else if (c === "&") close("&");
    else if (/\s/.test(c) || c === "(" && !open || c === ")") push(); else { word += c; open = true; }
  }
  close("");
  return out;
}
function isCheck(words: string[]): boolean {
  let rest = words.filter(word => !/^\d*[<>]/.test(word));
  for (;;) {
    while (rest[0] && (/^[A-Za-z_]\w*=/.test(rest[0]) || rest[0].startsWith("-"))) rest = rest.slice(1);
    if (!rest[0] || !before.has(rest[0])) break;
    rest = rest.slice(1);
  }
  const program = rest[0]?.split("/").at(-1), args = rest.slice(1), plain = args.filter(word => !word.startsWith("-"));
  if (!program || program === "test" || program === "[") return false;
  if (["uv", "poetry", "bundle", "pipenv"].includes(program) && ["run", "exec"].includes(plain[0] ?? "")) return isCheck(args.slice(args.indexOf(plain[0]!) + 1));
  if (runners.has(program)) return ["exec", "dlx", "x"].includes(plain[0] ?? "") ? isCheck(args.slice(args.indexOf(plain[0]!) + 1)) : named.test((["run", "run-script"].includes(plain[0] ?? "") ? plain[1] : plain[0]) ?? "");
  if (builders.has(program)) return plain.some(word => !word.includes("/") && named.test(word));
  if (interpreters.has(program)) {
    if (program === "node" && args.includes("--test")) return true;
    const module = args.indexOf("-m");
    return named.test((module >= 0 ? args[module + 1] : plain[0])?.split("/").at(-1) ?? "");
  }
  return named.test(program);
}
/** The words inside `zsh -lc '...'`, or the command as it is. */
export function innerCommand(command: string): string {
  const shell = /^(?:\/[\w./-]+\/)?(?:bash|zsh|sh|dash|ksh|fish)\s+-[a-z]*c[a-z]*\s+(['"])([\s\S]*)\1$/.exec(command.trim());
  if (!shell) return command.trim();
  return (shell[1] === "'" ? shell[2]!.replaceAll("'\\''", "'") : shell[2]!.replace(/\\(["\\$`])/g, "$1")).trim();
}
/**
 * Whether a command is a check and how it ended. `passed` is null when the exit code belongs to something else: `npm test | tail` ends as `tail`
 * does, and `|| true` always ends well.
 */
export function checkOf(command: string, exitCode: number): { passed: boolean | null } | null {
  const all = split(command), at = all.findLastIndex(simple => isCheck(simple.words));
  if (at < 0) return null;
  const pipefail = all.slice(0, at).some(({ words }) => words[0] === "set" && words.includes("pipefail"));
  for (let i = at; i < all.length; i++) {
    const { then } = all[i]!;
    if (i === all.length - 1 ? then === "&" || then === "||" : !(then === "|" && pipefail)) return { passed: null };
  }
  if (exitCode === 0) return { passed: true };
  // It may be what ran before it that failed, so that the check never ran.
  for (let i = at - 1; i >= 0 && all[i]!.then === "&&"; i--) if (!quiet.has(all[i]!.words[0]!) && !isCheck(all[i]!.words)) return { passed: null };
  return { passed: false };
}
