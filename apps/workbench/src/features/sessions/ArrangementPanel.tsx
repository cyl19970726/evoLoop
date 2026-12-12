// The right column of 统筹安排 (design drawing TeamE): 冲突与风险 as rows with an icon for each kind, 快到期的里程碑 with the date in numerals, 空闲与过载, and the
// tasks due within three days. A read that is still running or failed is never shown as "no conflict", "free" or 0, and a previous answer says it is one.
import type { ReactNode } from "react";
import { AgentAvatar, Icon, IconTile, Notice, cn, type IconName, type Tone } from "@evoloop/ui";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import type { Duties } from "../../shared/duties";
import type { ReturnFrom } from "../../shared/returnLink";
import { ContextPanelContent } from "../../shared/ui/ContextPanel";
import { href } from "../../shared/ui/shared";
import { milestoneDetailHref, type MilestoneRow } from "../stages";
import { agentLook, presenceOf } from "./agentLook";
import { presenceCounts } from "./teamNowPresentation";
import { freeCapacity, type Arrangement, type ArrangementRisk, type RiskKind } from "./arrangementModel";
import { capacityUnknownReason, noConflictText, noFreeAgentText, staleLabel, type ReadState } from "./arrangementPresentation";
import { TaskLine, box, boxHeading, link, muted, shortDate, taskHref } from "./ArrangementParts";
import { sessionHref } from "./SessionNavigation";
import type { AgentStatusOf } from "./useAgentStatusOf";

export interface PanelReads {
  tasks: ReadState;
  tasksComplete: boolean;
  tasksError: string;
  queues: ReadState;
  /** Some part of what is on screen is a previous answer kept after a failed reread. */
  stale: boolean;
}

/** What the page read about milestones: the rows ahead, or why there are none to show. */
export type MilestonesRead = { state: "ready"; rows: readonly MilestoneRow[] } | { state: "loading" } | { state: "failed"; error: string };

const riskLook: Record<RiskKind, { icon: IconName; tone: Tone }> = {
  parallel: { icon: "warning", tone: "blocked" }, overdue: { icon: "clock", tone: "blocked" }, dependency: { icon: "branch", tone: "amber" },
  no_acceptor: { icon: "shield", tone: "amber" }, stale_assignment: { icon: "cycle", tone: "amber" },
  stale_handoff: { icon: "cycle", tone: "amber" },
};

/**
 * One risk as the drawing writes it: the icon tile and one sentence. The evidence behind it (回看日已过 …, 截止于 …) is the row's hover hint and part of
 * its link's name for a screen reader, so the reason is still one step away and the column keeps the drawing's single lines. The link is the hidden
 * text's containing block, so the part past the cut end is clipped with it instead of widening the page.
 */
function Row({ target, icon, tone, title, detail, kind }: { target: string; icon: IconName; tone: Tone; title: string; detail?: string | undefined; kind: string }) {
  return <li className="flex min-h-[46px] min-w-0 items-center gap-2.5 py-1" data-risk={kind} title={detail ? `${title}：${detail}` : title}>
    <IconTile icon={<Icon name={icon} size={16} />} tone={tone} size={32} />
    <a href={target} className={cn(link, "relative min-w-0 flex-1 truncate text-small text-foreground")}>{title}{detail && <span className="sr-only" data-risk-detail="">，{detail}</span>}</a>
  </li>;
}

function Box({ title, icon, count, children }: { title: string; icon: IconName; count?: number | undefined; children: ReactNode }) {
  return <section aria-label={title} className={cn(box, "gap-1.5")}>
    <h2 className={boxHeading}><Icon name={icon} size={16} />{title}{count !== undefined && <span className="ml-0.5 font-numeric font-normal tabular-nums text-muted-foreground">{count}</span>}</h2>
    {children}
  </section>;
}

const text = (value: string) => <p className={cn(muted, "m-0")}>{value}</p>;

/**
 * What 冲突与风险 lists, in its order: trials that wait for a review, milestones nobody pushes, agents that wait for the reader, then the conflicts the
 * Task records prove. The page's header counts the same rows, so the number on its button is the number in the box.
 */
