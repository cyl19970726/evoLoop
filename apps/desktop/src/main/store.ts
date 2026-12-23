import { rmSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { steps } from "./schema";

/** What the identity could see when the copy was made. */
export interface Permissions { permissions: string[]; decisions: boolean; sessionIds: string[] | null }
export interface StoredResource { body: unknown; version: number | null; readAt: string; stale: boolean }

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
  /** This identity may no longer read original records: conversations go, the rest stays. */
  deleteChats(): void { this.run("DELETE FROM chat"); }

  draft(key: string): string { return String(this.get("SELECT text FROM draft WHERE key = ?", key)?.text ?? ""); }
  setDraft(key: string, text: string): void {
    if (!text) { this.run("DELETE FROM draft WHERE key = ?", key); return; }
    this.run("INSERT INTO draft(key, text, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at", key, text, this.now().toISOString());
  }

  close(): void { if (this.db.isOpen) this.db.close(); }
  /** Closes the copy and removes its files. */
  destroy(): void { this.close(); deleteStoreFiles(this.path); }
}
