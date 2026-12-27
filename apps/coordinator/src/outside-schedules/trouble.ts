// Since when something outside is not in order, whatever became of it in between, and whether or not any alert is configured
// (docs/architecture/outside-schedules.md, 要紧的). An alert speaks of one thing that went wrong; this ends only when it was seen to go well.
import type { OutsideKnown, OutsideRun } from "@evoloop/adapter-postgres/outside-schedules";
import type { OutsideRoutine, OutsideTrouble } from "@evoloop/contracts/routine-health";
import { ranSince, round, type OutsideVerdict } from "./remember.js";

/** `since`: when it was first found not to be in order. `lastRunAt`: when it last ran, as far as is known. */
export interface Trouble { what: OutsideTrouble["what"]; dueAt: string | null; since: string; lastRunAt: string | null }
/** What one look says of it. `inSight`: what it is read from can be read. `unseen`: it cannot, for so long that it is to be told. */
export interface Sight { item: OutsideRoutine; said: OutsideVerdict | null; inSight: boolean; unseen: boolean }

/** Where it is known from: `kept`, what the last look made of it; `told`, its open alerts, for a service that has not looked at it yet. */
export interface Before { kept?: Trouble | null | undefined; told?: Trouble[] }

const isBad = (run: OutsideRun): run is OutsideRun & { state: "missed" | "failed" } => run.state === "missed" || run.state === "failed";
const earliest = (...times: string[]) => times.sort()[0]!;
/** This run came after what was wrong and went well. Of what was out of sight: it is the one that nobody could see, or a later one. */
const settles = (item: OutsideRoutine, run: OutsideRun, one: Trouble): boolean => {
  if (isBad(run)) return false;
  if (one.dueAt === null) return Date.parse(run.dueAt) > Date.parse(one.since) - round(item);
  const at = Date.parse(run.seenAt ?? run.dueAt);
  return at >= Date.parse(one.dueAt) && (one.lastRunAt === null || at > Date.parse(one.lastRunAt));
};

/** `known`: with what this look wrote down. Null when it is in order, or nothing is known against it. */
export function trouble({ item, said, inSight, unseen }: Sight, { runs, badSince }: OutsideKnown, { kept, told = [] }: Before, now: number): Trouble | null {
  const last = runs[0], row: Trouble[] = last && isBad(last) && badSince ? [{ what: last.state, dueAt: last.dueAt, since: badSince, lastRunAt: last.seenAt }] : [];
  const all = [...kept ? [kept] : [], ...row, ...told].filter(one => !runs.some(run => settles(item, run, one))), first = all.find(one => one.what !== "unseen") ?? all[0];
  const was = first && { ...first, since: earliest(...all.map(one => one.since)) };
  if (said?.bad) return { what: said.bad, dueAt: said.dueAt, since: earliest(said.foundAt, ...was ? [was.since] : []), lastRunAt: item.atUtc };
  if (said) return was && !ranSince(item, was) ? was : null;
  // Nobody can say now. What was known to be wrong still is, and what was out of sight and can be read again has yet to be seen to go well.
  if (!was) return !inSight && unseen ? { what: "unseen", dueAt: null, since: new Date(now).toISOString(), lastRunAt: null } : null;
  // Its program is not there, though nobody can say yet for how long: that is not out of sight.
  return was.what === "unseen" && inSight && item.why === "gone" ? { ...was, what: "missed" } : was;
}
