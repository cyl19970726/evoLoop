// Public entry of the stages feature (界面用语：里程碑). Code outside features/stages/ imports only from this file.
export { MilestoneBoard, milestoneTasksHref } from "./MilestoneBoard";
export { StagesSection } from "./StagesSection";
export { StageLabel } from "./StageLabel";
export { useStageLabelOf, useStageProjection, useStageStatusOf } from "./stagesRead";
export { dueCell, nextChoiceLabel, stageName } from "./stagesPresentation";
export { filterMilestoneName, milestoneName, milestonesAhead, type MilestoneRow } from "./milestonePresentation";
export { milestoneDetailHref } from "./MilestoneBoard";
