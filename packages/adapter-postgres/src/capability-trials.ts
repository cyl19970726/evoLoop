import type { Pool, PoolClient } from "pg";
import type { Capability, CapabilityDispatch, CapabilityKey, CapabilityResult, CapabilityTarget, CapabilityTrial } from "@evoloop/contracts/capabilities";
import type { RuntimeUsage } from "@evoloop/contracts/runtime";

// The trials of what a Role can do on its engine, and how each came out (migration 203).

type Queryable = Pick<Pool | PoolClient, "query">;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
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

/** What a Role and a Task say they need, each as last written (the Task's: as of its current revision). Nothing for an old Session or Task whose Role is no Role of the project: nobody there can be tried. */
export async function readCapabilityNeeds(db: Queryable, projectId: string, roleId: string, taskId: string | null): Promise<{ role: Capability[]; task: Capability[] }> {
  if (!uuid.test(roleId)) return { role: [], task: [] };
  const role = (await db.query(`SELECT spec->'needs' AS needs FROM role_settings_revision WHERE project_id=$1 AND role_id=$2 ORDER BY version DESC LIMIT 1`, [projectId, roleId])).rows[0];
  const task = taskId ? (await db.query(`SELECT p.needs FROM task t JOIN task_revision current ON current.project_id=t.project_id AND current.task_id=t.task_id AND current.revision_id=t.current_revision_id
    JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.version<=current.version
    JOIN task_proposal p ON p.project_id=r.project_id AND p.task_id=r.task_id AND p.task_revision_id=r.revision_id
    WHERE t.project_id=$1 AND t.task_id=$2 ORDER BY r.version DESC LIMIT 1`, [projectId, taskId])).rows[0] : null;
  return { role: role?.needs ?? [], task: task?.needs ?? [] };
}

/** Is this model paused for the project (its quota spent, or the login of the engine gone)? */
export async function modelHeld(db: Queryable, projectId: string, { provider, model }: Pick<CapabilityTrial, "provider" | "model">): Promise<boolean> {
  return (await db.query("SELECT 1 FROM runtime_provider_hold WHERE project_id=$1 AND provider=$2 AND (account IS NULL OR account=model_account($3)) AND state='held' LIMIT 1", [projectId, provider, model])).rowCount === 1;
}

/** Who gets a piece of work: a managed Session, or the Role as it works now. Null: nobody this service can try (an outside session, a named person, a Role nobody works in). */
export async function capabilityRecipient(db: Queryable, projectId: string, what: CapabilityDispatch): Promise<{ sessionId?: string; roleId: string; taskId: string } | null> {
  const session = async (sessionId: string | null | undefined, taskId: string) => {
    const role = sessionId ? (await db.query("SELECT role_id FROM runtime_session WHERE project_id=$1 AND session_id=$2", [projectId, sessionId])).rows[0]?.role_id : null;
    return role ? { sessionId: sessionId!, roleId: String(role).toLowerCase(), taskId } : null;
  };
  if ("sessionId" in what) return session(what.sessionId, what.taskId);
  if ("queueEntryId" in what) {
    const entry = (await db.query("SELECT session_id,task_id FROM resident_queue_entry WHERE project_id=$1 AND entry_id=$2", [projectId, what.queueEntryId])).rows[0];
    return entry ? session(entry.session_id, entry.task_id) : null;
  }
  if ("member" in what) return session((await db.query(`SELECT m.value->>'sessionId' AS id FROM (SELECT spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1) t
    CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') m WHERE m.value->>'name'=$2`, [projectId, what.member])).rows[0]?.id, what.taskId);
  const { rows: [task] } = await db.query(`SELECT t.owner,
      (SELECT session_id FROM session_line_entry e WHERE e.project_id=t.project_id AND e.task_id=t.task_id AND e.state IN ('queued','suspended','starting') LIMIT 1) AS line,
      a.target_kind,a.target_id,(SELECT state FROM task_handoff_revision h WHERE h.project_id=t.project_id AND h.task_id=t.task_id ORDER BY version DESC LIMIT 1) AS handoff
    FROM task t LEFT JOIN task_session_assignment a ON a.project_id=t.project_id AND a.task_id=t.task_id AND a.state<>'released'
    WHERE t.project_id=$1 AND t.task_id=$2`, [projectId, what.taskId]);
  if (!task) return null;
  if (task.line) return session(task.line, what.taskId);
  if (task.target_kind) return task.target_kind === "owned" ? session(task.target_id, what.taskId) : null;
  if (["assigned", "accepted"].includes(task.handoff)) return null;
  const works = await db.query("SELECT 1 FROM runtime_session WHERE project_id=$1 AND lower(role_id)=lower($2) AND state<>'closed' LIMIT 1", [projectId, task.owner]);
  return works.rowCount ? { roleId: String(task.owner).toLowerCase(), taskId: what.taskId } : null;
}

