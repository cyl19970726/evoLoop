// The centre of a Task's page after the head (docs/frontend/pages/tasks.md 中间, design drawing WorkE): the completion
// conditions as a checklist, what follows when the Task closes, and what happened in order as a timeline with who did it.
// Each part draws records the page read (the Task, its revisions, its assignment history, its deliveries and uses, the
// open-work index the list beside it reads); a part whose record is not read says so in words.
import { useSyncExternalStore, type ReactNode } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { AgentAvatar, AvatarPlaceholder, Button, Chip, Icon, PersonAvatar, Timeline, cn, toneColor, type IconName, type TimelineItem } from "@evoloop/ui";
import { useQueryClient } from "@tanstack/react-query";
import { actorKind, actorText } from "../../shared/actorPresentation";
import { errorText } from "../../shared/api";
import { useDuties } from "../../shared/duties";
import { currentStageText } from "../../shared/leaderWorkLoad";
import { queryKeys, useProjectQuery } from "../../shared/query";
import { readAgent, agentNameKey } from "../../shared/agentRead";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { timingDuration, timingStageLabel, waitingParty } from "../../shared/taskTiming";
import { taskSectionHref } from "../../shared/taskNavigation";
import { phaseStatus } from "../../shared/taskStatus";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { date } from "../../shared/ui/shared";
import { agentLook } from "../sessions";
import { BriefText, useBriefFormatter } from "./TaskActor";
import { completionBoundaryFact } from "./acceptanceConventionPresentation";
import { assignmentKey, type ReadState } from "./taskFactsPresentation";
import { taskPhaseTone } from "./taskListPresentation";
import { completionStandings, conditionCount, dependentsOf, progressEvents, statusChip, type ProgressActor } from "./taskPagePresentation";
import { useRevisions } from "./TaskHistoryTab";
import { useAssignmentHistory } from "./TaskRuntimeTab";

/** A section of the centre: a heading with its icon in the running colour, and its body. */
export function CentreSection({ id, icon, title, meta, children, className, ...data }: {
  id: string; icon: IconName; title: string; meta?: ReactNode; children: ReactNode; className?: string; [key: `data-${string}`]: string;
}) {
  return <section aria-labelledby={id} className={cn("flex min-w-0 flex-col gap-2", className)} {...data}>
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <h2 id={id} className="flex items-center gap-2 text-figure font-semibold leading-(--leading-body) text-foreground"><Icon name={icon} size={20} className="text-running" />{title}</h2>
      {meta}
    </div>
    {children}
  </section>;
}

// Each top-level item of a list gets an empty dashed box: dashed because no record says whether that single condition is met (never an empty tick box
// that reads as "not met"). A numbered list keeps its numbers before the box.
const checklist = cn("[&>div>:is(ol,ul)>li]:relative [&>div>:is(ol,ul)>li]:my-2 [&>div>:is(ol,ul)>li]:pl-8 [&>div>ul]:list-none [&>div>ul]:pl-0",
  "[&>div>:is(ol,ul)>li]:before:absolute [&>div>:is(ol,ul)>li]:before:left-0 [&>div>:is(ol,ul)>li]:before:top-[0.3em] [&>div>:is(ol,ul)>li]:before:size-[18px]",
  "[&>div>:is(ol,ul)>li]:before:rounded-sm [&>div>:is(ol,ul)>li]:before:border-2 [&>div>:is(ol,ul)>li]:before:border-dashed [&>div>:is(ol,ul)>li]:before:border-figure-rest [&>div>:is(ol,ul)>li]:before:content-['']");

