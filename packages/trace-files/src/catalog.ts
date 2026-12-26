// The catalogue: one line per time someone spoke to a session, saying which file and which bytes. No words are kept.
// It lives in a few private files, not in the database: it can always be rebuilt from the records, so losing it costs one scan.
import { createHash, randomUUID, type Hash } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { mkdir, open, readFile, readdir, realpath, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import { TraceError, takes, type TraceConfig, type TraceFolder, type TraceScope } from "./config.js";
import { cut, fixed, mask, type Masked } from "./mask.js";
import { blocks, branchOfRow, emptyJobs, jobsInCommand, jobsInWords, openingOf, overfull, pr, record, text, trimmed, wentInto, type Opening, type Row, type Speaker } from "./rows.js";

export interface Stretch {
  start: number; end: number; hash: string; from: string; to: string; speaker: Speaker;
  by?: string; byId?: string; link?: true;
  /** The line that opened it, and the last line in it: a session forked from another carries the old lines over with the same numbers. */
  opened?: string; last?: string; copied?: true;
  /** `linkedPrs`: opened here, each with the branch or worktree it came from: `owner/name#7 branch tree`, a dash for what is not known. */
  workedPrs?: string[]; linkedPrs?: string[]; prs?: string[]; workedBranches?: string[]; branches?: string[]; tasks?: string[]; trees?: string[]; made?: string[]; more?: true;
  bad?: number;
}
export interface Entry {
  folder: string; file: string; session: string; agent?: string; startedIn: string; title?: string; titleRank?: number;
  /** Bytes taken in so far, always the end of a whole line; `seen` and `mtime` are the file as it was then. */
  size: number; seen: number; mtime: number; headLength: number; head: string; tail: string;
  /** The last stretch ran into the end of the file and may still grow. */
  growing?: true; gone?: string;
  /** Unreadable lines before the first stretch. */
  bad?: number;
  stretches: Stretch[];
}
export interface Coverage {
  /** Which records are looked at and which are not, in words: an answer that leaves it out turns "not taken in" into "not there". */
  source: Masked;
  sessions: number; subagents: number; gone: number; badLines: number;
  /** Files with bytes not taken in yet, those the size limit kept out, those claimed by two scopes, those that do not say where they were opened, and files and folders that refuse to be read. */
  waiting: number; waitingBytes: number; full: number; contested: number; unplaced: number; unreadable: number; missingFolders: number;
  /** Stretches that named more jobs than are kept, so a job may be missing from them. */
  crowded: number; droppedBefore?: string;
}
export interface Limits { roundBytes: number; catalogBytes: number; windowBytes: number; lineBytes: number }
export const LIMITS: Limits = { roundBytes: 256 * 1024 ** 2, catalogBytes: 50 * 1024 ** 2, windowBytes: 8 * 1024 ** 2, lineBytes: 128 * 1024 ** 2 };

interface Saved { version: number; projectId: string; droppedBefore?: string; entries: Entry[] }
export const SOURCE = fixed("只收了 Claude 桌面的记录，没收 Codex 的");
const VERSION = 1, EDGE = 4096;
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/, AGENT_FILE = /^(agent-[A-Za-z0-9_-]{1,80})\.jsonl$/;
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex").slice(0, 32);
export const code = (error: unknown): string => text(record(error)?.code);
/** No file there, or a link where the file was. Anything else, such as a refused permission, is not the same as gone. */
export const isGone = (error: unknown): boolean => ["ENOENT", "ENOTDIR", "ELOOP"].includes(code(error));

/** Opens a record for reading only, and never through a link: a link in a named folder could point anywhere. */
export const openRecord = (path: string): Promise<FileHandle> => open(path, constants.O_RDONLY | constants.O_NOFOLLOW);

async function readAt(handle: FileHandle, start: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length); let got = 0;
  while (got < length) { const { bytesRead } = await handle.read(buffer, got, length - got, start + got); if (!bytesRead) break; got += bytesRead; }
  return buffer.subarray(0, got);
}