export function riskRows({ board, tasksShown, dueReviews, milestones, status }: {
  board: Arrangement; tasksShown: boolean; dueReviews: number | null; milestones: MilestonesRead; status: AgentStatusOf;
}) {
  const waiting = board.rows.filter(row => status.statusOf(row.session).waitingOnMe);
  const nobody = milestones.state === "ready" ? milestones.rows.filter(row => row.nobody) : [];
  const risks = tasksShown ? board.risks : [];
  return { waiting, nobody, risks, listed: (dueReviews ? 1 : 0) + nobody.length + waiting.length + risks.length };
}

export function ArrangementPanel({ projectId, board, reads, from, directoryComplete, status, duties, dueReviews, milestones }: {
  projectId: string; board: Arrangement; reads: PanelReads; from: ReturnFrom; directoryComplete: boolean; status: AgentStatusOf; duties: Duties;
  /** Duties on trial whose review date has passed; null while the duties are not read. */
  dueReviews: number | null; milestones: MilestonesRead;
}) {
  const capacity = freeCapacity(board);
  const unknownReason = capacityUnknownReason(reads.tasks, reads.tasksComplete, reads.queues);
  const tasksShown = reads.tasks === "ready" || reads.tasks === "stale";
  const overloaded = board.rows.filter(row => row.load === "overloaded");
  const { waiting, nobody, risks, listed } = riskRows({ board, tasksShown, dueReviews, milestones, status });
  const riskTarget =(risk: ArrangementRisk) => risk.sessionKey ? sessionHref(projectId, risk.sessionKey, from) : taskHref(projectId, risk.taskIds[0]!, from);
  // 空闲 here is the same count as on the 现在的状态 card: agents by their state. Who holds no work is said apart, below.
  const idle = presenceCounts(board.rows.map(row => status.statusOf(row.session).kind)).idle;
  const near = milestones.state === "ready" ? milestones.rows.slice(0, 3) : [];
  const avatar = (row: Arrangement["rows"][number], size: number) => { const look = agentLook(row.session, duties.toneOf);
    return <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} presence={presenceOf(status.statusOf(row.session).kind)} ground="card" size={size} />; };
  // The drawing's TeamE column is 300px wide.
  return <ContextPanelContent defaultWidth={300}>
    <div className="arrangement-panel flex flex-col gap-3">
      {reads.stale && <Notice tone="waiting" title={staleLabel}>重新读取失败，下面沿用上次读回的记录。</Notice>}
      <Box title="冲突与风险" icon="warning" count={tasksShown ? listed : undefined}>
        {listed > 0 && <ul className="m-0 flex list-none flex-col p-0">
          {!!dueReviews && <Row kind="review-due" target={href(projectId, "roles")} icon="clock" tone="amber" title={`${dueReviews} 项职责的试行待回看`} detail="回看日已过，还没有回看记录" />}
          {nobody.map(row => <Row key={row.id} kind="milestone-idle" target={milestoneDetailHref(projectId, row.id)} icon="flag" tone="amber" title={`「${row.name}」没有任务`} detail={`里程碑 ${row.date.text} 到期，没人在推`} />)}
          {waiting.map(row => <Row key={row.session.key} kind="waiting" target={sessionHref(projectId, row.session.key, from)} icon="message" tone="violet" title={`${agentDisplayName(row.session)}在等你`} detail="它问了一个问题，还没有回答" />)}
          {risks.map((risk, index) => <Row key={`${risk.kind}:${risk.taskIds.join(",")}:${index}`} kind={risk.kind} target={riskTarget(risk)} {...riskLook[risk.kind]}
            title={risk.title} detail={risk.at ? `截止于 ${shortDate(risk.at)}` : risk.detail || undefined} />)}
        </ul>}
        {(!tasksShown || !risks.length) && text(noConflictText(reads.tasks, reads.tasksComplete, reads.tasksError, listed > 0))}
        {tasksShown && !reads.tasksComplete && risks.length > 0 && text("任务较多，只核对了已读取的部分。")}
        {duties.failed && text("职责没有读到，试行是否待回看无法判断。")}
        {duties.stale && !!dueReviews && text("职责重新读取失败，待回看的数是上次读回的。")}
      </Box>
      <Box title="快到期的里程碑" icon="flag">
        {milestones.state === "loading" ? text("正在读取里程碑。") : milestones.state === "failed" ? text(`里程碑没有读到（${milestones.error}），不代表没有。`)
          : near.length ? <ul className="m-0 flex list-none flex-col p-0">{near.map(row => <li key={row.id} data-near-milestone="">
            <a href={milestoneDetailHref(projectId, row.id)} className="flex min-h-[46px] min-w-0 items-center gap-2.5 rounded-row py-1 outline-none hover:bg-selected focus-visible:shadow-[var(--focus-ring)]">
              <span className="w-12 shrink-0 font-numeric text-date font-semibold leading-(--leading-tight) tabular-nums text-foreground" title={row.date.title}>{row.date.text}</span>
              <span className="min-w-0 flex-1 text-label text-foreground [overflow-wrap:anywhere]">{row.name}</span>
              <span className={cn("shrink-0 whitespace-nowrap text-caption", row.when.chip?.overdue ? "text-warning" : "text-muted-foreground")}>{row.when.text.replace(/^还有 /, "")}</span>
            </a></li>)}</ul>
            : text("没有带到期日、还在推进的里程碑。")}
      </Box>
      <Box title="空闲与过载" icon="gauge">
        <p className="m-0 text-small text-text-secondary" data-idle-line="">{idle} 个空闲{!directoryComplete ? "（只数了已读到的）" : ""}，{tasksShown ? overloaded.length ? `${overloaded.length} 个过载` : "没有过载的" : "过载无法判断"}。</p>
        {overloaded.length > 0 && <ul className="m-0 flex list-none flex-col gap-1.5 p-0">{overloaded.map(row => <li key={row.session.key} className="flex items-center gap-2 text-small">
          {avatar(row, 22)}<a href={sessionHref(projectId, row.session.key, from)} className={cn(link, "truncate")}>{agentDisplayName(row.session)}</a>
          <span className="shrink-0 text-caption text-destructive">同时做 {row.running.length} 项</span></li>)}</ul>}
        {/* Who could take new work: no Task in progress, assigned or queued. A different question from 空闲, so it has its own words. */}
        {unknownReason ? text(unknownReason)
          : capacity.free.length ? <>
            <span className={muted}>手上没有任务的</span>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-free-list="">{capacity.free.map(row => <li key={row.session.key} className="flex items-center gap-2 text-small">
              {avatar(row, 22)}<a href={sessionHref(projectId, row.session.key, from)} className={cn(link, "truncate")}>{agentDisplayName(row.session)}</a>
              <span className="shrink-0 text-caption text-muted-foreground">{status.statusOf(row.session).waitingOnMe ? "没有任务，在等你" : "没有任务"}</span>
            </li>)}</ul></> : text(noFreeAgentText(capacity, directoryComplete))}
        {!unknownReason && !directoryComplete && capacity.free.length > 0 && text("智能体目录没有读全，上面只是已读到的智能体。")}
        {!unknownReason && capacity.unknown > 0 && capacity.unknown < capacity.others && text(`另有 ${capacity.unknown} 个智能体的占用待核对，没有列入。`)}
        {capacity.unusable > 0 && text(`另有 ${capacity.unusable} 个智能体不可用（没有绑定业务身份、没有原生线程等），没有列入，见各自的状态行。`)}
      </Box>
      <Box title="截止临近" icon="calendar" count={tasksShown ? board.dueSoon.length : undefined}>
        {tasksShown && board.dueSoon.length ? <ul className="m-0 flex list-none flex-col gap-2 p-0">{board.dueSoon.map(task =>
          <TaskLine key={task.taskId} projectId={projectId} task={task} personal={board.personal.get(task.taskId)}
            waiting={board.waiting.get(task.taskId)} checkQueue={board.checkQueue.has(task.taskId)} from={from} stale={board.stale} />)}</ul>
          : text(reads.tasks === "loading" ? "正在读取任务。" : reads.tasks === "failed" ? "任务暂不可读取。"
            : reads.tasksComplete ? "三天内没有到期的任务。" : "已读取的任务里三天内没有到期的。")}
      </Box>
    </div>
  </ContextPanelContent>;
}