/** 完成条件: the conditions as written, as a checklist when they are one list, and what the records say about them as a whole. */
export function TaskConditions({ id, projectId, detail, note, actorId }: { id: string; projectId: string; detail: TaskDetail; note: ReactNode; actorId: string }) {
  const standings = completionStandings({
    deliveries: detail.deliveries ?? [], observations: detail.observations ?? [], closures: detail.closures ?? [],
    boundary: completionBoundaryFact(detail.proposal?.completionBoundary, detail.completion),
    who: actor => actorText(actor, actorId), when: at => date(at),
  });
  // Keep structured Markdown intact. Short prose conditions get one list item per statement.
  const acceptance = detail.task.acceptance.trim();
  const formatText = useBriefFormatter(projectId, acceptance, detail.proposal?.consumer ? [detail.proposal.consumer] : []);
  const plain = !/^(?:\s*[-+*#>|\d]|`{3}|~{3})/m.test(acceptance);
  const list = plain ? acceptance.split(/(?<=[。！？])|\n+/u).map(line => line.trim()).filter(Boolean).map(line => "- " + line).join("\n") : acceptance;
  const count = conditionCount(list);
  return <section aria-labelledby={id} className="grid min-w-0 gap-1 py-2.5 sm:grid-cols-[7em_minmax(0,1fr)] sm:gap-4" data-task-acceptance="">
    <div><h2 id={id} className="text-figure font-semibold">完成条件</h2>
      {count !== null && <small className="text-caption text-muted-foreground" data-condition-count={count}>{count} 条</small>}</div>
    <div className="min-w-0">
    <MarkdownBody readableIds formatText={formatText} source={list} identity={`task-acceptance-${detail.revision.id}`} projectId={projectId} topHeading={3} refLinks
      className={count !== null ? checklist : undefined} />
    <div className="flex min-w-0 flex-col gap-1.5" data-condition-records="">
      <p className="text-caption text-muted-foreground">逐条是否满足没有记录，所以不打勾。已记录的是：</p>
      <div className="flex min-w-0 flex-wrap gap-1.5">{standings.map(item => <Chip key={item.key} tone={item.tone} icon={<Icon name={item.icon} size={16} />}
        className="max-w-full" data-condition-record={item.key}><span className="min-w-0 [overflow-wrap:anywhere]"><BriefText projectId={projectId} text={item.text} actors={[...(detail.observations ?? []).map(row => row.observer), ...(detail.closures ?? []).map(row => row.actorId)]} /></span></Chip>)}</div>
      <p className="text-caption text-muted-foreground">{note}</p>
    </div></div>
  </section>;
}

type IndexRead = { first?: unknown; page?: LeaderWorkPage<LeaderWorkTask>; problem?: string } | undefined;

/**
 * The open-work index as the task list beside this page read it (useTaskList, "tasks" › "leader-index"), from the cache only: this page never starts
 * that read, so it never reads the index twice. Null when the list has not read it.
 */
function useListedIndex(projectId: string): { items: LeaderWorkTask[]; complete: boolean; stale: boolean } | "pending" | "failed" {
  const client = useQueryClient();
  const prefix = queryKeys.project(projectId, "tasks", "leader-index");
  // A snapshot is the cached answer itself (the same object until the list reads again) or a word, so it stays stable between renders.
  const snapshot = (): IndexRead | "pending" | "failed" => {
    const queries = client.getQueryCache().findAll({ queryKey: prefix });
    const answered = queries.map(query => query.state.data as IndexRead).find(data => Array.isArray(data?.page?.items));
    return answered ?? (queries.some(query => query.state.status === "error") ? "failed" : "pending");
  };
  const data = useSyncExternalStore(listener => client.getQueryCache().subscribe(listener), snapshot);
  // The list's last reread failed and its earlier answer is still in the cache: what is listed from it is the earlier answer, and is said to be.
  const stale = useSyncExternalStore(listener => client.getQueryCache().subscribe(listener),
    () => client.getQueryCache().findAll({ queryKey: prefix }).some(query => query.state.status === "error" && Array.isArray((query.state.data as IndexRead)?.page?.items)));
  if (typeof data === "string" || !data?.page) return typeof data === "string" ? data : "pending";
  return { items: data.page.items, complete: !data.problem && !data.page.nextCursor && !data.page.partial, stale };
}

/** 关闭后下一步: open Tasks that list this one as a prerequisite. Nothing when no record says any; no order is made up. */
export function TaskAfterClose({ id, projectId, taskId, closed }: { id: string; projectId: string; taskId: string; closed: boolean }) {
  const read = useListedIndex(projectId);
  const index = typeof read === "string" ? null : read;
  const dependents = index ? dependentsOf(taskId, index.items) : [];
  // Nothing while the list is still being read, and nothing when it is read whole, its last reread has not failed, and no
  // Task waits on this one: a stale answer (the reread that would confirm it is current has failed) still says so, never
  // silently vanishing as if "nothing waits" were freshly confirmed.
  if (read === "pending" || (index && !dependents.length && index.complete && !index.stale)) return null;
  return <CentreSection id={id} icon="next" title="关闭后下一步" data-task-after={read === "failed" ? "unread" : dependents.length ? "listed" : "partial"}>
    {!index ? <p className="text-label text-muted-foreground">未完成任务的列表没有读到，在等这项任务的工作暂不能列出。</p>
      : !dependents.length ? <p className="text-label text-muted-foreground">已读到的未完成任务里没有在等它的；{index.stale ? "最近一次重新读取失败，这是上次读回的，当前待核对。" : "列表没有读全，不能说没有。"}</p>
      : <>
        <p className="text-caption text-muted-foreground">按前置记录，下面的任务在等这项任务{closed ? "（它已关闭）" : "关闭"}；先后没有记录，按列表的顺序列出。{index.stale && <span className="text-warning" data-after-stale=""> 列表重新读取失败，这是上次读回的，当前待核对。</span>}</p>
        <ul className="flex min-w-0 flex-col gap-1.5">{dependents.map(item => {
          const status = phaseStatus[item.phase];
          const look = statusChip[status.tone];
          const tint = taskPhaseTone(item.phase);
          return <li key={item.taskId}><a href={taskSectionHref(projectId, item.taskId)} data-dependent={item.taskId}
            className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-md border border-border bg-raised px-3 text-foreground outline-none transition-colors duration-150 hover:bg-accent focus-visible:shadow-[var(--focus-ring)]">
            <Icon name={look.icon} size={16} className="text-muted-foreground" style={tint ? { color: toneColor(tint) } : undefined} />
            <span className="min-w-0 flex-1 truncate">{item.title}</span>
            <Chip tone={tint ?? look.tone}>{status.label}</Chip>
          </a></li>;
        })}</ul>
        {!index.complete && <p className="text-caption text-muted-foreground">未完成任务没有读全，可能还有任务在等它。</p>}
      </>}
  </CentreSection>;
}

/** Who did it, at timeline size: a person's initial, a system square for 自动执行方 and 日程, a dashed seat for an identity without a name. */
function ActorAvatar({ actorId, me }: { actorId: string | null; me: string }) {
  const kind = actorKind(actorId, me);
  if (kind === "worker" || kind === "schedule") return <span aria-hidden="true" className="inline-flex size-6 items-center justify-center rounded-(--radius-pill) bg-foreground text-background">
    <Icon name={kind === "schedule" ? "calendar" : "cycle"} size={14} strokeWidth={2.2} /></span>;
  if (kind === "opaque" || kind === "missing") return <AvatarPlaceholder size={24} label={actorText(actorId, me)} />;
  return <PersonAvatar name={kind === "me" ? "我" : actorId!} self={kind === "me"} size={24} />;
}

/** An agent at timeline size, in its duty's colour, figure and shape once its record is read. */
function AgentMark({ projectId, agentKey }: { projectId: string; agentKey: string }) {
  const read = useProjectQuery(projectId, agentNameKey(agentKey), signal => readAgent(projectId, agentKey, signal));
  const duties = useDuties(projectId);
  // Until the record is read the avatar is the grey person: it claims no duty.
  const look = read.data ? agentLook(read.data, duties.toneOf) : null;
  return <AgentAvatar glyph={look?.glyph} tone={look?.tone} shape={look?.shape} ground="panel" size={24} />;
}

function AgentNameText({ projectId, agentKey }: { projectId: string; agentKey: string }) {
  const read = useProjectQuery(projectId, agentNameKey(agentKey), signal => readAgent(projectId, agentKey, signal));
  return <>{read.data ? agentDisplayName(read.data) : read.isError ? "智能体（名称暂不可读）" : "智能体（读取名称…）"}</>;
}

const shown = 8;

/** 进展: what happened, oldest first, with who did it, ending in the step in progress. The full record stays in 历史. */
export function TaskProgressTimeline({ projectId, detail, leader, leaderState, actorId, historyHref, openHistory, currentInHeader = false }: {
  projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; leaderState: ReadState; actorId: string; historyHref: string; openHistory(): void; currentInHeader?: boolean;
}) {
  const task = detail.task;
  const revisions = useRevisions(projectId, task.id, task.version);
  const assignments = useAssignmentHistory(projectId, task.id);
  const duties = useDuties(projectId);
  const events = progressEvents({
    revisions: revisions.data?.map(row => row.revision) ?? null, assignments: assignments.data?.items ?? null,
    deliveries: detail.deliveries ?? [], observations: detail.observations ?? [], closures: detail.closures ?? [], agentKey: assignmentKey,
  });
  const who = (actor: ProgressActor) => actor.kind === "agent" ? <AgentNameText projectId={projectId} agentKey={actor.key} /> : actorText(actor.actorId, actorId);
  const items: TimelineItem[] = events.slice(-shown).map(event => ({
    avatar: event.who.kind === "agent" ? <AgentMark projectId={projectId} agentKey={event.who.key} /> : <ActorAvatar actorId={event.who.actorId} me={actorId} />,
    title: <span data-progress-event={event.key.split(":")[0]}><span className="font-semibold">{who(event.who)}</span> {event.text}{event.object && <> <AgentNameText projectId={projectId} agentKey={event.object.key} /></>}</span>,
    meta: <span className="font-numeric tabular-nums">{date(event.at)}</span>,
  }));
  const open = task.state === "todo" || task.state === "in_progress";
  const timing = leader?.timing;
  if (open && !currentInHeader && leaderState === "ready" && leader && timing) {
    const waiting = timing.current.waitingFor;
    const tone = waiting.kind === "session" ? duties.toneOf(task.owner) ?? "running" : waiting.kind === "unknown" ? "idle" : "waiting";
    items.push({
      current: true, tone,
      title: <span data-progress-event="now">{currentStageText(timing.current.stage, leader.phase, timingStageLabel[timing.current.stage] ?? "阶段未知")} · 等{waitingParty(waiting)}</span>,
      meta: <>现在 · 已 {timingDuration(timing.current.elapsedMs)}</>,
    });
  }
  const earlier = Math.max(0, events.length - shown);
  const unread = [revisions.error && !revisions.data ? `修订历史（${errorText(revisions.error)}）` : "", assignments.error && !assignments.data ? `分派记录（${errorText(assignments.error)}）` : ""].filter(Boolean);
  const reading = (revisions.isPending || assignments.isPending) && !unread.length;
  return <div className="flex min-w-0 flex-col gap-3" data-task-timeline="">
    {earlier > 0 && <p className="text-caption text-muted-foreground">更早的 {earlier} 条没有列出。<a className="text-primary hover:underline" href={historyHref}
      onClick={event => { event.preventDefault(); openHistory(); }}>在历史里看全部</a></p>}
    {items.length ? <Timeline items={items} label="进展" /> : !reading && <p className="text-label text-muted-foreground">还没有可以列出的进展记录。</p>}
    {open && leaderState === "failed" && <p className="text-caption text-muted-foreground" data-progress-now="unread">现在走到哪一步没有读到：当前工作安排暂不可读取。</p>}
    {reading && <p role="status" className="text-caption text-muted-foreground">正在读取修订与分派记录…</p>}
    {unread.length > 0 && <p className="text-caption text-warning" data-progress-unread="">没有读到{unread.join("、")}，进展里缺这部分；交付与验收照常列出。
      <Button variant="link" className="ml-1 text-caption" onClick={() => { void revisions.refetch(); void assignments.refetch(); }}>重新读取</Button></p>}
    {assignments.data?.nextCursor && <p className="text-caption text-muted-foreground">分派记录只读了第一页，更早的分派在“运行与关联”。</p>}
  </div>;
}
