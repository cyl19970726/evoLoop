/** Handovers, live-use plans and records (migration 200). Every table is append-only. */
import type { PoolClient } from "pg";
import type { LiveUsePlan, LiveUseRecord, LiveUseStore, LiveUseWaiting, OpenImprovement, TaskHandover } from "@evoloop/contracts";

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
  async onTrial(method: string): Promise<{ taskId: string; title: string; content: string; started: boolean }[]> {
    return (await this.client.query(`SELECT t.task_id,t.title,b.body,t.state='in_progress' AS started FROM task t
      JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id AND r.method=$2
      JOIN document_revision b ON b.project_id=r.project_id AND b.document_id=r.content_document_id AND b.revision_id=r.content_revision_id
      WHERE t.project_id=$1 AND (
        t.state='in_progress' AND NOT EXISTS(SELECT 1 FROM task_live_use u WHERE u.project_id=t.project_id AND u.result='good'
          AND u.delivery_id=task_handed_over_delivery(t.project_id,t.task_id))
        OR t.state='todo' AND EXISTS(SELECT 1 FROM session_line_entry e WHERE e.project_id=t.project_id AND e.task_id=t.task_id
          AND e.state IN ('queued','suspended','starting')))
      ORDER BY started DESC,t.task_id`, [this.projectId, method])).rows.map(r => ({ taskId: r.task_id, title: r.title, content: r.body, started: r.started }));
  }
  async improvements(method: string): Promise<Awaited<ReturnType<LiveUseStore["improvements"]>>> {
    const open = (await this.client.query(`SELECT t.task_id,first.created_at,line.entries,line.left_at,d.delivery_id,d.created_at AS delivered_at,bad.live_use_id AS bad_id,bad.created_at AS bad_at,
        EXISTS(SELECT 1 FROM task_live_use u WHERE u.project_id=t.project_id AND u.delivery_id=d.delivery_id AND u.result='good') AS good,
        CASE WHEN d.delivery_id=task_handed_over_delivery(t.project_id,t.task_id) THEN 'handed_over'
          WHEN t.state='in_progress' AND d.task_revision_id=t.current_revision_id AND d.technical_result='passed'
            AND NOT task_delivery_sent_back(t.project_id,d.delivery_id) THEN 'handed_in' ELSE 'none' END AS now
      FROM task t
      JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id AND r.method=$2
      JOIN LATERAL (SELECT min(created_at) AS created_at FROM task_revision WHERE project_id=t.project_id AND task_id=t.task_id) first ON true
      JOIN LATERAL (SELECT count(*)::int AS entries,max(updated_at) FILTER (WHERE state='withdrawn') AS left_at FROM session_line_entry
        WHERE project_id=t.project_id AND task_id=t.task_id) line ON true
      LEFT JOIN LATERAL (SELECT d.delivery_id,d.task_revision_id,d.technical_result,d.created_at FROM delivery d
        JOIN task_revision v ON v.project_id=d.project_id AND v.task_id=d.task_id AND v.revision_id=d.task_revision_id
        WHERE d.project_id=t.project_id AND d.task_id=t.task_id ORDER BY v.version DESC,d.created_at DESC,d.delivery_id DESC LIMIT 1) d ON true
      LEFT JOIN LATERAL (SELECT live_use_id,created_at FROM task_live_use
        WHERE project_id=t.project_id AND delivery_id=d.delivery_id AND result='bad' ORDER BY sequence LIMIT 1) bad ON true
      WHERE t.project_id=$1 AND t.state IN ('todo','in_progress') ORDER BY first.created_at,t.task_id LIMIT 200`, [this.projectId, method])).rows;
    // The place is given up by the first good record, or by a cancellation after somebody had started: then it is the place it had when it was last started,
    // for it may have been put back and written anew since. Closing it later changes nothing.
    const freed = open.length ? (await this.client.query(`SELECT ended.task_id,ended.at,b.body,
        (SELECT v.spec->'members' FROM team_revision v WHERE v.project_id=$1 AND v.at<=ended.at ORDER BY v.version DESC LIMIT 1) AS members FROM (
        SELECT u.task_id,u.task_revision_id AS revision_id,min(u.created_at) AS at FROM task_live_use u JOIN task_revision r ON r.project_id=u.project_id AND r.task_id=u.task_id AND r.revision_id=u.task_revision_id
          WHERE u.project_id=$1 AND r.method=$2 AND u.result='good' GROUP BY u.task_id,u.delivery_id,u.task_revision_id
        UNION ALL
        SELECT t.task_id,had.revision_id,r.created_at FROM task t JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id
          JOIN LATERAL (SELECT s.revision_id FROM task_revision s WHERE s.project_id=t.project_id AND s.task_id=t.task_id AND s.state='in_progress' ORDER BY s.version DESC LIMIT 1) had ON true
          WHERE t.project_id=$1 AND r.method=$2 AND t.state='cancelled'
            AND NOT EXISTS(SELECT 1 FROM task_live_use u WHERE u.project_id=t.project_id AND u.task_id=t.task_id AND u.result='good')) ended
      JOIN task_revision r ON r.project_id=$1 AND r.task_id=ended.task_id AND r.revision_id=ended.revision_id
      JOIN document_revision b ON b.project_id=r.project_id AND b.document_id=r.content_document_id AND b.revision_id=r.content_revision_id
      WHERE ended.at>$3 ORDER BY ended.at`, [this.projectId, method, open[0]!.created_at])).rows : [];
    const moved = open.length ? (await this.client.query(`SELECT was.task_id,first.created_at AS registered_at,next.created_at AS at,b.body FROM task_revision was
      JOIN task_revision next ON next.project_id=was.project_id AND next.task_id=was.task_id AND next.version=was.version+1
      JOIN LATERAL (SELECT min(created_at) AS created_at FROM task_revision WHERE project_id=was.project_id AND task_id=was.task_id) first ON true
      JOIN document_revision b ON b.project_id=was.project_id AND b.document_id=was.content_document_id AND b.revision_id=was.content_revision_id
      WHERE was.project_id=$1 AND was.method=$2 AND was.state='todo' AND next.state IN ('todo','cancelled') AND next.created_at>$3 ORDER BY next.created_at`,
      [this.projectId, method, open[0]!.created_at])).rows : [];
    return { freed: freed.map(r => ({ taskId: r.task_id, content: r.body, at: iso(r.at), members: r.members ?? [] })),
      moved: moved.map(r => ({ taskId: r.task_id, createdAt: iso(r.registered_at), content: r.body, at: iso(r.at) })), open: open.map(r => ({ taskId: r.task_id, createdAt: iso(r.created_at),
      line: { entries: r.entries, leftAt: r.left_at ? iso(r.left_at) : null },
      delivery: r.delivery_id ? { id: r.delivery_id, createdAt: iso(r.delivered_at), now: r.now, concluded: r.good,
        bad: r.bad_id ? { id: r.bad_id, createdAt: iso(r.bad_at) } : null } : null })) };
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
