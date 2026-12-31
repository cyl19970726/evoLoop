/** What the strip on the box says of the helpers a Session opened (board 145, 派了帮手). Claude Code's are not read, and none of this is said of it. */
import type { OwnSessionHelper } from "@evoloop/contracts/own-sessions";
import type { WorkspaceEntry, WorkspaceMessage, WorkspaceTurn } from "@evoloop/contracts/session-timeline";

/** The service has a Session go on by itself so many times in a row, then it waits for the owner. */
const goesOn = 5;
/** How long it is said to be going on before it is heard to: the service says its words half a second after the last helper is over. */
export const pickUpMs = 15_000;

/** A message the service wrote so that it goes on: nobody said it. */
export const byService = (entry: WorkspaceEntry): entry is WorkspaceMessage & { said: "helpers_done" } => entry.kind === "message" && entry.role === "input" && entry.said === "helpers_done";
/** The last words that went in were the service's: what it is at now, it does with what its helpers answered. */
export function goingOn(entries: readonly WorkspaceEntry[]): boolean {
  const last = entries.findLast(entry => entry.kind === "message" && entry.role === "input" && entry.outcome !== "cancelled");
  return !!last && byService(last);
}
/** How often it went on by itself since a person said something. */
function wentOn(entries: readonly WorkspaceEntry[]): number {
  let count = 0;
  for (let at = entries.length - 1; at >= 0; at--) {
    const entry = entries[at]!;
    if (entry.kind !== "message" || entry.role !== "input" || entry.outcome === "cancelled") continue;
    if (!byService(entry)) break;
    count++;
  }
  return count;
}
export const handedIn = (list: readonly OwnSessionHelper[]): number => list.filter(one => one.state === "done").length;
/** What is said once they are over: that all handed in only where every one of them is known to have. */
export const overWords = (list: readonly OwnSessionHelper[] | undefined): string => list?.length && handedIn(list) === list.length ? "帮手都交了" : "帮手都停下来了";

/**
 * All of them are over after its Turn was, so it has not had what they answered. `coming`: the service is about to have it go on. `yours`: it has
 * done so as often as it does, and waits. `until`: when `coming` is no longer said, if nothing was heard by then. Null: there is nothing to say,
 * also when one was stopped, which is somebody's wish for no more.
 */
export function afterHelpers(list: readonly OwnSessionHelper[], turn: WorkspaceTurn | null, entries: readonly WorkspaceEntry[], now: number): { is: "coming"; until: number } | { is: "yours" } | null {
  if (!list.length || list.some(one => one.state === "working" || one.state === "stopped")) return null;
  if (!turn || turn.state !== "completed" || turn.failure || !turn.completedAt) return null;
  const last = Math.max(...list.map(one => one.endedAt ? Date.parse(one.endedAt) : 0));
  if (!(last > Date.parse(turn.completedAt))) return null;
  if (wentOn(entries) >= goesOn) return { is: "yours" };
  return now < last + pickUpMs ? { is: "coming", until: last + pickUpMs } : null;
}
