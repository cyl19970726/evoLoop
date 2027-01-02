import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, constants } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, stat, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath, sep } from "node:path";
import { ownSessionUnsaved, type OwnSessionBranch, type OwnSessionChanges, type OwnSessionPullRequest } from "@evoloop/contracts/own-sessions";
import { DomainError } from "@evoloop/contracts/ports";
import type { PullRequestCheck } from "@evoloop/contracts/pull-requests";
import { checkOf } from "../chat-media/pull-requests.js";
import { NO_INDEX } from "../scene/git.js";
import { makePlain, plainDirectory, readPlain, writePlain } from "../scene/plain-files.js";
import { linkAbove } from "../scene/shadow.js";
import { NOT_GITHUB, whyServiceFailed } from "./pull-request-why.js";

/**
 * Git, `gh` and `prepare` for own Sessions. Git and `gh` are argument lists without a shell; a branch name is a string the user
 * chose, so it is checked as a ref before git sees it and is never where an option could be read. None of them is given the
 * service's environment, and git runs no hook: what a repository holds must not reach the service's database or tokens.
 */
export interface CommandOptions { cwd: string; env?: NodeJS.ProcessEnv | undefined; timeoutMs?: number | undefined; maxBuffer?: number | undefined }
/** What the engine's child processes get (adapter-codex-app-server), without the engine's own home. */
const ENV_KEYS = ["HOME", "USER", "LOGNAME", "PATH", "SHELL", "TMPDIR", "TMP", "TEMP", "TZ", "LANG", "LC_ALL", "LC_CTYPE", "TERM",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "http_proxy", "https_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE"];
function environment(also: readonly string[] = [], set: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const key of [...ENV_KEYS, ...also]) { const value = process.env[key]; if (value) out[key] = value; }
  return { ...out, ...set };
}
const run = (file: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number | undefined; maxBuffer?: number | undefined }): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { cwd: options.cwd, env: options.env, timeout: options.timeoutMs ?? 60_000, maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
      encoding: "utf8" }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const said = stderr.trim().split("\n").slice(-4).join(" ").slice(0, 600);
      reject(Object.assign(new Error(said || error.message.slice(0, 600)), { code: error.code, stderr: stderr.slice(-4_000), stdout: stdout.slice(0, 64_000) }));
    });
  });
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
export const git = (cwd: string, args: readonly string[], options: Omit<CommandOptions, "cwd"> = {}) => run("git", [...QUIET, ...args],
  { cwd, timeoutMs: options.timeoutMs, maxBuffer: options.maxBuffer, env: environment(["SSH_AUTH_SOCK"], { GIT_TERMINAL_PROMPT: "0", ...options.env }) });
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
  return defaultTip(repository, defaultBranch);
}
/** The default branch as this computer knows it, without asking the remote. */
export async function defaultTip(repository: string, defaultBranch: string): Promise<{ ref: string; commit: string }> {
  for (const ref of [`refs/remotes/origin/${defaultBranch}`, `refs/heads/${defaultBranch}`]) {
    const commit = await attempt(repository, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (commit) return { ref, commit };
  }
  throw new DomainError("DEFAULT_BRANCH_MISSING", `仓库里没有默认分支 ${defaultBranch}。`);
}

/** Whether the branch ends in that commit, and the working directory has nothing after it: on no branch, or on another, more may be committed there. */
export const endsIn = async (repository: string, cwd: string, branch: string, commit: string): Promise<boolean> =>
  (await Promise.all([branchTip(repository, branch), attempt(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"])])).every(tip => tip === commit);
/** Whether the branch, which the working directory is on, has commits after that one that no push from here took: more is there than on the pull request. False also where that is not known. */
export async function goesPast(repository: string, cwd: string, branch: string, commit: string): Promise<boolean> {
  const tip = await branchTip(repository, branch);
  if (!tip || tip === commit || !await endsIn(repository, cwd, branch, tip)) return false;
  // Asked with every list of Sessions: a commit that is not here is not fetched to be compared with.
  const holds = (older: string, newer: string) => git(cwd, ["merge-base", "--is-ancestor", older, newer], { env: { GIT_NO_LAZY_FETCH: "1" } }).then(() => true, () => false);
  // Pushed a moment ago it may be that GitHub was not asked since.
  return await holds(commit, tip) && !await holds(tip, `refs/remotes/origin/${branch}`);
}
export const branchTip = (repository: string, branch: string) => attempt(repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
export const directoryExists = async (path: string) => readdir(path).then(() => true, () => false);
/** A working directory neither there nor removed: its disk may not be connected, or nobody may read it. One that somebody removed leaves the directory around it. */
export async function outOfReach(directory: string): Promise<boolean> {
  if (await directoryExists(directory)) return false;
  const missing = await stat(directory).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");
  return !missing || !await directoryExists(dirname(directory));
}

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
  // Only this Session's own half-made worktree is cleared (locked, if `add` was cut off). No `prune`: the repository's other
  // worktrees, moved or missing ones included, are the user's.
  if ((await worktrees(repository)).some(value => value.path === copy.cwd))
    await git(repository, ["worktree", "remove", "--force", "--force", "--", copy.cwd]);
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

/**
 * `prepare` of the configuration, in the new worktree. It runs as a process group of its own, so that stopping the service,
 * or the ten minutes running out, ends what it started as well.
 */
export function prepareWorkingCopy(cwd: string, argv: readonly string[], signal?: AbortSignal, timeoutMs = 600_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("stopped"));
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env: environment(), detached: true, stdio: ["ignore", "ignore", "pipe"] });
    let said = "", ended: string | null = null, harder: NodeJS.Timeout | undefined;
    const group = (kind: NodeJS.Signals) => { try { if (child.pid) process.kill(-child.pid, kind); } catch { /* gone already */ } };
    const end = (why: string) => { ended = why; group("SIGTERM"); harder = setTimeout(() => group("SIGKILL"), 3000); };
    const late = setTimeout(() => end("准备命令超过十分钟"), timeoutMs), stopped = () => end("stopped");
    signal?.addEventListener("abort", stopped, { once: true });
    const done = (error: Error | null) => {
      clearTimeout(late); clearTimeout(harder); signal?.removeEventListener("abort", stopped);
      child.stderr?.destroy();
      if (error) reject(error); else resolve();
    };
    child.stderr?.on("error", () => undefined);
    child.stderr?.setEncoding("utf8").on("data", chunk => { said = (said + chunk).slice(-4000); });
    child.on("error", done);
    child.on("exit", code => {
      if (ended) { group("SIGKILL"); return done(new Error(ended)); }
      // What it said last may still be on its way.
      setTimeout(() => done(code === 0 ? null : new Error(said.trim().split("\n").slice(-4).join(" ").slice(0, 600) || `退出码 ${code}`)), 50);
    });
  });
}

export interface WorkingState {
  changes: OwnSessionChanges;
  /** The tree the working content would make. */
  tree: string;
  /** Stands for all of it, what is inside submodules included: two equal marks are the same content. */
  mark: string;
  dirty: boolean;
  /** What `changes.files` counts, those inside submodules by their whole path. */
  names: string[];
  /** Submodules holding changes that are not committed. */
  nested: string[];
  /**
   * The ignored files, and the wholly ignored directories (ending in a slash), those of submodules too; and the directories of submodules
   * that are not checked out, where there are files in one. Nothing saves any of them.
   */
  ignored: string[];
}
async function one(cwd: string): Promise<{ tree: string; names: string[]; added: number; removed: number; head: string; ignored: string[] }> {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-index-"));
  try {
    const index = join(directory, "index"), env = { GIT_INDEX_FILE: index };
    // The worktree's index, so that unchanged files are not read again. The copy keeps the index's own time: git reads a file
    // again when it is not older than the index, and a newer time on the copy would hide an edit of the same size and second.
    const real = join(await gitDirectory(cwd), "index");
    try {
      const { bytes, atime, mtimeMs } = await readPlain(real);
      await writePlain(index, bytes, { atime, mtime: new Date(Math.floor(mtimeMs / 1000) * 1000) });
    } catch { await git(cwd, ["read-tree", "HEAD"], { env }); }
    // Git refuses to add a repository with no commit, and would refuse the whole add with it: those are counted apart.
    const bare: string[] = [];
    for (const path of await untrackedRepositories(cwd)) if (!await attempt(join(cwd, path), ["rev-parse", "--verify", "--quiet", "HEAD"])) bare.push(path);
    await git(cwd, ["add", "--all", "--", ".", ...bare.map(path => `:(exclude,literal)${path}`)], { env, timeoutMs: 120_000 });
    const tree = (await git(cwd, ["write-tree"], { env })).trim();
    const head = await line(cwd, ["rev-parse", "HEAD"]);
    const names = [...bare]; let added = 0, removed = 0;
    for (const row of (await git(cwd, ["diff", "--numstat", "--no-renames", "-z", "HEAD", tree], { env: NO_INDEX })).split("\0")) {
      const [plus, minus, path] = row.split("\t");
      if (path === undefined) continue;
      names.push(path); added += Number(plus) || 0; removed += Number(minus) || 0;
    }
    // Listed as if everything were committed: beside files that are not in the index git names none of the ignored ones of a directory, so
    // from the worktree's own index a `.env` in a new directory shows up only after the commit. The repositories left out above are in too.
    for (const path of bare) await git(cwd, ["update-index", "--add", "--cacheinfo", `160000,${head},${path}`], { env });
    const ignored = (await git(cwd, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "--no-empty-directory", "-z"], { env })).split("\0").filter(Boolean);
    return { tree, names, added, removed, head, ignored };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
/** A line of every tracked file, however many there are. */
const WHOLE_INDEX = 512 * 1024 * 1024;
/** What the index holds only as a pointer to another repository's commit. */
const pointers = async (root: string) => (await git(root, ["ls-files", "--stage", "-z"], { maxBuffer: WHOLE_INDEX })).split("\0")
  .flatMap(row => row.startsWith("160000 ") ? [row.slice(row.indexOf("\t") + 1)] : []);
/** A directory of this worktree. One that is reached through a link, there or on the way, is not: nothing of it is read or written. */
const isWithin = async (root: string, path: string) => !await linkAbove(root, path) && !!(await lstat(join(root, path)).catch(() => null))?.isDirectory();
/** Whether a repository stands where a pointer is. */
const standsIn = async (root: string, path: string) => await isWithin(root, path) && existsSync(join(root, path, ".git"));
/**
 * Submodules checked out in this worktree, nested ones too: a pointer of the index that .gitmodules names. Read one level at a time,
 * since `git submodule status` fails as a whole on an entry of either that the other does not have.
 */
async function submodules(cwd: string, under = ""): Promise<string[]> {
  const root = join(cwd, under);
  if (!existsSync(join(root, ".gitmodules"))) return [];
  // Name and path are apart by a line end here: either may have a space in it.
  const registered = new Set((await attempt(root, ["config", "-z", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"]) ?? "")
    .split("\0").flatMap(row => row.includes("\n") ? [row.slice(row.indexOf("\n") + 1)] : []));
  const found: string[] = [];
  for (const path of await pointers(root)) {
    if (!registered.has(path) || !await standsIn(root, path)) continue;
    const full = under ? `${under}/${path}` : path;
    found.push(full, ...await submodules(cwd, full));
  }
  return found;
}

/** Whether there is a file anywhere in a directory. One that cannot be read may hold some. */
async function holdsFile(directory: string): Promise<boolean> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => null);
  if (!entries || entries.some(entry => !entry.isDirectory())) return true;
  for (const entry of entries) if (await holdsFile(join(directory, entry.name))) return true;
  return false;
}
/**
 * Where the index points at another repository and none is there: git says nothing of files in such a directory, neither untracked nor
 * ignored. Those that hold any, ending in a slash.
 */
async function unseen(root: string): Promise<string[]> {
  const found: string[] = [];
  for (const path of await pointers(root)) {
    const at = join(root, path);
    // A link in its place is an ordinary change, and what it leads to stays.
    if (!await isWithin(root, path) || existsSync(join(at, ".git")) || !await holdsFile(at)) continue;
    found.push(`${path}/`);
  }
  return found;
}

// ---- repositories inside the worktree that are not its submodules: git saves at most a pointer to one ----

const untrackedRepositories = async (root: string) => (await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]))
  .split("\0").flatMap(name => name.endsWith("/") ? [name.slice(0, -1)] : []);
/** Every directory the index has files in: a `git init` inside one of them shows nowhere in the outer repository. */
async function trackedDirectories(root: string): Promise<Set<string>> {
  const found = new Set<string>();
  for (const file of (await git(root, ["ls-files", "-z"], { maxBuffer: WHOLE_INDEX })).split("\0"))
    for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
      const directory = file.slice(0, at);
      if (found.has(directory)) break;
      found.add(directory);
    }
  return found;
}
/**
 * Every directory with a `.git` of its own, whether the outer repository tracks it, points at it or knows nothing of it, those inside
 * submodules too. Ignored ones are among the ignored files.
 */
