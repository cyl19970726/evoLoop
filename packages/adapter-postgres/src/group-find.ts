// 按词找 (docs/architecture/group-assistant-harness.md §5.5): what was said in the groups with one word in it, by the assistants through the send gate and by the
// people in the groups as the observer kept it. Everything here is as stored: the caller covers keys and passwords before anybody sees a word of it.
import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";

const iso = (value: unknown): string => new Date(value as string).toISOString();
/** What one person or assistant said. `id`: the outbound message, or the place of a group's message in its conversation. */
export interface GroupWords {
  from: "assistant" | "group"; id: string; groupId: string; groupLabel: string;
  /** Where the assistant said it, or read it; the group's own Session when that Turn is not on record. */
  sessionId: string; turnId: string | null;
  at: string;
  /** `read`: the message did not say when it was written, so `at` is when the Turn that read it ended. */
  atIs: "written" | "read";
  /** The group's only: whether the command that read it is known to have read this conversation and no other. */
  verified: boolean | null;
  /** The assistant's only: what became of it at the send gate. */
  kind: string | null; verdict: string | null; sendState: string | null;
  /** The sender's identifier in the group, never to be given out. */
  sender: string | null;
  text: string; place: string;
}
/** Who looks for what, and in which groups. */
export interface GroupFindAsked { actorId: string; at: string; word: string; since: string; until: string; searched: readonly string[] }
/** How much there was. `asked`: the line of who looked for it. */
export interface GroupFindTold { actorId: string; at: string; asked: string; found: ReadonlyArray<{ groupId: string; items: number }>; more: boolean }
interface Window { groupId?: string | undefined; since: string; until: string }

/** When a message of the group was written, or else read. */
const WHEN = "COALESCE(m.sent_at,m.seen_at)";
/** How many messages before and after one are looked at with it, and how far away they may be. */
const BEFORE = 3, AFTER = 2, DAYS = "interval '3 days'";

const PLACE = [/^(?!0000)\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?[+-]\d\d(?::\d\d){0,2}$/, /^(?:assistant|group)$/, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, /^[^\x00]{1,200}$/];
/** 2026-02-30 and 25:00 have the shape of a time and are none. */
const isTime = (at: string): boolean => { const said = at.slice(0, 19).replace(" ", "T"), time = new Date(`${said}Z`); return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(said) && /[+-](?:0\d|1[0-4])(?::[0-5]\d){0,2}$/.test(at); };
/** Whether this is a place given out before. */
export function findPlace(place: string): boolean {
  try { const parts: unknown = JSON.parse(place); return Array.isArray(parts) && parts.length === PLACE.length && PLACE.every((shape, at) => typeof parts[at] === "string" && shape.test(parts[at])) && isTime(parts[0] as string); } catch { return false; }
}

export class PgGroupFind {
  constructor(private readonly pool: Pick<Pool, "query">, private readonly projectId: string) {}

  /** The groups on record, and those no longer in use in which something was said in that time, each with the Sessions a reader is asked about before a word is read. */
  async sessions({ since, until }: Pick<Window, "since" | "until">): Promise<Array<{ groupId: string; sessionId: string }>> {
    const r = await this.pool.query(`SELECT group_id, session_id FROM group_outbound WHERE project_id=$1 AND created_at>=$2 AND created_at<$3
      UNION SELECT g.group_id, g.session_id FROM message_group g WHERE g.project_id=$1
        AND (g.state<>'retired' OR EXISTS(SELECT 1 FROM group_incoming_message m WHERE m.project_id=g.project_id AND m.group_id=g.group_id AND ${WHEN}>=$2 AND ${WHEN}<$3))`, [this.projectId, since, until]);
    return r.rows.map(x => ({ groupId: x.group_id, sessionId: x.session_id }));
  }

