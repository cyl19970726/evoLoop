import { teamRoleSql, teamSessionSql } from "./own-sessions.js";
import { pendingPersonalReviewSql } from "./team.js";
import type { Pool } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import { readLeaderWorkPhaseCounts } from "./work-index.js";
import { GATE_ATTENTION_MINUTES, IDLE_MESSAGE_WAIT_MINUTES, type SchedEvent, SchedEventsPage, WorkBoardInFlight, WorkBoardLeaderItem, WorkBoardQueueItem, WorkBoardSession, WorkBoardSnapshot, type WorkBoardSquad, WorkBoardWaitingTask, WorkBoardWork } from "@evoloop/contracts/work-board";
import type { WorkBoardFirstProcessedMessageWait, WorkBoardMessageQueueAtCutoff, WorkBoardRecoveryDecision, WorkBoardRecoveryEpisode } from "@evoloop/contracts/work-board";

type Db = Pick<Pool, "query">;
const iso = (v: Date | string | null): string | null => v === null ? null : v instanceof Date ? v.toISOString() : v;
const num = (v: unknown): number => Number(v);

/** Where an event's subject can be opened (API paths that exist today); null when the subject has no read of its own. */
function linkOf(projectId: string, kind: string, id: string, taskId: string | null): string | null {
  const base = `/api/projects/${projectId}`;
  switch (kind) {
    case "task": return `${base}/tasks/${id}`;
    case "message": return `${base}/session-messages/${id}`;
    case "run": return `${base}/runtime/runs/${id}`;
    case "packet": return `${base}/leader-notice-packets/${id}`;
    default: return taskId ? `${base}/tasks/${taskId}` : null;
  }
}

export interface SchedEventQuery {
  /** Continue after this seq (exclusive). Absent: from the oldest retained event. */
  after?: number;
  limit: number;
  /** Replay by time: events with from <= at < to, in seq order. Used instead of `after`. */
  from?: string; to?: string;
  category?: string;
}

export async function headSeq(db: Db, projectId: string): Promise<number> {
  // After retention removed every event the head is the purge floor, not 0: a cursor at the head is then current, and a reader that
  // re-reads the snapshot and continues from its eventSeq is not told resetRequired again forever.
  const r = await db.query(`SELECT GREATEST(COALESCE((SELECT seq FROM sched_event WHERE project_id=$1 ORDER BY seq DESC LIMIT 1),0),
    COALESCE((SELECT floor_seq FROM sched_event_floor WHERE project_id=$1),0)) AS head`, [projectId]);
  return num(r.rows[0].head);
}

/** Tail and replay reads. A cursor read uses (project_id, seq); a time read uses (project_id, at, seq). */
export async function readSchedEvents(db: Db, projectId: string, query: SchedEventQuery): Promise<SchedEventsPage> {
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 500) throw new DomainError("INVALID_LIMIT", "Limit must be 1..500");
  const head = await headSeq(db, projectId);
  const timed = query.from !== undefined || query.to !== undefined;
  let resetRequired = false;
  if (!timed && query.after !== undefined) {
    const floor = (await db.query("SELECT floor_seq FROM sched_event_floor WHERE project_id=$1", [projectId])).rows[0]?.floor_seq;
    // Retention removed events the cursor has not seen, or the cursor is ahead of anything this project has (a restored database).
    resetRequired = (floor !== undefined && query.after < num(floor)) || query.after > head;
  }
  if (resetRequired) return { items: [], cursor: head, head, resetRequired: true, more: false };
  const params: unknown[] = [projectId, query.limit + 1];
  // Own Sessions are not the team's: their events are neither listed nor measured.
  let where = `project_id=$1 AND ${teamSessionSql("sched_event.project_id", "sched_event.session_id")}`;
  if (timed) {
    if (query.from) { params.push(query.from); where += ` AND at>=$${params.length}`; }
    if (query.to) { params.push(query.to); where += ` AND at<$${params.length}`; }
    // Paging inside a time window continues behind the last seq returned.
    if (query.after !== undefined) { params.push(query.after); where += ` AND seq>$${params.length}`; }
  } else { params.push(query.after ?? 0); where += ` AND seq>$${params.length}`; }
  if (query.category) { params.push(query.category); where += ` AND category=$${params.length}`; }
  const rows = (await db.query(`SELECT seq,at,category,kind,session_id,task_id,from_ref,to_ref,subject_kind,subject_id,prior_state,new_state
    FROM sched_event WHERE ${where} ORDER BY seq LIMIT $2`, params)).rows;
  const page = rows.slice(0, query.limit);
  const taskIds = [...new Set(page.map(r => r.task_id).filter(Boolean))] as string[];
  const titles = new Map<string, string>();
  if (taskIds.length) {
    for (const r of (await db.query("SELECT task_id,title FROM task WHERE project_id=$1 AND task_id=ANY($2::uuid[])", [projectId, taskIds])).rows) titles.set(r.task_id, r.title);
  }
  const items: SchedEvent[] = page.map(r => ({
    seq: num(r.seq), at: iso(r.at)!, category: r.category, kind: r.kind, from: r.from_ref, to: r.to_ref, sessionId: r.session_id, taskId: r.task_id,
    subject: { kind: r.subject_kind, id: r.subject_id, title: r.task_id ? titles.get(r.task_id) ?? null : null, link: linkOf(projectId, r.subject_kind, r.subject_id, r.task_id) },
    prior: r.prior_state, next: r.new_state,
  }));
  return { items, cursor: items.at(-1)?.seq ?? (timed ? head : query.after ?? head), head, resetRequired: false, more: rows.length > query.limit };
}

