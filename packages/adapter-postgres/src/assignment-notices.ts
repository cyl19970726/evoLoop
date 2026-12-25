import type { PoolClient } from "pg";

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
