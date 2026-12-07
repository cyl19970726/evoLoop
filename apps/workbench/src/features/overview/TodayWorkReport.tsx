import { useEffect, useState, type ReactNode } from "react";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Chip, cardSurface, cn } from "@evoloop/ui";
import { agentNameKey, readAgent } from "../../shared/agentRead";
import { useProjectQuery } from "../../shared/query";
import { agentNameRead, useRoleName } from "../../shared/ui/RecordName";
import { href } from "../../shared/ui/shared";
import { responsibleSessionKey } from "../../shared/workPresentation";
import { reviewInitiation, type DailyWork } from "./dailyReport";
import type { ReportTaskFacts } from "./dailyReportReads";
import { shortWhen } from "./todayPresentation";
import { completedInLastDay, dailyParty, firstReportSentence, inLastDay, returnedObservations, stalledSince, todayActor, todayText, waitLength, type todayMilestone } from "./todayWork";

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

function Party({ projectId, actorId, item }: { projectId: string; actorId: string; item: LeaderWorkTask }) {
  const party = dailyParty(item);
  const sessionKey = responsibleSessionKey(party, item.phase === "unassigned" ? null : item.assignment);
  const agent = useProjectQuery(projectId, agentNameKey(sessionKey), signal => readAgent(projectId, sessionKey!, signal), { enabled: !!sessionKey, retry: false });
  const name = agentNameRead(agent);
  const role = useRoleName(projectId, party.kind === "role" ? party.id : party.kind === "session" ? item.owner : null);
  if (party.id === actorId) return <>你</>;
  if (party.kind === "leader") return <>项目负责人</>;
  if (party.kind === "publisher") return <>{todayActor(party.id) || "发布负责人"}</>;
  if (party.kind === "consumer") return <>{todayActor(party.id) || "指定验收者"}</>;
  if (party.kind === "user") return <>{todayActor(party.id) || "指定使用者"}</>;
  if (party.kind === "session" || party.kind === "role") return <>{(name.state === "named" && todayActor(name.name)) ||
    (role.state === "named" && todayActor(role.name)) || (party.kind === "session" ? "执行会话（名称未登记）" : "负责职责（名称未登记）")}</>;
  return <>负责人未登记</>;
}

const actions: Partial<Record<LeaderWorkTask["phase"], string>> = {
  unassigned: "安排接手", awaiting_assignment: "确认接手", ready: "开始执行", running: "推进", rework: "重新交付",
  awaiting_acceptance: "验收", awaiting_delivery: "交付成果", awaiting_close: "关闭任务", awaiting_release: "发布成果", blocked: "处理阻碍",
};

function actionFor(item: LeaderWorkTask): string {
  if (item.phase === "unassigned" && item.sessionLine) {
    if (item.sessionLine.state === "suspended") return "的队伍恢复后接手";
    if (item.sessionLine.state === "starting") return "确认接手";
    return "接手";
  }
  if (item.phase !== "rework") {
    if (item.reader?.kind === "opinion") return "给意见";
    if (item.reader?.kind === "waiting-precondition" || item.phase === "awaiting_acceptance" && dailyParty(item).kind === "publisher")
      return "准备验收条件";
  }
  return actions[item.phase] ?? "推进这项任务";
}

function Source({ projectId, today, facts }: { projectId: string; today: string; facts: ReportTaskFacts | undefined }) {
  if (facts?.origin) return <>定时 · <a className={link} href={`${href(projectId, "schedules")}?schedule=${encodeURIComponent(facts.origin.scheduleId)}`}>{todayText(facts.origin.scheduleName) || "已登记的日程"}</a> <When at={facts.origin.plannedAtUtc} today={today} /></>;
  if (facts?.timing) return <>定时任务 · {todayText(facts.timing.futureTemplate.title) || "已登记的定时"} <When at={facts.timing.executeAtUtc} today={today} /></>;
  if (!facts?.detail) return <>登记来源暂未读回</>;
  if (facts.origin === undefined || facts.timing === undefined) return <>{firstReportSentence(facts.detail.proposal?.evidence) || "登记依据未读到"}（定时来源待核对）</>;
  return <>{firstReportSentence(facts.detail.proposal?.evidence) || "登记时没有写来源"}</>;
}

