import { constants } from "node:fs";
import { access, copyFile, lstat, mkdir, readlink, rename, rm, rmdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DomainError } from "@evoloop/contracts/ports";
import type { SceneKept } from "@evoloop/contracts/scene";
import type { Change, Entry, Shadow } from "./shadow.js";
import { fields } from "./git.js";
import { endOf, mixedPaths, startOf, type TurnRecord } from "./turns.js";

const prefix = "refs/undo/";
export interface Plan { now: string; result: string; changes: Change[]; kept: SceneKept[] }
/** What an undo or its taking back did, written down before the first file is touched. */
export interface UndoRecord extends Plan {
  kind: "undo" | "restore"; operationId: string; turnOperationId: string; turnId: string; at: string; done: boolean;
  /** `restore`: the undo it takes back. */
  of?: string;
}
const gitlink = (entry: Entry) => entry?.mode === "160000";

/**
 * Takes `wanted` (made between `to` and `base`) back out of the working tree as it is now. Three-way for each file: what else changed in it since stays;
 * where both changed the same lines the file is left alone and named.
 */
export async function plan(shadow: Shadow, base: string, wanted: Change[], now: string): Promise<{ result: string; changes: Change[]; later: string[] }> {
  if (!wanted.length) return { result: now, changes: [], later: [] };
  const theirs = await shadow.withChanges(base, wanted.map(c => ({ path: c.path, before: c.after, after: c.before })));
  const merged = await shadow.run(["merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", "-X", "no-renames", `--merge-base=${base}`, now, theirs], { answers: [0, 1] });
  const [tree, ...conflicts] = fields(merged.text), later = new Set(conflicts.filter(Boolean)), paths = new Set(wanted.map(c => c.path));
  const changes = (await shadow.changes(now, tree!)).filter(c => paths.has(c.path) && !later.has(c.path));
  return { result: await shadow.withChanges(now, changes), changes, later: [...later].filter(path => paths.has(path)) };
}
/** Undoing this Turn, with what stays and why. `include`: mixed paths the owner names after all. */
export async function planTurn(shadow: Shadow, turn: TurnRecord, now: string, include: string[] = []): Promise<Plan> {
  const start = startOf(turn)!, end = endOf(turn)!, named = new Set(include);
  const mixed = await mixedPaths(shadow, turn.marks), all = await shadow.changes(start.tree, end.tree), kept: SceneKept[] = [];
  const wanted = all.filter(change => {
    if (gitlink(change.before) || gitlink(change.after)) { kept.push({ path: change.path, why: "unsaved" }); return false; }
    if (mixed.has(change.path) && !named.has(change.path)) { kept.push({ path: change.path, why: "mixed" }); return false; }
    return true;
  });
  // A file no copy holds: named when it changed in this Turn, by its size and time.
  const before = new Map(start.unsaved.map(file => [file.path, file])), after = new Map(end.unsaved.map(file => [file.path, file])), odd = new Set<string>();
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(path), b = after.get(path);
    if (a?.size !== b?.size || a?.mtimeMs !== b?.mtimeMs) odd.add(path);
  }
  const { result, changes, later } = await plan(shadow, end.tree, wanted.filter(c => !odd.has(c.path)), now);
  return { now, result, changes, kept: [...kept.filter(k => !odd.has(k.path)), ...later.map(path => ({ path, why: "later" as const })), ...[...odd].map(path => ({ path, why: "unsaved" as const }))].sort((a, b) => a.path < b.path ? -1 : 1) };
}

/** Undos of one Session: written down, then done file by file, and finished by whoever comes next when the service stopped in between. */
export class UndoJournal {
  constructor(private readonly shadow: Shadow, private readonly deps: { /** Tests: called before each file is put in place. */ beforeSwap?: (path: string) => Promise<void> } = {}) {}

  async list(): Promise<Array<UndoRecord & { ref: string }>> {
    const refs = await this.shadow.refs(prefix);
    return Promise.all(refs.map(async ({ ref, commit }) => ({ ...JSON.parse((await this.shadow.run(["log", "-1", "--format=%B", commit])).text) as UndoRecord, ref })));
  }
  private async save(ref: string, record: UndoRecord): Promise<void> {
    const after = await this.shadow.commit(record.result, {});
    await this.shadow.setRef(ref, await this.shadow.commit(record.now, record, [after]));
  }
  /** Does it. When it throws, the files are as they were before. */
  async perform(record: UndoRecord): Promise<void> {
    const last = (await this.shadow.refs(prefix)).at(-1)?.ref.slice(prefix.length) ?? "0", ref = `${prefix}${String(Number(last) + 1).padStart(10, "0")}`;
    await this.save(ref, record);
    const swapped: Change[] = [];
    try { await this.swap(record.changes, false, swapped); }
    catch (error) {
      // Back to how it was; if even that fails the record stays open and the next one to come finishes the undo instead.
      const back = await this.swap(swapped.map(c => ({ path: c.path, before: c.after, after: c.before })), true).then(() => true, () => false);
      if (back) await this.shadow.setRef(ref, null);
      throw error instanceof DomainError ? error : new DomainError("SCENE_WRITE_FAILED", back ? "有文件写不进去，已经退回原样，什么都没改" : "有文件写不进去，只做了一部分；会自动接着做完");
    }
    await this.save(ref, { ...record, done: true });
  }
  /** Finishes what was cut off. A file somebody changed meanwhile stays as it is now. Returns whether there was anything. */
  async finish(): Promise<boolean> {
    const open = (await this.list()).filter(record => !record.done);
    for (const { ref, ...record } of open) {
      const left = await this.swap(record.changes, true);
      await this.save(ref, { ...record, done: true, kept: [...record.kept, ...left.map(path => ({ path, why: "later" as const }))], changes: record.changes.filter(c => !left.includes(c.path)) });
    }
    return open.length > 0;
  }
  /** The Turns before this one can no longer be undone or restored. */
  async clear(): Promise<void> { for (const { ref } of await this.shadow.refs(prefix)) await this.shadow.setRef(ref, null); }

