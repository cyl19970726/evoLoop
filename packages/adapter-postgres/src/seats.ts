import { teamSessionSql } from "./own-sessions.js";
import { sessionHeldSql } from "./held-sessions.js";
import { isAssignmentNoticeSql } from "./assignment-notices.js";
import { attachedMedia, attachMedia, carryMedia, mediaOf, type MediaRow } from "./chat-media.js";
import { readSessionStop, readUnsettledTurn } from "./session-recovery.js";
import type { DirectInputState } from "@evoloop/contracts/direct-input";
import { randomUUID } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { DomainError } from "@evoloop/contracts/ports";
import type { SeatLeftReason, SeatMediaKept, SeatMessageRecord, SeatRecord, SeatSessionChange, SeatTenureRecord, SeatTransaction, SeatTransfer,
  SeatWorkItem } from "@evoloop/contracts/seats";
import type { SessionMediaRecord } from "@evoloop/contracts/session-media";
import { readTeam, type Team } from "@evoloop/contracts/team-spec";

const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
const seat = (r: QueryResultRow): SeatRecord => ({ projectId: r.project_id, seatId: r.seat_id, roleId: r.role_id, name: r.name,
  currentSeq: r.current_seq, currentSessionId: r.current_session_id, operationId: r.operation_id, createdReason: r.create_reason, createdBy: r.created_by,
  createdAt: iso(r.created_at), ...(r.kind === "own" ? { kind: "own" as const } : {}) });
const tenure = (r: QueryResultRow): SeatTenureRecord => ({ seatId: r.seat_id, seq: r.seq, sessionId: r.session_id,
  startedAt: iso(r.started_at), by: r.actor_id, reason: r.reason, source: r.source, teamVersion: r.team_version,
  operationId: r.operation_id, transfers: r.transfers, missingGrants: r.missing_grants, againAt: r.again_at ? iso(r.again_at) : null,
  freeFrom: r.seq === 1 && r.since ? iso(r.since) : null });
const message = (r: QueryResultRow): SeatMessageRecord => ({ projectId: r.project_id, seatId: r.seat_id, messageId: r.message_id,
  operationId: r.operation_id, senderActorId: r.sender_actor_id, senderOrigin: r.sender_origin, content: r.content,
  context: r.context_task_id ? { taskId: r.context_task_id, taskRevisionId: r.context_task_revision_id } : null,
  state: r.state, delivery: r.delivery, sessionId: r.session_id, sessionMessageId: r.session_message_id, held: r.held,
  waitCode: r.wait_code, whenBusy: r.when_busy, orderedAt: iso(r.ordered_at), version: r.version, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) });

const publicMedia = ({ storageKey: _file, thumbKey: _thumb, contentHash: _hash, ...record }: MediaRow): SessionMediaRecord => record;

/** Records that point at one exact message; such a message stays where it is when a seat changes its main Session. */
const SYSTEM_TRACKED = ["connector_message_link", "decision_request_delivery", "delivery_acceptance_queue",
  "delivery_acceptance_retired_reservation", "group_daily_todo", "group_order_reminder", "group_turn_observation",
  "leader_notice_packet", "leader_notice_packet_attempt", "leader_recipient_alert_delivery", "leader_result_notice",
  "role_session_notice", "session_attention_delivery", "session_line_entry", "session_message_review_nomination",
  "task_acceptance_relay"].map(table => `EXISTS(SELECT 1 FROM ${table} t WHERE t.project_id=m.project_id AND t.message_id=m.message_id)`).join(" OR ");

