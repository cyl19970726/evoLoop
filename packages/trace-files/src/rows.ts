// What one line of a Claude desktop record means: who opened their mouth, and which jobs a line names.
// Only two kinds of line hold someone speaking to the session: `user`, and an `attachment` of type `queued_command` (said while it was busy).
// The same words are copied into queue-operation, api-request-blob and call-started lines; those are never read as speech.

export type Row = Record<string, unknown>;
export type Speaker = "owner" | "session" | "system" | "unclear";
export interface Opening { speaker: Speaker; text: string; by?: string; byId?: string; mayBeFromLink?: true }
export interface Jobs {
  workedPrs: string[]; prs: string[]; workedBranches: string[]; branches: string[]; tasks: string[];
  /** Worktrees someone went into, and which branch each was made for (`tree branch`): most commands name the worktree and never the branch. */
  trees: string[]; made: string[];
  /** The branch pushed last: a pull request opened next is its. */
  pushed: string;
}

export const record = (value: unknown): Row | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Row : null;
export const text = (value: unknown): string => typeof value === "string" ? value : "";
export const blocks = (value: unknown): Row[] => Array.isArray(value) ? value.map(record).filter(item => item !== null) : [];

/** The words of a message, without its tool results and images. */
export function wordsOf(content: unknown): string {
  return typeof content === "string" ? content : blocks(content).filter(block => block.type === "text").map(block => text(block.text)).join("\n");
}

/** What a line that opens a stretch holds, whichever of the two kinds it is. */
export const contentOf = (row: Row): unknown => record(row.message)?.content ?? record(row.attachment)?.prompt;
/** Whether two lines say the same to the letter, with the same pictures, files and pastes. What the host added is not theirs. */
export function sameWords(one: Row, other: Row): boolean {
  const [a, b] = [one, other].map(row => JSON.stringify([partsOf(openingOf(row, false)?.text ?? "").pieces.filter(piece => piece.kind !== "added").map(({ kind, text }) => [kind, text.trim()]), blocks(contentOf(row)).filter(block => block.type !== "text" && block.type !== "tool_result")]));
  return a === b;
}

