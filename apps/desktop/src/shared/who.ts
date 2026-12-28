/**
 * Who an identity, a role or a Session is among the team, as 协作 says it; and whom a try waits for, which the page of a Task says by the same, so that
 * the two do not name different people.
 */
import type { GoalMapTask } from "./goal-map";
import { LEAD, type StandsAt } from "./steps";
import type { TeamMember } from "./team";

/** `it` is for an agent: what a person is called by is not known. */
export interface Who { id: string; /** Null: not known who. */ name: string | null; it: string; /** Which one of those that go by that name. */ which?: string }
/** What tells who is meant. `owned`: the Sessions of one's own, where one may have them. */
export interface Among {
  actorId: string; members: readonly TeamMember[]; lead: TeamMember | undefined; /** Which of the team signs with an identity. */ signs: ReadonlyMap<string, string>;
  nameOf: (id: string) => string | null; calledSo: (name: string | null | undefined) => TeamMember | null;
  owned: ReadonlyArray<{ sessionId: string; title: string }> | null | undefined;
}

export const youAre = (actorId: string): Who => ({ id: actorId, name: "你", it: "你" });
/** How a Session of one's own is called, wherever which of them it is has not to be said. */
export const yourSession = "你的会话";
export const agentIs = (member: TeamMember): Who => ({ id: member.id, name: member.name, it: "它" });

/** `heard`: how the map calls it, for one that is not in the team. With two seats of one role it is not told which of them it is. */
export function whoIs({ actorId, members, lead, signs, nameOf, calledSo, owned }: Among, id: string | null, heard?: string | null): Who | null {
  if (id === LEAD) return lead ? agentIs(lead) : { id, name: "统筹", it: "它" };
  const called = calledSo(heard), mine = owned?.find(each => each.sessionId === id);
  if (!id) return heard ? called ? agentIs(called) : { id: heard, name: heard, it: "对方" } : null;
  if (id === actorId) return youAre(actorId);
  if (mine) return { id, name: yourSession, it: "它", which: mine.title };
  const seats = members.filter(each => each.sessionIds.includes(id)), of = seats.length ? seats : members.filter(each => each.roleId === id);
  if (of.length === 1) return agentIs(of[0]!);
  const signed = !of.length && members.find(each => each.id === signs.get(id)) || called;
  if (!of.length && signed) return agentIs(signed);
  // Where the map has no name for somebody it gives what they sign with, which is none.
  const name = (heard === id ? null : heard) ?? (of.length ? null : nameOf(id)) ?? null;
  return { id, name, it: "对方" };
}

/**
 * Whom a try waits for. Null: nobody — none is named, or it is whoever made it, who is not to try their own: where whoever was asked cannot, the map has
 * the maker there.
 */
export function triedBy(among: Among, at: Pick<StandsAt, "by" | "from">, place: Pick<GoalMapTask, "place" | "checkedBy"> | undefined, heard: string | null | undefined): Who | null {
  if (!at.by) return null;
  const to = whoIs(among, at.by === among.actorId && place?.place === "waiting_other" ? null : at.by, heard);
  const from = whoIs(among, at.from, at.from && place?.checkedBy?.id === at.from ? place.checkedBy.name : null);
  return to && to.id === from?.id ? null : to;
}
