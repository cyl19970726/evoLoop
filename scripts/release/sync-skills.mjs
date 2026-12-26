// Compare managed workspace skills with the release. Only the stopped-window phase may update a checkout.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";

export const SKILLS_DIR = ".agents/skills";
/** Programs a skill runs out of the workspace itself, not out of the installed release: an old one left there would go on being used. */
export const PROGRAMS = ["apps/canvas"];

const run = (argv, { cwd, capture = true } = {}) => new Promise((resolvePromise, reject) => {
  const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", chunk => { out += chunk; });
  child.stderr.on("data", chunk => { err += chunk; });
  child.on("error", reject);
  child.on("close", code => (code === 0 ? resolvePromise(capture ? out : "") : reject(new Error(`${argv.join(" ")} exited ${code}: ${err.trim().slice(0, 300)}`))));
});

/** Every file under `dir` (relative posix path -> SHA-256), or null when the directory does not exist. */
export async function hashTree(dir) {
  const out = new Map();
  const walk = async (current, prefix) => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(current, entry.name), name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path, name);
      else if (entry.isFile()) out.set(name, createHash("sha256").update(await readFile(path)).digest("hex"));
    }
  };
  try { await walk(dir, ""); } catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return null; throw error; }
  return out;
}

/**
 * What Agents working in `dir` get from a release: the skill files by their path under SKILLS_DIR and the files of PROGRAMS by their path in the repository; null
 * without skills. With `want`, of a program only the files named there: what else lies beside a program is never read as a skill, and using it leaves some.
 */
