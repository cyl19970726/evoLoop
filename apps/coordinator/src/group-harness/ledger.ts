// The per-turn ledger of the 群助手 harness (docs/architecture/group-assistant-harness.md §5.6): what the review and the daily report read
// instead of scrolling the chat, and the one line a group assistant sees when its last Turn sent around the gate.

/** The context line after a Turn that sent to the group directly. */
export function bypassLines(last: { bypassSends: number } | null): string[] {
  return last ? [`上一轮有 ${last.bypassSends} 条消息没经发送闸直接发群：发群一律用 evoloop group send，被拦下就按提示改写或不发。`] : [];
}
export const isTimeZone = (zone: string): boolean => { try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; } };
/** The window a request reads: `since` defaults to 7 days before `until`, which defaults to now; at most `days` days. */
export function ledgerWindow(now: string, since?: string, until?: string, days = 92): { since: string; until: string } | null {
  const end = until ? Date.parse(until) : Date.parse(now);
  const start = since ? Date.parse(since) : end - 7 * 86_400_000;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end - start > days * 86_400_000) return null;
  return { since: new Date(start).toISOString(), until: new Date(end).toISOString() };
}
