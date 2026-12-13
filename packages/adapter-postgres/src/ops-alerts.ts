import type { Pool, PoolClient } from "pg";

// Operations alerts (`ops_alert`): a provider pause, a stall or a scheduling stall opened and resolved, and each delivery attempt
// of its opening and recovery messages. Every write here is one statement on its own; none needs the caller's transaction.

type Queryable = Pick<Pool | PoolClient, "query">;

/** Opens the alert of a provider pause (kind `provider_hold`, subject the provider); an existing alert with the key is left as it is. */
export async function openProviderHoldAlert(db: Queryable, value: { projectId: string; alertKey: string; provider: string; openedAt: string | null; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,'provider_hold',$3,'open',$4,$5::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, value.alertKey, value.provider, value.openedAt, JSON.stringify(value.details)]);
}

/** Resolves an open provider-pause alert and replaces its details. */
export async function resolveProviderHoldAlert(db: Queryable, value: { projectId: string; alertKey: string; resolvedAt: string; details: unknown }): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,details=$4::jsonb,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND state='open'",
    [value.projectId, value.alertKey, value.resolvedAt, JSON.stringify(value.details)]);
}

/** Opens a stall alert; an existing alert with the key is left as it is. */
export async function openStallAlert(db: Queryable, value: { projectId: string; alertKey: string; openedAt: string; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,state,opened_at,details) VALUES($1,$2,'stall','open',$3,$4::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, value.alertKey, value.openedAt, JSON.stringify(value.details)]);
}

/** Opens a scheduling-stall alert; an existing alert with the key is left as it is. */
export async function openSchedulingStallAlert(db: Queryable, value: { projectId: string; alertKey: string; openedAt: string; details: unknown }): Promise<void> {
  await db.query(`INSERT INTO ops_alert(project_id,alert_key,kind,state,opened_at,details) VALUES($1,$2,'scheduling_stall','open',$3,$4::jsonb) ON CONFLICT DO NOTHING`,
    [value.projectId, value.alertKey, value.openedAt, JSON.stringify(value.details)]);
}

/** Resolves an open alert (stall or scheduling stall), keeping its details. */
export async function resolveOpsAlert(db: Queryable, projectId: string, alertKey: string, resolvedAt: string): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND state='open'", [projectId, alertKey, resolvedAt]);
}

/** Counts one delivery attempt of the opening (`open`) or recovery (`resolved`) message, marking it delivered when it got through. */
export async function recordOpsAlertDeliveryAttempt(db: Queryable, value: { projectId: string; alertKey: string; column: "open" | "resolved"; ok: boolean; error: string | null; at: string }): Promise<void> {
  const { column } = value;
  await db.query(`UPDATE ops_alert SET ${column}_attempts=${column}_attempts+1, ${column}_delivered_at=CASE WHEN $3 THEN $5::timestamptz ELSE ${column}_delivered_at END,
    last_attempt_at=$5::timestamptz, last_error=$4, updated_at=$5::timestamptz WHERE project_id=$1 AND alert_key=$2`, [value.projectId, value.alertKey, value.ok, value.error, value.at]);
}
