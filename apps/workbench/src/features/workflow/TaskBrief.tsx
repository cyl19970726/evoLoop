// The top of a task's reading column (the canvas drawing of 任务): the amber 现在卡在谁手里 block — the one responsibility sentence 今天 and the task list
// also say (TaskCurrentResponsibility), the step before it, and, when nothing is moving, why (the right column's 谁在做 judgment) — and the source and
// reason lines of the panel under it. Each sentence comes from a record the page read; what is not read is said as such.
import type { CSSProperties, ReactNode } from "react";
import type { TaskDetail, TaskReaderState } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { cn, toneColor } from "@evoloop/ui";
import { api } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { taskObservationHref, taskSectionHref } from "../../shared/taskNavigation";
import { firstRevisionAuthor } from "../../shared/taskFacts";
import { originKind, useHumanCheck } from "../../shared/taskSource";
import { OriginChip } from "../../shared/ui/OriginChip";
import { pageLink } from "../../shared/ui/pageBlocks";
import { date, href } from "../../shared/ui/shared";
import { scheduleRevisions, scheduleRuleLabel, timingHref } from "../../shared/scheduleSource";
import { personalWork } from "./taskExperience";
import { TaskProse } from "./TaskProse";
import { TaskActor } from "./TaskActor";
import { useTaskWho, stillReason } from "./TaskAgentBlock";
import { closedTaskLine, TaskCurrentResponsibility } from "./TaskCurrentResponsibility";
import { useRevisions } from "./TaskHistoryTab";
import { AgentNameText } from "./TaskProgressParts";
import { useAssignmentHistory } from "./taskAssignmentRead";
import { useTaskTiming } from "./TaskScheduleSection";
import type { ReadState } from "./taskFactsPresentation";
import { assignmentKey } from "./taskFactsPresentation";
import { latestDeliveryUse, progressEvents } from "./taskPagePresentation";
import { firstSentence, shortTime } from "./taskReadingPresentation";
import { whoReasonText } from "./taskSidePresentation";
import { formatScheduled } from "./taskTimingPresentation";

const link = pageLink;

