// The number a goal is watched by (docs/architecture/goal-map.md, 目标看哪个数) against a real database, the real commands and the real route.
import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import type { Command, CommandResult, Principal } from "@evoloop/contracts";
import type { GoalMap, GoalMapGoal } from "@evoloop/contracts/goal-map";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { registerGoalMapRoutes } from "../../apps/coordinator/src/goal-map/routes.ts";
import { buildGoalMap } from "../../apps/coordinator/src/goal-map/build.ts";
import { readGoalMapFacts } from "../../packages/adapter-postgres/src/goal-map.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_goalmeasure_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
let now = "2026-12-26T04:00:00.000Z";
const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => now }, ids: { next: randomUUID },
  hasher: { hash: text => createHash("sha256").update(text).digest("hex") } });
const projectId = randomUUID(), goalId = randomUUID(), otherGoal = randomUUID();
const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["task", "management"], decisions: true };
const hand: Principal = { actorId: "hand", projectIds: [projectId], permissions: ["task"] };

const app = Fastify();
app.decorateRequest("principal", null);
app.addHook("onRequest", async request => { request.principal = lead; });
registerGoalMapRoutes(app, workflow, pool);

async function send(data: Record<string, unknown>, who: Principal = lead) {
  return await workflow.execute(who, { operationId: randomUUID(), projectId, ...data } as unknown as Command) as CommandResult & { code?: string; message?: string };
}
async function apply(data: Record<string, unknown>) {
  const result = await send(data);
  assert.equal(result.status, "applied", JSON.stringify(result));
}
async function refused(data: Record<string, unknown>, code: string, words?: RegExp) {
  const result = await send(data);
  assert.deepEqual([result.status, result.code], ["rejected", code], JSON.stringify(result));
  if (words) assert.match(result.message ?? "", words);
}
/** What the map says of a goal at this time of the clock, in the day of this zone. */
const seen = async (id = goalId, timeZone = "Asia/Shanghai"): Promise<GoalMapGoal["measure"]> => {
  const facts = await readGoalMapFacts(pool, projectId, { actorId: "lead", subject: null }, 100);
  return buildGoalMap(facts, { actorId: "lead", canReview: true, canAccept: true, human: true }, now, timeZone, () => false).goals.find(goal => goal.id === id)!.measure;
};
const orders = { type: "goal.measure.set", goalId, what: "自己走完的订单", unit: "单", target: 100, better: "higher" };
const reading = (measureId: string, value: number, readOn: string, more: Record<string, unknown> = {}) =>
  ({ type: "goal.reading.record", goalId, readingId: randomUUID(), measureId, value, readOn, source: "运营后台首页", ...more });

before(async () => {
  await migrate(url, schema);
  await apply({ type: "project.create", projectId, title: "Goals" });
  for (const id of [goalId, otherGoal]) await apply({ type: "goal.create", goalId: id, outcome: "来的人自己就能办完", constraints: "无", consumer: "lead", authority: "lead", scope: "全部", owner: "lead" });
});
after(async () => {
  await app.close();
  await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await pool.end();
});

test("a goal nobody named a number for says so, and a number is read only after it is named", async () => {
  assert.equal(await seen(), null);
  await refused(reading(randomUUID(), 1, "2026-12-26"), "INVALID_STATE", /先登记/);
  // `null` of an older service says nothing: this one says that it would know.
  assert.equal((await app.inject({ url: `/api/projects/${projectId}/goal-map` })).json<GoalMap>().measures, true);
});

test("the number, its target and every reading by day, with where it was read and by whom; three days without one are counted", async () => {
  const measureId = randomUUID();
  await apply({ ...orders, measureId, dueOn: "2027-01-31" });
  assert.deepEqual(await seen(), { id: measureId, what: "自己走完的订单", unit: "单", target: 100, better: "higher", dueOn: "2027-01-31",
    setBy: "lead", setAt: now, readings: [], more: false, unreadDays: null });
  // Written in another order than read, and two of one day.
  for (const [value, day] of [[31.5, "2026-12-25"], [12, "2026-12-20"], [33, "2026-12-25"]] as const) await apply(reading(measureId, value, day));
  const measure = (await seen())!;
  assert.deepEqual(measure.readings.map(r => [r.value, r.readOn, r.source, r.by]),
    [[12, "2026-12-20", "运营后台首页", "lead"], [31.5, "2026-12-25", "运营后台首页", "lead"], [33, "2026-12-25", "运营后台首页", "lead"]]);
  assert.equal(measure.unreadDays, null);
  assert.equal(await seen(otherGoal), null, "another goal has its own");
  // 12-27 23:00 in Shanghai is two days; an hour later it is three. In UTC it is still the 27th.
  now = "2026-12-27T15:00:00.000Z"; assert.equal((await seen())!.unreadDays, null);
  now = "2026-12-27T16:00:00.000Z"; assert.equal((await seen())!.unreadDays, 3); assert.equal((await seen(goalId, "UTC"))!.unreadDays, null);
  now = "2027-01-04T04:00:00.000Z"; assert.equal((await seen())!.unreadDays, 10);
  const answer = await app.inject({ url: `/api/projects/${projectId}/goal-map?timeZone=Asia/Shanghai` });
  assert.equal(answer.json<GoalMap>().goals.find(goal => goal.id === goalId)!.measure!.what, "自己走完的订单");
});