function returnReason(facts: ReportTaskFacts | undefined, observationId: string | undefined) {
  const record = facts?.detail?.observations?.find(observation => observation.id === observationId && observation.result !== "used");
  return firstReportSentence(record?.reason || record?.evidence) || "退回原因暂未读回";
}

interface ReportContext { projectId: string; actorId: string; today: string; now: number; facts: Facts }

function NextWork({ projectId, actorId, today, now, facts, work }: ReportContext & { work: DailyWork }) {
  const { item } = work;
  const start = item.timing?.current.startedAt ?? item.dates?.createdAt;
  const action = actionFor(item);
  const planned = item.taskState === "todo" && work.timing?.seriesState === "active" ? work.timing.executeAtUtc : null;
  const at = work.wait?.kind === "time" ? work.wait.at : planned;
  const observation = item.phase === "rework" ? returnedObservations(item)[0] : null;
  const running = item.phase === "running";
  const elapsed = waitLength(start, now);
  return <>{at && Date.parse(at) > now && item.phase !== "rework" ? <>约在 <When at={at} today={today} />，由</> : running ? "正由" : "等"}<Party projectId={projectId} actorId={actorId} item={item} />{action}，{running ? elapsed.replace(/^已等/u, "已进行").replace("刚开始等", "刚开始").replace("等待时长", "执行时长") : elapsed}。
    {item.phase === "rework" && (observation ? <> 上次退回：{returnReason(facts?.get(item.taskId), observation.id)}。</> : " 上次执行或交付未通过，原因见任务。")}</>;
}

function LaterWork({ projectId, today, work }: Pick<ReportContext, "projectId" | "today"> & { work: DailyWork }) {
  const { item, wait, timing } = work;
  const at = wait?.kind === "time" ? wait.at : wait?.nextCheckAt ?? timing?.executeAtUtc;
  const delivered = item.delivery?.taskRevisionId === item.currentRevisionId && item.delivery?.technicalResult === "passed";
  return <>{delivered && "已交付，"}{wait?.kind === "task" ? <>等 <a className={link} href={href(projectId, "task", wait.id)}>{todayText(wait.title) || "后续任务"}</a></> : "已约定处理时间"}
    {at && <> · <When at={at} today={today} />{delivered ? " 回看" : " 处理"}</>}</>;
}