/** Walks whole lines from `start`; `each` returns false to stop before the line it was given. Returns where it stopped. */
export async function walkLines(handle: FileHandle, start: number, end: number, limits: Limits, each: (line: Buffer, at: number, tooLong: boolean) => boolean): Promise<number> {
  let at = start, size = limits.windowBytes;
  while (at < end) {
    const window = await readAt(handle, at, Math.min(size, end - at)), last = window.lastIndexOf(10);
    if (last < 0) {
      if (at + window.length >= end || !window.length) return at; // A line still being written.
      if (size < limits.lineBytes) { size *= 2; continue; }
      const next = await lineEnd(handle, at + window.length, end, limits.windowBytes);
      if (next < 0) return at;
      if (!each(Buffer.alloc(0), at, true)) return at;
      at = next; size = limits.windowBytes; continue;
    }
    for (let from = 0; from <= last;) {
      const stop = window.indexOf(10, from) + 1;
      if (!each(window.subarray(from, stop), at + from, false)) return at + from;
      from = stop;
    }
    at += last + 1; size = limits.windowBytes;
  }
  return at;
}
async function lineEnd(handle: FileHandle, from: number, end: number, step: number): Promise<number> {
  for (let at = from; at < end; at += step) { const found = (await readAt(handle, at, Math.min(step, end - at))).indexOf(10); if (found >= 0) return at + found + 1; }
  return -1;
}

const QUIET_LINE = /^\{"type":"([a-z-]+)"/;
const TITLES: Record<string, string> = { "custom-title": "customTitle", "agent-name": "agentName", "ai-title": "aiTitle" };
/** The line as an object when it can say something the catalogue needs, null when it cannot, undefined when it is not readable. */
export function rowOf(line: Buffer): Row | null | undefined {
  const type = QUIET_LINE.exec(line.toString("latin1", 0, 48))?.[1];
  if (type && type !== "pr-link" && !(type in TITLES) && !["user", "assistant", "attachment", "system"].includes(type)) return null;
  try { return record(JSON.parse(line.toString("utf8"))) ?? undefined; } catch { return undefined; }
}

/** A name as the catalogue keeps it: itself, or a print when it would be covered. What is asked for goes through the same, so such a name is still found, and two of them are not taken for one. */
export function asKept(name: string): string {
  const at = /#\d+$/.exec(name)?.index ?? name.length, word = name.slice(0, at);
  return (mask(word) === word ? word : `~${sha(Buffer.from(word)).slice(0, 16)}`) + name.slice(at);
}

/** Work that goes on before anyone spoke, as after a summary that opens the file. It is nobody's words, and still a stretch that can be found. */
function beforeAnyone(row: Row): Opening | null {
  return row.type === "assistant" || row.type === "user" ? { speaker: row.isCompactSummary === true ? "system" : "unclear", text: "" } : null;
}

interface Building { stretch: Omit<Stretch, "end" | "hash">; hash: Hash; jobs: ReturnType<typeof emptyJobs>; linked: string[] }

function finish(building: Building, end: number): Stretch {
  const { jobs } = building, lists = { workedPrs: jobs.workedPrs, linkedPrs: building.linked, prs: jobs.prs, workedBranches: jobs.workedBranches, branches: jobs.branches, tasks: jobs.tasks, trees: jobs.trees, made: jobs.made };
  const named = Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length).map(([key, list]) => [key, trimmed(list).map(item => item.split(" ").map(asKept).join(" "))]));
  return { ...building.stretch, end, hash: building.hash.digest("hex").slice(0, 32), ...named, ...(overfull(jobs) ? { more: true as const } : {}) };
}

export class Catalog {
  private entries: Entry[] = [];
  private droppedBefore: string | undefined;
  private loaded = false;
  private readonly limits: Limits;
  private readonly path: string;
  /** Folders by the place they really are, since one folder can be written in several ways. */
  private readonly real = new Map<string, string>();
  /** What the other scopes read, with the sessions lying there now. */
  private rivals: { folder: TraceFolder; sessions: ReadonlySet<string> }[] = [];
  constructor(private readonly config: TraceConfig, private readonly scope: TraceScope, limits: Partial<Limits> = {}, private readonly now: () => Date = () => new Date()) {
    this.limits = { ...LIMITS, ...limits };
    this.path = join(config.stateDir, `traces-${createHash("sha256").update(scope.projectId).digest("hex").slice(0, 16)}.json`);
  }

