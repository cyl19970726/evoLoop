/** The marks of the day's line and of the last times (canvas board 46). Done is green, as on the board; what was only seen to move is not done, and is never green. */
import type { Look, Ran } from "../../../shared/schedules";

const dots: Record<Look, string> = {
  done: "bg-done", late: "bg-warning", doing: "bg-running", past: "bg-idle", ahead: "border border-figure-rest",
  skipped: "border-2 border-destructive", missed: "border-2 border-destructive", failed: "bg-destructive",
  seen: "border-2 border-done", unsure: "border border-dashed border-figure-rest", waiting: "border border-figure-rest",
};
/** `often`: it comes round more than once a day; its small dots stay grey, as on the board. Not told by how many are drawn today: that changes by the hour. */
export const dotLook = (look: Look, often: boolean): string => look === "done" && !often ? "bg-(--role-green)" : dots[look];

/** Cancelled, waiting and missed are hollow, so that they are not taken for done. */
const squares: Record<Ran, string> = {
  done: "bg-(--role-green)/65", late: "bg-warning", open: "bg-running", cancelled: "border border-line-strong", skipped: "bg-destructive", queued: "border border-dashed border-figure-rest", unknown: "bg-idle",
  failed: "bg-destructive", missed: "border-2 border-destructive", seen: "border-2 border-done",
};
export const squareLook = (ran: Ran): string => `h-4 w-3 flex-none rounded-[2px] ${squares[ran]}`;
