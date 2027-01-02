import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { WorkspaceEntry, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import { chatDraftKey, type ChatTarget, type Failure, type OutgoingMessage } from "../shared/bridge";
import { steps } from "./schema";
import type { TeamView } from "../shared/team";
import { hangingKey } from "../shared/attach";
import { isWordsKept } from "../shared/draft-keys";
import { recentSearches, visitedSearchTarget, type SearchCache, type SearchTarget } from "../shared/search";
import type { DocShelf } from "../shared/docs";

/** What the identity could see when the copy was made. */
export interface Permissions { permissions: string[]; decisions: boolean; sessionIds: string[] | null }
export interface StoredResource { body: unknown; version: number | null; readAt: string; stale: boolean }
export interface StoredChat { title: string; olderCursor: string | null; messagesCursor: string | null; readAt: string; stale: boolean }
/** `place` null: a saved message that belongs to no native item yet. */
export interface StoredEntry { key: string; place: number | null; at: string | null; entry: WorkspaceEntry }
export interface StoredOutgoing {
  operationId: string; kind: "chat" | "command"; target: string | null; messageId: string | null; request: unknown;
  state: OutgoingMessage["state"]; error: Failure | null; createdAt: string;
}

/** The file itself is last: while a move is not finished it is still where it was. */
const parts = ["-wal", "-shm", "-journal", ""];
const removeFiles = (path: string): void => { for (const part of parts) rmSync(path + part, { force: true }); };
/** Left beside a copy that turned out to be damaged while it was in use: it is made anew when it is opened next. */
const damagedMark = (path: string): string => `${path}.damaged`;
/**
 * Copies that could not be used, newest first. `moving`: the person's words in it may not be in the new copy yet; it is called `broken` only when they
 * are on disk there. The number in the name is when it was set aside.
 */
const setAside = (path: string, as: "moving" | "broken"): string[] => {
  const start = `${basename(path)}.${as}-`;
  let names: string[];
  try { names = readdirSync(dirname(path)); } catch { return []; }
  const times = new Set(names.flatMap(name => name.startsWith(start) ? [Number.parseInt(name.slice(start.length), 10)] : []));
  return [...times].filter(Number.isFinite).sort((a, b) => b - a).map(time => join(dirname(path), start + time));
};
const setAsideAt = (file: string): number => Number(file.slice(file.lastIndexOf("-") + 1));
const moveFiles = (from: string, to: string): void => { for (const part of parts) if (existsSync(from + part)) renameSync(from + part, to + part); };
/** Whether there is anything of a copy that may hold the person's words. */
export const hasStoreFiles = (path: string): boolean => existsSync(path) || setAside(path, "moving").length > 0;
/** Everything there is of a copy, also what was set aside. */
export const deleteStoreFiles = (path: string): void => { for (const file of [path, ...setAside(path, "moving"), ...setAside(path, "broken")]) removeFiles(file); rmSync(damagedMark(path), { force: true }); };

/** SQLite's own number for what went wrong, without the details; null when it was not SQLite. */
const sqliteCode = (error: unknown): number | null => { const code = (error as { errcode?: unknown } | null)?.errcode; return typeof code === "number" ? code & 0xff : null; };
const damaged = (error: unknown): boolean => [11, 26].includes(sqliteCode(error) ?? 0); // CORRUPT, NOTADB
class Unusable extends Error {}
/** What the person is told. Nothing here stops the client: it goes on from memory. */
export function storageFailure(error: unknown): Failure {
  const code = sqliteCode(error);
  if (code === 13 || (error as { code?: unknown } | null)?.code === "ENOSPC") return { code: "STORAGE_FULL", message: "这台电脑的磁盘满了，本机存不下新内容。聊天照常能用，没存下的退出后就没有了。" };
  if (damaged(error)) return { code: "STORAGE_DAMAGED", message: "本机存的内容坏了，下次打开会重建。聊天照常能用，没存下的退出后就没有了。" };
  return { code: "STORAGE_FAILED", message: "这台电脑上存不了内容，可能是没有权限。聊天照常能用，没存下的退出后就没有了。" };
}

function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    // Only for a new file: what is deleted later is given back to the disk (`dropChat`).
    db.exec("PRAGMA auto_vacuum = INCREMENTAL");
    // `checkpoint_fullfsync`: `keep` turns `fullfsync` on only for what must not be lost. A checkpoint copies that into the file and then writes over the
    // log it came from, at any later time; without this it would not wait for the disk, and the only copy could be the one that is lost (sqlite.org/pragma.html).
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA checkpoint_fullfsync = ON; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;");
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
    if (version > steps.length) throw new Unusable(`the copy on this computer was made by a newer version (${version})`);
    for (let next = version; next < steps.length; next += 1) {
      db.exec("BEGIN");
      try { db.exec(steps[next]!); db.exec(`PRAGMA user_version = ${next + 1}`); db.exec("COMMIT"); }
      catch (error) { if (db.isTransaction) db.exec("ROLLBACK"); throw error; }
    }
    // The words of the person must be readable; the rest can be read again from the service.
    for (const table of ["draft", "outgoing"]) db.prepare(`SELECT count(*) FROM ${table}`).get();
    if (!db.prepare("SELECT 1 FROM sync").get()) db.exec("INSERT INTO sync(one, permissions) VALUES (1, 'null')");
    return db;
  } catch (error) { db.close(); throw error; }
}

