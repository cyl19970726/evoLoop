import { randomUUID } from "node:crypto";
import type { Pool, QueryResultRow } from "pg";
import type { MediaKind, MediaOrigin, MediaState, SessionMediaRecord } from "@evoloop/contracts/session-media";
import type { TurnDiff, TurnDiffFile, TurnDiffSummary } from "@evoloop/contracts/turn-diffs";
import type { PullRequestSnapshot, PullRequestStatus } from "@evoloop/contracts/pull-requests";
import type { PublishedPageRef } from "@evoloop/contracts/published-pages";

const iso = (v: string | Date): string => v instanceof Date ? v.toISOString() : v;
const num = (v: unknown): number | null => v === null || v === undefined ? null : Number(v);

export interface MediaRow extends SessionMediaRecord { storageKey: string | null; thumbKey: string | null; contentHash: string | null }
export const mediaOf = (r: QueryResultRow): MediaRow => ({
  projectId: r.project_id, id: r.media_id, sessionId: r.session_id, origin: r.origin, kind: r.kind, state: r.state,
  name: r.name, mediaType: r.media_type, byteSize: num(r.byte_size), width: r.width, height: r.height,
  hasThumbnail: !!r.thumb_key, reason: r.reason, turnId: r.turn_id, itemId: r.item_id, actorId: r.actor_id,
  createdAt: iso(r.created_at), storageKey: r.storage_key, thumbKey: r.thumb_key, contentHash: r.content_hash,
});
export interface NewMedia {
  projectId: string; id: string; sessionId: string; origin: MediaOrigin; kind: MediaKind; state: MediaState; name: string;
  mediaType: string | null; byteSize: number | null; width: number | null; height: number | null; contentHash: string | null;
  storageKey: string | null; thumbKey: string | null; thumbByteSize: number | null; reason: string | null;
  turnId: string | null; itemId: string | null; sourceKey: string; actorId: string | null;
}

type Queryable = { query(sql: string, values: unknown[]): Promise<{ rows: QueryResultRow[] }> };
/**
 * What goes with words, in the caller's transaction. `wordsId` is the ID the words have where they are now: of an interjection, of a
 * queued message, or of words a seat keeps; one row names one picture or file. The order is that of the upload, wherever it is read.
 */
export async function attachMedia(db: Queryable, projectId: string, wordsId: string, mediaIds: readonly string[]): Promise<void> {
  if (!mediaIds.length) return;
  await db.query("INSERT INTO direct_input_attachment (project_id,input_id,media_id) SELECT $1,$2,unnest($3::uuid[]) ON CONFLICT DO NOTHING", [projectId, wordsId, mediaIds]);
}
export async function attachedMedia(db: Queryable, projectId: string, wordsIds: readonly string[]): Promise<Map<string, MediaRow[]>> {
  const out = new Map<string, MediaRow[]>();
  if (!wordsIds.length) return out;
  const r = await db.query(`SELECT a.input_id, m.* FROM direct_input_attachment a JOIN session_media m ON m.project_id=a.project_id AND m.media_id=a.media_id
    WHERE a.project_id=$1 AND a.input_id=ANY($2::uuid[]) ORDER BY m.created_at, m.media_id`, [projectId, wordsIds]);
  for (const row of r.rows) out.set(row.input_id, [...out.get(row.input_id) ?? [], mediaOf(row)]);
  return out;
}
/** A medium belongs to one Session: words that go to another one take rows of that Session along, which name the same stored bytes. */
export async function carryMedia(db: Queryable, projectId: string, fromId: string, toId: string, sessionId: string): Promise<void> {
  const ids: string[] = [];
  for (const row of (await attachedMedia(db, projectId, [fromId])).get(fromId) ?? []) {
    if (row.sessionId === sessionId) { ids.push(row.id); continue; }
    const id = randomUUID();
    await db.query(`INSERT INTO session_media (project_id,media_id,session_id,origin,kind,state,name,media_type,byte_size,width,height,content_hash,
        storage_key,thumb_key,thumb_byte_size,reason,actor_id,created_at)
      SELECT project_id,$3,$4,'upload',kind,state,name,media_type,byte_size,width,height,content_hash,storage_key,thumb_key,thumb_byte_size,reason,actor_id,created_at
      FROM session_media WHERE project_id=$1 AND media_id=$2`, [projectId, row.id, id, sessionId]);
    ids.push(id);
  }
  await attachMedia(db, projectId, toId, ids);
}
/** SQL text: words that have not reached an engine for certain still carry the medium `m`, so its file must stay. */
const CARRIED_SQL = `EXISTS (SELECT 1 FROM direct_input_attachment a WHERE a.project_id=m.project_id AND a.media_id=m.media_id AND (
    EXISTS (SELECT 1 FROM agent_seat_message w WHERE w.project_id=a.project_id AND w.state='held' AND coalesce(w.session_message_id,w.message_id)=a.input_id)
    OR EXISTS (SELECT 1 FROM session_message q WHERE q.project_id=a.project_id AND q.message_id=a.input_id AND q.state IN ('queued','processing','unknown'))
    OR EXISTS (SELECT 1 FROM session_direct_input d WHERE d.project_id=a.project_id AND d.input_id=a.input_id AND d.state IN ('pending','attempted','unknown'))))`;

