// The things a Task needs someone to follow up on (the service's task attention items: a stage overdue, activity without progress, a delivery
// nobody has used yet), read for the whole project so the task list can say on each row how many are open. The task page reads its own
// (TaskArrangement's useTaskAttention) and holds the forms that follow them up.
import type { TaskAttentionFollowUp, TaskAttentionItem } from "@evoloop/contracts";
import { ApiError, request } from "../../shared/api";

export const taskAttentionKey = (taskId: string, revisionId: string) => ["task", taskId, "attention", revisionId] as const;

/** Cache an explicit denial in place of the old answer. A later failed read keeps that denial, never the old data. */
export async function attentionAccess<T>(response: Promise<T>): Promise<T | null> {
  try { return await response; }
  catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

/** Independent reads can straddle a follow-up change. History, when present, starts at the head and is capped. */
export function followUpHeadMatches(current: TaskAttentionFollowUp | null, history: readonly TaskAttentionFollowUp[]): boolean {
  if (!history.length) return true;
  const head = history[0];
  return !!current && !!head && history.every(row => row?.taskId === current.taskId) && current.taskRevisionId === head.taskRevisionId &&
    current.version === head.version && current.updatedAt === head.updatedAt;
}

/** How many pages of 100 the list reads at most; past that it says the marks are incomplete rather than treating the rest as "nothing". */
export const attentionPageLimit = 5;

export interface OpenAttention { items: TaskAttentionItem[]; complete: boolean }

/** The open items of the project, page by page; a malformed page or a repeated cursor is an error, never an empty answer. */
export async function readOpenAttention(projectId: string, signal?: AbortSignal): Promise<OpenAttention> {
  const items: TaskAttentionItem[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < attentionPageLimit; page += 1) {
    signal?.throwIfAborted();
    const path = `/api/projects/${encodeURIComponent(projectId)}/task-attention/items?state=open&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const result: { items: TaskAttentionItem[]; nextCursor: string | null } = await request("", path, 15000);
    if (!Array.isArray(result?.items) || result.items.some(item => item.state !== "open")) throw new Error("要跟进的事项响应无效");
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
    if (seen.has(cursor)) throw new Error("要跟进的事项分页重复");
    seen.add(cursor);
  }
  return { items, complete: !cursor };
}

/** The open items of each Task on its current revision (an item of an older revision cannot be resolved on the current one, so it is not counted). */
export function openAttentionCounts(items: readonly TaskAttentionItem[], tasks: readonly { id: string; currentRevisionId: string }[]): Map<string, number> {
  const current = new Map(tasks.map(task => [task.id, task.currentRevisionId]));
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.state !== "open" || current.get(item.taskId) !== item.taskRevisionId) continue;
    counts.set(item.taskId, (counts.get(item.taskId) ?? 0) + 1);
  }
  return counts;
}

/** Where a Task's follow-up forms are: its page with `section=attention`, which opens the folds around them and scrolls there. */
export function attentionHref(taskHref: string): string {
  return `${taskHref}${taskHref.includes("?") ? "&" : "?"}section=attention`;
}
