import { constants } from "node:fs";
import { access, copyFile, lstat, mkdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fields, git, type GitOptions } from "./git.js";

/** One file above this size, or files above the other in one snapshot, are not kept: a disk full of copies would stop everything else. */
export const SNAPSHOT_LIMITS = { fileBytes: 20 * 1024 * 1024, newBytes: 200 * 1024 * 1024 } as const;
/** A file a snapshot does not hold, and what it looked like, so a change of it is still noticed. */
export interface Unsaved { path: string; size: number; mtimeMs: number }
export interface Snapshot { tree: string; head: string | null; branch: string | null; unsaved: Unsaved[] }
/** One path of a tree; null: not there. */
export type Entry = { mode: string; sha: string } | null;
export interface Change { path: string; before: Entry; after: Entry }

const exists = (path: string) => stat(path).then(() => true, () => false);
/**
 * A private repository beside a working tree: it has its own index, objects and refs and only reads the objects of the owner's repository.
 * Saving a copy therefore touches nothing of theirs (index, branches, refs, objects), and removing the directory gives all its space back.
 */
export class Shadow {
  private ready: Promise<{ common: string; gitDir: string }> | null = null;
  private readonly dir: string;
  constructor(readonly worktree: string, readonly root: string, private readonly limits: { fileBytes: number; newBytes: number } = SNAPSHOT_LIMITS) { this.dir = join(root, "git"); }

  /** git on the private repository with the working tree as its own. */
  async run(args: string[], options: Partial<GitOptions> = {}) {
    await this.open();
    return git(args, { cwd: this.worktree, ...options, env: { GIT_DIR: this.dir, GIT_WORK_TREE: this.worktree, ...identity, ...options.env } });
  }
  /** git on the owner's repository, for reading only. */
  theirs(args: string[], options: Partial<GitOptions> = {}) { return git(args, { cwd: this.worktree, ...options }); }

