/** The goal map with what only the team tells: who stands still in what came to nothing. Every page that says where a Task is takes it from here, so all say the same. */
import { useEffect, useMemo, useState } from "react";
import { everyMinute } from "../../../shared/day";
import type { GoalMap } from "../../../shared/goal-map";
import { withStops } from "../../../shared/steps";
import { useStops } from "../today/useStops";

export function useStands(map: GoalMap | null): GoalMap | null {
  const { stops } = useStops(), [now, setNow] = useState(Date.now);
  useEffect(() => everyMinute(setNow), []);
  // The stops are worked out anew each time: only what is taken from them counts, so that nothing is drawn again for the same.
  const key = JSON.stringify(stops.flatMap(({ taskId, cause }) => taskId ? [{ taskId, cause }] : []));
  return useMemo(() => map && withStops(map, JSON.parse(key) as Array<{ taskId: string; cause: string | null }>, now), [map, key, now]);
}
