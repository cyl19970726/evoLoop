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
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import { useStageProjection } from "./stagesRead";
import { NO_MILESTONES, NOBODY, PHONE_ROW_LIMIT, boardRows, countLabel, foldedHeading, goalLine, milestoneAxis, outsideCount, phoneRows, shareLabel, type MilestoneRow, statusLook } from "./milestonePresentation";
import { overdueNote } from "./stagesPresentation";

const muted = "text-caption text-muted-foreground";
const link = "rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";
// A phone (MobileE .ms): date 46px, name with the days under it, count; 12px apart, 48px high, set to the column's edges; no tag and no icon.
// From the compact width on (TodayE .ms-row), with the 当前 tag and the status icon, by the card's own width:
// - 36rem and wider: date 62px, name, days 72px, bar and count 112–220px, arrow 18px; 14px apart, 54px high.
// - 28rem to 36rem (1280 with the right column open): the same without the bar; the count stays, and 没人在推 is said under the name.
// - narrower (1100 with the right column open): date 52px, name with the days under it, count.
// In the two wider ones the name column never gets less than 10.5rem (the tag, the icon and six or seven characters of the name): the bar gives way
// first, then goes. Where the bar is not drawn, the count of a milestone nobody works towards is amber, as on the phone.
// A name longer than its column is cut, and says itself whole on hover. A days column holds a wider chip (过了 12 天) by growing.
// The date column's own floor stays the drawing's exact figure (46/52/62px): a same-year date (MM-DD, the
// ordinary case) renders at exactly that width, unchanged. `max-content` only grows it past that floor for a date
// that also carries a year (milestonePresentation.ts's date.text) — "2027-12-02" measures ~96px at text-heading,
// more than twice 52px, and a fixed column let it run into the 当前/未接受 tag sharing the row with it.
const grid = "grid-cols-[minmax(2.875rem,max-content)_minmax(0,1fr)_auto] gap-x-3 compact:grid-cols-[minmax(3.25rem,max-content)_minmax(0,1fr)_auto] compact:gap-x-3.5 "
  + "compact:@md:grid-cols-[minmax(3.875rem,max-content)_minmax(10.5rem,1fr)_minmax(4.5rem,max-content)_auto_1.125rem] "
  + "compact:@xl:grid-cols-[minmax(3.875rem,max-content)_minmax(10.5rem,1fr)_minmax(4.5rem,max-content)_minmax(7rem,13.75rem)_1.125rem]";

/** The address of the Task list filtered to one milestone, or to the Tasks outside every milestone. */
export const milestoneTasksHref = (projectId: string, milestone: string): string => `${href(projectId, "work")}?milestone=${encodeURIComponent(milestone)}`;
/** The address of one milestone's detail (目标与里程碑 `?stage=`). */
export const milestoneDetailHref = (projectId: string, id: string) => `${href(projectId, "journey")}?stage=${id}`;
const detailHref = milestoneDetailHref;

function When({ row, narrow = false }: { row: MilestoneRow; narrow?: boolean }) {
  // The phone's line under the name starts with 当前 for the current one (MobileE: 当前，还有 4 天), since the narrow row has no tag.
  const lead = narrow && row.current ? "当前，" : "";
  // A narrow card on a wide screen has the tag, so 当前 is not said twice there.
  if (narrow && row.nobody) return <span className="text-caption text-warning"><span className="compact:hidden">{lead}</span>{NOBODY}</span>;
  if (row.when.chip) return <span className="flex min-w-0 items-center gap-1">{lead && <span className={cn(muted, "compact:hidden")}>当前</span>}
    <Chip tone={row.when.chip.tone} overdue={row.when.chip.overdue} title={row.statusLabel} className="w-fit">{row.when.text}</Chip></span>;
  return <span className={muted}><span className="compact:hidden">{lead}</span>{row.when.text}</span>;
}

