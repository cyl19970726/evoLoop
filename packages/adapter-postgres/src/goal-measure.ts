import type { PoolClient, QueryResultRow } from "pg";
import type { GoalMeasureRecord, GoalMeasureTransaction, GoalReadingRecord } from "@evoloop/contracts/goal-measure";
import type { GoalMeasure } from "@evoloop/contracts/goal-map";

const measureColumns = "goal_id,measure_id,what,unit,target,better,due_on::text AS due_on,actor_id,at";
const readingColumns = "goal_id,reading_id,measure_id,value,read_on::text AS read_on,source,corrects,actor_id,at";
const measure = (r: QueryResultRow): GoalMeasureRecord => ({ goalId: r.goal_id, measureId: r.measure_id, what: r.what, unit: r.unit, target: r.target,
  better: r.better, dueOn: r.due_on, actorId: r.actor_id, at: r.at.toISOString() });
const reading = (r: QueryResultRow): GoalReadingRecord => ({ goalId: r.goal_id, readingId: r.reading_id, measureId: r.measure_id, value: r.value,
  readOn: r.read_on, source: r.source, corrects: r.corrects, actorId: r.actor_id, at: r.at.toISOString() });

export class PgGoalMeasures implements GoalMeasureTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  private async one<T>(sql: string, id: string, as: (row: QueryResultRow) => T): Promise<T | null> {
    const { rows: [row] } = await this.client.query(sql, [this.projectId, id]);
    return row ? as(row) : null;
  }
  current(goalId: string) {
    return this.one(`SELECT ${measureColumns} FROM goal_measure WHERE project_id=$1 AND goal_id=$2 ORDER BY sequence DESC LIMIT 1`, goalId, measure);
  }
  get(measureId: string) { return this.one(`SELECT ${measureColumns} FROM goal_measure WHERE project_id=$1 AND measure_id=$2`, measureId, measure); }
  reading(readingId: string) { return this.one(`SELECT ${readingColumns} FROM goal_reading WHERE project_id=$1 AND reading_id=$2`, readingId, reading); }
  correctionOf(readingId: string) { return this.one(`SELECT ${readingColumns} FROM goal_reading WHERE project_id=$1 AND corrects=$2`, readingId, reading); }
  async insertMeasure(r: GoalMeasureRecord) {
    await this.client.query(`INSERT INTO goal_measure(project_id,goal_id,measure_id,what,unit,target,better,due_on,actor_id,at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [this.projectId, r.goalId, r.measureId, r.what, r.unit, r.target, r.better, r.dueOn, r.actorId, r.at]);
  }
  async insertReading(r: GoalReadingRecord) {
    await this.client.query(`INSERT INTO goal_reading(project_id,goal_id,reading_id,measure_id,value,read_on,source,corrects,actor_id,at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [this.projectId, r.goalId, r.readingId, r.measureId, r.value, r.readOn, r.source, r.corrects, r.actorId, r.at]);
  }
}

/** How many readings of one goal are given; past it the answer says `more`. */
export const goalReadingLimit = 100;

/** What every goal of the project is watched by. The line of a number goes on when only its target, its date or its direction changed: the same `what`
 * and `unit` is the same number. Readings of another number, and those written again, are not in it. */
export async function readGoalMeasures(client: PoolClient, projectId: string): Promise<Map<string, Omit<GoalMeasure, "unreadDays">>> {
  const latest = `SELECT DISTINCT ON (goal_id) * FROM goal_measure WHERE project_id=$1 ORDER BY goal_id,sequence DESC`;
  const measures = (await client.query(`SELECT ${measureColumns} FROM (${latest}) l`, [projectId])).rows.map(measure);
  if (!measures.length) return new Map();
  // One written again keeps the place of the one it corrects: put right, the earlier of two of a day does not become the latest.
  const { rows } = await client.query(`WITH RECURSIVE placed AS (
      SELECT reading_id,sequence AS place FROM goal_reading WHERE project_id=$1 AND corrects IS NULL
      UNION ALL SELECT c.reading_id,p.place FROM placed p JOIN goal_reading c ON c.project_id=$1 AND c.corrects=p.reading_id)
    SELECT ${readingColumns} FROM (
      SELECT r.*, row_number() OVER (PARTITION BY r.goal_id ORDER BY r.read_on DESC, placed.place DESC) AS n
      FROM (${latest}) l JOIN goal_measure m ON m.project_id=l.project_id AND m.goal_id=l.goal_id AND m.what=l.what AND m.unit IS NOT DISTINCT FROM l.unit
        JOIN goal_reading r ON r.project_id=m.project_id AND r.measure_id=m.measure_id JOIN placed ON placed.reading_id=r.reading_id
      WHERE NOT EXISTS(SELECT 1 FROM goal_reading c WHERE c.project_id=r.project_id AND c.corrects=r.reading_id)) x
    WHERE n<=$2 ORDER BY goal_id,n DESC`, [projectId, goalReadingLimit + 1]);
  const readings = new Map<string, GoalReadingRecord[]>();
  for (const item of rows.map(reading)) readings.set(item.goalId, [...readings.get(item.goalId) ?? [], item]);
  return new Map(measures.map(m => {
    const all = readings.get(m.goalId) ?? [];
    return [m.goalId, { id: m.measureId, what: m.what, unit: m.unit, target: m.target, better: m.better, dueOn: m.dueOn, setBy: m.actorId, setAt: m.at,
      readings: all.slice(-goalReadingLimit).map(r => ({ id: r.readingId, measureId: r.measureId, value: r.value, readOn: r.readOn, source: r.source, by: r.actorId })),
      more: all.length > goalReadingLimit }];
  }));
}