test("a reading written wrong is written again: the line has the new one, the old one stays in the database", async () => {
  now = "2026-12-26T04:00:00.000Z";
  const measure = (await seen())!, wrong = measure.readings.at(-1)!, right = reading(measure.id, 38, "2026-12-26", { corrects: wrong.id });
  await apply(right);
  assert.deepEqual((await seen())!.readings.map(r => r.value), [12, 31.5, 38]);
  await refused(reading(measure.id, 39, "2026-12-26", { corrects: wrong.id }), "INVALID_STATE", /已经改过/);
  await apply(reading(measure.id, 39, "2026-12-26", { corrects: right.readingId }));
  assert.deepEqual((await seen())!.readings.map(r => r.value), [12, 31.5, 39]);
  await refused(reading(measure.id, 1, "2026-12-26", { corrects: randomUUID() }), "NOT_FOUND");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM goal_reading WHERE goal_id=$1", [goalId])).rows[0].n, 5);
  for (const sql of ["UPDATE goal_reading SET value=1", "DELETE FROM goal_reading", "UPDATE goal_measure SET target=1", "DELETE FROM goal_measure"]) await assert.rejects(pool.query(sql), /immutable/i, sql);
});

test("of two readings of one day the first, put right, stays the first; one read for an earlier target is put right with what the map gives", async () => {
  const goal = randomUUID(), measureId = randomUUID(), at = (more: Record<string, unknown>) => ({ ...reading(measureId, 0, "2026-12-25"), goalId: goal, ...more });
  await apply({ type: "goal.create", goalId: goal, outcome: "第三个", constraints: "无", consumer: "lead", authority: "lead", scope: "全部", owner: "lead" });
  await apply({ ...orders, goalId: goal, measureId });
  await apply(at({ value: 31.5 })); await apply(at({ value: 33 }));
  const values = async () => (await seen(goal))!.readings.map(r => r.value);
  await apply(at({ value: 32, corrects: (await seen(goal))!.readings[0]!.id }));
  assert.deepEqual(await values(), [32, 33]);
  await apply(at({ value: 30, corrects: (await seen(goal))!.readings[0]!.id }));
  assert.deepEqual(await values(), [30, 33]);
  await apply({ ...orders, goalId: goal, measureId: randomUUID(), target: 200 });
  const further = (await seen(goal))!, wrong = further.readings[1]!;
  assert.notEqual(wrong.measureId, further.id);
  await refused(at({ value: 34, measureId: further.id, corrects: wrong.id }), "INVALID_STATE", /照那一条填/);
  await apply(at({ value: 34, measureId: wrong.measureId, corrects: wrong.id }));
  assert.deepEqual(await values(), [30, 34]);
  // Neither the reading nor the measure of another goal.
  await refused(reading((await seen())!.id, 1, "2026-12-25", { corrects: wrong.id }), "NOT_FOUND");
  await refused(reading(further.id, 1, "2026-12-25"), "INVALID_STATE");
  // Without its unit it is another number.
  const { unit: _unit, ...bare } = orders;
  await apply({ ...bare, goalId: goal, measureId: randomUUID() });
  assert.deepEqual([(await seen(goal))!.unit, await values()], [null, []]);
});

