/** The goal map with what only the team and the list of open work tell: who stands still in what nobody is making, how the lead and an identity without a name are called, and what was sent back. Every page that says where a Task is takes it from here, so all say the same. */
import { useEffect, useMemo, useState } from "react";
import { everyMinute } from "../../../shared/day";
import { type GoalMap, toRedo, withBack } from "../../../shared/goal-map";
import { withPiles } from "../../../shared/piles";
import { withStands } from "../../../shared/steps";
import { signedWaits, withWaits } from "../../../shared/team";
import { useResource, useResources } from "../../data/hooks";
import { seenTo } from "../../../shared/team-day";
import { useStops } from "../today/useStops";

export function useStands(map: GoalMap | null): GoalMap | null {
  const { stops } = useStops(), members = useResource("team").data?.members, lead = members?.find(member => member.lead)?.name ?? null, work = useResource("openWork").data, file = useResource("teamFile").data;
  // The stops are worked out anew each time: only what is taken from them counts, so that nothing is drawn again for the same.
  const key = JSON.stringify(stops.flatMap(({ taskId, cause }) => taskId ? [{ taskId, cause }] : []));
  const sent = JSON.stringify(toRedo(work?.tasks ?? []));
  const who = JSON.stringify(map ? signedWaits(map, members ?? [], file) : []);
  const stands = useMemo(() => map && withBack(withStands(withWaits(map, JSON.parse(who) as Array<[string, string]>), JSON.parse(key) as Array<{ taskId: string; cause: string | null }>, lead), JSON.parse(sent) as string[]), [map, key, lead, sent, who]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => everyMinute(setNow), []);
  // What was written is read only for those that would be left alone without it.
  const wanted = useMemo(() => stands ? withPiles(stands, work?.tasks ?? [], new Map(), now).tasks.flatMap(task => task.stale ? [task.id] : []).slice(0, readAtOnce) : [], [stands, work, now]);
  const follows = useResources("taskFollowUp", wanted);
  const later = JSON.stringify(wanted.flatMap(id => { const again = seenTo(follows.get(id)?.data?.followUp, stands?.tasks.find(task => task.id === id)?.since ?? null)?.again; return again ? [[id, again] as const] : []; }));
  return useMemo(() => stands && withPiles(stands, work?.tasks ?? [], new Map(JSON.parse(later) as Array<[string, string]>), now), [stands, work, later, now]);
}
/** Of the longest lists a page has, these many records are read; past them a Task is left alone whatever was written. */
const readAtOnce = 40;
