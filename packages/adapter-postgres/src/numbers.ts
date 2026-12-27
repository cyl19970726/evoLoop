// What `evoloop numbers` counts (docs/architecture/contracts.md, 改前改后的数). Reads only: no table is its own.
import type { Pool, PoolClient } from "pg";

/** One stretch of time: `from` is in it, `to` is not. */
export interface NumbersWindow { from: string; to: string }
/** How long one query may take. */
export const NUMBERS_QUERY_MS = 5_000;
/** A query took longer. There is no answer then: part of a count is not a count. */
export class NumbersTooSlow extends Error {
  constructor() { super("a query of the numbers took too long"); this.name = "NumbersTooSlow"; }
}

export interface PlatformTurns {
  /** Turns that had an answer from the platform. */
  of: number;
  unreadable: number;
  /** Settled Turns of a group's Session that were never looked at. */
  unseen: number;
  /** Of `of`: those in which the code came back, newest first, with how often in each. */
  hits: Array<{ sessionId: string; turnId: string; at: string; times: number }>;
}
export interface DeliveryJudged {
  deliveryId: string; taskId: string; title: string; at: string; flowName: string | null;
  /** In the order they were recorded. `reason` is its first line. */
  observations: Array<{ result: "used" | "failed" | "notUsed"; reviewVerdict: "pass" | "changes" | "reject" | "owner" | null; conditionReview: unknown; reason: string }>;
}
export interface UseRecorded { taskId: string; title: string; deliveryId: string; at: string; result: "good" | "bad" }
/** What happened to a Task, as far as it says in whose hands it was. `to`: a Session (`session`), or a person or somebody outside. */
export type WorkStep = { taskId: string; at: string } & (
  | { kind: "lined" | "dispatched" | "refused" | "unlined" | "released"; to: string; session: boolean } | { kind: "delivered" } | { kind: "sentBack" } | { kind: "closed" });
/** One Session that was written down as standing still, from when until when; null: it still is. `sourceId`: the Run or message it stands at. */
export interface SessionStall { sessionId: string; cause: string; from: string; until: string | null; sourceId: string;
  /** The Task of what waits and would have come next. */
  nextTaskId: string | null }
/**
 * One stretch of a Run, or of the Turn of a message: `taskId`: the Task it is for. `until`: when it ended, or its end was lost; null: it goes on. `state`: what it
 * was from then on. `begun`: it ran; else it was reserved, and waited. `since`: when what it is for came, the message or its place in the line.
 */
export interface TurnSpan { id: string; sessionId: string; taskId: string | null; from: string; until: string | null; state: string; category: string | null; begun: boolean; since: string }
/** Somebody stopped a Turn. `expected`: by a mark on the Run, so its end does not close the Session, which goes on with what comes next. */
export interface TurnStop { turnId: string; sessionId: string; taskId: string | null; by: string; at: string; expected: boolean }
/** Nothing of this Session's provider began: its quota was used up, or its login was refused. */
export interface ProviderHeld { sessionId: string; category: string; from: string; until: string | null }
/** A start of this Task that failed; `until`: when the next one did not. */
export interface StartFailure { sessionId: string; taskId: string; cause: string; from: string; until: string | null }
export interface WorkRecorded { steps: WorkStep[]; stalls: SessionStall[]; turns: TurnSpan[]; stops: TurnStop[]; holds: ProviderHeld[];
  /** When somebody decided what a closed gate waits for: what comes next can begin. */
  opened: Array<{ sessionId: string; at: string }>; startFailures: StartFailure[]; titles: Map<string, string> }
/** The observations of a Task's Deliveries, for the caller to say which of them send back. */
export interface JudgedStep { taskId: string; at: string; flowName: string | null; result: "used" | "failed" | "notUsed"; reviewVerdict: "pass" | "changes" | "reject" | "owner" | null; conditionReview: unknown }

/** What was said in the groups between two times, each in the order of time. */
export interface GroupTalk {
  /** By somebody else than the group's assistant. `text`: only where it may ask something. */
  heard: Array<{ groupId: string; at: string; sender: string | null; text: string | null }>;
  /** When it was read of the ones that do not say when they were said. */
  undated: string[];
  /** By the assistant, somewhen between `from` and `at`: one moment, or its whole Turn where nothing says when in it. */
  sent: Array<{ groupId: string; sessionId: string; turnId: string | null; from: string; at: string }>;
  /** When a Turn of the group's Session was running; `until` null: it is. */
  turns: Array<{ groupId: string; from: string; until: string | null }>;
  /** `since`: from when the assistant was there to answer. It reads what was said before that too, when it first comes, and nobody wrote down who answered then. */
  groups: Array<{ groupId: string; sessionId: string; since: string; retired: boolean }>;
}

