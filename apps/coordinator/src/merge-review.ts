import { pullRequestUrl } from "@evoloop/contracts";
import type { Pool } from "pg";

const reviewerRole = "b14ec6d9-348a-4737-96c1-42047d023bd8";
const marker = /^架构审核 (\S+) ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}) ([0-9a-f]{40}) (通过|要改|要使用者定|不通过)$/;
const linesOf = (text: string | null) => text?.split(/\r\n|\r|\n/) ?? [];
/**
 * What a review says of the checks themselves, in a line of its own under the verdict: 没有, 有，…, or 说不准，…. Every other line that has
 * the word is handed on whole. The gate judges the words: anything but 没有 is asked about.
 */
const relaxed = (lines: string[]) => lines.flatMap(line => {
  const text = line.replace(/\*\*|`/g, "").trim(), said = /^(?:[-*+>#\s]|\d{1,3}[.、)])*放松检查\s*[：:]?(.*)$/.exec(text);
  return text.includes("放松检查") ? [(said ? said[1]! : text).trim().slice(0, 600)] : [];
});

export async function mergeReviewFacts(pool: Pool, projectId: string, repository: string, pr: number, leaderActorId: string | null) {
  const ref = repository.toLowerCase() + "#" + pr;
  const nominations = await pool.query<{
    taskId:string; taskRevisionId:string; senderActorId:string; senderClass:string; messageId:string;
  }>(`
    SELECT m.context_task_id AS "taskId", m.context_task_revision_id AS "taskRevisionId",
           m.sender_actor_id AS "senderActorId", m.nominator_class AS "senderClass", m.message_id AS "messageId"
    FROM session_message_review_nomination m JOIN task_revision t ON t.project_id=m.project_id
      AND t.task_id=m.context_task_id AND t.revision_id=m.context_task_revision_id
    WHERE m.project_id=$1 AND m.review_ref=$2
    ORDER BY m.created_at,m.message_id
  `, [projectId, ref]);

  const signed = await pool.query<{
    delivery_id:string; submitted_by:string; at:string; role_revision_id:string; session_id:string; evidence:string; result:string;
  }>(`
    SELECT s.delivery_id, s.submitted_by, s.session_id, effective.revision_id AS role_revision_id,
           to_char(s.created_at_utc AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
           d.technical_evidence AS evidence,d.technical_result AS result
    FROM ordinary_run_submission s
    JOIN runtime_run u USING (project_id,run_id,session_id,task_id,task_revision_id)
    JOIN delivery d ON d.project_id=s.project_id AND d.delivery_id=s.delivery_id AND d.run_id=s.run_id
      AND d.task_id=s.task_id AND d.actor_id=s.submitted_by AND d.submitted_by_actor_id=s.submitted_by
    JOIN role_session_binding b ON b.project_id=s.project_id AND b.session_id=s.session_id
      AND b.role_id=$2 AND b.created_at_utc<=s.created_at_utc
    CROSS JOIN LATERAL (
      SELECT r.revision_id FROM role_revision r WHERE r.project_id=b.project_id AND r.role_id=b.role_id
        AND r.created_at_utc<=s.created_at_utc AND r.state IN ('trial','active')
        AND (r.revision_id=b.role_revision_id OR EXISTS (SELECT 1 FROM role_decision a
          WHERE (a.project_id,a.role_id,a.revision_id)=(r.project_id,r.role_id,r.revision_id)
            AND a.decision='accept-trial' AND a.created_at_utc<=s.created_at_utc)
          OR EXISTS (SELECT 1 FROM role_trial_review v
          WHERE (v.project_id,v.role_id,v.revision_id)=(r.project_id,r.role_id,r.revision_id)
            AND v.decision IN ('activate','continue-trial') AND v.created_at_utc<=s.created_at_utc))
      ORDER BY r.version DESC LIMIT 1
    ) effective
    WHERE s.project_id=$1 AND s.state='sealed' AND strpos(d.technical_evidence,$3)>0
      AND NOT EXISTS (SELECT 1 FROM role_trial_review v WHERE v.project_id=b.project_id AND v.role_id=b.role_id
        AND v.decision IN ('merge','retire') AND v.created_at_utc<=s.created_at_utc)
    ORDER BY s.created_at_utc DESC,s.submission_id DESC
  `, [projectId, reviewerRole, "架构审核 " + ref + " "]);
  const reviews = [];
  for (const row of signed.rows) {
    // One report can review several pull requests: what stands under a verdict, down to the next one, is said of that verdict's.
    const lines = linesOf(row.evidence);
    for (const [at, line] of lines.entries()) {
      const match = marker.exec(line), next = lines.findIndex((other, n) => n > at && marker.test(other));
      if (match?.[1] !== ref) continue;
      reviews.push({
        taskId:match[2]!, head:match[3]!, verdict:match[4]!, passed:match[4] === "通过" && row.result === "passed",
        deliveryId:row.delivery_id, reviewer:row.submitted_by, at:row.at, sessionId:row.session_id, roleRevisionId:row.role_revision_id,
        relaxed:relaxed(lines.slice(at + 1, next < 0 ? undefined : next)),
      });
    }
  }
  // A reviewer may also record the verdict directly on the reviewed Delivery (a Flow review step, migration 184): the
  // commit is that Delivery's artifact_revision and the PR its artifact_ref. The reviewer qualifies as for a line: one of
  // the observer's seats in the team revision in effect then (members with that actorId) is a Session bound to the role by
  // then (the binding's own actor_id is whoever bound it, not the seat), under a trial or active revision in effect then,
  // of a role not merged or retired by then.
  const recorded = await pool.query<{
    task_id:string; head:string; verdict:string; delivery_id:string; reviewer:string; at:string; session_id:string; role_revision_id:string;
    evidence:string | null; reason:string | null;
  }>(`
    SELECT DISTINCT ON (o.observation_id) o.task_id, d.artifact_revision AS head, o.review_verdict AS verdict, o.delivery_id,
           o.actor_id AS reviewer, o.evidence, o.reason, b.session_id, effective.revision_id AS role_revision_id,
           to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
    FROM consumer_observation o
    JOIN delivery d ON d.project_id=o.project_id AND d.delivery_id=o.delivery_id
    CROSS JOIN LATERAL (
      SELECT (m->>'sessionId')::uuid AS session_id FROM team_revision t CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') m
      WHERE t.project_id=o.project_id AND t.spec IS NOT NULL AND m->>'actorId'=o.actor_id AND m->>'sessionId' IS NOT NULL
        AND t.version=(SELECT max(x.version) FROM team_revision x WHERE x.project_id=o.project_id AND x.at<=o.created_at)
    ) seat
    JOIN role_session_binding b ON b.project_id=o.project_id AND b.session_id=seat.session_id AND b.role_id=$2 AND b.created_at_utc<=o.created_at
    CROSS JOIN LATERAL (
      SELECT r.revision_id FROM role_revision r WHERE r.project_id=b.project_id AND r.role_id=b.role_id
        AND r.created_at_utc<=o.created_at AND r.state IN ('trial','active')
        AND (r.revision_id=b.role_revision_id OR EXISTS (SELECT 1 FROM role_decision a
          WHERE (a.project_id,a.role_id,a.revision_id)=(r.project_id,r.role_id,r.revision_id)
            AND a.decision='accept-trial' AND a.created_at_utc<=o.created_at)
          OR EXISTS (SELECT 1 FROM role_trial_review v
          WHERE (v.project_id,v.role_id,v.revision_id)=(r.project_id,r.role_id,r.revision_id)
            AND v.decision IN ('activate','continue-trial') AND v.created_at_utc<=o.created_at))
      ORDER BY r.version DESC LIMIT 1
    ) effective
    WHERE o.project_id=$1 AND o.review_verdict IS NOT NULL AND o.observer=o.actor_id
      AND NOT EXISTS (SELECT 1 FROM role_trial_review v WHERE v.project_id=b.project_id AND v.role_id=b.role_id
        AND v.decision IN ('merge','retire') AND v.created_at_utc<=o.created_at)
      AND right(lower(rtrim(d.artifact_ref,'/')),length($3))=$3
      AND d.artifact_revision ~ '^[0-9a-f]{40}$'
    ORDER BY o.observation_id, b.created_at_utc DESC
  `, [projectId, reviewerRole, "/" + repository.toLowerCase() + "/pull/" + pr]);
  const words: Record<string,string> = {pass:"通过", changes:"要改", reject:"不通过", owner:"要使用者定"};
  for (const row of recorded.rows) reviews.push({
    taskId:row.task_id, head:row.head, verdict:words[row.verdict]!, passed:row.verdict === "pass",
    deliveryId:row.delivery_id, reviewer:row.reviewer, at:row.at, sessionId:row.session_id, roleRevisionId:row.role_revision_id,
    relaxed:relaxed([...linesOf(row.evidence), ...linesOf(row.reason)]),
  });
  // A Task registered after its pull request was opened is named nowhere in the description: which Tasks handed it in is known here.
  const path = "/" + repository.toLowerCase() + "/pull/" + pr;
  const delivered = await pool.query<{ task_id:string; artifact_ref:string }>(`SELECT DISTINCT task_id,artifact_ref FROM delivery
    WHERE project_id=$1 AND strpos(lower(artifact_ref),$2)>0 ORDER BY task_id`, [projectId, path]);
  const deliveredBy = [...new Set(delivered.rows.filter(row => pullRequestUrl(row.artifact_ref)?.endsWith(path)).map(row => row.task_id))];
  // Newest first across both sources, as the gate reads them.
  reviews.sort((a, b) => b.at.localeCompare(a.at));
  return { projectId, repository, pr, roleId:reviewerRole, leaderActorId, nominations:nominations.rows,
    nominatedTasks:[...new Set(nominations.rows.map(row => row.taskId))], reviews, deliveredBy };
}