async function ownRepositories(cwd: string): Promise<string[]> {
  const modules = await submodules(cwd), found: string[] = [];
  for (const path of ["", ...modules]) {
    const root = join(cwd, path);
    for (const name of new Set([...await untrackedRepositories(root), ...await pointers(root), ...await trackedDirectories(root)])) {
      const full = path ? `${path}/${name}` : name;
      if (!modules.includes(full) && await standsIn(cwd, full)) found.push(full);
    }
  }
  return found.sort();
}
/** What one of them may weigh and still be kept whole. */
const KEEP_BYTES = 200 * 1024 * 1024, KEEP_ENTRIES = 100_000;
/** Whether all of a directory can be read and is small enough to keep. */
async function keepable(directory: string): Promise<boolean> {
  const waiting = [directory];
  let bytes = 0, read = 0;
  while (waiting.length) {
    const at = waiting.pop()!;
    const entries = await readdir(at, { withFileTypes: true }).catch(() => null);
    if (!entries || (read += entries.length) > KEEP_ENTRIES) return false;
    for (const entry of entries) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) waiting.push(path);
      else if (entry.isFile()) {
        const readable = await access(path, constants.R_OK).then(() => true, () => false);
        if (!readable || (bytes += (await lstat(path)).size) > KEEP_BYTES) return false;
      }
    }
  }
  return true;
}

/**
 * What is not committed, untracked files included. It comes from a temporary index, so the worktree's own index is left alone.
 * The tree of a worktree says nothing about what is edited inside its submodules, so each of those is read as well.
 */
export async function workingState(cwd: string): Promise<WorkingState> {
  const own = await one(cwd);
  const names = [...own.names], changes = { files: 0, added: own.added, removed: own.removed };
  const nested: string[] = [], inside: string[] = [], ignored = [...own.ignored, ...await unseen(cwd)];
  for (const path of await submodules(cwd)) {
    const at = join(cwd, path), state = await one(at);
    ignored.push(...[...state.ignored, ...await unseen(at)].map(name => `${path}/${name}`));
    inside.push(`${path}\0${state.tree}\0${state.head}`);
    for (const name of state.names) names.push(`${path}/${name}`);
    changes.added += state.added; changes.removed += state.removed;
    if (state.names.length) nested.push(path);
  }
  changes.files = names.length;
  const mark = inside.length ? createHash("sha1").update([own.tree, ...inside].join("\0")).digest("hex") : own.tree;
  return { changes, tree: own.tree, mark, dirty: changes.files > 0, names, nested, ignored };
}

/** The files that differ between two trees `workingState` wrote. */
export async function changedBetween(cwd: string, from: string, to: string): Promise<string[]> {
  return (await git(cwd, ["diff", "--name-only", "-z", "--no-renames", from, to], { env: NO_INDEX })).split("\0").filter(Boolean);
}

/** Commits reachable from HEAD and from no branch here or on the remote: only the worktree points at them. */
const onNoBranch = async (cwd: string) => Number(await line(cwd, ["rev-list", "--count", "HEAD", "--not", "--branches", "--remotes"]));
/**
 * The commit git made of the changes it put aside when a rebase or a merge began (`--autostash`), while that has not come to its end:
 * only a file in this git directory names it.
 */
async function putAside(directory: string): Promise<string[]> {
  const found: string[] = [];
  const names = await Promise.all(["rebase-merge", "rebase-apply"].map(name => readPlain(join(directory, name, "autostash")).then(({ bytes }) => bytes.toString("utf8").trim(), () => "")));
  const commits = names.filter(name => /^[0-9a-f]{40,64}$/.test(name));
  // A merge's is a ref to git, which need not be a file.
  for (const name of [...commits, "MERGE_AUTOSTASH"]) {
    const commit = await inGit({ directory }, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]).then(text => text.trim(), () => "");
    if (commit) found.push(commit);
  }
  return found;
}
/** A file of its own in there is this and the name: `--git-path` would answer with what a link of that name leads to. */
const gitDirectory = (cwd: string) => line(cwd, ["rev-parse", "--absolute-git-dir"]);
/** How many commits go with the worktree unless they are kept: those on no branch, and the changes git put aside, which are one too. */
export const unbranched = async (cwd: string): Promise<number> => await onNoBranch(cwd) + (await putAside(await gitDirectory(cwd))).length;
/** The branch was given a counterpart that git has no copy of: deleted there since, or never fetched as a branch, such as another's pull request. */
const counterpartGone = async (cwd: string, branch: string) => await attempt(cwd, ["config", "--get", `branch.${branch}.merge`]) !== null
  && await attempt(cwd, ["rev-parse", "--verify", "--quiet", `${branch}@{upstream}`]) === null;
