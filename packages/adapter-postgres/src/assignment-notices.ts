import type { Pool, PoolClient } from "pg";
import type { AssignmentNotice } from "@evoloop/contracts/session-assignments";

/**
 * An assignment notice is the Session message a `task.assignment.set` wrote under its own operation id, so the journal entry of
 * that id says what the message is. `alias` names the session_message row in the caller's query.
 */
export const isAssignmentNoticeSql = (alias: string): string => `EXISTS(SELECT 1 FROM operation_journal notice_op
  WHERE notice_op.project_id=${alias}.project_id AND notice_op.operation_id=${alias}.operation_id
    AND notice_op.command_type='task.assignment.set')`;

/** Why a withdrawn notice was not sent; saved on the message. */
export const NOTICE_WITHDRAWN_ASSIGNMENT = "ASSIGNMENT_NOTICE_STALE: 分派已经变了，这条分派通知没送到，已作废";
export const NOTICE_WITHDRAWN_TASK = "ASSIGNMENT_NOTICE_STALE: 任务改了，这条分派通知没送到，已作废";

/**
 * Withdraw the Task's assignment notices that are still queued; a notice already being handled is left alone.
 * `keepRetryingFor`: the new assignment is this Session's acceptance, so a notice that was read in a Turn the provider then
 * refused (it waits with retry_at to be sent again) stays: nobody else would wake the Session to go on.
 * Without it the retry_at column is not named, so this also runs on a schema from before that column existed.
 * The version moves by one and updated_at never goes back, as the message trigger requires.
 */
export async function cancelAssignmentNotices(client: PoolClient, projectId: string, taskId: string, reason: string,
  now: string, keepRetryingFor?: string): Promise<number> {
  const values: unknown[] = [projectId, taskId, reason, now];
  if (keepRetryingFor) values.push(keepRetryingFor);
  const result = await client.query(`UPDATE session_message m SET state='cancelled',blocked_reason=$3,version=m.version+1,
      updated_at=GREATEST(m.updated_at,$4::timestamptz)
    WHERE m.project_id=$1 AND m.context_task_id=$2 AND m.target_kind='owned' AND m.state='queued'
      AND ${isAssignmentNoticeSql("m")}${keepRetryingFor ? " AND NOT (m.session_id=$5 AND m.retry_at IS NOT NULL)" : ""}`, values);
  return result.rowCount ?? 0;
}

/** The words a queued message put into a running Turn is cancelled with (see direct-input.ts): the Session did get it. */
const PUT_INTO_A_TURN = "INTERJECTED:";
const STILL_WAITING = "还在排队";

/**
 * Whether whoever each Task is assigned to was told of it, from what is on record: the assignment, the Task's Runs and Deliveries, its
 * entry in a Session line and the message that asks. Every Task of a page in one query. Released assignments are left out.
 *
 * `changed`: the Task was revised after it was assigned. A Run and a Delivery write a revision of their own and leave a confirmed
 * assignment on the one before (runtime/reserve.ts, workflow.ts `delivery.record`); that is the work going on, not a change of it.
 * In a Session line nothing is to be assigned again by hand (it is refused), so there the line speaks first.
 */
export async function readAssignmentNotices(db: Pick<Pool | PoolClient, "query">, projectId: string, taskIds: string[]): Promise<Map<string, AssignmentNotice>> {
  const notices = new Map<string, AssignmentNotice>();
  if (!taskIds.length) return notices;
  const written = (table: "runtime_run" | "delivery") => `EXISTS(SELECT 1 FROM ${table} w
      WHERE w.project_id=t.project_id AND w.task_id=t.task_id AND w.task_revision_id=t.current_revision_id)`;
  const rows = (await db.query(`SELECT a.task_id,a.state,a.target_kind,a.recipient_actor_id,a.actor_id,
      t.state NOT IN ('done','cancelled') AND a.task_revision_id<>t.current_revision_id AND NOT ${written("runtime_run")} AND NOT ${written("delivery")} AS changed,
      a.target_kind='owned' AND EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=a.project_id AND r.task_id=a.task_id
        AND r.session_id=a.target_id AND r.created_at>=a.updated_at) AS run,
      EXISTS(SELECT 1 FROM resident_queue_entry e WHERE e.project_id=a.project_id AND e.task_id=a.task_id AND e.state IN ('queued','held','claimed')) AS resident,
      line.entry_id IS NOT NULL AS in_line,m.message_id,m.state AS message_state,m.blocked_reason
    FROM task_session_assignment a JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id
    LEFT JOIN session_line_entry line ON line.project_id=a.project_id AND line.task_id=a.task_id AND line.state IN ('queued','suspended','starting')
    LEFT JOIN LATERAL (
      SELECT q.message_id,q.state,q.blocked_reason FROM session_message q WHERE q.project_id=a.project_id AND q.message_id=line.message_id
      UNION ALL
      SELECT n.message_id,n.state,n.blocked_reason FROM session_message n
        JOIN operation_journal j ON j.project_id=n.project_id AND j.operation_id=n.operation_id
        WHERE line.entry_id IS NULL AND n.project_id=a.project_id AND n.target_kind='owned' AND n.session_id=a.target_id
          AND n.context_task_id=a.task_id AND n.created_at>=a.updated_at
          AND j.command_type='task.assignment.set' AND (j.result->>'version')::int=a.version
      LIMIT 1) m ON true
    WHERE a.project_id=$1 AND a.task_id=ANY($2::uuid[]) AND a.state<>'released' AND NOT (a.state='assigned' AND t.state IN ('done','cancelled'))`,
  [projectId, taskIds])).rows;
  for (const row of rows) {
    const by = row.in_line ? "line" : row.message_id ? "message" : null, messageId: string | null = row.message_id ?? null;
    const none = (reason: string): AssignmentNotice => ({ state: "none", by, messageId, reason });
    const putIn = row.message_state === "cancelled" && String(row.blocked_reason ?? "").startsWith(PUT_INTO_A_TURN);
    notices.set(row.task_id,
      row.changed && !row.in_line ? { ...none("任务改过，要重新派"), by: null, messageId: null }
      : row.state === "accepted" && !row.changed ? { state: "confirmed", by: null, messageId: null, reason: null }
      : row.run && !row.changed ? { state: "delivered", by: "run", messageId: null, reason: null }
      : putIn || ["processing", "replied", "completed_without_reply"].includes(row.message_state) ? { state: "delivered", by, messageId, reason: null }
      : row.message_state === "cancelled" ? none(row.blocked_reason ?? "通知被取消")
      : row.message_state ? { state: "undelivered", by, messageId, reason: row.blocked_reason ?? STILL_WAITING }
      : none(row.in_line ? "排在队伍里，轮到时会通知" : row.resident ? "在常驻队列里排着" : row.target_kind !== "owned" ? "接手方在外部"
        : !row.recipient_actor_id ? "没写接手人" : row.recipient_actor_id === row.actor_id ? "派给自己" : "没有自动通知的记录"));
  }
  return notices;
}
