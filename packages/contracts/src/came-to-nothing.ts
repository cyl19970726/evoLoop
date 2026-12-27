/**
 * What came of the work on a Task that is not done yet: somebody sent it back, or it came to nothing by itself. The phase `rework` has both. The goal
 * map and the client's list both ask here, so that no two pages say two things of one Task (docs/architecture/goal-map.md).
 */
import type { LeaderWorkTask } from "./work-index.js";

type Row = Pick<LeaderWorkTask, "sentBack" | "phase" | "latestRun" | "delivery" | "assignment" | "personalHandoff" | "sessionLine">;
/** Somebody who tried it, or really used it, sent it back, and nothing was handed over since. Rework that nothing else explains is that too: so is all of it where the service does not say. */
export const wasSentBack = (row: Row): boolean => row.sentBack === true || row.phase === "rework" && cameToNothing(row) === null;

/**
 * Why nobody is making it though it was begun: `broke`, the last Run broke off or was stopped; `check`, what was handed over failed its check. Null:
 * neither, or the service is from before `sentBack`. Whether somebody sent it back is asked apart: making it again may come to nothing as well.
 */
export function cameToNothing(row: Row): "broke" | "check" | null {
  if (row.sentBack === undefined || row.sentBack === null) return null;
  const run = row.latestRun, ended = run?.state === "failed" || run?.state === "interrupted";
  if (row.phase === "rework") return ended && !run?.stopped ? "broke" : row.delivery?.technicalResult === "failed" ? "check" : null;
  // Stopped on request it is no rework to the service. In a line, or in a person's hands, making it again is on its way.
  const onItsWay = row.sessionLine?.state === "queued" || row.sessionLine?.state === "starting" || !!row.personalHandoff && ["assigned", "accepted"].includes(row.personalHandoff.state);
  if (!ended || !run?.stopped || onItsWay) return null;
  // With nobody it is to be given out first, unless it was sent back: that it stays.
  const theirs = row.assignment?.state === "accepted" && row.assignment.targetKind === "owned";
  return row.phase === "ready" && (theirs || row.sentBack) || row.phase === "unassigned" && row.sentBack ? "broke" : null;
}