/**
 * Commits the remote does not have: beyond the branch's copy there, else beyond where the branch started. One that was there before
 * (`existed`) may have had some at the start already, and so has one that began with commits no remote branch has: of it all count that
 * none has, where git has seen any. Not where its counterpart is gone: what was there, merged as one commit perhaps, cannot be told any more.
 */
export async function unpushed(cwd: string, branch: string | null, baseCommit: string | null, existed = false): Promise<number> {
  if (!branch) return onNoBranch(cwd);
  const remote = await attempt(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);
  const seen = async (...having: string[]) => !!await attempt(cwd, ["for-each-ref", "--count=1", ...having, "refs/remotes"]);
  const everywhere = !remote && (existed || !!baseCommit && !await seen("--contains", baseCommit)) && await seen() && !await counterpartGone(cwd, branch);
  const from = remote ? [remote] : everywhere ? ["--remotes"] : baseCommit ? [baseCommit] : null;
  return from ? Number(await line(cwd, ["rev-list", "--count", "HEAD", "--not", ...from])) : 0;
}
/**
 * Commits of the branch, whatever is checked out, that its copy on the remote did not have when git last saw it. Null when git has seen none, or it
 * cannot be read. After a push to an address instead of `origin` this copy is an old one, and commits that are there count here all the same.
 */
export async function aheadOfRemote(cwd: string, branch: string): Promise<number | null> {
  const count = await attempt(cwd, ["rev-list", "--count", `refs/remotes/origin/${branch}..refs/heads/${branch}`]);
  return count === null ? null : Number(count);
}

// ---- git directories that go with the worktree: its submodules', checked out or not ----
// The rule: whatever git directory is removed with the worktree, the commits in it that its remote lacks are listed and saved.

const unsavedName = (path: string) => `${path}/（${ownSessionUnsaved}）`;
/** One of them. `checkout` is its working directory where one is left. */
export interface InnerGit { name: string; directory: string; checkout: string | null }
/** `beyond`: the names of those that take their history from somewhere else, so that git would read and write there. None of it is packed. */
interface Inner { found: InnerGit[]; beyond: string[] }
/** Not where history is: people do put links there, or keep one of these for many repositories. What is in `modules` is looked at by itself. */
const NO_HISTORY = ["config", "hooks", "info", "lfs", "modules", "rr-cache"];
/** Whether a git directory names another as the one its history is in, or has a link where history is. One that cannot be read may. */
async function leadsAway(directory: string): Promise<boolean> {
  const linked = async (at: string, but: readonly string[]): Promise<boolean> => {
    const entries = await readdir(at, { withFileTypes: true }).catch(() => null);
    if (!entries || entries.some(entry => entry.isSymbolicLink() && !but.includes(entry.name))) return true;
    for (const entry of entries) if (entry.isDirectory() && !but.includes(entry.name) && await linked(join(at, entry.name), [])) return true;
    return false;
  };
  return !!await lstat(join(directory, "commondir")).catch(() => null) || linked(directory, NO_HISTORY);
}
/** Those kept inside a worktree's git directory, whatever is checked out. A link in there leads to a repository that does not go with the worktree. */
async function stored(own: string): Promise<Inner> {
  const found: InnerGit[] = [], beyond: string[] = [];
  const store = async (folder: string, under: string) => {
    if (!await plainDirectory(folder).catch(() => false)) return;
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const directory = join(folder, entry.name), name = under ? `${under}/${entry.name}` : entry.name;
      // A submodule's name may hold slashes; its own submodules are kept inside it.
      if (!existsSync(join(directory, "HEAD"))) { await store(directory, name); continue; }
      if (await leadsAway(directory)) beyond.push(name); else found.push({ name, directory, checkout: null });
      await store(join(directory, "modules"), name);
    }
  };
  await store(join(own, "modules"), "");
  return { found, beyond };
}
/**
 * Those of the submodules at work, those left in the worktree's own store, and any a `.git` file of `repositories` points to there. What a `.git`
 * file points to elsewhere stays when the worktree goes: it is another's, and nothing is taken from it or written to it. One of `repositories`
 * that is a further worktree of a submodule here has its history in that one, and its files are packed with its directory.
 */
async function innerGitDirectories(cwd: string, repositories: readonly string[]): Promise<Inner> {
  const own = await realpath(await line(cwd, ["rev-parse", "--absolute-git-dir"])), kept = await stored(own), modules = await submodules(cwd), tree = await realpath(cwd);
  const found = new Map<string, InnerGit>(), beyond = new Set(kept.beyond);
  const add = async (name: string, checkout: string) => {
    const directory = await realpath(await line(checkout, ["rev-parse", "--absolute-git-dir"]));
    // In the worktree itself: a `.git` that is a directory, and in it those of the submodules of that one.
    const goes = [own, tree].some(at => directory.startsWith(`${at}${sep}`));
    if (!goes || found.has(directory)) return;
    if (!await leadsAway(directory)) found.set(directory, { name, directory, checkout }); else if (modules.includes(name)) beyond.add(name);
  };
  for (const path of modules) await add(path, join(cwd, path));
  for (const one of kept.found) if (!found.has(one.directory)) found.set(one.directory, one);
  for (const path of repositories) {
    const checkout = join(cwd, path);
    if (!(await lstat(join(checkout, ".git")).catch(() => null))?.isFile()) continue;
    await add(path, checkout).catch(() => undefined);
  }
  return { found: [...found.values()], beyond: [...beyond].sort() };
}
/** Run in the directory itself: what it says of its working directory may name one that is gone. */
const inGit = (inner: Pick<InnerGit, "directory">, args: readonly string[], options: Omit<CommandOptions, "cwd"> = {}) =>
  git(inner.directory, ["--git-dir", inner.directory, "--work-tree", inner.directory, ...args], options);
/** A read that fails counts as having some: saving it then either works or says why, and nothing is removed. */
const hasLocal = async (inner: InnerGit, from: readonly string[]) =>
  (await inGit(inner, ["rev-list", "-n1", ...from, "--not", "--remotes"]).catch(() => "unreadable")).trim() !== "";
/**
 * Which of them to bundle, and the names of those whose commits the owner is shown: on a ref (stashes and tags too), at HEAD, pointed at, or
 * put aside. Bundled too: what only the reflog still holds, and changes that are not committed (`changed`).
 */
async function withLocal(all: readonly InnerGit[], pointed: ReadonlyMap<string, string>, changed: readonly string[]): Promise<{ inner: InnerGit[]; submoduleCommits: string[] }> {
  const inner: InnerGit[] = [], submoduleCommits: string[] = [];
  for (const one of all) {
    const at = pointed.get(one.name);
    const shown = await hasLocal(one, ["--exclude=refs/evoloop/*", "--all"]) || (await putAside(one.directory)).length > 0 ||
      !!at && !!(await inGit(one, ["rev-list", "-n1", at, "--not", "--remotes"]).catch(() => "")).trim();
    if (shown) submoduleCommits.push(one.name);
    if (shown || changed.includes(one.name) || await hasLocal(one, ["--all", "--reflog"])) inner.push(one);
  }
  return { inner, submoduleCommits: submoduleCommits.sort() };
}
/**
 * What is left of a worktree whose working directory somebody removed: its own git directory, until git forgets the worktree. The commits
 * only it points at are read and saved there as in the worktree. Null when git knows nothing of the worktree.
 */
export async function leftBehind(repository: string, cwd: string): Promise<{ directory: string; inner: InnerGit[]; submoduleCommits: string[]; unsaved: string[] } | null> {
  const root = join(await line(repository, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), "worktrees");
  for (const name of await readdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; })) {
    const directory = join(root, name), at = await readPlain(join(directory, "gitdir")).then(({ bytes }) => bytes.toString("utf8").trim(), () => "");
    if (!at || resolvePath(directory, at) !== join(cwd, ".git")) continue;
    const { found, beyond } = await stored(directory);
    return { directory, ...await withLocal(found, new Map(), []), unsaved: beyond.map(unsavedName) };
  }
  return null;
}
/** The commit each pointer of the index stands at, those of submodules too, by path. */
async function pointedAt(cwd: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const path of ["", ...await submodules(cwd)])
    for (const row of (await git(join(cwd, path), ["ls-files", "--stage", "-z"], { maxBuffer: WHOLE_INDEX })).split("\0"))
      if (row.startsWith("160000 ")) found.set(`${path ? `${path}/` : ""}${row.slice(row.indexOf("\t") + 1)}`, row.split(" ")[1]!);
  return found;
}

