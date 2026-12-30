// What a project does again and again (docs/architecture/contracts.md, 常做的活). Reads only: no table is its own.
import { NEW_TASK_METHOD } from "@evoloop/contracts";
import type { Pool } from "pg";
import { givenPages } from "@evoloop/contracts/work-rules";
import { flowNameOf, NUMBERS_QUERY_MS, type JudgedStep } from "./numbers.js";

/** What somebody said to a Delivery: in trying or reviewing it (`by`: whoever said it), or after using it. In the order it was recorded. */
export type DeliveryAnswer = { deliveryId: string; at: string; by: string } & ({ use: "good" | "bad" } | Pick<JudgedStep, "result" | "reviewVerdict" | "conditionReview">);
export interface TaskOfKind {
  method: string; taskId: string; title: string; flowName: string | null;
  /** Closed as done. */
  closedAt: string | null;
  /** When it was begun for the first time; null: it never was, as far as is known. */
  begunAt: string | null;
  /** SHA-256 of the page of its kind as the Run was given it that handed in first; null: there was none, or it was not written down. */
  pageHash: string | null;
  /** Oldest first, at least one. `failed`: whoever handed it in said themself that it does not work. */
  deliveries: Array<{ deliveryId: string; at: string; by: string; sessionId: string | null; failed: boolean }>;
  answers: DeliveryAnswer[];
}
export interface KindsOfWorkFacts { asOf: string; done: Map<string, number>; unsorted: number; /** The latest `each` of every kind, by when they handed in first, newest first. */ tasks: TaskOfKind[] }

const hash = (method: string, given: string | null | undefined): string | null => given && givenPages(given)?.find(page => page.name === method)?.contentHash || null;
const iso = (value: Date | string): string => new Date(value).toISOString();

/** Every query sees the same moment, none can write, and one that takes too long fails: part of a count is not a count. */
export async function kindsOfWorkFacts(pool: Pool, projectId: string, each: number): Promise<KindsOfWorkFacts> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SELECT set_config('statement_timeout',$1,true)", [String(NUMBERS_QUERY_MS)]);
    const asOf = (await client.query("SELECT now() AS as_of")).rows[0].as_of as Date;
    // Every revision of a Task carries its method along: the current one says it.
    const handedIn = `SELECT t.task_id,t.title,t.state,r.method,min(d.created_at) AS at FROM task t
      JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id
      JOIN delivery d ON d.project_id=t.project_id AND d.task_id=t.task_id
      WHERE t.project_id=$1 AND t.state<>'cancelled' GROUP BY t.task_id,t.title,t.state,r.method`;
    const counted = await client.query(`SELECT method,count(*)::int AS n FROM (${handedIn}) h GROUP BY method`, [projectId]);
    const kind = (method: string | null): method is string => method !== null && method !== NEW_TASK_METHOD;
    const tasks = (await client.query(`SELECT h.*,${flowNameOf("h.task_id")} AS flow_name,
        (SELECT min(b.created_at) FROM task_revision b WHERE b.project_id=$1 AND b.task_id=h.task_id AND b.state='in_progress') AS begun_at,
        CASE WHEN h.state='done' THEN (SELECT max(c.created_at) FROM task_closure c WHERE c.project_id=$1 AND c.task_id=h.task_id) END AS closed_at
      FROM (SELECT x.*,row_number() OVER (PARTITION BY x.method ORDER BY x.at DESC,x.task_id) AS nth FROM (${handedIn}) x WHERE x.method IS NOT NULL AND x.method<>$2) h
      WHERE h.nth<=$3 ORDER BY h.at DESC,h.task_id`, [projectId, NEW_TASK_METHOD, each])).rows, ids = tasks.map(row => row.task_id);
    const deliveries = (await client.query(`SELECT d.task_id,d.delivery_id,d.created_at,COALESCE(d.submitted_by_actor_id,d.actor_id) AS actor_id,d.technical_result,u.session_id,
        (SELECT e.detail FROM runtime_record_event e WHERE e.project_id=d.project_id AND e.run_id=d.run_id AND e.kind='run.methodPages' ORDER BY e.sequence LIMIT 1) AS given FROM delivery d
      LEFT JOIN runtime_run u ON u.project_id=d.project_id AND u.run_id=d.run_id
      WHERE d.project_id=$1 AND d.task_id=ANY($2::uuid[]) ORDER BY d.created_at,d.delivery_id`, [projectId, ids])).rows;
    const answers = (await client.query(`SELECT * FROM (
        SELECT task_id,delivery_id,created_at,sequence,observer AS by,result,review_verdict,condition_review,NULL AS use FROM consumer_observation WHERE project_id=$1 AND delivery_id=ANY($2::uuid[])
        UNION ALL SELECT task_id,delivery_id,created_at,sequence,actor_id,NULL,NULL,NULL,result FROM task_live_use WHERE project_id=$1 AND task_id=ANY($3::uuid[])) a
      ORDER BY created_at,sequence`, [projectId, deliveries.map(row => row.delivery_id), ids])).rows;
    await client.query("COMMIT");
    return { asOf: iso(asOf), done: new Map(counted.rows.filter(row => kind(row.method)).map(row => [row.method, row.n])),
      unsorted: counted.rows.filter(row => !kind(row.method)).reduce((sum, row) => sum + row.n, 0),
      tasks: tasks.map(row => ({ method: row.method, taskId: row.task_id, title: row.title, flowName: row.flow_name ?? null, begunAt: row.begun_at && iso(row.begun_at), pageHash: hash(row.method, deliveries.find(one => one.task_id === row.task_id)?.given), closedAt: row.closed_at && iso(row.closed_at),
        deliveries: deliveries.filter(one => one.task_id === row.task_id).map(one => ({ deliveryId: one.delivery_id, at: iso(one.created_at), by: one.actor_id, sessionId: one.session_id ?? null, failed: one.technical_result === "failed" })),
        answers: answers.filter(one => one.task_id === row.task_id).map(one => ({ deliveryId: one.delivery_id, at: iso(one.created_at), by: one.by,
          ...(one.use ? { use: one.use } : { result: one.result, reviewVerdict: one.review_verdict ?? null, conditionReview: one.condition_review ?? undefined }) })) })) };
  } catch (error) { await client.query("ROLLBACK").catch((failed: Error) => { broken = failed; }); throw error; } finally { client.release(broken); }
}