export class PgSeats implements SeatTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async list() {
    const r = await this.client.query("SELECT * FROM agent_seat WHERE project_id=$1 ORDER BY name,seat_id", [this.projectId]);
    return r.rows.map(seat);
  }
  async get(seatId: string) {
    const r = await this.client.query("SELECT * FROM agent_seat WHERE project_id=$1 AND seat_id=$2", [this.projectId, seatId]);
    return r.rows[0] ? seat(r.rows[0]) : null;
  }
  async byOperation(operationId: string) {
    const r = await this.client.query("SELECT * FROM agent_seat WHERE project_id=$1 AND operation_id=$2", [this.projectId, operationId]);
    return r.rows[0] ? seat(r.rows[0]) : null;
  }
  async tenures(seatId: string, beforeSeq: number | null, limit: number) {
    // `since`: where a tenure's stretch of its Session begins. A later one starts when it was taken; a first one takes the Session's
    // earlier history, except what it held as another seat's, so it begins when the Session last left one (null: never held).
    const r = await this.client.query(`WITH held AS (
        SELECT h.seat_id,h.seq,h.session_id,h.started_at,n.started_at AS ended_at FROM agent_seat_tenure h
          LEFT JOIN agent_seat_tenure n ON n.project_id=h.project_id AND n.seat_id=h.seat_id AND n.seq=h.seq+1
         WHERE h.project_id=$1 AND h.session_id IN (SELECT session_id FROM agent_seat_tenure WHERE project_id=$1 AND seat_id=$2)
      ), stretch AS (
        SELECT h.seat_id,h.seq,h.session_id,h.started_at,CASE WHEN h.seq>1 THEN h.started_at ELSE
            (SELECT max(least(coalesce(o.ended_at,h.started_at),h.started_at)) FROM held o
              WHERE o.session_id=h.session_id AND o.seat_id<>h.seat_id AND o.started_at<h.started_at) END AS since
          FROM held h
      )
      SELECT t.*,(SELECT s.since FROM stretch s WHERE s.seat_id=t.seat_id AND s.seq=t.seq) AS since,
          (SELECT min(s.since) FROM stretch s WHERE s.session_id=t.session_id AND s.started_at>t.started_at) AS again_at
        FROM agent_seat_tenure t WHERE t.project_id=$1 AND t.seat_id=$2 AND ($3::integer IS NULL OR t.seq<$3)
        ORDER BY t.seq DESC LIMIT $4`, [this.projectId, seatId, beforeSeq, limit]);
    return r.rows.map(tenure);
  }
  async tenureByOperation(operationId: string) {
    const r = await this.client.query("SELECT * FROM agent_seat_tenure WHERE project_id=$1 AND operation_id=$2 ORDER BY seq DESC LIMIT 1",
      [this.projectId, operationId]);
    return r.rows[0] ? tenure(r.rows[0]) : null;
  }
  async unprocessed(sessionId: string) {
    const r = await this.client.query(`SELECT m.message_id,m.state,m.superseded_at,
        EXISTS(SELECT 1 FROM session_direct_input d WHERE d.project_id=m.project_id AND d.from_message_id=m.message_id AND d.state<>'rejected') AS interjecting,
        -- An assignment notice is known by its message's operation id: moving it would change that id, so it stays too.
        (${SYSTEM_TRACKED} OR ${isAssignmentNoticeSql("m")}) AS tracked
      FROM session_message m WHERE m.project_id=$1 AND m.target_kind='owned' AND m.session_id=$2 AND m.state IN ('queued','processing','unknown')
      ORDER BY m.created_at,m.message_id`, [this.projectId, sessionId]);
    return r.rows.map(row => ({ messageId: row.message_id as string, leftReason: (row.state !== "queued" ? "IN_PROGRESS" :
      row.superseded_at ? "SUPERSEDED" : row.interjecting ? "INTERJECTING" : row.tracked ? "SYSTEM_OWNED" : null) as SeatLeftReason | null }));
  }
  async message(messageId: string) {
    const r = await this.client.query("SELECT * FROM agent_seat_message WHERE project_id=$1 AND message_id=$2", [this.projectId, messageId]);
    return r.rows[0] ? message(r.rows[0]) : null;
  }
  async messageByOperation(operationId: string) {
    const r = await this.client.query("SELECT * FROM agent_seat_message WHERE project_id=$1 AND operation_id=$2", [this.projectId, operationId]);
    return r.rows[0] ? message(r.rows[0]) : null;
  }
  async heldMessages(seatId: string | null) {
    const r = await this.client.query(`SELECT * FROM agent_seat_message WHERE project_id=$1 AND state='held' AND ($2::uuid IS NULL OR seat_id=$2)
      ORDER BY seat_id,ordered_at,position`, [this.projectId, seatId]);
    return r.rows.map(message);
  }
  async attachments(wordsId: string): Promise<SessionMediaRecord[]> {
    return ((await attachedMedia(this.client, this.projectId, [wordsId])).get(wordsId) ?? []).map(publicMedia);
  }
  async media(sessionId: string, mediaIds: string[]): Promise<SessionMediaRecord[]> {
    // A sweep that is taking one of them is waited for, so that it is seen as gone here.
    const r = await this.client.query(`SELECT * FROM session_media WHERE project_id=$1 AND session_id=$2 AND media_id=ANY($3::uuid[])
      ORDER BY created_at,media_id FOR SHARE`, [this.projectId, sessionId, mediaIds]);
    return r.rows.map(row => publicMedia(mediaOf(row)));
  }
  async keepMedia(sessionId: string, media: readonly SeatMediaKept[]) {
    for (const item of media) await this.client.query(`INSERT INTO session_media (project_id,media_id,session_id,origin,kind,state,name,media_type,byte_size,width,height,
        content_hash,storage_key,thumb_key,thumb_byte_size,source_key,actor_id,created_at)
      VALUES ($1,$2::uuid,$3,'upload',$4,'stored',$5,$6,$7,$8,$9,$10,$11,$12,$13,$2::uuid::text,$14,$15) ON CONFLICT DO NOTHING`,
      [this.projectId, item.id, sessionId, item.kind, item.name, item.mediaType, item.byteSize, item.width, item.height, item.contentHash, item.storageKey, item.thumbKey,
        item.thumbByteSize, item.actorId, item.createdAt]);
  }
  async attach(wordsId: string, mediaIds: string[]) { await attachMedia(this.client, this.projectId, wordsId, mediaIds); }
  async carryAttachments(fromId: string, toId: string, sessionId: string) { await carryMedia(this.client, this.projectId, fromId, toId, sessionId); }
  async interjection(sessionId: string, inputId: string) {
    // A refused steer has a message under its own ID exactly when its words were queued instead (see PgDirectInputs).
    const { rows: [row] } = await this.client.query(`SELECT d.state, d.state='rejected' AND EXISTS(SELECT 1 FROM session_message m
        WHERE m.project_id=d.project_id AND m.message_id=d.input_id) AS queued
      FROM session_direct_input d WHERE d.project_id=$1 AND d.session_id=$2 AND d.input_id=$3`, [this.projectId, sessionId, inputId]);
    return row ? { state: row.state as DirectInputState, queued: row.queued as boolean } : null;
  }
  async interjectedAt(sessionId: string, turnIds: string[]) {
    const { rows } = await this.client.query(`SELECT d.actual_turn_id AS turn_id,max(d.created_at) AS at FROM agent_seat_message s
        JOIN session_direct_input d ON d.project_id=s.project_id AND d.session_id=s.session_id AND d.input_id=s.session_message_id
      WHERE s.project_id=$1 AND s.session_id=$2 AND s.state='sent' AND s.delivery='interjected' AND d.state='accepted'
        AND d.actual_turn_id=ANY($3::text[]) GROUP BY d.actual_turn_id`, [this.projectId, sessionId, turnIds]);
    return new Map(rows.map(r => [r.turn_id as string, (r.at as Date).toISOString()]));
  }
  async unconfirmedInterjections(seatId: string | null) {
    const r = await this.client.query(`SELECT s.* FROM agent_seat_message s JOIN session_direct_input d
        ON d.project_id=s.project_id AND d.session_id=s.session_id AND d.input_id=s.session_message_id
      WHERE s.project_id=$1 AND s.state='sent' AND s.delivery='interjected' AND d.state<>'accepted' AND ($2::uuid IS NULL OR s.seat_id=$2)
      ORDER BY s.seat_id,s.ordered_at,s.position`, [this.projectId, seatId]);
    return r.rows.map(message);
  }
  async work(sessionId: string, from: string | null, to: string | null, before: string | null, limit: number) {
    const [beforeAt, beforeId] = before ? before.split("|") : [null, null];
    const r = await this.client.query(`SELECT w.*,t.title,t.state AS task_state FROM (
        SELECT 'run' AS kind,run_id AS id,native_turn_id AS turn_id,task_id,task_revision_id,state,created_at AS at
          FROM runtime_run WHERE project_id=$1 AND session_id=$2
        UNION ALL
        SELECT 'message',m.message_id,p.native_turn_id,m.context_task_id,m.context_task_revision_id,m.state,m.created_at
          FROM session_message m LEFT JOIN session_message_processing p ON p.project_id=m.project_id AND p.message_id=m.message_id
          WHERE m.project_id=$1 AND m.target_kind='owned' AND m.session_id=$2 AND m.context_task_id IS NOT NULL AND m.state<>'cancelled'
      ) w JOIN task t ON t.project_id=$1 AND t.task_id=w.task_id
      WHERE ($3::timestamptz IS NULL OR w.at>=$3) AND ($4::timestamptz IS NULL OR w.at<$4)
        AND ($5::timestamptz IS NULL OR (w.at,w.id)<($5::timestamptz,$6::uuid))
      ORDER BY w.at DESC,w.id DESC LIMIT $7`, [this.projectId, sessionId, from, to, beforeAt, beforeId, limit]);
    return r.rows.map((row): SeatWorkItem => ({ kind: row.kind, id: row.id, turnId: row.turn_id, taskId: row.task_id,
      taskRevisionId: row.task_revision_id, taskTitle: row.title, taskState: row.task_state, state: row.state, at: iso(row.at) }));
  }
  async teamHistory() {
    const r = await this.client.query("SELECT version,spec,actor_id,reason,at FROM team_revision WHERE project_id=$1 ORDER BY version", [this.projectId]);
    return r.rows.map(row => ({ version: row.version as number, ...readTeam(row.spec),
      actorId: row.actor_id as string, reason: row.reason as string, at: iso(row.at) }));
  }
  async liveSessions() {
    const r = await this.client.query(`SELECT session_id,role_id,state FROM runtime_session WHERE project_id=$1 AND state<>'closed'
      AND ${teamSessionSql("runtime_session.project_id", "runtime_session.session_id")} ORDER BY session_id`, [this.projectId]);
    return r.rows.map(row => ({ sessionId: row.session_id as string, roleId: row.role_id as string, state: row.state as string }));
  }
  unsettled(sessionId: string) {
    return readUnsettledTurn(this.client, this.projectId, sessionId);
  }
  async retrying(sessionId: string) {
    const r = await this.client.query(`SELECT blocked_reason,retry_at FROM session_message WHERE project_id=$1 AND session_id=$2
      AND state='queued' AND retry_at IS NOT NULL ORDER BY created_at,message_id LIMIT 1`, [this.projectId, sessionId]);
    return r.rows[0] ? { blockedReason: r.rows[0].blocked_reason as string | null, retryAt: iso(r.rows[0].retry_at) } : null;
  }
  async otherProvider(sessionId: string) {
    const r = await this.client.query(`SELECT EXISTS(SELECT 1 FROM runtime_session here JOIN runtime_session other
        ON other.project_id=here.project_id AND other.role_id=here.role_id AND other.runtime_provider<>here.runtime_provider
      WHERE here.project_id=$1 AND here.session_id=$2 AND other.state='ready'
        AND NOT ${sessionHeldSql("other")}
        AND NOT EXISTS(SELECT 1 FROM session_recovery_gate g WHERE g.project_id=other.project_id AND g.session_id=other.session_id
          AND g.phase<>'open')
        AND NOT EXISTS(SELECT 1 FROM agent_seat a WHERE a.project_id=other.project_id AND a.current_session_id=other.session_id)) AS found`,
      [this.projectId, sessionId]);
    return r.rows[0].found as boolean;
  }
  stop(sessionId: string, readOnly = false) {
    return readSessionStop(this.client, this.projectId, sessionId, undefined, readOnly);
  }
  async running(sessionId: string) {
    const r = await this.client.query(`SELECT EXISTS(SELECT 1 FROM session_message_processing WHERE project_id=$1 AND session_id=$2 AND state='running')
      OR EXISTS(SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2 AND state='running') AS running`,
      [this.projectId, sessionId]);
    return r.rows[0].running as boolean;
  }
  async busy(sessionId: string) {
    const r = await this.client.query(`SELECT EXISTS(SELECT 1 FROM session_message_processing WHERE project_id=$1 AND session_id=$2
        AND state IN ('dispatching','running','unknown'))
      OR EXISTS(SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2 AND state IN ('dispatching','running','unknown')) AS busy`,
      [this.projectId, sessionId]);
    return r.rows[0].busy as boolean;
  }
  private scope(projectId: string) { if (projectId !== this.projectId) throw new DomainError("PROJECT_SCOPE", "seat belongs to another project"); }
  async insert(v: SeatRecord) {
    this.scope(v.projectId);
    await this.client.query(`INSERT INTO agent_seat(project_id,seat_id,role_id,name,current_seq,current_session_id,operation_id,create_reason,created_by,created_at)
      VALUES($1,$2,$3,$4,0,NULL,$5,$6,$7,$8)`, [v.projectId, v.seatId, v.roleId, v.name, v.operationId, v.createdReason, v.createdBy, v.createdAt]);
  }
  async changeSession(change: SeatSessionChange): Promise<SeatTransfer[]> {
    const current = await this.get(change.seatId);
    if (!current) throw new DomainError("NOT_FOUND", "找不到这个席位。");
    const previous = (await this.tenures(change.seatId, null, 1))[0];
    const transfers: SeatTransfer[] = [];
    if (previous && previous.sessionId !== change.sessionId) for (const item of await this.unprocessed(previous.sessionId)) {
      if (item.leftReason) { transfers.push({ fromMessageId: item.messageId, toMessageId: null, leftReason: item.leftReason }); continue; }
      transfers.push({ fromMessageId: item.messageId, toMessageId: await this.move(change, item.messageId), leftReason: null });
    }
    // Words still kept here take theirs to the new Session too, under a new ID: the one they were saved with goes on naming what the
    // request named, so a repeat of it is still that request.
    for (const item of (await this.client.query(`SELECT message_id,coalesce(session_message_id,message_id) AS words_id FROM agent_seat_message w
        WHERE project_id=$1 AND seat_id=$2 AND state='held' AND EXISTS(SELECT 1 FROM direct_input_attachment a JOIN session_media m
          ON m.project_id=a.project_id AND m.media_id=a.media_id WHERE a.project_id=w.project_id AND a.input_id=coalesce(w.session_message_id,w.message_id)
            AND m.session_id<>$3)`, [this.projectId, change.seatId, change.sessionId])).rows) {
      const next = randomUUID();
      await this.carryAttachments(item.words_id, next, change.sessionId);
      await this.client.query(`UPDATE agent_seat_message SET session_message_id=$3,version=version+1,updated_at=GREATEST(updated_at,$4)
        WHERE project_id=$1 AND message_id=$2`, [this.projectId, item.message_id, next, change.at]);
    }
    await this.appendTenure(change, current.currentSeq + 1, transfers, true);
    return transfers;
  }
  async appendHistory(change: SeatSessionChange, main: boolean) {
    const current = await this.get(change.seatId);
    if (!current) throw new DomainError("NOT_FOUND", "找不到这个席位。");
    await this.appendTenure(change, current.currentSeq + 1, [], main);
  }
  private async appendTenure(change: SeatSessionChange, seq: number, transfers: SeatTransfer[], main: boolean) {
    await this.client.query(`INSERT INTO agent_seat_tenure(project_id,seat_id,seq,session_id,started_at,actor_id,reason,source,team_version,
        operation_id,transfers,missing_grants) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb)`,
      [this.projectId, change.seatId, seq, change.sessionId, change.at, change.actorId, change.reason, change.source, change.teamVersion,
        change.operationId, JSON.stringify(transfers), JSON.stringify(change.missingGrants)]);
    // An old tenure of a history import never claims the Session: another seat may hold it now.
    await this.client.query("UPDATE agent_seat SET current_seq=$3,current_session_id=$4 WHERE project_id=$1 AND seat_id=$2",
      [this.projectId, change.seatId, seq, main ? change.sessionId : null]);
  }
  /** Withdraws one queued message from the predecessor and keeps its words, in their place, for the seat. Returns the new message's ID. */
  private async move(change: SeatSessionChange, messageId: string): Promise<string> {
    const next = randomUUID();
    const { rows: [old] } = await this.client.query(`UPDATE session_message SET state='cancelled',version=version+1,updated_at=GREATEST(updated_at,$3),
        blocked_reason='已转到接手的会话。' WHERE project_id=$1 AND message_id=$2 AND state='queued'
      RETURNING sender_actor_id,sender_origin,content,context_task_id,context_task_revision_id,created_at`, [this.projectId, messageId, change.at]);
    if (!old) throw new DomainError("VERSION_CONFLICT", "message changed while the seat was changing its Session");
    await this.carryAttachments(messageId, next, change.sessionId);
    // The same words keep one row however often they move.
    const updated = await this.client.query(`UPDATE agent_seat_message SET state='held',delivery=NULL,session_id=NULL,session_message_id=$3,
        held=NULL,held_code=NULL,wait_code=NULL,version=version+1,updated_at=GREATEST(updated_at,$4)
      WHERE project_id=$1 AND (session_message_id=$2 OR message_id=$2) AND seat_id=$5`, [this.projectId, messageId, next, change.at, change.seatId]);
    if (!updated.rowCount) await this.client.query(`INSERT INTO agent_seat_message(project_id,seat_id,message_id,operation_id,sender_actor_id,
        sender_origin,content,context_task_id,context_task_revision_id,when_busy,state,session_message_id,ordered_at,version,created_at,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'queue','held',$10,$11,1,$11,$12)`,
      [this.projectId, change.seatId, messageId, randomUUID(), old.sender_actor_id, old.sender_origin, old.content, old.context_task_id,
        old.context_task_revision_id, next, old.created_at, change.at]);
    return next;
  }
  async insertMessage(v: SeatMessageRecord) {
    this.scope(v.projectId);
    await this.client.query(`INSERT INTO agent_seat_message(project_id,seat_id,message_id,operation_id,sender_actor_id,sender_origin,content,
        context_task_id,context_task_revision_id,state,delivery,session_id,session_message_id,held_code,held,wait_code,ordered_at,version,
        created_at,updated_at,when_busy) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21)`,
      [v.projectId, v.seatId, v.messageId, v.operationId, v.senderActorId, v.senderOrigin, v.content, v.context?.taskId ?? null,
        v.context?.taskRevisionId ?? null, v.state, v.delivery, v.sessionId, v.sessionMessageId, v.held?.code ?? null,
        v.held ? JSON.stringify(v.held) : null, v.waitCode, v.orderedAt, v.version, v.createdAt, v.updatedAt, v.whenBusy]);
  }
  async updateMessage(v: SeatMessageRecord, expectedVersion: number) {
    this.scope(v.projectId);
    const r = await this.client.query(`UPDATE agent_seat_message SET state=$3,delivery=$4,session_id=$5,session_message_id=$6,held_code=$7,
        held=$8::jsonb,wait_code=$9,version=$10,updated_at=GREATEST(updated_at,$11) WHERE project_id=$1 AND message_id=$2 AND version=$12`,
      [v.projectId, v.messageId, v.state, v.delivery, v.sessionId, v.sessionMessageId, v.held?.code ?? null,
        v.held ? JSON.stringify(v.held) : null, v.waitCode, v.version, v.updatedAt, expectedVersion]);
    if (!r.rowCount) throw new DomainError("VERSION_CONFLICT", "seat message changed");
  }
  async followTeam(input: { spec: Team; version: number; actorId: string; at: string; operationId: string; reason: string }) {
    const notices: string[] = [];
    // team.yml moves team seats only, whatever it calls its members.
    const seats = (await this.list()).filter(value => !value.kind);
    let changes = input.spec.members.flatMap(member => {
      const found = seats.find(value => value.name === member.name);
      if (!found || !member.sessionId || found.currentSessionId === member.sessionId) return [];
      if (found.roleId !== member.roleId) {
        notices.push(`席位 ${found.name} 登记在另一个职责上，没有跟着换会话。`);
        return [];
      }
      return [{ seat: found, sessionId: member.sessionId }];
    });
    // One seat that cannot follow is left as it was; everything is redone without it, so the others still do.
    for (;;) {
      // A Session may only be taken from a seat that is itself changing.
      for (;;) {
        const changing = new Set(changes.map(value => value.seat.seatId));
        const blocked = changes.find(change => seats.some(other => other.currentSessionId === change.sessionId && !changing.has(other.seatId)));
        if (!blocked) break;
        notices.push(`席位 ${blocked.seat.name} 没有跟着换会话：目标会话仍是另一个席位的主会话。`);
        changes = changes.filter(value => value !== blocked);
      }
      const moved: string[] = [];
      let failed: typeof changes[number] | undefined;
      await this.client.query("SAVEPOINT seat_follow");
      try {
        for (const change of changes) await this.client.query("UPDATE agent_seat SET current_session_id=NULL WHERE project_id=$1 AND seat_id=$2",
          [this.projectId, change.seat.seatId]);
        for (const change of changes) {
          failed = change;
          const transfers = await this.changeSession({ seatId: change.seat.seatId, sessionId: change.sessionId, at: input.at, actorId: input.actorId,
            reason: input.reason, source: "team", teamVersion: input.version, operationId: input.operationId, missingGrants: [] });
          const left = transfers.filter(value => value.leftReason).length;
          if (left) moved.push(`席位 ${change.seat.name} 换了会话；有 ${left} 条消息留在原会话。`);
        }
        await this.client.query("RELEASE SAVEPOINT seat_follow");
        return [...notices, ...moved];
      } catch (error) {
        await this.client.query("ROLLBACK TO SAVEPOINT seat_follow");
        await this.client.query("RELEASE SAVEPOINT seat_follow");
        if (!failed) throw error;
        const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
        console.warn(`Seat ${failed.seat.seatId} did not follow the team: ${why}`);
        notices.push(`席位 ${failed.seat.name} 没有跟着换会话：${why}`);
        const dropped = failed;
        changes = changes.filter(value => value !== dropped);
      }
    }
  }
}

