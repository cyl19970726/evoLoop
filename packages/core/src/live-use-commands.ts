/**
 * "Handed over" and the record of real use (DEC-073). Handed over is the service's own finding: the close rule of a `used` Task,
 * without the record of real use. It is written once per Delivery by the periodic check, or on the spot when a use is recorded.
 */
import { type AppliedResult, type Command, type Delivery, type MergeFactReader, type Principal, type Task,
  type TaskCompletionView, type TaskHandover, type TaskLiveUseView } from "@evoloop/contracts";
import { DomainError, type Reader, type Transaction } from "@evoloop/contracts/ports";
import type { LiveUseCommand } from "@evoloop/contracts/live-use";
import { applyWorkflow, completionView, requireMerged, usedMergeDeliveries } from "./workflow.js";
import { assertAgreedUse, beijing, isProjectUser, liveUseStore, saysWhatWasSeen, writeWhatWasSeen } from "./live-use.js";
import { appendRework } from "./task-dispatch-guard.js";
import { taskInputChanged } from "./task-input.js";

export interface HandoverInput {
  projectId: string;
  taskId: string;
  now: string;
  nextId(): string;
  mergeFacts?: MergeFactReader;
}

/**
 * Whether the latest Delivery of a `used` Task is handed over now; throws the close rule's own refusal when it is not. Reads only,
 * so a read transaction is enough. The result is what would be written.
 */
export async function assessHandover(reader: Reader, input: HandoverInput): Promise<TaskHandover> {
  const task = await reader.getTask(input.taskId);
  if (!task) throw new DomainError("NOT_FOUND", "Task not found");
  const deliveries = await reader.listDeliveries(task.id);
  const latest = deliveries.at(-1);
  if (!latest) throw new DomainError("LIVE_USE_NOT_HANDED_OVER", "还没有交付。");
  // With `checkOnly` the close rule only reads, so a reader is all it uses.
  await applyWorkflow({ tx: reader as Transaction, checkOnly: true, handoverCheck: true, now: input.now, nextId: input.nextId,
    principal: { actorId: "handover-check", projectIds: [input.projectId], permissions: [] },
    command: { type: "task.close", projectId: input.projectId, operationId: input.nextId(), taskId: task.id, deliveryId: latest.id,
      expectedVersion: task.version, acceptanceResult: "met", acceptanceEvidence: "check only", reason: "check only" },
    ...(input.mergeFacts ? { mergeFacts: input.mergeFacts } : {}) });
  // The closure trigger asks this of the row itself; a handover asks it too.
  if (!await liveUseStore(reader).acceptanceRelaysUsed(task.id, latest.id))
    throw new DomainError("LIVE_USE_NOT_HANDED_OVER", "有一项验收安排还没有对应的验收记录。");
  const toMerge = await usedMergeDeliveries(reader, task.id, deliveries);
  const merged = toMerge.length ? await requireMerged(input.projectId, toMerge, input.mergeFacts) : null;
  return { projectId: input.projectId, taskId: task.id, deliveryId: latest.id, taskRevisionId: latest.taskRevisionId,
    pullRequest: merged?.pullRequest ?? null, head: merged?.head ?? null, mainCommit: merged?.mainCommit ?? null, handedOverAt: input.now };
}

export interface LiveUseContext {
  tx: Transaction;
  principal: Principal;
  command: LiveUseCommand;
  now: string;
  nextId(): string;
  mergeFacts?: MergeFactReader;
  /** The project owner the service is configured with, when there is one. */
  projectOwner: string | null;
  isProjectActor?: (projectId: string, actorId: string) => Promise<boolean>;
}

type Outcome = { result: AppliedResult; effects: { kind: string; entityId: string; version: number }[] };

