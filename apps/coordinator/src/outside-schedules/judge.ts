// What was read, against when it should have run (docs/architecture/outside-schedules.md). Pure: the clock and what was read come in, nothing is asked.
import type { OutsideRoutine, OutsideSlot } from "@evoloop/contracts/routine-health";
import { dailyRuleInstant, scheduleWallClock, scheduleZoneFormat } from "@evoloop/contracts/scheduling";
import type { Bell, Entry } from "./list.js";
import { dayOf, type BellBook, type Program, type Seen } from "./reads.js";

const MINUTE = 60_000, DAY = 86_400_000;
/** So many days back are looked at. */
export const OUTSIDE_DAYS = 7;
const iso = (time: number) => new Date(time).toISOString();
const isoOrNull = (time: number | null) => time === null ? null : iso(time);

/** Every instant a daily time names from `from` to `to`, both included. Where the clocks skip it, the first minute after the gap; where they show it twice, the first. */
export function dailyInstants(when: { daily: string; timeZone: string }, from: number, to: number): number[] {
  const format = scheduleZoneFormat(when.timeZone), [hour, minute] = when.daily.split(":").map(Number) as [number, number], first = scheduleWallClock(format, from), found: number[] = [];
  for (let day = Date.UTC(first.year, first.month - 1, first.day) - DAY; day <= to + 2 * DAY; day += DAY) {
    const date = new Date(day), of = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    let at: number | null = null;
    // No gap is longer than a few hours, and one at the end of a day goes on into the next, which has the time itself.
    for (let time = hour * 60 + minute; at === null && time < 24 * 60; time++) at = dailyRuleInstant(format, of, Math.floor(time / 60), time % 60);
    if (at !== null && at >= from && at <= to) found.push(at);
  }
  return found;
}

/** What was read for one entry. A way it does not have, or that could not be read, is null. */
export interface Reading {
  seen: Seen | null; program: Program | null; /** The timers did not answer in time: it may well be running. That they do not know it is an answer. */ noAnswer?: boolean;
  bell: { bell: Bell; book: BellBook | null; keys: ReadonlySet<string> } | null; /** Since when its program is known to be gone. */ goneSince: number | null;
}

