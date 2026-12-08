// Public entry of the stages feature (界面用语：里程碑). Code outside features/stages/ imports only from this file.
export { MilestoneBoard, milestoneTasksHref } from "./MilestoneBoard";
export { journeyMilestones, type JourneyMilestone, type ProgressGroup } from "./journeyMilestones";
export { StageLabel } from "./StageLabel";
export { useStageLabelOf, useStageProjection, useStageStatusOf } from "./stagesRead";
export { dueCell, isUnowned, nextChoiceLabel, NOT_REGISTERED, stageName, unownedLine } from "./stagesPresentation";
export { dayNumber, filterMilestoneName, milestoneName, milestonesAhead, type MilestoneRow } from "./milestonePresentation";
export { milestoneDetailHref } from "./MilestoneBoard";
