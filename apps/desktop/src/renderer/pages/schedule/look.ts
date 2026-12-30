/** The marks of the day's line and of the last times (canvas board 46). Done is green, as on the board; what was only seen to move is not done, and is never green. */
import type { Look, Ran } from "../../../shared/schedules";

const dots: Record<Look, string> = {
  done: "bg-done", late: "bg-muted-foreground", doing: "bg-running", cancelled: "border border-line-strong", queued: "border border-dashed border-figure-rest", past: "bg-idle", ahead: "border border-figure-rest",
  skipped: "border-2 border-destructive", missed: "border-2 border-destructive", failed: "bg-destructive",
  seen: "border-2 border-done", unsure: "border border-dashed border-figure-rest", waiting: "border border-figure-rest",
};
/** `often`: it comes round more than once a day; its small dots stay grey, as on the board. Not told by how many are drawn today: that changes by the hour. */
export const dotLook = (look: Look, often: boolean): string => look === "done" && !often ? "bg-(--role-green)" : dots[look];

/** What a dot says when rested on, where the record has no words of its own. */
export const saidOf: Record<Look, string> = {
  done: "办完了", late: "晚了才开，办完了", doing: "开了任务，还没办完", cancelled: "开的任务取消了", queued: "排着，还没开任务", past: "不知道", ahead: "还没到", skipped: "跳过了",
  missed: "该跑，没有记录", failed: "没跑成", seen: "有动静", unsure: "不知道", waiting: "到点了",
};
/** One outside the service runs no Task: what its dots say is said of the program. */
export const saidOutside: Record<Look, string> = { ...saidOf, done: "跑成了", doing: "正在跑", missed: "该跑没跑" };
const wrong: ReadonlySet<Look> = new Set(["skipped", "missed", "failed"]);
export const wentWrong = (look: Look): boolean => wrong.has(look);
/** What stands beside a dot: what went wrong, or the time of the only one of its day. Nothing on a row that comes round often: its dots stand too close, it is read by resting on one. */
export const dotText = (look: Look, { often, named }: { often: boolean; named: boolean }): "said" | "time" | null => often ? null : wrong.has(look) ? "said" : named ? "time" : null;

/** Cancelled, waiting and missed are hollow, so that they are not taken for done. */
const squares: Record<Ran, string> = {
  done: "bg-(--role-green)/65", late: "bg-muted-foreground", open: "bg-running", cancelled: "border border-line-strong", skipped: "bg-destructive", queued: "border border-dashed border-figure-rest", unknown: "bg-idle",
  failed: "bg-destructive", missed: "border-2 border-destructive", seen: "border-2 border-done",
};
export const squareLook = (ran: Ran): string => `h-4 w-3 flex-none rounded-[2px] ${squares[ran]}`;

/**
 * What fits in a list this wide (null: not measured yet). The day along the rows needs about 190 pixels of its own or its hours run into one another:
 * the names, the last times and the next one take the rest. The seven days below need less to stand side by side.
 */
export const room = (width: number | null): { hours: boolean; across: boolean; recent: boolean; step: 3 | 6 } =>
  ({ hours: !width || width >= 760, across: !width || width >= 640, recent: !width || width >= 480, step: width && width < 900 ? 6 : 3 });

/** A stretch by its two times of day; one record, or two within a minute, by the one. */
export const stretchWords = (first: string, last: string): string => first === last ? first : `${first} 到 ${last}`;
