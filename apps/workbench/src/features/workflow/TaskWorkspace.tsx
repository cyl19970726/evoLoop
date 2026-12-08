// 工作 › 任务 (docs/frontend/pages/tasks.md): the task list in the inner rail, the selected task (or the table view)
// in the center, and the task's facts in the right column. `/work` is the table view; `/tasks/{id}` reads one task.
// The list's filters and sort live in the address (q, state, kind, scope, sort; `selected` for the table's row), so a
// refresh, Back and a shared link come back to the same list.
import React from "react";
import { Plus } from "lucide-react";
import { hasDecisionAuthority, mayRespondAsHuman } from "@evoloop/contracts";
import { Button, cn } from "@evoloop/ui";
import type { MutationContext } from "../../shared/ActionForm";
import { useDuties } from "../../shared/duties";
import { currentPath, onNavigate, pushQuietly, replaceQuietly } from "../../shared/navigation";
import { taskListKeys, taskTabHref, type TaskSection } from "../../shared/taskNavigation";
import { ContextPanelContent, useContextPanel } from "../../shared/ui/ContextPanel";
import { ContextRailContent } from "../../shared/ui/ContextRail";
import { href } from "../../shared/ui/shared";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import { TaskFacts } from "./TaskFacts";
import { TaskPage } from "./TaskPage";
import { TaskRail } from "./TaskRail";
import { TaskTable } from "./TaskTable";
import { useTaskMilestones } from "./taskMilestones";
import { MilestoneFilterLine, type MilestoneFilter } from "./MilestoneFilterLine";
import { filterMilestoneName, useStageProjection } from "../stages";
import { useStages } from "./journeyRead";
import {
  isMyCurrentWork, narrowLayoutKey, readNarrowLayout, taskListParams, taskListRoute, taskListView, taskRoute, type NarrowTaskLayout, type TaskListView,
} from "./taskExperience";
import { useTaskList } from "./useTaskList";

/** The detail address with the list view written in, keeping the task's own parameters (tab, return, revision …). */
function detailAddress(path: string, view: TaskListView): string {
  const [pathname, query = ""] = path.split("?");
  const params = new URLSearchParams(query);
  for (const key of [...taskListKeys, "selected"]) params.delete(key);
  for (const [key, value] of taskListParams({ ...view, selected: "" })) params.set(key, value);
  return `${pathname}${params.size ? `?${params}` : ""}`;
}

// The phone layout choice is shared by every task page in this tab (the table view and each open task).
let chosenLayout: NarrowTaskLayout | null = null;
const layoutListeners = new Set<() => void>();
const subscribeLayout = (listener: () => void) => { layoutListeners.add(listener); return () => { layoutListeners.delete(listener); }; };
// Reading window.localStorage itself throws where storage is disabled; the choice then lives in this tab only.
const layoutStore = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };
const currentLayout = () => chosenLayout ?? readNarrowLayout(layoutStore());
function chooseLayout(next: NarrowTaskLayout) {
  chosenLayout = next;
  try { layoutStore()?.setItem(narrowLayoutKey, next); } catch { /* kept for this tab only */ }
  for (const listener of [...layoutListeners]) listener();
}

/**
 * 正文 / 表格; on a phone 正文 / 列表 / 表格, where 列表 and 表格 are two ways to show `/work` and choosing one is kept.
 * `current` is the page: the task (detail) or the list (`/work`).
 */
export function ViewSwitch({ detailHref, tableHref, current, narrow = false, layout = "list" }: {
  detailHref: string | null; tableHref: string; current: "detail" | "table"; narrow?: boolean; layout?: NarrowTaskLayout;
}) {
  const item = "rounded-md px-3 py-1 text-label text-muted-foreground no-underline outline-none transition-colors hover:text-foreground focus-visible:shadow-[var(--focus-ring)]";
  const selected = "selected-mark";
  const listLink = (label: string, shows: boolean, choice?: NarrowTaskLayout) =>
    <a key={label} href={tableHref} aria-current={current === "table" && shows ? "page" : undefined} onClick={choice ? () => chooseLayout(choice) : undefined}
      className={cn(item, current === "table" && shows && selected)}>{label}</a>;
  return <nav aria-label="任务视图" className="inline-flex items-center gap-0.5 rounded-md">
    {detailHref ? <a href={detailHref} aria-current={current === "detail" ? "page" : undefined} className={cn(item, current === "detail" && selected)}>正文</a>
      : <span aria-disabled="true" className={cn(item, "opacity-50")}>正文</span>}
    {narrow ? [listLink("列表", layout === "list", "list"), listLink("表格", layout === "table", "table")] : listLink("表格", true)}
  </nav>;
}