/** The paragraph the text gives as its reason: a “为什么做” paragraph, else the first paragraph that is more than a title line. */
export function whyParagraph(content: string) {
  const paragraphs = content.trim().split(/\n\s*\n/).map(item => item.replace(/^#{1,6}\s+[^\n]*(?:\n|$)/, "").trim()).filter(Boolean);
  const titleLine = (item: string) => !item.includes("\n") && (/^(?:\*\*|__).+(?:\*\*|__)$/.test(item) || item.length < 40 && !/[。！？]/u.test(item));
  // A paragraph that starts from the person the work is for (使用者…, 你…) says why before one that records a decision or a sample.
  const why = paragraphs.find(item => /^(?:\*\*)?为什么做/.test(item)) ?? paragraphs.find(item => /^(?:使用者|你)/u.test(item))
    ?? paragraphs.find(item => !titleLine(item)) ?? paragraphs[0];
  return why?.replace(/^(?:\*\*)?为什么做[。:：]?\s*(?:\*\*)?\s*/, "") || "正文没有写明缘由";
}

/** An acceptance report the use names (a fixed document revision of this project), else null. */
export function reportHref(projectId: string, evidence: string) {
  const path = evidence.match(/\/p\/([\da-f-]+)\/documents\/([\da-f-]+)\?revision=([\da-f-]+)/i);
  return path?.[1] === projectId && [path[2], path[3]].every(value => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value ?? ""))
    ? href(projectId, "document", path[2]!, path[3]!) : null;
}

/** Where to read a use: its report when it names one, else the use in 交付与使用. */
export function observationHref(projectId: string, taskId: string, use: { id: string; evidence: string }) {
  const report = reportHref(projectId, use.evidence);
  return { href: report ?? taskObservationHref(taskSectionHref(projectId, taskId), use.id), words: report ? "看验收报告" : "看验收记录" };
}

const chip = "mr-1.5 align-baseline";

/** 怎么来的: a chip for the kind (the rule 今天 uses, shared/taskSource.ts), then the schedule or the registration it came from. */
export function TaskSource({ projectId, detail, me, rework }: { projectId: string; detail: TaskDetail; me: string; rework: boolean }) {
  const taskId = detail.task.id;
  const origin = useProjectQuery(projectId, ["tasks", "origin", taskId], () => api().taskOrigin(projectId, taskId));
  const schedule = origin.data?.scheduleId ? origin.data : null;
  const rules = useProjectQuery(projectId, ["schedules", schedule?.scheduleId, "revisions"], () =>
    scheduleRevisions("", projectId, schedule!.scheduleId), { enabled: !!schedule });
  const revision = Array.isArray(rules.data) ? rules.data.find(item => item.id === schedule?.scheduleRevisionId) : null;
  const timing = useTaskTiming(projectId, taskId);
  const history = useRevisions(projectId, taskId, detail.task.version);
  // Who registered it, as 今天 and the task list read it (shared/taskFacts): not known until the revisions are back, and not known when they fail.
  const author = firstRevisionAuthor(detail, history.data);
  const isHuman = useHumanCheck(projectId);
  const { use } = latestDeliveryUse(detail.deliveries ?? [], detail.observations ?? []);
  const returned = rework && (use?.result === "failed" || use?.result === "notUsed") ? use : null;
  // Until the schedule and timing reads answer, the kind is not known: 今天 says the same (来源未读回).
  const settled = origin.data !== undefined || origin.isError;
  const kind = !settled || timing.isPending ? "unread" : originKind({ detail, origin: schedule, timing: timing.data, author }, isHuman);
  const chips = <>{returned && <OriginChip kind="returned" className={chip} />}<OriginChip kind={kind} className={chip} /></>;
  if (schedule) return <>{chips}<a className={link} href={`${href(projectId, "schedules")}?schedule=${encodeURIComponent(schedule.scheduleId)}`}>{schedule.scheduleName || "查看日程"}</a>
    {revision && <> · {scheduleRuleLabel(revision.rule, revision.timezone)}</>} · 本次 {date(schedule.plannedAtUtc)}</>;
  if (timing.data?.executeAtUtc) return <>{chips}<a className={link} href={timingHref(projectId, timing.data.rootTaskId)}>定时任务</a>
    {" · "}{timing.data.repeat === "daily" ? "每日重复" : "仅本次"} · 本次 {formatScheduled(timing.data.executeAtUtc, timing.data.timezone)}
    {timing.data.previousTaskId && <> · <a className={link} href={taskSectionHref(projectId, timing.data.previousTaskId)}>系列的上一份</a></>}</>;
  const evidence = firstSentence(detail.proposal?.evidence);
  return <>{chips}{returned && <>本轮来自<a className={link} href={observationHref(projectId, taskId, returned).href}>{shortTime(returned.createdAt)} 的验收退回</a>。原登记依据：</>}
    {origin.isError || timing.isError ? "定时来源暂不可读。" : ""}{evidence ? <><TaskProse projectId={projectId} text={detail.proposal!.evidence} sentence />。</> : "登记时没有写来源。"}
    {" "}<span className="text-muted-foreground">（{author ? <><TaskActor projectId={projectId} actor={author} me={me} fallback="登记成员（名称未登记）" />登记</> : history.isPending ? "正在读取登记者…" : "登记者未读到"}）</span></>;
}

/** 上一步: the last thing on record — the latest of the task's revisions, assignments, deliveries, uses and closure — with its time. */
function LastStep({ projectId, detail, me, phase }: { projectId: string; detail: TaskDetail; me: string; phase: LeaderWorkTask["phase"] | null }) {
  const task = detail.task;
  const revisions = useRevisions(projectId, task.id, task.version);
  const assignments = useAssignmentHistory(projectId, task.id);
  const events = progressEvents({
    revisions: revisions.data?.map(row => row.revision) ?? null, assignments: assignments.data?.items ?? null,
    deliveries: detail.deliveries ?? [], observations: detail.observations ?? [], closures: detail.closures ?? [], agentKey: assignmentKey,
  });
  // While a returned round is being reworked, the return is the step that put it there: its reason and report stay in view until the next delivery.
  const returned = phase === "rework" ? latestDeliveryUse(detail.deliveries ?? [], detail.observations ?? []).use : null;
  const last = returned && returned.result !== "used" ? events.find(event => event.key === `observation:${returned.id}`) ?? events.at(-1) : events.at(-1);
  if (!last) return revisions.isPending || assignments.isPending ? <p className="m-0 text-label text-text-secondary" role="status">正在读取上一步…</p> : null;
  const who = last.who.kind === "agent" ? <AgentNameText projectId={projectId} agentKey={last.who.key} /> : <TaskActor projectId={projectId} actor={last.who.actorId} me={me} fallback="项目成员" />;
  const when = shortTime(last.at);
  const use = last.key.startsWith("observation:") ? detail.observations?.find(item => `observation:${item.id}` === last.key) : undefined;
  if (use) {
    const read = observationHref(projectId, task.id, use);
    const reason = firstSentence(use.reason || use.evidence);
    return <p className="m-0 text-label text-foreground [overflow-wrap:anywhere]" data-task-last-step="observation">
      上一步：{who} {when} {use.result === "used" ? "验收通过" : use.result === "failed" ? "验收没通过" : "看过，没有采用"}。
      {use.result !== "used" && reason && <>原因：<TaskProse projectId={projectId} text={use.reason || use.evidence} sentence />。</>}
      <a className="tone-ink font-medium hover:underline" href={read.href}>{read.words}</a></p>;
  }
  return <p className="m-0 text-label text-foreground [overflow-wrap:anywhere]" data-task-last-step={last.key.split(":")[0]}>
    上一步：{who} {when} {last.text}{last.object && <> <AgentNameText projectId={projectId} agentKey={last.object.key} /></>}。</p>;
}

/** 它现在没在动: the right column's judgment of whether the holder is moving, said here only when it stands still for a reason the reader must know. */
function StillLine({ projectId, detail, leader, state }: { projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; state: ReadState }) {
  const who = useTaskWho(projectId, detail.task, { state, value: state === "ready" ? leader : null });
  if (who.assignmentState !== "ready" || !stillReason(who.reason)) return null;
  // The same sentence as 谁在做 says under the agent's name, with “它” in front: the block has no name above it.
  const said = who.reason.kind === "unrecorded" ? "原因没有记录。" : whoReasonText(who.reason).replace(/^(?:没在动|现在停着)：/u, "");
  return <p className="m-0 text-label text-destructive" data-task-still={who.reason.kind}>它现在没在动：{said}</p>;
}

/**
 * 现在卡在谁手里 (the canvas drawing's amber block): the responsibility sentence, the step before it and, when the holder stands still, why. A closed
 * task gets a calm block with how it ended instead.
 */
export function TaskBrief({ projectId, detail, leader, state, reader, me, extra }: { projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null;
  state: ReadState; reader?: TaskReaderState | null | undefined; me: string; extra?: ReactNode }) {
  // A separate loading row below the opinion collapses the bottom scroll range as the read settles.
  const pending = (state === "loading" || state === "checking") && <span role="status">
    {state === "checking" ? "任务或工作安排已在读取期间变化，正在重新核对…" : "正在核对本任务当前的进展与具体责任…"}
  </span>;
  const terminal = detail.task.state === "done" || detail.task.state === "cancelled";
  if (terminal) {
    const closure = detail.task.state === "done" ? [...(detail.closures ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1) : undefined;
    return <section data-task-brief="closed" aria-label="这项任务已关闭" className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-raised px-5 py-4 [overflow-wrap:anywhere]">
      <span className="text-caption font-medium text-muted-foreground">这项任务已关闭</span>
      <p className="m-0 text-heading font-semibold leading-(--leading-tight)">{closedTaskLine(detail.task.state as "done" | "cancelled", leader?.timing)}</p>
      {closure ? <p className="m-0 text-label text-text-secondary" data-task-closure="">
        <TaskActor projectId={projectId} actor={closure.actorId} me={me} />{shortTime(closure.createdAt)} 关闭：{closure.deliveryId ? "记录验收已满足" : "凭决定关闭，没有交付"}
        {firstSentence(closure.reason) && <>。结论：<TaskProse projectId={projectId} text={closure.reason} sentence /></>}。</p>
        : detail.task.state === "cancelled" ? <p className="m-0 text-label text-text-secondary">任务取消于 {shortTime(detail.revision.createdAt)}。原因见“任务正文全文、停止条件和排查信息”里的历史。</p>
          : <p className="m-0 text-label text-text-secondary">没有读到关闭记录。</p>}
      {pending && <span className="text-caption text-muted-foreground">{pending}</span>}
      {extra}
    </section>;
  }
  return <section data-task-brief="open" aria-label="现在卡在谁手里" style={{ "--tone": toneColor("waiting") } as CSSProperties}
    className="tone-wash flex min-w-0 flex-col gap-1.5 rounded-lg border px-5 py-4 [overflow-wrap:anywhere]">
    <span className="tone-ink text-caption font-medium">现在卡在谁手里</span>
    <p className={cn("m-0 text-heading font-semibold leading-(--leading-tight)", state !== "ready" && "text-text-secondary")}>
      {state !== "ready" ? state === "failed" ? "当前工作安排暂不可读" : pending : !leader ? "当前工作安排未登记"
        : <TaskCurrentResponsibility projectId={projectId} leader={leader} reader={reader} me={me} />}</p>
    {personalWork(leader) || leader?.personalHandoff?.reviewBy ? <p className="m-0 text-label text-text-secondary" data-task-last-step="personal">
      {leader?.plan?.dueAt ? <>任务截止于 {date(leader.plan.dueAt)}</> : "未约定任务截止时间"}
    </p> : <><LastStep projectId={projectId} detail={detail} me={me} phase={leader?.phase ?? null} />
    <StillLine projectId={projectId} detail={detail} leader={leader} state={state} /></>}
    {extra}
  </section>;
}
