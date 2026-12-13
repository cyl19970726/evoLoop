// 工作 › 任务 (`/work`, docs/frontend/pages/tasks.md 列表页), drawn from the canvas design Work: the page head with how many are open and
// 新建任务; one panel whose bar splits the open Tasks by whose hands they are in, with a legend that jumps to each group; the milestone chips
// and the search on one line (the rest of the filters folded into 更多筛选); then one panel of rows grouped the way 今天 groups them
// (shared/taskGroups), each row saying the title, its milestone and how it came about, the one sentence of whose hands it is in
// (TaskCurrentResponsibility, word for word as 今天 and the task page say it) with a meter of how long it has waited, who is doing it, and the
// latest change, and under the sentence how many things the Task has for someone to follow up (a link to them on its page). Another state than
// 没关的 is one group named by that state. The closed Tasks are one line at the end; the team's capacity is folded under it.
import React from "react";
import { plainNames } from "../../shared/actorNames";
import type { Task, TaskAttentionFollowUp } from "@evoloop/contracts";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Button, CollapsibleRow, EmptyState, ErrorState, Input, LoadingState, Meter, Select, StackedBar, cn, toneColor, type Tone } from "@evoloop/ui";
import { api, errorText } from "../../shared/api";
import { leaderProjectionMatchesTask } from "../../shared/leaderWorkLoad";
import { scheduleRevisions } from "../../shared/scheduleSource";
import { useProjectQuery } from "../../shared/query";
import { completedInLastDay, groupList, laterWait, listGroupLabels, listGroupTones, plannedStart, returnedObservations, waitingForReassignment, type ListGroup } from "../../shared/taskGroups";
import { originKind, useHumanCheck, type HumanCheck } from "../../shared/taskSource";
import { dayKeyOf, shortWhen } from "../../shared/dayTime";
import { returnReason } from "../../shared/readerText";
import { taskObservationHref } from "../../shared/taskNavigation";
import { useMinuteNow } from "../../shared/useMinuteNow";
import { OriginChip } from "../../shared/ui/OriginChip";
import { readReportTaskFacts, type ReportTaskFacts } from "../../shared/taskFacts";
import { pageLink, pageMuted, pagePanel } from "../../shared/ui/pageBlocks";
import { href } from "../../shared/ui/shared";
import { phaseStatus } from "../../shared/taskStatus";
import { cognitionSummary } from "../../shared/workStatusPresentation";
import { sessionHref } from "../sessions";
import { CapacitySummary, teamSummary, useAgentNames } from "./TaskReconciliation";
import { emptyListText, ListFooter, ReviewFilter, TaskListNotices } from "./TaskRail";
import { TaskActor } from "./TaskActor";
import { personalWork, assignmentSessionKey, defaultTaskListView, isClosedTask, matchingProjection, taskSorts, type TaskListView } from "./taskExperience";
import { kindFilterLabels, sortLabels, stateFilterLabels } from "./taskListModel";
import type { TaskMilestones } from "./taskMilestones";
import { tableOrigin } from "./taskOrigin";
import { latestChangePresentation } from "./taskWorkspacePresentation";
import { scheduledShort } from "./taskTimingPresentation";
import { closedTaskLine, TaskCurrentResponsibility } from "./TaskCurrentResponsibility";
import { currentFollowUpTask } from "./taskFollowUp";
import { attentionHref, attentionPageLimit, openAttentionCounts, readOpenAttention } from "./taskAttentionRead";
import type { TaskListRead } from "./useTaskList";

type Facts = ReadonlyMap<string, ReportTaskFacts> | undefined;
/**
 * The groups the rows fall in: whose hands (shared with 今天), two the list alone has for records it cannot place yet, and `state` — the one group
 * of a list of another state than 没关的 (已关闭, 全部…), named by that state.
 */
type RowGroup = ListGroup | "unknown" | "cognition" | "state" | "submitted" | "returned";
const rowGroupLabels: Readonly<Record<RowGroup, string>> = { ...listGroupLabels,
  submitted: "等我核对提交的证据", returned: "等我核对退回原因并重新安排", unknown: "来源与状态待核对", cognition: "判断与接续记录", state: "所选状态" };
