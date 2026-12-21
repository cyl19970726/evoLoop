import { Fragment, lazy, Suspense, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { plainNames } from "../../shared/actorNames";
import { LeaderRecipientAlertNotice } from "../../shared/LeaderRecipientAlertNotice";
import { useQueries } from "@tanstack/react-query";
import { hasPermission, mayRespondAsHuman, type Principal } from "@evoloop/contracts";
import type { DecisionItem } from "@evoloop/contracts/decision-requests";
import { Icon, cn, toneColor } from "@evoloop/ui";
import type { MutationContext } from "../../shared/ActionForm";
import { ApiError } from "../../shared/api";
import { permissionText } from "../../shared/command";
import { actorText } from "../../shared/actorPresentation";
import { useSessionName } from "../../shared/ui/RecordName";
import { nameOnly } from "../../shared/workPresentation";
import { appHistory, onAddressChange } from "../../shared/navigation";
import { decisionRequestAnchor } from "../../shared/decisionRequestLink";
import { projectQueryOptions, useProjectQuery } from "../../shared/query";
import { pageStack } from "../../shared/ui/pageBlocks";
import { date, href } from "../../shared/ui/shared";
import type { ReceiptFacts } from "../settings";
import { useStageProjection } from "../stages";
import { decisionLink, defaultJourneyGoal, goalGaps, goalShort, inboxKeys, readDecisions, useGoals } from "../workflow";
import { briefHref, useBriefShelf } from "./briefReads";
import { goalDigest, reportText } from "./dailyReport";
import { readReportTaskFacts } from "../../shared/taskFacts";
import { readDailyWork, readDiscussionQuestion, readOpinion } from "./dailyReportReads";
import { dayKeyOf, sessionQuestionText } from "./todayPresentation";
import { milestonesForGoal, otherGoalReviews, reviewCards, reviewGroups, inLastDay, lastDayFacts, returnedObservations, splitAdvice, todayActor, todayFactsKey, todayFactsOptions, todayMilestones, todayWorkGroups } from "./todayWork";
import { AdvanceSection, LastDaySection, MilestoneSection, SummaryTiles, todayHeading } from "./TodayWorkReport";
import { useMinuteNow } from "../../shared/useMinuteNow";
import { StalledList, WaitingList } from "./WaitingList";
import { OrganisationLine } from "./OverviewTop";
import { longestStall, organisationParts, organisationText, stalledTasks } from "./overviewFirstScreen";
import type { InlineDecision } from "./DecisionAnswer";
import { useDecisionKeys } from "../../shared/decisions/keys";
import { useProjectMembers } from "../../shared/projectConfiguration";
import { sessionHref } from "../sessions";

const DecisionAnswer = lazy(() => import("./DecisionAnswer"));
const link = "w-fit max-w-full rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";
const secondary = "text-small text-text-secondary";
const muted = "text-caption text-muted-foreground";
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
  const now = useMinuteNow(active);
  const todayKey = dayKeyOf(new Date(now));
  const saved = useBriefShelf(projectId, active).shelf?.today;
  const hash = useSyncExternalStore(onAddressChange, () => appHistory().location.hash, () => "");
  const inbox = /^#waiting(?:-|$)/.test(hash) && !hash.startsWith("#waiting-decision-");
  const [answeredRequests, setAnsweredRequests] = useState<Array<{ item: InlineDecision; answer: string }>>([]);
  // Requests the reader answered here: kept on the page while their answer is being sent, so one that leaves the list meanwhile (answered
  // first on the phone or in the Mac menu) shows 已经在别处答过了 instead of vanishing.
  const [touched, setTouched] = useState<ReadonlyMap<string, InlineDecision>>(new Map());
  const seenRequests = useRef<Set<string> | null>(null);
  const decisionList = useRef<HTMLDivElement>(null);
  useDecisionKeys(decisionList, active);
  // 看上下文: the agent that asked, through the member's display binding (a request carries no session yet; the service is to add it).
  const members = useProjectMembers(projectId, { enabled: active });
  const sessionOf = new Map(members.data?.status === "available" ? members.data.items.flatMap(member =>
    member.displayBinding?.kind === "session" ? [[member.actorId, member.displayBinding.id] as const] : []) : []);
  const work = useProjectQuery(projectId, ["today", "daily-work"], signal => readDailyWork(projectId, signal), { enabled: active, retry: false });
  const goals = useGoals(projectId, active);
  const milestones = useStageProjection(projectId, active);
  // Reread every 30 s, as the count beside 今天 does: an agent's question waits on the reader while its Turn is held.
  const decisions = useProjectQuery(projectId, inboxKeys.decisions(actorId), () => readDecisions(projectId), { enabled: active && !!actorId, retry: false, refetchInterval: 30_000 });
  const rows = work.data?.open ?? [];
  const workReadable = !!work.data && !work.isError;
  const waiting = new Set(rows.filter(row => !row.verified || row.wait || row.item.reader?.kind === "followed").map(row => row.item.taskId));
  const closed = new Set(work.data?.items.filter(item => item.taskState === "done" || item.taskState === "cancelled").map(item => item.taskId));
  const decisionReadDenied = decisions.error instanceof ApiError && [401, 403].includes(decisions.error.status);
  const requests = (decisionReadDenied ? [] : decisions.data?.items ?? []).filter(item => {
    if (!canDecide(item, principal, projectId)) return false;
    // An open request addressed to this reader has its own lifecycle, even when a linked Task is waiting or closed.
    if (item.kind === "decision_request") return true;
    if (decisions.isError) return false;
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
  const answeredById = new Map(answeredRequests.map(({ item, answer }) => [item.id, answer]));
  const openRequestIds = new Set(requests.map(item => item.id));
  const elsewhere = [...touched.values()].filter(item => !openRequestIds.has(item.id) && !answeredById.has(item.id) && decisions.data && !decisions.isFetching);
  const elsewhereIds = new Set(elsewhere.map(item => item.id));
  if (decisions.data && seenRequests.current === null) seenRequests.current = new Set(requests.map(item => item.id));
  const displayedRequests = [...requests, ...answeredRequests.filter(({ item }) => !openRequestIds.has(item.id)).map(({ item }) => item), ...elsewhere]
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const cards = [
    ...displayedRequests.map(item => {
      if (item.kind === "decision_request") return { request: item, id: item.id };
      const data = decisionText(item, questions[questionRequests.findIndex(question => question.id === item.id)]?.data);
      return { id: item.id, question: data.question || "具体问题未读回", facts: data.context ? [data.context] : [],
        why: todayActor(actorText(item.proposedBy)) ? `${todayActor(actorText(item.proposedBy))} 请你决定。` : "",
        to: decisionLink(projectId, item, actorId) ?? `${href(projectId, "overview")}#waiting-decision`,
        linkText: item.kind === "stage_proposal" ? "打开里程碑" : linkedTask(item) ? "打开任务" : item.kind === "role_proposal" ? "打开职责" : "打开待处理事项" };
    }),
    // A question an agent's Turn is waiting on: answered on that agent's page, where the answer card is (decisions-for-me `sessionQuestions`).
    ...(decisionReadDenied ? [] : decisions.data?.sessionQuestions ?? []).map(item => {
      const text = sessionQuestionText(item);
      return { request: undefined, id: `question:${item.id}`, question: text.title, facts: [text.choices],
        why: <><AskingAgent projectId={projectId} sessionId={item.sessionId} /> 在等你回答。</>,
        to: `/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${item.sessionId}`)}`, linkText: "去回答" };
    }),
    ...opinions.map(({ item }, index) => {
      const prompt = prompts[index]?.data;
      const fact = reportText(prompt?.context);
      return { request: undefined, id: item.taskId, question: reportText(prompt?.question) || "具体问题未读回",
        facts: fact ? [fact] : [], why: "",
        to: href(projectId, "task", item.taskId), linkText: "打开任务" };
    }),
  ];
  const complete = !!work.data?.complete && !work.isError;
  const observable = work.data?.items ?? [];
  const openIds = new Set(rows.map(row => row.item.taskId));
  const needed = observable.filter(item => openIds.has(item.taskId) ||
    inLastDay(item.timing?.createdAt ?? item.dates?.createdAt, now) ||
    returnedObservations(item).some(event => inLastDay(event.at, now)));
  const timings = new Map(rows.flatMap(({ item, timing }) => timing === undefined ? [] : [[item.taskId, timing] as const]));
  // Keyed by the Tasks it reads only: a reread (after a write) or a Task leaving the 24-hour window keeps the facts on screen until the new answer
  // comes, instead of blanking the figures and every source.
  const details = useProjectQuery(projectId, todayFactsKey(needed.map(item => item.taskId)),
    signal => readReportTaskFacts(projectId, needed, timings, signal), { enabled: active && !!work.data, ...todayFactsOptions });
  const { advance, later } = todayWorkGroups(rows, todayKey, now, details.data);
  const reportContext = { projectId, actorId, today: todayKey, now, facts: details.data };
  const reportMilestones = milestones.data ? todayMilestones(milestones.data, rows) : [];
  const goalsRead = goals.data?.items ?? [];
  const projectionDay = milestones.data?.today;
  const goal = milestones.data ? defaultJourneyGoal(goalsRead, milestones.data)
    : goals.data?.complete && goalsRead.length === 1 ? goalsRead[0] : undefined;
  const goalName = goal ? reportText(goalShort(goal.outcome)) || "目标尚未登记" : undefined;
  const deadline = goals.isPending || !goal && milestones.isPending ? "正在读取目标" : goals.isError || !goal && milestones.isError ? "目标暂未核对"
    : goal ? goalDigest(goal.outcome, projectionDay).deadline : goals.data?.complete ? "还没有目标" : "当前目标未读回";
  const longest = longestStall(observable, now);
  const goalMilestones = milestonesForGoal(reportMilestones, goal?.id);
  const { review, working } = goalGaps(goalMilestones);
  const unreadOpinion = rows.some(({ item, verified }) =>
    !verified && item.reader?.kind === "opinion" && item.reader.consumer === actorId);
  const decisionIncomplete = decisions.isError || work.isError || (!!work.data && !complete) || unreadOpinion ||
    prompts.some(prompt => prompt.isError) || questions.some(question => question.isError);
  const decisionLoading = decisions.isPending || work.isPending || prompts.some(prompt => prompt.isPending) || questions.some(question => question.isPending);
  // 待你回看: milestones waiting for the reader's look-back count in 要你决定 as their own group; each opens the goal page's look-back.
  const reviews = milestones.data && permissionText(principal, projectId, ["task"], true) === null
    ? reviewCards(reportMilestones, href(projectId, "journey"), goal?.id, id => reportText(goalShort(goalsRead.find(item => item.id === id)?.outcome ?? "")) || null) : [];
  const pendingDecisions = cards.filter(card => !card.request || !answeredById.has(card.id) && !elsewhereIds.has(card.id)).length + reviews.length;
  const decisionSummary = decisionLoading ? "正在核对要你决定的事" : decisionIncomplete ? (pendingDecisions && !decisions.isError ? `已确认 ${pendingDecisions} 件事要你决定` : "今天要你决定的事暂未核对完整")
    : pendingDecisions ? `今天有 ${pendingDecisions} 件事要你决定` : "今天没有要你决定的事";
  const lastDay = lastDayFacts(observable, rows, later, reportMilestones, now);
  const tasksPending = work.isPending || details.isPending && needed.length > 0;
  const tasksComplete = complete && !tasksPending && rows.every(row => row.verified) &&
    needed.every(item => details.data?.get(item.taskId)?.origin !== undefined || item.taskState !== "todo");
  const workSummary = tasksPending ? "正在核对今天的任务" : tasksComplete ? `今天要推进 ${advance.length} 项任务` : `已确认 ${advance.length} 项今天要推进的任务`;
  const milestoneSummary = milestones.isError ? "里程碑暂未读回" : milestones.isPending || work.isPending
    ? "正在核对里程碑" : goal ? `还差 ${review.length} 个里程碑等你回看、${working.length} 个${working.some(row => row.group === "other") ? "没做完" : "在做"}${otherGoalReviews(reviews.map(review => ({ ...review, goal: review.goal === null ? null : plainNames(review.goal) })))}` : "当前目标的里程碑未核出";
  const milestoneState = milestones.isError ? "里程碑暂未读回" : milestones.isPending ? "正在读取里程碑"
    : goal ? "当前目标还没有里程碑" : "当前目标的里程碑未核出";
  return <div data-today-report="" className={pageStack}>
    <LeaderRecipientAlertNotice projectId={projectId} />
    <p data-today-block="summary" className="m-0 max-w-[55rem] text-body leading-(--leading-body) text-foreground compact:text-date [overflow-wrap:anywhere]">
      {!decisionLoading && !decisionIncomplete && !pendingDecisions ? "今天 0 件待决定" : decisionSummary}，{workSummary}，{deadline}，{milestoneSummary}。
    </p>
    <SummaryTiles projectId={projectId} decisions={decisionLoading || decisionIncomplete ? null : pendingDecisions} rows={advance} lastDay={lastDay}
      goalId={goal?.id} goalName={goalName} deadline={deadline} milestones={goalMilestones} pending={tasksPending} milestoneState={milestoneState} />
    <section aria-labelledby="today-decisions" data-today-block="decisions" className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="today-decisions" title="J / K 上下移动，数字键直接答" className={cn(todayHeading, "scroll-mt-16")}>要你决定{(cards.length > 0 || reviews.length > 0) && !decisions.isError && <span className="font-normal" style={{ color: toneColor("waiting") }}> · {pendingDecisions}</span>}</h2>
      </div>
      {(cards.length > 0 || reviews.length > 0) && <div ref={decisionList} className="flex min-w-0 flex-col gap-3" data-decision-list="">{cards.map(card => {
        if (card.request) {
          const item = card.request;
          const session = sessionOf.get(item.proposedBy);
          return <Suspense key={item.id} fallback={<p className={cn(secondary, "my-2")} role="status">正在打开决定请求…</p>}>
            <DecisionAnswer context={context} item={item} place="today" targeted={hash === `#${decisionRequestAnchor(item.id)}`}
              answered={answeredById.get(item.id)} elsewhere={elsewhereIds.has(item.id)} readFailed={decisions.isError}
              fresh={!!seenRequests.current && !seenRequests.current.has(item.id)}
              contextHref={session ? sessionHref(projectId, `owned:${session}`) : null}
              busyReading={decisions.isFetching} onReread={() => void decisions.refetch()}
              onTouched={() => setTouched(previous => new Map(previous).set(item.id, item))}
              onAnswered={answer => setAnsweredRequests(previous => [...previous, { item, answer }])} />
          </Suspense>;
        }
        const { facts, advice } = splitAdvice(card.facts);
        // A question that is answered on its own page (a proposal, a task's question or opinion): a card that J / K reaches; Enter opens it.
        return <article key={card.id} data-daily-decision={card.id} data-decision-card="" tabIndex={-1}
          className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border bg-raised px-5 py-4 outline-none transition-[border-color,box-shadow] duration-(--duration-fast) focus-visible:border-primary focus-visible:shadow-[var(--focus-ring)] max-compact:px-4 [overflow-wrap:anywhere]"
          onKeyDown={event => { if (event.key === "Enter" && event.target === event.currentTarget) event.currentTarget.querySelector<HTMLAnchorElement>("a[data-decision-open]")?.click(); }}>
          <div className="flex min-w-0 flex-[999_1_30rem] flex-col gap-0.5">
            <h3 className="m-0 text-figure font-semibold text-foreground">{plainNames(card.question)}</h3>
            {facts.length > 0 && <div className="text-label text-text-secondary">{facts.map((fact, index) =>
              <p className="m-0 inline after:mx-1.5 after:text-muted-foreground after:content-['·'] last:after:hidden" key={index}>{plainNames(fact)}</p>)}</div>}
            {card.why && <span className="text-label text-text-secondary">{card.why}</span>}
          </div>
          {advice && <span data-daily-advice="" className="min-w-0 flex-[1_1_12.5rem] text-label" style={{ color: toneColor("waiting") }}>建议：{plainNames(advice)}</span>}
          <a data-decision-open="" className={cn(link, "inline-flex min-h-8 items-center gap-1 whitespace-nowrap text-small font-medium")} href={card.to}>{card.linkText}<Icon name="chevron-right" size={14} /></a>
        </article>;
      })}
      {reviews.length > 0 && <div role="group" aria-labelledby="today-reviews" data-today-reviews="" className="flex min-w-0 flex-col rounded-lg border border-border bg-raised px-5 pt-3 pb-1">
        <h3 id="today-reviews" className="m-0 flex items-center gap-2 text-label font-semibold" style={{ color: toneColor("waiting") }}>
          <Icon name="flag" size={14} />待你回看<span className="font-normal"> · {reviews.length}</span></h3>
        {reviewGroups(reviews).map((group, index) => <Fragment key={`${index}-${group.goal ?? ""}`}>
          {group.goal && <p className="m-0 border-t border-border pt-3 text-label text-text-secondary" data-today-review-goal="">属于目标「{plainNames(group.goal)}」 · {group.rows.length} 个</p>}
          {group.rows.map(review => <article key={review.id} data-today-review={review.id}
          className={cn("flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 border-t border-border py-3.5 [overflow-wrap:anywhere]", (index === 0 && group.rows[0] === review || group.goal && group.rows[0] === review) && "border-t-0")}>
          <div className="flex min-w-0 flex-[999_1_30rem] flex-col gap-0.5">
            <h4 className="m-0 text-figure font-medium text-foreground">「{plainNames(review.name)}」算达成了吗？</h4>
            {review.status && <p className="m-0 text-label text-text-secondary">{review.status}</p>}
            {review.why && <p className="m-0 text-label text-text-secondary">{review.why}</p>}
          </div>
          <a className={cn(link, "inline-flex min-h-8 items-center gap-1 whitespace-nowrap text-small font-medium")} href={review.to}
            aria-label={`记录「${plainNames(review.name)}」的回看`}>记录回看<Icon name="chevron-right" size={14} /></a>
        </article>)}</Fragment>)}
      </div>}</div>}
      {((!cards.length && !reviews.length) || decisionIncomplete) && <p className={cn(secondary, "m-0")} role={decisionLoading || decisionIncomplete ? "status" : undefined}>
        {cards.length ? "还有来源暂未核对完整。" : reviews.length ? (decisionIncomplete ? "除了待你回看，其他要你决定的事暂未核对完整。" : "") : `${decisionSummary}。`}
      </p>}
    </section>
    <AdvanceSection context={reportContext} rows={advance} later={later} complete={tasksComplete} pending={tasksPending} />
    <LastDaySection context={reportContext} lastDay={lastDay} complete={complete} milestoneComplete={!!milestones.data && !milestones.isError} />
    <MilestoneSection projectId={projectId} goalId={goal?.id} milestones={goalMilestones} goals={goalsRead} allMilestones={reportMilestones}
      today={projectionDay} loading={milestones.isPending} failed={milestones.isError} />
    <div className="flex flex-col gap-2">
      <nav aria-label="今天的其他入口" className={cn(muted, "flex flex-wrap items-center gap-x-3 gap-y-1")}>
        <a href={`${href(projectId, "overview")}#waiting`} className={link}>全部待处理</a>
        {saved && <a href={briefHref(projectId, saved.id)} className={link}>打开今天的存档简报</a>}
        <a href={href(projectId, "journey")} className={link}>目标与里程碑</a>
      </nav>
      {work.data && work.isError && <p className={cn(secondary, "m-0")} role="status">工作这次没有读到，上面是 {date(work.data.observedAt)} 读回的。</p>}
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

/** The agent whose Turn waits on a question, by its name alone (as the team rail says it); unread is said as unread. */
function AskingAgent({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  return <>{nameOnly("智能体", useSessionName(projectId, `owned:${sessionId}`))}</>;
}
