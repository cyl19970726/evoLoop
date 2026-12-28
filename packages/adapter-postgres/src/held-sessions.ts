import type { Pool, PoolClient } from "pg";

/**
 * SQL: a pause that is open stops the Session of the row `s`. Which Sessions one stops is said in the database, by the view `session_provider_hold`
 * (migration 232): a spent quota those whose next Turn needs that account, a rejected login every one of the engine.
 */
export const sessionHeldSql = (s: string): string =>
  `EXISTS(SELECT 1 FROM session_provider_hold sh WHERE sh.project_id=${s}.project_id AND sh.session_id=${s}.session_id AND sh.state='held')`;
/** Whether this very pause stops the Session, or stopped it while it was open. */
export async function holdStops(db: Pick<Pool | PoolClient, "query">, projectId: string, holdId: string, sessionId: string): Promise<boolean> {
  return !!(await db.query("SELECT 1 FROM session_provider_hold WHERE project_id=$1 AND hold_id=$2 AND session_id=$3", [projectId, holdId, sessionId])).rowCount;
}
