import type { PoolClient, QueryResultRow } from "pg";
import { teamSchema, type TeamTransaction, type TeamRevision, type Handoff } from "@evoloop/contracts/team";

function handoff(r: QueryResultRow): Handoff {
  return { projectId: r.project_id, taskId: r.task_id, taskRevisionId: r.task_revision_id, version: r.version,
    teamVersion: r.team_version, recipientActorId: r.recipient_actor_id, assignedBy: r.assigned_by,
    actorId: r.actor_id, state: r.state, note: r.note, at: r.at.toISOString() };
}
export class PgTeam implements TeamTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async current(): Promise<TeamRevision | null> {
    const { rows: [r] } = await this.client.query(
      "SELECT * FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1", [this.projectId]);
    return r ? { projectId: this.projectId, version: r.version, spec: r.spec === null ? null : teamSchema.parse(r.spec),
      actorId: r.actor_id, reason: r.reason, at: r.at.toISOString() } : null;
  }
  async configure(r: TeamRevision) {
    await this.client.query("INSERT INTO team_revision(project_id,version,spec,actor_id,reason,at) VALUES ($1,$2,$3,$4,$5,$6)",
      [this.projectId, r.version, r.spec, r.actorId, r.reason, r.at]);
  }
  async append(r: Handoff) {
    await this.client.query(`INSERT INTO task_handoff_revision(project_id,task_id,task_revision_id,version,team_version,
      recipient_actor_id,assigned_by,actor_id,state,note,at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [this.projectId, r.taskId, r.taskRevisionId, r.version, r.teamVersion, r.recipientActorId,
        r.assignedBy, r.actorId, r.state, r.note, r.at]);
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
      WHERE h.project_id=$1 AND h.recipient_actor_id=$2 AND h.state IN ('assigned','accepted')
        AND ($3::uuid IS NULL OR h.task_id>$3)
        AND NOT EXISTS (SELECT 1 FROM task_handoff_revision n
          WHERE n.project_id=h.project_id AND n.task_id=h.task_id AND n.version>h.version)
      ORDER BY h.task_id LIMIT $4`, [this.projectId, actorId, after, limit]);
    return rows.rows.map(r => ({ ...handoff(r), title: r.title, stale: r.stale }));
  }
}