// ---- ignored files: not saved with the rest, so the owner is told of those that are new ----

/** Changed files named one by one inside one ignored directory; past this the directory stands for them. */
const NAMED_INSIDE = 20;
/** Entries read inside one ignored directory; what lies past this is not known, so it counts as changed. */
const READ_INSIDE = 200_000;

const baseline = async (cwd: string) => join(await gitDirectory(cwd), "evoloop-ignored.json");
/** Name to size and time; a wholly ignored directory is one entry. */
async function withTimes(cwd: string, ignored: readonly string[]): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of ignored) {
    if (name.endsWith("/")) { found[name] = ""; continue; }
    const at = await lstat(join(cwd, name)).catch(() => null);
    if (at) found[name] = `${at.size}:${at.mtimeMs}`;
  }
  return found;
}
/** What `prepare` left, kept in the worktree's own git directory, which goes when the worktree goes. */
export async function rememberIgnored(cwd: string): Promise<void> {
  // What git cannot take in, such as a file nobody may read, must not keep the Session from being made: then all that is ignored counts as new at the end.
  const { ignored } = await workingState(cwd).catch((error: Error) => { console.warn(`Ignored files of an own Session were not noted: ${error.message}`); return { ignored: [] }; });
  await writePlain(await baseline(cwd), JSON.stringify(await withTimes(cwd, ignored)));
}
/**
 * The files of one directory written, or put there, since `since`. `all` is false when there may be more than those named.
 * A newer change time alone counts only for a file with one name: a package manager linking a file elsewhere changes it too.
 */
async function changedInside(cwd: string, directory: string, since: number): Promise<{ names: string[]; all: boolean }> {
  const names: string[] = [], waiting = [directory];
  let read = 0;
  while (waiting.length) {
    const at = waiting.pop()!;
    const entries = await readdir(join(cwd, at), { withFileTypes: true }).catch(() => null);
    if (!entries || (read += entries.length) > READ_INSIDE) return { names, all: false };
    const files = entries.filter(entry => !entry.isDirectory()).map(entry => `${at}${entry.name}`);
    for (const entry of entries) if (entry.isDirectory()) waiting.push(`${at}${entry.name}/`);
    const facts = await Promise.all(files.map(file => lstat(join(cwd, file)).catch(() => null)));
    files.forEach((file, index) => {
      const fact = facts[index];
      if (fact && (fact.mtimeMs >= since || fact.ctimeMs >= since && fact.nlink === 1)) names.push(file);
    });
    if (names.length > NAMED_INSIDE) return { names, all: false };
  }
  return { names, all: true };
}
export interface NewIgnored {
  names: string[];
  partial: string[];
  /** Size and times of each file in `names`, so that one changed again gives another mark. */
  stamps?: string[];
  /** The repositories that are packed whole: one that appears after the look is another mark. */
  repositories?: string[];
}
/**
 * Ignored files and directories that appeared or changed since the worktree was made. In a directory that was already there the
 * files themselves are named; one with more than can be named is in `partial` instead.
 */
export async function newIgnored(cwd: string, ignored: readonly string[]): Promise<NewIgnored> {
  const file = await baseline(cwd);
  const kept = await readPlain(file).catch(() => null), since = kept?.mtimeMs ?? 0;
  let before: Record<string, string> = {};
  try { if (kept) before = JSON.parse(kept.bytes.toString("utf8")) as Record<string, string>; } catch { /* not what was noted: then all of it counts as new */ }
  const names: string[] = [], partial: string[] = [];
  for (const [name, at] of Object.entries(await withTimes(cwd, ignored))) {
    if (before[name] !== at) { names.push(name); continue; }
    if (!name.endsWith("/")) continue;
    const inside = await changedInside(cwd, name, since);
    if (inside.all) names.push(...inside.names);
    else partial.push(name);
  }
  return { names: names.sort(), partial: partial.sort() };
}

/**
 * The mark of a worktree as the owner was shown it: its content, then what was listed as going with it unsaved.
 * `ignored` is the second part of an earlier mark, or what is there now.
 */
export function markOf(content: string, ignored: NewIgnored | string | null): string {
  const part = typeof ignored === "string" ? ignored.slice(ignored.indexOf(".") < 0 ? ignored.length : ignored.indexOf("."))
    : ignored && (ignored.names.length || ignored.partial.length || ignored.repositories?.some(Boolean))
      ? `.${createHash("sha1").update([...ignored.names, "", ...ignored.partial, "", ...ignored.stamps ?? [], "", ...ignored.repositories ?? []].join("\0")).digest("hex").slice(0, 20)}` : "";
  return part ? `${content.slice(0, 40)}${part}` : content;
}
export type Standing = Omit<WorkingState, "nested" | "ignored"> & { ignored: NewIgnored; repositories: string[];
  /** The git directories to bundle before the worktree goes, and the names of those whose commits the owner is shown. */
  inner: InnerGit[]; submoduleCommits: string[] };
/**
 * Everything ending has to look at: what is uncommitted, the repositories of its own to keep whole, what goes unsaved (ignored
 * and new, or a repository too large to keep, which comes first), and one mark for all of it.
 */
export async function standing(cwd: string): Promise<Standing> {
  const state = await workingState(cwd), ignored = await newIgnored(cwd, state.ignored);
  const repositories: string[] = [], unsaved: string[] = [];
  const all = await ownRepositories(cwd);
  for (const path of all) {
    // Sorted, so the one around it came first; packed whole, it has this one in it.
    if (repositories.some(outer => path.startsWith(`${outer}/`))) continue;
    if (await keepable(join(cwd, path))) repositories.push(path); else unsaved.push(unsavedName(path));
  }
  const stamps: string[] = [];
  for (const name of ignored.names) {
    if (name.endsWith("/")) continue;
    const info = await lstat(join(cwd, name)).catch(() => null);
    stamps.push(info ? `${info.size}:${info.mtimeMs}:${info.ctimeMs}` : "");
  }
  const { found, beyond } = await innerGitDirectories(cwd, all), { inner, submoduleCommits } = await withLocal(found, await pointedAt(cwd), state.nested);
  // A submodule whose history is kept elsewhere is not packed, so what is not committed in it goes.
  unsaved.push(...[...new Set([...beyond, ...state.nested.filter(path => !inner.some(one => one.name === path))])].map(unsavedName));
  const gone = { names: [...unsaved, ...ignored.names], partial: ignored.partial, stamps };
  const { nested: _dirty, ignored: _all, ...rest } = state;
  return { ...rest, ignored: gone, repositories, inner, submoduleCommits,
    mark: markOf(state.mark, { ...gone, repositories: [...repositories, "", ...submoduleCommits] }) };
}

// ---- what is kept of a worktree that goes ----

const KEPT_DAYS = 7, DISCARDED = "refs/evoloop/discarded", BESIDE = "evoloop-discarded";
const AS_SERVICE = { GIT_AUTHOR_NAME: "evoLoop", GIT_AUTHOR_EMAIL: "evoloop@localhost", GIT_COMMITTER_NAME: "evoLoop", GIT_COMMITTER_EMAIL: "evoloop@localhost" };
const commitOf = async (cwd: string, tree: string, message: string) =>
  (await git(cwd, ["commit-tree", tree, "-p", "HEAD", "-m", message], { env: AS_SERVICE })).trim();
/** Saves what is about to be thrown away as a commit of its own, under a ref kept for seven days. */
export async function keepDiscarded(cwd: string, id: string, tree: string): Promise<string> {
  const ref = `${DISCARDED}/${id}`;
  await git(cwd, ["update-ref", ref, await commitOf(cwd, tree, `discarded changes of own session ${id}`)]);
  return ref;
}
/** Commits that only the worktree pointed at stay under refs of their own, which nothing expires. */
export async function keepCommits(cwd: string, id: string): Promise<void> {
  const tips = [...await onNoBranch(cwd) ? [await line(cwd, ["rev-parse", "HEAD"])] : [], ...await putAside(await gitDirectory(cwd))];
  for (const tip of tips) await git(cwd, ["update-ref", `refs/evoloop/commits/${id}-${tip.slice(0, 12)}`, tip]);
}
/**
 * Short file names for what is saved of directories, since a path written out can pass what a file name may hold. Which is which is
 * listed beside them, in `<list>.json`.
 */
