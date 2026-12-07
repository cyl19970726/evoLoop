import { useSyncExternalStore, type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import { hasPermission, mayRespondAsHuman, type Principal } from "@evoloop/contracts";
import type { DecisionItem } from "@evoloop/contracts/decision-requests";
import type { StageProjectionStage } from "@evoloop/contracts/stage-projection";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Chip, Icon, cardSurface, cn } from "@evoloop/ui";
import type { MutationContext } from "../../shared/ActionForm";
import { actorText } from "../../shared/actorPresentation";
import { agentNameKey, readAgent } from "../../shared/agentRead";
import { appHistory, onAddressChange } from "../../shared/navigation";
import { projectQueryOptions, useProjectQuery } from "../../shared/query";
import { date, href } from "../../shared/ui/shared";
import { agentNameRead, useRoleName, useTaskName } from "../../shared/ui/RecordName";
import { readerNextText, responsibleSessionKey, responsibleText, workItemNextStep } from "../../shared/workPresentation";
import type { ReceiptFacts } from "../settings";
import { useStageProjection } from "../stages";
import { decisionLink, inboxKeys, readDecisions } from "../workflow";
import { briefHref, useBriefShelf, useTodayKey } from "./briefReads";
import { goalDigest, milestoneStatus, reportText, reviewInitiationSentence, type DailyWork } from "./dailyReport";
import { readDailyGoals, readDailyWork, readDiscussionQuestion, readOpinion } from "./dailyReportReads";
import { dayKeyOf, decisionRequestAnchor, shortWhen } from "./todayPresentation";
import { StalledList, WaitingList } from "./WaitingList";
import { OrganisationLine } from "./OverviewTop";
import { longestStall, organisationParts, organisationText, stalledTasks } from "./overviewFirstScreen";

const link = "w-fit max-w-full rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";
const secondary = "text-small text-text-secondary";
const muted = "text-caption text-muted-foreground";
const heading = "m-0 text-figure font-semibold text-foreground";
const stageHref = (projectId: string, stageId: string) => `${href(projectId, "journey")}?stage=${encodeURIComponent(stageId)}`;
const stageName = (stage: StageProjectionStage) => reportText(stage.shortName) || "里程碑名称未登记";

function WorkPerson({ projectId, actorId, item }: { projectId: string; actorId: string; item: LeaderWorkTask }) {
  const { responsible } = item;
  const sessionKey = responsibleSessionKey(responsible, item.assignment);
  const agent = useProjectQuery(projectId, agentNameKey(sessionKey), signal => readAgent(projectId, sessionKey!, signal), { enabled: !!sessionKey });
  const name = agentNameRead(agent);
  const model = reportText(agent.data?.runtime?.model);
  if (sessionKey) return <span>{name.state === "named" && reportText(name.name) || "会话名称未登记"} · {model || "模型未登记"}</span>;
  if ((responsible.kind === "user" || responsible.kind === "consumer") && responsible.id)
    return <span>{responsible.id === actorId ? "你" : reportText(actorText(responsible.id)) || "未登记"}</span>;
  if (responsible.kind === "leader") return <span>Leader</span>;
  if (responsible.kind === "publisher" && responsible.id) return <span>{reportText(actorText(responsible.id)) || "发布负责人"}</span>;
  if (!responsible.id || responsible.kind === "unknown") return <span>未登记</span>;
  return <ReportResponsibleName projectId={projectId} item={item} />;
}

function ReportResponsibleName({ projectId, item }: { projectId: string; item: LeaderWorkTask }) {
  const role = useRoleName(projectId, item.responsible.kind === "role" ? item.responsible.id : null);
  const task = useTaskName(projectId, item.responsible.kind === "task" ? item.responsible.id : null);
  return <span>{reportText(responsibleText(item.responsible, item.assignment, item.responsible.kind === "role" ? role : task)) || "未登记"}</span>;
}