/**
 * The team seat whose current main Session this is, with the Session's runtime state and working directory; null when none is (never an own
 * seat's). For the preview tunnel: asked when a connection is opened and again every 30 seconds.
 */
export async function seatMainSession(pool: { query(sql: string, values: unknown[]): Promise<{ rows: QueryResultRow[] }> }, projectId: string, sessionId: string):
  Promise<{ seatId: string; state: string; cwd: string } | null> {
  const r = await pool.query(`SELECT a.seat_id,s.state,s.cwd FROM agent_seat a
      JOIN runtime_session s ON s.project_id=a.project_id AND s.session_id=a.current_session_id
    WHERE a.project_id=$1 AND a.current_session_id=$2 AND a.kind='team'`, [projectId, sessionId]);
  const row = r.rows[0];
  return row ? { seatId: row.seat_id as string, state: row.state as string, cwd: row.cwd as string } : null;
}

/** Projects with words still waiting for a seat: what the delivery pump looks at. */
export async function heldSeatProjects(pool: { query(sql: string): Promise<{ rows: QueryResultRow[] }> }): Promise<string[]> {
  // Held words, and interjections that were refused before the seat could write that down.
  const r = await pool.query(`SELECT project_id FROM agent_seat_message WHERE state='held'
    UNION SELECT s.project_id FROM agent_seat_message s JOIN session_direct_input d
      ON d.project_id=s.project_id AND d.session_id=s.session_id AND d.input_id=s.session_message_id
    WHERE s.state='sent' AND s.delivery='interjected' AND d.state='rejected'`);
  return r.rows.map(row => row.project_id as string);
}