const iso = (value: Date | string): string => new Date(value).toISOString();
/** A Task's agreements stand on the last revision that wrote them: starting, a Run and a Delivery each write one without. */
const flowNameOf = (task: string) => `(SELECT a.flow_name FROM task_proposal a JOIN task_revision ar ON ar.project_id=a.project_id AND ar.task_id=a.task_id AND ar.revision_id=a.task_revision_id
  WHERE a.project_id=$1 AND a.task_id=${task} ORDER BY ar.version DESC LIMIT 1)`;

/** Written down as standing still after $2, and not one the owner opened for themself. */
const stalledSince = (i: string) => `${i}.project_id=$1 AND (${i}.resolved_at IS NULL OR ${i}.resolved_at>$2) AND NOT EXISTS (SELECT 1 FROM own_session o WHERE o.project_id=${i}.project_id AND o.session_id=${i}.session_id)`;

const told = (key: "state" | "previousState") => `(CASE c.detail->>'${key}' WHEN 'dispatching' THEN 'running' ELSE c.detail->>'${key}' END)`;

/** When the work that a Run, or the message asking whether to begin, is for came to the line of its Session. */
const placeInLine = (of: "run_id" | "message_id") => `(SELECT ${of} AS id,min(appended_at) AS at FROM session_line_entry WHERE project_id=$1 GROUP BY ${of})`;

export class PgNumbers {
  constructor(private readonly pool: Pool, private readonly projectId: string, private readonly queryMs = NUMBERS_QUERY_MS) {}

  /** Every read of one answer sees the same moment, and none can write. */
  async at<T>(work: (reads: NumbersReads) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SELECT set_config('statement_timeout',$1,true)", [String(this.queryMs)]);
      const result = await work(new NumbersReads(client, this.projectId));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch((failed: Error) => { broken = failed; });
      throw (error as { code?: string }).code === "57014" ? new NumbersTooSlow() : error;
    } finally { client.release(broken); }
  }

  /** The open Sessions of the groups that are not retired; each has one of its own. */
  async groupSessions(): Promise<string[]> {
    return (await this.pool.query(`SELECT g.session_id FROM message_group g JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id
      WHERE g.project_id=$1 AND g.state<>'retired' AND s.state<>'closed'`, [this.projectId])).rows.map(x => x.session_id);
  }
}

export class NumbersReads {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  private async rows(sql: string, ...values: unknown[]) { return (await this.client.query(sql, [this.projectId, ...values])).rows; }
  /** Since when this database has the table something is written into. Before that, nothing written says nothing. */
  private async tableSince(migration: string): Promise<string | null> {
    // Written without a time zone, in that of the database.
    const found = (await this.client.query("SELECT run_on AT TIME ZONE current_setting('TimeZone') AS run_on FROM pgmigrations WHERE name=$1", [migration])).rows[0];
    return found ? iso(found.run_on) : null;
  }

  /** Since when Turns of group assistants are looked at; null: never. It is the project that turns it on. */
  async platformSince(): Promise<string | null> {
    const found = (await this.rows("SELECT min(turn_started_at) AS since FROM group_turn_observation WHERE project_id=$1"))[0].since;
    return found ? iso(found) : null;
  }
  /** Since when a Session that stands still is written down whatever it stands at; the last was work whose turn has come. */
  stallsSince() { return this.tableSince("158_session_idle_queue_attention"); }
  /** Since when a Delivery is handed over and its real use is asked for. */
  usesSince() { return this.tableSince("200_live_use"); }

