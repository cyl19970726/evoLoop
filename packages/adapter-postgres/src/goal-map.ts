// What the goal map (docs/architecture/goal-map.md) reads, in one snapshot. Every Task comes from the task list's own query, so its
// phase and responsible party are the list's; nothing here reads once per Task.
import type { Goal, Stage, StageMilestone, StageReview } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { GoalMeasure } from "@evoloop/contracts/goal-map";
import { readGoalMeasures } from "./goal-measure.js";
import { PgReader } from "./index.js";
import { leaderWorkTaskFromRow, ownSessionHasIt, readMerged, readSchema, readTimingEvents, taskPageSql, withReadSnapshot } from "./work-index.js";

export interface GoalMapTaskFacts {
  task: LeaderWorkTask;
  /** The same rule as the milestones' 真用过 count. */
  usedForReal: boolean;
  usedAt: string | null;
  handedAt: string | null;
  useBy: string | null;
  useDueAt: string | null;
  artifactRef: string | null;
  /** The reader's latest observation of the current delivery. */
  myResult: string | null;
  /** An open decision request or unanswered named question on the Task: the reader's own first, else the oldest. */
  ask: { from: string; at: string; mine: boolean } | null;
  /** The Session it is given to has a Turn under way about it that is not a Run (a message, as on the work board). */
  hasTurn: boolean;
  /** An own Session has it and has not handed in: it is given to nobody, and no Run says so. */
  ownSessionHasIt: boolean;
  /** The Session whose Run the current delivery came from; null when no Run made it, or there is none. */
  ranBy: string | null;
  /** When the current delivery was last looked at (`task.delivery.observationActorId` says by whom). */
  checkedAt: string | null;
}

export interface GoalMapFacts {
  tasks: GoalMapTaskFacts[];
  truncated: boolean;
  goals: Goal[];
  /** By goal id; `setBy` and `by` are member ids here. */
  measures: Map<string, Omit<GoalMeasure, "unreadDays">>;
  stages: Stage[];
  milestones: Map<string, StageMilestone>;
  reviews: Map<string, StageReview[]>;
  /** Display names by member id, role titles by role id, and the role of each session named by a Task. */
  names: Map<string, string>;
  roleTitles: Map<string, string>;
  sessionRoles: Map<string, string>;
}

const iso = (value: unknown): string | null => value === null || value === undefined ? null : new Date(value as string).toISOString();

