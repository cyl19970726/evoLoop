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
  constructor(readonly code: "NOTICE_OPERATION_CONFLICT" | "GROUP_NOT_FOUND" | "NOTICE_COPY_WAITING" | "NOTICE_COPY_IN_PROGRESS" | "NOTICE_COPY_RELAYED" | "NOTICE_COPY_NOT_FOUND" | "NOTICE_AUTHOR_GONE",
    message: string) { super(message); }
}
/** A message the assistant sent to the gate naming this notice: the gate's verdict and, when it let it through, the send result. */
export interface GroupNoticeRelay {
  outboundId: string; verdict: string | null; rules: string[]; sendState: string | null; sentAt: string | null;
  /** Stopped by the gate (verdict blocked): its first finding. Such a message never reached the group. */
  blockedBecause: string | null;
}
/**
 * One group's delivery and what became of it: `deliveredAt` (the assistant's Session took the message), `handled` (it has handled it: its
 * Turn replied or completed), `relayed` (messages sent to the gate naming this notice, with the gate's verdict), `inGroup` (one of them was
 * let through and sent), `refusal` (not delivered, and why), `leftUnhandled` (the group moved to another Session before the one it went to
 * handled it: nothing is posted again on its own), `told` (the Leader was told it will not arrive or was left unhandled), `earlier` (copies
 * the Leader had posted again, with where they went).
 */
export interface GroupNoticeDelivery {
  groupId: string; groupLabel: string | null; messageId: string; sessionId: string | null; attempts: number; failures: number;
  deliveredAt: string | null; handled: boolean; refusal: string | null; refusedAt: string | null; leftUnhandled: string | null; told: boolean;
  relayed: GroupNoticeRelay[]; inGroup: boolean; mayBeInGroup: boolean;
  earlier: Array<{ messageId: string; sessionId: string | null; deliveredAt: string | null; state: string | null; retriedAt: string }>;
}
export interface GroupNotice { noticeId: string; operationId: string; authorActorId: string; text: string; createdAt: string; deliveries: GroupNoticeDelivery[] }
/** A delivery waiting to be posted, with the group's Session now (null: the group is retired) and whether that Session is ready. */
export interface WaitingGroupNoticeDelivery {
  noticeId: string; groupId: string; groupLabel: string | null; messageId: string; attempts: number; authorActorId: string; text: string; createdAt: string;
  currentSessionId: string | null; ready: boolean;
}

export class PgGroupNotices {
  constructor(private readonly pool: Pool, readonly projectId: string) {}

