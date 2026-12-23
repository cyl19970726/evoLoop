// The middle of a task's reading column (the canvas drawing of 任务): 谁交给谁 as five cards (提出 → 安排 → 执行 → 验收 → 关闭后), and one panel of three rows —
// 为什么做, 怎么来的, 怎样算做成. Who is on each card comes from the records (the first revision, the assignment history, the delivery and its use, the
// acceptor the task names); the card the task is at comes from its reconciled phase. Nothing is marked that no record says.
import type { CSSProperties, ReactNode } from "react";
import { acceptanceLayout, sendsNothingBack, type TaskDetail, type TaskReaderState } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { cn, toneColor } from "@evoloop/ui";
import { waitingForReassignment } from "../../shared/taskGroups";
import { pageSubheading, pageLink, pageMuted, pagePanel, pageSection } from "../../shared/ui/pageBlocks";
import { RoleName, SessionName } from "../../shared/ui/RecordName";
import { TaskProse } from "./TaskProse";
import { BriefText, TaskActor } from "./TaskActor";
import { ReassignmentParty, TaskCurrentResponsibility } from "./TaskCurrentResponsibility";
import { TaskConditionList } from "./TaskConditionList";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { TaskSource, observationHref } from "./TaskBrief";
import { useRevisions } from "./TaskHistoryTab";
import { useAssignmentHistory } from "./taskAssignmentRead";
import { completionBoundaryFact } from "./acceptanceConventionPresentation";
import { latestDeliveryUse, latestTaskReview, unansweredDeliveryKind } from "./taskPagePresentation";
import { boundarySentence, whyParagraph, conditionReviewSummary, firstSentence, isWholeConditionReview, matchConditionResults, relayCurrent, relayMarks, relayMarkWords, relayNowWhat, relaySteps, returnCount, shortTime, wholeConditionReviewNote,
  type RelayMark } from "./taskReadingPresentation";

const uuid = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const prose = (text: string) => text.replace(uuid, "关联记录");