async function listed(directory: string, list: string, kind: string, paths: readonly string[]): Promise<Array<[string, string]>> {
  const names = paths.map((path, n): [string, string] => [`${n + 1}-${createHash("sha1").update(path).digest("hex").slice(0, 12)}.${kind}`, path]);
  await writePlain(join(directory, `${list}.json`), JSON.stringify(Object.fromEntries(names), null, 2));
  return names;
}
/** git and tar write through a link that has the name they are given: they are given one nobody can know before, and what they made then takes its place. */
async function packed(at: string, make: (fresh: string) => Promise<unknown>): Promise<void> {
  const fresh = `${at}.${randomUUID()}`;
  try { await make(fresh); await rename(fresh, at); } catch (error) { await rm(fresh, { force: true }); throw error; }
}
/**
 * A submodule's history lives in the worktree and goes with it, so what is only there is written, history and all, to a
 * bundle in the repository's own git directory, kept as long as the other discarded work.
 */
export async function keepNested(cwd: string, id: string, inner: readonly InnerGit[]): Promise<void> {
  const directory = await makePlain(await line(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), BESIDE, id);
  const files = await listed(directory, "submodules", "bundle", inner.map(one => one.name));
  for (const [n, [file]] of files.entries()) {
    const module = inner[n]!;
    if (module.checkout) {
      const state = await one(module.checkout);
      if (state.names.length) await git(module.checkout, ["update-ref", DISCARDED,
        await commitOf(module.checkout, state.tree, `discarded in submodule of own session ${id}`)]);
    }
    for (const tip of await putAside(module.directory)) await inGit(module, ["update-ref", `refs/evoloop/aside/${tip.slice(0, 12)}`, tip]);
    // A bundle takes refs: what only the reflog or an older stash holds is given one first, in the copy that is about to go.
    const rows = (await inGit(module, ["rev-list", "--parents", "--all", "--reflog", "--not", "--remotes"])).split("\n")
      .filter(Boolean).map(row => row.split(" "));
    const parents = new Set(rows.flatMap(row => row.slice(1)));
    for (const [tip, at] of rows.map(row => row[0]!).filter(sha => !parents.has(sha)).map((sha, at) => [sha, at] as const))
      await inGit(module, ["update-ref", `refs/evoloop/kept/${at}`, tip]);
    await packed(join(directory, file), fresh => inGit(module, ["bundle", "create", fresh, "--all"], { timeoutMs: 600_000 }));
  }
}
/** A repository of its own is packed whole, history, uncommitted and ignored files alike, beside the other discarded work. */
export async function keepRepositories(cwd: string, id: string, paths: readonly string[]): Promise<void> {
  const directory = await makePlain(await line(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), BESIDE, id);
  for (const [file, path] of await listed(directory, "repositories", "tar.gz", paths))
    await packed(join(directory, file), fresh => run("tar", ["-czf", fresh, "-C", cwd, "--", path], { cwd, env: environment(), timeoutMs: 600_000 }));
}
/**
 * Clears these out of a directory, given by its real path. A link that takes its place leads to what is not the service's to clear, and clearing takes
 * a while. So it is entered once, seen to be the one that was meant, and cleared from within, where its name is of no matter any more.
 */
export async function clearWithin(directory: string, names: readonly string[]): Promise<void> {
  const script = 'here=$1; shift; [ "$(pwd -P)" = "$here" ] || exit 0; exec /bin/rm -rf -- "$@"';
  for (let from = 0; from < names.length; from += 200)
    await run("/bin/sh", ["-c", script, "sh", directory, ...names.slice(from, from + 200).map(name => `./${name}`)], { cwd: directory, env: environment(), timeoutMs: 600_000 });
}
export async function dropOldDiscarded(repository: string, now: Date): Promise<void> {
  const old = now.getTime() - KEPT_DAYS * 86_400_000;
  const out = await git(repository, ["for-each-ref", "--format=%(refname)%00%(committerdate:unix)", DISCARDED]);
  for (const row of out.split("\n")) {
    const [ref, at] = row.split("\0");
    if (ref && at && Number(at) * 1000 < old) await git(repository, ["update-ref", "-d", ref]);
  }
  const beside = join(await line(repository, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), BESIDE);
  if (!await plainDirectory(beside)) return;
  const names: string[] = [];
  for (const name of await readdir(beside)) if (((await lstat(join(beside, name)).catch(() => null))?.mtimeMs ?? Infinity) < old) names.push(name);
  await clearWithin(join(await realpath(dirname(beside)), BESIDE), names);
}

/**
 * Removes a worktree this service made, once what was to be kept of it is kept. A removal that was cut off is finished: the
 * directory is the service's own, so what is left of it is cleared by hand. One the user locked stays. The branch stays.
 * `unfinished` is a worktree `add` never completed: git may still hold its own lock on it, and nothing in it is the user's.
 */
export async function removeWorkingCopy(repository: string | null, cwd: string, unfinished = false): Promise<void> {
  // A talk directory is not a worktree: what is in it stays.
  if (!repository) { await rmdir(cwd).catch(() => undefined); return; }
  const registered = async () => (await worktrees(repository)).some(value => value.path === cwd);
  const remove = () => git(repository, ["worktree", "remove", "--force", ...unfinished ? ["--force"] : [], "--", cwd], { timeoutMs: 600_000 });
  if (await registered()) {
    try { await remove(); }
    catch (error) {
      if (/locked/i.test((error as Error).message)) throw error;
      await rm(cwd, { recursive: true, force: true });
      if (await registered()) await remove();
    }
  } else await rm(cwd, { recursive: true, force: true });
}

// ---- what a worktree has now, for another Session that goes on from there ----

const CARRIED = "refs/evoloop/carried", LOST_MS = 86_400_000;
const named = (names: readonly string[]) => `${names.slice(0, 8).join("、")}${names.length > 8 ? ` 等 ${names.length} 处` : ""}`;
/**
 * Keeps what a worktree has now for the Session `id`, what is not committed included, under a ref of its own, and answers the commit the new
 * branch begins with: what is checked out there. The worktree, its index and its branch are left alone. What of it stays there is written into
 * what is kept: `branch`, that Session's own, can have commits that what is checked out has not.
 */
export async function carry(cwd: string, id: string, branch: string | null): Promise<string> {
  const directory = await gitDirectory(cwd), under = (name: string) => existsSync(join(directory, name));
  // Its branch still stands where it was, and what is checked out has a part of its commits.
  if (under("rebase-merge") || under("rebase-apply")) throw new DomainError("INVALID_STATE", "那边有一次变基做到一半，先做完或者撤掉，再从它那里接着做。");
  const state = await workingState(cwd), all = await ownRepositories(cwd);
  const { found, beyond: elsewhere } = await innerGitDirectories(cwd, all), { submoduleCommits } = await withLocal(found, await pointedAt(cwd), state.nested);
  // Submodules and repositories inside with something that is in no commit of this repository.
  const inner = [...new Set([...state.nested, ...submoduleCommits, ...elsewhere, ...all])].sort();
  const beyond = branch ? Number(await attempt(cwd, ["rev-list", "--count", `refs/heads/${branch}`, "--not", "HEAD"])) : 0;
  const notes = [
    beyond ? `那边没停在自己分支的最后，${branch} 上还有 ${beyond} 个提交没带过来。` : "",
    (await putAside(directory)).length ? "那边合并以前先收起来的改动没带过来，还在原来那个会话的目录里。" : "",
    // The files come along, half done; that it was a merge does not.
    ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer"].some(under) ? "那边有一次合并没做完：改到一半的文件带过来了，合并要重新做。"
      : await line(cwd, ["ls-files", "--unmerged"]) ? "那边有冲突没解完，文件带着冲突的记号过来了。" : ""].filter(Boolean);
  const kept = await commitOf(cwd, state.tree, `what own session ${id} begins with\n\n${JSON.stringify({ inner, notes })}`);
  await git(cwd, ["update-ref", `${CARRIED}/${id}`, kept]);
  return line(cwd, ["rev-parse", `${kept}^`]);
}
const left = async (cwd: string) => join(await gitDirectory(cwd), "evoloop-not-carried");
/**
 * Of `names`, which the tree here has otherwise than `kept`, those whose file is not the one kept, byte for byte. A file that was committed before its
 * line endings had a rule is stored anew whenever git looks into it, and whether it does hangs on the times of the file and of the index.
 */
