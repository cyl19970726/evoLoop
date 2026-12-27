import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { Principal } from "@evoloop/contracts";
import type { GoalMeasureCommand } from "@evoloop/contracts/goal-measure";

function fail(code: string, message: string): never { throw new DomainError(code, message); }
/** The latest day it is anywhere on Earth at this moment: a reading of a later day has not been made. */
const lastDayAnywhere = (now: string) => new Date(Date.parse(now) + 14 * 3_600_000).toISOString().slice(0, 10);

/** goal.measure.set and goal.reading.record: both only add a record. */
export async function applyGoalMeasure(tx: Transaction, principal: Principal, c: GoalMeasureCommand, at: string) {
  const store = tx.goalMeasures ?? fail("CAPABILITY_UNAVAILABLE", "Goal measure storage unavailable");
  if (!await tx.getGoal(c.goalId)) fail("NOT_FOUND", "没有这个目标。");
  const applied = (entityId: string) => ({ result: { status: "applied" as const, operationId: c.operationId, entityId, version: 1 },
    effects: [{ kind: c.type, entityId, version: 1 }] });
  const latest = await store.current(c.goalId);

  if (c.type === "goal.measure.set") {
    if (await store.get(c.measureId)) fail("ALREADY_EXISTS", "这个编号已经用过了，换一个。");
    const next = { what: c.what, unit: c.unit ?? null, target: c.target, better: c.better, dueOn: c.dueOn ?? null };
    if (latest && (Object.keys(next) as Array<keyof typeof next>).every(key => latest[key] === next[key])) fail("INVALID_STATE", "跟现在登记的一样，不用再写。");
    await store.insertMeasure({ goalId: c.goalId, measureId: c.measureId, ...next, actorId: principal.actorId, at });
    return applied(c.measureId);
  }

  if (await store.reading(c.readingId)) fail("ALREADY_EXISTS", "这个编号已经用过了，换一个。");
  if (c.readOn > lastDayAnywhere(at)) fail("INVALID_STATE", `${c.readOn} 还没到，读不到那天的数。`);
  if (c.corrects) {
    const wrong = await store.reading(c.corrects);
    if (!wrong || wrong.goalId !== c.goalId) fail("NOT_FOUND", "这个目标没有要改的那一条读数。");
    if (wrong.measureId !== c.measureId) fail("INVALID_STATE", "要改的那一条，是给另一个登记读的。measureId 照那一条填。");
    if (await store.correctionOf(c.corrects)) fail("INVALID_STATE", "这一条已经改过了。要再改，改后写的那一条。");
  } else {
    if (!latest) fail("INVALID_STATE", "这个目标还没有登记看哪个数，先登记再写读到的。");
    if (latest.measureId !== c.measureId) fail("INVALID_STATE", `这个目标现在看的是“${latest.what}”，不是这一条登记。照现在的登记写。`);
  }
  await store.insertReading({ goalId: c.goalId, readingId: c.readingId, measureId: c.measureId, value: c.value, readOn: c.readOn, source: c.source,
    corrects: c.corrects ?? null, actorId: principal.actorId, at });
  return applied(c.readingId);
}
