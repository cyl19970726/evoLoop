import type { PoolClient, QueryResultRow } from "pg";
import { readTeam, teamUnreadable } from "@evoloop/contracts/team-spec";
import type { TeamTransaction, TeamRevision, Handoff } from "@evoloop/contracts/team";

// Both leader reads use t for the Task and personal for its latest handoff.
// An outstanding response survives a dependency block, but never a fresh dispatch or Delivery.
export const pendingPersonalReviewSql = `personal.state IN ('submitted','returned')
  AND t.state IN ('todo','in_progress') AND personal.task_revision_id=t.current_revision_id
  AND NOT EXISTS (SELECT 1 FROM task_session_assignment a WHERE a.project_id=t.project_id AND a.task_id=t.task_id
    AND (a.state<>'released' OR a.updated_at>=personal.at))
  AND NOT EXISTS (SELECT 1 FROM session_line_entry l WHERE l.project_id=t.project_id AND l.task_id=t.task_id
    AND l.state IN ('queued','suspended','starting'))
  AND NOT EXISTS (SELECT 1 FROM resident_queue_entry e WHERE e.project_id=t.project_id AND e.task_id=t.task_id
    AND e.state IN ('queued','held','claimed'))
  AND NOT EXISTS (SELECT 1 FROM delivery d WHERE d.project_id=t.project_id AND d.task_id=t.task_id
    AND d.task_revision_id=t.current_revision_id)
  AND NOT EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=t.project_id AND r.task_id=t.task_id
    AND r.task_revision_id=t.current_revision_id AND r.created_at>=personal.at)`;

function handoff(r: QueryResultRow): Handoff {
  return { projectId: r.project_id, taskId: r.task_id, taskRevisionId: r.task_revision_id, version: r.version,
    teamVersion: r.team_version, recipientActorId: r.recipient_actor_id, assignedBy: r.assigned_by,
    actorId: r.actor_id, state: r.state, note: r.note, ...(r.delivery_id && {deliveryId: r.delivery_id}), at: r.at.toISOString() };
}
export class PgTeam implements TeamTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async current(): Promise<TeamRevision | null> {
    const { rows: [r] } = await this.client.query(
      "SELECT * FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [this.projectId]);
    if (!r) return null;
    const { spec, unreadable } = readTeam(r.spec);
    if (unreadable) throw teamUnreadable(r.version, unreadable);
    return { projectId: this.projectId, version: r.version, spec, actorId: r.actor_id, reason: r.reason, at: r.at.toISOString() };
  }
  async version(): Promise<number | null> {
    const { rows: [r] } = await this.client.query("SELECT max(version) AS version FROM team_revision WHERE project_id=$1", [this.projectId]);
    return r?.version ?? null;
  }
  async configure(r: TeamRevision) {
    await this.client.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES ($1,$2,$3,$4,$5,$6)",
      [this.projectId, r.version, r.spec, r.actorId, r.reason, r.at]);
  }
  async append(r: Handoff) {
    await this.client.query(`INSERT INTO task_handoff_revision(project_id,task_id,task_revision_id,version,team_version,
      recipient_actor_id,assigned_by,actor_id,state,note,at,delivery_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [this.projectId, r.taskId, r.taskRevisionId, r.version, r.teamVersion, r.recipientActorId,
        r.assignedBy, r.actorId, r.state, r.note, r.at, r.deliveryId ?? null]);
  }
  async isPendingReview(taskId: string, version: number) {
    const result = await this.client.query(`SELECT 1 FROM task t JOIN task_handoff_revision personal USING(project_id,task_id)
      WHERE t.project_id=$1 AND t.task_id=$2 AND personal.version=$3 AND ${pendingPersonalReviewSql}
        AND NOT EXISTS (SELECT 1 FROM task_handoff_revision n WHERE n.project_id=t.project_id AND n.task_id=t.task_id AND n.version>$3)`,
      [this.projectId, taskId, version]);
    return result.rows.length > 0;
  }
  async hasResidentEntry(taskId: string): Promise<boolean> {
    const result = await this.client.query(`SELECT 1 FROM resident_queue_entry
      WHERE project_id=$1 AND task_id=$2 AND state IN ('queued','held','claimed') LIMIT 1`, [this.projectId, taskId]);
    return result.rows.length > 0;
  }
  async handoff(taskId: string) { return (await this.history(taskId, null, 1))[0] ?? null; }
  async history(taskId: string, before: number | null, limit: number) {
    const rows = await this.client.query(`SELECT * FROM task_handoff_revision
      WHERE project_id=$1 AND task_id=$2 AND ($3::integer IS NULL OR version<$3)
      ORDER BY version DESC LIMIT $4`, [this.projectId, taskId, before, limit]);
    return rows.rows.map(handoff);
  }
  async inbox(actorId: string, after: string | null, limit: number) {
    const rows = await this.client.query(`SELECT h.*,t.title,
      (h.task_revision_id<>t.current_revision_id OR t.state IN ('done','cancelled')) AS stale
      FROM task_handoff_revision h JOIN task t USING(project_id,task_id)
      WHERE t.state NOT IN ('done','cancelled') AND h.project_id=$1 AND h.recipient_actor_id=$2 AND h.state IN ('assigned','accepted')
        AND ($3::uuid IS NULL OR h.task_id>$3)
        AND NOT EXISTS (SELECT 1 FROM task_handoff_revision n
          WHERE n.project_id=h.project_id AND n.task_id=h.task_id AND n.version>h.version)
      ORDER BY h.task_id LIMIT $4`, [this.projectId, actorId, after, limit]);
    return rows.rows.map(r => ({ ...handoff(r), title: r.title, stale: r.stale }));
  }
}