/** Use event history for exits and persisted supersession timestamps for who was waiting at the cutoff. */
export async function readWorkBoardWaitingMessages(db: Db, projectId: string, cutoffAt: string): Promise<WorkBoardMessageQueueAtCutoff> {
  const { rows } = await db.query<{ seq: string; at: Date; count: string; awaiting_sender: boolean }>(`
    WITH enqueues AS (
      SELECT DISTINCT ON (subject_id) subject_id,seq,at
      FROM sched_event
      WHERE project_id=$1 AND at<$2 AND subject_kind='message'
        AND kind='message.queued' AND new_state='queued' AND ${teamSessionSql("sched_event.project_id", "sched_event.session_id")}
      ORDER BY subject_id,seq
    ), waiting AS (
      SELECT q.seq,q.at,
        (m.superseded_at IS NOT NULL AND m.superseded_at<$2
          AND (m.superseded_confirmed_at IS NULL OR m.superseded_confirmed_at>=$2)) AS awaiting_sender
      FROM enqueues q
      LEFT JOIN session_message m ON m.project_id=$1 AND m.message_id=q.subject_id
      WHERE NOT EXISTS (
        SELECT 1 FROM sched_event e
        WHERE e.project_id=$1 AND e.at<$2 AND e.subject_kind='message'
          AND e.subject_id=q.subject_id AND e.seq>q.seq
          AND e.prior_state='queued' AND e.kind IN ('message.processing','message.cancelled')
      )
    ), longest_by_side AS (
      SELECT DISTINCT ON (awaiting_sender) seq,at,awaiting_sender,count(*) OVER (PARTITION BY awaiting_sender) AS count
      FROM waiting
      ORDER BY awaiting_sender,date_trunc('milliseconds',at),seq
    )
    SELECT * FROM longest_by_side ORDER BY date_trunc('milliseconds',at),seq
  `, [projectId, cutoffAt]);
  const toWait = (row: (typeof rows)[number] | undefined) => row ? {
    waitSeconds: (Date.parse(cutoffAt) - row.at.getTime()) / 1000,
    queued: { seq: num(row.seq), at: row.at.toISOString() },
    cutoffAt,
  } : null;
  const recipient = rows.find(row => !row.awaiting_sender);
  const sender = rows.find(row => row.awaiting_sender);
  const waitingAtEnd = num(recipient?.count ?? 0);
  const awaitingSenderDispositionAtEnd = num(sender?.count ?? 0);
  return {
    waitingAtEnd, longestWaitingAtEnd: toWait(recipient), awaitingSenderDispositionAtEnd,
    withoutQueueExitAtEnd: { count: waitingAtEnd + awaitingSenderDispositionAtEnd, longest: toWait(rows[0]) },
  };
}

