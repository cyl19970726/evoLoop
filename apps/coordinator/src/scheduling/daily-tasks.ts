import { randomUUID } from "node:crypto";
import type { PgTaskTimingStore } from "@evoloop/adapter-postgres/task-timing";
import type { Principal } from "@evoloop/contracts";
import type { WorkflowService } from "@evoloop/core";

/** Resume committed slots even on a tick which generated nothing. The command consumes the intent
 * and appends the entry in one transaction, after checking the current destination again. */
export async function dispatchDueDailyTasks(store: PgTaskTimingStore, workflow: WorkflowService, projectId: string,
  principal: Principal, roleId: string, scopeId: string, now: string): Promise<void> {
  const pending = await store.pendingDispatches(projectId, principal.actorId, roleId, scopeId, now);
  const failures: string[] = [];
  for (const task of pending) {
    const result = await workflow.execute(principal, { type: "line.append", projectId, operationId: randomUUID(),
      sessionId: task.sessionId, taskId: task.taskId, expectedTaskVersion: task.version, source: "task_timing",
      reason: "每日任务到点，进入负责会话的队伍" });
    if (result.status === "rejected" && !["TIMING_DISPATCH_CHANGED", "TASK_ALREADY_QUEUED", "VERSION_CONFLICT"].includes(result.code))
      failures.push(`${task.taskId}: ${result.code}`);
  }
  if (failures.length) throw new Error(`Daily Task dispatch: ${failures.join(", ")}`);
}
