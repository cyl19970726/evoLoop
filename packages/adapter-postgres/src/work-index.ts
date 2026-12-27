import { pendingPersonalReviewSql } from "./team.js";
import { uncheckedOnlySql } from "./unchecked-review.js";
import { claimedQueueAcceptanceSql } from "./queues.js";
import { PREREQUISITE_CHANGE_KINDS_SQL, relatedTaskChangeScope } from "./task-change-scope.js";
import { ASSIGNED_TO_SELF, readAssignmentNotices } from "./assignment-notices.js";
import { mergedPullRequestTasks } from "./own-sessions.js";
import { ownSessionIsDoingIt, ownSessionIsStuck, ownSessionMergedWords, ownSessionSaid } from "@evoloop/contracts/own-session-store";
import type { AssignmentNotice } from "@evoloop/contracts/session-assignments";
import { createHash, randomUUID } from "node:crypto";
import pg, { type Pool, type PoolClient, type QueryResultRow } from "pg";
import { taskInputChanged } from "@evoloop/core/task-input";
import { pullRequestUrl, taskOpinionHandoff, taskOpinionPrompt, type Task, type TaskReaderState, type CommandResult, type Principal } from "@evoloop/contracts";
import type {
  LeaderWorkChange, LeaderWorkChangesPage, LeaderWorkDependenciesCommand, LeaderWorkDocument, LeaderWorkPage,
  LeaderWorkPhase, LeaderWorkPlanCommand, LeaderWorkReviewCommand, LeaderWorkTask,
  LeaderWorkTaskTiming, LeaderWorkTimingInterval, LeaderWorkTimingStage, LeaderWorkWaitingFor,
} from "@evoloop/contracts/work-index";
import { acceptanceReadiness, failedDeliveryNext, preconditionText } from "@evoloop/contracts/acceptance-convention";
import {
  leaderWorkDependenciesCommandSchema, leaderWorkPlanCommandSchema, leaderWorkReviewCommandSchema,
} from "@evoloop/contracts/work-index";
import { DomainError } from "@evoloop/contracts/ports";
import { flowStepText, flowVerdictWords } from "@evoloop/contracts/flow";
import type { LeaderWorkFlowStep } from "@evoloop/contracts/work-index";

type Database = Pick<Pool | PoolClient, "query">;
export type LeaderWorkView = "tasks" | "documents";
export interface LeaderWorkQuery {
  view: LeaderWorkView;
  limit: number;
  cursor?: string;
  includeClosed?: boolean;
  taskId?: string;
}

const phaseOrder: Record<LeaderWorkPhase, number> = {
  unknown: 0, rework: 1, blocked: 2, awaiting_acceptance: 3, awaiting_prerequisite: 4, awaiting_release: 5, awaiting_close: 6,
  awaiting_delivery: 7, awaiting_assignment: 8, ready: 9, running: 10, awaiting_live_use: 11, unassigned: 12, closed: 13, cancelled: 14,
};

interface SnapshotCursor {
  version: 1; view: LeaderWorkView; projectId: string; includeClosed: boolean; taskId?: string;
  sequence: number; offset: number;
}
interface ChangesCursor { version: 1; view: "changes"; projectId: string; sequence: number }

