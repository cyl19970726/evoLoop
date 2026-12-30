import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { commandOf, fields, git, NO_INDEX, type GitOptions } from "./git.js";
import { readPlain, writePlain } from "./plain-files.js";
import { parseWalk, walk, type Closed, type Listed, type Unlisted } from "./walk.js";

/** One file above this size, or files above the other in one snapshot, are not kept: a disk full of copies would stop everything else. */
export const SNAPSHOT_LIMITS = { fileBytes: 20 * 1024 * 1024, newBytes: 200 * 1024 * 1024 } as const;
/** A file a snapshot does not hold, and what it looked like, so a change of it is still noticed. `unread`: because it could not be read. */
export interface Unsaved { path: string; size: number; mtimeMs: number; unread?: true }
export interface Snapshot {
  tree: string; head: string | null; branch: string | null; unsaved: Unsaved[];
  /** Files Git changes on their way in (a filter, line ends): the tree has Git's form of them, for showing only. What was in them is not kept. */
  altered: string[];
}
/** One path of a tree; null: not there. `perm`: what may be done with it, of which a tree only knows whether it can be run. */
export type Entry = { mode: string; sha: string; perm?: number | undefined } | null;
export interface Change { path: string; before: Entry; after: Entry }

/** The first directory on the way to this path that is a link. What lies behind it is somewhere else and is not this path. */
export async function linkAbove(root: string, path: string, known = new Map<string, Promise<boolean>>()): Promise<string | null> {
  const parts = path.split("/").slice(0, -1);
  for (let n = 1; n <= parts.length; n++) {
    const dir = parts.slice(0, n).join("/"); let link = known.get(dir);
    if (!link) known.set(dir, link = lstat(join(root, dir)).then(info => info.isSymbolicLink(), () => false));
    if (await link) return dir;
  }
  return null;
}
/** What is at this path itself; null when nothing is, or only behind a link. */
export const entryAt = async (root: string, path: string) => await linkAbove(root, path) ? null : lstat(join(root, path)).catch(() => null);
const exists = (path: string) => stat(path).then(() => true, () => false);
/**
 * A private repository beside a working tree: it has its own index, objects and refs and only reads the objects of the owner's repository.
 * Saving a copy therefore touches nothing of theirs (index, branches, refs, objects), and removing the directory gives all its space back.
 */
export class Shadow {
  private ready: Promise<{ common: string; gitDir: string }> | null = null;
  private readonly dir: string;
  /** `looking`: a view for somebody who reads. It sees everything here and writes beside it, and goes with its directory. */
  constructor(readonly worktree: string, readonly root: string, private readonly limits: { fileBytes: number; newBytes: number } = SNAPSHOT_LIMITS, private readonly looking: { parent: Shadow; dir: string } | null = null) { this.dir = join(root, "git"); }

  /** git on the private repository with the working tree as its own. Every `diff-tree` goes without its index (NO_INDEX says why). */
  async run(args: string[], options: Partial<GitOptions> = {}) {
    await this.open();
    const env = this.looking ? { GIT_INDEX_FILE: join(this.looking.dir, "index"), GIT_OBJECT_DIRECTORY: join(this.looking.dir, "objects") } : {};
    return git([...this.looking ? ["-c", "core.looseCompression=0"] : [], ...args], { cwd: this.worktree, ...options, env: { GIT_DIR: this.dir, GIT_WORK_TREE: this.worktree, ...identity, ...env, ...options.env, ...commandOf(args) === "diff-tree" ? NO_INDEX : {} } });
  }
  /**
   * git on the same objects without anybody's configuration: files are read and written byte for byte, and contents are merged by Git's own text merge,
   * whatever attributes and programs the repository or its owner names.
   */
  async plain(args: string[], options: Partial<GitOptions> = {}) {
    await this.open();
    return git(args, { cwd: this.worktree, ...options, env: { GIT_DIR: join(this.root, "plain"), GIT_WORK_TREE: this.worktree, GIT_OBJECT_DIRECTORY: join(this.looking?.dir ?? this.dir, "objects"),
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...options.env } });
  }
  private serialLook = 0;
  private readers = 0;
  /** Work for somebody who only reads: what has to be written for it is gone afterwards. */
  async look<T>(work: (view: Shadow) => Promise<T>): Promise<T> {
    await this.open();
    const dir = join(this.root, `look-${process.pid}-${++this.serialLook}`);
    this.readers++;
    try {
      await mkdir(join(dir, "objects", "info"), { recursive: true, mode: 0o700 });
      await writeFile(join(dir, "objects", "info", "alternates"), `${join(this.dir, "objects")}\n`);
      await this.copyIndex(join(this.dir, "index"), join(dir, "index")).catch(() => undefined);
      return await work(new Shadow(this.worktree, this.root, this.limits, { parent: this, dir }));
    } finally { this.readers--; await rm(dir, { recursive: true, force: true }); }
  }
  /** git on the owner's repository, for reading only. */
  theirs(args: string[], options: Partial<GitOptions> = {}) { return git(args, { cwd: this.worktree, ...options }); }

