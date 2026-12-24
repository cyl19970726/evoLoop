// The group that raised a task (docs/architecture/group-assistant-harness.md §5.7, migration 204): which group assistant Session raised it, and
// the notices that tell that Session when the task is done, stopped, sent back or rescheduled. Also the moment the harness started acting on a
// project, which bounds what it acts on.
import type { Pool, PoolClient } from "pg";

type Row = Record<string, any>;
const iso = (value: unknown): string | null => value instanceof Date ? value.toISOString() : typeof value === "string" ? new Date(value).toISOString() : null;
async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query("BEGIN"); const result = await work(client); await client.query("COMMIT"); return result; }
  catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
  finally { client.release(); }
}

export type TaskOriginSource = "caller" | "message" | "set";
export interface TaskOrigin {
  taskId: string; revision: number; sessionId: string; groupId: string; groupLabel: string | null; source: TaskOriginSource; messageId: string | null;
  actorId: string; reason: string | null; recordedAt: string;
}
export type TaskOriginNoticeKind = "done" | "awaiting_use" | "returned" | "cancelled" | "rescheduled";
/** One change of a task with an origin, as the notifier found it. */
export interface TaskOriginChange {
  taskId: string; title: string; sessionId: string; groupId: string; groupLabel: string | null; kind: TaskOriginNoticeKind; key: string; at: string;
  /** returned: the reviewer's reason; rescheduled: the new due time (null: no due time any more). */
  reason?: string | null; dueAt?: string | null;
}
export interface TaskOriginNotice {
  taskId: string; noticeKey: string; kind: TaskOriginNoticeKind; sessionId: string; groupId: string; text: string; createdAt: string;
  messageId: string | null; postedAt: string | null; refusal: string | null;
}

const originOf = (r: Row): TaskOrigin => ({ taskId: r.task_id, revision: Number(r.revision), sessionId: r.session_id, groupId: r.group_id, groupLabel: r.label ?? null,
  source: r.source, messageId: r.message_id ?? null, actorId: r.actor_id, reason: r.reason ?? null, recordedAt: iso(r.recorded_at)! });
const noticeOf = (r: Row): TaskOriginNotice => ({ taskId: r.task_id, noticeKey: r.notice_key, kind: r.kind, sessionId: r.session_id, groupId: r.group_id, text: r.text,
  createdAt: iso(r.created_at)!, messageId: r.message_id ?? null, postedAt: iso(r.posted_at), refusal: r.refusal ?? null });
const ORIGIN_SELECT = `SELECT o.*, g.label FROM task_origin o LEFT JOIN message_group g ON g.project_id=o.project_id AND g.group_id=o.group_id`;
const RETURNED_VERDICTS = new Set(["changes", "reject", "owner"]);

export class PgTaskOrigins {
  constructor(private readonly pool: Pool, readonly projectId: string) {}

  /** When the harness started acting on this project; null while it only records (or never acted). */
  async actingSince(): Promise<string | null> {
    return iso((await this.pool.query(`SELECT acting_since FROM group_harness_acting WHERE project_id=$1`, [this.projectId])).rows[0]?.acting_since);
  }
  /** Record the moment the harness acts from (kept when already set), or clear it when it only records: the next act is a new moment. */
  async setActing(since: string | null): Promise<string | null> {
    if (since === null) { await this.pool.query(`DELETE FROM group_harness_acting WHERE project_id=$1`, [this.projectId]); return null; }
    await this.pool.query(`INSERT INTO group_harness_acting(project_id,acting_since) VALUES($1,$2) ON CONFLICT DO NOTHING`, [this.projectId, since]);
    return this.actingSince();
  }

