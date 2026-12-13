// The compact task list in the inner rail (docs/frontend/pages/tasks.md 布局 › 左栏). As the drawing WorkE has it, the list starts close under the
// sections: one tools row (how many, search, 筛选与排序, reread), the scope switch and the 里程碑 filter. The search field and the state, kind and sort
// selects open from the tools row, and stay in sight whenever one of them is not at its default, so no filter is ever on unseen. One row per task: a
// glyph for its state, the title, and under it one chip (what waits for the reader, else the milestone's due date) and the duty's name. Rows open the
// task in the center.
import { BriefText } from "./TaskActor";
import { plainNames } from "../../shared/actorNames";
import React from "react";
import type { Task } from "@evoloop/contracts";
import { ListFilter } from "lucide-react";
import { Button, Chip, CollapsibleRow, EmptyState, ErrorState, Icon, IconButton, Input, ListRow, LoadingState, Notice, RefreshingIndicator, Segmented, SegmentedItem, Select, cn, railGroupTitle } from "@evoloop/ui";
import type { Duties } from "../../shared/duties";
import { rowStatus } from "../../shared/taskStatus";
import { cognitionSummary } from "../../shared/workStatusPresentation";
import { defaultTaskListView, matchingProjection, taskSorts, type TaskListView } from "./taskExperience";
import { kindFilterLabels, rowMark, sortKeyText, sortLabels, stateFilterLabels } from "./taskListModel";
import { rowGlyph } from "./taskListPresentation";
import type { TaskMilestones } from "./taskMilestones";
import type { TaskListRead } from "./useTaskList";
import type { MilestoneFilter } from "./MilestoneFilterLine";

export function ReviewFilter({ list, view, onView, compact }: {
  list: TaskListRead; view: TaskListView; onView(patch: Partial<TaskListView>): void; compact?: boolean;
}) {
  if (view.filter !== "open") return null;
  const pressed = view.scope === "review";
  return <Button size="compact" variant="ghost" aria-pressed={pressed} title="核对个人交回的证据或退回原因"
    aria-label={list.reviewCount === null ? "待我核对 待查" : `待我核对 ${list.reviewCount} 项`}
    className={cn("gap-1.5 rounded-md font-normal text-text-secondary", compact && "col-span-2 h-8 justify-start",
      pressed && "bg-accent font-semibold text-foreground hover:bg-accent")}
    onClick={() => onView({ scope: pressed ? "all" : "review", selected: "" })}>
    {pressed && <Icon name="check" size={15} />}待我核对<span className="tabular-nums">{list.reviewCount ?? "待查"}</span>
  </Button>;
}

export function TaskListNotices({ list, query = "", compact = false }: { list: TaskListRead; query?: string; compact?: boolean }) {
  const line = compact ? "text-caption" : "text-label";
  return <>
    {list.statusProblem && <Notice tone="waiting" data-status-warning="" className={cn(compact && "px-3 py-2")}
      title={list.statusProblem.kind === "partial" ? "部分任务的工作进度尚未读回，已加载任务仍可查看。" : "工作进度暂时无法读取，已加载任务仍可查看。"}
      action={<Button size="compact" disabled={list.statusRetrying} onClick={() => void list.retryStatuses()}>{list.statusRetrying ? "正在重试…" : "重试读取工作进度"}</Button>}>
      <details className="text-caption"><summary className="cursor-pointer">查看诊断信息</summary><code className="break-all">{list.statusProblem.diagnostic}</code></details>
    </Notice>}
    {list.awaitingAssignments && <p role="status" className={cn(line, "text-muted-foreground")}>
      {list.awaitingReview ? "个人交回信息尚未读全，当前结果不完整。" : "我的承接信息尚未读全，当前结果不完整。"}
      {list.awaitingReview && !list.index.reading && !list.index.truncated &&
        <Button size="compact" variant="ghost" onClick={list.reread}>重新读取交接</Button>}
    </p>}
    {list.awaitingAssignments && list.index.truncated && <p className={line}>
      <Button size="compact" variant="ghost" disabled={list.index.reading} onClick={list.index.readMore}>{list.index.reading ? "正在读取…" : "继续读取承接信息"}</Button></p>}
    {list.searching && !list.searchError && <p role="status" className={cn(line, "text-muted-foreground")}>{query ? "正在搜索后续页面；结果尚未完整。" : "正在读取后续页面中的匹配任务…"}</p>}
    {list.searchError && <Notice tone="error" className={cn(compact && "px-3 py-2")}>搜索未完成：{list.searchError}。当前结果只覆盖已载入的任务。</Notice>}
  </>;
}

