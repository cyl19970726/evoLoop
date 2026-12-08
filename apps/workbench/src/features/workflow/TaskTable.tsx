// 表格视图 (tasks.md 表格视图): the same list as the inner rail, as five columns for scanning — above all 现在卡在谁手里,
// the one sentence (TaskCurrentResponsibility) the task page says under its title and 今天 says on its task rows. Selecting a row shows its facts in the right column without leaving the table; the open link
// goes to the task. `stacked` is the compact list phones get by default (one column whose rows carry the title,
// sentence, status, type, taker and latest change); the table's own container width can also call for it (the facts panel
// open at 1440 leaves the same ~430px a narrow phone would) — three tiers, by the table's own measured width, not
// the viewport: wide (all five columns), medium (类型 drops first, read on the task page itself), narrow (the
// same compact list `stacked` already draws), decided from the five core columns alone. No tier lets one of them go
// under its own readable minimum or wraps its text into another column; 列设置's own extra columns do not move the
// tier itself (so checking one can never hide 列设置 under the reader's own click), but can still outgrow the tier
// that was picked — the table then overflows its own region with a visible hint to slide, the same as 过程文档's.
import React from "react";
import { useQueries } from "@tanstack/react-query";
import type { Task } from "@evoloop/contracts";
import { ArrowUpRight, Columns3, RefreshCw } from "lucide-react";
import { Button, Checkbox, Chip, EmptyState, ErrorState, Icon, IconButton, LoadingState, StatusTag, cn } from "@evoloop/ui";
import { ApiError, api, errorText } from "../../shared/api";
import { isRoleOwnerId, readOwnerRole } from "../../shared/ownerRole";
import { queryKeys } from "../../shared/query";
import { rowStatus } from "../../shared/taskStatus";
import { cognitionSummary, businessNextStep } from "../../shared/workStatusPresentation";
import { readerNextText, workItemNextStep } from "../../shared/workPresentation";
import { href } from "../../shared/ui/shared";
import { sessionHref } from "../sessions";
import { StageLabel } from "../stages";
import { PhaseCounts, ReconciliationDetails, useAgentNames, type AgentNameState } from "./TaskReconciliation";
import { emptyListText, ListFooter, TaskListNotices } from "./TaskRail";
import { milestoneLabel, phaseCountsOf, stateFilterLabels } from "./taskListModel";
import { assignmentSessionKey, isClosedTask, matchingProjection, type TaskListView } from "./taskExperience";
import { legacyDecisionLabel, taskNextStep, taskPhaseTone } from "./taskListPresentation";
import { tableOrigin } from "./taskOrigin";
import { scheduledShort } from "./taskTimingPresentation";
import { latestChangePresentation, previousResultText, taskType } from "./taskWorkspacePresentation";
import { closedTaskLine, TaskCurrentResponsibility } from "./TaskCurrentResponsibility";
import type { TaskListRead } from "./useTaskList";

type OptionalColumn = "responsibility" | "nextAction" | "delivery" | "revision";
const optionalColumns: { id: OptionalColumn; label: string }[] = [
  { id: "responsibility", label: "负责职责" }, { id: "nextAction", label: "下一动作" }, { id: "delivery", label: "固定成果" }, { id: "revision", label: "任务版本" },
];
const columnsKey = "evoloop:task-columns";

function readColumns(): Record<OptionalColumn, boolean> {
  const none = { responsibility: false, nextAction: false, delivery: false, revision: false };
  try { return { ...none, ...JSON.parse(localStorage.getItem(columnsKey) ?? "{}") as Partial<Record<OptionalColumn, boolean>> }; }
  catch { return none; }
}

