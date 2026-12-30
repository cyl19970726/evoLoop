import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, chmod, copyFile, lstat, mkdir, readdir, readlink, rename, rm, rmdir, symlink } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { DomainError } from "@evoloop/contracts/ports";
import type { SceneKept, SceneUndoDone } from "@evoloop/contracts/scene";
import { entryAt, linkAbove, type Change, type Entry, type Shadow, type Snapshot } from "./shadow.js";
import { fields } from "./git.js";
import type { Listed, Unlisted } from "./walk.js";
import { endOf, mixedPaths, startOf, type Mark, type TurnRecord } from "./turns.js";

const prefix = "refs/undo/";
/** How long what an undo took away can still be taken back. */
export const RESTORE_MS = 7 * 24 * 60 * 60_000;
export interface Plan { now: string; result: string; changes: Change[]; kept: SceneKept[];
  /** Files that only got another name: both halves go back, or neither. */
  moved: Array<{ from: string; to: string }>;
  /** Left as they are because the owner said so, with the other half of a move. */
  excluded: string[];
  /** Files stay because what was there before the Turn is not known, and why it is not. */
  unlisted?: Unlisted }
/** What an undo or its taking back did, written down before the first file is touched. */
export interface UndoRecord extends Plan {
  kind: "undo" | "restore"; operationId: string; turnOperationId: string; turnId: string; at: string; done: boolean;
  /** `restore`: the undo it takes back. */
  of?: string;
}
/** The undos of the last 7 days that came to their end and took something away, taken back since or not: a restore names the one it is of. */
export function undosIn(journal: UndoRecord[], now: number): SceneUndoDone[] {
  return journal.filter(({ kind, done, at, changes }) => kind === "undo" && done && changes.length > 0 && now - Date.parse(at) <= RESTORE_MS).map(({ operationId, turnId, at, changes }) => {
    const back = journal.find(record => record.kind === "restore" && record.done && record.of === operationId);
    return { undoId: operationId, turnId, at, files: changes.length, restored: back ? { at: back.at, files: back.changes.length } : null };
  });
}
const gitlink = (entry: Entry) => entry?.mode === "160000";

/**
 * Takes `wanted` (made between `to` and `base`) back out of the working tree as it is now. Three-way for each file: what else changed in it since stays;
 * where both changed the same lines the file is left alone and named.
 */
export async function plan(shadow: Shadow, base: string, wanted: Change[], now: string): Promise<{ result: string; changes: Change[]; later: string[] }> {
  if (!wanted.length) return { result: now, changes: [], later: [] };
  const theirs = await shadow.withChanges(base, wanted.map(c => ({ path: c.path, before: c.after, after: c.before })));
  const merged = await shadow.plain(["merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", "-X", "no-renames", `--merge-base=${base}`, now, theirs], { answers: [0, 1] });
  const [tree, ...conflicts] = fields(merged.text), by = new Map(wanted.map(c => [c.path, c])), later = new Set<string>();
  const outcome = new Map((await shadow.changes(now, tree!)).map(c => [c.path, c])), since = new Map((await shadow.changes(base, now)).map(c => [c.path, c.after]));
  // What a merge cannot settle it says in more than one way, some of them under names of its own (`dir~…` for a file in the place of a directory). So nothing it says
  // is taken on trust: each file has to come out as one of two things that are known to be right, and stays as it is otherwise.
  const strange = [...conflicts.filter(Boolean), ...outcome.keys()].filter(path => !by.has(path)), conflicted = new Set(conflicts);
  const file = (entry: Entry) => !!entry?.mode.startsWith("100");
  for (const [path, { before, after }] of by) {
    const left = since.has(path) ? since.get(path)! : after, result = outcome.has(path) ? outcome.get(path)!.after : left;
    if (alike(left, before)) { if (!alike(result, left)) later.add(path); continue; } // It is back already.
    const taken = alike(left, after) && alike(result, before), both = !strange.length && [before, after, left, result].every(file) && !alike(result, left);
    if (conflicted.has(path) || !taken && !both) later.add(path);
  }
  let changes = [...outcome.values()].filter(c => by.has(c.path) && !later.has(c.path));
  // Something no copy knows of stands where a file is to come back.
  const going = new Set(changes.filter(c => !c.after).map(c => c.path));
  for (const change of changes) if (!change.before && !await free(shadow.worktree, change.path, going)) later.add(change.path);
  changes = changes.filter(c => !later.has(c.path));
  for (const change of changes) {
    const info = await entryAt(shadow.worktree, change.path), perm = info?.isFile() ? info.mode & 0o7777 : undefined, { before, after } = by.get(change.path)!;
    if (change.before && perm !== undefined) change.before.perm = perm;
    // As it was, unless that was changed since as well.
    const wish = perm !== undefined && after?.perm !== undefined && perm !== after.perm ? perm : before?.perm ?? perm;
    if (change.after && wish !== undefined && change.after.mode.startsWith("100")) change.after.perm = change.after.mode === "100755" ? wish & 0o100 ? wish : wish | (wish & 0o444) >> 2 : wish & ~0o111;
  }
  return { result: await shadow.withChanges(now, changes), changes, later: [...later].filter(path => by.has(path)) };
}
/** Nothing is at this path, or only what goes away with the same undo. */
async function free(root: string, path: string, going: ReadonlySet<string>): Promise<boolean> {
  const link = await linkAbove(root, path);
  if (link) return going.has(link);
  const info = await lstat(join(root, path)).catch(error => (error as NodeJS.ErrnoException).code === "ENOTDIR" ? "below a file" as const : null);
  if (info === null) return true;
  if (info === "below a file") { for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) if (going.has(dir)) return true; return false; }
  if (!info.isDirectory()) return false;
  const inside = await readdir(join(root, path), { withFileTypes: true, recursive: true });
  return inside.every(item => item.isDirectory() || going.has(relative(root, join(item.parentPath, item.name))));
}