/**
 * The footer of the list (rail and table). The 未关闭 list is every open task: it says so when all were read, and when not
 * ("已读 X 项，未读全") offers to read again instead. Other ranges are read page by page and say how far.
 */
export function ListFooter({ list, matched }: { list: TaskListRead; matched: number }) {
  const open = list.openList;
  if (!open) return <span className="flex-1">已载入 {list.tasks.length} 项，{list.hasMore ? "后面还有，按编号顺序" : "已全部载入"} · 匹配 {matched} 项</span>;
  const filtered = matched !== open.read;
  if (open.complete) return <span className="flex-1" data-list-footer="complete">未关闭 {open.read} 项，已全部列出{filtered ? ` · 匹配 ${matched} 项` : ""}</span>;
  return <span className="flex flex-1 flex-wrap items-center gap-2" data-list-footer="partial" role="status">
    <span>已读 {open.read} 项，未读全{filtered ? ` · 匹配 ${matched} 项` : ""}</span>
    {open.truncated ? <Button size="compact" variant="ghost" disabled={open.reading} onClick={list.index.readMore}>{open.reading ? "正在读取…" : "继续读取"}</Button>
      : <Button size="compact" variant="ghost" disabled={open.reading} onClick={open.retry}>{open.reading ? "正在重试…" : "重试"}</Button>}
  </span>;
}

/** Why the visible list is empty: never "no tasks" while unread pages remain or the project has tasks. */
export function emptyListText(list: TaskListRead, view: TaskListView): { title: string; reason: string } {
  if (list.hasMore) return { title: "已载入范围内没有匹配任务", reason: "仍有后续页面，可继续载入或搜索全部已读取范围。" };
  const filtered = !!view.query || view.filter !== "open" || view.kind !== "all" || view.scope !== "all" || !!view.phase || !!view.milestone;
  if (list.openList?.complete && !list.tasks.length && !filtered) return { title: "没有未关闭的任务", reason: "未关闭的工作已全部读取，现在没有待处理项；切换范围可查看已关闭的任务。" };
  if (list.tasks.length || filtered) return { title: "没有匹配项", reason: "可以调整筛选，查看其他状态的工作。" };
  return { title: "还没有任务", reason: "可以创建一项有明确正文与验收条件的工作，或请智能体登记。" };
}