  all(): readonly Entry[] { return this.entries; }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const saved = JSON.parse(await readFile(this.path, "utf8")) as Saved;
      if (saved.version === VERSION && saved.projectId === this.scope.projectId && Array.isArray(saved.entries)) { this.entries = saved.entries; this.droppedBefore = saved.droppedBefore; }
    } catch (error) { if (code(error) && !isGone(error)) throw error; } // A damaged catalogue is made again from the records.
  }

  private async save(): Promise<void> {
    try { await mkdir(this.config.stateDir, { recursive: true, mode: 0o700 }); } catch (error) { if (code(error)) throw new TraceError(`traces.stateDir 建不了（${code(error)}）`); throw error; }
    const body = JSON.stringify({ version: VERSION, projectId: this.scope.projectId, ...(this.droppedBefore ? { droppedBefore: this.droppedBefore } : {}), entries: this.entries } satisfies Saved);
    const temporary = `${this.path}.${randomUUID()}.new`;
    try { await writeFile(temporary, body, { mode: 0o600 }); await rename(temporary, this.path); } finally { await rm(temporary, { force: true }); }
  }

  /** One round: finds the files, follows those that moved, and reads what is new, up to the round's share of bytes. */
  async refresh(): Promise<Coverage> {
    await this.load();
    const cover: Coverage = { source: SOURCE, sessions: 0, subagents: 0, gone: 0, badLines: 0, waiting: 0, waitingBytes: 0, full: 0, contested: 0, unplaced: 0, unreadable: 0, missingFolders: 0, crowded: 0 };
    await this.meetRivals();
    const { found, locked } = await this.present(cover);
    await this.match(found, locked, cover);
    let left = this.limits.roundBytes, room = this.limits.catalogBytes - this.bytes();
    for (const entry of [...this.entries].sort((a, b) => b.mtime - a.mtime)) {
      if (entry.gone) continue;
      if (left <= 0 || room <= 0) { await this.measure(entry, cover, room <= 0); continue; }
      const before = JSON.stringify(entry).length, used = await this.scan(entry, left);
      left -= used; room -= JSON.stringify(entry).length - before;
      if (!entry.gone && entry.seen < 0) await this.measure(entry, cover, false);
    }
    this.trim();
    for (const entry of this.entries) { cover[entry.agent ? "subagents" : "sessions"]++; if (entry.gone) cover.gone++; cover.badLines += entry.bad ?? 0; for (const stretch of entry.stretches) { cover.badLines += stretch.bad ?? 0; if (stretch.more) cover.crowded++; } }
    if (this.droppedBefore) cover.droppedBefore = this.droppedBefore;
    await this.save();
    return cover;
  }

  /** The file no longer says what the catalogue holds, though its size and edges look the same: the next round reads it from the beginning. */
  async again(entry: Entry): Promise<void> { startOver(entry); entry.seen = -1; await this.save(); }

  private bytes(): number { return JSON.stringify(this.entries).length; }

  /** At the size limit the entries whose file is long gone leave first, oldest first, and the day is kept so an answer can say so. */
  private trim(): void {
    let size = this.bytes();
    if (size <= this.limits.catalogBytes) return;
    const last = (entry: Entry): string => entry.stretches.at(-1)?.to ?? "";
    for (const entry of this.entries.filter(item => item.gone).sort((a, b) => last(a) < last(b) ? -1 : 1)) {
      if (size <= this.limits.catalogBytes) return;
      size -= JSON.stringify(entry).length + 1; this.entries.splice(this.entries.indexOf(entry), 1);
      if (last(entry) > (this.droppedBefore ?? "")) this.droppedBefore = last(entry);
    }
  }

  private async measure(entry: Entry, cover: Coverage, full: boolean): Promise<void> {
    try {
      const handle = await openRecord(join(entry.folder, entry.file));
      try { const { size } = await handle.stat(); if (size > entry.size) { if (full) cover.full++; else { cover.waiting++; cover.waitingBytes += size - entry.size; } } } finally { await handle.close(); }
    } catch (error) { if (!code(error)) throw error; if (!isGone(error)) cover.unreadable++; }
  }

  // -------------------------------------------------------------- which files

  private async present(cover: Coverage): Promise<{ found: Map<string, Found>; locked: string[] }> {
    const found = new Map<string, Found>(), locked: string[] = [];
    // A folder that refuses to be read is not an empty one: it is counted, and nothing below it is called gone.
    const refused = (path: string): void => { locked.push(path); cover.unreadable++; };
    for (const folder of new Set(this.scope.folders.map(item => item.path))) {
      const places = await sessionPlaces(folder, refused);
      if (!places) { if (!locked.includes(folder)) cover.missingFolders++; continue; }
      for (const place of places) for (const item of place.names) {
        const session = SESSION_FILE.exec(item.name)?.[1];
        if (session && item.isFile()) found.set(`${folder}\n${join(place.path, item.name)}`, { folder, file: join(place.path, item.name), session });
        else if (item.isDirectory() && SESSION_FILE.test(`${item.name}.jsonl`)) for (const file of await agentFiles(join(folder, place.path, item.name, "subagents"), 0, refused))
          found.set(`${folder}\n${join(place.path, item.name, "subagents", file)}`, { folder, file: join(place.path, item.name, "subagents", file), session: item.name, agent: AGENT_FILE.exec(basename(file))![1]! });
      }
    }
    return { found, locked };
  }

  private async match(present: Map<string, Found>, locked: readonly string[], cover: Coverage): Promise<void> {
    const key = (entry: Entry): string => `${entry.folder}\n${entry.file}`;
    const missing = this.entries.filter(entry => !present.has(key(entry)));
    const known = new Set(this.entries.map(key)), kept: Entry[] = [], sessions = new Set<string>();
    const mains = new Set([...present.values()].filter(file => !file.agent).map(file => file.session)), orphans = new Set<string>();
    const take = async (name: string, file: Found): Promise<void> => {
      let entry = known.has(name) ? this.entries.find(item => key(item) === name) : undefined;
      if (!entry) {
        // The same session number somewhere else is the same record only if the part already read is byte for byte there.
        for (const old of missing.filter(item => item.session === file.session && item.agent === file.agent)) if (await sameStart(file, old)) { entry = old; missing.splice(missing.indexOf(old), 1); delete old.gone; old.folder = file.folder; old.file = file.file; break; }
      }
      const startedIn = entry?.startedIn ?? (file.agent ? "" : await firstPlace(join(file.folder, file.file), this.limits));
      if (startedIn === null) { cover.unreadable++; return; }
      if (!file.agent && !startedIn) { cover.unplaced++; return; }
      if (file.agent && !sessions.has(file.session) && !mains.has(file.session)) orphans.add(file.session); // Its session's own file, which says where it was opened, is not there.
      if (file.agent ? !sessions.has(file.session) : !takesIn(this.scope, file.folder, file.session, startedIn)) return;
      if (!file.agent && this.contested(file, startedIn)) { cover.contested++; return; }
      if (!file.agent) sessions.add(file.session);
      if (entry) delete entry.gone;
      kept.push(entry ?? { folder: file.folder, file: file.file, session: file.session, ...(file.agent ? { agent: file.agent } : {}), startedIn, size: 0, seen: -1, mtime: Number.MAX_SAFE_INTEGER, headLength: 0, head: "", tail: "", stretches: [] });
    };
    for (const [name, file] of present) if (!file.agent) await take(name, file);
    // A record that is gone stays in the list and says so, as long as the configuration would still take it.
    const allowed = (entry: Entry): boolean => takesIn(this.scope, entry.folder, entry.session, entry.startedIn) && !this.contested(entry, entry.startedIn);
    const goneMain = missing.filter(entry => !entry.agent && allowed(entry)); goneMain.forEach(entry => sessions.add(entry.session));
    // Only now the subagents: those of a session whose own file is gone are still there to be read.
    for (const [name, file] of present) if (file.agent) await take(name, file);
    cover.unplaced += orphans.size;
    const goneAgents = missing.filter(entry => entry.agent && sessions.has(entry.session) && this.scope.folders.some(folder => folder.path === entry.folder));
    for (const entry of [...goneMain, ...goneAgents]) { if (!locked.some(path => join(entry.folder, entry.file).startsWith(`${path}/`))) entry.gone ??= this.now().toISOString(); if (entry.stretches.length) kept.push(entry); }
    this.entries = kept;
  }

  /** Whether another scope would take this session as well. Then neither gets it, whoever asks first. */
  private contested(file: Found | Entry, startedIn: string): boolean {
    const path = join(this.placeOf(file.folder), file.file);
    return this.rivals.some(({ folder, sessions }) => (sessions.has(file.session) || path.startsWith(`${this.placeOf(folder.path)}/`)) && takes(folder, file.session, startedIn));
  }
  private placeOf(folder: string): string { return this.real.get(folder) ?? folder; }
  private async meetRivals(): Promise<void> {
    for (const folder of new Set(this.config.scopes.flatMap(scope => scope.folders.map(item => item.path)))) try { this.real.set(folder, await realpath(folder)); } catch { /* not there or refused: it is compared as it is written */ }
    this.rivals = [];
    for (const scope of this.config.scopes) if (scope !== this.scope) for (const folder of scope.folders)
      this.rivals.push({ folder, sessions: new Set((await sessionPlaces(folder.path, () => undefined) ?? []).flatMap(place => place.names.flatMap(item => SESSION_FILE.exec(item.name)?.[1] ?? []))) });
  }

  // -------------------------------------------------------------- one file

  /** Reads one record forward from where the last round stopped, and from the beginning when what was read before is no longer there. */
  private async scan(entry: Entry, budget: number): Promise<number> {
    let handle: FileHandle;
    try { handle = await openRecord(join(entry.folder, entry.file)); } catch (error) { if (!code(error)) throw error; if (isGone(error)) entry.gone = this.now().toISOString(); else entry.seen = -1; return 0; }
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return 0;
      if (stat.size === entry.seen && stat.mtimeMs === entry.mtime) return 0;
      if (entry.size && !(await unchanged(handle, stat.size, entry))) startOver(entry);
      const last = entry.growing ? entry.stretches.pop() : undefined, start = last?.start ?? entry.size;
      const linked = new Set(entry.stretches.flatMap(stretch => stretch.linkedPrs ?? []).map(link => link.split(" ")[0]!));
      let open: Building | null = null;
      const stop = await walkLines(handle, start, stat.size, this.limits, (line, at, tooLong) => {
        const row = tooLong ? undefined : rowOf(line);
        const opening = row ? openingOf(row, Boolean(entry.agent)) ?? (open || entry.stretches.length ? null : beforeAnyone(row)) : null;
        if (opening) {
          if (open) { entry.stretches.push(finish(open, at)); open = null; if (at - start >= budget) return false; }
          const from = stamp(record(row!.attachment)?.timestamp) || stamp(row!.timestamp);
          open = { hash: createHash("sha256"), jobs: emptyJobs(), linked: [], stretch: { start: at, from, to: from, speaker: opening.speaker,
            ...(opening.by ? { by: cut(mask(opening.by), 80) } : {}), ...(opening.byId ? { byId: cut(mask(opening.byId), 80) } : {}), ...(opening.mayBeFromLink ? { link: true as const } : {}),
            ...(number(row!.uuid) ? { opened: number(row!.uuid) } : {}), ...(!entry.agent && text(row!.sessionId) && row!.sessionId !== entry.session ? { copied: true as const } : {}) } };
          jobsInWords(opening.text, open.jobs);
        }
        if (open) { open.hash.update(line); if (row) follow(row, open, linked); else if (row === undefined) open.stretch.bad = (open.stretch.bad ?? 0) + 1; }
        else if (row === undefined) entry.bad = (entry.bad ?? 0) + 1;
        const name = row && typeof row.type === "string" ? TITLES[row.type] : undefined;
        if (name && text(row![name])) { const rank = row!.type === "custom-title" ? 3 : row!.type === "agent-name" ? 2 : 1; if (rank >= (entry.titleRank ?? 0)) { entry.titleRank = rank; entry.title = cut(mask(text(row![name])), 80); } }
        return true;
      });
      const still = open as Building | null;
      if (still) { entry.stretches.push(finish(still, stop)); entry.growing = true; } else delete entry.growing;
      entry.size = stop; entry.seen = stop < stat.size && !still ? -1 : stat.size; entry.mtime = stat.mtimeMs;
      entry.headLength = Math.min(EDGE, stop); entry.head = sha(await readAt(handle, 0, entry.headLength)); entry.tail = sha(await readAt(handle, Math.max(0, stop - EDGE), Math.min(EDGE, stop)));
      return stop - start;
    } finally { await handle.close(); }
  }
}

