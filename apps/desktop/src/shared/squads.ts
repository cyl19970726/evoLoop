/** Who belongs together, and what goes on between them (canvas board 42). Of a squad only what is counted somewhere is told: whom it speaks to, how much it is at. */
import { seatsOf, signers, squadOf, type Heard, type TeamFile } from "./heard";
import { toTakeUp, type Item } from "./steps";
import type { TeamMember } from "./team";

/** `id`: `TeamMember.id`. Null: written down, and not in the list. */
export interface Named { id: string | null; name: string }
export interface SquadShown { name: string; title: string; /** Null: nobody leads it, and it is with the lead of all. */ lead: Named | null; /** Without the one who leads it. */ people: Named[] }
/** `top`: the one all report to, then those in no squad, in the order of the list. */
export interface Organised { top: string[]; squads: SquadShown[] }

export function organised(members: readonly TeamMember[], file: TeamFile): Organised {
  const seats = seatsOf(members, file), of = squadOf(members, file), named = (name: string): Named => { const seat = seats.get(name); return seat ? { id: seat.id, name: seat.name } : { id: null, name }; };
  const above = (name: string) => seats.get(name)?.lead === true;
  return {
    top: [...members.filter(member => member.lead), ...members.filter(member => !member.lead && !of.has(member.id))].map(member => member.id),
    squads: file.squads.map(({ name, title, lead, members: people }) => ({ name, title, lead: lead === null || above(lead) ? null : named(lead), people: people.filter(one => one !== lead && !above(one)).map(named) })),
  };
}

/** One way of two squads that spoke: by their names in the file. */
export interface Between { from: string; to: string; count: number }
/** `up`: how much each told the lead. */
export function betweenSquads(all: readonly Pick<Heard, "from" | "squad" | "to">[], of: ReadonlyMap<string, string>, lead: string | null): { pairs: Between[]; up: Map<string, number> } {
  const pairs: Between[] = [], up = new Map<string, number>();
  for (const { from: by, squad, to: whom } of all) {
    const from = by === null ? squad : of.get(by), to = whom === null ? undefined : of.get(whom);
    if (!from) continue;
    if (whom !== null && whom === lead) { up.set(from, (up.get(from) ?? 0) + 1); continue; }
    if (!to || from === to) continue;
    const pair = pairs.find(one => one.from === from && one.to === to);
    if (pair) pair.count += 1; else pairs.push({ from, to, count: 1 });
  }
  return { pairs, up };
}

/** The squad of whoever a Task names: by a Session, a role or what they sign with. Null: nobody of a squad, or it cannot be told which squad. */
export function squadsAt(members: readonly TeamMember[], file: TeamFile): (id: string | null) => string | null {
  const of = squadOf(members, file), signs = signers(members, file), seated = seatsOf(members, file);
  // Written down, and with no line in the list: of the squad they are written down in.
  const besides = (id: string): string | null => {
    const written = file.members.filter(one => one.sessionId === id || one.actorId === id); if (written.some(one => seated.has(one.name))) return null;
    const [one, ...more] = new Set(written.map(({ name }) => file.squads.find(squad => squad.lead === name || squad.members.includes(name))?.name ?? null)); return more.length ? null : one ?? null;
  };
  return id => {
    if (!id) return null;
    const seats = members.filter(member => member.sessionIds.includes(id)), found = seats.length ? seats : members.filter(member => member.roleId === id), signed = signs.get(id);
    const [one, ...more] = new Set(found.length ? found.map(member => of.get(member.id) ?? null) : [signed ? of.get(signed) ?? null : besides(id)]);
    return more.length ? null : one ?? null;
  };
}

/** With nobody at it, and to be taken up by whose turn it is. Not what was taken up and only is not handed on, nor what waits for an answer. */
const untaken = (item: Item): boolean => toTakeUp(item) && item.waits !== "hand" && item.waits !== "answer";
/** Of what waits too long, what one squad handed on and another is to take up. */
export const halfway = (long: readonly Item[], at: (id: string | null) => string | null): Array<{ item: Item; from: string; to: string }> => long.flatMap(item => {
  const from = at(item.from), to = at(item.by);
  return !item.yours && untaken(item) && from && to && from !== to ? [{ item, from, to }] : [];
});

/** `going`: Tasks one of them is at; `waiting`: those one of them is to take up; `held`: with one of them, and not being done: in its line, not handed on yet, or waiting for something. */
export interface Load { going: number; waiting: number; held: number }
export function loadOf(items: readonly Item[], at: (id: string | null) => string | null): Map<string, Load> {
  const loads = new Map<string, Load>();
  for (const item of items) {
    if (item.stop) continue;
    // Spoken of when the map was read, it says that somebody is at it; what waits for another Task, or is held, is not being made, and whose turn it is there is not who has it.
    const stays = item.waits === "task" || item.waits === "held", counts = item.going && !stays ? "going" : !item.yours && untaken(item) ? "waiting" : "held", making = item.step === "写清" || item.step === "做";
    // Who asked somebody, or the person, still has what it asked for. Handed over, it is with nobody of them: it waits for the person, or for its day to be used.
    const whose = counts !== "held" ? item.by : making ? item.waits === "answer" ? item.from : stays && item.has || item.by : item.yours || item.waits === "use" ? null : item.by, squad = at(whose);
    if (!squad) continue;
    const load = loads.get(squad) ?? { going: 0, waiting: 0, held: 0 }; load[counts] += 1; loads.set(squad, load);
  }
  return loads;
}