/**
 * Whether a file is the one listed before, by its number. Linux gives the number of a file that is gone to the next new one, so there the time it was made
 * has to be the same as well: nobody can set that. Where the disk keeps no such time (it then shows the time of the last change) the number alone counts.
 */
async function identity(root: string): Promise<(listed: Pick<Listed, "ino" | "birthtimeMs">, now: Stats) => boolean> {
  const top = await lstat(root).catch(() => null), made = process.platform === "linux" && !!top && top.birthtimeMs > 0 && top.birthtimeMs !== top.ctimeMs;
  return (listed, now) => listed.ino === now.ino && !(made && listed.birthtimeMs > 0 && listed.birthtimeMs !== Math.floor(now.birthtimeMs));
}
/** What was there before the Turn; null when a directory that could not be entered then is no longer as it was: what is new may have been in it. */
async function listOf(shadow: Shadow, start: Mark): Promise<{ list: Map<string, Listed> | null; unlisted?: Unlisted }> {
  if (!start.list) return { list: null, unlisted: start.unlisted ?? { why: "failed", dir: "" } };
  for (const { path, ino, ctimeMs } of start.closed ?? []) { const now = await lstat(join(shadow.worktree, path)).catch(() => null); if (now?.ino !== ino || now.ctimeMs !== ctimeMs) return { list: null, unlisted: { why: "opened", dir: path } }; }
  return { list: await shadow.listed(start.list) };
}
/**
 * Among what this Turn left behind, the files whose content may have been there before it without a copy of it: ignored, in a repository inside, too large, or
 * changed by Git on the way in, and then uncovered, renamed, moved or copied. Taking such a file away or writing over it would lose what nobody else has.
 * A time or a name proves nothing here (a copy and a rename carry them along), so it is identity and size that count, and what cannot be proved stays.
 */