const stamp = (value: unknown): string => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(text(value)) ? text(value) : "";
const number = (value: unknown): string => /^[0-9a-f-]{36}$/.test(text(value)) ? text(value) : "";
const takesIn = (scope: TraceScope, folder: string, session: string, startedIn: string): boolean => scope.folders.some(item => item.path === folder && takes(item, session, startedIn));

function startOver(entry: Entry): void { entry.stretches = []; entry.size = 0; delete entry.growing; delete entry.bad; }

/** The folder and those right in it: a session's file lies in one of them. Null when the folder itself cannot be listed. */
async function sessionPlaces(folder: string, refused: (path: string) => void): Promise<{ path: string; names: Dirent[] }[] | null> {
  const names = await listed(folder, refused); if (!names) return null;
  const places = [{ path: "", names }];
  for (const item of names) if (item.isDirectory()) { const inside = await listed(join(folder, item.name), refused); if (inside) places.push({ path: item.name, names: inside }); }
  return places;
}
async function listed(path: string, refused: (path: string) => void): Promise<Dirent[] | null> {
  try { return await readdir(path, { withFileTypes: true }); } catch (error) { if (!code(error)) throw error; if (!isGone(error)) refused(path); return null; }
}

interface Found { folder: string; file: string; session: string; agent?: string }

