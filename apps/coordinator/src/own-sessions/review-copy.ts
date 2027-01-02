import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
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
const run = promisify(execFile);
/** The disk has no room for it, or some of what is to be looked at did not get there: read as it is, it would look as if the Session had thrown that away. */
export class NotWhole extends Error {}
/** One that cannot be read, a socket, a pipe: it is left out, and the rest is copied. */
const copyFiles = (from: string, to: string, signal: AbortSignal) => new Promise<void>((done, reject) => {
  const args = process.platform === "darwin" ? ["-cRp", from, to] : ["-R", "--preserve=mode,timestamps,links", "--reflink=auto", from, to];
  execFile("/bin/cp", args, { signal, timeout: COPY_MS, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } }, (error, _out, told) =>
    /No space left|quota exceeded/i.test(told) ? reject(new NotWhole("no room")) : !error || error.code === 1 ? done() : reject(new Error(error.name === "AbortError" ? "stopped" : "the files could not be copied")));
});
/** Every file git would see in the Session is in the copy, as long as it is there. */
async function whole(from: string, to: string): Promise<boolean> {
  const names = (await git(from, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])).split("\0").filter(Boolean);
  const size = (root: string, name: string) => lstat(join(root, name)).then(at => `${at.isSymbolicLink() ? "link" : at.isDirectory() ? "directory" : at.size}`, () => null);
  for (let at = 0; at < names.length; at += 200)
    if ((await Promise.all(names.slice(at, at + 200).map(async name => { const there = await size(from, name); return there === null || there === await size(to, name); }))).includes(false)) return false;
  return true;
}

