import { rmSync } from "node:fs";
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

const files = (path: string) => [path, `${path}-wal`, `${path}-shm`, `${path}-journal`];
export const deleteStoreFiles = (path: string): void => { for (const file of files(path)) rmSync(file, { force: true }); };

function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;");
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
    if (version > steps.length) throw new Error(`the copy on this computer was made by a newer version (${version})`);
    for (let next = version; next < steps.length; next += 1) {
      db.exec("BEGIN");
      try { db.exec(steps[next]!); db.exec(`PRAGMA user_version = ${next + 1}`); db.exec("COMMIT"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    return db;
  } catch (error) { db.close(); throw error; }
}

/** The local copy of one space. Synchronous: every call is a few rows. Everything here can be read again from the service, except drafts and outgoing. */
export class Store {
  private readonly db: DatabaseSync;
  private readonly prepared = new Map<string, StatementSync>();
  /** True when a file that could not be used was thrown away and an empty one made. */
  readonly rebuilt: boolean;

  constructor(readonly path: string, private readonly now: () => Date = () => new Date()) {
    let rebuilt = false;
    try { this.db = open(path); }
    catch { deleteStoreFiles(path); this.db = open(path); rebuilt = true; }
    this.rebuilt = rebuilt;
    this.run("INSERT OR IGNORE INTO sync(one, permissions) VALUES (1, 'null')");
  }

  private statement(sql: string): StatementSync {
    let found = this.prepared.get(sql);
    if (!found) this.prepared.set(sql, found = this.db.prepare(sql));
    return found;
  }
  private run(sql: string, ...values: Array<string | number | null>): number { return Number(this.statement(sql).run(...values).changes); }
  private get(sql: string, ...values: Array<string | number | null>) { return this.statement(sql).get(...values); }

  /** Everything `work` writes is kept, or nothing is. Nested calls join the outer one. */
  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = work(); this.db.exec("COMMIT"); return value; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  position(): number | null { const row = this.get("SELECT position FROM sync"); return row?.position == null ? null : Number(row.position); }
  /** The last time the service was heard, on its clock. */
  heardAt(): string | null { const row = this.get("SELECT last_seen_at FROM sync"); return row?.last_seen_at == null ? null : String(row.last_seen_at); }
  setPosition(position: number, at: string): void { this.run("UPDATE sync SET position = ?, last_seen_at = ?", position, at); }

  permissions(): Permissions | null { return JSON.parse(String(this.get("SELECT permissions FROM sync")!.permissions)) as Permissions | null; }
  setPermissions(value: Permissions): void { this.run("UPDATE sync SET permissions = ?", JSON.stringify(value)); }

  resource(name: string, id: string): StoredResource | null {
    const row = this.get("SELECT body, version, read_at, stale FROM resource WHERE name = ? AND id = ?", name, id);
    if (!row) return null;
    return { body: JSON.parse(String(row.body)), version: row.version === null ? null : Number(row.version), readAt: String(row.read_at), stale: row.stale === 1 };
  }
  putResource(name: string, id: string, value: { body: unknown; version: number | null; stale: boolean }): string {
    const at = this.now().toISOString();
    this.run(`INSERT INTO resource(name, id, body, version, read_at, stale, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name, id) DO UPDATE SET body = excluded.body, version = excluded.version, read_at = excluded.read_at, stale = excluded.stale, used_at = excluded.used_at`,
      name, id, JSON.stringify(value.body), value.version, at, value.stale ? 1 : 0, at);
    return at;
  }
  /** Changes what is stored without saying it was read again (a state that came with an event). */
  patchResource(name: string, id: string, body: unknown): void { this.run("UPDATE resource SET body = ? WHERE name = ? AND id = ?", JSON.stringify(body), name, id); }
  /** `version` null: whatever is stored is stale. Otherwise only an older one, or one whose version is not known. */
  markStale(name: string, id: string, version: number | null): boolean {
    return this.run("UPDATE resource SET stale = 1 WHERE name = ? AND id = ? AND (? IS NULL OR version IS NULL OR version < ?)", name, id, version, version) > 0;
  }
  deleteResource(name: string, id: string): void { this.run("DELETE FROM resource WHERE name = ? AND id = ?", name, id); }
  touchResource(name: string, id: string): void { this.run("UPDATE resource SET used_at = ? WHERE name = ? AND id = ?", this.now().toISOString(), name, id); }

  /** The position cannot be continued: keep everything on screen, trust none of it. */
  markAllStale(): void { this.transaction(() => { this.run("UPDATE resource SET stale = 1"); this.run("UPDATE chat SET stale = 1"); }); }
  /** Deletes what came from the service. The person's own drafts and unsettled operations stay. */
  deleteContent(): void { this.transaction(() => { this.run("DELETE FROM resource"); this.run("DELETE FROM chat"); }); }
  /** This identity may no longer read original records: conversations that hold some go, the rest stays. */
  deleteNativeChats(): void { this.run("DELETE FROM chat WHERE session_key IN (SELECT session_key FROM chat_entry WHERE place IS NOT NULL)"); }
  markChatsStale(): void { this.run("UPDATE chat SET stale = 1 WHERE stale = 0"); }
  markChatStale(key: string): void { this.run("UPDATE chat SET stale = 1 WHERE session_key = ? AND stale = 0", key); }

  /** Everything that came from the service goes, the position included. True when words of the person's own are left. */
  keepOnlyOwnWords(): boolean {
    this.transaction(() => { this.deleteContent(); this.run("UPDATE sync SET position = NULL, last_seen_at = NULL, permissions = 'null'"); });
    return this.unsent() > 0 || this.get("SELECT 1 AS found FROM outgoing LIMIT 1") !== undefined;
  }
  /** What the person wrote and nobody has: drafts, and messages the service refused. */
  unsent(): number { return Number(this.get("SELECT (SELECT count(*) FROM draft) + (SELECT count(*) FROM outgoing WHERE kind = 'chat' AND state = 'refused') AS n")!.n); }
  /** What was not opened for this long is not worth its place. */
  deleteUnused(days = 60): void {
    const before = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    this.transaction(() => { this.run("DELETE FROM chat WHERE used_at < ?", before); this.run("DELETE FROM resource WHERE id <> '' AND used_at < ?", before); });
  }

  // ---- Conversations -----------------------------------------------------------------------------------------------------------

  chat(key: string): StoredChat | null {
    const row = this.get("SELECT * FROM chat WHERE session_key = ?", key), text = (value: unknown) => value === null ? null : String(value);
    return row ? { title: String(row.title), olderCursor: text(row.older_cursor), messagesCursor: text(row.messages_cursor), readAt: String(row.read_at), stale: row.stale === 1 } : null;
  }
  putChat(key: string, chat: StoredChat): void {
    this.run(`INSERT INTO chat(session_key, title, older_cursor, messages_cursor, read_at, stale, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET title = excluded.title, older_cursor = excluded.older_cursor, messages_cursor = excluded.messages_cursor,
      read_at = excluded.read_at, stale = excluded.stale, used_at = excluded.used_at`,
      key, chat.title, chat.olderCursor, chat.messagesCursor, chat.readAt, chat.stale ? 1 : 0, this.now().toISOString());
  }
  deleteChat(key: string): void { this.run("DELETE FROM chat WHERE session_key = ?", key); }
  putEntries(key: string, entries: StoredEntry[], turns: WorkspaceTurn[], removed: string[]): void {
    for (const { key: entryKey, place, at, entry } of entries) this.run(`INSERT INTO chat_entry(session_key, entry_key, place, at, body) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_key, entry_key) DO UPDATE SET place = excluded.place, at = excluded.at, body = excluded.body`, key, entryKey, place, at, JSON.stringify(withoutDetail(entry)));
    for (const turn of turns) this.run("INSERT INTO chat_turn(session_key, turn_id, body) VALUES (?, ?, ?) ON CONFLICT(session_key, turn_id) DO UPDATE SET body = excluded.body", key, turn.id, JSON.stringify(turn));
    for (const entryKey of removed) this.run("DELETE FROM chat_entry WHERE session_key = ? AND entry_key = ?", key, entryKey);
  }
  /** Native entries before `place` (null: the newest), oldest first. */
  entriesBefore(key: string, place: number | null, limit: number): StoredEntry[] {
    return this.statement("SELECT entry_key, place, at, body FROM chat_entry WHERE session_key = ? AND place IS NOT NULL AND (? IS NULL OR place < ?) ORDER BY place DESC LIMIT ?")
      .all(key, place, place, limit).map(storedEntry).reverse();
  }
  hasEntriesBefore(key: string, place: number): boolean { return this.get("SELECT 1 AS found FROM chat_entry WHERE session_key = ? AND place < ? LIMIT 1", key, place) !== undefined; }
  /** Saved messages that belong to no native item, from `since` on (null: all of them), the newest `limit`. */
  savedMessages(key: string, since: string | null, limit: number): StoredEntry[] {
    return this.statement("SELECT entry_key, place, at, body FROM chat_entry WHERE session_key = ? AND place IS NULL AND (? IS NULL OR at IS NULL OR at >= ?) ORDER BY at DESC LIMIT ?")
      .all(key, since, since, limit).map(storedEntry).reverse();
  }
  turns(key: string, ids: string[]): WorkspaceTurn[] {
    return ids.flatMap(id => { const row = this.get("SELECT body FROM chat_turn WHERE session_key = ? AND turn_id = ?", key, id); return row ? [JSON.parse(String(row.body)) as WorkspaceTurn] : []; });
  }
  /** Keeps the newest `keep` native entries; what is older is read again from the service when somebody scrolls there. */
  trimChat(key: string, keep: number): void {
    const edge = this.get("SELECT place FROM chat_entry WHERE session_key = ? AND place IS NOT NULL ORDER BY place DESC LIMIT 1 OFFSET ?", key, keep);
    if (!edge) return;
    this.transaction(() => {
      this.run("DELETE FROM chat_entry WHERE session_key = ? AND place <= ?", key, Number(edge.place));
      this.run("DELETE FROM chat_turn WHERE session_key = ? AND turn_id NOT IN (SELECT json_extract(body, '$.turnId') FROM chat_entry WHERE session_key = ? AND json_extract(body, '$.turnId') IS NOT NULL)", key, key);
      this.run("UPDATE chat SET older_cursor = '?' WHERE session_key = ?", key);
    });
  }

  // ---- What the person sent -------------------------------------------------------------------------------------------------------

  outgoing(kind?: StoredOutgoing["kind"]): StoredOutgoing[] {
    return this.statement("SELECT * FROM outgoing WHERE ? IS NULL OR kind = ? ORDER BY created_at, operation_id").all(kind ?? null, kind ?? null).map(row => ({
      operationId: String(row.operation_id), kind: row.kind as StoredOutgoing["kind"], target: row.target === null ? null : String(row.target), messageId: row.message_id === null ? null : String(row.message_id),
      request: JSON.parse(String(row.request)), state: row.state as StoredOutgoing["state"], error: row.error === null ? null : JSON.parse(String(row.error)) as Failure, createdAt: String(row.created_at) }));
  }
  putOutgoing(row: StoredOutgoing): void {
    this.run(`INSERT INTO outgoing(operation_id, kind, target, message_id, request, state, error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(operation_id) DO UPDATE SET request = excluded.request, state = excluded.state, error = excluded.error, updated_at = excluded.updated_at`,
      row.operationId, row.kind, row.target, row.messageId, JSON.stringify(row.request), row.state, row.error && JSON.stringify(row.error), row.createdAt, this.now().toISOString());
  }
  deleteOutgoing(operationId: string): void { this.run("DELETE FROM outgoing WHERE operation_id = ?", operationId); }

  draft(key: string): string { return String(this.get("SELECT text FROM draft WHERE key = ?", key)?.text ?? ""); }
  setDraft(key: string, text: string): void {
    if (!text) { this.run("DELETE FROM draft WHERE key = ?", key); return; }
    this.run("INSERT INTO draft(key, text, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at", key, text, this.now().toISOString());
  }

  close(): void { if (this.db.isOpen) this.db.close(); }
  /** Closes the copy and removes its files. */
  destroy(): void { this.close(); deleteStoreFiles(this.path); }
}
const storedEntry = (row: Record<string, unknown>): StoredEntry =>
  ({ key: String(row.entry_key), place: row.place === null ? null : Number(row.place), at: row.at === null ? null : String(row.at), entry: JSON.parse(String(row.body)) as WorkspaceEntry });
/** Never on disk: the full input and output of a step, the end of a command's output, and diffs. */
function withoutDetail(entry: WorkspaceEntry): WorkspaceEntry {
  if (entry.kind !== "tool") return entry;
  const { detail: _detail, outputTail: _tail, outputTruncated: _cut, files, ...rest } = entry;
  return files ? { ...rest, files: files.map(({ diff: _diff, diffTruncated: _diffCut, ...file }) => file) } : rest;
}