function WaitDescription({ projectId, actorId, canRespond, todayKey, work }: { projectId: string; actorId: string; canRespond: boolean; todayKey: string; work: DailyWork }) {
  const { wait, item } = work;
  const target = useTaskName(projectId, wait?.kind === "task" && !wait.title ? wait.id : null);
  const delivered = item.delivery?.taskRevisionId === item.currentRevisionId && item.delivery.technicalResult === "passed";
  const prefix = delivered ? "已交付，" : item.taskState === "todo" ? "待办，" : "";
  if (wait?.kind === "time") return <>{prefix}{shortWhen(wait.at, todayKey)} 再看</>;
  if (wait?.kind === "task") {
    const title = reportText(wait.title ?? (target.state === "named" ? target.name : null)) || "名称未登记的任务";
    return <>{prefix}等 <a href={href(projectId, "task", wait.id)} className={link}>{title}</a>{wait.nextCheckAt && `，${shortWhen(wait.nextCheckAt, todayKey)} 再看`}</>;
  }
  if (item.taskState === "todo" && item.phase === "unassigned") return <>待办，等 Leader 分派</>;
  const reader = readerNextText(item.reader, actorId, canRespond);
  return <>{reportText(reader || workItemNextStep(item)) || "现状未登记"}{!work.verified && "，等待情况待核对"}</>;
}

type WorkById = ReadonlyMap<string, LeaderWorkTask>;

function WorkRows({ projectId, actorId, canRespond, rows, byId }: { projectId: string; actorId: string; canRespond: boolean; rows: readonly DailyWork[]; byId: WorkById }) {
  const todayKey = useTodayKey();
  return <ul className="m-0 list-none divide-y divide-border p-0">{rows.map(work => {
    const { item, wait } = work;
    const responsible = wait?.kind === "task" ? byId.get(wait.id) : item;
    const unassigned = !wait && item.phase === "unassigned";
    return <li key={item.taskId} data-daily-task={item.taskId}
      className="grid min-w-0 gap-x-3 gap-y-1 py-2.5 [overflow-wrap:anywhere] compact:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)]">
      <a href={href(projectId, "task", item.taskId)} className={cn(link, "text-small font-medium")}>{reportText(item.title) || "任务名称未登记"}</a>
      <span className={muted}>{wait?.kind === "time" ? "到时再看 · " : wait?.kind === "task" ? "后续负责 · " : "轮到 "}{unassigned ? "Leader" : responsible ? <WorkPerson projectId={projectId} actorId={actorId} item={responsible} /> : "未登记"}</span>
      <span className={secondary}><WaitDescription projectId={projectId} actorId={actorId} canRespond={canRespond} todayKey={todayKey} work={work} /></span>
    </li>;
  })}</ul>;
}