async function maybeOlder(shadow: Shadow, start: Mark, list: ReadonlyMap<string, Listed> | null, changes: Change[]): Promise<Set<string>> {
  const out = new Set<string>(), left = changes.filter(c => c.after);
  if (!left.length) return out;
  const began = Date.parse(start.at), same = await identity(shadow.worktree), inodes = new Map<number, Listed>(), sizes = new Map<number, string[]>(), known = new Map<number, Listed>();
  if (list) {
    const copied = new Set(fields((await shadow.run(["ls-tree", "-r", "-z", "--name-only", start.tree])).text)); for (const path of [...start.unsaved.map(f => f.path), ...start.altered]) copied.delete(path);
    for (const [path, file] of list) { known.set(file.ino, file); if (copied.has(path)) continue; inodes.set(file.ino, file); const others = sizes.get(file.size); if (others) others.push(path); else sizes.set(file.size, [path]); }
  }
  // A new link in the place of a directory: a file that was in there without a copy may still be reached by its old name through it. Then every link on the way and the file stay.
  const links = new Set(left.filter(c => !c.before && c.after!.mode === "120000").map(c => c.path));
  if (links.size) for (const path of [...sizes.values()].flat()) for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) if (links.has(dir)) {
    const way = await through(shadow.worktree, path); for (const step of way) out.add(step);
    break;
  }
  const gone = new Map<number, Promise<boolean>>();
  const anyGone = (size: number) => { let answer = gone.get(size); if (!answer) gone.set(size, answer = Promise.all((sizes.get(size) ?? []).map(async path => (await entryAt(shadow.worktree, path))?.size !== size)).then(all => all.includes(true))); return answer; };
  for (const change of left) {
    const info = await entryAt(shadow.worktree, change.path);
    if (!info) continue;
    const isNew = !change.before, was = known.get(info.ino), old = inodes.get(info.ino);
    // Without the whole list any of them may be a file that was there under another name.
    if (!list || isNew && (list.has(change.path) || info.birthtimeMs > 0 && info.birthtimeMs < began - 10 && !(was && same(was, info))) || old && same(old, info) || info.size > 0 && await anyGone(info.size)) out.add(change.path);
  }
  return out;
}
/** Files of this Turn that are gone under one name and there under another: the same file, or one Git takes for the same. */
async function moves(shadow: Shadow, start: string, end: string, all: Change[], list: ReadonlyMap<string, Listed> | null): Promise<Array<{ from: string; to: string }>> {
  const gone = all.filter(c => c.before && !c.after), there = all.filter(c => c.after);
  if (!gone.length || !there.length) return [];
  const from = new Map<string, string>((await shadow.renames(start, end)).map(pair => [pair.to, pair.from])), by = new Map(gone.flatMap(c => { const old = list?.get(c.path); return old ? [[old.ino, { path: c.path, old }] as const] : []; })), same = await identity(shadow.worktree);
  if (by.size) for (const { path } of there) { const info = await entryAt(shadow.worktree, path), was = info && by.get(info.ino); if (was && same(was.old, info)) from.set(path, was.path); }
  return [...from].map(([to, old]) => ({ from: old, to })).sort((a, b) => a.to < b.to ? -1 : 1);
}
/** The links that lead from this path to a file inside the working tree, and that file; nothing when they lead to none. */
async function through(root: string, path: string): Promise<string[]> {
  const way: string[] = [];
  for (let at = path, n = 0; n < 40; n++) {
    const link = await linkAbove(root, at);
    if (!link) return await lstat(join(root, at)).then(() => [...way, at], () => []);
    way.push(link);
    const to = resolve(root, dirname(link), await readlink(join(root, link)).catch(() => "/"), at.slice(link.length + 1));
    // What lies outside is not touched by an undo; the way there is.
    if (!to.startsWith(`${root}/`)) return await lstat(to).then(() => way, () => []);
    at = relative(root, to);
  }
  return [];
}
/** Undoing this Turn, with what stays and why. `include`: mixed paths the owner names after all; `exclude`: what would go back and shall not. */
export async function planTurn(shadow: Shadow, turn: TurnRecord, now: Snapshot, include: string[] = [], exclude: string[] = []): Promise<Plan> {
  const start = startOf(turn)!, end = endOf(turn)!, named = new Set(include), kept = new Map<string, SceneKept["why"]>();
  // A file no copy holds: named when it changed in this Turn, by its size and time.
  const before = new Map(start.unsaved.map(file => [file.path, file])), after = new Map(end.unsaved.map(file => [file.path, file]));
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(path), b = after.get(path);
    if (a?.size !== b?.size || a?.mtimeMs !== b?.mtimeMs) kept.set(path, "unsaved");
  }
  const { list, unlisted } = await listOf(shadow, start);
  const all = (await shadow.changes(start.tree, end.tree)).map((c): Change => ({ path: c.path, before: c.before && { ...c.before, perm: list?.get(c.path)?.mode }, after: c.after && { ...c.after, perm: end.perms?.[c.path] } }));
  const mixed = await mixedPaths(shadow, turn.marks), older = await maybeOlder(shadow, start, list, all), without = new Set([...start.altered, ...end.altered, ...now.altered, ...now.unsaved.map(f => f.path)]);
  const pairs = await moves(shadow, start.tree, end.tree, all, list), excluded = new Set(exclude);
  const both = () => { for (let size = -1; excluded.size !== size;) { size = excluded.size; for (const { from, to } of pairs) if (excluded.has(from) || excluded.has(to)) { excluded.add(from); excluded.add(to); } } };
  both();
  let wanted = all.filter(change => {
    const { path } = change;
    if (excluded.has(path)) return false;
    if (kept.has(path)) return false;
    if (gitlink(change.before) || gitlink(change.after) || without.has(path) || older.has(path)) { kept.set(path, "unsaved"); return false; }
    if (mixed.has(path) && !named.has(path)) { kept.set(path, "mixed"); return false; }
    return true;
  });
  const identical = await identity(shadow.worktree), source = new Map(pairs.map(({ from, to }) => [to, from]));
  // What stays may be in the way of something else, or be the old place of a file that moved on: then it is worked out again without it.
  let merged: Awaited<ReturnType<typeof plan>>;
  for (;;) {
    merged = await plan(shadow, end.tree, wanted, now.tree);
    // What cannot come back because a file that was taken off the list is in its way, or the other way round, stays for the same reason.
    const off = [...excluded];
    for (const path of merged.later) if (off.some(one => path.startsWith(`${one}/`) || one.startsWith(`${path}/`))) excluded.add(path); else kept.set(path, "later");
    both();
    // A file that only moved, also over another one: it stays in its new place when its old one is not filled again.
    const back = new Set(merged.changes.map(c => c.path)), lost = all.filter(c => c.before && !back.has(c.path)), stay = new Set<string>();
    for (const change of merged.changes) {
      if (excluded.has(change.path)) { stay.add(change.path); continue; }
      if (!lost.length || !change.before) continue;
      const info = await entryAt(shadow.worktree, change.path), same = info && all.find(c => { const old = c.before && list?.get(c.path); return !!old && identical(old, info); });
      // The file itself, one with the same content, or the one this was before it got its name.
      const from = info && info.size > 0 && (same ? !back.has(same.path) && same : lost.find(c => c.before!.sha === change.before!.sha) ?? lost.find(c => c.path === source.get(change.path)));
      if (!from) continue;
      stay.add(change.path); if (excluded.has(from.path)) excluded.add(change.path); else kept.set(change.path, kept.get(from.path) ?? "later");
    }
    if (!stay.size) break;
    wanted = wanted.filter(c => !stay.has(c.path));
  }
  const { changes } = merged;
  const going = new Set(changes.map(c => c.path));
  return { now: now.tree, result: merged.result, changes, kept: [...kept].map(([path, why]) => ({ path, why })).sort((a, b) => a.path < b.path ? -1 : 1),
    moved: pairs.filter(({ from, to }) => going.has(from) && going.has(to)), excluded: [...excluded].filter(path => !kept.has(path)).sort(), ...unlisted && older.size ? { unlisted } : {} };
}