/** Use retained queue history to resolve first exits and enqueue evidence before slicing the report window. */
export async function readWorkBoardFirstProcessedMessages(db: Db, projectId: string, from: string, through: string): Promise<WorkBoardFirstProcessedMessageWait> {
  const { rows: [row] } = await db.query<{
    processed: string; in_window: string; carry_in: string; missing: string; cancelled: string;
    queued_seq: string | null; queued_at: Date | null; processing_seq: string | null; processing_at: Date | null;
    wait_seconds: string | null;
  }>(`
    WITH first_exits AS (
      SELECT DISTINCT ON (subject_id) subject_id,seq,at,kind
      FROM sched_event
      WHERE project_id=$1 AND at<$3 AND subject_kind='message' AND prior_state='queued'
        AND kind IN ('message.processing','message.cancelled') AND ${teamSessionSql("sched_event.project_id", "sched_event.session_id")}
      ORDER BY subject_id,seq
    ), samples AS (
      SELECT DISTINCT ON (e.subject_id) e.kind,e.seq AS processing_seq,e.at AS processing_at,
        q.seq AS queued_seq,q.at AS queued_at,
        EXTRACT(EPOCH FROM date_trunc('milliseconds',e.at) - date_trunc('milliseconds',q.at)) AS wait_seconds
      FROM first_exits e
      LEFT JOIN sched_event q ON q.project_id=$1 AND q.subject_kind='message' AND q.subject_id=e.subject_id
        AND q.seq<e.seq AND q.at<$3 AND q.kind='message.queued' AND q.new_state='queued'
      WHERE e.at >= $2
      ORDER BY e.subject_id,q.seq
    ), counts AS (
      SELECT count(*) FILTER (WHERE kind='message.processing') AS processed,
        count(*) FILTER (WHERE kind='message.processing' AND queued_at >= $2) AS in_window,
        count(*) FILTER (WHERE kind='message.processing' AND queued_at < $2) AS carry_in,
        count(*) FILTER (WHERE kind='message.processing' AND queued_seq IS NULL) AS missing,
        count(*) FILTER (WHERE kind='message.cancelled') AS cancelled
      FROM samples
    )
    SELECT counts.*, longest.*
    FROM counts LEFT JOIN (
      SELECT queued_seq,queued_at,processing_seq,processing_at,GREATEST(wait_seconds,0) AS wait_seconds
      FROM samples WHERE kind='message.processing' AND queued_seq IS NOT NULL
      ORDER BY GREATEST(wait_seconds,0) DESC,queued_seq LIMIT 1
    ) longest ON true
  `, [projectId, from, through]);
  return {
    observedThrough: through,
    count: num(row!.processed), queuedInWindow: num(row!.in_window), queuedBeforeWindow: num(row!.carry_in),
    missingEnqueue: num(row!.missing), cancelledBeforeProcessing: num(row!.cancelled),
    longest: row!.queued_at && row!.processing_at ? {
      waitSeconds: num(row!.wait_seconds),
      queued: { seq: num(row!.queued_seq), at: row!.queued_at.toISOString() },
      processing: { seq: num(row!.processing_seq), at: row!.processing_at.toISOString() },
    } : null,
  };
}

interface RecoveryDecisionRow {
  decision_id: string;
  session_id: string;
  cause_id: string;
  kind: WorkBoardRecoveryDecision["kind"];
  actor_id: string;
  created_at: Date;
}

function recoveryDecision(projectId: string, row: RecoveryDecisionRow): WorkBoardRecoveryDecision {
  return {
    id: row.decision_id, sessionId: row.session_id, causeId: row.cause_id, kind: row.kind, actorId: row.actor_id,
    at: row.created_at.toISOString(), link: `/api/projects/${projectId}/work-board/recovery-decisions/${row.decision_id}`,
  };
}

export async function readWorkBoardRecoveryDecision(db: Db, projectId: string, id: string): Promise<WorkBoardRecoveryDecision | null> {
  const { rows: [row] } = await db.query<RecoveryDecisionRow>(`SELECT decision_id,session_id,cause_id,kind,actor_id,created_at
    FROM session_recovery_decision WHERE project_id=$1 AND decision_id=$2
      AND ${teamSessionSql("session_recovery_decision.project_id", "session_recovery_decision.session_id")}`, [projectId, id]);
  return row ? recoveryDecision(projectId, row) : null;
}

const MAX_RECOVERY_EPISODES = 10_000;

