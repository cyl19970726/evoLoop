import { createHash } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { ownSessionWrittenFor } from "@evoloop/contracts/own-session-fix";
import { ownSessionMergedWords, ownSessionNoted, type OwnSessionModelNow, type OwnSessionNaming, type OwnSessionOperation, type OwnSessionPullRequestFixRecord, type OwnSessionQuestionNow, type OwnSessionQuestionRecord, type OwnSessionRecord, type OwnSessionReviewRecord, type OwnSessionReviewStepRecord, type OwnSessionStore, type OwnSessionTurn, type OwnSessionTurnEnd, type OwnSessionWord } from "@evoloop/contracts/own-session-store";
import type { OwnSessionPullRequest } from "@evoloop/contracts/own-sessions";
import { pullRequestUrl } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import { NEVER_STARTED_FAILURE_CATEGORY } from "@evoloop/contracts/session-messages";
import { UNREADABLE_THREAD, type RuntimeProvider } from "@evoloop/contracts/runtime";
import { addQuestion, questionAsks, questionsOf, settleQuestion } from "./own-session-questions.js";
import { addReview, endReviewSteps, lastReview, reviewBefore, reviewById, reviewRounds, reviewsDone, reviewStep, reviewSteps, reviewStepsSoFar, saidByOwner, updateReview, writeReviewSteps } from "./own-session-reviews.js";
import { addFix, lastFix, updateFix } from "./own-session-fixes.js";