async function notHere(cwd: string, kept: string, names: string[]): Promise<string[]> {
  const same = new Set<string>();
  for (let n = 0; n < names.length; n += 500) {
    const files = new Map<string, string>();
    for (const name of names.slice(n, n + 500)) {
      const found = await lstat(join(cwd, name)).catch(() => null);
      if (found?.isFile()) files.set(name, found.mode & 0o100 ? "100755" : "100644");
    }
    if (!files.size) continue;
    const hashes = (await git(cwd, ["hash-object", "--no-filters", "--", ...files.keys()], { timeoutMs: 600_000 })).split("\n");
    const here = new Set([...files].map(([name, mode], i) => `${mode} blob ${hashes[i]}\t${name}`));
    for (const row of (await git(cwd, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", kept, "--", ...files.keys()])).split("\0")) if (here.has(row)) same.add(row.slice(row.indexOf("\t") + 1));
  }
  return names.filter(name => !same.has(name));
}
/**
 * Lays it out in the worktree just made for that Session: what was not committed is not committed here. What is not here then, whatever git
 * had against it, is written down in the worktree's own git directory (`notCarried`). Does nothing for one that goes on from none.
 */
export async function layOut(cwd: string, id: string): Promise<void> {
  const kept = await line(cwd, ["for-each-ref", "--format=%(objectname)", `${CARRIED}/${id}`]);
  if (!kept) return;
  // Not `-m`: to git a file can be changed as soon as it is checked out, its line endings for one, and that would refuse the whole of it.
  await git(cwd, ["read-tree", "--reset", "-u", "--no-recurse-submodules", "HEAD", kept], { timeoutMs: 600_000 });
  await git(cwd, ["reset", "--quiet"], { timeoutMs: 120_000 });
  const { inner, notes } = JSON.parse(await line(cwd, ["log", "-1", "--format=%b", kept])) as { inner: string[]; notes: string[] };
  const differ = async () => (await changedBetween(cwd, kept, (await workingState(cwd)).tree)).filter(name => !inner.includes(name));
  let files = await differ();
  if (files.length) {
    // Ignored, and tracked there all the same: git has to know of them here too, or nobody would hear of them again.
    const ignored = new Set((await git(cwd, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], { maxBuffer: WHOLE_INDEX })).split("\0"));
    const hidden = files.filter(name => ignored.has(name));
    for (let n = 0; n < hidden.length; n += 500) await git(cwd, ["--literal-pathspecs", "add", "--intent-to-add", "--force", "--", ...hidden.slice(n, n + 500)]);
    if (hidden.length) files = await differ();
    files = await notHere(cwd, kept, files);
  }
  const missing = [files.length ? `没带过来：${named(files)}，还在原来那个会话的目录里。` : "",
    inner.length ? `没带过来：${named(inner)}。那是单独的仓库，里面没提交的和没推的还在原来那个会话的目录里。` : "", ...notes].join("");
  await writePlain(await left(cwd), missing);
}
/** What the Session that this one goes on from had and this one has not, for the owner to read; null when that is nothing. */
export const notCarried = (cwd: string): Promise<string | null> => left(cwd).then(readPlain).then(({ bytes }) => bytes.toString("utf8") || null, () => null);
export const dropCarried = (repository: string, id: string) => git(repository, ["update-ref", "-d", `${CARRIED}/${id}`]);
/** Those of a day ago that no Session waits for: the service was stopped before it wrote the Session down, or after it had laid them out. */
export async function dropLostCarried(repository: string, waiting: ReadonlySet<string>, now: Date): Promise<void> {
  for (const row of (await git(repository, ["for-each-ref", "--format=%(refname:lstrip=3)%00%(committerdate:unix)", CARRIED])).split("\n")) {
    const [id, at] = row.split("\0");
    if (id && at && !waiting.has(id) && Number(at) * 1000 < now.getTime() - LOST_MS) await dropCarried(repository, id);
  }
}

/** What GitHub had of the branch when it was last found not to have all of it (`there`), and what git took it to have (`copy`): that copy may be an old one.
 * `over`: commits that were not there before then got there since, so that why they had not says nothing of the ones that came after. */
interface NotThere { branch: string; at: string; there: string; copy: string; over: string | null }
const notThere = async (cwd: string) => join(await gitDirectory(cwd), "evoloop-not-there.json");
/** Null where nothing was written down of this branch, or something else than that: the Session can write there too. */
const wasNotThere = async (cwd: string, branch: string): Promise<NotThere | null> => {
  const was = await notThere(cwd).then(readPlain).then(({ bytes }) => JSON.parse(bytes.toString("utf8")) as Partial<NotThere> | null, () => null).catch(() => null);
  return was?.branch === branch && [was.at, was.there, was.copy, was.over ?? ""].every(value => typeof value === "string") && !Number.isNaN(Date.parse(was.at!)) ? { ...was, over: was.over ?? null } as NotThere : null;
};
const holds = (cwd: string, older: string, newer: string) => attempt(cwd, ["merge-base", "--is-ancestor", older, newer]).then(value => value !== null);
/** Whether something in `tip` that is in none of these was the branch's own: it ended there once, after it was begun. Another's, merged into it, is in it and was never its end. */
const hasOwn = async (cwd: string, branch: string, tip: string, before: readonly string[]) => {
  const ends = (await attempt(cwd, ["log", "-g", "--format=%H", `refs/heads/${branch}`, "--"]) ?? "").split("\n").filter(Boolean), begun = ends.at(-1);
  if (!begun) return false;
  const more = new Set((await attempt(cwd, ["rev-list", tip, "--not", begun, ...before.filter(Boolean)]) ?? "").split("\n"));
  return ends.some(end => more.has(end));
};
/**
 * What of the branch got to GitHub since it was last found not to be there, as far as git saw it go: all of it, commits before the last ones, or none.
 * Where nothing was written down of that time, all of it is there when git's copy has it. GitHub is not asked.
 */
export async function gotThere(cwd: string, branch: string): Promise<"all" | "some" | "none"> {
  const ahead = await aheadOfRemote(cwd, branch), was = await wasNotThere(cwd, branch);
  if (ahead === null || !was) return ahead === 0 ? "all" : "none";
  const own = `refs/heads/${branch}`;
  // What was there, or was taken to be, before is nothing that got there.
  if (ahead) return await hasOwn(cwd, branch, `refs/remotes/origin/${branch}`, [was.there, was.copy]) ? "some" : "none";
  return was.there && await holds(cwd, own, was.there) || !(was.copy && await holds(cwd, own, was.copy)) ? "all" : "none";
}

/** Why the remote is not at the local head: what it has is an older one of ours. */
export const STILL_OLD = "GitHub 上还是旧的一版。", NOT_PUSHED = "推送没成功，", OLDER = NOT_PUSHED + STILL_OLD;
/** Why it is not there while something is not committed, and why nothing is known though the commits got there. */
export const UNCOMMITTED = "还有没提交的改动。", NOT_FOUND = "查不到 PR，", UNREAD = `${NOT_FOUND}服务那台电脑没登录 GitHub，或者现在连不上。`;
/** The branch there has commits of somebody else; there is no remote to go to; and what is said of one that did not answer and did not say why. */
export const THEIRS = "GitHub 上有本地没有的改动。再试一次，它会先合进来。", NO_REMOTE = "这个仓库没有叫 origin 的远端。", UNREACHED = "连不上 GitHub。";
/**
 * The open pull request of this branch, from the repository its commits go to: somebody else's fork may have a branch of the same name, and so may the
 * repository the user's own fork was made from. With more than one it is the one already recorded. Null when there is none; throws when `gh` cannot
 * say, which is not the same.
 */
export async function openPullRequest(cwd: string, branch: string, recorded: number | null = null, signal?: AbortSignal): Promise<OwnSessionPullRequest | null> {
  const found = JSON.parse(await gh(cwd, ["pr", "list", `--head=${branch}`, "--state=open", "--json=number,url,state,isCrossRepository,headRepositoryOwner", "--limit=20"],
    30_000, signal)) as Array<{ number: number; url: string; isCrossRepository?: boolean; headRepositoryOwner?: { login?: string } | null }>;
  // Where `origin` is the user's own fork, what goes from it to the repository it was forked from is theirs.
  const owner = found.length ? /[/:]([^/:]+)\/[^/]+$/.exec(await attempt(cwd, ["remote", "get-url", "origin"]) ?? "")?.[1]?.toLowerCase() : undefined;
  const byName = found.filter(value => !!owner && value.headRepositoryOwner?.login?.toLowerCase() === owner);
  // None by that name: `origin` may still go by the one its owner had before.
  const ours = byName.length ? byName : found.filter(value => !value.isCrossRepository);
  const one = ours.find(value => value.number === recorded) ?? ours[0];
  return one ? { number: one.number, url: one.url, state: "open" } : null;
}
/** What is not committed, by how many files and which. */
export interface NotCommitted { files: number; names: readonly string[] }
/**
 * Whether the pull request is really there: the remote branch at the local head, and an open pull request of this branch. With something not
 * committed it is there all the same, and `left` says what stands beside it; where it is not there, that is why (`UNCOMMITTED`). What the agent says about it counts for nothing. `mark` is the content that was found committed. `known` is false where
 * GitHub did not answer: then `missing` says why not, and nothing is known to be missing. `again`: it was asked for some time ago, and what is not on
 * GitHub now may have been committed since; that is not said to be a push that failed. `changedSince`: everything was committed when it was asked for,
 * so what is not committed now is newer than the question and no part of the answer.
 */
export async function pullRequestFacts(cwd: string, branch: string, { again = false, changedSince = false, recorded = null, signal }: { again?: boolean; changedSince?: boolean; recorded?: number | null; signal?: AbortSignal } = {}): Promise<{ pullRequest: OwnSessionPullRequest | null; missing: string | null; mark: string; left: NotCommitted | null;
  /** What was committed is on GitHub, and still no pull request was found: none is open, or it could not be asked. */
  pushed: "none" | "unread" | null; known: boolean;
  /** What did not get there though everything is committed: the commits, or the pull request itself. The Turn that was to do it may say why (./pull-request-why.ts). */
  lacks: "push" | "open" | null;
  /** Of commits that did not get there. `went`: ones before them did, since it was last looked at; `since`: from when on a push that failed was one of these, null when that is not known. */
  failing?: { went: boolean; since: string | null } }> {
  const at = new Date().toISOString();
  const state = await workingState(cwd);
  const left = state.dirty && !changedSince ? { files: state.changes.files, names: state.names } : null;
  const nothing = (missing: string, pushed: "none" | "unread" | null = null, known = true, lacks: "push" | "open" | null = null) => ({ pullRequest: null, mark: state.mark, left: null, ...left ? { missing: UNCOMMITTED, pushed: null, known: true, lacks: null } : { missing, pushed, known, lacks } });
  if (await attempt(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]) !== branch) return nothing(`工作目录不在分支 ${branch} 上。`);
  const head = await line(cwd, ["rev-parse", "HEAD"]);
  // Null: the remote could not be asked, which says nothing of what is there. Empty: it has no such branch.
  let unreached = "";
  const copy = await attempt(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]) ?? "", was = await wasNotThere(cwd, branch), got = was && await gotThere(cwd, branch);
  const remote = await git(cwd, ["ls-remote", "origin", `refs/heads/${branch}`], { timeoutMs: 30_000 }).then(said => said.split("\t")[0]!, (error: Error & { stderr?: string }) => { unreached = whyServiceFailed(error.stderr ?? "", "git")?.says ?? UNREACHED; return null; });
  // Where the remote is no repository of GitHub's there can be no pull request, whoever asks; one that was found before may be on another remote.
  if (remote === null) return await attempt(cwd, ["remote", "get-url", "origin"]) ? nothing(unreached, null, unreached === NOT_GITHUB && recorded === null) : nothing(NO_REMOTE);
  if (remote !== head) {
    // Older only where what is there leads to ours. Anything else was put there by somebody else, or is not here to be compared.
    const older = remote !== "" && await attempt(cwd, ["merge-base", "--is-ancestor", remote, head]) !== null;
    // What is there now tells it as well, where git did not see it go.
    const went = !!was && (got !== "none" || older && await hasOwn(cwd, branch, remote, [was.there])), since = went ? was!.at : was?.over ?? null;
    // Without it no more is known than before; and what was there before that is not to be taken for it.
    if (!remote || older) await notThere(cwd).then(file => writePlain(file, JSON.stringify({ branch, at, there: remote, copy, over: since } satisfies NotThere)))
      .catch(() => notThere(cwd).then(file => rm(file, { force: true }))).catch(() => undefined);
    return { ...nothing((again ? "" : NOT_PUSHED) + (!remote ? "GitHub 上还没有这条分支。" : older ? STILL_OLD : THEIRS), null, true, remote && !older ? null : "push"), failing: { went, since } };
  }
  let pullRequest: OwnSessionPullRequest | null;
  try { pullRequest = await openPullRequest(cwd, branch, recorded, signal); }
  catch (error) {
    const why = await whyNoGitHub(error, cwd);
    // There can be none, whoever asks. That this login does not see the repository says nothing of the Session's, which may have opened one.
    return why?.says === NOT_GITHUB && recorded === null ? nothing(why.says, "none") : nothing(why ? NOT_FOUND + why.says : UNREAD, "unread", false);
  }
  if (pullRequest) return { pullRequest, missing: null, mark: state.mark, left, pushed: null, known: true, lacks: null };
  const address = await attempt(cwd, ["remote", "get-url", "origin"]) ?? "";
  return nothing(/^(?:\.{0,2}\/|file:)/.test(address) ? "远端 origin 是这台电脑上的文件夹，不是 GitHub。" : "这条分支还没有开着的 PR。", "none", true, "open");
}

