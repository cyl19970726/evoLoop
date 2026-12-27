// 群名册 as the service gives it (GET /message-groups). A service released before the roster answers 404: the pages then say the roster is not
// there yet instead of showing an error, and 团队 draws its duties as before.
import * as React from "react";
import type { MessageGroup, MessageGroupRoster } from "@evoloop/contracts/message-groups";
import { ApiError, request } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { sessionClient } from "../../shared/sessionClient";
import { findNotice, noticeStatus, type SentRecord } from "./groupNotice";

export const groupKeys = { roster: ["groups", "roster"] as const, notice: ["groups", "notice"] as const };

export async function readRoster(projectId: string, signal: AbortSignal): Promise<MessageGroupRoster | null> {
  // Read here, not through the shared client: only the pages of this feature ask for it, and it stays out of the first load.
  try { return await request<MessageGroupRoster>("", `/api/projects/${encodeURIComponent(projectId)}/message-groups`, 15000, { signal }); }
  catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
}

/** The roster, or null where the service has none yet. Read again every minute: a group waiting on its owner should not wait on a reload. */
export function useRoster(projectId: string, enabled = true) {
  return useProjectQuery(projectId, groupKeys.roster, signal => readRoster(projectId, signal), { enabled, refetchInterval: 60_000 });
}

async function readRecord(projectId: string, id: string, signal: AbortSignal): Promise<SentRecord | null> {
  try { return await sessionClient("", projectId).message(id, signal); }
  catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
}

/** Read again every few seconds while the notice is in line, otherwise with the roster's minute. Not at all for a session nothing was ever
 * sent to: that can only change with the group, which is another key. */
export function useNotice(projectId: string, group: MessageGroup | null) {
  const [every, setEvery] = React.useState<number | false>(60_000);
  const query = useProjectQuery(projectId, [...groupKeys.notice, group?.id ?? "", group?.version ?? 0, group?.state ?? "", group?.sessionId ?? ""],
    signal => findNotice(group!, id => readRecord(projectId, id, signal)), { enabled: !!group, refetchInterval: every });
  const next = query.data === null ? false : noticeStatus(query.data?.record ?? null) === "waiting" ? 3_000 : 60_000;
  React.useEffect(() => setEvery(next), [next]);
  return query;
}
