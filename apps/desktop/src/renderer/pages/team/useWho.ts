/** Who is meant by whom the service names, read from the team as it stands: for 协作, and for whoever says of one Task what it says. */
import type { GoalMapTask } from "../../../shared/goal-map";
import { isSeatOf, standsAt, type Item } from "../../../shared/steps";
import type { TeamMember } from "../../../shared/team";
import { memberFor, triedBy, type Among, type Who } from "../../../shared/who";
import { useListIf, useResource, useSpace } from "../../data/hooks";
import { named } from "../task/side";
import { useSigners } from "./useSigners";

/** `wanted`: somebody is to be named. Else the team file and one's own Sessions are not asked for. */
export function useWho(listed: readonly TeamMember[], wanted = true) {
  const { actorId } = useSpace(), { signs, alone, onFile, nameOf } = useSigners(listed, wanted);
  const owned = useListIf("ownSessions", useResource("ownOptions").data?.allowed === true && wanted).data;
  // A Session of somebody who only works under the role of another is among those of that other in the list. What is done in it is not theirs.
  const members = !alone.size ? listed : listed.map(member => member.sessionIds.some(id => alone.has(id)) ? { ...member, sessionIds: member.sessionIds.filter(id => !alone.has(id)) } : member), lead = members.find(member => member.lead);
  /** How the map calls who it waits for. Not where that is whose Task it is, in the place of who was asked to try it: they do not stand in for them. */
  const heardOf = (task: GoalMapTask | undefined, { waits, misnamed }: Pick<Item, "waits" | "misnamed">) => task && !task.waitingTaskId && !(waits === "try" && misnamed) ? named(task)?.waitingOn : null;
  /** The identity the map gives of that one, to know it by. */
  const awaitedOf = (task: GoalMapTask | undefined, item: Pick<Item, "waits" | "misnamed">): string | null => heardOf(task, item) ? task?.waitingActorId ?? null : null;
  const signerOf = (id: string | null): TeamMember | undefined => members.find(each => each.id === signs.get(id ?? ""));
  /** With no seat, the Session one is talked to in may be of somebody who only works under the role. */
  const sessionOf = (member: TeamMember | null | undefined): string | null => member?.sessionIds.find(id => id === member.sessionId) ?? member?.sessionIds[0] ?? null;
  /** An agent goes by an identity of its own in what it is asked to try: the team file says whose, and where it does not, by its name it is known again. */
  const calledSo = (name: string | null | undefined): TeamMember | null => { const found = name ? members.filter(each => each.name === name) : []; return found.length === 1 ? found[0]! : null; };
  const among: Among = { actorId, members, lead, signs, onFile, nameOf, calledSo, owned };
  const byOf = (place: GoalMapTask | undefined, at: Pick<Item, "by" | "waits" | "misnamed">): string | null => {
    // Who makes it is known by the Session it is in: the Turns of the day and what waits for it go by that.
    if (at.waits !== "try" || !at.by || at.by === actorId) return at.by;
    const by = alone.get(at.by) ?? at.by;
    return members.some(each => isSeatOf(each, by)) ? by : sessionOf(memberFor(among, by, awaitedOf(place, at), heardOf(place, at))) ?? by;
  };
  const fromOf = (from: string | null): string | null => sessionOf(signerOf(from)) ?? from;
  return { among, signs, alone, nameOf, members, lead, heardOf, awaitedOf, calledSo, byOf, fromOf };
}

/**
 * Of a Task by its own row: whom 协作 says it waits for, to be tried. Null: for nobody. Undefined: it does not wait for a try, or the row is not read.
 */
export function triedOf({ among, byOf, fromOf, heardOf }: ReturnType<typeof useWho>, row: Parameters<typeof standsAt>[0] | null, place: GoalMapTask | null): Who | null | undefined {
  const at = row && standsAt(row);
  if (!at || at.waits !== "try") return undefined;
  return triedBy(among, { by: byOf(place ?? undefined, at), from: fromOf(at.from) }, place ?? undefined, heardOf(place ?? undefined, at));
}
