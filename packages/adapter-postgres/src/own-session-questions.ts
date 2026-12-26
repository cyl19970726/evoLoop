import type { Pool, QueryResultRow } from "pg";
import type { OwnSessionAnswer, OwnSessionQuestionNow, OwnSessionQuestionRecord } from "@evoloop/contracts/own-session-store";
import type { OwnSessionQuestionOutcome } from "@evoloop/contracts/own-session-questions";
import { NEVER_STARTED_FAILURE_CATEGORY } from "@evoloop/contracts/session-messages";

/**
 * What the owner asked the team from an own Session (docs/architecture/own-sessions.md §9). The answer is what the Turn that took the question
 * said last, as it is kept with that message anyway: it is read from there. Nobody writes to the own Session.
 */
type Db = Pick<Pool, "query">;
const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
/** A reply is kept up to this length, and one that is cut off there does not say so (core, settleSessionMessage). */
const KEPT_REPLY = 65_536;

/**
 * `$1` project, `$2` message ID: the words of a question, by their ID at the seat or in whichever Session the seat gave them to, and
 * whether the Session they are in answers a chat group.
 */
const ASKED = `SELECT EXISTS (SELECT 1 FROM session_message m JOIN message_group g ON g.project_id=m.project_id AND g.session_id=m.session_id
    WHERE m.project_id=$1 AND m.message_id=$2 AND g.state<>'retired') AS to_group FROM own_session_question q WHERE q.project_id=$1 AND (q.team_message_id=$2
  OR EXISTS (SELECT 1 FROM agent_seat_message s WHERE s.project_id=q.project_id AND s.message_id=q.team_message_id AND s.session_message_id=$2))`;
/** Whether these words are a question put to the team, and to whom (OwnSessionReader.asks). */
export async function questionAsks(db: Db, projectId: string, messageId: string): Promise<"team" | "group" | null> {
  const { rows: [row] } = await db.query(ASKED, [projectId, messageId]);
  return row ? row.to_group ? "group" : "team" : null;
}

const record = (r: QueryResultRow): OwnSessionQuestionRecord => ({ projectId: r.project_id, id: r.question_id, ownSessionId: r.own_session_id,
  seatId: r.seat_id, teamMessageId: r.team_message_id, text: r.content, documents: r.documents, askedAt: iso(r.asked_at),
  outcome: r.outcome, answer: r.answer, answeredBy: r.answered_by, answeredAt: r.answered_at ? iso(r.answered_at) : null, mixed: r.mixed });

const NOW = `SELECT q.*,seat.name,s.state AS seat_state,s.version AS seat_version,s.held_code,s.session_id,s.session_message_id,s.updated_at AS seat_at,
    m.state AS message_state,m.version AS message_version,m.updated_at AS message_at,p.response,p.response_kind,p.updated_at AS turn_at,
    g.phase AS gate,g.cause_id AS gate_cause,
    (p.native_turn_id IS NOT NULL AND EXISTS (SELECT 1 FROM session_direct_input d WHERE d.project_id=q.project_id AND d.session_id=m.session_id
      AND d.mode='steer' AND d.state IN ('accepted','unknown') AND coalesce(d.actual_turn_id,d.expected_turn_id)=p.native_turn_id)) AS joined_by_others,
    CASE WHEN q.outcome IS NULL AND (m.message_id IS NULL OR m.state='queued') THEN
      (SELECT count(*) FROM session_message o WHERE o.project_id=q.project_id AND o.session_id=seat.current_session_id AND o.target_kind='owned'
        AND o.state='queued' AND (o.superseded_at IS NULL OR o.superseded_confirmed_at IS NOT NULL) AND o.message_id IS DISTINCT FROM m.message_id)
      + (SELECT count(*) FROM session_line_entry e WHERE e.project_id=q.project_id AND e.session_id=seat.current_session_id AND e.state='queued'
        AND NOT EXISTS (SELECT 1 FROM session_message o WHERE o.project_id=e.project_id AND o.message_id=e.message_id AND o.state='queued'))
      + (SELECT count(*) FROM agent_seat_message h WHERE h.project_id=q.project_id AND h.seat_id=q.seat_id AND h.state='held'
        AND h.message_id<>q.team_message_id) ELSE 0 END AS also_waiting,
    EXISTS (SELECT 1 FROM session_message_processing busy JOIN connector_message_link link
      ON link.project_id=busy.project_id AND link.message_id=busy.message_id WHERE busy.project_id=q.project_id
        AND busy.session_id=seat.current_session_id AND busy.state IN ('dispatching','running','unknown')) AS with_customer
  FROM own_session_question q JOIN agent_seat seat ON seat.project_id=q.project_id AND seat.seat_id=q.seat_id
  JOIN agent_seat_message s ON s.project_id=q.project_id AND s.message_id=q.team_message_id
  LEFT JOIN session_message m ON s.state='sent' AND m.project_id=s.project_id AND m.message_id=s.session_message_id
  LEFT JOIN LATERAL (SELECT * FROM session_message_processing p WHERE p.project_id=m.project_id AND p.message_id=m.message_id
    ORDER BY p.started_at DESC LIMIT 1) p ON true
  LEFT JOIN session_recovery_gate g ON g.project_id=q.project_id AND g.session_id=seat.current_session_id`;

