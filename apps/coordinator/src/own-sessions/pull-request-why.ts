import type { OwnSessionPullRequestReason } from "@evoloop/contracts/own-sessions";
import { shownText } from "@evoloop/adapter-codex-app-server";

/** A command of the Turn that was to open the pull request. `text` and `output` are as the engine kept them, credentials and all: nothing of them is written down but by `quoted`. */
export interface TurnCommand { text: string; output: string; exitCode: number | null }
/** `all`: every command that may say something was read, so that what is not among them was not done, as far as the engine tells. */
export interface TurnCommands { commands: readonly TurnCommand[]; all: boolean }

type Cause = Extract<OwnSessionPullRequestReason, "not_logged_in" | "no_gh" | "wrong_repository" | "not_allowed" | "offline" | "nothing_new">;
/** Told by what `git` and `gh` write when they fail. */
type Known = readonly [Cause, RegExp, (who: string) => string];
const LOOKED = 20_000;
const NO_GH: Known = ["no_gh", /(?:^|[\s:])gh: (?:command )?not found|command not found: gh\b|\bgh: No such file or directory/im, who => `${who}没装 GitHub 的命令行 gh。`];
const LOGGED_OUT: Known = ["not_logged_in", /\bgh auth login\b|\bnot logged in(?:to| to) any\b|\bset the GH_TOKEN environment variable\b|could not read (?:Username|Password) for|\bAuthentication failed for\b|Permission denied \([^)]*publickey|password authentication (?:was removed|is not supported)/i, who => `${who}没登录 GitHub。`];
/** In order: `gh` offers to log in also where the remote is no GitHub at all, and a refused key is followed by words that read like a wrong repository. */
const CAUSES: readonly Known[] = [
  ["wrong_repository", /none of the git remotes|no git remotes found|does not appear to be a git repository|No configured push destination|No such remote/i, () => "仓库的远端不是 GitHub 上的仓库。"],
  NO_GH,
  ["not_logged_in", /\bHTTP 401\b|\btoken in .* is (?:no longer valid|invalid)|^(?:remote: )?Invalid username or (?:password|token)|\bBad credentials\b/im, who => `${who}的 GitHub 登录失效了，要重新登录。`],
  LOGGED_OUT,
  ["not_allowed", /\bGH006\b|\bGH013\b|\bhook declined\b|\bpush declined\b|protected branch/i, () => "GitHub 不收这次推送，仓库的规矩拦下了。"],
  ["not_allowed", /\bHTTP 403\b|returned error: 403|Resource not accessible|Permission to \S+ denied to|does not have the correct permissions|required scopes|refusing to allow/i, who => `${who}登录的 GitHub 账号没有权限。`],
  ["wrong_repository", /Could not resolve to a Repository|Repository not found|repository '[^'\n]*' not found/i, () => "GitHub 上找不到这个仓库，地址不对，或者登录的账号看不到它。"],
  ["offline", /Could not resolve (?:host|proxy)|error connecting to|Failed to connect to|Couldn't connect to server|(?:Connection|Operation) timed out|Connection (?:refused|reset|closed)|Network is unreachable|\bdial tcp\b|i\/o timeout|TLS handshake timeout/i, who => `${who}连不上 GitHub。`],
  ["nothing_new", /\bNo commits between\b/i, () => "这条分支和主线比，没有新的提交，没有可提的。"],
];
const causeIn = (output: string) => { const end = output.slice(-LOOKED); return CAUSES.find(([, words]) => words.test(end)); };
/** Why `git` or `gh` of the service's own failed, in plain words; null when its words are none of those known. */
export const whyServiceFailed = (words: string): { reason: Cause; says: string } | null => {
  const found = causeIn(words);
  // Said of the service's own directory: nothing was to be opened or pushed there.
  return !found || found[0] === "nothing_new" ? null : { reason: found[0], says: found[2]("服务那台电脑") };
};

/** The line that says what went wrong, as it was written; null when there is none. */
const ERROR = /^\s*(?:(?:remote: )?(?:fatal|error)\b|GraphQL:|gh: |X |! \[|pull request create failed)/i;
const QUOTED = 160;
const quoted = (output: string): string | null => {
  const lines = shownText(output.slice(-LOOKED), LOOKED).split("\n").map(line => line.replace(/\s+/g, " ").trim()).filter(line => line && !/^hint:|failed to push some refs/.test(line));
  const line = lines.filter(value => ERROR.test(value)).at(-1) ?? lines.at(-1);
  return line ? line.length > QUOTED ? `${line.slice(0, QUOTED - 1)}…` : line : null;
};

/** Told by their words alone, wherever they stand in the line. `git -C <directory> push` is one, `git stash push` is none. */
const PUSHES = /\bgit\s+(?:-[cC]\s+(?:"[^"\n]*"|'[^'\n]*'|[^\s"'-]\S*)\s+|--?[^\s"']+\s+)*push\b/;
const GH = String.raw`\bgh\s+(?:(?:-R|--repo)[\s=]\S+\s+)?`, ASKS = new RegExp(`${GH}(?:pr|api|repo|auth)\\b`), OPENS = new RegExp(`${GH}(?:pr\\s+(?:create|new|edit)\\b|api\\b[^\\n]*\\bpulls\\b)`);
export const mayTell = (text: string): boolean => PUSHES.test(text) || ASKS.test(text);

/**
 * Why the Turn did not get it there, by the last of its commands that says so: what failed first and went through afterwards is no reason. `push`: the
 * commits are not on GitHub; `open`: they are, and there is no pull request. What only asked GitHub something (`gh auth status`, `gh pr view`) says why
 * nobody got on from there, before a line nobody here knows. `tried` is null when that cannot be told.
 */
export function whyNotDone({ commands, all }: TurnCommands, lacks: "push" | "open"): { says: string | null; tried: boolean | null } {
  let known: string | null = null, heard: string | null = null, line: string | null = null, tried = false;
  for (const { text, output, exitCode } of commands) {
    const pushes = PUSHES.test(text), asks = ASKS.test(text), doing = lacks === "push" ? pushes : OPENS.test(text);
    // Once the commits are there, whatever kept them from it before is over.
    if (!doing && !asks) continue;
    tried ||= doing;
    const failed = exitCode !== null && exitCode !== 0, found = causeIn(output);
    const by = found ?? (failed && asks && exitCode === 4 ? LOGGED_OUT : failed && asks && exitCode === 127 ? NO_GH : undefined), says = by?.[2]("会话里") ?? null;
    if (doing) {
      // Where its end was handed on to another command (`| tail`), it says 0 whatever became of it.
      known = says; line = null;
      if (!known && failed) { const words = quoted(output); line = words && `${lacks === "push" ? "" : "开 PR 时"}报错：${words}`; }
      if (!known && !failed) heard = null;
    } else if (failed ? by && ["not_logged_in", "no_gh", "offline", "wrong_repository"].includes(by[0]) : by?.[0] === "not_logged_in" && output.length < 1_000) heard = says;
    else if (!failed) heard = null;
  }
  return { says: known ?? heard ?? line, tried: tried || (all ? false : null) };
}
