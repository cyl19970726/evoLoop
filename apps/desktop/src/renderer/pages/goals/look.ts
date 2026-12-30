/** The colours of the places on the canvas. Full green is only for what was really used. */
import { placeNames, type GoalMapTask, type Pile, type TaskPlace } from "../../../shared/goal-map";
import { undoneWords } from "../../../shared/steps";

/** A square, or the small mark before a name. */
export const mark: Record<Pile, string> = {
  stale: "border-foreground",
  used: "bg-(--role-green) border-(--role-green)", handed_over: "goal-handed border-(--role-green)", doing: "bg-running border-running", waiting_you: "bg-warning border-warning",
  waiting_other: "bg-muted-foreground border-muted-foreground", rework: "bg-destructive border-destructive", not_started: "border-muted-foreground", cancelled: "bg-line-strong border-line-strong",
};
export const ink: Record<Pile, string> = {
  stale: "text-foreground",
  used: "text-(--role-green)", handed_over: "text-(--role-green)", doing: "text-running", waiting_you: "text-warning", waiting_other: "text-text-secondary", rework: "text-destructive", not_started: "text-text-secondary", cancelled: "text-text-secondary",
};
/** The round mark, where one thing is meant: somebody else's turn is a ring, not yellow, which is the person's alone. */
export const roundMark: Record<Pile, string> = { ...mark, waiting_other: "border-muted-foreground" };
/** What is done with is grey: the lines to look at are the others. */
export const stroke: Record<Pile, string> = {
  stale: "var(--text)",
  used: "var(--idle)", handed_over: "var(--idle)", doing: "var(--running)", waiting_you: "var(--warning)", waiting_other: "var(--text-muted)", rework: "var(--danger)", not_started: "var(--text-muted)", cancelled: "var(--idle)",
};
export const legend: ReadonlyArray<readonly [Pile, string]> = [["used", "真用过"], ["handed_over", "交了"], ["doing", "在做"], ["waiting_you", "等你"], ["waiting_other", "等别人"], ["rework", "返工"], ["stale", "放着没动"], ["not_started", "没开始"], ["cancelled", "取消"]];
/**
 * Where one Task stands, in words. Of those handed over some still wait for somebody to use them, and some were closed without a record of it.
 * Where it is the person who is to use it now, that is what is said, everywhere. What nobody is making, with nobody having sent it back, is no 返工.
 * What was sent back and is not handed over again is 返工, whether somebody makes it again or nobody does; where it waits for somebody, that is said.
 */
export const placeOf = (task: Pick<GoalMapTask, "place" | "closed" | "forYou" | "again" | "back" | "stopped" | "waitingOn">): string =>
  task.back && (task.place === "doing" || task.place === "rework" || task.place === "not_started") ? placeNames.rework : task.again ? task.stopped ?? undoneWords(task.again, task.waitingOn) : task.place !== "handed_over" ? placeNames[task.place] : task.closed ? "关了，没有真用记录" : task.forYou ? "等你去用" : placeNames.handed_over;
/**
 * Whose colours it is in: nobody is making it, so it is grey as what was not started; red where somebody stands still in it, as the list of the team has
 * them. Never red for how long: whether it is to be left alone until a time is told in 协作 only. It is counted among those of its own place all
 * the same.
 */
export const colourOf = (task: Pick<GoalMapTask, "place" | "again" | "stopped">): TaskPlace => task.stopped ? "rework" : task.again ? "not_started" : task.place;
/** As `colourOf`, on the canvas of 目标与任务: what was left alone is in the colour of that pile, whatever its words say. */
export const pileColourOf = (task: Pick<GoalMapTask, "place" | "again" | "stopped" | "stale">): Pile => task.stale ? "stale" : colourOf(task);
/** How long, as said after where it stands. A handed-over Task's time is since it was handed over, not since it became the person's turn. */
export const waited = (task: Pick<GoalMapTask, "place" | "forYou">, long: string): string => `${task.place === "handed_over" && task.forYou ? "交了" : "已"} ${long}`;
/** Not all Tasks were read: what was counted is the least there are. */
export const counted = (count: number, truncated: boolean): string => `${truncated ? "至少 " : ""}${count} 件`;
/** Of the goal, for those that have none. */
export const noGoal = "没归目标", noStage = "没归阶段";
