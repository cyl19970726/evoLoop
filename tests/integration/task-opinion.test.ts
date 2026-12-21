import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readLeaderWorkTask } from "@evoloop/adapter-postgres/work-index";
import { judgeMyDelivery } from "@evoloop/contracts/delivery-for-me";
import { acceptanceConditions, taskOpinionReason, type CommandResult } from "@evoloop/contracts";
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
  const legacy = await f.create({ title: "旧验收", acceptancePurpose: null, content: "# 已登记决定\n\n决定：维持现有分工。\n\n问题：历史讨论内容。" });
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

test("the current handoff changes the reader's next action and prevents a late opinion without writing a signature", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const taskId = await f.create({ title: "分工提案" });
  const original = await f.deliver(taskId);
  const draft = await f.opinion(taskId, "还没发出的意见。");
  const unrelated = await f.create({ title: "仍然需要本人给意见" });
  await f.deliver(unrelated);
  const needsQuestion = await f.create({ title: "等负责人补问题", content: "## 请你给意见\n\n决定：核对分工。\n\n## 材料\n\n这句话是问题吗？" });
  await f.deliver(needsQuestion);
  const read = async (id: string) => {
    const item = await readLeaderWorkTask(f.pool, f.projectId, id);
    assert.ok(item);
    return item;
  };
  assert.deepEqual((await read(taskId)).reader, { kind: "opinion", consumer: f.human.actorId });
  assert.deepEqual((await read(needsQuestion)).reader, { kind: "missing-question", consumer: f.human.actorId, requirement: (await f.task(needsQuestion)).revision.acceptance });
  assert.equal(judgeMyDelivery(await read(needsQuestion), f.human.actorId).kind, "none");

  const implementation = await f.create({ title: "按决定落实分工" });
  const implemented = await f.deliver(implementation);
  assert.equal((await f.issue(f.human, await f.opinion(implementation, "已读回分工实施。"))).status, "applied");
  const closed = await f.applied({ type:"task.close", taskId: implementation, expectedVersion: (await f.task(implementation)).task.version,
    deliveryId: implemented.id, acceptanceResult: "met", acceptanceEvidence: "已读回实施", reason: "固定实施结果" });
  const nextTask = await f.create({ title: "回看分工效果" });
  const state = await f.task(taskId);
  const nextCheckAt = "2026-12-04T12:00:00.000Z";
  const followUp = { type: "task.attention.followUp.set", taskId, expectedTaskVersion: state.task.version,
    expectedTaskRevisionId: state.revision.id, waitingOn: { kind: "task", id: nextTask }, decision: "acted",
    actionTaken: "分工安排已落实。试行由现有团队承担。验收约定见历史。",
    nextCheckAt, releaseHandoff: null, reason: "记录已批准并落实的分工" };
  await f.applied({ ...followUp, expectedVersion: 0, evidenceRef: "task:" + implementation + "@" + implemented.taskRevisionId });
  assert.equal((await read(taskId)).reader?.kind, "opinion", "an implementation still open at the cited revision does not establish the result");
  await f.applied({ ...followUp, expectedVersion: 1, evidenceRef: "task:" + implementation + "@" + closed.revisionId });

  const handedOff = await read(taskId);
  assert.deepEqual(handedOff.reader, { kind: "followed", summary: "分工安排已落实。试行由现有团队承担。", nextCheckAt,
    nextTask: { id: nextTask, title: "回看分工效果", owner: state.task.owner, state: "open" },
    evidence: { taskId: implementation, revisionId: closed.revisionId } });
  assert.equal(handedOff.responsible.id, nextTask);
  assert.equal(handedOff.delivery?.deliveryId, original.id);
  assert.equal(judgeMyDelivery(handedOff, f.human.actorId).kind, "none");
  assert.equal(judgeMyDelivery(await read(unrelated), f.human.actorId).kind, "waiting");
  rejected(await f.issue(f.human, draft), "VERSION_CONFLICT");
  const reviewDelivery = await f.deliver(nextTask);
  assert.equal((await f.issue(f.human, await f.opinion(nextTask, "读回分工回看。"))).status, "applied");
  await f.applied({ type: "task.close", taskId: nextTask, expectedVersion: (await f.task(nextTask)).task.version,
    deliveryId: reviewDelivery.id, acceptanceResult: "met", acceptanceEvidence: "已独立核对回看", reason: "复验完成" });
  const completed = await read(taskId);
  assert.equal(completed.reader?.kind === "followed" && completed.reader.nextTask.state, "done");
  assert.equal(completed.delivery?.deliveryId, original.id);
  assert.equal(judgeMyDelivery(completed, f.human.actorId).kind, "none");
  rejected(await f.issue(f.human, draft), "VERSION_CONFLICT");

  const revisedReview = await f.create({ title: "下一次分工回看" });
  await f.applied({ ...followUp, waitingOn: { kind: "task", id: revisedReview }, expectedVersion: 2,
    evidenceRef: "task:" + implementation + "@" + closed.revisionId });
  await f.applied({ type: "task.cancel", taskId: revisedReview, expectedVersion: (await f.task(revisedReview)).task.version,
    reason: "分工负责人需要另约回看时间" });
  const cancelled = await read(taskId);
  assert.equal(cancelled.reader?.kind === "followed" && cancelled.reader.nextTask.state, "cancelled");
  assert.equal(cancelled.responsible.kind, "role");
  assert.equal(cancelled.responsible.id, (await f.task(revisedReview)).task.owner);
  assert.equal(cancelled.currentRevisionId, state.revision.id);
  assert.equal(cancelled.delivery?.deliveryId, original.id);
  assert.equal(judgeMyDelivery(cancelled, f.human.actorId).kind, "none");
  rejected(await f.issue(f.human, draft), "VERSION_CONFLICT");
  assert.deepEqual((await f.task(taskId)).observations, []);

  const replacement = await f.deliver(taskId, "新待答议题的固定交付");
  assert.notEqual(replacement.id, original.id);
  assert.notEqual(replacement.taskRevisionId, state.revision.id);
  assert.equal((await read(taskId)).reader?.kind, "opinion");
  assert.equal(judgeMyDelivery(await read(taskId), f.human.actorId).kind, "waiting");
  const fresh = await f.opinion(taskId, "下一季再核本次争议。");
  assert.equal((await f.issue(f.human, fresh)).status, "applied");
  assert.equal((await f.task(taskId)).observations?.at(-1)?.deliveryId, replacement.id);

});

