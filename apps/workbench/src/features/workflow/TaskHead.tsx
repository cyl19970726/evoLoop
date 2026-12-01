// The head of a Task's page in figures (docs/frontend/pages/tasks.md 中间, design drawing WorkE): one line of chips for
// where it is, whose duty it is, its milestone and who accepts it, and the step bar 承接 → 进行 → 交付 → 验收 placed from
// the Task's real phase. Each chip and step is a record the page read; one that is not read is said as such.
import type { TaskDetail } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Chip, Icon, Steps } from "@evoloop/ui";
import { actorText } from "../../shared/actorPresentation";
import { useDuties } from "../../shared/duties";
import { taskSteps } from "../../shared/taskSteps";
import { phaseStatus, taskStateStatus } from "../../shared/taskStatus";
import { RoleName } from "../../shared/ui/RecordName";
import { milestoneDetailHref, milestoneName } from "../stages";
import type { ReadState } from "./taskFactsPresentation";
import { latestDeliveryUse, statusChip, taskStepBar, type AssignmentStanding } from "./taskPagePresentation";
import { useAssignment } from "./TaskRuntimeTab";

/** State, duty, milestone and acceptor as chips. */
export function TaskFactChips({ projectId, detail, leader, leaderState }: { projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; leaderState: ReadState }) {
  const task = detail.task;
  const open = task.state === "todo" || task.state === "in_progress";
  // One layer for the reader: an open task says where it waits (等关闭, 待返工), not 进行中 and then that; other states say the state.
  const status = leader && open ? phaseStatus[leader.phase] : taskStateStatus[task.state];
  const look = statusChip[status.tone];
  const duties = useDuties(projectId);
  const ownership = leader?.stageOwnership;
  const stage = leader?.stage && ownership?.state !== "none" && ownership?.state !== "unassigned" ? leader.stage : null;
  const consumer = detail.proposal?.consumer;
  return <div className="flex min-w-0 flex-wrap items-center gap-2" data-task-chips="">
    <Chip tone={look.tone} icon={<Icon name={look.icon} size={16} />} data-task-chip="state">{status.label}</Chip>
    <Chip tone={duties.toneOf(task.owner) ?? "ink"} icon={<Icon name="person" size={16} />} data-task-chip="duty"><RoleName projectId={projectId} roleId={task.owner} /></Chip>
    {stage ? <a href={milestoneDetailHref(projectId, stage.stageId)} className="rounded-sm outline-none focus-visible:shadow-[var(--focus-ring)]" data-task-chip="milestone">
      <Chip tone="blue" icon={<Icon name="flag" size={16} />} className="max-w-full"><span className="truncate">{milestoneName(stage, stage.deliverable)}</span>
        {stage.dueOn && <span className="font-numeric tabular-nums">{stage.dueOn.slice(5)}</span>}</Chip></a>
      : ownership?.state === "none" ? <Chip tone="idle" icon={<Icon name="flag" size={16} />} data-task-chip="milestone">不属于里程碑</Chip>
        : leaderState === "ready" && leader ? <Chip tone="idle" icon={<Icon name="flag" size={16} />} data-task-chip="milestone">里程碑未归属</Chip> : null}
    {consumer && <Chip tone="ink" icon={<Icon name="shield-check" size={16} />} data-task-chip="consumer">验收 · {actorText(consumer)}</Chip>}
  </div>;
}

/** The four steps under the title. A cancelled task has no place on them; an unread phase leaves them unlit and says so. */
export function TaskStepCard({ projectId, detail, leader, leaderState }: { projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; leaderState: ReadState }) {
  const task = detail.task;
  const duties = useDuties(projectId);
  const assignmentRead = useAssignment(projectId, task.id);
  const assignment: AssignmentStanding = assignmentRead.data === undefined ? assignmentRead.isError ? "failed" : "loading"
    : assignmentRead.data === null ? "none" : assignmentRead.data.state;
  const { use, count } = latestDeliveryUse(detail.deliveries ?? [], detail.observations ?? []);
  const bar = taskStepBar({ state: task.state, read: leaderState, phase: leader?.phase ?? null, assignment, deliveries: count, latestUse: use?.result ?? null });
  return <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-raised px-3.5 pb-4 pt-[18px]" data-task-steps={Number.isFinite(bar.current) ? bar.current : "unread"}>
    {!bar.hidden && <Steps steps={taskSteps.map((step, index) => ({ label: step.label, note: bar.notes[index] }))} current={bar.current} tone={duties.toneOf(task.owner) ?? "blue"} />}
    {bar.caption && <p className="text-center text-caption text-muted-foreground" data-task-steps-caption="">{bar.caption}</p>}
  </div>;
}
