// The read of the open-work index that the task list, the table's header counts and the count beside 任务 share: one query key, so they are one read.
import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { api, errorText } from "../../shared/api";
import { appendLeaderWorkPage } from "../../shared/leaderWorkLoad";

/** How many index rows one read goes up to; the list's 继续读取 raises it by this much. */
export const indexItemLimit = 500;

const indexLimitKey = (projectId: string) => ["tasks", "leader-index-limit", projectId];

/**
 * The open-work index's current read limit for a project, shared by every reader of it (the task list's own 继续读取
 * and the shell's count beside 任务, B21) through the query client itself. A module-level store would not do it: the
 * shell is its own bundle chunk, built apart from the list's, each getting its own copy of this module's top-level
 * state — `useQueryClient()` is the one thing both actually share, since it comes from a single provider at the root.
 */
export function useIndexLimit(projectId: string): [number, (next: number | ((limit: number) => number)) => void] {
  const client = useQueryClient();
  const key = indexLimitKey(projectId);
  const { data } = useQuery({ queryKey: key, queryFn: () => client.getQueryData<number>(key) ?? indexItemLimit, staleTime: Infinity, gcTime: Infinity });
  const setLimit = useCallback((next: number | ((limit: number) => number)) => {
    client.setQueryData<number>(key, current => typeof next === "function" ? next(current ?? indexItemLimit) : next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, projectId]);
  return [data ?? indexItemLimit, setLimit];
}

/** The current-work index for open tasks, read up to 500 rows. A partial read never becomes "nobody is assigned". */
export async function readProjectionIndex(projectId: string, limit: number): Promise<{ first: LeaderWorkPage<LeaderWorkTask>; page: LeaderWorkPage<LeaderWorkTask>; problem: string }> {
  const client = api();
  const first = await client.leaderWork(projectId, "tasks") as LeaderWorkPage<LeaderWorkTask>;
  let page = first, problem = "";
  const seen = new Set<string>();
  try {
    while (page.nextCursor && page.items.length < limit) {
      if (seen.has(page.nextCursor)) throw new Error("当前工作分页游标重复");
      seen.add(page.nextCursor);
      page = appendLeaderWorkPage(page, await client.leaderWork(projectId, "tasks", page.nextCursor) as LeaderWorkPage<LeaderWorkTask>);
    }
  } catch (cause) { problem = errorText(cause); }
  return { first, page, problem };
}
