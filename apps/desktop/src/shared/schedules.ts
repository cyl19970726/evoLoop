/**
 * 日程 (canvas boards 46, 47): the service's routines (`GET …/routine-health`) as rows of today, and the dated things of the next seven days.
 * Times are said in the project's zone, whatever zone a routine was registered in. Nothing is said that the service has not: a time with
 * no record is never drawn as one that happened, and a Task that was opened is not a thing done.
 */
import { routineOverdueGraceMinutes, routineRecentCount, type RoutineHealthItem } from "@evoloop/contracts/routine-health";
import { dailyRuleInstant, scheduleWallClock, scheduleZoneFormat, type MisfirePolicy, type Occurrence } from "@evoloop/contracts/scheduling";
import { clockTime, dayOf, midnightOf, readTime, type Zone } from "./day";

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
  // The next one first: a series given another time keeps the old one on the Task it made last.
  const planned = item.kind !== "timed_series" ? null : (item.state === "active" ? item.nextAtUtc : null) ?? item.lastTrigger?.plannedAtUtc;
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

/** The day `now` falls on in the zone, from its midnight to the next: not always 24 hours. */
export function todayIn(zone: string, now: number): [number, number] {
  const from = midnightOf(now, zone).getTime();
  return [from, midnightOf(from + DAY * 1.5, zone).getTime()];
}

/** How often in words, and the time of day where there is one. `main` is the part that is shown large on its own (board 47). */
export function whenParts(item: RoutineHealthItem, zone: Zone, now: number): { often: string | null; main: string } {
  if (item.rule?.kind === "interval") return { often: null, main: everyWords(item.rule.everyMinutes) };
  if (item.rule?.kind === "once") {
    const at = Date.parse(item.rule.atUtc);
    return zone ? { often: dateWords(dayOf(at, zone)), main: clockTime(at, zone) } : { often: null, main: "一次" };
  }
  const at = zone ? slots(item, ...todayIn(zone, now))[0] : undefined;
  return at === undefined ? { often: null, main: "每天" } : { often: "每天", main: clockTime(at, zone) };
}

/** 每天 02:00, 每 5 分钟. */
export function whenWords(item: RoutineHealthItem, zone: Zone, now: number): string {
  const { often, main } = whenParts(item, zone, now);
  return often ? `${often} ${main}` : main;
}

/**
 * What a record says of its own time: `done`, `late` (done, but opened too long after to be called on time), `doing`, `cancelled`, `skipped`, `queued`.
 * Of a time with no record: `missed` (the service calls it overdue), `waiting` (just passed, the service has not looked yet), `past` (an older service: nothing
 * more is known), `unsure`, `ahead`. The rest are what is said of one outside the service.
 */
export type Look = "done" | "late" | "doing" | "cancelled" | "skipped" | "queued" | "missed" | "past" | "ahead" | "failed" | "seen" | "unsure" | "waiting";
export interface Tick { at: number; look: Look; /** The record's own words, where there is a record. */ said?: string }

/** Opened longer after its time than the service waits before it calls one overdue. */
const cameLate = (planned: string, observed: string | null): boolean => observed !== null && Date.parse(observed) - Date.parse(planned) > routineOverdueGraceMinutes * MINUTE;

const lookOf: Record<Ran, Look> = { done: "done", late: "late", open: "doing", cancelled: "cancelled", skipped: "skipped", queued: "queued", unknown: "unsure", failed: "failed", missed: "missed", seen: "seen" };

/** Today of one that comes round too closely for its times to be told apart. Only what is on record is drawn as run. */
export interface Band {
  /** The stretches of today with one record after another. Between two of them there is none. */
  ran: Array<[number, number]>;
  /** Before that, where the list is as long as it gets, or the service lists nothing: not known. */
  unknown: [number, number] | null;
  /** From the time the service says one was due, to now. */
  missed: [number, number] | null;
  skipped: number[];
  /** More of it is to come. */
  ahead: boolean;
}

