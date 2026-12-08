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
  /** Who registered the first revision; read only when no schedule produced the Task (null then). Undefined: not read, or the read failed. */
  author?: string | null | undefined;
  /** When the Task was first registered (its first revision's time); undefined when that revision was not read. */
  registeredAt?: string | null | undefined;
};

/** Who registered the first revision: undefined when the revisions could not be read, null when the record names nobody. */
export function firstRevisionAuthor(detail: { task: { id: string }; revision: { version: number; actorId?: string | null } },
  revisions: readonly { revision: { version: number; taskId: string; actorId?: string | null } }[] | undefined): string | null | undefined {
  if (detail.revision.version === 1) return detail.revision.actorId || null;
  if (!revisions) return undefined;
  return revisions.find(row => row.revision.version === 1 && row.revision.taskId === detail.task.id)?.revision.actorId || null;
}

/** Read only the individual records that can appear on the page, with bounded concurrency. */
export async function readReportTaskFacts(projectId: string, items: readonly LeaderWorkTask[], timing: ReadonlyMap<string, TaskTimingView | null>, signal: AbortSignal) {
  const client = api();
  const facts = new Map<string, ReportTaskFacts>();
  // Who first registered the Task and when: the current revision when it is the first, else the revision list.
  const registration = async (detail: TaskDetail) => {
    if (detail.revision.version === 1) return { author: detail.revision.actorId || null, registeredAt: detail.revision.createdAt };
    const revisions = await client.taskRevisions(projectId, detail.task.id).catch(() => undefined);
    const first = revisions?.find(row => row.revision.version === 1 && row.revision.taskId === detail.task.id)?.revision;
    return { author: firstRevisionAuthor(detail, revisions), registeredAt: revisions ? first?.createdAt ?? null : undefined };
  };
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
      facts.set(id, { detail, origin, timing: time, ...(detail && !origin && !time?.executeAtUtc ? await registration(detail) : { author: null }) });
    }));
  }
  signal.throwIfAborted();
  return facts;
}