test("another target goes on with the same line; another number begins its own, and going back finds the old line", async () => {
  const first = (await seen())!, further = randomUUID(), other = randomUUID(), back = randomUUID();
  await refused({ ...orders, measureId: randomUUID(), dueOn: "2027-01-31" }, "INVALID_STATE", /一样/);
  await apply({ ...orders, measureId: further, target: 200 });
  assert.deepEqual([(await seen())!.target, (await seen())!.dueOn, (await seen())!.readings.map(r => r.value)], [200, null, [12, 31.5, 39]]);
  await refused(reading(first.id, 40, "2026-12-26"), "INVALID_STATE", /现在看的是/);
  await apply({ ...orders, measureId: other, what: "要人帮一把的订单", better: "lower", target: 5 });
  assert.deepEqual([(await seen())!.what, (await seen())!.readings, (await seen())!.unreadDays], ["要人帮一把的订单", [], null]);
  await apply(reading(other, 17, "2026-12-26"));
  assert.deepEqual((await seen())!.readings.map(r => r.value), [17]);
  await apply({ ...orders, measureId: back, target: 300 });
  assert.deepEqual((await seen())!.readings.map(r => r.value), [12, 31.5, 39]);
});

test("only who may decide writes it, and nothing that cannot be so is taken", async () => {
  const measureId = (await seen())!.id;
  await assert.rejects(send({ ...orders, measureId: randomUUID(), target: 1 }, hand), { code: "FORBIDDEN" });
  await assert.rejects(send(reading(measureId, 1, "2026-12-26"), hand), { code: "FORBIDDEN" });
  await refused({ ...orders, goalId: randomUUID(), measureId: randomUUID() }, "NOT_FOUND");
  await refused({ ...orders, target: 7, measureId }, "ALREADY_EXISTS");
  await refused(reading(measureId, 1, "2026-12-27"), "INVALID_STATE", /还没到/);
  // In UTC it is still the 26th; in Shanghai the 27th has begun, and nowhere the 28th.
  now = "2026-12-26T23:30:00.000Z";
  await refused(reading(measureId, 1, "2026-12-28"), "INVALID_STATE", /还没到/);
  await apply(reading(measureId, 41, "2026-12-27"));
  for (const bad of [{ value: "12" }, { value: 1e16 }, { source: " " }, { source: "两\n行" }, { readOn: "昨天" }])
    await assert.rejects(send({ ...reading(measureId, 1, "2026-12-26"), ...bad }), { code: "INVALID_COMMAND" }, JSON.stringify(bad));
  await assert.rejects(send({ ...orders, measureId: randomUUID(), better: "more" }), { code: "INVALID_COMMAND" });
});

test("an ID in capitals is the same ID, a command sent twice writes once, and of two that put one reading right at once one is told so", async () => {
  const goal = randomUUID(), measureId = randomUUID(), readingId = randomUUID();
  await apply({ type: "goal.create", goalId: goal, outcome: "第四个", constraints: "无", consumer: "lead", authority: "lead", scope: "全部", owner: "lead" });
  await apply({ ...orders, goalId: goal.toUpperCase(), measureId: measureId.toUpperCase() });
  const once = { ...reading(measureId.toUpperCase(), 7, "2026-12-26"), goalId: goal, readingId: readingId.toUpperCase(), operationId: randomUUID() };
  assert.deepEqual([await send(once), await send(once)].map(result => result.status), ["applied", "applied"]);
  assert.deepEqual((await seen(goal))!.readings.map(r => [r.id, r.measureId, r.value]), [[readingId, measureId, 7]]);
  const both = await Promise.all([8, 9].map(value => send({ ...reading(measureId, value, "2026-12-26", { corrects: readingId }), goalId: goal })));
  assert.deepEqual(both.map(result => result.status).sort(), ["applied", "rejected"]);
  assert.equal((await seen(goal))!.readings.length, 1);
});

test("a long line gives the last hundred and says there is more; whoever has the goals open is told of each", async () => {
  const goal = otherGoal, measureId = randomUUID();
  await apply({ ...orders, goalId: goal, measureId });
  for (let n = 0; n < 101; n++) await apply({ ...reading(measureId, n, new Date(Date.UTC(2026, 7, 1 + n)).toISOString().slice(0, 10)), goalId: goal });
  const measure = (await seen(goal))!;
  assert.deepEqual([measure.readings.length, measure.readings[0]!.value, measure.readings.at(-1)!.value, measure.more], [100, 1, 100, true]);
  const { rows } = await pool.query("SELECT DISTINCT object_type,revision FROM project_event WHERE project_id=$1 AND object_id=$2 ORDER BY revision NULLS LAST", [projectId, goal]);
  assert.deepEqual(rows.at(-1), { object_type: "goal", revision: null });
});
