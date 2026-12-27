// 群助手 harness storage (docs/architecture/group-assistant-harness.md). The coordinator's turn observer is the only writer of observations and
// problem-card occurrences; the defect-Task step is the only writer of a card's Task fields. Every write is keyed so that a repeated round or a
// restart changes nothing a second time.
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

const iso = (value: unknown): string | null => value instanceof Date ? value.toISOString() : typeof value === "string" ? new Date(value).toISOString() : null;

/** A settled Turn of a group assistant that has no observation yet. */
export interface UnobservedGroupTurn {
  groupId: string; sessionId: string; turnId: string; messageId: string; startedAt: string; settledAt: string;
  /** The group's own conversation (message_group.conversation_id): only a read of it is this group's read. */
  conversationId?: string | null;
}

/** One platform rejection as the observer recognised it in a Turn's command output. */
export interface PlatformRejection {
  code: string; orderRef: string | null; accountRef: string | null; operation: string | null; httpStatus: number | null; source: "envelope" | "pattern";
}

export interface TurnObservation {
  turn: UnobservedGroupTurn;
  readState: "read" | "unreadable";
  itemCount: number;
  platformResults: number;
  rejections: PlatformRejection[];
  /** Calls that wrote to the platform, accepted or rejected (§5.6). */
  platformWrites?: number | undefined;
  /** Messages sent to the group directly, not through the send gate. */
  bypassSends?: number | undefined;
  observedAt: string;
}

export type ProblemCardState = "counting" | "task_pending" | "task_created" | "superseded";
export interface ProblemCard {
  errorCode: string; generation: number; state: ProblemCardState; occurrences: number; groupCount: number; threshold: number;
  firstSeenAt: string; lastSeenAt: string; taskId: string | null; taskCreatedAt: string | null; previousTaskId: string | null;
  dispatchedTo: string | null; dispatchedAt: string | null; dispatchRefusal: string | null; version: number;
}
export interface ProblemOccurrence {
  errorCode: string; generation: number; groupId: string; groupLabel: string | null; sessionId: string; turnId: string;
  orderRef: string | null; accountRef: string | null; operation: string | null; httpStatus: number | null; source: "envelope" | "pattern"; observedAt: string;
}

