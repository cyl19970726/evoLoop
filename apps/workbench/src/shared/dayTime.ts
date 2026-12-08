// Days and short times as every page says them, in the reader's own time zone: a day key (YYYY-MM-DD) and the short time of a list row
// (今天 09:30, 昨天 17:30, 11-09 17:30, the year too once it is not this one). One rule for 今天, the task list, the task page and the goal
// page. Pure.
const dayMs = 86_400_000;
const pad = (value: number) => String(value).padStart(2, "0");

/** The reader's own calendar day, `YYYY-MM-DD`, in the browser's time zone. */
export function dayKeyOf(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** A day key as a count of days, so two keys can be compared without any time zone; null when it is not a real date. */
export function dayNumberOf(key: string | null | undefined): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key ?? "");
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = Date.UTC(year, month - 1, day);
  const back = new Date(at);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? Math.round(at / dayMs) : null;
}

/** `11-28` for lists; "" when the key is not a date. */
export const shortDate = (key: string): string => dayNumberOf(key) === null ? "" : key.slice(5);

/**
 * A time for a row of a list, short enough to read as a figure: 今天 09:30, 昨天 17:30, 11-09 17:30, and the year too once it is not this one; a
 * day after today is written as its date. A time that cannot be read is said as such (`missing`).
 */
export function shortWhen(iso: string | null | undefined, todayKey: string = dayKeyOf(new Date()), missing = "时间未读到"): string {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return missing;
  const key = dayKeyOf(at), time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const ago = (dayNumberOf(todayKey) ?? NaN) - (dayNumberOf(key) ?? NaN);
  const day = ago === 0 ? "今天" : ago === 1 ? "昨天" : key.slice(0, 4) === todayKey.slice(0, 4) ? shortDate(key) : key;
  return `${day} ${time}`;
}

/** Whether a time falls on a later calendar day than today (and is still ahead): what 约好以后再看 means on every page. */
export function onLaterDay(at: string | null | undefined, todayKey: string, now: number): boolean {
  const time = Date.parse(at ?? "");
  return Number.isFinite(time) && time > now && dayKeyOf(new Date(time)) > todayKey;
}