  /**
   * What was said with `word` in it as written (no pattern, either case), newest first, after `place`: what these Sessions sent or tried to, and what the
   * people wrote in the groups that are theirs now.
   */
  async holding({ word, sessionIds, groupId, since, until, place, limit }: Window & { word: string; sessionIds: readonly string[]; place?: string | undefined; limit: number }): Promise<GroupWords[]> {
    const after = place ? JSON.parse(place) as string[] : [null, null, null, null];
    // The page is picked first: the group and the Turn are looked up for it alone, not for all that hold the word.
    const r = await this.pool.query(`WITH said AS (
        SELECT 'assistant' AS side, outbound_id::text AS id, group_id, session_id, text, created_at AS at, true AS written, kind, verdict, send_state, NULL AS sender, NULL::timestamptz AS seen_at, NULL::boolean AS verified
        FROM group_outbound WHERE project_id=$1 AND session_id=ANY($2::uuid[]) AND ($3::uuid IS NULL OR group_id=$3) AND created_at>=$4 AND created_at<$5 AND strpos(lower(text),lower($6))>0
        UNION ALL
        SELECT 'group', m.cursor, m.group_id, g.session_id, m.text, ${WHEN}, m.sent_at IS NOT NULL, NULL, NULL, NULL, m.sender, m.seen_at, m.verified
        FROM message_group g JOIN group_incoming_message m ON m.project_id=g.project_id AND m.group_id=g.group_id
        WHERE g.project_id=$1 AND g.session_id=ANY($2::uuid[]) AND ($3::uuid IS NULL OR g.group_id=$3) AND ${WHEN}>=$4 AND ${WHEN}<$5 AND strpos(lower(m.text),lower($6))>0
      ), x AS MATERIALIZED (SELECT * FROM said WHERE $7::timestamptz IS NULL OR (at,side,group_id,id)<($7,$8,$9::uuid,$10) ORDER BY at DESC, side DESC, group_id DESC, id DESC LIMIT $11)
      SELECT x.*, x.at::text AS place_at, g.label, t.turn_id, COALESCE(t.session_id,x.session_id) AS session_id
      FROM x JOIN message_group g ON g.project_id=$1 AND g.group_id=x.group_id
      LEFT JOIN LATERAL (SELECT o.turn_id, o.session_id FROM group_turn_observation o WHERE o.project_id=$1 AND o.group_id=x.group_id AND o.session_id=ANY($2::uuid[]) AND CASE x.side
          WHEN 'group' THEN o.turn_settled_at=x.seen_at ELSE o.session_id=x.session_id AND o.turn_started_at<=x.at AND o.turn_settled_at>=x.at END ORDER BY o.turn_settled_at, o.turn_id LIMIT 1) t ON true
      ORDER BY x.at DESC, x.side DESC, x.group_id DESC, x.id DESC`, [this.projectId, sessionIds, groupId ?? null, since, until, word, ...after, limit]);
    return r.rows.map(x => ({ from: x.side, id: x.id, groupId: x.group_id, groupLabel: x.label, sessionId: x.session_id, turnId: x.turn_id, at: iso(x.at), atIs: x.written ? "written" : "read", verified: x.verified,
      kind: x.kind, verdict: x.verdict, sendState: x.send_state, sender: x.sender, text: x.text, place: JSON.stringify([x.place_at, x.side, x.group_id, x.id]) }));
  }