/** One consistent read of confirmed endpoints. A terminal event alone does not prove the recovery gate closed. */
export async function readWorkBoardRecovery(db: Db, projectId: string, from: string, through: string): Promise<{
  episodes: WorkBoardRecoveryEpisode[]; truncated: boolean;
}> {
  if (Date.parse(through) <= Date.parse(from)) return { episodes: [], truncated: false };
  const { rows } = await db.query(`
    WITH decisions AS (
      SELECT decision_id,session_id,cause_id,kind,actor_id,created_at,
        lag(created_at) OVER (PARTITION BY session_id ORDER BY expected_gate_version) AS prior_recovery
      FROM session_recovery_decision WHERE project_id=$1 AND kind IN ('resume','retry_failed')
    ), endpoints AS (
      SELECT *, NULL::timestamptz AS blocked_since, NULL::integer AS gate_version, NULL::timestamptz AS gate_updated_at
      FROM decisions WHERE created_at >= $2
      UNION ALL
      SELECT NULL,g.session_id,g.cause_id,NULL,NULL,NULL,
        (SELECT max(d.created_at) FROM decisions d WHERE d.session_id=g.session_id),
        g.blocked_since,g.version,g.updated_at
      FROM session_recovery_gate g
      WHERE g.project_id=$1 AND g.phase='blocked' AND (g.blocked_since IS NULL OR g.blocked_since < $3)
    ), failures AS (
      SELECT session_id,subject_id,at,seq FROM sched_event
      WHERE project_id=$1 AND at < $3
        AND ((subject_kind='message' AND kind IN ('message.unknown','message.failed'))
          OR (subject_kind='run' AND kind='task.run_ended' AND new_state IN ('unknown','failed','interrupted')))
    ), matched AS (
      SELECT DISTINCT ON (p.session_id,p.decision_id)
        p.*, f.seq AS event_seq,f.at AS event_at
      FROM endpoints p LEFT JOIN failures f
        ON f.session_id=p.session_id AND f.subject_id=p.cause_id
        AND (p.blocked_since IS NULL OR f.at=p.blocked_since)
        AND (p.prior_recovery IS NULL OR f.at > p.prior_recovery)
        AND f.at <= COALESCE(p.created_at,p.gate_updated_at)
      ORDER BY p.session_id,p.decision_id,f.at,f.seq
    )
    SELECT m.*,rr.proposal->>'title' AS role_title,s.state AS session_state,s.close_operation_id,
      COALESCE(s.close_verified_at,c.created_at) AS closed_at,c.event_id AS close_event_id
    FROM matched m
    JOIN runtime_session s ON s.project_id=$1 AND s.session_id=m.session_id
      AND ${teamSessionSql("s.project_id", "s.session_id")}
    LEFT JOIN LATERAL (
      SELECT e.created_at,e.event_id FROM runtime_record_event e
      WHERE e.project_id=s.project_id AND e.session_id=s.session_id AND e.kind='session.closed'
      ORDER BY e.sequence LIMIT 1
    ) c ON s.state='closed'
    LEFT JOIN role_definition d ON d.project_id=$1 AND d.role_id::text=s.role_id
    LEFT JOIN role_revision rr ON rr.project_id=$1 AND rr.role_id=d.role_id AND rr.revision_id=d.current_revision_id
    WHERE (m.event_seq IS NOT NULL OR m.blocked_since IS NOT NULL
      OR m.created_at < $3 OR (m.decision_id IS NULL AND m.gate_updated_at < $3))
      AND (COALESCE(s.close_verified_at,c.created_at) IS NULL OR COALESCE(s.close_verified_at,c.created_at) > $2)
    ORDER BY COALESCE(m.event_at,m.blocked_since,m.created_at,m.gate_updated_at),m.session_id,m.decision_id
    LIMIT $4
  `, [projectId, from, through, MAX_RECOVERY_EPISODES + 1]);
  const episodes: WorkBoardRecoveryEpisode[] = rows.slice(0, MAX_RECOVERY_EPISODES).map(row => ({
    sessionId: row.session_id, roleTitle: row.role_title, causeId: row.cause_id,
    start: row.event_seq !== null ? { kind: "event", at: iso(row.event_at)!, seq: num(row.event_seq) }
      : row.blocked_since ? { kind: "gate", at: iso(row.blocked_since)!, version: row.gate_version,
        link: `/api/projects/${projectId}/runtime/sessions/${row.session_id}/recovery` } : null,
    recovery: row.decision_id ? recoveryDecision(projectId, row as RecoveryDecisionRow) : null,
    ...(row.session_state === "closed" ? { closure: {
      at: iso(row.closed_at), operationId: row.close_operation_id, eventId: row.close_event_id,
      link: `/api/projects/${projectId}/runtime/sessions/${row.session_id}`,
      eventsLink: `/api/projects/${projectId}/runtime/sessions/${row.session_id}/events`,
    } } : {}),
  }));
  return { episodes, truncated: rows.length > MAX_RECOVERY_EPISODES };
}

const LIMITS = { sessions: 200, queue: 600, ready: 100, leader: 100, squad: 30, flight: 300 };

/**
 * One read of the board, all in one consistent snapshot. Bounded; every query is project-scoped and index-led. `leads`: the squads that have a leader now, and
 * the leader's Session: what was sent to that Session waits for the leader. What an earlier leader, or an earlier Session, still holds nobody but the Leader may settle.
 */