/** Why `gh` could not be asked, by how it ended and what it wrote; null when that says nothing. It answers 4 where it is not logged in. */
async function whyNoGitHub(error: unknown, cwd: string) {
  const { code, message } = error as { code?: unknown; message: string };
  return whyServiceFailed(code === 4 ? "You are not logged into any GitHub hosts." : code === "ENOENT" && await directoryExists(cwd) ? "gh: command not found" : message, "gh");
}

/** What `gh` says of a pull request now. */
export interface PullRequestNow { state: OwnSessionPullRequest["state"]; headRefOid: string | null; mergedAt: string | null; isDraft: boolean;
  /** The branch it goes into; null when `gh` does not say. */
  base: string | null;
  /** Whether it can be merged with the branch it goes into as it is; null while GitHub has not worked it out. */
  mergeable: boolean | null;
  /** All that GitHub names, one that ran again as often as it did; `latest` are those that count, null when GitHub does not let this login see them. */
  checks: PullRequestCheck[]; latest: PullRequestCheck[] | null;
  /** When the last of the checks ended; left out while one is not over, when there is none, and when GitHub does not say of each. */
  doneAt?: string }
/** The same and what is needed to have it tried: asked only for a project that names who tries (./work.ts). */
export interface PullRequestDetails extends Omit<PullRequestNow, "base"> {
  title: string; body: string; base: string;
  /** The commit it is on the main line as; null while it is not merged, or when `gh` does not say. */
  mergeCommit: string | null;
  createdAt: string | null;
  files: string[];
  /** False when there are more files than `gh` names. */
  allFiles: boolean;
  /** All files and lines, also those of files it does not name; null when `gh` does not say every one of the three. */
  size: OwnSessionChanges | null;
}

/**
 * What became of a pull request already recorded. It is asked by its address, which names the host and the repository, so a
 * re-pointed `origin` or another `gh repo set-default` cannot make it read another repository's pull request of the same number.
 * `gh` runs in the repository while it is there (the worktree is gone once the Session ends), else in the temporary directory.
 * Throws when it cannot be told (no network, `gh` not logged in, cut off, an answer not understood): then nothing is known,
 * closed least of all.
 */
export async function pullRequestState(repository: string, url: string, timeoutMs = 20_000, signal?: AbortSignal): Promise<PullRequestNow> {
  const state = "state,headRefOid,baseRefName,mergedAt,isDraft", ask = (fields: string) => askPullRequest(repository, url, fields, timeoutMs, signal);
  try { return pullRequestNow(await ask(`${state},mergeable,statusCheckRollup`)); }
  catch (error) {
    // A login that may read pull requests and no checks is refused all of it: whether it was merged is known all the same.
    if (!/not accessible|must have .*scope|resource .*permission/i.test(String((error as Error).message))) throw error;
    return { ...pullRequestNow(await ask(state)), latest: null };
  }
}
export async function pullRequestDetails(repository: string, url: string, timeoutMs = 20_000, signal?: AbortSignal): Promise<PullRequestDetails> {
  const found = await askPullRequest(repository, url,
    "state,createdAt,headRefOid,mergedAt,mergeCommit,isDraft,title,body,baseRefName,mergeable,files,changedFiles,additions,deletions,statusCheckRollup", timeoutMs, signal);
  const text = (value: unknown) => typeof value === "string" ? value : "", list = (value: unknown) => Array.isArray(value) ? value as unknown[] : [];
  const files = list(found.files).map(value => text((value as { path?: unknown } | null)?.path)).filter(Boolean);
  const size = { files: found.changedFiles, added: found.additions, removed: found.deletions };
  return { ...pullRequestNow(found), title: text(found.title), body: text(found.body), base: text(found.baseRefName),
    createdAt: text(found.createdAt) || null, mergeCommit: text((found.mergeCommit as { oid?: unknown } | null | undefined)?.oid) || null,
    files, allFiles: found.changedFiles === files.length, size: Object.values(size).every(Number.isSafeInteger) ? size as OwnSessionChanges : null };
}
/**
 * What one check of this pull request wrote; null when `checkUrl`, as GitHub gave it, is none of a workflow of the same repository: what others report keeps
 * its log elsewhere.
 */
