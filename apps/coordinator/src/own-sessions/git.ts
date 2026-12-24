import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, rmdir, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnSessionBranch, OwnSessionChanges, OwnSessionPullRequest } from "@evoloop/contracts/own-sessions";
import { DomainError } from "@evoloop/contracts/ports";

/**
 * Git and `gh` for own Sessions. Every call is an argument list without a shell; a branch name is a string the user chose, so it
 * is checked as a ref before git sees it and is never where an option could be read.
 */
export interface CommandOptions { cwd: string; env?: NodeJS.ProcessEnv | undefined; timeoutMs?: number | undefined; signal?: AbortSignal | undefined }
const run = (file: string, args: readonly string[], options: CommandOptions): Promise<string> => new Promise((resolve, reject) => {
  execFile(file, [...args], { cwd: options.cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", ...options.env },
    signal: options.signal, timeout: options.timeoutMs ?? 60_000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
    if (!error) return resolve(stdout);
    const said = stderr.trim().split("\n").slice(-4).join(" ").slice(0, 600);
    reject(Object.assign(new Error(said || error.message.slice(0, 600)), { code: error.code }));
  });
});
export const git = (cwd: string, args: readonly string[], options: Omit<CommandOptions, "cwd"> = {}) => run("git", args, { cwd, ...options });
const line = async (cwd: string, args: readonly string[]) => (await git(cwd, args)).trim();
const attempt = async (cwd: string, args: readonly string[]) => line(cwd, args).catch(() => null);

export async function checkBranchName(repository: string, name: string): Promise<void> {
  const refused = () => new DomainError("INVALID_BRANCH", "这个分支名不能用。");
  if (!name || name.startsWith("-") || name.length > 250) throw refused();
  // Given as a full ref, so that nothing in the name is expanded (`@{-1}`) or read as an option.
  await git(repository, ["check-ref-format", `refs/heads/${name}`]).catch(() => { throw refused(); });
}

interface Worktree { path: string; branch: string | null }
export async function worktrees(repository: string): Promise<Worktree[]> {
  const list: Worktree[] = [];
  for (const block of (await git(repository, ["worktree", "list", "--porcelain", "-z"])).split("\0\0")) {
    const fields = block.split("\0");
    const path = fields.find(value => value.startsWith("worktree "))?.slice(9);
    if (path) list.push({ path, branch: fields.find(value => value.startsWith("branch refs/heads/"))?.slice(18) ?? null });
  }
  return list;
}

/** Local branches and those of `origin`, most recent first, each once. */
export async function branches(repository: string, query = "", limit = 100): Promise<OwnSessionBranch[]> {
  const out = await git(repository, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(committerdate:iso-strict)",
    "refs/heads", "refs/remotes/origin"]);
  const held = new Map((await worktrees(repository)).flatMap(value => value.branch ? [[value.branch, value.path] as const] : []));
  const found = new Map<string, OwnSessionBranch>();
  for (const row of out.split("\n")) {
    const [ref, at] = row.split("\0");
    if (!ref || !at) continue;
    const local = ref.startsWith("refs/heads/");
    const name = local ? ref.slice("refs/heads/".length) : ref.slice("refs/remotes/origin/".length);
    if (name === "HEAD" || name.startsWith("-") || (found.has(name) && !local)) continue;
    if (query && !name.toLowerCase().includes(query.toLowerCase())) continue;
    found.set(name, { name, lastAt: new Date(at).toISOString(), checkedOutAt: held.get(name) ?? null });
  }
  return [...found.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, limit);
}

