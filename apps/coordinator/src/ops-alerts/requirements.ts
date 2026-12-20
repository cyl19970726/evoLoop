import type { Pool } from "pg";
import { queueLeaderAlertDeliveries, finishLeaderAlertDelivery, pendingLeaderAlertDeliveries, unaddressedLeaderAlerts } from "@evoloop/adapter-postgres/ops-alerts";
import type { SessionAttentionDeps } from "../session-attention/pump.js";
import { buildAlert } from "./message.js";

/** A brief episode can resolve between two notification ticks. Address and deliver the recorded opening in either case. */
export async function notifyRequirementsOfAmbiguity(pool: Pool, projectId: string,
  deps: Pick<SessionAttentionDeps, "requirementsSessions" | "post" | "canWrite">): Promise<void> {
  const episodes = await unaddressedLeaderAlerts(pool, projectId);
  if (episodes.length) {
    const recipients = await deps.requirementsSessions(projectId);
    for (const episode of episodes) {
      if (!deps.canWrite()) return;
      const opening = buildAlert({ projectId, key: episode.key, kind: "leader_session_ambiguous", event: "opened",
        openedAt: episode.openedAt, resolvedAt: null, details: episode.alert }).text;
      const content = episode.resolvedAt ? `${opening} 此次告警已于 ${episode.resolvedAt} 解除。` : opening;
      if (recipients.length) await queueLeaderAlertDeliveries(pool, projectId, episode.key, recipients, content);
    }
  }
  for (const item of await pendingLeaderAlertDeliveries(pool, projectId)) {
    if (!deps.canWrite()) return;
    const result = await deps.post(projectId, item.recipient, item.content, item.messageId, item.operationId);
    if (result.ok || result.definitelyRejected)
      await finishLeaderAlertDelivery(pool, projectId, item.operationId, result.ok ? null : result.reason);
  }
}