function Milestone({ projectId, actorId, canRespond, stage, rows, complete, byId }: { projectId: string; actorId: string; canRespond: boolean; stage: StageProjectionStage; rows: readonly DailyWork[]; complete: boolean; byId: WorkById }) {
  const status = milestoneStatus(stage, rows, complete);
  const current = new Map<string, LeaderWorkTask>();
  for (const { item, wait } of rows) {
    const next = wait?.kind === "task" ? byId.get(wait.id) : wait ? undefined : item;
    if (!next || next.responsible.kind === "task" || next.responsible.kind === "unknown" || !next.responsible.id ||
        next.phase === "unassigned") continue;
    current.set(`${next.responsible.kind}:${next.responsible.id}`, next);
  }
  const people = [...current.values()];
  const waitingForReview = status === "做完，等回看";
  const hasSuccessor = rows.some(({ wait }) => wait?.kind === "task");
  const reviewNotes = waitingForReview && stage.state === "active" && !stage.latestReview && stage.checkMethod?.trim()
    ? stage.checkMethod : null;
  const initiation = reviewNotes && !hasSuccessor && !people.length ? reviewInitiationSentence(reviewNotes) : null;
  const responsible = people.length
    ? people.map((item, index) => <span key={item.taskId}>{index > 0 && "、"}<WorkPerson projectId={projectId} actorId={actorId} item={item} /></span>)
    : status === "没人接" ? "Leader 分派" : "未登记";
  return <article data-daily-milestone={stage.id} className={cn(cardSurface, "min-w-0 px-3.5 py-2.5 compact:px-4 [overflow-wrap:anywhere]")}>
    <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pb-1.5">
      <h3 className="min-w-0 text-small font-semibold"><a className={link} href={stageHref(projectId, stage.id)}>{stageName(stage)}</a></h3>
      <Chip tone={status === "在做" ? "blue" : status === "做完，等回看" ? "sky" : "idle"}>{status}</Chip>
      {!waitingForReview && <span className={muted}>轮到 {responsible}</span>}
    </header>
    {waitingForReview && <div className="flex flex-wrap items-baseline gap-x-3">
      <span data-daily-review-next="" className={muted}>{initiation ?? <>轮到 {responsible} · {hasSuccessor ? "处理后继任务" : "发起回看"}</>}</span>
      {reviewNotes && <details className="min-w-0 open:w-full">
        <summary className={cn(link, "cursor-pointer py-1 text-caption")}>检查方法</summary>
        <p data-daily-review-notes="" className={cn(secondary, "my-1 whitespace-pre-wrap")}>{reviewNotes}</p>
      </details>}
    </div>}
    {rows.length > 0 && <WorkRows projectId={projectId} actorId={actorId} canRespond={canRespond} rows={rows} byId={byId} />}
  </article>;
}

function decisionText(item: Exclude<DecisionItem, { kind: "decision_request" }>, question: string | null | undefined) {
  const subject = reportText(item.title) || "事项名称未登记";
  switch (item.kind) {
    case "task_question": return { question: reportText(question), context: subject };
    case "stage_proposal": return { question: `是否接受「${subject}」为里程碑？`, context: reportText(item.detail.replace(/^阶段提案，等你决定是否开始：/u, "")) };
    case "role_proposal": return { question: `是否试行「${subject}」这项职责？`, context: reportText(item.detail.replace(/^职责提案，等你决定是否试行：/u, "")) };
  }
}

const linkedTask = (item: DecisionItem) => item.kind === "task_question" || item.kind === "decision_request" ? item.taskId : null;
const canDecide = (item: DecisionItem, principal: Principal, projectId: string) =>
  item.kind === "decision_request" || item.kind === "task_question" ? hasPermission(principal, projectId, "task") : true;

