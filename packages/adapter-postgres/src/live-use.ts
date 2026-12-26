/** Handovers, live-use plans and records (migration 200). Every table is append-only. */
import type { PoolClient } from "pg";
import type { LiveUsePlan, LiveUseRecord, LiveUseStore, LiveUseWaiting, TaskHandover } from "@evoloop/contracts";

type Row = Record<string, any>;
const iso = (value: Date | string): string => new Date(value).toISOString();

const handoverOf = (r: Row): TaskHandover => ({ projectId: r.project_id, taskId: r.task_id, deliveryId: r.delivery_id,
  taskRevisionId: r.task_revision_id, pullRequest: r.pull_request ?? null, head: r.head ?? null, mainCommit: r.main_commit ?? null,
  handedOverAt: iso(r.handed_over_at) });
const recordOf = (r: Row): LiveUseRecord => ({ projectId: r.project_id, id: r.live_use_id, taskId: r.task_id,
  taskRevisionId: r.task_revision_id, deliveryId: r.delivery_id, actorId: r.actor_id, usedAt: iso(r.used_at), where: r.used_where,
  seen: r.seen, result: r.result, createdAt: iso(r.created_at) });

export class PgLiveUse implements LiveUseStore {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async getLiveUsePlan(taskId: string): Promise<(LiveUsePlan & { version: number }) | null> {
    const r = (await this.client.query(`SELECT version,by_actor_id,due_at,used_where FROM task_live_use_plan
      WHERE project_id=$1 AND task_id=$2 ORDER BY version DESC LIMIT 1`, [this.projectId, taskId])).rows[0];
    return r ? { version: r.version, by: r.by_actor_id, dueAt: iso(r.due_at), where: r.used_where } : null;
  }
  async appendLiveUsePlan(entry: Parameters<LiveUseStore["appendLiveUsePlan"]>[0]): Promise<void> {
    await this.client.query(`INSERT INTO task_live_use_plan(project_id,task_id,version,by_actor_id,due_at,used_where,actor_id,reason,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [this.projectId, entry.taskId, entry.version, entry.by, entry.dueAt, entry.where, entry.actorId, entry.reason, entry.createdAt]);
  }
  async handoverInForce(taskId: string): Promise<TaskHandover | null> {
    const r = (await this.client.query(`SELECT * FROM task_handover
      WHERE project_id=$1 AND delivery_id=task_handed_over_delivery($1,$2)`, [this.projectId, taskId])).rows[0];
    return r ? handoverOf(r) : null;
  }
  async getHandover(deliveryId: string): Promise<TaskHandover | null> {
    const r = (await this.client.query("SELECT * FROM task_handover WHERE project_id=$1 AND delivery_id=$2",
      [this.projectId, deliveryId])).rows[0];
    return r ? handoverOf(r) : null;
  }
  async insertHandover(value: TaskHandover): Promise<void> {
    await this.client.query(`INSERT INTO task_handover(project_id,task_id,delivery_id,task_revision_id,pull_request,head,main_commit,handed_over_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [this.projectId, value.taskId, value.deliveryId, value.taskRevisionId,
      value.pullRequest, value.head, value.mainCommit, value.handedOverAt]);
  }
  async listLiveUses(taskId: string): Promise<LiveUseRecord[]> {
    return (await this.client.query("SELECT * FROM task_live_use WHERE project_id=$1 AND task_id=$2 ORDER BY sequence LIMIT 200",
      [this.projectId, taskId])).rows.map(recordOf);
  }
  async insertLiveUse(value: LiveUseRecord): Promise<void> {
    await this.client.query(`INSERT INTO task_live_use(project_id,live_use_id,task_id,task_revision_id,delivery_id,actor_id,used_at,used_where,seen,result,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [this.projectId, value.id, value.taskId, value.taskRevisionId, value.deliveryId,
      value.actorId, value.usedAt, value.where, value.seen, value.result, value.createdAt]);
  }
  async waiting(limit: number): Promise<LiveUseWaiting[]> {
    return (await this.client.query(`SELECT t.task_id,t.title,h.delivery_id,h.handed_over_at,p.version,p.by_actor_id,p.due_at,p.used_where
      FROM task t
      JOIN task_handover h ON h.project_id=t.project_id AND h.delivery_id=task_handed_over_delivery(t.project_id,t.task_id)
      LEFT JOIN LATERAL (SELECT version,by_actor_id,due_at,used_where FROM task_live_use_plan
        WHERE project_id=t.project_id AND task_id=t.task_id ORDER BY version DESC LIMIT 1) p ON true
      WHERE t.project_id=$1 AND t.state='in_progress'
        AND NOT EXISTS(SELECT 1 FROM task_live_use u WHERE u.project_id=t.project_id AND u.delivery_id=h.delivery_id AND u.result='good')
      ORDER BY p.due_at NULLS LAST,h.handed_over_at,t.task_id LIMIT $2`, [this.projectId, limit])).rows.map(r => ({
        taskId: r.task_id, title: r.title, deliveryId: r.delivery_id, handedOverAt: iso(r.handed_over_at),
        plan: r.by_actor_id ? { by: r.by_actor_id, dueAt: iso(r.due_at), where: r.used_where } : null,
        planVersion: r.version ?? null }));
  }
  async handoverCandidates(limit: number, after: string | null): Promise<string[]> {
    return (await this.client.query(`SELECT t.task_id FROM task t
      JOIN LATERAL (SELECT p.completion_boundary FROM task_proposal p JOIN task_revision r
          ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
        WHERE p.project_id=t.project_id AND p.task_id=t.task_id ORDER BY r.version DESC LIMIT 1) p ON p.completion_boundary='used'
      JOIN LATERAL (SELECT d.delivery_id,d.task_revision_id,d.technical_result FROM delivery d JOIN task_revision r
          ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id
        WHERE d.project_id=t.project_id AND d.task_id=t.task_id ORDER BY r.version DESC,d.created_at DESC,d.delivery_id DESC LIMIT 1) d
        ON d.task_revision_id=t.current_revision_id AND d.technical_result='passed'
      WHERE t.project_id=$1 AND t.state='in_progress' AND ($2::uuid IS NULL OR t.task_id>$2::uuid)
        AND NOT EXISTS(SELECT 1 FROM task_handover h WHERE h.project_id=t.project_id AND h.delivery_id=d.delivery_id)
      ORDER BY t.task_id LIMIT $3`, [this.projectId, after, limit])).rows.map(r => r.task_id as string);
  }
  async onTrial(method: string, except: string, waiting: boolean): Promise<{ taskId: string; title: string; started: boolean } | null> {
    const r = (await this.client.query(`SELECT t.task_id,t.title,t.state='in_progress' AS started FROM task t
      JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id AND r.method=$2
      WHERE t.project_id=$1 AND t.task_id<>$3 AND (
        t.state='in_progress' AND NOT EXISTS(SELECT 1 FROM task_live_use u WHERE u.project_id=t.project_id AND u.result='good'
          AND u.delivery_id=task_handed_over_delivery(t.project_id,t.task_id))
        OR $4 AND t.state='todo' AND EXISTS(SELECT 1 FROM session_line_entry e WHERE e.project_id=t.project_id AND e.task_id=t.task_id
          AND e.state IN ('queued','suspended','starting')))
      ORDER BY started DESC,t.task_id LIMIT 1`, [this.projectId, method, except, waiting])).rows[0];
    return r ? { taskId: r.task_id, title: r.title, started: r.started } : null;
  }
  async acceptanceRelaysUsed(taskId: string, deliveryId: string): Promise<boolean> {
    // The same question `guard_acceptance_relay_closure` (migration 070) asks of a closure row.
    return !(await this.client.query(`WITH active AS (SELECT * FROM task_acceptance_relay a
        WHERE a.project_id=$1 AND a.task_id=$2 AND a.delivery_id=$3 AND a.state NOT IN ('superseded','released'))
      SELECT 1 FROM active a WHERE a.stage=CASE WHEN EXISTS(SELECT 1 FROM active WHERE stage='formal') THEN 'formal' ELSE a.stage END
        AND NOT EXISTS(SELECT 1 FROM task_acceptance_observation_link l
          JOIN consumer_observation o ON o.project_id=l.project_id AND o.observation_id=l.observation_id
          WHERE l.project_id=a.project_id AND l.relay_id=a.relay_id AND o.result='used'
            AND o.delivery_id=a.delivery_id AND o.observer=a.recipient_actor_id) LIMIT 1`,
      [this.projectId, taskId, deliveryId])).rowCount;
  }
}
