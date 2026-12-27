/**
 * What came of the work on a Task that is not done yet: somebody sent it back, or it came to nothing by itself. The phase `rework` has both. The goal
 * map and the client's list both ask here, so that no two pages say two things of one Task (docs/architecture/goal-map.md).
 */
import type { LeaderWorkTask } from "./work-index.js";

type Row = Pick<LeaderWorkTask, "sentBack" | "phase" | "taskState" | "latestRun" | "delivery" | "assignment" | "personalHandoff" | "sessionLine" | "ownSessionLeft">;
/** Somebody who tried it, or really used it, sent it back, and nothing was handed over since. Only a service that does not say has its phase taken for that. */
export const wasSentBack = (row: Pick<Row, "sentBack" | "phase">): boolean => row.sentBack ?? row.phase === "rework";

const withPerson = (row: Row): boolean => !!row.personalHandoff && ["assigned", "accepted"].includes(row.personalHandoff.state);
/** It was given to somebody, or stands in the line of a Session. One of an older revision is somebody's too: whether it still holds the phase says. */
export const somebodyHas = (row: Row): boolean => !!row.assignment && row.assignment.state !== "released" || withPerson(row) || !!row.sessionLine;
/** Its turn in the line of a Session comes by itself. One that was held there does not: somebody is to look at it first. */
export const goesOn = (row: Pick<Row, "sessionLine">): boolean => row.sessionLine?.state === "queued" || row.sessionLine?.state === "starting";

/**
 * Why nobody is making it though it was begun: `broke`, the last Run broke off or was stopped; `check`, what was handed over failed its check; `redo`,
 * it is to be made again, and the service does not say why; `nobody`, it is still to be given to somebody; `merged` and `stuck`, a Session of a person's
 * own had it and left it to the lead (`ownSessionLeft`). Null: none of these, or the service is from before `sentBack`. Whether somebody sent it back is
 * asked apart: making it again may come to nothing as well.
 */
export function cameToNothing(row: Row): "broke" | "check" | "redo" | "nobody" | "merged" | "stuck" | null {
  if (row.sentBack === undefined || row.sentBack === null || row.taskState === "todo") return null;
  // It says more than how the last Run or the check ended. Given to somebody since, it is theirs; handed back by a person, it is to be looked at first.
  if (row.ownSessionLeft && !row.sentBack && !somebodyHas(row) && row.personalHandoff?.reviewBy === undefined) return row.ownSessionLeft.why;
  const run = row.latestRun, ended = run?.state === "failed" || run?.state === "interrupted";
  if (row.phase === "rework") return ended && !run?.stopped ? "broke" : row.delivery?.technicalResult === "failed" ? "check" : row.sentBack ? null : "redo";
  if (!["ready", "unassigned", "awaiting_assignment"].includes(row.phase)) return null;
  // Stopped on request it is no rework to the service. A Run writes the Task anew, so who had it may have it of the revision before, or be asked to take
  // it once more: it is still theirs until it is taken back, or given to another. In a line, or in a person's hands, making it again is on its way.
  const theirs = row.assignment?.targetKind === "owned" && row.assignment.state !== "released" && row.assignment.targetId === run?.sessionId;
  if (ended && run?.stopped && theirs && !goesOn(row) && !withPerson(row)) return "broke";
  return row.phase === "unassigned" && !goesOn(row) || row.phase === "ready" && !somebodyHas(row) ? "nobody" : null;
}
