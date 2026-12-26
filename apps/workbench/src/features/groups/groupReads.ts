// 群名册 as the service gives it (GET /message-groups). A service released before the roster answers 404: the pages then say the roster is not
// there yet instead of showing an error, and 团队 draws its duties as before.
import * as React from "react";
import type { MessageGroup, MessageGroupRoster } from "@evoloop/contracts/message-groups";
import { ApiError, request } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { sessionClient } from "../../shared/sessionClient";
import { noticeId, noticeStatus, type NoticeRecord } from "./groupNotice";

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

/** `hold`: the notice of the takeover or pause in force. `back`: the one owed since the group was handed back. `next` numbers a further try. */
export interface Notice { kind: "hold" | "back"; record: NoticeRecord | null; next: number }

async function readRecord(projectId: string, id: string, signal: AbortSignal): Promise<NoticeRecord | null> {
  try { return await sessionClient("", projectId).message(id, signal); }
  catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
}

/** The latest try for one version of a group: the tries are numbered without gaps, so the first missing id ends them. */
async function latestTry(projectId: string, group: MessageGroup, signal: AbortSignal) {
  let record: NoticeRecord | null = null, next = 0;
  for (; next < 20; next += 1) {
    const read = await readRecord(projectId, noticeId(group.id, group.version, next), signal);
    if (!read) break;
    record = read;
  }
  return { record, next };
}

export async function readNotice(projectId: string, group: MessageGroup, signal: AbortSignal): Promise<Notice | null> {
  if (group.state === "human" || group.state === "paused") return { kind: "hold", ...await latestTry(projectId, group, signal) };
  // Handed back: owed a notice only when the one that quietened it, one version earlier, was ever saved.
  if (group.version < 2 || !await readRecord(projectId, noticeId(group.id, group.version - 1, 0), signal)) return null;
  return { kind: "back", ...await latestTry(projectId, group, signal) };
}

/** Read again every few seconds while the notice is in line, otherwise with the roster's minute. */
export function useNotice(projectId: string, group: MessageGroup | null) {
  const [waiting, setWaiting] = React.useState(false);
  const query = useProjectQuery(projectId, [...groupKeys.notice, group?.id ?? "", group?.version ?? 0, group?.state ?? ""],
    signal => readNotice(projectId, group!, signal), { enabled: !!group, refetchInterval: waiting ? 3_000 : 60_000 });
  const inLine = noticeStatus(query.data?.record ?? null) === "waiting";
  React.useEffect(() => setWaiting(inLine), [inLine]);
  return query;
}
