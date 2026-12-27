import type { Pool, PoolClient } from "pg";
import type { LeaderNoticeKind } from "@evoloop/contracts/leader-notices";
import type { LeaderNoticeCandidate, SquadRaiseReason, UnsettledSquadNotice } from "@evoloop/contracts/leader-notice-packets";

// The notices of a squad's leader (组长), and the one the coordinator gets when they are left lying, passed on or cannot be delivered.
type Db = Pick<Pool | PoolClient, "query">;

/** Whether new notices travel in packets. A leader is only sent packets, so without them everything goes on going to the coordinator. */
export async function packetsOn(db: Db, projectId: string): Promise<boolean> {
  return (await db.query("SELECT enabled FROM leader_notice_packet_mode WHERE project_id=$1", [projectId])).rows[0]?.enabled === true;
}

/** Who handed the Task of `n` out, took it back or moved it to another state from then on. Editing its text is no move. */
const movedBySql = (n: string, from: string) => `ARRAY(SELECT a.actor_id FROM task_session_assignment_revision a WHERE a.project_id=${n}.project_id AND a.task_id=${n}.task_id
          AND a.state IN ('assigned','released') AND a.updated_at>=${from}
        UNION SELECT r.actor_id FROM task_revision r JOIN task_revision b ON b.project_id=r.project_id AND b.task_id=r.task_id AND b.version=r.version-1
          WHERE r.project_id=${n}.project_id AND r.task_id=${n}.task_id AND r.created_at>=${from} AND r.state<>b.state)`;
/** The leader has decided about notice `o`, or its Task has ended. */
const settledSql = `(COALESCE((SELECT x.state='handled' AND x.disposition='handled' FROM leader_notice_packet_item x WHERE x.project_id=o.project_id AND x.notice_id=o.notice_id
        ORDER BY x.created_at DESC,x.packet_id DESC LIMIT 1),false) OR EXISTS(SELECT 1 FROM task t WHERE t.project_id=o.project_id AND t.task_id=o.task_id AND t.state IN ('done','cancelled')))`;

/** The leader has passed on the notice with this id: what the coordinator is told about it is the leader's word then, whatever it was written for. */
export const passedOnSql = (project: string, notice: string) => `EXISTS(SELECT 1 FROM leader_notice_packet_item x JOIN operation_journal j ON j.project_id=x.project_id AND j.operation_id=x.last_operation_id
        WHERE x.project_id=${project} AND x.notice_id=${notice} AND j.command_type='leader.notice.raise')`;

/** Of a `squad_raised` notice `n`: the notice it is about, what the leader wrote about it last and in which packet, and whether it has been dealt with since. */
export const raisedSql = `CASE WHEN n.kind='squad_raised' THEN (SELECT jsonb_build_object('kind',o.kind,'occurredAt',o.occurred_at,'words',w.handled_reason,'packetId',w.packet_id,
        'passedOn',${passedOnSql("o.project_id", "o.notice_id")},'settled',${settledSql} OR COALESCE(o.receiver_actor_id=ANY(${movedBySql("o", "n.occurred_at")}),false))
      FROM leader_result_notice o LEFT JOIN LATERAL (SELECT x.handled_reason,x.packet_id FROM leader_notice_packet_item x WHERE x.project_id=o.project_id AND x.notice_id=o.notice_id
        AND x.handled_reason IS NOT NULL ORDER BY x.created_at DESC,x.packet_id DESC LIMIT 1) w ON true
      WHERE o.project_id=n.project_id AND o.notice_id=n.source_event_id) END`;
export function raisedOf(sourceRef: string, row: { kind: LeaderNoticeKind; occurredAt: string; words: string | null; packetId: string | null; passedOn: boolean; settled: boolean }): NonNullable<LeaderNoticeCandidate["raised"]> {
  const [, squad, why] = sourceRef.split(":") as [string, string, SquadRaiseReason];
  return { squad, why: row.passedOn ? "raised" : why, kind: row.kind, occurredAt: new Date(row.occurredAt).toISOString(), words: row.words, packetId: row.packetId, settled: row.settled };
}

