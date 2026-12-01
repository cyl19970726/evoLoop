// The 里程碑 table on 今天 (docs/frontend/core-layout-design.md 里程碑; the design canvas "方向 E"): the one place milestones are listed. The goal
// is the top line and opens to its full text; a time axis runs from today to the last due date; each row is the due date in large narrow digits, the name,
// the days left and the open Tasks (a bar and the number). A click on the row opens that milestone's detail (目标与里程碑 `?stage=`), a click on the number
// opens the Task list filtered to it; a milestone with no open Task still has its row and says 没人在推. Reviewed milestones fold under the table.
// Every figure comes from @evoloop/ui (TimeAxis, Meter, Chip, Icon); nothing is drawn here.
import * as React from "react";
import type { Goal } from "@evoloop/contracts";
import type { StageProjection } from "@evoloop/contracts/stage-projection";
import { Button, Chip, Icon, Meter, TimeAxis, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { isRoleOwnerId } from "../../shared/ownerRole";
import { RoleName } from "../../shared/ui/RecordName";
import { href } from "../../shared/ui/shared";
import { useStageProjection } from "./stagesRead";
import { NO_MILESTONES, NOBODY, PHONE_ROW_LIMIT, boardRows, countLabel, foldedHeading, goalLine, milestoneAxis, outsideCount, phoneRows, shareLabel, type MilestoneRow, statusLook } from "./milestonePresentation";
import { overdueNote } from "./stagesPresentation";

const muted = "text-caption text-muted-foreground";
const link = "rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";
// Narrow (the phone): date, name with the days under it, count. From 36rem of the card's own width: date, name, days, bar and count, arrow.
const grid = "grid-cols-[3.25rem_minmax(0,1fr)_auto] @xl:grid-cols-[3.75rem_minmax(0,1fr)_5.75rem_minmax(7rem,13.75rem)_1.125rem]";

/** The address of the Task list filtered to one milestone, or to the Tasks outside every milestone. */
export const milestoneTasksHref = (projectId: string, milestone: string): string => `${href(projectId, "work")}?milestone=${encodeURIComponent(milestone)}`;
/** The address of one milestone's detail (目标与里程碑 `?stage=`). */
export const milestoneDetailHref = (projectId: string, id: string) => `${href(projectId, "journey")}?stage=${id}`;
const detailHref = milestoneDetailHref;

function When({ row, narrow = false }: { row: MilestoneRow; narrow?: boolean }) {
  if (narrow && row.nobody) return <span className="text-caption text-warning">{NOBODY}</span>;
  if (row.when.chip) return <Chip tone={row.when.chip.tone} overdue={row.when.chip.overdue} title={row.statusLabel} className="w-fit">{row.when.text}</Chip>;
  return <span className={muted}>{row.when.text}</span>;
}

function Row({ projectId, row, rows, folded = false, phoneHidden = false }: { projectId: string; row: MilestoneRow; rows: readonly MilestoneRow[]; folded?: boolean; /** Past the phone's short list: shown there only after 还有 N 个. */ phoneHidden?: boolean }) {
  const status = statusLook(row.status);
  const count = row.open > 0
    ? <a href={milestoneTasksHref(projectId, row.id)} aria-label={countLabel(row)} data-milestone-count={row.open}
      className="relative z-[2] min-w-11 rounded-sm text-right font-numeric text-figure font-medium tabular-nums text-foreground outline-none hover:text-primary hover:underline focus-visible:shadow-[var(--focus-ring)]">{row.open} 项</a>
    : <span data-milestone-count="0" title={row.closed ? `另有 ${row.closed} 项已关闭` : undefined}
      className={cn("min-w-11 whitespace-nowrap text-right font-numeric text-figure font-medium tabular-nums", row.nobody ? "text-warning" : "text-muted-foreground")}>
      {!row.nobody && row.closed ? `已关闭 ${row.closed} 项` : "0 项"}</span>;
  return <li data-milestone-row={row.id} data-current={row.current ? "true" : undefined} data-nobody={row.nobody ? "" : undefined} className={cn("border-t border-border first:border-t-0", phoneHidden && "max-compact:hidden")}>
    <div className={cn("group relative grid min-h-[3.375rem] items-center gap-x-3.5 rounded-lg px-3 py-1.5 transition-colors duration-150 hover:bg-selected motion-reduce:transition-none has-[[data-milestone-link]:focus-visible]:shadow-[var(--focus-ring)]", grid)}>
      <span title={row.date.title} className={cn("whitespace-nowrap font-numeric text-heading font-semibold tabular-nums", row.current ? "text-running @xl:text-foreground" : row.date.text.includes("-") ? "text-foreground" : "text-muted-foreground")}>{row.date.text}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          {/* Inverted as the drawing's .tag: the text colour as the ground, the page colour as the text. */}
          {row.current && <span data-current-mark="" className="shrink-0 rounded-md bg-foreground px-2 py-px text-caption font-semibold text-background">当前</span>}
          <span title={row.statusLabel} className="inline-flex shrink-0"><Icon name={status.icon} size={15} strokeWidth={2.4} label={row.statusLabel} className={status.color} /></span>
          {/* The name is the row's link; its box covers the whole row above the bar and the chips, and the count sits above it as a link of its own. The row draws the ring when the link has focus. */}
          <a href={detailHref(projectId, row.id)} title={row.name} aria-current={row.current ? "true" : undefined} data-milestone-link=""
            className={cn("min-w-0 truncate text-small text-foreground outline-none after:absolute after:inset-0 after:z-[1] after:rounded-lg after:content-['']", row.current && "font-semibold")}>{row.name}</a>
        </span>
        <span className="@xl:hidden"><When row={row} narrow /></span>
      </span>
      <span className="hidden @xl:block"><When row={row} /></span>
      <span className="flex min-w-0 items-center justify-end gap-2.5">
        {!folded && <span className="hidden min-w-0 flex-1 @xl:flex">
          {row.nobody ? <Chip tone="waiting" icon={<Icon name="warning" />} data-nobody-chip="">{NOBODY}</Chip>
            : row.share !== null && row.open > 0 ? <Meter percent={row.share} label={shareLabel(row, rows)} className="w-full" /> : null}
        </span>}
        {count}
      </span>
      <Icon name="arrow-right" size={18} className="hidden text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none @xl:block" />
    </div>
  </li>;
}

function GoalLine({ projectId, goal, goals, note, partial }: { projectId: string; goal: Goal | undefined; goals: readonly Goal[]; note: string; partial: boolean }) {
  const summary = goal ? `目标：${goal.outcome}` : note;
  return <details className="group min-w-0 flex-1 basis-60 text-small" data-milestone-goal="">
    <summary className="flex min-w-0 cursor-pointer list-none items-center gap-1.5 rounded-sm text-text-secondary outline-none hover:text-foreground focus-visible:shadow-[var(--focus-ring)] [&::-webkit-details-marker]:hidden">
      <Icon name="target" size={16} className="text-muted-foreground" />
      <span className="min-w-0 truncate" title={goal?.outcome}>{summary}</span>
      <Icon name="chevron-right" size={14} className="shrink-0 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
    </summary>
    <div className="mt-2 flex flex-col gap-1.5 border-l-2 border-border pl-3 text-text-secondary" data-milestone-goal-text="">
      {goal ? <>
        <p className="m-0 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{goal.outcome}</p>
        <p className="m-0">谁会使用：{goal.consumer} · 承接：{isRoleOwnerId(goal.owner) ? <RoleName projectId={projectId} roleId={goal.owner} /> : goal.owner}</p>
        {goal.constraints.trim() && <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">约束：{goal.constraints}</p>}
        {goal.scope.trim() && <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">范围：{goal.scope}</p>}
        <a className={cn(link, "w-fit text-caption")} href={`${href(projectId, "journey")}?goal=${goal.id}`}>目标的修订与里程碑</a>
      </> : goals.length ? <ul className="m-0 flex list-none flex-col gap-1 p-0">{goals.map(item => <li key={item.id}>
        <a className={cn(link, "[overflow-wrap:anywhere]")} href={`${href(projectId, "journey")}?goal=${item.id}`}>{item.outcome}</a></li>)}</ul>
        : <p className="m-0">{note}</p>}
      {partial && goals.length > 0 && <p className={cn(muted, "m-0")} data-goals-partial="">目标列表只覆盖已读的部分（{goals.length} 个），没读到的不在这里。</p>}
    </div>
  </details>;
}

export interface MilestoneBoardProps {
  projectId: string; active: boolean;
  /** The goals read for the overview (null while unread); the goal line shows the current milestone's goal, or the only one of a list read whole. */
  goals: readonly Goal[] | null;
  /** Every page of goals was read. */
  goalsComplete?: boolean | undefined;
  /** Why the goals (or the stages read with them) were not read this time. */
  goalProblem?: string | undefined;
  /** The text of each stage, for an old milestone without a short name. */
  deliverables?: ReadonlyMap<string, string> | undefined;
}

export function MilestoneBoard({ projectId, active, goals, goalsComplete = false, goalProblem, deliverables }: MilestoneBoardProps) {
  const projection = useStageProjection(projectId, active);
  const [foldOpen, setFoldOpen] = React.useState(false);
  const data = projection.data;
  const currentGoalId = data?.stages.find(stage => stage.id === data.currentStageId)?.goalId ?? null;
  const line = goalLine({ goals, complete: goalsComplete, problem: !!goalProblem }, currentGoalId);
  return <section aria-labelledby="overview-milestones" data-overview-stages="" data-milestones=""
    className="@container flex min-w-0 flex-col gap-1.5 compact:rounded-xl compact:border compact:border-border compact:bg-raised compact:px-5 compact:pb-2 compact:pt-4">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5">
      <h2 id="overview-milestones" className="text-figure font-semibold text-foreground">里程碑</h2>
      <GoalLine projectId={projectId} goals={goals ?? []} goal={goals?.find(goal => goal.id === line.goalId)} note={line.note} partial={line.partial} />
      {data && <Outside projectId={projectId} projection={data} />}
    </div>
    {projection.isPending && <p className={muted} role="status">正在读取里程碑…</p>}
    {projection.isError && !data && <p className={muted} role="status">里程碑这次没有读到（{errorText(projection.error)}）。读不到不代表没有里程碑。</p>}
    {data && <Table projectId={projectId} projection={data} deliverables={deliverables} foldOpen={foldOpen} onFold={() => setFoldOpen(open => !open)} />}
  </section>;
}

function Outside({ projectId, projection }: { projectId: string; projection: StageProjection }) {
  const { total, unowned } = outsideCount(projection);
  if (!total) return null;
  return <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-small" data-outside="">
    <a className={link} href={milestoneTasksHref(projectId, "none")} data-outside-link="">{total} 项任务不属于里程碑</a>
    {unowned > 0 && <span className={muted} data-unowned="">其中 {unowned} 项还没登记归属 · <a className={link} href={`${href(projectId, "journey")}#unassigned`}>去登记</a></span>}
  </p>;
}

/** A phone shows this many milestones, then 还有 N 个 (the rest opens in place). */

function Table({ projectId, projection, deliverables, foldOpen, onFold }: { projectId: string; projection: StageProjection; deliverables?: ReadonlyMap<string, string> | undefined; foldOpen: boolean; onFold(): void }) {
  const { main, folded } = boardRows(projection, deliverables);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const phoneShown = phoneRows(main);
  const axis = milestoneAxis(projection, main);
  const overdue = main.some(row => row.when.chip?.overdue);
  if (!main.length && !folded.length) return <p className="m-0 py-2 text-small text-text-secondary" data-no-stages="">{NO_MILESTONES}。<a className={link} href={href(projectId, "journey")}>到目标与里程碑提出里程碑</a></p>;
  return <>
    {axis && <div className="pb-1 pt-2" data-milestone-axis="">
      <TimeAxis className="hidden @xl:block" start={axis.start} end={axis.end} today={axis.today} marks={axis.marks} label={axis.label} />
      <TimeAxis className="@xl:hidden" compact start={axis.start} end={axis.end} today={axis.today} marks={axis.compactMarks} label={axis.label} />
    </div>}
    {main.length ? <ul aria-label="里程碑" className="m-0 flex list-none flex-col p-0 max-compact:-mx-3">{main.map(row => <Row key={row.id} projectId={projectId} row={row} rows={main} phoneHidden={!moreOpen && !phoneShown.has(row.id)} />)}</ul>
      : <p className="m-0 py-2 text-small text-text-secondary" data-no-stages="">{NO_MILESTONES}在推进。<a className={link} href={href(projectId, "journey")}>到目标与里程碑提出里程碑</a></p>}
    {main.length > PHONE_ROW_LIMIT && <Button variant="ghost" size="compact" aria-expanded={moreOpen} onClick={() => setMoreOpen(open => !open)} data-milestone-more-phone=""
      className="-ml-2 w-fit text-primary compact:hidden">{moreOpen ? "收起" : `还有 ${main.length - PHONE_ROW_LIMIT} 个`}</Button>}
    {overdue && <p className={cn(muted, "m-0 px-3")} data-overdue-note="">过了几天{overdueNote(projection)}</p>}
    {folded.length > 0 && <>
      <Button variant="ghost" size="compact" aria-expanded={foldOpen} aria-controls="overview-milestones-folded" onClick={onFold} data-folded-toggle=""
        className="-ml-2 h-11 w-fit gap-1.5 text-text-secondary">
        <Icon name="chevron-right" size={16} className={cn("transition-transform duration-200 motion-reduce:transition-none", foldOpen && "rotate-90")} />{foldedHeading(folded, projection)}
      </Button>
      {foldOpen && <ul id="overview-milestones-folded" aria-label="已回看的里程碑" className="m-0 flex list-none flex-col p-0 pb-2" data-folded-stages="">
        {folded.map(row => <Row key={row.id} projectId={projectId} row={row} rows={folded} folded />)}</ul>}
    </>}
  </>;
}
