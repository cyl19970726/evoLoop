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
  // One decimal in 亿 always (7.0 亿, not 7 亿), as the drawing writes it, so a figure reads the same in the bars, the cells and the sentence.
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)} 亿`;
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

// ------------------------------------------------------------------------------------------------ the team's 花了多少 (spend drawing, 2026-12-15)

/** How a day compares with the days before it, in the reader's words. */
export type UsualTag = { kind: "up" | "down" | "same"; text: string } | { kind: "new"; text: string } | null;

/** "▲ 平时的 2.9 倍", "▼ 平时的 7 成", "≈ 和平时差不多"; null without days to compare with. */
export function usualTag(today: number | null, usual: number | null, firstDay: string | null): UsualTag {
  if (today === null) return null;
  if (usual === null) return firstDay ? { kind: "new", text: `${firstDay.slice(5)} 新开` } : null;
  if (usual <= 0) return { kind: "up", text: "平时没用过" };
  const ratio = today / usual;
  if (ratio >= 1.15) return { kind: "up", text: `平时的 ${Number(ratio.toFixed(1))} 倍` };
  if (ratio <= 0.85) return { kind: "down", text: ratio < 0.1 ? "平时的不到 1 成" : `平时的 ${Math.round(ratio * 10)} 成` };
  return { kind: "same", text: "和平时差不多" };
}

/** One cell of the duty × day table: a count, a day with no record after the first one, or a day before it began. */
export type SpendCell = { use: number } | { none: "no-record" | "not-yet" };

export interface SpendRow {
  key: string;
  /** The duty's id (null when the ledger names a duty the page did not read), or the agent's session id for an agent row. */
  id: string | null;
  name: string;
  cells: SpendCell[];
  today: number | null;
  /** The days before today since the first record, averaged (missing days count as 0); null when today is the first. */
  usual: number | null;
  tag: UsualTag;
  week: number;
  share: number;
}

export interface TeamSpend {
  /** The ledger's seven days, oldest first, today last. */
  days: Array<{ key: string; label: string; total: number | null; byDuty: Array<{ key: string; use: number }> }>;
  today: number | null;
  /** The six days before today, averaged over those with a record; null when none has. */
  usual: number | null;
  ratio: number | null;
  week: number;
  /** Today's reading: re-read earlier content, new reading and writing. */
  parts: { reread: number; fresh: number; written: number } | null;
  /** The quietest and busiest day of the seven (with a record), for the place of today when no cap is set. */
  least: { key: string; use: number } | null;
  most: { key: string; use: number } | null;
  duties: Array<SpendRow & { agents: SpendRow[] }>;
  /** The duties that used most above their usual today, for the sentence. */
  above: Array<{ name: string; more: number }>;
}

/** The team's week from the usage read; `roleName` and `agentName` name the ledger's duties and agents. */
export function teamSpend(usage: UsageOverview, roleName: (id: string) => string | null, agentName: (sessionId: string) => string | null): TeamSpend | null {
  const today = ledgerToday(usage);
  if (!today) return null;
  const week = lastDays(usage.daily, today);
  const keys = week.map(entry => entry.day);
  const index = new Map(keys.map((key, at) => [key, at]));
  const row = (key: string, id: string | null, name: string, series: Array<UsageDay[]>): SpendRow => {
    const uses: Array<number | null> = keys.map(() => null);
    let first: string | null = null;
    for (const days of series) for (const day of days) {
      const at = index.get(day.day); const use = dayUse(day);
      if (at === undefined || use === null) continue;
      uses[at] = (uses[at] ?? 0) + use;
      if (!first || day.day < first) first = day.day;
    }
    const firstAt = first ? index.get(first)! : keys.length;
    const cells: SpendCell[] = uses.map((use, at) => use !== null ? { use } : { none: at < firstAt ? "not-yet" : "no-record" });
    const before = uses.slice(firstAt, keys.length - 1);
    const usual = before.length ? before.reduce<number>((sum, use) => sum + (use ?? 0), 0) / before.length : null;
    const todayUse = uses[keys.length - 1] ?? null;
    return { key, id, name, cells, today: todayUse, usual, tag: usualTag(todayUse, usual, first === today ? first : null), week: uses.reduce<number>((sum, use) => sum + (use ?? 0), 0), share: 0 };
  };
  const byRole = new Map<string, typeof usage.sessions>();
  for (const session of usage.sessions) byRole.set(session.roleId, [...(byRole.get(session.roleId) ?? []), session]);
  const duties = [...byRole].map(([roleId, sessions]) => {
    const agents = sessions.map(session => row(`agent:${session.sessionId}`, session.sessionId, agentName(session.sessionId) ?? "名字没读到", [session.days]))
      .filter(agent => agent.week > 0).sort((a, b) => b.week - a.week);
    return { ...row(`duty:${roleId}`, roleId, roleName(roleId) ?? "职责没读到", sessions.map(session => session.days)), agents };
  }).filter(duty => duty.week > 0).sort((a, b) => b.week - a.week);
  const total = duties.reduce((sum, duty) => sum + duty.week, 0);
  for (const duty of duties) { duty.share = total ? duty.week / total : 0; for (const agent of duty.agents) agent.share = total ? agent.week / total : 0; }
  const days = week.map((entry, at) => ({ key: entry.day, label: at === keys.length - 1 ? "今天" : entry.day.slice(5), total: entry.use,
    byDuty: duties.flatMap(duty => { const cell = duty.cells[at]!; return "use" in cell ? [{ key: duty.key, use: cell.use }] : []; }) }));
  const todayTotal = week.at(-1)!.use;
  const prior = week.slice(0, -1).map(entry => entry.use).filter((use): use is number => use !== null);
  const usual = prior.length ? prior.reduce((sum, use) => sum + use, 0) / prior.length : null;
  const todayRow = usage.daily.find(day => day.day === today) ?? null;
  const parts = todayRow && Number.isFinite(todayRow.cachedInputTokens) ? {
    reread: todayRow.cachedInputTokens, fresh: Math.max(0, todayRow.inputTokens - todayRow.cachedInputTokens), written: todayRow.outputTokens } : null;
  const recorded = week.filter((entry): entry is { day: string; use: number } => entry.use !== null);
  const least = recorded.length ? recorded.reduce((a, b) => b.use < a.use ? b : a) : null;
  const most = recorded.length ? recorded.reduce((a, b) => b.use > a.use ? b : a) : null;
  const above = duties.filter(duty => duty.today !== null && duty.usual !== null && duty.today > duty.usual)
    .map(duty => ({ name: duty.name, more: duty.today! - duty.usual! })).sort((a, b) => b.more - a.more).slice(0, 2);
  return { days, today: todayTotal, usual, ratio: todayTotal !== null && usual ? todayTotal / usual : null, week: recorded.reduce((sum, entry) => sum + entry.use, 0),
    parts, least: least && { key: least.day, use: least.use }, most: most && { key: most.day, use: most.use }, duties, above };
}

/** "是平时的 3 倍", "和平时差不多", "比平时少 4 成": today against the six days before; null without them. */
export function usualPhrase(ratio: number | null): string | null {
  if (ratio === null || !Number.isFinite(ratio)) return null;
  if (ratio >= 1.15) return `是平时的 ${Number(ratio.toFixed(1))} 倍`;
  if (ratio <= 0.85) return `是平时的 ${Math.max(1, Math.round(ratio * 10))} 成`;
  return "和平时差不多";
}

/** When today's use would reach the cap at today's pace: "约 23:23 到", "今天到不了", or null. `dayStart` is the ledger day's start (ms). */
export function capReachedAt(used: number | null, limit: number | null, dayStart: number, now: number, timeZone = "Asia/Shanghai"): string | null {
  if (used === null || limit === null || limit <= 0 || now <= dayStart) return null;
  if (used >= limit) return "已经到了";
  const at = dayStart + (limit / used) * (now - dayStart);
  if (at >= dayStart + 86_400_000) return "照今天的速度今天到不了";
  return `照今天的速度约 ${new Intl.DateTimeFormat("zh-CN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at))} 到`;
}