/**
 * One per notice: the notice it is about is its source event. The leader's stays where it is. "Left lying" and "out of reach" are not written once it has been
 * dealt with, also when that happened a moment ago.
 */
export async function raiseSquadNotice(db: Db, projectId: string, input: { noticeId: string; squad: string; why: SquadRaiseReason; actorId: string | null; sessionId: string | null }): Promise<boolean> {
  const done = async () => !!(await db.query("SELECT 1 FROM leader_result_notice WHERE project_id=$1 AND kind='squad_raised' AND source_event_id=$2", [projectId, input.noticeId])).rowCount;
  if (await done()) return false;
  const { rowCount } = await db.query(`SELECT enqueue_leader_result_notice(o.project_id,'squad_raised',o.notice_id,o.task_id,o.task_revision_id,$3::uuid,$4,$5,now())
    FROM leader_result_notice o WHERE o.project_id=$1 AND o.notice_id=$2 AND ($6 OR NOT ${settledSql})`,
  [projectId, input.noticeId, input.sessionId, input.actorId, `squad:${input.squad}:${input.why}`, input.why === "raised" || input.why === "used"]);
  return !!rowCount;
}

/** What says whose each of these Tasks is (`TaskPlace` of core/squads.ts), read at once: a pile of notices is asked about every two seconds. */
export async function taskPlaces(db: Db, projectId: string, taskIds: readonly string[]) {
  const { rows } = await db.query(`SELECT t.task_id,t.owner,h.state AS handoff_state,h.recipient_actor_id AS handoff_to,a.state,a.target_kind,a.target_id,a.recipient_actor_id
    FROM task t LEFT JOIN task_session_assignment a ON a.project_id=t.project_id AND a.task_id=t.task_id
    LEFT JOIN LATERAL (SELECT x.state,x.recipient_actor_id FROM task_handoff_revision x WHERE x.project_id=t.project_id AND x.task_id=t.task_id ORDER BY x.version DESC LIMIT 1) h ON true
    WHERE t.project_id=$1 AND t.task_id=ANY($2::uuid[])`, [projectId, taskIds]);
  return new Map(rows.map(r => [String(r.task_id), { owner: String(r.owner), handoff: r.handoff_state ? { state: String(r.handoff_state), recipientActorId: String(r.handoff_to) } : null,
    assignment: r.state ? { state: String(r.state), target: { kind: String(r.target_kind), ...(r.target_kind === "owned" && { sessionId: String(r.target_id) }) }, recipientActorId: r.recipient_actor_id as string | null } : null }]));
}

const listSql = (value: string) => `jsonb_array_elements(CASE WHEN jsonb_typeof(${value})='array' THEN ${value} ELSE '[]'::jsonb END)`;
/** SQL: by the team file of that moment, this Session was the one of a squad's leader. */
export const ledASquadSql = (project: string, session: string, at: string): string => `EXISTS(SELECT 1
  FROM (SELECT r.spec FROM team_revision r WHERE r.project_id=${project} AND r.at<=${at} ORDER BY r.version DESC LIMIT 1) t
  CROSS JOIN LATERAL ${listSql("t.spec->'squads'")} q CROSS JOIN LATERAL ${listSql("t.spec->'members'")} m
  WHERE m.value->>'name'=q.value->>'lead' AND m.value->>'sessionId'=${session}::text)`;

/**
 * Since when each squad that has a leader now has had one without a break. What happened before that is not the leader's: a project that never sent its
 * digest notices would otherwise hand the leader all of them, from the first day on, the moment the squad is written.
 */
