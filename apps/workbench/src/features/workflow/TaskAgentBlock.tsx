// 谁在做 in the task's right column (docs/frontend/pages/tasks.md): two sentences — who is doing the task, and whether it is moving and, if not, the
// recorded reason (taskSidePresentation.whoReason) — then the actions: enter the conversation, have someone else do it, confirm the acceptance.
// Confirming acceptance and releasing stay in 运行与关联 with the full assignment history.
import { quotaOverdueAt } from "../../shared/providerHoldPresentation";
import { useResetDeadline } from "../../shared/useResetDeadline";
import React from "react";
import { hasPermission, type Task } from "@evoloop/contracts";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { AgentAvatar, AvatarPlaceholder, Button, Field, Input, Notice, Select, Textarea } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import type { MutationContext } from "../../shared/ActionForm";
import { useProjectQuery } from "../../shared/query";
import { sessionClient } from "../../shared/sessionClient";
import { runtimeClient } from "../../shared/runtimeClient";
import { decisionRequestHref } from "../../shared/decisionRequestLink";
import { inboxKeys, readDecisions } from "./inboxReads";
import { agentDisplayName, agentNameCollisions, agentNameIsGenerated } from "../../shared/agentNamePresentation";
import { agentLook, sessionHref, useAgentStatusOf } from "../sessions";
import { useDuties } from "../../shared/duties";
import { CommandFrame, overLimitText, useCommand } from "../../shared/command";
import { readAgent } from "../../shared/agentRead";
import { useProviderHolds } from "../../shared/providerHolds";
import { RoleName } from "../../shared/ui/RecordName";
import { currentPath } from "../../shared/navigation";
import { assignmentKey, type Read, type ReadState } from "./taskFactsPresentation";
import { assignmentSetCommand } from "./taskCommands";
import { taskOrigin } from "./taskOrigin";
import { useAssignment, useAssignmentHistory } from "./taskAssignmentRead";
import { SessionLabel, TaskActor } from "./TaskActor";
import { assignmentAcceptance, stoppedWork, whoReason, whoReasonText, type WhoFacts, type WhoReason } from "./taskSidePresentation";

const directoryPageLimit = 10;

/** Agents that may take this task: current members holding the task's Role whose activity can be observed. */
async function bindableAgents(projectId: string, role: string, signal: AbortSignal): Promise<{ items: ObservedSession[]; truncated: boolean }> {
  const client = sessionClient("", projectId);
  let page = await client.directory({}, signal), items = page.items, pages = 1;
  while (page.nextCursor && pages < directoryPageLimit) { page = await client.directory({ cursor: page.nextCursor }, signal); items = [...items, ...page.items]; pages++; }
  return { items: items.filter(item => item.roles?.some(entry => entry.id === role) && item.membership === "current" && item.capabilities?.observe.available), truncated: !!page.nextCursor };
}

/**
 * Who holds the task and whether it is moving (taskSidePresentation.whoReason), from the assignment, the queue line, the agent and the model
 * service's holds. One judgment: the right column's 谁在做 and the task page's 现在卡在谁手里 both say it from here.
 */
