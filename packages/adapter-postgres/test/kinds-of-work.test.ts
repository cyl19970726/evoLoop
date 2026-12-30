// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// What the list of the kinds of work reads, over Tasks that went through the service itself. All of it is made up.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type { Command, Principal } from "@evoloop/contracts";
import { WorkflowService } from "@evoloop/core";
import { kindsOfWork } from "../../../apps/coordinator/src/kinds-of-work/service.ts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";
import { kindsOfWorkFacts } from "../src/kinds-of-work.ts";
import { taskPlaces } from "../src/squad-notices.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `kinds_${randomUUID().replaceAll("-", "").slice(0, 16)}`, pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool), projectId = randomUUID(), elsewhere = randomUUID(), roleId = randomUUID();
let clock = 0; const now = () => new Date(Date.UTC(2026, 10, 1) + clock * 3_600_000).toISOString();
const workflow = new WorkflowService({ uow, clock: { now }, ids: { next: randomUUID }, hasher: { hash: (text: string) => createHash("sha256").update(text).digest("hex") },
  memberRegistered: async () => true, canReceiveHandoff: async () => true, communicationCheck: async () => {}, taskMethods: { describe: async (name: string) => ({ name, title: name, maturity: "trial" as const }), resultReviewer: () => null } } as never);
const who = (actorId: string, more: Partial<Principal> = {}): Principal => ({ actorId, projectIds: [projectId, elsewhere], permissions: ["task", "document", "session", "management"], ...more });
const lead = who("lead", { decisions: true }), maker = who("maker", { decisions: true }), checker = who("checker");
const apply = async (data: Record<string, unknown>, as = lead) => { const result = await workflow.execute(as, { projectId, operationId: randomUUID(), ...data } as unknown as Command); assert.equal(result.status, "applied", JSON.stringify(result)); };

before(async () => {
  await migrate(url, schema);
  for (const project of [projectId, elsewhere]) {
    await apply({ type: "project.create", projectId: project, title: "Kinds" }); const revision = randomUUID(), client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc) VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [project, roleId, revision]);
      await client.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc) VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [project, roleId, revision]);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
  }
});
after(async () => { await pool.query(`DROP SCHEMA "${schema}" CASCADE`).finally(() => pool.end()); });

const version = async (taskId: string, project = projectId) => (await uow.read(project, reader => reader.getTask(taskId)))!.version;
/** Begun at once; everything after that takes an hour. */
async function begin(title: string, method: string | null, project = projectId): Promise<string> {
  const taskId = randomUUID(); clock += 1;
  await apply({ type: "task.create", projectId: project, taskId, owner: roleId, consumer: "checker", title, content: "做它。\n\n关闭后下一步：无", acceptance: "1. 看得到。", ...(method && { method }) });
  await apply({ type: "task.start", projectId: project, taskId, expectedVersion: 1, reason: "开始" }); return taskId;
}
async function handIn(taskId: string, project = projectId, technicalResult = "passed"): Promise<string> {
  clock += 1; await apply({ type: "delivery.record", projectId: project, taskId, expectedVersion: await version(taskId, project), artifactRef: "https://example.invalid/result", artifactRevision: String(clock), contentHash: "a".repeat(64), technicalResult, technicalEvidence: "看过", reason: "交付" }, maker);
  return (await uow.read(project, reader => reader.listDeliveries(taskId))).at(-1)!.id;
}
async function say(taskId: string, deliveryId: string, result: "used" | "failed") {
  clock += 1; await apply({ type: "observation.record", taskId, deliveryId, observer: "checker", observerKind: "agent", result, evidence: "照着做了一遍", reason: result,
    conditionResults: [{ number: 1, seen: "照着写的做，看到了结果", ...(result === "used" ? { result: "passed" } : { result: "failed", reason: "少一段" }) }] }, checker);
}
const facts = (each = 30, project = projectId) => kindsOfWorkFacts(pool, project, each), HOUR = 3_600_000;