async function agentFiles(folder: string, depth: number, refused: (path: string) => void): Promise<string[]> {
  const names = await listed(folder, refused) ?? [];
  const files = names.filter(item => item.isFile() && AGENT_FILE.test(item.name)).map(item => item.name);
  if (depth < 3) for (const item of names) if (item.isDirectory()) files.push(...(await agentFiles(join(folder, item.name), depth + 1, refused)).map(file => join(item.name, file)));
  return files;
}

/** Where the session was first opened. Later lines say where it had walked to, which is not the same thing. */
async function firstPlace(path: string, limits: Limits): Promise<string | null> {
  let handle: FileHandle; try { handle = await openRecord(path); } catch (error) { if (!code(error)) throw error; return isGone(error) ? "" : null; }
  try {
    let place = "";
    await walkLines(handle, 0, Math.min((await handle.stat()).size, 16 * 1024 ** 2), limits, line => { if (line.includes('"cwd":"')) { try { place = text(record(JSON.parse(line.toString("utf8")))?.cwd); } catch { /* not a line of its own */ } } return !place; });
    return place;
  } finally { await handle.close(); }
}

async function unchanged(handle: FileHandle, size: number, entry: Entry): Promise<boolean> {
  return size >= entry.size && sha(await readAt(handle, 0, entry.headLength)) === entry.head && sha(await readAt(handle, Math.max(0, entry.size - EDGE), Math.min(EDGE, entry.size))) === entry.tail;
}
async function sameStart(file: Found, entry: Entry): Promise<boolean> {
  if (!entry.size) return false;
  try { const handle = await openRecord(join(file.folder, file.file)); try { return await unchanged(handle, (await handle.stat()).size, entry); } finally { await handle.close(); } } catch { return false; }
}

function follow(row: Row, open: Building, linked: Set<string>): void {
  const when = stamp(row.timestamp);
  if (row.type === "pr-link") {
    // The host writes this line again at every turn; only the first time says when the session took the pull request on.
    const name = pr(text(row.prRepository), Number(row.prNumber));
    if (Number.isInteger(row.prNumber) && !linked.has(name)) { linked.add(name); open.linked.push(`${name} ${open.jobs.pushed || "-"} ${open.jobs.trees.at(-1) ?? "-"}`); }
    return;
  }
  if (when > open.stretch.to) open.stretch.to = when;
  if (number(row.uuid)) open.stretch.last = number(row.uuid);
  branchOfRow(row, open.jobs); wentInto(text(row.cwd), open.jobs);
  if (row.type === "assistant") for (const block of blocks(record(row.message)?.content)) if (block.type === "tool_use") {
    const input = record(block.input); jobsInCommand(text(input?.command), open.jobs);
    if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(text(block.name))) wentInto(text(input?.file_path) || text(input?.notebook_path), open.jobs);
  }
}
