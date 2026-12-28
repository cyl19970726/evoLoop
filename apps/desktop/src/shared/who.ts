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
  /** What the team file has of identities: those written there with who of the team signs with each (`signedBy`), and everyone of the team that has
   *  one, by `TeamMember.id`. Null: it is still being read. */
  onFile: { identities: ReadonlyMap<string, ReadonlySet<string>>; members: ReadonlySet<string> } | null;
  owned: ReadonlyArray<{ sessionId: string; title: string }> | null | undefined;
}

export const youAre = (actorId: string): Who => ({ id: actorId, name: "你", it: "你" });
/** How a Session of one's own is called, wherever which of them it is has not to be said. */
export const yourSession = "你的会话";
export const agentIs = (member: TeamMember): Who => ({ id: member.id, name: member.name, it: "它" });

/**
 * Which of the team the map means by the identity it gives. Written down, it is that one and no other, whatever they are called; else it is the one of
 * that name among those with no identity written, where only one is. Null: nobody of the team.
 */
export function meant({ actorId, members, signs, calledSo, onFile }: Among, identity: string, heard: string | null | undefined): TeamMember | null {
  if (identity === actorId) return null;
  // Still being read: by name, as where there is no identity, so that nothing is said one way and then the other.
  if (!onFile) return calledSo(heard);
  if (onFile.identities.has(identity)) return members.find(each => each.id === signs.get(identity)) ?? null;
  const of = members.filter(each => !onFile.members.has(each.id) && each.name === heard);
  return of.length === 1 ? of[0]! : null;
}

/** Whether the map means one of these (`of`): by the identity where it gives one, else by the name, or the title of the role. */
export function meansOneOf(among: Among, of: readonly TeamMember[], called: string | undefined, identity: string | null | undefined, titleOf: (roleId: string) => string | undefined): boolean {
  if (identity === among.actorId) return false;
  if (identity && among.onFile) {
    // Written for some of the team it is one of those and no other. Which, where several sign with it, is not told.
    const shared = among.onFile.identities.get(identity);
    if (shared?.size) return of.some(each => shared.has(each.id));
    const one = meant(among, identity, called); return of.some(each => each.id === one?.id);
  }
  return called === undefined || of.some(each => called === each.name || called === titleOf(each.roleId));
}

/**
 * `heard`: how the map calls it, for one that is not in the team. `awaited`: the identity the map gives of whom it waits for. With two seats of one role
 * it is not told which of them it is.
 */
export function whoIs(among: Among, id: string | null, heard?: string | null, awaited?: string | null): Who | null {
  const { actorId, members, lead, signs, nameOf, calledSo, owned } = among;
  if (id === LEAD) return lead ? agentIs(lead) : { id, name: "统筹", it: "它" };
  if (!id && awaited) return whoIs(among, awaited, heard, awaited);
  const mine = owned?.find(each => each.sessionId === id);
  if (!id) { const called = calledSo(heard); return heard ? called ? agentIs(called) : { id: heard, name: heard, it: "对方" } : null; }
  if (id === actorId) return youAre(actorId);
  if (mine) return { id, name: yourSession, it: "它", which: mine.title };
  const seats = members.filter(each => each.sessionIds.includes(id)), of = seats.length ? seats : members.filter(each => each.roleId === id);
  if (of.length === 1) return agentIs(of[0]!);
  // Whom the map gives the identity of. Where that is nobody of the team it goes by its name, in a sentence too: not 对方.
  if (!of.length && awaited) {
    if (awaited === actorId) return youAre(actorId);
    const one = meant(among, awaited, heard);
    if (one) return agentIs(one);
    const name = (heard === awaited ? null : heard) ?? nameOf(awaited);
    return { id: awaited, name, it: name ?? "对方" };
  }
  const signed = !of.length && members.find(each => each.id === signs.get(id)) || calledSo(heard);
  if (!of.length && signed) return agentIs(signed);
  // Where the map has no name for somebody it gives what they sign with, which is none.
  const name = (heard === id ? null : heard) ?? (of.length ? null : nameOf(id)) ?? null;
  return { id, name, it: "对方" };
}

/**
 * Whom a try waits for. Null: nobody — none is named, or it is whoever made it, who is not to try their own: where whoever was asked cannot, the map has
 * the maker there.
 */
export function triedBy(among: Among, at: Pick<StandsAt, "by" | "from">, place: Pick<GoalMapTask, "place" | "checkedBy" | "waitingActorId"> | undefined, heard: string | null | undefined): Who | null {
  if (!at.by) return null;
  const to = whoIs(among, at.by === among.actorId && place?.place === "waiting_other" ? null : at.by, heard, heard ? place?.waitingActorId : null);
  const from = whoIs(among, at.from, at.from && place?.checkedBy?.id === at.from ? place.checkedBy.name : null);
  return to && to.id === from?.id ? null : to;
}

/** Which of the team a try is for where its identity is no Session or Role of the list. */
export const memberFor = (among: Among, id: string, awaited: string | null | undefined, heard: string | null | undefined): TeamMember | null =>
  // Written down in the team file it is who signs with it, whatever anybody is called; what several sign with is nobody's by name.
  awaited ? meant(among, awaited, heard) : among.members.find(each => each.id === among.signs.get(id)) ?? among.calledSo(heard ?? (among.onFile?.identities.has(id) ? null : among.nameOf(id)));