export async function makeCopy({ cwd: named }: { cwd: string }, root: string, id: string, signal: AbortSignal): Promise<ReviewCopy> {
  // Of a link only the link would be copied, and what is done to the copy would be done to what the Session works in.
  const from = await realpath(named);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const cwd = join(await realpath(root), id);
  await takeAway(cwd);
  await copyFiles(from, cwd, signal);
  if (!await itself(cwd)) { await takeAway(cwd); throw new Error("the copy is no directory of its own"); }
  if (!await whole(from, cwd)) throw new NotWhole("some files are missing");
  // The worktree's own `.git` leads to where the Session keeps its index and its branch.
  await rm(join(cwd, ".git"), { recursive: true, force: true });
  const [head, common, index] = await Promise.all([line(from, ["rev-parse", "HEAD"]), line(from, ["rev-parse", "--git-common-dir"]), line(from, ["rev-parse", "--absolute-git-dir"])]);
  const history = isAbsolute(common) ? common : resolve(from, common);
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
/**
 * The tree two others make when they are merged. With a conflict that stands in the file, and then the file is neither's; where git leaves no mark, as
 * where one side deleted what the other changed, it has `theirs` as it was, and nothing would say that it had to be settled: that is not taken.
 */
async function mergedTree(cwd: string, before: readonly string[], base: readonly string[], ours: string, theirs: string): Promise<string> {
  const said = await git(cwd, [...before, "merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", ...base, ours, theirs])
    // It ends with 1 where there is a conflict, and has written the tree all the same.
    .catch((error: { code?: unknown; stdout?: unknown }) => error.code === 1 && typeof error.stdout === "string" && error.stdout.endsWith("\0") ? error.stdout : Promise.reject(error));
  const [tree, ...conflicts] = said.split("\0").filter(Boolean);
  if (!/^[0-9a-f]{40,64}$/.test(tree ?? "")) throw new Error("no tree");
  if (conflicts.length) {
    const differ = new Set((await git(cwd, ["--literal-pathspecs", "diff", "--name-only", "--no-renames", "-z", tree!, theirs, "--", ...conflicts])).split("\0"));
    if (conflicts.some(name => !differ.has(name))) throw new Error("a conflict that leaves no mark");
  }
  return tree!;
}
/** Merged once, it is asked for again with every look at the list. */
const merged = new Map<string, string>();
/**
 * What was looked at, with what merging the main line brought the Session since: compared with that, a file it only got by merging is not changed, and
 * one where it had to settle a conflict is. Where that cannot be told it is `tree` itself: rather one file too many than one that nobody looked at.
 */
export async function withMain(cwd: string, tree: string, since: string, main: string | null): Promise<string> {
  if (!main) return tree;
  try {
    let commits = (await line(cwd, ["log", "--first-parent", "--reverse", "--format=%T %P", `--since=${since}`, "HEAD", "--"])).split("\n").map(one => one.split(" "));
    // What was there when it was looked at is in it already.
    commits = commits.slice(commits.findLastIndex(([own]) => own === tree) + 1).filter(one => one.length === 3);
    let at = tree, mainLine: Set<string> | null = null;
    for (const [, own, other] of commits as [string, string, string][]) {
      const key = `${at} ${own} ${other}`, known = merged.get(key);
      if (known) { at = known; continue; }
      // On the main line itself: once the Session's own branch is merged there, all it ever had is somewhere below it.
      mainLine ??= new Set((await line(cwd, ["rev-list", "--first-parent", "--max-count=20000", main, "--"])).split("\n"));
      if (!mainLine.has(other)) continue;
      // What this merge brought, and not all the main line has: of what came back to it from there, nobody may have looked at all.
      // Here two rows at one place are a conflict, whatever the repository wants done with them: `merge=union` would put the Session's own there unseen.
      const none = await line(cwd, ["hash-object", "-t", "tree", "/dev/null"]), now = await mergedTree(cwd, [`--attr-source=${none}`], [`--merge-base=${own}^{tree}`], at, await mergedTree(cwd, [], [], own, other));
      if (merged.size >= 500) merged.clear();
      merged.set(key, at = now);
    }
    return at;
  } catch { return tree; }
}
/** The files that differ between two trees; null when one of them is gone. */
export const changedBetween = async (cwd: string, before: string, after: string): Promise<string[] | null> => before === after ? []
  : git(cwd, ["diff", "--name-only", "--no-renames", "-z", before, after]).then(out => out.split("\0").filter(Boolean), () => null);

/** Which directory this is, when it is one itself and no link to another: whoever looked may have moved the copy away and put something else there. */
const itself = async (path: string): Promise<string | null> => {
  const at = await lstat(path).catch(() => null);
  return at?.isDirectory() && await realpath(path) === join(await realpath(dirname(path)), basename(path)) ? `${at.dev}:${at.ino}` : null;
};
/** What is read-only or locked in the Session is so in the copy, and cannot be deleted before that is taken off. None of these follow a link they come upon. */
async function takeAway(path: string): Promise<void> {
  const at = await lstat(path).catch(() => null);
  if (!at) return;
  if (!at.isDirectory()) { await unlink(path); return; }
  const gone = () => rm(path, { recursive: true, force: true, maxRetries: 3 });
  try { await gone(); } catch {
    if (process.platform === "darwin") for (const args of [["/usr/bin/chflags", "-R", "nouchg,nouappnd"], ["/bin/chmod", "-R", "-N"]]) await run(args[0]!, [...args.slice(1), path]).catch(() => undefined);
    await run("/bin/chmod", ["-R", "u+rwX", path]).catch(() => undefined);
    await gone();
  }
}
/** Ends what the one who looked left running in there, and takes the copy away. */
export async function removeCopy(cwd: string): Promise<void> {
  for (let tries = 0; tries < 3; tries++) {
    const before = await itself(cwd);
    if (!before) break;
    const left = await leftRunning(cwd, { startedIn: () => true, nested: true }).catch(() => []);
    // Another directory by now: these would be somebody else's.
    if (!left.length || await itself(cwd) !== before) break;
    await stopCommands(left).catch(() => undefined);
  }
  await takeAway(cwd);
}
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Those of a service that was stopped in the middle; whatever else is there is not touched. */
export const leftCopies = (root: string): Promise<string[]> => readdir(root).then(names => names.filter(name => ID.test(name)).map(name => join(root, name)), () => []);
