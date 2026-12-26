import { dispatchableOrdinaryMessage } from "./session-dispatch-order.js";
import type { PoolClient, QueryResultRow } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import type { RunDispatch } from "@evoloop/contracts/session-timeline";
import type { SessionLine, SessionLineEntry, SessionLineEvent, SessionLineTransaction } from "@evoloop/contracts/session-line";

type Row = QueryResultRow;
const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
const lineOf = (r: Row): SessionLine => ({ projectId: r.project_id, sessionId: r.session_id, controllerActorId: r.controller_actor_id,
  version: r.version, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) });
const entryOf = (r: Row): SessionLineEntry => ({ projectId: r.project_id, id: r.entry_id, sessionId: r.session_id, taskId: r.task_id,
  pinnedActorId: r.pinned_actor_id ?? null, position: Number(r.position), state: r.state, step: r.step, attempt: r.attempt, stepTry: r.step_try, assignOperationId: r.assign_operation_id,
  startOperationId: r.start_operation_id, reassignOperationId: r.reassign_operation_id, reserveOperationId: r.reserve_operation_id, messageId: r.message_id,
  suspendReason: r.suspend_reason, withdrawnReason: r.withdrawn_reason, source: r.source, sourceActorId: r.source_actor_id,
  reworkObservationId: r.rework_observation_id ?? null, reworkDeliveryId: r.rework_delivery_id ?? null,
  ...(r.rework_live_use_id && { reworkLiveUseId: r.rework_live_use_id }),
  scheduleId: r.schedule_id, releaseRule: r.release_rule, runId: r.run_id, runEndedAt: r.run_ended_at ? iso(r.run_ended_at) : null, version: r.version,
  appendedAt: iso(r.appended_at), updatedAt: iso(r.updated_at) });
const eventOf = (r: Row): SessionLineEvent => ({ projectId: r.project_id, seq: Number(r.event_seq), sessionId: r.session_id,
  entryId: r.entry_id, taskId: r.task_id, kind: r.kind, detail: r.detail, actorId: r.actor_id, at: iso(r.at) });

/** How the lines took these Runs in, by run id. One read shared by the timeline origin and the agent page's latest Run. */
export async function readRunDispatches(client: PoolClient, projectId: string, runIds: string[]): Promise<Map<string, RunDispatch>> {
  const found = new Map<string, RunDispatch>();
  const r = await client.query(`SELECT e.run_id, e.source, e.source_actor_id, e.schedule_id, e.rework_observation_id, e.rework_delivery_id,
      l.controller_actor_id,
      (SELECT rev.task_template->>'title' FROM schedule_definition d JOIN schedule_revision rev
         ON rev.project_id=d.project_id AND rev.schedule_id=d.schedule_id AND rev.revision_id=d.current_revision_id
       WHERE d.project_id=e.project_id AND d.schedule_id=e.schedule_id) AS schedule_title
    FROM session_line_entry e JOIN session_line l ON l.project_id=e.project_id AND l.session_id=e.session_id
    WHERE e.project_id=$1 AND e.run_id = ANY($2::uuid[])`, [projectId, runIds]);
  for (const row of r.rows) found.set(row.run_id, { source: row.source, actorId: row.source_actor_id, viaController: row.source_actor_id === row.controller_actor_id,
    scheduleId: row.schedule_id ?? null, scheduleTitle: row.schedule_title ?? null,
    reworkObservationId: row.rework_observation_id ?? null, reworkDeliveryId: row.rework_delivery_id ?? null });
  return found;
}

