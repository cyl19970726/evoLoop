/** Whether there is something about a stop to be seen with the lead: the service told them of its Task, or they wrote on it. */
import type { ResourceTypes } from "./resources";
import type { TeamMember } from "./team";
import { seenTo } from "./team-day";

/** The service's notices about one Task that are in somebody's conversation: in which Session, and when what they tell of happened. Newest first. */
export interface Told { told: Array<{ sessionId: string; at: string }> }

/** That a Run ended, and that the Session was closed for it, are written down at once, by two clocks. */
const atOnceMs = 5_000;
/** `since`: when it stopped. What was told or written before is about something else; not known since when, nothing is known of it.
 *  `signs`: which of the team signs with an identity (`signers`), for that is what the service writes down of who wrote. */
export function leadKnows(since: string | null, told: Told | null | undefined, followUp: ResourceTypes["taskFollowUp"]["followUp"] | undefined, lead: Pick<TeamMember, "id" | "roleId" | "sessionIds">, signs: ReadonlyMap<string, string>): boolean {
  if (!since) return false;
  const wrote = seenTo(followUp, since);
  return !!wrote && !wrote.noted && (signs.get(wrote.by) === lead.id || wrote.by === lead.roleId || lead.sessionIds.includes(wrote.by))
    || !!told?.told.some(({ sessionId, at }) => lead.sessionIds.includes(sessionId) && Date.parse(at) >= Date.parse(since) - atOnceMs);
}
