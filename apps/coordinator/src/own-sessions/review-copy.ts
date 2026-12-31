import { execFile } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { leftRunning, stopCommands } from "../scene/processes.js";
import { readPlain, writePlain } from "../scene/plain-files.js";
import { git } from "./git.js";

/**
 * The copy of a Session's working directory that another AI looks at (docs/architecture/own-sessions.md, 请另一个 AI 审): every file as it stands, not
 * committed and ignored ones too, so that what is installed there can be used to try things. Where the disk can, a file is not written twice but shared
 * until one of the two is changed. It has a git directory of its own that reads the history where the repository keeps it and writes nothing there.
 */
export interface ReviewCopy { cwd: string }

const line = async (cwd: string, args: readonly string[]) => (await git(cwd, args)).trim();
const COPY_MS = 10 * 60_000;
/** One that cannot be read, a socket, a pipe: it is left out, and the rest is copied. */
const copyFiles = (from: string, to: string, signal: AbortSignal) => new Promise<void>((done, reject) => {
  const args = process.platform === "darwin" ? ["-cRp", from, to] : ["-R", "--preserve=mode,timestamps,links", "--reflink=auto", from, to];
  execFile("/bin/cp", args, { signal, timeout: COPY_MS, maxBuffer: 8 * 1024 * 1024 }, error =>
    !error || error.code === 1 ? done() : reject(new Error(error.name === "AbortError" ? "stopped" : "会话的文件复制不出来。")));
});

export async function makeCopy(session: { cwd: string }, root: string, id: string, signal: AbortSignal): Promise<ReviewCopy> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const cwd = join(root, id);
  await rm(cwd, { recursive: true, force: true });
  await copyFiles(session.cwd, cwd, signal);
  // The worktree's own `.git` leads to where the Session keeps its index and its branch.
  await rm(join(cwd, ".git"), { recursive: true, force: true });
  const [head, common, index] = await Promise.all([line(session.cwd, ["rev-parse", "HEAD"]), line(session.cwd, ["rev-parse", "--git-common-dir"]), line(session.cwd, ["rev-parse", "--absolute-git-dir"])]);
  const history = isAbsolute(common) ? common : resolve(session.cwd, common);
  await git(cwd, ["init", "--quiet", "--template="]);
  await writeFile(join(cwd, ".git", "objects", "info", "alternates"), `${join(history, "objects")}\n`);
  const shallow = join(history, "shallow");
  await copyPlain(shallow, join(cwd, ".git", "shallow"));
  await git(cwd, ["update-ref", "--no-deref", "HEAD", head]);
  // What was staged stays staged; without it git would read every file again.
  if (!await copyPlain(join(index, "index"), join(cwd, ".git", "index"))) await git(cwd, ["read-tree", "HEAD"]);
  return { cwd };
}
const copyPlain = async (from: string, to: string): Promise<boolean> => {
  try { const { bytes, atime, mtimeMs } = await readPlain(from); await writePlain(to, bytes, { atime, mtime: new Date(Math.floor(mtimeMs / 1000) * 1000) }); return true; } catch { return false; }
};

/** Where the branch left the one it goes into, by what this computer knows of that; null when they have nothing in common. */
export const leftAt = async (cwd: string, base: string | null): Promise<string | null> =>
  base ? line(cwd, ["merge-base", base, "HEAD"]).catch(() => null) : null;
/** The files that differ between two trees; null when one of them is gone. */
export const changedBetween = async (cwd: string, before: string, after: string): Promise<string[] | null> => before === after ? []
  : git(cwd, ["diff", "--name-only", "--no-renames", "-z", before, after]).then(out => out.split("\0").filter(Boolean), () => null);

/** Ends what the one who looked left running in there, and takes the copy away. */
export async function removeCopy(cwd: string): Promise<void> {
  for (let tries = 0; tries < 3; tries++) {
    const left = await leftRunning(cwd, { startedIn: () => true, nested: true }).catch(() => []);
    if (!left.length) break;
    await stopCommands(left).catch(() => undefined);
  }
  await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
}
/** Those of a service that was stopped in the middle. */
export const leftCopies = (root: string): Promise<string[]> => readdir(root).then(names => names.map(name => join(root, name)), () => []);
