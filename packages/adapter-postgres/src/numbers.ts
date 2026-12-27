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
/** What happened to a Task, as far as it says in whose hands it was. */
export type WorkStep = { taskId: string; at: string } & (
  | { kind: "dispatched"; sessionId: string | null } | { kind: "released" } | { kind: "delivered" } | { kind: "sentBack" } | { kind: "closed" });
/** One Session that stood still, from when until when; null: it still does. */
export interface SessionStall { sessionId: string; cause: string; from: string; to: string | null }
/** Three starts in a row failed on this Task for one cause. */
export interface StartFailure { sessionId: string; taskId: string; cause: string; at: string }
export interface WorkRecorded { steps: WorkStep[]; stalls: SessionStall[]; startFailures: StartFailure[]; titles: Map<string, string> }
/** The observations of a Task's Deliveries, for the caller to say which of them send back. */
export interface JudgedStep { taskId: string; at: string; flowName: string | null; result: "used" | "failed" | "notUsed"; reviewVerdict: "pass" | "changes" | "reject" | "owner" | null; conditionReview: unknown }

const iso = (value: Date | string): string => new Date(value).toISOString();
/** A Task's agreements stand on the last revision that wrote them: starting, a Run and a Delivery each write one without. */
const flowNameOf = (task: string) => `(SELECT a.flow_name FROM task_proposal a JOIN task_revision ar ON ar.project_id=a.project_id AND ar.task_id=a.task_id AND ar.revision_id=a.task_revision_id
  WHERE a.project_id=$1 AND a.task_id=${task} ORDER BY ar.version DESC LIMIT 1)`;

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

  /** How many groups that are not retired this identity is the assistant of. */
  async groupsServedBy(actorId: string): Promise<number> {
    return (await this.pool.query(`SELECT count(DISTINCT g.group_id)::int AS n FROM message_group g JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id
      WHERE g.project_id=$1 AND g.state<>'retired' AND s.actor_id=$2`, [this.projectId, actorId])).rows[0].n;
  }
}

export class NumbersReads {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  private async rows(sql: string, ...values: unknown[]) { return (await this.client.query(sql, [this.projectId, ...values])).rows; }
  /** Since when this database has the table something is written into. Before that, nothing written says nothing. */
  private async tableSince(migration: string): Promise<string | null> {
    const found = (await this.client.query("SELECT run_on FROM pgmigrations WHERE name=$1", [migration])).rows[0];
    return found ? iso(found.run_on) : null;
  }

  /** Since when Turns of group assistants are looked at; null: never. It is the project that turns it on. */
  async platformSince(): Promise<string | null> {
    const found = (await this.rows("SELECT min(turn_started_at) AS since FROM group_turn_observation WHERE project_id=$1"))[0].since;
    return found ? iso(found) : null;
  }
  /** Since when a Session that stands still is written down. */
  stallsSince() { return this.tableSince("154_session_stall_attention"); }
  /** Since when a Delivery is handed over and its real use is asked for. */
  usesSince() { return this.tableSince("200_live_use"); }

