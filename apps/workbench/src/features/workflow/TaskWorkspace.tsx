// 工作 › 任务 (docs/frontend/pages/tasks.md): `/work` is the task list (TaskList, the canvas design Work) on its own, with no inner-rail list and
// no right column; `/tasks/{id}` reads one task, with the compact task list in the inner rail to change task and its facts in the right column.
// The list's filters and sort live in the address (q, state, kind, scope, sort, phase, milestone; `selected` marks the row a link came back
// with), so a refresh, Back and a shared link come back to the same list.
import React from "react";
import { hasDecisionAuthority, mayRespondAsHuman } from "@evoloop/contracts";
import type { MutationContext } from "../../shared/ActionForm";
import { useDuties } from "../../shared/duties";
import { currentPath, onNavigate, pushQuietly, replaceQuietly } from "../../shared/navigation";
import { taskListKeys, taskTabHref, type TaskSection } from "../../shared/taskNavigation";
import { ContextRailContent } from "../../shared/ui/ContextRail";
import { href } from "../../shared/ui/shared";
import { TaskList } from "./TaskList";
import { TaskPage } from "./TaskPage";
import { TaskRail } from "./TaskRail";
import { useTaskMilestones } from "./taskMilestones";
import type { MilestoneFilter } from "./MilestoneFilterLine";
import { filterMilestoneName, useStageProjection } from "../stages";
import { useStages } from "./journeyRead";
import { taskListParams, taskListRoute, taskListView, taskRoute, type TaskListView } from "./taskExperience";
import { useTaskList } from "./useTaskList";

/** The detail address with the list view written in, keeping the task's own parameters (tab, return, revision …). */
function detailAddress(path: string, view: TaskListView): string {
  const [pathname, query = ""] = path.split("?");
  const params = new URLSearchParams(query);
  for (const key of [...taskListKeys, "selected"]) params.delete(key);
  for (const [key, value] of taskListParams({ ...view, selected: "" })) params.set(key, value);
  return `${pathname}${params.size ? `?${params}` : ""}`;
}

/** The way back above a task: the list it was opened from, with that list's filters. One quiet link, not a pair of tabs: the task page has only this view. */
export function ViewSwitch({ listHref }: { listHref: string }) {
  return <nav aria-label="任务视图" className="inline-flex items-center">
    <a href={listHref} className="inline-flex items-center gap-1 rounded-sm text-label text-muted-foreground no-underline outline-none transition-colors hover:text-foreground focus-visible:shadow-[var(--focus-ring)]">
      <span aria-hidden="true">‹</span>任务列表</a>
  </nav>;
}

export function TaskWorkspace({ context, refresh, active, taskId, selectedRevision }: {
  context: MutationContext; refresh: number; active: boolean; taskId?: string; selectedRevision?: string;
}) {
  const { projectId, principal } = context;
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
  const list = useTaskList(projectId, view, principal.actorId, active, { projectionsFor: table ? "filtered" : "none" });
  /** `push`: the change adds a history entry, so Back returns to the list as it was (a milestone chosen, the closed list). */
  const setView = (patch: Partial<TaskListView>, options: { push?: boolean } = {}) => {
    const next = { ...view, ...patch };
    // Review is a slice of the open-work index. Never carry it invisibly into history or another state.
    if (next.scope === "review" && next.filter !== "open") next.scope = "all";
    setViewState(next);
    if (!active) return;
    if (table) {
      const route = taskListRoute(projectId, next);
      (options.push ? pushQuietly : replaceQuietly)(route);
      try { sessionStorage.setItem(`evoloop:list:${projectId}`, route); } catch { /* optional return state */ }
    } else replaceQuietly(detailAddress(currentPath(), next));
  };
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
  // The milestones the list's chips name and the rail's filter lists: one shared read, made only while this page is on screen.
  const milestones = useTaskMilestones(projectId, active);
  if (table) {
    // 标题旁写没关的有几项: the open list's own count, else the open-work index's total (other states read no open list).
    const openCount = list.openList ? (list.openList.complete ? `没关的 ${list.openList.read} 项` : `没关的至少 ${list.openList.read} 项`)
      : list.index.first && !list.index.first.partial ? `没关的 ${list.index.first.total} 项` : null;
    return <TaskList projectId={projectId} list={list} view={view} onView={setView} linkFor={id => linkFor(id)}
      listHref={patch => taskListRoute(projectId, { ...view, ...patch, selected: "" })} actorId={principal.actorId} canRespond={canRespond}
      active={active} milestones={milestones} openCount={openCount} createHref={href(projectId, "create-task")} />;
  }
  return <TaskDetail context={context} projectId={projectId} taskId={taskId} selectedRevision={selectedRevision} refresh={refresh} active={active}
    list={list} view={view} setView={setView} linkFor={linkFor} milestones={milestones} canRespond={canRespond} />;
}

/** One task, with the compact list in the inner rail to change task (and its filters, carried in the address). */
function TaskDetail({ context, projectId, taskId, selectedRevision, refresh, active, list, view, setView, linkFor, milestones, canRespond }: {
  context: MutationContext; projectId: string; taskId: string; selectedRevision?: string | undefined; refresh: number; active: boolean;
  list: ReturnType<typeof useTaskList>; view: TaskListView; setView(patch: Partial<TaskListView>, options?: { push?: boolean }): void;
  linkFor(id: string, tab?: string): string; milestones: ReturnType<typeof useTaskMilestones>; canRespond: boolean;
}) {
  const { principal } = context;
  // The milestone the rail is narrowed to, named as the 里程碑 table on 今天 names it: the short name, else the first line of its text (the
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
  // The rail's rows say their duty.
  const duties = useDuties(projectId, active);
  const tabLink = (tab: TaskSection) => active ? taskTabHref(currentPath(), projectId, taskId, tab, principal.actorId) : linkFor(taskId, tab);
  return <>
    <ContextRailContent><div data-ui="">
      <TaskRail list={list} view={view} onView={setView} selectedId={taskId} linkFor={id => linkFor(id)} milestone={milestone} milestones={milestones} duties={duties} actorId={principal.actorId} canRespond={canRespond} /></div></ContextRailContent>
    <TaskPage context={context} token={context.token} projectId={projectId} id={taskId} selectedRevision={selectedRevision} refresh={refresh}
      canReview={hasDecisionAuthority(principal, projectId, "task")} active={active}
      viewSwitch={<ViewSwitch listHref={taskListRoute(projectId, { ...view, selected: taskId })} />} linkForTab={tabLink} />
  </>;
}
