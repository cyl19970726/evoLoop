import { constants } from "node:fs";
import { access, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fields, git, type GitOptions } from "./git.js";
import { parseWalk, walk, type Listed } from "./walk.js";

/** One file above this size, or files above the other in one snapshot, are not kept: a disk full of copies would stop everything else. */
export const SNAPSHOT_LIMITS = { fileBytes: 20 * 1024 * 1024, newBytes: 200 * 1024 * 1024 } as const;
/** A file a snapshot does not hold, and what it looked like, so a change of it is still noticed. */
export interface Unsaved { path: string; size: number; mtimeMs: number }
export interface Snapshot {
  tree: string; head: string | null; branch: string | null; unsaved: Unsaved[];
  /** Files Git changes on their way in (a filter, line ends): the tree has Git's form of them, for showing only. What was in them is not kept. */
  altered: string[];
}
/** One path of a tree; null: not there. `perm`: what may be done with it, of which a tree only knows whether it can be run. */
export type Entry = { mode: string; sha: string; perm?: number | undefined } | null;
export interface Change { path: string; before: Entry; after: Entry }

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

  /** git on the private repository with the working tree as its own. */
  async run(args: string[], options: Partial<GitOptions> = {}) {
    await this.open();
    const env = this.looking ? { GIT_INDEX_FILE: join(this.looking.dir, "index"), GIT_OBJECT_DIRECTORY: join(this.looking.dir, "objects") } : {};
    return git([...this.looking ? ["-c", "core.looseCompression=0"] : [], ...args], { cwd: this.worktree, ...options, env: { GIT_DIR: this.dir, GIT_WORK_TREE: this.worktree, ...identity, ...env, ...options.env } });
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
      await writeFile(join(this.root, "worktree"), this.worktree);
      await writeFile(join(this.dir, "ready"), "");
    }
    // What readers left behind when the service was stopped.
    for (const name of await readdir(this.root)) if (/^(look|index)-/.test(name)) await rm(join(this.root, name), { recursive: true, force: true });
    return { common, gitDir };
  }
  /** With its time: git reads a file again when it is as new as the index, and must go on doing so. */
  private async copyIndex(from: string, to = join(this.dir, "index")): Promise<void> {
    const { atime, mtime } = await stat(from);
    await copyFile(from, to, constants.COPYFILE_FICLONE); await utimes(to, atime, mtime);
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
  private async altered(): Promise<string[]> { return this.alteredNow ??= fields(await readFile(this.looking && !await exists(this.alteredFile) ? this.looking.parent.alteredFile : this.alteredFile, "utf8")); }
  private async saveAltered(paths: string[]): Promise<void> { this.alteredNow = [...paths].sort(); await writeFile(this.alteredFile, this.alteredNow.map(path => `${path}\0`).join("")); }
  /** Among the files that came with the owner's index, which was not read again: the working tree may have them in another form. */
  private async alteredAtFirst(): Promise<string[]> {
    const staged = new Map(fields((await this.raw(["ls-files", "-z", "--stage"])).text).map(line => { const [about, path] = line.split("\t") as [string, string], [mode, sha] = about.split(" ") as [string, string]; return [path, { mode, sha }] as const; }).filter(([, e]) => e.mode.startsWith("100")));
    const asked = await this.asked([...staged.keys()]), out: string[] = [], any = [...asked].filter(([, what]) => what === "any").map(([path]) => path), ends = [...asked].filter(([, what]) => what === "ends").map(([path]) => path);
    if (any.length) { const now = await git(["hash-object", "--no-filters", "--stdin-paths"], { cwd: this.worktree, input: `${any.join("\n")}\n` }).then(a => a.text.trim().split("\n"), () => [] as string[]); any.forEach((path, i) => { if (now[i] !== staged.get(path)!.sha) out.push(path); }); }
    if (ends.length) {
      const sizes = (await this.raw(["cat-file", "--batch-check=%(objectsize)"], { input: `${ends.map(path => staged.get(path)!.sha).join("\n")}\n` })).text.trim().split("\n"), text = await walk(this.worktree, { files: 1e6, ms: 20_000 }), there = text === null ? null : parseWalk(text);
      ends.forEach((path, i) => { if (String(there?.get(path)?.size ?? "") !== sizes[i]) out.push(path); });
    }
    return out;
  }

  async place(): Promise<{ head: string | null; branch: string | null }> {
    const [head, branch] = await Promise.all([this.theirs(["rev-parse", "-q", "--verify", "HEAD"], { answers: [0, 1] }), this.theirs(["symbolic-ref", "-q", "--short", "HEAD"], { answers: [0, 1] })]);
    return { head: head.text.trim() || null, branch: branch.text.trim() || null };
  }
  /** The working tree as it is now, ignored files left out. `room`: how many bytes there still are for new copies. */
  async snapshot(room = Infinity): Promise<Snapshot> {
    const { common } = await this.open();
    await utimes(this.root, new Date(), new Date()).catch(() => undefined);
    await copyFile(join(common, "info", "exclude"), join(this.dir, "info", "exclude")).catch(() => undefined);
    const where = await this.place();
    for (let attempt = 1; ; attempt++) {
      try { return { ...await this.record(room), ...where }; }
      // A file that went away between the list and the reading; the next list no longer has it.
      catch (error) { if (attempt === 3) throw error; await rm(join(this.looking?.dir ?? this.dir, "index.lock"), { force: true }); }
    }
  }
  private async record(room: number): Promise<{ tree: string; unsaved: Unsaved[]; altered: string[] }> {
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
    for (const file of found.sort((a, b) => a.size - b.size)) { total += file.size; if (total > Math.min(this.limits.newBytes, room)) unsaved.push(file); else take.push(file.path); }
    let altered = await this.altered();
    if (take.length) {
      const asked = [...(await this.asked(take)).keys()], again = new Set(take), others = altered.filter(path => !again.has(path));
      // Before the index has them: whatever happens in between, a changed form is never taken for the file.
      if (asked.length || others.length !== altered.length) await this.saveAltered([...others, ...asked]);
      await this.run(["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], { input: `${take.join("\0")}\0` });
      if (asked.length) {
        const now = await this.hashes(asked), kept = new Map(fields((await this.run(["ls-files", "-z", "--stage"])).text).map(line => { const [about, path] = line.split("\t") as [string, string]; return [path, about.split(" ")[1]!]; }));
        await this.saveAltered([...others, ...asked.filter(path => kept.has(path) && now.get(path) !== kept.get(path))]);
      }
      altered = await this.altered();
    }
    return { altered, tree: (await this.run(["write-tree"])).text.trim(), unsaved: unsaved.sort((a, b) => a.path < b.path ? -1 : 1) };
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

  /** The names, sizes and identities of everything in the working directory, kept as one object; null when that was too much. */
  async list(): Promise<string | null> {
    const [text] = await Promise.all([walk(this.worktree), this.open()]);
    return text === null ? null : (await this.run(["-c", "core.looseCompression=1", "hash-object", "-w", "--stdin"], { input: text })).text.trim();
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
