// 群里作答 storage (docs/product/decisions-and-authority.md): a group message pointed at as the answer to a decision request, settled from the
// group's own records in one transaction. The recorder gives only the message; the sender, the words and the request come from here.
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { DecisionAnswerRelay, DecisionGroupAnswer, GroupAnswerEvidence } from "@evoloop/contracts/decision-requests";
import { matchGroupAnswer, type GroupAnswerCandidate, type PendingClarification } from "@evoloop/core/group-answer";
import { stableUuid } from "./group-harness.js";

/** A sender the group's registration binds to an evoLoop identity: the exact sender id the group's records keep, never a display name. */
export interface GroupSpeakerBinding { senderId: string; actorId: string; label: string }
export interface GroupAnswerSettleContext {
  now: string;
  /** The group's registered senders that carry an identity (the private groupHarness configuration). */
  speakers: readonly GroupSpeakerBinding[];
  /** The decision subjects the identity holds now; a request is answered only for one of the subjects it was addressed to. */
  subjectsFor(actorId: string): readonly string[];
}
/** A submission not settled within this long is refused: the message never reached the group's records. */
export const GROUP_ANSWER_WAIT_HOURS = 24;
/** How many times one message may be pointed at again after MESSAGE_NOT_VERIFIED: the day it waits is not renewed for ever. */
export const GROUP_ANSWER_MAX_ATTEMPTS = 5;
/** A 是指哪一条 question not answered within this long lapses; the next unclear answer asks again. */
export const GROUP_QUESTION_HOURS = 24;

const iso = (v: unknown): string | null => v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
export const groupAnswerClaimId = (projectId: string, groupId: string, evidence: GroupAnswerEvidence): string =>
  stableUuid("evoloop-group-answer", projectId, groupId.toLowerCase(), evidence.kind, evidence.kind === "incoming" ? evidence.cursor : evidence.outboundId.toLowerCase());