/** Where a new branch or a look starts: the remote's default branch when it can be had, else the local one. */
export async function startingPoint(repository: string, defaultBranch: string): Promise<{ ref: string; commit: string }> {
  await checkBranchName(repository, defaultBranch);
  await git(repository, ["fetch", "--no-tags", "origin", defaultBranch], { timeoutMs: 30_000 }).catch(() => undefined);
  for (const ref of [`refs/remotes/origin/${defaultBranch}`, `refs/heads/${defaultBranch}`]) {
    const commit = await attempt(repository, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (commit) return { ref, commit };
  }
  throw new DomainError("DEFAULT_BRANCH_MISSING", `仓库里没有默认分支 ${defaultBranch}。`);
}

export const branchTip = (repository: string, branch: string) => attempt(repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
export const directoryExists = async (path: string) => readdir(path).then(() => true, () => false);

/** The worktree root, made if absent, by its real path: worktree paths are compared and granted exactly. */
export async function realRoot(root: string): Promise<string> {
  await mkdir(root, { recursive: true });
  return realpath(root);
}

export interface WorkingCopy {
  mode: "branch_new" | "branch_existing" | "look" | "talk";
  repository: string | null; cwd: string; branch: string | null; baseCommit: string | null;
}
/**
 * Makes the working directory, or finds it made. Called again after a restart for a copy that was not finished: what is half
 * there was made by this service and has had no Session in it, so it is removed and made again.
 */
export async function makeWorkingCopy(copy: WorkingCopy): Promise<void> {
  if (copy.mode === "talk") { await mkdir(copy.cwd, { recursive: true }); return; }
  const repository = copy.repository!;
  if ((await worktrees(repository)).some(value => value.path === copy.cwd))
    await git(repository, ["worktree", "remove", "--force", "--", copy.cwd]);
  await git(repository, ["worktree", "prune"]);
  // An empty directory is left by a `worktree add` that was stopped before it registered anything.
  await rmdir(copy.cwd).catch(() => undefined);
  const add = (args: string[]) => git(repository, ["worktree", "add", ...args], { timeoutMs: 600_000 });
  if (copy.mode === "look") { await add(["--detach", "--", copy.cwd, copy.baseCommit!]); return; }
  const branch = copy.branch!;
  await checkBranchName(repository, branch);
  const tip = await branchTip(repository, branch);
  if (copy.mode === "branch_new") {
    if (tip && tip !== copy.baseCommit) throw new DomainError("BRANCH_TAKEN", `分支 ${branch} 已经有别的内容。`);
    await add(tip ? ["--", copy.cwd, branch] : ["--no-track", "-b", branch, "--", copy.cwd, copy.baseCommit!]);
  } else await add(tip ? ["--", copy.cwd, branch] : ["--track", "-b", branch, "--", copy.cwd, `refs/remotes/origin/${branch}`]);
}

/** `prepare` of the configuration, once, in the new worktree. */
export async function prepareWorkingCopy(cwd: string, argv: readonly string[], signal?: AbortSignal): Promise<void> {
  await run(argv[0]!, argv.slice(1), { cwd, timeoutMs: 600_000, signal });
}

export interface WorkingState { changes: OwnSessionChanges; tree: string; head: string; dirty: boolean }
/**
 * What is not committed, untracked files included, and the tree it would make. Both come from a temporary index, so the
 * worktree's own index is left alone.
 */
export async function workingState(cwd: string): Promise<WorkingState> {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-index-"));
  try {
    const index = join(directory, "index"), env = { GIT_INDEX_FILE: index };
    // The worktree's index, so that unchanged files are not read again. The copy keeps the index's own time: git reads a file
    // again when it is not older than the index, and a newer time on the copy would hide an edit of the same size and second.
    const real = await line(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    try {
      const written = await stat(real);
      await copyFile(real, index);
      await utimes(index, written.atime, Math.floor(written.mtimeMs / 1000));
    } catch { await git(cwd, ["read-tree", "HEAD"], { env }); }
    await git(cwd, ["add", "--all"], { env, timeoutMs: 120_000 });
    const tree = (await git(cwd, ["write-tree"], { env })).trim();
    const head = await line(cwd, ["rev-parse", "HEAD"]);
    let files = 0, added = 0, removed = 0;
    for (const row of (await git(cwd, ["diff", "--numstat", "--no-renames", "-z", "HEAD", tree])).split("\0")) {
      const [plus, minus, path] = row.split("\t");
      if (path === undefined) continue;
      files++; added += Number(plus) || 0; removed += Number(minus) || 0;
    }
    return { changes: { files, added, removed }, tree, head, dirty: files > 0 };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

/** Commits the remote does not have: beyond the branch's copy there, else beyond where the branch started. */
export async function unpushed(cwd: string, branch: string | null, baseCommit: string | null): Promise<number> {
  if (!branch) return 0;
  const remote = await attempt(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);
  const from = remote ?? baseCommit;
  return from ? Number(await line(cwd, ["rev-list", "--count", `${from}..HEAD`])) : 0;
}

const KEPT_DAYS = 7, DISCARDED = "refs/evoloop/discarded";
/** Saves what is about to be thrown away as a commit of its own, under a ref kept for seven days. */
export async function keepDiscarded(cwd: string, id: string, tree: string): Promise<string> {
  const commit = (await git(cwd, ["commit-tree", tree, "-p", "HEAD", "-m", `discarded changes of own session ${id}`], {
    env: { GIT_AUTHOR_NAME: "evoLoop", GIT_AUTHOR_EMAIL: "evoloop@localhost", GIT_COMMITTER_NAME: "evoLoop", GIT_COMMITTER_EMAIL: "evoloop@localhost" } })).trim();
  const ref = `${DISCARDED}/${id}`;
  await git(cwd, ["update-ref", ref, commit]);
  return ref;
}
export async function dropOldDiscarded(repository: string, now: Date): Promise<void> {
  const out = await git(repository, ["for-each-ref", "--format=%(refname)%00%(committerdate:unix)", DISCARDED]);
  for (const row of out.split("\n")) {
    const [ref, at] = row.split("\0");
    if (ref && at && Number(at) * 1000 < now.getTime() - KEPT_DAYS * 86_400_000) await git(repository, ["update-ref", "-d", ref]);
  }
}

/** Removes a worktree this service made. `force` only when its changes are saved or there were none to keep. The branch stays. */
export async function removeWorkingCopy(repository: string | null, cwd: string, force: boolean): Promise<void> {
  // A talk directory is not a worktree: what is in it stays.
  if (!repository) { await rmdir(cwd).catch(() => undefined); return; }
  if ((await worktrees(repository)).some(value => value.path === cwd))
    await git(repository, ["worktree", "remove", ...(force ? ["--force"] : []), "--", cwd], { timeoutMs: 120_000 });
}

/**
 * Whether the pull request is really there: everything committed, the remote branch at the local head, and an open pull request
 * of this branch. What the agent says about it counts for nothing.
 */
export async function pullRequestFacts(cwd: string, branch: string): Promise<{ pullRequest: OwnSessionPullRequest | null; missing: string | null }> {
  const nothing = (missing: string) => ({ pullRequest: null, missing });
  if ((await workingState(cwd)).dirty) return nothing("还有没提交的改动。");
  if (await attempt(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]) !== branch) return nothing(`工作目录不在分支 ${branch} 上。`);
  const head = await line(cwd, ["rev-parse", "HEAD"]);
  const remote = (await git(cwd, ["ls-remote", "origin", `refs/heads/${branch}`], { timeoutMs: 30_000 }).catch(() => "")).split("\t")[0];
  if (remote !== head) return nothing("远端的分支还不是本地这一版。");
  let found: Array<{ number: number; url: string; state: string }>;
  try {
    found = JSON.parse(await run("gh", ["pr", "list", `--head=${branch}`, "--state=open", "--json=number,url,state", "--limit=1"],
      { cwd, timeoutMs: 30_000 }));
  } catch { return nothing("查不到 PR（gh 没装、没登录或读不到）。"); }
  const first = found[0];
  return first ? { pullRequest: { number: first.number, url: first.url, state: "open" }, missing: null } : nothing("这条分支还没有开着的 PR。");
}
