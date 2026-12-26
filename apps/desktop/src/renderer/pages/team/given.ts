/** The Tasks that were one agent's: the goal map, and the Sessions they were given to (shared/person.ts). */
import { sessionsOf, weekSince } from "../../../shared/person";
import { useResource, useResourceIf } from "../../data/hooks";
import { notThere, useTrust } from "../trust";

export function useGiven(id: string, now: number) {
  const members = useResource("team").data?.members, member = members?.find(each => each.id === id), own = !!member && member.id !== member.roleId;
  const seat = useResourceIf("seat", own ? id : null), read = useResource("goalMap");
  const missed = [useTrust(seat) === "old" && own && !seat.data, useTrust(read) === "old" && !read.data && !notThere(read)].some(Boolean);
  return { member, read, map: read.data, sessions: member ? sessionsOf(member, seat.data, members!, weekSince(now)) : null, /** Something of it could not be read, and there is no older copy either. */ missed };
}