export async function readWorkBoard(pool: Pool, projectId: string, leads: ReadonlyArray<Pick<WorkBoardSquad, "name" | "title" | "lead"> & { sessionId: string }> = []): Promise<WorkBoardSnapshot> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const q = (text: string, params: unknown[] = [projectId]) => client.query(text, params).then(r => r.rows);
    const eventSeq = await headSeq(client, projectId);
    const sessionsRows = await q(`SELECT s.session_id,s.role_id,s.state,s.runtime_provider,
        (SELECT rr.proposal->>'title' FROM role_definition d JOIN role_revision rr ON rr.project_id=d.project_id AND rr.role_id=d.role_id AND rr.revision_id=d.current_revision_id
          WHERE d.project_id=s.project_id AND d.role_id::text=s.role_id::text) AS role_title,
        COALESCE(g.phase,'open') AS gate_phase, g.cause_kind,
        EXISTS(SELECT 1 FROM runtime_provider_hold h WHERE h.project_id=s.project_id AND h.provider=s.runtime_provider AND h.state='held') AS held,
        coalesce(oldest.total,0) AS queued_messages,oldest.message_id,oldest.created_at AS queued_at,
        oldest.created_at < now() - make_interval(mins => ${IDLE_MESSAGE_WAIT_MINUTES}) AS overdue
      FROM runtime_session s LEFT JOIN session_recovery_gate g ON g.project_id=s.project_id AND g.session_id=s.session_id
      LEFT JOIN LATERAL (SELECT count(*) OVER ()::int AS total,m.message_id,m.created_at
        FROM session_message m WHERE m.project_id=s.project_id AND m.session_id=s.session_id AND m.state='queued'
        ORDER BY m.created_at,m.message_id LIMIT 1) oldest ON true
      WHERE s.project_id=$1 AND s.state<>'closed' AND ${teamRoleSql("$1", "s.role_id")} ORDER BY s.created_at, s.session_id LIMIT ${LIMITS.sessions}`);
    const runs = await q(`SELECT run_id,session_id,task_id,state,created_at,EXTRACT(EPOCH FROM (now()-created_at))::float AS elapsed,
        (SELECT title FROM task t WHERE t.project_id=r.project_id AND t.task_id=r.task_id) AS title
      FROM runtime_run r WHERE project_id=$1 AND state IN ('requested','dispatching','running','unknown')`);
    const turns = await q(`SELECT p.message_id,p.session_id,p.state,p.started_at,EXTRACT(EPOCH FROM (now()-p.started_at))::float AS elapsed,
        (SELECT 1 FROM session_direct_input d WHERE d.project_id=p.project_id AND d.input_id=p.message_id AND d.mode='start') AS from_input,
        m.context_task_id AS task_id,(SELECT title FROM task t WHERE t.project_id=p.project_id AND t.task_id=m.context_task_id) AS title
      FROM session_message_processing p JOIN session_message m ON m.project_id=p.project_id AND m.message_id=p.message_id
      WHERE p.project_id=$1 AND p.state IN ('dispatching','running','unknown')`);
    // The line Leaders and schedules append to (session_line_entry, Q1) and the older batch queue (resident_queue_entry); one list per Session.
    // A line entry's state is shown as it is: queued, suspended (held), starting (its turn has come, the start steps are running).
    const entries = await q(`SELECT * FROM (
        SELECT e.entry_id,e.session_id,e.task_id,e.position::bigint AS position,CASE e.state WHEN 'suspended' THEN 'held' WHEN 'starting' THEN 'claimed' ELSE e.state END AS state,
          e.suspend_reason AS hold_code,e.appended_at AS created_at,EXTRACT(EPOCH FROM (now()-e.appended_at))::float AS waited,e.source_actor_id AS source,
          (SELECT title FROM task t WHERE t.project_id=e.project_id AND t.task_id=e.task_id) AS title,'line' AS origin
        FROM session_line_entry e WHERE e.project_id=$1 AND e.state IN ('queued','suspended','starting')
        UNION ALL
        SELECT e.entry_id,e.session_id,e.task_id,e.position::bigint,e.state,e.hold_code,e.created_at,EXTRACT(EPOCH FROM (now()-e.created_at))::float,
          (SELECT q.actor_id FROM resident_queue q WHERE q.project_id=e.project_id AND q.queue_id=e.queue_id),
          (SELECT title FROM task t WHERE t.project_id=e.project_id AND t.task_id=e.task_id),'batch'
        FROM resident_queue_entry e WHERE e.project_id=$1 AND e.state IN ('queued','held','claimed')) u
      ORDER BY session_id,position,created_at LIMIT ${LIMITS.queue}`);
    const sessions: WorkBoardSession[] = sessionsRows.map(s => {
      const run = runs.find(r => r.session_id === s.session_id), turn = turns.find(t => t.session_id === s.session_id);
      const current: WorkBoardWork | null = run
        ? { kind: "run", id: run.run_id, taskId: run.task_id, taskTitle: run.title ?? null, startedAt: iso(run.created_at), elapsedSeconds: Math.round(run.elapsed) }
        : turn ? { kind: turn.from_input ? "input" : "message", id: turn.message_id, taskId: turn.task_id ?? null, taskTitle: turn.title ?? null, startedAt: iso(turn.started_at), elapsedSeconds: Math.round(turn.elapsed) } : null;
      const queue: WorkBoardQueueItem[] = entries.filter(e => e.session_id === s.session_id).map(e => ({ entryId: e.entry_id, taskId: e.task_id, taskTitle: e.title ?? null,
        position: e.position, state: e.state, holdCode: e.hold_code, source: e.source ?? null, addedAt: iso(e.created_at)!, waitedSeconds: Math.round(e.waited) }));
      return { sessionId: s.session_id, roleId: s.role_id, roleTitle: s.role_title ?? null, state: s.state, provider: s.runtime_provider ?? null, current, queue, queuedMessages: s.queued_messages,
        ...(s.state === "ready" && (!run || run.state === "requested") && !turn && s.overdue ? { overdueMessage: { messageId: s.message_id, queuedAt: iso(s.queued_at)! } } : {}),
        health: { recoveryGate: s.gate_phase, gateCause: s.cause_kind ?? null, providerHeld: s.held } };
    });
    // One latest handoff per Task. Keep replies visible to their sender, off the unclaimed list.
    const personal = `LEFT JOIN LATERAL (SELECT h.* FROM task_handoff_revision h
      WHERE h.project_id=t.project_id AND h.task_id=t.task_id ORDER BY h.version DESC LIMIT 1) personal ON true`;
    const ready = await q(`SELECT t.task_id,t.title,t.state,COALESCE((SELECT max(r.created_at) FROM task_revision r WHERE r.project_id=t.project_id AND r.task_id=t.task_id),now()) AS since
      FROM task t ${personal} WHERE t.project_id=$1 AND t.state='todo'
        AND NOT EXISTS(SELECT 1 FROM resident_queue_entry e WHERE e.project_id=t.project_id AND e.task_id=t.task_id AND e.state IN ('queued','held','claimed'))
        AND NOT EXISTS(SELECT 1 FROM session_line_entry l WHERE l.project_id=t.project_id AND l.task_id=t.task_id AND l.state IN ('queued','suspended','starting'))
        AND COALESCE(personal.state,'') NOT IN ('assigned','accepted') AND NOT COALESCE((${pendingPersonalReviewSql}),false)
        AND NOT EXISTS(SELECT 1 FROM task_session_assignment a WHERE a.project_id=t.project_id AND a.task_id=t.task_id AND a.task_revision_id=t.current_revision_id AND a.state IN ('assigned','accepted'))
      ORDER BY since LIMIT ${LIMITS.ready}`);
    const readyNotQueued: WorkBoardWaitingTask[] = ready.map(r => ({ taskId: r.task_id, title: r.title, state: r.state, since: iso(r.since)! }));
    const awaiting: WorkBoardLeaderItem[] = [];
    for (const r of await q(`SELECT t.task_id,t.title,personal.state,personal.at,personal.assigned_by FROM task t ${personal}
      WHERE t.project_id=$1 AND t.state IN ('todo','in_progress') AND ${pendingPersonalReviewSql}
      ORDER BY personal.at,t.task_id LIMIT ${LIMITS.leader}`))
      awaiting.push({ kind: "personal_handoff", id: r.task_id, taskId: r.task_id, title: r.title, state: r.state,
        since: iso(r.at)!, waitingOn: { kind: "actor", id: r.assigned_by } });
    const leaders = [projectId, leads.map(l => l.name), leads.map(l => l.sessionId)], theirs = "(p.squad,p.session_id) IN (SELECT * FROM unnest($2::text[],$3::uuid[]))";
    for (const r of await q(`SELECT i.notice_id,i.state,i.created_at,n.task_id,p.squad,(SELECT title FROM task t WHERE t.project_id=n.project_id AND t.task_id=n.task_id) AS title
        FROM leader_notice_packet_item i JOIN leader_result_notice n ON n.project_id=i.project_id AND n.notice_id=i.notice_id
        JOIN leader_notice_packet p ON p.project_id=i.project_id AND p.packet_id=i.packet_id
        WHERE i.project_id=$1 AND i.state IN ('delivered','seen') AND (p.squad IS NULL OR NOT ${theirs}) ORDER BY i.created_at LIMIT ${LIMITS.leader}`, leaders))
      awaiting.push({ kind: "notice", id: r.notice_id, taskId: r.task_id, title: r.title ?? null, state: r.state, since: iso(r.created_at)!, ...(r.squad ? { squad: r.squad } : {}) });
    // What a squad's leader was sent waits for that leader, not for the Leader.
    const squads = new Map<string, WorkBoardSquad>(leads.map(l => [l.name, { name: l.name, title: l.title, lead: l.lead, waiting: [], count: 0 }]));
    for (const r of await q(`SELECT * FROM (SELECT p.squad,i.notice_id,i.state,i.created_at,n.task_id,t.title,(count(*) OVER s)::int AS total,row_number() OVER (s ORDER BY i.created_at,i.notice_id) AS nth
        FROM leader_notice_packet_item i JOIN leader_notice_packet p ON p.project_id=i.project_id AND p.packet_id=i.packet_id
        JOIN leader_result_notice n ON n.project_id=i.project_id AND n.notice_id=i.notice_id LEFT JOIN task t ON t.project_id=n.project_id AND t.task_id=n.task_id
        WHERE i.project_id=$1 AND i.state IN ('delivered','seen') AND ${theirs} WINDOW s AS (PARTITION BY p.squad)) x WHERE nth<=${LIMITS.squad} ORDER BY squad,nth`, leaders)) {
      squads.get(r.squad)!.count = r.total;
      squads.get(r.squad)!.waiting.push({ kind: "notice", id: r.notice_id, taskId: r.task_id, title: r.title ?? null, state: r.state, since: iso(r.created_at)!, squad: r.squad });
    }
    for (const r of await q(`SELECT packet_id,squad,created_at FROM leader_notice_packet WHERE project_id=$1 AND state='blocked' ORDER BY created_at LIMIT 20`))
      awaiting.push({ kind: "blocked_packet", id: r.packet_id, taskId: null, title: null, state: "blocked", since: iso(r.created_at)!, ...(r.squad ? { squad: r.squad } : {}) });
    for (const r of await q(`SELECT request_id,task_id,question,created_at FROM decision_request WHERE project_id=$1 AND state='open' ORDER BY created_at LIMIT 20`))
      awaiting.push({ kind: "decision", id: r.request_id, taskId: r.task_id ?? null, title: String(r.question).slice(0, 80), state: "open", since: iso(r.created_at)! });
    // Show execution loss as soon as it is recorded. Other blocked gates use the existing age and queue threshold.
    for (const r of await q(`SELECT g.session_id,g.phase,COALESCE(loss.created_at,g.updated_at) AS since,loss.attention_id AS loss_id,
        (SELECT count(*)::int FROM session_message m WHERE m.project_id=g.project_id AND m.session_id=g.session_id AND m.target_kind='owned' AND m.state='queued') AS queued,
        (SELECT rr.proposal->>'title' FROM runtime_session s JOIN role_definition d ON d.project_id=s.project_id AND d.role_id::text=s.role_id::text
           JOIN role_revision rr ON rr.project_id=d.project_id AND rr.role_id=d.role_id AND rr.revision_id=d.current_revision_id
          WHERE s.project_id=g.project_id AND s.session_id=g.session_id) AS role_title,
        (SELECT x.actor_id FROM session_recovery_decision x WHERE x.project_id=g.project_id AND x.session_id=g.session_id ORDER BY x.created_at DESC LIMIT 1) AS controller
      FROM session_recovery_gate g
      LEFT JOIN LATERAL (SELECT a.attention_id,a.created_at FROM active_execution_loss_attention a
        WHERE a.project_id=g.project_id AND a.session_id=g.session_id ORDER BY a.created_at,a.attention_id LIMIT 1) loss ON true
      WHERE g.project_id=$1 AND ${teamSessionSql("g.project_id", "g.session_id")} AND (loss.attention_id IS NOT NULL OR (
        g.phase='blocked' AND g.updated_at < now() - make_interval(mins => ${GATE_ATTENTION_MINUTES})
        AND EXISTS(SELECT 1 FROM session_message m WHERE m.project_id=g.project_id AND m.session_id=g.session_id AND m.target_kind='owned' AND m.state='queued')))
      ORDER BY (loss.attention_id IS NOT NULL) DESC,since LIMIT 20`))
      awaiting.push({ kind: "recovery_gate", id: r.session_id, taskId: null, state: r.phase, since: iso(r.since)!,
        ...(r.loss_id ? { executionLoss: true } : {}),
        title: r.loss_id ? `${r.role_title ?? r.session_id}：Codex 执行连接中断，待核对原轮次（${r.queued} 条消息排队）` : `${r.role_title ?? r.session_id}：恢复门 ${r.phase} 超过 ${GATE_ATTENTION_MINUTES} 分钟，${r.queued} 条消息排在后面`,
        waitingOn: r.controller ? { kind: "actor", id: r.controller } : { kind: "reviewer", id: null } });
    // Closed recovery gates first, in the full snapshot as in the brief.
    awaiting.sort((a, b) => Number(b.kind === "recovery_gate") - Number(a.kind === "recovery_gate"));
    const packets = await q(`SELECT packet_id,session_id,state FROM leader_notice_packet WHERE project_id=$1 AND state IN ('building','sent','delivered','unknown','blocked')`);
    // An arrangement still in flight: its message was arranged or sent (pending/linked), its Task is still open, and its recipient has not yet linked an observation.
    // `linked` means the arrangement's message is saved and bound to it, not that anyone has replied; nothing ends an arrangement when its Task closes, so rows of
    // closed Tasks stay `linked` and are not in flight (defect 422d95ce). The list is capped for size, the count is not.
    const relayOpen = `FROM task_acceptance_relay r JOIN task t ON t.project_id=r.project_id AND t.task_id=r.task_id
      WHERE r.project_id=$1 AND r.state IN ('pending','linked') AND t.state NOT IN ('done','cancelled')
        AND NOT EXISTS(SELECT 1 FROM task_acceptance_observation_link l WHERE l.project_id=r.project_id AND l.relay_id=r.relay_id)`;
    const relays = await q(`SELECT r.relay_id,r.session_id,r.state,t.title ${relayOpen} ORDER BY r.created_at DESC LIMIT 100`);
    const relaysUnanswered = num((await q(`SELECT count(*)::int AS n ${relayOpen}`))[0].n);
    const phaseCounts = await readLeaderWorkPhaseCounts(client, projectId);
    const inFlight: WorkBoardInFlight[] = [
      ...entries.map(e => ({ kind: "queue_entry" as const, id: e.entry_id, title: e.title ?? null, state: e.state, sessionId: e.session_id })),
      ...sessions.flatMap(s => s.current ? [{ kind: s.current.kind === "run" ? "run" as const : "message" as const, id: s.current.id, title: s.current.taskTitle, state: "running", sessionId: s.sessionId }] : []),
      ...packets.map(p => ({ kind: "packet" as const, id: p.packet_id, title: null, state: p.state, sessionId: p.session_id })),
      ...relays.map(r => ({ kind: "acceptance" as const, id: r.relay_id, title: r.title ?? null, state: r.state, sessionId: r.session_id })),
    ].slice(0, LIMITS.flight);
    const counts: Record<string, number> = {
      sessions: sessions.length, running: sessions.filter(s => s.current).length, queued: entries.filter(e => e.state === "queued").length,
      held: entries.filter(e => e.state === "held").length, claimed: entries.filter(e => e.state === "claimed").length,
      queuedMessages: sessions.reduce((n, s) => n + s.queuedMessages, 0), readyNotQueued: readyNotQueued.length, openPackets: packets.length,
      // 待验收 is Tasks whose current Delivery has no declared-consumer conclusion: the Leader index's awaiting_acceptance, the same number the Task list shows.
      // Arrangements waiting for their recipient's reply are a different thing and are counted under their own name.
      pendingAcceptance: phaseCounts.awaiting_acceptance!, acceptanceRelaysUnanswered: relaysUnanswered, awaitingLeader: awaiting.length,
    };
    await client.query("COMMIT");
    return { projectId, observedAt: new Date().toISOString(), eventSeq, sessions, readyNotQueued, awaitingLeader: awaiting, ...(squads.size ? { squads: [...squads.values()] } : {}),
      graph: { nodes: [{ id: "leader", kind: "leader", label: "Leader" }, { id: "packets", kind: "packets", label: "通知包" },
        ...sessions.map(s => ({ id: s.sessionId, kind: "session" as const, label: s.roleTitle ?? s.roleId }))], inFlight, counts } };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

/** Retention: delete events older than `days`, batch by batch. Returns how many went. */
export async function purgeSchedEvents(db: Db, days: number, batch = 5000): Promise<number> {
  let total = 0;
  for (;;) {
    const n = num((await db.query("SELECT purge_sched_event($1,$2) AS n", [days, batch])).rows[0].n);
    total += n;
    if (n < batch) return total;
  }
}
