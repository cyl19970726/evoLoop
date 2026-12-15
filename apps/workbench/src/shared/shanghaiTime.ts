// Times on the agent page are Shanghai time (the page says so once, in its header): a short form in the flow ("01:02", "昨天 22:49",
// "12-13 22:49"), the full moment on hover or focus, and one divider per day ("12 月 15 日 · 今天"). Pure, so tests pin the words.

export const pageTimeZone = "Asia/Shanghai";
const parts = (at: Date) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: pageTimeZone, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(at).map(part => [part.type, part.value])) as Record<string, string>;

/** The Shanghai calendar day of an instant, as "2026-12-15"; null for a missing or unreadable value. */
export function shanghaiDay(value: string | number | Date | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const p = parts(at);
  return `${p.year}-${p.month}-${p.day}`;
}

const dayDiff = (day: string, today: string) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);

/** "01:02" today, "昨天 22:49", "12-13 22:49" this year, "2025-12-13 22:49" before. */
export function shortTime(value: string | null | undefined, now: number = Date.now()): string | null {
  const day = shanghaiDay(value ?? null);
  if (!day) return null;
  const p = parts(new Date(value!));
  const clock = `${p.hour}:${p.minute}`;
  const today = shanghaiDay(now)!;
  const diff = dayDiff(day, today);
  if (diff === 0) return clock;
  if (diff === 1) return `昨天 ${clock}`;
  return day.slice(0, 4) === today.slice(0, 4) ? `${day.slice(5)} ${clock}` : `${day} ${clock}`;
}

/** "2026 年 12 月 15 日 01:02:44 · 上海时间", for the hint behind a short time. */
export function fullTime(value: string | null | undefined): string | null {
  const day = shanghaiDay(value ?? null);
  if (!day) return null;
  const p = parts(new Date(value!));
  return `${p.year} 年 ${Number(p.month)} 月 ${Number(p.day)} 日 ${p.hour}:${p.minute}:${p.second} · 上海时间`;
}

/** The divider between days in a conversation: "12 月 15 日 · 今天", "12 月 14 日 · 昨天", "12 月 13 日". */
export function dayLabel(day: string, now: number = Date.now()): string {
  const today = shanghaiDay(now)!;
  const base = `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`;
  const diff = dayDiff(day, today);
  const named = diff === 0 ? "今天" : diff === 1 ? "昨天" : null;
  const year = day.slice(0, 4) === today.slice(0, 4) ? "" : `${day.slice(0, 4)} 年 `;
  return named ? `${year}${base} · ${named}` : `${year}${base}`;
}

/** How long, in the page's words: "不到 1 分钟", "34 分钟", "2 小时 5 分", "35 小时", "3 天". */
export function spanText(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "时长没读到";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "不到 1 分钟";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 10) return minutes % 60 ? `${hours} 小时 ${minutes % 60} 分` : `${hours} 小时`;
  if (hours < 72) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

/** "刚刚" / "3 分钟前" / "2 小时 5 分前": how long ago, for a last sign of life. */
export function agoText(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "没读到";
  return ms < 60_000 ? "刚刚" : `${spanText(ms)}前`;
}
