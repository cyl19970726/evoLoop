import type { CSSProperties, LiHTMLAttributes, ReactNode } from "react";
import type { Goal } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Chip, Meter, StackedBar, cn, toneColor, type Tone } from "@evoloop/ui";
import { holdSummary, holdTarget } from "../../shared/providerHoldPresentation";
import { useProviderHolds } from "../../shared/providerHolds";
import { timingDuration } from "../../shared/taskTiming";
import { useHoldSentence } from "../../shared/ui/HoldSentence";
import { pageCount, pageHeading, pageLink, pageMuted, pagePanel, pageSection } from "../../shared/ui/pageBlocks";
import { href } from "../../shared/ui/shared";
import { currentFollowUpTask, TaskCurrentResponsibility } from "../workflow";
import { reviewInitiation, type DailyWork } from "./dailyReport";
import { todayGroupLabels, todayGroupTones as groupTones, groupAdvance } from "../../shared/taskGroups";
import { originTones, useHumanCheck } from "../../shared/taskSource";
import { returnReason as sharedReturnReason } from "../../shared/readerText";
import { taskObservationHref } from "../../shared/taskNavigation";
import { OriginChip } from "../../shared/ui/OriginChip";
import type { ReportTaskFacts } from "../../shared/taskFacts";
import { dayNumberOf, shortWhen } from "./todayPresentation";
import { goalDeadlineDate, goalShort } from "../workflow/journeyPresentation";
import { firstReportSentence, originKind, originLabels, returnedObservations, todayActor, todayText, type LastDayFacts, type LaterWork, type OriginKind, type TodayMilestone } from "./todayWork";

const link = pageLink;
const muted = pageMuted;
export const todayHeading = pageHeading;
export const todayPanel = pagePanel;
const heading = pageHeading;
const section = pageSection;
const count = pageCount;
type Facts = ReadonlyMap<string, ReportTaskFacts> | undefined;
type Milestone = TodayMilestone;

function TaskLink({ projectId, item, observationId }: { projectId: string; item: Pick<LeaderWorkTask, "taskId" | "title">; observationId?: string }) {
  const target = href(projectId, "task", item.taskId);
  return <a className={link} href={observationId ? taskObservationHref(target, observationId) : target}>{todayText(item.title) || "任务名称未登记"}</a>;
}

function When({ at, today }: { at: string; today: string }) {
  return <time dateTime={at} className="whitespace-nowrap tabular-nums">{shortWhen(at, today)}</time>;
}

const chip = "mr-1.5 align-baseline";

function Source({ projectId, today, facts, returned = false }: { projectId: string; today: string; facts: ReportTaskFacts | undefined; returned?: boolean }) {
  const kind = originKind(facts, useHumanCheck(projectId));
  const chips = <>{returned && <OriginChip kind="returned" className={chip} />}<OriginChip kind={kind} className={chip} /></>;
  if (facts?.origin) return <>{chips}<a className={link} href={`${href(projectId, "schedules")}?schedule=${encodeURIComponent(facts.origin.scheduleId)}`}>{todayText(facts.origin.scheduleName) || "已登记的日程"}</a> · 本次 <When at={facts.origin.plannedAtUtc} today={today} /></>;
  if (facts?.timing?.executeAtUtc) return <>{chips}{facts.timing.repeat === "daily" ? "每天到点自动生成" : "登记时定了时间"} · 本次 <When at={facts.timing.executeAtUtc} today={today} /></>;
  if (!facts?.detail) return <>{chips}登记来源暂未读回</>;
  const unchecked = facts.origin === undefined || facts.timing === undefined;
  // A session's registration says who found it and when (the design drawing: “项目负责人登记”). What that session wrote as its basis is its own working
  // note, often a list of records; it stays on the task page under 怎么来的, where the whole registration is read.
  if (kind === "session") return <>{chips}<span data-origin-author="">{todayActor(facts.author) ?? "会话"}</span>{facts.registeredAt && <> <When at={facts.registeredAt} today={today} /></>} 登记{unchecked && "（定时来源待核对）"}</>;
  return <>{chips}{firstReportSentence(facts.detail.proposal?.evidence) || (unchecked ? "登记依据未读到" : "登记时没有写来源")}{unchecked && "（定时来源待核对）"}</>;
}

function returnReason(facts: ReportTaskFacts | undefined, observationId: string | undefined) {
  return sharedReturnReason(facts?.detail?.observations, observationId);
}

