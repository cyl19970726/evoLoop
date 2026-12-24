/**
 * The agents that are stopped and what can be done about each. The team says who; why, and whether the person here can set it going, is read
 * for each one. Used by 今天 and by the number beside it.
 */
import { useCallback, useEffect, useState } from "react";
import type { Snapshot } from "../../../shared/bridge";
import type { ResourceTypes } from "../../../shared/resources";
import type { TeamMember } from "../../../shared/team";
import { useResource } from "../../data/hooks";
import { stopTitle } from "../agent/rows";
import { serviceWords } from "../agent/words";
import { stopState, type StopState } from "../agent/stop";

/** `state` null: the reason is not read yet, or could not be. `cause`: what stopped it in a few words, when it is known. */
export interface Stop { member: TeamMember; sessionId: string; state: StopState | null; why: string | null; cause: string | null; /** One stop: an agent stopped again is another one. */ id: string }

type Recovery = Snapshot<ResourceTypes["recovery"]>;
function Reader({ id, onRead }: { id: string; onRead: (id: string, read: Recovery) => void }) {
  const read = useResource("recovery", id);
  useEffect(() => { if (read.data) onRead(id, read); }, [id, read, onRead]);
  return null;
}

/**
 * What a reading says of a stop the team speaks of. An older one that does not say "stopped" is from before it, and says nothing: released,
 * stopped again and not read since looks like that.
 */
export const sinceStop = (read: Recovery | undefined): ResourceTypes["recovery"] | null =>
  read?.data && (read.freshness === "current" || read.data.gate?.phase === "blocked") ? read.data : null;

/** Put `readers` on the page; `stops` fills as they answer. */
export function useStops() {
  const team = useResource("team").data, mayRelease = useResource("me").data?.mayRelease;
  const [reads, setReads] = useState<ReadonlyMap<string, Recovery>>(new Map());
  const onRead = useCallback((id: string, read: Recovery) => setReads(before => before.get(id) === read ? before : new Map(before).set(id, read)), []);
  const blocked = team?.members.flatMap(member => member.state === "blocked" && member.sessionId ? [{ member, sessionId: member.sessionId }] : []) ?? [];
  const stops = blocked.flatMap(({ member, sessionId }): Stop[] => {
    const read = reads.get(sessionId), known = sinceStop(read);
    // Read now, and nothing holds it any more.
    if (known?.gate && known.gate.phase !== "blocked") return [];
    const hold = known?.hold ?? null;
    return [{ member, sessionId, id: `stop:${sessionId}:${read?.data?.gate?.causeId ?? ""}`, why: hold && serviceWords(hold.code, hold.reason) || null, cause: stopTitle(known?.gate?.failureCategory),
      // Who may not speak to it is told nothing of what holds it, only who can set it going.
      state: !known || known.unread ? null : !hold && mayRelease === false && known.gate?.causeState !== "unknown" ? "unpermitted" : stopState(hold?.code ?? null, known.gate?.causeState ?? null, mayRelease, hold?.canRelease) }];
  });
  /** Read to be over: the team says the agent is going on, or its reason read just now no longer holds it. */
  const released = (sessionId: string): boolean => {
    const state = team?.members.find(member => member.sessionId === sessionId)?.state, read = reads.get(sessionId);
    return state === "working" || state === "idle" || state === "starting" || read?.freshness === "current" && !!read.data?.gate && read.data.gate.phase !== "blocked";
  };
  return { stops, released, readers: blocked.map(({ sessionId }) => <Reader key={sessionId} id={sessionId} onRead={onRead} />) };
}