  /** For each of these what was said in its group right before and right after it, by anybody, oldest first. What the assistant did not get out was not said; of what is still pending nobody knows, so it counts. */
  async around(words: ReadonlyArray<Pick<GroupWords, "place">>): Promise<Array<{ before: string[]; after: string[] }>> {
    const side = (earlier: boolean): string => {
      const [than, way] = earlier ? ["<", "DESC"] : [">", "ASC"];
      // Read days after it was written, a message still goes by when it was written; none is read before that, which the index is good for.
      // Of one moment, the group's messages go by their place in the conversation; which side spoke first is not known, so it counts as before and as after.
      const nearby = `(SELECT o.text, o.created_at AS at, 0 AS size, '' AS cursor FROM group_outbound o WHERE o.project_id=$1 AND o.group_id=q.group_id AND o.send_state IN ('sent','pending') AND NOT (q.side='assistant' AND o.outbound_id::text=q.id)
            AND o.created_at BETWEEN q.at-${DAYS} AND q.at+${DAYS} AND o.created_at${than}=q.at ORDER BY o.created_at ${way} LIMIT ${earlier ? BEFORE : AFTER})
          UNION ALL (SELECT m.text, ${WHEN}, length(m.cursor), m.cursor FROM group_incoming_message m WHERE m.project_id=$1 AND m.group_id=q.group_id AND m.seen_at>=q.at-${DAYS} AND ${WHEN} BETWEEN q.at-${DAYS} AND q.at+${DAYS}
            AND (${WHEN}${than}q.at OR ${WHEN}=q.at AND (q.side='assistant' OR (length(m.cursor),m.cursor)${than}(length(q.id),q.id))) ORDER BY ${WHEN} ${way}, length(m.cursor) ${way}, m.cursor ${way} LIMIT ${earlier ? BEFORE : AFTER})`;
      return `ARRAY(SELECT text FROM (SELECT * FROM (${nearby}) n ORDER BY at ${way}, size ${way}, cursor ${way} LIMIT ${earlier ? BEFORE : AFTER}) n ORDER BY at, size, cursor)`;
    };
    const r = await this.pool.query(`SELECT ${side(true)} AS before, ${side(false)} AS after
      FROM unnest($2::timestamptz[],$3::text[],$4::uuid[],$5::text[]) WITH ORDINALITY AS q(at,side,group_id,id,n) ORDER BY q.n`, [this.projectId, ...columns(words.map(one => JSON.parse(one.place) as string[]))]);
    return r.rows;
  }

  /** Everything ever said in a group, by anybody, that holds one of the pieces asked about there and one of the words of `telling` (a pattern). */
  async saying(asked: ReadonlyArray<{ groupId: string; piece: string }>, telling: string): Promise<Array<{ groupId: string; text: string }>> {
    // By the pattern first, once for each message; the pieces, of which there may be thousands, are looked for in what is left.
    const said = (table: string) => `SELECT group_id, text FROM ${table} WHERE project_id=$1 AND group_id=ANY($2::uuid[]) AND text ~* $4`;
    return (await this.pool.query(`WITH s AS MATERIALIZED (${said("group_outbound")} UNION ${said("group_incoming_message")})
      SELECT DISTINCT s.group_id, s.text FROM s JOIN unnest($2::uuid[],$3::text[]) q(group_id,piece) ON s.group_id=q.group_id AND strpos(s.text,q.piece)>0`, [this.projectId, asked.map(one => one.groupId), asked.map(one => one.piece), telling])).rows.map(x => ({ groupId: x.group_id, text: x.text }));
  }
  /** The numbers on record as orders in these groups, open and done. */
  async orderRefs(groupIds: readonly string[]): Promise<string[]> {
    return (await this.pool.query(`SELECT DISTINCT order_ref FROM group_order WHERE project_id=$1 AND group_id=ANY($2::uuid[])`, [this.projectId, groupIds])).rows.map(x => x.order_ref);
  }

  /** Before anything is looked for. Gives the number of the line. */
  asked(line: GroupFindAsked): Promise<string> { return this.write("group.find", line); }
  /** After it. Nothing of what was found. */
  async told(line: GroupFindTold): Promise<void> { await this.write("group.find.told", line); }
  /** In the journal of operations, which is only ever added to. */
  private async write(type: string, { actorId, at, ...line }: GroupFindAsked | GroupFindTold): Promise<string> {
    const operationId = randomUUID();
    await this.pool.query(`INSERT INTO operation_journal(project_id,operation_id,actor_id,command_hash,command_type,result,created_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,
      [this.projectId, operationId, actorId, createHash("sha256").update(JSON.stringify(line)).digest("hex"), type, JSON.stringify({ status: "applied", operationId, ...line }), at]);
    return operationId;
  }
}
const columns = (rows: readonly string[][]): string[][] => [0, 1, 2, 3].map(at => rows.map(row => row[at]!));