/** How the Turn ended for the question, once it has; the seat's record first, for words it still holds went nowhere. */
function ended(r: QueryResultRow): { outcome: OwnSessionQuestionOutcome; at: string } | null {
  if (r.seat_state === "cancelled") return { outcome: "withdrawn", at: iso(r.seat_at) };
  const at = r.turn_at ?? r.message_at;
  if (r.message_state === "cancelled") return { outcome: "withdrawn", at: iso(r.message_at) };
  if (r.message_state === "failed") return { outcome: "failed", at: iso(at) };
  if (r.message_state === "completed_without_reply") return { outcome: "silent", at: iso(at) };
  if (r.message_state !== "replied") return null;
  const cut = r.response_kind === "bounded_unread" || (r.response as string | null)?.length === KEPT_REPLY;
  return { outcome: cut ? "too_long" : (r.response as string | null)?.trim() ? "answered" : "silent", at: iso(at) };
}
function now(r: QueryResultRow): OwnSessionQuestionNow {
  const kept = record(r), end = kept.outcome ? null : ended(r);
  const value = { ...kept, ...(end ? { outcome: end.outcome, answeredAt: end.at, answeredBy: r.name as string,
    answer: end.outcome === "answered" ? r.response as string : null, mixed: r.joined_by_others as boolean } : {}) };
  const more = { name: r.name as string, sessionId: r.session_id, seatVersion: r.seat_version, sessionMessageId: r.seat_state === "sent" ? r.session_message_id : null,
    sessionMessageVersion: r.message_version, held: r.seat_state === "held", answering: r.message_state === "processing" || r.message_state === "unknown",
    alsoWaiting: Number(r.also_waiting), withCustomer: r.with_customer as boolean };
  return { ...value, ...more, mark: JSON.stringify([value.outcome, more.held, r.held_code, more.answering, more.alsoWaiting, more.withCustomer, more.sessionMessageId, r.gate, r.gate_cause]) };
}

