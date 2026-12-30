import { lstat, mkdir, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "./git.js";
import { writePlain } from "./plain-files.js";

export interface WhereDeps {
  root: string;
  session(projectId: string, sessionId: string): Promise<{ cwd: string } | null>;
  /** The directories of the Sessions the owner opened: only their opener reads them, so nobody else's Session leads there. */
  ownDirectories(): string[];
  /** Another working tree than before. */
  moved(projectId: string, sessionId: string): void;
  note(words: string): void;
}
/** One Turn: the working tree a file it changed was last in, its commands counted once each, and how many ran in which working tree. */
interface Turn { id: string; files: string | null; commands: Set<string>; /** How many reports of changed files there were as each command began. */ begun: Map<string, number>; reports: number; trees: Map<string, { count: number; last: number }>; known: Set<string> }

const there = (path: string) => lstat(path).then(() => true, () => false);
/** The nearest directory from here up that holds a `.git`, as the system writes it: a working tree, or another repository inside one. */
async function topOf(dir: string): Promise<string | null> {
  for (let at = await realpath(dir).catch(() => null); at; at = dirname(at) === at ? null : dirname(at)) if (await there(join(at, ".git"))) return at;
  return null;
}
/** The nearest directory from here up that is there: the last file of one that was deleted may have taken it along. */
async function standing(dir: string): Promise<string> { while (!await there(dir) && dirname(dir) !== dir) dir = dirname(dir); return dir; }
/** What the working trees of one repository have in common, and no other's. */
const repositoryOf = (cwd: string): Promise<string> => git(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, timeoutMs: 10_000 }).then(answer => realpath(answer.text.replace(/\n$/, "")));
/** The working trees this repository lists and that are there. */
async function listed(cwd: string): Promise<Array<string | null>> {
  const blocks = (await git(["worktree", "list", "--porcelain", "-z"], { cwd, timeoutMs: 10_000 })).text.split("\0\0").map(block => block.split("\0"));
  return Promise.all(blocks.filter(lines => !lines.includes("bare")).map(lines => realpath(lines.find(line => line.startsWith("worktree "))?.slice(9) ?? "").catch(() => null)));
}
/** A path as an engine writes it: plain, from the Session's directory, or a `file://` address. Null: none of this machine. */
const pathOf = (path: string, cwd: string): string | null => {
  if (!path || path.includes("\0")) return null;
  try { return /^file:/i.test(path) ? fileURLToPath(path) : resolve(cwd, path); } catch { return null; }
};

/**
 * Which working tree a Session that is not the owner's own is at work in. The directory it was given is one thing; for a task it often makes another
 * working tree and changes the files there. Told from what its engine reports, one Turn after another, by the first of these that answers:
 *   1 the files it changed in this Turn, with its own tool or a patch in a command: the latest that lies in a working tree; one that lies elsewhere is passed over;
 *   2 the directories its commands were given in this Turn, except the Session's own: the working tree with the most, of two alike the later;
 *   3 what it was before this Turn; the Session's own directory while nothing was ever told.
 * Only a working tree that the Session's own repository lists and that is still there. One small file for each Session keeps it over a restart.
 */
export class Whereabouts {
  private readonly dir: string;
  private readonly turns = new Map<string, Turn>();
  private readonly queues = new Map<string, Promise<void>>();
  constructor(private readonly deps: WhereDeps) { this.dir = join(deps.root, "sessions"); }

