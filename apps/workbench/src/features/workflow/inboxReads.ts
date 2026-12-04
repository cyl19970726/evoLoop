// The three reads of 待我处理, shared by the page (InboxIndex.tsx) and the count in the shell (app/App.tsx): one key and
// one answer each, so the page and the count never disagree. Kept small and free of components: the shell loads it
// with the first screen, and the work-index reading (inboxDeliveries.ts) loads on demand after sign-in.
import type { AcceptanceHumanItem } from "@evoloop/contracts/acceptance-relay";
import { hasPermission, mayRespondAsHuman, type Impact, type Principal } from "@evoloop/contracts";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import { api, ApiError } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { inboxBadge, usageAlerts, usageWindow, type InboxBadge, type UsageAlert } from "./inboxModel";
import type { DeliveriesForMe } from "./inboxDeliveries";
import { useProviderHolds } from "../../shared/providerHolds";
import { holdSummary } from "../../shared/providerHoldPresentation";

export type { DeliveriesForMe } from "./inboxDeliveries";

export const inboxKeys = {
  acceptance: (actorId: string) => ["acceptance", "mine", actorId] as const,
  impacts: ["impacts"] as const,
  decisions: (actorId: string) => ["inbox", "decisions", actorId] as const,
  deliveries: (actorId: string) => ["inbox", "deliveries", actorId] as const,
  usage: ["inbox", "usage"] as const,
};

export async function readAcceptanceMine(projectId: string): Promise<{ items: AcceptanceHumanItem[] }> {
  const value = await api().acceptanceMine(projectId);
  if (!Array.isArray(value?.items) || value.items.some(item => item.projectId !== projectId)) throw new Error("待验收列表响应与当前项目不符");
  return value;
}

export async function readImpacts(projectId: string): Promise<Impact[]> {
  const value = await api().impacts(projectId);
  if (!Array.isArray(value)) throw new Error("依据变化响应不完整");
  return value;
}

export async function readDecisions(projectId: string): Promise<DecisionsForMe> {
  const value = await api().decisionsForMe(projectId);
  if (!Array.isArray(value?.items)) throw new Error("待我决定响应不完整");
  return value;
}

/**
 * The budget and context alerts (W5). A project without usage accounting has no alerts: that is not a failed read. Any other failure is, so the
 * count says 待核对 instead of 0.
 */
export async function readUsageAlerts(projectId: string): Promise<UsageAlert[]> {
  try {
    const { from, to } = usageWindow(new Date().toISOString());
    const overview = await api().usageOverview(projectId, from, to);
    return overview && typeof overview === "object" && "budget" in overview && Array.isArray(overview.sessions) ? usageAlerts(overview) : [];
  } catch (error) {
    if (error instanceof ApiError && [404, 501, 503].includes(error.status) || /USAGE_UNAVAILABLE|Usage accounting is unavailable/.test(error instanceof Error ? error.message : "")) return [];
    throw error;
  }
}

const readDeliveries = async (projectId: string, actorId: string, signal: AbortSignal, canRespond: boolean): Promise<DeliveriesForMe> =>
  (await import("./inboxDeliveries")).readDeliveriesForMe(projectId, actorId, signal, canRespond);

/** The three reads; `enabled` waits for a signed-in identity. */
export function useInboxReads(projectId: string, principal: Principal | undefined, enabled = true) {
  const actorId = principal?.actorId ?? "";
  const canRespond = !!principal && mayRespondAsHuman(principal, projectId);
  const canUseDelivery = !!principal && hasPermission(principal, projectId, "task");
  const relayRead = useProjectQuery(projectId, inboxKeys.acceptance(actorId),
    () => canRespond ? readAcceptanceMine(projectId) : Promise.resolve({ items: [] }),
    { enabled: enabled && canRespond });
  const acceptance = canRespond ? relayRead : { ...relayRead, data: { items: [] }, isError: false };
  const impacts = useProjectQuery(projectId, inboxKeys.impacts, () => readImpacts(projectId), { enabled });
  const emptyDeliveries = { items: [], complete: true, tasksRead: 0 };
  const deliveryQuery = useProjectQuery(projectId, [...inboxKeys.deliveries(actorId), canRespond],
    signal => canUseDelivery ? readDeliveries(projectId, actorId, signal, canRespond) : Promise.resolve(emptyDeliveries),
    { enabled: enabled && canUseDelivery });
  const deliveryRead = canUseDelivery ? deliveryQuery : { ...deliveryQuery, data: emptyDeliveries, isError: false };
  const decisions = useProjectQuery(projectId, inboxKeys.decisions(actorId), () => readDecisions(projectId), { enabled: enabled && !!actorId });
  const alerts = useProjectQuery(projectId, inboxKeys.usage, () => readUsageAlerts(projectId), { enabled });
  const holds = useProviderHolds(projectId, enabled);
  // A named relay for the same fixed delivery is the more specific route to the same formal acceptance.
  const arranged = new Set(acceptance.data?.items.map(item => item.deliveryId));
  const deliveries = arranged.size && deliveryRead.data ? {
    ...deliveryRead, data: { ...deliveryRead.data, items: deliveryRead.data.items.filter(item =>
      item.reader !== "acceptance" || !arranged.has(item.deliveryId)) },
  } : deliveryRead;
  return { acceptance, impacts, deliveries, decisions, alerts, holds };
}

/** The 待我处理 count: 验收安排 + 依据变化 + 等我使用的交付, or why it cannot be counted now. */
export function useInboxCount(projectId: string, principal: Principal | undefined, enabled = true): InboxBadge {
  const { acceptance, impacts, deliveries, decisions, alerts, holds } = useInboxReads(projectId, principal, enabled);
  return inboxBadge([
    { label: "待我验收", count: acceptance.data?.items.length, failed: acceptance.isError },
    { label: "待我决定", count: decisions.data?.items.length, failed: decisions.isError },
    { label: "依据变化", count: impacts.data?.filter(item => item.state === "pending").length, failed: impacts.isError },
    { label: "等我使用的交付", count: deliveries.data?.items.length, failed: deliveries.isError, incomplete: deliveries.data ? !deliveries.data.complete : false },
    { label: "用量与上下文告警", count: alerts.data?.length, failed: alerts.isError },
    { label: "只有你能办的运行问题", count: holds.data ? holdSummary(holds.data)?.holds.length ?? 0 : undefined, failed: holds.isError },
  ]);
}