export function useTaskWho(projectId: string, task: Task, work: Read<LeaderWorkTask | null>) {
  const assignmentRead = useAssignment(projectId, task.id);
  // A failed reread keeps nothing to conclude from: the column says it cannot tell, and binding waits for a fresh read.
  const assignmentState: ReadState = assignmentRead.isPending ? "loading" : assignmentRead.isError ? "failed" : "ready";
  const assignment = assignmentState === "ready" ? assignmentRead.data ?? null : null;
  const live = assignment && assignment.state !== "released" ? assignment : null;
  const projection = work.state === "ready" ? work.value : null;
  const line = !live && projection?.sessionLine ? projection.sessionLine : null;
  const key = live ? assignmentKey(live) : line ? `owned:${line.sessionId}` : null;
  const agentRead = useProjectQuery(projectId, ["session-names", key], signal => readAgent(projectId, key!, signal), { enabled: !!key });
  const agent = agentRead.data;
  const statusOf = useAgentStatusOf(projectId, !!agent);
  const holds = useProviderHolds(projectId, !!agent);
  const status = agent ? statusOf.statusOf(agent) : null;
  const provider = agent?.kind === "owned" ? agent.runtime?.provider : undefined;
  const hold = status?.kind === "held" && provider ? (holds.data?.items ?? []).find(item => item.state === "held" && item.provider === provider) : undefined;
  useResetDeadline(quotaOverdueAt(hold?.quotaResetAt));
  const closed = task.state === "done" || task.state === "cancelled";
  // Without a registered projection there is nothing to tell whether a run is going on.
  const run = { state: work.state === "ready" && !projection ? "failed" as const : work.state, value: projection?.latestRun ?? null };
  const current = live?.taskRevisionId === task.currentRevisionId;
  const needsHistory = live?.state === "assigned" && current && live.version > 1;
  const history = useAssignmentHistory(projectId, task.id, needsHistory);
  const accepted = live ? assignmentAcceptance(live, history.isSuccess ? history.data.items : []) : undefined;
  const confirmed = accepted === undefined ? null : !!accepted;
  const latestRun = run.state === "ready" ? run.value : null;
  const stoppedRunId = !closed && current && live?.target.kind === "owned" && accepted?.ack && projection?.delivery === null &&
    (latestRun?.state === "failed" || latestRun?.state === "interrupted" || latestRun?.state === "completed") ? latestRun.runId : null;
  const runEvents = useProjectQuery(projectId, ["runtime", "run", stoppedRunId, "events"],
    () => runtimeClient("", projectId).events(stoppedRunId!), { enabled: !!stoppedRunId, retry: false });
  const stopped = stoppedRunId && live && accepted?.ack && runEvents.isSuccess && Array.isArray(runEvents.data)
    ? stoppedWork(live, accepted.ack.at, stoppedRunId, runEvents.data) : null;
  const facts: WhoFacts = {
    taskId: task.id, closed, phase: projection?.phase ?? null,
    assignment: live ? {
      current,
      state: confirmed === true ? "accepted" : !current || confirmed === false ? "assigned" : history.isPending ? "checking" : "unrecorded",
    } : null,
    line: line ? { state: line.state } : null, run, stopped,
    agent: agent ? { status: status?.kind ?? null, busy: agent.busy ?? null, currentTask: agent.currentTask ? { id: agent.currentTask.id, title: agent.currentTask.title } : null } : null,
    hold: hold ?? null,
  };
  const reason = whoReason(facts);
  const awaitingConfirmation = !closed && current && live?.state === "assigned" && confirmed === false
    && reason.kind !== "moving" && reason.kind !== "checking";
  return { assignmentRead, assignmentState, assignment, live, key, agentRead, agent, projection, closed, reason, confirmed, awaitingConfirmation };
}

/** The reasons a task stands still that the page says out loud above everything else (a hold, a stale or unconfirmed assignment, no record). */
export function stillReason(reason: WhoReason): boolean {
  return reason.kind === "stopped" || reason.kind === "held" || reason.kind === "other-task" || reason.kind === "old-revision" || reason.kind === "not-acknowledged"
    || reason.kind === "unrecorded" || reason.kind === "queued" && reason.state === "suspended";
}