/** What the person wrote: the only thing here that exists nowhere else. */
interface Words { drafts: Map<string, string>; outgoing: Map<string, StoredOutgoing | null> }
/**
 * As much of it as can still be read from a copy that is not in use. `whole` false: something is damaged and lost. `notNow`: it cannot be read for a reason
 * that may pass, such as a full disk; there may be more in it than what is here.
 */
function wordsIn(path: string): Words & { whole: boolean; notNow: unknown; members: TeamView["members"] } {
  const found: Words & { whole: boolean; notNow: unknown; members: TeamView["members"] } = { drafts: new Map(), outgoing: new Map(), whole: true, notNow: null, members: [] };
  // 1: it is not made the way ours are.
  const failed = (error: unknown) => { if (damaged(error) || sqliteCode(error) === 1) found.whole = false; else found.notNow = error; };
  let db: DatabaseSync;
  try { db = new DatabaseSync(path, { readOnly: true }); } catch (error) { failed(error); return found; }
  const each = (sql: string, take: (row: Record<string, unknown>) => void) => {
    try { for (const row of db.prepare(sql).iterate()) { try { take(row); } catch { found.whole = false; } } } catch (error) { failed(error); }
  };
  each("SELECT key, text FROM draft", row => found.drafts.set(String(row.key), String(row.text)));
  each("SELECT * FROM outgoing ORDER BY created_at, operation_id", row => { const item = storedOutgoing(row); found.outgoing.set(item.operationId, item); });
  // Who is who, to say whom the words are to. From the service: without it they are only counted.
  try { found.members = (JSON.parse(String(db.prepare("SELECT body FROM resource WHERE name = 'team' AND id = ''").get()?.body)) as TeamView).members; } catch { /* not kept */ }
  try { db.close(); } catch { /* it is not used any more */ }
  return found;
}

/** What hangs on a box is written down beside its draft (shared/attach.ts): with the words it is one thing not yet sent, to whoever the box talks to. */
const boxOf = (key: string): string => key.startsWith(hangingKey("")) ? key.slice(hangingKey("").length) : key;

/** `with`: whom the words are to, as far as that is known. `unnamed`: some of them are to nobody known, so naming the others would say it wrong. */
interface Unsent { unsent: number; unreadable: boolean; with: string[]; unnamed: boolean }
const unsettled = (row: StoredOutgoing | null): boolean => row !== null && row.kind === "chat" && row.state !== "waiting";
/** What the person wrote and may be nowhere else, in files that are not in use. `unreadable`: there may be more, one of them cannot be read. */
function unsentIn(files: string[]): Unsent {
  const words = new Set<string>(), names = new Set<string>();
  let unreadable = false, unnamed = false;
  for (const file of files) if (existsSync(file)) {
    const { drafts, outgoing, whole, notNow, members } = wordsIn(file);
    for (const key of drafts.keys()) if (isWordsKept(key)) words.add(`draft:${boxOf(key)}`);
    for (const [id, row] of outgoing) if (unsettled(row)) words.add(id);
    const to = addressed(members, drafts.keys(), [...outgoing.values()].filter(row => row !== null));
    for (const name of to.with) names.add(name);
    unnamed ||= to.unnamed;
    if (!whole || notNow !== null) unreadable = true;
  }
  return { unsent: words.size, unreadable, with: [...names], unnamed };
}
/** The same for a copy that nobody has open. */
export const unsentInCopy = (path: string): Unsent => unsentIn([path, ...setAside(path, "moving")]);
/** Whom each draft and each message not yet out is to, as far as the team says. `unnamed`: one of them is to nobody it knows, or to no chat at all. */
function addressed(members: TeamView["members"], drafts: Iterable<string>, rows: StoredOutgoing[]): { with: string[]; unnamed: boolean } {
  const keys = new Set([...[...drafts].filter(isWordsKept).map(boxOf), ...rows.filter(unsettled).map(row => { try { return chatDraftKey(JSON.parse(row.target!) as ChatTarget); } catch { return ""; } })]);
  const found = members.filter(member => member.chat && keys.has(chatDraftKey(member.chat))), known = new Set(found.map(member => chatDraftKey(member.chat!)));
  return { with: found.map(member => member.name), unnamed: [...keys].some(key => !known.has(key)) };
}

/** Said until the application ends: it does not pass by itself. */
const lasting = new Set(["STORAGE_REBUILT", "STORAGE_UNREAD"]);
export interface StoreDeps {
  /** What is wrong with storing changed. */
  onTrouble?(trouble: Failure | null): void;
  /** Trouble is over when nothing failed for this long: with little room left the small writes work and the large ones do not. */
  calmMs?: number | undefined;
  /** For tests: how long after a keystroke the draft goes to disk. */
  typedMs?: number | undefined;
}
/** The pictures kept of one copy, the least lately used going first. */
const mostPictureBytes = 64 * 1024 * 1024;
/** What was set aside is kept this long, and no more than so many of them. */
const keptDays = 60, keptAside = 3;
/**
 * The local copy of one space. Synchronous: every call is a few rows. Everything here can be read again from the service, except drafts and outgoing.
 *
 * No write throws: a disk that is full or a file that cannot be written must not end the connection or the client. What could not be written is
 * told once (`onTrouble`), the person's own words are held in memory and written with the next write that works, and since events may have been
 * missed on disk meanwhile, everything stored is marked as out of date by that same write.
 */