/** Stable RFC 4122 UUID for one logical intent (the same construction the staffing review Task uses). */
export function stableUuid(...parts: string[]): string {
  const bytes = Buffer.from(createHash("sha256").update(JSON.stringify(parts)).digest().subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
/** The defect Task of one card generation: the same id whoever creates it and however many attempts it takes. */
export const problemCardTaskId = (projectId: string, errorCode: string, generation: number): string =>
  stableUuid("group-problem-card", projectId, errorCode, String(generation), "task");

const cardOf = (r: Record<string, unknown>): ProblemCard => ({
  errorCode: String(r.error_code), generation: Number(r.generation), state: r.state as ProblemCardState, occurrences: Number(r.occurrences),
  groupCount: Number(r.group_count), threshold: Number(r.threshold), firstSeenAt: iso(r.first_seen_at)!, lastSeenAt: iso(r.last_seen_at)!,
  taskId: (r.task_id as string | null) ?? null, taskCreatedAt: iso(r.task_created_at), previousTaskId: (r.previous_task_id as string | null) ?? null,
  dispatchedTo: (r.dispatched_to as string | null) ?? null, dispatchedAt: iso(r.dispatched_at), dispatchRefusal: (r.dispatch_refusal as string | null) ?? null,
  version: Number(r.version),
});

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
  finally { client.release(); }
}

export class PgGroupHarness {
  constructor(private readonly pool: Pool, private readonly projectId: string) {}

  /**
   * Settled Turns of group assistants in groups on trial or active duty, inside the look-back window, that have no observation yet: oldest first.
   * Only Turns opened by an ordinary message are here; that is how the doorbell wakes a group assistant. `notBefore`: none settled earlier.
   */
  async unobservedTurns(lookbackHours: number, limit = 20, notBefore: string | null = null): Promise<UnobservedGroupTurn[]> {
    const r = await this.pool.query(`SELECT g.group_id, g.conversation_id, p.session_id, p.native_turn_id, p.message_id, p.started_at, p.updated_at
      FROM session_message_processing p
      JOIN message_group g ON g.project_id=p.project_id AND g.session_id=p.session_id AND g.state IN ('trial','active')
      WHERE p.project_id=$1 AND p.state IN ('completed','failed') AND p.native_turn_id IS NOT NULL
        AND p.updated_at > now() - make_interval(hours => $2::int) AND ($4::timestamptz IS NULL OR p.updated_at >= $4)
        AND NOT EXISTS (SELECT 1 FROM group_turn_observation o WHERE o.project_id=p.project_id AND o.session_id=p.session_id AND o.turn_id=p.native_turn_id)
      ORDER BY p.updated_at, p.native_turn_id LIMIT $3`, [this.projectId, lookbackHours, limit, notBefore]);
    return r.rows.map(x => ({ groupId: x.group_id, sessionId: x.session_id, turnId: x.native_turn_id, messageId: x.message_id,
      startedAt: iso(x.started_at)!, settledAt: iso(x.updated_at)!, conversationId: x.conversation_id ?? null }));
  }

  /** When the harness first observed a Turn of this project (its start), or null when it never has. */
  async startedAt(): Promise<string | null> {
    const r = await this.pool.query(`SELECT min(observed_at) AS started FROM group_turn_observation WHERE project_id=$1`, [this.projectId]);
    return iso(r.rows[0]?.started ?? null);
  }

  /**
   * Save one Turn's observation and its rejections in one transaction. Returns false when the Turn was already observed (nothing is written).
   * Each new occurrence counts on the current card of its code; the card reaching its threshold turns to `task_pending` with its Task id fixed.
   * A card whose Task is done or cancelled is superseded by the next generation, which starts counting from this occurrence.
   * `quiet` (a Turn from before the harness started): its occurrences count, but do not move a card to `task_pending`; the next one that is not quiet does.
   */
  async recordObservation(observation: TurnObservation, threshold: number, options: { quiet?: boolean } = {}): Promise<boolean> {
    const { turn } = observation;
    return inTransaction(this.pool, async client => {
      const inserted = await client.query(`INSERT INTO group_turn_observation(project_id,session_id,turn_id,group_id,message_id,turn_started_at,turn_settled_at,
          read_state,item_count,platform_results,platform_rejections,observed_at,platform_writes,bypass_sends)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING`,
        [this.projectId, turn.sessionId, turn.turnId, turn.groupId, turn.messageId, turn.startedAt, turn.settledAt, observation.readState,
          observation.itemCount, observation.platformResults, observation.rejections.length, observation.observedAt,
          observation.readState === "read" ? observation.platformWrites ?? 0 : 0, observation.readState === "read" ? observation.bypassSends ?? 0 : 0]);
      if (!inserted.rowCount) return false;
      const seen = new Set<string>();
      for (const rejection of observation.rejections) {
        // One Turn, one code, one order: one occurrence. A retry loop inside a Turn is not a second time.
        const key = JSON.stringify([rejection.code, rejection.orderRef]);
        if (seen.has(key)) continue;
        seen.add(key);
        await this.countOccurrence(client, turn, rejection, threshold, observation.observedAt, options.quiet === true);
      }
      return true;
    });
  }

  private async countOccurrence(client: PoolClient, turn: UnobservedGroupTurn, rejection: PlatformRejection, threshold: number, at: string, quiet: boolean): Promise<void> {
    let card = (await client.query(`SELECT c.*, t.state AS task_state FROM group_problem_card c
        LEFT JOIN task t ON t.project_id=c.project_id AND t.task_id=c.task_id AND c.state='task_created'
        WHERE c.project_id=$1 AND c.error_code=$2 AND c.state<>'superseded' FOR UPDATE OF c`, [this.projectId, rejection.code])).rows[0];
    if (card && card.state === "task_created" && (card.task_state === "done" || card.task_state === "cancelled")) {
      await client.query(`UPDATE group_problem_card SET state='superseded', version=version+1, updated_at=$4
        WHERE project_id=$1 AND error_code=$2 AND generation=$3`, [this.projectId, rejection.code, card.generation, at]);
      card = { previous_task_id: card.task_id, generation: Number(card.generation) + 1, fresh: true };
    } else if (!card) card = { previous_task_id: null, generation: 1, fresh: true };
    if (card.fresh) {
      await client.query(`INSERT INTO group_problem_card(project_id,error_code,generation,state,occurrences,group_count,threshold,first_seen_at,last_seen_at,
          previous_task_id,version,created_at,updated_at) VALUES($1,$2,$3,'counting',0,0,$4,$5,$5,$6,1,$5,$5)`,
        [this.projectId, rejection.code, card.generation, threshold, at, card.previous_task_id]);
    }
    const generation = Number(card.generation);
    const occurrenceId = createHash("sha256").update(JSON.stringify([this.projectId, turn.sessionId, turn.turnId, rejection.code, rejection.orderRef])).digest("hex");
    const added = await client.query(`INSERT INTO group_problem_occurrence(project_id,occurrence_id,error_code,generation,group_id,session_id,turn_id,
        order_ref,account_ref,operation,http_status,source,observed_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING`,
      [this.projectId, occurrenceId, rejection.code, generation, turn.groupId, turn.sessionId, turn.turnId, rejection.orderRef, rejection.accountRef,
        rejection.operation, rejection.httpStatus, rejection.source, at]);
    if (!added.rowCount) return;
    const taskId = problemCardTaskId(this.projectId, rejection.code, generation);
    // The threshold is the one stored with the card when it opened, so a changed configuration does not re-judge an open card.
    await client.query(`UPDATE group_problem_card c SET occurrences=c.occurrences+1,
        group_count=(SELECT count(DISTINCT o.group_id) FROM group_problem_occurrence o WHERE o.project_id=c.project_id AND o.error_code=c.error_code AND o.generation=c.generation),
        last_seen_at=GREATEST(c.last_seen_at,$4::timestamptz),
        state=CASE WHEN c.state='counting' AND c.occurrences+1>=c.threshold AND NOT $6 THEN 'task_pending' ELSE c.state END,
        task_id=CASE WHEN c.state='counting' AND c.occurrences+1>=c.threshold AND NOT $6 THEN $5::uuid ELSE c.task_id END,
        version=c.version+1, updated_at=$4
      WHERE c.project_id=$1 AND c.error_code=$2 AND c.generation=$3`, [this.projectId, rejection.code, generation, at, taskId, quiet]);
  }

  /** Cards whose defect Task is still to be created, or created but not yet handed to the on-duty seat. */
  async cardsAwaitingTask(limit = 20): Promise<ProblemCard[]> {
    const r = await this.pool.query(`SELECT * FROM group_problem_card WHERE project_id=$1
      AND (state='task_pending' OR (state='task_created' AND dispatched_at IS NULL AND dispatch_refusal IS NULL)) ORDER BY updated_at LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(cardOf);
  }

  /** The card's Task exists: record that once, keeping the first time it was seen. */
  async markTaskCreated(errorCode: string, generation: number, at: string): Promise<void> {
    await this.pool.query(`UPDATE group_problem_card SET state='task_created', task_created_at=COALESCE(task_created_at,$4), version=version+1, updated_at=$4
      WHERE project_id=$1 AND error_code=$2 AND generation=$3 AND state='task_pending'`, [this.projectId, errorCode, generation, at]);
  }

  /** The Task was handed to the on-duty seat, or the hand-over was refused (kept, so it is not retried every round; the card stays readable). */
  async markDispatch(errorCode: string, generation: number, result: { to: string; at: string } | { refusal: string; at: string }): Promise<void> {
    if ("to" in result)
      await this.pool.query(`UPDATE group_problem_card SET dispatched_to=$4, dispatched_at=$5, version=version+1, updated_at=$5
        WHERE project_id=$1 AND error_code=$2 AND generation=$3 AND state IN ('task_created','superseded') AND dispatched_at IS NULL`,
        [this.projectId, errorCode, generation, result.to, result.at]);
    else
      await this.pool.query(`UPDATE group_problem_card SET dispatch_refusal=$4, version=version+1, updated_at=$5
        WHERE project_id=$1 AND error_code=$2 AND generation=$3 AND dispatched_at IS NULL`,
        [this.projectId, errorCode, generation, result.refusal.slice(0, 500), result.at]);
  }

  /** Cards for the patrol and the review: newest activity first; superseded generations only when asked. */
  async cards(options: { includeSuperseded?: boolean; limit?: number } = {}): Promise<ProblemCard[]> {
    const r = await this.pool.query(`SELECT * FROM group_problem_card WHERE project_id=$1 AND ($2::boolean OR state<>'superseded')
      ORDER BY last_seen_at DESC, error_code, generation DESC LIMIT $3`, [this.projectId, options.includeSuperseded ?? false, options.limit ?? 100]);
    return r.rows.map(cardOf);
  }

  async card(errorCode: string, generation?: number): Promise<ProblemCard | null> {
    const r = generation === undefined
      ? await this.pool.query(`SELECT * FROM group_problem_card WHERE project_id=$1 AND error_code=$2 ORDER BY generation DESC LIMIT 1`, [this.projectId, errorCode])
      : await this.pool.query(`SELECT * FROM group_problem_card WHERE project_id=$1 AND error_code=$2 AND generation=$3`, [this.projectId, errorCode, generation]);
    return r.rows[0] ? cardOf(r.rows[0]) : null;
  }

  /** The occurrences of one card generation, oldest first, with the group's roster label. */
  async occurrences(errorCode: string, generation: number, limit = 200): Promise<ProblemOccurrence[]> {
    const r = await this.pool.query(`SELECT o.*, g.label FROM group_problem_occurrence o
      LEFT JOIN message_group g ON g.project_id=o.project_id AND g.group_id=o.group_id
      WHERE o.project_id=$1 AND o.error_code=$2 AND o.generation=$3 ORDER BY o.observed_at, o.occurrence_id LIMIT $4`, [this.projectId, errorCode, generation, limit]);
    return r.rows.map(x => ({ errorCode: x.error_code, generation: Number(x.generation), groupId: x.group_id, groupLabel: x.label ?? null, sessionId: x.session_id,
      turnId: x.turn_id, orderRef: x.order_ref, accountRef: x.account_ref, operation: x.operation, httpStatus: x.http_status === null ? null : Number(x.http_status),
      source: x.source, observedAt: iso(x.observed_at)! }));
  }
}

// ── Part 2: takeovers and the practice book (§5.2–5.3) ──────────────────────────────────────────────────────────────────────────────────────

export type TakeoverCategory = "ask" | "correct" | "do";
/** One owner message the observer matched, before it is saved. */
export interface DetectedTakeover {
  groupId: string; sessionId: string; turnId: string; eventCursor: string; senderLabel: string; signal: string; category: TakeoverCategory; excerpt: string; observedAt: string;
}
export interface Takeover extends DetectedTakeover {
  takeoverId: string; groupLabel: string | null; state: "open" | "answered"; cause: string | null; practiceId: string | null; noPracticeReason: string | null;
  answeredBy: string | null; answeredAt: string | null; noticeMessageId: string | null; noticedAt: string | null; noticeRefusal: string | null; version: number;
}
export type PracticeSource = "takeover" | "group_message" | "leader";
export interface Practice {
  practiceId: string; groupId: string | null; text: string; keywords: string[]; sourceKind: PracticeSource; sourceRef: string | null;
  writtenBy: string; writtenAt: string; retiredAt: string | null; retiredBy: string | null; retireReason: string | null; version: number;
}
export interface NewPractice { practiceId: string; groupId: string | null; text: string; keywords: string[]; sourceKind: PracticeSource; sourceRef: string | null; writtenBy: string; at: string }
export interface TakeoverAnswer {
  takeoverId: string; cause: string; actorId: string; at: string;
  practice?: { text: string; keywords: string[]; scope: "group" | "project" } | undefined;
  noPracticeReason?: string | undefined;
}
export class GroupHarnessConflict extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
/** The group a Session serves, with the Session's business actor, while the group is not retired. */
export interface SessionGroup { groupId: string; label: string; state: string; sessionActorId: string }

export const takeoverId = (projectId: string, groupId: string, eventCursor: string): string => stableUuid("group-takeover", projectId, groupId, eventCursor);
/** The practice a takeover answer writes: one per takeover, so an answer repeated after a lost response finds the same row. */
export const takeoverPracticeId = (projectId: string, id: string): string => stableUuid("group-takeover-practice", projectId, id);

const takeoverOf = (r: Record<string, any>): Takeover => ({
  takeoverId: r.takeover_id, groupId: r.group_id, groupLabel: r.label ?? null, sessionId: r.session_id, turnId: r.turn_id, eventCursor: r.event_cursor,
  senderLabel: r.sender_label, signal: r.signal, category: r.category, excerpt: r.excerpt, observedAt: iso(r.observed_at)!, state: r.state, cause: r.cause ?? null,
  practiceId: r.practice_id ?? null, noPracticeReason: r.no_practice_reason ?? null, answeredBy: r.answered_by ?? null, answeredAt: iso(r.answered_at),
  noticeMessageId: r.notice_message_id ?? null, noticedAt: iso(r.noticed_at), noticeRefusal: r.notice_refusal ?? null, version: Number(r.version),
});
const practiceOf = (r: Record<string, any>): Practice => ({
  practiceId: r.practice_id, groupId: r.group_id ?? null, text: r.text, keywords: r.keywords ?? [], sourceKind: r.source_kind, sourceRef: r.source_ref ?? null,
  writtenBy: r.written_by, writtenAt: iso(r.written_at)!, retiredAt: iso(r.retired_at), retiredBy: r.retired_by ?? null, retireReason: r.retire_reason ?? null,
  version: Number(r.version),
});
const TAKEOVER_SELECT = `SELECT t.*, g.label FROM group_takeover t LEFT JOIN message_group g ON g.project_id=t.project_id AND g.group_id=t.group_id`;

export class PgGroupTakeovers {
  constructor(private readonly pool: Pool, private readonly projectId: string) {}

  async sessionGroup(sessionId: string): Promise<SessionGroup | null> {
    const r = await this.pool.query(`SELECT g.group_id, g.label, g.state, s.actor_id FROM message_group g
      JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id
      WHERE g.project_id=$1 AND g.session_id=$2 AND g.state<>'retired'`, [this.projectId, sessionId]);
    const x = r.rows[0];
    return x ? { groupId: x.group_id, label: x.label, state: x.state, sessionActorId: x.actor_id } : null;
  }
  async groupSession(groupId: string): Promise<{ sessionId: string; sessionActorId: string; state: string } | null> {
    const r = await this.pool.query(`SELECT g.session_id, g.state, s.actor_id FROM message_group g
      JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id WHERE g.project_id=$1 AND g.group_id=$2`, [this.projectId, groupId]);
    const x = r.rows[0];
    return x ? { sessionId: x.session_id, sessionActorId: x.actor_id, state: x.state } : null;
  }

  /** Save the matched owner messages; the same group message read by several Turns is saved once. Returns the ones saved now. */
  async recordTakeovers(detected: readonly DetectedTakeover[]): Promise<Takeover[]> {
    const saved: Takeover[] = [];
    for (const d of detected) {
      const id = takeoverId(this.projectId, d.groupId, d.eventCursor);
      const r = await this.pool.query(`INSERT INTO group_takeover(project_id,takeover_id,group_id,session_id,turn_id,event_cursor,sender_label,signal,category,excerpt,
          observed_at,state,version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'open',1) ON CONFLICT DO NOTHING RETURNING takeover_id`,
        [this.projectId, id, d.groupId, d.sessionId, d.turnId, d.eventCursor, d.senderLabel, d.signal, d.category, d.excerpt.slice(0, 200), d.observedAt]);
      if (r.rowCount) saved.push((await this.takeover(id))!);
    }
    return saved;
  }
  async takeover(id: string): Promise<Takeover | null> {
    const r = await this.pool.query(`${TAKEOVER_SELECT} WHERE t.project_id=$1 AND t.takeover_id=$2`, [this.projectId, id]);
    return r.rows[0] ? takeoverOf(r.rows[0]) : null;
  }
  /** `told`: only takeovers the group assistant may be asked about, leaving out those recorded while the harness only recorded (RECORD_ONLY). */
  async takeovers(filter: { groupId?: string | undefined; sessionId?: string | undefined; state?: "open" | "answered" | undefined; since?: string | undefined; limit?: number | undefined;
    told?: boolean | undefined } = {}): Promise<Takeover[]> {
    const r = await this.pool.query(`${TAKEOVER_SELECT} WHERE t.project_id=$1 AND ($2::uuid IS NULL OR t.group_id=$2) AND ($3::uuid IS NULL OR t.session_id=$3)
      AND ($4::text IS NULL OR t.state=$4) AND ($5::timestamptz IS NULL OR t.observed_at>=$5) AND (NOT $7::boolean OR t.notice_refusal IS DISTINCT FROM 'RECORD_ONLY')
      ORDER BY t.observed_at DESC, t.takeover_id LIMIT $6`,
      [this.projectId, filter.groupId ?? null, filter.sessionId ?? null, filter.state ?? null, filter.since ?? null, filter.limit ?? 100, filter.told === true]);
    return r.rows.map(takeoverOf);
  }
  /** Open takeovers whose notice to the group assistant was neither posted nor refused yet. */
  async takeoversAwaitingNotice(limit = 20): Promise<Takeover[]> {
    const r = await this.pool.query(`${TAKEOVER_SELECT} WHERE t.project_id=$1 AND t.state='open' AND t.notice_message_id IS NULL AND t.notice_refusal IS NULL
      ORDER BY t.observed_at LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(takeoverOf);
  }
  async markNotice(id: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void> {
    if ("messageId" in result)
      await this.pool.query(`UPDATE group_takeover SET notice_message_id=$3, noticed_at=$4, version=version+1 WHERE project_id=$1 AND takeover_id=$2 AND notice_message_id IS NULL`,
        [this.projectId, id, result.messageId, result.at]);
    else
      await this.pool.query(`UPDATE group_takeover SET notice_refusal=$3, version=version+1 WHERE project_id=$1 AND takeover_id=$2 AND notice_message_id IS NULL`,
        [this.projectId, id, result.refusal.slice(0, 500)]);
  }

  /**
   * Answer one takeover: the root cause, and either a practice (written in the same transaction, applied from the next Turn) or why there is none.
   * Repeating the same answer returns the saved one; a different answer to an answered takeover is a conflict.
   */
  async answer(input: TakeoverAnswer): Promise<Takeover> {
    return inTransaction(this.pool, async client => {
      const row = (await client.query(`SELECT * FROM group_takeover WHERE project_id=$1 AND takeover_id=$2 FOR UPDATE`, [this.projectId, input.takeoverId])).rows[0];
      if (!row) throw new GroupHarnessConflict("NOT_FOUND", "Takeover is unavailable");
      if (row.state === "answered") {
        if (row.cause === input.cause.trim() && row.answered_by === input.actorId) return takeoverOf({ ...row });
        throw new GroupHarnessConflict("TAKEOVER_ALREADY_ANSWERED", "This takeover already has an answer");
      }
      let practiceId: string | null = null;
      if (input.practice) {
        practiceId = takeoverPracticeId(this.projectId, input.takeoverId);
        await client.query(`INSERT INTO group_practice(project_id,practice_id,group_id,text,keywords,source_kind,source_ref,written_by,written_at,version)
          VALUES($1,$2,$3,$4,$5,'takeover',$6,$7,$8,1) ON CONFLICT DO NOTHING`,
          [this.projectId, practiceId, input.practice.scope === "project" ? null : row.group_id, input.practice.text.trim(), input.practice.keywords, input.takeoverId, input.actorId, input.at]);
      }
      const updated = await client.query(`UPDATE group_takeover SET state='answered', cause=$3, practice_id=$4, no_practice_reason=$5, answered_by=$6, answered_at=$7, version=version+1
        WHERE project_id=$1 AND takeover_id=$2 AND state='open' RETURNING *`,
        [this.projectId, input.takeoverId, input.cause.trim(), practiceId, practiceId ? null : input.noPracticeReason?.trim() ?? null, input.actorId, input.at]);
      return takeoverOf(updated.rows[0]);
    }).then(async answered => (await this.takeover(answered.takeoverId))!);
  }

  /** Write one practice; the same id again returns the saved row unchanged. */
  async addPractice(input: NewPractice): Promise<Practice> {
    await this.pool.query(`INSERT INTO group_practice(project_id,practice_id,group_id,text,keywords,source_kind,source_ref,written_by,written_at,version)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,1) ON CONFLICT DO NOTHING`,
      [this.projectId, input.practiceId, input.groupId, input.text.trim(), input.keywords, input.sourceKind, input.sourceRef, input.writtenBy, input.at]);
    return (await this.practice(input.practiceId))!;
  }
  async practice(id: string): Promise<Practice | null> {
    const r = await this.pool.query(`SELECT * FROM group_practice WHERE project_id=$1 AND practice_id=$2`, [this.projectId, id]);
    return r.rows[0] ? practiceOf(r.rows[0]) : null;
  }
  async retirePractice(id: string, actorId: string, reason: string, at: string): Promise<Practice | null> {
    await this.pool.query(`UPDATE group_practice SET retired_at=$3, retired_by=$4, retire_reason=$5, version=version+1
      WHERE project_id=$1 AND practice_id=$2 AND retired_at IS NULL`, [this.projectId, id, at, actorId, reason.trim()]);
    return this.practice(id);
  }
  /**
   * Practices newest first. `forGroup` gives what applies to one group: its own and the project-wide ones. Retired ones only when asked.
   */
  async practices(filter: { forGroup?: string | undefined; groupId?: string | undefined; includeRetired?: boolean | undefined; limit?: number | undefined } = {}): Promise<Practice[]> {
    const r = await this.pool.query(`SELECT * FROM group_practice WHERE project_id=$1
      AND ($2::uuid IS NULL OR group_id=$2 OR group_id IS NULL) AND ($3::uuid IS NULL OR group_id=$3) AND ($4::boolean OR retired_at IS NULL)
      ORDER BY written_at DESC, practice_id LIMIT $5`,
      [this.projectId, filter.forGroup ?? null, filter.groupId ?? null, filter.includeRetired ?? false, filter.limit ?? 200]);
    return r.rows.map(practiceOf);
  }
}

// ── Part 3: orders, their reminders and the daily todo list (§5.4) ──

export type OrderWaiting = "them" | "us";
export type OrderState = "open" | "done";
export interface GroupOrder {
  groupId: string; groupLabel: string | null; orderRef: string; sessionId: string; accountRef: string | null; step: string | null; stepSince: string;
  lastProgressAt: string; consecutiveFailures: number; lastFailureAt: string | null; lastErrorCode: string | null; waitingOn: OrderWaiting | null;
  remindAt: string | null; remindNote: string | null; note: string | null; state: OrderState; doneAt: string | null; doneBy: string | null;
  createdAt: string; updatedAt: string; version: number;
}
/** One platform result that names an order, as the observer read it. */
export interface OrderResult { orderRef: string; ok: boolean; code: string | null; accountRef: string | null; step: string | null }
export type OrderReminderReason = "second_failure" | "stalled" | "remind_at";
export interface OrderReminder {
  reminderId: string; groupId: string; orderRef: string; sessionId: string; reason: OrderReminderReason; basis: string; text: string; createdAt: string;
  deliveredAt: string | null; messageId: string | null; refusal: string | null;
}
/** A change the group assistant (or a manager) makes to one order: undefined keeps a field, null clears it. */
export interface OrderChange {
  groupId: string; orderRef: string; actorId: string; at: string;
  step?: string | null | undefined; waitingOn?: OrderWaiting | null | undefined; remindAt?: string | null | undefined; remindNote?: string | null | undefined; note?: string | null | undefined;
}
export interface DutyGroup { groupId: string; sessionId: string; label: string }
export interface DailyTodo {
  groupId: string; day: string; sessionId: string; openOrders: number; listed: number; text: string | null; createdAt: string;
  messageId: string | null; postedAt: string | null; refusal: string | null;
}

export const orderReminderId = (projectId: string, groupId: string, orderRef: string, reason: OrderReminderReason, basis: string): string =>
  stableUuid("group-order-reminder", projectId, groupId, orderRef, reason, new Date(basis).toISOString());
export const dailyTodoMessageId = (projectId: string, groupId: string, day: string, part: "message" | "operation"): string =>
  stableUuid("group-daily-todo", projectId, groupId, day, part);

const orderOf = (r: Record<string, any>): GroupOrder => ({
  groupId: r.group_id, groupLabel: r.label ?? null, orderRef: r.order_ref, sessionId: r.session_id, accountRef: r.account_ref ?? null, step: r.step ?? null,
  stepSince: iso(r.step_since)!, lastProgressAt: iso(r.last_progress_at)!, consecutiveFailures: Number(r.consecutive_failures), lastFailureAt: iso(r.last_failure_at),
  lastErrorCode: r.last_error_code ?? null, waitingOn: r.waiting_on ?? null, remindAt: iso(r.remind_at), remindNote: r.remind_note ?? null, note: r.note ?? null,
  state: r.state, doneAt: iso(r.done_at), doneBy: r.done_by ?? null, createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!, version: Number(r.version),
});
const reminderOf = (r: Record<string, any>): OrderReminder => ({
  reminderId: r.reminder_id, groupId: r.group_id, orderRef: r.order_ref, sessionId: r.session_id, reason: r.reason, basis: iso(r.basis)!, text: r.text,
  createdAt: iso(r.created_at)!, deliveredAt: iso(r.delivered_at), messageId: r.message_id ?? null, refusal: r.refusal ?? null,
});
const todoOf = (r: Record<string, any>): DailyTodo => ({
  groupId: r.group_id, day: r.day instanceof Date ? `${r.day.getFullYear()}-${String(r.day.getMonth() + 1).padStart(2, "0")}-${String(r.day.getDate()).padStart(2, "0")}` : String(r.day),
  sessionId: r.session_id, openOrders: Number(r.open_orders), listed: Number(r.listed), text: r.text ?? null, createdAt: iso(r.created_at)!,
  messageId: r.message_id ?? null, postedAt: iso(r.posted_at), refusal: r.refusal ?? null,
});
const ORDER_SELECT = `SELECT o.*, g.label FROM group_order o LEFT JOIN message_group g ON g.project_id=o.project_id AND g.group_id=o.group_id`;
const clean = (value: string | null | undefined, max: number): string | null => {
  const text = value?.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

export class PgGroupOrders {
  constructor(private readonly pool: Pool, private readonly projectId: string) {}

  /**
   * Apply one Turn's platform results to its group's orders, in order: a success is progress and clears the failure count; a rejection counts
   * once per Turn on the same account, and a different account starts the count again, so "the same account" means the same account on one
   * order. The failure that brings the count to `failuresBeforeReminder` leaves a reminder for the next Turn's context. A closed order is not
   * reopened by a result. Returns the reminders written.
   */
  async applyResults(turn: { groupId: string; sessionId: string; turnId: string }, results: readonly OrderResult[], at: string, failuresBeforeReminder: number): Promise<OrderReminder[]> {
    if (!results.length) return [];
    return inTransaction(this.pool, async client => {
      const reminders: OrderReminder[] = [];
      for (const result of results) {
        const orderRef = clean(result.orderRef, 200);
        if (!orderRef) continue;
        const account = clean(result.accountRef, 200), step = clean(result.step, 100);
        await client.query(`INSERT INTO group_order(project_id,group_id,order_ref,session_id,account_ref,step,step_since,last_progress_at,state,created_at,updated_at,version)
          VALUES($1,$2,$3,$4,$5,$6,$7,$7,'open',$7,$7,1) ON CONFLICT DO NOTHING`, [this.projectId, turn.groupId, orderRef, turn.sessionId, account, step, at]);
        const row = (await client.query(`SELECT * FROM group_order WHERE project_id=$1 AND group_id=$2 AND order_ref=$3 FOR UPDATE`, [this.projectId, turn.groupId, orderRef])).rows[0];
        if (!row || row.state !== "open") continue;
        const accountChanged = !!account && !!row.account_ref && account !== row.account_ref;
        const stepChanged = !!step && step !== row.step;
        if (result.ok) {
          await client.query(`UPDATE group_order SET consecutive_failures=0, last_failure_turn=NULL, last_progress_at=GREATEST(last_progress_at,$4), account_ref=COALESCE($5,account_ref),
            step=COALESCE($6,step), step_since=CASE WHEN $7 THEN $4 ELSE step_since END, updated_at=$4, version=version+1
            WHERE project_id=$1 AND group_id=$2 AND order_ref=$3`, [this.projectId, turn.groupId, orderRef, at, account, step, stepChanged]);
          continue;
        }
        const sameTurn = !accountChanged && row.last_failure_turn === turn.turnId;
        const failures = sameTurn ? Number(row.consecutive_failures) : (accountChanged ? 0 : Number(row.consecutive_failures)) + 1;
        await client.query(`UPDATE group_order SET consecutive_failures=$4, last_failure_at=$5, last_failure_turn=$6, last_error_code=COALESCE($7,last_error_code),
          account_ref=COALESCE($8,account_ref), step=COALESCE($9,step), step_since=CASE WHEN $10 THEN $5 ELSE step_since END, updated_at=$5, version=version+1
          WHERE project_id=$1 AND group_id=$2 AND order_ref=$3`,
          [this.projectId, turn.groupId, orderRef, failures, at, turn.turnId, clean(result.code, 100), account, step, stepChanged]);
        // At the threshold; or past it with no reminder since the order last moved, as when its failures were counted while the harness only
        // recorded or before it started (failuresBeforeReminder 0 there), so the next failure once it acts still reminds.
        const owed = !sameTurn && failuresBeforeReminder > 0 && failures > failuresBeforeReminder
          && (await client.query(`SELECT 1 FROM group_order_reminder WHERE project_id=$1 AND group_id=$2 AND order_ref=$3 AND reason='second_failure' AND basis >= $4 LIMIT 1`,
            [this.projectId, turn.groupId, orderRef, row.last_progress_at])).rowCount === 0;
        if (!sameTurn && failuresBeforeReminder > 0 && (failures === failuresBeforeReminder || owed)) {
          const used = account ?? row.account_ref ?? "当前号";
          const text = `单 ${orderRef} 用号 ${used} 已连续失败 ${failures} 次（最近 ${clean(result.code, 100) ?? "未带错误码"}）：该换号了，不要在同一个号上再试。`;
          const saved = await this.insertReminder(client, turn.groupId, orderRef, turn.sessionId, "second_failure", at, text, at);
          if (saved) reminders.push(saved);
        }
      }
      return reminders;
    });
  }

  private async insertReminder(client: Pool | PoolClient, groupId: string, orderRef: string, sessionId: string, reason: OrderReminderReason, basis: string, text: string, at: string): Promise<OrderReminder | null> {
    const r = await client.query(`INSERT INTO group_order_reminder(project_id,reminder_id,group_id,order_ref,session_id,reason,basis,text,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING *`,
      [this.projectId, orderReminderId(this.projectId, groupId, orderRef, reason, basis), groupId, orderRef, sessionId, reason, basis, text.slice(0, 500), at]);
    return r.rows[0] ? reminderOf(r.rows[0]) : null;
  }

  /** Leave a stall reminder for each open order with no progress for `stallHours`, once per progress time. */
  async remindStalled(now: string, stallHours: number, text: (order: GroupOrder) => string): Promise<OrderReminder[]> {
    const r = await this.pool.query(`${ORDER_SELECT} WHERE o.project_id=$1 AND o.state='open' AND o.last_progress_at <= $2::timestamptz - make_interval(hours => $3)
      AND NOT EXISTS (SELECT 1 FROM group_order_reminder m WHERE m.project_id=o.project_id AND m.group_id=o.group_id AND m.order_ref=o.order_ref AND m.reason='stalled' AND m.basis=o.last_progress_at)
      ORDER BY o.last_progress_at LIMIT 200`, [this.projectId, now, stallHours]);
    const saved: OrderReminder[] = [];
    for (const order of r.rows.map(orderOf)) {
      const reminder = await this.insertReminder(this.pool, order.groupId, order.orderRef, order.sessionId, "stalled", order.lastProgressAt, text(order), now);
      if (reminder) saved.push(reminder);
    }
    return saved;
  }
  /** Leave a wake reminder for each open order whose agreed reminder time has come, once per reminder time. */
  async remindDue(now: string, text: (order: GroupOrder) => string): Promise<OrderReminder[]> {
    const r = await this.pool.query(`${ORDER_SELECT} WHERE o.project_id=$1 AND o.state='open' AND o.remind_at <= $2
      AND NOT EXISTS (SELECT 1 FROM group_order_reminder m WHERE m.project_id=o.project_id AND m.group_id=o.group_id AND m.order_ref=o.order_ref AND m.reason='remind_at' AND m.basis=o.remind_at)
      ORDER BY o.remind_at LIMIT 200`, [this.projectId, now]);
    const saved: OrderReminder[] = [];
    for (const order of r.rows.map(orderOf)) {
      const reminder = await this.insertReminder(this.pool, order.groupId, order.orderRef, order.sessionId, "remind_at", order.remindAt!, text(order), now);
      if (reminder) saved.push(reminder);
    }
    return saved;
  }
  /** Wake reminders not yet posted or refused. */
  async remindersAwaitingPost(limit = 50): Promise<OrderReminder[]> {
    const r = await this.pool.query(`SELECT * FROM group_order_reminder WHERE project_id=$1 AND reason='remind_at' AND message_id IS NULL AND refusal IS NULL
      ORDER BY created_at, reminder_id LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(reminderOf);
  }
  async markReminderPost(id: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void> {
    if ("messageId" in result)
      await this.pool.query(`UPDATE group_order_reminder SET message_id=$3, delivered_at=$4 WHERE project_id=$1 AND reminder_id=$2 AND message_id IS NULL AND refusal IS NULL`,
        [this.projectId, id, result.messageId, result.at]);
    else
      await this.pool.query(`UPDATE group_order_reminder SET refusal=$3 WHERE project_id=$1 AND reminder_id=$2 AND message_id IS NULL AND refusal IS NULL`,
        [this.projectId, id, result.refusal.slice(0, 500)]);
  }
  /**
   * Take the context reminders of one group for the Turn about to start: they are marked delivered as they are taken, so each reaches one Turn.
   * Reminders of an order closed meanwhile are delivered without being shown.
   */
  async takeContextReminders(groupId: string, at: string, limit = 10): Promise<OrderReminder[]> {
    const r = await this.pool.query(`UPDATE group_order_reminder m SET delivered_at=$3 FROM group_order o
      WHERE m.project_id=$1 AND m.group_id=$2 AND m.reason<>'remind_at' AND m.delivered_at IS NULL
        AND o.project_id=m.project_id AND o.group_id=m.group_id AND o.order_ref=m.order_ref
        AND m.reminder_id IN (SELECT reminder_id FROM group_order_reminder WHERE project_id=$1 AND group_id=$2 AND reason<>'remind_at' AND delivered_at IS NULL ORDER BY created_at, reminder_id LIMIT $4)
      RETURNING m.*, o.state AS order_state`, [this.projectId, groupId, at, limit]);
    return r.rows.filter(row => row.order_state === "open").map(reminderOf).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.reminderId.localeCompare(b.reminderId));
  }
  async reminders(filter: { groupId?: string | undefined; orderRef?: string | undefined; since?: string | undefined; limit?: number | undefined } = {}): Promise<OrderReminder[]> {
    const r = await this.pool.query(`SELECT * FROM group_order_reminder WHERE project_id=$1 AND ($2::uuid IS NULL OR group_id=$2) AND ($3::text IS NULL OR order_ref=$3)
      AND ($4::timestamptz IS NULL OR created_at>=$4) ORDER BY created_at DESC, reminder_id LIMIT $5`,
      [this.projectId, filter.groupId ?? null, filter.orderRef ?? null, filter.since ?? null, filter.limit ?? 100]);
    return r.rows.map(reminderOf);
  }

  /**
   * Set what the platform cannot tell: the step, who the order waits on, the agreed reminder time and a note. A new order is opened, a closed
   * one reopened. Setting the step is progress. Returns null when the group is not on the roster.
   */
  async setOrder(change: OrderChange): Promise<GroupOrder | null> {
    return inTransaction(this.pool, async client => {
      const group = (await client.query(`SELECT session_id FROM message_group WHERE project_id=$1 AND group_id=$2 AND state<>'retired'`, [this.projectId, change.groupId])).rows[0];
      if (!group) return null;
      const step = change.step === undefined ? undefined : clean(change.step, 100);
      await client.query(`INSERT INTO group_order(project_id,group_id,order_ref,session_id,step,step_since,last_progress_at,state,created_at,updated_at,version)
        VALUES($1,$2,$3,$4,$5,$6,$6,'open',$6,$6,1) ON CONFLICT DO NOTHING`, [this.projectId, change.groupId, change.orderRef, group.session_id, step ?? null, change.at]);
      const row = (await client.query(`SELECT * FROM group_order WHERE project_id=$1 AND group_id=$2 AND order_ref=$3 FOR UPDATE`, [this.projectId, change.groupId, change.orderRef])).rows[0];
      const keep = <T>(value: T | undefined, current: T): T => value === undefined ? current : value;
      const nextStep = keep(step, row.step as string | null);
      const stepChanged = step !== undefined && step !== row.step;
      const remindAt = change.remindAt === undefined ? iso(row.remind_at) : change.remindAt === null ? null : new Date(change.remindAt).toISOString();
      const remindNote = remindAt === null ? null : keep(change.remindNote === undefined ? undefined : clean(change.remindNote, 300), row.remind_note as string | null);
      await client.query(`UPDATE group_order SET state='open', done_at=NULL, done_by=NULL, step=$4, step_since=CASE WHEN $5 THEN $6::timestamptz ELSE step_since END,
        last_progress_at=CASE WHEN $5 THEN GREATEST(last_progress_at,$6::timestamptz) ELSE last_progress_at END, waiting_on=$7, remind_at=$8, remind_note=$9, note=$10,
        updated_at=$6, version=version+1 WHERE project_id=$1 AND group_id=$2 AND order_ref=$3`,
        [this.projectId, change.groupId, change.orderRef, nextStep, stepChanged, change.at, keep(change.waitingOn, row.waiting_on), remindAt, remindNote,
          keep(change.note === undefined ? undefined : clean(change.note, 300), row.note)]);
      return true;
    }).then(async ok => ok ? this.order(change.groupId, change.orderRef) : null);
  }
  /** Close one order; closing it again changes nothing. */
  async doneOrder(groupId: string, orderRef: string, actorId: string, at: string): Promise<GroupOrder | null> {
    await this.pool.query(`UPDATE group_order SET state='done', done_at=$4, done_by=$5, updated_at=$4, version=version+1
      WHERE project_id=$1 AND group_id=$2 AND order_ref=$3 AND state='open'`, [this.projectId, groupId, orderRef, at, actorId]);
    return this.order(groupId, orderRef);
  }
  async order(groupId: string, orderRef: string): Promise<GroupOrder | null> {
    const r = await this.pool.query(`${ORDER_SELECT} WHERE o.project_id=$1 AND o.group_id=$2 AND o.order_ref=$3`, [this.projectId, groupId, orderRef]);
    return r.rows[0] ? orderOf(r.rows[0]) : null;
  }
  /** Orders, longest at their step first. `stuckSince` keeps the ones whose step began before that time (the daily report's 24 hours). */
  async orders(filter: { groupId?: string | undefined; state?: OrderState | undefined; stuckSince?: string | undefined; limit?: number | undefined } = {}): Promise<GroupOrder[]> {
    const r = await this.pool.query(`${ORDER_SELECT} WHERE o.project_id=$1 AND ($2::uuid IS NULL OR o.group_id=$2) AND ($3::text IS NULL OR o.state=$3)
      AND ($4::timestamptz IS NULL OR o.step_since<=$4) ORDER BY o.step_since, o.order_ref LIMIT $5`,
      [this.projectId, filter.groupId ?? null, filter.state ?? null, filter.stuckSince ?? null, filter.limit ?? 200]);
    return r.rows.map(orderOf);
  }

  /** The groups on duty (trial or active) and their assistant Sessions. */
  async dutyGroups(): Promise<DutyGroup[]> {
    const r = await this.pool.query(`SELECT group_id, session_id, label FROM message_group WHERE project_id=$1 AND state IN ('trial','active') ORDER BY label, group_id`, [this.projectId]);
    return r.rows.map(x => ({ groupId: x.group_id, sessionId: x.session_id, label: x.label }));
  }
  /** Record one group's todo list for one local day, once; the first record wins. */
  async recordDailyTodo(todo: { groupId: string; day: string; sessionId: string; openOrders: number; listed: number; text: string | null; at: string }): Promise<DailyTodo> {
    await this.pool.query(`INSERT INTO group_daily_todo(project_id,group_id,day,session_id,open_orders,listed,text,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
      [this.projectId, todo.groupId, todo.day, todo.sessionId, todo.openOrders, todo.listed, todo.text, todo.at]);
    return (await this.dailyTodo(todo.groupId, todo.day))!;
  }
  async dailyTodo(groupId: string, day: string): Promise<DailyTodo | null> {
    const r = await this.pool.query(`SELECT *, day::text AS day FROM group_daily_todo WHERE project_id=$1 AND group_id=$2 AND day=$3`, [this.projectId, groupId, day]);
    return r.rows[0] ? todoOf(r.rows[0]) : null;
  }
  /** Lists with something to send that were neither posted nor refused. */
  async dailyTodosAwaitingPost(limit = 50): Promise<DailyTodo[]> {
    const r = await this.pool.query(`SELECT *, day::text AS day FROM group_daily_todo WHERE project_id=$1 AND text IS NOT NULL AND message_id IS NULL AND refusal IS NULL
      ORDER BY created_at LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(todoOf);
  }
  async markDailyTodoPost(groupId: string, day: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void> {
    if ("messageId" in result)
      await this.pool.query(`UPDATE group_daily_todo SET message_id=$4, posted_at=$5 WHERE project_id=$1 AND group_id=$2 AND day=$3 AND message_id IS NULL AND refusal IS NULL`,
        [this.projectId, groupId, day, result.messageId, result.at]);
    else
      await this.pool.query(`UPDATE group_daily_todo SET refusal=$4 WHERE project_id=$1 AND group_id=$2 AND day=$3 AND message_id IS NULL AND refusal IS NULL`,
        [this.projectId, groupId, day, result.refusal.slice(0, 500)]);
  }
}

// ── Part 4: the send gate (§5.5) ──

export type OutboundKind = "message" | "daily_todo";
/** pass: no rule broken; blocked: stopped; would_block: a rule broken while the gate only observes, sent all the same. */
export type OutboundVerdict = "pass" | "blocked" | "would_block";
export interface GroupOutbound {
  outboundId: string; groupId: string; sessionId: string; text: string; textHash: string; kind: OutboundKind; verdict: OutboundVerdict; rules: string[];
  findings: Array<{ rule: string; message: string }>; isQuestion: boolean; withResult: boolean; seenCursor: string | null; actorId: string; createdAt: string;
  sendState: "pending" | "sent" | "failed" | null; sendDetail: string | null; sentAt: string | null; version: number;
}
export type NewOutbound = Omit<GroupOutbound, "textHash" | "sendState" | "sendDetail" | "sentAt" | "version">;
/** Where a group assistant's message goes: its Session, its business actor and the provider's conversation. */
export interface GroupTarget { groupId: string; sessionId: string; sessionActorId: string; conversationId: string; provider: string; label: string; state: string }
/** One incoming group message as a group assistant read it: its wx-cli cursor, its sender's id, its text. */
/** readAt: when the group assistant's read that returned it started; null or absent when the runtime did not say. */
/**
 * sentAt: when the message itself was written (wx-cli `message.create_time`), null when the event did not say. verified: read by a plain read
 * command whose whole output was one page (the only reads that can answer a decision request in the group).
 */
export interface IncomingGroupMessage { cursor: string; sender: string | null; text: string; readAt?: string | null; sentAt?: string | null; verified?: boolean }
/** seenAt: when the observer stored it (the Turn's end); readAt: when it was read, null when unknown. */
export interface StoredIncomingMessage extends IncomingGroupMessage { seenAt: string; readAt: string | null }
/** Without NUL and other control characters (tab and newline stay), and well formed: what PostgreSQL text accepts. */
const storable = (text: string): string => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");

export const outboundTextHash = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
/** Cursor order as wx-cli gives it: decimal numbers by value, anything else by text. */
export function cursorAfter(a: string, b: string | null): boolean {
  if (b === null) return true;
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) { const x = a.replace(/^0+(?=\d)/, ""), y = b.replace(/^0+(?=\d)/, ""); return x.length !== y.length ? x.length > y.length : x > y; }
  return a > b;
}
const outboundOf = (r: Record<string, any>): GroupOutbound => ({
  outboundId: r.outbound_id, groupId: r.group_id, sessionId: r.session_id, text: r.text, textHash: r.text_hash, kind: r.kind, verdict: r.verdict, rules: r.rules ?? [],
  findings: r.findings ?? [], isQuestion: r.is_question, withResult: r.with_result, seenCursor: r.seen_cursor ?? null, actorId: r.actor_id, createdAt: iso(r.created_at)!,
  sendState: r.send_state ?? null, sendDetail: r.send_detail ?? null, sentAt: iso(r.sent_at), version: Number(r.version),
});

/** One message of a group's assistant that holds a word, as stored. `place`: where the next page goes on. */
export type OutboundHolding = Pick<GroupOutbound, "outboundId" | "groupId" | "sessionId" | "kind" | "verdict" | "sendState" | "text" | "createdAt"> &
  { groupLabel: string | null; turnId: string | null; place: string };

export class PgGroupOutbound {
  constructor(private readonly pool: Pool, private readonly projectId: string) {}

  async target(groupId: string): Promise<GroupTarget | null> {
    const r = await this.pool.query(`SELECT g.group_id, g.session_id, g.conversation_id, g.provider, g.label, g.state, s.actor_id FROM message_group g
      JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id WHERE g.project_id=$1 AND g.group_id=$2`, [this.projectId, groupId]);
    const x = r.rows[0];
    return x ? { groupId: x.group_id, sessionId: x.session_id, sessionActorId: x.actor_id, conversationId: x.conversation_id, provider: x.provider, label: x.label, state: x.state } : null;
  }
  /**
   * Move the group's seen cursor to the newest message (an older cursor changes nothing); with `keepText` (a group the configuration lists) also
   * store each message once (the first reading wins, except that a plain read verifies one first seen otherwise) with when it was read, cleaned of control characters so that one odd message cannot lose
   * the others.
   */
  async recordIncoming(groupId: string, messages: readonly IncomingGroupMessage[], at: string, options: { keepText?: boolean } = {}): Promise<void> {
    const kept = messages.map(m => ({ ...m, cursor: storable(m.cursor) })).filter(m => m.cursor.length >= 1 && m.cursor.length <= 200);
    const newest = kept.map(m => m.cursor).reduce<string | null>((best, cursor) => cursorAfter(cursor, best) ? cursor : best, null);
    if (newest === null) return;
    await inTransaction(this.pool, async client => {
      if (options.keepText) for (const m of kept) {
        const sender = m.sender ? storable(m.sender) : null;
        const readAt = m.readAt && Number.isFinite(Date.parse(m.readAt)) ? new Date(Date.parse(m.readAt)).toISOString() : null;
        const sentAt = m.sentAt && Number.isFinite(Date.parse(m.sentAt)) ? new Date(Date.parse(m.sentAt)).toISOString() : null;
        // The first reading wins, except that a plain read verifies a message first seen by another read: its words replace those (群里作答).
        await client.query(`INSERT INTO group_incoming_message(project_id,group_id,cursor,sender,text,seen_at,read_at,sent_at,verified) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (project_id,group_id,cursor) DO UPDATE SET sender=EXCLUDED.sender, text=EXCLUDED.text, sent_at=EXCLUDED.sent_at, verified=true
          WHERE NOT group_incoming_message.verified AND EXCLUDED.verified`,
          [this.projectId, groupId, m.cursor, sender && sender.length <= 200 ? sender : null, Array.from(storable(m.text)).slice(0, 1000).join(""), at, readAt, sentAt, m.verified === true]);
      }
      await client.query(`INSERT INTO group_incoming_seen(project_id,group_id,last_cursor,seen_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [this.projectId, groupId, newest, at]);
      const row = (await client.query(`SELECT last_cursor FROM group_incoming_seen WHERE project_id=$1 AND group_id=$2 FOR UPDATE`, [this.projectId, groupId])).rows[0];
      if (row && cursorAfter(newest, row.last_cursor))
        await client.query(`UPDATE group_incoming_seen SET last_cursor=$3, seen_at=$4 WHERE project_id=$1 AND group_id=$2`, [this.projectId, groupId, newest, at]);
    });
  }
  /** Incoming messages of one group seen since a time, newest first. */
  async incomingSince(groupId: string, since: string, limit = 500): Promise<StoredIncomingMessage[]> {
    const r = await this.pool.query(`SELECT cursor, sender, text, seen_at, read_at FROM group_incoming_message WHERE project_id=$1 AND group_id=$2 AND seen_at>=$3
      ORDER BY seen_at DESC, cursor DESC LIMIT $4`, [this.projectId, groupId, since, limit]);
    return r.rows.map(x => ({ cursor: x.cursor, sender: x.sender, text: x.text, seenAt: iso(x.seen_at)!, readAt: iso(x.read_at) }));
  }
  /**
   * Delete the stored incoming messages seen before `before` of every project not in `keep`: what a harness that was turned off, removed or made
   * invalid had stored is still cleared. Returns how many.
   */
  static async pruneLeftoverIncoming(pool: Pool, before: string, keep: readonly string[]): Promise<number> {
    return (await pool.query(`DELETE FROM group_incoming_message WHERE seen_at<$1 AND NOT (project_id = ANY($2::uuid[]))`, [before, [...keep]])).rowCount ?? 0;
  }
  /** Delete the project's stored incoming messages seen before `before`; returns how many. */
  async pruneIncoming(before: string): Promise<number> {
    return (await this.pool.query(`DELETE FROM group_incoming_message WHERE project_id=$1 AND seen_at<$2`, [this.projectId, before])).rowCount ?? 0;
  }
  async lastIncoming(groupId: string): Promise<string | null> {
    return (await this.pool.query(`SELECT last_cursor FROM group_incoming_seen WHERE project_id=$1 AND group_id=$2`, [this.projectId, groupId])).rows[0]?.last_cursor ?? null;
  }
  /**
   * Messages of one group that were actually sent (passed or let through while observing, and the send command succeeded), newest first;
   * `questions` keeps the questions only. A message whose send failed or is still pending is not history: sending it again is not a repeat.
   */
  async passed(groupId: string, filter: { since?: string | undefined; questions?: boolean | undefined; limit?: number | undefined } = {}): Promise<GroupOutbound[]> {
    const r = await this.pool.query(`SELECT * FROM group_outbound WHERE project_id=$1 AND group_id=$2 AND verdict IN ('pass','would_block') AND send_state='sent'
      AND ($3::timestamptz IS NULL OR created_at>=$3)
      AND ($4::boolean IS NOT TRUE OR is_question) ORDER BY created_at DESC, outbound_id LIMIT $5`,
      [this.projectId, groupId, filter.since ?? null, filter.questions ?? null, filter.limit ?? 3]);
    return r.rows.map(outboundOf);
  }
  /** Whether the harness gave this group a todo list with text since `since`. */
  async hadDailyTodo(groupId: string, since: string): Promise<boolean> {
    return (await this.pool.query(`SELECT 1 FROM group_daily_todo WHERE project_id=$1 AND group_id=$2 AND text IS NOT NULL AND created_at>=$3 LIMIT 1`, [this.projectId, groupId, since])).rowCount! > 0;
  }
  /** Save one judged message; the same id again returns the saved one unchanged (the caller compares the text hash). */
  async save(input: NewOutbound): Promise<GroupOutbound> {
    await this.pool.query(`INSERT INTO group_outbound(project_id,outbound_id,group_id,session_id,text,text_hash,kind,verdict,rules,findings,is_question,with_result,seen_cursor,
        actor_id,created_at,send_state,version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,1) ON CONFLICT DO NOTHING`,
      [this.projectId, input.outboundId, input.groupId, input.sessionId, input.text, outboundTextHash(input.text), input.kind, input.verdict, input.rules, JSON.stringify(input.findings),
        input.isQuestion, input.withResult, input.seenCursor, input.actorId, input.createdAt, input.verdict === "blocked" ? null : "pending"]);
    return (await this.outbound(input.outboundId))!;
  }
  async outbound(id: string): Promise<GroupOutbound | null> {
    const r = await this.pool.query(`SELECT * FROM group_outbound WHERE project_id=$1 AND outbound_id=$2`, [this.projectId, id]);
    return r.rows[0] ? outboundOf(r.rows[0]) : null;
  }
  /** Write the send result of a message let through, once; a later different result is ignored and the saved one returned. */
  async markSent(id: string, result: { sent: boolean; detail: string | null; at: string }): Promise<GroupOutbound | null> {
    await this.pool.query(`UPDATE group_outbound SET send_state=$3, send_detail=$4, sent_at=$5, version=version+1 WHERE project_id=$1 AND outbound_id=$2 AND send_state='pending'`,
      [this.projectId, id, result.sent ? "sent" : "failed", result.detail?.slice(0, 500) ?? null, result.at]);
    return this.outbound(id);
  }
  /** The Sessions, each with the group, that sent or tried to send anything in a time: a reader is asked about them before a word of theirs is read. */
  async senders(filter: { groupId?: string | undefined; since: string; until: string }): Promise<Array<{ groupId: string; sessionId: string }>> {
    const r = await this.pool.query(`SELECT DISTINCT group_id, session_id FROM group_outbound WHERE project_id=$1 AND ($2::uuid IS NULL OR group_id=$2) AND created_at>=$3 AND created_at<$4
      ORDER BY group_id, session_id`, [this.projectId, filter.groupId ?? null, filter.since, filter.until]);
    return r.rows.map(x => ({ groupId: x.group_id, sessionId: x.session_id }));
  }
  /**
   * What these Sessions sent, or tried to, with `word` in it as written (no pattern, either case), newest first, after `place`. As stored: nothing is covered,
   * so the caller masks it before anybody sees it.
   */
  async holding(filter: { word: string; sessionIds: readonly string[]; groupId?: string | undefined; since: string; until: string; place?: string | undefined; limit: number }): Promise<OutboundHolding[]> {
    const [at, id] = filter.place?.split("|") ?? [];
    // The page is picked first: the group and the Turn are looked up for it alone, not for all that hold the word.
    const r = await this.pool.query(`WITH x AS MATERIALIZED (SELECT * FROM group_outbound
        WHERE project_id=$1 AND session_id=ANY($2::uuid[]) AND ($3::uuid IS NULL OR group_id=$3) AND created_at>=$4 AND created_at<$5
          AND strpos(lower(text),lower($6))>0 AND ($7::timestamptz IS NULL OR (created_at,outbound_id)<($7,$8::uuid))
        ORDER BY created_at DESC, outbound_id DESC LIMIT $9)
      SELECT x.outbound_id, x.group_id, x.session_id, x.text, x.kind, x.verdict, x.send_state, x.created_at, x.created_at::text || '|' || x.outbound_id AS place, g.label, t.turn_id
      FROM x
      LEFT JOIN message_group g ON g.project_id=x.project_id AND g.group_id=x.group_id
      LEFT JOIN LATERAL (SELECT o.turn_id FROM group_turn_observation o WHERE o.project_id=x.project_id AND o.session_id=x.session_id
          AND o.turn_started_at<=x.created_at AND o.turn_settled_at>=x.created_at ORDER BY o.turn_settled_at, o.turn_id LIMIT 1) t ON true
      ORDER BY x.created_at DESC, x.outbound_id DESC`,
      [this.projectId, filter.sessionIds, filter.groupId ?? null, filter.since, filter.until, filter.word, at ?? null, id ?? null, filter.limit]);
    return r.rows.map(x => ({ outboundId: x.outbound_id, groupId: x.group_id, groupLabel: x.label ?? null, sessionId: x.session_id, turnId: x.turn_id ?? null, createdAt: iso(x.created_at)!,
      kind: x.kind, verdict: x.verdict, sendState: x.send_state ?? null, text: x.text, place: x.place }));
  }
  /** The numbers these Sessions have on record as orders, open and done. */
  async orderRefs(sessionIds: readonly string[]): Promise<string[]> {
    return (await this.pool.query(`SELECT DISTINCT order_ref FROM group_order WHERE project_id=$1 AND session_id=ANY($2::uuid[])`, [this.projectId, sessionIds])).rows.map(x => x.order_ref);
  }
  async list(filter: { groupId?: string | undefined; verdict?: OutboundVerdict | undefined; since?: string | undefined; limit?: number | undefined } = {}): Promise<GroupOutbound[]> {
    const r = await this.pool.query(`SELECT * FROM group_outbound WHERE project_id=$1 AND ($2::uuid IS NULL OR group_id=$2) AND ($3::text IS NULL OR verdict=$3)
      AND ($4::timestamptz IS NULL OR created_at>=$4) ORDER BY created_at DESC, outbound_id LIMIT $5`,
      [this.projectId, filter.groupId ?? null, filter.verdict ?? null, filter.since ?? null, filter.limit ?? 100]);
    return r.rows.map(outboundOf);
  }
}

// ── Part 5: the per-turn ledger (§5.6) ──

/** One observed Turn's ledger. Counts from the Turn's own items are null for Turns observed before the ledger existed. */
export interface LedgerTurn {
  groupId: string; groupLabel: string | null; sessionId: string; turnId: string; startedAt: string; settledAt: string; readState: "read" | "unreadable";
  /**
   * Gate messages judged while the Turn ran: sent (passed, or would_block while the gate only observes), of those carrying a result, blocked,
   * would have been blocked (sent all the same while observing), let through and not sent (the send failed), and let through with no result
   * (`sendUnknown`: still sending, or its end never seen; it may be in the group).
   */
  sentThroughGate: number; withResult: number; blocked: number; wouldBlock: number; notSent: number; sendUnknown: number;
  bypassSends: number | null; sent: number | null; takeovers: number; platformWrites: number | null; platformRejections: number;
}
/** One group's ledger for one local day. Gate messages count by the day they were judged, takeovers by the day they were seen. */
export interface LedgerDay {
  groupId: string; groupLabel: string | null; day: string; turns: number; unreadableTurns: number;
  sentThroughGate: number; withResult: number; blocked: number; wouldBlock: number; notSent: number; sendUnknown: number; bypassSends: number; sent: number;
  takeovers: number; platformWrites: number; platformRejections: number;
}
const n = (value: unknown): number => Number(value ?? 0);
const nullable = (value: unknown): number | null => value === null || value === undefined ? null : Number(value);

export class PgGroupLedger {
  constructor(private readonly pool: Pool, private readonly projectId: string) {}

  /** Observed Turns, newest first, with what the gate and the takeovers add to each. */
  async turns(filter: { groupId?: string | undefined; sessionId?: string | undefined; since: string; until: string; limit?: number | undefined }): Promise<LedgerTurn[]> {
    const r = await this.pool.query(`SELECT o.*, g.label,
        (SELECT count(*) FROM group_takeover k WHERE k.project_id=o.project_id AND k.session_id=o.session_id AND k.turn_id=o.turn_id) AS takeovers,
        b.sent_through_gate, b.with_result, b.blocked, b.would_block, b.not_sent, b.send_unknown
      FROM group_turn_observation o
      LEFT JOIN message_group g ON g.project_id=o.project_id AND g.group_id=o.group_id
      LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE verdict IN ('pass','would_block') AND send_state='sent') AS sent_through_gate,
          count(*) FILTER (WHERE verdict IN ('pass','would_block') AND send_state='sent' AND with_result) AS with_result,
          count(*) FILTER (WHERE verdict='blocked') AS blocked, count(*) FILTER (WHERE verdict='would_block') AS would_block,
          count(*) FILTER (WHERE verdict IN ('pass','would_block') AND send_state='failed') AS not_sent,
          count(*) FILTER (WHERE verdict IN ('pass','would_block') AND send_state='pending') AS send_unknown
        FROM group_outbound x WHERE x.project_id=o.project_id AND x.session_id=o.session_id AND x.created_at>=o.turn_started_at AND x.created_at<=o.turn_settled_at) b ON true
      WHERE o.project_id=$1 AND ($2::uuid IS NULL OR o.group_id=$2) AND ($3::uuid IS NULL OR o.session_id=$3) AND o.turn_settled_at>=$4 AND o.turn_settled_at<$5
      ORDER BY o.turn_settled_at DESC, o.turn_id LIMIT $6`,
      [this.projectId, filter.groupId ?? null, filter.sessionId ?? null, filter.since, filter.until, filter.limit ?? 200]);
    return r.rows.map(x => {
      const bypass = nullable(x.bypass_sends);
      return { groupId: x.group_id, groupLabel: x.label ?? null, sessionId: x.session_id, turnId: x.turn_id, startedAt: iso(x.turn_started_at)!, settledAt: iso(x.turn_settled_at)!,
        readState: x.read_state, sentThroughGate: n(x.sent_through_gate), withResult: n(x.with_result), blocked: n(x.blocked), wouldBlock: n(x.would_block), notSent: n(x.not_sent),
        sendUnknown: n(x.send_unknown), bypassSends: bypass,
        sent: bypass === null ? null : n(x.sent_through_gate) + bypass, takeovers: n(x.takeovers), platformWrites: nullable(x.platform_writes), platformRejections: n(x.platform_rejections) };
    });
  }

  /** Per group and local day in `timeZone` (an IANA zone the caller has checked), oldest day first. */
  async days(filter: { groupId?: string | undefined; since: string; until: string; timeZone: string }): Promise<LedgerDay[]> {
    const r = await this.pool.query(`WITH facts AS (
        SELECT group_id, (turn_settled_at AT TIME ZONE $5)::date AS day, 1 AS turns, (read_state='unreadable')::int AS unreadable, 0 AS sent_through_gate, 0 AS with_result,
          0 AS blocked, 0 AS would_block, 0 AS not_sent, 0 AS send_unknown, COALESCE(bypass_sends,0) AS bypass_sends, 0 AS takeovers, COALESCE(platform_writes,0) AS platform_writes, platform_rejections
        FROM group_turn_observation WHERE project_id=$1 AND turn_settled_at>=$3 AND turn_settled_at<$4
        UNION ALL
        SELECT group_id, (created_at AT TIME ZONE $5)::date, 0, 0, (verdict IN ('pass','would_block') AND send_state='sent')::int, (verdict IN ('pass','would_block') AND send_state='sent' AND with_result)::int,
          (verdict='blocked')::int, (verdict='would_block')::int, (verdict IN ('pass','would_block') AND send_state='failed')::int,
          (verdict IN ('pass','would_block') AND send_state='pending')::int, 0, 0, 0, 0
        FROM group_outbound WHERE project_id=$1 AND created_at>=$3 AND created_at<$4
        UNION ALL
        SELECT group_id, (observed_at AT TIME ZONE $5)::date, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0
        FROM group_takeover WHERE project_id=$1 AND observed_at>=$3 AND observed_at<$4)
      SELECT f.group_id, g.label, f.day::text AS day, sum(turns) AS turns, sum(unreadable) AS unreadable, sum(sent_through_gate) AS sent_through_gate, sum(with_result) AS with_result,
        sum(blocked) AS blocked, sum(would_block) AS would_block, sum(not_sent) AS not_sent, sum(send_unknown) AS send_unknown, sum(bypass_sends) AS bypass_sends, sum(takeovers) AS takeovers, sum(platform_writes) AS platform_writes,
        sum(platform_rejections) AS platform_rejections
      FROM facts f LEFT JOIN message_group g ON g.project_id=$1 AND g.group_id=f.group_id
      WHERE ($2::uuid IS NULL OR f.group_id=$2) GROUP BY f.group_id, g.label, f.day ORDER BY f.day, g.label, f.group_id`,
      [this.projectId, filter.groupId ?? null, filter.since, filter.until, filter.timeZone]);
    return r.rows.map(x => ({ groupId: x.group_id, groupLabel: x.label ?? null, day: x.day, turns: n(x.turns), unreadableTurns: n(x.unreadable),
      sentThroughGate: n(x.sent_through_gate), withResult: n(x.with_result), blocked: n(x.blocked), wouldBlock: n(x.would_block), notSent: n(x.not_sent), sendUnknown: n(x.send_unknown), bypassSends: n(x.bypass_sends),
      sent: n(x.sent_through_gate) + n(x.bypass_sends), takeovers: n(x.takeovers), platformWrites: n(x.platform_writes), platformRejections: n(x.platform_rejections) }));
  }

  /** The newest observed Turn of one Session that sent around the gate, if it is the newest observed Turn at all. */
  async lastBypass(sessionId: string): Promise<{ turnId: string; bypassSends: number; settledAt: string } | null> {
    const x = (await this.pool.query(`SELECT turn_id, bypass_sends, turn_settled_at FROM group_turn_observation WHERE project_id=$1 AND session_id=$2
      ORDER BY turn_settled_at DESC, turn_id DESC LIMIT 1`, [this.projectId, sessionId])).rows[0];
    return x && Number(x.bypass_sends) > 0 ? { turnId: x.turn_id, bypassSends: Number(x.bypass_sends), settledAt: iso(x.turn_settled_at)! } : null;
  }
}
