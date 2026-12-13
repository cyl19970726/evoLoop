// The head of a Task's page in figures (docs/frontend/pages/tasks.md 中间, design drawing WorkE): one line of chips for
// where it is, whose duty it is, its milestone and who accepts it, and the step bar 承接 → 进行 → 交付 → 验收 placed from
// the Task's real phase. Each chip and step is a record the page read; one that is not read is said as such.
import type { TaskDetail } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { AgentAvatar, AvatarPlaceholder, Chip, Icon, PersonAvatar, Steps, cn, toneColor } from "@evoloop/ui";
import { href } from "../../shared/ui/shared";
import { noStageText } from "./TaskNow";
import { goalName } from "./taskReadingPresentation";
import { useTaskWho } from "./TaskAgentBlock";
import { actorText } from "../../shared/actorPresentation";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { readAgent } from "../../shared/agentRead";
import { useProjectQuery } from "../../shared/query";
import { useDuties } from "../../shared/duties";
import { taskSteps } from "../../shared/taskSteps";
import { phaseStatus, taskStateStatus } from "../../shared/taskStatus";
import { RoleName } from "../../shared/ui/RecordName";
import { agentLook, sessionHref } from "../sessions";
import { milestoneDetailHref, milestoneName } from "../stages";
import { assignmentKey, type ReadState } from "./taskFactsPresentation";
import { latestDeliveryUse, statusChip, taskStepBar, type AssignmentStanding } from "./taskPagePresentation";
import { taskPhaseTone } from "./taskListPresentation";
import { useAssignment } from "./taskAssignmentRead";

/** State, duty, milestone and acceptor as chips. */
export function TaskFactChips({ projectId, detail, leader, leaderState }: { projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; leaderState: ReadState }) {
  const task = detail.task;
  const open = task.state === "todo" || task.state === "in_progress";
  // One layer for the reader: an open task says where it waits (等关闭, 待返工), not 进行中 and then that; other states say the state.
  const status = leader && open ? phaseStatus[leader.phase] : taskStateStatus[task.state];
  const look = statusChip[status.tone];
  const tint = open ? taskPhaseTone(leader?.phase) : undefined;
  const duties = useDuties(projectId);
  const ownership = leader?.stageOwnership;
  const stage = leader?.stage && ownership?.state !== "none" && ownership?.state !== "unassigned" ? leader.stage : null;
  return <div className="flex min-w-0 flex-wrap items-center gap-2" data-task-chips="">
    <Chip tone={tint ?? look.tone} icon={<Icon name={look.icon} size={16} spin={look.icon === "progress"} style={tint ? { color: toneColor(tint) } : undefined} />} data-task-chip="state">{status.label}</Chip>
    <Chip tone={duties.toneOf(task.owner) ?? "ink"} icon={<Icon name="person" size={16} />} data-task-chip="duty"><RoleName projectId={projectId} roleId={task.owner} /></Chip>
    {stage ? <a href={milestoneDetailHref(projectId, stage.stageId)} className="rounded-sm outline-none focus-visible:shadow-[var(--focus-ring)]" data-task-chip="milestone">
      <Chip tone="blue" icon={<Icon name="flag" size={16} />} className="max-w-full" title={stage.dueOn ?? undefined}>
        <span className="truncate">{milestoneName(stage, stage.deliverable)}{stage.dueOn ? `，${stage.dueOn.slice(5)}` : ""}</span></Chip></a>
      : ownership?.state === "none" ? <Chip tone="idle" icon={<Icon name="flag" size={16} />} data-task-chip="milestone">不属于里程碑</Chip>
        : leaderState === "ready" && leader ? <Chip tone="idle" icon={<Icon name="flag" size={16} />} data-task-chip="milestone">里程碑未归属</Chip> : null}
  </div>;
}

/**
 * 承接 → 验收 under the title (design drawing WorkE): who holds the Task, as an agent's avatar in the duty's colour with its name, and who accepts it. Each
 * side is a record: the current assignment, and the acceptor the Task names. A side with no record is an empty seat that says so, never a made-up person.
 */
