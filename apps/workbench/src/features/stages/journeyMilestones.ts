import type { StageProjection, StageProjectionStage, StageProjectionTasks } from "@evoloop/contracts/stage-projection";
import type { StatusTone } from "@evoloop/ui";
import { dayNumber, milestoneName, withoutCancelled } from "./milestonePresentation";
import { isCurrent, statusTone } from "./stagesPresentation";

export type ProgressGroup = "achieved" | "review" | "working" | "other";

export interface JourneyMilestone {
  stage: StageProjectionStage;
  name: string;
  group: ProgressGroup;
  status: string;
  tone: StatusTone;
  current: boolean;
  gap: string;
  taskCount: string;
  /** Closed and all Tasks under it, for the bar beside the count; null when the counts are not a consistent record. */
  tasks: { closed: number; total: number } | null;
  /** Every Task under it is closed (the path's filled node); null when the counts are not a consistent record. */
  allClosed: boolean | null;
  /** Days past its due date (0 when not past or no date). */
  late: number;
  /** The status in a word or two, for the path under the goal: 已达成, 等你回看, 在做, or the service's word. */
  shortStatus: string;
}

function taskCounts(tasks: StageProjectionTasks | null | undefined) {
  if (!tasks) return null;
  const { inProgress, blocked, notStarted, closed, total } = tasks;
  const open = inProgress + blocked + notStarted;
  return Object.values(tasks).every(count => Number.isSafeInteger(count) && count >= 0) && open + closed === total
    ? { open, allClosed: total > 0 && closed === total }
    : null;
}

function progressGroup(stage: StageProjectionStage, allClosed: boolean): ProgressGroup {
  if (stage.status === "achieved") return "achieved";
  if (stage.status === "overdue_awaiting_review" || (stage.state === "active" && allClosed && !stage.latestReview)) return "review";
  return stage.status === "in_progress" ? "working" : "other";
}

function remainingWork(stage: StageProjectionStage, counts: ReturnType<typeof taskCounts>): string {
  if (stage.status === "achieved") return "—";
  if (counts?.open) {
    const { inProgress, blocked, notStarted } = stage.tasks;
    const states = [inProgress && `${inProgress} 项在做`, blocked && `${blocked} 项受阻`, notStarted && `${notStarted} 项未开始`].filter(Boolean);
    return `${counts.open} 项任务未关闭（${states.join("、")}）`;
  }
  if (counts?.allClosed && !stage.latestReview && stage.state === "active") return "任务都做完了，等回看结论";
  return "还差什么没有登记";
}

const order: Record<ProgressGroup, number> = { working: 0, review: 1, other: 2, achieved: 3 };

/** A reading view of the stored projection. This neither writes nor reassigns a milestone's status or current id. */
export function journeyMilestones(projection: StageProjection, deliverables: ReadonlyMap<string, string>): JourneyMilestone[] {
  const today = dayNumber(projection.today);
  return projection.stages.map(read => {
    const stage = withoutCancelled(read);
    const counts = taskCounts(stage.tasks);
    const group = progressGroup(stage, counts?.allClosed ?? false);
    const due = dayNumber(stage.dueOn);
    const late = today !== null && due !== null ? today - due : 0;
    const status = group === "review"
      ? late > 0 ? `过期 ${late} 天，等你回看` : counts?.allClosed ? "做完，等回看" : "等回看"
      : group === "working" ? "在做" : stage.statusLabel;
    return {
      stage, group, status,
      name: milestoneName(stage, deliverables.get(stage.id)),
      tone: group === "review" ? "waiting" : statusTone[stage.status] ?? "unknown",
      current: group === "working" && late <= 0 && isCurrent(projection, stage),
      gap: remainingWork(stage, counts),
      taskCount: counts ? `${stage.tasks.closed} / ${stage.tasks.total}` : "未登记",
      tasks: counts ? { closed: stage.tasks.closed, total: stage.tasks.total } : null,
      allClosed: counts ? counts.allClosed : null,
      late: Math.max(0, late),
      shortStatus: group === "achieved" ? "已达成" : group === "review" ? "等你回看" : group === "working" ? "在做" : stage.statusLabel,
    } satisfies JourneyMilestone;
  }).sort((a, b) => order[a.group] - order[b.group]);
}
