// The registration facts that say how a Task came about (its record, schedule, timing and first author): one read for 今天 and the task
// list. The rule that turns them into 定时到点 / 你提的 / 会话发现 is shared/taskSource.ts.
import type { TaskDetail, TaskTimingView } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { TaskScheduleOrigin } from "@evoloop/contracts/scheduling";
import { api } from "./api";
import { leaderProjectionMatchesTask } from "./leaderWorkLoad";

export type ReportTaskFacts = {
  detail: TaskDetail | undefined;
  origin: TaskScheduleOrigin | null | undefined;
  timing: TaskTimingView | null | undefined;
  /** Who registered the first revision; read only when no schedule produced the Task. */
  author?: string | null | undefined;
};

/** Read only the individual records that can appear on the page, with bounded concurrency. */
export async function readReportTaskFacts(projectId: string, items: readonly LeaderWorkTask[], timing: ReadonlyMap<string, TaskTimingView | null>, signal: AbortSignal) {
  const client = api();
  const facts = new Map<string, ReportTaskFacts>();
  for (let offset = 0; offset < items.length; offset += 6) {
    signal.throwIfAborted();
    await Promise.all(items.slice(offset, offset + 6).map(async item => {
      const id = item.taskId;
      const [task, schedule, time] = await Promise.all([
        client.task(projectId, id).catch(() => undefined),
        client.taskOrigin(projectId, id).catch(() => undefined),
        timing.has(id) ? timing.get(id) : client.taskTiming(projectId, id).catch(() => undefined),
      ]);
      const detail = task?.task.projectId === projectId && leaderProjectionMatchesTask(item, task.task) ? task : undefined;
      const origin = schedule && (!schedule.scheduleId || !Number.isFinite(Date.parse(schedule.plannedAtUtc))) ? undefined : schedule;
      const first = detail && !origin && !time?.executeAtUtc ? detail.revision.version === 1 ? detail.revision
        : (await client.taskRevisions(projectId, id).catch(() => [])).find(row => row.revision.version === 1 && row.revision.taskId === id)?.revision : null;
      facts.set(id, { detail, origin, timing: time, author: first?.actorId });
    }));
  }
  signal.throwIfAborted();
  return facts;
}