function encodeCursor(value: SnapshotCursor | ChangesCursor): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}
function decodeCursor(value: string | undefined, expected: LeaderWorkView | "changes"): SnapshotCursor | ChangesCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    if (parsed.version !== 1 || parsed.view !== expected || typeof parsed.projectId !== "string" ||
      !Number.isSafeInteger(parsed.sequence) || Number(parsed.sequence) < 0 ||
      parsed.taskId !== undefined && typeof parsed.taskId !== "string" ||
      expected !== "changes" && (!Number.isSafeInteger(parsed.offset) || Number(parsed.offset) < 0))
      throw new Error("invalid");
    return parsed as unknown as SnapshotCursor | ChangesCursor;
  } catch {
    throw new DomainError("INVALID_CURSOR", "待处理工作游标无效；请从第一页重新核对");
  }
}
function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return new Date(value).toISOString();
  throw new DomainError("INVALID_WORK_FACT", "待处理工作时间字段格式无效");
}
function optionalIso(value: unknown): string | null {
  return value === null || value === undefined ? null : iso(value);
}
function int(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

/** The wait that is left once the declared consumer has signed `used` (defect b1f5d4c7). The same order as the `phase` CASE in taskFactsSql. */
function usedWait(row: QueryResultRow): LeaderWorkPhase {
  const waiting = row.follow_up_task_revision_id === row.current_revision_id ? row.follow_up_waiting_on as LeaderWorkWaitingFor | null : null;
  // A declared boundary (`delivered` or `merged`) ends before any release: a publisher does not hold the closure, the check after the release is its own Task (DEC-050).
  if (!row.completion_boundary && (row.current_release_handoff && row.follow_up_task_revision_id === row.current_revision_id || waiting?.kind === "publisher")) return "awaiting_release";
  if (waiting?.kind === "task" && row.waiting_task_open !== false) return "awaiting_prerequisite";
  return "awaiting_close";
}

function hasOlderAssignment(row: QueryResultRow): boolean {
  return (row.assignment_state === "assigned" || row.assignment_state === "accepted") &&
    row.assignment_task_revision_id != null && row.assignment_task_revision_id !== row.current_revision_id;
}

/** A legacy assignment row that could still be a handoff after migration 142. */
const unresolvedHandoffChangeSql = (change: string) => `EXISTS (
  SELECT 1 FROM task_handoff_revision h
  WHERE h.project_id=${change}.project_id AND h.task_id=${change}.task_id AND h.task_id=${change}.entity_id
    AND h.version=${change}.version AND h.at=${change}.changed_at
    AND NOT EXISTS (
      SELECT 1 FROM leader_work_change typed
      WHERE typed.project_id=h.project_id AND typed.task_id=h.task_id
        AND typed.entity_kind='personal_handoff' AND typed.entity_id=h.task_id
        AND typed.version=h.version AND typed.changed_at=h.at
    )
)`;

function taskPhase(row: QueryResultRow): LeaderWorkPhase {
  if (row.phase) return row.phase as LeaderWorkPhase;
  if (row.state === "cancelled") return "cancelled";
  if (row.state === "done" || row.has_closure === true) return "closed";
  if (row.latest_run_state === "unknown") return "unknown";
  if (["requested", "dispatching", "running"].includes(row.latest_run_state ?? "")) return "running";
  if (int(row.pending_impact_count) > 0) return "blocked";
  if ((row.latest_run_state === "failed" || row.latest_run_state === "interrupted") && !row.latest_run_stopped_at) return "rework";
  if ((row.dependency_facts ?? []).some((dependency: { acceptanceSatisfied: boolean }) => !dependency.acceptanceSatisfied)) return "blocked";
  if (row.queue_hold && row.queue_hold !== "awaiting_acceptance") return "blocked";
  if (row.state === "in_progress" && row.latest_run_state === "completed" &&
    (!row.delivery_id || row.delivery_run_id && row.delivery_run_id !== row.latest_run_id ||
      !row.delivery_run_id && (!row.run_updated_at || !row.delivery_created_at ||
        Date.parse(String(row.delivery_created_at)) < Date.parse(String(row.run_updated_at))))) return "awaiting_delivery";
  if (row.observation_result === "failed" &&
    (!row.run_updated_at || !row.observation_created_at ||
      Date.parse(String(row.observation_created_at)) >= Date.parse(String(row.run_updated_at)))) return "rework";
  // A Delivery recorded as failed that its declared consumer has since signed used is not owed back to the author: the consumer's answer settles it (see the SQL twin).
  if (row.delivery_id && row.delivery_result === "failed" && row.consumer_conclusion_result !== "used" &&
    (!row.run_updated_at || !row.delivery_created_at ||
      Date.parse(String(row.delivery_created_at)) >= Date.parse(String(row.run_updated_at)))) return "rework";
  // The declared consumer's latest answer for this Delivery is notUsed or failed (defect a29100df): the acceptance question is answered, the next step is rework, not another acceptance.
  // A newer Delivery has no answer yet, so it is back in 待验收 by itself; this reads the latest answer on the current Delivery only.
  if (row.state === "in_progress" && row.live_use_bad === true) return "rework";
  if (row.state === "in_progress" && row.live_use_waiting === true) return "awaiting_live_use";
  if (row.state === "in_progress" && row.delivery_id && row.consumer_unchecked_only === true) return "awaiting_acceptance";
  if (row.state === "in_progress" && row.delivery_id && (row.consumer_conclusion_result === "notUsed" || row.consumer_conclusion_result === "failed")) return "rework";
  if (row.state === "in_progress" && row.delivery_id && row.consumer_conclusion_result === "used") return usedWait(row);
  if (row.state === "in_progress" && row.delivery_id) return "awaiting_acceptance";
  if (["assigned", "accepted"].includes(row.personal_state)) {
    if (row.personal_revision !== row.current_revision_id) return "blocked";
    return row.personal_state === "assigned" ? "awaiting_assignment" : "ready";
  }
  if (hasOlderAssignment(row)) return "unassigned";
  if (row.assignment_state === "assigned") return "awaiting_assignment";
  if (row.state === "todo" && (!row.assignment_state || row.assignment_state === "released")) return "unassigned";
  return "ready";
}

/** What this schema has: a schema migrated only part of the way is read without Flows (migration 188) or live use (migration 200). */
export interface Schema { flows: boolean; liveUse: boolean; ownSessions: boolean }
export async function readSchema(db: Database): Promise<Schema> {
  const row = (await db.query(`SELECT to_regprocedure('flow_delivery_steps(uuid,uuid)') IS NOT NULL AS flows,
    to_regprocedure('task_handed_over_delivery(uuid,uuid)') IS NOT NULL AS live_use,to_regclass('own_session') IS NOT NULL AS own_sessions`)).rows[0];
  return { flows: row?.flows === true, liveUse: row?.live_use === true, ownSessions: row?.own_sessions === true };
}

/** A dependent is no longer held back by a prerequisite that is handed over and waits for its use (DEC-073). */
const handedOverPrerequisite = (schema: Schema): string =>
  schema.liveUse ? "task_prerequisite_handed_over(d.project_id,d.task_id,d.depends_on_task_id)" : "false";

/**
 * Whether the Task's newest Delivery was sent back: `task_delivery_sent_back` (migration 200), a step its Flow requires, or, with no Flow, the last word of
 * its declared consumer, which nobody else's settles (`consumer_conclusion`). Newest is the order of `task_handed_over_delivery`, of any revision: every
 * Run begins a new one, and what was handed over before it is no `effective_delivery` any more.
 */
const sentBackSql = (schema: Schema): string => !schema.liveUse ? "NULL::boolean" : `CASE WHEN t.state='in_progress' THEN (
        SELECT task_delivery_sent_back(t.project_id,newest.delivery_id) OR COALESCE(CASE WHEN effective_delivery.delivery_id IS NOT NULL THEN flow_gate.returned
            ELSE ${schema.flows ? "(SELECT bool_or(s.required AND s.state IN ('failed','changes','reject')) FROM flow_delivery_steps(t.project_id,newest.delivery_id) s)" : "NULL"} END,
          (SELECT o.result IN ('notUsed','failed') AND o.review_verdict IS DISTINCT FROM 'owner' AND (${uncheckedOnlySql("o")}) IS NOT TRUE FROM consumer_observation o
            WHERE o.project_id=t.project_id AND o.delivery_id=newest.delivery_id
              AND o.observer=(SELECT p.consumer FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id
                AND r.revision_id=p.task_revision_id WHERE p.project_id=t.project_id AND p.task_id=t.task_id ORDER BY r.version DESC LIMIT 1)
            ORDER BY o.sequence DESC LIMIT 1),false)
        FROM (SELECT COALESCE(effective_delivery.delivery_id,(SELECT d.delivery_id FROM delivery d
            JOIN task_revision r ON r.project_id=d.project_id AND r.task_id=d.task_id AND r.revision_id=d.task_revision_id
            WHERE d.project_id=t.project_id AND d.task_id=t.task_id ORDER BY r.version DESC,d.created_at DESC,d.delivery_id DESC LIMIT 1)) AS delivery_id) newest
        WHERE newest.delivery_id IS NOT NULL) IS TRUE ELSE false END`;

function taskFactsSql(includeClosed: boolean, schema: Schema, taskParam?: 2 | 4): string {
  return `WITH facts AS (
    SELECT t.project_id,t.task_id,t.version,t.current_revision_id,t.title,t.kind,t.owner,t.state,
      (SELECT rr.proposal->>'title' FROM role_definition rd JOIN role_revision rr ON rr.project_id=rd.project_id AND rr.role_id=rd.role_id
        AND rr.revision_id=rd.current_revision_id WHERE rd.project_id=t.project_id AND rd.role_id::text=t.owner) AS owner_title,
      tr.content_document_id,tr.content_revision_id,tr.acceptance AS task_acceptance,
      tr.created_at AS business_changed_at,
      first_revision.first_at AS created_at,
      first_run.started_at,
      closure.closed_at AS completed_at,
      personal.state AS personal_state, personal.version AS personal_version, personal.at AS personal_at,
      personal.assigned_by AS personal_dispatcher, (${pendingPersonalReviewSql}) AS personal_review,
      personal.recipient_actor_id AS personal_actor, personal.task_revision_id AS personal_revision,
      assignment.state AS assignment_state,assignment.target_kind AS assignment_target_kind,
      assignment.target_id AS assignment_target_id,assignment.recipient_actor_id AS assignment_recipient_actor_id,
      assignment.task_revision_id AS assignment_task_revision_id,
      effective_run.run_id AS latest_run_id,effective_run.state AS latest_run_state,
      effective_run.stop_requested_at AS latest_run_stopped_at,effective_run.stop_reason AS latest_run_stop_reason,
      effective_run.session_id AS latest_run_session_id,effective_run.native_turn_id AS latest_run_native_turn_id,
      effective_run.updated_at AS run_updated_at,
      effective_delivery.delivery_id,effective_delivery.task_revision_id AS delivery_task_revision_id,
      effective_delivery.technical_result AS delivery_result,effective_delivery.created_at AS delivery_created_at,
      effective_delivery.run_id AS delivery_run_id,effective_delivery.source_run_version AS delivery_run_version,
      effective_delivery.submitted_by_actor_id AS delivery_submitter,effective_delivery.artifact_ref AS delivery_artifact_ref,
      observation.result AS observation_result,observation.observer AS observation_actor_id,
      observation.observer_kind AS observation_kind,observation.created_at AS observation_created_at,
      pending_impact.pending_impact_count,queue_gate.hold_code AS queue_hold,
      consumer_review.unchecked_only AS consumer_unchecked_only,
      line_entry.session_id AS line_session_id,line_entry.state AS line_state,
      CASE WHEN line_entry.source='task_timing' AND line_entry.state='queued' THEN
        (SELECT count(*)::int FROM session_line_entry ahead WHERE ahead.project_id=t.project_id
          AND ahead.session_id=line_entry.session_id AND ahead.state IN ('queued','starting')
          AND ahead.position<=line_entry.position) END AS daily_line_position,
      work_change_latest.work_change_sequence,
      latest_change.sequence AS latest_change_sequence,latest_change.entity_kind AS latest_change_kind,
      latest_change.entity_id AS latest_change_entity_id,latest_change.changed_at AS latest_change_at,
      latest_change.unresolved_handoff AS latest_change_unresolved_handoff,
      dependency_head.version AS dependency_version,
      plan.version AS plan_version,plan.planned_start_at,plan.due_at,plan.priority,plan.actor_id AS plan_actor_id,
      plan.updated_at AS plan_updated_at,
      review_latest.review_id,review_latest.decision AS review_decision,review_latest.actor_id AS review_actor_id,
      review_latest.reason AS review_reason,review_latest.operation_id AS review_operation_id,
      review_latest.created_at AS review_created_at,
      review_latest.reviewed_change_sequence AS review_change_sequence,
      closure.closure_id IS NOT NULL AS has_closure,
      consumer_conclusion.result AS consumer_conclusion_result,flow_gate.steps AS flow_steps,
      ${sentBackSql(schema)} AS sent_back,
      waiting_task.state AS waiting_task_state,waiting_task.open AS waiting_task_open,waiting_task.handed_over AS waiting_task_handed_over,
      waiting_task.task_id AS waiting_task_id,waiting_task.title AS waiting_task_title,waiting_task.owner AS waiting_task_owner,
      declared.completion_boundary,declared.without_pull_request,
      live_use.judged AS live_use_judged_revision_id,live_use.bad AS live_use_bad,live_use.waiting AS live_use_waiting,live_use.handed_at AS live_use_handed_at,
      live_use.plan_by AS live_use_by,live_use.plan_due_at AS live_use_due_at,live_use.plan_where AS live_use_where,
      CASE
        WHEN t.state='cancelled' THEN 'cancelled'
        WHEN t.state='done' OR closure.closure_id IS NOT NULL THEN 'closed'
        WHEN effective_run.state='unknown' THEN 'unknown'
        WHEN effective_run.state IN ('requested','dispatching','running') THEN 'running'
        WHEN pending_impact.pending_impact_count>0 THEN 'blocked'
        -- A Run stopped on request is not failed work: nothing is owed back to the executor, the Task waits for its next Run.
        WHEN effective_run.state IN ('failed','interrupted') AND effective_run.stop_requested_at IS NULL THEN 'rework'
        WHEN dependency_gate.blocked THEN 'blocked'
        WHEN queue_gate.hold_code IS NOT NULL AND queue_gate.hold_code<>'awaiting_acceptance' THEN 'blocked'
        WHEN t.state='in_progress' AND effective_run.state='completed' AND
          (effective_delivery.delivery_id IS NULL OR
           (effective_delivery.run_id IS NOT NULL AND effective_delivery.run_id<>effective_run.run_id) OR
           (effective_delivery.run_id IS NULL AND (effective_run.updated_at IS NULL OR
            effective_delivery.created_at IS NULL OR effective_delivery.created_at<effective_run.updated_at))) THEN 'awaiting_delivery'
        WHEN observation.result='failed' AND
          (effective_run.updated_at IS NULL OR observation.created_at IS NULL OR
           observation.created_at>=effective_run.updated_at) THEN 'rework'
        -- A Delivery whose technical result is failed but whose declared consumer has answered used for it is not rework: the consumer's answer settles the
        -- acceptance question and the Task takes the wait that is left (the used branch below). Only a Delivery nobody signed used is the author's to redo.
        WHEN effective_delivery.delivery_id IS NOT NULL AND effective_delivery.technical_result='failed' AND consumer_conclusion.result IS DISTINCT FROM 'used' AND
          (effective_run.updated_at IS NULL OR effective_delivery.created_at IS NULL OR
           effective_delivery.created_at>=effective_run.updated_at) THEN 'rework'
        -- A used Task (DEC-073): a bad record of real use sends it back; handed over without a good one, it waits for the use.
        WHEN t.state='in_progress' AND live_use.bad THEN 'rework'
        WHEN t.state='in_progress' AND live_use.waiting THEN 'awaiting_live_use'
        -- The declared consumer has answered used for this Delivery: the acceptance question is settled, only a different wait remains (defect b1f5d4c7).
        -- A release handoff (or a publisher wait) comes first, then another Task that is still open; a prerequisite that is already closed is not a wait.
        -- The declared consumer's latest answer for the current Delivery is notUsed or failed: rework, not 待验收 (defect a29100df). A newer Delivery has no answer, so it is awaiting acceptance again.
        -- notUsed only because some conditions could not be checked yet: nothing was sent back, the same Delivery still waits for its consumer (Task 456f01b0).
        WHEN t.state='in_progress' AND effective_delivery.delivery_id IS NOT NULL AND consumer_review.unchecked_only THEN 'awaiting_acceptance'
        WHEN t.state='in_progress' AND effective_delivery.delivery_id IS NOT NULL AND consumer_conclusion.result IN ('notUsed','failed') THEN 'rework'
        WHEN t.state='in_progress' AND effective_delivery.delivery_id IS NOT NULL AND consumer_conclusion.result='used' THEN
          CASE WHEN declared.completion_boundary IS NULL AND (follow_up_wait.release_handoff IS NOT NULL OR follow_up_wait.waiting_on->>'kind'='publisher') THEN 'awaiting_release'
               WHEN follow_up_wait.waiting_on->>'kind'='task' AND waiting_task.open IS NOT FALSE THEN 'awaiting_prerequisite'
               ELSE 'awaiting_close' END
        WHEN t.state='in_progress' AND effective_delivery.delivery_id IS NOT NULL THEN 'awaiting_acceptance'
        WHEN personal.state IN ('assigned','accepted') AND personal.task_revision_id<>t.current_revision_id THEN 'blocked'
        WHEN personal.state='assigned' THEN 'awaiting_assignment'
        WHEN personal.state='accepted' THEN 'ready'
        WHEN assignment.state IN ('assigned','accepted') AND assignment.task_revision_id<>t.current_revision_id THEN 'unassigned'
        WHEN assignment.state='assigned' THEN 'awaiting_assignment'
        WHEN t.state='todo' AND (assignment.state IS NULL OR assignment.state='released') THEN 'unassigned'
        ELSE 'ready'
      END AS phase
    FROM task t
    -- Every one-row-per-Task lookup below is a LATERAL with LIMIT, on a unique key, so that it is asked once per Task by
    -- that key. A plain join leaves the order to the statistics, and after a bulk load the planner still counts one Task in
    -- the project: it then reads the whole table once per Task, minutes on a few thousand (Tasks without statistics).
    JOIN LATERAL (SELECT r.content_document_id,r.content_revision_id,r.acceptance,r.created_at FROM task_revision r
      WHERE r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id LIMIT 1) tr ON true
    LEFT JOIN LATERAL (SELECT min(r.created_at) AS first_at FROM task_revision r
      WHERE r.project_id=t.project_id AND r.task_id=t.task_id) first_revision ON true
    LEFT JOIN LATERAL (SELECT min(e.created_at) AS started_at FROM runtime_record_event e
      JOIN runtime_run r ON r.project_id=e.project_id AND r.run_id=e.run_id
      WHERE e.project_id=t.project_id AND r.task_id=t.task_id AND e.kind='run.bound') first_run ON true
    LEFT JOIN LATERAL (SELECT c.closure_id,c.delivery_id,c.created_at AS closed_at FROM task_closure c
      WHERE c.project_id=t.project_id AND c.task_id=t.task_id
        AND c.task_revision_id=t.current_revision_id
      ORDER BY c.created_at DESC,c.closure_id DESC LIMIT 1) closure ON true
    LEFT JOIN LATERAL (SELECT h.state,h.version,h.recipient_actor_id,h.task_revision_id,h.at,h.assigned_by
      FROM task_handoff_revision h WHERE h.project_id=t.project_id AND h.task_id=t.task_id
      ORDER BY h.version DESC LIMIT 1) personal ON true
    LEFT JOIN LATERAL (SELECT a.state,a.target_kind,a.target_id,a.recipient_actor_id,a.task_revision_id,a.updated_at
      FROM task_session_assignment a
      WHERE a.project_id=t.project_id AND a.task_id=t.task_id
      ORDER BY a.version DESC LIMIT 1) assignment ON true
    LEFT JOIN LATERAL (SELECT d.delivery_id,d.task_revision_id,d.technical_result,d.created_at,d.run_id,d.source_run_version,d.submitted_by_actor_id,d.artifact_ref
      FROM delivery d
      WHERE d.project_id=t.project_id AND d.task_id=t.task_id AND
        ((closure.delivery_id IS NOT NULL AND d.delivery_id=closure.delivery_id) OR
         (closure.delivery_id IS NULL AND d.task_revision_id=t.current_revision_id))
      ORDER BY d.created_at DESC,d.delivery_id DESC LIMIT 1) effective_delivery ON true
    LEFT JOIN LATERAL (SELECT r.run_id,r.session_id,r.native_turn_id,r.state,r.created_at,r.updated_at,r.stop_requested_at,r.stop_reason FROM runtime_run r
      WHERE r.project_id=t.project_id AND r.task_id=t.task_id AND
        (r.task_revision_id=t.current_revision_id OR r.run_id=effective_delivery.run_id OR
         (effective_delivery.delivery_id IS NOT NULL AND r.created_at<=effective_delivery.created_at
          AND NOT EXISTS (SELECT 1 FROM task_revision newer_revision
            WHERE newer_revision.project_id=t.project_id AND newer_revision.task_id=t.task_id
              AND newer_revision.created_at>r.created_at AND newer_revision.state='todo')))
        AND r.state IN ('requested','dispatching','running','unknown','completed','failed','interrupted')
      ORDER BY r.created_at DESC,r.run_id DESC LIMIT 1) effective_run ON true
    LEFT JOIN LATERAL (SELECT o.result,o.observer,o.observer_kind,o.created_at FROM consumer_observation o
      WHERE o.project_id=t.project_id AND o.delivery_id=effective_delivery.delivery_id
      ORDER BY o.sequence DESC LIMIT 1) observation ON true
    LEFT JOIN LATERAL (SELECT o.result FROM consumer_observation o
      WHERE o.project_id=t.project_id AND o.delivery_id=effective_delivery.delivery_id
        AND o.observer=(SELECT p.consumer FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id
          AND r.revision_id=p.task_revision_id WHERE p.project_id=t.project_id AND p.task_id=t.task_id ORDER BY r.version DESC LIMIT 1)
      ORDER BY o.sequence DESC LIMIT 1) declared_conclusion ON true
    -- A Task in a Flow is settled by every required step (188, the function closing uses), not by its one declared consumer.
    LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('checkId',s.check_id,'required',s.required,'verdict',s.accepts_verdict,'state',s.state,
          'actorId',s.actor_id,'sessionId',s.session_id,'observationId',s.observation_id,'unchecked',s.unchecked,
          'decision',(SELECT jsonb_build_object('requestId',q.request_id,'state',q.state,'requestedFrom',q.requested_from) FROM decision_request q
            WHERE s.state='owner' AND q.project_id=t.project_id AND q.request_id=s.observation_id)) ORDER BY s.ord) AS steps,
        bool_or(s.required AND s.state IN ('failed','changes','reject')) AS returned,
        bool_and(s.state='passed') FILTER (WHERE s.required) AS passed
      FROM ${schema.flows ? "flow_delivery_steps(t.project_id,CASE WHEN t.state='in_progress' THEN effective_delivery.delivery_id END)"
        : "(SELECT NULL::int ord,NULL::text check_id,NULL::boolean required,NULL::boolean accepts_verdict,NULL::text state,NULL::text actor_id,NULL::uuid session_id,NULL::uuid observation_id,NULL::boolean unchecked WHERE false)"} s) flow_gate ON true
    LEFT JOIN LATERAL (SELECT CASE WHEN flow_gate.steps IS NULL OR flow_gate.returned AND declared_conclusion.result='notUsed' THEN declared_conclusion.result
        WHEN flow_gate.returned THEN 'failed' WHEN flow_gate.passed THEN 'used' END AS result) consumer_conclusion ON true
    LEFT JOIN LATERAL (SELECT f.waiting_on,f.release_handoff FROM task_attention_follow_up f
      WHERE f.project_id=t.project_id AND f.task_id=t.task_id AND f.task_revision_id=t.current_revision_id LIMIT 1) follow_up_wait ON true
    LEFT JOIN LATERAL (SELECT to_jsonb(p)->>'completion_boundary' AS completion_boundary,
        jsonb_typeof(to_jsonb(p)->'parts')='array' AND NOT jsonb_path_exists(to_jsonb(p)->'parts','$[*] ? (@.kind=="pull_request" && !exists(@.without))') AS without_pull_request FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id
      AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id WHERE p.project_id=t.project_id AND p.task_id=t.task_id ORDER BY r.version DESC LIMIT 1) declared ON true
    LEFT JOIN LATERAL ${schema.liveUse ? `(SELECT
        EXISTS(SELECT 1 FROM task_live_use u WHERE u.project_id=t.project_id AND u.delivery_id=effective_delivery.delivery_id AND u.result='bad') AS bad,
        h.delivery_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM task_live_use u
          WHERE u.project_id=t.project_id AND u.delivery_id=h.delivery_id AND u.result='good') AS waiting,
        h.handed_over_at AS handed_at,p.by_actor_id AS plan_by,p.due_at AS plan_due_at,p.used_where AS plan_where,
        -- Accepted on an older revision and nothing delivered for this one: the revision that was accepted, to compare with the current words.
        CASE WHEN effective_delivery.delivery_id IS NULL THEN (SELECT CASE WHEN o.result='used' THEN d.task_revision_id END FROM delivery d
          JOIN consumer_observation o ON o.project_id=d.project_id AND o.delivery_id=d.delivery_id
          WHERE d.project_id=t.project_id AND d.task_id=t.task_id AND d.task_revision_id<>t.current_revision_id
          ORDER BY d.created_at DESC,o.sequence DESC LIMIT 1) END AS judged
      FROM (SELECT 1) one
      LEFT JOIN task_handover h ON h.project_id=t.project_id AND h.delivery_id=task_handed_over_delivery(t.project_id,t.task_id)
      LEFT JOIN LATERAL (SELECT by_actor_id,due_at,used_where FROM task_live_use_plan
        WHERE project_id=t.project_id AND task_id=t.task_id ORDER BY version DESC LIMIT 1) p ON true
      WHERE declared.completion_boundary='used')`
      : "(SELECT NULL::uuid judged,NULL::boolean bad,NULL::boolean waiting,NULL::timestamptz handed_at,NULL::text plan_by,NULL::timestamptz plan_due_at,NULL::text plan_where WHERE false)"} live_use ON true
    LEFT JOIN LATERAL (SELECT wt.task_id,wt.title,wt.owner,wt.state,
        (wt.state NOT IN ('done','cancelled') AND NOT EXISTS(SELECT 1 FROM task_closure wc
          WHERE wc.project_id=wt.project_id AND wc.task_id=wt.task_id AND wc.task_revision_id=wt.current_revision_id)${schema.liveUse ? `
          AND task_handed_over_delivery(wt.project_id,wt.task_id) IS NULL` : ""}) AS open,
        ${schema.liveUse ? "task_handed_over_delivery(wt.project_id,wt.task_id) IS NOT NULL" : "false"} AS handed_over
      FROM task wt WHERE follow_up_wait.waiting_on->>'kind'='task' AND wt.project_id=t.project_id
        -- Compared as uuid so the primary key finds it; a cast on wt.task_id read every Task of the project for every Task.
        AND wt.task_id=CASE WHEN follow_up_wait.waiting_on->>'id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (follow_up_wait.waiting_on->>'id')::uuid END
      LIMIT 1) waiting_task ON true
    -- The declared consumer's latest observation, as in consumer_conclusion: did it send anything back?
    LEFT JOIN LATERAL (SELECT ${uncheckedOnlySql("o")} AS unchecked_only FROM consumer_observation o
      WHERE o.project_id=t.project_id AND o.delivery_id=effective_delivery.delivery_id
        AND o.observer=(SELECT p.consumer FROM task_proposal p JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id
          AND r.revision_id=p.task_revision_id WHERE p.project_id=t.project_id AND p.task_id=t.task_id ORDER BY r.version DESC LIMIT 1)
      ORDER BY o.sequence DESC LIMIT 1) consumer_review ON true
    LEFT JOIN LATERAL (SELECT count(*)::int AS pending_impact_count FROM impact_review i
      WHERE i.project_id=t.project_id AND i.task_id=t.task_id AND i.state='pending') pending_impact ON true
    LEFT JOIN LATERAL (SELECT l.session_id,l.state,l.source,l.position FROM session_line_entry l
      WHERE l.project_id=t.project_id AND l.task_id=t.task_id AND l.state IN ('queued','starting','suspended') LIMIT 1) line_entry ON true
    LEFT JOIN LATERAL (SELECT e.hold_code FROM resident_queue_entry e
      WHERE e.project_id=t.project_id AND e.task_id=t.task_id AND e.hold_code IS NOT NULL
      ORDER BY e.position,e.entry_id LIMIT 1) queue_gate ON true
    LEFT JOIN LATERAL (SELECT GREATEST(
        COALESCE((SELECT MAX(c.sequence) FROM leader_work_change c
          WHERE c.project_id=t.project_id AND c.task_id=t.task_id),0),
        COALESCE((SELECT MAX(c.sequence) FROM task_dependency d
          JOIN leader_work_change c ON c.project_id=d.project_id AND c.task_id=d.depends_on_task_id
          WHERE d.project_id=t.project_id AND d.task_id=t.task_id
            AND c.entity_kind IN ${PREREQUISITE_CHANGE_KINDS_SQL}),0)
      )::bigint AS work_change_sequence) work_change_latest ON true
    LEFT JOIN LATERAL (SELECT c.sequence,c.entity_kind,c.entity_id,c.changed_at,
        (c.entity_kind='assignment' AND ${unresolvedHandoffChangeSql("c")}) AS unresolved_handoff
      FROM leader_work_change c
      WHERE c.project_id=t.project_id AND c.task_id=t.task_id
      ORDER BY c.sequence DESC LIMIT 1) latest_change ON true
    LEFT JOIN LATERAL (SELECT h.version FROM task_dependency_head h
      WHERE h.project_id=t.project_id AND h.task_id=t.task_id LIMIT 1) dependency_head ON true
    LEFT JOIN LATERAL (SELECT w.version,w.planned_start_at,w.due_at,w.priority,w.actor_id,w.updated_at FROM task_work_plan w
      WHERE w.project_id=t.project_id AND w.task_id=t.task_id LIMIT 1) plan ON true
    LEFT JOIN LATERAL (SELECT r.review_id,r.decision,r.actor_id,r.reason,r.operation_id,r.created_at,
        r.reviewed_change_sequence
      FROM leader_work_review r WHERE r.project_id=t.project_id AND r.task_id=t.task_id
        AND r.task_version=t.version AND r.task_revision_id=t.current_revision_id
        AND NOT EXISTS(SELECT 1 FROM leader_work_change c
          WHERE c.project_id=r.project_id AND c.sequence>r.reviewed_change_sequence
            AND c.entity_kind<>'review'
            AND ${relatedTaskChangeScope("r.project_id", "r.task_id", "c")})
      ORDER BY r.review_sequence DESC LIMIT 1) review_latest ON true
    LEFT JOIN LATERAL (
      SELECT EXISTS (
        SELECT 1 FROM task_dependency d JOIN LATERAL (SELECT p.current_revision_id FROM task p
          WHERE p.project_id=d.project_id AND p.task_id=d.depends_on_task_id LIMIT 1) dt ON true
        WHERE d.project_id=t.project_id AND d.task_id=t.task_id AND NOT (
          EXISTS(SELECT 1 FROM task_closure c
            WHERE c.project_id=d.project_id AND c.task_id=d.depends_on_task_id
              AND c.task_revision_id=dt.current_revision_id)
          OR EXISTS(SELECT 1 FROM resident_queue_claim q
            JOIN resident_queue_attempt a ON a.project_id=q.project_id AND a.claim_id=q.claim_id
            WHERE q.project_id=d.project_id AND q.task_id=d.depends_on_task_id
              AND q.release_kind='accepted' AND a.task_revision_id=dt.current_revision_id)
          OR ${handedOverPrerequisite(schema)})
      ) AS blocked
    ) dependency_gate ON true
    WHERE t.project_id=$1 ${includeClosed ? "" : "AND t.state NOT IN ('done','cancelled')"}
      ${taskParam ? `AND t.task_id=$${taskParam}::uuid` : ""}
  )`;
}

