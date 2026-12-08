import { useEffect, useState, type ReactNode } from "react";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Chip, Meter, StackedBar, cardSurface, cn, toneColor, type Tone } from "@evoloop/ui";
import { holdSummary, holdTarget } from "../../shared/providerHoldPresentation";
import { useProviderHolds } from "../../shared/providerHolds";
import { timingDuration } from "../../shared/taskTiming";
import { useHoldSentence } from "../../shared/ui/HoldSentence";
import { href } from "../../shared/ui/shared";
import { currentFollowUpTask, TaskCurrentResponsibility } from "../workflow";
import { reviewInitiation, type DailyWork } from "./dailyReport";
import type { ReportTaskFacts } from "./dailyReportReads";
import { shortWhen } from "./todayPresentation";
import { advanceGroupLabels, firstReportSentence, groupAdvance, originKind, originLabels, returnedObservations, todayActor, todayText,
  type AdvanceGroup, type LastDayFacts, type OriginKind, type todayMilestone } from "./todayWork";

const link = "rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";
const muted = "text-caption text-muted-foreground";
const heading = "m-0 text-figure font-semibold text-foreground";
const section = "flex min-w-0 flex-col gap-2.5";
type Facts = ReadonlyMap<string, ReportTaskFacts> | undefined;
type Milestone = ReturnType<typeof todayMilestone>;

export function useReportNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", tick); };
  }, [active]);
  return now;
}

function TaskLink({ projectId, item }: { projectId: string; item: Pick<LeaderWorkTask, "taskId" | "title"> }) {
  return <a className={link} href={href(projectId, "task", item.taskId)}>{todayText(item.title) || "任务名称未登记"}</a>;
}

function When({ at, today }: { at: string; today: string }) {
  return <time dateTime={at} className="whitespace-nowrap tabular-nums">{shortWhen(at, today)}</time>;
}

const originTones: Readonly<Record<OriginKind | "returned", Tone>> = { schedule: "sky", owner: "violet", session: "teal", returned: "waiting", unread: "idle" };

function OriginChip({ kind }: { kind: OriginKind | "returned" }) {
  return <Chip tone={originTones[kind]} data-origin-kind={kind} className="mr-1.5 align-baseline">{originLabels[kind]}</Chip>;
}

function Source({ projectId, actorId, today, facts, returned = false }: { projectId: string; actorId: string; today: string; facts: ReportTaskFacts | undefined; returned?: boolean }) {
  const kind = originKind(facts, actorId);
  const chips = <>{returned && <OriginChip kind="returned" />}<OriginChip kind={kind} /></>;
  if (facts?.origin) return <>{chips}<a className={link} href={`${href(projectId, "schedules")}?schedule=${encodeURIComponent(facts.origin.scheduleId)}`}>{todayText(facts.origin.scheduleName) || "已登记的日程"}</a> · 本次 <When at={facts.origin.plannedAtUtc} today={today} /></>;
  if (facts?.timing?.executeAtUtc) return <>{chips}{facts.timing.repeat === "daily" ? "每天到点自动生成" : "登记时定了时间"} · 本次 <When at={facts.timing.executeAtUtc} today={today} /></>;
  if (!facts?.detail) return <>{chips}登记来源暂未读回</>;
  const author = kind === "session" ? todayActor(facts.author) : null;
  const unchecked = facts.origin === undefined || facts.timing === undefined;
  return <>{chips}{firstReportSentence(facts.detail.proposal?.evidence) || (unchecked ? "登记依据未读到" : "登记时没有写来源")}
    {author && <span data-origin-author="">（{author}登记）</span>}{unchecked && "（定时来源待核对）"}</>;
}

function returnReason(facts: ReportTaskFacts | undefined, observationId: string | undefined) {
  const record = facts?.detail?.observations?.find(observation => observation.id === observationId && observation.result !== "used");
  return firstReportSentence(record?.reason || record?.evidence).replace(/[。.！!？?]+$/u, "") || "退回原因暂未读回";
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
    {item.phase === "rework" && <span className="block">{observation ? <>上次退回：{returnReason(facts?.get(item.taskId), observation.id)}。</> : "上次执行或交付未通过，原因见任务。"}</span>}</>;
}

