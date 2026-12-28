/** The goal map with what only the team and the list of open work tell: who stands still in what nobody is making, how the lead and an identity without a name are called, and what was sent back. Every page that says where a Task is takes it from here, so all say the same. */
import { useEffect, useMemo, useState } from "react";
import { everyMinute } from "../../../shared/day";
import { type GoalMap, toRedo, withBack } from "../../../shared/goal-map";
import { quiet, withPiles } from "../../../shared/piles";
import { withStands } from "../../../shared/steps";
import { signedWaits, withWaits } from "../../../shared/team";
import { useResource, useResources } from "../../data/hooks";
import { seenTo } from "../../../shared/team-day";
import { useAtThem } from "../team/useFlow";
import { useStops } from "../today/useStops";
import { notThere } from "../trust";

export function useStands(map: GoalMap | null): GoalMap | null {
  const { stops } = useStops(), members = useResource("team").data?.members, lead = members?.find(member => member.lead)?.name ?? null, work = useResource("openWork").data, file = useResource("teamFile").data;
  // The stops are worked out anew each time: only what is taken from them counts, so that nothing is drawn again for the same.
  const key = JSON.stringify(stops.flatMap(({ taskId, cause }) => taskId ? [{ taskId, cause }] : []));
  const sent = JSON.stringify(toRedo(work?.tasks ?? []));
  const who = JSON.stringify(map ? signedWaits(map, members ?? [], file) : []);
  const stands = useMemo(() => map && withBack(withStands(withWaits(map, JSON.parse(who) as Array<[string, string]>), JSON.parse(key) as Array<{ taskId: string; cause: string | null }>, lead), JSON.parse(sent) as string[]), [map, key, lead, sent, who]);
  const rows = work?.tasks ?? none, [clock, setClock] = useState(Date.now);
  useEffect(() => everyMinute(setClock), []);
  // The day's Turns are read only where some Task would be left alone were nobody at it.
  const might = useMemo(() => !!stands && quiet(stands, rows, { asked: new Map(), atIt: new Set() }, clock).length > 0, [stands, rows, clock]);
  const { them, now } = useAtThem(clock, might);
  // What was written is read for those that would be left alone without it, so many at a time; one not read yet, or not to be read, stays where it is.
  const left = useMemo(() => stands ? quiet(stands, rows, them, now) : [], [stands, rows, them, now]);
  const [reach, setReach] = useState(readAtOnce), wanted = left.slice(0, reach), follows = useResources("taskFollowUp", wanted);
  const through = wanted.every(id => { const read = follows.get(id); return !!read?.data || !!read?.error; });
  useEffect(() => { if (through && left.length > reach) setReach(reach + readAtOnce); }, [through, left.length, reach]);
  const again = JSON.stringify(wanted.flatMap(id => {
    const read = follows.get(id), since = rows.find(row => row.id === id)?.at?.since ?? null;
    // A service that writes none has nothing written.
    return read?.data ? [[id, seenTo(read.data.followUp, since)?.again ?? null]] : read && notThere(read) ? [[id, null]] : [];
  }));
  return useMemo(() => stands && withPiles(stands, rows, them, new Map(JSON.parse(again) as Array<[string, string | null]>), now), [stands, rows, them, again, now]);
}
/** So many records are asked for at once; the next ones when those have answered. */
const readAtOnce = 40;
const none: never[] = [];