  async platformTurns({ from, to }: NumbersWindow, code: string): Promise<PlatformTurns> {
    const [seen] = await this.rows(`SELECT count(*) FILTER (WHERE read_state='read' AND platform_results>0)::int AS asked, count(*) FILTER (WHERE read_state='unreadable')::int AS unreadable
      FROM group_turn_observation WHERE project_id=$1 AND turn_started_at>=$2 AND turn_started_at<$3`, from, to);
    const [missed] = await this.rows(`SELECT count(DISTINCT (p.session_id,p.native_turn_id))::int AS n FROM session_message_processing p
      WHERE p.project_id=$1 AND p.started_at>=$2 AND p.started_at<$3 AND p.state IN ('completed','failed') AND p.native_turn_id IS NOT NULL
        AND p.session_id IN (SELECT session_id FROM message_group WHERE project_id=$1 UNION SELECT session_id FROM group_turn_observation WHERE project_id=$1)
        AND NOT EXISTS (SELECT 1 FROM group_turn_observation o WHERE o.project_id=p.project_id AND o.session_id=p.session_id AND o.turn_id=p.native_turn_id)`, from, to);
    const hits = await this.rows(`SELECT o.session_id,o.turn_id,o.turn_started_at,count(*)::int AS times FROM group_turn_observation o
      JOIN group_problem_occurrence p ON p.project_id=o.project_id AND p.session_id=o.session_id AND p.turn_id=o.turn_id
      WHERE o.project_id=$1 AND o.turn_started_at>=$2 AND o.turn_started_at<$3 AND o.read_state='read' AND o.platform_results>0 AND p.error_code=$4
      GROUP BY o.session_id,o.turn_id,o.turn_started_at ORDER BY o.turn_started_at DESC,o.turn_id`, from, to, code);
    return { of: seen.asked, unreadable: seen.unreadable, unseen: missed.n,
      hits: hits.map(x => ({ sessionId: x.session_id, turnId: x.turn_id, at: iso(x.turn_started_at), times: x.times })) };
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
   * What `stalledWork` needs of the windows: every step of each Task sent out in one of them, and of each one a Session had that stood still since `from`.
   * `sentBack` says which observations send back. The owner's own Sessions are left out: nobody is told of them.
   */
  async work({ from, to }: NumbersWindow, sentBack: (step: JudgedStep) => boolean): Promise<WorkRecorded> {
    const stalls = await this.rows(`SELECT i.session_id,i.cause,i.started_at,i.resolved_at FROM session_stall_incident i
      WHERE i.project_id=$1 AND (i.resolved_at IS NULL OR i.resolved_at>$2) AND NOT EXISTS (SELECT 1 FROM own_session o WHERE o.project_id=i.project_id AND o.session_id=i.session_id)
      ORDER BY i.started_at,i.attention_id`, from);
    const failures = await this.rows(`SELECT session_id,task_id,cause,created_at FROM session_attention WHERE project_id=$1 AND task_id IS NOT NULL AND created_at>=$2 ORDER BY created_at,attention_id`, from);
    const tasks: string[] = (await this.rows(`SELECT task_id FROM task_session_assignment_revision WHERE project_id=$1 AND state='assigned' AND updated_at>=$2 AND updated_at<$3
      UNION SELECT task_id FROM runtime_run WHERE project_id=$1 AND task_id IS NOT NULL AND created_at>=$2 AND created_at<$3
      UNION SELECT task_id FROM task_session_assignment_revision WHERE project_id=$1 AND target_kind='owned' AND target_id=ANY($4::uuid[])
      UNION SELECT task_id FROM runtime_run WHERE project_id=$1 AND task_id IS NOT NULL AND session_id=ANY($4::uuid[])`, from, to, [...new Set(stalls.map(x => x.session_id))])).map(x => x.task_id);
    const steps = await this.rows(`SELECT task_id,updated_at AS at,CASE state WHEN 'released' THEN 'released' ELSE 'dispatched' END AS kind,CASE WHEN target_kind='owned' THEN target_id END AS session_id
        FROM task_session_assignment_revision WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND state IN ('assigned','released')
      UNION ALL SELECT task_id,created_at,'dispatched',session_id FROM runtime_run WHERE project_id=$1 AND task_id=ANY($2::uuid[])
      UNION ALL SELECT task_id,created_at,'delivered',NULL FROM delivery WHERE project_id=$1 AND task_id=ANY($2::uuid[])
      UNION ALL SELECT task_id,created_at,'sentBack',NULL FROM task_live_use WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND result='bad'
      UNION ALL SELECT task_id,created_at,'closed',NULL FROM task_revision WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND state IN ('done','cancelled')`, tasks);
    const judged = await this.rows(`SELECT c.task_id,c.created_at,c.result,c.review_verdict,c.condition_review,${flowNameOf("c.task_id")} AS flow_name
      FROM consumer_observation c WHERE c.project_id=$1 AND c.task_id=ANY($2::uuid[]) AND c.result<>'used'`, tasks);
    const titles = await this.rows("SELECT task_id,title FROM task WHERE project_id=$1 AND task_id=ANY($2::uuid[])", tasks);
    return { stalls: stalls.map(x => ({ sessionId: x.session_id, cause: x.cause, from: iso(x.started_at), to: x.resolved_at ? iso(x.resolved_at) : null })),
      startFailures: failures.map(x => ({ sessionId: x.session_id, taskId: x.task_id, cause: x.cause, at: iso(x.created_at) })),
      titles: new Map(titles.map(x => [x.task_id, x.title])),
      steps: [...steps.map(x => ({ taskId: x.task_id, at: iso(x.at), kind: x.kind, ...(x.kind === "dispatched" ? { sessionId: x.session_id ?? null } : {}) }) as WorkStep),
        ...judged.map(x => ({ taskId: x.task_id, at: iso(x.created_at), flowName: x.flow_name ?? null, result: x.result, reviewVerdict: x.review_verdict ?? null, conditionReview: x.condition_review ?? undefined }))
          .filter(sentBack).map(({ taskId, at }) => ({ taskId, at, kind: "sentBack" }) as WorkStep)] };
  }
}
