import type { Pool, PoolClient } from "pg";

// What runs on a timer outside the service, remembered (`outside_schedule_run`), and the alerts of it in `ops_alert`. Every write is one statement on its own.

type Queryable = Pick<Pool | PoolClient, "query">;
/** One time it was due and how it went. `running`: one that is always there was there. `dueAt` of one with an interval: when it ran, or should have. */
export interface OutsideRun { scheduleId: string; dueAt: string; state: "ran" | "failed" | "missed" | "seen" | "running"; seenAt: string | null; foundAt: string }
/** Since when an entry is looked at, and its latest runs, newest first. `badSince`: when the first of those was found that went wrong after the last that went well, however long ago; null when none did. */
export interface OutsideKnown { since: number; runs: OutsideRun[]; badSince: string | null }
/** So many runs of each entry are given back. */
export const OUTSIDE_RUNS = 7;
const iso = (value: Date | null) => value && value.toISOString();

/** The latest runs of these entries. The key is `project id`, a space, and the id of the entry; one that is not looked at yet is not in it. */
export async function outsideRuns(db: Queryable, entries: { projectId: string; scheduleId: string }[]): Promise<Map<string, OutsideKnown>> {
  const known = new Map<string, OutsideKnown>();
  if (!entries.length) return known;
  const rows = (await db.query(`SELECT e.project_id,e.schedule_id,w.due_at AS since,r.due_at,r.state,r.seen_at,r.found_at,
      (SELECT min(b.found_at) FROM outside_schedule_run b WHERE b.project_id=e.project_id AND b.schedule_id=e.schedule_id AND b.state IN ('missed','failed') AND b.found_at>=w.due_at AND b.due_at>COALESCE(
        (SELECT max(g.due_at) FROM outside_schedule_run g WHERE g.project_id=e.project_id AND g.schedule_id=e.schedule_id AND g.state IN ('ran','seen','running')),'-infinity')) AS bad_since
    FROM unnest($1::uuid[],$2::text[]) AS e(project_id,schedule_id)
    JOIN outside_schedule_run w ON w.project_id=e.project_id AND w.schedule_id=e.schedule_id AND w.state='watched'
    LEFT JOIN LATERAL (SELECT * FROM outside_schedule_run r WHERE r.project_id=e.project_id AND r.schedule_id=e.schedule_id AND r.state<>'watched' ORDER BY r.due_at DESC LIMIT $3) r ON true
    ORDER BY r.due_at DESC`, [entries.map(entry => entry.projectId), entries.map(entry => entry.scheduleId), OUTSIDE_RUNS])).rows;
  for (const row of rows) {
    const key = `${row.project_id} ${row.schedule_id}`, of = known.get(key) ?? { since: row.since.getTime() as number, runs: [], badSince: iso(row.bad_since) };
    known.set(key, of);
    if (row.due_at) of.runs.push({ scheduleId: row.schedule_id, dueAt: iso(row.due_at)!, state: row.state, seenAt: iso(row.seen_at), foundAt: iso(row.found_at)! });
  }
  return known;
}

/** From now on these entries are looked at; of one that already was, the time stays. A project the database does not have is passed over. */
export async function watchOutside(db: Queryable, projectId: string, scheduleIds: string[], at: string): Promise<void> {
  await db.query(`INSERT INTO outside_schedule_run(project_id,schedule_id,due_at,state,found_at)
    SELECT p.project_id,id,$3::timestamptz,'watched',$3::timestamptz FROM project p,unnest($2::text[]) AS id WHERE p.project_id=$1 ON CONFLICT DO NOTHING`, [projectId, scheduleIds, at]);
}

/** Only these are looked at from now on. What was written down of the others stays; put on the list again, they begin anew. */
export async function unwatchOutside(db: Queryable, projectId: string, but: string[]): Promise<void> {
  await db.query("DELETE FROM outside_schedule_run WHERE project_id=$1 AND state='watched' AND schedule_id<>ALL($2::text[])", [projectId, but]);
}

/** One row for each time it was due: seen again, it is the same row. One that was missed may still have run later; what ran is never missed afterwards. One that was missed and then went wrong was found then already. */
export async function recordOutsideRuns(db: Queryable, projectId: string, runs: OutsideRun[]): Promise<void> {
  if (!runs.length) return;
  await db.query(`INSERT INTO outside_schedule_run AS o(project_id,schedule_id,due_at,state,seen_at,found_at)
    SELECT $1,r."scheduleId",r."dueAt",r.state,r."seenAt",r."foundAt" FROM jsonb_to_recordset($2::jsonb) AS r("scheduleId" text,"dueAt" timestamptz,state text,"seenAt" timestamptz,"foundAt" timestamptz)
    ON CONFLICT(project_id,schedule_id,due_at) DO UPDATE SET state=excluded.state,seen_at=excluded.seen_at,
      found_at=CASE WHEN o.state='missed' AND excluded.state='failed' THEN o.found_at ELSE excluded.found_at END
    WHERE o.state<>'watched' AND o.state<>excluded.state AND excluded.state<>'missed'`, [projectId, JSON.stringify(runs)]);
}

/** Whether anything of this project was on the list when it was last read as a whole. */
export async function outsideIsWatched(db: Queryable, projectId: string): Promise<boolean> {
  return (await db.query("SELECT 1 FROM outside_schedule_run WHERE project_id=$1 AND state='watched' LIMIT 1", [projectId])).rows.length > 0;
}

export type OutsideAlertKind = "outside_schedule" | "outside_list";
export async function openOutsideAlerts(db: Queryable, projectId: string): Promise<Array<{ alertKey: string; kind: OutsideAlertKind; subject: string; details: Record<string, unknown>; /** When it got through. */ toldAt: string | null }>> {
  const rows = (await db.query("SELECT alert_key,kind,subject,details,open_delivered_at FROM ops_alert WHERE project_id=$1 AND kind IN ('outside_schedule','outside_list') AND state='open'", [projectId])).rows;
  return rows.map(row => ({ alertKey: row.alert_key, kind: row.kind, subject: row.subject, details: row.details, toldAt: iso(row.open_delivered_at) }));
}
/** Opens one; where the same entry, or the list, has an open one already, that is left as it is. */
export async function openOutsideAlert(db: Queryable, value: { projectId: string; alertKey: string; kind: OutsideAlertKind; subject: string; openedAt: string; details: unknown }): Promise<void> {
  await db.query("INSERT INTO ops_alert(project_id,alert_key,kind,subject,state,opened_at,details) VALUES($1,$2,$3,$4,'open',$5,$6::jsonb) ON CONFLICT DO NOTHING",
    [value.projectId, value.alertKey, value.kind, value.subject, value.openedAt, JSON.stringify(value.details)]);
}
/** Resolves one; `ended` says how, `details` what is to be said differently now. */
export async function endOutsideAlert(db: Queryable, value: { projectId: string; alertKey: string; at: string; ended: string; details?: Record<string, unknown> }): Promise<void> {
  await db.query("UPDATE ops_alert SET state='resolved',resolved_at=$3,details=details||$4::jsonb,updated_at=now() WHERE project_id=$1 AND alert_key=$2 AND state='open'",
    [value.projectId, value.alertKey, value.at, JSON.stringify({ ...value.details, ended: value.ended })]);
}
