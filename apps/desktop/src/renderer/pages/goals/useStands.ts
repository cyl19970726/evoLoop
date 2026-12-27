/** The goal map with what only the team tells: who stands still in what nobody is making, and how the lead is called. Every page that says where a Task is takes it from here, so all say the same. */
import { useMemo } from "react";
import type { GoalMap } from "../../../shared/goal-map";
import { withStands } from "../../../shared/steps";
import { useResource } from "../../data/hooks";
import { useStops } from "../today/useStops";

export function useStands(map: GoalMap | null): GoalMap | null {
  const { stops } = useStops(), lead = useResource("team").data?.members.find(member => member.lead)?.name ?? null;
  // The stops are worked out anew each time: only what is taken from them counts, so that nothing is drawn again for the same.
  const key = JSON.stringify(stops.flatMap(({ taskId, cause }) => taskId ? [{ taskId, cause }] : []));
  return useMemo(() => map && withStands(map, JSON.parse(key) as Array<{ taskId: string; cause: string | null }>, lead), [map, key, lead]);
}
