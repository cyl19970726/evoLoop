import type { Pool } from "pg";
import { readLeaderWorkTask } from "./work-index.js";

export interface CloseReadyCandidate { taskId: string; taskRevisionId: string; deliveryId: string }

/**
 * Open Tasks that look closable and were not announced yet: the newest Delivery is on the current revision and passed, its newest observation is `used` and
 * at least `quietMinutes` old (the Leader was told about that observation and has had time to close), no Run is unsettled, and every effective acceptance
 * arrangement has its linked use (what the closure trigger asks). The close rule itself decides; this only narrows what it is asked about.
 * At most `limit` of them, in Task order after `after`: a Task the close rule refuses stays a candidate, so the caller goes round instead of starting over.
 */
export async function closeReadyCandidates(pool: Pool, projectId: string, quietMinutes: number,
  after: string | null = null, limit = 20): Promise<CloseReadyCandidate[]> {
  return (await pool.query(`SELECT t.task_id,t.current_revision_id,d.delivery_id FROM task t
    JOIN LATERAL (SELECT x.delivery_id,x.task_revision_id,x.technical_result FROM delivery x JOIN task_revision r
        ON r.project_id=x.project_id AND r.task_id=x.task_id AND r.revision_id=x.task_revision_id
      WHERE x.project_id=t.project_id AND x.task_id=t.task_id ORDER BY r.version DESC,x.created_at DESC,x.delivery_id DESC LIMIT 1) d
      ON d.task_revision_id=t.current_revision_id AND d.technical_result='passed'
    JOIN LATERAL (SELECT o.result,o.created_at FROM consumer_observation o WHERE o.project_id=t.project_id AND o.delivery_id=d.delivery_id
      ORDER BY o.sequence DESC LIMIT 1) o ON o.result='used' AND o.created_at<=now()-make_interval(mins=>$2)
    WHERE t.project_id=$1 AND t.state='in_progress' AND ($3::uuid IS NULL OR t.task_id>$3::uuid)
      AND NOT EXISTS (SELECT 1 FROM leader_result_notice n WHERE n.project_id=t.project_id AND n.kind='close_ready' AND n.source_event_id=d.delivery_id)
      AND NOT EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=t.project_id AND r.task_id=t.task_id AND r.state IN ('requested','dispatching','running','unknown'))
      AND NOT EXISTS (SELECT 1 FROM task_acceptance_relay a WHERE a.project_id=t.project_id AND a.task_id=t.task_id AND a.delivery_id=d.delivery_id
        AND a.state NOT IN ('superseded','released') AND NOT EXISTS (SELECT 1 FROM task_acceptance_observation_link l
          JOIN consumer_observation u ON u.project_id=l.project_id AND u.observation_id=l.observation_id
          WHERE l.project_id=a.project_id AND l.relay_id=a.relay_id AND u.result='used' AND u.delivery_id=a.delivery_id AND u.observer=a.recipient_actor_id))
    ORDER BY t.task_id LIMIT $4`, [projectId, quietMinutes, after, limit])).rows
    .map(row => ({ taskId: row.task_id, taskRevisionId: row.current_revision_id, deliveryId: row.delivery_id }));
}

/** The work index says only closing is left: not a release (a Task without a declared boundary) and not another open Task the Leader wrote down. */
export async function onlyClosingLeft(pool: Pool, projectId: string, taskId: string): Promise<boolean> {
  return (await readLeaderWorkTask(pool, projectId, taskId))?.phase === "awaiting_close";
}

/** One notice per Delivery; only while the Task is still open on the revision that was judged. */
export async function recordCloseReady(pool: Pool, projectId: string, item: CloseReadyCandidate): Promise<void> {
  await pool.query(`SELECT enqueue_leader_result_notice(project_id,'close_ready',$4::uuid,task_id,current_revision_id,NULL,NULL,'close-ready:'||$4::uuid,now())
    FROM task WHERE project_id=$1 AND task_id=$2 AND current_revision_id=$3 AND state='in_progress'`, [projectId, item.taskId, item.taskRevisionId, item.deliveryId]);
}