test("formal human acceptance without an opinion request stays visible and guards the fixed Delivery", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const taskId = await f.create({ title: "本人验收两个月的报告", acceptancePurpose: "acceptance",
    content: "## 核对报告\n\n开固定报告，核两个月总数，再登记验收。" });
  const first = await f.deliver(taskId);
  const row = await readLeaderWorkTask(f.pool, f.projectId, taskId);
  assert.ok(row);
  assert.deepEqual(row.reader, { kind: "acceptance", consumer: f.human.actorId });
  assert.equal(judgeMyDelivery(row, f.human.actorId).kind, "waiting");
  const { opinionBaseline, ...draft } = await f.opinion(taskId, "十月 37，十一月 52，合计 89。");
  const command = { ...draft, acceptanceBaseline: opinionBaseline };
  rejected(await f.issue(f.other, command), "TRUSTED_HUMAN_REQUIRED");
  const second = await f.deliver(taskId, "新版核数报告");
  assert.notEqual(first.id, second.id);
  rejected(await f.issue(f.human, command), "VERSION_CONFLICT");
  assert.equal((await f.task(taskId)).observations?.length, 0);
  const { opinionBaseline: currentBaseline, ...currentDraft } = await f.opinion(taskId, command.evidence);
  const current = { ...currentDraft, operationId: randomUUID(), acceptanceBaseline: currentBaseline, conditionResults: [{ number: 1, result: "passed" }] };
  const applied = await f.issue(f.human, current);
  assert.equal(applied.status, "applied", JSON.stringify(applied));
  assert.deepEqual(await f.issue(f.human, current), applied);
  const [saved] = (await f.task(taskId)).observations!;
  assert.equal(saved?.deliveryId, second.id);
  assert.equal(saved?.actorId, f.human.actorId);
  assert.equal(saved?.evidence, command.evidence);
});

test("an explicit request without a question section waits for its author, not human acceptance", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const taskId = await f.create({
    title: "排班方案等负责人补问题",
    content: "# 验收步骤\n\n请本人对下一轮排班方案给意见。具体待答问题由产品开发补充。\n\n关闭后下一步：无。",
    acceptance: "指定本人就当前排班方案给意见，提出人须先给出具体问题和背景，再由本人答复。",
  });
  await f.deliver(taskId);
  const row = await readLeaderWorkTask(f.pool, f.projectId, taskId);
  assert.ok(row);
  assert.deepEqual(row.reader, { kind: "missing-question", consumer: f.human.actorId, requirement: (await f.task(taskId)).revision.acceptance });
  assert.equal(row.responsible.kind, "role");
  assert.equal(row.responsible.id, (await f.task(taskId)).task.owner);
  assert.equal(judgeMyDelivery(row, f.human.actorId).kind, "none");
  const { opinionBaseline, ...draft } = await f.opinion(taskId, "该意见还没有说明要回答的问题。");
  rejected(await f.issue(f.human, { ...draft, acceptanceBaseline: opinionBaseline }), "TASK_ACCEPTANCE_UNAVAILABLE");
  assert.deepEqual((await f.task(taskId)).observations, []);
});