async function usedTask(tx: Transaction, taskId: string): Promise<Task> {
  const task = await tx.getTask(taskId);
  if (!task) throw new DomainError("NOT_FOUND", "Task not found");
  if ((await tx.getTaskProposal(task.id))?.completionBoundary !== "used")
    throw new DomainError("LIVE_USE_NOT_EXPECTED", "这件任务的完成边界不是 used，不记真用。要记，先在待办状态用 task.update 把 completionBoundary 改成 used。");
  if (task.state === "done" || task.state === "cancelled") throw new DomainError("INVALID_STATE", "任务已经结束。");
  return task;
}

export async function applyLiveUse({ tx, principal, command: c, now, nextId, mergeFacts, projectOwner, isProjectActor }: LiveUseContext): Promise<Outcome> {
  const task = await usedTask(tx, c.taskId);
  const store = liveUseStore(tx);
  const actorId = principal.actorId;
  const done = (revisionId?: string): Outcome => ({
    result: { status: "applied", operationId: c.operationId, entityId: task.id, version: task.version, ...(revisionId && { revisionId }) },
    effects: [{ kind: "task", entityId: task.id, version: task.version }],
  });
  if (c.type === "task.liveUse.plan") {
    await assertAgreedUse(c.projectId, c, now, isProjectActor);
    if ((await tx.listDeliveries(task.id)).some(delivery => (delivery.submittedByActorId ?? delivery.actorId) === c.by))
      throw new DomainError("LIVE_USE_BY_AUTHOR", `${c.by} 交付过这件任务，记不了它的真用；约别人。`);
    const current = await store.getLiveUsePlan(task.id);
    await store.appendLiveUsePlan({ projectId: c.projectId, taskId: task.id, version: (current?.version ?? 0) + 1,
      by: c.by, dueAt: c.dueAt, where: c.where, actorId, reason: c.reason, createdAt: now });
    return done();
  }
  if (task.state !== "in_progress") throw new DomainError("LIVE_USE_NOT_HANDED_OVER", "任务还没开工，没有可用的交付。");
  const deliveries = await tx.listDeliveries(task.id);
  const latest = deliveries.at(-1);
  // A delivery of an earlier revision counts no more. Say "changed" only where the words did: a rework or a return to todo changes none.
  if (latest && latest.taskRevisionId !== task.currentRevisionId)
    throw new DomainError("STALE_DELIVERY", (await taskInputChanged(tx, task, latest.taskRevisionId)
      ? "任务改过了，手上这份交付是按改之前的要求做的。要在现在这一版上重新交付、重新验收"
      : "这件任务退回重做过，手上这份交付不算数了。要重新交付、重新验收") + "，交了以后再记。");
  if (!latest || latest.id !== c.deliveryId)
    throw new DomainError("STALE_DELIVERY", latest ? `这件任务后来又交过一次，真用要记在最新那次交付上。\n（智能体用：deliveryId 填 ${latest.id}）` : "还没有交付。");
  if (deliveries.some(delivery => (delivery.submittedByActorId ?? delivery.actorId) === actorId))
    throw new DomainError("LIVE_USE_BY_AUTHOR", "交付过这件任务的身份不能记它的真用记录；换约定的使用者记。");
  const plan = await store.getLiveUsePlan(task.id);
  if (plan?.by !== actorId && !isProjectUser(principal, c.projectId, projectOwner))
    throw new DomainError("LIVE_USE_NOT_ALLOWED", `只有约定的使用者${plan ? `（${plan.by}）` : ""}和使用者本人能记真用。使用者本人是项目配置的 projectOwners（没配时是带任务决定权的人）用本人身份记，智能体身份不算。`);
  if (principal.identityKind !== "human" && !saysWhatWasSeen(c.seen)) throw new DomainError("CONDITION_SEEN_REQUIRED", writeWhatWasSeen);
  const usedAt = Date.parse(c.usedAt);
  if (usedAt < Date.parse(latest.createdAt) || usedAt > Date.parse(now) + 60_000)
    throw new DomainError("LIVE_USE_NOT_ALLOWED", `使用时间要在这份交付登记之后（${beijing(latest.createdAt)}）、现在之前（${beijing(now)}）。`);
  let handover = await store.handoverInForce(task.id);
  if (!handover) {
    if (await store.getHandover(latest.id))
      throw new DomainError("LIVE_USE_NOT_HANDED_OVER", "这份交付已经被退回（真用不好，或之后又记了没做到），改好重新交付后再记。");
    try {
      handover = await assessHandover(tx, { projectId: c.projectId, taskId: task.id, now, nextId, ...(mergeFacts ? { mergeFacts } : {}) });
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      // The refusal is read by a person: a rule whose own words are not Chinese is named by its code only.
      const why = /[\u4e00-\u9fff]/.test(error.message) ? error.message : "验收这一关还没过。";
      throw new DomainError("LIVE_USE_NOT_HANDED_OVER", `还没交了，先不记真用（${error.code}）：${why}`);
    }
    await store.insertHandover(handover);
  }
  const record = { projectId: c.projectId, id: nextId(), taskId: task.id, taskRevisionId: latest.taskRevisionId, deliveryId: latest.id,
    actorId, usedAt: new Date(usedAt).toISOString(), where: c.where, seen: c.seen, result: c.result, createdAt: now };
  await store.insertLiveUse(record);
  const outcome = done(record.id);
  if (c.result === "bad") {
    const entry = await appendRework(tx, task, latest, { observationId: null, liveUseId: record.id, actorId, reason: c.seen }, now, nextId);
    if (entry) outcome.effects.push({ kind: "line.append", entityId: entry.id, version: entry.version });
  }
  return outcome;
}

