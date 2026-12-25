import type { RunDeliveryFacts } from "@evoloop/contracts/ports";

/**
 * A completed Run on an in-progress Task that has no Delivery yet. It is not "already delivered": the next step is a
 * Delivery record, not another Run. `TASK_ALREADY_DELIVERED` keeps meaning a Delivery exists (or a Run is still going).
 */
export const RUN_COMPLETED_UNDELIVERED = "RUN_COMPLETED_UNDELIVERED";

const sealing = new Set(["submitted", "sealing", "unknown", "sealed"]);

/** The Run fields that decide which way on exists. */
export interface UndeliveredRun {
  id: string; sessionId: string;
  stopRequestedAt?: string | null;
  evaluationBinding?: unknown;
}

/** Who records the missing Delivery and how, in the words every refusal of this state uses. Each branch names a step that works. */
export function undeliveredRunGuidance(run: UndeliveredRun, facts: RunDeliveryFacts | null): string {
  const done = `Run ${run.id} 已完成、还没有交付记录。`;
  const redo = "由有决定权的人 task.reopen 再 task.start，按新修订开新的 Run，在那个 Run 里用 ordinary.submit 签名提交。";
  // No Delivery may cite a stopped Run (migration 078 trigger), so recording it is no way on.
  if (run.stopRequestedAt)
    return `${done}这个 Run 是按请求停下的，引用它的交付会被拒（RUN_STOPPED），不能补记。要重做：${redo}`;
  // An evaluation attempt's Delivery comes only from what it signed while it ran (DELIVERY_EVALUATION_RUN_UNSIGNED otherwise).
  if (run.evaluationBinding)
    return `${done}这是评价尝试的 Run，它的交付只认 Run 里的签名提交，不能补记。要再试，按评价流程用新的 Session 开下一次评价尝试；要按普通方式重做：${redo}`;
  const head = `${done}不用再开 Run、排队伍或改派。`;
  if (facts?.managed)
    return `${head}这是受管 Loop 的 Run，交付由它的 worker.submit 封存，请 Leader 按这个 Loop 的结果处理。`;
  if (facts?.submissionState && sealing.has(facts.submissionState))
    return `${head}它的签名提交（${facts.submissionState}）还在封存，等封存器登记交付；进度读 ordinary-runs/${run.id}/submission。`;
  if (facts?.submissionState)
    return `${head}它的签名提交是 ${facts.submissionState}，没有封存成交付；按 ordinary-runs/${run.id}/submission 里的原因处理。`;
  const how = `用 delivery.record 补记：带 runId ${run.id}、Task 当前版本（expectedVersion）和产物的引用、修订、hash。`;
  if (!facts) return `${head}由原承担者${how}`;
  if (facts.fixedRecipient) return `${head}由原承担者 ${facts.fixedRecipient} ${how}`;
  return `${head}这个 Run 没有登记固定接收者：由 Leader 核对 Session ${run.sessionId} 的产物，再定由谁用 delivery.record 补记。`;
}