const taskOrderSql = `CASE facts.phase
    WHEN 'unknown' THEN 0 WHEN 'rework' THEN 1 WHEN 'blocked' THEN 2
    WHEN 'awaiting_acceptance' THEN 3 WHEN 'awaiting_prerequisite' THEN 4 WHEN 'awaiting_release' THEN 5 WHEN 'awaiting_close' THEN 6
    WHEN 'awaiting_delivery' THEN 7
    WHEN 'awaiting_assignment' THEN 8 WHEN 'ready' THEN 9 WHEN 'running' THEN 10 WHEN 'awaiting_live_use' THEN 11
    WHEN 'unassigned' THEN 12 WHEN 'closed' THEN 13 WHEN 'cancelled' THEN 14
  END,
  COALESCE(facts.due_at, 'infinity'::timestamptz),COALESCE(facts.priority,99),
  facts.title,facts.task_id`;

function documentFactsSql(includeClosed: boolean): string {
  return `WITH facts AS (
    SELECT d.project_id,d.document_id,d.version,d.title,d.kind,d.status,d.current_revision_id,d.adopted_revision_id,
      current.created_at AS current_at,current.author,first_revision.created_at,
      adopted.created_at AS adopted_at,changed.changed_at
    FROM process_document d
    JOIN LATERAL (SELECT r.created_at,r.author FROM document_revision r WHERE r.project_id=d.project_id
      AND r.document_id=d.document_id AND r.revision_id=d.current_revision_id LIMIT 1) current ON true
    JOIN LATERAL (SELECT min(r.created_at) AS created_at FROM document_revision r
      WHERE r.project_id=d.project_id AND r.document_id=d.document_id) first_revision ON true
    LEFT JOIN LATERAL (SELECT dd.created_at FROM document_decision dd
      WHERE dd.project_id=d.project_id AND dd.document_id=d.document_id
        AND dd.revision_id=d.adopted_revision_id
      ORDER BY dd.created_at DESC,dd.decision_id DESC LIMIT 1) adopted ON true
    LEFT JOIN LATERAL (SELECT max(c.changed_at) AS changed_at FROM leader_work_change c
      WHERE c.project_id=d.project_id AND c.document_id=d.document_id) changed ON true
    WHERE d.project_id=$1 ${includeClosed ? "" : "AND d.status<>'archived'"}
  )`;
}

/** Waiting for a confirmation from somebody who was not told, or in a line that stopped, waits for nothing. (A personal handoff never comes here.) */
function noticeAction(phase: LeaderWorkPhase, notice: AssignmentNotice | undefined, otherwise: string): string {
  if (phase !== "awaiting_assignment" || !notice?.reason || notice.reason === ASSIGNED_TO_SELF) return otherwise;
  return notice.state === "delivered" ? `已通知到，${notice.reason}` : `还没通知到：${notice.reason}`;
}
/** What the service wrote on the Task about the own Session that has it. It counts for the revision it was written on: handing in makes another. */
const ownSessionSays = (row: QueryResultRow, phase: LeaderWorkPhase): string | null =>
  row.follow_up_task_revision_id !== row.current_revision_id || phase !== "ready" && phase !== "rework" || !row.follow_up_action ? null : ownSessionSaid(row.follow_up_action);
/** Its pull request was merged, and it is still to be made or made again: with nothing handed in that holds, nobody is at it any more. */
const wasMerged = (row: QueryResultRow, phase: LeaderWorkPhase): { at: string | null } | null => (phase === "ready" || phase === "rework") && row.own_merged || null;
/** For the rows of one reading, `own_merged` of each: asked only of what is under way. */
export async function readMerged(db: Database, projectId: string, rows: readonly QueryResultRow[], schema: Schema): Promise<Map<string, { at: string | null }>> {
  return schema.ownSessions ? mergedPullRequestTasks(db, projectId, rows.filter(row => row.state === "in_progress").map(row => row.task_id as string)) : new Map();
}
export const ownSessionHasIt = (row: QueryResultRow, phase: LeaderWorkPhase): boolean => !wasMerged(row, phase) && ownSessionSays(row, phase) === ownSessionIsDoingIt;
/** Somebody else has it since, or it is in the line of a Session, or what a person answered is to be looked at: it is not for the lead. */
const givenSince = (row: QueryResultRow): boolean => [row.assignment_state, row.personal_state].some(state => state === "assigned" || state === "accepted") || !!row.personal_review || !!row.line_session_id;
/**
 * With nobody at it, when the Task last came back to the lead: from whoever was given it or ran it, or begun again after it was closed or put back.
 * Null: it never was anybody's, and was begun once. Not the current stage of `taskTiming`, which begins anew when a Task that was given back is reworded.
 */
function cameBackAt(row: QueryResultRow): string | null {
  const events = ((row.timing_events ?? []) as TimingEvent[]).flatMap(event => { const at = validTime(event.at); return at ? [{ ...event, at }] : []; })
    .sort((a, b) => a.at.localeCompare(b.at) || Number(a.taskVersion ?? 0) - Number(b.taskVersion ?? 0));
  const theirs = events.findLast(event => ["assignment", "personal_handoff", "run_terminal"].includes(event.kind))?.at;
  const begun = (event: TimingEvent) => event.kind === "task" && event.state === "in_progress", ended = events.findLastIndex(event => event.kind === "closure" || event.kind === "task" && !begun(event));
  const again = events.slice(0, Math.max(0, ended)).some(begun) ? events.slice(ended + 1).find(begun)?.at : undefined;
  return [theirs, again].filter((at): at is string => !!at).sort().at(-1) ?? null;
}
/** An own Session had it, and the lead is to say what becomes of it: its pull request was merged, or the service wrote that it cannot go on. */
function ownSessionLeft(row: QueryResultRow, phase: LeaderWorkPhase): NonNullable<LeaderWorkTask["ownSessionLeft"]> | null {
  const merged = wasMerged(row, phase);
  return givenSince(row) ? null : merged ? { why: "merged", at: merged.at } : ownSessionSays(row, phase) === ownSessionIsStuck ? { why: "stuck", at: iso(row.follow_up_updated_at) } : null;
}
/** What somebody else wrote of it since it is for the lead: the first sentence. Where it is not known since when, whatever stands there. */
function writtenSince(row: QueryResultRow, at: string | null): string {
  const words = String(row.follow_up_action ?? "").trim(), ours = [ownSessionIsDoingIt, ownSessionIsStuck, ...ownSessionMergedWords].includes(ownSessionSaid(words));
  if (!words || ours || at && Date.parse(iso(row.follow_up_updated_at)) < Date.parse(at)) return "";
  return `；跟进里写的：${words.split(/\r?\n/, 1)[0]!.split(/(?<=[。！？])/u, 1)[0]!.replace(/[。.]$/u, "").slice(0, 120)}`;
}
/** What is next for a Task an own Session has: nothing, it is not to be given to anybody else meanwhile; or the lead's decision, where the Session is stuck or the pull request was merged. Null: it is not for them to say, as once it was given to somebody else. */
function sessionHasIt(row: QueryResultRow, phase: LeaderWorkPhase): string | null {
  const merged = wasMerged(row, phase);
  if (merged) return givenSince(row) ? null : `PR 已经合了，任务还没交付好，等统筹收${writtenSince(row, merged.at)}`;
  if (ownSessionSays(row, phase) === ownSessionIsStuck) return "会话接着做不下去，原因由服务发给统筹：等统筹定换什么做法，或者取消";
  if (!ownSessionHasIt(row, phase)) return null;
  return phase === "ready" ? "一个会话在做，等它交付；不用再派人" : "会话在改，等它再交，不用另外安排返工";
}
function taskAction(phase: LeaderWorkPhase): string {
  switch (phase) {
    case "unknown": return "先按原 Run 与 operation 对账；结果不明时不要重复派发";
    case "rework": return "核对失败结果与当前交付，在原 Task 安排明确返工";
    case "blocked": return "先处理待复核依据、依赖或队列阻断，再决定承接";
    case "awaiting_delivery": return "核对 Run 终态与本人提交；缺交付时保留缺口，不猜结果";
    case "awaiting_acceptance": return "由声明验收责任者核对当前交付与实际使用";
    case "awaiting_prerequisite": return "验收人已经验收通过；等所列前置任务完成后再关闭，不需要再验收";
    case "awaiting_release": return "验收人已经验收通过；等发布的人发布，之后再关闭，不需要再验收";
    case "awaiting_close": return "验收人已经验收通过；只差负责关闭的人按验收结论关闭，不需要再验收";
    case "awaiting_live_use": return "交了，等真用：不占执行者，不用派活、不催；约定的使用者用过后记一条真用记录，记的是“好”才能关闭";
    case "ready": return "核对当前版本后按既有 assignment/queue 规则安排执行";
    case "awaiting_assignment": return "等待承接者确认当前 assignment 与 Task 修订";
    case "running": return "等待当前 Run 的真实终态，运行结束不代表验收";
    case "unassigned": return "负责人选择真实 Role/Session 并按当前版本正式分派";
    case "closed": return "查看固定交付、使用与关闭证据";
    case "cancelled": return "如需继续，先核对取消理由并重新打开";
  }
}

/** An open Task whose accepted delivery no longer counts says so first, so it does not read as if nothing had been done. */
function voidedAction(row: QueryResultRow, phase: LeaderWorkPhase, base: string): string {
  return row.live_use_voided === true && phase !== "closed" && phase !== "cancelled" ? `任务改过了，上次的验收不算，要重新交付。${base}` : base;
}

/** Waiting for real use: say what the arranger still owes, or that the agreed date has passed. */
function liveUseAction(row: QueryResultRow, phase: LeaderWorkPhase, base: string, observedAt: string): string {
  if (phase !== "awaiting_live_use") return base;
  if (!row.live_use_by) return "交了，还没说约谁、什么时候、在哪真用：安排的人定下来";
  return new Date(String(row.live_use_due_at)).getTime() <= Date.parse(observedAt)
    ? `约定的真用时间已过，还没记：催 ${row.live_use_by} 用过后记一条，或改约一个时间；不会自动算过` : base;
}
/** A dependent learns that what it builds on was sent back after its handover; one that already started is not called back. */
function failedPrerequisiteAction(row: QueryResultRow, phase: LeaderWorkPhase, base: string): string {
  if (phase === "closed" || phase === "cancelled") return base;
  const failed = ((row.dependency_facts ?? []) as Array<{ title: string; liveUseFailed?: boolean; dependentStarted?: boolean }>)
    .filter(item => item.liveUseFailed === true);
  if (!failed.length) return base;
  const started = failed[0]!.dependentStarted ? "；本件已开工，照做，由安排的人核对要不要跟着改" : "";
  return `${base}；前一件又没过：「${failed.map(item => item.title.slice(0, 60)).join("」「")}」正在返工${started}`;
}
/** What the Task declared about acceptance, with whether the delivery can be checked yet. Null when it declared nothing. */
function acceptanceConvention(row: QueryResultRow): NonNullable<LeaderWorkTask["acceptanceConvention"]> | null {
  if (!row.acceptance_target && !row.acceptance_precondition) return null;
  return { acceptanceTarget: row.acceptance_target ?? null,
    acceptancePrecondition: row.acceptance_precondition ?? null,
    readiness: row.delivery_id ? acceptanceReadiness(row.acceptance_precondition, row.precondition_marked === true) : null,
    namedAgent: row.acceptance_target === "named_agent" ? String(row.consumer ?? "") || null : null,
    // The mark belongs to the delivery it was made for: a newer delivery has none until it is marked.
    preconditionMark: row.precondition_mark ? { markId: String(row.precondition_mark.markId), actorId: String(row.precondition_mark.actorId), evidence: String(row.precondition_mark.evidence),
      markedAt: new Date(String(row.precondition_mark.markedAt)).toISOString(),
      satisfiedAt: row.precondition_mark.satisfiedAt ? new Date(String(row.precondition_mark.satisfiedAt)).toISOString() : null } : null,
    preconditionVoided: (Array.isArray(row.precondition_voided) ? row.precondition_voided : []).map((v: Record<string, unknown>) => ({ markId: String(v.markId), actorId: String(v.actorId),
      evidence: String(v.evidence), markedAt: new Date(String(v.markedAt)).toISOString(), satisfiedAt: v.satisfiedAt ? new Date(String(v.satisfiedAt)).toISOString() : null,
      voidedBy: String(v.voidedBy), voidedAt: new Date(String(v.voidedAt)).toISOString(), voidReason: String(v.voidReason) })) };
}
/** What closing still needs when the Task declared a boundary: never a release. */
function closeAction(row: QueryResultRow, base: string): string {
  if (!row.completion_boundary) return base;
  if (row.completion_boundary === "used") return row.live_use_handed_at
    ? "已交了并记了好的真用；由负责关闭的责任者按验收结论关闭"
    // A Task that says what it hands in, and no PR among it, is told nothing about merging, unless a PR was handed in all the same.
    : row.without_pull_request && !pullRequestUrl(String(row.delivery_artifact_ref ?? "")) ? "验收人已经验收通过；这件要真用过才算完成：系统记下交了以后等人用，现在不能关闭"
    : "验收人已经验收通过；这件要真用过才算完成：系统核到交了（有 PR 的先合并进主干）以后等人用，现在不能关闭。一直没显示“交了”，打开任务看卡在哪（没合并、仓库读不到都写在那里）";
  return row.completion_boundary === "merged"
    ? "验收人已经验收通过；这件要合并才算完成：PR 合并进主干后由负责关闭的人关闭，不等发布，发布后的正式核验另建任务"
    : "验收人已经验收通过；这件交付并验收就算完成：由负责关闭的人按验收结论关闭，不等发布，发布后的正式核验另建任务";
}
/** A delivery that is waiting for its precondition is not "ready to accept"; a named-agent Task needs no arrangement. */
function conventionAction(row: QueryResultRow, phase: LeaderWorkPhase, base: string): string {
  if (phase === "awaiting_close") return closeAction(row, base);
  if (phase !== "awaiting_acceptance" || consumerAnswered(row)) return base;
  if (row.consumer_unchecked_only === true) return `验收者 ${row.consumer} 还有条目没核到，没有判作者要改，不用返工；安排缺的那份证据，齐了由 ${row.consumer} 对同一份交付重新登记`;
  const waiting = row.acceptance_precondition && row.acceptance_precondition !== "none" && row.precondition_marked !== true;
  const who = row.acceptance_target === "named_agent" ? `由声明的业务身份 ${row.consumer || "（未写明）"} 直接验收，不经验收接力，不要安排接力` : base;
  return waiting ? `等待${preconditionText[row.acceptance_precondition as keyof typeof preconditionText]}后才可验收（尚未标记已满足）；${who}` : who;
}
/** The declared consumer has already signed "used" or "failed" for the current delivery: the direct-acceptance wording no longer applies. */
function consumerAnswered(row: QueryResultRow): boolean {
  return row.consumer_own_result === "used" || row.consumer_own_result === "failed";
}
function conventionResponsible(row: QueryResultRow, phase: LeaderWorkPhase, base: LeaderWorkTask["responsible"]): LeaderWorkTask["responsible"] {
  return phase === "awaiting_acceptance" && !consumerAnswered(row) && row.acceptance_target === "named_agent" && row.consumer
    ? { kind: "consumer", id: String(row.consumer), label: `验收者 ${row.consumer}（直接验收）` } : base;
}

const flowSteps = (row: QueryResultRow): LeaderWorkFlowStep[] => Array.isArray(row.flow_steps) ? row.flow_steps : [];
/** The required step the Delivery waits for first, when it is only waiting (nothing was sent back). */
const flowWaiting = (row: QueryResultRow) => flowSteps(row).filter(step => step.required && step.state !== "passed");
const ownerAnswered = (step: LeaderWorkFlowStep) => step.decision?.state === "answered" || step.decision?.state === "expired";
/** A Task in a Flow says which steps it waits for: the wording for one declared consumer does not cover an architecture verdict. */
function flowAction(row: QueryResultRow, phase: LeaderWorkPhase, base: string): string {
  const open = flowWaiting(row);
  if (phase === "awaiting_close" && flowSteps(row).length) return "流转要求的检查都已通过；只差负责关闭的责任者按验收结论关闭，不需要再验收";
  if (phase === "awaiting_acceptance" && open.length)
    return open.map(step => step.state !== "owner" ? flowStepText(step)
      : ownerAnswered(step) ? `${step.checkId} 步：使用者已答复，等 ${step.actorId} 按答复重新给架构结论`
      : `${flowStepText(step)}，等${step.decision?.state === "open" ? ` ${step.decision.requestedFrom} ` : "使用者"}决定`).join("；") + "。这些都通过后才能关闭";
  const returned = open.filter(step => step.state === "failed" || step.state === "changes" || step.state === "reject");
  if (phase === "rework" && returned.length)
    return `${returned.map(flowStepText).join("；")}；在原 Task 安排返工并重新交付，新交付登记后重新检查`;
  return base;
}
function flowResponsible(row: QueryResultRow, phase: LeaderWorkPhase, base: LeaderWorkTask["responsible"]): LeaderWorkTask["responsible"] {
  const step = phase === "awaiting_acceptance" ? flowWaiting(row)[0] : undefined;
  if (!step) return base;
  if (step.state === "owner" && !ownerAnswered(step))
    return { kind: "user", id: step.decision?.requestedFrom ?? null, label: `使用者（架构结论：${flowVerdictWords.owner}）` };
  return step.actorId ? { kind: "consumer", id: step.actorId, label: step.verdict ? `架构结论 ${step.actorId}` : `验收者 ${step.actorId}` }
    : { kind: "unknown", id: null, label: `${step.checkId} 步还没有人接` };
}