function LaterWork({ projectId, today, work }: Pick<ReportContext, "projectId" | "today"> & { work: DailyWork }) {
  const { item, wait, timing } = work;
  const at = wait?.kind === "time" ? wait.at : wait?.nextCheckAt ?? timing?.executeAtUtc;
  const delivered = item.delivery?.taskRevisionId === item.currentRevisionId && item.delivery?.technicalResult === "passed";
  return <>{delivered && "已交付，"}{wait?.kind === "task" ? <>等 <a className={link} href={href(projectId, "task", wait.id)}>{todayText(wait.title) || "后续任务"}</a></> : "已约定处理时间"}
    {at && <> · <When at={at} today={today} />{delivered ? " 回看" : " 处理"}</>}</>;
}

const groupTones: Readonly<Record<AdvanceGroup, Tone>> = { rework: "waiting", running: "running", acceptance: "sky", assignment: "violet", unassigned: "idle", other: "idle" };

export function AdvanceSection({ context, rows, later, complete, pending }: { context: ReportContext; rows: readonly DailyWork[]; later: readonly DailyWork[]; complete: boolean; pending: boolean }) {
  const { projectId, today, facts } = context;
  const longest = Math.max(0, ...rows.map(({ item }) => item.timing?.current.elapsedMs ?? 0));
  return <section aria-labelledby="today-advance" data-today-block="advance" className={section}>
    <h2 id="today-advance" className={heading}>今天要推进的任务{rows.length > 0 && ` · ${rows.length}`}</h2>
    {!complete && <p role="status" className={cn(muted, "m-0")}>{pending ? "正在核对今天的任务。" : "任务暂未核对完整。"}</p>}
    {rows.length ? <div className={cn(cardSurface, "px-3.5 pb-1 compact:px-4")}>{groupAdvance(rows).map(({ group, rows: members }) =>
      <div key={group} role="group" aria-labelledby={`today-group-${group}`} data-daily-group={group}>
        <h3 id={`today-group-${group}`} style={{ color: group === "unassigned" || group === "other" ? undefined : toneColor(groupTones[group]) }}
          className="m-0 pb-1 pt-3.5 text-caption font-semibold text-text-secondary">{advanceGroupLabels[group]} · {members.length}</h3>
        <ul className="m-0 list-none divide-y divide-border border-t border-border p-0">{members.map(work => {
          const item = work.item, waited = item.timing?.current.elapsedMs;
          return <li key={item.taskId} data-daily-task={item.taskId} className="grid min-w-0 gap-x-4 gap-y-1.5 py-2.5 text-small [overflow-wrap:anywhere] compact:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="font-medium"><TaskLink projectId={projectId} item={item} /></span>
              <span className={muted}>里程碑 · {item.stage ? <a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(item.stage.stageId)}`}>{todayText(item.stage.shortName) || "名称未登记"}</a> : item.stageOwnership?.state === "none" ? "不属于里程碑" : "未归属里程碑"}</span>
              <span className={muted} data-daily-origin="">来源 · <Source projectId={projectId} actorId={context.actorId} today={today} facts={facts?.get(item.taskId)} returned={item.phase === "rework"} /></span>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5 text-text-secondary">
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

function HistoryCard({ label, kind, count, sub, tone, rows, complete, children, limit = 4, lead }: { label: string; kind: string; count: number; sub?: ReactNode; tone: Tone;
  rows?: ReactNode[]; complete: boolean; children?: ReactNode; limit?: number; lead?: ReactNode }) {
  const shown = rows?.slice(0, limit) ?? [], rest = rows?.slice(limit) ?? [];
  return <div data-history={kind} className={cn(cardSurface, "flex min-w-0 flex-col gap-2 px-3.5 py-3 text-small [overflow-wrap:anywhere] compact:px-4")}>
    <dt className="m-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
      <span data-history-count="" style={{ color: count > 0 && tone !== "idle" ? toneColor(tone) : undefined }} className="font-numeric text-title font-semibold tabular-nums text-foreground">{count}</span>
      <span className="text-body font-semibold text-foreground">{label}</span>
      {sub && <span className={muted}>{sub}</span>}
    </dt>
    <dd className="m-0 min-w-0 space-y-1">{lead}{children ?? (shown.length ? <>{shown}
      {rest.length > 0 && <details data-history-more="">
        <summary className="cursor-pointer py-0.5 text-text-secondary">还有 {rest.length} 项</summary>
        <div className="space-y-1 pt-1">{rest}</div>
      </details>}</> : <p className={cn(muted, "m-0")}>{complete ? "没有" : "暂未读全"}</p>)}</dd>
  </div>;
}

/**
 * The whole team stopped by the model service, in the very sentence of the bar above every page, with since when: the first thing "停住了" has to say,
 * because every other stalled row follows from it. Nothing is rendered while no provider is held or the list is not read.
 */
function TeamStoppage({ projectId, today }: { projectId: string; today: string }) {
  const holds = useProviderHolds(projectId, true);
  const summary = holdSummary(holds.data);
  const sentence = useHoldSentence(projectId, summary);
  if (!summary || !sentence) return null;
  const opened = (holds.data?.items ?? []).filter(hold => hold.state === "held").map(hold => hold.openedAt).sort()[0];
  return <p data-daily-hold="" className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-border pb-2 text-foreground">
    <Chip tone="blocked">全队停工</Chip>
    <span className="min-w-0">{sentence}{opened && <span className={muted}> · 自 <When at={opened} today={today} /> 起</span>}</span>
    <a className={link} href={holdTarget(projectId, summary)}>去处理</a>
  </p>;
}

const originTone: Readonly<Record<OriginKind, Tone>> = { owner: "violet", schedule: "sky", session: "teal", unread: "idle" };

export function LastDaySection({ context, lastDay, complete, milestoneComplete }: { context: ReportContext; lastDay: LastDayFacts; complete: boolean; milestoneComplete: boolean }) {
  const { projectId, actorId, today, now, facts } = context;
  const { completed, returned, overdue, stalled, proposed } = lastDay;
  const kindCounts = new Map<OriginKind, number>();
  for (const item of proposed) { const kind = originKind(facts?.get(item.taskId), actorId); kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1); }
  const proposedKinds = (["owner", "schedule", "session", "unread"] as const).flatMap(kind => kindCounts.has(kind) ? [[kind, kindCounts.get(kind)!] as const] : []);
  const returns = returned.reduce((all, { events }) => all + events.length, 0);
  return <section aria-labelledby="today-last-day" data-today-block="last-day" className={section}>
    <h2 id="today-last-day" className={heading}>昨天到今天 · 过去 24 小时</h2>
    <dl className="m-0 grid min-w-0 gap-3 desktop:grid-cols-2">
      <HistoryCard label="完成并上线" kind="completed" tone="green" count={completed.length} complete={complete}
        sub={completed[0] && <>最近一次 <When at={completed[0].at} today={today} /></>}
        rows={completed.map(({ item, at, label }) => <p className="m-0" key={item.taskId}><TaskLink projectId={projectId} item={item} /> <span className={muted}><When at={at} today={today} /> {label}</span></p>)} />
      <HistoryCard label="被打回" kind="returned" tone="waiting" count={returned.length} complete={complete} sub={returns > 0 && `共 ${returns} 次`}
        rows={returned.map(({ item, events }) => <p className="m-0" key={item.taskId}>
          <TaskLink projectId={projectId} item={item} /> · 退回 {events.length} 次，最近一次：{returnReason(facts?.get(item.taskId), events[0]?.id)}</p>)} />
      <HistoryCard label="停住了" kind="stalled" tone="blocked" limit={Infinity} count={stalled.length + overdue.length} complete={complete && milestoneComplete}
        lead={<TeamStoppage projectId={projectId} today={today} />}
        sub={stalled.length + overdue.length > 0 && `${stalled.length} 项任务超过 12 小时没人动，${overdue.length} 个里程碑过期没回看`}
        rows={[
          ...stalled.map(({ work, since }) => {
            const { item, wait } = work;
            return <p className="m-0" key={item.taskId} data-daily-stalled={item.taskId}><TaskLink projectId={projectId} item={item} /> · <WorkResponsibility projectId={projectId} actorId={actorId} work={work} facts={facts} />
              {wait?.kind === "task" && item.reader?.kind !== "followed" && <> · <a className={link} href={href(projectId, "task", wait.id)}>{todayText(wait.title) || "前置任务"}</a></>}
              {since !== Date.parse(item.timing?.current.startedAt ?? "") && <> · {timingDuration(now - since)}没有新进展</>}</p>;
          }),
          ...overdue.map(({ stage }) => <p className="m-0" key={stage.id}><a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(stage.id)}`}>{todayText(stage.shortName) || "里程碑名称未登记"}</a> · 已过期，等回看</p>),
        ]} />
      <HistoryCard label="新提出" kind="proposed" tone="idle" count={proposed.length} complete={complete} sub={proposed.length > 0 && "按怎么来的分"}>
        {proposed.length ? <>
          <StackedBar thin label={`新登记 ${proposed.length} 项任务的来源`} segments={proposedKinds.map(([kind, count]) => ({ value: count, tone: originTone[kind], label: originLabels[kind] }))} />
          <p className="m-0 text-text-secondary" data-proposed-count="">新登记 {proposed.length} 项任务{proposedKinds.length > 0 && <>：{proposedKinds.map(([kind, count], index) =>
            <span key={kind} data-proposed-kind={kind}>{index > 0 && "、"}{originLabels[kind]} {count} 项</span>)}</>}</p>
          <details data-proposed-list="" className="min-w-0 text-text-secondary">
            <summary className="cursor-pointer py-0.5">逐项看是怎么来的</summary>
            <ul className="m-0 list-none space-y-1.5 pl-0 pt-1">{proposed.map(item => <li key={item.taskId} data-proposed-task={item.taskId}>
              <TaskLink projectId={projectId} item={item} /> · <Source projectId={projectId} actorId={actorId} today={today} facts={facts?.get(item.taskId)} /></li>)}</ul>
          </details>
        </> : undefined}
      </HistoryCard>
    </dl>
  </section>;
}

/** The opening figures: what waits on the reader, today's work by whose hands it is in, the rolling day, and the way to the goal. */
export function SummaryTiles({ projectId, decisions, rows, lastDay, deadline, milestones, pending }: { projectId: string; decisions: number | null;
  rows: readonly DailyWork[]; lastDay: LastDayFacts; deadline: string; milestones: readonly Milestone[]; pending: boolean }) {
  const tile = cn(cardSurface, "flex min-w-0 flex-col gap-1 px-3.5 py-3 [overflow-wrap:anywhere]");
  const figure = "font-numeric text-title font-semibold tabular-nums text-foreground";
  const groups = groupAdvance(rows);
  const achieved = milestones.filter(({ stage }) => stage.status === "achieved").length;
  const review = milestones.filter(row => row.awaitingReview).length;
  const working = milestones.filter(row => row.status === "在做").length;
  const other = milestones.length - achieved - review - working;
  return <div data-today-block="figures" className="grid min-w-0 grid-cols-2 gap-3 desktop:grid-cols-4">
    <div data-today-figure="decisions" className={tile}>
      <span className={muted}>要你决定</span>
      <span className={figure} style={{ color: decisions ? toneColor("waiting") : undefined }}>{decisions ?? "—"}<span className="ml-1 text-small font-normal">件</span></span>
      <span className={muted}>{decisions === null ? "正在核对" : decisions ? "每件一句话，在下面" : "今天不用你决定"}</span>
    </div>
    <div data-today-figure="advance" className={tile}>
      <span className={muted}>今天要推进</span>
      <span className={figure}>{pending ? "—" : rows.length}<span className="ml-1 text-small font-normal">项</span></span>
      <span className={muted}>{pending ? "正在核对" : groups.length ? groups.map(({ group, rows: members }) => `${members.length} ${advanceGroupLabels[group].replace(/^.*，/u, "")}`).join(" · ") : "今天没有要推进的任务"}</span>
    </div>
    <div data-today-figure="last-day" className={tile}>
      <span className={muted}>过去 24 小时</span>
      <span className={figure}>{pending ? "—" : lastDay.completed.length}<span className="ml-1 text-small font-normal">项完成</span></span>
      <span className={muted}>{pending ? "正在核对" : `${lastDay.returned.length} 项被打回 · ${lastDay.proposed.length} 项新提出`}</span>
    </div>
    <a data-today-figure="milestones" href={href(projectId, "journey")} className={cn(tile, "no-underline outline-none hover:border-border-strong focus-visible:shadow-[var(--focus-ring)]")}>
      <span className={muted}>{deadline}</span>
      <StackedBar className="py-2" label={`${milestones.length} 个里程碑`} segments={[
        { value: achieved, tone: "idle", label: "已达成" }, { value: review, tone: "waiting", label: "等回看" },
        { value: working, tone: "running", label: "在做" }, ...(other > 0 ? [{ value: other, tone: "violet" as const, label: "其他" }] : [])]} />
      <span className={muted}>{milestones.length ? `${milestones.length} 个里程碑：${achieved} 已达成 · ${review} 等回看 · ${working} 在做` : "里程碑暂未读回"}</span>
    </a>
  </div>;
}

export function MilestoneSection({ projectId, milestones, loading, failed }: { projectId: string; milestones: readonly Milestone[]; loading: boolean; failed: boolean }) {
  return <section aria-labelledby="today-milestones" data-today-block="milestones" className={section}>
    <h2 id="today-milestones" className={heading}>里程碑走到哪</h2>
    {(loading || failed) && <p role="status" className={cn(muted, "m-0")}>{failed ? "里程碑暂未读回。" : "正在读取里程碑。"}</p>}
    {milestones.length > 0 && <ul className={cn(cardSurface, "m-0 list-none divide-y divide-border px-3.5 compact:px-4")}>{milestones.map(({ stage, status, gap, awaitingReview, successors }) => {
      const initiator = awaitingReview && !successors.length && !stage.latestReview && stage.tasks.total > 0 && stage.tasks.total === stage.tasks.closed
        ? todayActor(reviewInitiation(stage.checkMethod)?.actor) : null;
      return <li key={stage.id} data-daily-milestone={stage.id} className="grid min-w-0 gap-x-3 gap-y-1 py-2 text-small [overflow-wrap:anywhere] compact:grid-cols-[minmax(0,1.3fr)_5.5rem_7rem_8rem_minmax(0,1.2fr)]">
        <h3 className="m-0 min-w-0 font-medium"><a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(stage.id)}`}>{todayText(stage.shortName) || "里程碑名称未登记"}</a></h3>
        <span className="tabular-nums text-text-secondary">{stage.dueOn ? <time dateTime={stage.dueOn}>{stage.dueOn.slice(5)} 到期</time> : "到期日未定"}</span>
        <span><Chip tone={awaitingReview ? "waiting" : status === "在做" ? "running" : "idle"}>{status}</Chip></span>
        <span data-daily-progress="" className="flex items-center gap-2 text-caption tabular-nums text-muted-foreground">
          <Meter thin className="min-w-12 flex-1" tone={awaitingReview ? "waiting" : status === "在做" ? "running" : "idle"} percent={stage.tasks.total ? stage.tasks.closed / stage.tasks.total * 100 : null}
            label={`${stage.tasks.total} 项任务已关闭 ${stage.tasks.closed} 项`} />{stage.tasks.closed}/{stage.tasks.total}</span>
        <span className="text-text-secondary" data-daily-gap="">{gap}{initiator && <span data-daily-review-next="">，等{initiator}发起</span>}
          {successors.map(next => <span key={next.id}> · 等<a className={link} href={href(projectId, "task", next.id)}>{todayText(next.title) || "后续任务"}</a></span>)}</span>
      </li>;
    })}</ul>}
    {!loading && !failed && !milestones.length && <p className="m-0 text-small text-text-secondary">还没有里程碑。</p>}
    {!!milestones.length && <a className={cn(link, "w-fit text-small")} href={href(projectId, "journey")}>已达成 {milestones.filter(({ stage }) => stage.status === "achieved").length} 个</a>}
  </section>;
}
