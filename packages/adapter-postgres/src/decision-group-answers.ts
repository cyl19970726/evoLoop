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
  notice: { needed: r.notice_needed, messageId: r.notice_message_id, at: iso(r.noticed_at), refusal: r.notice_refusal }, version: Number(r.version),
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
type Message = { text: string; speaker: string; label: string | null; at: string } | { refuse: string; message: string } | null;

export class PgDecisionGroupAnswers {
  constructor(private readonly pool: Pool, private readonly projectId: string) {}

  /** Save the submission; the same message again returns the row already there (with what it became), whoever points at it. */
  async submit(input: { groupId: string; evidence: GroupAnswerEvidence; requestRef: string | null; submittedBy: string; at: string }): Promise<{ claim: DecisionGroupAnswer; created: boolean }> {
    const claimId = groupAnswerClaimId(this.projectId, input.groupId, input.evidence);
    const ref = input.evidence.kind === "incoming" ? input.evidence.cursor : input.evidence.outboundId.toLowerCase();
    const inserted = await this.pool.query(`INSERT INTO decision_group_answer(project_id,claim_id,group_id,evidence_kind,evidence_ref,request_ref,submitted_by,submitted_at,state,version)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'waiting',1) ON CONFLICT DO NOTHING`,
    [this.projectId, claimId, input.groupId, input.evidence.kind, ref, input.requestRef, input.submittedBy, input.at]);
    return { claim: (await this.claim(claimId))!, created: (inserted.rowCount ?? 0) > 0 };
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
  /** Settled after the submission returned, and the recorder not told yet. */
  async unnoticed(limit = 20): Promise<DecisionGroupAnswer[]> {
    const r = await this.pool.query(`SELECT * FROM decision_group_answer WHERE project_id=$1 AND notice_needed AND noticed_at IS NULL AND notice_refusal IS NULL
      ORDER BY settled_at, claim_id LIMIT $2`, [this.projectId, limit]);
    return r.rows.map(claimOf);
  }
  async markNotice(claimId: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void> {
    if ("messageId" in result)
      await this.pool.query(`UPDATE decision_group_answer SET notice_message_id=$3, noticed_at=$4, version=version+1 WHERE project_id=$1 AND claim_id=$2 AND noticed_at IS NULL`,
        [this.projectId, claimId, result.messageId, result.at]);
    else
      await this.pool.query(`UPDATE decision_group_answer SET notice_refusal=$3, version=version+1 WHERE project_id=$1 AND claim_id=$2 AND noticed_at IS NULL AND notice_refusal IS NULL`,
        [this.projectId, claimId, result.refusal.slice(0, 500)]);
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
      if (message === null) {
        if (Date.parse(row.submitted_at instanceof Date ? row.submitted_at.toISOString() : row.submitted_at) > Date.parse(context.now) - GROUP_ANSWER_WAIT_HOURS * 3_600_000)
          return { claim: claimOf(row), changed: false };
        return refuse("MESSAGE_NOT_OBSERVED", `${GROUP_ANSWER_WAIT_HOURS} 小时里群记录中没有出现这条消息：只认群助手读群时读到并存下的消息。`);
      }
      if ("refuse" in message) return refuse(message.refuse, message.message);
      const who = { speaker_actor_id: message.speaker, speaker_label: message.label, message_at: message.at };
      const subjects = context.subjectsFor(message.speaker);
      const open = (await client.query(`SELECT request_id,subject,options,created_at,version,recipient_subjects FROM decision_request
          WHERE project_id=$1 AND requested_from=$2 AND state='open' AND (expires_at IS NULL OR expires_at>$3) AND created_at<=$4 ORDER BY created_at FOR UPDATE`,
      [this.projectId, message.speaker, context.now, message.at])).rows
        .filter(r => Array.isArray(r.recipient_subjects) && r.recipient_subjects.some((subject: string) => subjects.includes(subject)));
      const candidates: GroupAnswerCandidate[] = open.map(r => ({ id: r.request_id, subject: r.subject, options: r.options ?? [], createdAt: iso(r.created_at)! }));
      const pending = await this.pending(client, row.group_id, message.speaker, candidates, context.now);
      const match = matchGroupAnswer({ text: message.text, candidates, pending, requestRef: row.request_ref });
      if (match.kind === "refuse") return refuse(match.code, match.message, who);
      if (match.kind === "clarify") {
        // One question per group and speaker: while one waits, a second unclear answer joins it and its words become the answer waiting.
        const askedIn = pending ? pending.claimId : claimId;
        return finish({ state: "clarify", candidates: pending ? [...pending.candidateIds] : match.candidateIds, answer_text: match.answerText,
          question: pending ? null : match.question, asked_in: askedIn, ...who });
      }
      const request = open.find(r => r.request_id === match.requestId)!;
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
      const m = (await client.query("SELECT sender,text,read_at,seen_at FROM group_incoming_message WHERE project_id=$1 AND group_id=$2 AND cursor=$3",
        [this.projectId, row.group_id, row.evidence_ref])).rows[0];
      if (!m) return null;
      if (!m.sender) return { refuse: "SPEAKER_UNKNOWN", message: "群记录里这条消息没有发言人标识。" };
      const bound = context.speakers.filter(s => s.senderId === m.sender);
      const actors = new Set(bound.map(s => s.actorId));
      if (!bound.length) return { refuse: "SPEAKER_NOT_REGISTERED", message: "发言人不是这个群登记过、绑定了身份的人；只认登记的发言人标识，不认群昵称。" };
      if (actors.size > 1) return { refuse: "SPEAKER_AMBIGUOUS", message: "这个发言人标识在群登记里绑定了不止一个身份。" };
      return { text: m.text, speaker: bound[0]!.actorId, label: bound[0]!.label, at: iso(m.read_at ?? m.seen_at)! };
    }
    const o = (await client.query("SELECT actor_id,text,verdict,send_state,created_at FROM group_outbound WHERE project_id=$1 AND group_id=$2 AND outbound_id=$3",
      [this.projectId, row.group_id, row.evidence_ref])).rows[0];
    if (!o || o.send_state === "pending") return null;
    if (o.send_state !== "sent") return { refuse: "MESSAGE_NOT_SENT", message: "这条消息发送闸拦下了，或者没有发出去。" };
    return { text: o.text, speaker: o.actor_id, label: null, at: iso(o.created_at)! };
  }

  /**
   * The 是指哪一条 question waiting in this group for this speaker, with the newest answer waiting on it. A question older than a day, or whose
   * requests all closed, lapses here (with the answers waiting on it), so the next unclear answer asks again.
   */
  private async pending(client: PoolClient, groupId: string, speaker: string, candidates: readonly GroupAnswerCandidate[], now: string): Promise<PendingClarification | null> {
    const asking = (await client.query(`SELECT claim_id,candidates,settled_at FROM decision_group_answer
      WHERE project_id=$1 AND group_id=$2 AND speaker_actor_id=$3 AND state='clarify' AND asked_in=claim_id FOR UPDATE`, [this.projectId, groupId, speaker])).rows[0];
    if (!asking) return null;
    const stillOpen = (asking.candidates as string[]).filter(id => candidates.some(candidate => candidate.id === id));
    if (Date.parse(iso(asking.settled_at)!) <= Date.parse(now) - GROUP_QUESTION_HOURS * 3_600_000 || !stillOpen.length) {
      await client.query(`UPDATE decision_group_answer SET state='lapsed', version=version+1 WHERE project_id=$1 AND asked_in=$2 AND state='clarify'`, [this.projectId, asking.claim_id]);
      return null;
    }
    const newest = (await client.query(`SELECT answer_text FROM decision_group_answer WHERE project_id=$1 AND asked_in=$2 AND state='clarify'
      ORDER BY settled_at DESC, submitted_at DESC LIMIT 1`, [this.projectId, asking.claim_id])).rows[0];
    return { claimId: asking.claim_id, candidateIds: stillOpen, answerText: newest?.answer_text ?? "" };
  }
  /** The message of the newest answer waiting on a question: it is part of the evidence once the reply names the request. */
  private async waiter(client: PoolClient, askedIn: string): Promise<DecisionAnswerRelay["messages"][number] | null> {
    const r = (await client.query(`SELECT evidence_kind,evidence_ref,speaker_label FROM decision_group_answer WHERE project_id=$1 AND asked_in=$2 AND state='clarify'
      ORDER BY settled_at DESC, submitted_at DESC LIMIT 1`, [this.projectId, askedIn])).rows[0];
    if (!r) return null;
    return r.evidence_kind === "incoming" ? { kind: "incoming", cursor: r.evidence_ref, senderLabel: r.speaker_label } : { kind: "outbound", outboundId: r.evidence_ref };
  }
}
