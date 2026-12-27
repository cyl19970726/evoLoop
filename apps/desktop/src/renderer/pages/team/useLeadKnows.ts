/** Of which stops there is something to be seen with the lead (`leadKnows`). Only for those there is a way to them: without it there would be nothing about it there. */
import type { TeamMember } from "../../../shared/team";
import { leadKnows } from "../../../shared/told";
import { useResources } from "../../data/hooks";
import type { Stop } from "../today/useStops";
import { useSigners } from "./useSigners";

export function useLeadKnows(stops: readonly Stop[], lead: TeamMember | undefined, members: readonly TeamMember[]): (stop: Stop) => boolean {
  const ids = [...new Set(stops.flatMap(({ taskId }) => taskId ? [taskId] : []))], told = useResources("taskTold", ids), written = useResources("taskFollowUp", ids), { signs } = useSigners(members);
  return ({ taskId, since }) => !!lead && !!taskId && leadKnows(since, told.get(taskId)?.data, written.get(taskId)?.data?.followUp, lead, signs);
}