  /** Whether a Session can be posted to now: ready, with its native ids (core refuses a post otherwise). */
  static async sessionReady(pool: Pool, projectId: string, sessionId: string): Promise<boolean> {
    return (await pool.query(`SELECT 1 FROM runtime_session WHERE project_id=$1 AND session_id=$2 AND state='ready'
      AND native_thread_id IS NOT NULL AND native_session_id IS NOT NULL`, [projectId, sessionId])).rowCount === 1;
  }
  /**
   * The projects with something to do: a copy waiting to be posted, one the Leader was not told about yet, or one delivered to a Session the
   * group has since left (to be noted as left unhandled).
   */
  static async projectsWaiting(pool: Pool): Promise<string[]> {
    return (await pool.query(`SELECT DISTINCT d.project_id FROM group_notice_delivery d
      LEFT JOIN message_group g ON g.project_id=d.project_id AND g.group_id=d.group_id
      WHERE (d.posted_at IS NULL AND d.refusal IS NULL) OR (d.told_at IS NULL AND (d.refusal IS NOT NULL OR d.left_unhandled_at IS NOT NULL))
        OR (d.posted_at IS NOT NULL AND d.left_unhandled_at IS NULL AND d.session_id IS DISTINCT FROM g.session_id)
        OR (d.left_unhandled_at IS NOT NULL AND EXISTS (SELECT 1 FROM session_message m WHERE m.project_id=d.project_id AND m.message_id=d.message_id
          AND m.state IN ('replied','completed_without_reply')))`)).rows.map(r => r.project_id);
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
    const relays = (await this.pool.query(`SELECT r.group_id, r.outbound_id, o.verdict, o.rules, o.findings, o.send_state, o.sent_at FROM group_notice_relay r
      LEFT JOIN group_outbound o ON o.project_id=r.project_id AND o.outbound_id=r.outbound_id WHERE r.project_id=$1 AND r.notice_id=$2 ORDER BY r.recorded_at`,
      [this.projectId, noticeId])).rows;
    return rows.map(row => ({ groupId: row.group_id, groupLabel: row.label ?? null, messageId: row.message_id, sessionId: row.session_id ?? null,
      attempts: Number(row.attempts), failures: Number(row.failures), deliveredAt: iso(row.posted_at),
      handled: row.message_state === "replied" || row.message_state === "completed_without_reply", refusal: row.refusal ?? null, refusedAt: iso(row.refused_at),
      leftUnhandled: iso(row.left_unhandled_at), told: row.told_at != null,
      relayed: relays.filter(r => r.group_id === row.group_id).map((r): GroupNoticeRelay => ({ outboundId: r.outbound_id, verdict: r.verdict ?? null,
        rules: Array.isArray(r.rules) ? r.rules : [], sendState: r.send_state ?? null, sentAt: iso(r.sent_at),
        blockedBecause: r.verdict === "blocked" ? (Array.isArray(r.findings) && r.findings[0]?.message ? String(r.findings[0].message) : "被发送闸拦下") : null })),
      inGroup: relays.some(r => r.group_id === row.group_id && r.verdict !== "blocked" && r.send_state === "sent"),
      // Let through and its send result never came back (the send was cut off, or is still running): it may be in the group.
      mayBeInGroup: relays.some(r => r.group_id === row.group_id && r.verdict !== "blocked" && (r.send_state === "sent" || r.send_state === "pending")),
      earlier: Array.isArray(row.earlier) ? row.earlier : [] }));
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
  /** The Session a message id was posted to, if it was: a post whose answer was lost is recorded as delivered, not posted elsewhere. */
  async postedTo(messageId: string): Promise<string | null> {
    return (await this.pool.query(`SELECT session_id FROM session_message WHERE project_id=$1 AND message_id=$2`, [this.projectId, messageId])).rows[0]?.session_id ?? null;
  }
  /**
   * Copies delivered to a Session the group has since left, not handled there: noted as left unhandled, once. Nothing is posted again: the old
   * message may still be waiting or in hand there, and the Leader decides (notice-retry). Returns how many.
   */
  async noteLeftUnhandled(at: string): Promise<number> {
    // Handled there after all: no longer left unhandled, and not told about if it was not told yet.
    await this.pool.query(`UPDATE group_notice_delivery d SET left_unhandled_at=NULL
      WHERE d.project_id=$1 AND d.left_unhandled_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM session_message m WHERE m.project_id=d.project_id AND m.message_id=d.message_id AND m.state IN ('replied','completed_without_reply'))`,
      [this.projectId]);
    return (await this.pool.query(`UPDATE group_notice_delivery d SET left_unhandled_at=$2 FROM message_group g
      WHERE d.project_id=$1 AND g.project_id=d.project_id AND g.group_id=d.group_id AND d.posted_at IS NOT NULL AND d.left_unhandled_at IS NULL
        AND d.session_id IS DISTINCT FROM g.session_id
        AND NOT EXISTS (SELECT 1 FROM session_message m WHERE m.project_id=d.project_id AND m.message_id=d.message_id AND m.state IN ('replied','completed_without_reply'))`,
      [this.projectId, at])).rowCount ?? 0;
  }
  /**
   * Copies the Leader was not told about yet: will not arrive (`refusal`), or left unhandled on a Session the group has left (refusal null).
   * `toldCount` and `toldTries` give each telling its own message id and each retry its own operation.
   */
  async untold(): Promise<Array<{ noticeId: string; groupId: string; groupLabel: string | null; refusal: string | null; leftUnhandled: boolean; authorActorId: string; text: string;
    toldCount: number; toldTries: number }>> {
    return (await this.pool.query(`SELECT d.notice_id, d.group_id, d.refusal, d.left_unhandled_at, d.told_count, d.told_tries, g.label, n.author_actor_id, n.text FROM group_notice_delivery d
      JOIN group_notice n ON n.project_id=d.project_id AND n.notice_id=d.notice_id LEFT JOIN message_group g ON g.project_id=d.project_id AND g.group_id=d.group_id
      WHERE d.project_id=$1 AND d.told_at IS NULL AND (d.refusal IS NOT NULL OR d.left_unhandled_at IS NOT NULL)
      ORDER BY COALESCE(d.refused_at, d.left_unhandled_at), d.notice_id, d.group_id LIMIT 50`, [this.projectId])).rows
      .map(r => ({ noticeId: r.notice_id, groupId: r.group_id, groupLabel: r.label ?? null, refusal: r.refusal ?? null, leftUnhandled: r.left_unhandled_at != null,
        authorActorId: r.author_actor_id, text: r.text, toldCount: Number(r.told_count), toldTries: Number(r.told_tries) }));
  }
  /** Told: the next telling of this copy (after a retry that fails again) is a new message. */
  async markTold(noticeId: string, groupId: string, at: string): Promise<void> {
    await this.pool.query(`UPDATE group_notice_delivery SET told_at=$4, told_count=told_count+1 WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND told_at IS NULL`,
      [this.projectId, noticeId, groupId, at]);
  }
  /** The Leader's Session was not ready: told again later, under a new operation. */
  async countToldTry(noticeId: string, groupId: string): Promise<void> {
    await this.pool.query(`UPDATE group_notice_delivery SET told_tries=told_tries+1 WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND told_at IS NULL`, [this.projectId, noticeId, groupId]);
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
  /**
   * What a retry of one group's copy would meet: refused (deliver again), waiting (nothing to do yet), or delivered, with its message's state on
   * the Session it went to and whether it reached the group.
   */
  async copy(noticeId: string, groupId: string): Promise<{ refusal: string | null; deliveredAt: string | null; messageId: string; sessionId: string | null;
    messageState: string | null; messageVersion: number | null; inGroup: boolean; mayBeInGroup: boolean; authorActorId: string; earlier: number } | null> {
    const r = (await this.pool.query(`SELECT d.*, n.author_actor_id, m.state AS message_state, m.version AS message_version,
        EXISTS (SELECT 1 FROM group_notice_relay x JOIN group_outbound o ON o.project_id=x.project_id AND o.outbound_id=x.outbound_id
          WHERE x.project_id=d.project_id AND x.notice_id=d.notice_id AND x.group_id=d.group_id AND o.verdict<>'blocked' AND o.send_state='sent') AS in_group,
        EXISTS (SELECT 1 FROM group_notice_relay x JOIN group_outbound o ON o.project_id=x.project_id AND o.outbound_id=x.outbound_id
          WHERE x.project_id=d.project_id AND x.notice_id=d.notice_id AND x.group_id=d.group_id AND o.verdict<>'blocked' AND o.send_state IN ('sent','pending')) AS may_be_in_group
      FROM group_notice_delivery d JOIN group_notice n ON n.project_id=d.project_id AND n.notice_id=d.notice_id
      LEFT JOIN session_message m ON m.project_id=d.project_id AND m.message_id=d.message_id
      WHERE d.project_id=$1 AND d.notice_id=$2 AND d.group_id=$3`, [this.projectId, noticeId, groupId])).rows[0];
    return r ? { refusal: r.refusal ?? null, deliveredAt: iso(r.posted_at), messageId: r.message_id, sessionId: r.session_id ?? null, messageState: r.message_state ?? null,
      messageVersion: r.message_version == null ? null : Number(r.message_version), inGroup: r.in_group === true, mayBeInGroup: r.may_be_in_group === true, authorActorId: r.author_actor_id,
      earlier: Array.isArray(r.earlier) ? r.earlier.length : 0 } : null;
  }
  /** Deliver again to one group whose delivery was refused: the same message id under a new operation. False: nothing refused there. */
  async retry(noticeId: string, groupId: string): Promise<boolean> {
    return ((await this.pool.query(`UPDATE group_notice_delivery SET refusal=NULL, refused_at=NULL, told_at=NULL, failures=0, attempts=attempts+1
      WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND posted_at IS NULL AND refusal IS NOT NULL`, [this.projectId, noticeId, groupId])).rowCount ?? 0) > 0;
  }
  /**
   * Post a delivered copy again, under a new message id and a new operation, to the group's Session at the time; the earlier copy is kept with
   * where it went and its message's state. False: the copy changed meanwhile (its message id is no longer `fromMessageId`).
   */
  async repost(noticeId: string, groupId: string, fromMessageId: string, newMessageId: string, earlierState: string | null, at: string): Promise<boolean> {
    return ((await this.pool.query(`UPDATE group_notice_delivery SET earlier=earlier || jsonb_build_array(jsonb_build_object('messageId', message_id, 'sessionId', session_id,
        'deliveredAt', posted_at, 'state', $6::text, 'retriedAt', $7::timestamptz)),
        message_id=$5, session_id=NULL, posted_at=NULL, left_unhandled_at=NULL, told_at=NULL, failures=0, attempts=attempts+1
      WHERE project_id=$1 AND notice_id=$2 AND group_id=$3 AND message_id=$4 AND posted_at IS NOT NULL`,
      [this.projectId, noticeId, groupId, fromMessageId, newMessageId, earlierState, at])).rowCount ?? 0) > 0;
  }
  /** A group send that named the notice: recorded when the notice was delivered to that group. Returns whether it was recorded. */
  async recordRelay(noticeId: string, groupId: string, outboundId: string, at: string): Promise<boolean> {
    const r = await this.pool.query(`INSERT INTO group_notice_relay(project_id,notice_id,group_id,outbound_id,recorded_at)
      SELECT $1,$2,$3,$4,$5 WHERE EXISTS (SELECT 1 FROM group_notice_delivery WHERE project_id=$1 AND notice_id=$2 AND group_id=$3) ON CONFLICT DO NOTHING`,
      [this.projectId, noticeId, groupId, outboundId, at]);
    return (r.rowCount ?? 0) > 0;
  }
}