export class PgSessionLine implements SessionLineTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async getSessionLine(sessionId: string): Promise<SessionLine | null> {
    const r = await this.client.query("SELECT * FROM session_line WHERE project_id=$1 AND session_id=$2", [this.projectId, sessionId]);
    return r.rows[0] ? lineOf(r.rows[0]) : null;
  }
  async sessionHasLiveRun(sessionId: string): Promise<boolean> {
    return !!(await this.client.query(`SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2
      AND state IN ('requested','dispatching','running','unknown') LIMIT 1`, [this.projectId, sessionId])).rowCount;
  }
  async hasOlderQueuedMessage(sessionId: string, before: string): Promise<boolean> {
    return !!(await this.client.query(`SELECT 1 FROM session_message m WHERE m.project_id=$1 AND m.session_id=$2
      AND ${dispatchableOrdinaryMessage} AND m.created_at<$3 LIMIT 1`,
    [this.projectId, sessionId, before])).rowCount;
  }
  async sessionPausedMs(sessionId: string, from: string, until: string): Promise<number> {
    // The two may overlap; time covered twice counts once.
    const { rows: [row] } = await this.client.query(`SELECT COALESCE(sum(extract(epoch FROM upper(t.span)-lower(t.span))),0)*1000 AS ms FROM (
        SELECT unnest(range_agg(tstzrange(GREATEST(p.began,$3::timestamptz),LEAST(p.ended,$4::timestamptz)))) AS span FROM (
          SELECT h.opened_at AS began,COALESCE(h.released_at,'infinity') AS ended FROM runtime_provider_hold h
            JOIN runtime_session s ON s.project_id=h.project_id AND s.runtime_provider=h.provider WHERE s.project_id=$1 AND s.session_id=$2
          UNION ALL SELECT d.at,COALESCE(d.next_at,'infinity') FROM (SELECT action,at,lead(at) OVER (ORDER BY version) AS next_at FROM instance_drain_event) d WHERE d.action='start'
        ) p WHERE p.began<$4::timestamptz AND p.ended>$3::timestamptz) t`, [this.projectId, sessionId, from, until]);
    return Number(row.ms);
  }
  async listSessionLines(): Promise<SessionLine[]> {
    return (await this.client.query("SELECT * FROM session_line WHERE project_id=$1 ORDER BY session_id", [this.projectId])).rows.map(lineOf);
  }
  async listSessionLineEntries(sessionId: string, includeEnded = false): Promise<SessionLineEntry[]> {
    const r = await this.client.query(`SELECT * FROM session_line_entry WHERE project_id=$1 AND session_id=$2
      AND ($3::boolean OR state NOT IN ('started','withdrawn')) ORDER BY position,entry_id`, [this.projectId, sessionId, includeEnded]);
    return r.rows.map(entryOf);
  }
  async listUnfinishedSessionLineEntries(sessionId: string): Promise<SessionLineEntry[]> {
    const r = await this.client.query(`SELECT * FROM session_line_entry WHERE project_id=$1 AND session_id=$2
      AND (state IN ('queued','suspended','starting') OR (state='started' AND run_ended_at IS NULL AND run_id IS NOT NULL))
      ORDER BY position,entry_id`, [this.projectId, sessionId]);
    return r.rows.map(entryOf);
  }
  async getSessionLineEntry(entryId: string): Promise<SessionLineEntry | null> {
    const r = await this.client.query("SELECT * FROM session_line_entry WHERE project_id=$1 AND entry_id=$2", [this.projectId, entryId]);
    return r.rows[0] ? entryOf(r.rows[0]) : null;
  }
  async getLiveSessionLineEntryForTask(taskId: string): Promise<SessionLineEntry | null> {
    if (!await this.hasLineTable()) return null;
    const r = await this.client.query(`SELECT * FROM session_line_entry WHERE project_id=$1 AND task_id=$2
      AND state IN ('queued','suspended','starting')`, [this.projectId, taskId]);
    return r.rows[0] ? entryOf(r.rows[0]) : null;
  }
  async isWithdrawnEntryRequest(sessionId: string, taskId: string, messageId: string): Promise<boolean> {
    if (!await this.hasLineTable()) return false;
    // The entry names only its last request; an earlier attempt's is in its events, read only when there was more than one attempt.
    return !!(await this.client.query(`SELECT 1 FROM session_line_entry e
      WHERE e.project_id=$1 AND e.session_id=$2 AND e.task_id=$3 AND e.state='withdrawn' AND (e.message_id=$4::uuid
        OR (e.attempt>1 AND EXISTS (SELECT 1 FROM session_line_event v WHERE v.project_id=e.project_id AND v.session_id=e.session_id
          AND v.entry_id=e.entry_id AND v.kind='entry.confirmationRequested' AND v.detail->>'messageId'=$4::uuid::text))) LIMIT 1`,
    [this.projectId, sessionId, taskId, messageId])).rowCount;
  }
  async listRunDispatches(runIds: string[]): Promise<Map<string, RunDispatch>> {
    return runIds.length && await this.hasLineTable() ? readRunDispatches(this.client, this.projectId, runIds) : new Map();
  }
  async listSessionLineEvents(afterSeq: number, limit: number, sessionId?: string): Promise<SessionLineEvent[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new RangeError("event limit must be 1..500");
    const r = await this.client.query(`SELECT * FROM session_line_event WHERE project_id=$1 AND event_seq>$2
      AND ($3::uuid IS NULL OR session_id=$3) ORDER BY event_seq LIMIT $4`, [this.projectId, afterSeq, sessionId ?? null, limit]);
    return r.rows.map(eventOf);
  }
  async insertSessionLine(value: SessionLine): Promise<void> {
    await this.client.query(`INSERT INTO session_line(project_id,session_id,controller_actor_id,version,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6)`, [this.projectId, value.sessionId, value.controllerActorId, value.version, value.createdAt, value.updatedAt]);
  }
  async touchSessionLine(sessionId: string, expectedVersion: number, at: string): Promise<void> {
    const r = await this.client.query(`UPDATE session_line SET version=version+1,updated_at=$4 WHERE project_id=$1 AND session_id=$2 AND version=$3`,
      [this.projectId, sessionId, expectedVersion, at]);
    if (!r.rowCount) throw new DomainError("VERSION_CONFLICT", "Session line changed");
  }
  async insertSessionLineEntry(value: Omit<SessionLineEntry, "position">): Promise<SessionLineEntry> {
    const r = await this.client.query(`INSERT INTO session_line_entry(project_id,entry_id,session_id,task_id,position,state,step,attempt,
      suspend_reason,withdrawn_reason,source,source_actor_id,rework_observation_id,rework_delivery_id,schedule_id,release_rule,run_id,version,appended_at,updated_at,pinned_actor_id,rework_live_use_id)
      VALUES($1,$2,$3,$4,(SELECT COALESCE(max(position),0)+1 FROM session_line_entry WHERE project_id=$1 AND session_id=$3),
      $5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
    [this.projectId, value.id, value.sessionId, value.taskId, value.state, value.step, value.attempt, value.suspendReason,
      value.withdrawnReason, value.source, value.sourceActorId, value.reworkObservationId, value.reworkDeliveryId,
      value.scheduleId, value.releaseRule, value.runId, value.version,
      value.appendedAt, value.updatedAt, value.pinnedActorId ?? null, value.reworkLiveUseId ?? null]).catch((error: { code?: string; constraint?: string }) => {
      if (error.code === "23505" && error.constraint === "session_line_entry_rework_delivery")
        throw new DomainError("TASK_REWORK_ALREADY_CREATED", "This Delivery already has its one internal rework entry");
      if (error.code === "23505" && error.constraint === "session_line_entry_task_live")
        throw new DomainError("TASK_ALREADY_QUEUED", "This Task is already waiting in a Session line");
      throw error;
    });
    return entryOf(r.rows[0]!);
  }
  async updateSessionLineEntry(value: SessionLineEntry, expectedVersion: number): Promise<void> {
    const r = await this.client.query(`UPDATE session_line_entry SET state=$4,step=$5,attempt=$6,assign_operation_id=$7,start_operation_id=$8,
      reserve_operation_id=$9,message_id=$10,suspend_reason=$11,withdrawn_reason=$12,run_id=$13,version=$14,updated_at=$15,reassign_operation_id=$16,
      step_try=$17,run_ended_at=$18,rework_observation_id=$19,rework_delivery_id=$20
      WHERE project_id=$1 AND entry_id=$2 AND version=$3`, [this.projectId, value.id, expectedVersion, value.state, value.step,
      value.attempt, value.assignOperationId, value.startOperationId, value.reserveOperationId, value.messageId, value.suspendReason,
      value.withdrawnReason, value.runId, value.version, value.updatedAt, value.reassignOperationId, value.stepTry, value.runEndedAt,
      value.reworkObservationId, value.reworkDeliveryId]);
    if (!r.rowCount) throw new DomainError("VERSION_CONFLICT", "Session line entry changed");
  }
  async swapSessionLineEntry(entryId: string, direction: "forward" | "back", at: string): Promise<boolean> {
    const own = (await this.client.query("SELECT session_id,position FROM session_line_entry WHERE project_id=$1 AND entry_id=$2 FOR UPDATE",
      [this.projectId, entryId])).rows[0];
    if (!own) return false;
    const neighbour = (await this.client.query(`SELECT entry_id,position FROM session_line_entry WHERE project_id=$1 AND session_id=$2
      AND state IN ('queued','suspended') AND ${direction === "forward" ? "position<$3 ORDER BY position DESC" : "position>$3 ORDER BY position ASC"} LIMIT 1 FOR UPDATE`,
    [this.projectId, own.session_id, own.position])).rows[0];
    if (!neighbour) return false;
    await this.client.query(`UPDATE session_line_entry SET position=CASE entry_id WHEN $2 THEN $4::bigint WHEN $3 THEN $5::bigint END,
      version=version+1,updated_at=$6 WHERE project_id=$1 AND entry_id IN ($2,$3)`,
    [this.projectId, entryId, neighbour.entry_id, neighbour.position, own.position, at]);
    return true;
  }
  async appendSessionLineEvent(value: Omit<SessionLineEvent, "seq">): Promise<void> {
    await this.client.query(`INSERT INTO session_line_event(project_id,session_id,entry_id,task_id,kind,detail,actor_id,at)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`, [this.projectId, value.sessionId, value.entryId, value.taskId, value.kind,
      JSON.stringify(value.detail), value.actorId, value.at]);
  }
  private lineTable: boolean | null = null;
  /** The upgrade tests replay commands against schemas that predate migration 087; no line can exist there. One transaction runs one
   *  command, so the catalog lookup is made once per instance. */
  private async hasLineTable(): Promise<boolean> {
    this.lineTable ??= !!(await this.client.query("SELECT to_regclass('session_line_entry') AS t")).rows[0]?.t;
    return this.lineTable;
  }
  async assertNotQueuedInLine(taskId: string, operationId: string): Promise<void> {
    const entry = await this.getLiveSessionLineEntryForTask(taskId);
    if (!entry) return;
    // An exemption is valid only at the step that owns the operation.
    const own = entry.state === "starting" && (
      (entry.step === "assign" && operationId === entry.assignOperationId) ||
      (entry.step === "start" && [entry.startOperationId, entry.reassignOperationId, entry.reserveOperationId].includes(operationId)));
    if (!own) throw new DomainError("QUEUED_IN_SESSION_LINE", "This Task waits in a Session line; remove it from the line before arranging it another way");
    // Starting the Task needs the Session's confirmation of exactly the revision the Task has now.
    if (operationId === entry.startOperationId) {
      const confirmed = await this.client.query(`SELECT 1 FROM task t JOIN task_session_assignment a ON a.project_id=t.project_id AND a.task_id=t.task_id
        JOIN task_assignment_confirmation c ON c.project_id=a.project_id AND c.task_id=a.task_id AND c.assignment_version=a.version
        WHERE t.project_id=$1 AND t.task_id=$2 AND a.state='accepted' AND c.verdict='confirm' AND c.expected_revision_id=t.current_revision_id`,
      [this.projectId, taskId]);
      if (!confirmed.rowCount) throw new DomainError("LINE_CONFIRMATION_STALE", "The Session's confirmation does not match the Task's current revision; confirm again");
    }
  }
}