interface ReportContext { projectId: string; actorId: string; today: string; now: number; facts: Facts }

function WorkResponsibility({ projectId, actorId, work, facts }: Pick<ReportContext, "projectId" | "actorId" | "facts"> & { work: DailyWork }) {
  const { item, followUp } = work;
  const detail = facts?.get(item.taskId)?.detail;
  const reader = detail ? currentFollowUpTask(detail, item.reader, followUp) ?? item.reader : item.reader;
  return <TaskCurrentResponsibility projectId={projectId} leader={item} reader={reader} me={actorId} />;
}

function NextWork({ projectId, actorId, today, now, facts, work }: ReportContext & { work: DailyWork }) {
  const { item } = work;
  const planned = item.taskState === "todo" && work.timing?.seriesState === "active" ? work.timing.executeAtUtc : null;
  const at = work.wait?.kind === "time" ? work.wait.at : planned;
  const observation = item.phase === "rework" ? returnedObservations(item)[0] : null;
  return <><WorkResponsibility projectId={projectId} actorId={actorId} work={work} facts={facts} />
    {at && Date.parse(at) > now && item.phase !== "rework" && <span className="block">约在 <When at={at} today={today} /> 处理。</span>}
    {item.phase === "rework" && <span className="mt-1 block text-caption" style={{ color: toneColor("waiting") }}>{observation ? <>上次退回：{returnReason(facts?.get(item.taskId), observation.id)}。</> : "上次执行或交付未通过，原因见任务。"}</span>}</>;
}

function LaterWork({ projectId, today, work }: Pick<ReportContext, "projectId" | "today"> & { work: LaterWork }) {
  const { item, wait, later } = work;
  const at = later.at;
  const delivered = item.delivery?.taskRevisionId === item.currentRevisionId && item.delivery?.technicalResult === "passed";
  return <>{delivered && "已交付，"}{wait?.kind === "task" ? <>等 <a className={link} href={href(projectId, "task", wait.id)}>{todayText(wait.title) || "后续任务"}</a></>
    : later.reason === "follow-up" ? "已交给后续任务" : later.reason === "start" ? "约好了开始时间" : "已约定处理时间"}
    {at && <> · <When at={at} today={today} />{delivered ? " 回看" : " 处理"}</>}</>;
}

