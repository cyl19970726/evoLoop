// 待我决定 as one read with one key: 今天, 待我处理, the shell's count and an agent's conversation (its pinned requests) share the answer.
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import { api } from "../api";

export const decisionsKey = (actorId: string) => ["inbox", "decisions", actorId] as const;

export async function readDecisions(projectId: string): Promise<DecisionsForMe> {
  const value = await api().decisionsForMe(projectId);
  if (!Array.isArray(value?.items)) throw new Error("待我决定响应不完整");
  return value;
}
