import type { Pool, QueryResultRow } from "pg";
import type { MediaKind, MediaOrigin, MediaState, SessionMediaRecord } from "@evoloop/contracts/session-media";
import type { TurnDiff, TurnDiffFile, TurnDiffSummary } from "@evoloop/contracts/turn-diffs";
import type { PullRequestSnapshot, PullRequestStatus } from "@evoloop/contracts/pull-requests";
import type { PublishedPageRef } from "@evoloop/contracts/published-pages";

const iso = (v: string | Date): string => v instanceof Date ? v.toISOString() : v;
const num = (v: unknown): number | null => v === null || v === undefined ? null : Number(v);

export interface MediaRow extends SessionMediaRecord { storageKey: string | null; thumbKey: string | null; contentHash: string | null }
const mediaOf = (r: QueryResultRow): MediaRow => ({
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
  async getMany(projectId: string, sessionId: string, ids: string[]): Promise<MediaRow[]> {
    if (!ids.length) return [];
    const r = await this.pool.query("SELECT * FROM session_media WHERE project_id=$1 AND session_id=$2 AND media_id=ANY($3::uuid[])", [projectId, sessionId, ids]);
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
    return r.rows.flatMap(x => [x.storage_key, x.thumb_key]).filter((k): k is string => !!k);
  }
  /**
   * Retention: stored media of Sessions closed longer than `closedDays` ago, and uploads never used by an input for `unusedDays`, become
   * skipped rows (reason says why) and their files are returned for deletion.
   */
  async expire(closedDays: number, unusedDays: number): Promise<{ keys: string[]; rows: number }> {
    const r = await this.pool.query(
      `WITH due AS (
         SELECT m.project_id, m.media_id, m.storage_key AS sk, m.thumb_key AS tk,
           (m.origin='upload' AND m.consumed_input_id IS NULL AND m.created_at < now() - make_interval(days => $2::int)) AS unused
         FROM session_media m JOIN runtime_session s ON s.project_id=m.project_id AND s.session_id=m.session_id
         WHERE m.state='stored' AND (
           (s.state='closed' AND s.updated_at < now() - make_interval(days => $1::int)) OR
           (m.origin='upload' AND m.consumed_input_id IS NULL AND m.created_at < now() - make_interval(days => $2::int)))
         FOR UPDATE OF m
       ), upd AS (
         UPDATE session_media m SET state='skipped', storage_key=NULL, thumb_key=NULL, thumb_byte_size=NULL,
           reason=CASE WHEN d.unused THEN '上传后 '||$2::int||' 天没有被任何输入使用，已清理' ELSE '所属 Session 已关闭超过 '||$1::int||' 天，已超过保留期' END
         FROM due d WHERE m.project_id=d.project_id AND m.media_id=d.media_id RETURNING d.sk, d.tk)
       SELECT sk, tk FROM upd`, [closedDays, unusedDays]);
    return { keys: r.rows.flatMap(x => [x.sk, x.tk]).filter((k): k is string => !!k), rows: r.rowCount ?? 0 };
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

export interface PageRow extends PublishedPageRef { projectId: string; sessionId: string; html: string; byteSize: number; actorId: string; turnId: string | null }
const pageOf = (r: QueryResultRow): PageRow => ({ projectId: r.project_id, id: r.page_id, sessionId: r.session_id, title: r.title, height: r.height,
  html: r.html, byteSize: r.byte_size, actorId: r.actor_id, turnId: r.turn_id, createdAt: iso(r.created_at) });
export class PgPublishedPages {
  constructor(private readonly pool: Pool) {}
  async insert(p: { projectId: string; id: string; sessionId: string; title: string; height: number; html: string; byteSize: number; tokenHash: string; actorId: string; turnId: string | null }): Promise<PageRow> {
    const r = await this.pool.query(
      `INSERT INTO published_pages (project_id,page_id,session_id,title,height,html,byte_size,token_hash,actor_id,turn_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [p.projectId, p.id, p.sessionId, p.title, p.height, p.html, p.byteSize, p.tokenHash, p.actorId, p.turnId]);
    return pageOf(r.rows[0]);
  }
  async byTokenHash(tokenHash: string): Promise<PageRow | null> {
    const r = await this.pool.query("SELECT * FROM published_pages WHERE token_hash=$1", [tokenHash]);
    return r.rows[0] ? pageOf(r.rows[0]) : null;
  }
  async list(projectId: string, sessionId: string, limit: number): Promise<PageRow[]> {
    const r = await this.pool.query("SELECT * FROM published_pages WHERE project_id=$1 AND session_id=$2 ORDER BY created_at DESC LIMIT $3", [projectId, sessionId, limit]);
    return r.rows.map(pageOf);
  }
}

export class PgPullRequests {
  constructor(private readonly pool: Pool) {}
  async get(projectId: string, number: number): Promise<{ snapshot: PullRequestSnapshot | null; fetchedAt: string; error: string | null } | null> {
    const r = await this.pool.query("SELECT snapshot,fetched_at,error FROM pull_request_status WHERE project_id=$1 AND pr_number=$2", [projectId, number]);
    return r.rows[0] ? { snapshot: r.rows[0].snapshot, fetchedAt: iso(r.rows[0].fetched_at), error: r.rows[0].error } : null;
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
