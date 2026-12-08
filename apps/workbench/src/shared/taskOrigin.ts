// How a Task came about (定时到点 / 你提的 / 会话发现), and the registration facts that say it: one rule and one read for 今天 and the task list,
// so a Task carries the same label on both pages.
import type { TaskDetail, TaskTimingView } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { TaskScheduleOrigin } from "@evoloop/contracts/scheduling";
import type { Tone } from "@evoloop/ui";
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

export type OriginKind = "schedule" | "owner" | "session" | "unread";
export const originLabels: Readonly<Record<OriginKind | "returned", string>> = {
  schedule: "定时到点", owner: "你提的", session: "会话发现", returned: "验收退回", unread: "来源未读回",
};
export const originTones: Readonly<Record<OriginKind | "returned", Tone>> = { schedule: "sky", owner: "violet", session: "teal", returned: "waiting", unread: "idle" };

/**
 * Whether the registration's evidence opens with the reader: 使用者, or the account name `user` the agents write. Read past Markdown marks,
 * links and record identifiers at the start, as the evidence is shown.
 */
function readerAsked(evidence: string | null | undefined): boolean {
  const lead = (evidence ?? "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/[*_`>#~]+/gu, "")
    .replace(/https?:\/\/[^\s。，；）]+/gu, "")
    .replace(/(?:\b(?:task|document|delivery|run):)?\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu, "")
    .replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/giu, "")
    .trimStart();
  return /^(?:使用者|user(?![\w-]))/iu.test(lead);
}

/** How a Task came about: a schedule produced it, the reader asked for it, or a session registered what it found. */
export function originKind(facts: ReportTaskFacts | undefined, me: string): OriginKind {
  if (facts?.origin || facts?.timing?.executeAtUtc) return "schedule";
  if (!facts?.detail) return "unread";
  return facts.author === me || readerAsked(facts.detail.proposal?.evidence) ? "owner" : "session";
}
