import type { Pool, PoolClient } from "pg";
import type { AssignmentNotice } from "@evoloop/contracts/session-assignments";
import { NEVER_STARTED_FAILURE_CATEGORY, whileReadOnly } from "@evoloop/contracts/session-messages";
import { ONLY_READS_SQL } from "./leader-result-notices.js";

/**
 * An assignment notice is the Session message a `task.assignment.set` wrote under its own operation id, so the journal entry of
 * that id says what the message is. `alias` names the session_message row in the caller's query.
 */
export const isAssignmentNoticeSql = (alias: string): string => `EXISTS(SELECT 1 FROM operation_journal notice_op
  WHERE notice_op.project_id=${alias}.project_id AND notice_op.operation_id=${alias}.operation_id
    AND notice_op.command_type='task.assignment.set')`;

/** Why a withdrawn notice was not sent; saved on the message. */
export const NOTICE_WITHDRAWN_ASSIGNMENT = "ASSIGNMENT_NOTICE_STALE: 分派已经变了，这条分派通知没送到，已作废";
export const NOTICE_WITHDRAWN_TASK = "ASSIGNMENT_NOTICE_STALE: 任务改了，这条分派通知没送到，已作废";

/**
 * Withdraw the Task's assignment notices that are still queued; a notice already being handled is left alone.
 * `keepRetryingFor`: the new assignment is this Session's acceptance, so a notice that was read in a Turn the provider then
 * refused (it waits with retry_at to be sent again) stays: nobody else would wake the Session to go on.
 * Without it the retry_at column is not named, so this also runs on a schema from before that column existed.
 * The version moves by one and updated_at never goes back, as the message trigger requires.
 */
export async function cancelAssignmentNotices(client: PoolClient, projectId: string, taskId: string, reason: string,
  now: string, keepRetryingFor?: string): Promise<number> {
  const values: unknown[] = [projectId, taskId, reason, now];
  if (keepRetryingFor) values.push(keepRetryingFor);
  const result = await client.query(`UPDATE session_message m SET state='cancelled',blocked_reason=$3,version=m.version+1,
      updated_at=GREATEST(m.updated_at,$4::timestamptz)
    WHERE m.project_id=$1 AND m.context_task_id=$2 AND m.target_kind='owned' AND m.state='queued'
      AND ${isAssignmentNoticeSql("m")}${keepRetryingFor ? " AND NOT (m.session_id=$5 AND m.retry_at IS NOT NULL)" : ""}`, values);
  return result.rowCount ?? 0;
}

/** The words a queued message put into a running Turn is cancelled with (see direct-input.ts): the Session did get it. */
const PUT_INTO_A_TURN = "INTERJECTED:";
/** Whoever assigned it to themselves knows; nobody else is to be told. */
export const ASSIGNED_TO_SELF = "派给自己";
/** What a provider or a caller wrote can be long; the reason is one line on a list. */
const short = (text: unknown): string => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || "没写原因";

interface NoticeRow {
  task_id: string; state: "assigned" | "accepted"; target_kind: string; recipient_actor_id: string | null; actor_id: string; changed: boolean; returned: boolean; resident: boolean;
  line_state: "queued" | "suspended" | "starting" | null; suspend_reason: string | null; resumed: boolean | null;
  run_state: string | null; run_started: boolean | null; run_summary: string | null;
  message_id: string | null; message_by: "message" | "line"; message_state: string | null; blocked_reason: string | null; turn_id: string | null; failure: string | null;
  failure_category: string | null; only_reads: boolean;
}

/** A message told its Session once the Turn that carries it began, even if its outcome is in doubt, or when it was put into one that already ran. */
const messageTold = (row: NoticeRow): boolean => row.message_state === "replied" || row.message_state === "completed_without_reply"
  || (row.message_state === "processing" || row.message_state === "unknown") && row.turn_id !== null
  || row.message_state === "cancelled" && !!row.blocked_reason?.startsWith(PUT_INTO_A_TURN);

/** Why a message that did not tell its Session has not, or what is in doubt about one that did. While the Task is in a line, the line itself says what comes next. */
function messageReason(row: NoticeRow): string {
  const next = row.line_state ? "" : "。不会自动再送，要重新派";
  if (row.message_state === "failed") return row.turn_id && row.failure_category !== NEVER_STARTED_FAILURE_CATEGORY ? `那一轮没跑完：${short(row.failure)}。对方可能读过${next}` : `没送进去：${short(row.failure)}${next}`;
  if (row.message_state === "unknown") return row.turn_id ? "那一轮开始了，结果还不清楚。先核对那一轮，别急着重新派" : "送没送到还不清楚。先核对原来那一轮，别急着重新派";
  return row.blocked_reason ?? (row.message_state === "cancelled" ? "通知被取消" : row.message_state === "processing" ? "正在送" : "还在排队");
}

