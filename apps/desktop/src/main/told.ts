/** What the service told somebody of one Task (`taskTold`). */
import type { LeaderNotice, LeaderNoticePage } from "@evoloop/contracts/leader-notices";
import type { LeaderNoticePacket } from "@evoloop/contracts/leader-notice-packets";
import type { Told } from "../shared/told";
import { projectPath, type Api } from "./api";

/** It is in their conversation. Only saved for them, or waiting for the next packet, there is nothing of it to be seen yet. */
const there = ({ viaPacket, packet, nativeTurnId, readAt }: LeaderNotice): boolean =>
  viaPacket ? !!packet && (packet.readBefore || ["delivered", "seen", "handled"].includes(packet.itemState)) : nativeTurnId !== null || readAt !== null;

export async function readTold(api: Api, projectId: string, taskId: string): Promise<Told> {
  const { items } = await api.read<Pick<LeaderNoticePage, "items">>(projectPath(projectId, `/work-management/notices?taskId=${taskId}&limit=10`)), all = items.filter(there);
  // Whose Session a packet went to only the packet itself says: it may have been the leader of a squad.
  const ids = [...new Set(all.flatMap(({ viaPacket, packet }) => viaPacket ? [packet!.packetId] : []))];
  const went = new Map(await Promise.all(ids.map(async id => [id, (await api.read<{ packet: Pick<LeaderNoticePacket, "sessionId"> }>(projectPath(projectId, `/leader-notice-packets/${id}`))).packet.sessionId] as const)));
  return { told: all.flatMap(({ viaPacket, packet, linkedSessionId, occurredAt }) => { const sessionId = viaPacket ? went.get(packet!.packetId) : linkedSessionId; return sessionId ? [{ sessionId, at: occurredAt }] : []; }) };
}