/** Metadata of session media. Bytes are files named by `storageKey`; this store never touches the file system. */
export class PgSessionMedia {
  constructor(private readonly pool: Pool) {}
  /** Inserts; a source that was already ingested returns its existing row with created=false. */
  async insert(m: NewMedia): Promise<{ row: MediaRow; created: boolean }> {
    const r = await this.pool.query(
      `INSERT INTO session_media (project_id,media_id,session_id,origin,kind,state,name,media_type,byte_size,width,height,content_hash,
        storage_key,thumb_key,thumb_byte_size,reason,turn_id,item_id,source_key,actor_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       ON CONFLICT DO NOTHING RETURNING *`,
      [m.projectId, m.id, m.sessionId, m.origin, m.kind, m.state, m.name, m.mediaType, m.byteSize, m.width, m.height, m.contentHash,
        m.storageKey, m.thumbKey, m.thumbByteSize, m.reason, m.turnId, m.itemId, m.sourceKey, m.actorId]);
    if (r.rows[0]) return { row: mediaOf(r.rows[0]), created: true };
    const old = await this.pool.query(
      `SELECT * FROM session_media WHERE project_id=$1 AND session_id=$2 AND coalesce(turn_id,'')=$3 AND coalesce(item_id,'')=$4 AND source_key=$5 AND origin<>'upload'`,
      [m.projectId, m.sessionId, m.turnId ?? "", m.itemId ?? "", m.sourceKey]);
    return { row: mediaOf(old.rows[0]), created: false };
  }
  async get(projectId: string, sessionId: string, mediaId: string): Promise<MediaRow | null> {
    const r = await this.pool.query("SELECT * FROM session_media WHERE project_id=$1 AND session_id=$2 AND media_id=$3", [projectId, sessionId, mediaId]);
    return r.rows[0] ? mediaOf(r.rows[0]) : null;
  }
  /** The Session that has this upload of this identity; null when it is none of theirs. */
  async uploadedTo(projectId: string, mediaId: string, actorId: string): Promise<string | null> {
    return (await this.pool.query("SELECT session_id FROM session_media WHERE project_id=$1 AND media_id=$2 AND actor_id=$3 AND origin='upload'", [projectId, mediaId, actorId])).rows[0]?.session_id ?? null;
  }
  async getMany(projectId: string, sessionId: string, ids: string[]): Promise<MediaRow[]> {
    if (!ids.length) return [];
    const r = await this.pool.query("SELECT * FROM session_media WHERE project_id=$1 AND session_id=$2 AND media_id=ANY($3::uuid[]) ORDER BY created_at, media_id", [projectId, sessionId, ids]);
    return r.rows.map(mediaOf);
  }
  async list(projectId: string, sessionId: string, limit: number): Promise<MediaRow[]> {
    const r = await this.pool.query("SELECT * FROM session_media WHERE project_id=$1 AND session_id=$2 ORDER BY created_at DESC, media_id LIMIT $3", [projectId, sessionId, limit]);
    return r.rows.map(mediaOf);
  }
  /** Rows that belong to the given native Turns, for timeline decoration. */
  async forTurns(projectId: string, sessionId: string, turnIds: string[]): Promise<MediaRow[]> {
    if (!turnIds.length) return [];
    const r = await this.pool.query("SELECT * FROM session_media WHERE project_id=$1 AND session_id=$2 AND turn_id=ANY($3::text[]) ORDER BY created_at, media_id", [projectId, sessionId, turnIds]);
    return r.rows.map(mediaOf);
  }
  /** When this Turn last stored the file with this source key as one its agent looked at or drew; null when it did not. */
  async keptInTurn(projectId: string, sessionId: string, turnId: string, sourceKey: string): Promise<string | null> {
    const r = await this.pool.query("SELECT max(created_at) AS at FROM session_media WHERE project_id=$1 AND session_id=$2 AND turn_id=$3 AND source_key=$4 AND origin='viewed' AND state='stored'", [projectId, sessionId, turnId, sourceKey]);
    return r.rows[0]?.at ? new Date(r.rows[0].at).toISOString() : null;
  }
  async sessionBytes(projectId: string, sessionId: string): Promise<number> {
    const r = await this.pool.query("SELECT coalesce(sum(coalesce(byte_size,0)+coalesce(thumb_byte_size,0)),0) AS n FROM session_media WHERE project_id=$1 AND session_id=$2 AND state='stored'", [projectId, sessionId]);
    return Number(r.rows[0].n);
  }
  async markConsumed(projectId: string, ids: string[], inputId: string): Promise<void> {
    if (!ids.length) return;
    await this.pool.query("UPDATE session_media SET consumed_input_id=coalesce(consumed_input_id,$3), consumed_at=coalesce(consumed_at,now()) WHERE project_id=$1 AND media_id=ANY($2::uuid[])", [projectId, ids, inputId]);
  }
  /** Removes every row of a Session and returns the files to delete. */
  async purgeSession(projectId: string, sessionId: string): Promise<string[]> {
    const r = await this.pool.query("DELETE FROM session_media WHERE project_id=$1 AND session_id=$2 RETURNING storage_key, thumb_key", [projectId, sessionId]);
    return this.unreferenced(r.rows.flatMap(x => [x.storage_key, x.thumb_key]).filter((k): k is string => !!k));
  }
  /** Of these keys, the ones no row refers to any more (rows of other Sessions may share a file with the same content). */
  async unreferenced(keys: string[]): Promise<string[]> {
    const unique = [...new Set(keys)];
    if (!unique.length) return [];
    const r = await this.pool.query(
      "SELECT k FROM unnest($1::text[]) AS k WHERE NOT EXISTS (SELECT 1 FROM session_media m WHERE m.storage_key=k OR m.thumb_key=k)", [unique]);
    return r.rows.map(x => x.k);
  }
  /** A stored file with these exact bytes, to point a new row at instead of writing a copy. */
  async findStoredByHash(projectId: string, hash: string, kind: MediaKind): Promise<{ storageKey: string; thumbKey: string | null; thumbByteSize: number | null } | null> {
    const r = await this.pool.query(
      "SELECT storage_key, thumb_key, thumb_byte_size FROM session_media WHERE project_id=$1 AND content_hash=$2 AND kind=$3 AND state='stored' ORDER BY created_at LIMIT 1", [projectId, hash, kind]);
    return r.rows[0] ? { storageKey: r.rows[0].storage_key, thumbKey: r.rows[0].thumb_key, thumbByteSize: num(r.rows[0].thumb_byte_size) } : null;
  }
  /** Bytes on disk for the whole instance (a file shared by several rows counts once). */
  async totalBytes(): Promise<number> {
    const r = await this.pool.query(
      `SELECT coalesce(sum(b),0) AS n FROM (SELECT DISTINCT ON (storage_key) coalesce(byte_size,0)+coalesce(thumb_byte_size,0) AS b FROM session_media WHERE state='stored') x`);
    return Number(r.rows[0].n);
  }
  async projectIds(): Promise<string[]> {
    return (await this.pool.query("SELECT DISTINCT project_id FROM session_media")).rows.map(x => x.project_id);
  }
  /** What goes with each of these words, by their ID; only what belongs to this Session. */
  async attached(projectId: string, sessionId: string, wordsIds: string[]): Promise<Map<string, MediaRow[]>> {
    const all = await attachedMedia(this.pool, projectId, wordsIds);
    return new Map([...all].map(([id, rows]) => [id, rows.filter(row => row.sessionId === sessionId)] as const).filter(([, rows]) => rows.length));
  }
  async inputAttachments(projectId: string, inputId: string): Promise<string[]> {
    return (await this.pool.query("SELECT media_id FROM direct_input_attachment WHERE project_id=$1 AND input_id=$2 ORDER BY media_id", [projectId, inputId])).rows.map(x => x.media_id);
  }
  /**
   * Retention: stored media of Sessions closed longer than `closedDays` ago, and uploads never used by an input for `unusedDays`, become
   * skipped rows (reason says why) and their files are returned for deletion. What words not sent yet carry stays, however long they wait.
   */
  async expire(closedDays: number, unusedDays: number): Promise<{ keys: string[]; rows: number }> {
    const r = await this.pool.query(
      `WITH due AS (
         SELECT m.project_id, m.media_id, m.storage_key AS sk, m.thumb_key AS tk,
           (m.origin='upload' AND m.consumed_input_id IS NULL AND m.created_at < now() - make_interval(days => $2::int)) AS unused
         FROM session_media m JOIN runtime_session s ON s.project_id=m.project_id AND s.session_id=m.session_id
         WHERE m.state='stored' AND NOT ${CARRIED_SQL} AND (
           (s.state='closed' AND s.updated_at < now() - make_interval(days => $1::int)) OR
           (m.origin='upload' AND m.consumed_input_id IS NULL AND m.created_at < now() - make_interval(days => $2::int)))
         FOR UPDATE OF m
       ), upd AS (
         UPDATE session_media m SET state='skipped', storage_key=NULL, thumb_key=NULL, thumb_byte_size=NULL,
           reason=CASE WHEN d.unused THEN '上传后 '||$2::int||' 天没有被任何输入使用，已清理' ELSE '所属 Session 已关闭超过 '||$1::int||' 天，已超过保留期' END
         FROM due d WHERE m.project_id=d.project_id AND m.media_id=d.media_id RETURNING d.sk, d.tk)
       SELECT sk, tk FROM upd`, [closedDays, unusedDays]);
    return { keys: await this.unreferenced(r.rows.flatMap(x => [x.sk, x.tk]).filter((k): k is string => !!k)), rows: r.rowCount ?? 0 };
  }
  /** Keys of stored files, to find files without a row. */
  async storedKeys(projectId: string): Promise<Set<string>> {
    const r = await this.pool.query("SELECT storage_key, thumb_key FROM session_media WHERE project_id=$1 AND state='stored'", [projectId]);
    return new Set(r.rows.flatMap(x => [x.storage_key, x.thumb_key]).filter((k): k is string => !!k));
  }
}