export class Store {
  private db: DatabaseSync;
  private readonly prepared = new Map<string, StatementSync>();
  /** True when a file that could not be used was set aside and an empty one made, with the person's words from the old one. */
  readonly rebuilt: boolean;
  /** What is wrong with storing now, for the person. */
  trouble: Failure | null = null;
  /** The file could not be opened and was left as it is: this copy is in memory only. */
  private inMemory = false;
  private missed = false;
  private readonly unwritten: Words = { drafts: new Map(), outgoing: new Map() };
  /** Rows of what the person sent that cannot be read, by operation. They stay where they are. */
  readonly spoilt = new Set<string>();
  /** Such rows of a file that had to be removed, not yet written into the new one. */
  private carried: Array<Record<string, unknown>> = [];
  get carrying(): boolean { return this.carried.length > 0; }
  private gathering = false;
  private failedAt = 0;
  /** Set aside, and the words in them are not on disk here yet. */
  private moving: string[] = [];
  /** Set aside, and what is in them could not be read when this copy was opened. */
  private unread: string[] = [];
  /** Messages the person has said again or taken back into the draft, with their chat, and that may still be on disk. */
  private readonly again = new Map<string, string>();
  private typing: ReturnType<typeof setTimeout> | null = null;
  private made = false;

  constructor(readonly path: string, private readonly deps: StoreDeps = {}) {
    let db: DatabaseSync | null = null;
    try {
      // The application ended in the middle of setting it aside.
      for (const file of setAside(path, "moving")) if (!existsSync(file)) { if (existsSync(path)) moveFiles(path, file); else removeFiles(file); }
      if (!existsSync(path)) rmSync(damagedMark(path), { force: true });
      if (existsSync(damagedMark(path))) throw new Unusable("it was found damaged while in use");
      db = open(path);
    } catch (error) {
      // 1: it can be read, but it is not made the way ours are.
      if (error instanceof Unusable || damaged(error) || sqliteCode(error) === 1) {
        try { moveFiles(path, `${path}.moving-${Date.now()}`); rmSync(damagedMark(path), { force: true }); db = open(path); } catch (again) { error = again; }
      }
      if (!db) { db = open(":memory:"); this.inMemory = true; this.trouble = this.leftAlone(error); }
    }
    this.db = db;
    this.rebuilt = !this.inMemory && this.takeOver();
    this.made = true;
  }
  /** Whoever opens the copy looks at `trouble` once it is there. */
  private tell(): void { if (this.made) this.deps.onTrouble?.(this.trouble); }
  /**
   * Brings the person's words over from what was set aside. When the application ends before they are on disk, the next start does it again; words that
   * are here already are newer and stay. `taken` is written with them: without it, what was sent or deleted since would come back.
   */
  private takeOver(): boolean {
    const found = setAside(this.path, "moving"), taken = new Set(this.all("SELECT file FROM taken").map(row => String(row.file)));
    const open = found.filter(file => !taken.has(basename(file)));
    for (const file of found) if (!open.includes(file)) this.settled(file);
    for (const file of open) {
      const words = wordsIn(file);
      // All of it at the next start, or it would be taken for done with a part of the words.
      if (words.notNow !== null) { this.trouble = { code: "STORAGE_UNREAD", message: "以前没发出去的话暂时读不出来，文件还留着，下次打开再找。" }; this.unread.push(file); continue; }
      this.moving.push(file);
      const drafts = this.drafts(), outgoing = new Set(this.outgoing().map(row => row.operationId));
      for (const [key, text] of words.drafts) if (!drafts.has(key)) this.unwritten.drafts.set(key, text);
      for (const [id, row] of words.outgoing) if (!outgoing.has(id)) this.unwritten.outgoing.set(id, row);
      if (!words.whole) this.trouble = { code: "STORAGE_REBUILT", message: "本机存的内容坏了，已经重建。没发出去的话可能没有找全，旧文件还留着。" };
    }
    if (this.moving.length) this.keep(() => undefined, undefined);
    return open.length > 0;
  }
  /** Its words are on disk in the new copy. When it cannot be renamed now, the next start does it. */
  private settled(file: string): void { try { moveFiles(file, file.replace(/\.moving-(\d+)$/, ".broken-$1")); } catch { /* `taken` says that it is done */ } }
  private leftAlone(error: unknown): Failure {
    const { code } = storageFailure(error);
    return { code, message: `${code === "STORAGE_FULL" ? "这台电脑的磁盘满了，" : ""}本机存的内容打不开，文件没有动，以前没发出去的话还在里面。聊天照常能用，这次写的退出后就没有了。` };
  }

  // ---- Writing that never throws -----------------------------------------------------------------------------------------------------