  /** Settled Turns of group assistants that began in the window and were looked at without being readable, or never looked at. */
  async groupTurnsMissed({ from, to }: NumbersWindow): Promise<{ unreadable: number; unseen: number }> {
    const [blind] = await this.rows("SELECT count(*)::int AS n FROM group_turn_observation WHERE project_id=$1 AND turn_started_at>=$2 AND turn_started_at<$3 AND read_state='unreadable'", from, to);
    const [missed] = await this.rows(`SELECT count(DISTINCT (p.session_id,p.native_turn_id))::int AS n FROM session_message_processing p
      WHERE p.project_id=$1 AND p.started_at>=$2 AND p.started_at<$3 AND p.state IN ('completed','failed') AND p.native_turn_id IS NOT NULL
        AND p.session_id IN (SELECT session_id FROM message_group WHERE project_id=$1 UNION SELECT session_id FROM group_turn_observation WHERE project_id=$1)
        AND NOT EXISTS (SELECT 1 FROM group_turn_observation o WHERE o.project_id=p.project_id AND o.session_id=p.session_id AND o.turn_id=p.native_turn_id)`, from, to);
    return { unreadable: blind.n, unseen: missed.n };
  }

  /** The groups whose assistant was looked at in Turns of the window that could be read, and in none of them sent past the gate, or tried to: as far as the configuration knows such a command. */
  async groupsNeverPastGate({ from, to }: NumbersWindow): Promise<string[]> {
    return (await this.rows(`SELECT group_id FROM group_turn_observation WHERE project_id=$1 AND turn_settled_at>=$2 AND turn_started_at<$3 AND read_state='read'
      GROUP BY group_id HAVING COALESCE(max(bypass_sends),0)=0`, from, to)).map(x => x.group_id);
  }

  async platformTurns(window: NumbersWindow, code: string): Promise<PlatformTurns> {
    const { from, to } = window;
    const [seen] = await this.rows("SELECT count(*)::int AS asked FROM group_turn_observation WHERE project_id=$1 AND turn_started_at>=$2 AND turn_started_at<$3 AND read_state='read' AND platform_results>0", from, to);
    const hits = await this.rows(`SELECT o.session_id,o.turn_id,o.turn_started_at,count(*)::int AS times FROM group_turn_observation o
      JOIN group_problem_occurrence p ON p.project_id=o.project_id AND p.session_id=o.session_id AND p.turn_id=o.turn_id
      WHERE o.project_id=$1 AND o.turn_started_at>=$2 AND o.turn_started_at<$3 AND o.read_state='read' AND o.platform_results>0 AND p.error_code=$4
      GROUP BY o.session_id,o.turn_id,o.turn_started_at ORDER BY o.turn_started_at DESC,o.turn_id`, from, to, code);
    return { of: seen.asked, ...await this.groupTurnsMissed(window),
      hits: hits.map(x => ({ sessionId: x.session_id, turnId: x.turn_id, at: iso(x.turn_started_at), times: x.times })) };
  }

  /** Since when what is said in the groups can be read: it is kept for some weeks only, and before 215 without when it was said. null: nothing is kept. */
  async talkSince(): Promise<string | null> {
    const kept = (await this.rows("SELECT min(seen_at) AS since FROM group_incoming_message WHERE project_id=$1"))[0].since, dated = await this.tableSince("215_decision_group_answer");
    return kept && dated ? [iso(kept), dated].toSorted()[1]! : null;
  }