/** Undos of one Session: written down, then done file by file, and finished by whoever comes next when the service stopped in between. */
export class UndoJournal {
  constructor(private readonly shadow: Shadow, private readonly deps: { /** Tests: called before each file is put in place. */ beforeSwap?: (path: string) => Promise<void> } = {}) {}

  /** Whether every undo is known to be done. While one is not, no Turn may start. */
  settled = false;

  /** What each commit says: that never changes, and all of them are asked for at every look at the changes. */
  private known = new Map<string, UndoRecord>();
  async list(): Promise<Array<UndoRecord & { ref: string }>> {
    const refs = await this.shadow.refs(prefix), known = this.known;
    const all = await Promise.all(refs.map(async ({ ref, commit }) => ({ ref, commit, record: known.get(commit) ?? JSON.parse((await this.shadow.run(["log", "-1", "--format=%B", commit])).text) as UndoRecord })));
    this.known = new Map(all.map(({ commit, record }) => [commit, record]));
    return all.map(({ ref, record }) => ({ ...record, ref }));
  }
  private async save(ref: string, record: UndoRecord): Promise<void> {
    const after = await this.shadow.commit(record.result, {});
    await this.shadow.setRef(ref, await this.shadow.commit(record.now, record, [after]));
  }
  /** Does it. When it throws, the files are as they were before. */
  async perform(record: UndoRecord): Promise<void> {
    const last = (await this.shadow.refs(prefix)).at(-1)?.ref.slice(prefix.length) ?? "0", ref = `${prefix}${String(Number(last) + 1).padStart(10, "0")}`;
    this.settled = false;
    await this.save(ref, record);
    const swapped: Change[] = [];
    try { await this.swap(record.changes, { swapped }); }
    catch (error) {
      // Back to how it was; if even that fails the record stays open and the next one to come finishes the undo instead.
      const back = await this.swap(swapped.map(c => ({ path: c.path, before: c.after, after: c.before })), { resume: true }).then(({ failed }) => !failed.length, () => false);
      if (back) { await this.shadow.setRef(ref, null); this.settled = true; }
      throw error instanceof DomainError ? error : new DomainError("SCENE_WRITE_FAILED", back ? "有文件写不进去，已经退回原样，什么都没改" : "有文件写不进去，只做了一部分；会自动接着做完");
    }
    await this.save(ref, { ...record, done: true }); this.settled = true;
  }
  /**
   * Finishes what was cut off. A file somebody changed meanwhile stays as it is now. Throws while a file cannot be written; `letGo`: such a file stays as it
   * is, whole, and the undo counts as done, so that one file does not stop a Session for ever. Returns whether there was anything.
   */
  async finish(letGo = false): Promise<boolean> {
    if (this.settled) return false;
    const open = (await this.list()).filter(record => !record.done);
    for (const { ref, ...record } of open) {
      const { left, failed } = await this.swap(record.changes, { resume: true }).catch(error => { if (!letGo) throw error; return { left: [], failed: record.changes.map(c => c.path) }; });
      if (failed.length && !letGo) throw new Error(`写不进 ${failed[0]}`);
      const not = new Set([...left, ...failed]);
      await this.save(ref, { ...record, done: true, kept: [...record.kept, ...[...not].map(path => ({ path, why: "later" as const }))], changes: record.changes.filter(c => !not.has(c.path)) });
    }
    this.settled = true;
    return open.length > 0;
  }
  /** Drops what can no longer be taken back. */
  async expire(now: number): Promise<void> { for (const { ref, at, done } of await this.list()) if (done && now - Date.parse(at) > RESTORE_MS) await this.shadow.setRef(ref, null); }