function Row({ projectId, row, rows, folded = false, phoneHidden = false }: { projectId: string; row: MilestoneRow; rows: readonly MilestoneRow[]; folded?: boolean; /** Past the phone's short list: shown there only after 还有 N 个. */ phoneHidden?: boolean }) {
  const status = statusLook(row.status);
  // The count as drawn: 16px medium in the wide table, 15px regular on the phone, where the one nobody works towards is amber.
  const size = "font-numeric tabular-nums text-figure font-normal compact:text-body compact:font-medium";
  const count = row.open > 0
    ? <a href={milestoneTasksHref(projectId, row.id)} aria-label={countLabel(row)} data-milestone-count={row.open}
      className={cn("relative z-[2] min-w-11 rounded-sm text-right text-foreground outline-none hover:text-primary hover:underline focus-visible:shadow-[var(--focus-ring)]", size)}>{row.open} 项</a>
    : <span data-milestone-count="0" title={row.closed ? `另有 ${row.closed} 项已关闭` : undefined}
      className={cn("min-w-11 whitespace-nowrap text-right", size, row.nobody ? "text-warning compact:@xl:text-foreground" : "text-muted-foreground")}>
      {!row.nobody && row.closed ? `已关闭 ${row.closed} 项` : "0 项"}</span>;
  return <li data-milestone-row={row.id} data-current={row.current ? "true" : undefined} data-nobody={row.nobody ? "" : undefined} className={cn("border-t border-border first:border-t-0", phoneHidden && "max-compact:hidden")}>
    <div className={cn("group relative grid min-h-12 items-center rounded-row transition-colors duration-150 hover:bg-selected motion-reduce:transition-none has-[[data-milestone-link]:focus-visible]:shadow-[var(--focus-ring)] compact:min-h-[3.375rem] compact:px-3 compact:py-1.5", grid)}>
      <span title={row.date.title} className={cn("whitespace-nowrap font-numeric text-date font-semibold tabular-nums compact:text-heading", row.current ? "text-running compact:text-foreground" : row.date.text.includes("-") ? "text-foreground" : "text-muted-foreground")}>{row.date.text}</span>
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          {/* Inverted as the drawing's .tag: ink as the ground, the colour on ink as the text, 6px corners. The phone drawing has no tag and no status
              icon: there 当前 leads the line under the name, and the status is said to a screen reader. */}
          {row.current && <span data-current-mark="" className="hidden shrink-0 rounded-sm bg-ink px-1.75 py-px text-caption font-semibold text-on-ink compact:inline">当前</span>}
          <span title={row.statusLabel} className="hidden shrink-0 compact:inline-flex"><Icon name={status.icon} size={14} strokeWidth={2.4} label={row.statusLabel} className={status.color} /></span>
          {/* Narrow: the status word for a screen reader, ahead of the name (inside the truncated link it would sit past the row's end). */}
          <span className="sr-only compact:hidden">{row.statusLabel}：</span>
          {/* The name is the row's link; its box covers the whole row above the bar and the chips, and the count sits above it as a link of its own. The row draws the ring when the link has focus. */}
          <a href={detailHref(projectId, row.id)} title={row.name} aria-current={row.current ? "true" : undefined} data-milestone-link=""
            className={cn("min-w-0 truncate text-figure leading-(--leading-tight) text-foreground outline-none after:absolute after:inset-0 after:z-[1] after:rounded-row after:content-[''] compact:leading-(--leading-body)", row.current && "font-semibold compact:font-normal")}>{row.name}</a>
        </span>
        {/* The line under the name: the days where they have no column of their own; 没人在推 wherever the bar (and its chip) is not drawn. */}
        <span data-milestone-under="" className={cn("leading-(--leading-tight)", row.nobody ? "compact:@xl:hidden" : "compact:@md:hidden")}><When row={row} narrow /></span>
      </span>
      <span className="hidden compact:@md:block"><When row={row} /></span>
      <span className="flex min-w-0 items-center justify-end gap-2.5">
        {!folded && <span className="hidden min-w-0 flex-1 compact:@xl:flex">
          {row.nobody ? <Chip tone="waiting" icon={<Icon name="warning" />} data-nobody-chip="">{NOBODY}</Chip>
            : row.share !== null && row.open > 0 ? <Meter percent={row.share} label={shareLabel(row, rows)} className="w-full" /> : null}
        </span>}
        {count}
      </span>
      <Icon name="arrow-right" size={18} className="hidden text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none compact:@md:block" />
    </div>
  </li>;
}

/** The goal, one line in 13px as drawn (目标：…), no icon before or after; the line itself opens to the full goal. */
function GoalLine({ projectId, goal, goals, note, partial }: { projectId: string; goal: Goal | undefined; goals: readonly Goal[]; note: string; partial: boolean }) {
  const summary = goal ? `目标：${goal.outcome}` : note;
  return <details className="group min-w-[12.5rem] flex-1 text-label" data-milestone-goal="">
    <summary title={goal ? `${goal.outcome}（点开看全文）` : undefined} className="block min-w-0 cursor-pointer list-none truncate rounded-sm text-text-secondary outline-none hover:text-foreground focus-visible:shadow-[var(--focus-ring)] group-open:text-foreground [&::-webkit-details-marker]:hidden">
      {summary}
    </summary>
    <div className="mt-2 flex flex-col gap-1.5 border-l-2 border-border pl-3 text-small text-text-secondary" data-milestone-goal-text="">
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
  // The phone drawing's table has only its title above it: there the goal and the Tasks outside every milestone come after the rows.
  const phone = !useMediaQuery("(min-width: 760px)");
  const goalLineNode = <GoalLine projectId={projectId} goals={goals ?? []} goal={goals?.find(goal => goal.id === line.goalId)} note={line.note} partial={line.partial} />;
  const outside = data && <Outside projectId={projectId} projection={data} />;
  return <section aria-labelledby="overview-milestones" data-overview-stages="" data-milestones=""
    className="@container flex min-w-0 flex-col gap-1.5 compact:rounded-xl compact:border compact:border-border compact:bg-raised compact:px-5 compact:pb-2 compact:pt-4.5 compact:shadow-card">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5">
      <h2 id="overview-milestones" className="text-small font-semibold text-foreground compact:text-figure">里程碑</h2>
      {!phone && goalLineNode}
      {!phone && outside}
    </div>
    {projection.isPending && <p className={muted} role="status">正在读取里程碑…</p>}
    {projection.isError && !data && <p className={muted} role="status">里程碑这次没有读到（{errorText(projection.error)}）。读不到不代表没有里程碑。</p>}
    {data && <Table projectId={projectId} projection={data} deliverables={deliverables} foldOpen={foldOpen} onFold={() => setFoldOpen(open => !open)} phone={phone} />}
    {phone && <div className="flex flex-col items-start gap-1.5 border-t border-border pt-2.5" data-milestone-extra="">{goalLineNode}{outside}
      {data && <Unowned projectId={projectId} projection={data} />}</div>}
  </section>;
}

