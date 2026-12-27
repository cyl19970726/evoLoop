import { z } from "zod";

// The number a goal is watched by (docs/architecture/goal-map.md, 目标看哪个数). People read the number somewhere and write it here; the service
// never works it out. Its own module, parsed through `manifestCommandSchema`, so the workbench's first load does not carry it.
// Upper case is taken and kept as the database gives it back: what is compared with it is written alike.
const id = z.uuid().toLowerCase(), common = { projectId: z.uuid(), operationId: z.uuid() };
const line = (max: number) => z.string().trim().min(1).max(max).refine(text => !/[\r\n]/.test(text), "One line only");
const amount = z.number().min(-1e15).max(1e15);

/** Which number, how much of it, by when. A change is one more record; the latest one counts. */
export const goalMeasureSetCommandSchema = z.strictObject({ ...common, type: z.literal("goal.measure.set"), goalId: id, measureId: id,
  what: line(200), unit: line(20).optional(), target: amount, better: z.enum(["higher", "lower"]), dueOn: z.iso.date().optional() });
/** One reading, under the record it was read for. `corrects`: the reading that was written wrong; it stays in the database and is not shown any more. */
export const goalReadingRecordCommandSchema = z.strictObject({ ...common, type: z.literal("goal.reading.record"), goalId: id, readingId: id, measureId: id,
  value: amount, readOn: z.iso.date(), source: line(500), corrects: id.optional() });
export type GoalMeasureCommand = z.infer<typeof goalMeasureSetCommandSchema> | z.infer<typeof goalReadingRecordCommandSchema>;

export interface GoalMeasureRecord {
  goalId: string; measureId: string; what: string; unit: string | null; target: number; better: "higher" | "lower"; dueOn: string | null;
  actorId: string; at: string;
}
export interface GoalReadingRecord {
  goalId: string; readingId: string; measureId: string; value: number; readOn: string; source: string; corrects: string | null;
  actorId: string; at: string;
}
export interface GoalMeasureTransaction {
  /** The latest record of this goal: the one that counts. */
  current(goalId: string): Promise<GoalMeasureRecord | null>;
  get(measureId: string): Promise<GoalMeasureRecord | null>;
  reading(readingId: string): Promise<GoalReadingRecord | null>;
  /** The reading written in the place of this one. */
  correctionOf(readingId: string): Promise<GoalReadingRecord | null>;
  insertMeasure(record: GoalMeasureRecord): Promise<void>;
  insertReading(record: GoalReadingRecord): Promise<void>;
}
