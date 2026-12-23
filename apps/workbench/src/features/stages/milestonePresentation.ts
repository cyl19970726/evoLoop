// What the 里程碑 table on 今天 says and draws (docs/frontend/core-layout-design.md 里程碑, step 4 of the implementation order; the design canvas
// "方向 E"): one flat table, the goal as its top line, a time axis from today to the last due date, and one row per milestone with its due date in large
// narrow digits, its name, how many days are left and how many open Tasks it has (a bar and the number). Pure: the stage projection goes in, rows,
// the axis and sentences come out. Nothing here derives a status (the service's `statusLabel` is the word) and the Task count is never read as progress.
// Every number handed to a figure is finite: a day that does not parse is "no due date", and a share is only computed when some row has Tasks.
import type { IconName, TimeMark, Tone } from "@evoloop/ui";
import { plainNames } from "../../shared/actorNames";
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
  return plainNames(stage.shortName?.trim() || (deliverable ? firstLine(deliverable) : "")) || UNNAMED;
}

/**
 * The status icon beside the name: each status has its own shape, so none rests on colour alone (docs/frontend/visual-language-design.md), and its
 * name is the service's word. The design canvas draws only 进行中 (the turning arc); the others take shapes the components already use: the hollow
 * ring for accepted with nothing under way (the idle mark), the fork of 待我决定 for one still waiting to be accepted, the clock for past its date,
 * a tick for reached, a gauge for partly reached, the warning triangle for not reached, a question mark for a review that cannot be read.
 */
export const statusIcon: Record<StageStatus, { icon: IconName; color: string }> = {
  in_progress: { icon: "progress", color: "text-running" },
  accepted_no_tasks: { icon: "circle", color: "text-muted-foreground" },
  overdue_awaiting_review: { icon: "clock", color: "text-warning" },
  achieved: { icon: "check", color: "text-muted-foreground" },
  partially_achieved: { icon: "gauge", color: "text-warning" },
  not_achieved: { icon: "warning", color: "text-destructive" },
  not_accepted: { icon: "branch", color: "text-muted-foreground" },
  review_missing: { icon: "help", color: "text-muted-foreground" },
};

/** The icon of a status; one this build does not know (a newer service) takes the question mark of "cannot be read" instead of breaking the table. */
export function statusLook(status: string): { icon: IconName; color: string } {
  return statusIcon[status as StageStatus] ?? statusIcon.review_missing;
}

/**
 * The name the task list's filter line gives the milestone it is narrowed to, the same as its row on 今天: the short name, else the first line of its
 * text once the stage records are read; before that, the name a listed Task carries; with none of them, 所选里程碑 (never 未命名 while unread).
 */
export function filterMilestoneName(stage: Pick<StageProjectionStage, "shortName"> | undefined, deliverable: string | undefined, recordsRead: boolean, carried?: string | null): string {
  if (stage && (stage.shortName?.trim() || recordsRead)) return milestoneName(stage, deliverable);
  return plainNames(carried?.trim()) || "所选里程碑";
}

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

/** A stage as the reader counts its Tasks: cancelled ones are neither 已关闭 nor in the total (the service's `closed` and `total` hold them). */
export function withoutCancelled(stage: StageProjectionStage): StageProjectionStage {
  const cancelled = stage.tasks.cancelled ?? 0;
  return { ...stage, tasks: { ...stage.tasks, closed: stage.tasks.closed - cancelled, total: stage.tasks.total - cancelled, cancelled: 0 } };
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
  const row = (read: StageProjectionStage, inMain: boolean): MilestoneRow => {
    const stage = withoutCancelled(read);
    const open = openOf(stage);
    return {
      id: stage.id, name: milestoneName(stage, deliverables?.get(stage.id)), current: isCurrent(projection, stage), status: stage.status, statusLabel: stage.statusLabel,
      // MM-DD, same as this year's; a due date in another year keeps its own year (settings/versionPresentation.ts's
      // localMinute: a year is written only where it is not the reader's current one) — otherwise a milestone due
      // next January reads as if it were due this coming 1月, weeks away instead of nearly a year.
      date: stage.dueOn ? { text: stage.dueOn.slice(0, 4) === projection.today.slice(0, 4) ? stage.dueOn.slice(5) : stage.dueOn, title: stage.dueOn }
        : { text: NOT_SET, title: "这个里程碑没有登记到期日" },
      when: whenOf(stage, today), open, closed: stage.tasks.closed,
      nobody: stage.state === "active" && open === 0,
      share: inMain && most > 0 ? (open / most) * 100 : null,
    };
  };
  return { main: main.map(stage => row(stage, true)), folded: folded.map(stage => row(stage, false)) };
}

const underWay = new Set<StageStatus>(["accepted_no_tasks", "in_progress", "overdue_awaiting_review"]);

/** A phone shows this many milestones, then 还有 N 个 (the rest opens in place). */
export const PHONE_ROW_LIMIT = 3;
/**
 * The rows a phone shows before 还有 N 个: the first few by due date, and the current milestone always among them. The order is the due date's, but which
 * one is current is the service's word (`currentStageId`); when it is due later than the first few it takes the last shown place, so it is never folded away.
 */
