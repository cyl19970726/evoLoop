/** Whether there is something about a stop to be seen with the lead: what the service told them of its Task is in their chat. */
import type { TeamMember } from "./team";

/** The service's notices about one Task that are in somebody's conversation: in which Session, and when what they tell of happened. Newest first. */
export interface Told { told: Array<{ sessionId: string; at: string }> }

/** That a Run ended, and that the Session was closed for it, are written down at once, by two clocks. */
const atOnceMs = 5_000;
/** `since`: when it stopped. What was told before is about something else; not known since when, nothing is known of it. That the lead wrote on the Task is
 *  not asked: it is in no chat, and its first sentence stands where the stop is told (`seenTo`). */
export const leadKnows = (since: string | null, told: Told | null | undefined, lead: Pick<TeamMember, "sessionIds">): boolean =>
  !!since && !!told?.told.some(({ sessionId, at }) => lead.sessionIds.includes(sessionId) && Date.parse(at) >= Date.parse(since) - atOnceMs);