/** 15 项任务不属于里程碑, as drawn (13px, the link colour). */
function Outside({ projectId, projection }: { projectId: string; projection: StageProjection }) {
  const { total } = outsideCount(projection);
  if (!total) return null;
  return <a className={cn(link, "text-label")} href={milestoneTasksHref(projectId, "none")} data-outside-link="">{total} 项任务不属于里程碑</a>;
}

/** Not in the drawing, kept under the rows: how many of the Tasks outside have no record yet, and where they are filed. */
function Unowned({ projectId, projection }: { projectId: string; projection: StageProjection }) {
  const { unowned } = outsideCount(projection);
  if (!unowned) return null;
  return <p className={cn(muted, "m-0 compact:px-3")} data-unowned="">不属于里程碑的任务里，{unowned} 项还没登记归属 · <a className={link} href={`${href(projectId, "journey")}#unassigned`}>去登记</a></p>;
}

function Table({ projectId, projection, deliverables, foldOpen, onFold, phone }: { projectId: string; projection: StageProjection; deliverables?: ReadonlyMap<string, string> | undefined; foldOpen: boolean; onFold(): void; phone: boolean }) {
  const { main, folded } = boardRows(projection, deliverables);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const phoneShown = phoneRows(main);
  const axis = milestoneAxis(projection, main);
  const overdue = main.some(row => row.when.chip?.overdue);
  if (!main.length && !folded.length) return <p className="m-0 py-2 text-small text-text-secondary" data-no-stages="">{NO_MILESTONES}。<a className={link} href={href(projectId, "journey")}>到目标与里程碑提出里程碑</a></p>;
  return <>
    {/* The rows start 3px under the axis (TodayE: the axis 56px high, then 4px; the first row at 885); the section's own gap is 6px. */}
    {axis && <div className="-mb-0.75 pt-2" data-milestone-axis="">
      <TimeAxis className="hidden @xl:block" start={axis.start} end={axis.end} today={axis.today} marks={axis.marks} label={axis.label} />
      <TimeAxis className="@xl:hidden" compact start={axis.start} end={axis.end} today={axis.today} marks={axis.compactMarks} label={axis.label} />
    </div>}
    {main.length ? <ul aria-label="里程碑" className="m-0 flex list-none flex-col p-0">{main.map(row => <Row key={row.id} projectId={projectId} row={row} rows={main} phoneHidden={!moreOpen && !phoneShown.has(row.id)} />)}</ul>
      : <p className="m-0 py-2 text-small text-text-secondary" data-no-stages="">{NO_MILESTONES}在推进。<a className={link} href={href(projectId, "journey")}>到目标与里程碑提出里程碑</a></p>}
    {main.length > PHONE_ROW_LIMIT && <Button variant="ghost" size="compact" aria-expanded={moreOpen} onClick={() => setMoreOpen(open => !open)} data-milestone-more-phone=""
      className="-ml-2 h-9 w-fit font-normal text-primary compact:hidden">{moreOpen ? "收起" : `还有 ${main.length - PHONE_ROW_LIMIT} 个`}</Button>}
    {overdue && <p className={cn(muted, "m-0 px-3")} data-overdue-note="">过了几天{overdueNote(projection)}</p>}
    {!phone && <Unowned projectId={projectId} projection={projection} />}
    {/* As the drawing's .more-btn: 44px high, 13px regular, the chevron 16px, 8px before it and 10px after the words. */}
    {folded.length > 0 && <>
      <Button variant="ghost" size="compact" aria-expanded={foldOpen} aria-controls="overview-milestones-folded" onClick={onFold} data-folded-toggle=""
        className="-ml-2 h-11 w-fit gap-1.5 pl-2 pr-2.5 font-normal text-text-secondary [&_svg]:size-4">
        <Icon name="chevron-right" size={16} className={cn("transition-transform duration-200 motion-reduce:transition-none", foldOpen && "rotate-90")} />{foldedHeading(folded, projection)}
      </Button>
      {foldOpen && <ul id="overview-milestones-folded" aria-label="已回看的里程碑" className="m-0 flex list-none flex-col p-0 pb-2" data-folded-stages="">
        {folded.map(row => <Row key={row.id} projectId={projectId} row={row} rows={folded} folded />)}</ul>}
    </>}
  </>;
}
