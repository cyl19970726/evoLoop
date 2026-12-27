import { hasDecisionAuthority, type Principal } from "@evoloop/contracts";
import type { Pool } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import type { ClosedDecision, DecisionItem, DecisionRequest, DecisionRequestView, DecisionRequestsWaitingAt, DecisionRequestsWaitingQuery,
  DecisionRequestWaitingEvidence, DecisionsForMe } from "@evoloop/contracts/decision-requests";
import { DELIVERY_SELECT, deliveryOf, NOT_TO_DO } from "./decision-delivery.js";

const iso = (v: Date | string): string => v instanceof Date ? v.toISOString() : v;
const mayReadRequests = (principal: Principal, projectId: string, requestedBy: string, requestedFrom: string): boolean =>
  principal.actorId === requestedBy || principal.actorId === requestedFrom || hasDecisionAuthority(principal, projectId, "task");

/**
 * 待我决定: what waits for this identity to decide, read from the records themselves (never from conversation text):
 * Role proposals and stage proposals (only for an identity that can decide them, i.e. with review), questions in a Task discussion that name
 * the identity and are not yet answered or resolved, and open decision requests addressed to it.
 */
export async function readDecisionsForMe(pool: Pool, projectId: string, principal: Principal, canDecide: boolean): Promise<DecisionsForMe> {
  const { actorId } = principal;
  const items: DecisionItem[] = [];
  if (canDecide) {
    const roles = await pool.query(`SELECT d.role_id,d.version,d.proposed_by,d.created_at_utc,r.proposal->>'title' AS title,r.proposal->>'goal' AS goal
      FROM role_definition d JOIN role_revision r ON r.project_id=d.project_id AND r.role_id=d.role_id AND r.revision_id=d.current_revision_id
      WHERE d.project_id=$1 AND d.state='candidate' ORDER BY d.created_at_utc,d.role_id`, [projectId]);
    for (const r of roles.rows) items.push({ kind: "role_proposal", id: r.role_id, title: r.title ?? "职责提案", detail: `职责提案，等你决定是否试行：${String(r.goal ?? "").slice(0, 160)}`,
      proposedBy: r.proposed_by, at: iso(r.created_at_utc), roleId: r.role_id, version: r.version });
    const stages = await pool.query(`SELECT stage_id,version,deliverable,learning_question,actor_id,created_at FROM project_stage WHERE project_id=$1 AND state='proposed' ORDER BY created_at,stage_id`, [projectId]);
    for (const s of stages.rows) items.push({ kind: "stage_proposal", id: s.stage_id, title: String(s.deliverable).slice(0, 120), detail: `阶段提案，等你决定是否开始：${String(s.learning_question).slice(0, 160)}`,
      proposedBy: s.actor_id, at: iso(s.created_at), stageId: s.stage_id, version: s.version });
  }
  // A question names me when its message is for me; it stays until I answer (a reply to it) or mark it resolved/adopted.
  const questions = await pool.query(`SELECT e.event_id,e.discussion_id,e.actor_id,e.created_at,d.task_id,d.document_id,p.title
    FROM discussion_event e JOIN discussion d ON d.project_id=e.project_id AND d.discussion_id=e.discussion_id AND d.kind='task_collaboration'
    JOIN process_document p ON p.project_id=d.project_id AND p.document_id=d.document_id
    WHERE e.project_id=$1 AND e.kind='message' AND e.collaboration_payload->>'kind'='question' AND e.collaboration_payload->>'recipientActorId'=$2
      AND NOT EXISTS(SELECT 1 FROM discussion_event a WHERE a.project_id=e.project_id AND a.discussion_id=e.discussion_id AND a.actor_id=$2 AND (
        (a.kind='message' AND a.collaboration_payload->>'replyToEventId'=e.event_id::text)
        OR (a.kind='receipt' AND a.collaboration_payload->>'messageEventId'=e.event_id::text AND a.collaboration_payload->>'stage' IN ('adopted','resolved'))))
    ORDER BY e.created_at,e.event_id`, [projectId, actorId]);
  for (const q of questions.rows) items.push({ kind: "task_question", id: q.event_id, title: q.title, detail: "Task 讨论里有一个问题指名问你，还没有回答", proposedBy: q.actor_id,
    at: iso(q.created_at), taskId: q.task_id, discussionId: q.discussion_id, eventId: q.event_id });
  const subject = hasDecisionAuthority(principal, projectId, "task") ? principal.decisionSubject ?? null : null;
  // A request whose time has run out no longer waits: it is settled without an answer (the delivery pump closes it a moment later).
  const requests = await pool.query(`SELECT * FROM decision_request WHERE project_id=$1 AND requested_from=$2 AND $3=ANY(recipient_subjects) AND state='open'
      AND (expires_at IS NULL OR expires_at>now()) ORDER BY created_at,request_id`, [projectId, actorId, subject]);
  for (const r of requests.rows) items.push({ kind: "decision_request", id: r.request_id, title: r.subject, detail: r.question, proposedBy: r.requested_by, at: iso(r.created_at),
    taskId: r.task_id, options: r.options, version: r.version, readerBrief: r.reader_brief,
    sessionId: r.session_id, turnId: r.anchor_turn_id, expiresAt: r.expires_at ? iso(r.expires_at) : null, defaultAnswer: r.default_answer, category: r.category });
  items.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const pending = hasDecisionAuthority(principal, projectId, "task") ? (await pool.query(
    `SELECT request_id,task_id,requested_from,version,created_at FROM decision_request
     WHERE project_id=$1 AND state='pending_recipient' ORDER BY created_at,request_id`, [projectId])).rows : [];
  const closed = await pool.query(`SELECT r.*,${DELIVERY_SELECT} FROM decision_request r
    LEFT JOIN decision_request_delivery d ON d.project_id=r.project_id AND d.request_id=r.request_id
    WHERE r.project_id=$1 AND r.requested_from=$2 AND $3=ANY(r.recipient_subjects)
      AND ((r.state='answered' AND r.answered_at>now()-interval '24 hours') OR (r.state='expired' AND r.expired_at>now()-interval '24 hours'))
    ORDER BY COALESCE(r.answered_at,r.expired_at) DESC,r.request_id`, [projectId, actorId, subject]);
  const recentlyAnswered: ClosedDecision[] = [], recentlyExpired: ClosedDecision[] = [];
  for (const r of closed.rows) (r.state === "answered" ? recentlyAnswered : recentlyExpired).push(closedOf(r));
  return { items, observedAt: new Date().toISOString(), ...(recentlyAnswered.length ? { recentlyAnswered } : {}), ...(recentlyExpired.length ? { recentlyExpired } : {}),
    ...(pending.length ? { pendingMethodReviews: pending.map(row => ({
    id: row.request_id, taskId: row.task_id, requestedFrom: row.requested_from, version: row.version, at: iso(row.created_at),
  })) } : {}) };
}