function bandOf(item: RoutineHealthItem, zone: string, now: number): Band {
  const [from] = todayIn(zone, now), listed = listedOf(item), active = item.state === "active";
  const due = item.overdue ? Math.max(from, Date.parse(item.overdue.expectedAtUtc)) : now;
  const missed: Band["missed"] = due < now ? [due, now] : null, ahead = active && item.nextAtUtc !== null;
  const today = (at: number) => at >= from && at <= now;
  // A record that comes more than half a period late is not the next one: in between, nothing was triggered (paused, asleep, the service down).
  const next = item.rule?.kind === "interval" ? item.rule.everyMinutes * MINUTE * 1.5 : 0;
  if (!listed) {
    const last = item.lastTrigger;
    return { ran: [], unknown: active ? [from, now] : null, missed, skipped: last?.outcome === "skipped" && today(Date.parse(last.plannedAtUtc)) ? [Date.parse(last.plannedAtUtc)] : [], ahead };
  }
  const all = listed.map(record => Date.parse(record.plannedAtUtc)).sort((a, b) => a - b), seen = all.filter(today);
  const skipped = listed.filter(record => record.state === "skipped").map(record => Date.parse(record.plannedAtUtc)).filter(today);
  if (!seen.length) return { ran: [], unknown: null, missed, skipped, ahead };
  const ran: Band["ran"] = [];
  for (const at of seen) {
    const last = ran.at(-1);
    if (last && at - last[1] <= next) last[1] = at;
    else ran.push([at, at]);
  }
  // Only where the last record before midnight goes on into the first one after it did it run from the start of the day.
  const before = all.filter(at => at < from).at(-1), first = seen[0]!;
  if (before !== undefined && first - before <= next) ran[0]![0] = from;
  // A list as long as it gets that does not reach back into yesterday may have left some of today out.
  return { ran, unknown: before === undefined && listed.length >= routineRecentCount && first > from ? [from, first] : null, missed, skipped, ahead };
}

export function dayTicks(item: RoutineHealthItem, zone: Zone, now: number): { band: Band | null; ticks: Tick[] } {
  if (!zone) return { band: null, ticks: [] };
  if (item.rule?.kind === "interval" && item.rule.everyMinutes < bandBelow) return { band: bandOf(item, zone, now), ticks: [] };
  const [from, to] = todayIn(zone, now), last = item.lastTrigger, ticks: Tick[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) < MINUTE;
  // Every record of today is drawn by what it says itself. An older service and a timed series give only the last one.
  const listed = listedOf(item);
  const records = (listed ?? (last ? [{ plannedAtUtc: last.plannedAtUtc, observedAtUtc: last.observedAtUtc, state: last.outcome, task: last.task }] : []))
    .map(record => runOf(record, zone)).filter(run => run.at >= from && run.at < to && run.at <= now);
  const drawn = (run: Run, at: number): Tick => ({ at, look: lookOf[run.ran], said: run.said });
  // Fewer records than the service lists at most are all there are: nothing is known to have been due before the first of them.
  const first = listed && listed.length < routineRecentCount ? Math.min(...listed.map(record => Date.parse(record.plannedAtUtc))) : -Infinity;
  const overdue = item.overdue ? Date.parse(item.overdue.expectedAtUtc) : Infinity, checked = item.watermarkUtc ? Date.parse(item.watermarkUtc) : -Infinity;
  // A schedule with nothing left of its rule (its authorization is over) is not run again: nothing is coming, and nothing waits.
  const ended = item.kind === "schedule" && item.nextAtUtc === null;
  /** What is drawn at a time of the rule that has no record; null: nothing. */
  const unrecorded = (at: number): Look | null => {
    if (at > now) return ended ? null : "ahead";
    if (listed) {
      if (ended ? near(overdue, at) : at > overdue - MINUTE) return "missed";
      if (!ended && now - at <= routineOverdueGraceMinutes * MINUTE && checked < at) return "waiting";
      // Before the first record and looked past by the scheduler: there was nothing then. Not looked at yet: that is not known.
      return at < first && at <= checked ? null : "unsure";
    }
    if (near(overdue, at)) return "missed";
    // A series makes its next Task only when it is due, and the last one made is on record: nothing there at a passed time means nothing ran (its first may be another day).
    return item.kind === "timed_series" ? null : "past";
  };
  for (const at of slots(item, from, to)) {
    const record = records.find(run => near(run.at, at));
    if (record) ticks.push(drawn(record, at));
    else if (item.state === "active") { const look = unrecorded(at); if (look) ticks.push({ at, look }); }
  }
  // It ran today at a time it no longer has: it stays where it ran.
  for (const run of records) if (!ticks.some(tick => near(tick.at, run.at))) ticks.push(drawn(run, run.at));
  return { band: null, ticks: ticks.sort((a, b) => a.at - b.at) };
}