// `delivered` does not say that a confirmation is waited for: a Run in a line begins on an assignment that nobody confirms again.
const WORDS: Record<AssignmentNotice["state"], string> = { none: "没有通知到", undelivered: "没确定送到", delivered: "已送到", confirmed: "对方确认接手了" };
function noticeOf(row: NoticeRow): AssignmentNotice {
  const say = (state: AssignmentNotice["state"], by: AssignmentNotice["by"], reason: string | null, messageId: string | null = null): AssignmentNotice => ({ state, words: WORDS[state], by, messageId, reason });
  const fromMessage = (): AssignmentNotice => messageTold(row) ? say("delivered", row.message_by, row.message_state === "unknown" ? messageReason(row) : null, row.message_id)
    : say(row.message_state === "cancelled" ? "none" : "undelivered", row.message_by, messageReason(row), row.message_id);
  if (row.changed && !row.line_state) return say("none", null, "任务改过，要重新派");
  if (row.state === "accepted" && !row.changed && !row.returned) return say("confirmed", null, null);
  // The line before the Run: work sent back waits here again, and the Run that began was the one before.
  // An entry keeps the number of the request before when it is resumed; only once it is at its turn again does a request count.
  if (row.line_state === "queued") return say("none", "line", "排在队伍里，轮到时会通知");
  if (row.line_state === "suspended") {
    const stopped = `在队伍里停住了：${short(row.suspend_reason)}`;
    if (row.changed || row.resumed) return say("none", "line", stopped);
    if (row.message_state === "failed" || row.message_state === "unknown")
      return { ...fromMessage(), reason: `${stopped}。${messageReason(row)}` };
    return messageTold(row) ? say("delivered", "line", stopped, row.message_id) : say("none", "line", stopped);
  }
  if (row.line_state === "starting") return row.message_id ? fromMessage() : say("none", "line", "轮到了，正在通知");
  if (row.run_started) return say("delivered", "run", null);
  if (row.message_id && messageTold(row)) return fromMessage();
  if (row.run_state === "requested" || row.run_state === "dispatching") return say("undelivered", "run", "Run 还没开始");
  if (row.run_state === "unknown") return say("undelivered", "run", "Run 开没开起来还不清楚。先核对，别急着重新派");
  if (row.run_state) return say("none", "run", `Run 没开起来：${short(row.run_summary)}`);
  if (row.returned) return say("none", null, "交付被退回了，没有自动通知的记录，可能有人手工说过");
  if (row.message_id) return fromMessage();
  return say("none", null, row.resident ? "在常驻队列里排着" : row.target_kind !== "owned" ? "接手方在外部" : !row.recipient_actor_id ? "没写接手人"
    : row.recipient_actor_id === row.actor_id ? ASSIGNED_TO_SELF : "没有自动通知的记录，可能有人手工说过");
}

/** Only not checked yet, which sends nothing back; in a Flow it can, and then a rework entry was made of it. */
const NOT_CHECKED_SQL = `o.result='notUsed' AND o.review_verdict IS NULL AND COALESCE(jsonb_path_exists(o.condition_review,'$.results[*] ? (@.result=="notChecked")'),false)
          AND o.condition_review->>'outsideConditions' IS NULL AND NOT jsonb_path_exists(o.condition_review,'$.results[*] ? (@.result=="failed")')`;

/**
 * What one step of a Flow (`s`) was answered about the latest Delivery: whether each answer sent it back, and when the step last passed. The
 * answers are those `flow_delivery_steps` takes the latest of; a verdict is on a commit, so it may be older than the Delivery.
 */
const STEP_ANSWERS_SQL = `SELECT x.at,x.back,max(x.at) FILTER (WHERE x.good) OVER () AS good_at FROM (
        SELECT v.at,v.verdict IN ('changes','reject') AS back,v.verdict='pass' AS good
          FROM flow_of_delivery(a.project_id,latest.delivery_id) f JOIN flow_review_verdicts v ON v.project_id=a.project_id AND v.task_id=a.task_id AND v.commit=latest.artifact_revision
            AND v.reviewer=ANY(flow_step_actors(a.project_id,ARRAY(SELECT jsonb_array_elements_text(f.spec->'checks'->(s.ord-1)::int->'to')),f.team_version))
          WHERE s.accepts_verdict
        UNION ALL SELECT o.created_at,o.result<>'used' AND NOT (${NOT_CHECKED_SQL}
            AND NOT EXISTS(SELECT 1 FROM session_line_entry e WHERE e.project_id=o.project_id AND e.task_id=a.task_id AND e.rework_observation_id=o.observation_id)),o.result='used'
          FROM consumer_observation o WHERE NOT s.accepts_verdict AND o.project_id=a.project_id AND o.delivery_id=latest.delivery_id AND o.observer=s.actor_id AND o.actor_id=s.actor_id) x`;