test("only the saved purpose classifies reworded and historical requests, and it reads back on the exact revision", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const sourceText = "请本人对下一轮排班方案给意见。具体待答问题由产品开发补充。";
  const sourceRequirement = "指定本人就当前排班方案给意见，提出人须先给出具体问题和背景，再由本人答复。";
  const original = await f.create({ title: "排班原句", content: sourceText, acceptance: sourceRequirement });
  const paraphrase = await f.create({ title: "排班同义改写",
    content: "# 轮班安排\n\n产品开发先把想问的事情列清楚。等问题齐了，再请我说说对下轮排班的看法。",
    acceptance: "开发把要讨论的事和来龙去脉写清后，请我谈谈这份轮班安排。" });
  const read = async (id: string) => {
    const item = await readLeaderWorkTask(f.pool, f.projectId, id);
    assert.ok(item?.delivery);
    return item;
  };
  for (const id of [original, paraphrase]) {
    await f.deliver(id);
    const row = await read(id);
    assert.equal(row.reader?.kind, "missing-question");
    assert.equal(row.responsible.id, (await f.task(id)).task.owner);
    assert.equal(judgeMyDelivery(row, f.human.actorId).kind, "none");
  }

  const prior = await f.task(original);
  const tally = "本轮只核数：打开固定报告，复算十月和十一月合计，再登记使用观察。";
  const reopened = await f.applied({ type: "task.reopen", taskId: original, expectedVersion: prior.task.version, reason: "本期核数采用新约定" });
  const changed = await f.applied({ type: "task.update", taskId: original, expectedVersion: reopened.version,
    title: "本期核数", content: tally + "\n\n上期作废，原文留档。\n" + sourceText,
    acceptance: tally + "\n\n上期作废，原文留档。\n" + sourceRequirement,
    acceptancePurpose: "acceptance", owner: prior.task.owner, reason: "本期以实际核数验收" });
  await f.applied({ type: "task.start", taskId: original, expectedVersion: changed.version, basis: [], reason: "固定本期核数" });
  const delivery = await f.deliver(original);
  const row = await read(original);
  assert.equal(row.reader?.kind, "acceptance");
  assert.equal(judgeMyDelivery(row, f.human.actorId).kind, "waiting");
  assert.equal((await f.task(original)).proposal?.acceptancePurpose, "acceptance");
  const originalProposal = await f.workflow.getTaskRevision(f.human, f.projectId, original, prior.revision.id);
  const changedProposal = await f.workflow.getTaskRevision(f.human, f.projectId, original, changed.revisionId);
  assert.equal(originalProposal.acceptancePurpose, "opinion");
  assert.equal(changedProposal.acceptancePurpose, "acceptance");
  const { opinionBaseline, ...draft } = await f.opinion(original, "37 + 52 = 89。");
  const conditionResults = acceptanceConditions((await f.task(original)).revision.acceptance).map((_, i) => ({ number: i + 1, result: "passed" as const }));
  assert.equal((await f.issue(f.human, { ...draft, acceptanceBaseline: opinionBaseline, conditionResults })).status, "applied");
  assert.deepEqual((await f.task(original)).observations?.map(value => [value.deliveryId, value.evidence]), [[delivery.id, draft.evidence]]);

  const legacy = await f.create({ title: "旧记录 · 用途未声明", acceptancePurpose: null,
    content: "# 旧交付\n\n阅读固定报告中的两个月数据。", acceptance: "阅读固定报告中的两个月数据。" });
  await f.deliver(legacy);
  const unknown = await read(legacy);
  assert.deepEqual(unknown.reader, { kind: "purpose-unspecified", consumer: f.human.actorId, requirement: "阅读固定报告中的两个月数据。" });
  assert.equal(judgeMyDelivery(unknown, f.human.actorId).kind, "none");
  assert.equal(unknown.responsible.id, (await f.task(legacy)).task.owner);
  const { opinionBaseline: legacyBaseline, ...legacyDraft } = await f.opinion(legacy, "我实际核对了历史报告。");
  assert.equal((await f.issue(f.human, { ...legacyDraft, acceptanceBaseline: legacyBaseline, conditionResults: [{ number: 1, result: "passed" }] })).status, "applied");
});