/** 关闭后下一步 as the text writes it: the line after that heading, or 未登记. */
export function afterClose(content: string) {
  const lines = content.replace(/(?:^`{3}[^\n]*\n)[\s\S]*?^`{3}\s*$/gm, "").split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const match = /^\s*(?:#{1,6}\s+|[-*+]\s+)?(?:\*\*|__)?关闭后下一步(?:\*\*|__)?\s*[:：]?\s*(?:\*\*)?(.*)$/.exec(line);
    if (match) return prose(match[1]?.trim() || lines.slice(i + 1).find(s => s.trim())?.trim() || "未登记");
  }
  return "未登记";
}

const acceptanceWays: Record<string, string> = { independent_agent: "独立验收者试用这一轮交付", human_required: "指定使用者本人验收" };

// The card the task is at is washed in amber (the 现在卡在谁手里 block above it), done cards sit on the panel colour, the ones not reached on the page's.
const cardLook: Record<RelayMark, string> = {
  done: "border-border bg-raised", now: "tone-wash", todo: "border-border bg-background", unread: "border-border bg-background", cancelled: "border-border bg-background",
};
const markLook: Record<RelayMark, string> = { done: "text-muted-foreground", now: "tone-ink", todo: "text-muted-foreground", unread: "text-muted-foreground", cancelled: "text-muted-foreground" };

/** 谁交给谁: five cards in a row; on a narrow screen the row scrolls sideways rather than squeezing the cards. */
export function TaskRelay({ projectId, detail, leader, actorId, reader }: {
  projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; actorId: string; reader?: TaskReaderState | null;
}) {
  const task = detail.task;
  const history = useRevisions(projectId, task.id, task.version);
  const assignments = useAssignmentHistory(projectId, task.id);
  const first = history.data?.find(row => row.revision.version === 1)?.revision ?? (detail.revision.version === 1 ? detail.revision : null);
  const dispatch = assignments.data?.items.filter(row => row.state === "assigned" && row.taskId === task.id && row.projectId === projectId).sort((a, b) => b.version - a.version)[0];
  const closure = task.state === "done" ? detail.closures?.at(-1) : null;
  const delivery = closure?.deliveryId ? detail.deliveries?.find(item => item.id === closure.deliveryId)
    : [...(detail.deliveries ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const use = delivery && [...(detail.observations ?? [])].filter(item => item.deliveryId === delivery.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const holder = leader?.assignment;
  const reassignment = leader && waitingForReassignment(leader) ? leader : null;
  const phase = leader?.phase ?? null;
  const current = relayCurrent({ state: task.state, phase, reader: reader?.kind === "followed" ? "followed" : reader?.kind === "acceptance" ? "acceptance" : reader ? "other" : null });
  const marks = relayMarks(current, task.state);
  const returns = returnCount(detail.observations ?? []);
  const reading = (pending: boolean, failed: boolean) => pending ? "读取中…" : failed ? "暂不可读" : "未登记";
  const acceptor = use?.observer || detail.proposal?.consumer || leader?.delivery?.consumer;
  const who: ReactNode[] = [
    first ? <TaskActor projectId={projectId} actor={first.actorId} me={actorId} /> : reading(history.isPending, history.isError),
    reassignment ? <ReassignmentParty projectId={projectId} leader={reassignment} /> : dispatch ? <TaskActor projectId={projectId} actor={dispatch.actorId} me={actorId} /> : phase === "unassigned" ? "还没人安排" : reading(assignments.isPending, assignments.isError),
    // The agent holding it names the executor best; a delivery's signer only when no one holds it now.
    reassignment ? "这一版还没派" : holder && holder.state !== "released" ? <SessionName projectId={projectId} sessionKey={`${holder.targetKind}:${holder.targetId}`} />
      : delivery?.submittedByActorId ? <TaskActor projectId={projectId} actor={delivery.submittedByActorId} me={actorId} fallback="提交者" /> : "还没有人承接",
    acceptor ? <TaskActor projectId={projectId} actor={acceptor} me={actorId} fallback="指定验收者" /> : "没有指定验收者",
    reader?.kind === "followed" ? <RoleName projectId={projectId} roleId={reader.nextTask.owner} /> : "按正文的安排",
  ];
  const deliveries = detail.deliveries?.length ?? 0;
  const what = (index: number): ReactNode => {
    const step = relaySteps[index]!, mark = marks[index]!;
    if (mark === "cancelled") return "任务取消后不再进行";
    if (mark === "now" && reassignment && step === "安排") return "重新安排人接手";
    if (mark === "now") return reader?.kind === "followed" ? <>跟进<BriefText projectId={projectId} text={prose(reader.nextTask.title)} /></> : relayNowWhat(step, phase);
    switch (step) {
      case "提出": return "登记了这项任务";
      case "安排": return mark === "done" ? dispatch ? "派人承接" : "安排了承接" : "安排人接手";
      case "执行": return mark === "done" ? deliveries ? `交了 ${deliveries} 次成果` : "没有交付" : "做完并交付";
      case "验收": return mark === "done" ? use ? use.result === "used" ? "验收通过" : "验收没通过" : closure ? "关闭时记录已满足" : "没有验收记录"
        : acceptanceWays[detail.proposal?.acceptanceMode ?? ""] ?? "按登记的条件验收";
      case "关闭后": return <span className="line-clamp-3" title={afterClose(task.content)}><BriefText projectId={projectId} text={afterClose(task.content)} /></span>;
    }
  };
  const when = (index: number): string | null => {
    if (marks[index] !== "done") return null;
    const at = [first?.createdAt, dispatch?.updatedAt, delivery?.createdAt, use?.createdAt ?? closure?.createdAt][index];
    return at ? shortTime(at) : null;
  };
  return <section aria-labelledby="task-relay-heading" className={pageSection} data-task-relay={current ?? "none"}>
    <h2 id="task-relay-heading" className={pageSubheading}>谁交给谁</h2>
    {/* The row scrolls sideways on a narrow screen: the scrolling box takes the keyboard focus so the arrow keys can move it. */}
    <div className="min-w-0 overflow-x-auto rounded-md outline-none focus-visible:shadow-[var(--focus-ring)]" tabIndex={0} role="region" aria-labelledby="task-relay-heading" data-relay-scroll="">
      <ol aria-label="任务接力" className="m-0 flex min-w-160 list-none gap-1.5 p-0" style={{ "--tone": toneColor("waiting") } as CSSProperties}>
        {relaySteps.map((step, index) => {
          const mark = marks[index]!;
          const time = when(index);
          return <li key={step} title={step} aria-current={mark === "now" ? "step" : undefined} data-relay-step={step} data-relay-mark={mark}
            className={cn("relative flex min-w-0 flex-1 basis-0 flex-col gap-0.5 rounded-md border px-3 py-2.5 [overflow-wrap:anywhere]", cardLook[mark])}>
            <span className="sr-only">{step}：</span>
            <span className={cn("text-caption font-medium", markLook[mark])} data-relay-mark-text="">{relayMarkWords[mark]}{mark === "now" && step === "执行" && phase === "rework" && returns > 0 ? ` · 第 ${returns} 次返工` : ""}{time ? ` · ${time}` : ""}</span>
            <span className="text-label font-medium text-foreground">{who[index]}</span>
            <span className="text-caption text-text-secondary">{what(index)}</span>
          </li>;
        })}
      </ol>
    </div>
  </section>;
}

/** One row of the panel: a fixed 92px heading column on a wide screen, the heading above its text on a phone. */
function Row({ title, children, ...data }: { title: string; children: ReactNode; [key: `data-${string}`]: string }) {
  return <div className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 border-t border-border py-3.5 first:border-t-0" {...data}>
    <h2 className="m-0 flex-none basis-23 text-label font-semibold text-muted-foreground">{title}</h2>
    <div className="min-w-0 flex-1 basis-105 text-small leading-(--leading-body) text-foreground">{children}</div>
  </div>;
}

/** The overall observation and the per-condition review are separate recorded facts. */
function Conditions({ projectId, detail, leader, actorId, resultsFirst = false }: { projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; actorId: string; resultsFirst?: boolean }) {
  const observations = detail.observations ?? [];
  const { delivery, use: currentUse, count } = latestDeliveryUse(detail.deliveries ?? [], observations);
  const use = latestTaskReview(observations);
  const review = use?.conditionReview;
  const whole = !!use && isWholeConditionReview(use);
  const { items, before, after } = acceptanceLayout(detail.task.acceptance);
  const { current, history } = matchConditionResults(items, whole ? [] : review?.results);
  const actors = detail.proposal?.consumer ? [detail.proposal.consumer] : [];
  const closed = detail.task.state === "done" || detail.task.state === "cancelled";
  const way = acceptanceWays[detail.proposal?.acceptanceMode ?? ""] ?? "按登记的条件验收";
  const canClose = detail.task.state === "in_progress" && delivery?.taskRevisionId === detail.task.currentRevisionId &&
    delivery.technicalResult === "passed" && currentUse?.result === "used" && use?.id === currentUse.id &&
    (!detail.proposal?.consumer || currentUse.observer === detail.proposal.consumer);
  const boundary = closed ? null : boundarySentence(completionBoundaryFact(detail.proposal?.completionBoundary, detail.completion), canClose);
  const read = use ? observationHref(projectId, detail.task.id, use) : null;
  const reason = use ? firstSentence(use.reason || use.evidence) : "";
  // A delivery whose technical check failed never entered acceptance: nobody is owed an acceptance, the author owes a new delivery. Say who, as 今天 and the task list do.
  const checkFailed = !!delivery && unansweredDeliveryKind(delivery, currentUse) === "check-failed";
  const unanswered = (n: number): ReactNode => checkFailed
    ? closed ? `第 ${n} 次交付技术检查没通过，没有验收记录。`
      : <>第 {n} 次交付技术检查没通过，没进验收，{leader ? <TaskCurrentResponsibility projectId={projectId} leader={leader} me={actorId} /> : "等作者返工并重新交付"}。</>
    : closed ? `第 ${n} 次交付没有验收记录。` : `第 ${n} 次交付在等验收。`;
  const verdict = !use ? !delivery ? "还没有交付，也还没有验收。" : unanswered(count)
      : use.result === "used" ? <>上次验收通过（<TaskActor projectId={projectId} actor={use.observer} fallback="验收者" /> {shortTime(use.createdAt)}）</>
        : <>{use.result === "failed" ? "上次验收没通过" : "上次未使用这份交付"}{reason ? <>：<TaskProse projectId={projectId} text={use.reason || use.evidence} sentence /></> : ""}</>;
  const summary = review && !whole ? conditionReviewSummary(current) : items.length ? `${items.length} 条` : "";
  const identity = `task-acceptance-${detail.revision.id}`;
  const note = (source: string, position: string) => source && <MarkdownBody source={source} identity={`${identity}-${position}`}
    projectId={projectId} topHeading={3} refLinks readableIds className="border-l border-border pl-2 text-caption text-muted-foreground [&>div>p]:my-0" />;
  return <div className="flex min-w-0 flex-col gap-2" data-task-acceptance="">
    {!review && <p className={cn(pageMuted, "m-0")} data-condition-summary="">{summary ? `${summary} · ` : ""}{way}</p>}
    <p className="m-0 text-label text-foreground" data-condition-verdict={use?.result ?? (checkFailed ? "check-failed" : delivery ? "waiting" : "none")}>{verdict}
      {review && summary && <span className="text-text-secondary" data-condition-summary=""> · {summary}</span>}
      {!closed && (use?.result === "failed" || use?.result === "notUsed") && (!delivery || use.deliveryId === delivery.id) &&
        <span className="text-text-secondary">。{sendsNothingBack(use, detail.proposal?.flowName) ? "还不能关闭，没核的几条等证据齐了由验收者重新登记。" : "还不能关闭，等返工后重新交付。"}</span>}
      {read && <> <a className={pageLink} href={read.href}>{read.words}</a></>}
      {delivery && use && !currentUse && <span className="block text-text-secondary" data-condition-unanswered={checkFailed ? "check-failed" : "waiting"}>
        {unanswered(count)}
      </span>}
      {boundary && <span className="block text-text-secondary" data-condition-boundary="">{boundary}</span>}</p>
    {whole ? <p className={cn(pageMuted, "m-0")}>{wholeConditionReviewNote}</p>
      : use && !review && <p className={cn(pageMuted, "m-0")}>这次验收没有逐条记录</p>}
    {note(before, "before")}
    {items.length > 0 && <TaskConditionList projectId={projectId} identity={identity}
      conditions={items} results={current} actors={actors} statusFirst={resultsFirst} />}
    {note(after, "after")}
    {history.length > 0 && <details className="text-label text-text-secondary" data-condition-history="">
      <summary className="w-fit cursor-pointer font-medium">按上一版核的</summary>
      <TaskConditionList projectId={projectId} identity={`task-acceptance-history-${review?.taskRevisionId}`}
        conditions={history.map(item => item.condition)} results={history} recordedNumbers actors={actors} />
    </details>}
  </div>;
}

/** Show recorded results before the relay and task background, where the reader first opens the task. */
export function TaskAcceptance({ projectId, detail, leader, actorId }: { projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; actorId: string }) {
  return <section aria-label="怎样算做成" className={cn(pagePanel, "px-5 py-1.5")}>
    <Row title="怎样算做成"><Conditions projectId={projectId} detail={detail} leader={leader} actorId={actorId} resultsFirst /></Row>
  </section>;
}

export function TaskReasons({ projectId, detail, leader, actorId, includeAcceptance }: {
  projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; actorId: string; includeAcceptance: boolean;
}) {
  return <section aria-label={includeAcceptance ? "为什么做、怎么来的、怎样算做成" : "为什么做、怎么来的"} data-task-intro="" className={cn(pagePanel, "px-5 py-1.5 compact:px-5")}>
    <Row title="为什么做" data-task-why=""><p className="m-0 whitespace-pre-line [overflow-wrap:anywhere]"><TaskProse projectId={projectId} text={whyParagraph(detail.task.content)} /></p></Row>
    <Row title="怎么来的" data-task-origin=""><p className="m-0 [overflow-wrap:anywhere]"><TaskSource projectId={projectId} detail={detail} me={actorId} rework={leader?.phase === "rework"} /></p></Row>
    {includeAcceptance && <Row title="怎样算做成"><Conditions projectId={projectId} detail={detail} leader={leader} actorId={actorId} /></Row>}
  </section>;
}