export async function readGoalMapFacts(pool: Pool, projectId: string, reader: { actorId: string; subject: string | null }, limit: number): Promise<GoalMapFacts> {
  return withReadSnapshot(pool, async db => {
    const client = db as PoolClient;
    const schema = await readSchema(client);
    const page = await client.query(taskPageSql(true, schema), [projectId, limit + 1, 0]);
    const shown: QueryResultRow[] = page.rows.slice(0, limit), merged = await readMerged(client, projectId, shown, schema);
    const rows = shown.map((row): QueryResultRow => ({ ...row, own_merged: merged.get(row.task_id) }));
    const ids = rows.map(row => row.task_id as string);
    const events = await readTimingEvents(client, projectId, ids);
    const observedAt = new Date().toISOString();
    const items = rows.map(row => leaderWorkTaskFromRow({ ...row, timing_events: events.get(row.task_id) ?? [] }, observedAt));
    const deliveries = items.flatMap(item => item.delivery ? [item.delivery.deliveryId] : []);
    const query = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows;

    const delivered = new Map((await query(`SELECT d.delivery_id,d.artifact_ref,r.session_id::text AS session_id FROM delivery d
      LEFT JOIN runtime_run r ON r.project_id=d.project_id AND r.run_id=d.run_id WHERE d.project_id=$1 AND d.delivery_id=ANY($2::uuid[])`,
      [projectId, deliveries])).map(row => [row.delivery_id as string, { ref: row.artifact_ref as string, ranBy: row.session_id as string | null }]));
    const mine = new Map((await query(`SELECT DISTINCT ON (delivery_id) delivery_id,result FROM consumer_observation
      WHERE project_id=$1 AND observer=$2 AND delivery_id=ANY($3::uuid[]) ORDER BY delivery_id,sequence DESC`,
      [projectId, reader.actorId, deliveries])).map(row => [row.delivery_id as string, row.result as string]));
    const used = new Map(schema.liveUse ? (await query(`SELECT DISTINCT ON (task_id) task_id,used_at FROM task_live_use
      WHERE project_id=$1 AND result='good' ORDER BY task_id,sequence DESC`, [projectId])).map(row => [row.task_id as string, iso(row.used_at)]) : []);

    // Who is being asked something about a Task: the same two sources as the 今天 page's decisions, for every recipient.
    const asked = await query(`SELECT task_id,requested_from AS recipient,created_at,$2=ANY(recipient_subjects) AS for_subject FROM decision_request
        WHERE project_id=$1 AND state='open' AND task_id IS NOT NULL AND (expires_at IS NULL OR expires_at>now())
      UNION ALL
      SELECT d.task_id,e.collaboration_payload->>'recipientActorId',e.created_at,true FROM discussion_event e
        JOIN discussion d ON d.project_id=e.project_id AND d.discussion_id=e.discussion_id AND d.kind='task_collaboration'
        WHERE e.project_id=$1 AND e.kind='message' AND e.collaboration_payload->>'kind'='question'
          AND e.collaboration_payload->>'recipientActorId' IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM discussion_event a WHERE a.project_id=e.project_id AND a.discussion_id=e.discussion_id
            AND a.actor_id=e.collaboration_payload->>'recipientActorId' AND (
              (a.kind='message' AND a.collaboration_payload->>'replyToEventId'=e.event_id::text)
              OR (a.kind='receipt' AND a.collaboration_payload->>'messageEventId'=e.event_id::text AND a.collaboration_payload->>'stage' IN ('adopted','resolved'))))
      ORDER BY created_at`, [projectId, reader.subject]);
    const asks = new Map<string, { from: string; at: string; mine: boolean }>();
    for (const row of asked) {
      const own = row.recipient === reader.actorId && row.for_subject === true;
      const held = asks.get(row.task_id);
      if (!held || own && !held.mine) asks.set(row.task_id, { from: row.recipient, at: iso(row.created_at)!, mine: own });
    }

    const turns = new Set((await query(`SELECT DISTINCT m.context_task_id::text AS task_id,p.session_id::text AS session_id
      FROM session_message_processing p JOIN session_message m ON m.project_id=p.project_id AND m.message_id=p.message_id
      WHERE p.project_id=$1 AND p.state IN ('dispatching','running','unknown') AND m.context_task_id IS NOT NULL`, [projectId]))
      .map(row => `${row.task_id} ${row.session_id}`));

    const tasks = rows.map((row, index): GoalMapTaskFacts => {
      const task = items[index]!;
      return {
        task,
        usedForReal: row.completion_boundary === "used" &&
          (row.state === "done" || row.live_use_handed_at !== null && row.live_use_waiting === false && row.live_use_bad === false),
        usedAt: used.get(task.taskId) ?? null,
        handedAt: iso(row.live_use_handed_at),
        useBy: row.live_use_by ?? null,
        useDueAt: iso(row.live_use_due_at),
        artifactRef: task.delivery ? delivered.get(task.delivery.deliveryId)?.ref ?? null : null,
        myResult: task.delivery ? mine.get(task.delivery.deliveryId) ?? null : null,
        ask: asks.get(task.taskId) ?? null,
        hasTurn: task.assignment !== null && task.assignment.state !== "released" && turns.has(`${task.taskId} ${task.assignment.targetId}`),
        ownSessionHasIt: ownSessionHasIt(row, task.phase),
        ranBy: task.delivery ? delivered.get(task.delivery.deliveryId)?.ranBy ?? null : null,
        checkedAt: iso(row.observation_created_at),
      };
    });

    const project = new PgReader(client, projectId);
    const goals: Goal[] = [];
    for (let cursor: string | undefined; ;) {
      const next = await project.listGoals(100, cursor);
      goals.push(...next.items);
      if (!next.nextCursor) break;
      cursor = next.nextCursor;
    }
    const measures = await readGoalMeasures(client, projectId);
    const stages = await project.listStages();
    const reviews = new Map<string, StageReview[]>();
    // Only a reviewed stage's status reads its reviews; there are a few dozen stages at most.
    for (const stage of stages.filter(stage => stage.state === "reviewed")) reviews.set(stage.id, await project.listStageReviews(stage.id));
    const milestones = new Map((await project.listStageMilestones()).map(milestone => [milestone.stageId, milestone]));

    const names = new Map((await project.listMemberNames()).flatMap(member => member.displayName ? [[member.memberId, member.displayName] as const] : []));
    const roleTitles = new Map((await query(`SELECT d.role_id,r.proposal->>'title' AS title FROM role_definition d
      JOIN role_revision r ON r.project_id=d.project_id AND r.role_id=d.role_id AND r.revision_id=d.current_revision_id
      WHERE d.project_id=$1`, [projectId])).flatMap(row => row.title ? [[row.role_id as string, row.title as string] as const] : []));
    const sessions = items.flatMap(item => item.responsible.kind === "session" && item.responsible.id ? [item.responsible.id] : []);
    const sessionRoles = new Map((await query("SELECT session_id::text,role_id::text FROM runtime_session WHERE project_id=$1 AND session_id::text=ANY($2::text[])",
      [projectId, sessions])).map(row => [row.session_id as string, row.role_id as string]));

    return { tasks, truncated: page.rows.length > limit, goals, measures, stages, milestones, reviews, names, roleTitles, sessionRoles };
  });
}