export async function checkLog(repository: string, url: string, checkUrl: string, timeoutMs = 15_000, signal?: AbortSignal): Promise<string | null> {
  const [, host, name] = /^https:\/\/([^/]+)\/([\w./-]+)\/pull\/\d+$/.exec(url) ?? [], job = host && checkUrl.startsWith(`https://${host}/${name}/`) ? /^actions\/runs\/\d+\/job\/(\d+)$/.exec(checkUrl.slice(`https://${host}/${name}/`.length))?.[1] : undefined;
  if (!job) return null;
  const cwd = await directoryExists(repository) ? repository : tmpdir();
  const ask = (...more: string[]) => gh(cwd, ["api", ...more, `--hostname=${host}`, `repos/${name}/actions/jobs/${job}/logs`], timeoutMs, signal, 64 * 1024 * 1024);
  // Newer ones refuse to hand on colours unless they are told to; older ones do not know the word.
  try { return await ask("--allow-escape-sequences"); }
  catch (error) { if (/unknown flag/i.test((error as Error).message)) return ask(); throw error; }
}
async function askPullRequest(repository: string, url: string, fields: string, timeoutMs: number, signal: AbortSignal | undefined): Promise<Record<string, unknown>> {
  const cwd = await directoryExists(repository) ? repository : tmpdir();
  return JSON.parse(await gh(cwd, ["pr", "view", url, `--json=${fields}`], timeoutMs, signal)) as Record<string, unknown>;
}
/** Killed outright when it takes too long or the service stops: a `gh` that ignores the polite signal must not hold the lookup for ever. */
const gh = (cwd: string, args: readonly string[], timeoutMs: number, signal: AbortSignal | undefined, maxBuffer = 8 * 1024 * 1024) => new Promise<string>((resolve, reject) => {
  execFile("gh", [...args], { cwd, timeout: timeoutMs, signal, killSignal: "SIGKILL", maxBuffer, encoding: "utf8",
    env: environment(["SSH_AUTH_SOCK", "GH_CONFIG_DIR", "GH_HOST"], { GH_PROMPT_DISABLED: "1" }) },
  (error, stdout, stderr) => error ? reject(Object.assign(new Error((stderr.trim() || error.message).slice(0, 300)), { code: error.code })) : resolve(stdout));
});
export const LOGIN_ENDED = "服务那台电脑的 GitHub 登录失效了，要重新登录才能提 PR。";
/**
 * Why no pull request can be opened from this machine, by what `gh` itself does when it is asked for one; null when it can. Throws when that
 * cannot be told (no network, cut off). `gh` answers 4 where it is not logged in, before it asks GitHub anything.
 */
export async function gitHubLogin(repository: string, signal?: AbortSignal, timeoutMs = 5_000): Promise<string | null> {
  try { await gh(repository, ["pr", "list", "--limit=1", "--json=number"], timeoutMs, signal); return null; }
  catch (error) {
    const { code, message } = error as { code?: unknown; message: string };
    if (code === 4) return "服务那台电脑没登录 GitHub，提不了 PR。";
    if (/\bHTTP 401\b/.test(message)) return LOGIN_ENDED;
    // The directory being gone says the same as `gh` being gone.
    if (code === "ENOENT" && await directoryExists(repository)) return "服务那台电脑没装 GitHub 的命令行 gh，提不了 PR。";
    throw error;
  }
}
function pullRequestNow(found: Record<string, unknown>): PullRequestNow {
  const mergedAt = typeof found.mergedAt === "string" && found.mergedAt ? found.mergedAt : null;
  const state = found.state === "MERGED" || mergedAt ? "merged" : found.state === "CLOSED" ? "closed" : found.state === "OPEN" ? "open" : null;
  if (!state) throw new Error(`gh 回了认不得的状态：${String(found.state).slice(0, 40)}`);
  const rollup = Array.isArray(found.statusCheckRollup) ? found.statusCheckRollup as unknown[] : [], { latest, doneAt } = latestOf(rollup);
  return { state, mergedAt, headRefOid: typeof found.headRefOid === "string" && found.headRefOid ? found.headRefOid : null, isDraft: found.isDraft === true, base: typeof found.baseRefName === "string" && found.baseRefName ? found.baseRefName : null,
    mergeable: found.mergeable === "MERGEABLE" ? true : found.mergeable === "CONFLICTING" ? false : null, checks: rollup.map(checkOf), latest, ...doneAt ? { doneAt } : {} };
}
/**
 * One that ran again on the same commit is named twice; as `gh pr checks` does, only the one that began last counts. The same name in another workflow
 * is another check. Begun by a push and by the pull request, it is two as well, and here nothing says which began it: of two runs the one that did not
 * pass is kept, for it may be no older try of the other. One that was cancelled gave way to the next.
 */
function latestOf(rollup: readonly unknown[]): { latest: PullRequestCheck[]; doneAt: string | null } {
  const last = new Map<string, Map<string, { at: string; ended: string | null; check: PullRequestCheck }>>();
  for (const value of rollup) {
    const raw = (value ?? {}) as Record<string, unknown>, check = checkOf(raw), key = JSON.stringify([check.name, raw.workflowName ?? null, "context" in raw]);
    const run = /\/actions\/runs\/(\d+)/.exec(check.detailsUrl ?? "")?.[1] ?? "", runs = last.get(key) ?? new Map<string, { at: string; ended: string | null; check: PullRequestCheck }>();
    last.set(key, runs);
    const at = typeof raw.startedAt === "string" ? raw.startedAt : "", before = runs.get(run);
    // One that waits has no start yet, or that of the year 1: it is newer than any that ran.
    const when = !at || at.startsWith("0001") ? check.status === "pending" ? "9" : "" : at;
    if (!before || when >= before.at) runs.set(run, { at: when, ended: check.status === "pending" ? null : endedAt(raw), check });
  }
  const counted = [...last.values()].map(runs => {
    const each = [...runs.values()].sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
    return each.find(({ check }) => check.status === "failure") ?? each.find(({ check }) => check.status === "pending") ?? each[0]!;
  });
  // One that is not over counts here, also when the one of the same name that did not pass is what is shown.
  const ends = [...last.values()].flatMap(runs => [...runs.values()].map(({ ended }) => ended));
  return { latest: counted.map(({ check }) => check), doneAt: ends.every(at => at !== null) ? ends.sort().at(-1) ?? null : null };
}
/** A commit status is said at once, when it is over: GitHub gives it that one time. A time that is not known is the year 1. */
function endedAt(raw: Record<string, unknown>): string | null {
  const at = "context" in raw ? raw.startedAt : raw.completedAt, ms = typeof at === "string" ? Date.parse(at) : NaN;
  return ms > 0 ? new Date(ms).toISOString() : null;
}

/**
 * Whether `to` is `from` and nothing but the main line merged into it, however often: then it was tried already. The rule is the
 * merge gate's (scripts/release/merge-lineage.mjs): two parents, the second one on the main line, and the tree that merging them
 * gives. What cannot be told is not taken for it: it is tried again.
 *
 * `merged` is the commit it was merged as: whatever else came in with it is on the main line by then too, so it is the main line before
 * that commit that is asked about.
 */
export async function onlyMainAdded(repository: string, defaultBranch: string, number: number, from: string, to: string, merged: string | null = null): Promise<boolean> {
  const fetch = (ref: string) => git(repository, ["fetch", "--no-tags", "origin", ref], { timeoutMs: 30_000 }).catch(() => undefined);
  const commit = (sha: string) => attempt(repository, ["rev-list", "--parents", "-n", "1", `${sha}^{commit}`]);
  const main = merged ? `${merged}^1` : `refs/remotes/origin/${defaultBranch}`, onMain = async (sha: string) => await attempt(repository, ["merge-base", "--is-ancestor", sha, main]) !== null;
  if (![from, to, merged ?? to].every(sha => /^[0-9a-f]{40}$/.test(sha))) return false;
  if (await commit(to) === null) await fetch(`refs/pull/${number}/head`);
  for (let at = to, steps = 0; steps < 50; steps++) {
    if (at === from) return true;
    const [, first, second, more] = (await commit(at) ?? "").split(" ");
    if (!first || !second || more) return false;
    if (!await onMain(second)) { await fetch(defaultBranch); if (!await onMain(second)) return false; }
    const [tree, merged] = await Promise.all([attempt(repository, ["rev-parse", `${at}^{tree}`]), attempt(repository, ["merge-tree", "--write-tree", "--no-messages", first, second])]);
    if (!tree || tree !== merged) return false;
    at = first;
  }
  return false;
}
