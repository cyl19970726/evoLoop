// What the 里程碑 table on 今天 › 总览 says and draws (docs/frontend/core-layout-design.md 里程碑, step 4 of the implementation order; the design canvas
// "方向 E"): one flat table, the goal as its top line, a time axis from today to the last due date, and one row per milestone with its due date in large
// narrow digits, its name, how many days are left and how many open Tasks it has (a bar and the number). Pure: the stage projection goes in, rows,
// the axis and sentences come out. Nothing here derives a status (the service's `statusLabel` is the word) and the Task count is never read as progress.
// Every number handed to a figure is finite: a day that does not parse is "no due date", and a share is only computed when some row has Tasks.
import type { IconName, TimeMark, Tone } from "@evoloop/ui";
import type { StageProjection, StageProjectionStage, StageStatus } from "@evoloop/contracts/stage-projection";
import { NOT_SET, firstLine, isCurrent, stageRows } from "./stagesPresentation";

/** 没人在推: an accepted milestone that no open Task works towards. */
export const NOBODY = "没人在推";
export const NO_MILESTONES = "这个项目还没有里程碑";
export const UNNAMED = "未命名里程碑";

const DAY = 86_400_000;
/** A calendar day `YYYY-MM-DD` as a whole day number, or null when it is not one. */
export function dayNumber(day: string | null | undefined): number | null {
  const match = day ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  if (!match) return null;
  const value = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY;
  return Number.isFinite(value) ? value : null;
}

/** The name in a row: the short name; an old milestone without one falls back to the first line of its text, then to a plain word (never its id). */
export function milestoneName(stage: Pick<StageProjectionStage, "shortName">, deliverable?: string): string {
  return stage.shortName?.trim() || (deliverable ? firstLine(deliverable) : "") || UNNAMED;
}

/** The status icon beside the name: its shape and colour differ, and its name is the service's word. Reached words only come with a review. */
export const statusIcon: Record<StageStatus, { icon: IconName; color: string }> = {
  in_progress: { icon: "progress", color: "text-running" },
  accepted_no_tasks: { icon: "circle", color: "text-muted-foreground" },
  overdue_awaiting_review: { icon: "clock", color: "text-warning" },
  achieved: { icon: "check", color: "text-muted-foreground" },
  partially_achieved: { icon: "check", color: "text-warning" },
  not_achieved: { icon: "warning", color: "text-destructive" },
  not_accepted: { icon: "circle", color: "text-muted-foreground" },
  review_missing: { icon: "help", color: "text-muted-foreground" },
};

/** The chip a row's status takes where days left would say nothing (reviewed, not accepted, past due). Neutral for done, as the status table has it. */
const statusChipTone: Partial<Record<StageStatus, Tone>> = {
  achieved: "idle", partially_achieved: "waiting", not_achieved: "blocked", not_accepted: "idle", review_missing: "idle",
};

export interface MilestoneWhen {
  /** What the third column says: 还有 4 天, 今天到期, 过了 2 天, 没有到期日, or the service's status word. */
  text: string;
  /** Drawn as a chip: `overdue` stripes for past its date, otherwise in this tone. Absent: plain muted text. */
  chip?: { tone: Tone; overdue?: boolean } | undefined;
}

export interface MilestoneRow {
  id: string; name: string; current: boolean; status: StageStatus; statusLabel: string;
  /** MM-DD, or 未定; the title is the full date. */
  date: { text: string; title: string };
  when: MilestoneWhen;
  /** Open Tasks (in progress, blocked, not started): the number a click on it lists. Closed ones are not counted. */
  open: number;
  closed: number;
  /** 没人在推: accepted, not reviewed, and no open Task. */
  nobody: boolean;
  /** The bar beside the count, in percent of the row with the most open Tasks; null where no bar is drawn (no row has any). */
  share: number | null;
}

const openOf = (stage: StageProjectionStage) => stage.tasks.inProgress + stage.tasks.blocked + stage.tasks.notStarted;

function whenOf(stage: StageProjectionStage, today: number | null): MilestoneWhen {
  const chip = statusChipTone[stage.status];
  if (stage.state === "reviewed" || stage.status === "not_accepted") return { text: stage.statusLabel, chip: { tone: chip ?? "idle" } };
  const due = dayNumber(stage.dueOn);
  if (due === null) return { text: "没有到期日" };
  if (today === null) return { text: stage.statusLabel };
  const left = due - today;
  if (stage.status === "overdue_awaiting_review" || left < 0) return { text: left < 0 ? `过了 ${-left} 天` : stage.statusLabel, chip: { tone: "waiting", overdue: true } };
  return { text: left === 0 ? "今天到期" : `还有 ${left} 天` };
}