const closedOf = (r: Record<string, any>): ClosedDecision => ({ id: r.request_id, title: r.subject, question: r.question, state: r.state, proposedBy: r.requested_by, taskId: r.task_id,
  sessionId: r.session_id, turnId: r.anchor_turn_id, answer: r.state === "answered" ? r.answer : r.expiry_note === NOT_TO_DO ? null : r.default_answer, reason: r.answer_reason ?? null, answeredBy: r.answered_by ?? null,
  at: iso(r.state === "answered" ? r.answered_at : r.expired_at), expiresAt: r.expires_at ? iso(r.expires_at) : null, defaultAnswer: r.default_answer ?? null,
  expiryNote: r.expiry_note ?? null, category: r.category ?? null, delivery: deliveryOf(r), askedAt: iso(r.created_at), ...(r.answer_relay ? { answerRelay: r.answer_relay } : {}) });

/**
 * One request with what became of its answer. Readable by whoever the request names (asker, recipient) and by a Task decision authority;
 * `null` for anyone else, so the caller answers 404 without confirming the request exists.
 */
export async function readDecisionRequest(pool: Pool, projectId: string, principal: Principal, requestId: string): Promise<DecisionRequestView | null> {
  const r = (await pool.query(`SELECT r.*,${DELIVERY_SELECT} FROM decision_request r
    LEFT JOIN decision_request_delivery d ON d.project_id=r.project_id AND d.request_id=r.request_id
    WHERE r.project_id=$1 AND r.request_id=$2`, [projectId, requestId])).rows[0];
  if (!r) return null;
  if (!mayReadRequests(principal, projectId, r.requested_by, r.requested_from)) return null;
  return { projectId: r.project_id, id: r.request_id, requestedBy: r.requested_by, requestedFrom: r.requested_from, taskId: r.task_id, subject: r.subject, question: r.question,
    options: r.options, readerBrief: r.reader_brief, state: r.state, answer: r.answer, answerReason: r.answer_reason, answeredBy: r.answered_by, answeredAt: r.answered_at ? iso(r.answered_at) : null,
    withdrawnReason: r.withdrawn_reason, version: r.version, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), sessionId: r.session_id, turnId: r.anchor_turn_id,
    expiresAt: r.expires_at ? iso(r.expires_at) : null, defaultAnswer: r.default_answer, category: r.category, expiredAt: r.expired_at ? iso(r.expired_at) : null, expiryNote: r.expiry_note,
    delivery: deliveryOf(r), ...(r.recipient_resolution?.at ? { recipientVerifiedAt: r.recipient_resolution.at } : {}),
    // 群里作答: answered in a group and recorded by someone else; null-free so a request answered in person reads as before.
    ...(r.answer_relay ? { answerRelay: r.answer_relay } : {}) };
}