const rowGroupTones: Readonly<Record<RowGroup, Tone>> = { ...listGroupTones,
  submitted: "sky", returned: "waiting", unknown: "idle", cognition: "idle", state: "idle" };
/** The grey groups keep the heading's quiet colour; the rest are said in their tone. */
const quietGroups = new Set<RowGroup>(["unassigned", "other", "later", "unknown", "cognition", "state"]);
/** The heading of the one group of another state: the state's own name (全部 for all of them). */
const stateGroupLabel = (filter: string) => filter === "all" ? "全部" : stateFilterLabels[filter] ?? "所选状态";
interface Row { task: Task; item: LeaderWorkTask | undefined; followUp: TaskAttentionFollowUp | null; later: ReturnType<typeof laterWait> }

/** Facts are read for the open Tasks only, and at most this many at once (each one is three or four reads). */
const factLimit = 80;

/** When a scheduled Task is set to start (shared/taskGroups.plannedStart, as 今天 reads it). */
function executeAt(facts: ReportTaskFacts | undefined): string | null {
  return plannedStart(facts?.timing, facts);
}

/** The closed Tasks for the line at the end: how many, and how many were 完成 in the last 24 hours as 今天 counts them (shared/taskGroups.completedInLastDay). */
function useClosedSummary(projectId: string, enabled: boolean) {
  return useProjectQuery(projectId, ["tasks", "closed-summary"], async signal => {
    const client = api();
    const now = Date.now(), seen = new Set<string>();
    let cursor: string | undefined, closed: number | null = null, lastDay = 0;
    for (let i = 0; i < 10; i += 1) {
      const page = await client.leaderWork(projectId, "tasks", cursor, true, signal) as LeaderWorkPage<LeaderWorkTask>;
      closed ??= (page.counts.closed ?? 0) + (page.counts.cancelled ?? 0);
      for (const item of page.items) if (completedInLastDay(item, now)) lastDay += 1;
      cursor = page.nextCursor ?? undefined;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    }
    return { closed: closed ?? 0, lastDay, complete: !cursor };
  }, { enabled, retry: false });
}

/** A link that changes the list's view in place (a history entry, so Back returns), and still opens the same list in a new tab. */
function ViewLink({ to, onGo, className, children, ...props }: { to: string; onGo(): void; className?: string; children: React.ReactNode } & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick">) {
  return <a href={to} className={className} {...props} onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onGo();
  }}>{children}</a>;
}