/** The Task a pull request of an own Session is registered as: the same pull request is the same Task, whichever Session it was opened from. */
export function pullRequestTaskId(projectId: string, url: string): string {
  const hex = createHash("sha256").update(["own-pr-task", projectId, pullRequestUrl(url) ?? url].join("\u0000")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/**
 * Of these Tasks, those whose pull request was merged. Two records say so, and neither is ever taken back: the Session's own, which knows its newest pull
 * request only, and what the service wrote on the Task when it saw it, also under whatever was written there since; the same words of anybody else are not it. `at`: when it first wrote so; null: it
 * never did, as where the Leader had words of his own there already.
 */
export async function mergedPullRequestTasks(db: Pick<PoolClient, "query">, projectId: string, taskIds: readonly string[]): Promise<Map<string, { at: string | null }>> {
  if (!taskIds.length) return new Map();
  const asked = new Set(taskIds), recorded = await db.query("SELECT pull_request_url FROM own_session WHERE project_id=$1 AND pull_request_state='merged'", [projectId]);
  const found = new Map<string, { at: string | null }>(recorded.rows.map(row => pullRequestTaskId(projectId, row.pull_request_url)).filter(id => asked.has(id)).map(id => [id, { at: null }]));
  const noted = await db.query(`SELECT task_id::text AS task_id,min(created_at) AS at FROM task_attention_follow_up_revision
    WHERE project_id=$1 AND task_id=ANY($2::uuid[]) AND action_taken=ANY($3::text[]) AND reason=$4 GROUP BY task_id`, [projectId, taskIds, ownSessionMergedWords, ownSessionNoted]);
  for (const row of noted.rows) found.set(row.task_id, { at: iso(row.at) });
  return found;
}

/**
 * A column written into a subquery must say its table. Without it the subquery's own column of that name answers, the condition
 * compares a row with itself, and every row is taken for an own Session's. A parameter ($1) needs none.
 */
function withTable(...columns: string[]): void {
  const bare = columns.find(column => !/^(\$\d+|[a-z_]+\.[a-z_]+)$/.test(column));
  if (bare !== undefined) throw new Error(`an own-Session filter needs the table of its column: ${bare}`);
}
/**
 * SQL that leaves the owner's own Sessions out of what lists or judges the team's: by the Role a `runtime_session` row
 * carries, or by the Session's ID where the row is not at hand. Arguments are parameters or `table.column`, written in this package.
 */
export const teamRoleSql = (project: string, role: string) => {
  withTable(project, role);
  return `NOT EXISTS (SELECT 1 FROM own_session_role own_role WHERE own_role.project_id=${project} AND own_role.role_id::text=${role}::text)`;
};
export const teamSessionSql = (project: string, session: string) => {
  withTable(project, session);
  return `NOT EXISTS (SELECT 1 FROM runtime_session own_run JOIN own_session_role own_role ON own_role.project_id=own_run.project_id
    AND own_role.role_id::text=own_run.role_id WHERE own_run.project_id=${project} AND own_run.session_id=${session})`;
};

/**
 * Who reads an own Session: who opened it, by whichever Session its seat has or had. This is the one rule, in SQL for the reads
 * that pick their own rows; `ownOpeners` answers the same for whoever holds IDs.
 */
export const openedBySql = (project: string, session: string, actor: string) => {
  withTable(project, session, actor);
  return `EXISTS (SELECT 1 FROM own_session opened WHERE opened.project_id=${project} AND opened.owner_actor_id=${actor} AND (opened.session_id=${session}
    OR EXISTS (SELECT 1 FROM agent_seat_tenure had WHERE had.project_id=opened.project_id AND had.seat_id=opened.seat_id AND had.session_id=${session})))`;
};

/**
 * Which of these IDs are an own Session's, and who opened it. An ID may be the own Session, its seat, a Session the seat has or
 * had, something said or done in one, a question put to the team from it, or the Role kept for own Sessions, which the team's Role list leaves out too.
 */
export async function ownOpeners(db: Pick<Pool, "query">, projectId: string, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query(`WITH named AS (SELECT DISTINCT unnest($2::uuid[]) AS id),
    about AS (
      SELECT id,id AS session_id FROM named
      UNION ALL SELECT n.id,x.session_id FROM named n JOIN session_message x ON x.project_id=$1 AND x.message_id=n.id
      UNION ALL SELECT n.id,x.session_id FROM named n JOIN session_direct_input x ON x.project_id=$1 AND x.input_id=n.id
      UNION ALL SELECT n.id,x.session_id FROM named n JOIN runtime_run x ON x.project_id=$1 AND x.run_id=n.id
      UNION ALL SELECT n.id,x.session_id FROM named n JOIN session_native_input_request x ON x.project_id=$1 AND x.input_request_id=n.id
    )
    SELECT a.id,o.owner_actor_id FROM about a JOIN own_session o ON o.project_id=$1 AND (a.id IN (o.own_session_id,o.seat_id,o.role_id)
      OR o.session_id=a.session_id
      OR EXISTS (SELECT 1 FROM agent_seat_tenure had WHERE had.project_id=$1 AND had.seat_id=o.seat_id AND had.session_id=a.session_id)
      OR EXISTS (SELECT 1 FROM agent_seat_message said WHERE said.project_id=$1 AND said.seat_id=o.seat_id AND said.message_id=a.id)
      OR EXISTS (SELECT 1 FROM own_session_question asked WHERE asked.project_id=$1 AND asked.own_session_id=o.own_session_id AND asked.question_id=a.id))`,
  [projectId, ids]);
  return new Map(rows.map(r => [r.id as string, r.owner_actor_id as string]));
}

const iso = (value: Date | string): string => value instanceof Date ? value.toISOString() : value;
const record = (r: QueryResultRow): OwnSessionRecord => ({
  projectId: r.project_id, id: r.own_session_id, seatId: r.seat_id, sessionId: r.session_id, roleId: r.role_id,
  title: r.title, mode: r.mode,
  repository: r.repository_id ? { id: r.repository_id, name: r.repository_name, path: r.repository_path } : null,
  branch: r.branch, baseRef: r.base_ref, baseCommit: r.base_commit, cwd: r.cwd, model: r.model, modelName: r.model_name, effort: r.effort, modelChange: r.model_change,
  runtime: r.runtime_provider, state: r.state, problem: r.problem, endHow: r.end_how, prepared: r.prepared,
  firstMessageId: r.first_message_id, owner: r.owner_actor_id, pullRequestMessageId: r.pull_request_message_id,
  pullRequest: r.pull_request_number ? { number: r.pull_request_number, url: r.pull_request_url, state: r.pull_request_state } : null,
  attempts: r.attempts, version: r.version, createdAt: iso(r.created_at), lastAt: iso(r.last_at), endTree: r.end_tree, removing: r.removing,
});

export class PgOwnSessions implements OwnSessionStore {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  private scope(projectId: string) { if (projectId !== this.projectId) throw new DomainError("PROJECT_SCOPE", "this Session belongs to another project"); }

  async get(id: string) {
    const r = await this.client.query("SELECT * FROM own_session WHERE project_id=$1 AND own_session_id=$2", [this.projectId, id]);
    return r.rows[0] ? record(r.rows[0]) : null;
  }
  async list() {
    const r = await this.client.query("SELECT * FROM own_session WHERE project_id=$1 ORDER BY last_at DESC,own_session_id", [this.projectId]);
    return r.rows.map(record);
  }
  async following() {
    const r = await this.client.query(`SELECT * FROM own_session WHERE project_id=$1 AND pull_request_number IS NOT NULL
      AND (pull_request_state='open' OR pull_request_state='closed' AND state<>'ended')
      ORDER BY own_session_id`, [this.projectId]);
    return r.rows.map(record);
  }
  async unrecorded() {
    const r = await this.client.query(`SELECT s.*,t.at AS turn_at FROM own_session s CROSS JOIN LATERAL (SELECT max(started_at) AS at FROM session_message_processing
        WHERE project_id=s.project_id AND session_id=s.session_id AND native_turn_id IS NOT NULL AND state NOT IN ('dispatching','running','unknown')) t
      WHERE s.project_id=$1 AND s.state IN ('open','kept') AND s.branch IS NOT NULL AND s.pull_request_message_id IS NULL AND t.at IS NOT NULL
        AND (s.pull_request_number IS NULL OR s.pull_request_state<>'open' OR s.problem IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM session_message_processing WHERE project_id=s.project_id AND session_id=s.session_id AND state IN ('dispatching','running'))
      ORDER BY s.own_session_id`, [this.projectId]);
    return r.rows.map(row => ({ record: record(row), turn: iso(row.turn_at) }));
  }
  openers(ids: readonly string[]) { return ownOpeners(this.client, this.projectId, ids); }
  async operation(operationId: string): Promise<OwnSessionOperation | null> {
    const r = (await this.client.query("SELECT * FROM own_session_operation WHERE project_id=$1 AND operation_id=$2", [this.projectId, operationId])).rows[0];
    return r ? { operationId: r.operation_id, ownSessionId: r.own_session_id, action: r.action, requestHash: r.request_hash, createdAt: iso(r.created_at) } : null;
  }
  async askedForPullRequest(id: string) {
    return !!(await this.client.query(`SELECT 1 FROM own_session_operation WHERE project_id=$1 AND own_session_id=$2 AND action='pull_request'
      UNION ALL SELECT 1 FROM own_session WHERE project_id=$1 AND own_session_id=$2 AND end_how='pull_request' LIMIT 1`, [this.projectId, id])).rowCount;
  }
  async deliveredBy(value: OwnSessionPullRequest) {
    const r = await this.client.query("SELECT task_id,artifact_ref FROM delivery WHERE project_id=$1 AND artifact_ref ~* ('/pull/' || $2::text || '([/?#].*)?$') ORDER BY created_at DESC,delivery_id DESC",
      [this.projectId, value.number]);
    return r.rows.find(row => pullRequestUrl(row.artifact_ref) === pullRequestUrl(value.url))?.task_id ?? null;
  }
  async roleFor(runtime: RuntimeProvider) {
    const r = await this.client.query("SELECT role_id FROM own_session_role WHERE project_id=$1 AND runtime_provider=$2", [this.projectId, runtime]);
    return (r.rows[0]?.role_id as string | undefined) ?? null;
  }
  async roleIds() {
    const r = await this.client.query("SELECT role_id FROM own_session_role WHERE project_id=$1", [this.projectId]);
    return r.rows.map(row => row.role_id as string);
  }
  async activity(sessionId: string): Promise<ProjectSessionState> {
    const r = await this.client.query("SELECT project_session_state($1,$2) AS state", [this.projectId, sessionId]);
    return (r.rows[0]?.state as ProjectSessionState | null) ?? "starting";
  }
  async modelNow(sessionId: string): Promise<OwnSessionModelNow | null> {
    // A Turn is asked with the revision that stood when it was taken up. A message or a Run no Turn was begun for says nothing.
    const r = await this.client.query(`SELECT p.model,p.reasoning_effort,p.created_at,h.activation_state='rejected' AS rejected,
        COALESCE(p.created_at<=GREATEST((SELECT max(t.started_at) FROM session_message_processing t WHERE t.project_id=h.project_id AND t.session_id=h.session_id AND t.native_turn_id IS NOT NULL),
          (SELECT max(t.created_at) FROM runtime_run t WHERE t.project_id=h.project_id AND t.session_id=h.session_id AND t.native_turn_id IS NOT NULL)),false) AS begun,l.model AS last_model,l.reasoning_effort AS last_effort,l.state AS last_state
      FROM session_execution_profile h JOIN session_execution_profile_revision p ON p.project_id=h.project_id AND p.session_id=h.session_id AND p.revision_id=h.revision_id
      LEFT JOIN LATERAL (SELECT q.model,q.reasoning_effort,CASE t.state WHEN 'interrupted' THEN 'failed' WHEN 'requested' THEN 'dispatching' ELSE t.state END AS state
        FROM (SELECT started_at AS at,state FROM session_message_processing WHERE project_id=h.project_id AND session_id=h.session_id AND native_turn_id IS NOT NULL AND started_at<p.created_at
          UNION ALL SELECT created_at,state FROM runtime_run WHERE project_id=h.project_id AND session_id=h.session_id AND native_turn_id IS NOT NULL AND created_at<p.created_at
          ORDER BY at DESC LIMIT 1) t
        JOIN session_execution_profile_revision q ON q.project_id=h.project_id AND q.session_id=h.session_id AND q.created_at<=t.at ORDER BY q.version DESC LIMIT 1) l ON true
      WHERE h.project_id=$1 AND h.session_id=$2`, [this.projectId, sessionId]), row = r.rows[0];
    return row?.model ? { model: row.model, effort: row.reasoning_effort, since: iso(row.created_at)!, begun: row.begun, rejected: row.rejected,
      last: row.last_model ? { model: row.last_model, effort: row.last_effort, state: row.last_state } : null } : null;
  }
  async turnsSince(sessionId: string, at: string): Promise<OwnSessionTurnEnd[]> {
    const r = await this.client.query(`SELECT message_id::text AS message_id,native_turn_id,state,failure,failure_category,interrupt_operation_id IS NOT NULL AS stopped
      FROM session_message_processing WHERE project_id=$1 AND session_id=$2 AND started_at>=$3 ORDER BY started_at DESC,processing_id LIMIT 10`, [this.projectId, sessionId, at]);
    return r.rows.map(row => ({ messageId: row.message_id, nativeTurnId: row.native_turn_id, state: row.state, failure: row.failure, failureCategory: row.failure_category, stopped: row.stopped }));
  }
  async repliedAt(sessionId: string) {
    // Nothing is written on it once it is over: `updated_at` is when it ended. Words the engine never began a Turn for are none, and take no reply away.
    const r = await this.client.query(`SELECT state,updated_at FROM session_message_processing WHERE project_id=$1 AND session_id=$2 AND state IN ('completed','failed')
        AND native_turn_id IS NOT NULL AND failure_category IS DISTINCT FROM $3
      ORDER BY started_at DESC,updated_at DESC LIMIT 1`, [this.projectId, sessionId, NEVER_STARTED_FAILURE_CATEGORY]);
    return r.rows[0]?.state === "completed" ? iso(r.rows[0].updated_at) : null;
  }
  async lastSaid(seatId: string) {
    const r = await this.client.query(`SELECT greatest((SELECT max(created_at) FROM agent_seat_message WHERE project_id=$1 AND seat_id=$2),
      (SELECT max(q.asked_at) FROM own_session_question q JOIN own_session o USING(project_id,own_session_id) WHERE q.project_id=$1 AND o.seat_id=$2)) AS at`, [this.projectId, seatId]);
    return r.rows[0]?.at ? iso(r.rows[0].at) : null;
  }
  async messagesSince(sessionId: string, at: string | null, limit: number) {
    const r = await this.client.query(`SELECT message_id::text AS id,operation_id::text AS operation_id FROM session_message
      WHERE project_id=$1 AND session_id=$2 AND target_kind='owned' AND ($3::timestamptz IS NULL OR created_at>$3) ORDER BY created_at DESC,message_id LIMIT $4`, [this.projectId, sessionId, at, limit]);
    return r.rows.map(row => ({ projectId: this.projectId, id: row.id as string, operationId: row.operation_id as string }));
  }
  async waiting(sessionId: string) {
    const r = await this.client.query(`SELECT EXISTS(SELECT 1 FROM session_native_input_request
      WHERE project_id=$1 AND session_id=$2 AND state='pending' AND supported) AS waiting`, [this.projectId, sessionId]);
    return r.rows[0].waiting as boolean;
  }
  questions(id: string) { return questionsOf(this.client, this.projectId, id); }
  asks(messageId: string) { return questionAsks(this.client, this.projectId, messageId); }
  async addQuestion(v: OwnSessionQuestionRecord) { this.scope(v.projectId); await addQuestion(this.client, v); }
  pullRequestFix(id: string) { return lastFix(this.client, this.projectId, id); }
  addPullRequestFix(v: OwnSessionPullRequestFixRecord) { this.scope(v.projectId); return addFix(this.client, v); }
  updatePullRequestFix(v: OwnSessionPullRequestFixRecord) { this.scope(v.projectId); return updateFix(this.client, v); }
  review(id: string) { return lastReview(this.client, this.projectId, id); }
  reviewById(reviewId: string) { return reviewById(this.client, this.projectId, reviewId); }
  reviewBefore(id: string, reviewId: string) { return reviewBefore(this.client, this.projectId, id, reviewId); }
  reviewsDone(id: string) { return reviewsDone(this.client, this.projectId, id); }
  reviewRounds(id: string) { return reviewRounds(this.client, this.projectId, id); }
  reviewSteps(reviewId: string, cursor: number) { return reviewSteps(this.client, this.projectId, reviewId, cursor); }
  reviewStep(reviewId: string, n: number) { return reviewStep(this.client, this.projectId, reviewId, n); }
  reviewStepsSoFar(reviewId: string) { return reviewStepsSoFar(this.client, this.projectId, reviewId); }
  async writeReviewSteps(projectId: string, reviewId: string, steps: readonly OwnSessionReviewStepRecord[]) { this.scope(projectId); await writeReviewSteps(this.client, projectId, reviewId, steps); }
  async endReviewSteps(projectId: string, reviewId: string) { this.scope(projectId); await endReviewSteps(this.client, projectId, reviewId); }
  addReview(v: OwnSessionReviewRecord) { this.scope(v.projectId); return addReview(this.client, v); }
  updateReview(v: OwnSessionReviewRecord, over = false) { this.scope(v.projectId); return updateReview(this.client, v, over); }
  saidByOwner(id: string) { return saidByOwner(this.client, this.projectId, id); }
  settleQuestion(v: OwnSessionQuestionNow) { this.scope(v.projectId); return settleQuestion(this.client, v); }

  async naming(id: string, since: string): Promise<OwnSessionNaming | null> {
    const r = (await this.client.query(`SELECT f.content AS first,to_json(f.created_at) AS first_at,n.at AS renamed_at,
        (SELECT p.native_turn_id FROM session_message_processing p WHERE p.project_id=s.project_id AND p.session_id=s.session_id AND p.state='completed'
          AND p.native_turn_id IS NOT NULL AND p.interrupt_operation_id IS NULL ORDER BY p.started_at,p.processing_id LIMIT 1) AS turn,
        (SELECT json_agg(json_build_object('messageId',m.message_id,'text',m.content,'at',m.created_at) ORDER BY m.created_at,m.position) FROM agent_seat_message m
          WHERE m.project_id=s.project_id AND m.seat_id=s.seat_id AND m.sender_actor_id=s.owner_actor_id AND m.state='sent' AND m.updated_at>=$3 AND NOT EXISTS (SELECT 1 FROM unnest($4::text[]) lead WHERE starts_with(m.content,lead))
            AND (n.at IS NULL OR m.created_at>n.at)) AS said
      FROM own_session s LEFT JOIN agent_seat_message f ON f.project_id=s.project_id AND f.message_id=s.first_message_id
        CROSS JOIN LATERAL (SELECT max(o.created_at) AS at FROM own_session_operation o WHERE o.project_id=s.project_id AND o.own_session_id=s.own_session_id AND o.action='rename') n
      WHERE s.project_id=$1 AND s.own_session_id=$2`, [this.projectId, id, since, ownSessionWrittenFor])).rows[0];
    return r ? { since, renamedAt: r.renamed_at ? iso(r.renamed_at) : null, first: r.first, firstAt: r.first_at, turn: r.turn, said: r.said ?? [] } : null;
  }
  async unsent(seatId: string, sessionId: string): Promise<OwnSessionWord[]> {
    const r = await this.client.query(`SELECT * FROM (
        SELECT message_id::text AS message_id,content,NULL::text AS session_message_id,version,ordered_at AS at FROM agent_seat_message
          WHERE project_id=$1 AND seat_id=$2 AND state='held'
        UNION ALL
        SELECT coalesce(s.message_id,m.message_id)::text,coalesce(s.content,m.content),m.message_id::text,m.version,m.created_at
          FROM session_message m LEFT JOIN agent_seat_message s
            ON s.project_id=m.project_id AND s.session_message_id=m.message_id AND s.state='sent'
          WHERE m.project_id=$1 AND m.session_id=$3 AND m.target_kind='owned' AND m.state IN ('queued','manual_pending')
      ) waiting ORDER BY at,message_id`, [this.projectId, seatId, sessionId]);
    return r.rows.map(row => ({ messageId: row.message_id, text: row.content, sessionMessageId: row.session_message_id, version: row.version }));
  }

  async unfinishedTurns(sessionId: string): Promise<OwnSessionTurn[]> {
    const r = await this.client.query(`SELECT message_id::text AS message_id,state FROM session_message_processing
        WHERE project_id=$1 AND session_id=$2 AND state IN ('dispatching','running','unknown')
      UNION ALL SELECT NULL,state FROM runtime_run
        WHERE project_id=$1 AND session_id=$2 AND state IN ('requested','dispatching','running','unknown')`, [this.projectId, sessionId]);
    return r.rows.map(row => ({ messageId: row.message_id, state: row.state }));
  }

  async stoppedTurn(sessionId: string, since: string): Promise<{ id: string; startedAt: string } | null> {
    const r = await this.client.query(`SELECT processing_id::text AS id,started_at,interrupt_operation_id IS NOT NULL AND (state IN ('completed','failed') OR started_at<$3) AS stopped
      FROM session_message_processing WHERE project_id=$1 AND session_id=$2 ORDER BY started_at DESC,processing_id LIMIT 1`, [this.projectId, sessionId, since]);
    return r.rows[0]?.stopped ? { id: r.rows[0].id as string, startedAt: (r.rows[0].started_at as Date).toISOString() } : null;
  }

  async unreadable(sessionId: string) {
    const r = await this.client.query(`SELECT
      EXISTS(SELECT 1 FROM session_message WHERE project_id=$1 AND session_id=$2 AND target_kind='owned' AND state='queued' AND blocked_reason=$3) AS stuck,
      EXISTS(SELECT 1 FROM session_message_processing WHERE project_id=$1 AND session_id=$2 AND native_turn_id IS NOT NULL)
        OR EXISTS(SELECT 1 FROM runtime_run WHERE project_id=$1 AND session_id=$2) AS had_turn`, [this.projectId, sessionId, UNREADABLE_THREAD]);
    return { stuck: r.rows[0].stuck as boolean, hadTurn: r.rows[0].had_turn as boolean };
  }

  private values(v: OwnSessionRecord) {
    return [v.projectId, v.id, v.seatId, v.sessionId, v.roleId, v.title, v.mode, v.repository?.id ?? null, v.repository?.name ?? null,
      v.repository?.path ?? null, v.branch, v.baseRef, v.baseCommit, v.cwd, v.model, v.modelName, v.runtime, v.state, v.problem, v.endHow,
      v.prepared, v.firstMessageId, v.owner, v.pullRequestMessageId, v.pullRequest?.number ?? null, v.pullRequest?.url ?? null,
      v.pullRequest?.state ?? null, v.attempts, v.version, v.createdAt, v.lastAt, v.endTree, v.removing, v.effort, v.modelChange && JSON.stringify(v.modelChange)];
  }
  async insert(v: OwnSessionRecord) {
    this.scope(v.projectId);
    await this.client.query(`INSERT INTO agent_seat(project_id,seat_id,role_id,name,current_seq,current_session_id,operation_id,create_reason,created_by,created_at,kind)
      VALUES($1,$2,$3,$4,0,NULL,$5,$6,$7,$8,'own')`, [v.projectId, v.seatId, v.roleId, `own ${v.id}`, v.seatId, "使用者自己开的会话", v.owner, v.createdAt]);
    await this.client.query(`INSERT INTO own_session(project_id,own_session_id,seat_id,session_id,role_id,title,mode,repository_id,repository_name,
      repository_path,branch,base_ref,base_commit,cwd,model,model_name,runtime_provider,state,problem,end_how,prepared,first_message_id,
      owner_actor_id,pull_request_message_id,pull_request_number,pull_request_url,pull_request_state,attempts,version,created_at,last_at,end_tree,removing,effort,model_change)
      VALUES(${Array.from({ length: 35 }, (_, n) => `$${n + 1}`).join(",")})`, this.values(v));
  }
  async update(v: OwnSessionRecord) {
    this.scope(v.projectId);
    const r = await this.client.query(`UPDATE own_session SET session_id=$3,title=$4,branch=$5,base_ref=$6,base_commit=$7,state=$8,problem=$9,
      end_how=$10,prepared=$11,pull_request_message_id=$12,pull_request_number=$13,pull_request_url=$14,pull_request_state=$15,attempts=$16,
      version=$17,last_at=$18,end_tree=$19,removing=$20,
      model=$21,model_name=$22,effort=$23,model_change=$24 WHERE project_id=$1 AND own_session_id=$2 AND version=$17-1`,
      [v.projectId, v.id, v.sessionId, v.title, v.branch, v.baseRef, v.baseCommit, v.state, v.problem, v.endHow, v.prepared,
        v.pullRequestMessageId, v.pullRequest?.number ?? null, v.pullRequest?.url ?? null, v.pullRequest?.state ?? null, v.attempts,
        v.version, v.lastAt, v.endTree, v.removing, v.model, v.modelName, v.effort, v.modelChange && JSON.stringify(v.modelChange)]);
    return r.rowCount === 1;
  }
  async announce(id: string) {
    // The row's trigger tells the clients (209); nothing in it changes, so nobody who holds its version loses it.
    await this.client.query("UPDATE own_session SET version=version WHERE project_id=$1 AND own_session_id=$2", [this.projectId, id]);
  }
  async addOperation(v: OwnSessionOperation) {
    await this.client.query(`INSERT INTO own_session_operation(project_id,operation_id,own_session_id,action,request_hash,created_at)
      VALUES($1,$2,$3,$4,$5,$6)`, [this.projectId, v.operationId, v.ownSessionId, v.action, v.requestHash, v.createdAt]);
  }
  async addRole(runtime: RuntimeProvider, roleId: string, createdAt: string) {
    await this.client.query("INSERT INTO own_session_role(project_id,runtime_provider,role_id,created_at) VALUES($1,$2,$3,$4)",
      [this.projectId, runtime, roleId, createdAt]);
  }
}

/** Every own Session that may still run something: not ended, or ended with its runtime Session not yet closed. */
export async function liveOwnSessions(pool: Pick<Pool, "query">): Promise<OwnSessionRecord[]> {
  const r = await pool.query(`SELECT o.* FROM own_session o LEFT JOIN runtime_session s ON s.project_id=o.project_id AND s.session_id=o.session_id
    WHERE o.state<>'ended' OR (s.session_id IS NOT NULL AND s.state<>'closed') ORDER BY o.project_id,o.own_session_id`);
  return r.rows.map(record);
}
