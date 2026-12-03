// The number beside 任务 in 工作's inner rail: how many open tasks the work index lists. It is the read the task list itself makes (same query key as
// useTaskList's open-work index), so the rail and the count are one read and cannot disagree about what was read. Imported by the shell directly
// (app/shell/AppShell.tsx); it holds nothing but the read, so the shell does not load the list's code.
import { useProjectQuery } from "../../shared/query";
import { readProjectionIndex, useIndexLimit } from "./taskIndexRead";

export interface OpenTaskCount {
  /** Open tasks the index listed. */
  read: number;
  /** Every open task was read: `read` is the count. Otherwise it is at least that many (the read stopped at its limit or failed part way). */
  complete: boolean;
  /** The last read failed and this is the one before it: current only as of then. */
  stale: boolean;
}

/** What the count says: "24", or "24+" when more may exist than were read. */
export function openTaskCountText(count: OpenTaskCount): string {
  return `${count.read}${count.complete ? "" : "+"}`;
}

/** The sentence for a screen reader and the tooltip: the number alone would read as part of the entry's name. */
export function openTaskCountLabel(count: OpenTaskCount): string {
  const base = count.complete ? `${count.read} 项未完成的任务` : `已读到 ${count.read} 项未完成的任务，后面可能还有，没有读全`;
  return count.stale ? `${base}（上次读回，当前待核对）` : base;
}

/** Null while the open tasks were never read (or the first read failed): the shell then shows nothing, never a 0. */
export function useOpenTaskCount(projectId: string, enabled: boolean): OpenTaskCount | null {
  const [limit] = useIndexLimit(projectId);
  const read = useProjectQuery(projectId, ["tasks", "leader-index", limit], () => readProjectionIndex(projectId, limit), { enabled });
  if (!read.data) return null;
  const { page, problem } = read.data;
  const open = page.items.filter(item => item.taskState === "todo" || item.taskState === "in_progress").length;
  return { read: open, complete: !page.nextCursor && !page.partial && !problem, stale: read.stale };
}
