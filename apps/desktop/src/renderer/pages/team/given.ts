/** The Tasks that are one agent's work: the goal map, and the Sessions its seat had (shared/person.ts). */
import { sessionsOf } from "../../../shared/person";
import type { StandsAt } from "../../../shared/steps";
import { useResource, useResourceIf } from "../../data/hooks";
import { useStops, type Stop } from "../today/useStops";
import { notThere, useTrust } from "../trust";

export function useGiven(id: string) {
  const members = useResource("team").data?.members, member = members?.find(each => each.id === id), own = !!member && member.id !== member.roleId;
  const seat = useResourceIf("seat", own ? id : null), map = useResource("goalMap"), old = [useTrust(seat) === "old", useTrust(map) === "old"] as const;
  return { member, map: map.data, sessions: member && own ? sessionsOf(member, seat.data, members!) : null,
    /** The one to say the age of: what it is drawn from is as old as its older half. */ read: old[0] && (!old[1] || (seat.readAt ?? "") < (map.readAt ?? "")) ? seat : map,
    /** Something of it could not be read, and there is no older copy either. Of one without a seat nothing is ever drawn. */
    missed: own && (old[0] && !seat.data || old[1] && !map.data && !notThere(map)) };
}

/** Those it stands still in, by Task. */
export const useStoppedIn = (id: string): ReadonlyMap<string, Stop> => new Map(useStops().stops.flatMap(stop => stop.member.id === id && stop.taskId ? [[stop.taskId, stop] as const] : []));

/**
 * Where each open Task stands, by its row in the list. That tells what the goal map does not: whether somebody sent it back, or it came to nothing by
 * itself. `at` null: not read. `more`: not all of them were.
 */
export function useRows(): { at: ReadonlyMap<string, StandsAt> | null; more: boolean; missed: boolean } {
  const read = useResource("openWork"), old = useTrust(read) === "old";
  return { at: read.data && new Map(read.data.tasks.map(task => [task.id, task.at])), more: !!read.data?.more, missed: old && !read.data };
}
