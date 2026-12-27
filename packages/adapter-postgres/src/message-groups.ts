import type { Pool, PoolClient, QueryResultRow } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import type { MessageGroup, MessageGroupHealth, MessageGroupRoster, MessageGroupTransaction } from "@evoloop/contracts/message-groups";

const iso = (v: Date | string | null): string | null => v === null ? null : v instanceof Date ? v.toISOString() : v;
const dateOf = (v: Date | string | null): string | null => v === null ? null : v instanceof Date
  ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}` : String(v).slice(0, 10);
const groupOf = (r: QueryResultRow): MessageGroup => ({ projectId: r.project_id, id: r.group_id, provider: r.provider, connectionId: r.connection_id,
  conversationId: r.conversation_id, label: r.label, conversationKind: r.conversation_kind, audience: r.audience, ownerActorId: r.owner_actor_id,
  sessionId: r.session_id, wake: r.wake, reporterActorId: r.reporter_actor_id, replyLimitMinutes: r.reply_limit_minutes, connectionLabel: r.connection_label,
  state: r.state, trialUntil: dateOf(r.trial_until), heldFrom: r.held_from, stateNote: r.state_note, changedBy: r.changed_by, health: r.health ?? null,
  healthReportedAt: iso(r.health_reported_at), healthReportedBy: r.health_reported_by, registeredBy: r.registered_by, version: r.version,
  createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)! });

const unique = (error: unknown): boolean => (error as { code?: string } | null)?.code === "23505";

export class PgMessageGroups implements MessageGroupTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async getMessageGroup(id: string): Promise<MessageGroup | null> {
    const r = await this.client.query("SELECT * FROM message_group WHERE project_id=$1 AND group_id=$2", [this.projectId, id]);
    return r.rows[0] ? groupOf(r.rows[0]) : null;
  }
  async findMessageGroupBySource(provider: string, connectionId: string, conversationId: string): Promise<MessageGroup | null> {
    const r = await this.client.query(`SELECT * FROM message_group WHERE project_id=$1 AND provider=$2 AND connection_id=$3 AND conversation_id=$4
      ORDER BY (state='retired'),created_at DESC LIMIT 1`, [this.projectId, provider, connectionId, conversationId]);
    return r.rows[0] ? groupOf(r.rows[0]) : null;
  }
  async findMessageGroupBySession(sessionId: string): Promise<MessageGroup | null> {
    const r = await this.client.query("SELECT * FROM message_group WHERE project_id=$1 AND session_id=$2 ORDER BY (state='retired'),created_at DESC LIMIT 1",
      [this.projectId, sessionId]);
    return r.rows[0] ? groupOf(r.rows[0]) : null;
  }
  async insertMessageGroup(v: MessageGroup): Promise<void> {
    try {
      await this.client.query(`INSERT INTO message_group(project_id,group_id,provider,connection_id,conversation_id,label,conversation_kind,audience,owner_actor_id,
        session_id,wake,reporter_actor_id,reply_limit_minutes,connection_label,state,trial_until,state_note,changed_by,registered_by,version,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,1,$20,$20)`,
      [this.projectId, v.id, v.provider, v.connectionId, v.conversationId, v.label, v.conversationKind, v.audience, v.ownerActorId, v.sessionId, v.wake,
        v.reporterActorId, v.replyLimitMinutes, v.connectionLabel, v.state, v.trialUntil, v.stateNote, v.changedBy, v.registeredBy, v.createdAt]);
    } catch (error) {
      if (unique(error)) throw new DomainError("GROUP_ALREADY_REGISTERED", "This conversation or session is already on the roster");
      throw error;
    }
  }
  async updateMessageGroup(v: MessageGroup, expectedVersion: number): Promise<void> {
    let r;
    try {
      r = await this.client.query(`UPDATE message_group SET label=$4,audience=$5,owner_actor_id=$6,session_id=$7,reporter_actor_id=$8,reply_limit_minutes=$9,
        connection_label=$10,state=$11,trial_until=$12,state_note=$13,changed_by=$14,version=$15,updated_at=$16,held_from=$17
        WHERE project_id=$1 AND group_id=$2 AND version=$3`, [this.projectId, v.id, expectedVersion, v.label, v.audience, v.ownerActorId, v.sessionId,
        v.reporterActorId, v.replyLimitMinutes, v.connectionLabel, v.state, v.trialUntil, v.stateNote, v.changedBy, v.version, v.updatedAt, v.heldFrom]);
    } catch (error) {
      if (unique(error)) throw new DomainError("SESSION_SERVES_ANOTHER_GROUP", "This session already serves another group");
      throw error;
    }
    if (!r.rowCount) throw new DomainError("VERSION_CONFLICT", "The group changed");
  }
  async setMessageGroupHealth(id: string, health: MessageGroupHealth, reportedBy: string, reportedAt: string): Promise<void> {
    await this.client.query(`UPDATE message_group SET health=$3::jsonb,health_reported_at=$4,health_reported_by=$5 WHERE project_id=$1 AND group_id=$2`,
      [this.projectId, id, JSON.stringify(health), reportedAt, reportedBy]);
  }
}

/** 群名册 as the workbench reads it: the groups that are not retired, oldest first (the first group connected stays first). */
export async function readMessageGroupRoster(pool: Pool, projectId: string): Promise<MessageGroupRoster> {
  const r = await pool.query("SELECT *, now() AS observed_at FROM message_group WHERE project_id=$1 AND state<>'retired' ORDER BY created_at,group_id", [projectId]);
  return { items: r.rows.map(groupOf), observedAt: r.rows[0] ? iso(r.rows[0].observed_at)! : new Date().toISOString() };
}