  /** The project's Session whose native (Codex) thread this is. */
  async sessionByThread(threadId: string): Promise<string | null> {
    return (await this.pool.query(`SELECT session_id FROM runtime_session WHERE project_id=$1 AND native_thread_id=$2`, [this.projectId, threadId])).rows[0]?.session_id ?? null;
  }
  /** Whether the Session belongs to this project. */
  async hasSession(sessionId: string): Promise<boolean> {
    return ((await this.pool.query(`SELECT 1 FROM runtime_session WHERE project_id=$1 AND session_id=$2`, [this.projectId, sessionId])).rowCount ?? 0) > 0;
  }
  /** The group (not retired) whose assistant this Session is. */
  async groupOfSession(sessionId: string): Promise<{ groupId: string; label: string } | null> {
    const r = await this.pool.query(`SELECT group_id, label FROM message_group WHERE project_id=$1 AND session_id=$2 AND state<>'retired'`, [this.projectId, sessionId]);
    return r.rows[0] ? { groupId: r.rows[0].group_id, label: r.rows[0].label } : null;
  }
  /** Remember the Session a message was sent from; the first record stands. */
  async recordSender(messageId: string, sessionId: string, at: string): Promise<void> {
    await this.pool.query(`INSERT INTO session_message_sender(project_id,message_id,sender_session_id,recorded_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [this.projectId, messageId, sessionId, at]);
  }
  async senderOf(messageId: string): Promise<string | null> {
    return (await this.pool.query(`SELECT sender_session_id FROM session_message_sender WHERE project_id=$1 AND message_id=$2`, [this.projectId, messageId])).rows[0]?.sender_session_id ?? null;
  }

  /** The task's current origin (its latest revision). */
  async origin(taskId: string): Promise<TaskOrigin | null> {
    const r = await this.pool.query(`${ORIGIN_SELECT} WHERE o.project_id=$1 AND o.task_id=$2 ORDER BY o.revision DESC LIMIT 1`, [this.projectId, taskId]);
    return r.rows[0] ? originOf(r.rows[0]) : null;
  }
  /** Every record of the task's origin, newest first. */
  async history(taskId: string): Promise<TaskOrigin[]> {
    return (await this.pool.query(`${ORIGIN_SELECT} WHERE o.project_id=$1 AND o.task_id=$2 ORDER BY o.revision DESC`, [this.projectId, taskId])).rows.map(originOf);
  }
  /**
   * Record where a task came from. `firstOnly`: only when it has no origin yet (a task created with its caller's Session; a replayed create
   * changes nothing). Otherwise a new revision that replaces the current one, the earlier ones kept. The notifier starts from the task as it is
   * now: nothing that happened before is told.
   */
  async recordOrigin(origin: { taskId: string; sessionId: string; groupId: string; source: TaskOriginSource; messageId?: string | null; actorId: string;
    reason?: string | null; at: string }, options: { firstOnly?: boolean } = {}): Promise<TaskOrigin> {
    return inTransaction(this.pool, async client => {
      await client.query(`SELECT 1 FROM task WHERE project_id=$1 AND task_id=$2 FOR UPDATE`, [this.projectId, origin.taskId]);
      const current = (await client.query(`${ORIGIN_SELECT} WHERE o.project_id=$1 AND o.task_id=$2 ORDER BY o.revision DESC LIMIT 1`, [this.projectId, origin.taskId])).rows[0];
      if (current && options.firstOnly) return originOf(current);
      if (current && current.session_id === origin.sessionId && current.group_id === origin.groupId && current.source === origin.source
        && (current.message_id ?? null) === (origin.messageId ?? null)) return originOf(current);
      await client.query(`INSERT INTO task_origin(project_id,task_id,revision,session_id,group_id,source,message_id,actor_id,reason,recorded_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [this.projectId, origin.taskId, (current ? Number(current.revision) : 0) + 1, origin.sessionId, origin.groupId,
        origin.source, origin.messageId ?? null, origin.actorId.slice(0, 200), origin.reason?.trim().slice(0, 500) || null, origin.at]);
      await client.query(`INSERT INTO task_origin_seen(project_id,task_id,state,due_at,observation_sequence,updated_at)
        SELECT t.project_id, t.task_id, t.state, p.due_at, COALESCE((SELECT max(o.sequence) FROM consumer_observation o WHERE o.project_id=t.project_id AND o.task_id=t.task_id), 0), $3
        FROM task t LEFT JOIN task_work_plan p ON p.project_id=t.project_id AND p.task_id=t.task_id WHERE t.project_id=$1 AND t.task_id=$2 ON CONFLICT DO NOTHING`,
        [this.projectId, origin.taskId, origin.at]);
      return originOf((await client.query(`${ORIGIN_SELECT} WHERE o.project_id=$1 AND o.task_id=$2 ORDER BY o.revision DESC LIMIT 1`, [this.projectId, origin.taskId])).rows[0]);
    });
  }

  /**
   * The changes of the tasks with an origin since the notifier last looked: done or stopped, an acceptance sent back (or, for a task that is
   * complete only once really used, passed and waiting to be used), a due time changed. Each change made at or after `actingSince` becomes a
   * notice with the text `text` gives (kept once per change); the others, and every change while `actingSince` is null, are only taken in.
   */
  async collect(actingSince: string | null, text: (change: TaskOriginChange) => string, at: string): Promise<TaskOriginNotice[]> {
    return inTransaction(this.pool, async client => {
      const tasks = (await client.query(`SELECT s.task_id, s.state AS seen_state, s.due_at AS seen_due, s.observation_sequence AS seen_seq,
          t.state, t.title, r.created_at AS state_at, p.due_at, p.updated_at AS plan_at, tp.completion_boundary,
          o.session_id, o.group_id, g.label
        FROM task_origin_seen s
        JOIN task t ON t.project_id=s.project_id AND t.task_id=s.task_id
        JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id
        LEFT JOIN task_proposal tp ON tp.project_id=t.project_id AND tp.task_id=t.task_id AND tp.task_revision_id=t.current_revision_id
        LEFT JOIN task_work_plan p ON p.project_id=t.project_id AND p.task_id=t.task_id
        JOIN LATERAL (SELECT * FROM task_origin x WHERE x.project_id=s.project_id AND x.task_id=s.task_id ORDER BY x.revision DESC LIMIT 1) o ON true
        LEFT JOIN message_group g ON g.project_id=o.project_id AND g.group_id=o.group_id
        WHERE s.project_id=$1 AND (t.state<>s.state OR p.due_at IS DISTINCT FROM s.due_at
          OR EXISTS (SELECT 1 FROM consumer_observation c WHERE c.project_id=s.project_id AND c.task_id=s.task_id AND c.sequence>s.observation_sequence))
        ORDER BY s.task_id FOR UPDATE OF s`, [this.projectId])).rows;
      const notices: TaskOriginNotice[] = [];
      const acting = actingSince === null ? null : Date.parse(actingSince);
      const tell = async (row: Row, change: Omit<TaskOriginChange, "taskId" | "title" | "sessionId" | "groupId" | "groupLabel">) => {
        if (acting === null || Date.parse(change.at) < acting) return;
        const full: TaskOriginChange = { taskId: row.task_id, title: row.title, sessionId: row.session_id, groupId: row.group_id, groupLabel: row.label ?? null, ...change };
        const r = await client.query(`INSERT INTO task_origin_notice(project_id,task_id,notice_key,kind,session_id,group_id,text,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING *`,
          [this.projectId, row.task_id, change.key.slice(0, 200), change.kind, row.session_id, row.group_id, text(full).slice(0, 2000), at]);
        if (r.rows[0]) notices.push(noticeOf(r.rows[0]));
      };
      for (const row of tasks) {
        const observations = (await client.query(`SELECT observation_id, sequence, result, review_verdict, reason, created_at FROM consumer_observation
          WHERE project_id=$1 AND task_id=$2 AND sequence>$3 ORDER BY sequence`, [this.projectId, row.task_id, row.seen_seq])).rows;
        for (const observation of observations) {
          const returned = observation.result === "failed" || observation.result === "notUsed" || RETURNED_VERDICTS.has(observation.review_verdict);
          if (returned) await tell(row, { kind: "returned", key: `returned:${observation.observation_id}`, at: iso(observation.created_at)!, reason: observation.reason });
          else if (row.completion_boundary === "used" && row.state !== "done")
            await tell(row, { kind: "awaiting_use", key: `awaiting_use:${observation.observation_id}`, at: iso(observation.created_at)! });
        }
        if (row.state !== row.seen_state && (row.state === "done" || row.state === "cancelled"))
          await tell(row, { kind: row.state, key: `${row.state}:${iso(row.state_at)}`, at: iso(row.state_at)! });
        if (iso(row.due_at) !== iso(row.seen_due))
          await tell(row, { kind: "rescheduled", key: `rescheduled:${iso(row.due_at) ?? "none"}:${iso(row.plan_at)}`, at: iso(row.plan_at) ?? at, dueAt: iso(row.due_at) });
        await client.query(`UPDATE task_origin_seen SET state=$3, due_at=$4, observation_sequence=GREATEST(observation_sequence,$5), updated_at=$6 WHERE project_id=$1 AND task_id=$2`,
          [this.projectId, row.task_id, row.state, row.due_at, observations.length ? Number(observations.at(-1).sequence) : Number(row.seen_seq), at]);
      }
      return notices;
    });
  }

  /** Notices not posted yet and not refused for good, oldest first. */
  async noticesAwaitingPost(limit = 50): Promise<TaskOriginNotice[]> {
    return (await this.pool.query(`SELECT * FROM task_origin_notice WHERE project_id=$1 AND posted_at IS NULL AND refusal IS NULL ORDER BY created_at, task_id, notice_key LIMIT $2`,
      [this.projectId, limit])).rows.map(noticeOf);
  }
  async markNoticePost(taskId: string, noticeKey: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void> {
    if ("messageId" in result) await this.pool.query(`UPDATE task_origin_notice SET message_id=$4, posted_at=$5 WHERE project_id=$1 AND task_id=$2 AND notice_key=$3 AND posted_at IS NULL`,
      [this.projectId, taskId, noticeKey, result.messageId, result.at]);
    else await this.pool.query(`UPDATE task_origin_notice SET refusal=$4 WHERE project_id=$1 AND task_id=$2 AND notice_key=$3 AND posted_at IS NULL AND refusal IS NULL`,
      [this.projectId, taskId, noticeKey, result.refusal.slice(0, 200)]);
  }
  /** The notices of one task, newest first. */
  async notices(taskId: string): Promise<TaskOriginNotice[]> {
    return (await this.pool.query(`SELECT * FROM task_origin_notice WHERE project_id=$1 AND task_id=$2 ORDER BY created_at DESC, notice_key`, [this.projectId, taskId])).rows.map(noticeOf);
  }
}
