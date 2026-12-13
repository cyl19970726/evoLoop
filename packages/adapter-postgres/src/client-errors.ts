// Writes of the client render error list (`client_render_error`): one stored record per page failure, and the trim that keeps each project's newest rows.
import type { Pool, PoolClient } from "pg";

type Queryable = Pick<Pool | PoolClient, "query">;

export interface ClientRenderErrorRow {
  projectId: string; errorId: string; actorId: string; fingerprint: string; route: string; message: string; componentStack: string;
  commit: string | null; occurredAt: string; recordedAt: Date;
}

/** Stores one record. The caller holds the project's lock and transaction. */
export async function insertClientRenderError(db: Queryable, row: ClientRenderErrorRow): Promise<void> {
  await db.query(`INSERT INTO client_render_error(project_id,error_id,actor_id,fingerprint,route,message,component_stack,commit,occurred_at,recorded_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [row.projectId, row.errorId, row.actorId, row.fingerprint, row.route, row.message, row.componentStack, row.commit, row.occurredAt, row.recordedAt]);
}

/** Removes every record of the project past its newest `keep`. */
export async function pruneClientRenderErrors(db: Queryable, projectId: string, keep: number): Promise<void> {
  await db.query(`DELETE FROM client_render_error WHERE project_id=$1 AND error_id IN (SELECT error_id FROM client_render_error WHERE project_id=$1 ORDER BY recorded_at DESC, error_id OFFSET $2)`, [projectId, keep]);
}
