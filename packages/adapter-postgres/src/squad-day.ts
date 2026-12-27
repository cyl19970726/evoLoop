// What one day was in each squad (docs/architecture/contracts.md, 组). Reads only: no table is its own.
import type { Pool } from "pg";
import type { SquadRaiseReason } from "@evoloop/contracts/leader-notice-packets";
import type { LeaderNoticeKind } from "@evoloop/contracts/leader-notices";
import { flowNameOf, type JudgedStep } from "./numbers.js";
import { passedOnSql, raisedOf, raisedSql } from "./squad-notices.js";

type Of = { taskId: string; title: string };
export interface SquadDayFacts {
  asOf: string;
  closed: Of[];
  /** Every answer to a Delivery that day, oldest first: what somebody who tried or reviewed it said, and how it was in use. */
  answers: Array<Of & ({ use: "good" | "bad" } | Pick<JudgedStep, "result" | "reviewVerdict" | "conditionReview" | "flowName">)>;
  stuck: Array<Of & { kind: LeaderNoticeKind; noticeId: string; since: string; minutes: number; coordinatorTold: boolean }>;
  raised: Array<Of & { squad: string; noticeId: string; kind: LeaderNoticeKind; why: SquadRaiseReason; at: string; words: string | null }>;
  /** `to`: whose packet it went in last, "" for the coordinator's; null: in none yet. `raised`: the coordinator got it from the leader's side. */
  notices: Array<{ taskId: string; to: string | null; raised: boolean }>;
  asked: Array<{ taskId: string }> | null;
}
/** SQL: this notice went to the coordinator on its own, without a packet, and its message was started: one that waits in their Session has told them nothing. */
const aloneSql = (n: string) => `(${n}.state='linked' AND NOT ${n}.via_packet AND EXISTS(SELECT 1 FROM session_message_processing y WHERE y.project_id=${n}.project_id AND y.message_id=${n}.message_id))`;
/** SQL: this notice got through to the coordinator, in a packet of theirs or on its own. */
const reachedSql = (n: string) => `(${aloneSql(n)} OR EXISTS(SELECT 1 FROM leader_notice_packet_item x JOIN leader_notice_packet p
          ON p.project_id=x.project_id AND p.packet_id=x.packet_id WHERE x.project_id=${n}.project_id AND x.notice_id=${n}.notice_id AND p.squad IS NULL
          AND (x.state IN ('delivered','seen','handled') OR x.read_before)))`;

/**
 * `stands`: the kinds that say a Task stands still. One counts until something came of it: whoever had it (the leader, or the coordinator it was raised to)
 * settled it, the Task was handed out, taken back, changed state or was delivered, somebody is at it now, or the very thing it was about is over: asked of
 * the record that thing is kept in, for a check in the views the notice itself was made from. Why a notice has not been sent yet (`blocked_reason`) says nothing about that.
 */