export const isLiveUseCommand = (command: Command): command is LiveUseCommand =>
  command.type === "task.liveUse.plan" || command.type === "task.liveUse.record";

/** How a `used` Task reads back: the handover, who is to use it, and what was seen. */
export async function usedCompletionView(projectId: string, deliveries: readonly Delivery[], toMerge: readonly Delivery[],
  liveUse: TaskLiveUseView, mergeFacts: MergeFactReader | undefined,
  /** An open Task that asks for something else than it did when it was last delivered. */
  changed: boolean,
  /** Whether everything but the handover row itself is in place, given what was just read about the merge. */
  readyToHandOver: (mergeFacts: MergeFactReader | undefined) => Promise<boolean>): Promise<TaskCompletionView> {
  const latest = deliveries.at(-1);
  const merge = toMerge.length ? await completionView(projectId, "merged", toMerge, mergeFacts) : null;
  const records = latest ? liveUse.records.filter(record => record.deliveryId === latest.id) : [];
  const bad = records.some(record => record.result === "bad");
  const met = !bad && !!liveUse.handedOver && records.some(record => record.result === "good");
  const plan = liveUse.plan;
  const unhanded = async () => {
    if (!latest) return "还没交了：还没有交付";
    if (changed) return "还没交了：任务改过了，要重新交付";
    if (merge && !merge.met) return `还没交了（${merge.reason.replace(/^边界是 merged：/, "")}）`;
    // The repository was read above: hand that answer on, so it is not read again inside a transaction.
    const fact = merge?.fact;
    return await readyToHandOver(fact ? async () => fact : mergeFacts) ? "验收过了，正在登记“交了”" : "还没交了（验收还没过）";
  };
  const reason = met ? "真用过"
    : bad ? "真用下来不好，返工中：改好重新交付，交了以后再真用一次"
    : liveUse.handedOver ? `交了，等真用：${plan ? `约了 ${plan.by}，在 ${beijing(plan.dueAt)}之前到${plan.where}用一次` : "约谁、什么时候、在哪真用还没定"}`
    : await unhanded();
  return { boundary: "used", met, pullRequest: merge?.pullRequest ?? null, head: merge?.head ?? null, fact: merge?.fact ?? null, reason,
    handedOver: liveUse.handedOver, liveUse: { plan, records: liveUse.records } };
}