export function TaskHandoff({ projectId, detail, from, me, work }: { projectId: string; detail: TaskDetail; from?: Parameters<typeof sessionHref>[2]; me?: string; work: { state: ReadState; value: LeaderWorkTask | null } }) {
  const task = detail.task;
  const duties = useDuties(projectId);
  const { assignmentRead: assignment, live: held, awaitingConfirmation } = useTaskWho(projectId, task, work);
  const key = held ? assignmentKey(held) : null;
  // The same read (and cache entry) as the relation line above: the agent's own record gives its name.
  const agent = useProjectQuery(projectId, ["session-names", key], signal => readAgent(projectId, key!, signal), { enabled: !!key });
  // Drawn from the agent's own duty once it is read, from the task's duty until then.
  const drawn = agent.data ? agentLook(agent.data, duties.toneOf) : duties.lookOf(task.owner);
  const consumer = detail.proposal?.consumer;
  const side = "flex min-w-0 items-center gap-2";
  const words = "flex min-w-0 flex-col leading-(--leading-tight)";
  const cap = "text-caption text-muted-foreground";
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2" data-task-handoff="">
    {key ? <a href={sessionHref(projectId, key, from)} className={`${side} rounded-md outline-none hover:text-primary focus-visible:shadow-[var(--focus-ring)]`} data-handoff-side="holder">
      <AgentAvatar glyph={drawn.glyph} tone={drawn.tone} shape={drawn.shape} ground="panel" size={28} />
      <span className={words}><span className={cap}>承接{awaitingConfirmation ? " · 待确认" : ""}</span>
        <span className="truncate font-semibold">{agent.data ? agentDisplayName(agent.data) : agent.isError ? "智能体（名称暂不可读）" : "智能体（读取名称…）"}</span></span>
    </a> : <span className={side} data-handoff-side="holder">
      <AvatarPlaceholder size={28} label="承接，还没有" glyph="person" />
      <span className={words}><span className={cap}>承接</span><span className="text-text-secondary">{assignment.isError ? "没有读到" : assignment.data === undefined ? "读取中…" : assignment.data?.state === "released" ? "分派已释放" : "还没有智能体承接"}</span></span>
    </span>}
    <Icon name="arrow-right" size={20} className="shrink-0 text-idle" />
    <span className={side} data-handoff-side="acceptor">
      {consumer ? <PersonAvatar name={actorText(consumer)} self={!!me && consumer === me} size={28} /> : <AvatarPlaceholder size={28} label="验收，没有指定" glyph="shield-check" />}
      <span className={words}><span className={cap}>验收</span><span className={consumer ? "truncate font-semibold" : "text-text-secondary"}>{consumer ? actorText(consumer) : "没有指定验收人"}</span></span>
    </span>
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

/**
 * The line above the title (the canvas drawing of 任务): 目标 › 里程碑 · 到期日 › 本任务, each a link to its own page. A task outside every milestone says
 * so with its registered reason; a goal is named by its first clause, the whole of it one link away.
 */
export function TaskTrail({ projectId, leader, state }: { projectId: string; leader: LeaderWorkTask | null; state: ReadState }) {
  const unknown = state === "failed" ? "暂不可读" : state !== "ready" ? "读取中…" : "未登记";
  const goal = leader?.goal;
  const ownership = leader?.stageOwnership;
  const stage = leader?.stage && ownership?.state !== "none" && ownership?.state !== "unassigned" ? leader.stage : null;
  const link = "min-w-0 truncate rounded-sm text-muted-foreground outline-none hover:text-primary hover:underline focus-visible:shadow-[var(--focus-ring)]";
  return <nav aria-label="在目标里的位置" className="min-w-0 text-caption text-muted-foreground" data-task-trail="">
    <ol className="m-0 flex min-w-0 list-none flex-wrap items-baseline gap-x-1.5 gap-y-0.5 p-0">
      <li className="flex min-w-0 max-w-full"><span className="shrink-0">目标：</span>{goal
        ? <a className={cn(link, "max-w-[28em]")} href={`${href(projectId, "journey")}?goal=${encodeURIComponent(goal.goalId)}`} title={goal.outcome}>{goalName(goal.outcome)}</a>
        : state === "ready" ? <a className={link} href={href(projectId, "journey")} data-trail-journey="">没挂到目标 · 看项目的目标与里程碑</a> : <span>{unknown}</span>}</li>
      <li aria-hidden="true">›</li>
      <li className="flex min-w-0 max-w-full">{stage
        ? <a className={link} href={milestoneDetailHref(projectId, stage.stageId)} title={stage.deliverable}>里程碑：{milestoneName(stage, stage.deliverable)}{stage.dueOn ? ` · ${stage.dueOn.slice(5)}` : ""}</a>
        : <span className="min-w-0 [overflow-wrap:anywhere]">{ownership?.state === "none" ? noStageText(ownership.reason) : `里程碑：${unknown}`}</span>}</li>
      <li aria-hidden="true">›</li>
      <li aria-current="page" className="text-foreground">本任务</li>
    </ol>
  </nav>;
}