export function TaskList({ projectId, list, view, onView, linkFor, listHref, actorId, canRespond, active, milestones, openCount, createHref }: {
  projectId: string; list: TaskListRead; view: TaskListView;
  /** Change the view; `push` adds a history entry (a chosen milestone, the closed list). */
  onView(patch: Partial<TaskListView>, options?: { push?: boolean }): void;
  linkFor(taskId: string): string; listHref(patch: Partial<TaskListView>): string;
  actorId: string; canRespond: boolean; active: boolean; milestones: TaskMilestones; openCount: string | null; createHref: string;
}) {
  const open = view.filter === "open";
  const now = useMinuteNow(active);
  // The registration facts of the open Tasks (how each came about, a return's reason, a start time agreed for later): the read 今天 makes, for
  // the Tasks this list holds. Unread facts never hold a row back: the row says 来源未读回 until they come.
  const allOpenItems = list.tasks.flatMap(task => {
    const item = matchingProjection(task, list.projections[task.id]);
    return item && !isClosedTask(item.taskState) ? [item] : [];
  });
  const openItems = allOpenItems.slice(0, factLimit);
  const factKey = openItems.map(item => `${item.taskId}:${item.currentRevisionId}:${item.workChangeSequence}`).join(",");
  const factRead = useProjectQuery(projectId, ["tasks", "list-facts", factKey], signal => readReportTaskFacts(projectId, openItems, new Map(), signal),
    { enabled: active && openItems.length > 0, retry: false, keepPrevious: true });
  const facts: Facts = factRead.data;
  // The follow-up record of each open Task: a next check set ahead puts the Task under 约好以后再看, as 今天 leaves it out of today's work.
  const followUps = useProjectQuery(projectId, ["tasks", "list-follow-ups", factKey], async signal => {
    const client = api(), checks = new Map<string, TaskAttentionFollowUp>();
    for (let offset = 0; offset < openItems.length; offset += 8) {
      signal.throwIfAborted();
      await Promise.all(openItems.slice(offset, offset + 8).map(async item => {
        const followUp = (await client.taskFollowUp(projectId, item.taskId).catch(() => null))?.followUp;
        if (followUp?.taskId === item.taskId && followUp.taskRevisionId === item.currentRevisionId) checks.set(item.taskId, followUp);
      }));
    }
    return checks;
  }, { enabled: active && openItems.length > 0, retry: false, keepPrevious: true });
  const closedSummary = useClosedSummary(projectId, active && !list.loading);
  // What each Task has for someone to follow up (a stage overdue, activity without progress, a delivery nobody used): one read for the project.
  const attention = useProjectQuery(projectId, ["tasks", "open-attention"], signal => readOpenAttention(projectId, signal), { enabled: active, retry: false, keepPrevious: true });
  const followCounts = attention.data ? openAttentionCounts(attention.data.items, list.tasks) : null;
  const rowOf = (task: Task): Row => {
    const item = matchingProjection(task, list.projections[task.id]);
    const recorded = followUps.data?.get(task.id);
    const followUp = recorded?.taskRevisionId === item?.currentRevisionId ? recorded ?? null : null;
    return { task, item, followUp, later: item && !isClosedTask(item.taskState)
      ? laterWait(item, { nextCheckAt: followUp?.nextCheckAt, executeAt: executeAt(facts?.get(task.id)) }, now) : null };
  };
  const primary = list.groups.primary.map(rowOf);
  const placed = primary.filter((row): row is Row & { item: LeaderWorkTask } => !!row.item && !isClosedTask(row.item.taskState));
  // In the review queue, say which decision is next. Preserve the separate group for work agreed for later.
  const byResponsibility = groupList(placed).flatMap<{ group: RowGroup; rows: Row[] }>(entry => {
    if (view.scope !== "review" || entry.group !== "other") return [entry];
    return (["submitted", "returned"] as const).map(group => ({
      group, rows: entry.rows.filter(row => row.item.personalHandoff?.state === group),
    })).filter(group => group.rows.length);
  });
  const groups: { group: RowGroup; rows: Row[] }[] = open
    ? [...byResponsibility, ...primary.length > placed.length ? [{ group: "unknown" as const, rows: primary.filter(row => !placed.some(other => other.task.id === row.task.id)) }] : []]
    : primary.length ? [{ group: "state" as const, rows: primary }] : [];
  if (list.groups.unknown.length) groups.push({ group: "unknown", rows: list.groups.unknown.map(rowOf) });
  if (list.groups.cognition.length) groups.push({ group: "cognition", rows: list.groups.cognition.map(rowOf) });
  const merged = [...groups.reduce((all, entry) => all.set(entry.group, [...all.get(entry.group) ?? [], ...entry.rows]), new Map<RowGroup, Row[]>())]
    .map(([group, rows]) => ({ group, rows }));
  const shown = merged.reduce((all, entry) => all + entry.rows.length, 0);
  // The bars compare the work that should move now: a Task parked for days until an agreed time would flatten every other bar, so it is left out of the scale.
  const longest = Math.max(0, ...merged.filter(entry => entry.group !== "later").flatMap(entry => entry.rows.map(row => row.item?.timing?.current.elapsedMs ?? 0)));
  const agents = useAgentNames(projectId, merged.flatMap(entry => entry.rows.flatMap(row => row.item ? [assignmentSessionKey(row.item)] : [])).filter((key): key is string => !!key));
  // The row a link came back with (an agent page's 返回 names it) is marked and brought into sight once.
  const marked = React.useRef("");
  React.useEffect(() => {
    if (!view.selected || marked.current === view.selected || list.loading) return;
    const row = document.querySelector<HTMLElement>(`[data-task-row="${CSS.escape(view.selected)}"]`);
    if (!row) return;
    marked.current = view.selected;
    row.scrollIntoView({ block: "center" });
  }, [view.selected, list.loading, shown]);
  const isHuman = useHumanCheck(projectId, active);
  const context = { projectId, actorId, canRespond, facts, isHuman, linkFor, agents, longest, selected: view.selected, now, statuses: list.statuses, followCounts };
  const labelOf = (group: RowGroup) => group === "state" ? stateGroupLabel(view.filter) : rowGroupLabels[group];
  const empty = !list.loading && !list.firstError && !list.searching && !list.awaitingAssignments && !list.searchError && !shown;

  return <div data-ui="" data-task-list="" className="mx-auto flex w-full max-w-[1168px] flex-col gap-7 px-6 pb-16 pt-10 max-compact:gap-6 max-compact:px-4 max-compact:pt-6">
    <header className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-auto flex-wrap items-baseline gap-x-3">
          <h1 tabIndex={-1} className="m-0 font-semibold leading-(--leading-tight) text-foreground outline-none text-display max-compact:text-title">任务</h1>
          {openCount && <span className="text-date text-primary" data-open-count="">{openCount}</span>}
        </div>
        <Button asChild variant="primary"><a href={createHref}>新建任务</a></Button>
      </div>
      {open && <Overview groups={merged} loading={list.loading} />}
      <Filters list={list} view={view} onView={onView} listHref={listHref} milestones={milestones} />
    </header>

    <section aria-label={open ? "没关的任务" : `${stateFilterLabels[view.filter] ?? "所选状态"}的任务`} className="flex min-w-0 flex-col gap-3">
      <TaskListNotices list={list} query={view.query.trim()} />
      {list.loading && <LoadingState lines={5} label="正在读取任务" />}
      {list.firstError && <ErrorState title="任务列表读取失败" happened={list.firstError} next="可以重新读取；读取失败不代表没有任务。" action={<Button size="compact" onClick={list.reread}>重新读取</Button>} />}
      {!open && !list.loading && <p className={cn(pageMuted, "m-0 flex flex-wrap gap-x-3")}>
        <span>正在看：{stateFilterLabels[view.filter] ?? view.filter}的任务</span>
        <ViewLink className={pageLink} to={listHref({ filter: "open", phase: "", milestone: "" })} onGo={() => onView({ filter: "open", phase: "", milestone: "" }, { push: true })}>回到没关的任务</ViewLink>
      </p>}
      {shown > 0 && <>
        <div aria-hidden="true" className="flex gap-6 px-4 text-caption text-muted-foreground max-compact:hidden compact:px-4.5">
          <span className="flex-[999_1_300px]">任务 · 属于哪个里程碑 · 怎么来的</span>
          <span className="flex-[1_1_240px]">现在卡在谁手里</span>
          <span className="flex-[0_0_140px]">谁在做</span>
          <span className="flex-[0_0_100px] text-right">最近一次变化</span>
        </div>
        <div className={cn(pagePanel, "pb-1.5")} data-task-groups="">
          {merged.map(({ group, rows }) => <div key={group} id={`work-group-${group}`} role="group" aria-labelledby={`work-group-${group}-title`} data-task-group={group} className="scroll-mt-4">
            <h2 id={`work-group-${group}-title`} style={{ color: quietGroups.has(group) ? undefined : toneColor(rowGroupTones[group]) }}
              className="m-0 pb-1 pt-4 text-caption font-semibold tracking-wide text-muted-foreground">{labelOf(group)} · {rows.length}</h2>
            <ul className="m-0 list-none divide-y divide-border border-t border-border p-0">
              {rows.map(row => <TaskRow key={row.task.id} row={row} group={group} {...context} />)}
            </ul>
          </div>)}
        </div>
      </>}
      {open && !list.loading && allOpenItems.length > factLimit && <p className={cn(pageMuted, "m-0")} data-fact-limit="">
        来源和约好再看的时间只读了前 {factLimit} 项（没关的共 {allOpenItems.length} 项）；其余的行写“来源未读回”，也不会归到“约好以后再看”。</p>}
      {!list.loading && attention.error && <p className={cn(pageMuted, "m-0")} role="status" data-attention-unread="">要跟进的事项没读回，行上暂不标；打开任务仍能看到。</p>}
      {!list.loading && attention.data && !attention.data.complete && <p className={cn(pageMuted, "m-0")} role="status" data-attention-partial="">
        要跟进的事项只读了前 {attentionPageLimit * 100} 项，没标出的任务可能也有；打开任务能看全。</p>}
      {empty && <EmptyState {...emptyListText(list, view)}
        action={<Button size="compact" onClick={() => onView({ query: "", filter: "open", kind: "all", scope: "all", phase: "", milestone: "" })}>清除筛选</Button>} />}
      {!list.loading && !list.firstError && (!list.openList?.complete || list.hasMore) && <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
        <ListFooter list={list} matched={list.visible.length} />
        {list.hasMore && <Button size="compact" disabled={list.loadingMore || list.searching} onClick={() => void list.loadMore()}>{list.loadingMore || list.searching ? "加载中…" : "加载更多"}</Button>}
      </div>}
    </section>

    {open && <section aria-label="已关闭的任务" data-closed-line="" className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border bg-muted px-4.5 py-3.5 text-small">
      <span className="flex-[1_1_320px] text-text-secondary">{closedSummary.data
        ? <>已关闭的 {closedSummary.data.closed} 项不在上面。{closedSummary.data.complete ? `过去 24 小时完成 ${closedSummary.data.lastDay} 项。` : ""}</>
        : closedSummary.error ? "已关闭的任务不在上面；个数暂未读回。" : "已关闭的任务不在上面。"}</span>
      <ViewLink className={pageLink} to={listHref({ filter: "closed", phase: "", milestone: "" })} onGo={() => onView({ filter: "closed", phase: "", milestone: "" }, { push: true })}>看已关闭的任务</ViewLink>
    </section>}
    <Team projectId={projectId} actorId={actorId} />
  </div>;
}

