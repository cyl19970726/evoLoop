import { jumpResultLimit } from "@evoloop/contracts/object-jump";
import type { TaskState } from "@evoloop/contracts";
import { searchKey, type SearchCache, type SearchTarget, type SearchTitles, type SearchTitleMatch } from "../../shared/search";

export interface SearchRow {
  target: SearchTarget;
  title: string;
  side?: string;
  dot?: string;
  first?: string;
  /** Some goal-map statuses describe open work without saying which of the two open task states it has. */
  taskState?: TaskState | "open";
}

const order: Record<SearchTarget["kind"], number> = { session: 0, task: 1, document: 2, agent: 3, squad: 3 };
/** A literal substring, in the same original text for both matching and highlighting. */
export const searchPattern = (query: string): RegExp => new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
export function findRows(rows: readonly SearchRow[], pattern: RegExp): SearchRow[] {
  const named: SearchRow[] = [], first: SearchRow[] = [];
  for (const row of rows) {
    if (pattern.test(row.title)) named.push(row);
    else if (row.first && pattern.test(row.first)) first.push(row);
  }
  return [...named.sort((a, b) => order[a.target.kind] - order[b.target.kind]), ...first];
}

/** A fresh title replaces the cached one in place. Keep the richer local status where the service's task state agrees. */
export function appendRows(local: readonly SearchRow[], remote: readonly SearchRow[]): SearchRow[] {
  const rows = new Map(local.map(row => [searchKey(row.target), row]));
  const updated = new Set<string>();
  for (const row of remote) {
    const key = searchKey(row.target);
    if (updated.has(key)) continue;
    updated.add(key);
    const before = rows.get(key);
    const stillOpen = before?.taskState === "open" && (row.taskState === "todo" || row.taskState === "in_progress");
    const keepSide = before && (row.target.kind === "document" || before.taskState === row.taskState || stillOpen);
    rows.set(key, keepSide && before.side !== row.side ? { ...row, side: before.side } : row);
  }
  return [...rows.values()];
}

const taskStates: Record<TaskState, string> = { todo: "没开始", in_progress: "在做", done: "已关闭", cancelled: "取消" };

export const cachedTaskRow = (task: Pick<SearchCache["tasks"][number], "id" | "title" | "state">): SearchRow =>
  ({ target: { kind: "task", id: task.id }, title: task.title, side: taskStates[task.state], taskState: task.state });

export const cachedDocumentRow = (document: SearchCache["documents"][number], date: (at: string | null) => string): SearchRow =>
  ({ target: { kind: "document", id: document.id }, title: document.title,
    side: document.status === "archived" ? "已归档" : document.status === "draft" ? "草稿" : date(document.updatedAt) || "已发布" });

export const serverTitleRow = (hit: SearchTitleMatch, local?: SearchRow): SearchRow =>
  hit.kind === "task" ? cachedTaskRow(hit) : { target: { kind: hit.kind, id: hit.id }, title: hit.title, side: local?.side };

/** Only the IDs the service confirms can be deducted from its total. */
export function moreTitles(answer: SearchTitles, rows: readonly SearchRow[]): string | null {
  const shown = new Set(rows.map(row => searchKey(row.target)));
  let remaining = 0, unknown = false;
  for (const kind of ["task", "document"] as const) {
    const returned = new Set(answer.matches.filter(hit => hit.kind === kind).map(searchKey));
    const total = answer.counts[kind];
    if (total === null || total < returned.size) unknown ||= returned.size >= jumpResultLimit || answer.possiblyCapped?.includes(kind) === true;
    else remaining += total - [...returned].filter(key => shown.has(key)).length;
  }
  if (unknown) return "还有，多写几个字";
  return remaining > 0 ? `还有 ${remaining} 条，多写几个字` : null;
}