export function phoneRows(rows: readonly Pick<MilestoneRow, "id" | "current">[], limit = PHONE_ROW_LIMIT): ReadonlySet<string> {
  const shown = rows.slice(0, limit);
  const current = rows.findIndex(row => row.current);
  if (current >= limit && limit > 0) shown.splice(limit - 1, 1, rows[current]!);
  return new Set(shown.map(row => row.id));
}
/**
 * The milestones the team is working towards, nearest date first: accepted, not reviewed yet, with a due date. 统筹安排's right column lists the first few
 * as 快到期的里程碑, and names the ones nobody pushes (`nobody`) among its risks. They are the same rows as the table on 今天, so the two never disagree.
 */
export function milestonesAhead(projection: StageProjection): MilestoneRow[] {
  const due = new Map(projection.stages.map(stage => [stage.id, dayNumber(stage.dueOn)] as const));
  return boardRows(projection).main.filter(row => underWay.has(row.status) && due.get(row.id) != null)
    .sort((a, b) => (due.get(a.id) as number) - (due.get(b.id) as number));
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

/**
 * The smallest distance, as a share of the axis, between the centres of two labels that must not run into each other. A date in narrow digits is
 * about 36px wide on the wide axis and 28px on the phone's, "今天" about 24px; the wide axis is drawn from about 570px (the table's own 36rem less the
 * axis margins) and the phone's is about 300px, so 7% is 40px or more and 12% is 36px or more.
 */
export const LABEL_GAP = { wide: 7, compact: 12 } as const;

/**
 * Which date labels to write: "今天" first and always (it is what the rest is read against), then the dates in `order`, each only where it keeps
 * `gap` from every label already written. A date that would run into another keeps its mark and loses only its words; the axis's spoken
 * name still says every date.
 */
function pickLabels(positions: readonly number[], todayAt: number, order: readonly number[], gap: number): Set<number> {
  const written = [todayAt];
  const picked = new Set<number>();
  for (const index of order) {
    const at = positions[index]!;
    if (picked.has(index) || written.some(other => Math.abs(other - at) < gap)) continue;
    written.push(at); picked.add(index);
  }
  return picked;
}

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
  const positions = placed.map(item => ((item.at - start) / span) * 100);
  const todayAt = ((today - start) / span) * 100;
  // The current date comes right after today's word; on the wide axis every other date follows in date order, on the phone only the last one.
  const current = placed.findIndex(item => item.row.current);
  const last = placed.length - 1;
  const inOrder = placed.map((_, index) => index);
  const wide = pickLabels(positions, todayAt, current >= 0 ? [current, ...inOrder] : inOrder, LABEL_GAP.wide);
  const compact = pickLabels(positions, todayAt, current >= 0 ? [current, last] : [last], LABEL_GAP.compact);
  const marks: TimeMark[] = placed.map(({ row, at, proposed }, index) => {
    const flagged = row.nobody ? NOBODY : row.when.chip?.overdue ? "已到期待回看" : undefined;
    return { at, label: row.date.text, current: row.current, hideLabel: !wide.has(index), ...flagged ? { flagged, tone: "waiting" as const } : proposed ? { tone: "idle" as const } : {} };
  });
  const compactMarks = marks.map((mark, index) => ({ ...mark, hideLabel: !compact.has(index) }));
  const dates = placed.map(({ row, proposed }) => `${row.date.text}${row.current ? "（当前）" : ""}${proposed ? "（未接受）" : ""}`).join("、");
  const undated = rows.filter(row => !dayNumber(projection.stages.find(item => item.id === row.id)?.dueOn)).length;
  const label = `时间线：今天 ${projection.today.slice(5)}；${placed.length} 个里程碑分别在 ${dates} 到期${undated ? `；另有 ${undated} 个没有到期日，不在线上` : ""}`;
  return { start, end, today, marks, compactMarks, label };
}

export interface GoalRead {
  /** The goals read for the overview; null while the first read is still under way. */
  goals: readonly { id: string }[] | null;
  /** Every page of goals was read. */
  complete: boolean;
  /** The read of goals (or of the stages with them) failed this time. */
  problem: boolean;
}

/**
 * The goal line at the top of the table: the current milestone's goal; with no current one, the project's only goal, but only when the list was read
 * whole (one goal read out of an unfinished list is not "the only goal"). Otherwise a sentence that says why there is none to show: still reading,
 * not read this time, read in part, several goals, or none registered. `partial` asks for the note that the list covers only what was read.
 */
export function goalLine(read: GoalRead, currentGoalId: string | null): { goalId: string | null; note: string; partial: boolean } {
  const { goals, complete } = read;
  if (goals === null) return { goalId: null, note: "目标：正在读取", partial: false };
  const partial = !complete;
  if (currentGoalId && goals.some(goal => goal.id === currentGoalId)) return { goalId: currentGoalId, note: "", partial };
  // No goal in hand and the list not read whole: not read. A list read whole and empty is "none registered" even when the stages read with it failed
  // (`problem`): that failure is said under the table, and is not a reason to call the goals unread.
  if (!goals.length && partial) return { goalId: null, note: "目标这次没有读到", partial };
  if (partial) return { goalId: null, note: `目标：只读到 ${goals.length} 个，没有读全`, partial };
  if (goals.length === 1) return { goalId: goals[0]!.id, note: "", partial };
  return { goalId: null, note: goals.length ? `目标：这个项目有 ${goals.length} 个目标` : "目标还没有登记", partial };
}

/** The line about Tasks outside every milestone: open ones that are explicitly outside, and open ones with no record yet. */
export function outsideCount(projection: Pick<StageProjection, "tasksNoStage">): { total: number; unowned: number } {
  const { unowned, declared } = projection.tasksNoStage;
  return { total: unowned + declared, unowned };
}
