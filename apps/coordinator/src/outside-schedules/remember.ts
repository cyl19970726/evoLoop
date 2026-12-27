// What is written down of what was read outside, and what of it has to be told (docs/architecture/outside-schedules.md, 记得住). Pure: the clock, what was read
// and what is known come in.
import type { OutsideKnown, OutsideRun } from "@evoloop/adapter-postgres/outside-schedules";
import type { OutsideRoutine, OutsideSlot } from "@evoloop/contracts/routine-health";
import { dailyInstants } from "./judge.js";

const MINUTE = 60_000, DAY = 86_400_000;
/** Found so much later than it could have been, it is one that was worked out afterwards: the service was not there, or the computer slept. */
const AFTERWARDS_MS = 10 * MINUTE;
const iso = (time: number) => new Date(time).toISOString();
const late = (item: OutsideRoutine) => item.lateMinutes * MINUTE;
const round = (item: OutsideRoutine) => item.when.kind === "always" ? 0 : item.when.kind === "daily" ? 24 * 60 * MINUTE : item.when.everyMinutes * MINUTE;
/** One that comes round more often than hourly, or is always there, is written down when it changes, not every time. */
const onlyChanges = (item: OutsideRoutine) => round(item) < 60 * MINUTE;
const isRun = (state: string): state is OutsideRun["state"] => state === "ran" || state === "failed" || state === "missed" || state === "seen";

/**
 * What is wrong with it, and with which time it was due: null when nothing is, or when it does not count. What was due before the service began to look at it
 * nobody waited for; of one with an interval a whole round has to pass first.
 */
function wrong(item: OutsideRoutine, since: number, now: number): { bad: "missed" | "failed"; dueAt: string } | null {
  const { state, when } = item;
  if (when.kind === "daily") {
    const over = item.slots.filter(slot => slot.state !== "waiting" && slot.state !== "running"), last = over.at(-1);
    if (!last || Date.parse(last.expectedAtUtc) < since) return null;
    // One that runs now may still put a bad run right. What was missed before it, it did not make good: it may hang since then.
    if (last.state === "failed") return state === "running" ? null : { bad: "failed", dueAt: last.expectedAtUtc };
    if (last.state !== "missed") return null;
    return { bad: "missed", dueAt: over.slice(over.findLastIndex(slot => slot.state !== "missed") + 1).find(slot => Date.parse(slot.expectedAtUtc) >= since)!.expectedAtUtc };
  }
  if (when.kind === "always") return state === "missed" ? { bad: "missed", dueAt: item.missedSinceUtc! } : null;
  const at = item.atUtc === null ? null : Date.parse(item.atUtc), round = when.everyMinutes * MINUTE, waited = now > since + round + late(item);
  if (state === "running") return at !== null && waited && now > at + 2 * round + late(item) ? { bad: "missed", dueAt: iso(at + round) } : null;
  if (state !== "missed" && state !== "failed" || at === null) return null;
  return item.missedSinceUtc ? waited ? { bad: state, dueAt: item.missedSinceUtc } : null : at >= since ? { bad: state, dueAt: item.atUtc! } : null;
}

/** What is new and to be written down. Nothing from before the service began to look at it: that place stays empty. */
export function toWrite(item: OutsideRoutine, known: OutsideKnown, now: number): OutsideRun[] {
  const run = (dueAt: string, state: OutsideRun["state"], seenAt: string | null): OutsideRun => ({ scheduleId: item.id, dueAt, state, seenAt, foundAt: iso(now) });
  if (item.when.kind === "daily") return item.slots.flatMap(({ expectedAtUtc, state, atUtc }) => isRun(state) && Date.parse(expectedAtUtc) >= known.since
    && known.runs.find(before => before.dueAt === expectedAtUtc)?.state !== state ? [run(expectedAtUtc, state, atUtc)] : []);

  const { state } = item, last = known.runs[0];
  if (item.when.kind === "always" ? state !== "running" && state !== "missed" : !isRun(state)) return [];
  if ((state === "missed" || state === "failed") && !wrong(item, known.since, now)) return [];
  if (onlyChanges(item) && last?.state === state) return [];
  if (state === "running") return [run(iso(now), state, iso(now))];
  if (item.missedSinceUtc) return last?.dueAt === item.missedSinceUtc && last.state === state ? [] : [run(item.missedSinceUtc, state as OutsideRun["state"], item.atUtc)];
  if (!item.atUtc || Date.parse(item.atUtc) < known.since) return [];
  // Its file moves more than once while it runs: within half a round it is the same run.
  const same = last && last.state !== "missed" && Date.parse(item.atUtc) - Date.parse(last.dueAt) < round(item) / 2;
  return same && last.state === state ? [] : [run(same ? last.dueAt : item.atUtc, state as OutsideRun["state"], item.atUtc)];
}