export const dateWords = (day: string): string => `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;

/** The next planned time. One that comes by the minute has gone past what was read before it is read again: counted on by its rule. */
export function nextAt(item: RoutineHealthItem, now: number): string | null {
  if (!item.nextAtUtc || item.rule?.kind !== "interval") return item.nextAtUtc;
  const period = item.rule.everyMinutes * MINUTE, behind = now - Date.parse(item.nextAtUtc);
  return behind < 0 ? item.nextAtUtc : new Date(Date.parse(item.nextAtUtc) + (Math.floor(behind / period) + 1) * period).toISOString();
}

export function nextWords(next: string | null, zone: Zone, now: number): string {
  if (!next || !zone) return "";
  const at = Date.parse(next), left = at - now;
  if (left <= 0) return "到点了";
  if (left < 60 * MINUTE) return `${Math.ceil(left / MINUTE)} 分钟后`;
  const clock = clockTime(at, zone), day = dayOf(at, zone);
  if (day === dayOf(now, zone)) return Number(clock.slice(0, 2)) >= 18 ? `今晚 ${clock}` : clock;
  if (day === dayOf(midnightOf(now, zone).getTime() + DAY * 1.5, zone)) return `明天 ${clock}`;
  return `${dateWords(day)} ${clock}`;
}

/** Where a routine stands among the rows: those that are not running last; the ones that come oftenest first, then by the time of day. */
export function dayPlace(item: RoutineHealthItem, zone: Zone, now: number): number[] {
  const resting = item.state === "active" ? 0 : 1;
  if (item.rule?.kind === "interval") return [resting, 0, item.rule.everyMinutes];
  const [from, to] = zone ? todayIn(zone, now) : [0, 0], at = zone ? slots(item, from, to)[0] : undefined;
  return [resting, 1, at === undefined ? DAY : at - from];
}

/** A row of the table, whether the service runs it or a timer of the computer. */
export interface Row { id: string; outside: boolean; title: string; /** How often, and when. */ how: string; band: Band | null; ticks: Tick[]; /** It comes round more than once a day. */ often: boolean; runs: Run[]; next: string; resting: boolean; place: number[] }

export const byPlace = <T extends { place: number[]; title: string }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => a.place.map((value, n) => value - b.place[n]!).find(Boolean) ?? a.title.localeCompare(b.title, "zh-CN"));

/** The rows as a day goes (board 46). */
export const inDayOrder = (items: readonly RoutineHealthItem[], zone: Zone, now: number): RoutineHealthItem[] =>
  byPlace(items.map(item => ({ item, title: item.title, place: dayPlace(item, zone, now) }))).map(each => each.item);

export const routineRow = (item: RoutineHealthItem, zone: Zone, now: number): Row => {
  const { band, ticks } = dayTicks(item, zone, now);
  return { id: item.id, outside: false, title: item.title, how: whenWords(item, zone, now), band, ticks, often: item.rule?.kind === "interval" && item.rule.everyMinutes * MINUTE < DAY, runs: recentRuns(item, zone),
    next: item.state === "stopped" ? "停了" : item.state === "paused" ? "停着" : nextWords(nextAt(item, now), zone, now), resting: item.state !== "active", place: dayPlace(item, zone, now) };
};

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
  // The Task a timed routine makes has its planned time written down as the day to begin it: not listed again where the routine is.
  const said = new Set<string>();
  for (const item of items) {
    const made = [item.lastTrigger?.task?.taskId, item.rootTaskId].filter(id => !!id) as string[];
    if (repeats(item)) { for (const id of made) said.add(id); continue; }
    if (item.state !== "active" || !item.nextAtUtc) continue;
    const at = Date.parse(item.nextAtUtc), day = dayOf(at, zone);
    if (days.some(each => each.day === day)) for (const id of made) said.add(id);
    put(day, { id: item.id, title: item.title, kind: "task", time: clockTime(at, zone), taskId: item.lastTrigger?.task?.taskId ?? null });
  }
  for (const task of tasks) {
    const set = [["start", task.planned?.startAt], ["due", task.planned?.dueAt], ["use", task.at.waits === "use" ? task.at.dueAt : undefined]] as const;
    for (const [kind, moment] of set) {
      if (!moment || (kind === "start" && said.has(task.id))) continue;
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

/** One of the last times a routine came round, as the service lists them (`recent`). An older service and a timed series list none. */
export interface Recent { plannedAtUtc: string; observedAtUtc: string; state: "created" | "queued" | "skipped"; task: { taskId: string; state: string } | null }
export type Ran = "done" | "late" | "open" | "cancelled" | "skipped" | "queued" | "unknown" | "failed" | "missed" | "seen";
/** `said`: what became of it; `words`: the same after its day and time. */
export interface Run { at: number; ran: Ran; said: string; words: string }

/** Not there: an older service, or a timed series. */
const listedOf = (item: RoutineHealthItem): Recent[] | undefined => item.recent;

/** One record as it is drawn and said, on the day's line and among the last times alike. `observedAtUtc` null: nothing says whether it was late. */
function runOf({ plannedAtUtc, observedAtUtc, state, task }: Omit<Recent, "observedAtUtc"> & { observedAtUtc: string | null }, zone: string): Run {
  const at = Date.parse(plannedAtUtc), late = state === "created" && cameLate(plannedAtUtc, observedAtUtc);
  const ran: Ran = state !== "created" ? state : !task ? "unknown" : task.state === "done" ? (late ? "late" : "done") : task.state === "cancelled" ? "cancelled" : "open";
  const said = ran === "late" ? "晚了才开，办完了" : ran === "open" && late ? "晚了才开，还没办完" : ran === "unknown" ? "开了任务，结果没读到" : outcomeWords(state, task?.state);
  return { at, ran, said, words: `${dateWords(dayOf(at, zone))} ${clockTime(at, zone)} ${said}` };
}

/** The last seven of them, oldest first. */
export function recentRuns(item: RoutineHealthItem, zone: Zone): Run[] {
  const listed = listedOf(item);
  return zone && listed ? listed.slice(-routineRecentCount).map(record => runOf(record, zone)) : [];
}

/**
 * The line that heads the last times of one that has no record where there should be one. `records`: those read for the panel, which are read on their own and
 * sooner than the list: once one of that time or later is among them, the line would say the opposite of the next.
 */
export function overdueLine(item: RoutineHealthItem, zone: Zone, now: number, records: ReadonlyArray<{ plannedAtUtc: string }> = []): string | null {
  if (!item.overdue || !zone) return null;
  const at = Date.parse(item.overdue.expectedAtUtc);
  return records.some(record => Date.parse(record.plannedAtUtc) >= at) ? null : `${readTime(at, zone, now)} 该跑，没有记录`;
}

/** Why a time was skipped, where the record says it in words a person can read: nothing is made up for a code that is not known. */
export const skipWords = (reason: string): string | null => reason === "overlap skipped" ? "当时上一次开的任务还没办完" : /[\u4e00-\u9fff]/.test(reason) ? reason : null;

/** The squares of a row, said for who cannot see them: everything a square or its words tell apart is told apart here. */
export function runsSaid(runs: readonly Run[]): string {
  const many = new Map<string, number>();
  for (const run of runs) many.set(run.said, (many.get(run.said) ?? 0) + 1);
  return runs.length ? `最近 ${runs.length} 次：${[...many].map(([said, times]) => `${said} ${times} 次`).join("；")}` : "";
}

export const misfireWords = (policy: MisfirePolicy): string =>
  policy.kind === "skip" ? "错过的不补" : policy.kind === "latest" ? "补跑最近一次" : `错过的最多补 ${policy.maxCatchUp} 次`;