export function AdvanceSection({ context, rows, later, complete, pending }: { context: ReportContext; rows: readonly DailyWork[]; later: readonly DailyWork[]; complete: boolean; pending: boolean }) {
  const { projectId, today, facts } = context;
  return <section aria-labelledby="today-advance" data-today-block="advance" className={section}>
    <h2 id="today-advance" className={heading}>今天要推进的任务{rows.length > 0 && ` · ${rows.length}`}</h2>
    {!complete && <p role="status" className={cn(muted, "m-0")}>{pending ? "正在核对今天的任务。" : "任务暂未核对完整。"}</p>}
    {rows.length ? <ul className={cn(cardSurface, "m-0 list-none divide-y divide-border px-3.5 compact:px-4")}>{rows.map(work => {
      const item = work.item;
      return <li key={item.taskId} data-daily-task={item.taskId} className="grid min-w-0 gap-x-4 gap-y-1 py-2.5 text-small [overflow-wrap:anywhere] compact:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-medium"><TaskLink projectId={projectId} item={item} /></span>
          <span className={muted}>里程碑 · {item.stage ? <a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(item.stage.stageId)}`}>{todayText(item.stage.shortName) || "名称未登记"}</a> : item.stageOwnership?.state === "none" ? "不属于里程碑" : "未归属里程碑"}</span>
          <span className={muted}>来源 · <Source projectId={projectId} today={today} facts={facts?.get(item.taskId)} /></span>
        </div>
        <span className="text-text-secondary"><NextWork {...context} work={work} /></span>
      </li>;
    })}</ul> : complete && <p className="m-0 text-small text-text-secondary">今天没有要推进的任务。</p>}
    {later.length > 0 && <details data-today-later="" className="min-w-0 text-small text-text-secondary">
      <summary className="cursor-pointer py-1">不用今天管的 {later.length} 项（已约定之后处理）</summary>
      <ul className="m-0 list-none divide-y divide-border pl-4">{later.map(work => <li key={work.item.taskId} data-daily-later={work.item.taskId} className="py-2 [overflow-wrap:anywhere]">
        <TaskLink projectId={projectId} item={work.item} /> · <LaterWork projectId={projectId} today={today} work={work} />
      </li>)}</ul>
    </details>}
  </section>;
}

function HistoryRow({ label, kind, children, complete }: { label: string; kind: string; children: ReactNode[]; complete: boolean }) {
  return <div data-history={kind} className="grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] gap-x-3 py-2 text-small [overflow-wrap:anywhere] compact:grid-cols-[6rem_minmax(0,1fr)]">
    <dt className="m-0 text-text-secondary">{label}</dt>
    <dd className="m-0 min-w-0 space-y-1">{children.length ? children : <p className={cn(muted, "m-0")}>{complete ? "没有" : "暂未读全"}</p>}</dd>
  </div>;
}

export function LastDaySection({ context, items, open, later, milestones, complete, milestoneComplete }: { context: ReportContext; items: readonly LeaderWorkTask[];
  open: readonly DailyWork[]; later: readonly DailyWork[]; milestones: readonly Milestone[]; complete: boolean; milestoneComplete: boolean }) {
  const { projectId, actorId, today, now, facts } = context;
  const completed = items.flatMap(item => { const event = completedInLastDay(item, now); return event ? [{ item, ...event }] : []; })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const returned = items.flatMap(item => {
    const events = returnedObservations(item).filter(event => inLastDay(event.at, now));
    return events.length ? [{ item, events }] : [];
  }).sort((a, b) => Date.parse(b.events[0]!.at) - Date.parse(a.events[0]!.at));
  const overdue = milestones.filter(row => row.stage.status === "overdue_awaiting_review" && !row.stage.latestReview);
  const deferred = new Set(later.map(({ item }) => item.taskId));
  const stalled = open.flatMap(({ item, wait, verified }) => {
    const followed = item.reader?.kind === "followed" && item.reader.nextTask.state !== "open";
    const since = verified && !followed && !deferred.has(item.taskId) ? stalledSince(item, now) : null;
    return since === null ? [] : [{ item, since, wait }];
  }).sort((a, b) => a.since - b.since);
  const proposed = items.filter(item => inLastDay(item.timing?.createdAt ?? item.dates?.createdAt, now));
  return <section aria-labelledby="today-last-day" data-today-block="last-day" className={section}>
    <h2 id="today-last-day" className={heading}>昨天到今天 · 过去 24 小时</h2>
    <dl className={cn(cardSurface, "m-0 divide-y divide-border px-3.5 compact:px-4")}>
      <HistoryRow label="完成并上线" kind="completed" complete={complete}>{completed.map(({ item, at, label }) =>
        <p className="m-0" key={item.taskId}><TaskLink projectId={projectId} item={item} /> <span className={muted}><When at={at} today={today} /> {label}</span></p>)}</HistoryRow>
      <HistoryRow label="被打回" kind="returned" complete={complete}>{returned.map(({ item, events }) => <p className="m-0" key={item.taskId}>
        <TaskLink projectId={projectId} item={item} /> · 退回 {events.length} 次，最近一次：{returnReason(facts?.get(item.taskId), events[0]?.id)}</p>)}</HistoryRow>
      <HistoryRow label="停住了" kind="stalled" complete={complete && milestoneComplete}>{[
        ...stalled.map(({ item, since, wait }) => <p className="m-0" key={item.taskId}><TaskLink projectId={projectId} item={item} /> · 等{wait?.kind === "task"
          ? <a className={link} href={href(projectId, "task", wait.id)}>{todayText(wait.title) || "前置任务"}</a>
          : <><Party projectId={projectId} actorId={actorId} item={item} />{actionFor(item)}</>}，{waitLength(since, now)}</p>),
        ...overdue.map(({ stage }) => <p className="m-0" key={stage.id}><a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(stage.id)}`}>{todayText(stage.shortName) || "里程碑名称未登记"}</a> · 已过期，等回看</p>),
      ]}</HistoryRow>
      <HistoryRow label="新提出" kind="proposed" complete={complete}>{proposed.length ? [
        <p key="count" className="m-0 font-medium">新登记 {proposed.length} 项任务</p>,
        ...proposed.map(item => <p className="m-0" key={item.taskId}><TaskLink projectId={projectId} item={item} /> · <Source projectId={projectId} today={today} facts={facts?.get(item.taskId)} /></p>),
      ] : []}</HistoryRow>
    </dl>
  </section>;
}