export async function squadDayFacts(pool: Pool, projectId: string, input: { from: string; to: string; stands: readonly LeaderNoticeKind[]; owner: string | null }): Promise<SquadDayFacts> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const day = [projectId, input.from, input.to], asOf = (await client.query("SELECT now() AS as_of")).rows[0].as_of as Date;
    const of = (r: { task_id: string; title: string }): Of => ({ taskId: r.task_id, title: r.title });
    const closed = await client.query(`SELECT DISTINCT c.task_id,t.title FROM task_closure c JOIN task t ON t.project_id=c.project_id AND t.task_id=c.task_id
      WHERE c.project_id=$1 AND c.created_at>=$2 AND c.created_at<$3 AND t.state='done' ORDER BY t.title,c.task_id`, day);
    const answers = await client.query(`SELECT a.*,t.title,${flowNameOf("a.task_id")} AS flow_name FROM (
        SELECT project_id,task_id,created_at,sequence,result,review_verdict,condition_review,NULL AS use FROM consumer_observation WHERE project_id=$1 AND created_at>=$2 AND created_at<$3
        UNION ALL SELECT project_id,task_id,created_at,sequence,NULL,NULL,NULL,result FROM task_live_use WHERE project_id=$1 AND created_at>=$2 AND created_at<$3) a
      JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id ORDER BY a.created_at,a.sequence`, day);
    const stuck = await client.query(`SELECT DISTINCT ON (n.task_id) n.task_id,t.title,n.kind,n.notice_id,min(n.occurred_at) OVER w AS since,
        floor(EXTRACT(EPOCH FROM now()-min(n.occurred_at) OVER w)/60)::int AS minutes,
        (${reachedSql("n")} OR u.notice_id IS NOT NULL AND ${reachedSql("u")}) AS told
      FROM leader_result_notice n
      JOIN task t ON t.project_id=n.project_id AND t.task_id=n.task_id AND t.state NOT IN ('done','cancelled')
      LEFT JOIN leader_result_notice u ON u.project_id=n.project_id AND u.kind='squad_raised' AND u.source_event_id=n.notice_id
      WHERE n.project_id=$1 AND n.kind=ANY($2::text[]) AND n.recovery_replacement_notice_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM leader_notice_packet_item x WHERE x.project_id=n.project_id AND x.notice_id=n.notice_id
          AND (x.state='withdrawn' OR x.disposition='handled') AND NOT ${passedOnSql("n.project_id", "n.notice_id")})
        AND NOT EXISTS(SELECT 1 FROM leader_notice_packet_item x WHERE x.project_id=u.project_id AND x.notice_id=u.notice_id AND x.disposition='handled')
        AND CASE n.kind
          WHEN 'task_attention' THEN NOT EXISTS(SELECT 1 FROM task_attention_item_event e JOIN task_attention_item a ON a.project_id=e.project_id AND a.item_id=e.item_id
            WHERE e.project_id=n.project_id AND e.event_id=n.source_event_id AND a.state='resolved')
          WHEN 'check_not_started' THEN EXISTS(SELECT 1 FROM flow_check_not_started w WHERE w.project_id=n.project_id AND w.message_id=n.source_event_id)
          WHEN 'check_not_recorded' THEN EXISTS(SELECT 1 FROM flow_check_not_recorded w WHERE w.project_id=n.project_id AND w.message_id=n.source_event_id)
          WHEN 'acceptance_blocked' THEN EXISTS(SELECT 1 FROM task_acceptance_relay l WHERE l.project_id=n.project_id AND l.relay_id=n.source_event_id
            AND l.state IN ('pending','blocked') AND l.blocked_reason IS NOT NULL)
          -- Told by the verdict, or by the same commit delivered once more while it waited: the event is an observation or a Delivery.
          WHEN 'review_needs_owner' THEN NOT EXISTS(SELECT 1 FROM delivery d
            JOIN flow_review_verdicts v ON v.project_id=d.project_id AND v.task_id=d.task_id AND v.commit=d.artifact_revision AND v.at>n.occurred_at AND v.verdict<>'owner'
            WHERE d.project_id=n.project_id AND (d.delivery_id=n.source_event_id
              OR d.delivery_id=(SELECT o.delivery_id FROM consumer_observation o WHERE o.project_id=n.project_id AND o.observation_id=n.source_event_id)))
          ELSE true END
        AND NOT EXISTS(SELECT 1 FROM delivery d WHERE d.project_id=n.project_id AND d.task_id=n.task_id AND d.created_at>n.occurred_at)
        AND NOT EXISTS(SELECT 1 FROM task_session_assignment_revision a WHERE a.project_id=n.project_id AND a.task_id=n.task_id
          AND a.state IN ('assigned','released') AND a.updated_at>n.occurred_at)
        AND NOT EXISTS(SELECT 1 FROM task_revision r JOIN task_revision b ON b.project_id=r.project_id AND b.task_id=r.task_id AND b.version=r.version-1
          WHERE r.project_id=n.project_id AND r.task_id=n.task_id AND r.created_at>n.occurred_at AND r.state<>b.state)
        AND NOT EXISTS(SELECT 1 FROM runtime_run x WHERE x.project_id=n.project_id AND x.task_id=n.task_id AND x.state IN ('requested','dispatching','running'))
      WINDOW w AS (PARTITION BY n.task_id) ORDER BY n.task_id,n.occurred_at DESC,n.notice_id`, [projectId, input.stands]);
    const raised = await client.query(`SELECT n.task_id,t.title,n.source_event_id,n.source_ref,n.occurred_at,${raisedSql} AS raised FROM leader_result_notice n
      JOIN task t ON t.project_id=n.project_id AND t.task_id=n.task_id
      WHERE n.project_id=$1 AND n.kind='squad_raised' AND n.occurred_at>=$2 AND n.occurred_at<$3 AND ${reachedSql("n")} ORDER BY n.occurred_at,n.notice_id`, day);
    const notices = await client.query(`SELECT n.task_id,CASE WHEN i.sent THEN COALESCE(i.squad,'') WHEN ${aloneSql("n")} THEN '' END AS went,
        EXISTS(SELECT 1 FROM leader_result_notice u WHERE u.project_id=n.project_id AND u.kind='squad_raised' AND u.source_event_id=n.notice_id AND ${reachedSql("u")}) AS raised
      FROM leader_result_notice n
      LEFT JOIN LATERAL (SELECT x.state,p.squad,(x.state IN ('delivered','seen','handled') OR x.read_before) AS sent FROM leader_notice_packet_item x
        JOIN leader_notice_packet p ON p.project_id=x.project_id AND p.packet_id=x.packet_id
        WHERE x.project_id=n.project_id AND x.notice_id=n.notice_id ORDER BY x.created_at DESC,x.packet_id DESC LIMIT 1) i ON true
      WHERE n.project_id=$1 AND n.kind<>'squad_raised' AND n.occurred_at>=$2 AND n.occurred_at<$3 AND i.state IS DISTINCT FROM 'withdrawn'`, day);
    const asked = input.owner === null ? null : await client.query(`SELECT task_id FROM decision_request
      WHERE project_id=$1 AND created_at>=$2 AND created_at<$3 AND requested_from=$4 AND task_id IS NOT NULL`, [...day, input.owner]);
    await client.query("COMMIT");
    const iso = (at: Date) => at.toISOString();
    return { asOf: iso(asOf), closed: closed.rows.map(of), answers: answers.rows.map(r => ({ ...of(r), ...(r.use ? { use: r.use }
        : { result: r.result, reviewVerdict: r.review_verdict ?? null, conditionReview: r.condition_review ?? undefined, flowName: r.flow_name ?? null }) })),
      stuck: stuck.rows.map(r => ({ ...of(r), kind: r.kind, noticeId: r.notice_id, since: iso(r.since), minutes: r.minutes, coordinatorTold: r.told })),
      raised: raised.rows.map(r => { const { squad, why, kind, words } = raisedOf(r.source_ref, r.raised); return { ...of(r), squad, noticeId: r.source_event_id, kind, why, at: iso(r.occurred_at), words }; }),
      notices: notices.rows.map(r => ({ taskId: r.task_id, to: r.went, raised: r.raised })), asked: asked && asked.rows.map(r => ({ taskId: r.task_id })) };
  } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; } finally { client.release(); }
}
