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
export type TaskOriginNoticeKind = "done" | "awaiting_use" | "used_bad" | "returned" | "cancelled" | "rescheduled";
/** An acceptance observation as the sent-back rule reads it (core's `sendsBack`), with the flow the task's current revision follows. */
export interface JudgedObservation { result: "used" | "failed" | "notUsed"; reviewVerdict: "pass" | "changes" | "reject" | "owner" | null; conditionReview: unknown }
/** One change of a task with an origin, as the notifier found it. */
export interface TaskOriginChange {
  taskId: string; title: string; sessionId: string; groupId: string; groupLabel: string | null; kind: TaskOriginNoticeKind; key: string; at: string;
  /** returned: the reviewer's reason; used_bad: what the user saw; rescheduled: the new due time (null: no due time any more). */
  reason?: string | null; dueAt?: string | null;
}
export interface TaskOriginNotice {
  taskId: string; noticeKey: string; kind: TaskOriginNoticeKind;
  /** The group's Session when the notice was made; it is posted to the group's Session at the time (`currentSessionId`). */
  sessionId: string; groupId: string; text: string; createdAt: string; attempts: number;
  messageId: string | null; postedAt: string | null; refusal: string | null;
}
/** A notice waiting to be posted, with the group's Session now (null: the group is retired or gone) and whether that Session is ready. */
export interface WaitingTaskOriginNotice extends TaskOriginNotice { currentSessionId: string | null; ready: boolean }

const originOf = (r: Row): TaskOrigin => ({ taskId: r.task_id, revision: Number(r.revision), sessionId: r.session_id, groupId: r.group_id, groupLabel: r.label ?? null,
  source: r.source, messageId: r.message_id ?? null, actorId: r.actor_id, reason: r.reason ?? null, recordedAt: iso(r.recorded_at)! });
const noticeOf = (r: Row): TaskOriginNotice => ({ taskId: r.task_id, noticeKey: r.notice_key, kind: r.kind, sessionId: r.session_id, groupId: r.group_id, text: r.text,
  createdAt: iso(r.created_at)!, attempts: Number(r.attempts ?? 0), messageId: r.message_id ?? null, postedAt: iso(r.posted_at), refusal: r.refusal ?? null });
const ORIGIN_SELECT = `SELECT o.*, g.label FROM task_origin o LEFT JOIN message_group g ON g.project_id=o.project_id AND g.group_id=o.group_id`;

export class PgTaskOrigins {
  constructor(private readonly pool: Pool, readonly projectId: string) {}