export function ProjectContext({ context, receipts, active, flowGlance, footer }: {
  context: MutationContext; receipts: readonly ReceiptFacts[]; active: boolean; flowGlance?: ReactNode; footer?: ReactNode;
}) {
  const { projectId, principal } = context;
  const actorId = principal.actorId;
  const canRespond = mayRespondAsHuman(principal, projectId);
  const todayKey = useTodayKey();
  const saved = useBriefShelf(projectId, active).shelf?.today;
  const hash = useSyncExternalStore(onAddressChange, () => appHistory().location.hash, () => "");
  const inbox = /^#waiting(?:-|$)/.test(hash);
  const work = useProjectQuery(projectId, ["today", "daily-work"], signal => readDailyWork(projectId, signal), { enabled: active, retry: false });
  const goals = useProjectQuery(projectId, ["today", "daily-goals"], () => readDailyGoals(projectId), { enabled: active, retry: false });
  const milestones = useStageProjection(projectId, active);
  const decisions = useProjectQuery(projectId, inboxKeys.decisions(actorId), () => readDecisions(projectId), { enabled: active && !!actorId, retry: false });
  const rows = work.data?.open ?? [];
  const byId = new Map(work.data?.items.map(item => [item.taskId, item]));
  const stages = milestones.data?.stages ?? [];
  const workReadable = !!work.data && !work.isError;
  const waiting = new Set(rows.filter(row => !row.verified || row.wait || row.item.reader?.kind === "followed").map(row => row.item.taskId));
  const closed = new Set(work.data?.items.filter(item => item.taskState === "done" || item.taskState === "cancelled").map(item => item.taskId));
  const requests = (decisions.isError ? [] : decisions.data?.items ?? []).filter(item => {
    if (!canDecide(item, principal, projectId)) return false;
    // An open request addressed to this reader has its own lifecycle, even when a linked Task is waiting or closed.
    if (item.kind === "decision_request") return true;
    const task = linkedTask(item);
    return !task || workReadable && !waiting.has(task) && !closed.has(task);
  });
  const questionRequests = requests.filter((item): item is Extract<DecisionItem, { kind: "task_question" }> => item.kind === "task_question");
  const requested = new Set(requests.map(linkedTask));
  const opinions = workReadable && canRespond ? rows.filter(({ item, verified, wait }) =>
    verified && !wait && !requested.has(item.taskId) && item.reader?.kind === "opinion" && item.reader.consumer === actorId &&
    item.delivery?.taskRevisionId === item.currentRevisionId && item.delivery.technicalResult === "passed") : [];
  const prompts = useQueries({ queries: opinions.map(({ item }) => projectQueryOptions(projectId,
    ["today", "opinion-question", item.taskId, item.currentRevisionId, item.delivery?.deliveryId],
    () => readOpinion(projectId, item), { enabled: active, retry: false })) });
  const questions = useQueries({ queries: questionRequests.map(item => projectQueryOptions(projectId,
    ["today", "discussion-question", item.eventId], () => readDiscussionQuestion(projectId, actorId, item), { enabled: active, retry: false })) });
  const cards = [
    ...requests.map(item => {
      if (item.kind === "decision_request") return {
        id: item.id,
        question: item.readerBrief?.question ?? "决定问题待发起人补充",
        facts: item.readerBrief?.facts ?? [],
        why: null,
        to: `${href(projectId, "overview")}#${decisionRequestAnchor(item.id)}`,
        linkText: "打开决定请求",
      };
      const data = decisionText(item, questions[questionRequests.findIndex(question => question.id === item.id)]?.data);
      return { id: item.id, question: data.question || "具体问题未读回", facts: data.context ? [data.context] : [],
        why: reportText(actorText(item.proposedBy)) ? `${reportText(actorText(item.proposedBy))} 请你决定。` : "这项决定指向你的账号。",
        to: decisionLink(projectId, item, actorId) ?? `${href(projectId, "overview")}#waiting-decision`,
        linkText: item.kind === "stage_proposal" ? "打开里程碑" : linkedTask(item) ? "打开任务" : item.kind === "role_proposal" ? "打开职责" : "打开待处理事项" };
    }),
    ...opinions.map(({ item }, index) => {
      const prompt = prompts[index]?.data;
      const fact = reportText(prompt?.context);
      return { id: item.taskId, question: reportText(prompt?.question) || "具体问题未读回",
        facts: fact ? [fact] : [], why: "这份交付已通过检查，任务请你本人给意见。",
        to: href(projectId, "task", item.taskId), linkText: "打开任务" };
    }),
  ];
  const stageById = new Map(stages.map(stage => [stage.id, stage]));
  const activeStages = stages.filter(stage => stage.state === "active" && stage.status !== "achieved");
  const achieved = stages.filter(stage => stage.status === "achieved");
  const stageRows = new Map<string, DailyWork[]>();
  const outside: DailyWork[] = [];
  for (const row of rows) {
    const id = row.item.stage?.stageId;
    const stage = id ? stageById.get(id) : null;
    if (id && stage?.state === "active" && stage.status !== "achieved") {
      const linked = stageRows.get(id) ?? [];
      linked.push(row);
      stageRows.set(id, linked);
    } else {
      outside.push(row);
    }
  }
  const complete = !!work.data?.complete && !work.isError;
  const statuses = activeStages.map(stage => milestoneStatus(stage, stageRows.get(stage.id) ?? [], complete));
  const currentStage = stages.find(stage => stage.id === milestones.data?.currentStageId);
  const goalsRead = goals.data?.goals ?? [];
  const goal = goalsRead.find(item => item.id === currentStage?.goalId) ??
    (goals.data?.complete && goalsRead.length === 1 ? goalsRead[0] : undefined);
  const digest = goalDigest(goal?.outcome, todayKey);
  const recent = work.data?.items.filter(item => item.taskState === "done" && item.dates?.completedAt &&
    dayKeyOf(new Date(item.dates.completedAt)) === todayKey).sort((a, b) => b.dates.completedAt!.localeCompare(a.dates.completedAt!)).slice(0, 4) ?? [];
  const observable = work.data?.items ?? [];
  const longest = longestStall(observable, Date.now());
  const reviewCount = statuses.filter(status => status === "做完，等回看").length;
  const idleCount = statuses.filter(status => status === "没人接").length;
  const unreadOpinion = rows.some(({ item, verified }) =>
    !verified && item.reader?.kind === "opinion" && item.reader.consumer === actorId);
  const decisionIncomplete = decisions.isError || work.isError || (!!work.data && !complete) || unreadOpinion ||
    prompts.some(prompt => prompt.isError) || questions.some(question => question.isError);
  const decisionLoading = decisions.isPending || work.isPending || prompts.some(prompt => prompt.isPending) || questions.some(question => question.isPending);
  const decisionSummary = decisionLoading ? "正在核对要你决定的事" : decisionIncomplete ? (cards.length ? `已确认 ${cards.length} 件事要你决定` : "今天要你决定的事暂未核对完整")
    : cards.length ? `今天有 ${cards.length} 件事要你决定` : "今天没有要你决定的事";
  const milestoneSummary = milestones.isError ? "里程碑暂未读回" : milestones.isPending || work.isPending ? "正在核对里程碑" : `${reviewCount} 个里程碑做完等回看，${idleCount} 个没人接`;
  return <div data-today-report="" className="flex min-w-0 flex-col gap-5 compact:gap-6.5">
    <p data-today-block="summary" className="m-0 text-figure font-semibold leading-(--leading-body) text-foreground compact:text-heading [overflow-wrap:anywhere]">
      {!decisionLoading && !decisionIncomplete && !cards.length ? "今天 0 件待决定" : decisionSummary}。{milestoneSummary}。{goals.isPending ? "正在读取目标" : goals.isError ? "目标暂未读回" : digest.deadline}。
    </p>
    <section aria-labelledby="today-decisions" data-today-block="decisions" className="flex min-w-0 flex-col gap-2">
      <h2 id="today-decisions" className={heading}>要你决定</h2>
      {cards.map(card => <article key={card.id} data-daily-decision={card.id}
        className={cn(cardSurface, "flex min-w-0 flex-col gap-1.5 border-l-2 border-l-running px-3.5 py-3 compact:px-4 [overflow-wrap:anywhere]")}>
        <h3 className="m-0 text-body font-semibold text-foreground">{card.question}</h3>
        {card.facts.map((fact, index) => <p className={cn(secondary, "m-0")} key={index}>{fact}</p>)}
        {card.why && <p className={cn(muted, "m-0")}>{card.why}</p>}
        <a className={cn(link, "inline-flex min-h-8 items-center gap-1.5 text-small font-medium")} href={card.to}>{card.linkText}<Icon name="chevron-right" size={14} /></a>
      </article>)}
      {(!cards.length || decisionIncomplete) && <p className={cn(secondary, "m-0")} role={decisionLoading || decisionIncomplete ? "status" : undefined}>
        {cards.length ? "还有来源暂未核对完整。" : `${decisionSummary}。`}
      </p>}
    </section>
    <section aria-labelledby="today-milestones" data-today-block="milestones" className="flex min-w-0 flex-col gap-2.5">
      <h2 id="today-milestones" className={heading}>里程碑和今天的任务</h2>
      <p className={cn(secondary, "m-0 flex flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]")}>
        <span>{digest.outcome ? `目标 · ${digest.outcome}` : goals.isPending ? "正在读取目标…" : goals.isError ? "目标暂未读回" : "目标未登记"}</span>
        {milestones.data && <a className={link} href={href(projectId, "journey")}>已达成 {achieved.length} 个</a>}
      </p>
      {goals.data && !goals.data.complete && <p className={muted} role="status">目标列表没有读全，以上为已读结果。</p>}
      {milestones.isError && <p className={muted} role="status">里程碑读取失败，保留已读的任务。</p>}
      {!complete && <p className={muted} role="status">{work.isPending ? "正在核对任务和当前责任…" : "任务没有读全，下面只列已读任务。"}</p>}
      {activeStages.map(stage => <Milestone key={stage.id} projectId={projectId} actorId={actorId} canRespond={canRespond} stage={stage} rows={stageRows.get(stage.id) ?? []} complete={complete} byId={byId} />)}
      {achieved.length > 0 && <p data-daily-achieved="" className={cn(secondary, "m-0 border-t border-border pt-2 [overflow-wrap:anywhere]")}>
        已达成 · {achieved.map((stage, index) => <span key={stage.id}>{index > 0 && "、"}<a className={link} href={stageHref(projectId, stage.id)}>{stageName(stage)}</a></span>)}
      </p>}
      {milestones.data && !activeStages.length && !achieved.length && <p className={secondary}>当前没有在做的里程碑。</p>}
      {outside.length > 0 && <section aria-label="其他未关任务" className="border-t border-border pt-2">
        <h3 className="text-small font-semibold text-foreground">其他未关任务</h3>
        <WorkRows projectId={projectId} actorId={actorId} canRespond={canRespond} rows={outside} byId={byId} />
      </section>}
    </section>
    <section aria-labelledby="today-fyi" data-today-block="fyi" className="min-w-0 border-t border-border pt-3">
      <h2 id="today-fyi" className={heading}>请你知道</h2>
      {recent.length ? <ul className="m-0 mt-2 list-none space-y-2 p-0">{recent.map(item =>
        <li key={item.taskId} className={cn(secondary, "[overflow-wrap:anywhere]")}>今天已关闭 · <a className={link} href={href(projectId, "task", item.taskId)}>{reportText(item.title) || "任务名称未登记"}</a></li>)}</ul>
        : <p className={cn(secondary, "mb-0 mt-2")} role={!complete ? "status" : undefined}>{complete ? "今天暂无新的关闭记录。" : "今天的关闭记录暂未核对完整。"}</p>}
    </section>
    <div className="flex flex-col gap-2">
      <nav aria-label="今天的其他入口" className={cn(muted, "flex flex-wrap items-center gap-x-3 gap-y-1")}>
        <a href={`${href(projectId, "overview")}#waiting`} className={link}>全部待处理</a>
        {saved && <a href={briefHref(projectId, saved.id)} className={link}>打开今天的存档简报</a>}
        <a href={href(projectId, "journey")} className={link}>目标与里程碑</a>
      </nav>
      {work.data && <p className={cn(muted, "m-0")}>工作读于 {date(work.data.observedAt)}{work.checking ? " · 正在重新核对" : work.isError ? " · 上次读回" : ""}。</p>}
      {footer}
    </div>
    {inbox && <>
      <WaitingList context={context} receipts={receipts} enabled={active && !!actorId} />
      <StalledList projectId={projectId} stalled={stalledTasks(observable, Date.now())} failed={work.isError && !work.data} />
    </>}
    {flowGlance && <OrganisationLine projectId={projectId} parts={work.data ? organisationParts(work.data.counts, longest) : null}
      text={work.data ? organisationText(work.data.counts, longest) : "调度动态"}>{flowGlance}</OrganisationLine>}
  </div>;
}