/**
 * Whether the latest Delivery is sent back, as the work index has it: a use that was `bad`; for a Task in a Flow, a required step that says so
 * (`flow_delivery_steps`: another step's "used" does not undo it, and a verdict on a commit also stands for the same commit delivered again); for
 * any other, `task_delivery_sent_back`. `since`: the first answer that said so after the last "used", in a Flow after the step's own last pass:
 * saying it once more is not sending it back once more. `at`: the same, unless the assignment was written or confirmed after it: that one is of the
 * work as it came back, and its own notice and confirmation count.
 */
const BACK_SQL = `LEFT JOIN LATERAL (SELECT d.delivery_id,d.created_at,d.artifact_revision FROM delivery d JOIN task_revision dr ON dr.project_id=d.project_id AND dr.task_id=d.task_id AND dr.revision_id=d.task_revision_id
      WHERE d.project_id=a.project_id AND d.task_id=a.task_id ORDER BY dr.version DESC,d.created_at DESC,d.delivery_id DESC LIMIT 1) latest ON t.state='in_progress'
    LEFT JOIN LATERAL (SELECT count(*)>0 AS steps,min(GREATEST(y.at,latest.created_at)) FILTER (WHERE y.back AND (y.good_at IS NULL OR y.at>=y.good_at)) AS at
      FROM flow_delivery_steps(a.project_id,latest.delivery_id) s LEFT JOIN LATERAL (${STEP_ANSWERS_SQL}) y ON s.required AND s.state IN ('failed','changes','reject')) flow ON true
    LEFT JOIN LATERAL (SELECT b.since,CASE WHEN b.since>a.updated_at THEN b.since END AS at FROM (SELECT min(x.at) AS since FROM (
      SELECT u.created_at AS at FROM task_live_use u WHERE u.project_id=a.project_id AND u.delivery_id=latest.delivery_id AND u.result='bad'
      UNION ALL SELECT flow.at
      UNION ALL SELECT o.created_at FROM consumer_observation o WHERE NOT flow.steps AND task_delivery_sent_back(a.project_id,latest.delivery_id)
        AND o.project_id=a.project_id AND o.delivery_id=latest.delivery_id AND o.result<>'used' AND NOT (${NOT_CHECKED_SQL})
        AND o.sequence>COALESCE((SELECT max(g.sequence) FROM consumer_observation g WHERE g.project_id=o.project_id AND g.delivery_id=o.delivery_id AND g.result='used'),0)
      ) x) b) back ON true`;

/**
 * The line's request for the rework, of an entry that is in the line no more. It counts for the assignment it asked about: the line writes that one,
 * for the request and again as it starts, and by hand nobody can while the entry waits. So one written after the entry was taken out, or after its
 * Run was asked for, is another. Reopened, the Task has no Delivery that counts, but it was asked all the same.
 */
const REWORK_REQUEST_SQL = `      UNION ALL
      SELECT w.message_id,w.state,w.blocked_reason,'line' AS by,w.created_at FROM session_line_entry gone JOIN session_message w ON w.project_id=gone.project_id AND w.message_id=gone.message_id
        WHERE line.entry_id IS NULL AND gone.project_id=a.project_id AND gone.session_id=a.target_id AND gone.task_id=a.task_id AND gone.source='rework' AND w.session_id=a.target_id
          AND a.updated_at<=COALESCE((SELECT asked.created_at FROM runtime_run asked WHERE asked.project_id=gone.project_id AND asked.run_id=gone.run_id),gone.updated_at)
          AND (back.since IS NULL OR w.created_at>=back.since)`;

/**
 * Whether whoever each Task is assigned to was told of it, from what is on record: the assignment, the Task's Runs and Deliveries, its
 * entry in a Session line and the message that asks. Every Task of a page in one query. Released assignments are left out.
 *
 * `changed`: the Task was revised after it was assigned. A Run and a Delivery write a revision of their own and leave a confirmed
 * assignment on the one before (runtime/reserve.ts, workflow.ts `delivery.record`); that is the work going on, not a change of it.
 * `returned`: the latest Delivery was sent back after the assignment was written and confirmed (BACK_SQL). Whoever confirmed the work did not
 * thereby hear of that: only what began since tells them: the line's request for the rework and its Run, which say why it came
 * back, or another Run, which only shows that they are at it again.
 * In a Session line nothing is to be assigned again by hand (it is refused), so there the line speaks first.
 * `schema`: one migrated only part of the way has no `task_delivery_sent_back` yet, and there nothing is read as sent back.
 * The version says which assignment a notice is of. Both were written at one time, so the time only spares reading the Session's older messages.
 */