/** How often in a row each of these was found lacking by a trial nobody asked for by hand, since it was last seen to be there. */
export async function lackingInARow(db: Queryable, projectId: string, key: CapabilityKey, wanted: Capability[]): Promise<Map<Capability, number>> {
  const { rows } = await db.query(`WITH settled AS (SELECT r.capability,r.outcome,t.sequence,t.source FROM capability_result r
      JOIN capability_trial t ON t.project_id=r.project_id AND t.trial_id=r.trial_id WHERE ${sameKey} AND r.capability=ANY($8::text[]) AND r.outcome<>'unsure')
    SELECT capability,count(*)::int AS times FROM settled s WHERE outcome='lacks' AND source='dispatch'
      AND sequence>COALESCE((SELECT max(sequence) FROM settled h WHERE h.capability=s.capability AND h.outcome='has'),0) GROUP BY capability`, [...keyValues(projectId, key), wanted]);
  return new Map(rows.map(row => [row.capability, row.times]));
}

/** The finished trials of this key since one of these was last settled, newest first: each of them ended as "could not be tried". */
export async function unsettledCapabilityTrials(db: Queryable, projectId: string, key: CapabilityKey, wanted: Capability[]): Promise<CapabilityTrial[]> {
  return (await db.query(`SELECT ${columns} FROM capability_trial t WHERE ${sameKey} AND t.state='finished' AND t.capabilities && $8::text[]
      AND t.sequence>COALESCE((SELECT max(l.sequence) FROM capability_result r JOIN capability_trial l ON l.project_id=r.project_id AND l.trial_id=r.trial_id
        WHERE (l.project_id,l.role_id,l.provider,l.engine_version,l.instance_version,l.setup_hash)=(t.project_id,t.role_id,t.provider,t.engine_version,t.instance_version,t.setup_hash)
          AND l.model IS NOT DISTINCT FROM t.model AND r.capability=ANY($8::text[]) AND r.outcome<>'unsure'),0)
    ORDER BY t.sequence DESC LIMIT 100`, [...keyValues(projectId, key), wanted])).rows.map(trialOf);
}

/**
 * Has the engine worked again since? Its pause was lifted, or a Turn on it (for a spent quota: on the same model) ended well. `before`: the
 * failure before this one. Turns that already ended well between the two did not help, so further ones say nothing either.
 */
export async function engineWorkedSince(db: Queryable, trial: CapabilityTrial, code: string, before: CapabilityTrial | null): Promise<boolean> {
  return (await db.query(`WITH ended AS (SELECT r.updated_at AS at FROM runtime_run r JOIN runtime_session s ON s.project_id=r.project_id AND s.session_id=r.session_id
        WHERE r.state='completed' AND r.updated_at>COALESCE($6::timestamptz,$3::timestamptz) AND s.runtime_provider=$2 AND (NOT $4::boolean OR s.model IS NOT DISTINCT FROM $5)
      UNION ALL SELECT m.updated_at FROM session_message_processing m JOIN runtime_session s ON s.project_id=m.project_id AND s.session_id=m.session_id
        WHERE m.state='completed' AND m.updated_at>COALESCE($6::timestamptz,$3::timestamptz) AND s.runtime_provider=$2 AND (NOT $4::boolean OR s.model IS NOT DISTINCT FROM $5))
    SELECT EXISTS(SELECT 1 FROM runtime_provider_hold WHERE project_id=$1 AND provider=$2 AND (account IS NULL OR account=model_account($5)) AND state='released' AND released_at>$3::timestamptz)
      OR (EXISTS(SELECT 1 FROM ended WHERE at>$3::timestamptz) AND NOT EXISTS(SELECT 1 FROM ended WHERE at<=$3::timestamptz)) AS worked`,
    [trial.projectId, trial.provider, trial.finishedAt, code === "QUOTA_EXHAUSTED", trial.model, before?.finishedAt ?? null])).rows[0].worked;
}

/** The first trial that met this obstacle since the engine last answered one: the same for every Role and Task the obstacle stands in the way of. */
export async function obstacleSince(db: Queryable, projectId: string, provider: string, code: string): Promise<string | null> {
  const { rows: [row] } = await db.query(`WITH met AS (SELECT t.trial_id,t.sequence,t.rounds,bool_or(r.outcome='unsure') AS unsure,bool_or(r.code=$3) AS this
      FROM capability_trial t JOIN capability_result r ON r.project_id=t.project_id AND r.trial_id=t.trial_id WHERE t.project_id=$1 AND t.provider=$2 GROUP BY 1,2,3)
    SELECT trial_id FROM met WHERE this AND sequence>COALESCE((SELECT max(sequence) FROM met WHERE rounds>0 AND NOT unsure),0) ORDER BY sequence LIMIT 1`, [projectId, provider, code]);
  return row?.trial_id ?? null;
}
