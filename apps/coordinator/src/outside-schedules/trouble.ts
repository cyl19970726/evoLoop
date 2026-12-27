// Since when something outside is not in order, whatever became of it in between, and whether or not any alert is configured
// (docs/architecture/outside-schedules.md, 要紧的). An alert speaks of one thing that went wrong; this ends only when it was seen to go well.
import type { OutsideKnown, OutsideRun } from "@evoloop/adapter-postgres/outside-schedules";
import type { OutsideRoutine, OutsideTrouble } from "@evoloop/contracts/routine-health";
import { ranSince, type OutsideVerdict } from "./remember.js";

/** `since`: when it was first found not to be in order. `lastRunAt`: when it last ran, as far as is known. */
export interface Trouble { what: OutsideTrouble["what"]; dueAt: string | null; since: string; lastRunAt: string | null }
/** What one look says of it. `inSight`: what it is read from can be read. `unseen`: it cannot, for so long that it is to be told. */
export interface Sight { item: OutsideRoutine; said: OutsideVerdict | null; inSight: boolean; unseen: boolean }

const isBad = (run: OutsideRun): run is OutsideRun & { state: "missed" | "failed" } => run.state === "missed" || run.state === "failed";
const earliest = (...times: (string | undefined)[]) => times.filter(time => time !== undefined).sort()[0]!;

/** As it is written down: the last run went wrong, and those before it as far back as none went well. */
function written({ since, runs }: OutsideKnown): Trouble | null {
  const well = runs.findIndex(run => !isBad(run)), bad = (well < 0 ? runs : runs.slice(0, well)).filter(run => Date.parse(run.foundAt) >= since), last = bad[0];
  return last && isBad(last) ? { what: last.state, dueAt: last.dueAt, since: earliest(...bad.map(run => run.foundAt)), lastRunAt: last.seenAt } : null;
}

/** `before`: what the last look made of it. Null when it is in order, or nothing is known against it. */
export function trouble({ item, said, inSight, unseen }: Sight, known: OutsideKnown, before: Trouble | null, now: number): Trouble | null {
  const row = written(known), was = before ?? row, since = (...found: string[]) => earliest(before?.since, row?.since, ...found);
  if (said?.bad) return { what: said.bad, dueAt: said.dueAt, since: since(said.foundAt), lastRunAt: item.atUtc };
  if (said) return was && !ranSince(item, was) ? was : null;
  // Nobody can say now. What was known to be wrong still is.
  if (was && was.what !== "unseen") return was;
  if (!inSight) return unseen || was ? { what: "unseen", dueAt: null, since: since(new Date(now).toISOString()), lastRunAt: null } : null;
  // In sight again, and its program is not there, though nobody can say yet for how long: that is no longer out of sight, and not well either.
  return was && item.why === "gone" ? { ...was, what: "missed" } : null;
}
