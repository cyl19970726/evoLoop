/**
 * One's own sessions in a list, said the same way wherever they are listed. One may read as stuck only for want of the words of who stopped it: what
 * one stopped oneself rests, and one that stopped and comes back by itself is on its way.
 */
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { ResourceTypes } from "../../shared/resources";
import { comingBack, sinceStop } from "../../shared/waiting";
import { useResources } from "../data/hooks";
import { stoppedByYou } from "../pages/today/useStops";
import { comingOn, ownState, sessionStates } from "./state";

/** The service says it is coming back by itself, as the head of its page says it. Not read is not "will not". */
export const returns = (known: ResourceTypes["recovery"] | null): boolean => !!known && comingBack(known.gate?.phase, known.gate?.phase === "blocked", known.hold?.recovers);

export function useOwnState(items: readonly OwnSession[]): typeof ownState {
  const reads = useResources("recovery", items.filter(item => item.state === "open" && item.activity === "blocked").map(item => item.sessionId));
  return (item, asks, offline, day, replied) => {
    const read = reads.get(item.sessionId);
    const said = ownState(stoppedByYou(item.activity, read) ? { ...item, activity: "idle" } : item, asks, offline, day, replied);
    return item.activity === "blocked" && !offline && said.side === sessionStates.blocked.word && returns(sinceStop(read)) ? { dot: comingOn.dot, side: comingOn.word } : said;
  };
}
