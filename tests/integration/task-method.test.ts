import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import type { CommandInput } from "@evoloop/contracts";
import { PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { WorkflowService } from "@evoloop/core";
import { opinionFixture } from "./task-opinion-fixture.js";
import { fixtureRoleId } from "./role-fixture.test.js";

test("a Task's method is stored per revision, survives start, delivery and closure, and closing a trial-method Task asks the user to look", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const service = new WorkflowService({ uow: new PostgresUnitOfWork(f.pool), clock: { now: () => new Date().toISOString() },
    ids: { next: randomUUID }, hasher: { hash: value => createHash("sha256").update(value).digest("hex") },
    taskMethods: { describe: async name => name === "method-prototype-ui" ? { name, title: "照原型改界面", maturity: "trial" } : null,
      resultReviewer: () => f.human.actorId } });
  const run = (command: Record<string, unknown>, actor = f.reviewer) =>
    service.execute(actor, { operationId: randomUUID(), projectId: f.projectId, ...command } as CommandInput);
  const applied = async (command: Record<string, unknown>, actor = f.reviewer) => {
    const result = await run(command, actor);
    assert.equal(result.status, "applied", JSON.stringify(result));
    return result;
  };
  const taskId = randomUUID();
  const fields = { taskId, title: "今天页改成日报", content: "让使用者早上一眼看到昨天做成了什么。", acceptance: "打开今天页读得出昨天做成了什么。",
    owner: fixtureRoleId(f.reviewer.actorId), consumer: f.human.actorId, acceptanceTarget: "human", acceptanceMode: "human_required",
    acceptancePurpose: "acceptance", acceptancePrecondition: "none" };
  const once = { completionBoundary: "delivered", noStage: true, noStageReason: "隔离样本" };
  const unknown = await run({ type: "task.create", ...fields, ...once, method: "method-missing" });
  assert.equal(unknown.status === "rejected" ? unknown.code : null, "TASK_METHOD_UNKNOWN");
  await applied({ type: "task.create", ...fields, ...once, method: "new" });
  const methods = async () => (await f.pool.query("SELECT method FROM task_revision WHERE project_id=$1 AND task_id=$2 ORDER BY version",
    [f.projectId, taskId])).rows.map(row => row.method);
  assert.deepEqual(await methods(), ["new"]);
  await applied({ type: "task.update", ...fields, expectedVersion: 1, reason: "这类事已有方法", method: "method-prototype-ui" });
  await applied({ type: "task.update", ...fields, expectedVersion: 2, reason: "只改措辞", title: "今天页改成日报（一期）" });
  assert.deepEqual(await methods(), ["new", "method-prototype-ui", "method-prototype-ui"]);
  await assert.rejects(f.pool.query("UPDATE task_revision SET method='Not A Skill' WHERE project_id=$1 AND task_id=$2", [f.projectId, taskId]),
    /check constraint|immutable|not allowed/i);

  await applied({ type: "task.start", taskId, expectedVersion: 3, basis: [], reason: "固定样本材料" });
  assert.equal((await service.getTask(f.reviewer, f.projectId, taskId)).revision!.method, "method-prototype-ui");
  const delivery = await f.deliver(taskId);
  const detail = await f.task(taskId);
  await applied({ type: "observation.record", taskId, deliveryId: delivery.id,
    acceptanceBaseline: { taskRevisionId: detail.revision!.id, expectedVersion: detail.task.version },
    observer: f.human.actorId, observerKind: "human", result: "used", evidence: "打开今天页，读到了昨天做成的三件事。", reason: "照做了一遍" }, f.human);
  await applied({ type: "task.close", taskId, expectedVersion: (await f.task(taskId)).task.version, deliveryId: delivery.id,
    acceptanceResult: "met", acceptanceEvidence: "使用者本人读过并通过", reason: "完成条件满足" });
  assert.equal((await methods()).at(-1), "method-prototype-ui", "the closing revision keeps the method");
  const asked = (await f.pool.query("SELECT requested_from,requested_by,subject,question,options,state FROM decision_request WHERE project_id=$1 AND task_id=$2",
    [f.projectId, taskId])).rows;
  assert.equal(asked.length, 1);
  assert.equal(asked[0].requested_from, f.human.actorId); assert.equal(asked[0].requested_by, f.reviewer.actorId);
  assert.equal(asked[0].state, "open"); assert.match(asked[0].subject, /^看一眼结果：今天页改成日报/);
  assert.match(asked[0].question, /按试行中的方法「照原型改界面」做的/);
});