export type OutsideVerdict = { bad: "missed" | "failed"; dueAt: string; foundAt: string; afterwards: boolean } | { bad: null; how: "ran" | "seen" | "running" };
/** What there is to tell of it: something is wrong, or it goes well; null when neither can be said. */
export function verdict(item: OutsideRoutine, known: OutsideKnown, now: number): OutsideVerdict | null {
  const found = wrong(item, known.since, now);
  if (found) {
    const foundAt = known.runs.find(run => run.dueAt === found.dueAt && run.state === found.bad)?.foundAt ?? iso(now);
    return { ...found, foundAt, afterwards: Date.parse(foundAt) - Date.parse(found.dueAt) - late(item) > AFTERWARDS_MS };
  }
  // A program that runs now has yet to end; only of one that is always there is that all there is to say.
  return item.state === "ran" || item.state === "seen" || item.state === "running" && item.when.kind === "always" ? { bad: null, how: item.state } : null;
}

/** Since when the service, looking all the time, cannot read what it is read from; and when it last could. */
export interface Blind { since: number; sawAt: number | null }
/** So long at least something has to be unreadable before anybody is told: one reading that did not come back in time is nothing. */
export const BLIND_MS = 5 * MINUTE;
/**
 * Whether it is to be told that nobody can see it: it is, where a miss would have been said by now had it been readable and silent. Of a daily one the clock
 * decides, `lateMinutes` after it was due; one with an interval has to be out of sight for a whole round and that. The round in which it was put on the list does not count.
 */
export function unseen(item: OutsideRoutine, known: OutsideKnown, now: number, blind: Blind): boolean {
  const { when } = item, last = known.runs[0], whole = round(item) + late(item);
  if (now - blind.since < BLIND_MS) return false;
  if (when.kind === "always") return true;
  if (when.kind === "daily") {
    const due = dailyInstants({ daily: when.localTime, timeZone: when.timezone }, Math.max(known.since, now - 3 * DAY), now - late(item)).at(-1);
    // What was seen of that time after it was late, or is written down of it, was an answer, whatever it said.
    return due !== undefined && !(blind.sawAt !== null && blind.sawAt >= due + late(item)) && !known.runs.some(run => run.dueAt === iso(due));
  }
  // Every run of a slow one is written down: from that a service that started anew knows since when at the latest it could not be read.
  const since = onlyChanges(item) || !last || last.state === "missed" ? blind.since : Math.min(blind.since, Date.parse(last.seenAt ?? last.dueAt) + whole);
  return now - Math.max(since, known.since) >= whole;
}

/** With the runs that were written down, for what it is read from no longer tells. What can be read now is the better witness, but of a miss. */
export function withHistory(item: OutsideRoutine, runs: OutsideRun[]): OutsideRoutine {
  const slots = new Map<string, OutsideSlot>(runs.map(run => [run.dueAt, { expectedAtUtc: run.dueAt, state: run.state, atUtc: run.seenAt }]));
  for (const slot of item.slots) if (!slots.has(slot.expectedAtUtc) || isRun(slot.state) && slot.state !== "missed") slots.set(slot.expectedAtUtc, slot);
  return { ...item, slots: [...slots.values()].sort((a, b) => Date.parse(a.expectedAtUtc) - Date.parse(b.expectedAtUtc)) };
}
