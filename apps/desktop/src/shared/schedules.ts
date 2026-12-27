/**
 * 日程 (canvas boards 46, 47): the service's routines (`GET …/routine-health`) as rows of today, and the dated things of the next seven days.
 * Times are said in the project's zone, whatever zone a routine was registered in. Nothing is drawn that the service has not said: a time that
 * passed with no record is only said to have passed, and a Task that was opened is not a thing done.
 */
import type { RoutineHealthItem } from "@evoloop/contracts/routine-health";
import { dailyRuleInstant, scheduleWallClock, scheduleZoneFormat, type MisfirePolicy, type Occurrence } from "@evoloop/contracts/scheduling";
import { clockTime, dayOf, midnightOf, type Zone } from "./day";

const MINUTE = 60_000, DAY = 86_400_000;
/** Closer together than this, today's times are one band: they are not told apart at the width of a row. */
const bandBelow = 60;

/** A routine that comes again. A one-off timed Task is one of the dated things (`weekOf`). */
export const repeats = (item: RoutineHealthItem): boolean => item.kind === "schedule" ? item.rule?.kind !== "once" : item.repeat === "daily";

export function everyWords(minutes: number): string {
  for (const [unit, one, many] of [[10_080, "每周", "周"], [1440, "每天", "天"], [60, "每小时", "小时"]] as const) {
    if (minutes % unit === 0) return minutes === unit ? one : `每 ${minutes / unit} ${many}`;
  }
  return `每 ${minutes} 分钟`;
}

/** The hour and minute a daily routine goes by, in its own zone; null: it has none to go by. */
function wallTime(item: RoutineHealthItem): { hour: number; minute: number } | null {
  if (item.rule?.kind === "daily") { const [hour, minute] = item.rule.localTime.split(":").map(Number); return { hour: hour!, minute: minute! }; }
  const planned = item.kind === "timed_series" ? item.lastTrigger?.plannedAtUtc ?? item.nextAtUtc : null;
  if (!planned) return null;
  const clock = scheduleWallClock(scheduleZoneFormat(item.timezone), Date.parse(planned));
  return { hour: clock.hour, minute: clock.minute };
}

/** When the routine is due within [from, to). Empty for one that comes more often than a band is drawn for. */
function slots(item: RoutineHealthItem, from: number, to: number): number[] {
  const rule = item.rule, found: number[] = [];
  if (rule?.kind === "once") { const at = Date.parse(rule.atUtc); return at >= from && at < to ? [at] : []; }
  if (rule?.kind === "interval") {
    const period = rule.everyMinutes * MINUTE, anchor = Date.parse(rule.anchorUtc);
    if (rule.everyMinutes < bandBelow) return [];
    for (let at = anchor + Math.max(0, Math.ceil((from - anchor) / period)) * period; at < to; at += period) found.push(at);
    return found;
  }
  try {
    const format = scheduleZoneFormat(item.timezone), time = wallTime(item);
    if (!time) return [];
    // The day in the routine's zone that holds the start, the one before and the two after: another zone's day lies across two of ours.
    const start = scheduleWallClock(format, from), first = Date.UTC(start.year, start.month - 1, start.day);
    for (let day = first - DAY; day <= first + 2 * DAY; day += DAY) {
      const date = new Date(day), at = dailyRuleInstant(format, { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }, time.hour, time.minute);
      if (at !== null && at >= from && at < to) found.push(at);
    }
  } catch { /* A zone this computer does not know: no times are made up for it. */ }
  return found;
}

/** 每天 02:00, 每 5 分钟. */
export function whenWords(item: RoutineHealthItem, zone: Zone, now: number): string {
  if (item.rule?.kind === "interval") return everyWords(item.rule.everyMinutes);
  if (item.rule?.kind === "once") return zone ? `${dateWords(dayOf(Date.parse(item.rule.atUtc), zone))} ${clockTime(Date.parse(item.rule.atUtc), zone)}` : "一次";
  if (!zone) return "每天";
  const today = midnightOf(now, zone).getTime(), at = slots(item, today, today + DAY)[0];
  return at === undefined ? "每天" : `每天 ${clockTime(at, zone)}`;
}

/** `done`, `doing`, `skipped`: what the last record says of that time. `missed`: due and no record. `past` / `ahead`: nothing more is known. */
export type Look = "done" | "doing" | "skipped" | "missed" | "past" | "ahead";
export interface Tick { at: number; look: Look }

export function dayTicks(item: RoutineHealthItem, zone: Zone, now: number): { band: boolean; ticks: Tick[] } {
  if (!zone) return { band: false, ticks: [] };
  if (item.rule?.kind === "interval" && item.rule.everyMinutes < bandBelow) return { band: item.state === "active", ticks: [] };
  const from = midnightOf(now, zone).getTime(), last = item.lastTrigger, ticks: Tick[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) < MINUTE;
  for (const at of slots(item, from, from + DAY)) {
    if (last && near(Date.parse(last.plannedAtUtc), at) && at <= now) {
      const state = last.outcome === "created" ? last.task?.state : undefined;
      ticks.push({ at, look: last.outcome === "skipped" ? "skipped" : state === "done" ? "done" : state && state !== "cancelled" ? "doing" : "past" });
    } else if (item.state === "active") {
      ticks.push({ at, look: item.overdue && near(Date.parse(item.overdue.expectedAtUtc), at) ? "missed" : at <= now ? "past" : "ahead" });
    }
  }
  return { band: false, ticks };
}