  open(): Promise<{ common: string; gitDir: string }> {
    if (this.looking) return this.looking.parent.open();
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
      const plain = join(this.root, "plain");
      await rm(plain, { recursive: true, force: true });
      await git(["init", "-q", `--object-format=${format}`, `--separate-git-dir=${plain}`, join(this.root, "unused")], { cwd: this.root, env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
      await rm(join(this.root, "unused"), { recursive: true, force: true }); await mkdir(join(plain, "info"), { recursive: true });
      // This file wins over every other one that gives attributes.
      await writeFile(join(plain, "info", "attributes"), "* -text !eol !crlf -filter -ident !working-tree-encoding merge\n");
      await this.saveAltered(started ? await this.alteredAtFirst() : []);
      await writePlain(join(this.root, "worktree"), this.worktree);
      await writeFile(join(this.dir, "ready"), "");
    }
    // What readers left behind when the service was stopped.
    for (const name of await readdir(this.root)) if (/^(look|index)-/.test(name)) await rm(join(this.root, name), { recursive: true, force: true });
    return { common, gitDir };
  }
  /** With its time: git reads a file again when it is as new as the index, and must go on doing so. */
  private async copyIndex(from: string, to = join(this.dir, "index")): Promise<void> {
    // A Date is rounded: the last half millisecond of a second would become the next one, and git, which looks at whole seconds, would take a change in it for none.
    const { bytes, atime, mtimeMs } = await readPlain(from);
    await writePlain(to, bytes, { atime, mtime: new Date(Math.floor(mtimeMs)) });
  }
  private raw(args: string[], options: Partial<GitOptions> = {}) { return git(args, { cwd: this.worktree, ...options, env: { GIT_DIR: this.dir, GIT_WORK_TREE: this.worktree } }); }

  // --- files Git changes on their way in ---

  /** Paths for which an attribute or the configuration asks for a change. `ends`: only of line ends, which always changes the size. */
  private async asked(paths: string[]): Promise<Map<string, "ends" | "any">> {
    const out = new Map<string, "ends" | "any">();
    if (!paths.length) return out;
    const names = ["filter", "ident", "working-tree-encoding", "text", "eol", "crlf"], auto = ["true", "input"].includes((await this.raw(["config", "core.autocrlf"], { answers: [0, 1] })).text.trim());
    if (auto) for (const path of paths) out.set(path, "ends");
    const all = fields((await this.raw(["check-attr", "-z", "--stdin", ...names], { input: `${paths.join("\0")}\0`, maxBytes: 512 * 1024 * 1024 })).text);
    for (let i = 0; i + 2 < all.length; i += 3) {
      const [path, name, value] = [all[i]!, all[i + 1]!, all[i + 2]!];
      if (value === "unspecified" || value === "unset") continue;
      if (names.indexOf(name) < 3) out.set(path, "any"); else if (!out.has(path)) out.set(path, "ends");
    }
    return out;
  }
  /** The hashes of these files as they are, byte for byte. A file that cannot be read has none. */
  async hashes(paths: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>(), odd = paths.filter(path => /[\n\r"]/.test(path) || path.startsWith(" ")), even = paths.filter(path => !odd.includes(path));
    const many = even.length ? (await this.plain(["hash-object", "--no-filters", "--stdin-paths"], { input: `${even.join("\n")}\n` }).catch(() => null))?.text.trim().split("\n") : [];
    if (many) many.forEach((sha, i) => out.set(even[i]!, sha)); else odd.push(...even);
    for (const path of odd) { const one = await this.plain(["hash-object", "--no-filters", "--", path]).catch(() => null); if (one) out.set(path, one.text.trim()); }
    return out;
  }
  private get alteredFile() { return join(this.looking?.dir ?? this.root, "altered"); }
  private alteredNow: string[] | null = null;
  private async altered(): Promise<string[]> {
    return this.alteredNow ??= await readPlain(this.looking && !await exists(this.alteredFile) ? this.looking.parent.alteredFile : this.alteredFile)
      // Not the list that was written here: it is made anew, as at the start.
      .then(({ bytes }) => fields(bytes.toString("utf8")), (error: NodeJS.ErrnoException) => { if (error.code !== "ENOTPLAIN") throw error; return this.alteredAtFirst(); });
  }
  private async saveAltered(paths: string[]): Promise<void> { this.alteredNow = [...paths].sort(); await writePlain(this.alteredFile, this.alteredNow.map(path => `${path}\0`).join("")); }
  /** Among the files that came with the owner's index, which was not read again: the working tree may have them in another form. */
  private async alteredAtFirst(): Promise<string[]> {
    const staged = new Map(fields((await this.raw(["ls-files", "-z", "--stage"])).text).map(line => { const [about, path] = line.split("\t") as [string, string], [mode, sha] = about.split(" ") as [string, string]; return [path, { mode, sha }] as const; }).filter(([, e]) => e.mode.startsWith("100")));
    const asked = await this.asked([...staged.keys()]), out: string[] = [], any = [...asked].filter(([, what]) => what === "any").map(([path]) => path), ends = [...asked].filter(([, what]) => what === "ends").map(([path]) => path);
    if (any.length) { const now = await git(["hash-object", "--no-filters", "--stdin-paths"], { cwd: this.worktree, input: `${any.join("\n")}\n` }).then(a => a.text.trim().split("\n"), () => [] as string[]); any.forEach((path, i) => { if (now[i] !== staged.get(path)!.sha) out.push(path); }); }
    if (ends.length) {
      const sizes = (await this.raw(["cat-file", "--batch-check=%(objectsize)"], { input: `${ends.map(path => staged.get(path)!.sha).join("\n")}\n` })).text.trim().split("\n"), { text } = await walk(this.worktree, { files: 1e6, ms: 20_000 }), there = text === null ? null : parseWalk(text);
      ends.forEach((path, i) => { if (String(there?.get(path)?.size ?? "") !== sizes[i]) out.push(path); });
    }
    return out;
  }

  async place(): Promise<{ head: string | null; branch: string | null }> {
    const [head, branch] = await Promise.all([this.theirs(["rev-parse", "-q", "--verify", "HEAD"], { answers: [0, 1] }), this.theirs(["symbolic-ref", "-q", "--short", "HEAD"], { answers: [0, 1] })]);
    return { head: head.text.trim() || null, branch: branch.text.trim() || null };
  }
  /** Somebody may keep one list for many repositories and link to it. That is not copied: git is led there and reads it by itself, as in the repository. */
  private async sameExclude(theirs: string, ours: string): Promise<void> {
    if (!(await lstat(theirs)).isSymbolicLink()) return writePlain(ours, (await readPlain(theirs)).bytes);
    const list = await realpath(theirs), fresh = `${ours}.${randomUUID()}`;
    if (!(await stat(list)).isFile()) return;
    await symlink(list, fresh); await rename(fresh, ours);
  }
  /** The working tree as it is now, ignored files left out. `room`: how many bytes there still are for new copies. */
  async snapshot(room = Infinity): Promise<Snapshot> {
    const { common } = await this.open();
    await utimes(this.root, new Date(), new Date()).catch(() => undefined);
    await this.sameExclude(join(common, "info", "exclude"), join(this.dir, "info", "exclude")).catch(() => undefined);
    const where = await this.place();
    for (let attempt = 1; ; attempt++) {
      try { return { ...await this.record(room), ...where }; }
      // A file that went away between the list and the reading; the next list no longer has it.
      catch (error) { if (attempt === 3) throw error; await rm(join(this.looking?.dir ?? this.dir, "index.lock"), { force: true }); }
    }
  }
  private async record(room: number): Promise<{ tree: string; unsaved: Unsaved[]; altered: string[] }> {
    // What differs is told byte for byte, so that no filter runs here: one that fails would leave the whole list empty. The last list has what lies behind a
    // directory that became a link, which for the others is still there.
    const env = { GIT_INDEX_FILE: join(this.looking?.dir ?? this.dir, "index") };
    const lists = await Promise.all([this.run(["ls-files", "-z", "-o", "--exclude-standard"]), this.plain(["ls-files", "-z", "-m"], { env }), this.plain(["diff-files", "-z", "--name-only", "--diff-filter=D", "--ignore-submodules=all"], { env })]);
    const paths = [...new Set(lists.flatMap(list => fields(list.text)))], links = new Map<string, Promise<boolean>>();
    const unsaved: Unsaved[] = [], found: Array<{ path: string; size: number; mtimeMs: number }> = [], gone: string[] = []; let take: string[] = [];
    for (const path of paths) {
      // A directory is a repository of its own.
      if (path.endsWith("/")) { unsaved.push({ path: path.slice(0, -1), size: 0, mtimeMs: 0 }); continue; }
      const at = join(this.worktree, path), info = await linkAbove(this.worktree, path, links) ? null : await lstat(at).catch(error => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") ? null : "closed" as const);
      if (info === "closed") { unsaved.push({ path, size: 0, mtimeMs: 0, unread: true }); continue; }
      if (!info) { gone.push(path); continue; }
      if (info.isDirectory()) { take.push(path); continue; }
      const file = { path, size: info.size, mtimeMs: info.mtimeMs };
      if (info.isFile() && !await access(at, constants.R_OK).then(() => true, () => false)) unsaved.push({ ...file, unread: true }); else if (info.isFile() && info.size > this.limits.fileBytes) unsaved.push(file); else found.push(file);
    }
    let total = 0;
    for (const file of found.sort((a, b) => a.size - b.size)) { total += file.size; if (total > Math.min(this.limits.newBytes, room)) unsaved.push(file); else take.push(file.path); }
    let altered = await this.altered();
    const soft = await this.lenient();
    if (gone.length) await this.drop(gone, soft);
    if (take.length || gone.length) {
      const asked = [...(await this.asked(take)).keys()], again = new Set([...take, ...gone]), others = altered.filter(path => !again.has(path));
      // Before the index has them: whatever happens in between, a changed form is never taken for the file.
      if (asked.length || others.length !== altered.length) await this.saveAltered([...others, ...asked]);
      const unread = new Set(await this.add(take, soft)); take = take.filter(path => !unread.has(path));
      for (const path of unread) { const info = await entryAt(this.worktree, path); unsaved.push({ path, size: info?.size ?? 0, mtimeMs: info?.mtimeMs ?? 0, unread: true }); }
      if (asked.length) {
        const now = await this.hashes(asked), kept = new Map(fields((await this.run(["ls-files", "-z", "--stage"])).text).map(line => { const [about, path] = line.split("\t") as [string, string]; return [path, about.split(" ")[1]!]; }));
        await this.saveAltered([...others, ...asked.filter(path => kept.has(path) && now.get(path) !== kept.get(path))]);
      }
      altered = await this.altered();
    }
    return { altered, tree: (await this.run(["write-tree"], { env: soft })).text.trim(), unsaved: unsaved.sort((a, b) => a.path < b.path ? -1 : 1) };
  }

  /**
   * For commands that write the index: they run filters, also of files nobody named, and one that is marked as required and fails ends the command. Here
   * such a file is taken as it is instead.
   */
  private async lenient(): Promise<Record<string, string>> {
    const required = fields((await this.raw(["config", "-z", "--name-only", "--get-regexp", "^filter\\..*\\.required$"], { answers: [0, 1] })).text), keys = [...new Set(required), "core.safecrlf"];
    return { GIT_CONFIG_COUNT: String(keys.length), ...Object.fromEntries(keys.flatMap((key, i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, "false"]])) };
  }
  private drop(paths: string[], env: Record<string, string>) { return this.run(["update-index", "--force-remove", "-z", "--stdin"], { env, input: `${paths.join("\0")}\0` }); }
  /** Reads these files into the index. One that git refuses (an encoding it does not have, no permission) keeps no other from being read; returns those. */
  private async add(all: string[], env: Record<string, string>): Promise<string[]> {
    const lock = join(this.looking?.dir ?? this.dir, "index.lock"); let tries = 80;
    const go = async (paths: string[], again: boolean): Promise<string[]> => {
      if (!paths.length) return [];
      // So many refusals are not about single files; then none of the rest is taken for read.
      if (tries-- <= 0) return paths;
      try { await this.run(["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], { env, input: `${paths.join("\0")}\0` }); return []; }
      catch {
        await rm(lock, { force: true });
        if (paths.length === 1 && !await entryAt(this.worktree, paths[0]!)) { await this.drop(paths, env); return []; }
        if (again) return go(paths, false);
        if (paths.length === 1) return paths;
        const half = paths.length >> 1; return [...await go(paths.slice(0, half), false), ...await go(paths.slice(half), false)];
      }
    };
    return go(all, true);
  }
  /** Files the owner told git to look away from (`skip-worktree`, `assume-unchanged`): the tree has them as they were committed, not as they are. */
  async lookedAwayFrom(): Promise<string[]> { return fields((await this.run(["ls-files", "-z", "-v"])).text).filter(line => /^(?:[a-z]|S) /.test(line)).map(line => line.slice(2)); }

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
  /** Files that have another name in the second tree, by content. */
  async renames(from: string, to: string): Promise<Array<{ from: string; to: string }>> {
    const raw = fields((await this.run(["diff-tree", "-r", "-z", "-M", "--raw", "--diff-filter=R", from, to])).text), out: Array<{ from: string; to: string }> = [];
    for (let i = 0; i + 2 < raw.length; i += 3) out.push({ from: raw[i + 1]!, to: raw[i + 2]! });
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
    const index = join(this.looking?.dir ?? this.root, `index-${process.pid}-${++this.serial}`);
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
  /** Frees what no ref names any more. This private repository only, and not while somebody reads from it. */
  async prune(): Promise<boolean> { if (this.readers) return false; await this.run(["prune", "--expire=now"]); return true; }

  /** The names, sizes and identities of everything in the working directory, kept as one object; none when that was too much. */
  async list(): Promise<{ list: string | null; closed?: Closed[]; unlisted?: Unlisted }> {
    const [{ text, closed, unlisted }] = await Promise.all([walk(this.worktree), this.open()]);
    if (text === null) return { list: null, unlisted: unlisted ?? { why: "failed", dir: "" } };
    return { list: (await this.run(["-c", "core.looseCompression=1", "hash-object", "-w", "--stdin"], { input: text })).text.trim(), ...closed.length ? { closed } : {} };
  }
  private listing: { sha: string; files: Map<string, Listed> } | null = null;
  async listed(sha: string): Promise<Map<string, Listed>> {
    const home = this.looking?.parent ?? this;
    if (home.listing?.sha !== sha) home.listing = { sha, files: parseWalk((await this.run(["cat-file", "blob", sha], { maxBytes: 512 * 1024 * 1024 })).text) };
    return home.listing.files;
  }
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
