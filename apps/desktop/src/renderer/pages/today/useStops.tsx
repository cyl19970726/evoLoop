/**
 * The agents that are stopped and what can be done about each. The team says who; why, and whether the person here can set it going, is read
 * for each one. Used by 今天 and by the number beside it.
 */
import { useCallback, useEffect, useState } from "react";
import type { ResourceTypes } from "../../../shared/resources";
import type { TeamMember } from "../../../shared/team";
import { useResource } from "../../data/hooks";
import { stopState, type StopState } from "../agent/stop";

/** `state` null: the reason is not read yet, or could not be. */
export interface Stop { member: TeamMember; sessionId: string; state: StopState | null; why: string | null }

type Recovery = ResourceTypes["recovery"];
function Reader({ id, onRead }: { id: string; onRead: (id: string, read: Recovery) => void }) {
  const { data } = useResource("recovery", id);
  useEffect(() => { if (data) onRead(id, data); }, [id, data, onRead]);
  return null;
}

/** Put `readers` on the page; `stops` fills as they answer. */
export function useStops() {
  const team = useResource("team").data, mayRelease = useResource("me").data?.mayRelease;
  const [reads, setReads] = useState<ReadonlyMap<string, Recovery>>(new Map());
  const onRead = useCallback((id: string, read: Recovery) => setReads(before => before.get(id) === read ? before : new Map(before).set(id, read)), []);
  const blocked = team?.members.flatMap(member => member.state === "blocked" && member.sessionId ? [{ member, sessionId: member.sessionId }] : []) ?? [];
  const stops = blocked.flatMap(({ member, sessionId }): Stop[] => {
    const read = reads.get(sessionId);
    // Read after the team's word, and nothing holds it any more.
    if (read?.gate && read.gate.phase !== "blocked") return [];
    const hold = read?.hold ?? null;
    return [{ member, sessionId, why: hold?.reason ?? null,
      state: !read || read.unread ? null : stopState(hold?.code ?? null, read.gate?.causeState ?? null, mayRelease, hold?.canRelease) }];
  });
  return { stops, readers: blocked.map(({ sessionId }) => <Reader key={sessionId} id={sessionId} onRead={onRead} />) };
}