const fileOf = (r: QueryResultRow): TurnDiffFile => ({ path: r.path, change: r.change, added: r.added, removed: r.removed, patch: r.patch, patchTruncated: r.patch_truncated });
export class PgTurnDiffs {
  constructor(private readonly pool: Pool) {}
  /** Replaces the stored diff of a Turn with the latest one; a completed one is never reopened. */
  async save(projectId: string, sessionId: string, turnId: string, summary: TurnDiffSummary, files: TurnDiffFile[], complete: boolean): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const old = await client.query("SELECT complete FROM turn_diffs WHERE project_id=$1 AND session_id=$2 AND turn_id=$3 FOR UPDATE", [projectId, sessionId, turnId]);
      if (old.rows[0]?.complete && !complete) { await client.query("ROLLBACK"); return; }
      await client.query(
        `INSERT INTO turn_diffs (project_id,session_id,turn_id,files_changed,added,removed,truncated,complete,source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'codex-turn-diff')
         ON CONFLICT (project_id,session_id,turn_id) DO UPDATE SET files_changed=$4,added=$5,removed=$6,truncated=$7,complete=$8,updated_at=now()`,
        [projectId, sessionId, turnId, summary.filesChanged, summary.added, summary.removed, summary.truncated, complete]);
      await client.query("DELETE FROM turn_diff_files WHERE project_id=$1 AND session_id=$2 AND turn_id=$3", [projectId, sessionId, turnId]);
      for (const [position, f] of files.entries())
        await client.query(
          `INSERT INTO turn_diff_files (project_id,session_id,turn_id,position,path,change,added,removed,patch,patch_truncated) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [projectId, sessionId, turnId, position, f.path, f.change, f.added, f.removed, f.patch, f.patchTruncated]);
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  }
  /** Turn diffs of Sessions closed longer than `closedDays` ago go (their files with them). The timeline then shows the Turn without a summary. */
  async expire(closedDays: number): Promise<number> {
    const r = await this.pool.query(
      `DELETE FROM turn_diffs d USING runtime_session s WHERE s.project_id=d.project_id AND s.session_id=d.session_id
         AND s.state='closed' AND s.updated_at < now() - make_interval(days => $1::int)`, [closedDays]);
    return r.rowCount ?? 0;
  }
  async markComplete(projectId: string, sessionId: string, turnId: string): Promise<void> {
    await this.pool.query("UPDATE turn_diffs SET complete=true, updated_at=now() WHERE project_id=$1 AND session_id=$2 AND turn_id=$3", [projectId, sessionId, turnId]);
  }
  async get(projectId: string, sessionId: string, turnId: string): Promise<TurnDiff | null> {
    const h = await this.pool.query("SELECT * FROM turn_diffs WHERE project_id=$1 AND session_id=$2 AND turn_id=$3", [projectId, sessionId, turnId]);
    if (!h.rows[0]) return null;
    const f = await this.pool.query("SELECT * FROM turn_diff_files WHERE project_id=$1 AND session_id=$2 AND turn_id=$3 ORDER BY position", [projectId, sessionId, turnId]);
    const r = h.rows[0];
    return { projectId, sessionId, turnId, filesChanged: r.files_changed, added: r.added, removed: r.removed, truncated: r.truncated,
      complete: r.complete, source: r.source, files: f.rows.map(fileOf), updatedAt: iso(r.updated_at) };
  }
  async summaries(projectId: string, sessionId: string, turnIds: string[]): Promise<Map<string, TurnDiffSummary>> {
    const out = new Map<string, TurnDiffSummary>();
    if (!turnIds.length) return out;
    const r = await this.pool.query("SELECT turn_id,files_changed,added,removed,truncated FROM turn_diffs WHERE project_id=$1 AND session_id=$2 AND turn_id=ANY($3::text[])", [projectId, sessionId, turnIds]);
    for (const x of r.rows) out.set(x.turn_id, { filesChanged: x.files_changed, added: x.added, removed: x.removed, truncated: x.truncated });
    return out;
  }
}

export interface PageRow extends PublishedPageRef { projectId: string; sessionId: string; html: string; byteSize: number; actorId: string; turnId: string | null;
  expiresAt: string; revokedAt: string | null; state: "available" | "withdrawn" | "expired" }
const pageOf = (r: QueryResultRow): PageRow => {
  const expiresAt = iso(r.expires_at);
  const state = r.revoked_at ? "withdrawn" : Date.parse(expiresAt) <= Date.now() ? "expired" : "available";
  return { projectId: r.project_id, id: r.page_id, sessionId: r.session_id, title: r.title, height: r.height,
    html: state === "available" ? r.html : "", byteSize: r.byte_size, actorId: r.actor_id, turnId: r.turn_id, createdAt: iso(r.created_at),
    expiresAt, revokedAt: r.revoked_at ? iso(r.revoked_at) : null, state };
};
export class PgPublishedPages {
  constructor(private readonly pool: Pool) {}
  /** Live pages and their bytes: of one Session, and of the whole instance. */
  async usage(projectId: string, sessionId: string): Promise<{ sessionCount: number; sessionBytes: number; totalBytes: number }> {
    const r = await this.pool.query(
      `SELECT count(*) FILTER (WHERE project_id=$1 AND session_id=$2)::int AS c, coalesce(sum(byte_size) FILTER (WHERE project_id=$1 AND session_id=$2),0)::bigint AS sb,
              coalesce(sum(byte_size),0)::bigint AS tb FROM published_pages WHERE revoked_at IS NULL AND expires_at > now()`, [projectId, sessionId]);
    return { sessionCount: r.rows[0].c, sessionBytes: Number(r.rows[0].sb), totalBytes: Number(r.rows[0].tb) };
  }
  async insert(p: { projectId: string; id: string; sessionId: string; title: string; height: number; html: string; byteSize: number; tokenHash: string; actorId: string;
    turnId: string | null; expiresAt: string }): Promise<PageRow> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query(
        `INSERT INTO published_pages (project_id,page_id,session_id,title,height,html,byte_size,actor_id,turn_id,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [p.projectId, p.id, p.sessionId, p.title, p.height, p.html, p.byteSize, p.actorId, p.turnId, p.expiresAt]);
      await client.query("INSERT INTO published_page_links (token_hash,project_id,page_id,kind,expires_at) VALUES ($1,$2,$3,'author',$4)", [p.tokenHash, p.projectId, p.id, p.expiresAt]);
      await client.query("COMMIT");
      return pageOf(r.rows[0]);
    } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  }
  /** The page a link opens, only while both the link and the page are live. */
  async byTokenHash(tokenHash: string): Promise<PageRow | null> {
    const r = await this.pool.query(
      `SELECT p.* FROM published_page_links l JOIN published_pages p ON p.project_id=l.project_id AND p.page_id=l.page_id
        WHERE l.token_hash=$1 AND l.expires_at > now() AND p.revoked_at IS NULL AND p.expires_at > now()`, [tokenHash]);
    return r.rows[0] ? pageOf(r.rows[0]) : null;
  }
  async get(projectId: string, sessionId: string, pageId: string): Promise<PageRow | null> {
    const r = await this.pool.query("SELECT * FROM published_pages WHERE project_id=$1 AND session_id=$2 AND page_id=$3", [projectId, sessionId, pageId]);
    return r.rows[0] ? pageOf(r.rows[0]) : null;
  }
  async addReaderLink(projectId: string, pageId: string, tokenHash: string, expiresAt: string): Promise<void> {
    await this.pool.query("INSERT INTO published_page_links (token_hash,project_id,page_id,kind,expires_at) VALUES ($1,$2,$3,'reader',$4)", [tokenHash, projectId, pageId, expiresAt]);
  }
  /** Withdraws a page: its content and every link go at once. False when it was not live. */
  async revoke(projectId: string, sessionId: string, pageId: string, actorId: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query(
        "UPDATE published_pages SET revoked_at=now(), revoked_by=$4, html='', byte_size=0, content_cleared_at=now() WHERE project_id=$1 AND session_id=$2 AND page_id=$3 AND revoked_at IS NULL",
        [projectId, sessionId, pageId, actorId]);
      await client.query("DELETE FROM published_page_links WHERE project_id=$1 AND page_id=$2", [projectId, pageId]);
      await client.query("COMMIT");
      return (r.rowCount ?? 0) > 0;
    } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  }
  async list(projectId: string, sessionId: string, limit: number): Promise<PageRow[]> {
    const r = await this.pool.query("SELECT * FROM published_pages WHERE project_id=$1 AND session_id=$2 ORDER BY created_at DESC LIMIT $3", [projectId, sessionId, limit]);
    return r.rows.map(pageOf);
  }
  /** Expired pages lose their content and links; the rows stay so the timeline can say the page is gone. Expired links are removed too. */
  async sweep(): Promise<number> {
    const r = await this.pool.query("UPDATE published_pages SET html='', byte_size=0, content_cleared_at=now() WHERE expires_at <= now() AND content_cleared_at IS NULL AND revoked_at IS NULL");
    await this.pool.query("DELETE FROM published_page_links WHERE expires_at <= now()");
    return r.rowCount ?? 0;
  }
}

