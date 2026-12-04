import type { UsageBudget, SessionUsage } from "@evoloop/contracts";
import { api, ApiError } from "../../shared/api";

/** One budget or context alert for the person (W5: these never go to the Leader). `limit` means ordinary Turns are held or a hand-off is needed. */
export interface UsageAlert { kind: "budget" | "context"; severity: "warning" | "limit"; text: string; sessionId?: string }
/**
 * The alerts in a usage overview: the day's budget when it is at its warning line or used up, and each Session whose context is near its limit or
 * must be handed off. Nothing is listed for ok, unknown or unconfigured, and nothing when the overview was not read.
 */
export function usageAlerts(overview: { budget: UsageBudget; sessions: SessionUsage[] } | null | undefined): UsageAlert[] {
  if (!overview) return [];
  const alerts: UsageAlert[] = [];
  const { budget } = overview;
  if (budget.configured && (budget.state === "warning" || budget.state === "exhausted"))
    alerts.push({ kind: "budget", severity: budget.state === "exhausted" ? "limit" : "warning",
      text: budget.reason ?? (budget.state === "exhausted" ? "今日用量已达到上限。" : "今日用量接近上限。") });
  for (const session of overview.sessions) {
    const state = session.context?.state;
    if (state === "warning") alerts.push({ kind: "context", severity: "warning", sessionId: session.sessionId, text: session.context.reason ?? "这个智能体的上下文接近上限，请留意。" });
    if (state === "handoff_required") alerts.push({ kind: "context", severity: "limit", sessionId: session.sessionId, text: session.context.reason ?? "这个智能体的上下文已满，需要交接后才能继续普通消息。" });
  }
  return alerts;
}

/**
 * The days to ask the usage overview for. The server counts "today" in the project's time zone and finds today's usage inside the asked window, so the
 * window must contain the project's day whatever its offset: UTC-12 to UTC+14 are never more than one calendar day from the UTC day.
 */
export function usageWindow(nowIso: string): { from: string; to: string } {
  const day = (offset: number) => new Date(Date.parse(nowIso) + offset * 86_400_000).toISOString().slice(0, 10);
  return { from: day(-1), to: day(1) };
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