/** The bar of the open Tasks by whose hands they are in, and the legend under it: each name and count jumps to its group below. */
function Overview({ groups, loading }: { groups: { group: RowGroup; rows: Row[] }[]; loading: boolean }) {
  const total = groups.reduce((all, entry) => all + entry.rows.length, 0);
  if (loading || !total) return null;
  // Work agreed for later is the bar's own track (the quiet end), not a coloured stretch: it is not in anyone's hands now.
  const segments = groups.filter(entry => entry.group !== "later").map(entry => ({ value: entry.rows.length, tone: rowGroupTones[entry.group], label: rowGroupLabels[entry.group] }));
  return <div className={cn(pagePanel, "flex flex-col gap-2.5 py-3.5")} data-task-overview="">
    <StackedBar label={`${total} 项没关的任务`} total={total} segments={segments} />
    <p className="m-0 flex flex-wrap gap-x-5 gap-y-1.5 text-label text-text-secondary">
      {groups.map(({ group, rows }) => <a key={group} href={`#work-group-${group}`} data-overview-group={group}
        style={quietGroups.has(group) ? undefined : { color: toneColor(rowGroupTones[group]) }}
        className={cn("rounded-sm outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]", group === "later" || group === "other" || group === "cognition" ? "text-muted-foreground" : "")}>
        {rowGroupLabels[group]} <span className="tabular-nums">{rows.length}</span></a>)}
    </p>
  </div>;
}