/** The latest Run ended because someone stopped it: say so in the next step instead of reading it as failed work to redo. */
function consumerRejected(row: QueryResultRow): boolean {
  return row.consumer_conclusion_result === "notUsed" || row.consumer_conclusion_result === "failed";
}
/** Rework that comes from the declared consumer's answer says so: the delivery was judged, nobody is owed an acceptance, the author owes a new delivery. */
function reworkAnswerAction(row: QueryResultRow, phase: LeaderWorkPhase, base: string): string {
  // Whatever the phase is called, `task.close` refuses a failed Delivery: say how to get one it accepts.
  if (["rework", "awaiting_close", "awaiting_release", "awaiting_prerequisite"].includes(phase) && row.delivery_result === "failed" &&
    row.consumer_conclusion_result === "used") return failedDeliveryNext;
  if (phase === "rework" && row.live_use_bad === true)
    return "真用下来不好：按真用记录里看到的改（原 PR 已合并就开新 PR），在原任务重新交付，独立验收后再真用一次";
  if (phase !== "rework" || !row.delivery_id || !consumerRejected(row)) return base;
  return `验收人对当前交付记的是“${row.consumer_conclusion_result === "notUsed" ? "未使用" : "使用失败"}”，不需要再验收；${sessionHasIt(row, phase) ?? "在原任务安排返工并重新交付，新交付登记后才回到待验收"}`;
}
/** The consumer signed used for a Delivery whose technical result was recorded as failed: the wait is the same, but `task.close` refuses a latest Delivery whose technical result is failed (TECHNICAL_CHECK_FAILED), so the way out is a new passed Delivery that the consumer signs again. */
function usedAfterFailedAction(row: QueryResultRow, phase: LeaderWorkPhase, base: string): string {
  if (!["awaiting_prerequisite", "awaiting_release", "awaiting_close"].includes(phase) || row.delivery_result !== "failed") return base;
  return `${base}；这份交付的技术结果记的是 failed，关不掉：要作者重新登记一份技术检查通过的交付，使用方再重签`;
}
function stoppedRunAction(row: QueryResultRow, phase: LeaderWorkPhase, base: string): string {
  if (!row.latest_run_stopped_at || phase === "running" || phase === "unknown") return base;
  return `上一个 Run 已按请求停止（${String(row.latest_run_stop_reason ?? "未写理由").slice(0, 120)}），不是待返工；${base}`;
}
/** The owning Role by its registered title; only a Role without one is shown by its identifier. */
const roleLabel = (row: QueryResultRow, id: string): string =>
  id === row.owner && row.owner_title ? `负责人：${row.owner_title}` : `负责 Role ${id}`;
function taskResponsibility(row: QueryResultRow, phase: LeaderWorkPhase,
  timing: LeaderWorkTaskTiming): LeaderWorkTask["responsible"] {
  if (phase === "awaiting_live_use") return row.live_use_by
    ? { kind: "user", id: String(row.live_use_by), label: `使用者 ${row.live_use_by}` }
    : { kind: "leader", id: null, label: "还没约定谁来用，Leader 来约" };
  if (phase === "awaiting_close") {
    // The answer exists, so nobody is owed an acceptance. The follow-up names who closes; without a named responsible party (or when it only
    // pointed at a Task that has since closed) the Leader closes.
    const waiting = row.follow_up_task_revision_id === row.current_revision_id ? row.follow_up_waiting_on as LeaderWorkWaitingFor | null : null;
    if (waiting && ["leader", "role", "session", "user"].includes(waiting.kind) && waiting.id)
      return { kind: waiting.kind as "leader", id: waiting.id, label: `负责关闭：${waiting.id}` };
    return { kind: "leader", id: null, label: "负责关闭的 Leader（未登记具体身份）" };
  }
  if (phase === "awaiting_release") {
    const publisher = (row.current_release_handoff as { recipient?: string } | null)?.recipient ??
      (timing.current.waitingFor.kind === "publisher" ? timing.current.waitingFor.id : null);
    return publisher ? { kind: "publisher", id: publisher, label: `发布维护者 ${publisher}` }
      : { kind: "unknown", id: null, label: "发布责任者未登记" };
  }
  if (phase === "awaiting_prerequisite") {
    const id = (row.follow_up_waiting_on as LeaderWorkWaitingFor | null)?.id ?? null;
    return id ? { kind: "task", id, label: `前置任务 ${id}（${row.waiting_task_state ?? "状态未读到"}）` }
      : { kind: "unknown", id: null, label: "前置任务未登记" };
  }
  if (phase === "awaiting_acceptance") {
    const waiting = timing.current.waitingFor;
    if (waiting.kind === "consumer" && waiting.id)
      return { kind: "consumer", id: waiting.id, label: `验收者 ${waiting.id}` };
    if (waiting.kind === "leader" && waiting.id)
      return { kind: "leader", id: waiting.id, label: `项目 Leader ${waiting.id}` };
    if (waiting.kind === "role" && waiting.id)
      return { kind: "role", id: waiting.id, label: roleLabel(row, waiting.id) };
    if (waiting.kind === "session" && waiting.id)
      return { kind: "session", id: waiting.id, label: `Session ${waiting.id}` };
    if (waiting.kind === "publisher" && waiting.id)
      return { kind: "publisher", id: waiting.id, label: `发布维护者 ${waiting.id}` };
    if (waiting.kind === "user" && waiting.id)
      return { kind: "user", id: waiting.id, label: `用户 ${waiting.id}` };
    if (waiting.kind === "task" && waiting.id)
      return { kind: "task", id: waiting.id, label: `前置任务 ${waiting.id}` };
    return { kind: "unknown", id: null, label: "下一责任未登记" };
  }
  if (phase === "unassigned" && hasOlderAssignment(row)) {
    const { kind, id } = timing.current.waitingFor;
    if (kind === "leader") return { kind, id, label: "负责重新安排的项目负责人" };
    if (kind === "role" && id) return { kind, id, label: roleLabel(row, id) };
  }
  const acceptedCurrent = phase === "ready" && row.assignment_state === "accepted" && row.assignment_task_revision_id === row.current_revision_id;
  if ((acceptedCurrent || ["running", "awaiting_delivery", "awaiting_assignment"].includes(phase)) && row.assignment_target_id)
    return { kind: "session", id: row.assignment_target_id,
      label: `${row.assignment_target_kind === "owned" ? "受管 Session" : "外部 HostLink"} ${row.assignment_target_id}` };
  if (row.owner) return { kind: "role", id: row.owner, label: roleLabel(row, row.owner) };
  return { kind: "unknown", id: null, label: "责任者未登记" };
}

function latestProgressEventName(row: QueryResultRow): string {
  switch (row.latest_change_kind as LeaderWorkChange["entityKind"] | undefined) {
    case "task": return "任务内容或状态更新";
    case "document": return "关联文档事件更新";
    case "personal_handoff": return "个人交接已更新";
    case "assignment":
      if (row.latest_change_unresolved_handoff) return "交接或分派有更新";
      return row.assignment_state === "accepted" ? "承接已接受"
        : row.assignment_state === "released" ? "承接已释放" : "任务已分派";
    case "delivery": return "交付已登记";
    case "observation": return "使用观察已登记";
    case "closure": return "任务已关闭";
    case "run": return "运行状态已更新";
    case "submission": return "作者已提交封存意图";
    case "impact": return "依据影响已更新";
    case "queue": return "队列状态已更新";
    case "plan": return "工作计划已更新";
    case "dependency": return "任务依赖已更新";
    case "review":
      return row.review_decision === "acknowledged" ? "负责人已核对" : "负责人已暂缓";
    default: return "业务事件已更新";
  }
}

