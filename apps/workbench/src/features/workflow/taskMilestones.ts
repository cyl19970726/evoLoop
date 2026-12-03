// The milestones the task list names and filters by: the milestone projection (features/stages) read for the rail, as the options of the
// 里程碑 filter and the due date each row's chip shows. The projection is one shared read (the one 今天 makes), never a second source.
import type { StageProjectionStage } from "@evoloop/contracts/stage-projection";
import { dueCell, milestoneName, useStageProjection } from "../stages";

export interface MilestoneOption {
  /** The stage id, the value written to `?milestone=`. */
  id: string;
  /** "短名 · MM-DD" (未定 when the milestone has no due date): the same label a stage has in a left-column list. */
  label: string;
  /** The name alone, for a title. */
  name: string;
}

/** The milestones to choose from: the main table's (those with a short name, not long reviewed), the nearest due date first and the undated last. */
export function milestoneOptions(stages: readonly StageProjectionStage[]): MilestoneOption[] {
  return stages.filter(stage => stage.inMainTable)
    .map((stage, index) => ({ stage, index }))
    .sort((a, b) => a.stage.dueOn && b.stage.dueOn ? a.stage.dueOn.localeCompare(b.stage.dueOn) || a.index - b.index
      : a.stage.dueOn ? -1 : b.stage.dueOn ? 1 : a.index - b.index)
    .map(({ stage }) => {
      const name = milestoneName(stage);
      return { id: stage.id, name, label: `${name} · ${dueCell(stage.dueOn).text}` };
    });
}

export interface TaskMilestones {
  options: MilestoneOption[];
  /** The projection's due date (`YYYY-MM-DD`, or null for none) of a stage; undefined while the projection is unread or does not list the stage. */
  dueOf(stageId: string): string | null | undefined;
  /** Not read yet: the filter lists only 全部 and what is chosen. */
  reading: boolean;
  /** The read failed (no earlier answer): the filter says so. */
  failed: boolean;
}

export function useTaskMilestones(projectId: string, enabled: boolean): TaskMilestones {
  const read = useStageProjection(projectId, enabled);
  const stages = read.data?.stages;
  return {
    options: stages ? milestoneOptions(stages) : [],
    dueOf: stageId => { const stage = stages?.find(item => item.id === stageId); return stage ? stage.dueOn : undefined; },
    reading: enabled && read.isPending, failed: read.isError && !read.data,
  };
}
