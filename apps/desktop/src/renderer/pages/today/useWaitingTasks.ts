/** The Tasks listed as waiting, the same for 今天 and for the number beside it (order.ts, `settledTasks`). */
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { Snapshot } from "../../../shared/bridge";
import type { GoalMap, GoalMapTask } from "../../../shared/goal-map";
import { useSpace } from "../../data/hooks";
import { settledTasks } from "./order";

/** By person and project, the ids last listed. The sidebar is always there, so this keeps up while other pages are open. */
const listed = new Map<string, readonly string[]>();

export function useWaitingTasks(decisions: Snapshot<DecisionsForMe>, map: Snapshot<GoalMap>): GoalMapTask[] | null {
  const { id, actorId } = useSpace(), key = `${actorId} ${id}`, tasks = settledTasks(listed.get(key), decisions, map);
  // Worked out again from its own answer it gives the same, so drawing twice changes nothing.
  if (tasks) listed.set(key, tasks.map(task => task.id));
  return tasks;
}
