/** The goal map with what only the team and the list of open work tell: who stands still in what nobody is making, how the lead and an identity without a name are called, and what was sent back. Every page that says where a Task is takes it from here, so all say the same. */
import { useMemo } from "react";
import { type GoalMap, toRedo, withBack } from "../../../shared/goal-map";
import { withStands } from "../../../shared/steps";
import { signedWaits, withWaits } from "../../../shared/team";
import { useResource } from "../../data/hooks";
import { useStops } from "../today/useStops";

export function useStands(map: GoalMap | null): GoalMap | null {
  const { stops } = useStops(), members = useResource("team").data?.members, lead = members?.find(member => member.lead)?.name ?? null, work = useResource("openWork").data, file = useResource("teamFile").data;
  // The stops are worked out anew each time: only what is taken from them counts, so that nothing is drawn again for the same.
  const key = JSON.stringify(stops.flatMap(({ taskId, cause }) => taskId ? [{ taskId, cause }] : []));
  const sent = JSON.stringify(toRedo(work?.tasks ?? []));
  const who = JSON.stringify(map ? signedWaits(map, members ?? [], file) : []);
  return useMemo(() => map && withBack(withStands(withWaits(map, JSON.parse(who) as Array<[string, string]>), JSON.parse(key) as Array<{ taskId: string; cause: string | null }>, lead), JSON.parse(sent) as string[]), [map, key, lead, sent, who]);
}