/** The questions of one own Session, oldest first; the newest 200. */
export async function questionsOf(db: Db, projectId: string, ownSessionId: string): Promise<OwnSessionQuestionNow[]> {
  const { rows } = await db.query(`${NOW} WHERE q.project_id=$1 AND q.own_session_id=$2 ORDER BY q.asked_at DESC,q.question_id DESC LIMIT 200`, [projectId, ownSessionId]);
  return rows.map(now).reverse();
}
/** Every question whose end is not written down yet, whatever has become of its own Session since. */
export async function openQuestions(db: Db): Promise<OwnSessionQuestionNow[]> {
  return (await db.query(`${NOW} WHERE q.outcome IS NULL ORDER BY q.project_id,q.asked_at,q.question_id`)).rows.map(now);
}
export async function addQuestion(db: Db, v: OwnSessionQuestionRecord): Promise<void> {
  await db.query(`INSERT INTO own_session_question(project_id,question_id,own_session_id,seat_id,team_message_id,content,documents,asked_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [v.projectId, v.id, v.ownSessionId, v.seatId, v.teamMessageId, v.text, JSON.stringify(v.documents), v.askedAt]);
}
/** Writes down how it ended, once, and tells the owner's clients with it, as `announce` does. */
export async function settleQuestion(db: Db, v: OwnSessionQuestionNow): Promise<void> {
  await db.query(`WITH ended AS (UPDATE own_session_question SET outcome=$3,answer=$4,answered_by=$5,answered_at=$6,mixed=$7
      WHERE project_id=$1 AND question_id=$2 AND outcome IS NULL RETURNING project_id,own_session_id)
    UPDATE own_session o SET version=o.version FROM ended WHERE o.project_id=ended.project_id AND o.own_session_id=ended.own_session_id`,
    [v.projectId, v.id, v.outcome, v.answer, v.answeredBy, v.answeredAt, v.mixed]);
}

/** Words that were to carry an answer and never reached the engine: withdrawn, refused, or failed before a Turn began (also one that was bound and never appeared). */
const NEVER_READ = `(EXISTS (SELECT 1 FROM session_message c WHERE c.project_id=q.project_id AND c.message_id=q.given_to AND (c.state='cancelled'
    OR c.state='failed' AND NOT EXISTS (SELECT 1 FROM session_message_processing t WHERE t.project_id=c.project_id AND t.message_id=c.message_id AND t.native_turn_id IS NOT NULL
      AND t.failure_category IS DISTINCT FROM '${NEVER_STARTED_FAILURE_CATEGORY}')))
  OR EXISTS (SELECT 1 FROM session_direct_input c WHERE c.project_id=q.project_id AND c.input_id=q.given_to AND c.state='rejected'
    AND NOT EXISTS (SELECT 1 FROM session_message queued WHERE queued.project_id=c.project_id AND queued.message_id=c.input_id)))`;

/**
 * The answers that go to the agent of an own Session with these words of the owner; none for any other Session or sender. Which ones is
 * written down first: `fresh` false reads the same ones again, so that what is sent a second time is the same to the letter.
 */
export async function answersWith(db: Db, words: { projectId: string; sessionId: string; actorId: string; messageId: string }, fresh: boolean): Promise<OwnSessionAnswer[]> {
  const { rows: [own] } = await db.query(`SELECT own_session_id FROM own_session WHERE project_id=$1 AND session_id=$2 AND owner_actor_id=$3`,
    [words.projectId, words.sessionId, words.actorId]);
  if (!own) return [];
  if (fresh) {
    // What the page shows as answered goes along, also when nobody has written it down yet (`look`).
    const { rows: open } = await db.query(`${NOW} WHERE q.project_id=$1 AND q.own_session_id=$2 AND q.outcome IS NULL`, [words.projectId, own.own_session_id]);
    for (const value of open.map(now)) if (value.outcome) await settleQuestion(db, value);
    await db.query(`UPDATE own_session_question q SET given_to=$3 WHERE q.project_id=$1 AND q.own_session_id=$2
    AND q.outcome IN ('answered','too_long') AND (q.given_to IS NULL OR ${NEVER_READ})`, [words.projectId, own.own_session_id, words.messageId]);
  }
  const { rows } = await db.query(`SELECT * FROM own_session_question WHERE project_id=$1 AND own_session_id=$2 AND given_to=$3
    ORDER BY answered_at,question_id`, [words.projectId, own.own_session_id, words.messageId]);
  return rows.map(r => ({ askedAt: iso(r.asked_at), text: r.content, answeredAt: iso(r.answered_at), by: r.answered_by, outcome: r.outcome, answer: r.answer, mixed: r.mixed }));
}