  async groupTalk({ from, to }: NumbersWindow): Promise<GroupTalk> {
    const heard = await this.rows(`SELECT group_id,sent_at,sender,CASE WHEN text ~ '[?？@吗么]' THEN text END AS text FROM group_incoming_message
      WHERE project_id=$1 AND sent_at>=$2 AND sent_at<$3 ORDER BY sent_at,length(cursor),cursor`, from, to);
    const undated = await this.rows("SELECT seen_at FROM group_incoming_message WHERE project_id=$1 AND sent_at IS NULL AND seen_at>=$2 AND seen_at<$3", from, to);
    // One whose send result never came may be in the group, and counts as sent, as it does elsewhere.
    // Past the gate: each time that was noted (225), and the Turn itself for one that has none.
    const sent = await this.rows(`SELECT o.group_id,o.session_id,t.turn_id,o.began,o.at
      -- Sending takes two minutes at most: a result that came later than that was written down late.
      FROM (SELECT group_id,session_id,CASE WHEN sent_at>created_at+interval '3 minutes' THEN created_at ELSE COALESCE(sent_at,created_at) END AS began,COALESCE(sent_at,created_at) AS at FROM group_outbound WHERE project_id=$1 AND send_state IN ('sent','pending')) o
        -- The first of the group's to be over after that, if it had begun by then: one runs after the other.
        LEFT JOIN LATERAL (SELECT turn_id,turn_started_at FROM group_turn_observation t WHERE t.project_id=$1 AND t.group_id=o.group_id AND t.turn_settled_at>=o.began ORDER BY t.turn_settled_at LIMIT 1) t ON t.turn_started_at<=o.began
      WHERE o.at>=$2 AND o.at<$3
      UNION ALL SELECT group_id,session_id,turn_id,COALESCE(s.at,turn_started_at),COALESCE(s.at,turn_settled_at) FROM group_turn_observation
        CROSS JOIN LATERAL unnest(CASE WHEN bypass_sent_at IS NULL AND bypass_sends>0 THEN ARRAY[NULL]::timestamptz[] ELSE bypass_sent_at END) s(at)
        WHERE project_id=$1 AND turn_settled_at>=$2 AND turn_settled_at<$3
      ORDER BY at`, from, to);
    const turns = await this.rows(`WITH held AS (SELECT group_id,session_id FROM message_group WHERE project_id=$1 UNION SELECT group_id,session_id FROM group_turn_observation WHERE project_id=$1 AND turn_settled_at>=$2),
      changed AS (SELECT c.session_id,${told("state")} AS state,c.occurred_at AS began,lead(c.occurred_at) OVER told AS ended
        FROM session_observation_change c WHERE c.project_id=$1 AND c.session_id IN (SELECT session_id FROM held) AND c.source_table IN ('runtime_run','session_message_processing')
          AND ${told("state")} IS DISTINCT FROM ${told("previousState")} WINDOW told AS (PARTITION BY c.source_table,c.entity_id ORDER BY c.sequence))
      SELECT held.group_id,changed.began,changed.ended FROM changed JOIN held USING(session_id) WHERE changed.state='running' AND changed.began<$3 AND (changed.ended IS NULL OR changed.ended>$2) ORDER BY changed.began`, from, to);
    // An hour before the first Turn that was looked at, for what that Turn was to answer.
    const groups = await this.rows(`SELECT g.group_id,g.session_id,GREATEST(g.created_at,o.first-interval '1 hour') AS since,g.state='retired' AS retired FROM message_group g
      LEFT JOIN (SELECT group_id,min(turn_started_at) AS first FROM group_turn_observation WHERE project_id=$1 GROUP BY group_id) o USING(group_id) WHERE g.project_id=$1`);
    return { heard: heard.map(x => ({ groupId: x.group_id, at: iso(x.sent_at), sender: x.sender, text: x.text })), undated: undated.map(x => iso(x.seen_at)),
      sent: sent.map(x => ({ groupId: x.group_id, sessionId: x.session_id, turnId: x.turn_id, from: iso(x.began), at: iso(x.at) })),
      turns: turns.map(x => ({ groupId: x.group_id, from: iso(x.began), until: x.ended ? iso(x.ended) : null })),
      groups: groups.map(x => ({ groupId: x.group_id, sessionId: x.session_id, since: iso(x.since), retired: x.retired })) };
  }

  /** The Deliveries of the window, newest first, each with everything that was said about it, whenever that was. */
  async deliveries({ from, to }: NumbersWindow): Promise<DeliveryJudged[]> {
    const rows = await this.rows(`SELECT d.delivery_id,d.task_id,t.title,d.created_at,${flowNameOf("d.task_id")} AS flow_name,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('result',c.result,'reviewVerdict',c.review_verdict,'conditionReview',c.condition_review,
            'reason',left(btrim(split_part(btrim(c.reason,E' \\t\\r\\n'),E'\\n',1),E' \\t\\r'),300)) ORDER BY c.sequence)
          FROM consumer_observation c WHERE c.project_id=d.project_id AND c.delivery_id=d.delivery_id),'[]'::jsonb) AS observations
      FROM delivery d JOIN task t ON t.project_id=d.project_id AND t.task_id=d.task_id
      WHERE d.project_id=$1 AND d.created_at>=$2 AND d.created_at<$3 ORDER BY d.created_at DESC,d.delivery_id`, from, to);
    return rows.map(x => ({ deliveryId: x.delivery_id, taskId: x.task_id, title: x.title, at: iso(x.created_at), flowName: x.flow_name ?? null, observations: x.observations }));
  }

