// What the page of the subscriptions asks beside the book of the gateway (docs/architecture/subscriptions-today.md). Only reads.
import type { Pool } from "pg";

type Queryable = Pick<Pool, "query">;
export interface ThreadSession { thread: string; sessionId: string; roleId: string }
/** The Sessions of this project these threads belong to, also those that are closed. A thread of nobody here is not in the answer. */
export async function sessionsOfThreads(db: Queryable, projectId: string, threads: readonly string[]): Promise<ThreadSession[]> {
  if (!threads.length) return [];
  const { rows } = await db.query("SELECT native_thread_id,session_id,role_id FROM runtime_session WHERE project_id=$1 AND native_thread_id=ANY($2::text[])", [projectId, threads]);
  return rows.map(row => ({ thread: row.native_thread_id, sessionId: row.session_id, roleId: row.role_id }));
}
export interface SessionDayUse { sessionId: string; roleId: string; thread: string | null; engine: "codex" | "claude"; inputTokens: number; outputTokens: number }
/** What the service counted for each Session on one of its days. */
export async function usedOnDay(db: Queryable, projectId: string, day: string): Promise<SessionDayUse[]> {
  const { rows } = await db.query(`SELECT u.session_id,s.role_id,s.native_thread_id,s.runtime_provider,u.input_tokens,u.output_tokens FROM session_usage_daily u
    JOIN runtime_session s ON s.project_id=u.project_id AND s.session_id=u.session_id WHERE u.project_id=$1 AND u.day=$2::date`, [projectId, day]);
  return rows.map(row => ({ sessionId: row.session_id, roleId: row.role_id, thread: row.native_thread_id, engine: row.runtime_provider, inputTokens: Number(row.input_tokens), outputTokens: Number(row.output_tokens) }));
}
/** The engines that are paused now because a quota was used up, and the thread that was refused. */
export async function quotaPauses(db: Queryable, projectId: string): Promise<{ engine: "codex" | "claude"; openedAt: number; resetAt: number | null; thread: string | null }[]> {
  const { rows } = await db.query(`SELECT h.provider,h.opened_at,h.quota_reset_at,s.native_thread_id FROM runtime_provider_hold h
    LEFT JOIN runtime_session s ON s.project_id=h.project_id AND s.session_id=h.cause_session_id WHERE h.project_id=$1 AND h.state='held' AND h.category='quota_exhausted'`, [projectId]);
  return rows.map(row => ({ engine: row.provider, openedAt: row.opened_at.getTime(), resetAt: row.quota_reset_at?.getTime() ?? null, thread: row.native_thread_id }));
}
