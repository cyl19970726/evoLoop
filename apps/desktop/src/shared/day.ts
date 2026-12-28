/**
 * Every day and clock time the client shows, and where a day begins. The zone is the project's, as the service says it; where none is written
 * for the project, this computer's.
 */
type At = number | string | Date;
/** Null: not heard of even once. Then no time is written, rather than one by this computer's clock. */
export type Zone = string | null;

/** The one place this computer's zone is taken from. */
export const computerZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** 北美太平洋标准时间: the zone's own name, as the computer's language tables give it. */
export const zoneName = (zone: string): string =>
  new Intl.DateTimeFormat("zh-CN", { timeZone: zone, timeZoneName: "long" }).formatToParts(new Date()).find(part => part.type === "timeZoneName")?.value ?? zone;

/** What the service says is written for the project. A name this computer does not know counts as none. */
export function writtenZone(name: unknown): string | null {
  if (typeof name !== "string" || !name) return null;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: name }); return name; } catch { return null; }
}

/** `YYYY-MM-DD`. */
export const dayOf = (at: At, zone: string): string => new Date(at).toLocaleDateString("en-CA", { timeZone: zone });

/** How far the zone's clock is ahead of UTC at this moment, in milliseconds. */
function ahead(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const of = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)!.value);
  return Date.UTC(of("year"), of("month") - 1, of("day"), of("hour"), of("minute"), of("second")) - Math.floor(at / 1000) * 1000;
}

/** The first moment of `day` (`YYYY-MM-DD`) in the zone. */
function startOf(day: string, zone: string): Date {
  const wall = Date.parse(`${day}T00:00:00Z`);
  // Twice: the offset at the first guess is not the offset at midnight when the clocks changed in between.
  return new Date(wall - ahead(wall - ahead(wall, zone), zone));
}

/** The first moment of the day `at` falls on. */
export const midnightOf = (at: At, zone: string): Date => startOf(dayOf(at, zone), zone);

/** The first moment after `day`. */
export const endOf = (day: string, zone: string): Date => startOf(new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), zone);

const clock = (at: Date, zone: string) => at.toLocaleTimeString("zh-CN", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const monthDay = (at: Date, zone: string) => at.toLocaleDateString("zh-CN", { timeZone: zone, month: "long", day: "numeric" });

/** 14:02. */
export const clockTime = (at: At, zone: Zone): string => zone ? clock(new Date(at), zone) : "";

/** 12月23日周三: the head of 今天. */
export const headDate = (at: At, zone: Zone): string => zone ? new Date(at).toLocaleDateString("zh-CN", { timeZone: zone, month: "long", day: "numeric", weekday: "short" }) : "";

/** The line between two days of a conversation: 今天, 昨天, or 12月23日周三. `day`: `YYYY-MM-DD` as counted in the project's zone. */
export function dayLabel(day: string, zone: Zone, now: At = new Date()): string {
  if (!zone) return "";
  if (day === dayOf(now, zone)) return "今天";
  // Noon of that date read by UTC is that date, whatever the zone.
  return day === dayOf(midnightOf(now, zone).getTime() - 1, zone) ? "昨天" : headDate(`${day}T12:00:00Z`, "UTC");
}

/** 14:02 today, 12月23日 14:02 otherwise. */
export function readTime(at: At, zone: Zone, now: At = new Date()): string {
  if (!zone) return "";
  const then = new Date(at);
  return dayOf(then, zone) === dayOf(now, zone) ? clock(then, zone) : `${monthDay(then, zone)} ${clock(then, zone)}`;
}

/** Beside a line in a list: 14:02 today, 昨天, 12-21 before that. */
export function shortDay(at: At, zone: Zone, now: At = new Date()): string {
  if (!zone) return "";
  const then = dayOf(at, zone), today = dayOf(now, zone);
  if (then === today) return clock(new Date(at), zone);
  return then === dayOf(midnightOf(now, zone).getTime() - 1, zone) ? "昨天" : then.slice(5);
}

/** Calls `look` with the time once a minute: enough for how long things have waited, and to notice that the day turned. */
export function everyMinute(look: (now: number) => void): () => void {
  const timer = setInterval(() => look(Date.now()), 60_000);
  return () => clearInterval(timer);
}

/** What was read for another day, or counted by another zone, says nothing about this one. */
export const turned = (read: { day: string; zone?: string } | null | undefined, now: At, zone: Zone): boolean =>
  !!read && !!zone && (!!read.zone && read.zone !== zone || read.day !== dayOf(now, zone));
