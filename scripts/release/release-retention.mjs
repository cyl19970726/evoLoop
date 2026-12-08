import { existsSync } from "node:fs";
import { lstat, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { builtInProtection, within } from "../ops/disk-reclaim.mjs";

export const validReleaseId = id => typeof id === "string" && /^[A-Za-z0-9._-]+$/.test(id) && id !== "." && id !== "..";

export function retainedReleaseCount(config) {
  const count = config.retainReleases ?? 2;
  if (!Number.isSafeInteger(count) || count < 2) throw new Error("config.retainReleases must be an integer >= 2");
  return count;
}

const entryAt = async path => {
  try { return await lstat(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
};

async function removeRelease({ record, releaseDir, sourceDir, runner, env, repoRoot }) {
  const sourceRelative = relative(releaseDir, sourceDir);
  if (sourceRelative === ".." || sourceRelative.startsWith(`..${sep}`) || isAbsolute(sourceRelative)
    || !within(sourceDir, releaseDir)) throw new Error("the source directory is outside the release");
  const releaseEntry = await lstat(releaseDir, { bigint: true });
  if (!releaseEntry.isDirectory()) throw new Error("the release path is not an ordinary directory");
  const sourceEntry = await entryAt(sourceDir);
  if (sourceEntry && (!sourceEntry.isDirectory() || await realpath(sourceDir) !== join(await realpath(releaseDir), sourceRelative))) {
    throw new Error("the source path is not an ordinary directory");
  }
  const gitEntry = await entryAt(join(sourceDir, ".git"));
  if (gitEntry) {
    if (!gitEntry.isFile()) throw new Error("the source is not a linked Git worktree");
    const options = { cwd: repoRoot, env, capture: true };
    const commonGitDir = dir => runner(["git", "-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], options);
    const [releaseGit, repoGit, heads] = await Promise.all([
      commonGitDir(sourceDir), commonGitDir(repoRoot),
      runner(["git", "-C", repoRoot, "worktree", "list", "--porcelain", "-z"], options),
    ]);
    if (releaseGit.trim() !== repoGit.trim()) throw new Error("the worktree belongs to a different repository");
    const canonicalSource = await realpath(sourceDir);
    const detached = heads.split("\0\0").some(item => {
      const [path, ...facts] = item.split("\0");
      return (path === `worktree ${sourceDir}` || path === `worktree ${canonicalSource}`) && facts.includes("detached");
    });
    if (!detached) throw new Error("the source is not a detached release worktree");

    // Older release commits may not ignore this file. Remove it only when it matches the build receipt.
    const info = join(sourceDir, "build-info.json");
    const expected = record.buildInfo && `${JSON.stringify(record.buildInfo, null, 2)}\n`;
    const infoEntry = await entryAt(info);
    const status = String(await runner(["git", "-C", sourceDir, "status", "--porcelain", "--untracked-files=all"], options)).trim();
    const generated = status === "?? build-info.json" && infoEntry?.isFile() && expected && await readFile(info, "utf8") === expected;
    if (generated) await rm(info);
    try { await runner(["git", "-C", repoRoot, "worktree", "remove", sourceDir], { cwd: repoRoot, env }); }
    catch (error) {
      if (generated && existsSync(sourceDir)) await writeFile(info, expected, { flag: "wx" });
      throw error;
    }
  } else if (record.releaseDirectoryIdentity !== `${releaseEntry.dev}:${releaseEntry.ino}`) {
    throw new Error("the journal does not establish ownership of this directory");
  }
  if (sourceDir !== releaseDir || !gitEntry) await rm(releaseDir, { recursive: true, force: true });
}

// Release and rollback share a lock. Only terminal journal entries can authorize a deletion.
export async function pruneReleases({ config, state, runner, env, repoRoot, currentTarget, listWorkingDirectories, log }) {
  const keep = retainedReleaseCount(config);
  const result = { keep, removed: [], skipped: [] };
  if (await currentTarget(config.currentLink) !== resolve(state.releaseDir)) return result;
  const retained = [state.releaseDir, state.previous].filter(Boolean);
  const protectedPaths = [config.currentLink, config.stateDir, config.backup.out, config.backup.blobRoot,
    config.backup.wikiSnapshot, config.backup.integrations, repoRoot, ...(config.protectedPaths ?? [])].filter(p => typeof p === "string");
  const cutoff = state.resumedAt ?? state.startedAt;
  const candidates = [];
  for (const name of await readdir(config.stateDir)) {
    const id = /^release-(.+)\.json$/.exec(name)?.[1];
    if (!validReleaseId(id) || id === state.id) continue;
    try {
      const journal = join(config.stateDir, name);
      if (!(await entryAt(journal))?.isFile()) continue;
      const record = JSON.parse(await readFile(journal, "utf8"));
      const releaseDir = join(config.releaseRoot, id);
      if (record.id !== id || record.releaseDir !== releaseDir || !(await entryAt(releaseDir))?.isDirectory()) continue;
      if (retained.some(path => within(path, releaseDir) || within(releaseDir, path))) continue;
      const last = record.steps?.at(-1);
      const completed = !record.failedAt && record.acceptance?.postCheck === "passed"
        && record.steps?.some(step => step.step === "switch" && step.result === "ok");
      const failed = last?.result === "failed" && record.failedAt === last.step
        && (!record.recovery || record.recovery.result === "restored");
      const finishedAt = Date.parse(completed ? record.endedAt : last?.endedAt);
      if ((completed || failed) && finishedAt <= Date.parse(cutoff)) candidates.push({ record, releaseDir, completed, finishedAt });
    } catch (error) {
      log(`WARN release retention could not read ${name}: ${error.message}`);
      result.skipped.push({ id, reason: error.message });
    }
  }

  const additional = Math.max(0, keep - retained.length);
  const older = candidates.sort((a, b) => b.finishedAt - a.finishedAt || b.record.id.localeCompare(a.record.id));
  const kept = new Set(older.filter(item => item.completed).slice(0, additional));
  const stale = older.filter(item => !kept.has(item));
  if (!stale.length) return result;
  const workingDirectories = listWorkingDirectories();
  for (const { record, releaseDir } of stale) {
    try {
      if (protectedPaths.some(path => within(path, releaseDir) || within(releaseDir, path))
        || builtInProtection(path => existsSync(join(releaseDir, path))).length) throw new Error("protected path");
      if (workingDirectories.some(path => within(path, releaseDir))) throw new Error("a process is still using this directory");
      const sourceDir = record.sourceDir ?? join(releaseDir, config.sourceSubdir ?? "");
      await removeRelease({ record, releaseDir, sourceDir, runner, env, repoRoot });
      result.removed.push(record.id);
      log(`release retention: removed ${record.id}`);
    } catch (error) {
      result.skipped.push({ id: record.id, reason: error.message });
      log(`WARN release retention: kept ${record.id}: ${error.message}`);
    }
  }
  return result;
}
