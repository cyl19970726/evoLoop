import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { taskOpinionReason, type CommandResult } from "@evoloop/contracts";
import { opinionFixture } from "./task-opinion-fixture.js";

function rejected(result: CommandResult, code: string) {
  assert.equal(result.status, "rejected", JSON.stringify(result));
  assert.equal(result.code, code);
}

test("a task opinion belongs to the named real human and the current fixed Delivery", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const taskId = await f.create({ title: "分工调整" });
  const first = await f.deliver(taskId);
  const draft = await f.opinion(taskId, "文档仍跟每次代码改动一起更新。");
  const { opinionBaseline: _, ...unguarded } = draft;
  rejected(await f.issue(f.human, unguarded), "TASK_OPINION_BASELINE_REQUIRED");
  const staleRevision = { ...draft, opinionBaseline: { ...draft.opinionBaseline, taskRevisionId: randomUUID() } };
  rejected(await f.issue(f.human, staleRevision), "VERSION_CONFLICT");
  rejected(await f.issue(f.other, draft), "TRUSTED_HUMAN_REQUIRED");
  rejected(await f.issue({ ...f.human, identityKind: "agent" }, draft), "TRUSTED_HUMAN_REQUIRED");
  await assert.rejects(f.issue({ ...f.human, permissions: ["document"] }, draft), { code: "FORBIDDEN" });
  await assert.rejects(f.issue(f.human, { ...draft, evidence: " \n  " }), { code: "INVALID_COMMAND" });

  const next = await f.deliver(taskId, "分工调整 · 第二份报告");
  rejected(await f.issue(f.human, draft), "VERSION_CONFLICT");
  const current = await f.opinion(taskId, draft.evidence);
  rejected(await f.issue(f.human, { ...current, deliveryId: first.id }), "VERSION_CONFLICT");
  assert.deepEqual((await f.task(taskId)).observations, []);

  const command = { ...current, operationId: randomUUID() };
  const result = await f.issue(f.human, command);
  assert.equal(result.status, "applied", JSON.stringify(result));
  assert.deepEqual(await f.issue(f.human, command), result);
  rejected(await f.issue(f.human, current), "TASK_OPINION_ALREADY_RECORDED");
  const read = await f.task(taskId);
  assert.equal(read.task.state, "in_progress");
  assert.equal(read.task.currentRevisionId, next.taskRevisionId);
  assert.deepEqual(read.closures, []);
  assert.equal(read.observations!.length, 1);
  const [saved] = read.observations!;
  assert.deepEqual({ id: saved!.id, deliveryId: saved!.deliveryId, actorId: saved!.actorId, observer: saved!.observer,
    observerKind: saved!.observerKind, evidence: saved!.evidence, result: saved!.result, reason: saved!.reason },
    { id: result.revisionId, deliveryId: next.id, actorId: f.human.actorId, observer: f.human.actorId,
      observerKind: "human", evidence: draft.evidence, result: "used", reason: taskOpinionReason });
});

test("a task opinion needs an explicit question and the current Delivery's active precondition", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const legacy = await f.create({ title: "旧验收", content: "# 已登记决定\n\n决定：维持现有分工。\n\n问题：历史讨论内容。" });
  await f.deliver(legacy);
  rejected(await f.issue(f.human, await f.opinion(legacy, "旧任务并未征求意见。")), "TASK_OPINION_UNAVAILABLE");

  const taskId = await f.create({ title: "等正式发布后再答", precondition: "release" });
  const delivery = await f.deliver(taskId);
  const draft = await f.opinion(taskId, "发布后愿意先试。");
  rejected(await f.issue(f.human, draft), "TASK_OPINION_PRECONDITION");
  await f.applied({ type: "task.acceptancePrecondition.mark", taskId, deliveryId: delivery.id,
    evidence: "隔离环境已发布", satisfiedAt: delivery.createdAt });
  await f.applied({ type: "task.acceptancePrecondition.void", taskId, deliveryId: delivery.id,
    reason: "原发布标记需更正" });
  rejected(await f.issue(f.human, draft), "TASK_OPINION_PRECONDITION");
  await f.applied({ type: "task.acceptancePrecondition.mark", taskId, deliveryId: delivery.id,
    evidence: "复核发布记录", satisfiedAt: delivery.createdAt });
  assert.equal((await f.issue(f.human, draft)).status, "applied");

  await f.deliver(taskId, "等待新成果发布");
  rejected(await f.issue(f.human, await f.opinion(taskId, "新交付还没发布。")), "TASK_OPINION_PRECONDITION");
});