  /** When the harness started acting on this project; null while it only records (or never acted). */
  async actingSince(): Promise<string | null> {
    return iso((await this.pool.query(`SELECT acting_since FROM group_harness_acting WHERE project_id=$1`, [this.projectId])).rows[0]?.acting_since);
  }
  /** Record the moment the harness acts from (kept when already set), or clear it when it only records: the next act is a new moment. */
  /** Clear the acting moment of every project not in `keep`: an entry disabled, removed or made invalid starts a new moment when it acts again. */
  static async clearActingExcept(pool: Pool, keep: readonly string[]): Promise<number> {
    return (await pool.query(`DELETE FROM group_harness_acting WHERE NOT (project_id = ANY($1::uuid[]))`, [[...keep]])).rowCount ?? 0;
  }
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
  /** The Session a message was sent from: by its own id, or, for a message sent through an agent seat, by the seat message it came from. */
  async senderOf(messageId: string): Promise<string | null> {
    return (await this.pool.query(`SELECT s.sender_session_id FROM session_message_sender s WHERE s.project_id=$1 AND (s.message_id=$2
        OR s.message_id IN (SELECT m.message_id FROM agent_seat_message m WHERE m.project_id=$1 AND m.session_message_id=$2)) LIMIT 1`,
      [this.projectId, messageId])).rows[0]?.sender_session_id ?? null;
  }
  /** The group a message came from (through its sending Session), for the Leader to check before creating a task for it. */
  async groupOfMessage(messageId: string): Promise<{ groupId: string; label: string; sessionId: string } | null> {
    const sessionId = await this.senderOf(messageId);
    const group = sessionId ? await this.groupOfSession(sessionId) : null;
    return group && sessionId ? { ...group, sessionId } : null;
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
      await client.query(`INSERT INTO task_origin_seen(project_id,task_id,state,due_at,observation_sequence,live_use_sequence,handover_at,updated_at)
        SELECT t.project_id, t.task_id, t.state, p.due_at, COALESCE((SELECT max(o.sequence) FROM consumer_observation o WHERE o.project_id=t.project_id AND o.task_id=t.task_id), 0),
          COALESCE((SELECT max(u.sequence) FROM task_live_use u WHERE u.project_id=t.project_id AND u.task_id=t.task_id), 0),
          (SELECT max(h.handed_over_at) FROM task_handover h WHERE h.project_id=t.project_id AND h.task_id=t.task_id), $3
        FROM task t LEFT JOIN task_work_plan p ON p.project_id=t.project_id AND p.task_id=t.task_id WHERE t.project_id=$1 AND t.task_id=$2 ON CONFLICT DO NOTHING`,
        [this.projectId, origin.taskId, origin.at]);
      return originOf((await client.query(`${ORIGIN_SELECT} WHERE o.project_id=$1 AND o.task_id=$2 ORDER BY o.revision DESC LIMIT 1`, [this.projectId, origin.taskId])).rows[0]);
    });
  }

  /**
   * The changes of the tasks with an origin since the notifier last looked: done or stopped; an acceptance that sends the delivery back (by
   * `sendsBack`, core's own rule); for a task complete only once really used, its delivery handed over (once per delivery) and a real use that
   * went badly; a due time changed. Each change made at or after `actingSince` becomes a notice with the text `text` gives (kept once per
   * change); the others, and every change while `actingSince` is null, are only taken in.
   */
  async collect(actingSince: string | null, text: (change: TaskOriginChange) => string, at: string,
    sendsBack: (observation: JudgedObservation, flowName: string | null) => boolean): Promise<TaskOriginNotice[]> {
    return inTransaction(this.pool, async client => {
      const tasks = (await client.query(`SELECT s.task_id, s.state AS seen_state, s.due_at AS seen_due, s.observation_sequence AS seen_seq,
          s.live_use_sequence AS seen_use, s.handover_at AS seen_handover,
          t.state, t.title, r.created_at AS state_at, p.due_at, p.updated_at AS plan_at, tp.completion_boundary, tp.flow_name,
          o.session_id, o.group_id, g.label
        FROM task_origin_seen s
        JOIN task t ON t.project_id=s.project_id AND t.task_id=s.task_id
        JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id
        -- What was agreed is on the last revision that wrote it: starting, a Run and a Delivery each write a revision without it (as getTaskProposal reads it).
        LEFT JOIN LATERAL (SELECT a.completion_boundary, a.flow_name FROM task_proposal a JOIN task_revision ar ON ar.project_id=a.project_id AND ar.task_id=a.task_id AND ar.revision_id=a.task_revision_id
          WHERE a.project_id=t.project_id AND a.task_id=t.task_id ORDER BY ar.version DESC LIMIT 1) tp ON true
        LEFT JOIN task_work_plan p ON p.project_id=t.project_id AND p.task_id=t.task_id
        JOIN LATERAL (SELECT * FROM task_origin x WHERE x.project_id=s.project_id AND x.task_id=s.task_id ORDER BY x.revision DESC LIMIT 1) o ON true
        LEFT JOIN message_group g ON g.project_id=o.project_id AND g.group_id=o.group_id
        WHERE s.project_id=$1 AND (t.state<>s.state OR p.due_at IS DISTINCT FROM s.due_at
          OR EXISTS (SELECT 1 FROM consumer_observation c WHERE c.project_id=s.project_id AND c.task_id=s.task_id AND c.sequence>s.observation_sequence)
          OR EXISTS (SELECT 1 FROM task_live_use u WHERE u.project_id=s.project_id AND u.task_id=s.task_id AND u.sequence>s.live_use_sequence)
          OR EXISTS (SELECT 1 FROM task_handover h WHERE h.project_id=s.project_id AND h.task_id=s.task_id AND (s.handover_at IS NULL OR h.handed_over_at>s.handover_at)))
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
        const observations = (await client.query(`SELECT observation_id, sequence, result, review_verdict, condition_review, reason, created_at FROM consumer_observation
          WHERE project_id=$1 AND task_id=$2 AND sequence>$3 ORDER BY sequence`, [this.projectId, row.task_id, row.seen_seq])).rows;
        for (const observation of observations)
          if (sendsBack({ result: observation.result, reviewVerdict: observation.review_verdict ?? null, conditionReview: observation.condition_review ?? undefined }, row.flow_name ?? null))
            await tell(row, { kind: "returned", key: `returned:${observation.observation_id}`, at: iso(observation.created_at)!, reason: observation.reason });
        // The service's own finding that a delivery is handed over (accepted, every condition checked, its PR on the main line): once per delivery.
        const handovers = (await client.query(`SELECT delivery_id, handed_over_at FROM task_handover WHERE project_id=$1 AND task_id=$2 AND ($3::timestamptz IS NULL OR handed_over_at>$3)
          ORDER BY handed_over_at`, [this.projectId, row.task_id, row.seen_handover])).rows;
        const uses = (await client.query(`SELECT live_use_id, delivery_id, sequence, result, seen, created_at FROM task_live_use WHERE project_id=$1 AND task_id=$2 AND sequence>$3 ORDER BY sequence`,
          [this.projectId, row.task_id, row.seen_use])).rows;
        // A delivery handed over and already used by the time it is seen: only what came later (the use, or done) is told, never "not used yet".
        if (row.completion_boundary === "used" && row.state !== "done")
          for (const handover of handovers) if (!uses.some(use => use.delivery_id === handover.delivery_id))
            await tell(row, { kind: "awaiting_use", key: `awaiting_use:${handover.delivery_id}`, at: iso(handover.handed_over_at)! });
        for (const use of uses) if (use.result === "bad") await tell(row, { kind: "used_bad", key: `used_bad:${use.live_use_id}`, at: iso(use.created_at)!, reason: use.seen });
        if (row.state !== row.seen_state && (row.state === "done" || row.state === "cancelled"))
          await tell(row, { kind: row.state, key: `${row.state}:${iso(row.state_at)}`, at: iso(row.state_at)! });
        if (iso(row.due_at) !== iso(row.seen_due))
          await tell(row, { kind: "rescheduled", key: `rescheduled:${iso(row.due_at) ?? "none"}:${iso(row.plan_at)}`, at: iso(row.plan_at) ?? at, dueAt: iso(row.due_at) });
        await client.query(`UPDATE task_origin_seen SET state=$3, due_at=$4, observation_sequence=GREATEST(observation_sequence,$5), live_use_sequence=GREATEST(live_use_sequence,$6),
          handover_at=GREATEST(handover_at,$7), updated_at=$8 WHERE project_id=$1 AND task_id=$2`,
          [this.projectId, row.task_id, row.state, row.due_at, observations.length ? Number(observations.at(-1).sequence) : Number(row.seen_seq),
            uses.length ? Number(uses.at(-1).sequence) : Number(row.seen_use), handovers.length ? handovers.at(-1).handed_over_at : row.seen_handover, at]);
      }
      return notices;
    });
  }

  /**
   * Notices not posted yet and not refused for good, oldest first, each with the group's Session now and whether it is ready. Those whose
   * Session is not ready come after the others, so that a stopped Session never holds back the notices of the rest.
   */
  async noticesAwaitingPost(limit = 50): Promise<WaitingTaskOriginNotice[]> {
    const r = await this.pool.query(`SELECT n.*, g.session_id AS current_session_id,
        (rs.state='ready' AND rs.native_thread_id IS NOT NULL AND rs.native_session_id IS NOT NULL) AS ready
      FROM task_origin_notice n
      LEFT JOIN message_group g ON g.project_id=n.project_id AND g.group_id=n.group_id AND g.state<>'retired'
      LEFT JOIN runtime_session rs ON rs.project_id=g.project_id AND rs.session_id=g.session_id
      WHERE n.project_id=$1 AND n.posted_at IS NULL AND n.refusal IS NULL
      ORDER BY (g.session_id IS NOT NULL AND rs.state='ready') DESC, n.created_at, n.task_id, n.notice_key LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(row => ({ ...noticeOf(row), currentSessionId: row.current_session_id ?? null, ready: row.ready === true }));
  }
  /** The group's Session refused the post because it was not ready: the next post is a new operation. */
  async countNotReady(taskId: string, noticeKey: string): Promise<void> {
    await this.pool.query(`UPDATE task_origin_notice SET attempts=attempts+1 WHERE project_id=$1 AND task_id=$2 AND notice_key=$3 AND posted_at IS NULL`, [this.projectId, taskId, noticeKey]);
  }
  /** An unexpected error posting this notice: counted on it alone; the fifth gives it up with this reason. Returns whether it was given up. */
  async countFailure(taskId: string, noticeKey: string, reason: string, giveUpAfter = 5): Promise<boolean> {
    const r = await this.pool.query(`UPDATE task_origin_notice SET failures=failures+1, refusal=CASE WHEN failures+1>=$5 THEN $4 ELSE refusal END
      WHERE project_id=$1 AND task_id=$2 AND notice_key=$3 AND posted_at IS NULL AND refusal IS NULL RETURNING refusal`, [this.projectId, taskId, noticeKey, reason.slice(0, 200), giveUpAfter]);
    return r.rows[0]?.refusal != null;
  }
  /** While the harness only records: every notice still waiting is marked never to be posted, now or after it acts again. */
  async dropWaiting(refusal: string): Promise<number> {
    return (await this.pool.query(`UPDATE task_origin_notice SET refusal=$2 WHERE project_id=$1 AND posted_at IS NULL AND refusal IS NULL`, [this.projectId, refusal])).rowCount ?? 0;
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