interface TimingEvent {
  kind: string; id: string; at: string; state?: string | null; stopped?: boolean;
  targetId?: string | null; runId?: string | null; deliveryId?: string | null;
  reservationRunId?: string | null;
  taskRevisionId?: string | null; sequence?: number | null; taskVersion?: number | null;
  /** An observation that sent nothing back: see `uncheckedOnlySql`. */
  uncheckedOnly?: boolean | null;
}
const eventOrder: Record<string, number> = {
  task: 0, personal_handoff: 1, assignment: 1, ack: 2, run_reserved: 3, run_bound: 4,
  run_terminal: 5, submission: 6, delivery: 7, observation: 8,
  publication_ready: 9, publication_published: 10, closure: 11, review: 12,
};
function validTime(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function duration(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
function timingWaitingFor(stage: LeaderWorkTimingStage, row: QueryResultRow,
  targetId: string | null, observationUsed = false): LeaderWorkWaitingFor {
  if (["awaiting_ack", "awaiting_run", "run_reserved", "running", "awaiting_submission", "awaiting_delivery"].includes(stage))
    return targetId ? { kind: "session", id: targetId } : { kind: "unknown", id: null };
  if (stage === "awaiting_acceptance") return !observationUsed && row.use_required && row.consumer
    ? { kind: "consumer", id: String(row.consumer) }
    : row.owner ? { kind: "role", id: String(row.owner) } : { kind: "unknown", id: null };
  if (stage === "awaiting_live_use") return row.live_use_by ? { kind: "user", id: String(row.live_use_by) } : { kind: "unknown", id: null };
  if (stage === "awaiting_publication") return { kind: "publisher", id: targetId ?? row.publication_owner ?? null };
  if (stage === "blocked") {
    const blocked = (row.dependency_facts as Array<{ taskId: string; acceptanceSatisfied: boolean }> | undefined)
      ?.find(item => !item.acceptanceSatisfied);
    if (blocked) return { kind: "task", id: blocked.taskId };
  }
  if (["unassigned", "rework"].includes(stage)) return row.owner
    ? { kind: "role", id: String(row.owner) } : { kind: "unknown", id: null };
  return { kind: "unknown", id: null };
}

function taskTiming(row: QueryResultRow, observedAt: string): LeaderWorkTaskTiming {
  const observed = validTime(observedAt) ?? new Date().toISOString();
  const raw = Array.isArray(row.timing_events) ? row.timing_events as TimingEvent[] : [];
  const events = raw.map(event => ({ ...event, at: validTime(event.at) }))
    .filter((event): event is TimingEvent => event.at !== null && typeof event.id === "string")
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) ||
      (a.taskVersion == null || b.taskVersion == null ? 0 : Number(a.taskVersion) - Number(b.taskVersion)) ||
      (a.sequence == null && b.sequence == null ? 0 :
        a.sequence == null || b.sequence == null ? 0 : Number(a.sequence) - Number(b.sequence)) ||
      (eventOrder[a.kind] ?? 99) - (eventOrder[b.kind] ?? 99) || a.id.localeCompare(b.id));
  const seenPublication = new Set<string>();
  const uniqueEvents = events.filter(event => {
    if (event.kind !== "publication_ready" && event.kind !== "publication_published") return true;
    const key = `${event.kind}:${event.id}:${event.at}:${event.targetId ?? ""}`;
    if (seenPublication.has(key)) return false;
    seenPublication.add(key);
    return true;
  });
  const createdAt = uniqueEvents.find(event => event.kind === "task")?.at ?? validTime(row.created_at);
  // Ending a Task releases its unconfirmed assignment at the same moment; that release is part of the ending, not a wait for someone.
  const endedAt = new Set(uniqueEvents.filter(event => event.kind === "task" && (event.state === "done" || event.state === "cancelled"))
    .map(event => Date.parse(event.at)));
  const rounds: LeaderWorkTaskTiming["rounds"] = [];
  let round: LeaderWorkTaskTiming["rounds"][number] | null = null;
  let active: LeaderWorkTimingInterval | null = null;
  const getRound = () => round;
  const getActive = () => active;
  let targetId: string | null = null;
  let latestEffectiveProgress: LeaderWorkTaskTiming["latestEffectiveProgress"] = null;
  let priorObservation: string | null = null;
  let observationUsed = false;
  let activeRun: { id: string; taskRevisionId: string | null; taskVersion: number | null;
    targetId: string | null; assignmentIds: Set<string> } | null = null;
  const assignmentIds = new Set<string>();
  const supersededRuns = new Set<string>();
  let currentAssignmentId: string | null = null;
  const submittedRuns = new Set<string>();
  const belongsToActiveRun = (event: TimingEvent) => activeRun !== null &&
    event.targetId === activeRun.targetId && event.targetId !== null &&
    (event.taskVersion != null && activeRun.taskVersion != null
      ? Number(event.taskVersion) <= activeRun.taskVersion
      : event.taskRevisionId != null && event.taskRevisionId === activeRun.taskRevisionId) &&
    ["run_reserved", "running", "awaiting_submission", "awaiting_delivery", "awaiting_acceptance",
      "awaiting_publication", "rework", "unknown"].includes(active?.stage ?? "");
  const begin = (stage: LeaderWorkTimingStage, at: string | null, source: { kind: string; id: string } | null) => {
    if (!round) {
      round = { number: rounds.length + 1, startedAt: at, endedAt: null, elapsedMs: null, intervals: [] };
      rounds.push(round);
    }
    if (active?.stage === stage && active.source?.id === source?.id) return;
    if (active) active.endedAt = at && active.startedAt && Date.parse(at) >= Date.parse(active.startedAt) ? at : null;
    active = { stage, startedAt: at, endedAt: null, source,
      waitingFor: timingWaitingFor(stage, row, targetId, observationUsed) };
    round.intervals.push(active);
  };
  const progress = (event: TimingEvent) => {
    if (Date.parse(event.at) <= Date.parse(observed) &&
      (!latestEffectiveProgress || Date.parse(event.at) >= Date.parse(latestEffectiveProgress.at)))
      latestEffectiveProgress = { kind: event.kind, sourceId: event.id, at: event.at };
  };
  for (const event of uniqueEvents) {
    if (event.kind === "task") {
      if (!getRound() || getRound()?.endedAt && event.state !== "done" && event.state !== "cancelled") {
        round = null; active = null; targetId = null; activeRun = null; currentAssignmentId = null;
        begin(event.state === "todo" ? "unassigned" : "awaiting_run", event.at,
          { kind: "task_revision", id: event.id });
        progress(event);
      } else if (event.state === "cancelled") begin("cancelled", event.at, { kind: "task_revision", id: event.id });
      else if (event.state === "in_progress" && getActive()?.stage === "unassigned")
        begin("awaiting_run", event.at, { kind: "task_revision", id: event.id });
      continue;
    }
    if (!getRound()) continue;
    if (getRound()?.endedAt) {
      if (event.kind === "publication_ready" || event.kind === "publication_published") progress(event);
      continue;
    }
    if (event.kind === "personal_handoff") {
      progress(event);
    } else if (event.kind === "assignment") {
      if (event.state === "released" && endedAt.has(Date.parse(event.at))) continue;
      // The reserve transaction advances an unacknowledged assignment after inserting
      // its Run. That revision belongs to the Run; it is not a later reassignment.
      if (event.reservationRunId === activeRun?.id && activeRun &&
        event.taskRevisionId === activeRun.taskRevisionId) {
        assignmentIds.add(event.id);
        activeRun.assignmentIds.add(event.id);
        currentAssignmentId = event.id;
        continue;
      }
      if (event.state === "accepted" && belongsToActiveRun(event) && activeRun) {
        assignmentIds.add(event.id);
        activeRun.assignmentIds.add(event.id);
        currentAssignmentId = event.id;
        continue;
      }
      if (event.state !== "released" && belongsToActiveRun(event) &&
        activeRun?.assignmentIds.has(event.id)) continue;
      assignmentIds.add(event.id);
      currentAssignmentId = event.id;
      if (activeRun) supersededRuns.add(activeRun.id);
      activeRun = null;
      targetId = event.targetId ?? null;
      begin(event.state === "released" ? "unassigned" : event.state === "accepted" ? "awaiting_run" : "awaiting_ack",
        event.at, { kind: "assignment", id: event.id });
      progress(event);
    } else if (event.kind === "ack") {
      if (currentAssignmentId && event.id !== currentAssignmentId) continue;
      if (belongsToActiveRun(event) && activeRun?.assignmentIds.has(event.id)) continue;
      targetId = event.targetId ?? targetId;
      begin("awaiting_run", event.at, { kind: "assignment", id: event.id });
      progress(event);
    } else if (event.kind === "run_reserved") {
      targetId = event.targetId ?? targetId;
      activeRun = { id: event.id, taskRevisionId: event.taskRevisionId ?? null,
        taskVersion: event.taskVersion == null ? null : Number(event.taskVersion), targetId,
        assignmentIds: new Set(assignmentIds) };
      begin("run_reserved", event.at, { kind: "run", id: event.id });
      progress(event);
    } else if (event.kind === "run_bound") {
      if (supersededRuns.has(event.id)) continue;
      activeRun = { id: event.id,
        taskRevisionId: event.taskRevisionId ?? null,
        taskVersion: event.taskVersion == null ? null : Number(event.taskVersion), targetId,
        assignmentIds: new Set(assignmentIds) };
      begin("running", event.at, { kind: "run", id: event.id });
      progress(event);
    } else if (event.kind === "run_terminal") {
      if (supersededRuns.has(event.id) || activeRun && event.id !== activeRun.id) continue;
      if (event.state === "completed" && submittedRuns.has(event.id)) continue;
      // A stopped Run that ended is not rework: the Task waits for a new Run.
      begin(event.state === "completed" ? "awaiting_submission" : event.state === "unknown" ? "unknown" : event.stopped ? "awaiting_run" : "rework",
        event.at, { kind: "run", id: event.id });
      progress(event);
    } else if (event.kind === "submission") {
      if (event.runId) submittedRuns.add(event.runId);
      if (event.runId && (supersededRuns.has(event.runId) || activeRun && event.runId !== activeRun.id)) continue;
      begin("awaiting_delivery", event.at, { kind: "submission", id: event.id });
      progress(event);
    } else if (event.kind === "delivery") {
      if (event.runId && supersededRuns.has(event.runId)) continue;
      observationUsed = false;
      begin(event.state === "failed" ? "rework" : "awaiting_acceptance", event.at,
        { kind: "delivery", id: event.id });
      progress(event);
    } else if (event.kind === "observation") {
      const wasUsed = observationUsed, before = getActive();
      observationUsed = event.state === "used";
      // "Could not check it yet" is no step forward: the wait keeps its start, so saying it again cannot put off the overdue notice.
      const stillWaits = event.uncheckedOnly === true && !wasUsed &&
        (before?.stage === "awaiting_acceptance" || before?.stage === "rework" && before.source?.kind === "delivery");
      if (!stillWaits) begin((event.state === "failed" || event.state === "notUsed") && event.uncheckedOnly !== true ? "rework" : "awaiting_acceptance",
        event.at, { kind: "observation", id: event.id });
      const key = `${event.deliveryId}:${event.state}`;
      if (key !== priorObservation) progress(event);
      priorObservation = key;
    } else if (event.kind === "publication_ready") {
      targetId = event.targetId ?? null;
      begin("awaiting_publication", event.at, { kind: "release_handoff", id: event.id });
      progress(event);
    } else if (event.kind === "publication_published") {
      begin(row.delivery_id ? "awaiting_acceptance" : "unknown", event.at,
        { kind: "publication", id: event.id });
      progress(event);
    } else if (event.kind === "closure") {
      begin("closed", event.at, { kind: "closure", id: event.id });
      const completedRound = getRound();
      if (completedRound) completedRound.endedAt = event.at;
      progress(event);
    }
  }
  if (!getRound()) begin(row.state === "todo" ? "unassigned" : "unknown", createdAt, null);
  // A current gate can supersede a past interval, but without its own time source its age is unknown.
  const phase = taskPhase(row);
  if (phase === "blocked" && getActive()?.stage !== "blocked") begin("blocked", null, null);
  if (phase === "awaiting_live_use" && getActive()?.stage !== "awaiting_live_use")
    begin("awaiting_live_use", validTime(row.live_use_handed_at), row.delivery_id ? { kind: "handover", id: String(row.delivery_id) } : null);
  if (phase === "unknown" && getActive()?.stage !== "unknown") begin("unknown", null, null);
  if (phase === "cancelled" && getActive()?.stage !== "cancelled") begin("cancelled", validTime(row.business_changed_at), null);
  if (phase === "closed" && getActive()?.stage !== "closed") begin("closed", validTime(row.completed_at), null);
  if (phase === "awaiting_delivery" && getActive()?.stage === "awaiting_acceptance") {
    const runEvent = [...uniqueEvents].reverse().find(event => event.kind === "run_terminal" && event.id === row.latest_run_id);
    const candidate = runEvent?.at ?? validTime(row.run_updated_at);
    const start = candidate && getActive()?.startedAt && Date.parse(candidate) < Date.parse(getActive()!.startedAt!)
      ? null : candidate;
    if (start === null && getActive()) getActive()!.endedAt = getActive()!.startedAt;
    begin("awaiting_submission", start,
      row.latest_run_id ? { kind: "run", id: row.latest_run_id } : null);
  }
  const needsReassignment = phase === "unassigned" && hasOlderAssignment(row);
  if (needsReassignment)
    begin("unassigned", validTime(row.business_changed_at),
      { kind: "task_revision", id: String(row.current_revision_id) });
  // The Flow's steps decide where its Delivery is, whichever observation came last: a check seat's use does not end a wait
  // for the verdict or undo a 要改, and 要使用者定 is not rework.
  const flowStep = flowSteps(row).length ? flowWaiting(row).find(step => phase === "rework" ? !["waiting", "owner"].includes(step.state) : true) : undefined;
  if (flowStep && (phase === "rework" && getActive()?.stage === "awaiting_acceptance" || phase === "awaiting_acceptance" && getActive()?.stage === "rework")) {
    const decided = uniqueEvents.find(event => event.kind === "observation" && event.id === flowStep.observationId);
    begin(phase, decided?.at ?? null, decided ? { kind: "observation", id: decided.id } : null);
  }
  let current = getActive()!;
  if (flowStep && phase === "awaiting_acceptance" && current.stage === "awaiting_acceptance") {
    const { kind, id } = flowResponsible(row, phase, { kind: "unknown", id: null, label: "" });
    current.waitingFor = { kind: kind as LeaderWorkWaitingFor["kind"], id };
  }
  const followUpWaiting = row.follow_up_task_revision_id === row.current_revision_id
    ? row.follow_up_waiting_on as LeaderWorkWaitingFor | null : null;
  if (needsReassignment && followUpWaiting &&
    (followUpWaiting.kind === "leader" || followUpWaiting.kind === "role" && followUpWaiting.id))
    current.waitingFor = followUpWaiting;
  // A Task that waits to be dispatched is "ready" from the moment it could be dispatched. One that was blocked on a dependency is not ready until the last
  // dependency is accepted: its creation and the blocked hours are not time spent ready and undispatched, so the interval starts again at that moment.
  if (!needsReassignment && ["unassigned", "awaiting_ack", "awaiting_run", "rework"].includes(current.stage) && current.startedAt) {
    const dependencies = (row.dependency_facts ?? []) as Array<{ acceptanceSatisfied?: boolean; satisfiedAt?: string | null }>;
    if (dependencies.length && dependencies.every(dependency => dependency.acceptanceSatisfied)) {
      const readyAt = dependencies.map(dependency => validTime(dependency.satisfiedAt)).filter((value): value is string => !!value).sort().at(-1);
      if (readyAt && Date.parse(readyAt) > Date.parse(current.startedAt)) current = { ...current, startedAt: readyAt };
    }
  }
  const closedAt = getRound()?.endedAt;
  // An explicit release handoff may follow Task closure. It is a current external
  // wait, while the Task round's total still ends at the immutable closure time.
  const postClosurePublication = closedAt ? [...uniqueEvents].reverse().find(event =>
    (event.kind === "publication_ready" || event.kind === "publication_published") &&
    Date.parse(event.at) >= Date.parse(closedAt)) : null;
  if (postClosurePublication?.kind === "publication_ready") current = {
    stage: "awaiting_publication", startedAt: postClosurePublication.at, endedAt: null,
    source: { kind: "release_handoff", id: postClosurePublication.id },
    waitingFor: { kind: "publisher", id: postClosurePublication.targetId ?? null },
  };
  // Keep the historical handoff interval, but a withdrawn or superseded handoff
  // cannot remain the current publication wait or keep its attention notice alive.
  const currentHandoff = row.current_release_handoff as {
    artifactRef?: string; recipient?: string; readyForPublicationAt?: string
  } | null;
  const currentArtifactRef = currentHandoff?.artifactRef;
  if (current.stage === "awaiting_publication" &&
    row.follow_up_task_revision_id === row.current_revision_id && currentHandoff && currentArtifactRef &&
    (current.source?.id !== currentArtifactRef ||
      current.waitingFor?.id !== currentHandoff.recipient ||
      current.startedAt !== validTime(currentHandoff.readyForPublicationAt))) {
    // The revision head, rather than a backdated event's sort order, owns the
    // current publishing responsibility. Keep the superseded interval as history.
    current = { stage: "awaiting_publication",
      startedAt: validTime(row.follow_up_updated_at), endedAt: null,
      source: { kind: "release_handoff", id: currentArtifactRef },
      waitingFor: { kind: "publisher", id: currentHandoff.recipient ?? null } };
  }
  if (current.stage === "awaiting_acceptance" && followUpWaiting?.kind &&
    (typeof followUpWaiting.id === "string" || followUpWaiting.id === null))
    current.waitingFor = followUpWaiting.id === null || followUpWaiting.kind === "unknown"
      ? { kind: "unknown", id: null }
      // A Task this one was waiting for has since closed (or was cancelled): it is no longer anyone's next move (defect b1f5d4c7).
      : followUpWaiting.kind === "task" && row.waiting_task_open === false ? { kind: "leader", id: null } : followUpWaiting;
  if (current.stage === "awaiting_publication" &&
    (row.follow_up_task_revision_id !== row.current_revision_id || !currentArtifactRef)) {
    const sameRevision = row.follow_up_task_revision_id === row.current_revision_id;
    const at = sameRevision ? validTime(row.follow_up_updated_at) : null;
    const source = sameRevision && row.follow_up_version
      ? { kind: "release_handoff_withdrawn", id: `${row.task_id}:v${row.follow_up_version}` } : null;
    if (current === getActive()) {
      begin("unknown", at, source);
      current = getActive()!;
    } else current = { stage: "unknown", startedAt: at, endedAt: null, source,
      waitingFor: { kind: "unknown", id: null } };
  }
  if (["assigned", "accepted"].includes(row.personal_state) && ["awaiting_assignment", "ready"].includes(phase)) {
    current = { stage: row.personal_state === "assigned" ? "awaiting_ack" : "awaiting_submission",
      startedAt: validTime(row.personal_at), endedAt: null, source: { kind: "personal_handoff", id: String(row.personal_version) },
      waitingFor: { kind: "user", id: row.personal_actor } };
  }
  if (row.personal_review) {
    current = { stage: phase === "blocked" ? "blocked" : "unassigned", startedAt: validTime(row.personal_at), endedAt: null,
      source: { kind: "personal_response", id: String(row.personal_version) }, waitingFor: { kind: "user", id: row.personal_dispatcher } };
  }
  const published = [...uniqueEvents].reverse().find(event => event.kind === "publication_published" &&
    (!getRound()?.startedAt || Date.parse(event.at) >= Date.parse(getRound()!.startedAt!)));
  for (const item of rounds) item.elapsedMs = duration(item.startedAt, item.endedAt ?? observed);
  const native = row.native_observation as {
    observedAt?: unknown; lastEventAt?: unknown; freshness?: unknown;
    currentTurn?: { source?: { kind?: unknown; taskId?: unknown; runId?: unknown } | null } | null;
  } | undefined;
  const nativeAt = validTime(native?.lastEventAt), nativeObservedAt = validTime(native?.observedAt);
  const source = native?.currentTurn?.source;
  const executionActivity = source?.kind === "run" && source.taskId === row.task_id &&
    source.runId === row.latest_run_id && native?.currentTurn &&
    (native.currentTurn as { id?: string }).id === row.latest_run_native_turn_id && nativeAt && nativeObservedAt &&
    Date.parse(nativeAt) <= Date.parse(nativeObservedAt) && Date.parse(nativeObservedAt) <= Date.parse(observed)
    ? { runId: String(source.runId), kind: "native_turn" as const, at: nativeAt, observedAt: nativeObservedAt,
      freshness: native?.freshness === "live" ? "live" as const : native?.freshness === "stale" ? "stale" as const : "unknown" as const }
    : null;
  return {
    createdAt, publication: published ? { at: published.at, source: "explicit" } : { at: null, source: "unknown" },
    current: { ...current, elapsedMs: duration(current.startedAt, current.endedAt ?? observed) },
    rounds, latestEffectiveProgress, executionActivity, observedAt: observed,
  };
}

/** The next Task is not finished: waiting on it is over once it is handed over, but it is not done. */
const nextUnfinished = (row: QueryResultRow): boolean => row.waiting_task_open === true || row.waiting_task_handed_over === true;
function taskReaderState(row: QueryResultRow, phase: LeaderWorkPhase): TaskReaderState | null {
  if (row.state !== "in_progress" || row.acceptance_mode !== "human_required" || !row.consumer) return null;
  const purpose = row.acceptance_purpose;
  const handoff = row.follow_up_decision ? taskOpinionHandoff(row.task_id, row.current_revision_id, {
    taskId: row.task_id, taskRevisionId: row.follow_up_task_revision_id, waitingOn: row.follow_up_waiting_on,
    decision: row.follow_up_decision, actionTaken: row.follow_up_action, evidenceRef: row.follow_up_evidence,
    nextCheckAt: optionalIso(row.follow_up_next_check_at), updatedAt: iso(row.follow_up_updated_at),
  }, optionalIso(row.delivery_created_at)) : null;
  if (handoff && handoff.nextTaskId === row.waiting_task_id &&
      handoff.evidence.taskId === row.reader_evidence_task && handoff.evidence.revisionId === row.reader_evidence_revision &&
      (row.reader_evidence_state === "done" || (handoff.evidence.taskId === handoff.nextTaskId && nextUnfinished(row)))) {
    const state = row.waiting_task_state === "cancelled" ? "cancelled" : nextUnfinished(row) ? "open" : "done";
    return { kind: "followed", summary: handoff.summary, nextCheckAt: handoff.nextCheckAt, evidence: handoff.evidence,
      nextTask: { id: row.waiting_task_id, title: row.waiting_task_title, owner: row.waiting_task_owner, state } };
  }
  if (phase === "rework" || phase === "blocked" || (row.acceptance_target && row.acceptance_target !== "human")) return null;
  const consumer = row.consumer as string;
  if (phase === "awaiting_delivery" || row.delivery_task_revision_id !== row.current_revision_id || row.delivery_result !== "passed")
    return purpose === "opinion" ? { kind: "waiting-delivery", consumer } : null;
  if (row.consumer_own_result === "used") return purpose === "opinion" ? { kind: "answered", consumer } : null;
  if (acceptanceReadiness(row.acceptance_precondition, row.precondition_marked === true) === "waiting_precondition")
    return { kind: "waiting-precondition", consumer };
  if (purpose === "acceptance") return { kind: "acceptance", consumer };
  if (purpose === "opinion" && taskOpinionPrompt(row.content ?? "")) return { kind: "opinion", consumer };
  return { kind: purpose === "opinion" ? "missing-question" : "purpose-unspecified", consumer, requirement: row.task_acceptance };
}