const claimOf = (r: QueryResultRow): DecisionGroupAnswer => ({
  claimId: r.claim_id, groupId: r.group_id,
  evidence: r.evidence_kind === "incoming" ? { kind: "incoming", cursor: r.evidence_ref } : { kind: "outbound", outboundId: r.evidence_ref },
  requestRef: r.request_ref, submittedBy: r.submitted_by, submittedAt: iso(r.submitted_at)!, state: r.state,
  speaker: r.speaker_actor_id, speakerLabel: r.speaker_label, messageAt: iso(r.message_at), requestId: r.request_id, answer: r.answer,
  candidates: r.candidates ?? [], answerText: r.answer_text, question: r.question, askedIn: r.asked_in, resolvedBy: r.resolved_by,
  refusal: r.refusal_code ? { code: r.refusal_code, message: r.refusal_message ?? "" } : null, settledAt: iso(r.settled_at),
  notice: { needed: r.notice_needed, messageId: r.notice_message_id, at: iso(r.noticed_at), refusal: r.notice_refusal }, attempt: Number(r.attempts ?? 1), waitingFor: r.state === 'waiting' ? r.waiting_for ?? 'message' : null, version: Number(r.version),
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

/** The words, the sender and the time of the message, from the group's records; null while it is not there yet. */
type Message = { text: string; speaker: string; label: string | null; at: string | null } | { refuse: string; message: string } | { unverified: true } | null;
/** How far back a message sent to the group counts as the group having been shown a request's short id. */
export const GROUP_SHOWN_DAYS = 14;
/**
 * The only request category a group answer settles: `routine` (普通事项). The group's records come from the group assistant's own read commands,
 * not from a source independent of it, so money (`spend`), words in the user's name (`outbound`), what cannot be undone (`irreversible`) and a
 * request marked with no category at all (it may be any of them)
 * stay with the answerer's own answer in evoLoop (workbench or CLI); an unmarked request is never taken as allowed. The plan to add a group
 * (its approval request) likewise.
 */
export const GROUP_ANSWERABLE_CATEGORIES = ["routine"] as const;
const answerableInGroup = (request: QueryResultRow): boolean => !request.group_add && (GROUP_ANSWERABLE_CATEGORIES as readonly string[]).includes(request.category);

export class PgDecisionGroupAnswers {
  constructor(private readonly pool: Pool, private readonly projectId: string) {}

  /**
   * Save the submission; the same message again returns the row already there (with what it became), whoever points at it. One exception: a
   * submission refused because its message was not yet read by a plain read starts over as waiting (one more attempt), so that after a plain
   * re-read the same message can be pointed at again; nobody has to answer twice.
   */
  async submit(input: { groupId: string; evidence: GroupAnswerEvidence; requestRef: string | null; submittedBy: string; at: string }): Promise<{ claim: DecisionGroupAnswer; created: boolean; retried?: boolean }> {
    const claimId = groupAnswerClaimId(this.projectId, input.groupId, input.evidence);
    const ref = input.evidence.kind === "incoming" ? input.evidence.cursor : input.evidence.outboundId.toLowerCase();
    const inserted = await this.pool.query(`INSERT INTO decision_group_answer(project_id,claim_id,group_id,evidence_kind,evidence_ref,request_ref,submitted_by,submitted_at,state,version)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'waiting',1) ON CONFLICT DO NOTHING`,
    [this.projectId, claimId, input.groupId, input.evidence.kind, ref, input.requestRef, input.submittedBy, input.at]);
    if ((inserted.rowCount ?? 0) > 0) return { claim: (await this.claim(claimId))!, created: true };
    const retried = await this.pool.query(`UPDATE decision_group_answer SET state='waiting', attempts=attempts+1, request_ref=$3, submitted_by=$4, submitted_at=$5,
        speaker_actor_id=NULL, speaker_label=NULL, message_at=NULL, refusal_code=NULL, refusal_message=NULL, settled_at=NULL,
        notice_needed=false, notice_message_id=NULL, noticed_at=NULL, notice_refusal=NULL, waiting_for=NULL, version=version+1
      WHERE project_id=$1 AND claim_id=$2 AND state='refused' AND refusal_code='MESSAGE_NOT_VERIFIED' AND attempts<$6`,
    [this.projectId, claimId, input.requestRef, input.submittedBy, input.at, GROUP_ANSWER_MAX_ATTEMPTS]);
    return { claim: (await this.claim(claimId))!, created: false, ...((retried.rowCount ?? 0) > 0 ? { retried: true } : {}) };
  }
  async claim(claimId: string): Promise<DecisionGroupAnswer | null> {
    const r = await this.pool.query("SELECT * FROM decision_group_answer WHERE project_id=$1 AND claim_id=$2", [this.projectId, claimId]);
    return r.rows[0] ? claimOf(r.rows[0]) : null;
  }
  async list(filter: { groupId?: string | undefined; state?: DecisionGroupAnswer["state"] | undefined; since?: string | undefined; limit?: number | undefined } = {}): Promise<DecisionGroupAnswer[]> {
    const r = await this.pool.query(`SELECT * FROM decision_group_answer WHERE project_id=$1 AND ($2::uuid IS NULL OR group_id=$2) AND ($3::text IS NULL OR state=$3)
      AND ($4::timestamptz IS NULL OR submitted_at>=$4) ORDER BY submitted_at DESC, claim_id LIMIT $5`,
    [this.projectId, filter.groupId ?? null, filter.state ?? null, filter.since ?? null, filter.limit ?? 100]);
    return r.rows.map(claimOf);
  }
  /** The submissions of one group still waiting for their message, oldest first. */
  async waiting(groupId: string): Promise<string[]> {
    const r = await this.pool.query(`SELECT claim_id FROM decision_group_answer WHERE project_id=$1 AND group_id=$2 AND state='waiting' ORDER BY submitted_at, claim_id`, [this.projectId, groupId]);
    return r.rows.map(row => row.claim_id as string);
  }
  /** Every submission of the project still waiting for its message, oldest first, with its group. */
  async waitingAll(limit = 100): Promise<Array<{ claimId: string; groupId: string }>> {
    const r = await this.pool.query(`SELECT claim_id,group_id FROM decision_group_answer WHERE project_id=$1 AND state='waiting' ORDER BY submitted_at, claim_id LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(row => ({ claimId: row.claim_id as string, groupId: row.group_id as string }));
  }
  /**
   * The recorder pointed at the message again and got the result directly: the notice still owed for it is dropped, so it is not told twice.
   * True when this call dropped it; false when it had already been posted, dropped, or was never owed.
   */
  async returnedToCaller(claimId: string, attempt: number): Promise<boolean> {
    const r = await this.pool.query(`UPDATE decision_group_answer SET notice_refusal='RETURNED_TO_CALLER', version=version+1
      WHERE project_id=$1 AND claim_id=$2 AND attempts=$3 AND notice_needed AND noticed_at IS NULL AND notice_refusal IS NULL`, [this.projectId, claimId, attempt]);
    return (r.rowCount ?? 0) > 0;
  }
  /** Settled after the submission returned, and the recorder not told yet. */
  async unnoticed(limit = 20): Promise<DecisionGroupAnswer[]> {
    const r = await this.pool.query(`SELECT * FROM decision_group_answer WHERE project_id=$1 AND notice_needed AND noticed_at IS NULL AND notice_refusal IS NULL
      ORDER BY settled_at, claim_id LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(claimOf);
  }
  /** The notice of one attempt was posted or refused for good; a stale attempt's result never marks a newer attempt. */
  async markNotice(claimId: string, attempt: number, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void> {
    if ("messageId" in result)
      await this.pool.query(`UPDATE decision_group_answer SET notice_message_id=$4, noticed_at=$5, version=version+1 WHERE project_id=$1 AND claim_id=$2 AND attempts=$3 AND noticed_at IS NULL`,
        [this.projectId, claimId, attempt, result.messageId, result.at]);
    else
      await this.pool.query(`UPDATE decision_group_answer SET notice_refusal=$4, version=version+1 WHERE project_id=$1 AND claim_id=$2 AND attempts=$3 AND noticed_at IS NULL AND notice_refusal IS NULL`,
        [this.projectId, claimId, attempt, result.refusal.slice(0, 500)]);
  }

  /**
   * Settle one waiting submission, if its message is in the group's records now. `later`: settled by the harness after the submission returned,
   * so the recorder is to be told. Returns the row as it is after this, and whether this call changed it.
   */
  async settle(claimId: string, context: GroupAnswerSettleContext, options: { later?: boolean } = {}): Promise<{ claim: DecisionGroupAnswer; changed: boolean }> {
    return inTransaction(this.pool, async client => {
      const row = (await client.query("SELECT * FROM decision_group_answer WHERE project_id=$1 AND claim_id=$2 FOR UPDATE", [this.projectId, claimId])).rows[0];
      if (!row) throw new Error("Group answer submission is unavailable");
      if (row.state !== "waiting") return { claim: claimOf(row), changed: false };
      const later = options.later === true;
      const finish = async (set: Record<string, unknown>): Promise<{ claim: DecisionGroupAnswer; changed: boolean }> => {
        const columns = Object.keys(set);
        const values = columns.map(column => set[column]);
        const r = await client.query(`UPDATE decision_group_answer SET ${columns.map((column, i) => `${column}=$${i + 3}`).join(",")}, settled_at=$${columns.length + 3},
            notice_needed=$${columns.length + 4}, version=version+1 WHERE project_id=$1 AND claim_id=$2 RETURNING *`,
        [this.projectId, claimId, ...values, context.now, later]);
        return { claim: claimOf(r.rows[0]), changed: true };
      };
      const refuse = (code: string, message: string, more: Record<string, unknown> = {}) => finish({ state: "refused", refusal_code: code, refusal_message: message.slice(0, 500), ...more });
      const message = await this.message(client, row, context);
      // Not there yet, or there but not yet read by a plain read of this group: it waits (a plain read in this same Turn is stored when the
      // Turn ends, and the harness settles it then); only a whole day of waiting refuses it.
      if (message === null || "unverified" in message) {
        const waitingFor = message === null ? "message" : "plain_read";
        if (Date.parse(row.submitted_at instanceof Date ? row.submitted_at.toISOString() : row.submitted_at) > Date.parse(context.now) - GROUP_ANSWER_WAIT_HOURS * 3_600_000) {
          if (row.waiting_for === waitingFor) return { claim: claimOf(row), changed: false };
          const r = await client.query(`UPDATE decision_group_answer SET waiting_for=$3, version=version+1 WHERE project_id=$1 AND claim_id=$2 RETURNING *`, [this.projectId, claimId, waitingFor]);
          return { claim: claimOf(r.rows[0]), changed: false };
        }
        return message === null
          ? refuse("MESSAGE_NOT_OBSERVED", `${GROUP_ANSWER_WAIT_HOURS} 小时里群记录中没有出现这条消息：只认群助手读群时读到并存下的消息。`)
          : Number(row.attempts) >= GROUP_ANSWER_MAX_ATTEMPTS
            ? refuse("MESSAGE_NOT_VERIFIED", `这条消息已经报了 ${GROUP_ANSWER_MAX_ATTEMPTS} 次，${GROUP_ANSWER_WAIT_HOURS} 小时里都没被单纯读群读到，到上限了，不能再报：请本人在 evoLoop（工作台或命令行）答复。`)
            : refuse("MESSAGE_NOT_VERIFIED", `${GROUP_ANSWER_WAIT_HOURS} 小时里这条消息一直只从存文件、接管道、连着别的命令或读别的会话的读群命令里读到过，不能当答复。下一步：用单独一条 wechat.py read 读这个群（例如 python3 -B …/wechat.py read --id <本群会话号> --after <这条之前的游标> --limit 50，可以加 2>/dev/null），这一轮结束后再用 evoloop group answer 报同一条，不用请对方再回；重读也找不到它，才请本人在 evoLoop 答复。`);
      }
      if ("refuse" in message) return refuse(message.refuse, message.message);
      await client.query("UPDATE decision_group_answer SET waiting_for=NULL WHERE project_id=$1 AND claim_id=$2", [this.projectId, claimId]);
      const who = { speaker_actor_id: message.speaker, speaker_label: message.label, message_at: message.at };
      const subjects = context.subjectsFor(message.speaker);
      // Requests raised after the message was written are not what it answers; without the message's own time none is left out, and the
      // message has to name its request.
      const open = (await client.query(`SELECT request_id,subject,options,created_at,version,recipient_subjects,category,
            EXISTS(SELECT 1 FROM group_add_plan g WHERE g.project_id=d.project_id AND g.approval_request_id=d.request_id) AS group_add
          FROM decision_request d WHERE project_id=$1 AND requested_from=$2 AND state='open' AND (expires_at IS NULL OR expires_at>$3)
            AND ($4::timestamptz IS NULL OR created_at<=$4) ORDER BY created_at FOR UPDATE`,
      [this.projectId, message.speaker, context.now, message.at])).rows
        .filter(r => Array.isArray(r.recipient_subjects) && r.recipient_subjects.some((subject: string) => subjects.includes(subject)));
      const candidates: GroupAnswerCandidate[] = open.map(r => ({ id: r.request_id, subject: r.subject, options: r.options ?? [], createdAt: iso(r.created_at)! }));
      const shown = await this.shown(client, row.group_id, candidates, message.at ?? context.now);
      let pending = await this.pending(client, row.group_id, message.speaker, candidates, context.now);
      const match = matchGroupAnswer({ text: message.text, candidates, pending, requestRef: row.request_ref, shown, timeKnown: message.at !== null });
      if (match.kind === "refuse") {
        if (!match.hint) return refuse(match.code, match.message, who);
        // No hint about answering in the group when none of these requests may be answered there: only the answer-in-evoLoop refusal.
        if (!open.some(answerableInGroup))
          return refuse("NOT_ANSWERABLE_IN_GROUP", "这个人现在待答的请求都不能在群里答（没标 routine，或是加群的批准请求）：请本人在 evoLoop（工作台或命令行）答复。", who);
        // At most one hint a day to one person about the same request: a second unclear reply is refused without another.
        const ids = candidates.map(candidate => candidate.id);
        const hinted = (await client.query(`SELECT 1 FROM decision_group_answer WHERE project_id=$1 AND speaker_actor_id=$2 AND state='refused' AND question IS NOT NULL
            AND claim_id<>$3 AND settled_at > $4::timestamptz - interval '1 day' AND candidates && $5::uuid[] LIMIT 1`,
        [this.projectId, message.speaker, claimId, context.now, ids])).rowCount;
        return refuse(match.code, match.message, { ...who, candidates: ids, ...(hinted ? {} : { question: match.hint }) });
      }
      if (match.kind === "clarify") {
        // One question per group and speaker: while one waits, a second unclear answer joins it, unless it fits a request the question did not
        // list (raised since): then that question lapses and a new one lists them all, so no request is ever added to a question it was not in.
        if (pending && !match.candidateIds.every(id => pending!.candidateIds.includes(id))) { await this.lapse(client, pending.claimId); pending = null; }
        const askedIn = pending ? pending.claimId : claimId;
        return finish({ state: "clarify", candidates: pending ? [...pending.candidateIds] : match.candidateIds, answer_text: match.answerText,
          question: pending ? null : match.question, asked_in: askedIn, ...who });
      }
      const target = open.find(r => r.request_id === match.requestId)!;
      if (!answerableInGroup(target))
        return refuse("NOT_ANSWERABLE_IN_GROUP", target.group_add
          ? "这条是加群的批准请求，只认本人在 evoLoop（工作台或命令行）的答复。"
          : target.category === null
            ? "这条请求没有标类别，群里的答复不收：请本人在 evoLoop（工作台或命令行）答复。只有标了 routine（普通事项）的请求能在群里答。"
            : "这条请求涉及付款、以本人名义对外说话或做了收不回的事；群里的记录来自群助手自己的读群命令，不能替本人答这类请求，请本人在 evoLoop（工作台或命令行）答复。", who);
      const request = target;
      const group = (await client.query("SELECT label FROM message_group WHERE project_id=$1 AND group_id=$2", [this.projectId, row.group_id])).rows[0];
      const own = row.evidence_kind === "incoming" ? { kind: "incoming" as const, cursor: row.evidence_ref, senderLabel: message.label } : { kind: "outbound" as const, outboundId: row.evidence_ref };
      const earlier = match.resolves ? await this.waiter(client, match.resolves.claimId) : null;
      const relay: DecisionAnswerRelay = { channel: "group", groupId: row.group_id, groupLabel: group?.label ?? null,
        messages: earlier ? [earlier, own] : [own], claimId, recordedBy: row.submitted_by, recordedAt: context.now };
      const updated = await client.query(`UPDATE decision_request SET state='answered', answer=$4, answer_reason=NULL, answered_by=$5, answered_at=$6, answer_relay=$7::jsonb,
          version=version+1, updated_at=$6 WHERE project_id=$1 AND request_id=$2 AND version=$3 AND state='open'`,
      [this.projectId, match.requestId, request.version, match.answer, message.speaker, context.now, JSON.stringify(relay)]);
      if (!updated.rowCount) throw new Error("The decision request changed while it was being answered");
      if (match.resolves)
        await client.query(`UPDATE decision_group_answer SET state='resolved', resolved_by=$2, request_id=$3, version=version+1
          WHERE project_id=$1 AND asked_in=$4 AND state='clarify'`, [this.projectId, claimId, match.requestId, match.resolves.claimId]);
      return finish({ state: "answered", request_id: match.requestId, answer: match.answer, ...who });
    });
  }

  /** The message from the group's records, with the identity that wrote it; a refusal when it is there but cannot be anyone's answer. */
  private async message(client: PoolClient, row: QueryResultRow, context: GroupAnswerSettleContext): Promise<Message> {
    if (row.evidence_kind === "incoming") {
      const m = (await client.query("SELECT sender,text,sent_at,verified FROM group_incoming_message WHERE project_id=$1 AND group_id=$2 AND cursor=$3",
        [this.projectId, row.group_id, row.evidence_ref])).rows[0];
      if (!m) return null;
      if (!m.verified) return { unverified: true };
      if (!m.sender) return { refuse: "SPEAKER_UNKNOWN", message: "群记录里这条消息没有发言人标识。" };
      const bound = context.speakers.filter(s => s.senderId === m.sender);
      const actors = new Set(bound.map(s => s.actorId));
      if (!bound.length) return { refuse: "SPEAKER_NOT_REGISTERED", message: "发言人不是这个群登记过、绑定了身份的人；只认登记的发言人标识，不认群昵称。" };
      if (actors.size > 1) return { refuse: "SPEAKER_AMBIGUOUS", message: "这个发言人标识在群登记里绑定了不止一个身份。" };
      // When the message was written, not when it was read: a message from before the request was raised cannot answer it.
      return { text: m.text, speaker: bound[0]!.actorId, label: bound[0]!.label, at: iso(m.sent_at) };
    }
    const o = (await client.query("SELECT actor_id,text,verdict,send_state,created_at FROM group_outbound WHERE project_id=$1 AND group_id=$2 AND outbound_id=$3",
      [this.projectId, row.group_id, row.evidence_ref])).rows[0];
    if (!o || o.send_state === "pending") return null;
    if (o.send_state !== "sent") return { refuse: "MESSAGE_NOT_SENT", message: "这条消息发送闸拦下了，或者没有发出去。" };
    return { text: o.text, speaker: o.actor_id, label: null, at: iso(o.created_at)! };
  }

  /**
   * The 是指哪一条 question waiting in this group for this speaker, with the distinct answers waiting on it. A question older than a day, or whose
   * requests all closed, lapses here (with the answers waiting on it), so the next unclear answer asks again.
   */
  private async pending(client: PoolClient, groupId: string, speaker: string, candidates: readonly GroupAnswerCandidate[], now: string): Promise<PendingClarification | null> {
    const asking = (await client.query(`SELECT claim_id,candidates,settled_at FROM decision_group_answer
      WHERE project_id=$1 AND group_id=$2 AND speaker_actor_id=$3 AND state='clarify' AND asked_in=claim_id FOR UPDATE`, [this.projectId, groupId, speaker])).rows[0];
    if (!asking) return null;
    const stillOpen = (asking.candidates as string[]).filter(id => candidates.some(candidate => candidate.id === id));
    if (Date.parse(iso(asking.settled_at)!) <= Date.parse(now) - GROUP_QUESTION_HOURS * 3_600_000 || !stillOpen.length) {
      await this.lapse(client, asking.claim_id);
      return null;
    }
    const waiting = (await client.query(`SELECT DISTINCT answer_text FROM decision_group_answer WHERE project_id=$1 AND asked_in=$2 AND state='clarify'`,
      [this.projectId, asking.claim_id])).rows.map(r => r.answer_text as string);
    return { claimId: asking.claim_id, candidateIds: stillOpen, answerTexts: waiting };
  }
  private async lapse(client: PoolClient, askedIn: string): Promise<void> {
    await client.query(`UPDATE decision_group_answer SET state='lapsed', version=version+1 WHERE project_id=$1 AND asked_in=$2 AND state='clarify'`, [this.projectId, askedIn]);
  }
  /**
   * The candidates whose short id (the first 8 hex digits of the id, as notices show it, or the whole id) was in a message the send gate
   * recorded as sent to this group before `before`, within GROUP_SHOWN_DAYS: the group saw that request.
   */
  private async shown(client: PoolClient, groupId: string, candidates: readonly GroupAnswerCandidate[], before: string): Promise<Set<string>> {
    if (!candidates.length) return new Set();
    const texts = (await client.query(`SELECT lower(text) AS text FROM group_outbound WHERE project_id=$1 AND group_id=$2 AND send_state='sent'
        AND created_at<=$3::timestamptz AND created_at>=$3::timestamptz - make_interval(days => $4::int)`, [this.projectId, groupId, before, GROUP_SHOWN_DAYS])).rows.map(r => r.text as string);
    return new Set(candidates.filter(c => texts.some(text => text.includes(c.id.toLowerCase()) || text.includes(c.id.toLowerCase().replace(/-/g, "").slice(0, 8)))).map(c => c.id));
  }
  /** The message of the newest answer waiting on a question: it is part of the evidence once the reply names the request. */
  private async waiter(client: PoolClient, askedIn: string): Promise<DecisionAnswerRelay["messages"][number] | null> {
    const r = (await client.query(`SELECT evidence_kind,evidence_ref,speaker_label FROM decision_group_answer WHERE project_id=$1 AND asked_in=$2 AND state='clarify'
      ORDER BY settled_at DESC, submitted_at DESC LIMIT 1`, [this.projectId, askedIn])).rows[0];
    if (!r) return null;
    return r.evidence_kind === "incoming" ? { kind: "incoming", cursor: r.evidence_ref, senderLabel: r.speaker_label } : { kind: "outbound", outboundId: r.evidence_ref };
  }
}
