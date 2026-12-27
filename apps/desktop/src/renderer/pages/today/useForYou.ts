/** How many things wait for the person on 今天: the number beside it in the sidebar, and the way to it from 团队. Null: it cannot be told. */
import { useResource } from "../../data/hooks";
import { useTrust } from "../trust";
import { todayCount } from "./order";
import { useStops } from "./useStops";
import { useWaitingTasks } from "./useWaitingTasks";

export function useForYou(): number | null {
  const decisions = useResource("decisions"), map = useResource("goalMap"), { stops } = useStops();
  // A stop the person can end waits for them like a question does.
  return todayCount(decisions.data, useWaitingTasks(decisions, map), map, { decisions: useTrust(decisions) === "old", map: useTrust(map) === "old" }, stops.filter(stop => stop.state === "ready" && stop.member.chat).length);
}