test("a Task is of the kind it names once it handed something in; how each went is as it was written down", async () => {
  const [right, back, open, fresh, plain, dropped] = [await begin("一次做对", "method-a"), await begin("退回过", "method-a"), await begin("还没人看", "method-b"), await begin("没做过的", "new"), await begin("没写哪类", null), await begin("取消了", "method-a")];
  await begin("还没交", "method-a"); await handIn(await begin("别的项目", "method-a", elsewhere), elsewhere);
  const first = await handIn(right); await say(right, first, "used"); await apply({ type: "task.close", taskId: right, deliveryId: first, expectedVersion: await version(right), acceptanceResult: "met", acceptanceEvidence: "照着做过", reason: "能用" });
  await say(back, await handIn(back), "failed"); await apply({ type: "task.reopen", taskId: back, expectedVersion: await version(back), reason: "少一段" }); await apply({ type: "task.start", taskId: back, expectedVersion: await version(back), reason: "接着做" });
  const again = await handIn(back); await say(back, again, "used"); for (const taskId of [open, fresh, plain, dropped]) await handIn(taskId);
  await apply({ type: "task.cancel", taskId: dropped, expectedVersion: await version(dropped), reason: "不做了" });

  const found = await facts(); assert.deepEqual([[...found.done].sort(), found.unsorted], [[["method-a", 2], ["method-b", 1]], 2]);
  assert.deepEqual(found.tasks.map(task => [task.title, task.method]), [["还没人看", "method-b"], ["退回过", "method-a"], ["一次做对", "method-a"]], "by when it was first handed in, the latest first");
  const of = (taskId: string) => found.tasks.find(task => task.taskId === taskId)!;
  assert.deepEqual(of(back).deliveries.map(one => [one.by, one.sessionId, one.failed]), [["maker", null, false], ["maker", null, false]]);
  assert.deepEqual(of(back).answers.map(said => ["result" in said && said.result, said.by, said.deliveryId === again]), [["failed", "checker", false], ["used", "checker", true]]);
  assert.ok(of(right).closedAt); assert.deepEqual([of(back).closedAt, of(right).flowName], [null, null]);

  const list = await kindsOfWork({ read: (project, act) => uow.read(project, act), facts: (_project, each) => facts(each), places: (project, ids) => taskPlaces(pool, project, ids), ownSessionsOfOthers: async () => [], pages: async () => ({ items: [{ name: "method-a", title: "甲类", contentHash: "x", changedAt: null }] }) }, projectId);
  assert.deepEqual(list.items.map(kind => [kind.title, kind.done, kind.recent.map(one => one.result), kind.squads]), [["method-b", 1, ["unjudged"], []], ["甲类", 2, ["right", "back"], []]]);
  const taken = Object.fromEntries(list.items[1]!.recent.map(one => [one.result, one.tookMs])); assert.equal(taken.right, Date.parse(of(right).answers[0]!.at) - Date.parse(of(right).begunAt!)); assert.ok(taken.back! > taken.right! && taken.right! >= HOUR);
  assert.deepEqual(list.items[1]!.people, { did: { actorId: "maker", sessionId: null }, checked: { actorId: "checker" } });
});

test("of each kind only the latest are read, and all are counted; a kind that is written anew counts where it stands now", async () => {
  for (const n of [1, 2, 3]) await handIn(await begin(`丙 ${n}`, "method-c"));
  const latest = await facts(2); assert.equal(latest.done.get("method-c"), 3); assert.deepEqual(latest.tasks.filter(task => task.method === "method-c").map(task => task.title), ["丙 3", "丙 2"]);
  assert.equal(latest.tasks.filter(task => task.method === "method-a").length, 2, "one kind does not push out another");
  // Whoever made it says it does not work.
  const taskId = await begin("自己说不行", "method-d"); await handIn(taskId, projectId, "failed"); assert.deepEqual((await facts()).tasks.find(task => task.taskId === taskId)!.deliveries.map(one => one.failed), [true]);
  // Someone without a Session hands it over, and the Leader who looked at it writes it down: that one made it, and not the Leader.
  await apply({ type: "team.configure", expectedVersion: 0, spec: { members: [{ name: "lead", roleId, actorId: "lead" }, { name: "helper", roleId, actorId: "helper" }], routes: [{ from: "lead", to: "helper", via: "task" }] }, reason: "一个人" });
  const given = randomUUID(); await apply({ type: "task.create", taskId: given, owner: roleId, consumer: "checker", title: "交给一个人", content: "做它。\n\n关闭后下一步：无", acceptance: "1. 看得到。", method: "method-e" });
  await apply({ type: "team.dispatch", expectedTeamVersion: 1, to: "helper", taskId: given, expectedTaskVersion: 1, reason: "派给他" });
  for (const [n, action] of (["accept", "submit"] as const).entries()) await apply({ type: "task.handoff.respond", taskId: given, action, expectedVersion: n + 1, evidence: "做好了" }, who("helper"));
  await apply({ type: "task.handoff.approve", taskId: given, expectedVersion: 3, reason: "看过" });
  assert.deepEqual((await facts()).tasks.find(task => task.taskId === given)!.deliveries.map(one => one.by), ["helper"]);
  assert.deepEqual([...(await facts(30, randomUUID())).done], [], "nothing is on record");
});
