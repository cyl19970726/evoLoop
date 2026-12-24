import type { Pool, PoolClient } from "pg";
import type { Capability, CapabilityKey, CapabilityResult, CapabilityTarget, CapabilityTrial } from "@evoloop/contracts/capabilities";
import type { RuntimeUsage } from "@evoloop/contracts/runtime";

// The trials of what a Role can do on its engine, and how each came out (migration 203).

type Queryable = Pick<Pool | PoolClient, "query">;
const iso = (value: Date | null): string | null => value === null ? null : value.toISOString();

const columns = `t.*, COALESCE((SELECT json_agg(json_build_object('capability',r.capability,'outcome',r.outcome,'code',r.code,'reason',r.reason,'at',r.at) ORDER BY r.capability)
  FROM capability_result r WHERE r.project_id=t.project_id AND r.trial_id=t.trial_id),'[]'::json) AS results`;
type Row = Record<string, any>;
const trialOf = (r: Row): CapabilityTrial => ({ projectId: r.project_id, id: r.trial_id, roleId: r.role_id, sessionId: r.session_id, provider: r.provider,
  engineVersion: r.engine_version, instanceVersion: r.instance_version, model: r.model, setupHash: r.setup_hash, capabilities: r.capabilities, source: r.source,
  requestedBy: r.requested_by, requestedAt: iso(r.requested_at)!, state: r.state, startedAt: iso(r.started_at), finishedAt: iso(r.finished_at),
  rounds: r.rounds, usage: r.usage, results: (r.results as CapabilityResult[]).map(item => ({ ...item, at: new Date(item.at).toISOString() })) });
const sameKey = `t.project_id=$1 AND t.role_id=$2 AND t.provider=$3 AND t.engine_version=$4 AND t.instance_version=$5 AND t.model IS NOT DISTINCT FROM $6 AND t.setup_hash=$7`;
const keyValues = (projectId: string, key: CapabilityKey) =>
  [projectId, key.roleId, key.provider, key.engineVersion, key.instanceVersion, key.model, key.setupHash];

export async function getCapabilityTrial(db: Queryable, projectId: string, trialId: string): Promise<CapabilityTrial | null> {
  const { rows: [row] } = await db.query(`SELECT ${columns} FROM capability_trial t WHERE t.project_id=$1 AND t.trial_id=$2`, [projectId, trialId]);
  return row ? trialOf(row) : null;
}

/** The open trial of this key, if any. */
export async function openCapabilityTrial(db: Queryable, projectId: string, key: CapabilityKey): Promise<CapabilityTrial | null> {
  const { rows: [row] } = await db.query(`SELECT ${columns} FROM capability_trial t WHERE ${sameKey} AND t.state<>'finished'`, keyValues(projectId, key));
  return row ? trialOf(row) : null;
}

/** Saves a request to try; false when a trial with this id or an open one of the same key already stands. */
export async function requestCapabilityTrial(db: Queryable, projectId: string, input: { id: string; target: CapabilityTarget; capabilities: Capability[];
  source: "manual" | "dispatch"; requestedBy: string; requestedAt: string }): Promise<boolean> {
  const t = input.target;
  const { rowCount } = await db.query(`INSERT INTO capability_trial(project_id,trial_id,role_id,session_id,provider,engine_version,instance_version,model,setup_hash,
      capabilities,source,requested_by,requested_at,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'waiting') ON CONFLICT DO NOTHING`,
    [projectId, input.id, t.roleId, t.sessionId, t.provider, t.engineVersion, t.instanceVersion, t.model, t.setupHash, input.capabilities, input.source,
      input.requestedBy, input.requestedAt]);
  return rowCount === 1;
}

/** The oldest waiting trials of a project. */
export async function waitingCapabilityTrials(db: Queryable, projectId: string): Promise<CapabilityTrial[]> {
  return (await db.query(`SELECT ${columns} FROM capability_trial t WHERE t.project_id=$1 AND t.state='waiting' ORDER BY t.sequence LIMIT 50`, [projectId])).rows.map(trialOf);
}

/** Whether another trial of the instance runs or asked earlier. */
export async function capabilityTrialsAhead(db: Queryable, trialId: string): Promise<boolean> {
  return (await db.query(`SELECT EXISTS(SELECT 1 FROM capability_trial other,capability_trial t WHERE t.trial_id=$1 AND other.trial_id<>t.trial_id
    AND (other.state='running' OR (other.state='waiting' AND other.sequence<t.sequence))) AS ahead`, [trialId])).rows[0].ahead;
}

