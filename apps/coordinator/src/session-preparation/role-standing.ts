import type { Pool } from "pg";
import { mayAccessSession, type Principal } from "@evoloop/contracts";
import type { RoleStanding } from "@evoloop/contracts/role-skills";
import type { WorkflowService } from "@evoloop/core";
import { roleDescriptionDeliveries, roleInForceSql } from "./role-notices.js";

const iso = (value: Date | string) => new Date(value).toISOString();
const counts = (rows: Array<{ state: string; n: number }>) => Object.fromEntries(rows.map(row => [row.state, row.n]));

/**
 * Reads, for one Role, the accepted text in force, any pending revision, each bound Session's version and last work,
 * and the Role's work in the last `days` days. Session details and work are limited to the reader's Session scope.
 */
export async function roleStanding(deps: { pool: Pool; service: Pick<WorkflowService, "getRole">; nowUtc?: () => string },
  principal: Principal, projectId: string, roleId: string, days = 7): Promise<RoleStanding> {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new RangeError("days must be 1..90");
  const role = await deps.service.getRole(principal, projectId, roleId);
  const { pool } = deps;
  const sinceUtc = new Date(Date.parse(deps.nowUtc?.() ?? new Date().toISOString()) - days * 86_400_000).toISOString();
  const scope = !mayAccessSession(principal, projectId) ? [] : principal.sessionIds?.length ? principal.sessionIds : null;

  const { rows: [accepted] } = await pool.query(`SELECT r.revision_id,r.version,r.state,r.proposal->>'firstTaskId' first_task_id,x.*
    FROM (${roleInForceSql}) r CROSS JOIN LATERAL (
      SELECT d.decision,d.actor_id,d.reason,d.created_at_utc at FROM role_decision d JOIN role_revision a USING(project_id,role_id,revision_id)
        WHERE d.project_id=r.project_id AND d.role_id=r.role_id AND d.decision='accept-trial' AND a.version<=r.version
      UNION ALL
      SELECT v.decision,v.actor_id,v.reason,v.created_at_utc FROM role_trial_review v JOIN role_revision a USING(project_id,role_id,revision_id)
        WHERE v.project_id=r.project_id AND v.role_id=r.role_id AND v.decision IN ('activate','continue-trial') AND a.version<=r.version
      ORDER BY at DESC LIMIT 1) x`, [projectId, roleId]);

  let pending: RoleStanding["pending"] = null;
  if (role.state === "candidate" || role.state === "deferred") {
    const { rows: [proposed] } = await pool.query(`SELECT revision_id,version,actor_id,reason,created_at_utc FROM role_revision
      WHERE project_id=$1 AND role_id=$2 AND state='candidate' ORDER BY version DESC LIMIT 1`, [projectId, roleId]);
    const { rows: [deferred] } = role.state === "deferred" ? await pool.query(`SELECT actor_id,reason,created_at_utc FROM role_decision
      WHERE project_id=$1 AND role_id=$2 AND revision_id=$3`, [projectId, roleId, role.currentRevisionId]) : { rows: [] };
    pending = { revisionId: role.currentRevisionId, version: role.version, state: role.state,
      proposedBy: proposed?.actor_id ?? role.proposedBy, proposedAtUtc: iso(proposed?.created_at_utc ?? role.createdAtUtc),
      reason: proposed?.reason ?? "", deferred: deferred ? { actorId: deferred.actor_id, reason: deferred.reason, atUtc: iso(deferred.created_at_utc) } : null };
  }

  const firstTaskId: string | undefined = accepted?.first_task_id ?? role.proposal.firstTaskId;
  const { rows: [first] } = firstTaskId ? await pool.query(`SELECT task_id,title,state FROM task WHERE project_id=$1 AND task_id=$2`,
    [projectId, firstTaskId]) : { rows: [] };
  const { rows: tasks } = await pool.query(`SELECT state,count(*)::int n FROM task WHERE project_id=$1 AND owner=$2 GROUP BY state`, [projectId, roleId]);
  const roleRuns = `FROM runtime_run u JOIN runtime_session s ON s.project_id=u.project_id AND s.session_id=u.session_id
    WHERE u.project_id=$1 AND s.role_id::text=$2 AND ($4::uuid[] IS NULL OR u.session_id=ANY($4::uuid[]))`;
  const { rows: runs } = await pool.query(`SELECT u.state,count(*)::int n ${roleRuns} AND u.created_at>=$3 GROUP BY u.state`,
    [projectId, roleId, sinceUtc, scope]);
  const { rows: [delivered] } = await pool.query(`WITH d AS (SELECT d.delivery_id,d.task_id FROM delivery d
      JOIN (SELECT u.run_id ${roleRuns}) u ON u.run_id=d.run_id WHERE d.project_id=$1 AND d.created_at>=$3)
    SELECT (SELECT count(*)::int FROM d) count, (SELECT count(DISTINCT task_id)::int FROM d) tasks,
      (SELECT count(*)::int FROM (SELECT task_id FROM d GROUP BY task_id HAVING count(*)>1) x) reworked,
      (SELECT count(DISTINCT c.delivery_id)::int FROM consumer_observation c JOIN d USING(delivery_id)
        WHERE c.project_id=$1 AND c.result='used') used`, [projectId, roleId, sinceUtc, scope]);

  const sessions: RoleStanding["sessions"] = [];
  const closedSessions: RoleStanding["sessions"] = [];
  for (const { closed, ...session } of await roleDescriptionDeliveries(pool, projectId, roleId)) {
    if (scope && !scope.includes(session.sessionId)) continue;
    (closed ? closedSessions : sessions).push(session);
  }
  return {
    projectId, roleId, windowDays: days, sinceUtc,
    effective: accepted ? { revisionId: accepted.revision_id, version: accepted.version, state: accepted.state, decision: accepted.decision,
      actorId: accepted.actor_id, reason: accepted.reason, atUtc: iso(accepted.at) } : null,
    pending, sessions, closedSessions, sessionScope: scope === null ? "project" : "restricted",
    evidence: {
      firstTask: first ? { id: first.task_id, title: first.title, state: first.state } : null,
      tasks: counts(tasks), runs: counts(runs),
      deliveries: { count: delivered.count, tasks: delivered.tasks, reworkedTasks: delivered.reworked, used: delivered.used },
    },
  };
}
