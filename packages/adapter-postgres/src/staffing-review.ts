// A signed observation, its historical Session attribution and the decision that used it are separate facts.
// Query only the latest eligible Session. Unlinked, declared-agent observations are project evidence gaps:
// never attach their actor to a Session using the current CLI configuration.
import type { PoolClient } from "pg";
import { uncheckedOnlySql } from "./unchecked-review.js";
import type { StaffingReviewFinding, StaffingReviewGroup } from "@evoloop/contracts/staffing";

export async function readStaffingReviews(client: PoolClient, projectId: string, sessionId: string): Promise<StaffingReviewGroup[]> {
  const result = await client.query(`WITH reviews AS (
    SELECT CASE WHEN a.session_id IS NULL THEN 'projectUnattributed' ELSE 'session' END AS scope,
      o.task_id, o.delivery_id, o.observation_id, o.result, o.actor_id, a.relay_id,
      CASE WHEN l.actor_id=o.actor_id AND a.recipient_actor_id=o.actor_id AND o.observer=o.actor_id
        AND l.evidence_level='actor_message_turn' THEN a.session_id END AS signer_session_id,
      c.closure_id, e.entry_id, e.run_id, replacement.delivery_id AS replacement_id, o.created_at,
      CASE
        WHEN o.observer<>o.actor_id OR (l.observation_id IS NOT NULL AND
          (l.actor_id<>o.actor_id OR a.recipient_actor_id<>o.actor_id OR l.evidence_level<>'actor_message_turn'))
          THEN 'signerMismatch'
        WHEN a.session_id IS NULL THEN 'missingSignerSession'
        WHEN author.session_id=a.session_id OR d.submitted_by_actor_id=o.actor_id THEN 'ownDelivery'
        -- Only not checked yet: no rework is owed, so none is missing. Nothing was decided on this answer.
        WHEN e.entry_id IS NULL AND ${uncheckedOnlySql("o")} THEN 'noDecision'
        WHEN o.result IN ('failed','notUsed') AND e.entry_id IS NULL THEN 'missingReworkSource'
        WHEN o.result IN ('failed','notUsed') AND replacement.delivery_id IS NULL THEN 'missingReplacement'
        WHEN o.result='used' AND c.closure_id IS NULL THEN 'noDecision'
        WHEN author.session_id IS NULL THEN 'unknownAuthor'
        WHEN o.result='used' AND (a.state IN ('released','superseded') OR
          (a.stage='candidate' AND EXISTS (SELECT 1 FROM task_acceptance_relay formal
            WHERE formal.project_id=a.project_id AND formal.task_id=a.task_id AND formal.delivery_id=a.delivery_id
              AND formal.stage='formal' AND formal.state NOT IN ('released','superseded'))))
          THEN 'ineffectiveStage'
        WHEN o.result='used' THEN 'closed'
        ELSE 'reworked'
      END AS finding
    FROM consumer_observation o
    JOIN delivery d ON d.project_id=o.project_id AND d.task_id=o.task_id AND d.delivery_id=o.delivery_id
    LEFT JOIN runtime_run author ON author.project_id=d.project_id AND author.task_id=d.task_id AND author.run_id=d.run_id
    LEFT JOIN task_acceptance_observation_link l ON l.project_id=o.project_id AND l.observation_id=o.observation_id
    LEFT JOIN task_acceptance_relay a ON a.project_id=l.project_id AND a.relay_id=l.relay_id
      AND a.task_id=o.task_id AND a.delivery_id=o.delivery_id
    LEFT JOIN task_closure c ON c.project_id=o.project_id AND c.task_id=o.task_id AND c.delivery_id=o.delivery_id
    LEFT JOIN session_line_entry e ON e.project_id=o.project_id AND e.task_id=o.task_id AND e.source='rework'
      AND e.rework_observation_id=o.observation_id AND e.rework_delivery_id=o.delivery_id
    LEFT JOIN LATERAL (
      SELECT new.delivery_id FROM delivery new
      JOIN runtime_run r ON r.project_id=e.project_id AND r.task_id=e.task_id AND r.session_id=e.session_id AND r.run_id=e.run_id
      WHERE new.project_id=r.project_id AND new.task_id=r.task_id AND new.run_id=r.run_id
        AND new.delivery_id<>o.delivery_id AND r.run_id IS DISTINCT FROM d.run_id
      ORDER BY new.created_at,new.delivery_id LIMIT 1
    ) replacement ON true
    WHERE o.project_id=$1 AND o.observer_kind='agent' AND (a.session_id=$2 OR
      (l.observation_id IS NULL AND o.created_at >= (SELECT created_at FROM runtime_session WHERE project_id=$1 AND session_id=$2)
        AND (EXISTS (SELECT 1 FROM task_acceptance_relay pending WHERE pending.project_id=o.project_id
          AND pending.task_id=o.task_id AND pending.delivery_id=o.delivery_id AND pending.session_id=$2 AND pending.recipient_actor_id=o.observer)
        OR o.observer=(SELECT p.consumer FROM task_proposal p
          JOIN task_revision pr ON pr.project_id=p.project_id AND pr.task_id=p.task_id AND pr.revision_id=p.task_revision_id
          JOIN task_revision dr ON dr.project_id=d.project_id AND dr.task_id=d.task_id AND dr.revision_id=d.task_revision_id
          WHERE p.project_id=o.project_id AND p.task_id=o.task_id AND pr.version<=dr.version
          ORDER BY pr.version DESC LIMIT 1))))
  ), ranked AS (
    SELECT *,count(*) OVER (PARTITION BY scope,finding)::int AS count,
      row_number() OVER (PARTITION BY scope,finding ORDER BY created_at DESC,observation_id) AS position FROM reviews
  )
  SELECT * FROM ranked WHERE position<=5 ORDER BY scope,finding,position`, [projectId, sessionId]);

  const groups = new Map<string, StaffingReviewGroup>();
  for (const row of result.rows) {
    const finding: StaffingReviewFinding = row.finding;
    const key = `${row.scope}:${finding}`;
    const group: StaffingReviewGroup = groups.get(key) ?? { finding, scope: row.scope, count: row.count, examples: [] };
    group.examples.push({ taskId: row.task_id, deliveryId: row.delivery_id, observationId: row.observation_id,
      actorId: row.actor_id, observationResult: row.result, signerSessionId: row.signer_session_id, relayId: row.relay_id, closureId: row.closure_id,
      reworkEntryId: row.entry_id, reworkRunId: row.run_id, replacementDeliveryId: row.replacement_id });
    groups.set(key, group);
  }
  return [...groups.values()];
}