export async function readAssignmentNotices(db: Pick<Pool | PoolClient, "query">, projectId: string, taskIds: string[],
  schema: { liveUse: boolean } = { liveUse: true }): Promise<Map<string, AssignmentNotice>> {
  if (!taskIds.length) return new Map();
  const written = (table: "runtime_run" | "delivery") => `EXISTS(SELECT 1 FROM ${table} w
      WHERE w.project_id=t.project_id AND w.task_id=t.task_id AND w.task_revision_id=t.current_revision_id)`;
  const rows = (await db.query<NoticeRow>(`SELECT a.task_id,a.state,a.target_kind,a.recipient_actor_id,a.actor_id,
      t.state NOT IN ('done','cancelled') AND a.task_revision_id<>t.current_revision_id AND NOT ${written("runtime_run")} AND NOT ${written("delivery")} AS changed,
      back.at IS NOT NULL AS returned,
      EXISTS(SELECT 1 FROM resident_queue_entry e WHERE e.project_id=a.project_id AND e.task_id=a.task_id AND e.state IN ('queued','held','claimed')) AS resident,
      line.state AS line_state,line.suspend_reason,
      CASE WHEN line.state='suspended' THEN (SELECT e.kind FROM session_line_event e WHERE e.project_id=line.project_id AND e.session_id=line.session_id
        AND e.entry_id=line.entry_id AND e.kind IN ('entry.starting','entry.resumed') ORDER BY e.event_seq DESC LIMIT 1)='entry.resumed' END AS resumed,
      run.state AS run_state,run.started AS run_started,run.result_summary AS run_summary,
      m.message_id,m.by AS message_by,m.state AS message_state,m.blocked_reason,${ONLY_READS_SQL} AS only_reads,p.native_turn_id AS turn_id,p.failure,p.failure_category
    FROM task_session_assignment a JOIN task t ON t.project_id=a.project_id AND t.task_id=a.task_id
    LEFT JOIN session_line_entry line ON line.project_id=a.project_id AND line.task_id=a.task_id AND line.state IN ('queued','suspended','starting')
    ${schema.liveUse ? BACK_SQL : "LEFT JOIN LATERAL (SELECT NULL::timestamptz AS at) back ON true"}
    LEFT JOIN LATERAL (
      SELECT r.state,r.result_summary,(r.native_turn_id IS NOT NULL OR r.state IN ('running','completed')) AS started FROM runtime_run r
        WHERE a.target_kind='owned' AND r.project_id=a.project_id AND r.task_id=a.task_id AND r.session_id=a.target_id AND r.created_at>=GREATEST(a.updated_at,back.at)
      ORDER BY started DESC,r.created_at DESC LIMIT 1) run ON true
    LEFT JOIN LATERAL (SELECT * FROM (
      SELECT q.message_id,q.state,q.blocked_reason,'line' AS by,q.created_at FROM session_message q WHERE q.project_id=a.project_id AND q.message_id=line.message_id
      UNION ALL
      SELECT n.message_id,n.state,n.blocked_reason,'message',n.created_at FROM session_message n
        JOIN operation_journal j ON j.project_id=n.project_id AND j.operation_id=n.operation_id
        WHERE line.entry_id IS NULL AND back.at IS NULL AND a.state='assigned' AND n.project_id=a.project_id AND n.target_kind='owned' AND n.session_id=a.target_id
          AND n.context_task_id=a.task_id AND n.created_at>=a.updated_at
          AND j.command_type='task.assignment.set' AND (j.result->>'version')::int=a.version
${schema.liveUse ? REWORK_REQUEST_SQL : ""}
      ) asked ORDER BY by='message' DESC,state IN ('replied','completed_without_reply','processing','unknown') DESC,created_at DESC LIMIT 1) m ON true
    LEFT JOIN LATERAL (SELECT x.native_turn_id,x.failure,x.failure_category FROM session_message_processing x
      WHERE x.project_id=a.project_id AND x.message_id=m.message_id ORDER BY x.started_at DESC LIMIT 1) p ON true
    WHERE a.project_id=$1 AND a.task_id=ANY($2::uuid[]) AND a.state<>'released' AND NOT (a.state='assigned' AND t.state IN ('done','cancelled'))`,
  [projectId, taskIds])).rows;
  return new Map(rows.map(row => [row.task_id, noticeOf({ ...row, blocked_reason: whileReadOnly(row.blocked_reason, row.only_reads) })]));
}