// Each column's own floor: under this and its content starts wrapping into enough lines to overlap the row below
// or (table-fixed's own behaviour once the floors' sum would exceed the container) silently shrinking the whole
// row past every floor at once, which `max(%, px)` in a `<col>` cannot prevent — table-fixed scales every column's
// width proportionally when they do not all fit, floors included. `columnWidths` below works in pixels instead,
// against the container's own measured width, so the floors are never scaled past. 类型's floor fits its widest
// cell (运维与配置, which wraps to two lines at it); 现在卡在谁手里 is a sentence, so it gets the widest floor.
const COLUMN_FLOOR: Record<string, number> = { "任务": 140, "类型": 64, "现在卡在谁手里": 168, "谁在做": 96, "最近一次变化": 96 };
const OPTIONAL_COLUMN_FLOOR = 104;
// What is left over every floor goes by these shares, not all to 任务 (that squeezed every other column onto its
// own floor and grew row height from ~105px to ~124px at 1440 with the facts panel closed) — close to each
// column's own share of the six before this tiered redesign, so a wide container reads the same proportions it
// did before.
const COLUMN_WEIGHT: Record<string, number> = { "任务": 32, "类型": 6, "现在卡在谁手里": 30, "谁在做": 16, "最近一次变化": 12 };
const OPTIONAL_COLUMN_WEIGHT = 14;
const WIDE_HEADERS = ["任务", "类型", "现在卡在谁手里", "谁在做", "最近一次变化"];
const MEDIUM_HEADERS = ["任务", "现在卡在谁手里", "谁在做", "最近一次变化"];

/** The floor sum of a tier's headers plus however many optional columns are passed — the width the container must
 * at least reach for every one of those columns to keep its own floor. Used two ways below: with 0 optional
 * columns, to pick the tier itself (列设置's own columns must not move this, or checking one could force the
 * tier narrower mid-interaction and hide 列设置 along with itself); with however many 列设置 currently shows, to
 * tell whether those columns still fit the tier that was picked without them. */
function floorSum(headers: string[], optionalCount: number): number {
  return headers.reduce((sum, header) => sum + (COLUMN_FLOOR[header] ?? OPTIONAL_COLUMN_FLOOR), 0) + optionalCount * OPTIONAL_COLUMN_FLOOR;
}

/** Pixel widths for the visible columns (任务 first, 最近进展-relative order after), never under its own
 * `COLUMN_FLOOR`, splitting anything beyond every floor by `COLUMN_WEIGHT`. When 列设置's own columns ask for
 * more than the container has room for at their floors, every column still gets exactly its floor (never less)
 * and the widths' own sum exceeds `containerWidth`: table-fixed renders the table at that wider sum instead of
 * shrinking columns to fit (pixel `<col>` widths, unlike the `max(%, px)` this replaced, are not scaled down),
 * so the table overflows its own region — `columnsOverflow` above is what tells the reader it can slide. */
function columnWidths(containerWidth: number, headers: string[], optionalCount: number): number[] {
  const floors = [...headers.map(header => COLUMN_FLOOR[header] ?? OPTIONAL_COLUMN_FLOOR), ...Array(optionalCount).fill(OPTIONAL_COLUMN_FLOOR)];
  const weights = [...headers.map(header => COLUMN_WEIGHT[header] ?? OPTIONAL_COLUMN_WEIGHT), ...Array(optionalCount).fill(OPTIONAL_COLUMN_WEIGHT)];
  const extra = Math.max(0, containerWidth - floors.reduce((sum, floor) => sum + floor, 0));
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  return floors.map((floor, index) => floor + (weightSum > 0 ? extra * weights[index]! / weightSum : 0));
}

/** The table's own rendered width (not the viewport's), read by `ResizeObserver`; null until the first measurement.
 * A callback ref, not `useRef` + an empty-deps effect: the region this measures only exists once the list has
 * loaded and has rows (`rows.length > 0` below), so a plain effect that runs once on mount can find no node yet —
 * list.loading was still true at that point — and, with nothing left to re-run it, never measures at all. */
