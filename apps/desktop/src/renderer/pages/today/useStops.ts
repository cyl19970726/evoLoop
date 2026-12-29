/**
 * The agents that are stopped and what can be done about each. The team says who; why, and whether the person here can set it going, is read
 * for each one. Used by 今天 and by the number beside it.
 */
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import type { TeamMember } from "../../../shared/team";
import { useResource, useResources } from "../../data/hooks";
import { stopCause } from "../agent/rows";
import { serviceWords } from "../agent/words";
import { sinceStop, stateOfStop, type StopState } from "../../../shared/waiting";
export { sinceStop };

/** `state` null: the reason is not read yet, or could not be. `cause`: what stopped it in a few words, when it is known. */
export interface Stop { member: TeamMember; sessionId: string; state: StopState | null; why: string | null; cause: string | null; /** When it came to stand; null: not known. */ since: string | null; /** The Task it stopped in. Null: none. Undefined: not read yet, or it could not be. */ taskId: string | null | undefined; /** One stop: an agent stopped again is another one. */ id: string }

/** A Session of one's own that the one here stopped. Only while it reads as stuck: an earlier reading of its stop says nothing once it goes on. */
export const stoppedByYou = (activity: ProjectSessionState, read: Parameters<typeof sinceStop>[0]): boolean => activity === "blocked" && stateOfStop(sinceStop(read), true) === "words";

/** `stops` fills as the reasons are read. `own`: stopped by the one here, who only has to say something; those are no stops to end. */
export function useStops() {
  const team = useResource("team").data, mayRelease = useResource("me").data?.mayRelease;
  const blocked = team?.members.flatMap(member => member.state === "blocked" && member.sessionId ? [{ member, sessionId: member.sessionId }] : []) ?? [];
  const reads = useResources("recovery", blocked.map(({ sessionId }) => sessionId));
  const stops = blocked.flatMap(({ member, sessionId }): Stop[] => {
    const read = reads.get(sessionId), known = sinceStop(read);
    // Read now, and nothing holds it any more.
    if (known?.gate && known.gate.phase !== "blocked") return [];
    const hold = known?.hold ?? null;
    return [{ member, sessionId, id: `stop:${sessionId}:${read?.data?.gate?.causeId ?? ""}`, why: hold && serviceWords(hold.code, hold.reason) || null, cause: stopCause(known), since: known?.gate?.blockedSince ?? null, taskId: known?.causeTaskId,
      state: stateOfStop(known, mayRelease) }];
  });
  const own = new Set(stops.filter(stop => stop.state === "words").map(stop => stop.sessionId));
  /** Read to be over: the team says the agent is going on, or its reason read just now no longer holds it. */
  const released = (sessionId: string): boolean => {
    const state = team?.members.find(member => member.sessionId === sessionId)?.state, read = reads.get(sessionId);
    return state === "working" || state === "idle" || state === "starting" || read?.freshness === "current" && !!read.data?.gate && read.data.gate.phase !== "blocked";
  };
  return { stops: stops.filter(stop => !own.has(stop.sessionId)), own, released };
}
