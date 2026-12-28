/** Whose model a member runs on, as it stands under its name everywhere in 团队: the one it asks, or for now another one that answers in its place. */
import { standIn } from "../../../shared/subscriptions";
import { vendorOf, type TeamMember } from "../../../shared/team";
import { useResource } from "../../data/hooks";

export function useVendor(now: number): (member: Pick<TeamMember, "sessionId" | "runtime">) => string | null {
  const read = useResource("subscriptions").data;
  return ({ sessionId, runtime }) => { const other = standIn(read, sessionId, now); return other ? `临时用 ${other}` : runtime ? vendorOf(runtime) : null; };
}
