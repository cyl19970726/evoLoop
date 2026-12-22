// 群助手 harness storage (docs/architecture/group-assistant-harness.md). The coordinator's turn observer is the only writer of observations and
// problem-card occurrences; the defect-Task step is the only writer of a card's Task fields. Every write is keyed so that a repeated round or a
// restart changes nothing a second time.
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

const iso = (value: unknown): string | null => value instanceof Date ? value.toISOString() : typeof value === "string" ? new Date(value).toISOString() : null;

/** A settled Turn of a group assistant that has no observation yet. */
export interface UnobservedGroupTurn {
  groupId: string; sessionId: string; turnId: string; messageId: string; startedAt: string; settledAt: string;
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
   * Only Turns opened by an ordinary message are here; that is how the doorbell wakes a group assistant.
   */
  async unobservedTurns(lookbackHours: number, limit = 20): Promise<UnobservedGroupTurn[]> {
    const r = await this.pool.query(`SELECT g.group_id, p.session_id, p.native_turn_id, p.message_id, p.started_at, p.updated_at
      FROM session_message_processing p
      JOIN message_group g ON g.project_id=p.project_id AND g.session_id=p.session_id AND g.state IN ('trial','active')
      WHERE p.project_id=$1 AND p.state IN ('completed','failed') AND p.native_turn_id IS NOT NULL
        AND p.updated_at > now() - make_interval(hours => $2::int)
        AND NOT EXISTS (SELECT 1 FROM group_turn_observation o WHERE o.project_id=p.project_id AND o.session_id=p.session_id AND o.turn_id=p.native_turn_id)
      ORDER BY p.updated_at, p.native_turn_id LIMIT $3`, [this.projectId, lookbackHours, limit]);
    return r.rows.map(x => ({ groupId: x.group_id, sessionId: x.session_id, turnId: x.native_turn_id, messageId: x.message_id,
      startedAt: iso(x.started_at)!, settledAt: iso(x.updated_at)! }));
  }

  /**
   * Save one Turn's observation and its rejections in one transaction. Returns false when the Turn was already observed (nothing is written).
   * Each new occurrence counts on the current card of its code; the card reaching its threshold turns to `task_pending` with its Task id fixed.
   * A card whose Task is done or cancelled is superseded by the next generation, which starts counting from this occurrence.
   */
  async recordObservation(observation: TurnObservation, threshold: number): Promise<boolean> {
    const { turn } = observation;
    return inTransaction(this.pool, async client => {
      const inserted = await client.query(`INSERT INTO group_turn_observation(project_id,session_id,turn_id,group_id,message_id,turn_started_at,turn_settled_at,
          read_state,item_count,platform_results,platform_rejections,observed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
        [this.projectId, turn.sessionId, turn.turnId, turn.groupId, turn.messageId, turn.startedAt, turn.settledAt, observation.readState,
          observation.itemCount, observation.platformResults, observation.rejections.length, observation.observedAt]);
      if (!inserted.rowCount) return false;
      const seen = new Set<string>();
      for (const rejection of observation.rejections) {
        // One Turn, one code, one order: one occurrence. A retry loop inside a Turn is not a second time.
        const key = JSON.stringify([rejection.code, rejection.orderRef]);
        if (seen.has(key)) continue;
        seen.add(key);
        await this.countOccurrence(client, turn, rejection, threshold, observation.observedAt);
      }
      return true;
    });
  }

  private async countOccurrence(client: PoolClient, turn: UnobservedGroupTurn, rejection: PlatformRejection, threshold: number, at: string): Promise<void> {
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
        state=CASE WHEN c.state='counting' AND c.occurrences+1>=c.threshold THEN 'task_pending' ELSE c.state END,
        task_id=CASE WHEN c.state='counting' AND c.occurrences+1>=c.threshold THEN $5::uuid ELSE c.task_id END,
        version=c.version+1, updated_at=$4
      WHERE c.project_id=$1 AND c.error_code=$2 AND c.generation=$3`, [this.projectId, rejection.code, generation, at, taskId]);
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
  async takeovers(filter: { groupId?: string | undefined; sessionId?: string | undefined; state?: "open" | "answered" | undefined; since?: string | undefined; limit?: number | undefined } = {}): Promise<Takeover[]> {
    const r = await this.pool.query(`${TAKEOVER_SELECT} WHERE t.project_id=$1 AND ($2::uuid IS NULL OR t.group_id=$2) AND ($3::uuid IS NULL OR t.session_id=$3)
      AND ($4::text IS NULL OR t.state=$4) AND ($5::timestamptz IS NULL OR t.observed_at>=$5) ORDER BY t.observed_at DESC, t.takeover_id LIMIT $6`,
      [this.projectId, filter.groupId ?? null, filter.sessionId ?? null, filter.state ?? null, filter.since ?? null, filter.limit ?? 100]);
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
