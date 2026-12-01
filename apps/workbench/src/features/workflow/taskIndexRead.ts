// The read of the open-work index that the task list, the table's header counts and the count beside 任务 share: one query key, so they are one read.
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { api, errorText } from "../../shared/api";
import { appendLeaderWorkPage } from "../../shared/leaderWorkLoad";

/** How many index rows one read goes up to; the list's 继续读取 raises it by this much. */
export const indexItemLimit = 500;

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
