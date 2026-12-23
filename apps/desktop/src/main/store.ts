import { existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { WorkspaceEntry, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { Failure, OutgoingMessage } from "../shared/bridge";
import { steps } from "./schema";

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

const parts = ["", "-wal", "-shm", "-journal"];
const removeFiles = (path: string): void => { for (const part of parts) rmSync(path + part, { force: true }); };
/** Left beside a copy that turned out to be damaged while it was in use: it is made anew when it is opened next. */
const damagedMark = (path: string): string => `${path}.damaged`;
/** Copies that could not be used, with everything that belongs to them. */
const setAsideBy = (path: string): string[] => {
  try { return readdirSync(dirname(path)).filter(name => name.startsWith(`${basename(path)}.broken-`)).map(name => join(dirname(path), name)); } catch { return []; }
};
/** Everything there is of a copy, also what was set aside. */
export const deleteStoreFiles = (path: string): void => { removeFiles(path); rmSync(damagedMark(path), { force: true }); for (const file of setAsideBy(path)) rmSync(file, { force: true }); };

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
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;");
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
/** As much of it as can still be read from a copy that was set aside. `whole` false: something could not be. */
function wordsIn(path: string): Words & { whole: boolean } {
  const found: Words & { whole: boolean } = { drafts: new Map(), outgoing: new Map(), whole: true };
  let db: DatabaseSync;
  try { db = new DatabaseSync(path, { readOnly: true }); } catch { return { ...found, whole: false }; }
  const each = (sql: string, take: (row: Record<string, unknown>) => void) => {
    try { for (const row of db.prepare(sql).iterate()) { try { take(row); } catch { found.whole = false; } } } catch { found.whole = false; }
  };
  each("SELECT key, text FROM draft", row => found.drafts.set(String(row.key), String(row.text)));
  each("SELECT * FROM outgoing ORDER BY created_at, operation_id", row => { const item = storedOutgoing(row); found.outgoing.set(item.operationId, item); });
  try { db.close(); } catch { /* it is not used any more */ }
  return found;
}

export interface StoreDeps {
  /** What is wrong with storing changed. */
  onTrouble?(trouble: Failure | null): void;
  /** Trouble is over when nothing failed for this long: with little room left the small writes work and the large ones do not. */
  calmMs?: number | undefined;
}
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
  private gathering = false;
  private failedAt = 0;

  constructor(readonly path: string, private readonly deps: StoreDeps = {}) {
    let rebuilt = false, db: DatabaseSync | null = null;
    try {
      if (existsSync(damagedMark(path))) throw new Unusable("it was found damaged while in use");
      db = open(path);
    } catch (error) {
      // 1: it can be read, but it is not made the way ours are.
      if (error instanceof Unusable || damaged(error) || sqliteCode(error) === 1) {
        const old = `${path}.broken-${Date.now()}`, move = (from: string, to: string) => { for (const part of parts) if (existsSync(from + part)) renameSync(from + part, to + part); };
        try {
          move(path, old);
          const words = wordsIn(old);
          db = open(path);
          rebuilt = true;
          for (const [key, text] of words.drafts) this.unwritten.drafts.set(key, text);
          for (const [id, row] of words.outgoing) this.unwritten.outgoing.set(id, row);
          rmSync(damagedMark(path), { force: true });
          if (!words.whole) this.trouble = { code: "STORAGE_REBUILT", message: "本机存的内容坏了，已经重建。没发出去的话可能没有找全，旧文件还留着。" };
        } catch (again) {
          // Put back: the next start tries again, and finds the words where they were.
          if (!db) try { removeFiles(path); move(old, path); } catch { /* it stays where it is */ }
          error = again;
        }
      }
      if (!db) { db = open(":memory:"); this.inMemory = true; this.trouble = this.leftAlone(error); }
    }
    this.db = db; this.rebuilt = rebuilt;
    if (this.unwritten.drafts.size || this.unwritten.outgoing.size) this.keep(() => undefined, undefined);
  }
  private leftAlone(error: unknown): Failure {
    const { code } = storageFailure(error);
    return { code, message: `${code === "STORAGE_FULL" ? "这台电脑的磁盘满了，" : ""}本机存的内容打不开，文件没有动，以前没发出去的话还在里面。聊天照常能用，这次写的退出后就没有了。` };
  }

  // ---- Writing that never throws -----------------------------------------------------------------------------------------------------

  /** Everything `work` writes is kept, or nothing is, and then `otherwise` is given back. Inside another one it is a part of that. */
  keep<T>(work: () => T, otherwise: T): T {
    if (this.db.isTransaction) return work();
    if (!this.db.isOpen) return otherwise;
    try {
      const value = this.transaction(() => {
        // Before: what `work` writes now is new. After: `work` may add words of its own.
        if (this.missed) { this.run("UPDATE resource SET stale = 1"); this.run("UPDATE chat SET stale = 1"); }
        const done = work();
        for (const [key, text] of this.unwritten.drafts) this.writeDraft(key, text);
        for (const [id, row] of this.unwritten.outgoing) this.writeOutgoing(id, row);
        return done;
      });
      this.missed = false; this.unwritten.drafts.clear(); this.unwritten.outgoing.clear();
      if (this.trouble && !this.inMemory && this.trouble.code !== "STORAGE_REBUILT" && Date.now() - this.failedAt >= (this.deps.calmMs ?? 30_000)) { this.trouble = null; this.deps.onTrouble?.(null); }
      return value;
    } catch (error) {
      if (sqliteCode(error) === null) throw error;
      this.missed = true;
      this.failed(error);
      return otherwise;
    }
  }
  private failed(error: unknown): void {
    if (damaged(error) && !this.inMemory) try { writeFileSync(damagedMark(this.path), ""); } catch { /* found again when it is opened next */ }
    this.failedAt = Date.now();
    const trouble = storageFailure(error);
    if (this.inMemory || this.trouble?.code === trouble.code) return;
    this.trouble = trouble; this.deps.onTrouble?.(trouble);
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
    this.db.close(); this.prepared.clear(); removeFiles(this.path);
    try { this.db = open(this.path); } catch (error) { this.db = open(":memory:"); this.inMemory = true; this.trouble = storageFailure(error); this.deps.onTrouble?.(this.trouble); }
    for (const [key, text] of drafts) this.unwritten.drafts.set(key, text);
    for (const row of outgoing) this.unwritten.outgoing.set(row.operationId, row);
    this.keep(() => { if (permissions) this.setPermissions(permissions); }, undefined);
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

  permissions(): Permissions | null { return JSON.parse(String(this.get("SELECT permissions FROM sync")?.permissions ?? "null")) as Permissions | null; }
  setPermissions(value: Permissions): void { this.write("UPDATE sync SET permissions = ?", JSON.stringify(value)); }

  resource(name: string, id: string): StoredResource | null {
    const row = this.get("SELECT body, version, read_at, stale FROM resource WHERE name = ? AND id = ?", name, id);
    if (!row) return null;
    return { body: JSON.parse(String(row.body)), version: row.version === null ? null : Number(row.version), readAt: String(row.read_at), stale: this.missed || row.stale === 1 };
  }
  putResource(name: string, id: string, value: { body: unknown; version: number | null; stale: boolean }): string {
    const at = new Date().toISOString();
    this.write(`INSERT INTO resource(name, id, body, version, read_at, stale, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name, id) DO UPDATE SET body = excluded.body, version = excluded.version, read_at = excluded.read_at, stale = excluded.stale, used_at = excluded.used_at`,
      name, id, JSON.stringify(value.body), value.version, at, value.stale ? 1 : 0, at);
    return at;
  }
  /** Changes what is stored without saying it was read again (a state that came with an event). */
  patchResource(name: string, id: string, body: unknown): void { this.write("UPDATE resource SET body = ? WHERE name = ? AND id = ?", JSON.stringify(body), name, id); }
  /** `version` null: whatever is stored is stale. Otherwise only an older one, or one whose version is not known. */
  markStale(name: string, id: string, version: number | null): boolean {
    return this.write("UPDATE resource SET stale = 1 WHERE name = ? AND id = ? AND (? IS NULL OR version IS NULL OR version < ?)", name, id, version, version);
  }
  deleteResource(name: string, id: string): void { this.write("DELETE FROM resource WHERE name = ? AND id = ?", name, id); }
  touchResource(name: string, id: string): void { this.write("UPDATE resource SET used_at = ? WHERE name = ? AND id = ?", new Date().toISOString(), name, id); }

  /** The position cannot be continued: keep everything on screen, trust none of it. */
  markAllStale(): void { this.keep(() => { this.run("UPDATE resource SET stale = 1"); this.run("UPDATE chat SET stale = 1"); }, undefined); }
  /** Deletes what came from the service. The person's own drafts and unsettled operations stay. */
  deleteContent(): void { this.wipe(() => { this.run("DELETE FROM resource"); this.run("DELETE FROM chat"); }); }
  /** This identity may no longer read original records: conversations that hold some go, the rest stays. */
  deleteNativeChats(): void { this.wipe(() => { this.run("DELETE FROM chat WHERE session_key IN (SELECT session_key FROM chat_entry WHERE place IS NOT NULL)"); }); }
  markChatsStale(): void { this.write("UPDATE chat SET stale = 1 WHERE stale = 0"); }
  markChatStale(key: string): void { this.write("UPDATE chat SET stale = 1 WHERE session_key = ? AND stale = 0", key); }

  /** Everything that came from the service goes, the position included. True when words of the person's own are left. */
  keepOnlyOwnWords(): boolean {
    this.wipe(() => { this.run("DELETE FROM resource"); this.run("DELETE FROM chat"); this.run("UPDATE sync SET position = NULL, last_seen_at = NULL, permissions = 'null'"); });
    // What was set aside holds the same, and the words in it were taken over.
    for (const file of setAsideBy(this.path)) rmSync(file, { force: true });
    return this.inMemory || this.drafts().size > 0 || this.outgoing().length > 0;
  }
  /** What the person wrote and nobody has: drafts, and messages the service refused. */
  unsent(): number { return this.drafts().size + this.outgoing("chat").filter(row => row.state === "refused").length; }
  /** What was not opened for this long is not worth its place. */
  deleteUnused(days = 60): void {
    const before = new Date(Date.now() - days * 86_400_000).toISOString();
    this.keep(() => { this.run("DELETE FROM chat WHERE used_at < ?", before); this.run("DELETE FROM resource WHERE id <> '' AND used_at < ?", before); }, undefined);
    for (const file of setAsideBy(this.path)) try { if (statSync(file).mtime.toISOString() < before) rmSync(file, { force: true }); } catch { /* gone already */ }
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
    return this.all("SELECT entry_key, place, at, body FROM chat_entry WHERE session_key = ? AND place IS NOT NULL AND (? IS NULL OR place < ?) ORDER BY place DESC LIMIT ?",
      key, place, place, limit).map(storedEntry).reverse();
  }
  hasEntriesBefore(key: string, place: number): boolean { return this.get("SELECT 1 AS found FROM chat_entry WHERE session_key = ? AND place < ? LIMIT 1", key, place) !== undefined; }
  /** Saved messages that belong to no native item, from `since` on (null: all of them), the newest `limit`. */
  savedMessages(key: string, since: string | null, limit: number): StoredEntry[] {
    return this.all("SELECT entry_key, place, at, body FROM chat_entry WHERE session_key = ? AND place IS NULL AND (? IS NULL OR at IS NULL OR at >= ?) ORDER BY at DESC LIMIT ?",
      key, since, since, limit).map(storedEntry).reverse();
  }
  turns(key: string, ids: string[]): WorkspaceTurn[] {
    return ids.flatMap(id => { const row = this.get("SELECT body FROM chat_turn WHERE session_key = ? AND turn_id = ?", key, id); return row ? [JSON.parse(String(row.body)) as WorkspaceTurn] : []; });
  }
  /** Keeps the newest `keep` native entries; what is older is read again from the service when somebody scrolls there. */
  trimChat(key: string, keep: number): void {
    const edge = this.get("SELECT place FROM chat_entry WHERE session_key = ? AND place IS NOT NULL ORDER BY place DESC LIMIT 1 OFFSET ?", key, keep);
    if (!edge) return;
    this.keep(() => {
      this.run("DELETE FROM chat_entry WHERE session_key = ? AND place <= ?", key, Number(edge.place));
      this.run("DELETE FROM chat_turn WHERE session_key = ? AND turn_id NOT IN (SELECT json_extract(body, '$.turnId') FROM chat_entry WHERE session_key = ? AND json_extract(body, '$.turnId') IS NOT NULL)", key, key);
      this.run("UPDATE chat SET older_cursor = '?' WHERE session_key = ?", key);
    }, undefined);
  }

  // ---- What the person sent -------------------------------------------------------------------------------------------------------

  outgoing(kind?: StoredOutgoing["kind"]): StoredOutgoing[] {
    const rows = new Map(this.all("SELECT * FROM outgoing").map(row => { const item = storedOutgoing(row); return [item.operationId, item] as const; }));
    for (const [id, row] of this.unwritten.outgoing) if (row) rows.set(id, row); else rows.delete(id);
    return [...rows.values()].filter(row => !kind || row.kind === kind).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.operationId.localeCompare(b.operationId));
  }
  putOutgoing(row: StoredOutgoing): void { this.own(() => this.unwritten.outgoing.set(row.operationId, row)); }
  deleteOutgoing(operationId: string): void { this.own(() => this.unwritten.outgoing.set(operationId, null)); }
  /** Whether what was last said about this operation is on disk. */
  hasWritten(operationId: string): boolean { return !this.inMemory && !this.unwritten.outgoing.has(operationId); }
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
  draft(key: string): string { return this.unwritten.drafts.get(key) ?? String(this.get("SELECT text FROM draft WHERE key = ?", key)?.text ?? ""); }
  setDraft(key: string, text: string): void { this.own(() => this.unwritten.drafts.set(key, text)); }
  private writeDraft(key: string, text: string): void {
    if (!text) { this.run("DELETE FROM draft WHERE key = ?", key); return; }
    this.run("INSERT INTO draft(key, text, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at", key, text, new Date().toISOString());
  }

  close(): void { if (this.db.isOpen) this.db.close(); }
  /** Closes the copy and removes its files. */
  destroy(): void { this.close(); deleteStoreFiles(this.path); }
}
const storedOutgoing = (row: Record<string, unknown>): StoredOutgoing => ({
  operationId: String(row.operation_id), kind: row.kind as StoredOutgoing["kind"], target: row.target === null ? null : String(row.target), messageId: row.message_id === null ? null : String(row.message_id),
  request: JSON.parse(String(row.request)), state: row.state as StoredOutgoing["state"], error: row.error === null ? null : JSON.parse(String(row.error)) as Failure, createdAt: String(row.created_at) });
const storedEntry = (row: Record<string, unknown>): StoredEntry =>
  ({ key: String(row.entry_key), place: row.place === null ? null : Number(row.place), at: row.at === null ? null : String(row.at), entry: JSON.parse(String(row.body)) as WorkspaceEntry });
/** Never on disk: the full input and output of a step, the end of a command's output, and diffs. */
function withoutDetail(entry: WorkspaceEntry): WorkspaceEntry {
  if (entry.kind !== "tool") return entry;
  const { detail: _detail, outputTail: _tail, outputTruncated: _cut, files, ...rest } = entry;
  return files ? { ...rest, files: files.map(({ diff: _diff, diffTruncated: _diffCut, ...file }) => file) } : rest;
}
