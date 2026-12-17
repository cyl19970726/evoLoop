import type { PoolClient, QueryResultRow } from "pg";
import { roleSettingsSpecSchema, type RoleSettingsRevision, type RoleSettingsTransaction } from "@evoloop/contracts/role-settings";

function revision(r: QueryResultRow): RoleSettingsRevision {
  return { projectId: r.project_id, roleId: r.role_id, version: r.version,
    spec: r.spec === null ? null : roleSettingsSpecSchema.parse(r.spec), actorId: r.actor_id, reason: r.reason, at: r.at.toISOString() };
}
export class PgRoleSettings implements RoleSettingsTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async current(): Promise<RoleSettingsRevision[]> {
    const { rows } = await this.client.query("SELECT * FROM role_settings_current WHERE project_id=$1 ORDER BY role_id", [this.projectId]);
    return rows.map(revision);
  }
  async get(roleId: string): Promise<RoleSettingsRevision | null> {
    const { rows: [r] } = await this.client.query(`SELECT * FROM role_settings_revision WHERE project_id=$1 AND role_id=$2
      ORDER BY version DESC LIMIT 1`, [this.projectId, roleId]);
    return r ? revision(r) : null;
  }
  async configure(r: RoleSettingsRevision) {
    await this.client.query(`INSERT INTO role_settings_revision(project_id,role_id,version,spec,actor_id,reason,at)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [this.projectId, r.roleId, r.version, r.spec, r.actorId, r.reason, r.at]);
  }
}
