// One notice to several groups (docs/architecture/group-assistant-harness.md §5.8, migration 205): the notice, its delivery to each group's
// assistant, and how each assistant relayed it into its group through the send gate.
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

type Row = Record<string, any>;
const iso = (value: unknown): string | null => value instanceof Date ? value.toISOString() : typeof value === "string" ? new Date(value).toISOString() : null;
async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query("BEGIN"); const result = await work(client); await client.query("COMMIT"); return result; }
  catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
  finally { client.release(); }
}
/** A UUID fixed by its parts (a version-5-shaped hash). */
export function noticeUuid(...parts: string[]): string {
  const bytes = Buffer.from(createHash("sha256").update(JSON.stringify(["group-notice", ...parts])).digest().subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export class GroupNoticeConflict extends Error {
  constructor(readonly code: "NOTICE_OPERATION_CONFLICT" | "GROUP_NOT_FOUND", message: string) { super(message); }
}
/**
 * One group's delivery and what became of it: `deliveredAt` (the assistant's Session took the message), `handled` (it has handled it: its
 * Turn replied or completed), `relayed` (sent into the group through the gate, naming this notice: the gate's send results), `refusal` (not
 * delivered, and why).
 */
export interface GroupNoticeDelivery {
  groupId: string; groupLabel: string | null; messageId: string; sessionId: string | null; attempts: number; failures: number;
  deliveredAt: string | null; handled: boolean; refusal: string | null; refusedAt: string | null;
  relayed: Array<{ outboundId: string; sendState: string | null; sentAt: string | null }>;
}
export interface GroupNotice { noticeId: string; operationId: string; authorActorId: string; text: string; createdAt: string; deliveries: GroupNoticeDelivery[] }
/** A delivery waiting to be posted, with the group's Session now (null: the group is retired) and whether that Session is ready. */
export interface WaitingGroupNoticeDelivery {
  noticeId: string; groupId: string; groupLabel: string | null; messageId: string; attempts: number; authorActorId: string; text: string; createdAt: string;
  currentSessionId: string | null; ready: boolean;
}

export class PgGroupNotices {
  constructor(private readonly pool: Pool, readonly projectId: string) {}

  /** The projects that have a delivery waiting to be posted. */
  static async projectsWaiting(pool: Pool): Promise<string[]> {
    return (await pool.query(`SELECT DISTINCT project_id FROM group_notice_delivery WHERE posted_at IS NULL AND refusal IS NULL`)).rows.map(r => r.project_id);
  }

  /**
   * Write a notice to these groups, once per operation: the same operation with the same words and groups returns the notice it made; with
   * other words or groups it is refused. Each group must be on the roster (not retired).
   */
  async create(notice: { noticeId: string; operationId: string; authorActorId: string; text: string; groupIds: readonly string[]; at: string }): Promise<GroupNotice> {
    const groups = [...new Set(notice.groupIds)].sort();
    await inTransaction(this.pool, async client => {
      const prior = (await client.query(`SELECT n.notice_id, n.text, array_agg(d.group_id ORDER BY d.group_id) AS groups FROM group_notice n
        JOIN group_notice_delivery d ON d.project_id=n.project_id AND d.notice_id=n.notice_id WHERE n.project_id=$1 AND n.operation_id=$2 GROUP BY n.notice_id, n.text`,
        [this.projectId, notice.operationId])).rows[0];
      if (prior) {
        if (prior.notice_id !== notice.noticeId || prior.text !== notice.text.trim() || JSON.stringify(prior.groups) !== JSON.stringify(groups))
          throw new GroupNoticeConflict("NOTICE_OPERATION_CONFLICT", "This operation already wrote another notice");
        return;
      }
      const found = (await client.query(`SELECT group_id FROM message_group WHERE project_id=$1 AND group_id = ANY($2::uuid[]) AND state<>'retired'`, [this.projectId, groups])).rows
        .map(r => r.group_id as string);
      const missing = groups.filter(id => !found.includes(id));
      if (missing.length) throw new GroupNoticeConflict("GROUP_NOT_FOUND", `Not on the group roster (or retired): ${missing.join(", ")}`);
      await client.query(`INSERT INTO group_notice(project_id,notice_id,operation_id,author_actor_id,text,created_at) VALUES($1,$2,$3,$4,$5,$6)`,
        [this.projectId, notice.noticeId, notice.operationId, notice.authorActorId.slice(0, 200), notice.text.trim(), notice.at]);
      for (const groupId of groups)
        await client.query(`INSERT INTO group_notice_delivery(project_id,notice_id,group_id,message_id) VALUES($1,$2,$3,$4)`,
          [this.projectId, notice.noticeId, groupId, noticeUuid(this.projectId, notice.noticeId, groupId, "message")]);
    });
    return (await this.notice(notice.noticeId))!;
  }

  async notice(noticeId: string): Promise<GroupNotice | null> {
    const row = (await this.pool.query(`SELECT * FROM group_notice WHERE project_id=$1 AND notice_id=$2`, [this.projectId, noticeId])).rows[0];
    return row ? { noticeId: row.notice_id, operationId: row.operation_id, authorActorId: row.author_actor_id, text: row.text, createdAt: iso(row.created_at)!,
      deliveries: await this.deliveries(noticeId) } : null;
  }
  /** The notices newest first. */
  async notices(limit = 20): Promise<GroupNotice[]> {
    const ids = (await this.pool.query(`SELECT notice_id FROM group_notice WHERE project_id=$1 ORDER BY created_at DESC, notice_id LIMIT $2`, [this.projectId, limit])).rows;
    return Promise.all(ids.map(async r => (await this.notice(r.notice_id))!));
  }
  private async deliveries(noticeId: string): Promise<GroupNoticeDelivery[]> {
    const rows = (await this.pool.query(`SELECT d.*, g.label, m.state AS message_state FROM group_notice_delivery d
      LEFT JOIN message_group g ON g.project_id=d.project_id AND g.group_id=d.group_id
      LEFT JOIN session_message m ON m.project_id=d.project_id AND m.message_id=d.message_id
      WHERE d.project_id=$1 AND d.notice_id=$2 ORDER BY g.label, d.group_id`, [this.projectId, noticeId])).rows;
    const relays = (await this.pool.query(`SELECT r.group_id, r.outbound_id, o.send_state, o.sent_at FROM group_notice_relay r
      LEFT JOIN group_outbound o ON o.project_id=r.project_id AND o.outbound_id=r.outbound_id WHERE r.project_id=$1 AND r.notice_id=$2 ORDER BY r.recorded_at`,
      [this.projectId, noticeId])).rows;
    return rows.map(row => ({ groupId: row.group_id, groupLabel: row.label ?? null, messageId: row.message_id, sessionId: row.session_id ?? null,
      attempts: Number(row.attempts), failures: Number(row.failures), deliveredAt: iso(row.posted_at),
      handled: row.message_state === "replied" || row.message_state === "completed_without_reply", refusal: row.refusal ?? null, refusedAt: iso(row.refused_at),
      relayed: relays.filter(r => r.group_id === row.group_id).map(r => ({ outboundId: r.outbound_id, sendState: r.send_state ?? null, sentAt: iso(r.sent_at) })) }));
  }

  /**
   * Deliveries waiting to be posted, oldest first, each with the group's Session now and whether it is ready; those whose Session is ready
   * come first, so that one stopped Session never holds back the others.
   */
  async waiting(limit = 50): Promise<WaitingGroupNoticeDelivery[]> {
    const r = await this.pool.query(`SELECT d.notice_id, d.group_id, d.message_id, d.attempts, n.author_actor_id, n.text, n.created_at, g.label, g.session_id AS current_session_id,
        (rs.state='ready' AND rs.native_thread_id IS NOT NULL AND rs.native_session_id IS NOT NULL) AS ready
      FROM group_notice_delivery d JOIN group_notice n ON n.project_id=d.project_id AND n.notice_id=d.notice_id
      LEFT JOIN message_group g ON g.project_id=d.project_id AND g.group_id=d.group_id AND g.state<>'retired'
      LEFT JOIN runtime_session rs ON rs.project_id=g.project_id AND rs.session_id=g.session_id
      WHERE d.project_id=$1 AND d.posted_at IS NULL AND d.refusal IS NULL
      ORDER BY (g.session_id IS NOT NULL AND rs.state='ready') DESC, n.created_at, d.notice_id, d.group_id LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(row => ({ noticeId: row.notice_id, groupId: row.group_id, groupLabel: row.label ?? null, messageId: row.message_id, attempts: Number(row.attempts),
      authorActorId: row.author_actor_id, text: row.text, createdAt: iso(row.created_at)!, currentSessionId: row.current_session_id ?? null, ready: row.ready === true }));
  }
  async markPosted(noticeId: string, groupId: string, sessionId: string, at: string): Promise<void> {
    await this.pool.query(`UPDATE group_notice_delivery SET posted_at=$5, session_id=$4 WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND posted_at IS NULL`,
      [this.projectId, noticeId, groupId, sessionId, at]);
  }
  async markRefused(noticeId: string, groupId: string, refusal: string, at: string): Promise<void> {
    await this.pool.query(`UPDATE group_notice_delivery SET refusal=$4, refused_at=$5 WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND posted_at IS NULL AND refusal IS NULL`,
      [this.projectId, noticeId, groupId, refusal.slice(0, 200), at]);
  }
  /** Refused because the Session was not ready: the next post is a new operation. */
  async countNotReady(noticeId: string, groupId: string): Promise<void> {
    await this.pool.query(`UPDATE group_notice_delivery SET attempts=attempts+1 WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND posted_at IS NULL`, [this.projectId, noticeId, groupId]);
  }
  /** An unexpected error: counted on this delivery alone; the fifth gives it up with this reason. Returns whether it was given up. */
  async countFailure(noticeId: string, groupId: string, reason: string, at: string, giveUpAfter = 5): Promise<boolean> {
    const r = await this.pool.query(`UPDATE group_notice_delivery SET failures=failures+1, refusal=CASE WHEN failures+1>=$5 THEN $4 ELSE refusal END,
      refused_at=CASE WHEN failures+1>=$5 THEN $6::timestamptz ELSE refused_at END
      WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND posted_at IS NULL AND refusal IS NULL RETURNING refusal`, [this.projectId, noticeId, groupId, reason.slice(0, 200), giveUpAfter, at]);
    return r.rows[0]?.refusal != null;
  }
  /** Deliver again to one group whose delivery was refused: the same message id under a new operation. False: nothing refused there. */
  async retry(noticeId: string, groupId: string): Promise<boolean> {
    return ((await this.pool.query(`UPDATE group_notice_delivery SET refusal=NULL, refused_at=NULL, failures=0, attempts=attempts+1
      WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND posted_at IS NULL AND refusal IS NOT NULL`, [this.projectId, noticeId, groupId])).rowCount ?? 0) > 0;
  }
  /** A group send that named the notice: recorded when the notice was delivered to that group. Returns whether it was recorded. */
  async recordRelay(noticeId: string, groupId: string, outboundId: string, at: string): Promise<boolean> {
    const r = await this.pool.query(`INSERT INTO group_notice_relay(project_id,notice_id,group_id,outbound_id,recorded_at)
      SELECT $1,$2,$3,$4,$5 WHERE EXISTS (SELECT 1 FROM group_notice_delivery WHERE project_id=$1 AND notice_id=$2 AND group_id=$3) ON CONFLICT DO NOTHING`,
      [this.projectId, noticeId, groupId, outboundId, at]);
    return (r.rowCount ?? 0) > 0;
  }
}