export class PgPullRequests {
  constructor(private readonly pool: Pool) {}
  async get(projectId: string, number: number): Promise<{ snapshot: PullRequestSnapshot | null; fetchedAt: string; error: string | null } | null> {
    const r = await this.pool.query("SELECT snapshot,fetched_at,error FROM pull_request_status WHERE project_id=$1 AND pr_number=$2", [projectId, number]);
    // One that was kept before `mergedAt` was read has none.
    return r.rows[0] ? { snapshot: r.rows[0].snapshot && { mergedAt: null, ...r.rows[0].snapshot }, fetchedAt: iso(r.rows[0].fetched_at), error: r.rows[0].error } : null;
  }
  /** Artifact references of the newest deliveries of the project: the pull requests the service is willing to look up. */
  async refsForProject(projectId: string): Promise<string[]> {
    const r = await this.pool.query("SELECT artifact_ref FROM delivery WHERE project_id=$1 ORDER BY created_at DESC LIMIT 2000", [projectId]);
    return r.rows.map(x => x.artifact_ref);
  }
  /** Artifact references of the deliveries of a Task, newest first. */
  async refsForTask(projectId: string, taskId: string): Promise<string[]> {
    const r = await this.pool.query("SELECT artifact_ref FROM delivery WHERE project_id=$1 AND task_id=$2 ORDER BY created_at DESC LIMIT 40", [projectId, taskId]);
    return r.rows.map(x => x.artifact_ref);
  }
  /** Artifact references of the deliveries of every Task a Session ran, newest first. */
  async refsForSession(projectId: string, sessionId: string): Promise<string[]> {
    const r = await this.pool.query(
      `SELECT d.artifact_ref FROM delivery d WHERE d.project_id=$1 AND d.task_id IN (SELECT task_id FROM runtime_run WHERE project_id=$1 AND session_id=$2)
       ORDER BY d.created_at DESC LIMIT 40`, [projectId, sessionId]);
    return r.rows.map(x => x.artifact_ref);
  }
  /** A successful read replaces the snapshot; a failed one only records the error and keeps the previous snapshot. */
  async saveSnapshot(projectId: string, number: number, snapshot: PullRequestSnapshot): Promise<void> {
    await this.pool.query(
      `INSERT INTO pull_request_status (project_id,pr_number,snapshot,fetched_at,error) VALUES ($1,$2,$3,now(),NULL)
       ON CONFLICT (project_id,pr_number) DO UPDATE SET snapshot=$3, fetched_at=now(), error=NULL`, [projectId, number, JSON.stringify(snapshot)]);
  }
  async saveError(projectId: string, number: number, error: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO pull_request_status (project_id,pr_number,snapshot,fetched_at,error) VALUES ($1,$2,NULL,now(),$3)
       ON CONFLICT (project_id,pr_number) DO UPDATE SET fetched_at=now(), error=$3`, [projectId, number, error.slice(0, 500)]);
  }
}
export type { PullRequestStatus };
