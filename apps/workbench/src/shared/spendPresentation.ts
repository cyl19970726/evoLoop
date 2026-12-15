// 花了多少: one definition for the team page and an agent's page (owner-approved drawing of 2026-12-15). The amount used is what the
// models read plus what they wrote, by their own count; what they read includes re-reading earlier content (cache hits), and the page
// always says how much of it is re-reading. A day runs from 08:00 Beijing time (the ledger keeps UTC days). A day without a ledger row is
// "没有记录", never 0. Pure, so the words are tested in one place.
import type { UsageDay, UsageOverview } from "@evoloop/contracts";

/** The caption every 花了多少 shows beside "今天". */
export const spendDayNote = "一天从 08:00 算";

/** What one ledger day used: read (including re-read) plus written; null when the counts are not readable. */
export function dayUse(day: Pick<UsageDay, "inputTokens" | "outputTokens"> | null | undefined): number | null {
  if (!day || !Number.isFinite(day.inputTokens) || !Number.isFinite(day.outputTokens)) return null;
  return day.inputTokens + day.outputTokens;
}

/** "16.3 亿", "1602 万", "8400": the page's way to write a count. */
export function amountText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "没有记录";
  if (value >= 100_000_000) return `${Number((value / 100_000_000).toFixed(1))} 亿`;
  if (value >= 10_000) return `${Math.round(value / 10_000)} 万`;
  return String(Math.round(value));
}

/** How much of a day's reading was re-reading earlier content, 0–100; null when unknown. */
export function rereadPercent(day: Pick<UsageDay, "inputTokens" | "cachedInputTokens"> | null | undefined): number | null {
  if (!day || !Number.isFinite(day.inputTokens) || !Number.isFinite(day.cachedInputTokens) || day.inputTokens <= 0) return null;
  return Math.min(100, Math.max(0, day.cachedInputTokens / day.inputTokens * 100));
}

/** The ledger's "today" for the overview (the UTC day, which starts at 08:00 Beijing time). */
export function ledgerToday(usage: Pick<UsageOverview, "observedAt" | "timeZone">): string | null {
  const at = new Date(usage.observedAt);
  if (!Number.isFinite(at.getTime())) return null;
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: usage.timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(at); }
  catch { return null; }
}

/** The last `count` ledger days ending today, oldest first; a day with no row is null (drawn dashed, never 0). */
export function lastDays(days: readonly UsageDay[], today: string | null, count = 7): Array<{ day: string; use: number | null }> {
  if (!today || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return [];
  const byDay = new Map(days.map(day => [day.day, day]));
  const end = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) => {
    const day = new Date(end - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10);
    return { day, use: dayUse(byDay.get(day)) };
  });
}

export interface AgentSpend {
  /** Today's use; null when today has no row. */
  today: number | null;
  todayDay: UsageDay | null;
  /** The whole team today (sum of every agent's row today); null when nothing was recorded. */
  team: number | null;
  /** This agent's share of the team today, 0–100. */
  share: number | null;
  /** Its place among the team's agents today, 1 = most. */
  rank: number | null;
  reread: number | null;
  week: Array<{ day: string; use: number | null }>;
}

export function agentSpend(usage: UsageOverview, sessionId: string): AgentSpend {
  const today = ledgerToday(usage);
  const rowToday = (days: readonly UsageDay[]) => days.find(day => day.day === today) ?? null;
  const own = usage.sessions.find(item => item.sessionId === sessionId) ?? null;
  const ownDay = own ? rowToday(own.days) : null;
  const uses = usage.sessions.map(item => ({ id: item.sessionId, use: dayUse(rowToday(item.days)) })).filter((item): item is { id: string; use: number } => item.use !== null);
  const team = uses.length ? uses.reduce((sum, item) => sum + item.use, 0) : null;
  const mine = dayUse(ownDay);
  const sorted = [...uses].sort((a, b) => b.use - a.use);
  const place = sorted.findIndex(item => item.id === sessionId);
  return { today: mine, todayDay: ownDay, team, share: mine !== null && team ? mine / team * 100 : null, rank: place >= 0 ? place + 1 : null,
    reread: rereadPercent(ownDay), week: lastDays(own?.days ?? [], today) };
}

/** "约 $12.40（估算）"-style money; cents below a dollar, whole dollars from 100 up. */
export function usdText(value: number): string {
  if (value >= 100) return `$${Math.round(value).toLocaleString("en-US")}`;
  if (value >= 1) return `$${value.toFixed(2)}`;
  return `$${value.toFixed(2)}`;
}