interface RequestHistoryRow {
  request_id: string;
  state: DecisionRequest["state"];
  created_at: Date;
  closed_at: Date | null;
  expires_at: Date | null;
  opened_after_review: boolean;
  recipient_verified_at: string | null;
  has_bound_participants: boolean;
}

export async function readDecisionRequestsWaitingAt(pool: Pool, projectId: string, principal: Principal,
  query: DecisionRequestsWaitingQuery): Promise<DecisionRequestsWaitingAt | null> {
  const { requestedBy, requestedFrom, after, limit } = query;
  if (!mayReadRequests(principal, projectId, requestedBy, requestedFrom)) return null;
  const cutoff = Date.parse(query.asOf);
  const asOf = new Date(cutoff).toISOString();
  const { rows } = await pool.query<RequestHistoryRow>(`
    SELECT request_id,state,created_at,expires_at,
      CASE state WHEN 'answered' THEN answered_at WHEN 'withdrawn' THEN updated_at WHEN 'expired' THEN expired_at END AS closed_at,
      recipient_resolution IS NOT NULL AS opened_after_review, recipient_resolution->>'at' AS recipient_verified_at,
      requester_subject IS NOT NULL AND COALESCE(cardinality(recipient_subjects),0)>0 AS has_bound_participants
    FROM decision_request
    WHERE project_id=$1 AND requested_by=$2 AND requested_from=$3 AND created_at<=$4
    ORDER BY created_at,request_id
  `, [projectId, requestedBy, requestedFrom, asOf]);
  const items: DecisionRequestWaitingEvidence[] = [];
  let waitingCount = 0, gaps = 0;
  let longest: DecisionRequestsWaitingAt["longest"] = null;
  for (const row of rows) {
    const created = row.created_at.getTime();
    const closed = row.closed_at?.getTime();
    if (row.state === "pending_recipient" || (row.expires_at && row.expires_at.getTime() <= cutoff)) continue;
    if (closed !== undefined && closed >= created && closed <= cutoff) continue;
    const since = row.opened_after_review ? Date.parse(row.recipient_verified_at ?? "") : created;
    if (since > cutoff) continue;
    const ref = { id: row.request_id, link: `/api/projects/${projectId}/decision-requests/${row.request_id}` };
    const terminal = row.state === "answered" || row.state === "withdrawn" || row.state === "expired";
    const reason = !row.has_bound_participants ? "missing_participant_binding"
      : !Number.isFinite(since) || since < created ? "missing_recipient_time"
        : terminal && (closed === undefined || closed < since) ? "missing_close_time" : null;
    if (reason) {
      gaps++;
      items.push({ ...ref, kind: "gap", createdAt: row.created_at.toISOString(), reason });
      continue;
    }
    const start = new Date(since).toISOString();
    const waitSeconds = (cutoff - since) / 1000;
    items.push({ ...ref, kind: "waiting", since: start });
    waitingCount++;
    if (!longest || waitSeconds > longest.waitSeconds) longest = { ...ref, since: start, waitSeconds };
  }
  const cursor = after ? items.findIndex(item => item.id === after) : -1;
  if (after && cursor < 0) throw new DomainError("INVALID_CURSOR", "Use nextAfter from the same historical request query");
  const page = items.slice(cursor + 1, cursor + 1 + limit);
  return { asOf, requestedBy, requestedFrom,
    coverage: { source: "decision_requests", matchedRequests: rows.length, gaps, countKind: gaps ? "lower_bound" : "exact" },
    waitingCount, longest, items: page, nextAfter: cursor + 1 + page.length < items.length ? page.at(-1)!.id : null };
}