/** Takes a waiting trial. One runs at a time in the whole instance, whoever asked. */
export async function startCapabilityTrial(db: Queryable, projectId: string, trialId: string, now: string): Promise<boolean> {
  return (await db.query(`UPDATE capability_trial SET state='running',started_at=$3 WHERE project_id=$1 AND trial_id=$2 AND state='waiting'
    AND NOT EXISTS(SELECT 1 FROM capability_trial other WHERE other.state='running')`, [projectId, trialId, now])).rowCount === 1;
}

/** The results and the end of the trial in one statement: there is never a finished trial without its results. */
export async function finishCapabilityTrial(db: Queryable, projectId: string, trialId: string,
  end: { results: CapabilityResult[]; rounds: number; usage: RuntimeUsage | null; at: string }): Promise<boolean> {
  const { rowCount } = await db.query(`WITH ended AS (UPDATE capability_trial SET state='finished',finished_at=$3,rounds=$4,usage=$5
      WHERE project_id=$1 AND trial_id=$2 AND state<>'finished' RETURNING project_id,trial_id)
    INSERT INTO capability_result(project_id,trial_id,capability,outcome,code,reason,at)
      SELECT ended.project_id,ended.trial_id,x.capability,x.outcome,x.code,x.reason,x.at FROM ended,
        jsonb_to_recordset($6::jsonb) AS x(capability text,outcome text,code text,reason text,at timestamptz)`,
    [projectId, trialId, end.at, end.rounds, end.usage ? JSON.stringify(end.usage) : null, JSON.stringify(end.results)]);
  return (rowCount ?? 0) > 0;
}

/** Trials a stopped service left running: what became of them is not known, so they end as "could not be tried". */
export async function abandonedCapabilityTrials(db: Queryable): Promise<CapabilityTrial[]> {
  return (await db.query(`SELECT ${columns} FROM capability_trial t WHERE t.state='running'`)).rows.map(trialOf);
}

/**
 * For each capability of this key: the newest settled result, and the newest one of any kind. "Could not be tried" never replaces a
 * settled answer; it is only what there is to say when there is no such answer.
 */
export async function latestCapabilityResults(db: Queryable, projectId: string, key: CapabilityKey): Promise<Array<CapabilityResult & { trialId: string }>> {
  const { rows } = await db.query(`SELECT DISTINCT ON (r.capability) r.*, t.sequence FROM capability_result r
    JOIN capability_trial t ON t.project_id=r.project_id AND t.trial_id=r.trial_id WHERE ${sameKey}
    ORDER BY r.capability,(r.outcome='unsure'),t.sequence DESC`, keyValues(projectId, key));
  return rows.map(r => ({ capability: r.capability, outcome: r.outcome, code: r.code, reason: r.reason, at: iso(r.at)!, trialId: r.trial_id }));
}

/** Newest first, with their results: when an answer changed, and in which trial. */
export async function listCapabilityTrials(db: Queryable, projectId: string, roleId: string | null, limit: number): Promise<CapabilityTrial[]> {
  return (await db.query(`SELECT ${columns} FROM capability_trial t WHERE t.project_id=$1 AND ($2::uuid IS NULL OR t.role_id=$2)
    ORDER BY t.sequence DESC LIMIT $3`, [projectId, roleId, limit])).rows.map(trialOf);
}

/** What a Role and a Task say they need, each as last written (the Task's: as of its current revision). */
export async function readCapabilityNeeds(db: Queryable, projectId: string, roleId: string, taskId: string | null): Promise<{ role: Capability[]; task: Capability[] }> {
  const role = (await db.query(`SELECT spec->'needs' AS needs FROM role_settings_revision WHERE project_id=$1 AND role_id=$2 ORDER BY version DESC LIMIT 1`, [projectId, roleId])).rows[0];
  const task = taskId ? (await db.query(`SELECT p.needs FROM task t JOIN task_revision current ON current.project_id=t.project_id AND current.task_id=t.task_id AND current.revision_id=t.current_revision_id
    JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.version<=current.version
    JOIN task_proposal p ON p.project_id=r.project_id AND p.task_id=r.task_id AND p.task_revision_id=r.revision_id
    WHERE t.project_id=$1 AND t.task_id=$2 ORDER BY r.version DESC LIMIT 1`, [projectId, taskId])).rows[0] : null;
  return { role: role?.needs ?? [], task: task?.needs ?? [] };
}

/** Is this provider paused for the project (spent quota, login gone)? */
export async function providerHeld(db: Queryable, projectId: string, provider: string): Promise<boolean> {
  return (await db.query("SELECT 1 FROM runtime_provider_hold WHERE project_id=$1 AND provider=$2 AND state='held' LIMIT 1", [projectId, provider])).rowCount === 1;
}