  begun(projectId: string, sessionId: string, turnId: string): void {
    const key = `${projectId}.${sessionId}`;
    if (this.turns.get(key)?.id !== turnId) this.turns.set(key, { id: turnId, files: null, commands: new Set(), begun: new Map(), reports: 0, trees: new Map(), known: new Set() });
  }
  /** `by`: a command changed them before it ended, nobody knows when: what was told of other files since it began may be later, and stands. */
  files(projectId: string, sessionId: string, turnId: string, paths: string[], by?: string): void {
    this.during(projectId, sessionId, turnId, async (turn, cwd) => {
      if (by !== undefined && turn.reports > (turn.begun.get(by) ?? turn.reports)) return null;
      let last: string | null = null;
      for (const path of paths) { const at = pathOf(path, cwd); last = at && await this.tree(cwd, await standing(dirname(at)), turn.known) || last; }
      if (last) { turn.files = last; turn.reports++; }
      return last;
    });
  }
  command(projectId: string, sessionId: string, turnId: string, id: string, dir: string): void {
    this.during(projectId, sessionId, turnId, async (turn, cwd, home) => {
      if (!turn.begun.has(id)) turn.begun.set(id, turn.reports);
      if (turn.files && await there(turn.files) || turn.commands.has(id)) return null;
      turn.commands.add(id);
      const at = pathOf(dir, cwd), tree = at && await this.tree(cwd, at, turn.known);
      if (!tree || tree === home) return null;
      for (const gone of turn.trees.keys()) if (!await there(gone)) turn.trees.delete(gone);
      turn.trees.set(tree, { count: (turn.trees.get(tree)?.count ?? 0) + 1, last: turn.commands.size });
      return [...turn.trees].sort(([, a], [, b]) => b.count - a.count || b.last - a.last)[0]![0];
    });
  }
  /** Where it is at work now, after everything reported so far; `cwd`, the Session's own directory, when that is not known or not there any more. */
  async of(projectId: string, sessionId: string, cwd: string): Promise<string> {
    const key = `${projectId}.${sessionId}`; await this.queues.get(key);
    const kept = await this.kept(key);
    return kept && await topOf(cwd) && await this.tree(cwd, kept) === kept ? kept : cwd;
  }
  /** The Sessions last seen at work in this working tree. */
  async seenIn(tree: string): Promise<string[]> {
    const out: string[] = [];
    for (const key of await this.keys()) if (await this.kept(key) === tree) out.push(key.split(".")[1]!);
    return out;
  }
  /** What is kept of a working tree that is gone. */
  async sweep(): Promise<void> {
    for (const key of await this.keys()) await this.serial(key, async () => { const tree = await this.kept(key); if (tree !== null && !await stat(tree).then(() => true, () => false)) await rm(join(this.dir, key), { force: true }); });
  }

  private during(projectId: string, sessionId: string, turnId: string, work: (turn: Turn, cwd: string, home: string) => Promise<string | null>): void {
    const key = `${projectId}.${sessionId}`;
    if (!this.turns.has(key)) this.begun(projectId, sessionId, turnId);
    const turn = this.turns.get(key)!;
    // A command left running by an earlier Turn is told in that Turn's name when it ends: it does not say where the work is now.
    if (turn.id !== turnId) return;
    void this.serial(key, async () => {
      const cwd = (await this.deps.session(projectId, sessionId))?.cwd, home = cwd ? await topOf(cwd) : null;
      if (!cwd || !home) return;
      turn.known.add(home);
      const tree = await work(turn, cwd, home);
      if (tree && await this.keep(key, tree === home ? null : tree)) this.deps.moved(projectId, sessionId);
    });
  }
  /** The working tree this directory lies in. `known`: those already looked up, so that not every command asks git. */
  private async tree(cwd: string, dir: string, known = new Set<string>()): Promise<string | null> {
    const top = await topOf(dir);
    if (!top || (await Promise.all(this.deps.ownDirectories().map(own => realpath(own).catch(() => own)))).includes(top)) return null;
    if (known.has(top)) return top;
    // Listed, and still that one: another repository may have been made where a working tree was taken away without a word to git.
    const [trees, ours, theirs] = await Promise.all([listed(cwd), repositoryOf(cwd), repositoryOf(top).catch(() => null)]);
    if (!trees.includes(top) || ours !== theirs) return null;
    known.add(top); return top;
  }
  private keys(): Promise<string[]> { return readdir(this.dir).catch(() => []); }
  private kept(key: string): Promise<string | null> { return readFile(join(this.dir, key), "utf8").catch(() => null); }
  /** False: it is what was kept already. */
  private async keep(key: string, tree: string | null): Promise<boolean> {
    if (await this.kept(key) === tree) return false;
    if (tree === null) await rm(join(this.dir, key), { force: true }); else { await mkdir(this.dir, { recursive: true, mode: 0o700 }); await writePlain(join(this.dir, key), tree); }
    return true;
  }
  /** One after another for each Session, in the order the engine told them. */
  private serial(key: string, work: () => Promise<void>): Promise<void> {
    const next: Promise<void> = (this.queues.get(key) ?? Promise.resolve()).then(work).catch(error => this.deps.note(`where a Session is at work was not told: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`))
      .finally(() => { if (this.queues.get(key) === next) this.queues.delete(key); });
    this.queues.set(key, next); return next;
  }
}
