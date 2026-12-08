import { taskOpinionPrompt, type Goal, type TaskDetail, type TaskTimingView } from "@evoloop/contracts";
import type { DecisionItem } from "@evoloop/contracts/decision-requests";
import type { TaskAttentionFollowUp } from "@evoloop/contracts";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { TaskScheduleOrigin } from "@evoloop/contracts/scheduling";
import { api } from "../../shared/api";
import { appendLeaderWorkPage, leaderProjectionMatchesTask } from "../../shared/leaderWorkLoad";
import { currentWait, isOpenWork } from "./dailyReport";

export async function readDailyGoals(projectId: string) {
  const goals: Goal[] = [], seen = new Set<string>();
  let cursor: string | undefined;
  for (let i = 0; i < 10; i += 1) {
    try {
      const page = await api().goals(projectId, cursor);
      if (page.items.some(item => item.projectId !== projectId || goals.some(goal => goal.id === item.id)))
        throw new Error("目标响应与当前项目不符");
      goals.push(...page.items);
      cursor = page.nextCursor ?? undefined;
      if (!cursor) return { goals, complete: true };
      if (seen.has(cursor)) break;
      seen.add(cursor);
    } catch (error) {
      if (i === 0) throw error;
      break;
    }
  }
  return { goals, complete: false };
}

export async function readDailyWork(projectId: string, signal: AbortSignal) {
  const client = api();
  const read = (cursor?: string) => client.leaderWork(projectId, "tasks", cursor, true, signal) as Promise<LeaderWorkPage<LeaderWorkTask>>;
  let page = await read();
  if (page.items.some(item => item.kind !== "task")) throw new Error("工作列表返回了其他对象");
  const cursors = new Set<string>();
  while (page.nextCursor && cursors.size < 9 && page.items.length < 500) {
    if (cursors.has(page.nextCursor)) break;
    cursors.add(page.nextCursor);
    try {
      const next = await read(page.nextCursor);
      if (next.changeSequence !== page.changeSequence || next.items.some(item => item.kind !== "task")) break;
      page = appendLeaderWorkPage(page, next);
    } catch {
      signal.throwIfAborted();
      break;
    }
  }
  const open = page.items.filter(isOpenWork);
  const waiting = new Map<string, Awaited<ReturnType<typeof readWait>>>();
  for (let offset = 0; offset < open.length; offset += 8) {
    signal.throwIfAborted();
    await Promise.all(open.slice(offset, offset + 8).map(async item => waiting.set(item.taskId, await readWait(projectId, item))));
  }
  const now = Date.now();
  return { items: page.items, counts: page.counts, observedAt: page.observedAt, complete: !page.nextCursor && !page.partial,
    open: open.map(item => {
      const fact = waiting.get(item.taskId);
      return { item, timing: fact?.timing, followUp: fact?.followUp, verified: fact?.verified === true, wait: currentWait(item, fact?.followUp, fact?.executeAt, now) };
    }),
  };
}

async function readWait(projectId: string, item: LeaderWorkTask): Promise<{
  verified: boolean; executeAt?: string; timing?: TaskTimingView | null; followUp?: TaskAttentionFollowUp | null;
}> {
  try {
    if (item.taskState === "todo") {
      const client = api();
      const [timing, response] = await Promise.all([client.taskTiming(projectId, item.taskId), client.taskFollowUp(projectId, item.taskId)]);
      const followUp = response.followUp;
      if (followUp && followUp.taskId !== item.taskId) return { verified: false };
      return { verified: true, timing, followUp, executeAt: timing?.seriesState === "active" ? timing.executeAtUtc : undefined };
    }
    if (item.reader?.kind === "followed") return { verified: true };
    // Only Tasks with an outstanding human action or an explicit current waiting party need another read.
    if (item.responsible.kind !== "task" && !item.reader && item.responsible.kind !== "user" && !item.delivery) return { verified: true };
    const response = await api().taskFollowUp(projectId, item.taskId);
    const followUp = response.followUp;
    if (followUp && followUp.taskId !== item.taskId) return { verified: false };
    return { verified: true, followUp } satisfies { verified: boolean; followUp: TaskAttentionFollowUp | null };
  } catch {
    return { verified: false };
  }
}

export type ReportTaskFacts = {
  detail: TaskDetail | undefined;
  origin: TaskScheduleOrigin | null | undefined;
  timing: TaskTimingView | null | undefined;
  /** Who registered the first revision; read only when no schedule produced the Task. */
  author?: string | null | undefined;
};

/** Read only the individual records that can appear on the report, with bounded concurrency. */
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

export async function readOpinion(projectId: string, item: LeaderWorkTask) {
  const detail = await api().task(projectId, item.taskId);
  if (!leaderProjectionMatchesTask(item, detail.task) || detail.task.projectId !== projectId ||
      detail.deliveries?.at(-1)?.id !== item.delivery?.deliveryId) throw new Error("任务已有新修订或交付");
  const prompt = taskOpinionPrompt(detail.task.content);
  if (!prompt) throw new Error("当前问题未读回");
  return prompt;
}

export async function readDiscussionQuestion(projectId: string, actorId: string, item: Extract<DecisionItem, { kind: "task_question" }>) {
  const client = api();
  const event = (await client.discussionEvents(projectId, item.discussionId)).find(event =>
    event.id === item.eventId && event.projectId === projectId && event.discussionId === item.discussionId);
  const payload = event?.collaborationPayload;
  if (payload?.type !== "message" || payload.kind !== "question" || payload.recipientActorId !== actorId) throw new Error("问题已变化");
  const body = await client.documentRevision(projectId, payload.body.documentId, payload.body.revisionId);
  if (body.id !== payload.body.revisionId || body.documentId !== payload.body.documentId ||
      body.projectId !== projectId || body.format !== "markdown") throw new Error("问题原文未读回");
  return body.body;
}