  open(): Promise<{ common: string; gitDir: string }> {
    this.ready ??= this.prepare().catch(error => { this.ready = null; throw error; });
    return this.ready;
  }
  private async prepare(): Promise<{ common: string; gitDir: string }> {
    const [top, common, gitDir, format] = (await this.theirs(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--absolute-git-dir", "--show-object-format"])).text.trim().split("\n") as [string, string, string, string];
    if (await realpath(top) !== await realpath(this.worktree)) throw new Error("the working directory is not the top of its repository");
    if (!await exists(join(this.dir, "ready"))) {
      await rm(this.dir, { recursive: true, force: true });
      await mkdir(dirname(this.dir), { recursive: true, mode: 0o700 });
      await git(["init", "-q", "--bare", `--object-format=${format}`, this.dir], { cwd: this.root });
      await writeFile(join(this.dir, "objects", "info", "alternates"), `${join(common, "objects")}\n`);
      // Line endings, filters and the like come from their configuration; what follows it wins over it.
      const own = await readFile(join(this.dir, "config"), "utf8");
      await writeFile(join(this.dir, "config"), `[include]\n\tpath = ${JSON.stringify(join(common, "config"))}\n${own}[core]\n\tbare = false\n\tsplitIndex = false\n\tuntrackedCache = false\n[commit]\n\tgpgSign = false\n`);
      // Their index knows which files are unchanged, so nothing has to be read again, however large the repository.
      const started = await this.copyIndex(join(gitDir, "index")).then(() => this.raw(["ls-files", "-z", "--stage", "--", "."]).then(() => true)).catch(() => false);
      if (!started) { await rm(join(this.dir, "index"), { force: true }); if ((await this.theirs(["rev-parse", "-q", "--verify", "HEAD"], { answers: [0, 1] })).code === 0) await this.raw(["read-tree", (await this.theirs(["rev-parse", "HEAD^{tree}"])).text.trim()]); }
      await writeFile(join(this.root, "worktree"), this.worktree);
      await writeFile(join(this.dir, "ready"), "");
    }
    return { common, gitDir };
  }
  /** With its time: git reads a file again when it is as new as the index, and must go on doing so. */
  private async copyIndex(from: string): Promise<void> {
    const { atime, mtime } = await stat(from), to = join(this.dir, "index");
    await copyFile(from, to); await utimes(to, atime, mtime);
  }
  private raw(args: string[]) { return git(args, { cwd: this.worktree, env: { GIT_DIR: this.dir, GIT_WORK_TREE: this.worktree } }); }

  async place(): Promise<{ head: string | null; branch: string | null }> {
    const [head, branch] = await Promise.all([this.theirs(["rev-parse", "-q", "--verify", "HEAD"], { answers: [0, 1] }), this.theirs(["symbolic-ref", "-q", "--short", "HEAD"], { answers: [0, 1] })]);
    return { head: head.text.trim() || null, branch: branch.text.trim() || null };
  }
  /** The working tree as it is now, ignored files left out. */
  async snapshot(): Promise<Snapshot> {
    const { common } = await this.open();
    await utimes(this.root, new Date(), new Date()).catch(() => undefined);
    await copyFile(join(common, "info", "exclude"), join(this.dir, "info", "exclude")).catch(() => undefined);
    const where = await this.place();
    for (let attempt = 1; ; attempt++) {
      try { return { ...await this.record(), ...where }; }
      // A file that went away between the list and the reading; the next list no longer has it.
      catch (error) { if (attempt === 3) throw error; await rm(join(this.dir, "index.lock"), { force: true }); }
    }
  }
  private async record(): Promise<{ tree: string; unsaved: Unsaved[] }> {
    const paths = [...new Set(fields((await this.run(["ls-files", "-z", "-m", "-o", "--exclude-standard"])).text))];
    const unsaved: Unsaved[] = [], found: Array<{ path: string; size: number; mtimeMs: number }> = [], take: string[] = [];
    for (const path of paths) {
      // A directory is a repository of its own.
      if (path.endsWith("/")) { unsaved.push({ path: path.slice(0, -1), size: 0, mtimeMs: 0 }); continue; }
      const at = join(this.worktree, path), info = await lstat(at).catch(() => null);
      if (!info || info.isDirectory()) { take.push(path); continue; }
      const file = { path, size: info.size, mtimeMs: info.mtimeMs };
      if (info.isFile() && (info.size > this.limits.fileBytes || !await access(at, constants.R_OK).then(() => true, () => false))) unsaved.push(file); else found.push(file);
    }
    let total = 0;
    for (const file of found.sort((a, b) => a.size - b.size)) { total += file.size; if (total > this.limits.newBytes) unsaved.push(file); else take.push(file.path); }
    if (take.length) await this.run(["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], { input: `${take.join("\0")}\0` });
    return { tree: (await this.run(["write-tree"])).text.trim(), unsaved: unsaved.sort((a, b) => a.path < b.path ? -1 : 1) };
  }

  /** Paths that differ, renames as a path gone and a path new. */
  async changes(from: string, to: string): Promise<Change[]> {
    if (from === to) return [];
    const raw = fields((await this.run(["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", from, to])).text), out: Change[] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [oldMode, mode, oldSha, sha] = raw[i]!.slice(1).split(" ") as [string, string, string, string];
      const entry = (m: string, s: string): Entry => /^0+$/.test(m) ? null : { mode: m, sha: s };
      out.push({ path: raw[i + 1]!, before: entry(oldMode, oldSha), after: entry(mode, sha) });
    }
    return out;
  }
  /** A tree with these paths as `after` says. */
  async withChanges(tree: string, changes: Change[]): Promise<string> {
    if (!changes.length) return tree;
    return this.scratch(async index => {
      await this.run(["read-tree", tree], { env: index });
      const zero = "0".repeat(tree.length);
      // What goes away first, so a file can take the place of a directory and the other way round.
      const lines = [...changes].sort((a, b) => Number(!!a.after) - Number(!!b.after)).map(c => c.after ? `${c.after.mode} ${c.after.sha}\t${c.path}\0` : `0 ${zero}\t${c.path}\0`);
      await this.run(["update-index", "-z", "--index-info"], { env: index, input: lines.join("") });
      return (await this.run(["write-tree"], { env: index })).text.trim();
    });
  }
  private serial = 0;
  /** Work with an index of its own that is gone afterwards. */
  async scratch<T>(work: (env: Record<string, string>) => Promise<T>): Promise<T> {
    const index = join(this.root, `index-${process.pid}-${++this.serial}`);
    try { return await work({ GIT_INDEX_FILE: index }); } finally { await rm(index, { force: true }); await rm(`${index}.lock`, { force: true }); }
  }
  /** Saves a note with a tree, following `parent`; the note is JSON. */
  async commit(tree: string, note: unknown, parents: string[] = []): Promise<string> {
    return (await this.run(["commit-tree", tree, ...parents.flatMap(p => ["-p", p]), "-F", "-"], { input: JSON.stringify(note) })).text.trim();
  }
  async setRef(ref: string, commit: string | null): Promise<void> { await this.run(commit ? ["update-ref", ref, commit] : ["update-ref", "-d", ref]); }
  async refs(prefix: string): Promise<Array<{ ref: string; commit: string }>> {
    return (await this.run(["for-each-ref", "--format=%(refname) %(objectname)", prefix])).text.split("\n").filter(Boolean).map(line => { const [ref, commit] = line.split(" ") as [string, string]; return { ref, commit }; });
  }
  /** Frees what no ref names any more. This private repository only. */
  async prune(): Promise<void> { await this.run(["prune", "--expire=now"]); }
  async bytes(): Promise<number> {
    const text = (await this.run(["count-objects", "-v"])).text, of = (name: string) => Number(new RegExp(`^${name}: (\\d+)`, "m").exec(text)?.[1] ?? 0);
    return (of("size") + of("size-pack")) * 1024;
  }
  async remove(): Promise<void> {
    // Under another name first: a removal that is cut off never leaves half a repository that looks whole.
    const gone = `${this.root}.gone`; this.ready = null;
    await rm(gone, { recursive: true, force: true });
    if (await rename(this.root, gone).then(() => true, () => false)) await rm(gone, { recursive: true, force: true });
  }
}
const identity = { GIT_AUTHOR_NAME: "evoloop", GIT_AUTHOR_EMAIL: "scene@evoloop.invalid", GIT_COMMITTER_NAME: "evoloop", GIT_COMMITTER_EMAIL: "scene@evoloop.invalid" };
