import type { PoolClient, QueryResultRow } from "pg";
import { flowSpecSchema, type FlowRevision, type FlowTransaction } from "@evoloop/contracts/flow";

function revision(r: QueryResultRow): FlowRevision {
  return { projectId: r.project_id, name: r.name, version: r.version,
    spec: r.spec === null ? null : flowSpecSchema.parse(r.spec), teamVersion: r.team_version ?? null,
    actorId: r.actor_id, reason: r.reason, at: r.at.toISOString() };
}
export class PgFlows implements FlowTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async current(): Promise<FlowRevision[]> {
    const { rows } = await this.client.query("SELECT * FROM flow_current WHERE project_id=$1 ORDER BY name", [this.projectId]);
    return rows.map(revision);
  }
  async get(name: string, version?: number): Promise<FlowRevision | null> {
    const { rows: [r] } = await this.client.query(`SELECT * FROM flow_revision WHERE project_id=$1 AND name=$2
      AND ($3::integer IS NULL OR version=$3) ORDER BY version DESC LIMIT 1`, [this.projectId, name, version ?? null]);
    return r ? revision(r) : null;
  }
  async configure(r: FlowRevision) {
    await this.client.query(`INSERT INTO flow_revision(project_id,name,version,spec,team_version,actor_id,reason,at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [this.projectId, r.name, r.version, r.spec, r.teamVersion, r.actorId, r.reason, r.at]);
  }
}