export function MilestoneSection({ projectId, milestones, loading, failed }: { projectId: string; milestones: readonly Milestone[]; loading: boolean; failed: boolean }) {
  return <section aria-labelledby="today-milestones" data-today-block="milestones" className={section}>
    <h2 id="today-milestones" className={heading}>里程碑走到哪</h2>
    {(loading || failed) && <p role="status" className={cn(muted, "m-0")}>{failed ? "里程碑暂未读回。" : "正在读取里程碑。"}</p>}
    {milestones.length > 0 && <ul className={cn(cardSurface, "m-0 list-none divide-y divide-border px-3.5 compact:px-4")}>{milestones.map(({ stage, status, gap, awaitingReview, successors }) => {
      const initiator = awaitingReview && !successors.length && !stage.latestReview && stage.tasks.total > 0 && stage.tasks.total === stage.tasks.closed
        ? todayActor(reviewInitiation(stage.checkMethod)?.actor) : null;
      return <li key={stage.id} data-daily-milestone={stage.id} className="grid min-w-0 gap-x-3 gap-y-1 py-2 text-small [overflow-wrap:anywhere] compact:grid-cols-[minmax(0,1.3fr)_5.5rem_7rem_minmax(0,1.2fr)]">
        <h3 className="m-0 min-w-0 font-medium"><a className={link} href={`${href(projectId, "journey")}?stage=${encodeURIComponent(stage.id)}`}>{todayText(stage.shortName) || "里程碑名称未登记"}</a></h3>
        <span className="tabular-nums text-text-secondary">{stage.dueOn ? <time dateTime={stage.dueOn}>{stage.dueOn.slice(5)} 到期</time> : "到期日未定"}</span>
        <span><Chip tone={awaitingReview ? "waiting" : status === "在做" ? "running" : "idle"}>{status}</Chip></span>
        <span className="text-text-secondary" data-daily-gap="">{gap}{initiator && <span data-daily-review-next="">，等{initiator}发起</span>}
          {successors.map(next => <span key={next.id}> · 等<a className={link} href={href(projectId, "task", next.id)}>{todayText(next.title) || "后续任务"}</a></span>)}</span>
      </li>;
    })}</ul>}
    {!loading && !failed && !milestones.length && <p className="m-0 text-small text-text-secondary">还没有里程碑。</p>}
    {!!milestones.length && <a className={cn(link, "w-fit text-small")} href={href(projectId, "journey")}>已达成 {milestones.filter(({ stage }) => stage.status === "achieved").length} 个</a>}
  </section>;
}