export function leaderWorkTaskFromRow(read: QueryResultRow, observedAt: string): LeaderWorkTask {
  const phase = taskPhase(read);
  const timing = taskTiming(read, observedAt);
  // Merged long ago, given to somebody and given back, or closed and begun again: it is for the lead since then, not all the while. So it is where nothing says when it was merged.
  const back = read.own_merged ? cameBackAt(read) : null, merged = read.own_merged?.at as string | null | undefined;
  const row = back && (!merged || Date.parse(back) > Date.parse(merged)) ? { ...read, own_merged: { at: back } } : read;
  const reader = taskReaderState(row, phase);
  const personal = ["assigned", "accepted"].includes(row.personal_state);
  const review = row.personal_review;
  const waitingOnPerson = personal && ["awaiting_assignment", "ready"].includes(phase);
  const staleHandoff = personal && phase === "blocked" && row.personal_revision !== row.current_revision_id;
  const notice = row.assignment_notice as AssignmentNotice | undefined;
  const assignment = row.assignment_state ? {
    // A Task that ended before an unconfirmed assignment was released with it (see `assignmentAsRead` in core).
    state: (row.assignment_state === "assigned" && ["done", "cancelled"].includes(row.state) ? "released" : row.assignment_state) as "assigned" | "accepted" | "released",
    targetKind: row.assignment_target_kind as "owned" | "external",
    targetId: row.assignment_target_id as string,
    recipientActorId: row.assignment_recipient_actor_id as string | null,
    taskRevisionId: row.assignment_task_revision_id as string,
    ...(notice ? { notice } : {}),
  } : null;
  return {
    kind: "task", taskId: row.task_id, version: int(row.version),
    currentRevisionId: row.current_revision_id, workChangeSequence: int(row.work_change_sequence ?? 0),
    title: row.title, taskKind: row.kind, taskState: row.state, owner: row.owner ?? null,
    ...(row.personal_state ? { personalHandoff: { state: row.personal_state, recipientActorId: row.personal_actor,
      version: row.personal_version, taskRevisionId: row.personal_revision, ...(review ? { reviewBy: row.personal_dispatcher } : {}) } } : {}),
    phase, nextAction: review && phase === "blocked" ? "由派单人核对个人回应，处理阻断后再继续"
      : review ? (row.personal_state === "submitted" ? "由派单人核对个人提交的证据" : "由派单人核对退回原因并重新安排")
      : staleHandoff ? "任务已改版，退回或撤销旧的个人交接后重新安排"
      : waitingOnPerson ? (row.personal_state === "assigned" ? "等待指定成员接手" : "等待指定成员提交证据")
      : voidedAction(row, phase, failedPrerequisiteAction(row, phase, stoppedRunAction(row, phase, usedAfterFailedAction(row, phase, flowAction(row, phase, reworkAnswerAction(row, phase, conventionAction(row, phase, liveUseAction(row, phase, noticeAction(phase, notice, sessionHasIt(row, phase) ?? taskAction(phase)), observedAt)))))))),
    reader,
    responsible: review ? { kind: "user", id: row.personal_dispatcher, label: "派单人" }
      : waitingOnPerson ? { kind: "user", id: row.personal_actor, label: "指定成员" }
      : reader?.kind === "followed" ? reader.nextTask.state === "cancelled"
      ? { kind: "role", id: reader.nextTask.owner, label: "负责职责" }
      : { kind: "task", id: reader.nextTask.id, label: reader.nextTask.title }
      : reader?.kind === "missing-question" || reader?.kind === "purpose-unspecified" || reader?.kind === "answered" ? { kind: "role", id: row.owner ?? null, label: "负责职责" }
      : reader?.kind === "opinion" ? { kind: "consumer", id: reader.consumer, label: "指定使用者" }
      : flowResponsible(row, phase, conventionResponsible(row, phase, taskResponsibility(row, phase, timing))), assignment,
    consumerAnswer: phase === "rework" && row.delivery_id && consumerRejected(row) ? row.consumer_conclusion_result as "notUsed" | "failed" : null,
    sentBack: row.sent_back ?? null, ownSessionLeft: ownSessionLeft(row, phase),
    waitingTask: phase === "awaiting_prerequisite" && (row.follow_up_waiting_on as LeaderWorkWaitingFor | null)?.id
      ? { taskId: String((row.follow_up_waiting_on as LeaderWorkWaitingFor).id), state: String(row.waiting_task_state ?? "unknown") } : null,
    acceptanceConvention: acceptanceConvention(row),
    flowSteps: flowSteps(row).length ? flowSteps(row) : null,
    latestRun: row.latest_run_id ? { runId: row.latest_run_id, state: row.latest_run_state, sessionId: row.latest_run_session_id,
      ...(row.latest_run_stopped_at ? { stopped: { at: iso(row.latest_run_stopped_at), reason: row.latest_run_stop_reason ?? null } } : {}) } : null,
    delivery: row.delivery_id ? {
      deliveryId: row.delivery_id, taskRevisionId: row.delivery_task_revision_id,
      technicalResult: row.delivery_result, consumer: row.consumer ?? null,
      useRequired: row.use_required === true, acceptanceMode: row.acceptance_mode ?? null, observationResult: row.observation_result ?? null,
      observationActorId: row.observation_actor_id ?? null, observationKind: row.observation_kind ?? null,
      ...(row.resign_consumer ? { resignConsumer: row.resign_consumer } : {}),
    } : null,
    pendingImpactCount: int(row.pending_impact_count),
    sessionLine: row.line_session_id ? { sessionId: row.line_session_id, state: row.line_state,
      ...(row.daily_line_position ? { position: row.daily_line_position } : {}) } : null,
    // To a reader of the Task this is one more dependency hold; the queue itself keeps the finer code.
    queueHold: row.queue_hold === "handover_withdrawn" ? "dependency" : row.queue_hold ?? null,
    goal: row.goal_id ? { goalId: row.goal_id, outcome: row.goal_outcome } : null,
    stage: row.stage_id ? { stageId: row.stage_id, deliverable: row.stage_deliverable,
      shortName: String(row.stage_short_name ?? "").trim() || String(row.stage_deliverable ?? "").split("\n").map((line: string) => line.trim()).find(Boolean) || "未命名阶段",
      dueOn: row.stage_due_on ? String(row.stage_due_on instanceof Date ? row.stage_due_on.toISOString().slice(0, 10) : row.stage_due_on).slice(0, 10) : null } : null,
    stageOwnership: row.stage_id ? { state: "stage", reason: null } : row.has_stage_row ? { state: "none", reason: row.no_stage_reason ?? null } : { state: "unassigned", reason: null },
    plan: row.plan_version === null || row.plan_version === undefined ? null : {
      plannedStartAt: optionalIso(row.planned_start_at), dueAt: optionalIso(row.due_at),
      priority: row.priority === null || row.priority === undefined ? null : int(row.priority),
      version: int(row.plan_version), actorId: row.plan_actor_id ?? null, updatedAt: optionalIso(row.plan_updated_at),
    },
    ...(row.live_use_by ? { liveUse: { by: String(row.live_use_by), dueAt: iso(row.live_use_due_at), where: String(row.live_use_where) } } : {}),
    dependencies: ((row.dependency_facts ?? []) as Array<Record<string, unknown>>).map(({ liveUseFailed, dependentStarted: _started, ...fact }) =>
      ({ ...fact, ...(liveUseFailed === true ? { liveUseFailed: true as const } : {}) })) as LeaderWorkTask["dependencies"],
    dependencyVersion: int(row.dependency_version ?? 0),
    review: row.review_id ? {
      reviewId: row.review_id, decision: row.review_decision, actorId: row.review_actor_id,
      reason: row.review_reason, operationId: row.review_operation_id, at: iso(row.review_created_at),
      reviewedChangeSequence: int(row.review_change_sequence),
    } : null,
    dates: {
      createdAt: iso(row.created_at), businessChangedAt: iso(row.business_changed_at),
      startedAt: optionalIso(row.started_at), completedAt: optionalIso(row.completed_at), observedAt,
    },
    latestProgress: row.latest_change_sequence === null || row.latest_change_sequence === undefined ? null : {
      sequence: int(row.latest_change_sequence),
      entityKind: row.latest_change_kind,
      entityId: row.latest_change_entity_id,
      eventName: latestProgressEventName(row),
      changedAt: iso(row.latest_change_at),
    },
    timing,
    actionKey: `task:${row.task_id}:v${int(row.version)}:${phase}:${int(row.work_change_sequence ?? 0)}`,
  };
}

async function currentChangeSequence(db: Database, projectId: string): Promise<number> {
  const result = await db.query("SELECT COALESCE(MAX(sequence),0)::bigint AS sequence FROM leader_work_change WHERE project_id=$1", [projectId]);
  return int(result.rows[0]?.sequence ?? 0);
}

/** Fetch only the page's Task-owned source records; history stays in its original tables. */
export async function readTimingEvents(db: Database, projectId: string, taskIds: string[]): Promise<Map<string, TimingEvent[]>> {
  const result = new Map<string, TimingEvent[]>();
  if (!taskIds.length) return result;
  const rows = await db.query(`
    SELECT timeline.task_id,timeline.event || jsonb_build_object('sequence',source_change.sequence,
      'taskVersion',source_revision.version,'reservationRunId',reservation.run_id) AS event FROM (
      SELECT r.task_id,jsonb_build_object('kind','task','id',r.revision_id,'at',r.created_at,
        'state',r.state,'version',r.version,'taskRevisionId',r.revision_id) AS event
        FROM task_revision r WHERE r.project_id=$1 AND r.task_id=ANY($2::uuid[])
      UNION ALL
      SELECT h.task_id,jsonb_build_object('kind','personal_handoff','id',h.version::text,'at',h.at,
        'state',h.state,'version',h.version,'taskRevisionId',h.task_revision_id) AS event
        FROM task_handoff_revision h WHERE h.project_id=$1 AND h.task_id=ANY($2::uuid[])
      UNION ALL
      SELECT a.task_id,jsonb_build_object('kind','assignment','id',a.task_id::text||':v'||a.version,'at',a.updated_at,
        'state',a.state,'targetId',a.target_id,'version',a.version,'taskRevisionId',a.task_revision_id)
        FROM task_session_assignment_revision a
        WHERE a.project_id=$1 AND a.task_id=ANY($2::uuid[])
      UNION ALL
      SELECT a.task_id,jsonb_build_object('kind','ack','id',a.task_id::text||':v'||a.version,'at',a.ack_at,
        'state','accepted','targetId',a.target_id,'version',a.version,'taskRevisionId',a.task_revision_id)
        FROM task_session_assignment_revision a
        WHERE a.project_id=$1 AND a.task_id=ANY($2::uuid[]) AND a.ack_at IS NOT NULL
      UNION ALL
      SELECT r.task_id,jsonb_build_object('kind','run_reserved','id',r.run_id,'at',r.created_at,
        'targetId',r.session_id,'version',1,'taskRevisionId',r.task_revision_id) FROM runtime_run r
        WHERE r.project_id=$1 AND r.task_id=ANY($2::uuid[])
      UNION ALL
      SELECT r.task_id,jsonb_build_object('kind','run_bound','id',r.run_id,'at',e.created_at,
        'taskRevisionId',r.task_revision_id)
        FROM runtime_record_event e JOIN runtime_run r ON r.project_id=e.project_id AND r.run_id=e.run_id
        WHERE e.project_id=$1 AND r.task_id=ANY($2::uuid[]) AND e.kind='run.bound'
      UNION ALL
      SELECT r.task_id,jsonb_build_object('kind','run_terminal','id',r.run_id,'at',e.created_at,
        'state',CASE WHEN e.kind='run.unknown' THEN 'unknown'
          WHEN e.detail LIKE 'completed%' THEN 'completed'
          WHEN e.detail LIKE 'failed%' THEN 'failed' ELSE 'interrupted' END,
        'taskRevisionId',r.task_revision_id,'stopped',r.stop_requested_at IS NOT NULL)
        FROM runtime_record_event e JOIN runtime_run r ON r.project_id=e.project_id AND r.run_id=e.run_id
        WHERE e.project_id=$1 AND r.task_id=ANY($2::uuid[]) AND
          (e.kind='run.unknown' OR e.kind='run.status' AND
            (e.detail LIKE 'completed%' OR e.detail LIKE 'failed%' OR e.detail LIKE 'interrupted%'))
      UNION ALL
      SELECT r.task_id,jsonb_build_object('kind','run_terminal','id',r.run_id,'at',r.updated_at,
        'state',r.state,'taskRevisionId',r.task_revision_id,'stopped',r.stop_requested_at IS NOT NULL)
        FROM runtime_run r WHERE r.project_id=$1 AND r.task_id=ANY($2::uuid[])
          AND r.state IN ('completed','failed','interrupted','unknown')
          AND NOT EXISTS (SELECT 1 FROM runtime_record_event e WHERE e.project_id=r.project_id
            AND e.run_id=r.run_id AND e.kind IN ('run.status','run.unknown'))
      UNION ALL
      SELECT s.task_id,jsonb_build_object('kind','submission','id',s.submission_id,'at',s.created_at_utc,
        'state',s.state,'runId',s.run_id,'version',1,'taskRevisionId',s.task_revision_id)
        FROM ordinary_run_submission s
        WHERE s.project_id=$1 AND s.task_id=ANY($2::uuid[])
      UNION ALL
      SELECT d.task_id,jsonb_build_object('kind','delivery','id',d.delivery_id,'at',d.created_at,
        'state',d.technical_result,'runId',d.run_id,'taskRevisionId',d.task_revision_id) FROM delivery d
        WHERE d.project_id=$1 AND d.task_id=ANY($2::uuid[])
      UNION ALL
      SELECT o.task_id,jsonb_build_object('kind','observation','id',o.observation_id,'at',o.created_at,
        'state',o.result,'deliveryId',o.delivery_id,'taskRevisionId',d.task_revision_id,'uncheckedOnly',${uncheckedOnlySql("o")})
        FROM consumer_observation o JOIN delivery d ON d.project_id=o.project_id AND d.delivery_id=o.delivery_id
        WHERE o.project_id=$1 AND o.task_id=ANY($2::uuid[])
      UNION ALL
      SELECT c.task_id,jsonb_build_object('kind','closure','id',c.closure_id,'at',c.created_at,
        'taskRevisionId',c.task_revision_id)
        FROM task_closure c WHERE c.project_id=$1 AND c.task_id=ANY($2::uuid[])
      UNION ALL
      SELECT f.task_id,jsonb_build_object('kind','publication_ready','id',f.release_handoff->>'artifactRef',
        'at',f.release_handoff->>'readyForPublicationAt','targetId',f.release_handoff->>'recipient',
        'taskRevisionId',f.task_revision_id)
        FROM task_attention_follow_up_revision f WHERE f.project_id=$1 AND f.task_id=ANY($2::uuid[])
          AND f.release_handoff IS NOT NULL
      UNION ALL
      SELECT f.task_id,jsonb_build_object('kind','publication_published','id',f.publication->>'publicationRef',
        'at',f.publication->>'publishedAt','taskRevisionId',f.task_revision_id)
        FROM task_attention_follow_up_revision f
        WHERE f.project_id=$1 AND f.task_id=ANY($2::uuid[]) AND f.publication IS NOT NULL
    ) timeline LEFT JOIN task_revision source_revision ON source_revision.project_id=$1
      AND source_revision.task_id=timeline.task_id
      AND source_revision.revision_id=(timeline.event->>'taskRevisionId')::uuid
    LEFT JOIN LATERAL (
      SELECT c.sequence FROM leader_work_change c WHERE c.project_id=$1 AND c.task_id=timeline.task_id
        AND c.entity_kind=CASE timeline.event->>'kind'
          WHEN 'task' THEN 'task' WHEN 'personal_handoff' THEN 'personal_handoff'
          WHEN 'assignment' THEN 'assignment' WHEN 'ack' THEN 'assignment'
          WHEN 'run_reserved' THEN 'run' WHEN 'run_bound' THEN 'run'
          WHEN 'run_terminal' THEN 'run' WHEN 'submission' THEN 'submission'
          WHEN 'delivery' THEN 'delivery' WHEN 'observation' THEN 'observation'
          WHEN 'closure' THEN 'closure' END
        AND (CASE WHEN timeline.event->>'kind' IN ('task','personal_handoff','assignment','ack') THEN
          c.version=(timeline.event->>'version')::integer ELSE c.entity_id::text=timeline.event->>'id' END)
        AND (c.entity_kind<>'assignment' OR NOT ${unresolvedHandoffChangeSql("c")})
      ORDER BY CASE WHEN timeline.event->>'kind'='run_terminal' THEN -c.sequence ELSE c.sequence END LIMIT 1
    ) source_change ON true
    LEFT JOIN LATERAL (
      SELECT r.run_id FROM outbox_event assignment_effect
      JOIN operation_journal operation ON operation.project_id=assignment_effect.project_id
        AND operation.operation_id=assignment_effect.operation_id
        AND operation.command_type IN ('runtime.run.reserve','queue.claim','queue.continue','queue.retryFailed')
        AND operation.result->>'status'='applied'
      JOIN outbox_event run_effect ON run_effect.project_id=assignment_effect.project_id
        AND run_effect.operation_id=assignment_effect.operation_id
        AND run_effect.kind='runtime.run.requested' AND run_effect.version=1
      JOIN runtime_run r ON r.project_id=run_effect.project_id AND r.run_id=run_effect.entity_id
        AND r.operation_id=assignment_effect.operation_id
      WHERE timeline.event->>'kind'='assignment' AND timeline.event->>'state'='assigned'
        AND assignment_effect.project_id=$1 AND assignment_effect.kind='task.assignment.set'
        AND assignment_effect.entity_id=timeline.task_id
        AND assignment_effect.version=(timeline.event->>'version')::integer
        AND r.task_id=timeline.task_id
        AND r.task_revision_id=(timeline.event->>'taskRevisionId')::uuid
        AND r.session_id=CASE WHEN timeline.event->>'kind'='assignment'
          THEN (timeline.event->>'targetId')::uuid ELSE NULL::uuid END
        AND (operation.command_type<>'runtime.run.reserve' OR
          operation.result->>'entityId'=r.run_id::text AND
          operation.result->>'revisionId'=r.task_revision_id::text)
      LIMIT 1
    ) reservation ON true
    ORDER BY timeline.task_id,(timeline.event->>'at')::timestamptz`, [projectId, taskIds]);
  for (const row of rows.rows) {
    const list = result.get(row.task_id) ?? [];
    list.push(row.event as TimingEvent);
    result.set(row.task_id, list);
  }
  return result;
}

