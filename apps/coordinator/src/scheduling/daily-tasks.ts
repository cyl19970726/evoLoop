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
/** At most this many copies are closed in one dispatch; more than that is unusual enough that a person decides (the Leader is told, nothing is closed). */
export const MAX_MERGED_PER_DISPATCH = 20;
export type MergeNotice = (projectId: string, content: string, key: string) => Promise<unknown>;

export async function mergeStaleDailyTasks(store: PgTaskTimingStore, workflow: WorkflowService, projectId: string,
  principal: Principal, roleId: string, scopeId: string, now: string, notify?: MergeNotice): Promise<string[]> {
  const stale = await store.staleUnstartedCopies(projectId, principal.actorId, roleId, scopeId, now, MAX_MERGED_PER_DISPATCH + 1);
  const failures: string[] = [];
  if (stale.length > MAX_MERGED_PER_DISPATCH) {
    const text = `【每日例行任务攒了很多没开工的旧份】范围 ${scopeId} 里至少有 ${stale.length} 份没开工的旧份，超过一次最多合并 ${MAX_MERGED_PER_DISPATCH} 份的上限，所以系统一份也没取消。请核对这个系列是不是停了很久，再决定是逐份取消还是怎么处理。这是系统通知，同一天只发一次。`;
    try { await notify?.(projectId, text, `${scopeId}:${now.slice(0, 10)}`); } catch (error) { failures.push(`notice: ${error instanceof Error ? error.message.slice(0, 80) : "failed"}`); }
    return failures;
  }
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
  principal: Principal, roleId: string, scopeId: string, now: string, notify?: MergeNotice): Promise<void> {
  const mergeFailures = await mergeStaleDailyTasks(store, workflow, projectId, principal, roleId, scopeId, now, notify);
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