export function AdvanceSection({ context, rows, later, complete, pending }: { context: ReportContext; rows: readonly DailyWork[]; later: readonly LaterWork[]; complete: boolean; pending: boolean }) {
  const { projectId, today, facts } = context;
  const longest = Math.max(0, ...rows.map(({ item }) => item.timing?.current.elapsedMs ?? 0));
  return <section aria-labelledby="today-advance" data-today-block="advance" className={section}>
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      <h2 id="today-advance" className={heading}>今天要推进的任务{rows.length > 0 && <span className={count}> · {rows.length}</span>}</h2>
      {rows.length > 0 && <span className={muted}>每行：属于哪个里程碑 · 怎么来的 · 现在卡在谁手里</span>}
    </div>
    {!complete && <p role="status" className={cn(muted, "m-0")}>{pending ? "正在核对今天的任务。" : "任务暂未核对完整。"}</p>}
    {rows.length ? <div className={cn(todayPanel, "pb-1.5")}>{groupAdvance(rows).map(({ group, rows: members }) =>
      <div key={group} role="group" aria-labelledby={`today-group-${group}`} data-daily-group={group}>
        <h3 id={`today-group-${group}`} style={{ color: groupTones[group] === "idle" ? undefined : toneColor(groupTones[group]) }}
          className="m-0 pb-1 pt-4 text-caption font-semibold tracking-wide text-muted-foreground">{todayGroupLabels[group]} · {members.length}</h3>
        <ul className="m-0 list-none divide-y divide-border border-t border-border p-0">{members.map(work => {
          const item = work.item, waited = item.timing?.current.elapsedMs;
          return <li key={item.taskId} data-daily-task={item.taskId} className="grid min-w-0 gap-x-6 gap-y-1.5 py-3 text-small [overflow-wrap:anywhere] compact:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-figure font-medium"><TaskLink projectId={projectId} item={item} /></span>
              <span className={muted}>里程碑 · {item.stage ? <a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(item.stage.stageId)}`}>{todayText(item.stage.shortName) || "名称未登记"}</a> : item.stageOwnership?.state === "none" ? "不属于里程碑" : "未归属里程碑"}</span>
              <span className={cn(muted, "line-clamp-2 text-text-secondary")} data-daily-origin=""><Source projectId={projectId} today={today} facts={facts?.get(item.taskId)} returned={item.phase === "rework"} /></span>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5 text-foreground">
              <span><NextWork {...context} work={work} /></span>
              {waited != null && longest > 0 && <Meter thin tone={groupTones[group]} percent={Math.max(4, waited / longest * 100)} label={`已等 ${timingDuration(waited)}`} className="w-32" />}
            </div>
          </li>;
        })}</ul>
      </div>)}</div> : complete && <p className="m-0 text-small text-text-secondary">今天没有要推进的任务。</p>}
    {later.length > 0 && <details data-today-later="" className="min-w-0 text-small text-text-secondary">
      <summary className="cursor-pointer py-1">不用今天管的 {later.length} 项（已约定之后处理）</summary>
      <ul className="m-0 list-none divide-y divide-border pl-4">{later.map(work => <li key={work.item.taskId} data-daily-later={work.item.taskId} className="py-2 [overflow-wrap:anywhere]">
        <TaskLink projectId={projectId} item={work.item} /> · <LaterWork projectId={projectId} today={today} work={work} />
      </li>)}</ul>
    </details>}
  </section>;
}

function HistoryCard({ label, kind, count: figure, sub, tone, rows, complete, children, limit = 4 }: { label: string; kind: string; count: number; sub?: ReactNode; tone: Tone;
  rows?: ReactNode[]; complete: boolean; children?: ReactNode; limit?: number }) {
  const shown = rows?.slice(0, limit) ?? [], rest = rows?.slice(limit) ?? [];
  return <div data-history={kind} className={cn(todayPanel, "flex flex-col gap-2 py-3.5 text-label [overflow-wrap:anywhere]")}>
    <dt className="m-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
      <span data-history-count="" style={{ color: figure > 0 && tone !== "idle" ? toneColor(tone) : undefined }} className="font-numeric text-figure-large font-semibold leading-(--leading-tight) tabular-nums text-foreground">{figure}</span>
      <span className="text-small font-semibold text-foreground">{label}</span>
      {sub && <span className={muted}>{sub}</span>}
    </dt>
    <dd className="m-0 flex min-w-0 flex-col gap-1.5">{children ?? (shown.length ? <>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">{shown}</ul>
      {rest.length > 0 && <details data-history-more="">
        <summary className={cn(muted, "cursor-pointer py-0.5")}>还有 {rest.length} 项</summary>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 pt-1.5">{rest}</ul>
      </details>}</> : <p className={cn(muted, "m-0")}>{complete ? "没有" : "暂未读全"}</p>)}</dd>
  </div>;
}

/** One line of the rolling day: when (or how many times) in a fixed narrow column, then the thing and what happened to it. */
function HistoryRow({ at, children, ...props }: { at: ReactNode; children: ReactNode } & LiHTMLAttributes<HTMLLIElement>) {
  return <li className="flex min-w-0 gap-2.5" {...props}>
    <span className="w-19 flex-none whitespace-nowrap tabular-nums text-muted-foreground">{at}</span>
    <span className="min-w-0 text-text-secondary">{children}</span>
  </li>;
}

const originTone: Readonly<Record<OriginKind, Tone>> = originTones;

export function LastDaySection({ context, lastDay, complete, milestoneComplete }: { context: ReportContext; lastDay: LastDayFacts; complete: boolean; milestoneComplete: boolean }) {
  const { projectId, actorId, today, facts } = context;
  const { completed, returned, overdue, stalled, proposed } = lastDay;
  const isHuman = useHumanCheck(projectId);
  const kindCounts = new Map<OriginKind, number>();
  for (const item of proposed) { const kind = originKind(facts?.get(item.taskId), isHuman); kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1); }
  const proposedKinds = (["owner", "schedule", "session", "unread"] as const).flatMap(kind => kindCounts.has(kind) ? [[kind, kindCounts.get(kind)!] as const] : []);
  const returns = returned.reduce((all, { events }) => all + events.length, 0);
  // The whole team stopped by the model service is the first thing "停住了" has to say, in the very sentence of the bar above every page.
  const holds = useProviderHolds(projectId, true);
  const held = holdSummary(holds.data);
  const heldSentence = useHoldSentence(projectId, held);
  const heldSince = (holds.data?.items ?? []).filter(hold => hold.state === "held").map(hold => hold.openedAt).sort()[0];
  const stoppedParts = [held ? "1 处全队停工" : "", stalled.length ? `${stalled.length} 项任务超过 12 小时没人动` : "", overdue.length ? `${overdue.length} 个里程碑过期没回看` : ""].filter(Boolean);
  return <section aria-labelledby="today-last-day" data-today-block="last-day" className={section}>
    <h2 id="today-last-day" className={heading}>昨天到今天<span className={count}> · 过去 24 小时</span></h2>
    <dl className="m-0 grid min-w-0 gap-3 desktop:grid-cols-2">
      <HistoryCard label="完成并上线" kind="completed" tone="green" count={completed.length} complete={complete}
        sub={completed[0] && <>最近一次 <When at={completed[0].at} today={today} /></>}
        rows={completed.map(({ item, at, label }) => <HistoryRow key={item.taskId} at={<When at={at} today={today} />}>
          <TaskLink projectId={projectId} item={item} /> <span className={muted}>{label}</span></HistoryRow>)} />
      <HistoryCard label="被打回" kind="returned" tone="waiting" count={returned.length} complete={complete} sub={returns > 0 && `共 ${returns} 次`}
        rows={returned.map(({ item, events }) => <HistoryRow key={item.taskId} at={`${events.length} 次`}>
          <TaskLink projectId={projectId} item={item} observationId={events[0]?.id} />：{returnReason(facts?.get(item.taskId), events[0]?.id)}</HistoryRow>)} />
      <HistoryCard label="停住了" kind="stalled" tone="blocked" limit={Infinity} count={stalled.length + overdue.length + (held ? 1 : 0)} complete={complete && milestoneComplete}
        sub={stoppedParts.join("，")}
        rows={[
          ...(held && heldSentence ? [<HistoryRow key="hold" data-daily-hold="" at={heldSince ? <When at={heldSince} today={today} /> : "现在"}>
            <a className={link} href={holdTarget(projectId, held)}>全队停工</a>：{heldSentence}</HistoryRow>] : []),
          ...stalled.map(({ work, since }) => {
            const { item, wait } = work;
            return <HistoryRow key={item.taskId} data-daily-stalled={item.taskId} at={<When at={new Date(since).toISOString()} today={today} />}>
              <TaskLink projectId={projectId} item={item} />：<WorkResponsibility projectId={projectId} actorId={actorId} work={work} facts={facts} />
              {wait?.kind === "task" && item.reader?.kind !== "followed" && <> · <a className={link} href={href(projectId, "task", wait.id)}>{todayText(wait.title) || "前置任务"}</a></>}</HistoryRow>;
          }),
          ...overdue.map(({ stage }) => <HistoryRow key={stage.id} at={stage.dueOn ? `${stage.dueOn.slice(5)} 到期` : "已过期"}>
            <a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(stage.id)}`}>{todayText(stage.shortName) || "里程碑名称未登记"}</a>：等你回看</HistoryRow>),
        ]} />
      <HistoryCard label="新提出" kind="proposed" tone="idle" count={proposed.length} complete={complete} sub={proposed.length > 0 && "按怎么来的分"}>
        {proposed.length ? <>
          <StackedBar thin label={`新登记 ${proposed.length} 项任务的来源`} segments={proposedKinds.map(([kind, total]) => ({ value: total, tone: originTone[kind], label: originLabels[kind] }))} />
          <p className={cn(muted, "m-0 text-text-secondary")} data-proposed-count="">新登记 {proposed.length} 项任务{proposedKinds.length > 0 && <>：{proposedKinds.map(([kind, total], index) =>
            <span key={kind} data-proposed-kind={kind}>{index > 0 && "、"}<span style={{ color: kind === "unread" ? undefined : toneColor(originTone[kind]) }}>{originLabels[kind]} {total} 项</span></span>)}</>}</p>
          <details data-proposed-list="" className="min-w-0">
            <summary className={cn(muted, "cursor-pointer py-0.5")}>逐项看 {proposed.length} 项各是怎么来的</summary>
            <ul className="m-0 flex list-none flex-col gap-2 p-0 pt-1.5">{proposed.map(item => <li key={item.taskId} data-proposed-task={item.taskId} className="flex min-w-0 flex-col gap-0.5">
              <TaskLink projectId={projectId} item={item} />
              <span className={cn(muted, "text-text-secondary")}><Source projectId={projectId} today={today} facts={facts?.get(item.taskId)} /></span></li>)}</ul>
          </details>
        </> : undefined}
      </HistoryCard>
    </dl>
  </section>;
}

const journeyGoalHref = (projectId: string, goalId?: string) =>
  href(projectId, "journey") + (goalId ? `?goal=${encodeURIComponent(goalId)}` : "");

/** The opening figures: what waits on the reader, today's work by whose hands it is in, the rolling day, and the way to the goal. */
export function SummaryTiles({ projectId, decisions, rows, lastDay, goalId, goalName, deadline, milestones, milestoneState, pending }: {
  projectId: string; decisions: number | null; rows: readonly DailyWork[]; lastDay: LastDayFacts; goalId?: string; goalName?: string;
  deadline: string; milestones: readonly Milestone[];
  /** What the tile says when there is no milestone to count: 还没有里程碑, 正在读取里程碑 or 里程碑暂未读回. */
  milestoneState: string; pending: boolean }) {
  const tileBase = "rounded-lg border shadow-card flex min-w-0 flex-col gap-0.5 px-4 py-3.5 text-foreground no-underline outline-none transition-colors duration-150 focus-visible:shadow-[var(--focus-ring)] [overflow-wrap:anywhere]";
  const tile = cn(tileBase, "border-border bg-raised hover:border-line-strong");
  const figure = "font-numeric text-display font-semibold leading-(--leading-tight) tabular-nums";
  const unit = "ml-1 text-small font-normal";
  const note = "text-caption text-text-secondary";
  const groups = groupAdvance(rows);
  const achieved = milestones.filter(row => row.group === "achieved").length;
  const review = milestones.filter(row => row.group === "review").length;
  const working = milestones.filter(row => row.group === "working").length;
  const other = milestones.length - achieved - review - working;
  const asking = !!decisions;
  return <div data-today-block="figures" className="grid min-w-0 grid-cols-2 gap-3 desktop:grid-cols-4">
    <a data-today-figure="decisions" href="#today-decisions" style={asking ? { "--tone": toneColor("waiting") } as CSSProperties : undefined} className={asking ? cn(tileBase, "tone-wash") : tile}>
      <span className={cn("text-caption", asking ? "tone-ink" : "text-muted-foreground")}>要你决定</span>
      <span className={cn(figure, asking && "tone-ink")}>{decisions ?? "—"}<span className={unit}>件</span></span>
      <span className={note}>{decisions === null ? "正在核对" : decisions ? "每件一句话，在下面" : "今天不用你决定"}</span>
    </a>
    <a data-today-figure="advance" href="#today-advance" className={tile}>
      <span className={muted}>今天要推进</span>
      <span className={figure}>{pending ? "—" : rows.length}<span className={unit}>项</span></span>
      <span className={note}>{pending ? "正在核对" : groups.length ? groups.map(({ group, rows: members }) => `${members.length} ${todayGroupLabels[group].replace(/^.*，/u, "")}`).join(" · ") : "今天没有要推进的任务"}</span>
    </a>
    <a data-today-figure="last-day" href="#today-last-day" className={tile}>
      <span className={muted}>过去 24 小时</span>
      <span className={figure}>{pending ? "—" : lastDay.completed.length}<span className={unit}>项完成</span></span>
      <span className={note}>{pending ? "正在核对" : `${lastDay.returned.length} 项被打回 · ${lastDay.proposed.length} 项新提出`}</span>
    </a>
    <a data-today-figure="milestones" href={journeyGoalHref(projectId, goalId)} className={tile}>
      {goalName && <span className={cn(note, "font-medium")}>{goalName}</span>}
      <span className={muted}>{deadline}</span>
      <StackedBar className="py-3" label={`${milestones.length} 个里程碑`} segments={[
        { value: achieved, tone: "idle", label: "已达成" }, { value: review, tone: "waiting", label: "等你回看" },
        { value: working, tone: "running", label: "在做" }, ...(other > 0 ? [{ value: other, tone: "violet" as const, label: "其他" }] : [])]} />
      <span className={note}>{milestones.length ? `${milestones.length} 个里程碑：${achieved} 已达成 · ${review} 等你回看 · ${working + other} ${other ? "没做完" : "在做"}` : milestoneState}</span>
    </a>
  </div>;
}

/** The current goal's milestones and links to the other goals' own pages. */
export function MilestoneSection({ projectId, goalId, milestones, goals, allMilestones, today, loading, failed }: {
  projectId: string; goalId?: string; milestones: readonly Milestone[]; goals: readonly Goal[]; allMilestones: readonly Milestone[];
  today?: string; loading: boolean; failed: boolean;
}) {
  const day = dayNumberOf(today);
  const selected = goals.find(goal => goal.id === goalId);
  const selectedDue = dayNumberOf(goalDeadlineDate(selected?.outcome.trim() ?? ""));
  const otherGoals = goalId ? goals.filter(goal => goal.id !== goalId) : [];
  const reviewsByGoal = new Map<string, number>();
  for (const { group, stage } of allMilestones) {
    if (group === "review" && stage.goalId) reviewsByGoal.set(stage.goalId, (reviewsByGoal.get(stage.goalId) ?? 0) + 1);
  }
  return <section aria-labelledby="today-milestones" data-today-block="milestones" className={section}>
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      <h2 id="today-milestones" className={heading}>里程碑走到哪</h2>
      <a className={cn(link, "text-label")} href={journeyGoalHref(projectId, goalId)}>看目标与里程碑</a>
    </div>
    {(loading || failed) && <p role="status" className={cn(muted, "m-0")}>{failed ? "里程碑暂未读回。" : "正在读取里程碑。"}</p>}
    {milestones.length > 0 && <ul className={cn(todayPanel, "m-0 list-none divide-y divide-border py-1")}>{milestones.map(({ stage, group, shortStatus, gap, awaitingReview, successors }) => {
      const initiator = awaitingReview && !successors.length && !stage.latestReview && stage.tasks.total > 0 && stage.tasks.total === stage.tasks.closed
        ? todayActor(reviewInitiation(stage.checkMethod)?.actor) : null;
      return <li key={stage.id} data-daily-milestone={stage.id} className="grid min-w-0 items-center gap-x-4.5 gap-y-1 py-2.5 text-small [overflow-wrap:anywhere] compact:grid-cols-[minmax(0,1.3fr)_5rem_5.75rem_9.5rem_minmax(0,1.2fr)]">
        <h3 className="m-0 min-w-0 font-medium"><a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(stage.id)}`}>{todayText(stage.shortName) || "里程碑名称未登记"}</a></h3>
        <span className="text-caption tabular-nums text-muted-foreground">{stage.dueOn ? <time dateTime={stage.dueOn}>{stage.dueOn.slice(5)} 到期</time> : "到期日未定"}</span>
        <span><Chip tone={awaitingReview ? "waiting" : group === "working" ? "running" : "idle"}>{shortStatus}</Chip></span>
        <span data-daily-progress="" className="flex items-center gap-2 text-caption tabular-nums text-muted-foreground">
          <Meter thin className="min-w-12 flex-1" tone={awaitingReview ? "waiting" : group === "working" ? "running" : "idle"} percent={stage.tasks.total ? stage.tasks.closed / stage.tasks.total * 100 : null}
            label={`${stage.tasks.total} 项任务已关闭 ${stage.tasks.closed} 项`} />{stage.tasks.closed}/{stage.tasks.total}</span>
        <span className="text-label text-text-secondary" data-daily-gap="">{gap}{initiator && <span data-daily-review-next="">，等{initiator}发起</span>}
          {successors.map(next => <span key={next.id}> · 等<a className={link} href={href(projectId, "task", next.id)}>{todayText(next.title) || "后续任务"}</a></span>)}</span>
      </li>;
    })}</ul>}
    {!loading && !failed && !milestones.length && <p className="m-0 text-small text-text-secondary">{goalId ? "当前目标还没有里程碑。" : "当前目标的里程碑未核出。"}</p>}
    {otherGoals.map(goal => {
      const due = goalDeadlineDate(goal.outcome.trim());
      const finish = dayNumberOf(due);
      const earlier = day !== null && finish !== null && finish < Math.min(day, selectedDue ?? day);
      return <a key={goal.id} data-daily-other-milestones={goal.id} className={cn(link, "text-label [overflow-wrap:anywhere]")} href={journeyGoalHref(projectId, goal.id)}>
        {earlier ? "更早的目标" : "其他目标"} · {todayText(goalShort(goal.outcome)) || "目标尚未登记"} · {loading || failed ? "待回看数未读回" : `${reviewsByGoal.get(goal.id) ?? 0} 个等你回看`}
      </a>;
    })}
  </section>;
}
