// What one day was in each squad (组的一天), for the daily report: `evoloop work squads --day` (docs/architecture/contracts.md, 组).
import type { ConditionReview } from "@evoloop/contracts";
import type { SquadDay, SquadDayEntry, SquadDayTask } from "@evoloop/contracts/squad-day";
import { squadPeople } from "@evoloop/contracts/team-spec";
import type { Reader } from "@evoloop/contracts/ports";
import { dailyRuleInstant, scheduleZoneFormat } from "@evoloop/contracts/scheduling";
import { sendsBack } from "@evoloop/core/live-use";
import { membersAt, squadOfPlace, standsStillKinds, type TaskPlace } from "@evoloop/core/squads";
import type { squadDayFacts, SquadDayFacts } from "@evoloop/adapter-postgres/squad-day";

export interface SquadDayDeps {
  read<T>(projectId: string, work: (reader: Reader) => Promise<T>): Promise<T>;
  facts(projectId: string, input: Parameters<typeof squadDayFacts>[2]): Promise<SquadDayFacts>;
  /** What says whose each of these Tasks is now. */
  places(projectId: string, taskIds: string[]): Promise<ReadonlyMap<string, TaskPlace>>;
  /** The zone the project lives by; null when none is written. */
  timeZone(projectId: string): Promise<string | null>;
  /** Who decides for the project; null when nobody is named. */
  owner(projectId: string): Promise<string | null>;
}
interface Place { squad: string | null; with: string[] }

/** The first instant of a date in a zone; on a night whose clock skips midnight, the hour after. */
function startOf(day: string, timeZone: string): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number], format = scheduleZoneFormat(timeZone), at = { year, month, day: date };
  return new Date(dailyRuleInstant(format, at, 0, 0) ?? dailyRuleInstant(format, at, 1, 0)!).toISOString();
}
const next = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Of one Task's answers that day, oldest first: how many sent it back, and whether the last one that says something is that somebody used it. */
function judge(answers: SquadDayFacts["answers"]): { failed: number; used: boolean } {
  let failed = 0, used = false;
  for (const said of answers) {
    const back = "use" in said ? said.use === "bad" : sendsBack({ result: said.result, ...(said.reviewVerdict && { reviewVerdict: said.reviewVerdict }),
      ...(said.conditionReview ? { conditionReview: said.conditionReview as ConditionReview } : {}) }, said.flowName);
    if (back) { failed++; used = false; }
    else if ("use" in said || said.result === "used" && said.reviewVerdict !== "pass") used = true;
  }
  return { failed, used };
}

export async function squadDay(deps: SquadDayDeps, projectId: string, day: string): Promise<SquadDay> {
  const timeZone = await deps.timeZone(projectId) ?? "UTC", from = startOf(day, timeZone), to = startOf(next(day), timeZone);
  // A team this version cannot read is refused here in its own words: "no squads" would be a different answer.
  const team = await deps.read(projectId, async reader => (await reader.team?.current())?.spec ?? null), squads = team?.squads ?? [];
  const facts = await deps.facts(projectId, { from, to, stands: standsStillKinds, owner: await deps.owner(projectId) });
  const about = [...facts.closed, ...facts.answers, ...facts.stuck, ...facts.raised, ...facts.notices, ...facts.asked ?? []].map(row => row.taskId);
  const places = new Map<string, Place>();
  if (team && squads.length) for (const [taskId, place] of await deps.places(projectId, [...new Set(about)]))
    places.set(taskId, { squad: squadOfPlace(team, place)?.squad.name ?? null, with: membersAt(team, place).map(m => m.name) });
  const said = new Map<string, SquadDayFacts["answers"]>();
  for (const row of facts.answers) said.set(row.taskId, [...said.get(row.taskId) ?? [], row]);
  const judged = [...said.values()].map(rows => ({ taskId: rows[0]!.taskId, title: rows[0]!.title, ...judge(rows) })).sort((a, b) => a.title.localeCompare(b.title) || a.taskId.localeCompare(b.taskId));
  const named = new Set(squads.map(s => s.name)), task = ({ taskId, title }: SquadDayTask): SquadDayTask => ({ taskId, title });
  return { day, timeZone, from, to, asOf: facts.asOf, squads: squads.map((squad): SquadDayEntry => {
    const mine = <T extends { taskId: string }>(rows: readonly T[]): T[] => rows.filter(row => places.get(row.taskId)?.squad === squad.name);
    // What was sent or raised says itself whose it was then; a squad that is gone since hands it to whoever has the Task now.
    const theirs = <T extends { taskId: string }>(rows: readonly T[], was: (row: T) => string | null): T[] =>
      rows.filter(row => { const then = was(row); return (then !== null && named.has(then) ? then : places.get(row.taskId)?.squad) === squad.name; });
    const closed = mine(facts.closed), done = new Set(closed.map(row => row.taskId)), notices = theirs(facts.notices, row => row.to || null);
    const reached = notices.filter(row => row.raised || row.to === "").length, waiting = notices.filter(row => !row.raised && row.to === null).length;
    return { name: squad.name, title: squad.title ?? null, lead: squad.lead ?? null, members: squadPeople(squad),
      done: [...closed.map(row => ({ ...task(row), how: "closed" as const })), ...mine(judged).filter(row => row.used && !done.has(row.taskId)).map(row => ({ ...task(row), how: "used" as const }))],
      failed: mine(judged).filter(row => row.failed).map(row => ({ ...task(row), times: row.failed })),
      stuck: mine(facts.stuck).sort((a, b) => b.minutes - a.minutes).map(row => ({ ...row, with: places.get(row.taskId)!.with })),
      raised: theirs(facts.raised, row => row.squad).map(({ squad: _, ...row }) => row),
      notices: { kept: notices.length - reached - waiting, coordinator: reached, waiting },
      askedOwner: facts.asked && mine(facts.asked).length };
  }) };
}
