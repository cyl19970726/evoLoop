/**
 * Every day and clock time the client shows, and where a day begins. `zone` is the project's: the one all its schedules use.
 * Without one, this computer's.
 */
export type Zone = string | undefined;
type At = number | string | Date;

/** The zone the schedules agree on; null when there are none, they differ, or the name is not one this computer knows. */
export function projectZone(schedules: ReadonlyArray<{ state: string; revision: { timezone: string } }>): string | null {
  const zones = new Set(schedules.filter(item => item.state !== "stopped").map(item => item.revision.timezone));
  const [zone, ...others] = zones;
  if (!zone || others.length) return null;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: zone }); return zone; } catch { return null; }
}

/** `YYYY-MM-DD`. */
export const dayOf = (at: At, zone?: Zone): string => new Date(at).toLocaleDateString("en-CA", { timeZone: zone });

/** How far the zone's clock is ahead of UTC at this moment, in milliseconds. */
function ahead(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const of = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)!.value);
  return Date.UTC(of("year"), of("month") - 1, of("day"), of("hour"), of("minute"), of("second")) - Math.floor(at / 1000) * 1000;
}

/** The first moment of the day `at` falls on. */
export function midnightOf(at: At, zone?: Zone): Date {
  if (!zone) { const day = new Date(at); day.setHours(0, 0, 0, 0); return day; }
  const wall = Date.parse(`${dayOf(at, zone)}T00:00:00Z`);
  // Twice: the offset at the first guess is not the offset at midnight when the clocks changed in between.
  return new Date(wall - ahead(wall - ahead(wall, zone), zone));
}

const monthDay = (at: Date, zone: Zone) => at.toLocaleDateString("zh-CN", { timeZone: zone, month: "long", day: "numeric" });

/** 12月23日周三: the head of 今天. */
export const headDate = (at: At, zone?: Zone): string => new Date(at).toLocaleDateString("zh-CN", { timeZone: zone, month: "long", day: "numeric", weekday: "short" });

/** 14:02 today, 12月23日 14:02 otherwise. */
export function readTime(at: At, zone?: Zone, now: At = new Date()): string {
  const then = new Date(at), time = then.toLocaleTimeString("zh-CN", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return dayOf(then, zone) === dayOf(now, zone) ? time : `${monthDay(then, zone)} ${time}`;
}

/** Beside a line in a list: 14:02 today, 昨天, 12-21 before that. */
export function shortDay(at: At, zone?: Zone, now: At = new Date()): string {
  const then = dayOf(at, zone), today = dayOf(now, zone);
  if (then === today) return new Date(at).toLocaleTimeString("zh-CN", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return then === dayOf(midnightOf(now, zone).getTime() - 1, zone) ? "昨天" : then.slice(5);
}

/** Calls `look` with the time once a minute: enough for how long things have waited, and to notice that the day turned. */
export function everyMinute(look: (now: number) => void): () => void {
  const timer = setInterval(() => look(Date.now()), 60_000);
  return () => clearInterval(timer);
}

/** What was read for another day says nothing about this one. */
export const turned = (read: { day: string } | null | undefined, now: At, zone?: Zone): boolean => !!read && read.day !== dayOf(now, zone);
