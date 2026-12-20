import { randomUUID } from "node:crypto";
import type { PgTaskTimingStore } from "@evoloop/adapter-postgres/task-timing";
import type { Principal } from "@evoloop/contracts";
import type { WorkflowService } from "@evoloop/core";

const localDay = (at: Date, timezone: string): string =>
  new Intl.DateTimeFormat("zh-CN", { timeZone: timezone, month: "numeric", day: "numeric" }).format(at);

/**
 * Daily copies that piled up unstarted (a paused or busy Session) are merged into the newest one: each older copy with no Run is
 * cancelled with the reason written on it and counted as a skipped slot. A copy that has started is never touched.
 */
export async function mergeStaleDailyTasks(store: PgTaskTimingStore, workflow: WorkflowService, projectId: string,
  principal: Principal, roleId: string, scopeId: string, now: string): Promise<string[]> {
  const stale = await store.staleUnstartedCopies(projectId, principal.actorId, roleId, scopeId, now);
  const failures: string[] = [];
  const merged = new Map<string, number>();
  for (const copy of stale) {
    const result = await workflow.execute(principal, { type: "task.cancel", projectId, operationId: randomUUID(), taskId: copy.taskId,
      expectedVersion: copy.version,
      reason: `每日例行任务合并：${localDay(copy.plannedAtUtc, copy.timezone)}这一份一直没开工，已有更新的一份（${localDay(copy.newestAtUtc, copy.timezone)}），暂停或排队攒下的旧例行只保留最新一份，这一份按跳过记录` });
    if (result.status === "applied") merged.set(copy.seriesId, (merged.get(copy.seriesId) ?? 0) + 1);
    else if (!["VERSION_CONFLICT", "INVALID_STATE", "TASK_BUSY"].includes(result.code)) failures.push(`${copy.taskId}: ${result.code}`);
  }
  for (const [seriesId, count] of merged) await store.addSkipped(projectId, seriesId, count, now);
  return failures;
}

/** Resume committed slots even on a tick which generated nothing. The command consumes the intent
 * and appends the entry in one transaction, after checking the current destination again. */
export async function dispatchDueDailyTasks(store: PgTaskTimingStore, workflow: WorkflowService, projectId: string,
  principal: Principal, roleId: string, scopeId: string, now: string): Promise<void> {
  const mergeFailures = await mergeStaleDailyTasks(store, workflow, projectId, principal, roleId, scopeId, now);
  const pending = await store.pendingDispatches(projectId, principal.actorId, roleId, scopeId, now);
  const failures: string[] = mergeFailures.map(item => `merge ${item}`);
  for (const task of pending) {
    const result = await workflow.execute(principal, { type: "line.append", projectId, operationId: randomUUID(),
      sessionId: task.sessionId, taskId: task.taskId, expectedTaskVersion: task.version, source: "task_timing",
      reason: "每日任务到点，进入负责会话的队伍" });
    if (result.status === "rejected" && !["TIMING_DISPATCH_CHANGED", "TASK_ALREADY_QUEUED", "VERSION_CONFLICT"].includes(result.code))
      failures.push(`${task.taskId}: ${result.code}`);
  }
  if (failures.length) throw new Error(`Daily Task dispatch: ${failures.join(", ")}`);
}
