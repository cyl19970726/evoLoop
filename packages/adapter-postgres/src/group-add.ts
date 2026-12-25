// 群助手, part 2: add a group in a few lines (migration 206, docs/architecture/group-assistant-harness.md §5.9). The plan as written, the
// result of each step evoLoop takes, and the facts each read looks at again: the owner's answer, the new Session and the new group.
import { createHash } from "node:crypto";
import type { Pool } from "pg";

/** A fixed UUID from its parts: the plan's ids and operations are the same however often they are worked out. */
export function planUuid(...parts: string[]): string {
  const h = createHash("sha256").update(parts.join("\u0000")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${(8 | (parseInt(h[16]!, 16) & 3)).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export type GroupAddStepKey = "session" | "group" | "team";

export interface GroupAddPlanRecord {
  planId: string; operationId: string; createdBy: string; createdAt: string;
  templateGroupId: string | null; templateSessionId: string; groupId: string; sessionId: string; teamVersion: number;
  input: Record<string, unknown>; plan: Record<string, unknown>; approvalRequestId: string | null;
}
export interface GroupAddStepRecord { step: GroupAddStepKey; attempts: number; state: "applied" | "refused"; operationId: string; refusal: string | null; actorId: string; at: string }

export class GroupAddConflict extends Error {
  constructor(readonly code: "PLAN_OPERATION_CONFLICT", message: string) { super(message); }
}

const iso = (value: unknown) => value == null ? null : new Date(value as string).toISOString();
const planOf = (r: Record<string, unknown>): GroupAddPlanRecord => ({ planId: r.plan_id as string, operationId: r.operation_id as string, createdBy: r.created_by as string,
  createdAt: iso(r.created_at)!, templateGroupId: (r.template_group_id as string | null) ?? null, templateSessionId: r.template_session_id as string, groupId: r.group_id as string, sessionId: r.session_id as string,
  teamVersion: Number(r.team_version), input: r.input as Record<string, unknown>, plan: r.plan as Record<string, unknown>,
  approvalRequestId: (r.approval_request_id as string | null) ?? null });
/** Key order does not matter when two inputs are compared. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v) => v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, (v as Record<string, unknown>)[k]])) : v);

export class PgGroupAddPlans {
  constructor(private readonly pool: Pool, private readonly projectId: string) {}

  /** Written once per operation: the same operation with the same input reads the plan back; with another input it is refused. */
  async create(plan: GroupAddPlanRecord): Promise<GroupAddPlanRecord> {
    await this.pool.query(`INSERT INTO group_add_plan(project_id,plan_id,operation_id,created_by,created_at,template_group_id,template_session_id,group_id,session_id,team_version,input,plan,approval_request_id)
      VALUES($1,$2,$3,$4,$5,$6,$13,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
      [this.projectId, plan.planId, plan.operationId, plan.createdBy, plan.createdAt, plan.templateGroupId, plan.groupId, plan.sessionId, plan.teamVersion,
        JSON.stringify(plan.input), JSON.stringify(plan.plan), plan.approvalRequestId, plan.templateSessionId]);
    const found = (await this.pool.query(`SELECT * FROM group_add_plan WHERE project_id=$1 AND operation_id=$2`, [this.projectId, plan.operationId])).rows[0];
    if (!found || canonical(found.input) !== canonical(plan.input) || found.created_by !== plan.createdBy)
      throw new GroupAddConflict("PLAN_OPERATION_CONFLICT", "This operation already wrote another plan");
    return planOf(found);
  }
  async plan(planId: string): Promise<GroupAddPlanRecord | null> {
    const r = (await this.pool.query(`SELECT * FROM group_add_plan WHERE project_id=$1 AND plan_id=$2`, [this.projectId, planId])).rows[0];
    return r ? planOf(r) : null;
  }
  async byOperation(operationId: string): Promise<GroupAddPlanRecord | null> {
    const r = (await this.pool.query(`SELECT * FROM group_add_plan WHERE project_id=$1 AND operation_id=$2`, [this.projectId, operationId])).rows[0];
    return r ? planOf(r) : null;
  }
  async plans(limit = 20): Promise<GroupAddPlanRecord[]> {
    return (await this.pool.query(`SELECT * FROM group_add_plan WHERE project_id=$1 ORDER BY created_at DESC, plan_id LIMIT $2`, [this.projectId, limit])).rows.map(planOf);
  }

  async steps(planId: string): Promise<Partial<Record<GroupAddStepKey, GroupAddStepRecord>>> {
    const rows = (await this.pool.query(`SELECT * FROM group_add_step WHERE project_id=$1 AND plan_id=$2`, [this.projectId, planId])).rows;
    return Object.fromEntries(rows.map(r => [r.step, { step: r.step, attempts: Number(r.attempts), state: r.state, operationId: r.operation_id, refusal: r.refusal ?? null,
      actorId: r.actor_id, at: iso(r.at)! }]));
  }
  /** One try's result. A refusal moves the step to its next operation: a refusal core recorded would replay under the same one. */
  async recordStep(planId: string, step: GroupAddStepKey, result: { state: "applied" | "refused"; operationId: string; refusal: string | null; actorId: string; at: string }): Promise<void> {
    await this.pool.query(`INSERT INTO group_add_step(project_id,plan_id,step,attempts,state,operation_id,refusal,actor_id,at)
      VALUES($1,$2,$3,CASE WHEN $4='refused' THEN 1 ELSE 0 END,$4,$5,$6,$7,$8)
      ON CONFLICT(project_id,plan_id,step) DO UPDATE SET attempts=group_add_step.attempts + CASE WHEN EXCLUDED.state='refused' THEN 1 ELSE 0 END,
        state=EXCLUDED.state, operation_id=EXCLUDED.operation_id, refusal=EXCLUDED.refusal, actor_id=EXCLUDED.actor_id, at=EXCLUDED.at`,
      [this.projectId, planId, step, result.state, result.operationId, result.refusal, result.actorId, result.at]);
  }

  /** The owner's answer to the plan's decision request. */
  async approval(requestId: string): Promise<{ state: string; answer: string | null; answeredBy: string | null; answeredAt: string | null; requestedFrom: string; version: number } | null> {
    const r = (await this.pool.query(`SELECT state, answer, answered_by, answered_at, requested_from, version FROM decision_request WHERE project_id=$1 AND request_id=$2`,
      [this.projectId, requestId])).rows[0];
    return r ? { state: r.state, answer: r.answer ?? null, answeredBy: r.answered_by ?? null, answeredAt: iso(r.answered_at), requestedFrom: r.requested_from,
      version: Number(r.version) } : null;
  }
  /** The new Session as it is now, if reserved. */
  async session(sessionId: string): Promise<{ state: string; ready: boolean; actorId: string } | null> {
    const r = (await this.pool.query(`SELECT state, actor_id, native_thread_id, native_session_id FROM runtime_session WHERE project_id=$1 AND session_id=$2`,
      [this.projectId, sessionId])).rows[0];
    return r ? { state: r.state, ready: r.state === "ready" && r.native_thread_id != null && r.native_session_id != null, actorId: r.actor_id } : null;
  }
  /** The new group as it is now, if registered (retired included), and when its health was last reported. */
  async group(groupId: string): Promise<{ state: string; version: number; healthReportedAt: string | null; healthReportedBy: string | null;
    provider: string; connectionId: string; conversationId: string; sessionId: string; reporterActorId: string | null; ownerActorId: string; audience: string } | null> {
    const r = (await this.pool.query(`SELECT state, version, health_reported_at, health_reported_by, provider, connection_id, conversation_id, session_id,
      reporter_actor_id, owner_actor_id, audience FROM message_group WHERE project_id=$1 AND group_id=$2`, [this.projectId, groupId])).rows[0];
    return r ? { state: r.state, version: Number(r.version), healthReportedAt: iso(r.health_reported_at), healthReportedBy: r.health_reported_by ?? null,
      provider: r.provider, connectionId: r.connection_id, conversationId: r.conversation_id, sessionId: r.session_id,
      reporterActorId: r.reporter_actor_id ?? null, ownerActorId: r.owner_actor_id, audience: r.audience } : null;
  }
}