  /** Everything `work` writes is kept, or nothing is, and then `otherwise` is given back. Inside another one it is a part of that. */
  keep<T>(work: () => T, otherwise: T): T {
    if (this.db.isTransaction) return work();
    if (!this.db.isOpen) return otherwise;
    // What was sent, and which way, has to survive the power going off as well: otherwise it would look as if it had not gone out, and go out twice.
    // On a Mac only `fullfsync` waits for the disk itself. It takes some milliseconds, so everything else is written the usual way.
    const surely = !this.inMemory && (this.unwritten.outgoing.size > 0 || this.moving.length > 0);
    try {
      if (surely) this.db.exec("PRAGMA synchronous = FULL; PRAGMA fullfsync = ON");
      const value = this.transaction(() => {
        // Before: what `work` writes now is new. After: `work` may add words of its own.
        if (this.missed) { this.run("UPDATE resource SET stale = 1"); this.run("UPDATE chat SET stale = 1"); }
        const done = work();
        for (const [key, text] of this.unwritten.drafts) this.writeDraft(key, text);
        for (const [id, row] of this.unwritten.outgoing) this.writeOutgoing(id, row);
        // In memory they would be written nowhere that lasts.
        if (!this.inMemory) for (const row of this.carried) this.run(`INSERT OR IGNORE INTO outgoing(${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`, ...Object.values(row) as Array<string | number | null>);
        for (const file of this.moving) this.run("INSERT OR IGNORE INTO taken(file) VALUES (?)", basename(file));
        return done;
      });
      for (const file of this.moving.splice(0)) this.settled(file);
      this.missed = false; this.unwritten.drafts.clear(); this.unwritten.outgoing.clear(); this.again.clear();
      if (!this.inMemory && this.carried.length) { this.carried = []; this.tell(); }
      if (this.trouble && !this.inMemory && !lasting.has(this.trouble.code) && Date.now() - this.failedAt >= (this.deps.calmMs ?? 30_000)) { this.trouble = null; this.tell(); }
      return value;
    } catch (error) {
      if (sqliteCode(error) === null) throw error;
      this.missed = true;
      this.failed(error);
      return otherwise;
    } finally { if (surely && this.db.isOpen) this.db.exec("PRAGMA synchronous = NORMAL; PRAGMA fullfsync = OFF"); }
  }
  private failed(error: unknown): void {
    if (damaged(error) && !this.inMemory) try { writeFileSync(damagedMark(this.path), ""); } catch { /* found again when it is opened next */ }
    this.failedAt = Date.now();
    const trouble = storageFailure(error);
    if (this.inMemory || this.trouble?.code === trouble.code) return;
    this.trouble = trouble; this.tell();
  }
  /** The person's own words written in `work` go to disk together. In memory they are there at once, whatever the disk says. */
  together<T>(work: () => T): T {
    if (this.gathering) return work();
    this.gathering = true;
    try { return work(); } finally { this.gathering = false; this.keep(() => undefined, undefined); }
  }
  private look<T>(work: () => T, otherwise: T): T {
    if (this.db.isTransaction) return work();
    try { return work(); } catch (error) { if (sqliteCode(error) === null) throw error; this.failed(error); return otherwise; }
  }
  /** A deletion that has to happen. When it cannot be written the file itself goes, and the person's words begin a new one. */
  private wipe(work: () => void): void {
    if (this.keep(() => { work(); return true; }, false) || this.inMemory) return;
    const drafts = this.drafts(), outgoing = this.outgoing(), permissions = this.permissions();
    // What nothing here can read is moved as it is: it may be the person's words.
    this.carried.push(...this.all("SELECT * FROM outgoing").filter(row => { try { storedOutgoing(row); return false; } catch { return true; } }));
    this.db.close(); this.prepared.clear();
    // Neither written nor deleted: the client does it again at its next start (client.ts, `cleanKept`).
    try { removeFiles(this.path); this.db = open(this.path); } catch (error) { this.db = open(":memory:"); this.inMemory = true; this.moving = []; this.trouble = storageFailure(error); this.tell(); }
    for (const [key, text] of drafts) this.unwritten.drafts.set(key, text);
    for (const row of outgoing) this.unwritten.outgoing.set(row.operationId, row);
    this.keep(() => { if (permissions) this.setPermissions(permissions); }, undefined);
    if (this.carried.length) this.tell();
  }

  private statement(sql: string): StatementSync {
    let found = this.prepared.get(sql);
    if (!found) this.prepared.set(sql, found = this.db.prepare(sql));
    return found;
  }
  private run(sql: string, ...values: Array<string | number | null>): number { return Number(this.statement(sql).run(...values).changes); }
  private get(sql: string, ...values: Array<string | number | null>) { return this.look(() => this.statement(sql).get(...values), undefined); }
  private all(sql: string, ...values: Array<string | number | null>) { return this.look(() => this.statement(sql).all(...values), []); }
  /** One write that never throws. Gives back whether something changed; when it could not be written, that is not known: true. */
  private write(sql: string, ...values: Array<string | number | null>): boolean { return this.keep(() => this.run(sql, ...values) > 0, true); }

