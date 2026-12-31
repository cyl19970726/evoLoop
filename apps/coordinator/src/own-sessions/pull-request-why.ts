import type { OwnSessionPullRequestReason } from "@evoloop/contracts/own-sessions";
import { commandsOf, shownText } from "@evoloop/adapter-codex-app-server";

/** A command of the Turn that was to open the pull request. `text` and `output` are as the engine kept them, credentials and all: nothing of them is written down but by `quoted`. */
export interface TurnCommand { text: string; output: string; exitCode: number | null }
/** `all`: every command that may say something was read, so that what is not among them was not done, as far as the engine tells. */
export interface TurnCommands { commands: readonly TurnCommand[]; all: boolean }

type Cause = Extract<OwnSessionPullRequestReason, "not_logged_in" | "no_gh" | "wrong_repository" | "not_allowed" | "too_often" | "offline" | "nothing_new">;
/** A line as `git` or `gh` writes it when it fails, from its beginning: what a hook or a test wrote beside it may hold any of the same words. */
type Known = readonly [Cause, RegExp, (who: string) => string];
export const NOT_GITHUB = "仓库的远端不是 GitHub 上的仓库。";
const elsewhere = () => NOT_GITHUB, unknownThere = () => "GitHub 上找不到这个仓库，地址不对，或者登录的账号看不到它。";
const loggedOut = (who: string) => `${who}没登录 GitHub。`, ended = (who: string) => `${who}的 GitHub 登录失效了，要重新登录。`;
const mayNot = (who: string) => `${who}登录的 GitHub 账号没有权限。`, unreached = (who: string) => `${who}连不上 GitHub。`, noGh = (who: string) => `${who}没装 GitHub 的命令行 gh。`;
const LINES: Readonly<Record<"git" | "gh", readonly Known[]>> = {
  git: [
    ["wrong_repository", /^fatal: (?:'.*' does not appear to be a git repository|No configured push destination)/, elsewhere],
    ["wrong_repository", /^(?:remote|ERROR): Repository not found|^fatal: repository '.*' not found/, unknownThere],
    ["not_logged_in", /^remote: Invalid username or |^fatal: Authentication failed for /, ended],
    ["not_logged_in", /^fatal: could not read (?:Username|Password) for |^\S+: Permission denied \([^)]*publickey/, loggedOut],
    ["not_allowed", /^remote: error: GH0(?:06|13)\b|^! \[remote rejected\] .*(?:hook declined|repository rule violations)/, () => "GitHub 不收这次推送，仓库的规矩拦下了。"],
    ["not_allowed", /^(?:remote|ERROR): Permission to \S+ denied to |^fatal: unable to access '.*': The requested URL returned error: 403|^! \[remote rejected\] .*refusing to allow /, mayNot],
    ["offline", /^fatal: unable to access '.*': (?:Could not resolve|Failed to connect|Couldn't connect|Recv failure|.*timed out)|^ssh: (?:Could not resolve hostname|connect to host) |^Connection (?:closed|reset) by .* port \d+/, unreached],
  ],
  gh: [
    ["wrong_repository", /^(?:none of the git remotes .*known GitHub host|no git remotes found)/, elsewhere],
    ["wrong_repository", /^(?:pull request create failed: )?GraphQL: Could not resolve to a Repository/, unknownThere],
    ["no_gh", /^(?:\S+ (?:\S+ \d+: |\d+: )?)?(?:gh: (?:command )?not found|command not found: gh)$|^env: gh: No such file or directory/, noGh],
    ["not_logged_in", /^HTTP 401: |^gh: .*\(HTTP 401\)|^[-X] The token in .* is (?:no longer valid|invalid)|^X Failed to log in to /, ended],
    ["not_logged_in", /^To get started with GitHub CLI, please run:|^You are not logged into any |^gh: To use GitHub CLI in /, loggedOut],
    // Before the account is blamed: GitHub answers 403 to this too.
    ["too_often", /^(?:pull request create failed: )?(?:GraphQL: |gh: |HTTP \d+: ).*(?:\brate limit\b|submitted too quickly)|^HTTP 429\b|^gh: .*\(HTTP 429\)/i, () => "GitHub 说问得太勤，等一会儿再试。"],
    ["not_allowed", /^(?:pull request create failed: )?GraphQL: .*(?:does not have the correct permissions|Resource not accessible)|^HTTP 403: |^gh: .*\(HTTP 403\)/, mayNot],
    ["offline", /^error connecting to |^(?:pull request create failed: )?(?:Post|Get) "https:\/\/[^"]*": .*(?:dial tcp|timeout|refused|reset|no such host)/, unreached],
    ["nothing_new", /^(?:pull request create failed: )?GraphQL: .*No commits between /, () => "这条分支和主线比，没有新的提交，没有可提的。"],
  ],
};
const LOOKED = 20_000;
/** The last lines of an output, without colours and without what a cut went through: half a credential has no shape to be known by. */
const linesOf = (output: string): string[] => {
  const end = output.slice(-LOOKED), whole = end.length < output.length ? end.includes("\n") ? end.slice(end.indexOf("\n")) : "" : end;
  return shownText(whole.replace(/\u001b\[[0-9;]*m/g, ""), LOOKED).split(/\r?\n/).map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean);
};
/** Refused for the account or for what is in it, and no rule of the repository: what GitHub says of it is quoted. */
const OWN_REASON = /^remote: error: GH0(?!06|13)\d+/;
/** The last line that says why: one command may try again and again. */
const causeIn = (lines: readonly string[], by: "git" | "gh"): Known | undefined => {
  for (const line of [...lines].reverse()) {
    if (OWN_REASON.test(line)) return undefined;
    const found = LINES[by].find(([, words]) => words.test(line));
    if (found && !(line.startsWith("! [remote rejected]") && lines.some(value => OWN_REASON.test(value)))) return found;
  }
  return undefined;
};
/** Why `git` or `gh` of the service's own failed, in plain words; null when its words are none of those known. */
export const whyServiceFailed = (words: string, by: "git" | "gh"): { reason: Cause; says: string } | null => {
  const found = causeIn(linesOf(words), by);
  return found ? { reason: found[0], says: found[2]("服务那台电脑") } : null;
};

/** What `git push` and `gh` write of a failure in lines of their own; and those of them that say only that there was one. */
const ERROR = { git: /^(?:(?:remote: )?(?:fatal|error): |! \[|Host key verification failed)/, gh: /^(?:GraphQL: |gh: |X |HTTP \d|pull request create failed|none of the git remotes |must |could not |failed to )/ } as const;
const EMPTY = /^hint:|^error: failed to push some refs|^fatal: Could not read from remote repository|^Please make sure you have the correct|^and the repository exists/;
const QUOTED = 160;
/** What stands before the help a program gives with an option it does not know. */
const beforeHelp = (lines: readonly string[]) => { const at = lines.findIndex(line => /^usage: +(?:gh|git) /i.test(line)); return at > 0 ? lines.slice(0, at) : lines; };
/** Of an address, not what is asked of it: a signature stands there, and has no shape to be known by. */
const withoutQuery = (line: string) => line.replace(/(\b[a-z][a-z\d+.-]*:\/\/[^\s?#'"]*)[?#][^\s'"]*/gi, "$1?…");
/** The line that says what went wrong, as it was written; null when there is none. */
const quoted = (lines: readonly string[], by: "git" | "gh"): string | null => {
  const said = lines.filter(line => !EMPTY.test(line)), errors = said.filter(line => ERROR[by].test(line));
  // GitHub's own number for it, before what git makes of that.
  const line = errors.find(value => /^remote: error: GH\d+/.test(value)) ?? errors.at(-1) ?? beforeHelp(said).at(-1), shown = line && withoutQuery(line);
  return shown ? shown.length > QUOTED ? `${shown.slice(0, QUOTED - 1)}…` : shown : null;
};

/** Cheap and generous: whether it is worth reading the whole of a command. */
export const mayTell = (text: string): boolean => /\bgh\b/.test(text) || /\bgit\b/.test(text) && /\bpush\b/.test(text);
/** Before the program itself: settings, and words of the shell or of a program that runs another. */
const BEFORE = /^(?:\w+=\S*|[{(!]|env(?: -u \S+| -\S+)*|command|exec|sudo|time|nohup|if|then|else|elif|do|while|until|g?timeout(?: -\S+)* \S+) +/;
interface Does { pushes: boolean; asks: boolean; opens: boolean }
/** Adds what one command of a line does of these. */
function doing(command: string, done: Does, depth: number): void {
  let rest = command;
  for (let n = 0; n < 3; n++) rest = rest.replace(/\$\([^()]*\)/g, "…");
  // What stands in quotes is one word, whatever is in it.
  rest = rest.replace(/\\\r?\n/g, " ").replace(/"((?:[^"\\]|\\[^])*)"|'([^']*)'/g, (_, two?: string, one?: string) => { const word = two ?? one ?? ""; return /^[\w./:=@-]+$/.test(word) ? word : "…"; }).replace(/\s+/g, " ").trim();
  for (let before = BEFORE.exec(rest); before; before = BEFORE.exec(rest)) rest = rest.slice(before[0].length);
  const words = rest.split(" "), program = words.shift()!.split("/").at(-1)!;
  if (/^(?:ba|z|da)?sh$/.test(program) && depth < 3) { const from = command.search(/(?<=^|[\s/])(?:ba|z|da)?sh\s+-/); if (from >= 0) for (const one of commandsOf(command.slice(from)) ?? []) if (one !== command) doing(one, done, depth + 1); return; }
  if (program !== "git" && program !== "gh") return;
  while (words[0]?.startsWith("-")) { const option = words.shift()!; if (/^(?:-[cCR]|--repo)$/.test(option)) words.shift(); }
  const has = (option: RegExp) => words.some(word => option.test(word));
  if (has(/^--help$/)) return;
  if (program === "git") { if (words[0] === "push" && !has(/^(?:--dry-run|-n)$/)) done.pushes = true; return; }
  if (!["pr", "api", "repo", "auth"].includes(words[0]!)) return;
  done.asks = true;
  if (words[0] === "pr" ? /^(?:create|new|reopen)$/.test(words[1] ?? "") && !has(/^(?:-h|--dry-run)$/)
    : words[0] === "api" && (/\bcreatePullRequest\b/.test(command) || /\bpulls\b/.test(command) && has(/^(?:-[fF].*|--(?:raw-)?field.*|--input.*|-X=?POST|--method=POST|POST)$/))) done.opens = true;
}
/** What a command line does of these, by the programs it runs and not by the words it holds: a search, a message and a help text name them too. */
function does(text: string): Does {
  const done: Does = { pushes: false, asks: false, opens: false };
  for (const command of text.length > LOOKED ? [] : commandsOf(text) ?? []) doing(command, done, 0);
  return done;
}
/** It names one, and was not seen to run it: perhaps the line was not read as the shell reads it. */
const names = (text: string, lacks: "push" | "open") => lacks === "push" ? /\bgit\b/.test(text) && /\bpush\b/.test(text) : /\bgh\b/.test(text) && /\bpr\b|\bapi\b/.test(text) && /\bcreate|\bnew\b|\bpulls\b/.test(text);

/**
 * Why the Turn did not get it there, by the last of its commands that says so: what failed first and went through afterwards is no reason. `push`: the
 * commits are not on GitHub; `open`: they are, and there is no pull request. What only asked GitHub something (`gh auth status`, `gh pr view`) says why
 * nobody got on from there: where nothing was pushed, and for the pull request before a line nobody here knows. `tried` is null when that cannot be told.
 */
export function whyNotDone({ commands, all }: TurnCommands, lacks: "push" | "open"): { says: string | null; tried: boolean | null } {
  let known: string | null = null, heard: string | null = null, line: string | null = null, tried = false, perhaps = false;
  const by = lacks === "push" ? "git" : "gh";
  for (const { text, output, exitCode } of commands) {
    const { pushes, asks, opens } = does(text), doing = lacks === "push" ? pushes : opens;
    const maybe = !doing && names(text, lacks);
    // Once the commits are there, whatever kept them from it before is over.
    if (!doing && !asks && !maybe) continue;
    tried ||= doing; perhaps ||= maybe;
    const lines = linesOf(output), failed = exitCode !== null && exitCode !== 0;
    // Only what failed, in words that are nobody else's.
    if (maybe && failed) { const cause = causeIn(lines, by); if (cause) { known = cause[2]("会话里"); line = null; } }
    if (doing) {
      const silent = failed && !lines.length && by === "gh" ? exitCode === 4 ? loggedOut : exitCode === 127 ? noGh : null : null, cause = causeIn(lines, by)?.[2] ?? silent;
      // Where its end was handed on to another command (`| tail`), it says 0 whatever became of it.
      const wrong = failed || lines.some(value => ERROR[by].test(value));
      if (cause) { known = cause("会话里"); line = null; }
      else if (wrong) { const words = quoted(lines, by); known = null; line = words && `${lacks === "push" ? "" : "开 PR 时"}报错：${words}`; }
      // How it ended is not known where the engine did not let it run.
      else if (exitCode === 0) known = heard = line = null;
    }
    if (asks && !opens) {
      const cause = causeIn(lines, "gh");
      // The words of a pull request are shown to whoever asks for them.
      if (cause && ["not_logged_in", "no_gh", "offline", "wrong_repository", "too_often"].includes(cause[0]) && (failed || output.length < 1_000)) heard = cause[2]("会话里");
      else if (exitCode === 0) heard = null;
    }
  }
  return { says: known ?? (lacks === "push" ? line ?? (tried ? null : heard) : heard ?? line), tried: tried || (all && !perhaps ? false : null) };
}
