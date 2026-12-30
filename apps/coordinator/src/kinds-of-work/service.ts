// What a project does again and again (常做的活): who does it and who checks it, whether it was right at once, how long it takes (docs/architecture/contracts.md, 常做的活).
import type { KindOfWork, KindOfWorkDone, KindsOfWork } from "@evoloop/contracts/kinds-of-work";
import type { Reader } from "@evoloop/contracts/ports";
import type { DeliveryAnswer, KindsOfWorkFacts, TaskOfKind } from "@evoloop/adapter-postgres/kinds-of-work";
import { answerSays } from "@evoloop/core/live-use";
import { squadOfPlace, type TaskPlace } from "@evoloop/core/squads";

export interface KindsOfWorkDeps {
  read<T>(projectId: string, work: (reader: Reader) => Promise<T>): Promise<T>;
  facts(projectId: string, each: number): Promise<KindsOfWorkFacts>;
  /** What says whose each of these Tasks is now. */
  places(projectId: string, taskIds: string[]): Promise<ReadonlyMap<string, TaskPlace>>;
  /** The pages of the handbook, and when what each says was changed last. `unread`: those of the code are not among them, for they cannot be read now. */
  pages(projectId: string): Promise<{ items: Array<{ name: string; title: string; contentHash: string; changedAt: string | null }>; unread?: true }>;
  /** Of these Sessions, the ones somebody else opened for themself. */
  ownSessionsOfOthers(projectId: string, sessionIds: string[]): Promise<string[]>;
}
/** An 改进任务 changes how the team works; it is no work of the kind that is done again, and has a list of its own. */
const IMPROVEMENT = "method-improve-one-thing";
/** Shown of each kind; looked at, so that those nobody judged yet do not hide the ones before them; and what `standing` asks for. */
const SHOWN = 8, LOOKED_AT = 30, FEW = 5, IN_A_ROW = 6;

interface Judged { shown: KindOfWorkDone; pageHash: string | null; people: KindOfWork["people"] }
function judge(task: TaskOfKind): Judged {
  const says = (said: DeliveryAnswer) => answerSays(said, task.flowName), last = task.deliveries.at(-1)!, at = task.deliveries[0]!.at;
  const sent = task.answers.filter(said => says(said) === "back"), about = task.answers.filter(said => said.deliveryId === last.deliveryId);
  // What stands of the one handed in last is what was said after it was last sent back. Real use waits for its day: it says when the work was right only where nobody tried it before.
  const since = about.slice(about.findLastIndex(said => says(said) === "back") + 1).filter(said => says(said) === "used"), right = since.findLast(said => !("use" in said)) ?? since.at(-1);
  const result = sent.length || task.deliveries.some(one => one.failed) ? "back" : right || task.closedAt ? "right" : "unjudged";
  const rightAt = right?.at ?? task.closedAt, begun = task.begunAt !== null && task.begunAt < at ? task.begunAt : null;
  const said = right ?? (task.closedAt ? about.findLast(said => "reviewVerdict" in said && said.reviewVerdict === "pass") : undefined) ?? sent.at(-1), done = said && task.deliveries.find(one => one.deliveryId === said.deliveryId) || last;
  return { shown: { taskId: task.taskId, title: task.title, at, result, tookMs: rightAt && begun ? Date.parse(rightAt) - Date.parse(begun) : null }, pageHash: task.pageHash,
    people: !said && !task.closedAt ? null : { did: { actorId: done.by, sessionId: done.sessionId }, checked: said ? { actorId: said.by } : null } };
}
const middle = (values: number[]): number | null => { const all = values.toSorted((a, b) => a - b), half = Math.floor(all.length / 2); return !all.length ? null : all.length % 2 ? all[half]! : Math.round((all[half - 1]! + all[half]!) / 2); };

/** `newest`: the latest first. Work handed in after its page was changed may still have been done by the one before, so what counts is which one it was given. Null: there is no page to go by. */
function standing(done: number, newest: readonly Judged[], pageHash: string | undefined): KindOfWork["standing"] {
  if (done < FEW) return "exploring";
  if (pageHash === undefined) return null;
  const same = newest.filter(one => one.pageHash === pageHash && one.shown.result !== "unjudged").slice(0, IN_A_ROW);
  return same.length === IN_A_ROW && same.every(one => one.shown.result === "right") ? "steady" : "trying";
}

export async function kindsOfWork(deps: KindsOfWorkDeps, projectId: string): Promise<KindsOfWork> {
  const { items: pages, unread } = await deps.pages(projectId);
  // A team this version cannot read is refused here in its own words: "of no squad" would be a different answer.
  const team = await deps.read(projectId, async reader => (await reader.team?.current())?.spec ?? null);
  const facts = await deps.facts(projectId, LOOKED_AT), page = new Map(pages.map(one => [one.name, one]));
  const kinds = [...new Set([...facts.tasks.map(task => task.method), ...page.keys()])].filter(name => name !== IMPROVEMENT);
  const judged = new Map(kinds.map(name => [name, facts.tasks.filter(task => task.method === name).map(judge)]));
  const shown = [...judged.values()].flatMap(all => all.slice(0, SHOWN));
  const places = team?.squads?.length ? await deps.places(projectId, shown.map(one => one.shown.taskId)) : new Map<string, TaskPlace>();
  const sessions = [...new Set([...judged.values()].flatMap(all => all.flatMap(one => one.people?.did.sessionId ?? [])))], hidden = new Set(await deps.ownSessionsOfOthers(projectId, sessions));
  const items = kinds.map((name): KindOfWork => {
    const newest = judged.get(name)!, latest = newest.slice(0, SHOWN), done = facts.done.get(name) ?? 0;
    const have = new Set(latest.map(one => { const place = places.get(one.shown.taskId); return team && place && squadOfPlace(team, place)?.squad.name; }));
    const people = newest.find(one => one.people)?.people ?? null;
    return { name, title: page.get(name)?.title ?? name, pageChangedAt: page.get(name)?.changedAt ?? null, squads: (team?.squads ?? []).filter(squad => have.has(squad.name)).map(squad => ({ name: squad.name, title: squad.title ?? null })),
      people: people && { did: { ...people.did, sessionId: people.did.sessionId !== null && hidden.has(people.did.sessionId) ? null : people.did.sessionId }, checked: people.checked },
      done, recent: latest.map(one => one.shown).reverse(), usualMs: middle(latest.flatMap(one => one.shown.tookMs ?? [])), standing: standing(done, newest, page.get(name)?.contentHash) };
  });
  const last = (kind: KindOfWork) => kind.recent.at(-1)?.at ?? "";
  return { asOf: facts.asOf, items: items.sort((a, b) => last(b).localeCompare(last(a)) || a.name.localeCompare(b.name)), unsorted: facts.unsorted, ...(unread && { pagesUnread: unread }) };
}