const dateWords = (day: string): string => `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;

export function nextWords(nextAt: string | null, zone: Zone, now: number): string {
  if (!nextAt || !zone) return "";
  const at = Date.parse(nextAt), left = at - now;
  if (left <= 0) return "到点了";
  if (left < 60 * MINUTE) return `${Math.ceil(left / MINUTE)} 分钟后`;
  const clock = clockTime(at, zone), day = dayOf(at, zone);
  if (day === dayOf(now, zone)) return Number(clock.slice(0, 2)) >= 18 ? `今晚 ${clock}` : clock;
  if (day === dayOf(midnightOf(now, zone).getTime() + DAY * 1.5, zone)) return `明天 ${clock}`;
  return `${dateWords(day)} ${clock}`;
}

/** The rows as a day goes (board 46): the ones that come oftenest first, then by the time of day; those that are not running, last. */
export function inDayOrder(items: readonly RoutineHealthItem[], zone: Zone, now: number): RoutineHealthItem[] {
  const from = zone ? midnightOf(now, zone).getTime() : 0;
  const place = (item: RoutineHealthItem): number[] => {
    const resting = item.state === "active" ? 0 : 1;
    if (item.rule?.kind === "interval") return [resting, 0, item.rule.everyMinutes];
    const at = zone ? slots(item, from, from + DAY)[0] : undefined;
    return [resting, 1, at === undefined ? DAY : at - from];
  };
  return [...items].sort((a, b) => {
    const one = place(a), other = place(b);
    return one.map((value, n) => value - other[n]!).find(Boolean) ?? a.title.localeCompare(b.title, "zh-CN");
  });
}

export interface Trouble { id: string; words: string }
export function troubles(items: readonly RoutineHealthItem[], zone: Zone, now: number): Trouble[] {
  return items.filter(item => item.state === "active").flatMap(item => {
    if (item.overdue) {
      const at = Date.parse(item.overdue.expectedAtUtc), when = !zone ? "" : dayOf(at, zone) === dayOf(now, zone) ? `${clockTime(at, zone)} ` : `${dateWords(dayOf(at, zone))} ${clockTime(at, zone)} `;
      return [{ id: item.id, words: `“${item.title}”${when}该跑，没有记录。` }];
    }
    return item.consecutiveSkips >= 2 ? [{ id: item.id, words: `“${item.title}”连着跳过了 ${item.consecutiveSkips} 次。` }] : [];
  });
}

/** `task`: a one-off timed Task; `start`, `due`: the days set on a Task; `use`: agreed for trying it; `stage`: a stage falls due. */
export interface Dated { id: string; title: string; kind: "task" | "start" | "due" | "use" | "stage"; /** `HH:mm`; null: only the day is set. */ time: string | null; taskId: string | null }
export const datedWords: Record<Dated["kind"], string> = { task: "到时候跑", start: "开始做", due: "要交", use: "约了试用", stage: "这一段到期" };
/** Of an open Task, what says a day of its own. */
export interface DatedTask { id: string; title: string; planned?: { startAt?: string; dueAt?: string }; at: { waits: string | null; dueAt?: string } }
export interface Week { days: Array<{ day: string; items: Dated[] }>; count: number }

/** Stages that still have their work ahead: only they fall due. */
const unfinished = new Set(["in_progress", "accepted_no_tasks"]);

export function weekOf(items: readonly RoutineHealthItem[], stages: ReadonlyArray<{ id: string; name: string; dueOn: string | null; status: string }>, zone: Zone, now: number,
  tasks: readonly DatedTask[] = []): Week {
  if (!zone) return { days: [], count: 0 };
  const start = midnightOf(now, zone).getTime();
  // Noon of each day, so that a change of the clocks does not skip or repeat one.
  const days = Array.from({ length: 7 }, (_, n) => ({ day: dayOf(start + n * DAY + DAY / 2, zone), items: [] as Dated[] }));
  const put = (day: string, dated: Dated) => days.find(each => each.day === day)?.items.push(dated);
  for (const stage of stages) if (stage.dueOn && unfinished.has(stage.status)) put(stage.dueOn, { id: stage.id, title: stage.name, kind: "stage", time: null, taskId: null });
  for (const item of items) {
    if (repeats(item) || item.state !== "active" || !item.nextAtUtc) continue;
    const at = Date.parse(item.nextAtUtc);
    put(dayOf(at, zone), { id: item.id, title: item.title, kind: "task", time: clockTime(at, zone), taskId: item.lastTrigger?.task?.taskId ?? null });
  }
  for (const task of tasks) {
    const set = [["start", task.planned?.startAt], ["due", task.planned?.dueAt], ["use", task.at.waits === "use" ? task.at.dueAt : undefined]] as const;
    for (const [kind, moment] of set) {
      if (!moment) continue;
      const at = Date.parse(moment);
      put(dayOf(at, zone), { id: `${task.id}:${kind}`, title: task.title, kind, time: clockTime(at, zone), taskId: task.id });
    }
  }
  // What has only a day stands first, then by the clock.
  for (const each of days) each.items.sort((a, b) => (a.time ?? "").localeCompare(b.time ?? "") || a.title.localeCompare(b.title, "zh-CN"));
  return { days, count: days.reduce((sum, each) => sum + each.items.length, 0) };
}

/** What a record says, with the state its Task is in now; `undefined`: that Task was not read, so nothing is claimed of it. */
export function outcomeWords(outcome: Occurrence["state"], taskState: string | undefined): string {
  if (outcome === "skipped") return "跳过了";
  if (outcome === "queued") return "排着，还没开任务";
  return taskState === undefined ? "开了任务" : taskState === "done" ? "办完了" : taskState === "cancelled" ? "开的任务取消了" : "开了任务，还没办完";
}

export const misfireWords = (policy: MisfirePolicy): string =>
  policy.kind === "skip" ? "错过的不补" : policy.kind === "latest" ? "补跑最近一次" : `错过的最多补 ${policy.maxCatchUp} 次`;