function useContainerWidth<T extends HTMLElement>(): [(node: T | null) => void, number | null] {
  const [width, setWidth] = React.useState<number | null>(null);
  const observerRef = React.useRef<ResizeObserver | null>(null);
  const setRef = React.useCallback((node: T | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!node) return;
    // clientWidth includes the region's own left+right padding (`px-1`); the table itself sits inside that
    // padding, so its own available width is clientWidth minus both sides, not clientWidth itself — that extra
    // ~8px was exactly where the table (sized to fill what this hook reported) kept overflowing its own wrapper.
    const measure = () => {
      const style = getComputedStyle(node);
      setWidth(node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observerRef.current = observer;
  }, []);
  return [setRef, width];
}

export function TaskTable({ projectId, list, view, selectedId, onSelect, onPhase, linkFor, dueOf, stacked = false, wideChosen = false, actorId, canRespond }: {
  projectId: string; list: TaskListRead; view: TaskListView; selectedId: string | null; onSelect(taskId: string): void; onPhase(phase: string): void;
  linkFor(taskId: string, tab?: string): string; stacked?: boolean;
  /** 任务视图's own 表格 chosen on a phone (ViewSwitch): the reader asked for the table on purpose, so the three
   * tiers below (meant for the facts panel squeezing the centre on a desktop, where there is no such choice) must
   * not override it back to the compact list — it gets the wide tier's six columns regardless of how little room
   * the container actually has, the same overflow-with-a-hint fallback 列设置's own columns can already reach. */
  wideChosen?: boolean; actorId?: string; canRespond: boolean;
  /** The milestone projection's due date of a stage (undefined while unread): the milestone label on each row. */
  dueOf(stageId: string): string | null | undefined;
}) {
  const [chosenColumns, setColumns] = React.useState(readColumns);
  const [tableRef, containerWidth] = useContainerWidth<HTMLDivElement>();
  // `stacked` (a narrow phone with no explicit 表格 choice, decided by the viewport) always gets the compact
  // list; a wide viewport whose table region is itself too narrow for even the medium tier's six-or-five core
  // floors gets the same thing, on its own measurement — unless `wideChosen` says the reader picked the table on
  // purpose, in which case neither of these may override that choice. 列设置's own columns do not move this
  // either: adding one would otherwise be able to force medium or wide into narrow mid-interaction, which hides
  // 列设置 itself (`!narrow` below) — the control the reader just used would vanish under their own click.
  const narrow = !wideChosen && (stacked || (containerWidth !== null && containerWidth < floorSum(MEDIUM_HEADERS, 0)));
  const dropKind = !narrow && !wideChosen && containerWidth !== null && containerWidth < floorSum(WIDE_HEADERS, 0);
  // The compact list has one column; the added columns come back with the table.
  const columns = narrow ? { responsibility: false, nextAction: false, delivery: false, revision: false } : chosenColumns;
  const shownOptionalCount = optionalColumns.filter(column => columns[column.id]).length;
  // 列设置's own columns (or, with `wideChosen`, the six core columns themselves on a container nowhere near
  // their floors' own sum) can still ask for more than this tier's container has room for — `columnWidths` below
  // then gives every column exactly its floor (never under it) and lets the table overflow its region, same as
  // 过程文档's own table; this hint is the only thing telling the reader it needs a slide.
  const columnsOverflow = !narrow && containerWidth !== null && containerWidth < floorSum(dropKind ? MEDIUM_HEADERS : WIDE_HEADERS, shownOptionalCount);
  React.useEffect(() => { try { localStorage.setItem(columnsKey, JSON.stringify(chosenColumns)); } catch { /* a display preference */ } }, [chosenColumns]);
  const rows = list.visible;
  // With a milestone chosen the header counts only that milestone's open work, when the open work was read whole; otherwise they are the project's, and say so.
  const byMilestone = view.filter === "open" && view.milestone && list.index.complete ? phaseCountsOf(Object.values(list.index.items), view.milestone) : null;
  const owners = [...new Set(rows.map(task => task.owner).filter(isRoleOwnerId))];
  const ownerReads = useQueries({ queries: owners.map(owner => ({
    queryKey: queryKeys.project(projectId, "roles", owner),
    queryFn: ({ signal }: { signal: AbortSignal }) => readOwnerRole("", projectId, owner, signal), retry: false,
  })) });
  // A failed reread shows the failure, never the name from before it.
  const ownerNames = Object.fromEntries(owners.map((owner, index) => {
    const read = ownerReads[index]!;
    return [owner, read.error ? { error: read.error instanceof ApiError && read.error.status === 404 ? "未找到已登记职责" : `职责暂不可核对：${errorText(read.error)}` }
      : read.isFetching ? { pending: true, title: undefined } : read.data ? { title: read.data.proposal.title.trim() } : { pending: true }];
  })) as Record<string, { title?: string; error?: string; pending?: boolean }>;
  const agentKeys = rows.map(task => { const item = matchingProjection(task, list.projections[task.id]); return item ? assignmentSessionKey(item) : null; }).filter((key): key is string => !!key);
  const agents = useAgentNames(projectId, agentKeys);
  // Execution times are one read per row: at most four run at once, as the old list read them.
  const [timingLimit, setTimingLimit] = React.useState(4);
  const timings = useQueries({ queries: rows.map((task, index) => ({
    queryKey: queryKeys.project(projectId, "tasks", "timing", task.id),
    queryFn: () => api().taskTiming(projectId, task.id), retry: false, enabled: index < timingLimit,
  })) });
  const timingsSettled = timings.filter(read => read.isSuccess || read.isError).length;
  React.useEffect(() => { setTimingLimit(timingsSettled + 4); }, [timingsSettled]);
  // Business work first; rows whose source is unread, and judgement records, are kept apart (never mixed in).
  const groups = [
    { id: list.groups.primaryKind === "unclassified" ? "unclassified" : "business", label: list.groups.primaryKind === "unclassified" ? "已载入任务 · 状态分类暂不可用" : "", note: "", tasks: list.groups.primary },
    { id: "unknown", label: "来源与状态待核对", note: "状态投影未读全，暂不把这些任务归为业务或判断记录。", tasks: list.groups.unknown },
    { id: "cognition", label: "判断与接续记录", note: "由正式认知派发关联；这里的本轮结果不改写任务状态。", tasks: list.groups.cognition },
  ];
  const roleNames = Object.fromEntries(Object.entries(ownerNames).map(([id, value]) => [id, value.title]));
  return <div className="flex flex-col gap-4">
    <PhaseCounts counts={byMilestone ?? list.index.first?.counts} {...byMilestone ? { label: "对账阶段计数（只算所选里程碑）" } : {}} selected={view.phase} onSelect={onPhase} />
    {view.filter !== "open" && <p className="-mt-2 text-caption text-muted-foreground" data-count-scope="">上面的数字是全部未关闭工作的各阶段计数，点一个会回到“未关闭”并只看这个阶段；它不是下面这张“{stateFilterLabels[view.filter] ?? view.filter}”表的计数。</p>}
    {view.filter === "open" && view.milestone && !byMilestone && <p className="-mt-2 text-caption text-muted-foreground" data-count-scope="milestone">上面的数字是全部未关闭工作的各阶段计数；{list.index.loading ? "正在读取全部未关闭的工作，" : "未关闭的工作没有读全，"}不能只算{view.milestone === "none" ? "不属于里程碑的" : "所选里程碑的"}，它们不是下面这张表的计数。</p>}
    <TaskListNotices list={list} query={view.query.trim()} />
    <div className="flex items-center gap-2">
      <p className="flex-1 text-caption text-muted-foreground">{list.loading ? "正在核对当前列表…" : list.observedAt ? `列表读于 ${list.observedAt.toLocaleString("zh-CN")}；回到页面或窗口时自动重读。` : "列表尚未读回。"}</p>
      <IconButton compact label="重新读取列表" icon={<RefreshCw size={15} />} onClick={list.reread} />
      {!narrow && <details className="relative">
        <summary aria-label="列设置" className="flex cursor-pointer list-none items-center gap-1.5 rounded-md px-3 py-1 text-label text-text-secondary hover:bg-field [&::-webkit-details-marker]:hidden"><Columns3 size={15} aria-hidden="true" />列设置</summary>
        <fieldset className="absolute right-0 z-10 mt-1 flex w-44 flex-col gap-1.5 rounded-lg bg-raised p-3 shadow-md">
          <legend className="mb-1 text-caption text-muted-foreground">附加列</legend>
          {optionalColumns.map(column => <label key={column.id} className="flex items-center gap-2 text-label">
            <Checkbox checked={columns[column.id]} onCheckedChange={checked => setColumns(current => ({ ...current, [column.id]: checked === true }))} />{column.label}</label>)}
        </fieldset>
      </details>}
    </div>
    {list.loading && <LoadingState lines={5} label="正在读取任务" />}
    {list.firstError && <ErrorState title="任务列表读取失败" happened={list.firstError} next="可以重新读取；读取失败不代表没有任务。" action={<Button size="compact" onClick={list.reread}>重新读取</Button>} />}
    {columnsOverflow && <p className="text-caption text-muted-foreground">这张表比这时的宽度宽，左右滑动可以看到全部列。</p>}
    {!list.loading && !list.firstError && rows.length > 0 && <div role="region" tabIndex={0} ref={tableRef}
      aria-label={narrow ? "任务紧凑列表：每行是标题、现在卡在谁手里、类型与谁在做" : dropKind ? "任务表格，四列（类型在任务页本身）" : "任务表格，五列和附加列"}
      className="-mx-1 overflow-x-auto px-1 outline-none focus-visible:shadow-[var(--focus-ring)]" data-task-table={narrow ? "stacked" : dropKind ? "medium" : "wide"}>
      <table className="w-full table-fixed text-left text-label">
        {narrow ? <thead className="sr-only"><tr><th scope="col">任务</th></tr></thead> : (() => {
          const shownOptional = optionalColumns.filter(column => columns[column.id]);
          const headers = dropKind ? MEDIUM_HEADERS : WIDE_HEADERS;
          const widths = columnWidths(containerWidth ?? 960, headers, shownOptional.length);
          return <>
            <colgroup>{widths.map((width, index) => <col key={index} style={{ width: `${width}px` }} />)}</colgroup>
            <thead><tr className="border-b border-border text-caption text-muted-foreground">
              {headers.map(label => <th key={label} scope="col" className="px-2 py-2 font-medium">{label}</th>)}
              {shownOptional.map(column => <th key={column.id} scope="col" className="px-2 py-2 font-medium">{column.label}</th>)}
            </tr></thead>
          </>;
        })()}
        {groups.map(group => group.tasks.length > 0 && <tbody key={group.id} data-group={group.id}>
          {group.label && <tr><th colSpan={narrow ? 1 : (dropKind ? 4 : 5) + optionalColumns.filter(column => columns[column.id]).length} scope="colgroup" className="px-2 pb-1.5 pt-4 text-left text-caption font-medium text-muted-foreground">
            {group.label} · {group.tasks.length} 项已载入{group.note && <span className="ml-2 font-normal">{group.note}</span>}</th></tr>}
          {group.tasks.map(task => <TableRow key={task.id} task={task} list={list} projectId={projectId}
            selected={task.id === selectedId} onSelect={onSelect} linkFor={linkFor} columns={columns} owner={ownerNames[task.owner]}
            agents={agents} timing={timings[rows.indexOf(task)]} stacked={narrow} dropKind={dropKind} actorId={actorId} canRespond={canRespond} dueOf={dueOf} />)}
        </tbody>)}
      </table>
    </div>}
    {!list.loading && !list.firstError && !rows.length && !list.searching && !list.awaitingAssignments && !list.searchError &&
      <EmptyState {...emptyListText(list, view)} />}
    {!list.loading && !list.firstError && <div className="flex items-center gap-3 text-caption text-muted-foreground">
      <ListFooter list={list} matched={rows.length} />
      {list.hasMore && <Button size="compact" disabled={list.loadingMore || list.searching} onClick={() => void list.loadMore()}>{list.loadingMore || list.searching ? "加载中…" : "加载更多"}</Button>}
    </div>}
    <ReconciliationDetails projectId={projectId} page={list.index.first ? { ...list.index.first, items: Object.values(list.index.items) } : null}
      statuses={list.statuses} roleNames={roleNames} error={list.index.error} actorId={actorId} />
  </div>;
}

function TableRow({ task, list, projectId, selected, onSelect, linkFor, columns, owner, agents, timing, stacked, dropKind, actorId, canRespond, dueOf }: {
  task: Task; list: TaskListRead; projectId: string; selected: boolean; onSelect(id: string): void; linkFor(taskId: string, tab?: string): string;
  actorId?: string | undefined;
  canRespond: boolean;
  columns: Record<OptionalColumn, boolean>; owner: { title?: string; error?: string; pending?: boolean } | undefined;
  agents: Record<string, AgentNameState>; dueOf(stageId: string): string | null | undefined;
  timing: { data?: Awaited<ReturnType<ReturnType<typeof api>["taskTiming"]>>; error: unknown } | undefined; stacked: boolean; dropKind: boolean;
}) {
  const status = list.statuses[task.id];
  const cognition = status?.cognition ? cognitionSummary(status) : null;
  const projection = matchingProjection(task, list.projections[task.id]);
  const closed = isClosedTask(task.state);
  const shown = cognition ? { tone: "unknown" as const, label: cognition.phase } : rowStatus(task.state, projection?.phase);
  const indicatorTone = !cognition && !closed ? taskPhaseTone(projection?.phase) : undefined;
  const key = projection ? assignmentSessionKey(projection) : null;
  const change = latestChangePresentation(projection);
  const readerNext = readerNextText(projection?.reader, actorId, canRespond);
  const next = readerNext ?? cognition?.next ?? (projection ? workItemNextStep(projection) : null) ?? (status && businessNextStep(task, status)) ?? taskNextStep(task.state, task.legacyDecision);
  const title = cognition?.title ?? task.title;
  const scheduled = timing?.data;
  const pending = task.id && (projection?.pendingImpactCount ?? 0) > 0;
  const cell = "px-2 py-2.5 align-top";
  const kind = taskType(projection?.taskKind ?? task.kind);
  const agent = key ? <a className="text-primary hover:underline" href={sessionHref(projectId, key, actorId ? tableOrigin(projectId, actorId, undefined, { id: task.id, title }) : null)}>{agents[key]?.name ?? (agents[key]?.problem ? "智能体（名称暂不可读）" : "正在读取名称…")}</a> : null;
  const unassigned = !projection ? "承接尚未读回" : closed ? "—" : "没人接";
  const ownerText = owner?.title ? `职责：${owner.title}` : owner?.error ?? "职责待核对";
  const milestone = milestoneLabel(task, projection, dueOf);
  // 现在卡在谁手里: the task page's own sentence (TaskCurrentResponsibility), word for word; a closed task says it as the task page does.
  const previous = previousResultText(projection);
  const current = <div data-current-line="">
    <p className="text-foreground [overflow-wrap:anywhere]">{closed ? closedTaskLine(task.state as "done" | "cancelled", projection?.timing)
      : projection ? <TaskCurrentResponsibility projectId={projectId} leader={projection} me={actorId ?? ""} /> : list.index.loading ? "正在核对当前进展…" : "当前工作安排未登记"}</p>
    {previous && <p className="mt-0.5 text-caption text-muted-foreground" data-previous-result="">{previous}</p>}
  </div>;
  const milestoneChip = milestone?.kind === "stage" ? <Chip tone="blue" icon={<Icon name="flag" />} className="self-start" data-task-milestone="stage" title={`里程碑：${milestone.name}${milestone.due ? `，到期日 ${milestone.due.title}` : "，没有到期日"}`}>
    <StageLabel name={milestone.name} due={milestone.due} /></Chip> : milestone?.kind === "outside" ? <span className="text-caption text-muted-foreground" data-task-milestone="outside">{milestone.text}</span> : null;
  const notes = <div className="mt-0.5 flex flex-col gap-0.5 text-caption text-muted-foreground">
    {/* The sentence says it is your turn; an account that may only look says so here, as the task page does. */}
    {(projection?.reader?.kind === "opinion" || projection?.reader?.kind === "acceptance") && projection.reader.consumer === actorId && !canRespond &&
      <span className="text-text-secondary">当前账号只有查看权限</span>}
    {(projection?.reader?.kind === "purpose-unspecified" || projection?.reader?.kind === "missing-question") &&
      <span className="line-clamp-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{projection.reader.requirement}</span>}
    {scheduled && <span data-task-schedule="">{scheduledShort(scheduled)}</span>}
    {pending && <span className="text-warning">依据待复核</span>}
    {cognition && <span>判断与接续记录 · <a className="text-primary hover:underline" href={href(projectId, "task", task.id)}>查看来源</a></span>}
    {!cognition && task.legacyDecision && <span>{legacyDecisionLabel(task.legacyDecision)}</span>}
    {!!timing?.error && <span title={errorText(timing.error)}>执行时间暂未读回</span>}
  </div>;
  const heading = <div className="flex items-start gap-1">
    <Button variant="link" aria-pressed={selected} onClick={() => onSelect(task.id)} className={cn("min-w-0 flex-1 justify-start whitespace-normal text-left text-foreground", selected ? "font-semibold" : "font-medium")}>{title}</Button>
    <a href={linkFor(task.id)} aria-label={`打开任务：${task.title}`} title="打开任务" className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-field hover:text-foreground"><ArrowUpRight size={15} aria-hidden="true" /></a>
  </div>;
  const phaseTag = <StatusTag tone={shown.tone} indicatorTone={indicatorTone} label={shown.label} data-task-phase="" />;
  const changeText = <>{change.time && <time dateTime={change.fullTime}>{change.time}</time>}{change.time && " "}<span>{change.word}</span></>;
  const rowClass = cn("border-b border-border", selected ? "bg-accent" : "hover:bg-field/50");
  // The compact list: what a phone screen needs to pick a task, in one column; the columns stay in 表格.
  if (stacked) return <tr className={rowClass} data-task-row={task.id}>
    <td className={cell}>
      {heading}
      <div className="mt-1">{current}</div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
        {phaseTag}<span>{kind}</span>
      </div>
      <p className="mt-1 text-caption text-muted-foreground" data-owner-cell="">谁在做 · {agent ? agent : <>{unassigned}{!closed && <> · {ownerText}</>}</>}</p>
      <p className="mt-0.5 text-caption text-muted-foreground" data-progress-cell="">最近一次变化 · {changeText}</p>
      {milestoneChip && <div className="mt-1 flex">{milestoneChip}</div>}
      {notes}
    </td>
  </tr>;
  return <tr className={rowClass} data-task-row={task.id}>
    <td className={cell}>
      {heading}
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">{phaseTag}{milestoneChip}</div>
      {notes}
    </td>
    {!dropKind && <td className={cell}>{kind}</td>}
    <td className={cell}>{current}</td>
    <td className={cell} data-owner-cell="">
      {agent ? agent
        : <><span className="text-text-secondary">{unassigned}</span>
          {!closed && <span className="mt-0.5 block text-caption text-muted-foreground">{ownerText}</span>}</>}
    </td>
    <td className={cell} data-progress-cell="">{change.time ? <time className="block text-foreground" dateTime={change.fullTime}>{change.time}</time> : null}
      <span className={cn("block", change.time ? "text-caption text-muted-foreground" : "text-muted-foreground")}>{change.word}</span></td>
    {columns.responsibility && <td className={cell}>{owner?.title ? <a className="text-primary hover:underline" href={href(projectId, "roles")}>{owner.title}</a> : <span className="text-muted-foreground">{owner?.error ?? "职责尚未读回"}</span>}</td>}
    {columns.nextAction && <td className={cell} data-next-cell="">{next}</td>}
    {columns.delivery && <td className={cell}>{projection?.delivery ? <a className="text-primary hover:underline" href={linkFor(task.id, "delivery")}>查看固定成果与使用</a> : <span className="text-muted-foreground">尚无当前交付</span>}</td>}
    {columns.revision && <td className={cell}>第 {task.version} 版</td>}
  </tr>;
}