export async function withReadSnapshot<T>(db: Database, action: (snapshot: Database) => Promise<T>): Promise<T> {
  if (!(db instanceof pg.Pool)) return action(db);
  const client = await db.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function assertSnapshot(cursor: SnapshotCursor | null, view: LeaderWorkView, projectId: string,
  includeClosed: boolean, sequence: number, taskId?: string): void {
  if (cursor && (cursor.projectId !== projectId || cursor.view !== view || cursor.includeClosed !== includeClosed ||
    cursor.sequence !== sequence || cursor.taskId !== taskId))
    throw new DomainError("WORK_INDEX_CHANGED", "待处理工作已变化；请从第一页重新核对，不能把旧页当成完整快照");
}

/**
 * How many open Tasks are in each phase, from the same classification the Leader index lists (taskFactsSql). Not paged and not capped: the work board's
 * 待验收 is `counts.awaiting_acceptance`, so it can only equal the Task list's (defect 422d95ce). Closed and cancelled Tasks are not in it.
 */
export async function readLeaderWorkPhaseCounts(db: Database, projectId: string): Promise<Record<string, number>> {
  const result = await db.query(`${taskFactsSql(false, await readSchema(db))}
    SELECT phase,count(*)::int AS n FROM facts GROUP BY phase`, [projectId]);
  const counts: Record<string, number> = Object.fromEntries(Object.keys(phaseOrder).map(phase => [phase, 0]));
  for (const row of result.rows) counts[row.phase as string] = int(row.n);
  return counts;
}

/**
 * Every Task of the project (closed ones too) with the phase of the same classification the Task page and the Leader index use (taskFactsSql), and its
 * `task_stage` ownership row. The stage projection counts from this, so its 卡住 is the Task page's 受阻 and cannot drift from it.
 */
export async function readTaskStageFacts(db: Database, projectId: string): Promise<Array<{ taskId: string; phase: string; state: string; link: { stageId: string | null } | null; usedForReal: boolean }>> {
  const result = await db.query(`${taskFactsSql(true, await readSchema(db))}
    SELECT facts.task_id,facts.phase,facts.state,ts.task_id IS NOT NULL AS has_link,ts.stage_id,
      COALESCE(facts.completion_boundary='used' AND (facts.state='done'
        OR facts.live_use_handed_at IS NOT NULL AND facts.live_use_waiting IS FALSE AND facts.live_use_bad IS FALSE),false) AS used_for_real
    FROM facts LEFT JOIN task_stage ts ON ts.project_id=facts.project_id AND ts.task_id=facts.task_id`, [projectId]);
  return result.rows.map(row => ({ taskId: String(row.task_id), phase: String(row.phase), state: String(row.state),
    link: row.has_link ? { stageId: row.stage_id ? String(row.stage_id) : null } : null, usedForReal: row.used_for_real === true }));
}

/** Of the rows accepted on an older revision: those where the Task now asks for something else. */
async function changedSinceAccepted(snapshot: Database, projectId: string, rows: readonly QueryResultRow[]): Promise<Set<string>> {
  const changed = new Set<string>(), candidates = rows.filter(row => row.live_use_judged_revision_id && row.state !== "cancelled");
  if (!candidates.length) return changed;
  // Loaded here and not at the top: index.ts imports this module.
  const { PgReader } = await import("./index.js");
  // A reader only queries, and the snapshot is one connection (withReadSnapshot).
  const reader = new PgReader(snapshot as PoolClient, projectId);
  for (const row of candidates) {
    const task = { id: row.task_id, projectId, currentRevisionId: row.current_revision_id } as Task;
    // One Task whose words cannot be read is taken as unchanged: the sentence is a hint, the list is not to fail for it.
    try { if (await taskInputChanged(reader, task, row.live_use_judged_revision_id)) changed.add(task.id); }
    catch (error) { console.warn(`Task ${task.id}: could not compare it with its accepted revision: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return changed;
}

/** The task list's own rows, one per Task in list order, for `leaderWorkTaskFromRow`: `$1` project, `$2` limit, `$3` offset, `$4` one Task. */
export function taskPageSql(includeClosed: boolean, schema: Schema, taskParam?: 4): string {
  return `${taskFactsSql(includeClosed, schema, taskParam)}
      SELECT facts.*,proposal.consumer,proposal.use_required,
        proposal.acceptance_target,proposal.acceptance_precondition,proposal.acceptance_mode,proposal.acceptance_purpose,task_body.body AS content,
        EXISTS(SELECT 1 FROM task_acceptance_precondition_mark pm WHERE pm.project_id=facts.project_id
          AND pm.delivery_id=facts.delivery_id AND NOT EXISTS(SELECT 1 FROM task_acceptance_precondition_mark_void v WHERE v.project_id=pm.project_id AND v.mark_id=pm.mark_id)) AS precondition_marked,
        (SELECT jsonb_build_object('markId',pm.mark_id,'actorId',pm.actor_id,'evidence',pm.evidence,'markedAt',pm.created_at,'satisfiedAt',pm.satisfied_at)
          FROM task_acceptance_precondition_mark pm WHERE pm.project_id=facts.project_id AND pm.delivery_id=facts.delivery_id
          AND NOT EXISTS(SELECT 1 FROM task_acceptance_precondition_mark_void v WHERE v.project_id=pm.project_id AND v.mark_id=pm.mark_id) ORDER BY pm.generation DESC LIMIT 1) AS precondition_mark,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('markId',pm.mark_id,'actorId',pm.actor_id,'evidence',pm.evidence,'markedAt',pm.created_at,'satisfiedAt',pm.satisfied_at,
            'voidedBy',v.actor_id,'voidedAt',v.created_at,'voidReason',v.reason) ORDER BY pm.generation)
          FROM task_acceptance_precondition_mark pm JOIN task_acceptance_precondition_mark_void v ON v.project_id=pm.project_id AND v.mark_id=pm.mark_id
          WHERE pm.project_id=facts.project_id AND pm.delivery_id=facts.delivery_id),'[]'::jsonb) AS precondition_voided,
        (SELECT o.result FROM consumer_observation o WHERE o.project_id=facts.project_id AND o.delivery_id=facts.delivery_id
          AND o.observer=proposal.consumer ORDER BY o.sequence DESC LIMIT 1) AS consumer_own_result,
        resign.consumer AS resign_consumer,
        stage.stage_id,stage.deliverable AS stage_deliverable,sm.short_name AS stage_short_name,sm.due_on::text AS stage_due_on,
        ts.task_id IS NOT NULL AS has_stage_row,ts.no_stage_reason,
        goal.goal_id,goal.outcome AS goal_outcome,
        COALESCE(dependencies.items,'[]'::jsonb) AS dependency_facts,
        CASE WHEN native_observation.session_id IS NULL THEN NULL ELSE
          native_observation.projection || jsonb_build_object('observedAt',native_observation.observed_at,
            'lastEventAt',native_observation.last_event_at,'freshness',native_observation.freshness)
        END AS native_observation,
        CASE WHEN follow_up.task_revision_id=facts.current_revision_id THEN
          follow_up.release_handoff->>'recipient' END AS publication_owner,
        follow_up.task_revision_id AS follow_up_task_revision_id,
        follow_up.waiting_on AS follow_up_waiting_on,
        follow_up.release_handoff AS current_release_handoff,
        follow_up.updated_at AS follow_up_updated_at,
        follow_up.version AS follow_up_version,
        follow_up.decision AS follow_up_decision,follow_up.action_taken AS follow_up_action,
        follow_up.evidence_ref AS follow_up_evidence,follow_up.next_check_at AS follow_up_next_check_at,
        reader_evidence.task_id AS reader_evidence_task,reader_evidence.revision_id AS reader_evidence_revision,
        reader_evidence.state AS reader_evidence_state
      -- The page is picked first: what follows is looked up for its rows only, not for every Task of the project.
      FROM (SELECT * FROM facts ORDER BY ${taskOrderSql} LIMIT $2 OFFSET $3) facts
      LEFT JOIN LATERAL (SELECT p.consumer,p.use_required,p.stage_id,p.acceptance_target,p.acceptance_precondition,p.acceptance_mode,p.acceptance_purpose,
          -- The work index also reads historical schemas from before Flow pins were introduced.
          NULLIF(to_jsonb(p)->>'flow_name','') AS flow_name FROM task_proposal p
        JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id
          AND r.revision_id=p.task_revision_id
        WHERE p.project_id=facts.project_id AND p.task_id=facts.task_id
        ORDER BY r.version DESC LIMIT 1) proposal ON true
      LEFT JOIN LATERAL (${claimedQueueAcceptanceSql("facts.project_id", "facts.task_id")}) claim_acceptance
        ON facts.delivery_id IS NOT NULL
      LEFT JOIN runtime_run delivery_run ON delivery_run.project_id=facts.project_id AND delivery_run.run_id=facts.delivery_run_id
      LEFT JOIN LATERAL (
        SELECT recipient.actor AS consumer
        FROM (SELECT COALESCE(NULLIF(proposal.consumer,''),claim_acceptance.consumer_id) AS actor) recipient
        WHERE facts.state='in_progress' AND facts.delivery_result='passed'
          AND facts.delivery_task_revision_id=facts.current_revision_id
          AND COALESCE(facts.latest_run_state,'') NOT IN ('requested','dispatching','running','unknown')
          AND proposal.flow_name IS NULL AND proposal.acceptance_purpose IS DISTINCT FROM 'opinion'
          AND (proposal.use_required OR proposal.acceptance_mode IS NOT NULL)
          AND (proposal.acceptance_mode IS NULL OR NULLIF(proposal.consumer,'') IS NULL)
          AND (claim_acceptance.run_id IS NULL OR (claim_acceptance.run_id=facts.delivery_run_id
            AND recipient.actor=claim_acceptance.consumer_id))
          AND (proposal.acceptance_mode IS NULL OR facts.delivery_run_id IS NULL OR
            (delivery_run.state='completed' AND delivery_run.task_id=facts.task_id AND delivery_run.version=facts.delivery_run_version))
          AND (proposal.acceptance_mode IS DISTINCT FROM 'independent_agent' OR
            facts.delivery_submitter<>recipient.actor)
          AND facts.observation_actor_id<>recipient.actor
          AND (SELECT o.result FROM consumer_observation o
            WHERE o.project_id=facts.project_id AND o.delivery_id=facts.delivery_id
              AND o.observer=recipient.actor
            ORDER BY o.sequence DESC LIMIT 1)='used'
      ) resign ON true
      LEFT JOIN task_stage ts ON ts.project_id=facts.project_id AND ts.task_id=facts.task_id
      LEFT JOIN project_stage stage ON stage.project_id=facts.project_id AND stage.stage_id=ts.stage_id
      LEFT JOIN stage_milestone sm ON sm.project_id=stage.project_id AND sm.stage_id=stage.stage_id
      LEFT JOIN project_goal goal ON goal.project_id=stage.project_id AND goal.goal_id=stage.goal_id
      LEFT JOIN session_native_observation native_observation ON
        native_observation.project_id=facts.project_id AND native_observation.session_id=facts.latest_run_session_id
      LEFT JOIN task_attention_follow_up follow_up ON follow_up.project_id=facts.project_id
        AND follow_up.task_id=facts.task_id
      LEFT JOIN document_revision task_body ON proposal.acceptance_purpose='opinion'
        AND task_body.project_id=facts.project_id AND task_body.document_id=facts.content_document_id
        AND task_body.revision_id=facts.content_revision_id
      LEFT JOIN task_revision reader_evidence ON reader_evidence.project_id=facts.project_id
        AND reader_evidence.task_id=substring(follow_up.evidence_ref FROM '^task:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})@')::uuid
        AND reader_evidence.revision_id=substring(follow_up.evidence_ref FROM '@([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')::uuid
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('taskId',d.depends_on_task_id,'title',dt.title,'state',dt.state,
          'currentRevisionId',dt.current_revision_id,'actorId',d.actor_id,'reason',d.reason,'createdAt',d.created_at,
          -- When the dependency became satisfied: its closure of the current revision, or the accepted resident queue release that settled it
          -- (resident_queue_claim.released_at, the moment the queue accepted the release), whichever came first.
          'satisfiedAt',(SELECT min(x.at) FROM (
              SELECT c.created_at AS at FROM task_closure c WHERE c.project_id=d.project_id AND c.task_id=d.depends_on_task_id
                AND c.task_revision_id=dt.current_revision_id
              UNION ALL
              SELECT q.released_at FROM resident_queue_claim q JOIN resident_queue_attempt a ON a.project_id=q.project_id AND a.claim_id=q.claim_id
                WHERE q.project_id=d.project_id AND q.task_id=d.depends_on_task_id AND q.release_kind='accepted'
                  AND a.task_revision_id=dt.current_revision_id${schema.liveUse ? `
              UNION ALL
              SELECT h.handed_over_at FROM task_handover h WHERE h.project_id=d.project_id AND h.task_id=d.depends_on_task_id
                AND ${handedOverPrerequisite(schema)}` : ""}) x),
          'acceptanceSatisfied',EXISTS(SELECT 1 FROM task_closure c
            WHERE c.project_id=d.project_id AND c.task_id=d.depends_on_task_id
              AND c.task_revision_id=dt.current_revision_id)
            OR EXISTS(SELECT 1 FROM resident_queue_claim q
              JOIN resident_queue_attempt a ON a.project_id=q.project_id AND a.claim_id=q.claim_id
              WHERE q.project_id=d.project_id AND q.task_id=d.depends_on_task_id AND q.release_kind='accepted'
                AND a.task_revision_id=dt.current_revision_id)
            OR ${handedOverPrerequisite(schema)},
          'liveUseFailed',${schema.liveUse ? `dt.state='in_progress' AND task_handed_over_delivery(d.project_id,d.depends_on_task_id) IS NULL
            AND EXISTS(SELECT 1 FROM task_handover h WHERE h.project_id=d.project_id AND h.task_id=d.depends_on_task_id
              AND task_delivery_sent_back(h.project_id,h.delivery_id))` : "false"},
          'dependentStarted',${schema.liveUse ? `EXISTS(SELECT 1 FROM runtime_run r WHERE r.project_id=d.project_id AND r.task_id=d.task_id
            AND r.created_at>=(SELECT min(h.handed_over_at) FROM task_handover h WHERE h.project_id=d.project_id
              AND h.task_id=d.depends_on_task_id))` : "false"})
          ORDER BY dt.title,d.depends_on_task_id) AS items
        FROM task_dependency d JOIN LATERAL (SELECT p.title,p.state,p.current_revision_id FROM task p
          WHERE p.project_id=d.project_id AND p.task_id=d.depends_on_task_id LIMIT 1) dt ON true
        WHERE d.project_id=facts.project_id AND d.task_id=facts.task_id) dependencies ON true
      ORDER BY ${taskOrderSql}`;
}

export async function readLeaderWorkTasks(db: Database, projectId: string, query: LeaderWorkQuery,
  observedAtOverride?: string): Promise<LeaderWorkPage<LeaderWorkTask>> {
  return withReadSnapshot(db, async snapshot => {
    const sequence = await currentChangeSequence(snapshot, projectId);
    const cursor = decodeCursor(query.cursor, "tasks") as SnapshotCursor | null;
    assertSnapshot(cursor, "tasks", projectId, query.includeClosed === true, sequence, query.taskId);
    const offset = cursor?.offset ?? 0;
    const schema = await readSchema(snapshot);
    const summary = await snapshot.query(`${taskFactsSql(query.includeClosed === true, schema, query.taskId ? 2 : undefined)}
      SELECT count(*)::int AS total,
        ${Object.keys(phaseOrder).map(phase =>
          `count(*) FILTER (WHERE phase='${phase}')::int AS ${phase}`).join(",")},
        count(*) FILTER (WHERE review_decision='acknowledged')::int AS review_acknowledged,
        count(*) FILTER (WHERE review_decision='deferred')::int AS review_deferred
      FROM facts`, query.taskId ? [projectId, query.taskId] : [projectId]);
    const total = int(summary.rows[0]?.total ?? 0);
    if (offset > total) throw new DomainError("INVALID_CURSOR", "待处理工作分页位置超出当前快照");
    const pageResult = await snapshot.query(taskPageSql(query.includeClosed === true, schema, query.taskId ? 4 : undefined),
      query.taskId ? [projectId, query.limit, offset, query.taskId] : [projectId, query.limit, offset]);
    const observedAt = observedAtOverride ?? new Date().toISOString();
    const events = await readTimingEvents(snapshot, projectId, pageResult.rows.map(row => row.task_id as string));
    const voided = await changedSinceAccepted(snapshot, projectId, pageResult.rows);
    const notices = await readAssignmentNotices(snapshot, projectId, pageResult.rows.map(row => row.task_id as string), schema);
    const merged = await readMerged(snapshot, projectId, pageResult.rows, schema);
    const items = pageResult.rows.map(row => leaderWorkTaskFromRow({ ...row, own_merged: merged.get(row.task_id),
      live_use_voided: voided.has(row.task_id), timing_events: events.get(row.task_id) ?? [], assignment_notice: notices.get(row.task_id) }, observedAt));
    const nextOffset = offset + items.length;
    const counts = Object.fromEntries(Object.keys(phaseOrder).map(phase =>
      [phase, int(summary.rows[0]?.[phase] ?? 0)]));
    counts.review_acknowledged = int(summary.rows[0]?.review_acknowledged ?? 0);
    counts.review_deferred = int(summary.rows[0]?.review_deferred ?? 0);
    return {
      items, total, counts, changeSequence: sequence, observedAt, partial: false,
      nextCursor: nextOffset < total ? encodeCursor({ version: 1, view: "tasks", projectId,
        includeClosed: query.includeClosed === true, ...(query.taskId ? { taskId: query.taskId } : {}),
        sequence, offset: nextOffset }) : null,
    };
  });
}

export async function readLeaderWorkTask(
  db: Database,
  projectId: string,
  taskId: string,
  observedAt?: string,
): Promise<LeaderWorkTask | null> {
  const page = await readLeaderWorkTasks(db, projectId, {
    view: "tasks", limit: 1, includeClosed: true, taskId,
  }, observedAt);
  return page.items[0] ?? null;
}

interface DocumentRow extends QueryResultRow {
  document_id: string; version: number; title: string; kind: string | null; status: "draft" | "published" | "archived";
  current_revision_id: string; adopted_revision_id: string | null; current_at: Date; created_at: Date;
  adopted_at: Date | null; changed_at: Date | null; references: LeaderWorkDocument["references"] | null;
}

export function leaderWorkDocumentFromRow(row: DocumentRow, observedAt: string): LeaderWorkDocument {
  return {
    kind: "document", documentId: row.document_id, version: int(row.version), title: row.title,
    documentKind: row.kind as LeaderWorkDocument["documentKind"], author: row.author, status: row.status,
    currentRevisionId: row.current_revision_id, adoptedRevisionId: row.adopted_revision_id,
    nextAction: row.status === "archived" ? "恢复前先核对历史用途与引用任务"
      : row.status === "published" ? "核对已采纳修订是否仍适用于引用任务"
      : "审阅当前修订，再发布或归档",
    dates: { createdAt: iso(row.created_at), currentRevisionAt: iso(row.current_at),
      adoptedAt: optionalIso(row.adopted_at), changedAt: optionalIso(row.changed_at), observedAt },
    references: row.references ?? [],
    actionKey: `document:${row.document_id}:v${int(row.version)}:${row.status}`,
  };
}

async function documentRows(db: Database, projectId: string, limit: number, offset: number,
  includeClosed: boolean): Promise<DocumentRow[]> {
  const uuid = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
  const citation = [
    `(?<![a-z0-9-])${uuid}@${uuid}(?![a-z0-9-])`,
    // A pinned URL ends at its complete revision UUID, even directly before punctuation in prose.
    `/p/${projectId}/documents/${uuid}(?:[?]revision=${uuid}(?![a-z0-9-])|(?=$|[[:space:])。，,；;）]))`,
    `文档(?:编号|ID)?[[:space:]:：]*${uuid}[[:space:],，;；]+(?:固定)?修订(?:号|编号|ID)?[[:space:]:：]*${uuid}(?![a-z0-9-])`,
  ].join("|");
  // Some reports put the document ID on its own line and the fixed revision later in the same record.
  const documentLine = `^[[:blank:]]*(?:报告)?文档(?:编号|ID)?[[:blank:]:：]*${uuid}[[:blank:]]*$`;
  const fixedRevision = `固定(?:报告)?修订(?:编号|号|ID)?[[:space:]:：]*${uuid}(?![a-z0-9-])`;
  const result = await db.query(`${documentFactsSql(includeClosed)}, notes AS (
      SELECT task_id,'observation' AS relation,created_at,sequence,observation_id AS record_id,
        concat_ws(chr(10),evidence,reason) AS note FROM consumer_observation WHERE project_id=$1
      UNION ALL
      SELECT task_id,'delivery',created_at,NULL,delivery_id,concat_ws(chr(10),technical_evidence,reason)
        FROM delivery WHERE project_id=$1
    ), report_refs AS MATERIALIZED (
      SELECT DISTINCT ON (task_id,document_id,relation) task_id,document_id,relation,revision_id
      FROM (
        SELECT n.task_id,pd.document_id,n.relation,r.revision_id,n.sequence,n.created_at,n.record_id,false AS artifact
        FROM notes n
        CROSS JOIN LATERAL (
          SELECT coalesce(parts[1],parts[3],parts[5])::uuid AS doc_id,coalesce(parts[2],parts[4],parts[6])::uuid AS rev_id
          FROM regexp_matches(n.note,$4,'gi') AS hit(parts)
          UNION ALL
          SELECT doc.parts[1]::uuid,rev.parts[1]::uuid
          FROM regexp_matches(n.note,$5,'gin') AS doc(parts)
          CROSS JOIN regexp_matches(n.note,$6,'gi') AS rev(parts)
        ) ref
        JOIN process_document pd ON pd.project_id=$1 AND pd.document_id=ref.doc_id
        LEFT JOIN document_revision r ON r.project_id=pd.project_id AND r.document_id=pd.document_id AND r.revision_id=ref.rev_id
        WHERE ref.rev_id IS NULL OR r.revision_id IS NOT NULL
        UNION ALL
        SELECT dl.task_id,r.document_id,'delivery',r.revision_id,NULL,dl.created_at,dl.delivery_id,true
        FROM delivery dl JOIN document_revision r ON r.project_id=dl.project_id AND r.revision_id::text=dl.artifact_revision
        WHERE dl.project_id=$1 AND (dl.artifact_ref='document:' || r.document_id::text || '@' || r.revision_id::text
          OR regexp_replace(dl.artifact_ref,'^(https?://[^/#?]+)?#?','')=
            '/p/' || r.project_id::text || '/documents/' || r.document_id::text || '?revision=' || r.revision_id::text)
      ) resolved
      ORDER BY task_id,document_id,relation,sequence DESC,created_at DESC,record_id DESC,artifact DESC,revision_id NULLS LAST
    )
    SELECT facts.*,COALESCE(refs.items,'[]'::jsonb) AS refs
    -- The page is picked first: references are collected for its documents only.
    FROM (SELECT * FROM facts ORDER BY CASE facts.status WHEN 'archived' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END,
      facts.title,facts.document_id LIMIT $2 OFFSET $3) facts
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('taskId',x.task_id,'title',x.title,'state',x.state,
        'relations',x.relations,'reportRevisionId',coalesce(c.revision_id,d.revision_id),
        'stage',CASE WHEN s.stage_id IS NOT NULL THEN jsonb_build_object('id',s.stage_id,'title',coalesce(m.short_name,s.deliverable)) END) ORDER BY x.title,x.task_id) AS items
      FROM (
        SELECT t.task_id,t.title,t.state,array_agg(DISTINCT relation ORDER BY relation) AS relations
        FROM (
          SELECT t.task_id,'content'::text AS relation FROM task t
            WHERE t.project_id=facts.project_id AND t.content_document_id=facts.document_id
          UNION ALL
          SELECT t.task_id,'link'::text AS relation FROM task_document_link l
            JOIN task t ON t.project_id=l.project_id AND t.task_id=l.task_id
            WHERE l.project_id=facts.project_id AND l.document_id=facts.document_id
          UNION ALL
          SELECT t.task_id,'basis'::text AS relation FROM task t
            JOIN task_revision tr ON tr.project_id=t.project_id AND tr.task_id=t.task_id AND tr.revision_id=t.current_revision_id
            JOIN basis_set bs ON bs.project_id=tr.project_id AND bs.task_id=tr.task_id
              AND bs.task_revision_id=tr.revision_id AND bs.basis_set_id=tr.basis_set_id AND bs.sealed
            JOIN basis_member bm ON bm.project_id=bs.project_id AND bm.task_id=bs.task_id
              AND bm.task_revision_id=bs.task_revision_id AND bm.basis_set_id=bs.basis_set_id
            WHERE t.project_id=facts.project_id AND bm.document_id=facts.document_id
          UNION ALL
          SELECT r.task_id,r.relation FROM report_refs r WHERE r.document_id=facts.document_id
          UNION ALL
          SELECT t.task_id,'origin'::text AS relation FROM process_document pd
            JOIN task t ON t.project_id=pd.project_id AND t.task_id=pd.origin_task_id
            WHERE pd.project_id=facts.project_id AND pd.document_id=facts.document_id
        ) relations
        JOIN task t ON t.project_id=facts.project_id AND t.task_id=relations.task_id
        GROUP BY t.task_id,t.title,t.state
      ) x
      LEFT JOIN report_refs c ON c.relation='observation' AND c.task_id=x.task_id AND c.document_id=facts.document_id
      LEFT JOIN report_refs d ON d.relation='delivery' AND d.task_id=x.task_id AND d.document_id=facts.document_id
      LEFT JOIN task_stage ts ON ts.project_id=facts.project_id AND ts.task_id=x.task_id
      LEFT JOIN project_stage s ON s.project_id=ts.project_id AND s.stage_id=ts.stage_id
      LEFT JOIN stage_milestone m ON m.project_id=s.project_id AND m.stage_id=s.stage_id
    ) refs ON true
    ORDER BY CASE facts.status WHEN 'archived' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END,
      facts.title,facts.document_id`, [projectId, limit, offset, citation, documentLine, fixedRevision]);
  return result.rows.map(row => ({ ...row, references: row.refs })) as DocumentRow[];
}

export async function readLeaderWorkDocuments(db: Database, projectId: string, query: LeaderWorkQuery): Promise<LeaderWorkPage<LeaderWorkDocument>> {
  return withReadSnapshot(db, async snapshot => {
    const sequence = await currentChangeSequence(snapshot, projectId);
    const cursor = decodeCursor(query.cursor, "documents") as SnapshotCursor | null;
    assertSnapshot(cursor, "documents", projectId, query.includeClosed === true, sequence);
    const offset = cursor?.offset ?? 0;
    const summary = await snapshot.query(`${documentFactsSql(query.includeClosed === true)}
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status='draft')::int AS draft,
        count(*) FILTER (WHERE status='published')::int AS published,
        count(*) FILTER (WHERE status='archived')::int AS archived
      FROM facts`, [projectId]);
    const total = int(summary.rows[0]?.total ?? 0);
    if (offset > total) throw new DomainError("INVALID_CURSOR", "文档分页位置超出当前快照");
    const rows = await documentRows(snapshot, projectId, query.limit, offset, query.includeClosed === true);
    const observedAt = new Date().toISOString();
    const items = rows.map(row => leaderWorkDocumentFromRow(row, observedAt));
    const nextOffset = offset + items.length;
    const counts = Object.fromEntries(["draft", "published", "archived"].map(status =>
      [status, int(summary.rows[0]?.[status] ?? 0)]));
    return {
      items, total, counts, changeSequence: sequence, observedAt, partial: false,
      nextCursor: nextOffset < total ? encodeCursor({ version: 1, view: "documents", projectId,
        includeClosed: query.includeClosed === true, sequence, offset: nextOffset }) : null,
    };
  });
}

export async function readLeaderWorkIndex(db: Database, projectId: string, query: LeaderWorkQuery) {
  return query.view === "tasks" ? readLeaderWorkTasks(db, projectId, query) : readLeaderWorkDocuments(db, projectId, query);
}

export async function readLeaderWorkChanges(db: Database, projectId: string, limit: number, cursor?: string): Promise<LeaderWorkChangesPage> {
  return withReadSnapshot(db, async snapshot => {
    const cursorValue = decodeCursor(cursor, "changes") as ChangesCursor | null;
    if (cursorValue && cursorValue.projectId !== projectId)
      throw new DomainError("INVALID_CURSOR", "变化游标属于另一个项目");
    const after = cursorValue?.sequence ?? 0;
    const sequence = await currentChangeSequence(snapshot, projectId);
    const result = await snapshot.query(`SELECT sequence,entity_kind,entity_id,task_id,document_id,version,changed_at
      FROM leader_work_change WHERE project_id=$1 AND sequence>$2 AND sequence<=$3
      ORDER BY sequence LIMIT $4`, [projectId, after, sequence, limit + 1]);
    const items: LeaderWorkChange[] = result.rows.slice(0, limit).map(row => ({
      sequence: int(row.sequence), entityKind: row.entity_kind, entityId: row.entity_id, taskId: row.task_id ?? null,
      documentId: row.document_id ?? null, version: row.version === null ? null : int(row.version), changedAt: iso(row.changed_at),
    }));
    return {
      items, changeSequence: sequence, observedAt: new Date().toISOString(),
      nextCursor: encodeCursor({ version: 1, view: "changes", projectId,
        sequence: items.at(-1)?.sequence ?? sequence }),
    };
  });
}

function commandHash(value: unknown): string {
  return createHash("sha256").update(stableJson(value), "utf8").digest("hex");
}
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

export class PgLeaderWorkWriter {
  constructor(private readonly pool: Pool) {}

  async setTaskPlan(principal: Principal, projectId: string, input: LeaderWorkPlanCommand): Promise<CommandResult> {
    const command = leaderWorkPlanCommandSchema.parse({ ...input, projectId });
    return this.perform(projectId, principal, command, "work.plan.set", async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`leader-work:${projectId}`]);
      const task = await client.query("SELECT version FROM task WHERE project_id=$1 AND task_id=$2 FOR UPDATE",
        [projectId, command.taskId]);
      if (!task.rows[0]) throw new DomainError("TASK_UNAVAILABLE", "Task does not exist in this project");
      if (int(task.rows[0].version) !== command.expectedTaskVersion)
        throw new DomainError("VERSION_CONFLICT", "Task changed before the plan update", int(task.rows[0].version));
      const existing = await client.query("SELECT version FROM task_work_plan WHERE project_id=$1 AND task_id=$2 FOR UPDATE",
        [projectId, command.taskId]);
      const observed = existing.rows[0] ? int(existing.rows[0].version) : 0;
      if (observed !== command.expectedPlanVersion)
        throw new DomainError("VERSION_CONFLICT", "Task plan changed", observed);
      const version = observed + 1;
      await client.query(`INSERT INTO task_work_plan(project_id,task_id,version,planned_start_at,due_at,priority,
          actor_id,reason,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(project_id,task_id) DO UPDATE SET version=EXCLUDED.version,
          planned_start_at=EXCLUDED.planned_start_at,due_at=EXCLUDED.due_at,priority=EXCLUDED.priority,
          actor_id=EXCLUDED.actor_id,reason=EXCLUDED.reason,updated_at=EXCLUDED.updated_at`,
        [projectId, command.taskId, version, command.plannedStartAt, command.dueAt, command.priority,
          principal.actorId, command.reason, new Date().toISOString()]);
      return { status: "applied", operationId: command.operationId, entityId: command.taskId, version };
    });
  }

  async setTaskDependencies(principal: Principal, projectId: string, input: LeaderWorkDependenciesCommand): Promise<CommandResult> {
    const command = leaderWorkDependenciesCommandSchema.parse({ ...input, projectId });
    return this.perform(projectId, principal, command, "work.dependencies.set", async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`leader-work:${projectId}`]);
      const task = await client.query("SELECT version FROM task WHERE project_id=$1 AND task_id=$2 FOR UPDATE",
        [projectId, command.taskId]);
      if (!task.rows[0]) throw new DomainError("TASK_UNAVAILABLE", "Task does not exist in this project");
      if (int(task.rows[0].version) !== command.expectedTaskVersion)
        throw new DomainError("VERSION_CONFLICT", "Task changed before the dependency update", int(task.rows[0].version));
      const existing = await client.query("SELECT version FROM task_dependency_head WHERE project_id=$1 AND task_id=$2 FOR UPDATE",
        [projectId, command.taskId]);
      const observed = existing.rows[0] ? int(existing.rows[0].version) : 0;
      if (observed !== command.expectedDependencyVersion)
        throw new DomainError("VERSION_CONFLICT", "Task dependencies changed", observed);
      if (command.dependsOnTaskIds.includes(command.taskId))
        throw new DomainError("DEPENDENCY_CYCLE", "A Task cannot depend on itself");
      if (command.dependsOnTaskIds.length) {
        const found = await client.query("SELECT task_id FROM task WHERE project_id=$1 AND task_id=ANY($2::uuid[])",
          [projectId, command.dependsOnTaskIds]);
        if (found.rowCount !== command.dependsOnTaskIds.length)
          throw new DomainError("TASK_UNAVAILABLE", "One or more dependency Tasks do not exist in this project");
        const cycle = await client.query(`WITH RECURSIVE reach(task_id) AS (
            SELECT unnest($2::uuid[])
            UNION
            SELECT d.depends_on_task_id FROM task_dependency d
              JOIN reach r ON r.task_id=d.task_id WHERE d.project_id=$1
          ) SELECT EXISTS(SELECT 1 FROM reach WHERE task_id=$3) AS cycle`,
          [projectId, command.dependsOnTaskIds, command.taskId]);
        if (cycle.rows[0]?.cycle === true) throw new DomainError("DEPENDENCY_CYCLE", "Dependency update would create a cycle");
      }
      const version = observed + 1;
      await client.query("DELETE FROM task_dependency WHERE project_id=$1 AND task_id=$2", [projectId, command.taskId]);
      for (const dependencyId of command.dependsOnTaskIds)
        await client.query(`INSERT INTO task_dependency(project_id,task_id,depends_on_task_id,actor_id,reason,created_at)
          VALUES($1,$2,$3,$4,$5,$6)`,
          [projectId, command.taskId, dependencyId, principal.actorId, command.reason, new Date().toISOString()]);
      await client.query(`INSERT INTO task_dependency_head(project_id,task_id,version,updated_at) VALUES($1,$2,$3,$4)
        ON CONFLICT(project_id,task_id) DO UPDATE SET version=EXCLUDED.version,updated_at=EXCLUDED.updated_at`,
        [projectId, command.taskId, version, new Date().toISOString()]);
      return { status: "applied", operationId: command.operationId, entityId: command.taskId, version };
    });
  }

  async setTaskReview(principal: Principal, projectId: string, input: LeaderWorkReviewCommand): Promise<CommandResult> {
    const command = leaderWorkReviewCommandSchema.parse({ ...input, projectId });
    return this.perform(projectId, principal, command, "work.review.set", async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`leader-work:${projectId}`]);
      const task = await client.query("SELECT version,current_revision_id FROM task WHERE project_id=$1 AND task_id=$2 FOR UPDATE",
        [projectId, command.taskId]);
      if (!task.rows[0]) throw new DomainError("TASK_UNAVAILABLE", "Task does not exist in this project");
      if (int(task.rows[0].version) !== command.expectedTaskVersion)
        throw new DomainError("VERSION_CONFLICT", "Task changed before the review decision", int(task.rows[0].version));
      if (task.rows[0].current_revision_id !== command.expectedTaskRevisionId)
        throw new DomainError("VERSION_CONFLICT", "Task revision changed before the review decision");
      const sequence = await client.query(`SELECT COALESCE(MAX(sequence),0)::bigint AS sequence
        FROM leader_work_change c WHERE c.project_id=$1
          AND ${relatedTaskChangeScope("$1", "$2", "c")}`, [projectId, command.taskId]);
      if (int(sequence.rows[0]?.sequence ?? 0) !== command.expectedWorkChangeSequence)
        throw new DomainError("WORK_INDEX_CHANGED",
          "Task-related work changed after the Leader read; reload before recording a review");
      await client.query(`INSERT INTO leader_work_review(project_id,review_id,task_id,task_version,task_revision_id,
        reviewed_change_sequence,decision,reason,actor_id,operation_id,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [projectId, randomUUID(), command.taskId, command.expectedTaskVersion, command.expectedTaskRevisionId,
          command.expectedWorkChangeSequence, command.decision, command.reason, principal.actorId,
          command.operationId, new Date().toISOString()]);
      return { status: "applied", operationId: command.operationId, entityId: command.taskId,
        version: command.expectedTaskVersion };
    });
  }

  private async perform(projectId: string, principal: Principal,
    command: LeaderWorkPlanCommand | LeaderWorkDependenciesCommand | LeaderWorkReviewCommand, commandType: string,
    action: (client: PoolClient) => Promise<Extract<CommandResult, { status: "applied" }>>): Promise<CommandResult> {
    const client = await this.pool.connect();
    const hash = commandHash({ ...command, actorId: principal.actorId, projectId });
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [projectId]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`leader-work-operation:${command.operationId}`]);
      const existing = await client.query(`SELECT actor_id,command_hash,command_type,result FROM operation_journal
        WHERE project_id=$1 AND operation_id=$2 FOR UPDATE`, [projectId, command.operationId]);
      if (existing.rows[0]) {
        if (existing.rows[0].actor_id !== principal.actorId || existing.rows[0].command_hash !== hash ||
          existing.rows[0].command_type !== commandType)
          throw new DomainError("OPERATION_CONFLICT", "Operation ID was already used for another command");
        await client.query("COMMIT");
        return existing.rows[0].result as CommandResult;
      }
      const result = await action(client);
      await client.query(`INSERT INTO operation_journal(project_id,operation_id,actor_id,command_hash,command_type,result,created_at)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,
        [projectId, command.operationId, principal.actorId, hash, commandType, JSON.stringify(result), new Date().toISOString()]);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