  /** Everything is written beside the working tree first; then each file takes its place in one step. `resume`: a path already done or changed since is passed over. */
  private async swap(changes: Change[], resume: boolean, swapped: Change[] = []): Promise<string[]> {
    if (!changes.length) return [];
    const { shadow } = this, left: string[] = [], staging = join(shadow.root, "staging");
    await rm(staging, { recursive: true, force: true }); await mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      const writes = changes.filter(c => c.after);
      if (writes.length) await shadow.scratch(async env => {
        const lines = writes.map(c => `${c.after!.mode} ${c.after!.sha}\t${c.path}\0`).join("");
        await shadow.run(["update-index", "--add", "-z", "--index-info"], { env, input: lines });
        await shadow.run(["checkout-index", "-a", "-f", `--prefix=${staging}/`], { env });
      });
      const seen = await this.current(changes.map(c => c.path)), todo: Change[] = [];
      for (const change of changes) {
        const there = seen.get(change.path) ?? null;
        if (same(there?.entry ?? null, change.before)) { todo.push(change); continue; }
        if (resume) { if (!same(there?.entry ?? null, change.after)) left.push(change.path); continue; }
        throw new DomainError("SCENE_CHANGED", "看过之后文件又变了，请重新看一遍再撤销");
      }
      // A directory that does not take new files is found before anything is touched.
      if (!resume) for (const { path } of todo) await this.writable(path);
      for (const change of [...todo].sort((a, b) => Number(!!a.after) - Number(!!b.after) || (a.after ? 0 : b.path.length - a.path.length))) {
        await this.deps.beforeSwap?.(change.path);
        const at = join(shadow.worktree, change.path), info = await lstat(at).catch(() => null), was = seen.get(change.path);
        if ((info?.mtimeMs ?? null) !== (was?.mtimeMs ?? null) || (info?.size ?? null) !== (was?.size ?? null)) {
          if (resume) { left.push(change.path); continue; }
          throw new DomainError("SCENE_CHANGED", "撤销的时候文件又变了，已经退回原样，请重新看一遍");
        }
        await this.inside(change.path);
        if (change.after) await put(join(staging, change.path), at); else await drop(at, shadow.worktree);
        swapped.push(change);
      }
      return left;
    } finally { await rm(staging, { recursive: true, force: true }); }
  }
  /** What is in the working tree at these paths, by content. */
  private async current(paths: string[]): Promise<Map<string, { entry: Entry; mtimeMs: number; size: number }>> {
    const out = new Map<string, { entry: Entry; mtimeMs: number; size: number }>(), files: string[] = [];
    for (const path of paths) {
      const info = await lstat(join(this.shadow.worktree, path)).catch(() => null);
      if (!info || info.isDirectory()) continue;
      const mode = info.isSymbolicLink() ? "120000" : info.mode & 0o100 ? "100755" : "100644";
      out.set(path, { entry: { mode, sha: "" }, mtimeMs: info.mtimeMs, size: info.size });
      if (!info.isSymbolicLink()) files.push(path);
      else out.get(path)!.entry!.sha = (await this.shadow.run(["hash-object", "--stdin"], { input: await readlink(join(this.shadow.worktree, path), { encoding: "buffer" }) })).text.trim();
    }
    const odd = files.filter(path => /[\n\r"]/.test(path) || path.startsWith(" ")), plain = files.filter(path => !odd.includes(path));
    if (plain.length) (await this.shadow.run(["hash-object", "--stdin-paths"], { input: `${plain.join("\n")}\n` })).text.trim().split("\n").forEach((sha, i) => { out.get(plain[i]!)!.entry!.sha = sha; });
    for (const path of odd) out.get(path)!.entry!.sha = (await this.shadow.run(["hash-object", "--", path])).text.trim();
    return out;
  }
  /** No directory on the way may be a link: the file would land outside the working tree. */
  private async inside(path: string): Promise<void> {
    const parts = path.split("/").slice(0, -1); let at = this.shadow.worktree;
    for (const part of parts) {
      at = join(at, part);
      if ((await lstat(at).catch(() => null))?.isSymbolicLink()) throw new DomainError("SCENE_CHANGED", "有目录变成了指向别处的链接，没有撤销");
    }
  }
  private async writable(path: string): Promise<void> {
    let at = dirname(join(this.shadow.worktree, path));
    while (!await lstat(at).then(info => info.isDirectory(), () => false)) at = dirname(at);
    await access(at, constants.W_OK | constants.X_OK);
  }
}
const same = (a: Entry, b: Entry) => a === null || b === null ? a === b : a.sha === b.sha && a.mode === b.mode;

async function put(from: string, at: string): Promise<void> {
  await mkdir(dirname(at), { recursive: true });
  try { await rename(from, at); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    // Another disk: copied beside its place first, so the last step is still one step.
    const beside = `${at}.evoloop-scene`;
    try { if ((await lstat(from)).isSymbolicLink()) await symlink(await readlink(from), beside); else await copyFile(from, beside, constants.COPYFILE_FICLONE); await rename(beside, at); } catch (failure) { await rm(beside, { force: true }); throw failure; }
  }
}
async function drop(at: string, root: string): Promise<void> {
  await rm(at, { force: true });
  for (let dir = dirname(at); dir !== root && dir.startsWith(`${root}/`); dir = dirname(dir)) if (!await rmdir(dir).then(() => true, () => false)) return;
}