  /** Everything is written beside the working tree first; then each file takes its place in one step. `resume`: a path already done or changed since is passed over. */
  private async swap(changes: Change[], { resume = false, swapped = [] }: { resume?: boolean; swapped?: Change[] }): Promise<{ left: string[]; failed: string[] }> {
    const { shadow } = this, left: string[] = [], failed: string[] = [], staging = join(shadow.root, "staging");
    if (!changes.length) return { left, failed };
    await rm(staging, { recursive: true, force: true }); await mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      const writes = changes.filter(c => c.after);
      if (writes.length) await shadow.scratch(async env => {
        const lines = writes.map(c => `${c.after!.mode} ${c.after!.sha}\t${c.path}\0`).join("");
        await shadow.plain(["update-index", "--add", "-z", "--index-info"], { env, input: lines });
        await shadow.plain(["checkout-index", "-a", "-f", `--prefix=${staging}/`], { env });
      });
      for (const { path, after } of writes) if (after!.perm !== undefined) await chmod(join(staging, path), after!.perm);
      const seen = await this.current(changes.map(c => c.path)), todo: Change[] = [];
      for (const change of changes) {
        const there = seen.get(change.path) ?? null;
        if (alike(there?.entry ?? null, change.before)) { todo.push(change); continue; }
        if (resume) { if (!alike(there?.entry ?? null, change.after)) left.push(change.path); continue; }
        throw new DomainError("SCENE_CHANGED", "看过之后文件又变了，请重新看一遍再撤销");
      }
      // A directory that does not take new files is found before anything is touched.
      if (!resume) for (const { path } of todo) await this.writable(path);
      for (const change of [...todo].sort((a, b) => Number(!!a.after) - Number(!!b.after) || (a.after ? 0 : b.path.length - a.path.length))) {
        await this.deps.beforeSwap?.(change.path);
        const at = join(shadow.worktree, change.path), found = await entryAt(shadow.worktree, change.path), was = seen.get(change.path);
        // An empty directory in the place of a file that comes back is nothing, and goes.
        const info = found?.isDirectory() && change.after && !was && await clear(at) ? null : found;
        if ((info?.mtimeMs ?? null) !== (was?.mtimeMs ?? null) || (info?.size ?? null) !== (was?.size ?? null)) {
          if (resume) { left.push(change.path); continue; }
          throw new DomainError("SCENE_CHANGED", "撤销的时候文件又变了，已经退回原样，请重新看一遍");
        }
        try {
          await this.inside(change.path);
          if (change.after) await put(join(staging, change.path), at); else await drop(at, shadow.worktree);
          swapped.push(change);
        } catch (error) { if (!resume) throw error; failed.push(change.path); }
      }
      return { left, failed };
    } finally { await rm(staging, { recursive: true, force: true }); }
  }
  /** What is in the working tree at these paths, by content. */
  private async current(paths: string[]): Promise<Map<string, { entry: Entry; mtimeMs: number; size: number }>> {
    const out = new Map<string, { entry: Entry; mtimeMs: number; size: number }>(), files: string[] = [];
    for (const path of paths) {
      const info = await entryAt(this.shadow.worktree, path);
      if (!info || info.isDirectory()) continue;
      const mode = info.isSymbolicLink() ? "120000" : info.mode & 0o100 ? "100755" : "100644";
      out.set(path, { entry: { mode, sha: "" }, mtimeMs: info.mtimeMs, size: info.size });
      if (!info.isSymbolicLink()) files.push(path);
      else out.get(path)!.entry!.sha = (await this.shadow.plain(["hash-object", "--no-filters", "--stdin"], { input: await readlink(join(this.shadow.worktree, path), { encoding: "buffer" }) })).text.trim();
    }
    // A file that cannot be read has no hash and is like nothing: it is not touched.
    const hashes = await this.shadow.hashes(files); for (const path of files) out.get(path)!.entry!.sha = hashes.get(path) ?? "";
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
const alike = (a: Entry, b: Entry) => a === null || b === null ? a === b : a.sha === b.sha && a.mode === b.mode;

async function put(from: string, at: string): Promise<void> {
  await mkdir(dirname(at), { recursive: true });
  try { await rename(from, at); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    // Another disk: copied beside its place first, so the last step is still one step.
    const beside = `${at}.${randomUUID()}.evoloop-scene`;
    try { if ((await lstat(from)).isSymbolicLink()) await symlink(await readlink(from), beside); else await copyFile(from, beside, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL); await rename(beside, at); } catch (failure) { await rm(beside, { force: true }); throw failure; }
  }
}
/** Takes a directory away that has nothing but directories in it. */
async function clear(at: string): Promise<boolean> {
  const inside = await readdir(at, { withFileTypes: true, recursive: true });
  if (!inside.every(item => item.isDirectory())) return false;
  // One by one, so that a file somebody writes in there meanwhile stops it.
  for (const dir of [...inside.map(item => join(item.parentPath, item.name)).sort((a, b) => b.length - a.length), at]) if (!await rmdir(dir).then(() => true, () => false)) return false;
  return true;
}
async function drop(at: string, root: string): Promise<void> {
  await rm(at, { force: true });
  for (let dir = dirname(at); dir !== root && dir.startsWith(`${root}/`); dir = dirname(dir)) if (!await rmdir(dir).then(() => true, () => false)) return;
}