export function judge(entry: Entry, reading: Reading, clock: { now: number; /** When the list was last written. */ listedAt: number }): OutsideRoutine {
  const { now, listedAt } = clock, { when } = entry, late = entry.lateMinutes * MINUTE, { program, seen } = reading;
  const badExit = program?.lastExit === "bad";
  // It wrote that it went well and then ended badly. The timers do not say when: it broke down later before it wrote anything, or has not run since. Where it
  // wrote itself that it went wrong, or where its file moves with every run, the exit is that of the run already seen.
  const crashed = badExit && seen?.ok === true;
  const answer: OutsideRoutine = { id: entry.id, title: entry.title, keeper: entry.keeper, lateMinutes: entry.lateMinutes,
    when: when === "always" ? { kind: "always" } : "daily" in when ? { kind: "daily", localTime: when.daily, timezone: when.timeZone } : { kind: "interval", everyMinutes: when.everyMinutes },
    state: "unknown", why: "unreadable", atUtc: isoOrNull(seen?.at ?? null), lastGoodAtUtc: isoOrNull(seen?.lastGoodAt ?? null), missedSinceUtc: null,
    program, nextAtUtc: null, slots: [] };
  const say = (state: OutsideRoutine["state"], why: OutsideRoutine["why"] = null, more: Partial<OutsideRoutine> = {}): OutsideRoutine => ({ ...answer, state, why, ...more });

  if (when === "always") {
    if (!program) return answer;
    if (program.running) return say("running");
    return reading.goneSince !== null && now - reading.goneSince >= late ? say("missed", null, { missedSinceUtc: iso(reading.goneSince) }) : say("unknown", "gone");
  }
  /** What is seen of one that ran and is not running now. An exit that went wrong says so where nothing else speaks of the outcome. */
  const outcome = (run: Seen): "ran" | "failed" | "seen" => run.ok === null ? badExit ? "failed" : "seen" : run.ok ? "ran" : "failed";

  if (!("daily" in when)) {
    if (!seen) return program?.running ? say("running") : answer;
    const due = seen.at + when.everyMinutes * MINUTE;
    if (program?.running) return say("running");
    if (now <= due + late) return say(outcome(seen), null, { nextAtUtc: due > now ? iso(due) : null });
    if (reading.noAnswer) return answer;
    // A list that has just changed: a whole round has to pass before silence counts.
    if (now <= listedAt + when.everyMinutes * MINUTE + late) return say("unknown", "list_changed");
    return say(crashed ? "failed" : "missed", null, { missedSinceUtc: iso(due) });
  }

  const dues = dailyInstants(when, now - OUTSIDE_DAYS * DAY, now), next = dailyInstants(when, now + 1, now + 2 * DAY)[0];
  answer.nextAtUtc = isoOrNull(next ?? null);
  const slots: OutsideSlot[] = [], put = (due: number, state: OutsideSlot["state"], at: number | null = null) => { slots.push({ expectedAtUtc: iso(due), state, atUtc: isoOrNull(at) }); };
  let why: OutsideRoutine["why"] = null;
  if (reading.bell) {
    const { bell, book, keys } = reading.bell, key = entry.read.key!, format = scheduleZoneFormat(bell.timeZone);
    if (!book) return answer;
    // `patrol:09` and `patrol:15` are times of one kind: when a time of a kind was called that the list does not have, one of its others was probably moved.
    const kind = (name: string) => name.includes(":") ? name.slice(0, name.indexOf(":")) : "";
    let calledBefore = false;
    for (const due of dues) {
      const day = dayOf(format, due), called = book.days.get(day), mine = called?.get(key);
      if (mine) {
        put(due, mine.how === "sent" ? "ran" : mine.how === "given_up" ? "failed" : "unknown", mine.at);
        why = mine.how === "muted" ? "muted" : mine.how === "done" ? book.logRead ? "not_said" : "unreadable" : null; calledBefore = true; continue;
      }
      if (now < due + late) { put(due, "waiting"); continue; }
      if (day === book.today ? !book.todayKnown : book.knownFrom === null || due < book.knownFrom) { if (day === book.today) { put(due, "unknown"); why = "unreadable"; } continue; }
      // Before the list was last written nobody can say that this time was already on it, unless it was called before.
      if (due < listedAt && !calledBefore) { why = "list_changed"; continue; }
      const other = ([name]: [string, unknown]) => !keys.has(name) && kind(name) === kind(key), before = book.days.get(new Date(Date.parse(day) - DAY).toISOString().slice(0, 10));
      // Moved by hours, it is called later than this; then the day before tells.
      if ([...called ?? []].some(other) || [...before ?? []].some(call => other(call) && call[1].at !== null && call[1].at >= listedAt)) { put(due, "unknown"); why = "list_behind"; continue; }
      put(due, "missed"); why = null;
    }
    const good = [...book.days].flatMap(([, called]) => { const mine = called.get(key); return mine?.how === "sent" && mine.at !== null ? [mine.at] : []; });
    answer.atUtc = answer.lastGoodAtUtc = good.length ? iso(Math.max(...good)) : null;
  } else {
    if (!seen) return program?.running ? say("running") : answer;
    // Only its last run is known: which of the times that was, and that none after it was kept.
    const covered = dues.filter(due => due <= seen.at).at(-1);
    // Of a file that only moves nothing can be said while it runs.
    if (covered !== undefined) put(covered, program?.running && seen.ok === null && covered === dues.at(-1) ? "running" : outcome(seen), seen.at);
    for (const due of dues.filter(due => due > seen.at)) {
      const last = due === dues.at(-1);
      if (last && program?.running) put(due, "running");
      else if (now < due + late) put(due, "waiting");
      else if (last && reading.noAnswer) { put(due, "unknown"); why = "unreadable"; }
      else if (due < listedAt) { put(due, "unknown"); why = "list_changed"; }
      else if (last && crashed) { put(due, "failed"); why = null; }
      else { put(due, "missed"); why = null; }
    }
  }
  const over = slots.filter(slot => slot.state !== "waiting"), last = over.at(-1);
  const state = program?.running ? "running" : last && last.state !== "waiting" ? last.state : "unknown";
  // Since the last time that was anything else nothing came of it.
  const nothing = (slot: OutsideSlot) => slot.state === "missed" || crashed && slot === last && slot.atUtc === null;
  const silent = over.slice(over.findLastIndex(slot => !nothing(slot)) + 1);
  return say(state, state === "unknown" ? why ?? (reading.bell?.book?.logRead === false ? "unreadable" : "nothing_yet") : null, { slots, missedSinceUtc: state === "missed" || state === "failed" ? silent[0]?.expectedAtUtc ?? null : null });
}