export function TaskWorkspace({ context, refresh, active, taskId, selectedRevision }: {
  context: MutationContext; refresh: number; active: boolean; taskId?: string; selectedRevision?: string;
}) {
  const { projectId, principal } = context;
  const panel = useContextPanel();
  const [view, setViewState] = React.useState(() => taskListView(currentPath()));
  // A link to this same page with another view (Back, or a link from elsewhere) brings that view with it.
  React.useEffect(() => onNavigate(() => {
    const path = currentPath();
    if (path.split("?")[0] !== (taskId ? href(projectId, "task", taskId) : href(projectId, "work"))) return;
    const next = taskListView(path);
    setViewState(current => {
      const merged = taskId ? { ...next, selected: current.selected } : next;
      return JSON.stringify(merged) === JSON.stringify(current) ? current : merged;
    });
  }), [projectId, taskId]);
  const table = !taskId;
  const canRespond = mayRespondAsHuman(principal, projectId);
  const narrow = !useMediaQuery("(min-width: 760px)");
  const layout = React.useSyncExternalStore(subscribeLayout, currentLayout, () => "list" as const);
  const stacked = table && narrow && layout === "list";
  // A phone offers 任务视图's own 列表/表格 choice; choosing 表格 there means the reader asked for the table on
  // purpose, so the table's own container-width tiers (for the desktop case: the facts panel squeezing the
  // centre, where there is no such choice to honour) must not override it back to the compact list.
  const wideChosen = table && narrow && layout === "table";
  const list = useTaskList(projectId, view, principal.actorId, active, { projectionsFor: table ? "filtered" : "none", extraIds: view.selected ? [view.selected] : [] });
  /** `push`: the change adds a history entry, so Back returns to the list as it was (a phase chosen from the header). */
  const setView = (patch: Partial<TaskListView>, options: { push?: boolean } = {}) => {
    const next = { ...view, ...patch };
    setViewState(next);
    if (!active) return;
    if (table) {
      const route = taskListRoute(projectId, next);
      (options.push ? pushQuietly : replaceQuietly)(route);
      try { sessionStorage.setItem(`evoloop:list:${projectId}`, route); } catch { /* optional return state */ }
    } else replaceQuietly(detailAddress(currentPath(), next));
  };
  // The table view keeps one selected row for the right column: the address's, else my current work, else the first.
  const mine = Object.values(list.projections).filter(item => isMyCurrentWork(item, principal.actorId))
    .sort((a, b) => Number(b.assignment?.state === "accepted") - Number(a.assignment?.state === "accepted") || Date.parse(b.dates.businessChangedAt) - Date.parse(a.dates.businessChangedAt));
  const fallback = mine.find(item => list.visible.some(task => task.id === item.taskId))?.taskId ?? list.visible[0]?.id ?? "";
  const selected = table ? view.selected || fallback : taskId;
  React.useEffect(() => {
    // Waits for the list's own read AND the open-work index (`mine` always draws from the index, even in 全部, where
    // `list.loading` alone only tracks the paged read) to settle first: committing a fallback before both are in can
    // lock in "the first visible task" instead of "my current work" depending on which read lands first (task
    // 9e45cd20's D3, tasks-1024's non-deterministic screenshot).
    if (table && active && !list.loading && !list.index.loading && !view.selected && fallback) setView({ selected: fallback });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, active, list.loading, list.index.loading, view.selected, fallback]);
  React.useEffect(() => {
    if (!table || !active) return;
    const route = taskListRoute(projectId, view);
    if (currentPath().split("?")[0] === href(projectId, "work")) {
      replaceQuietly(route);
      try { sessionStorage.setItem(`evoloop:list:${projectId}`, route); } catch { /* optional return state */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, active]);
  const linkFor = (id: string, tab?: string) => {
    const route = taskRoute(projectId, id, view);
    return tab ? `${route}${route.includes("?") ? "&" : "?"}tab=${tab}` : route;
  };
  // 标题旁写没关的有几项: the open list's own count, else the open-work index's total (全部 reads no open list).
  const openCount = list.openList ? (list.openList.complete ? `没关的 ${list.openList.read} 项` : `没关的至少 ${list.openList.read} 项`)
    : list.index.first && !list.index.first.partial ? `没关的 ${list.index.first.total} 项` : null;
  const tableHref = taskListRoute(projectId, { ...view, selected: selected ?? "" });
  // The milestone the list is narrowed to, named as the 里程碑 table on 今天 names it: the short name, else the first line of its text (the
  // stage records); before those are read, the name a listed Task carries.
  const named = active && !!view.milestone && view.milestone !== "none";
  const projection = useStageProjection(projectId, named);
  const stageRecords = useStages(projectId, named);
  const milestone: MilestoneFilter | null = !view.milestone || view.filter !== "open" ? null : {
    outside: view.milestone === "none", onClear: () => setView({ milestone: "" }, { push: true }),
    name: view.milestone === "none" ? "" : filterMilestoneName(projection.data?.stages.find(stage => stage.id === view.milestone),
      stageRecords.data?.find(stage => stage.id === view.milestone)?.deliverable, !!stageRecords.data,
      Object.values(list.projections).find(item => item.stage?.stageId === view.milestone)?.stage?.shortName),
  };
  // The rail's rows say their milestone's due date and their duty; the filter lists the milestones. Both are shared reads, made only while this page is on screen.
  const milestones = useTaskMilestones(projectId, active);
  const duties = useDuties(projectId, active);
  const detailHref = selected ? linkFor(selected) : null;
  const tabLink = (id: string) => (tab: TaskSection) => taskId === id && active
    ? taskTabHref(currentPath(), projectId, id, tab, principal.actorId) : linkFor(id, tab);
  // 新建任务 is the one primary action of this section, in the page's own header (both the list and a task's own
  // page have one): the rail no longer repeats it (design drawing WorkE, task 4f6c948f).
  const rail = <ContextRailContent><div data-ui="">
    <TaskRail list={list} view={view} onView={setView} selectedId={selected || null} linkFor={id => linkFor(id)} milestone={milestone} milestones={milestones} duties={duties} actorId={principal.actorId} canRespond={canRespond} /></div></ContextRailContent>;
  if (taskId) return <>
    {rail}
    <TaskPage context={context} token={context.token} projectId={projectId} id={taskId} selectedRevision={selectedRevision} refresh={refresh}
      canReview={hasDecisionAuthority(principal, projectId, "task")} active={active}
      viewSwitch={<ViewSwitch detailHref={detailHref} tableHref={tableHref} current="detail" narrow={narrow} layout={layout} />} linkForTab={tabLink(taskId)} />
  </>;
  return <>
    {rail}
    <div data-ui="" className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 px-6 pb-12 pt-6 max-compact:px-4">
      <header className="flex flex-wrap items-center gap-3">
        <h1 tabIndex={-1} className="text-title font-semibold text-foreground outline-none">任务</h1>
        {openCount && <span className="text-body font-semibold text-primary" data-open-count="">{openCount}</span>}
        <ViewSwitch detailHref={detailHref} tableHref={tableHref} current="table" narrow={narrow} layout={layout} />
        <span className="flex-1" />
        {panel && selected && <Button size="compact" className="min-[1100px]:hidden" onClick={() => panel.setOpen(true)}>所选任务信息</Button>}
        <Button asChild variant="primary"><a href={href(projectId, "create-task")}><Plus size={15} aria-hidden="true" />新建任务</a></Button>
      </header>
      {/* The one place the filter line is said on this page: the rail has the filter's control, not a second line (one status for a screen reader). */}
      {milestone && <MilestoneFilterLine filter={milestone} />}
      <TaskTable projectId={projectId} list={list} view={view} selectedId={selected || null} onSelect={id => setView({ selected: id })} onPhase={phase => setView({ phase, ...phase ? { filter: "open" } : {} }, { push: true })} linkFor={linkFor} dueOf={milestones.dueOf} stacked={stacked} wideChosen={wideChosen} actorId={principal.actorId} canRespond={canRespond} />
    </div>
    {selected && <ContextPanelContent><TaskFacts key={selected} context={context} taskId={selected} heading linkForTab={tabLink(selected)}
      outsideFilter={!list.loading && !list.visible.some(task => task.id === selected)}
      {...(list.projections[selected] ? { leader: list.projections[selected], leaderKnown: true } : {})} /></ContextPanelContent>}
  </>;
}