export async function seatFiles(dir, want) {
  const files = await hashTree(join(dir, SKILLS_DIR));
  if (!files) return null;
  for (const program of PROGRAMS) for (const [name, hash] of await hashTree(join(dir, program)) ?? []) {
    const path = `${program}/${name}`;
    if (want ? want.has(path) : !/(^|\/)(\.canvas|node_modules)\//.test(name)) files.set(path, hash);
  }
  return files;
}

/** The release's files a workspace lacks or has with other content. Files only the workspace has are `leftovers`: also a difference, but never deleted. */
export const differences = (want, have) => [...want.keys()].filter(name => want.get(name) !== have?.get(name)).sort();
/** Files under the workspace's skills that the release does not have: listed for a person to look at, never deleted by a release. */
export const leftovers = (want, have) => [...(have?.keys() ?? [])].filter(name => !want.has(name)).sort();

/**
 * Processes whose working directory is inside `dir` (a Session or a Run that works there): [{ pid, command }]. null when the list cannot be read.
 * Both sides are compared as real paths: `lsof` reports the real directory (on macOS /private/tmp/…), while the configured workspace may be written through a
 * symlink (/tmp/…), and comparing the two as plain strings would call a workspace in use idle.
 */
export async function processesIn(dir, { lister = defaultLister } = {}) {
  let all; try { all = await lister(); } catch { return null; }
  const real = async path => { try { return await realpath(path); } catch { return path; } };
  const roots = new Set([dir, await real(dir)]);
  const inside = cwd => [...roots].some(root => cwd === root || cwd.startsWith(root + sep));
  const out = [], seen = new Map();
  for (const item of all) {
    if (inside(item.cwd)) { out.push(item); continue; }
    if (!seen.has(item.cwd)) seen.set(item.cwd, await real(item.cwd));
    if (inside(seen.get(item.cwd))) out.push(item);
  }
  return out;
}
async function defaultLister() {
  const out = (await run(["lsof", "-a", "-d", "cwd", "-Fpcn"])).split("\n"), list = [];
  let current = null;
  for (const line of out) {
    if (line[0] === "p") current = { pid: Number(line.slice(1)), command: "", cwd: "" };
    else if (line[0] === "c" && current) current.command = line.slice(1);
    else if (line[0] === "n" && current) { current.cwd = line.slice(1); list.push(current); }
  }
  return list;
}

export function checkSkillSync(skillSync) {
  if (skillSync === undefined || skillSync === false) return null;
  if (typeof skillSync !== "object" || !Array.isArray(skillSync.workspaces) || skillSync.workspaces.some(path => typeof path !== "string" || !isAbsolute(path))) throw new Error("config.skillSync.workspaces must be a list of absolute paths");
  if (skillSync.baseBranch !== undefined && (typeof skillSync.baseBranch !== "string" || !skillSync.baseBranch)) throw new Error("config.skillSync.baseBranch must be a branch name");
  if (skillSync.remote !== undefined && (typeof skillSync.remote !== "string" || !skillSync.remote)) throw new Error("config.skillSync.remote must be a remote name");
  const sessions = skillSync.sessions;
  if (sessions !== undefined && (typeof sessions !== "object" || sessions === null || typeof sessions.cli !== "string" || !isAbsolute(sessions.cli) || typeof sessions.project !== "string" || !sessions.project)) throw new Error("config.skillSync.sessions must be { cli: absolute path of the evoloop CLI, project: project id }");
  return skillSync;
}

/**
 * The real "does the Session working here have a Run in progress" source for a release: the coordinator's own read-only state through the agent CLI.
 * `list sessions` gives every Session's working directory, `work board` what each is doing now (a Run or a message Turn; null when idle). A process in the directory
 * is not that signal: a Codex app-server stays resident in another directory, and a Claude Turn is a process only while it runs.
 * Returns async (workspace) => a reason string when a Session whose working directory is the workspace is busy (or being closed), false when all are idle.
 * Throws when either read fails or the answer is not understood: the caller then treats it as "cannot confirm".
 */
export function sessionRunCheck({ cli, project, exec = (...argv) => run(argv) }) {
  const read = async (...args) => JSON.parse(await exec(cli, ...args, "--project", project));
  const real = async path => { try { return await realpath(path); } catch { return path; } };
  return async workspace => {
    const [sessions, board] = await Promise.all([read("list", "sessions"), read("work", "board")]);
    if (!Array.isArray(sessions) || !Array.isArray(board?.sessions)) throw new Error("unexpected session list or work board");
    const want = new Set([workspace, await real(workspace)]);
    const here = [];
    for (const item of sessions) if (typeof item.cwd === "string" && item.state !== "closed" && (want.has(item.cwd) || want.has(await real(item.cwd)))) here.push(item);
    const busy = [];
    for (const item of here) {
      const entry = board.sessions.find(row => row.sessionId === item.id);
      if (!entry) throw new Error(`Session ${String(item.id).slice(0, 8)} is not on the work board`);
      if (entry.current) busy.push(`${entry.current.kind === "run" ? "Run" : "消息轮次"} ${String(entry.current.id).slice(0, 8)}${entry.current.taskTitle ? ` · ${String(entry.current.taskTitle).slice(0, 30)}` : ""}`);
      else if (entry.state && entry.state !== "ready") busy.push(`Session ${String(item.id).slice(0, 8)} 状态 ${entry.state}`);
    }
    return busy.length ? busy.slice(0, 3).join("；") : false;
  };
}

const workspaceGit = (cwd, ...args) => run(["git", "-C", cwd, ...args]);
const readHead = async (git, path) => (await git(path, "rev-parse", "HEAD")).trim();

/**
 * Sync one workspace to the release commit `sha`, whose skills and their programs are `want` (seatFiles of the release).
 * `runActive(path)` answers whether a Session working there has a Run (or message Turn) in progress: a reason string when it has, falsy when not; it throwing counts as "cannot confirm".
 * During release, stoppedWindow records completed drain and stop hooks. Outside that window a live coordinator check is needed for a business branch.
 * Moving a business branch needs this source; without one it stays untouched. The process check below stays as a second guard.
 * Returns { path, result: "consistent" | "updated" | "unsynced", reason?, from?, mode?, fromBranch? }; never throws.
 */
export async function syncWorkspace({ path, sha, want, baseBranch = "main", remote = "origin", git = workspaceGit, lister, runActive, stoppedWindow, rollbackFrom }) {
  try {
    if (!(await stat(path).then(item => item.isDirectory(), () => false))) return { path, result: "unsynced", reason: "目录不存在" };
    try { await git(path, "rev-parse", "--is-inside-work-tree"); } catch { return { path, result: "unsynced", reason: "不是 git 工作区" }; }
    const before = await seatFiles(path, want);
    const diffBefore = differences(want, before);
    const extra = leftovers(want, before);
    if (!diffBefore.length) return extra.length ? leftoverResult(path, extra) : { path, result: "consistent", reason: "技能文件已一致" };
    // Only edits to tracked files block; an untracked file is a leftover, listed and left where it is (git refuses a move that would overwrite one).
    const dirty = (await git(path, "status", "--porcelain", "--untracked-files=no", "--", SKILLS_DIR, ...PROGRAMS)).split("\n").filter(Boolean);
    if (dirty.length) return { path, result: "unsynced", reason: `${dirty.every(line => line.includes(` ${SKILLS_DIR}/`)) ? "技能目录" : "技能目录或它直接跑的程序"}有本地改动（${dirty.length} 项，如 ${dirty[0].trim()}），未动`, differing: diffBefore.length };
    const using = await processesIn(path, { lister });
    if (using === null) return { path, result: "unsynced", reason: "无法列出进程工作目录，不能确认没有在使用，未动", differing: diffBefore.length };
    if (using.length) return { path, result: "unsynced", reason: `正被使用（${using.slice(0, 3).map(item => `${item.command}[${item.pid}]`).join("、")} 的工作目录在这里），未切换`, differing: diffBefore.length };
    if (!stoppedWindow && runActive) {
      let active; try { active = await runActive(path); } catch (error) { return { path, result: "unsynced", reason: `无法确认它的 Session 有没有进行中的 Run（${String(error.message).slice(0, 100)}），未动`, differing: diffBefore.length }; }
      if (active) return { path, result: "unsynced", reason: `它的 Session 有进行中的 Run（${String(active).slice(0, 100)}），未切换`, differing: diffBefore.length };
    }
    const branch = (await git(path, "branch", "--show-current")).trim();
    const head = await readHead(git, path);
    // Agents leave scratch files (untracked) in their workspace; those never block. Only edits to tracked files do: a move could carry them along.
    const changes = (await git(path, "status", "--porcelain", "--untracked-files=no")).split("\n").filter(Boolean);
    if (changes.length && (!branch || branch === baseBranch)) return { path, result: "unsynced", reason: `工作树里已跟踪的文件有改动（${changes.length} 项，如 ${changes[0].trim()}），未动`, differing: diffBefore.length };
    try { await git(path, "cat-file", "-e", `${sha}^{commit}`); } catch {
      try { await git(path, "fetch", "--quiet", remote, sha); } catch (error) { return { path, result: "unsynced", reason: `取不到发布提交 ${sha.slice(0, 8)}（${error.message.slice(0, 120)}）`, differing: diffBefore.length }; }
    }
    let mode, fromBranch;
    const detach = async () => { try { await git(path, "checkout", "--quiet", "--detach", sha); return null; } catch (error) {
      return { path, result: "unsynced", reason: `切到发布提交被 git 拒绝（${error.message.slice(0, 160)}），未动`, differing: diffBefore.length }; } };
    if (branch === "") { const refused = await detach(); if (refused) return refused; mode = "游离提交，改到发布提交"; }
    else if (branch === baseBranch && stoppedWindow && head === rollbackFrom && head !== sha) {
      const refused = await detach(); if (refused) return refused;
      mode = `从 ${branch} 的被回滚提交切到上一发布提交（游离，分支保留）`;
      fromBranch = branch;
    } else if (branch === baseBranch) {
      try { await git(path, "merge", "--ff-only", "--quiet", sha); } catch (error) { return { path, result: "unsynced", reason: `${baseBranch} 不能快进到发布提交（${error.message.slice(0, 120)}）`, differing: diffBefore.length }; }
      mode = `${baseBranch} 快进到发布提交`;
    } else {
      // only one already merged into the release (nothing ahead of it) with a clean work tree is left; the branch stays as it is
      const ahead = Number((await git(path, "rev-list", "--count", `${sha}..HEAD`)).trim());
      if (ahead > 0) return { path, result: "unsynced", reason: `在业务分支 ${branch} 上，有 ${ahead} 个提交不在发布提交里（未合并），不切换分支也不移动它`, differing: diffBefore.length };
      // On a business branch an untracked file may be the agent's unfinished work, and a switch would leave it off its branch: any change blocks here.
      const all = (await git(path, "status", "--porcelain", "--untracked-files=all")).split("\n").filter(Boolean);
      if (all.length) return { path, result: "unsynced", reason: `分支 ${branch} 已合并，但工作树有改动（${all.length} 项，如 ${all[0].trim()}），未动`, differing: diffBefore.length };
      // a business branch: a switch moves HEAD under whoever works here, so it needs a real answer to "is a Run in progress": without a source, nothing moves
      if (!stoppedWindow && !runActive) return { path, result: "unsynced", reason: `在业务分支 ${branch} 上，没有配置能读出 Session 进行中 Run 的来源（skillSync.sessions），不能确认没有在使用，未切换`, differing: diffBefore.length };
      const refused = await detach(); if (refused) return refused;
      mode = `从已合并分支 ${branch} 切到发布提交（游离，分支保留）`; fromBranch = branch;
    }
    const after = await seatFiles(path, want);
    const diffAfter = differences(want, after), extraAfter = leftovers(want, after);
    if (diffAfter.length) return { path, result: "unsynced", reason: `更新后仍有 ${diffAfter.length} 个文件不一致（如 ${diffAfter[0]}）`, from: head.slice(0, 8), differing: diffAfter.length };
    if (extraAfter.length) return { ...leftoverResult(path, extraAfter), mode, from: head.slice(0, 8), ...(fromBranch ? { fromBranch } : {}) };
    return { path, result: "updated", mode, from: head.slice(0, 8), changed: diffBefore.length, ...(fromBranch ? { fromBranch } : {}) };
  } catch (error) { return { path, result: "unsynced", reason: `核对时出错：${error.message.slice(0, 160)}` }; }
}

export async function skippedWorkspaces(workspaces, reason) {
  const rows = [];
  for (const path of workspaces) {
    const head = await readHead(workspaceGit, path).catch(() => null);
    rows.push({ path, result: "unsynced", from: head, to: head, reason });
  }
  return rows;
}

/** Sync every workspace in the list against the release source tree; returns the facts for the release record, with the one-line summary. */
export async function syncSkills({ workspaces, sourceDir, sha, baseBranch, remote, git = workspaceGit, lister, runActive, stoppedWindow, rollbackFrom }) {
  const want = await seatFiles(sourceDir);
  if (!want || !want.size) return { checkedAt: new Date().toISOString(), commit: sha, error: `发布的源码目录里没有 ${SKILLS_DIR}，没有核对`, workspaces: await skippedWorkspaces(workspaces, "发布源码缺少技能文件"), consistent: 0, updated: [], unsynced: [], summary: `技能同步：没有核对（发布里没有 ${SKILLS_DIR}）` };
  const results = [];
  for (const path of workspaces) {
    const from = await readHead(git, path).catch(() => null);
    const result = await syncWorkspace({ path, sha, want, baseBranch, remote, git, lister, runActive, stoppedWindow, rollbackFrom });
    const to = await readHead(git, path).catch(() => null);
    results.push({ ...result, from, to });
  }
  const consistent = results.filter(item => item.result === "consistent").length, updated = results.filter(item => item.result === "updated");
  const unsynced = results.filter(item => item.result === "unsynced").map(({ path, reason, differing }) => ({ path, reason, ...(differing ? { differingFiles: differing } : {}) }));
  const total = consistent + updated.length;
  const extra = results.filter(item => item.leftovers?.length).map(({ path, leftovers: files }) => ({ path, files }));
  return { checkedAt: new Date().toISOString(), commit: sha, files: want.size, consistent: total, updated: updated.map(({ path, mode, from, changed, fromBranch }) => ({ path, mode, from, changedFiles: changed, ...(fromBranch ? { fromBranch } : {}) })), unsynced,
    leftovers: extra, workspaces: results, failed: unsynced.length > 0,
    summary: `技能同步：${workspaces.length} 个工作区，${total} 个一致（其中本次更新 ${updated.length} 个），${unsynced.length} 个未同步${unsynced.length ? "，没同步的要人处理" : ""}` +
      (extra.length ? `；其中 ${extra.length} 个工作区有发布里没有的技能文件（已列出，未删除）` : "") };
}

/** Report missing, extra and changed files, including drift introduced after start. */
/**
 * A workspace whose skills hold files the release does not have: Agents there would read them as skills, so it is not in step, but a release
 * never deletes what it did not put there. A person looks and removes them.
 */
function leftoverResult(path, files) {
  return { path, result: "unsynced", reason: `技能目录里有 ${files.length} 个发布里没有的文件（如 ${files[0]}），席位会把它当技能读到；没删，要人看过后清掉`, leftovers: files, differing: files.length };
}

export async function verifySkills({ workspaces, sourceDir, sha }) {
  const want = await seatFiles(sourceDir);
  if (!want?.size) throw new Error(`发布的源码目录里没有 ${SKILLS_DIR}，没有核对`);
  const results = [];
  for (const path of workspaces) {
    try {
      const have = await seatFiles(path, want);
      const differentFiles = differences(want, have), extraFiles = leftovers(want, have);
      results.push({ path, result: differentFiles.length || extraFiles.length ? "different" : "consistent", differentFiles, ...(extraFiles.length ? { extraFiles } : {}) });
    } catch (error) {
      results.push({ path, result: "unreadable", reason: error.message });
    }
  }
  const differing = results.filter(row => row.result !== "consistent").length, extra = results.filter(row => row.extraFiles?.length).length;
  return { commit: sha, checkedAt: new Date().toISOString(), workspaces: results, failed: differing > 0,
    summary: `技能只读核对：${workspaces.length} 个工作区，${differing} 个存在差异或无法核对${extra ? `，${extra} 个有发布里没有的技能文件（未删除）` : ""}` };
}