export function TaskRail({ list, view, onView, selectedId, linkFor, milestone, milestones, duties, actorId, canRespond }: {
  list: TaskListRead; view: TaskListView; onView(next: Partial<TaskListView>): void;
  selectedId: string | null; linkFor(taskId: string): string;
  /** The milestone the list is narrowed to (`?milestone=`), named: the filter shows it even where the projection does not list it. */
  milestone?: MilestoneFilter | null;
  /** The milestone projection, for the filter's options and each row's due date. */
  milestones: TaskMilestones;
  /** The project's duties, for the duty's name and colour on each row. */
  duties: Duties;
  actorId: string;
  canRespond: boolean;
}) {
  const listRef = React.useRef<HTMLDivElement>(null);
  // The search field and the state / kind / sort selects are asked for from the tools row. One that holds a value other than the default is shown
  // whatever the toggle says: a filter the reader cannot see must not be on.
  // The search field takes the focus only when the reader's own click opened it, never on a page that loads with words in the address.
  const focusSearch = React.useRef(false);
  // 未关闭/全部 (the top segmented control) shows `filter` itself; a more specific state (待办, 已完成…), chosen from
  // the state select below, has no segment of its own and must still reveal that it is on.
  const filterHidden = view.filter !== "open" && view.filter !== "all";
  const narrowed = view.kind !== defaultTaskListView.kind || view.sort !== defaultTaskListView.sort || view.scope !== defaultTaskListView.scope || filterHidden;
  // Opened from an address that already carries words or a filter, the controls start open as if asked for: then they do not vanish under the
  // reader's hands when the last letter is deleted or a select is put back to its default; only the button folds them.
  const [searchShown, setSearchShown] = React.useState(() => !!view.query);
  const [moreShown, setMoreShown] = React.useState(() => narrowed);
  const searchOpen = searchShown || !!view.query;
  const moreOpen = moreShown || narrowed;
  // A value that arrives later (Back, a link that changes the address while the rail stays mounted) opens its control for good too.
  React.useEffect(() => { if (view.query) setSearchShown(true); }, [view.query]);
  React.useEffect(() => { if (narrowed) setMoreShown(true); }, [narrowed]);
  // Keep the selected row in sight when a task opens from elsewhere (a link, the table, back navigation).
  // Only the sidebar's own list (data-rail-list) moves; the page keeps its reading position (Back restores it). In the phone's drawer that list
  // does not scroll by itself, so nothing moves and the drawer opens at its top, on the entries.
  React.useEffect(() => {
    if (!selectedId) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(selectedId)}"]`);
    let box = row?.parentElement ?? null;
    const scrolls = (element: HTMLElement) => /(auto|scroll)/.test(getComputedStyle(element).overflowY);
    while (box && !box.hasAttribute("data-rail-list") && !scrolls(box)) box = box.parentElement;
    if (!row || !box || !scrolls(box) || box === document.documentElement || box === document.body) return;
    const rowRect = row.getBoundingClientRect(), boxRect = box.getBoundingClientRect();
    if (rowRect.top < boxRect.top) box.scrollTop -= boxRect.top - rowRect.top + 8;
    else if (rowRect.bottom > boxRect.bottom) box.scrollTop += rowRect.bottom - boxRect.bottom + 8;
  }, [selectedId, list.visible.length]);
  const sorted = view.sort !== "default";
  const row = (task: Task, title = task.title) => {
    const projection = list.projections[task.id];
    const current = matchingProjection(task, projection);
    const phase = projection && projection.taskId === task.id && projection.version === task.version ? projection.phase : null;
    const status = rowStatus(task.state, phase);
    const glyph = rowGlyph(status.tone, phase);
    const mark = rowMark(task, current, actorId, milestones.dueOf, canRespond);
    // A daily schedule's task reads as 例行 (the mark's own text says so); the drawing gives it a cycle glyph instead of
    // its state's (WorkE), but only when there is no more specific state to say (idle: 待办, 可开始— the only two
    // statuses with no shape of their own). A status with its own shape keeps it, by the status itself, not by
    // whether its icon happens to be a circle: 待接手 (awaiting_assignment) and 已关闭/已取消 (history) also draw a
    // circle (a phaseGlyph override, and toneGlyph's own circle) without being idle, and must not be mistaken for it.
    // 例行 still shows in the second line below either way.
    const routine = mark?.kind === "outside" && mark.text.startsWith("例行") && status.tone === "idle";
    const glyphIcon = routine ? "cycle" : glyph.icon;
    const glyphLabel = routine ? `例行，${status.label}` : status.label;
    const duty = isDutyOwner(task.owner) ? duties.byId(task.owner)?.proposal.title.trim() || null : null;
    const dutyTone = duties.toneOf(task.owner) ?? "ink";
    const key = sortKeyText(task, view.sort, projection);
    const selected = task.id === selectedId;
    // A chip's own second line is a fixed 24px (min-h-6) in both the drawing and here, but the drawing's gap
    // above it (`.t{gap:4px}`) has nowhere to live in the shared ListRow — adding it here would overshoot the
    // plain-text second line instead (it already lands within 1px of the drawing's own shorter row with no gap at
    // all, since this app's title line is itself a little taller than the drawing's raw 14px/1.4). Only the
    // chip case needs a push to reach the drawing's 66px; the plain-text case already gets there from content alone.
    const hasChip = mark?.kind === "attention" || mark?.kind === "due";
    return <li key={task.id} data-task-id={task.id}>
      {/* An unselected row's title stays the secondary colour, full colour only for the one open (design drawing WorkE). */}
      {/* 9/10 padding, top-aligned (design drawing WorkE's `.task`): the field default (ListRow's own py-2 px-3,
          items-center) is 8/12, the icon centred on the whole row instead of the title's own first line. */}
      <ListRow href={linkFor(task.id)} selected={selected} className={cn("rounded-row items-start px-[10px] py-[9px]", hasChip && "min-h-[66px]")} title={<span title={plainNames(title)} data-row-title="" className={cn(!selected && "text-text-secondary")}>{plainNames(title)}</span>}
        leading={<span title={glyphLabel} data-row-glyph={glyphIcon} className={cn("mt-0.5 flex", glyph.className)} style={{ color: glyph.color }}><Icon name={glyphIcon} size={16} strokeWidth={2.4} label={glyphLabel} /></span>}
        meta={<span className="flex min-w-0 items-center gap-1.5" data-row-meta="">
          {mark?.kind === "attention" && <Chip tone={(mark.text === "等你验收" || mark.text === "轮到你给意见" || mark.text === "轮到你验收") ? "teal" : "waiting"} data-row-chip="attention">{mark.text}</Chip>}
          {mark?.kind === "due" && <Chip tone={dutyTone} title={`${mark.name}，到期日 ${mark.title}`} data-row-chip="due"><span className="font-numeric tabular-nums">{mark.text}</span></Chip>}
          {mark?.kind === "reader" && <span className="min-w-0 truncate" data-row-current="">{selectedId ? <BriefText projectId={task.projectId} text={mark.text} /> : mark.text}</span>}
          {mark?.kind === "outside" && <span className="shrink-0" data-row-outside="">{mark.text}</span>}
          {duty && <span className="min-w-0 truncate" data-row-duty="">{duty}</span>}
          {key && <span className="min-w-0 shrink truncate" data-row-sort="">{key}</span>}
        </span>} />
    </li>;
  };
  const { primary, unknown, cognition, primaryKind } = list.groups;
  const empty = !list.loading && !list.firstError && !list.searching && !list.awaitingAssignments && !list.searchError && !list.visible.length;
  return <section aria-label="任务列表" className="flex flex-col gap-2 pb-2" data-task-rail="">
    <div className="flex items-center gap-1 px-1">
      {/* The name 任务列表 is the section's (inner navigation) and the region's label; the visible line says how many, not the name again. */}
      <h2 className="flex-1 text-label font-semibold text-foreground"><span className="sr-only">任务列表 · </span>{list.loading ? "读取中…" : `${list.visible.length} 项`}</h2>
      {list.checking && <RefreshingIndicator label="正在核对" />}
      {/* The name says what the button is; open/closed is aria-expanded's job, not said twice (B29). A name that changes the result
          ("清除…并收起") stays, since that is a different action, not just the same toggle worded differently. */}
      <IconButton compact label={searchOpen && view.query ? "清除搜索并收起" : "搜索"} aria-expanded={searchOpen} data-rail-tool="search" icon={<Icon name="search" size={15} />}
        className={cn(searchOpen && "text-foreground")} onClick={() => { if (view.query) onView({ query: "" }); focusSearch.current = !searchOpen; setSearchShown(!searchOpen); }} />
      <IconButton compact label={moreOpen && narrowed ? "清除筛选与排序并收起" : "筛选与排序"} aria-expanded={moreOpen} data-rail-tool="filters" icon={<ListFilter size={15} strokeWidth={1.7} />}
        className={cn(moreOpen && "text-foreground")} onClick={() => {
          // Going back to 未关闭 from another state would bring a phase or milestone left in the address into force without a word (they are
          // ignored while another state is chosen, and the rail has no mark for a phase): clear them with it, as the state select itself does.
          if (narrowed) onView({ filter: defaultTaskListView.filter, kind: defaultTaskListView.kind, sort: defaultTaskListView.sort, scope: defaultTaskListView.scope,
            ...(view.filter !== defaultTaskListView.filter ? { phase: "", milestone: "" } : {}) });
          setMoreShown(!moreOpen);
        }} />
      <IconButton compact label="重新读取列表" icon={<Icon name="refresh" size={15} />} onClick={list.reread} />
    </div>
    {searchOpen && <Input type="search" aria-label="搜索任务" placeholder="搜索标题或负责职责…" value={view.query} autoFocus={focusSearch.current} onChange={event => onView({ query: event.target.value })} className="h-8 text-label max-compact:text-body" />}
    {/* 任务范围 as a segmented control (the drawing's `.seg`): 未关闭/全部 (`state`), filling the rail's width in two equal
        segments as drawn (`fill`; the default now hugs its content and scrolls instead, for a tab strip); a more
        specific state is chosen below, and 我的承接 (`scope=mine`) moved into 筛选与排序 (design drawing WorkE). */}
    <Segmented role="group" aria-label="任务范围" fill>
      {(["open", "all"] as const).map(filter => <SegmentedItem key={filter} selected={view.filter === filter}
        onClick={() => onView({ filter, phase: "", milestone: "" })}>
        {filter === "open" ? "未关闭" : "全部"}
      </SegmentedItem>)}
    </Segmented>
    {/* A visible caption (the drawing's `label.cap`); the select itself already carries the accessible name. */}
    <span aria-hidden="true" className="px-1 text-caption text-muted-foreground">里程碑</span>
    <MilestoneSelect view={view} onView={onView} milestone={milestone} milestones={milestones} />
    {moreOpen && <div className="grid grid-cols-2 gap-1.5" data-rail-more="">
      <Button size="compact" variant="ghost" aria-pressed={view.scope === "mine"} className={cn("col-span-2 h-8 justify-start gap-1.5 rounded-md font-normal text-text-secondary",
        view.scope === "mine" && "bg-accent font-semibold text-foreground hover:bg-accent")} onClick={() => onView({ scope: view.scope === "mine" ? "all" : "mine" })}>
        我的承接{list.mineCount > 0 && <span className="tabular-nums text-muted-foreground">{list.mineCount}</span>}
      </Button>
      <ReviewFilter list={list} view={view} onView={onView} compact />
      <Select compact aria-label="任务状态筛选" value={view.filter} onChange={event => onView({ filter: event.target.value, phase: "", milestone: "" })}>
        {Object.entries(stateFilterLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </Select>
      <Select compact aria-label="任务类型筛选" value={view.kind} onChange={event => onView({ kind: event.target.value })}>
        {Object.entries(kindFilterLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </Select>
    </div>}
    {moreOpen && <Select compact aria-label="任务排序" value={view.sort} onChange={event => onView({ sort: event.target.value as TaskListView["sort"] })}>
      {taskSorts.map(sort => <option key={sort} value={sort}>排序：{sortLabels[sort]}</option>)}
    </Select>}
    {sorted && <p className="px-1 text-caption text-muted-foreground" data-sort-scope="">
      按{sortLabels[view.sort]}排序作用于{list.openList ? "全部未关闭的" : "已载入的"} {list.tasks.length} 项{list.hasMore ? "，后续页尚未载入" : ""}；没有这项数据的任务排在最后。</p>}
    <TaskListNotices list={list} query={view.query.trim()} compact />
    {selectedId && !list.loading && list.tasks.some(task => task.id === selectedId) && !list.visible.some(task => task.id === selectedId) &&
      <p className="px-1 text-caption text-muted-foreground">打开的任务不在当前筛选结果中。</p>}
    <div ref={listRef} className="flex flex-col gap-1">
      {list.loading && <LoadingState lines={4} label="正在读取任务列表" />}
      {list.firstError && <ErrorState title="任务列表读取失败" happened={list.firstError} next="可以重新读取；读取失败不代表没有任务。"
        action={<Button size="compact" onClick={list.reread}>重新读取</Button>} />}
      {primary.length > 0 && <ul aria-label={primaryKind === "unclassified" ? "已载入任务" : "业务工作"} className="flex flex-col gap-0.5">{primary.map(task => row(task))}</ul>}
      {unknown.length > 0 && <div className="mt-2 flex flex-col gap-0.5">
        <h3 className={railGroupTitle}>来源与状态待核对 · {unknown.length}</h3>
        <ul className="flex flex-col gap-0.5">{unknown.map(task => row(task))}</ul>
      </div>}
      {cognition.length > 0 && <CollapsibleRow className="mt-2 px-3" summary={`判断与接续记录 · ${cognition.length}`}>
        <ul className="-ml-[18px] -mr-3 flex flex-col gap-0.5">{cognition.map(task => row(task, list.statuses[task.id] ? cognitionSummary(list.statuses[task.id]!).title : task.title))}</ul>
      </CollapsibleRow>}
      {empty && <EmptyState className="px-4 py-3" {...emptyListText(list, view)}
        action={<Button size="compact" onClick={() => onView({ query: "", filter: "open", kind: "all", scope: "all", phase: "", milestone: "" })}>清除筛选</Button>} />}
    </div>
    {!list.loading && !list.firstError && <div className="flex items-center gap-2 px-1 text-caption text-muted-foreground">
      <ListFooter list={list} matched={list.visible.length} />
      {list.hasMore && <Button size="compact" variant="ghost" disabled={list.loadingMore || list.searching} onClick={() => void list.loadMore()}>{list.loadingMore ? "加载中…" : "加载更多"}</Button>}
    </div>}
  </section>;
}

/** Duties are Roles named by their id; anything else in `owner` (a placeholder a migration left) has no name to look up. */
const isDutyOwner = (owner: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(owner);

/**
 * The 里程碑 filter: 全部, each milestone of the projection ("短名 · MM-DD") and 不属于里程碑. Choosing writes `?milestone=<id>` (or `none`), choosing 全部
 * clears it: the address 今天's counts link to. It narrows open work only, so with another state chosen it is off and says so.
 */
function MilestoneSelect({ view, onView, milestone, milestones }: Pick<Parameters<typeof TaskRail>[0], "view" | "onView" | "milestone" | "milestones">) {
  const open = view.filter === "open";
  const chosen = open ? view.milestone : "";
  const listed = chosen === "" || chosen === "none" || milestones.options.some(option => option.id === chosen);
  // The drawing's select is a 36px card with a 1px line and 10px corners — the shared `Select` draws exactly that
  // by default now (#578); only its field colour (this one is a raised card, not the field tone) and its text
  // size still need to differ here. `selectClassName` reaches the control itself (not a native `<select>`).
  return <Select aria-label="里程碑筛选" value={chosen} disabled={!open} data-milestone-select=""
    title={open ? undefined : "里程碑只筛未关闭的任务"} onChange={event => onView({ milestone: event.target.value })}
    className="w-full" selectClassName="w-full bg-raised text-label">
    <option value="">{milestones.failed ? "全部里程碑（里程碑未读到）" : "全部里程碑"}</option>
    {milestones.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    {!listed && <option value={chosen}>{milestone?.name || "所选里程碑"}</option>}
    <option value="none">不属于里程碑</option>
  </Select>;
}