export async function squadsLedSince(db: Db, projectId: string): Promise<Map<string, string>> {
  const squads = (spec: string) => listSql(`${spec}->'squads'`);
  const { rows } = await db.query(`SELECT q.value->>'name' AS name,(SELECT min(r.at) FROM team_revision r WHERE r.project_id=$1 AND r.version>COALESCE(
      (SELECT max(o.version) FROM team_revision o WHERE o.project_id=$1 AND NOT EXISTS(SELECT 1 FROM ${squads("o.spec")} s
        WHERE s.value->>'name'=q.value->>'name' AND s.value ? 'lead')),0)) AS since
    FROM (SELECT spec FROM team_revision WHERE project_id=$1 ORDER BY version DESC LIMIT 1) l CROSS JOIN LATERAL ${squads("l.spec")} q
    WHERE q.value ? 'lead'`, [projectId]);
  return new Map(rows.map(r => [String(r.name), (r.since as Date).toISOString()]));
}

/**
 * Notices of these kinds that a squad's leader has or should get, are not settled, and that the coordinator was not told of. `from`: the earliest a squad has
 * had a leader (null: no squad has one now, and only what an earlier leader still holds is looked for). What the coordinator holds is left out, and so is a Task
 * that has ended. A Task counts as moved by whoever handed it out, took it back or changed its state; editing its text does not count.
 */
export async function unsettledSquadNotices(db: Db, projectId: string, kinds: readonly LeaderNoticeKind[], from: string | null): Promise<UnsettledSquadNotice[]> {
  const { rows } = await db.query(`SELECT n.notice_id,n.kind,n.task_id,n.task_revision_id,n.occurred_at,n.receiver_actor_id,h.held_by,
      COALESCE(i.state IN ('delivered','seen') OR i.read_before,false) AS reached,EXTRACT(EPOCH FROM (now()-w.since)) AS waited_seconds,
      ${movedBySql("n", "w.since")} AS moved_by
    FROM leader_result_notice n
    JOIN task t ON t.project_id=n.project_id AND t.task_id=n.task_id AND t.state NOT IN ('done','cancelled')
    LEFT JOIN LATERAL (SELECT x.state,x.read_before,x.disposition,x.defer_until,p.state AS packet_state,p.squad
      FROM leader_notice_packet_item x JOIN leader_notice_packet p ON p.project_id=x.project_id AND p.packet_id=x.packet_id
      WHERE x.project_id=n.project_id AND x.notice_id=n.notice_id ORDER BY x.created_at DESC,x.packet_id DESC LIMIT 1) i ON true
    CROSS JOIN LATERAL (SELECT i.state IN ('pending','delivered','seen') OR (i.state='unknown' AND i.packet_state='blocked') AS held) k
    CROSS JOIN LATERAL (SELECT CASE WHEN k.held THEN i.squad END AS held_by) h
    CROSS JOIN LATERAL (SELECT GREATEST(n.occurred_at,(SELECT max(x.defer_until) FROM leader_notice_packet_item x
      WHERE x.project_id=n.project_id AND x.notice_id=n.notice_id AND x.disposition='deferred')) AS since) w
    WHERE n.project_id=$1 AND n.kind=ANY($2::text[]) AND n.via_packet AND n.blocked_reason IS NULL AND n.state IN ('pending','linked')
      AND ($3::timestamptz IS NOT NULL OR EXISTS(SELECT 1 FROM leader_notice_packet s WHERE s.project_id=$1 AND s.squad IS NOT NULL))
      AND (h.held_by IS NOT NULL OR (NOT COALESCE(k.held,false) AND n.occurred_at>=$3::timestamptz
        AND (i.state IS NULL OR i.state='unknown' OR (i.state='handled' AND i.disposition='deferred'))))
      AND w.since<=now()
      AND NOT EXISTS(SELECT 1 FROM leader_result_notice r WHERE r.project_id=n.project_id AND r.kind='squad_raised' AND r.source_event_id=n.notice_id)
    ORDER BY w.since,n.notice_id`, [projectId, kinds, from]);
  return rows.map(r => ({ noticeId: r.notice_id, kind: r.kind, taskId: r.task_id, taskRevisionId: r.task_revision_id, occurredAt: (r.occurred_at as Date).toISOString(),
    waitedSeconds: Number(r.waited_seconds), heldBy: r.held_by ?? null, reached: r.reached === true, receiverActorId: r.receiver_actor_id ?? null, movedBy: r.moved_by }));
}