/** The rows of the table, the main ones and the folded ones, each in the order the service and the due dates give. */
export function boardRows(projection: StageProjection, deliverables?: ReadonlyMap<string, string>): { main: MilestoneRow[]; folded: MilestoneRow[] } {
  const today = dayNumber(projection.today);
  const { main, folded } = stageRows(projection);
  const most = Math.max(0, ...main.map(openOf));
  const row = (stage: StageProjectionStage, inMain: boolean): MilestoneRow => {
    const open = openOf(stage);
    return {
      id: stage.id, name: milestoneName(stage, deliverables?.get(stage.id)), current: isCurrent(projection, stage), status: stage.status, statusLabel: stage.statusLabel,
      date: stage.dueOn ? { text: stage.dueOn.slice(5), title: stage.dueOn } : { text: NOT_SET, title: "这个里程碑没有登记到期日" },
      when: whenOf(stage, today), open, closed: stage.tasks.closed,
      nobody: stage.state === "active" && open === 0,
      share: inMain && most > 0 ? (open / most) * 100 : null,
    };
  };
  return { main: main.map(stage => row(stage, true)), folded: folded.map(stage => row(stage, false)) };
}

/** How the fold under the table is named: 已回看的 N 个, unless some folded milestones are only there for want of a short name. */
export function foldedHeading(folded: readonly MilestoneRow[], projection: StageProjection): string {
  const reviewed = folded.filter(row => projection.stages.find(stage => stage.id === row.id)?.state === "reviewed").length;
  return reviewed === folded.length ? `已回看的 ${folded.length} 个` : `已回看或没有短名的 ${folded.length} 个`;
}

/** The count's spoken name: how many open Tasks, and that the link lists them. */
export function countLabel(row: MilestoneRow): string {
  return `${row.name}：未关闭的任务 ${row.open} 项${row.closed ? `，另有 ${row.closed} 项已关闭` : ""}，打开按这个里程碑筛过的任务列表`;
}

/** The bar's spoken name. It compares rows; it is not progress. */
export function shareLabel(row: MilestoneRow, rows: readonly MilestoneRow[]): string {
  const most = Math.max(0, ...rows.map(item => item.open));
  return `未关闭的任务 ${row.open} 项，最多的一个里程碑有 ${most} 项；不表示进度`;
}

export interface MilestoneAxis {
  start: number; end: number; today: number; marks: TimeMark[]; label: string;
  /** The narrow axis: only the current milestone's date and the last one keep their labels, as the phone drawing has it. */
  compactMarks: TimeMark[];
}

/** The smallest gap, as a share of the axis, that two date labels need not to run into each other (a label is about 40px on a 600px axis). */
const LABEL_GAP = 8;

/**
 * The time axis: today at the left end, each accepted or proposed milestone with a due date at its date. A milestone that is past due and not reviewed
 * is still drawn (it is the urgent one), so the axis starts at whichever is earlier. Reviewed milestones and ones without a due date are not on it.
 * Null when today cannot be read or no milestone has a date: there is nothing to place, and no line is drawn for show.
 */
export function milestoneAxis(projection: StageProjection, rows: readonly MilestoneRow[]): MilestoneAxis | null {
  const today = dayNumber(projection.today);
  if (today === null) return null;
  const placed = rows.flatMap(row => {
    const stage = projection.stages.find(item => item.id === row.id);
    const at = dayNumber(stage?.dueOn);
    return stage && stage.state !== "reviewed" && at !== null ? [{ row, at, proposed: stage.state === "proposed" }] : [];
  });
  if (!placed.length) return null;
  const start = Math.min(today, ...placed.map(item => item.at));
  const end = Math.max(today + 1, ...placed.map(item => item.at));
  const span = end - start;
  const position = (at: number) => ((at - start) / span) * 100;
  // A date label hides where it would run into the one before it (today's word counts as the first label).
  let lastShown = position(today);
  const marks: TimeMark[] = placed.map(({ row, at, proposed }) => {
    const where = position(at);
    const hideLabel = !row.current && where - lastShown < LABEL_GAP;
    if (!hideLabel) lastShown = where;
    const flagged = row.nobody ? NOBODY : row.when.chip?.overdue ? "已到期待回看" : undefined;
    return { at, label: row.date.text, current: row.current, hideLabel, ...flagged ? { flagged, tone: "waiting" as const } : proposed ? { tone: "idle" as const } : {} };
  });
  const last = marks.length - 1;
  const compactMarks = marks.map((mark, index) => ({ ...mark, hideLabel: !mark.current && index !== last }));
  const dates = placed.map(({ row, proposed }) => `${row.date.text}${row.current ? "（当前）" : ""}${proposed ? "（未接受）" : ""}`).join("、");
  const undated = rows.filter(row => !dayNumber(projection.stages.find(item => item.id === row.id)?.dueOn)).length;
  const label = `时间线：今天 ${projection.today.slice(5)}；${placed.length} 个里程碑分别在 ${dates} 到期${undated ? `；另有 ${undated} 个没有到期日，不在线上` : ""}`;
  return { start, end, today, marks, compactMarks, label };
}

/** The line about Tasks outside every milestone: open ones that are explicitly outside, and open ones with no record yet. */
export function outsideCount(projection: Pick<StageProjection, "tasksNoStage">): { total: number; unowned: number } {
  const { unowned, declared } = projection.tasksNoStage;
  return { total: unowned + declared, unowned };
}