export function TaskAgentBlock({ context, task, work, runtimeHref, recordHref, reopenAssignmentRecord }: {
  context: MutationContext; task: Task; work: Read<LeaderWorkTask | null>; runtimeHref: string; recordHref: string;
  reopenAssignmentRecord?: (() => void) | undefined;
}) {
  const { projectId, principal } = context;
  const decisions = useProjectQuery(projectId, inboxKeys.decisions(principal.actorId), () => readDecisions(projectId),
    { enabled: hasPermission(principal, projectId, "task"), retry: false });
  const waitingDecisions = (decisions.isSuccess ? decisions.data.items : [])
    .filter(item => item.kind === "decision_request").filter(item => item.taskId === task.id);
  const { assignmentRead, assignmentState, assignment, live, key, agentRead, agent, projection, closed, reason, awaitingConfirmation } = useTaskWho(projectId, task, work);
  const olderAssignment = reason.kind !== "moving" && !!live && live.taskRevisionId !== task.currentRevisionId && projection?.phase === "unassigned";
  const agentName = agent ? agentDisplayName(agent) : "";
  const [binding, setBinding] = React.useState(false);
  // Drawn as the team space draws it: the duty's colour, the layer's shape (features/sessions agentLook).
  const duties = useDuties(projectId);
  const look = agent ? agentLook(agent, duties.toneOf) : null;
  // Until the agent itself is read, its task's duty draws it.
  const drawn = look ?? duties.lookOf(task.owner);
  const consumer = projection?.responsible.kind === "consumer" ? projection.responsible.id : projection?.delivery?.consumer ?? null;
  const said = reason.kind === "handed-over" && reason.phase === "awaiting_acceptance" && consumer
    ? <>没在动：这一轮已经交付，在等<TaskActor projectId={projectId} actor={consumer} me={context.principal.actorId} fallback="指定验收者" />验收。</>
    : whoReasonText(reason);
  const name = key ? agentName || (agentRead.error ? "智能体名称暂不可读" : agentRead.isPending ? <SessionLabel projectId={projectId} id={key} /> : "未登记名称的智能体") : closed ? "没有派过人" : <>这项任务归<RoleName projectId={projectId} roleId={task.owner} />负责</>;
  return <div className="flex flex-col gap-2.5" data-task-agent="" data-who-reason={assignmentState === "ready" ? reason.kind : undefined}>
    {assignmentRead.isPending && <p role="status" className="text-label text-muted-foreground">正在核对谁在做…</p>}
    {assignmentRead.error && <Notice tone="error" action={<Button size="compact" disabled={assignmentRead.isFetching} onClick={() => void assignmentRead.refetch()}>重新读取</Button>}>
      派给谁暂时没读到：{errorText(assignmentRead.error)}。这不表示没人在做。</Notice>}
    {assignmentState === "ready" && <div className="flex min-w-0 items-start gap-2.5">
      {key ? <AgentAvatar glyph={drawn.glyph} tone={drawn.tone} shape={drawn.shape} ground="card" size={36} /> : <AvatarPlaceholder size={36} label="还没派人" />}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="font-semibold leading-(--leading-tight) text-foreground [overflow-wrap:anywhere]" data-who-name="">{olderAssignment && "上一版派给"}{name}</p>
        <p className="text-label text-foreground" data-who-status="">{said}</p>
      </div>
    </div>}
    {waitingDecisions.map(item => <div key={item.id} data-task-decision={item.id}
      className="flex min-w-0 flex-col gap-1 rounded-lg border border-warning/30 bg-warning-soft p-2.5 text-label [overflow-wrap:anywhere]">
      <p className="m-0 font-medium text-warning">在等你决定</p>
      <p className="m-0 text-foreground">{item.readerBrief?.question ?? item.title}</p>
      <a className="w-fit text-primary hover:underline" href={decisionRequestHref(projectId, item.id)}>去决定</a>
    </div>)}
    {(task.state === "in_progress" && !binding || assignmentState === "ready" && live) && <div className="flex flex-wrap items-center gap-2">
      {assignmentState === "ready" && live && <Button asChild size="compact" variant="primary"><a href={sessionHref(projectId, key!, taskOrigin(projectId, task, context.principal.actorId))}>进入对话</a></Button>}
      {task.state === "in_progress" && !binding && <Button size="compact" disabled={assignmentState !== "ready"} title={assignmentState === "ready" ? undefined : "先读到现在派给了谁，才能换人"}
        onClick={() => setBinding(true)}>{live ? "换人做" : "派人做"}</Button>}
      {(task.state === "in_progress" || awaitingConfirmation) && (olderAssignment || awaitingConfirmation
        ? <a href={runtimeHref} className="text-label text-primary hover:underline">{olderAssignment ? "上一版派单" : "确认接手"}</a>
        : <a href={recordHref} className="text-label text-primary hover:underline" onClick={event => {
          if (!reopenAssignmentRecord || currentPath() !== recordHref || event.button !== 0 ||
            event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          reopenAssignmentRecord();
        }}>接手记录</a>)}
    </div>}
    {task.state === "in_progress" && binding && assignmentState === "ready" && <BindAgentForm context={context} task={task} currentVersion={assignment?.version ?? 0}
      currentKey={live ? key : null} onDone={() => setBinding(false)} />}
  </div>;
}

/** Binds the task to one agent of its role, or changes the binding; shared by the right column and 运行与关联. */
export function BindAgentForm({ context, task, currentVersion, currentKey, onDone }: {
  context: MutationContext; task: Task; currentVersion: number; currentKey: string | null; onDone(): void;
}) {
  const choicesRead = useProjectQuery(context.projectId, ["task", task.id, "bindable-agents", task.owner], signal => bindableAgents(context.projectId, task.owner, signal));
  const choices = choicesRead.data?.items ?? [];
  // Agents of one role may share a shown name: the short identifier tells them apart in the list.
  const collisions = agentNameCollisions(choices);
  const [target, setTarget] = React.useState("");
  const [recipient, setRecipient] = React.useState("");
  const [reason, setReason] = React.useState("");
  // What the person saw when the form opened. If the task or its assignment changes meanwhile, the form refuses to
  // submit until they have looked at the latest content; the versions sent are always the ones they saw.
  // A version conflict rereads the project, so the latest assignment is on screen before the person decides.
  // Applied, now or when an unknown result is read back: the form folds away and the reread shows the binding.
  const command = useCommand(context, { taskVersion: task.version, assignmentVersion: currentVersion, currentKey: currentKey ?? "" },
    { onStale: context.onChanged, onApplied: onDone });
  const dirty = !!(target || recipient || reason);
  // The rule of every task form: an untouched form follows the latest content; a typed one waits for the person.
  React.useEffect(() => {
    if (!dirty && command.baselineChanged && !command.awaitingReread) command.rebase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, command.baselineChanged, command.awaitingReread]);
  const [tried, setTried] = React.useState(false);
  async function submit() {
    setTried(true);
    const chosen = choices.find(item => item.key === target);
    if (!chosen || !reason.trim() || overLimitText(reason, 4000) || overLimitText(recipient, 240)) return;
    await command.submit(seen => assignmentSetCommand(task.id, seen, { target: chosen.target, recipientActorId: recipient, reason }));
  }
  return <CommandFrame context={context} command={command} label="绑定智能体" submitLabel="保存绑定" dirty={dirty}
    permission="task" decision className="p-3"
    onSubmit={() => void submit()} onCancel={onDone} cancelLabel="取消"
    onRefill={() => { command.rebase(); setTarget(""); setRecipient(""); setReason(""); }}
    onKeep={() => { command.rebase(); if (target === currentKey) setTarget(""); }}
    keepNote="上面的“谁在做”已是最新读回；保留我的修改：选择、执行者和依据不变，按最新的分派核对。">
    {choicesRead.isPending && <p role="status" className="text-label text-muted-foreground">正在读取同一职责下可以承接的智能体…</p>}
    {choicesRead.error && <Notice tone="error">可选智能体暂不可读取：{errorText(choicesRead.error)}</Notice>}
    {choicesRead.data?.truncated && <Notice tone="waiting">智能体目录超过本次读取范围，下面只列出已读到的部分。</Notice>}
    {choicesRead.isSuccess && !choices.length && <p className="text-label text-text-secondary">没有读到承担本任务职责、且属于当前团队的智能体。可以先在团队分工里连接或归类智能体。</p>}
    {choices.length > 0 && <>
      <Field label="承接的智能体" error={tried && !target ? "请选择承接的智能体。" : undefined}>{control => <Select {...control} required value={target} onChange={event => setTarget(event.target.value)} className="w-full">
        <option value="">请选择</option>
        {choices.map(item => <option key={item.key} value={item.key} disabled={item.key === currentKey}>
          {agentDisplayName(item)}{collisions.has(item.key) ? `（标识 ${collisions.get(item.key)}）` : ""}{item.kind === "external" && !agentNameIsGenerated(item) ? " · 外部接入" : ""}{item.key === currentKey ? " · 当前" : ""}</option>)}
      </Select>}</Field>
      <Field label="指定执行者身份（可选）" hint="只填已核实的真实执行者身份；本人确认接手时按这个身份核验。" error={overLimitText(recipient, 240) ?? undefined}>{control => <Input {...control} value={recipient} onChange={event => setRecipient(event.target.value)} autoComplete="off" />}</Field>
      <Field label="分派依据" error={tried && !reason.trim() ? "请填写分派依据。" : overLimitText(reason, 4000) ?? undefined}>{control => <Textarea {...control} required value={reason} onChange={event => setReason(event.target.value)} rows={3} />}</Field>
    </>}
  </CommandFrame>;
}