  /** Throws what `work` throws, after undoing it. Nested calls join the outer one. */
  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = work(); this.db.exec("COMMIT"); return value; }
    // A full disk has rolled it back already.
    catch (error) { if (this.db.isTransaction) this.db.exec("ROLLBACK"); throw error; }
  }

  position(): number | null { const row = this.get("SELECT position FROM sync"); return row?.position == null ? null : Number(row.position); }
  /** The last time the service was heard, on its clock. */
  heardAt(): string | null { const row = this.get("SELECT last_seen_at FROM sync"); return row?.last_seen_at == null ? null : String(row.last_seen_at); }
  setPosition(position: number, at: string): void { this.write("UPDATE sync SET position = ?, last_seen_at = ?", position, at); }

  permissions(): Permissions | null {
    try { return JSON.parse(String(this.get("SELECT permissions FROM sync")?.permissions ?? "null")) as Permissions | null; }
    catch {
      // Under which permission the content was read is not known: all of it goes, and is read again.
      this.keep(() => { this.run("DELETE FROM resource"); this.run("DELETE FROM chat"); this.run("DELETE FROM picture"); this.run("UPDATE sync SET position = NULL, last_seen_at = NULL, permissions = 'null'"); }, undefined);
      return null;
    }
  }
  setPermissions(value: Permissions): void { this.write("UPDATE sync SET permissions = ?", JSON.stringify(value)); }

  resource(name: string, id: string): StoredResource | null {
    const row = this.get("SELECT body, version, read_at, stale FROM resource WHERE name = ? AND id = ?", name, id);
    if (!row) return null;
    let body: unknown;
    // It came from the service and is read from there again.
    try { body = JSON.parse(String(row.body)); } catch { this.deleteResource(name, id); return null; }
    return { body, version: row.version === null ? null : Number(row.version), readAt: String(row.read_at), stale: this.missed || row.stale === 1 };
  }
  /** `readAt`: when it was read, if that was before now. */
  putResource(name: string, id: string, value: { body: unknown; version: number | null; stale: boolean; readAt?: string }): string {
    const at = new Date().toISOString(), readAt = value.readAt ?? at;
    this.write(`INSERT INTO resource(name, id, body, version, read_at, stale, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name, id) DO UPDATE SET body = excluded.body, version = excluded.version, read_at = excluded.read_at, stale = excluded.stale, used_at = excluded.used_at`,
      name, id, JSON.stringify(value.body), value.version, readAt, value.stale ? 1 : 0, at);
    return readAt;
  }
  /** Changes what is stored without saying it was read again (a state that came with an event). */
  patchResource(name: string, id: string, body: unknown): void { this.write("UPDATE resource SET body = ? WHERE name = ? AND id = ?", JSON.stringify(body), name, id); }
  /** `version` null: whatever is stored is stale. Otherwise only an older one, or one whose version is not known. */
  markStale(name: string, id: string, version: number | null): boolean {
    return this.write("UPDATE resource SET stale = 1 WHERE name = ? AND id = ? AND (? IS NULL OR version IS NULL OR version < ?)", name, id, version, version);
  }
  /** Where the person was on a page. Among what came from the service: it names its objects, and goes with them. No page can ask for a resource of this name. */
  place(page: string): string | null { const body = this.resource("place", page)?.body; return typeof body === "string" ? body : null; }
  setPlace(page: string, text: string): void { this.putResource("place", page, { body: text, version: null, stale: false }); }
  searchVisit(target: SearchTarget): void {
    this.setPlace("search", JSON.stringify(visitedSearchTarget(recentSearches(this.place("search")), target)));
  }
  /** The shelf and opened objects are already on disk. Send the search box only their titles and row metadata. */
  searchCache(): SearchCache {
    const shelf = this.resource("docShelf", "")?.body as DocShelf | undefined;
    const documents = new Map<string, SearchCache["documents"][number]>();
    for (const row of Object.values(shelf?.tabs ?? {}).flat()) {
      documents.set(row.id, { id: row.id, title: row.title, status: row.status, updatedAt: row.updatedAt });
    }
    const tasks = this.all(`SELECT id, json_extract(body, '$.task.title') AS title, json_extract(body, '$.task.state') AS state, read_at AS readAt
      FROM resource WHERE name = 'task' AND json_valid(body)`) as SearchCache["tasks"];
    const opened = this.all(`SELECT id, json_extract(body, '$.document.title') AS title, json_extract(body, '$.document.status') AS status,
      COALESCE(json_extract(body, '$.document.updatedAt'), json_extract(body, '$.current.createdAt')) AS updatedAt
      FROM resource WHERE name = 'document' AND json_valid(body)`) as SearchCache["documents"];
    for (const row of opened) if (typeof row.title === "string") documents.set(row.id, { ...row });
    return { recent: recentSearches(this.place("search")),
      tasks: tasks.filter(row => typeof row.title === "string").map(row => ({ ...row })), documents: [...documents.values()] };
  }
  deleteResource(name: string, id: string): void { this.write("DELETE FROM resource WHERE name = ? AND id = ?", name, id); }
  touchResource(name: string, id: string): void { this.write("UPDATE resource SET used_at = ? WHERE name = ? AND id = ?", new Date().toISOString(), name, id); }

  /** The position cannot be continued: keep everything on screen, trust none of it. */
  markAllStale(): void { this.keep(() => { this.run("UPDATE resource SET stale = 1"); this.run("UPDATE chat SET stale = 1"); }, undefined); }
  /** Deletes what came from the service. The person's own drafts and unsettled operations stay. */
  deleteContent(): void { this.wipe(() => { this.run("DELETE FROM resource"); this.run("DELETE FROM chat"); this.run("DELETE FROM picture"); }); }
  /** This identity may no longer read original records: conversations that hold some go, the rest stays. */
  deleteNativeChats(): void { this.wipe(() => { this.run("DELETE FROM chat WHERE session_key IN (SELECT session_key FROM chat_entry WHERE place IS NOT NULL)"); }); }
  markChatsStale(): void { this.write("UPDATE chat SET stale = 1 WHERE stale = 0"); }
  markChatStale(key: string): void { this.write("UPDATE chat SET stale = 1 WHERE session_key = ? AND stale = 0", key); }

  /** Everything that came from the service goes, the position included. True when words of the person's own are left. */
  keepOnlyOwnWords(): boolean {
    this.wipe(() => { this.run("DELETE FROM resource"); this.run("DELETE FROM chat"); this.run("DELETE FROM picture"); this.run("UPDATE sync SET position = NULL, last_seen_at = NULL, permissions = 'null'"); });
    // What was set aside holds the same, and the words in it were taken over.
    // Words that could not be written are only there: `cleanKept` comes back for it.
    for (const file of setAside(this.path, "broken")) removeFiles(file);
    // Nobody uses this copy now, so nobody is told about a file that never can be read. It does not stay for ever.
    for (const file of this.unread) if (setAsideAt(file) < Date.now() - keptDays * 86_400_000) removeFiles(file);
    // A row that cannot be read may be the person's words too.
    return this.inMemory || this.carrying || this.drafts().size > 0 || this.outgoing().length > 0 || this.all("SELECT * FROM outgoing").length > 0 || setAside(this.path, "moving").length > 0;
  }
  /**
   * What the person wrote and may be nowhere else: drafts, and messages the service refused or of which nobody knows whether they arrived. Also those in
   * files that could not be opened or read when this copy was: they go when the person signs out.
   */
  unsent(): { unsent: number; unreadable: boolean } {
    const here = new Set([...this.drafts().keys()].filter(isWordsKept).map(boxOf)).size + this.outgoing().filter(unsettled).length, there = unsentIn(this.outOfSight());
    return { unsent: here + there.unsent, unreadable: there.unreadable || !this.readable() || this.carrying };
  }
  /** Files with words that are not among those read here. */
  private outOfSight(): string[] {
    const moving = setAside(this.path, "moving").filter(file => !this.moving.includes(file));
    return this.inMemory ? [this.path, ...moving] : moving;
  }
  /** Whom those words are to: see `Unsent`. */
  addressees(): { with: string[]; unnamed: boolean } {
    const here = addressed((this.resource("team", "")?.body as TeamView | undefined)?.members ?? [], this.drafts().keys(), this.outgoing());
    const there = unsentIn(this.outOfSight());
    return { with: [...new Set([...here.with, ...there.with])], unnamed: here.unnamed || there.unnamed };
  }
  /** Whether what the person wrote can be read here: "nothing found" is no answer when it cannot. */
  private readable(): boolean {
    try { this.statement("SELECT * FROM draft").all(); this.statement("SELECT * FROM outgoing").all().forEach(storedOutgoing); return this.inMemory || !existsSync(damagedMark(this.path)); } catch { return false; }
  }
  /** What was not opened for this long is not worth its place. `open`: on screen now, whenever that was. */
  deleteUnused(open: ReadonlySet<string> = new Set()): void {
    const since = Date.now() - keptDays * 86_400_000, before = new Date(since).toISOString();
    this.keep(() => {
      for (const row of this.all("SELECT session_key FROM chat WHERE used_at < ?", before)) if (!open.has(String(row.session_key))) this.run("DELETE FROM chat WHERE session_key = ?", String(row.session_key));
      this.run("DELETE FROM resource WHERE id <> '' AND used_at < ?", before);
      this.run("DELETE FROM picture WHERE used_at < ?", before);
    }, undefined);
    setAside(this.path, "broken").forEach((file, index) => { if (index >= keptAside || setAsideAt(file) < since) try { removeFiles(file); } catch { /* the next time */ } });
  }
  /** What this copy takes on disk, without the space that was freed in it. */
  bytes(): number { const row = this.get("SELECT (page_count - freelist_count) * page_size AS bytes FROM pragma_page_count, pragma_freelist_count, pragma_page_size"); return Number(row?.bytes ?? 0); }
  /** The conversation nobody opened for the longest time. */
  oldestChat(open: ReadonlySet<string>): { key: string; usedAt: string } | null {
    for (const row of this.all("SELECT session_key, used_at FROM chat ORDER BY used_at LIMIT ?", open.size + 1)) if (!open.has(String(row.session_key))) return { key: String(row.session_key), usedAt: String(row.used_at) };
    return null;
  }
  /** Lets go of one conversation and gives its place on disk back. False: it could not be written. */
  dropChat(key: string): boolean {
    const done = this.keep(() => { this.run("DELETE FROM chat WHERE session_key = ?", key); return true; }, false);
    try { if (done) this.db.exec("PRAGMA incremental_vacuum"); } catch { /* the place is used again all the same */ }
    return done;
  }

  // ---- Pictures of Tasks -------------------------------------------------------------------------------------------------------

  picture(hash: string): Uint8Array | null {
    const row = this.get("SELECT bytes FROM picture WHERE hash = ?", hash);
    if (!row) return null;
    this.write("UPDATE picture SET used_at = ? WHERE hash = ?", new Date().toISOString(), hash);
    return row.bytes as Uint8Array;
  }
  putPicture(hash: string, bytes: Uint8Array, most = mostPictureBytes): void {
    this.keep(() => {
      this.statement("INSERT INTO picture(hash, bytes, used_at) VALUES (?, ?, ?) ON CONFLICT(hash) DO UPDATE SET bytes = excluded.bytes, used_at = excluded.used_at")
        .run(hash, bytes, new Date().toISOString());
      this.run("DELETE FROM picture WHERE hash IN (SELECT hash FROM (SELECT hash, sum(length(bytes)) OVER (ORDER BY used_at DESC, rowid DESC) AS total FROM picture) WHERE total > ?)", most);
    }, undefined);
  }

  // ---- Conversations -----------------------------------------------------------------------------------------------------------

  chat(key: string): StoredChat | null {
    const row = this.get("SELECT * FROM chat WHERE session_key = ?", key), text = (value: unknown) => value === null ? null : String(value);
    return row ? { title: String(row.title), olderCursor: text(row.older_cursor), messagesCursor: text(row.messages_cursor), readAt: String(row.read_at), stale: this.missed || row.stale === 1 } : null;
  }
  putChat(key: string, chat: StoredChat): void {
    this.write(`INSERT INTO chat(session_key, title, older_cursor, messages_cursor, read_at, stale, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET title = excluded.title, older_cursor = excluded.older_cursor, messages_cursor = excluded.messages_cursor,
      read_at = excluded.read_at, stale = excluded.stale, used_at = excluded.used_at`,
      key, chat.title, chat.olderCursor, chat.messagesCursor, chat.readAt, chat.stale ? 1 : 0, new Date().toISOString());
  }
  deleteChat(key: string): void { this.write("DELETE FROM chat WHERE session_key = ?", key); }
  putEntries(key: string, entries: StoredEntry[], turns: WorkspaceTurn[], removed: string[]): void { this.keep(() => this.writeEntries(key, entries, turns, removed), undefined); }
  private writeEntries(key: string, entries: StoredEntry[], turns: WorkspaceTurn[], removed: string[]): void {
    for (const { key: entryKey, place, at, entry } of entries) this.run(`INSERT INTO chat_entry(session_key, entry_key, place, at, body) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_key, entry_key) DO UPDATE SET place = excluded.place, at = excluded.at, body = excluded.body`, key, entryKey, place, at, JSON.stringify(withoutDetail(entry)));
    for (const turn of turns) this.run("INSERT INTO chat_turn(session_key, turn_id, body) VALUES (?, ?, ?) ON CONFLICT(session_key, turn_id) DO UPDATE SET body = excluded.body", key, turn.id, JSON.stringify(turn));
    for (const entryKey of removed) this.run("DELETE FROM chat_entry WHERE session_key = ? AND entry_key = ?", key, entryKey);
  }
  /** Native entries before `place` (null: the newest), oldest first. */
  entriesBefore(key: string, place: number | null, limit: number): StoredEntry[] {
    const found = this.all("SELECT entry_key, place, at, body FROM chat_entry WHERE session_key = ? AND place IS NOT NULL AND (? IS NULL OR place < ?) ORDER BY place DESC LIMIT ?",
      key, place, place, limit);
    return this.entries(key, found);
  }
  hasEntriesBefore(key: string, place: number): boolean { return this.get("SELECT 1 AS found FROM chat_entry WHERE session_key = ? AND place < ? LIMIT 1", key, place) !== undefined; }
  /** Saved messages that belong to no native item, from `since` on (null: all of them), the newest `limit`. */
  savedMessages(key: string, since: string | null, limit: number): StoredEntry[] {
    const found = this.all("SELECT entry_key, place, at, body FROM chat_entry WHERE session_key = ? AND place IS NULL AND (? IS NULL OR at IS NULL OR at >= ?) ORDER BY at DESC LIMIT ?",
      key, since, since, limit);
    return this.entries(key, found);
  }
  turns(key: string, ids: string[]): WorkspaceTurn[] {
    const found = ids.flatMap(id => { const row = this.get("SELECT body FROM chat_turn WHERE session_key = ? AND turn_id = ?", key, id); return row ? [row] : []; });
    return this.wholeChat(key, () => found.map(row => JSON.parse(String(row.body)) as WorkspaceTurn));
  }
  private entries(key: string, newestFirst: Array<Record<string, unknown>>): StoredEntry[] { return this.wholeChat(key, () => newestFirst.map(storedEntry).reverse()); }
  /** A conversation with a row that cannot be read goes whole, and is read from the service again. */
  private wholeChat<T>(key: string, read: () => T[]): T[] {
    try { return read(); } catch { this.deleteChat(key); return []; }
  }
  /** Keeps the newest `keep` native entries; what is older is read again from the service when somebody scrolls there. True: some were let go. */
  trimChat(key: string, keep: number): boolean {
    const edge = this.get("SELECT place FROM chat_entry WHERE session_key = ? AND place IS NOT NULL ORDER BY place DESC LIMIT 1 OFFSET ?", key, keep);
    if (!edge) return false;
    return this.keep(() => {
      this.run("DELETE FROM chat_entry WHERE session_key = ? AND place <= ?", key, Number(edge.place));
      this.run("DELETE FROM chat_turn WHERE session_key = ? AND turn_id NOT IN (SELECT json_extract(body, '$.turnId') FROM chat_entry WHERE session_key = ? AND json_extract(body, '$.turnId') IS NOT NULL)", key, key);
      this.run("UPDATE chat SET older_cursor = '?' WHERE session_key = ?", key);
      return true;
    }, false);
  }

  // ---- What the person sent -------------------------------------------------------------------------------------------------------

  outgoing(kind?: StoredOutgoing["kind"]): StoredOutgoing[] {
    const rows = new Map(this.all("SELECT * FROM outgoing").flatMap(row => {
      // One that cannot be read must not take the others with it. It stays where it is.
      try { const item = storedOutgoing(row); return [[item.operationId, item] as const]; } catch { this.cannotRead(String(row.operation_id)); return []; }
    }));
    for (const [id, row] of this.unwritten.outgoing) if (row) rows.set(id, row); else rows.delete(id);
    return [...rows.values()].filter(row => !kind || row.kind === kind).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.operationId.localeCompare(b.operationId));
  }
  /** Said beside what is wrong with the disk, not instead of it, and until the person has seen it (client.ts). */
  private cannotRead(operationId: string): void {
    if (this.spoilt.has(operationId)) return;
    this.spoilt.add(operationId); this.tell();
  }
  putOutgoing(row: StoredOutgoing): void { this.own(() => this.unwritten.outgoing.set(row.operationId, row)); }
  /** `againIn`: the person says these words again in this chat, or has them back in its draft. Otherwise the message is settled. */
  deleteOutgoing(operationId: string, againIn: string | null = null): void {
    this.own(() => { this.unwritten.outgoing.set(operationId, null); if (againIn) this.again.set(operationId, againIn); });
  }
  /** Whether what was last said about this operation is on disk. */
  hasWritten(operationId: string): boolean { return !this.inMemory && !this.unwritten.outgoing.has(operationId); }
  /**
   * Words that are gone here but not on the disk, and would be back in this chat at the next start beside the ones that go out now: the draft, and a message
   * that is said again. One that arrived may come back too, but the service says then that it did. `target` as in its operations, `draftKey` its draft.
   */
  wouldReturn(target: string, draftKey: string): boolean {
    if (this.unwritten.drafts.get(draftKey) === "" && this.get("SELECT 1 FROM draft WHERE key = ?", draftKey)) return true;
    // When it cannot be read it may be there.
    return [...this.again].some(([id, chat]) => chat === target && this.look(() => this.statement("SELECT 1 FROM outgoing WHERE operation_id = ?").get(id) !== undefined, true));
  }
  private own(note: () => void): void { note(); if (!this.gathering) this.keep(() => undefined, undefined); }
  private writeOutgoing(operationId: string, row: StoredOutgoing | null): void {
    if (!row) { this.run("DELETE FROM outgoing WHERE operation_id = ?", operationId); return; }
    this.run(`INSERT INTO outgoing(operation_id, kind, target, message_id, request, state, error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(operation_id) DO UPDATE SET request = excluded.request, state = excluded.state, error = excluded.error, updated_at = excluded.updated_at`,
      row.operationId, row.kind, row.target, row.messageId, JSON.stringify(row.request), row.state, row.error && JSON.stringify(row.error), row.createdAt, new Date().toISOString());
  }

  private drafts(): Map<string, string> {
    const found = new Map(this.all("SELECT key, text FROM draft").map(row => [String(row.key), String(row.text)] as const));
    for (const [key, text] of this.unwritten.drafts) if (text) found.set(key, text); else found.delete(key);
    return found;
  }
  draftsUnder(prefix: string): Array<{ key: string; text: string }> {
    return [...this.drafts()].flatMap(([key, text]) => key.startsWith(prefix) ? [{ key, text }] : []);
  }
  draft(key: string): string { return this.unwritten.drafts.get(key) ?? String(this.get("SELECT text FROM draft WHERE key = ?", key)?.text ?? ""); }
  setDraft(key: string, text: string): void { this.own(() => this.unwritten.drafts.set(key, text)); }
  /** While the person types: here at once, on disk a moment later, or when the copy is closed. */
  typed(key: string, text: string): void {
    this.unwritten.drafts.set(key, text);
    this.typing ??= setTimeout(() => { this.typing = null; this.keep(() => undefined, undefined); }, this.deps.typedMs ?? 300);
  }
  private writeDraft(key: string, text: string): void {
    if (!text) { this.run("DELETE FROM draft WHERE key = ?", key); return; }
    this.run("INSERT INTO draft(key, text, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at", key, text, new Date().toISOString());
  }

  close(): void {
    if (this.typing) clearTimeout(this.typing);
    this.typing = null;
    // The last letters, and what could not be written before: there may be room by now.
    if (this.unwritten.drafts.size || this.unwritten.outgoing.size || this.carried.length) this.keep(() => undefined, undefined);
    if (this.db.isOpen) this.db.close();
  }
  /** Closes the copy and removes its files. */
  destroy(): void { this.close(); deleteStoreFiles(this.path); }
}
/** Throws for a row that cannot be read. */
function storedOutgoing(row: Record<string, unknown>): StoredOutgoing {
  const target = row.target === null ? null : String(row.target), request = JSON.parse(String(row.request)) as unknown;
  // Read again where it is used: found out here.
  if (target !== null) JSON.parse(target);
  if (request === null || typeof request !== "object") throw new Error("not a request");
  return { operationId: String(row.operation_id), kind: row.kind as StoredOutgoing["kind"], target, messageId: row.message_id === null ? null : String(row.message_id),
    request: request as StoredOutgoing["request"], state: row.state as StoredOutgoing["state"], error: row.error === null ? null : JSON.parse(String(row.error)) as Failure, createdAt: String(row.created_at) };
}
const storedEntry = (row: Record<string, unknown>): StoredEntry =>
  ({ key: String(row.entry_key), place: row.place === null ? null : Number(row.place), at: row.at === null ? null : String(row.at), entry: JSON.parse(String(row.body)) as WorkspaceEntry });
/** Never on disk: the full input and output of a step, the end of a command's output, and diffs. */
function withoutDetail(entry: WorkspaceEntry): WorkspaceEntry {
  if (entry.kind !== "tool") return entry;
  const { detail: _detail, outputTail: _tail, outputTruncated: _cut, files, ...rest } = entry;
  return files ? { ...rest, files: files.map(({ diff: _diff, diffTruncated: _diffCut, ...file }) => file) } : rest;
}