const HOST_WORDS = /^\s*(?:<local-command-|<command-message\b|\[Request interrupted)/;

function speakerOf(origin: Row | null): Speaker | null {
  if (!origin) return null;
  if (origin.kind === "human") return "owner";
  if (origin.kind === "peer") return "session";
  return origin.kind === "task-notification" ? "system" : "unclear";
}

/**
 * Who starts a new stretch of work with this line, or null when the line only belongs to the stretch before it.
 * The owner is taken only from the mark the host writes. No mark means "unclear", however human the words look:
 * most such lines are the first message another session gave a new one.
 */
export function openingOf(row: Row, subagent: boolean): Opening | null {
  if (row.type === "attachment") {
    const queued = record(row.attachment);
    if (queued?.type !== "queued_command") return null;
    return opening(speakerOf(record(queued.origin) ?? record(row.origin)) ?? "unclear", wordsOf(queued.prompt), record(queued.origin) ?? record(row.origin), row);
  }
  if (row.type !== "user" || row.isCompactSummary === true) return null;
  const content = record(row.message)?.content, origin = record(row.origin), marked = speakerOf(origin);
  if (Array.isArray(content) && !blocks(content).some(block => block.type !== "tool_result")) return null;
  const words = wordsOf(content);
  if (subagent || row.isSidechain === true) return row.isMeta === true ? null : opening("session", words, origin, row);
  if (marked) return opening(marked, words, origin, row);
  if (row.isMeta === true || /^\s*(?:<local-command-|\[Request interrupted)/.test(words)) return null;
  const host = row.hostSaysNotTyped !== undefined || row.turnOrigin === "scheduled" || HOST_WORDS.test(words) || (words !== "" && !partsOf(words).pieces.some(({ kind, text }) => kind !== "pasted" && kind !== "added" && text.trim()));
  return opening(host ? "system" : "unclear", words, null, row);
}

function opening(speaker: Speaker, words: string, origin: Row | null, row: Row): Opening {
  const by = speaker === "session" ? text(origin?.name) : "", byId = speaker === "session" ? text(origin?.from) : "";
  return { speaker, text: words, ...(by ? { by } : {}), ...(byId ? { byId } : {}), ...(row.mayBeFromLink === true ? { mayBeFromLink: true as const } : {}) };
}

/** `pieces`: the same in the order it was written, what the host added last. `before`: the last line said ahead of a piece, which can say what it is: 服务器密码： */
export interface Piece { kind: "said" | "command" | "pasted" | "added"; before: string; text: string }
export interface Said { said: string; pieces: Piece[] }
/** A paste ends only at a tag with the number it began with: any other closing tag may be part of what was pasted, and what follows it is not the speaker's. */
const INSERTED = /<pasted_content\b([^>]{0,400})>(?<paste>[\s\S]*?)(?:<\/pasted_content\1>|$)|^\s*<bash-input>(?<command>[\s\S]*?)(?:<\/bash-input>|$)|<(system-reminder|artifact-view-context|side-sessions-event|bash-stdout|bash-stderr)\b[^>]{0,400}>[\s\S]*?(?:<\/\4\b[^>]{0,400}>|$)/g;

/** What the speaker put in words, apart from what they pasted or typed as a command and what the host added to the same message. */
export function partsOf(words: string): Said {
  const pieces: Piece[] = [], added: string[] = []; let done = 0, before = "";
  const say = (part: string): void => { const text = part.replace(/\n{3,}/g, "\n\n").trim(); if (!text) return; pieces.push({ kind: "said", before, text }); before = text.slice(text.lastIndexOf("\n") + 1); };
  for (const hit of words.matchAll(INSERTED)) {
    say(words.slice(done, hit.index)); done = hit.index + hit[0].length;
    const { paste, command } = hit.groups!;
    if (paste !== undefined) pieces.push({ kind: "pasted", before, text: paste.replace(/^\r?\n/, "") });
    else if (command !== undefined) pieces.push({ kind: "command", before: "", text: command.trim() });
    else added.push(hit[0]);
  }
  if (!done) return { said: words, pieces: [{ kind: "said", before: "", text: words }] };
  say(words.slice(done)); if (added.length) pieces.push({ kind: "added", before: "", text: added.join("\n") });
  return { said: pieces.filter(piece => piece.kind === "said").map(piece => piece.text).join("\n\n"), pieces };
}

// ---------------------------------------------------------------- jobs

const LIMIT = 40;
const REPO = String.raw`[A-Za-z0-9][\w.-]{0,60}\/[\w.-]{1,80}`;
const PR_LINK = new RegExp(String.raw`github\.com\/(${REPO})\/(?:pull|issues)\/(\d{1,6})`, "g");
const PR_WORD = new RegExp(String.raw`(?:(?<![\w/])(${REPO}))?#(\d{1,5})(?![\w])|\bPR[ \t]*#?(\d{1,5})(?![\w])|\/pulls?\/(\d{1,6})(?!\w)`, "gi");
const BRANCH = /(?<![\w./-])(?:feat|fix|docs?|chore|refactor|test|perf|ci|build|style|revert|release|hotfix|codex|claude)\/[\w][\w./-]{1,99}/g;
const TASK = /(?:任务|task)[^\n]{0,24}?(?<![0-9a-z-])([0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)(?![0-9a-z-])/gi;
/** The number before the word: 1a2b3c4d-… 这个任务. Only a whole one, since eight signs could be anything. */
const TASK_BEFORE = /(?<![0-9a-z-])([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-z-])[^\n]{0,24}?(?:任务|task)/gi;
const MAIN = /^(?:main|master|HEAD|)$/;

const add = (list: string[], value: string): void => { if (value && !list.includes(value)) list.push(value); };
export const emptyJobs = (): Jobs => ({ workedPrs: [], prs: [], workedBranches: [], branches: [], tasks: [], trees: [], made: [], pushed: "" });
export const overfull = (jobs: Jobs): boolean => Object.values(jobs).some(list => Array.isArray(list) && list.length > LIMIT);
export const trimmed = (list: readonly string[]): string[] => list.slice(0, LIMIT);
/** A pull request as `owner/name#7`, or `#7` when the line does not say which repository. */
export const pr = (repository: string, number: string | number): string => `${repository}#${Number(number)}`;
const branchName = (value: string): string => value.replace(/^refs\/heads\//, "").replace(/[.,/-]+$/, "");
const looksLikeFile = (value: string): boolean => /\.[A-Za-z]{1,5}$/.test(value);

/** Jobs named in what people say. Naming a job is not working on it. */
export function jobsInWords(words: string, jobs: Jobs): void {
  for (const hit of words.matchAll(PR_LINK)) add(jobs.prs, pr(hit[1]!, hit[2]!));
  for (const hit of words.replace(PR_LINK, " ").matchAll(PR_WORD)) add(jobs.prs, pr(hit[1] ?? "", hit[2] ?? hit[3] ?? hit[4]!));
  for (const hit of words.matchAll(BRANCH)) { const name = branchName(hit[0]); if (!looksLikeFile(name)) add(jobs.branches, name); }
  for (const find of [TASK, TASK_BEFORE]) for (const hit of words.matchAll(find)) add(jobs.tasks, hit[1]!.toLowerCase());
}

const TREE = /(?:^|[\s"'`=/])\.?worktrees\/([^/\s"'`;|&()<>$*]{1,80})/;
const ENTERED = /(?:\bcd|\s-C|--prefix|--cwd)[ =]+["']?[^\s"']*?\.?worktrees\/([^/\s"'`;|&()<>$*]{1,80})/g;
/** The worktree a path is in, by its folder name. */
export const treeOf = (path: string): string => TREE.exec(path)?.[1] ?? "";
export function wentInto(path: string, jobs: Jobs): void { add(jobs.trees, treeOf(path)); }

const CHANGES_ONE = /^(?:checkout|merge|edit|ready|close|reopen|comment|review|update-branch)$/, LOOKS_AT_ONE = /^(?:view|diff|checks)$/;
const TAKES_VALUE = /^(?:-[bBtFmi]|--(?:body|title|subject|milestone|interval))$/;
const unquote = (value: string): string => value.replace(/^["']|["']$/g, "");

/** Jobs named in a command. Making a branch, pushing it or changing a pull request is work; looking at one is not. */
export function jobsInCommand(command: string, jobs: Jobs): void {
  jobsInWords(command, jobs);
  for (const part of command.split(/&&|\|\||[;|\n]/)) {
    const words = part.trim().split(/\s+/).map(unquote), after = (flag: string): string => { const i = words.indexOf(flag); return i >= 0 ? words[i + 1] ?? "" : words.find(word => word.startsWith(`${flag}=`))?.slice(flag.length + 1) ?? ""; };
    const made = (name: string): string => { const branch = branchName(name); if (!/^[\w][\w./-]*$/.test(branch) || MAIN.test(branch)) return ""; add(jobs.workedBranches, branch); return branch; };
    const forTree = (branch: string): void => { const tree = treeOf(part); if (tree && branch) add(jobs.made, `${tree} ${branch}`); };
    const git = words.indexOf("git"), gh = words.indexOf("gh");
    if (git >= 0) {
      if (words.includes("checkout")) made(after("-b"));
      const tree = words.indexOf("worktree", git);
      if (tree > 0 && words[tree + 1] === "add") {
        // `add -b new path [from]` makes the branch; `add path branch` takes one that is there.
        const plain = words.slice(tree + 2).filter((word, i, all) => !word.startsWith("-") && !/^-[bB]$/.test(all[i - 1] ?? "")), there = plain[1] ?? "";
        forTree(made(after("-b") || after("-B") || (/^(?:origin\/|refs\/remotes\/|[0-9a-f]{7,40}$)/.test(there) ? "" : there)));
      }
      if (words.includes("switch")) made(after("-c"));
      const push = words.indexOf("push", git);
      if (push > 0) for (const spec of words.slice(push + 1).filter(word => !word.startsWith("-")).slice(1)) if (!/[<>&$]/.test(spec)) jobs.pushed = made(spec.replace(/^\+/, "").split(":").pop() ?? "") || jobs.pushed;
    }
    if (/new-worktree|worktree:new/.test(part)) forTree(made(after("--branch")));
    if (gh >= 0 && words[gh + 1] === "pr") {
      const verb = words[gh + 2] ?? "", repository = after("-R") || after("--repo"), one = CHANGES_ONE.test(verb) || LOOKS_AT_ONE.test(verb) ? words.slice(gh + 3).map((word, i, all) => TAKES_VALUE.test(all[i - 1] ?? "") ? null : /^()(\d{1,6})$/.exec(word) ?? /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,6})/.exec(word)).find(hit => hit) : null;
      if (verb === "create") jobs.pushed = made(after("--head") || after("-H")) || jobs.pushed;
      if (one) add(CHANGES_ONE.test(verb) ? jobs.workedPrs : jobs.prs, pr(one[1] || (/^[\w.-]+\/[\w.-]+$/.test(repository) ? repository : ""), one[2]!));
    }
    const merged = /merge-gate\.mjs\s+merge\b[^\n]*--pr[ =](\d{1,6})/.exec(part);
    if (merged) add(jobs.workedPrs, pr("", merged[1]!));
  }
  for (const hit of command.matchAll(ENTERED)) add(jobs.trees, hit[1]!);
}

/** The branch a line was written on. Sessions opened outside a repository say HEAD, which names nothing. */
export function branchOfRow(row: Row, jobs: Jobs): void { const name = text(row.gitBranch); if (!MAIN.test(name) && /^[\w][\w./-]{0,120}$/.test(name)) add(jobs.workedBranches, name); }