  /** The records of real use whose use was in the window, newest first; `waiting`: Deliveries handed over in it that nobody has used so far. */
  async uses({ from, to }: NumbersWindow): Promise<{ uses: UseRecorded[]; waiting: number }> {
    const uses = await this.rows(`SELECT u.task_id,t.title,u.delivery_id,u.used_at,u.result FROM task_live_use u JOIN task t ON t.project_id=u.project_id AND t.task_id=u.task_id
      WHERE u.project_id=$1 AND u.used_at>=$2 AND u.used_at<$3 ORDER BY u.used_at DESC,u.live_use_id`, from, to);
    const [waiting] = await this.rows(`SELECT count(*)::int AS n FROM task_handover h WHERE h.project_id=$1 AND h.handed_over_at>=$2 AND h.handed_over_at<$3
      AND NOT EXISTS (SELECT 1 FROM task_live_use u WHERE u.project_id=h.project_id AND u.delivery_id=h.delivery_id)`, from, to);
    return { uses: uses.map(x => ({ taskId: x.task_id, title: x.title, deliveryId: x.delivery_id, at: iso(x.used_at), result: x.result })), waiting: waiting.n };
  }

  /**
   * What `stalledWork` needs of the windows: every step of each Task sent out in one of them, and of each one a Session stood still at since `from`; what
   * those Sessions had meanwhile, and the Turns somebody stopped. `sentBack` says which observations send back. The owner's own Sessions are left out: nobody is
   * told of them.
   */
  async work({ from, to }: NumbersWindow, sentBack: (step: JudgedStep) => boolean): Promise<WorkRecorded> {
    // Of a message and work in the line, the older goes first (`hasOlderQueuedMessage`).
    const stalls = await this.rows(`SELECT i.session_id,i.cause,i.started_at,i.resolved_at,i.source_id,
        CASE WHEN e.entry_id IS NULL OR m.created_at<e.appended_at THEN m.context_task_id ELSE e.task_id END AS next_task_id
      FROM session_stall_incident i LEFT JOIN session_line_entry e ON e.project_id=i.project_id AND e.entry_id=i.cause_queue_entry_id
        LEFT JOIN session_message m ON m.project_id=i.project_id AND m.message_id=i.cause_message_id
      WHERE ${stalledSince("i")} ORDER BY i.started_at,i.attention_id`, from);
    // By the journal: the row itself says when it was last written, which is later than when the end of a Turn was lost.
    const turns = await this.rows(`WITH stalled AS MATERIALIZED (SELECT i.session_id,i.source_id,tstzrange(i.started_at,GREATEST(i.started_at,COALESCE(i.resolved_at,'infinity'))) AS span
          FROM session_stall_incident i WHERE ${stalledSince("i")}),
      spans AS MATERIALIZED (SELECT session_id,range_agg(span) AS spans FROM stalled GROUP BY session_id),
      -- Being dispatched and running are one stretch.
      changed AS (SELECT c.session_id,c.entity_id,c.run_id,c.message_id,${told("state")} AS state,c.occurred_at AS began,lead(${told("state")}) OVER told AS ended_as,lead(c.occurred_at) OVER told AS ended
        FROM session_observation_change c WHERE c.project_id=$1 AND c.session_id IN (SELECT session_id FROM spans) AND c.source_table IN ('runtime_run','session_message_processing')
          AND ${told("state")} IS DISTINCT FROM ${told("previousState")} WINDOW told AS (PARTITION BY c.source_table,c.entity_id ORDER BY c.sequence)),
      -- A message put back in the queue after a rate limit loses its row; what it had is kept as an attempt.
      had AS (SELECT COALESCE(c.run_id,c.message_id) AS id,c.session_id,COALESCE(r.task_id,m.context_task_id) AS task_id,c.began,CASE c.ended_as WHEN 'removed' THEN COALESCE(a.failed_at,c.ended) ELSE c.ended END AS ended,
          CASE c.ended_as WHEN 'removed' THEN 'failed' ELSE COALESCE(c.ended_as,c.state) END AS state,
          CASE c.ended_as WHEN 'removed' THEN a.failure_category WHEN 'failed' THEN COALESCE(r.failure_category,p.failure_category,
            (SELECT f.cause FROM session_start_event f WHERE f.project_id=$1 AND f.run_id=c.run_id AND f.cause<>'OK' LIMIT 1)) END AS category,c.state<>'requested' AND c.ended_as IS DISTINCT FROM 'requested' AS begun,
          LEAST(r.created_at,m.created_at,er.at,em.at) AS since
        FROM changed c LEFT JOIN runtime_run r ON r.project_id=$1 AND r.run_id=c.run_id LEFT JOIN session_message m ON m.project_id=$1 AND m.message_id=c.message_id
          LEFT JOIN session_message_processing p ON p.project_id=$1 AND p.processing_id=c.entity_id LEFT JOIN session_message_rate_limited_attempt a ON a.project_id=$1 AND a.processing_id=c.entity_id
          LEFT JOIN ${placeInLine("run_id")} er ON er.id=c.run_id LEFT JOIN ${placeInLine("message_id")} em ON em.id=c.message_id
        WHERE c.state IN ('requested','running'))
      SELECT had.* FROM had JOIN spans USING(session_id) WHERE (had.ended IS NULL OR had.ended>$2)
        AND (had.id IN (SELECT source_id FROM stalled) OR spans.spans && tstzrange(had.began,GREATEST(had.began,COALESCE(had.ended,'infinity')))) ORDER BY had.began,had.ended`, from);
    const stops = await this.rows(`SELECT r.run_id AS id,r.session_id,r.task_id,COALESCE(r.stop_requested_by,e.actor_id) AS stopped_by,COALESCE(r.stop_requested_at,e.created_at) AS at,r.stop_requested_at IS NOT NULL AS expected
      FROM runtime_run r LEFT JOIN LATERAL (SELECT v.actor_id,v.created_at FROM runtime_record_event v WHERE v.project_id=r.project_id AND v.run_id=r.run_id AND v.kind='run.interruptRequested'
        ORDER BY v.sequence LIMIT 1) e ON r.interrupt_requested
      WHERE r.project_id=$1 AND (r.stop_requested_at>=$2 OR e.created_at>=$2)
      UNION ALL SELECT p.message_id,p.session_id,m.context_task_id,p.interrupt_actor_id,p.interrupt_requested_at,false
      FROM session_message_processing p JOIN session_message m ON m.project_id=p.project_id AND m.message_id=p.message_id WHERE p.project_id=$1 AND p.interrupt_requested_at>=$2 AND p.interrupt_actor_id IS NOT NULL`, from);
    const holds = await this.rows(`SELECT s.session_id,h.category,h.opened_at,h.released_at FROM runtime_provider_hold h JOIN runtime_session s ON s.project_id=h.project_id AND s.runtime_provider=h.provider
      WHERE h.project_id=$1 AND (h.released_at IS NULL OR h.released_at>$2) AND s.session_id=ANY($3::uuid[]) ORDER BY h.opened_at`, from, [...new Set(stalls.map(x => x.session_id))]);
    const opened = await this.rows("SELECT session_id,created_at FROM session_recovery_decision WHERE project_id=$1 AND created_at>=$2 ORDER BY created_at", from);
    const failures = await this.rows(`SELECT e.session_id,e.task_id,e.cause,e.occurred_at,(SELECT min(r.created_at) FROM runtime_run r WHERE r.project_id=e.project_id AND r.task_id=e.task_id
          AND r.created_at>e.occurred_at AND NOT EXISTS (SELECT 1 FROM session_start_event f WHERE f.project_id=r.project_id AND f.run_id=r.run_id AND f.cause<>'OK')) AS started
      FROM session_start_event e WHERE e.project_id=$1 AND e.cause<>'OK' AND e.occurred_at>=$2 ORDER BY e.seq`, from);
    const tasks: string[] = (await this.rows(`SELECT task_id FROM task_session_assignment_revision WHERE project_id=$1 AND state='assigned' AND updated_at>=$2 AND updated_at<$3
      UNION SELECT task_id FROM session_line_entry WHERE project_id=$1 AND appended_at>=$2 AND appended_at<$3
      UNION SELECT task_id FROM task_handoff_revision WHERE project_id=$1 AND state='assigned' AND at>=$2 AND at<$3
      UNION SELECT task_id FROM runtime_run WHERE project_id=$1 AND created_at>=$2 AND created_at<$3
      UNION SELECT task_id FROM session_start_event WHERE project_id=$1 AND source='refusal' AND occurred_at>=$2 AND occurred_at<$3
      UNION SELECT unnest($4::uuid[])`, from, to, [...new Set([...stalls.map(x => x.next_task_id), ...turns.map(x => x.task_id), ...stops.map(x => x.task_id)].filter(Boolean))])).map(x => x.task_id);
    const steps = await this.rows(`SELECT task_id,updated_at AS at,CASE state WHEN 'released' THEN 'released' ELSE 'dispatched' END AS kind,CASE target_kind WHEN 'owned' THEN '' ELSE 'outside:' END||target_id AS holder,
          target_kind='owned' AS session FROM task_session_assignment_revision WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND state IN ('assigned','released')
      UNION ALL SELECT task_id,appended_at,'lined',session_id::text,true FROM session_line_entry WHERE project_id=$1 AND task_id=ANY($2::uuid[])
      -- One the Session gave back is out of its hands; one the Leader took out of the line may still be assigned.
      UNION ALL SELECT task_id,updated_at,CASE WHEN withdrawn_reason LIKE 'returned: %' THEN 'released' ELSE 'unlined' END,session_id::text,true
        FROM session_line_entry WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND state='withdrawn'
      UNION ALL SELECT task_id,at,CASE state WHEN 'assigned' THEN 'dispatched' ELSE 'released' END,'person:'||recipient_actor_id,false
        FROM task_handoff_revision WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND state IN ('assigned','returned','released')
      UNION ALL SELECT task_id,created_at,'dispatched',session_id::text,true FROM runtime_run WHERE project_id=$1 AND task_id=ANY($2::uuid[])
      -- Refused before there was a Run.
      UNION ALL SELECT task_id,occurred_at,'refused',session_id::text,true FROM session_start_event WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND source='refusal'
      UNION ALL SELECT task_id,created_at,'delivered',NULL,NULL FROM delivery WHERE project_id=$1 AND task_id=ANY($2::uuid[])
      UNION ALL SELECT task_id,created_at,'sentBack',NULL,NULL FROM task_live_use WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND result='bad'
      UNION ALL SELECT task_id,created_at,'closed',NULL,NULL FROM task_revision WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND state IN ('done','cancelled')`, tasks);
    const judged = await this.rows(`SELECT c.task_id,c.created_at,c.result,c.review_verdict,c.condition_review,${flowNameOf("c.task_id")} AS flow_name
      FROM consumer_observation c WHERE c.project_id=$1 AND c.task_id=ANY($2::uuid[]) AND c.result<>'used'`, tasks);
    const titles = await this.rows("SELECT task_id,title FROM task WHERE project_id=$1 AND task_id=ANY($2::uuid[])", tasks);
    const ended = (at: Date | null) => at ? iso(at) : null;
    return { stalls: stalls.map(x => ({ sessionId: x.session_id, cause: x.cause, from: iso(x.started_at), until: ended(x.resolved_at), sourceId: x.source_id, nextTaskId: x.next_task_id })),
      turns: turns.map(x => ({ id: x.id, sessionId: x.session_id, taskId: x.task_id, from: iso(x.began), until: ended(x.ended), state: x.state, category: x.category, begun: x.begun, since: iso(x.since) })),
      stops: stops.map(x => ({ turnId: x.id, sessionId: x.session_id, taskId: x.task_id, by: x.stopped_by, at: iso(x.at), expected: x.expected })),
      holds: holds.map(x => ({ sessionId: x.session_id, category: x.category, from: iso(x.opened_at), until: ended(x.released_at) })),
      opened: opened.map(x => ({ sessionId: x.session_id, at: iso(x.created_at) })),
      startFailures: failures.map(x => ({ sessionId: x.session_id, taskId: x.task_id, cause: x.cause, from: iso(x.occurred_at), until: ended(x.started) })),
      titles: new Map(titles.map(x => [x.task_id, x.title])),
      steps: [...steps.map(x => ({ taskId: x.task_id, at: iso(x.at), kind: x.kind, ...(x.holder === null ? {} : { to: x.holder, session: x.session }) }) as WorkStep),
        ...judged.map(x => ({ taskId: x.task_id, at: iso(x.created_at), flowName: x.flow_name ?? null, result: x.result, reviewVerdict: x.review_verdict ?? null, conditionReview: x.condition_review ?? undefined }))
          .filter(sentBack).map(({ taskId, at }) => ({ taskId, at, kind: "sentBack" }) as WorkStep)] };
  }
}