/** The milestone chips and the search; the other filters and the sort are folded into 更多筛选 (open whenever one is on). */
function Filters({ list, view, onView, listHref, milestones }: { list: TaskListRead; view: TaskListView; onView(patch: Partial<TaskListView>, options?: { push?: boolean }): void;
  listHref(patch: Partial<TaskListView>): string; milestones: TaskMilestones }) {
  const narrowed = view.kind !== defaultTaskListView.kind || view.sort !== defaultTaskListView.sort || view.scope === "mine" ||
    (view.filter !== "open" && view.filter !== "closed") || !!view.phase;
  const [moreOpen, setMoreOpen] = React.useState(narrowed);
  React.useEffect(() => { if (narrowed) setMoreOpen(true); }, [narrowed]);
  // The chips count the open Tasks of each milestone, from the same read as the list; a milestone with none open is left out, unless chosen.
  const counts = new Map<string, number>(), names = new Map<string, string>();
  let openTotal = 0;
  for (const task of list.tasks) {
    const item = matchingProjection(task, list.projections[task.id]);
    if (!item || isClosedTask(item.taskState)) continue;
    openTotal += 1;
    const id = item.stage?.stageId ?? "none";
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (item.stage && !names.has(id)) names.set(id, plainNames(item.stage.shortName.trim()));
  }
  const chosen = view.filter === "open" ? view.milestone : "";
  const listed = [...milestones.options.map(option => option.id), ...names.keys()]
    .filter((id, index, all) => all.indexOf(id) === index && (counts.has(id) || id === chosen));
  const nameOf = (id: string) => milestones.options.find(option => option.id === id)?.name || names.get(id) || "名称未登记";
  const chips = [
    { id: "", name: "全部", count: view.filter === "open" ? openTotal : null },
    ...listed.map(id => ({ id, name: nameOf(id), count: counts.get(id) ?? 0 })),
    ...counts.has("none") || chosen === "none" ? [{ id: "none", name: "不属于里程碑", count: counts.get("none") ?? 0 }] : [],
    ...chosen && chosen !== "none" && !listed.includes(chosen) ? [{ id: chosen, name: nameOf(chosen), count: 0 }] : [],
  ];
  const chip = "inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-3 py-1 text-label no-underline outline-none transition-colors focus-visible:shadow-[var(--focus-ring)]";
  return <div className="flex min-w-0 flex-col gap-2">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="mr-1 text-caption text-muted-foreground" id="work-milestone-label">里程碑</span>
      <nav aria-labelledby="work-milestone-label" className="contents" data-milestone-chips="">
        {chips.map(({ id, name, count }) => {
          const on = view.filter === "open" ? chosen === id : false;
          return <ViewLink key={id || "all"} to={listHref({ milestone: id, filter: "open", phase: "" })} onGo={() => onView({ milestone: id, filter: "open", phase: "" }, { push: true })}
            aria-current={on ? "true" : undefined} data-milestone-chip={id || "all"} title={name}
            style={on ? { "--tone": toneColor("blue") } as React.CSSProperties : undefined}
            className={cn(chip, "max-w-full", on ? "tone-wash text-accent-strong" : "border-border text-text-secondary hover:bg-field hover:text-foreground")}>
            <span className="truncate">{name}</span>{count !== null && <span className={cn("tabular-nums", on ? "text-accent-strong" : "text-muted-foreground")}>{count}</span>}
          </ViewLink>;
        })}
      </nav>
      {/* The chips show which milestone is chosen by their look; a screen reader hears it once, here (visually hidden). */}
      <p className="sr-only" role="status" data-milestone-filter="">{!chosen ? "" : chosen === "none" ? "只列不属于任何里程碑的未关闭任务" : `只列里程碑“${nameOf(chosen)}”名下的未关闭任务`}</p>
      <span className="flex-auto" />
      <ReviewFilter list={list} view={view} onView={patch => onView(patch, { push: true })} />
      <Input type="search" aria-label="搜索任务" placeholder="搜任务名" value={view.query} onChange={event => onView({ query: event.target.value })}
        className="h-8 w-48 text-label max-compact:w-full max-compact:text-body" />
    </div>
    <details open={moreOpen} onToggle={event => setMoreOpen(event.currentTarget.open)} data-more-filters="" className="min-w-0">
      <summary className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-caption text-muted-foreground outline-none hover:text-text-secondary focus-visible:shadow-[var(--focus-ring)]">
        更多筛选{narrowed && <span className="text-text-secondary">（有筛选在用）</span>}</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="compact" variant="ghost" aria-pressed={view.scope === "mine"} className={cn("rounded-md font-normal text-text-secondary",
          view.scope === "mine" && "bg-accent font-semibold text-foreground hover:bg-accent")} onClick={() => onView({ scope: view.scope === "mine" ? "all" : "mine" })}>
          我的承接{list.mineCount > 0 && <span className="tabular-nums text-muted-foreground">{list.mineCount}</span>}
        </Button>
        <Select compact aria-label="任务状态筛选" value={view.filter} onChange={event => onView({ filter: event.target.value, phase: "", milestone: "" })}>
          {Object.entries(stateFilterLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Select compact aria-label="任务类型筛选" value={view.kind} onChange={event => onView({ kind: event.target.value })}>
          {Object.entries(kindFilterLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Select compact aria-label="任务排序" value={view.sort} onChange={event => onView({ sort: event.target.value as TaskListView["sort"] })}>
          {taskSorts.map(sort => <option key={sort} value={sort}>排序：{sortLabels[sort]}</option>)}
        </Select>
        {view.phase && view.filter === "open" && <span className="flex items-center gap-1.5 text-caption text-text-secondary" data-phase-filter="">
          只看{view.phase === "review_acknowledged" ? "项目负责人核对过" : view.phase === "review_deferred" ? "项目负责人暂缓"
            : Object.hasOwn(phaseStatus, view.phase) ? phaseStatus[view.phase as keyof typeof phaseStatus].label : "所选阶段"}的任务
          <Button variant="link" onClick={() => onView({ phase: "" })}>看全部</Button></span>}
      </div>
      {view.sort !== "default" && <p className="m-0 mt-1.5 text-caption text-muted-foreground" data-sort-scope="">
        按{sortLabels[view.sort]}排序作用于{list.openList ? "全部未关闭的" : "已载入的"} {list.tasks.length} 项{list.hasMore ? "，后续页尚未载入" : ""}；没有这项数据的任务排在最后。分组不变，组内按这个顺序。</p>}
    </details>
  </div>;
}

interface RowContext {
  projectId: string; actorId: string; canRespond: boolean; facts: Facts; isHuman: HumanCheck; linkFor(taskId: string): string;
  agents: ReturnType<typeof useAgentNames>; longest: number; selected: string; now: number; statuses: TaskListRead["statuses"];
  /** How many open things each Task has to follow up on its current revision; null until read. */
  followCounts: ReadonlyMap<string, number> | null;
}

function ScheduledOrigin({ projectId, facts }: { projectId: string; facts?: ReportTaskFacts | undefined }) {
  const origin = facts?.origin;
  const scheduleId = origin?.scheduleId;
  const revisions = useProjectQuery(projectId, ["schedules", scheduleId, "revisions"], () =>
    scheduleRevisions("", projectId, scheduleId!), { enabled: !!scheduleId });
  const rule = Array.isArray(revisions.data) ? revisions.data.find(item =>
    item.id === origin?.scheduleRevisionId && item.projectId === projectId && item.scheduleId === scheduleId)?.rule : null;
  const label = origin ? rule?.kind === "daily" ? `定时，每天 ${rule.localTime}`
    : rule?.kind === "interval" ? `定时，每 ${rule.everyMinutes} 分钟` : undefined
    : facts?.timing ? scheduledShort(facts.timing) : undefined;
  return <OriginChip kind="schedule" label={label} />;
}

function TaskRow({ row, group, projectId, actorId, canRespond, facts, isHuman, linkFor, agents, longest, selected, now, statuses, followCounts }: { row: Row; group: RowGroup } & RowContext) {
  const { task, item, followUp, later } = row;
  const closed = isClosedTask(task.state);
  const fact = facts?.get(task.id);
  const status = statuses[task.id];
  const title = group === "cognition" && status ? cognitionSummary(status).title : plainNames(task.title);
  const person = personalWork(item);
  const key = item && !waitingForReassignment(item) ? assignmentSessionKey(item) : null;
  const agent = key ? agents[key] : undefined;
  const change = latestChangePresentation(item, now);
  const waited = item?.timing?.current.elapsedMs;
  const detail = fact?.detail;
  const reader = item && detail && leaderProjectionMatchesTask(item, detail.task)
    ? currentFollowUpTask(detail, item.reader, followUp) ?? item.reader : item?.reader;
  const observation = item?.phase === "rework" ? returnedObservations(item)[0] : undefined;
  const kind = closed || group === "cognition" ? null : originKind(fact, isHuman);
  const stage = item?.stage;
  const toFollow = followCounts?.get(task.id) ?? 0;
  return <li data-task-row={task.id} data-selected={selected === task.id ? "" : undefined}
    className={cn("flex min-w-0 flex-wrap items-start gap-x-6 gap-y-1.5 py-3 text-small [overflow-wrap:anywhere]", selected === task.id && "-mx-2 rounded-md bg-selected px-2")}>
    <div className="flex min-w-0 flex-[999_1_300px] flex-col gap-1">
      <a className={cn(pageLink, "text-figure font-medium")} href={linkFor(task.id)} data-row-title="">{title || "任务名称未登记"}</a>
      <span className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground" data-row-meta="">
        {stage ? <a className="rounded-sm text-text-secondary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]" data-task-milestone="stage"
          href={`${href(projectId, "journey")}?stage=${encodeURIComponent(stage.stageId)}`}>{plainNames(stage.shortName.trim()) || "名称未登记"}</a>
          : item ? <span data-task-milestone="outside">{item.stageOwnership?.state === "none" ? "不属于里程碑" : "未归属里程碑"}</span> : null}
        {item?.phase === "rework" && <OriginChip kind="returned" />}
        {kind === "schedule" ? <ScheduledOrigin projectId={projectId} facts={fact} /> : kind && <OriginChip kind={kind} />}
        {group === "cognition" && <span>判断与接续记录</span>}
      </span>
    </div>
    <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5" data-current-line="" role="group" aria-label="现在卡在谁手里">
      <span className="text-foreground">{closed ? closedTaskLine(task.state as "done" | "cancelled", item?.timing)
        : item ? <TaskCurrentResponsibility projectId={projectId} leader={item} reader={reader} me={actorId} />
        : "正在核对当前进展…"}</span>
      {!closed && waited != null && longest > 0 && <Meter thin tone={rowGroupTones[group]} percent={Math.min(100, Math.max(4, waited / longest * 100))} label="等待时长，相对现在该动的任务里等得最久的一项" className="w-30" />}
      {toFollow > 0 && <a className={cn(pageLink, "w-fit text-caption")} href={attentionHref(linkFor(task.id))} data-row-attention={toFollow}>{toFollow} 项要跟进</a>}
      {item?.phase === "rework" && <span className="text-caption" style={{ color: toneColor("waiting") }} data-return-reason="">
        {observation ? <>上次退回：<a className="underline underline-offset-2" href={taskObservationHref(linkFor(task.id), observation.id)}>
          {returnReason(fact?.detail?.observations, observation.id)}</a></> : "上次执行或交付未通过，原因见任务。"}</span>}
      {later && later.at && Date.parse(later.at) > now && <span className="text-caption text-muted-foreground" data-later={later.reason}>
        约在 <time dateTime={later.at}>{shortWhen(later.at, dayKeyOf(new Date(now)))}</time> {later.reason === "start" ? "开始" : "再看"}</span>}
      {(reader?.kind === "opinion" || reader?.kind === "acceptance") && reader.consumer === actorId && !canRespond &&
        <span className="text-caption text-text-secondary">当前账号只有查看权限</span>}
    </div>
    <span className="min-w-0 flex-[0_0_140px] text-label" data-owner-cell="">
      {item?.personalHandoff?.reviewBy ? <TaskActor projectId={projectId} actor={item.personalHandoff.reviewBy} me={actorId} />
        : person ? person.stale ? "原交接已过期" : <TaskActor projectId={projectId} actor={person.recipientActorId} me={actorId} />
        : key ? <a className={pageLink} href={sessionHref(projectId, key, tableOrigin(projectId, actorId, undefined, { id: task.id, title: task.title }))}>
        {agent?.name ? plainNames(agent.name === "Leader" ? "leader" : agent.name) : agent?.problem ? "智能体（名称暂不可读）" : "正在读取名称…"}</a>
        : <span className="text-muted-foreground">{closed ? "—" : item ? "还没人" : "暂未读回"}</span>}
    </span>
    <span className="flex flex-[0_0_100px] flex-col text-caption tabular-nums text-muted-foreground compact:text-right" data-progress-cell="">
      {change.time && <time dateTime={change.fullTime}>{change.time}</time>}<span>{change.word}</span>
    </span>
  </li>;
}

/** 排班: the team as it is now, in one folded line under the closed Tasks; opened, who can take more work. */
function Team({ projectId, actorId }: { projectId: string; actorId: string }) {
  const overview = useProjectQuery(projectId, ["tasks", "acceptance-overview"], () => api().acceptanceOverview(projectId));
  const error = overview.error ? errorText(overview.error) : "";
  return <CollapsibleRow summary={<span data-team-summary="">{teamSummary(overview.data, error)}</span>}>
    <CapacitySummary projectId={projectId} overview={overview.data} error={error} actorId={actorId} />
  </CollapsibleRow>;
}
