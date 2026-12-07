import type { TaskDetail, TaskReaderState } from "@evoloop/contracts";
import type { LeaderWorkPhase, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { api } from "../../shared/api";
import { BriefText, TaskActor, SessionLabel } from "./TaskActor";
import { useProjectQuery } from "../../shared/query";
import { taskSectionHref } from "../../shared/taskNavigation";
import { timingDuration } from "../../shared/taskTiming";
import { RoleName, ResponsibleName } from "../../shared/ui/RecordName";
import { date, href } from "../../shared/ui/shared";
import { scheduleRevisions, scheduleRuleLabel, timingHref } from "../../shared/scheduleSource";
import { useRevisions } from "./TaskHistoryTab";
import { useTaskTiming } from "./TaskScheduleSection";
import type { ReadState } from "./taskFactsPresentation";
import { latestDeliveryUse } from "./taskPagePresentation";
import { formatScheduled } from "./taskTimingPresentation";

const link = "text-primary hover:underline";
function firstSentence(text?: string | null) {
  return text?.trim().split(/(?<=[。！？])|(?<=[.!?])\s+|\r?\n/u, 1)[0] ?? "";
}

export function whyParagraph(content: string) {
  const paragraphs = content.trim().split(/\n\s*\n/).map(item => item.replace(/^#{1,6}\s+[^\n]*(?:\n|$)/, "").trim()).filter(Boolean);
  const why = paragraphs.find(item => /^(?:\*\*)?为什么做/.test(item)) ?? paragraphs[0];
  return why?.replace(/^(?:\*\*)?为什么做[。:：]?\s*(?:\*\*)?\s*/, "").replace(/\*\*|__/g, "") || "正文没有写明缘由";
}

export function TaskSource({ projectId, detail, me, rework }: { projectId: string; detail: TaskDetail; me: string; rework: boolean }) {
  const taskId = detail.task.id;
  const origin = useProjectQuery(projectId, ["tasks", "origin", taskId], () => api().taskOrigin(projectId, taskId));
  const schedule = origin.data?.scheduleId ? origin.data : null;
  const rules = useProjectQuery(projectId, ["schedules", schedule?.scheduleId, "revisions"], () =>
    scheduleRevisions("", projectId, schedule!.scheduleId), { enabled: !!schedule });
  const revision = Array.isArray(rules.data) ? rules.data.find(item => item.id === schedule?.scheduleRevisionId) : null;
  const timing = useTaskTiming(projectId, taskId);
  const history = useRevisions(projectId, taskId, detail.task.version);
  const author = history.data?.find(item => item.revision.version === 1)?.revision.actorId ?? (detail.revision.version === 1 ? detail.revision.actorId : null);
  if (schedule) return <>定时到点 · <a className={link} href={`${href(projectId, "schedules")}?schedule=${encodeURIComponent(schedule.scheduleId)}`}>{schedule.scheduleName || "查看日程"}</a>
    {revision && <> · {scheduleRuleLabel(revision.rule, revision.timezone)}</>} · 本次 {date(schedule.plannedAtUtc)}</>;
  if (timing.data?.executeAtUtc) return <><a className={link} href={timingHref(projectId, timing.data.rootTaskId)}>定时任务</a>
    {" · "}{timing.data.repeat === "daily" ? "每日重复" : "仅本次"} · 本次 {formatScheduled(timing.data.executeAtUtc, timing.data.timezone)}
    {timing.data.previousTaskId && <> · <a className={link} href={taskSectionHref(projectId, timing.data.previousTaskId)}>系列的上一份</a></>}</>;
  const { use } = latestDeliveryUse(detail.deliveries ?? [], detail.observations ?? []);
  const returned = rework && (use?.result === "failed" || use?.result === "notUsed") ? use : null;
  const evidence = firstSentence(detail.proposal?.evidence);
  return <>{returned && <>本轮来自<a className={link} href={taskSectionHref(projectId, taskId, {tab: "delivery"}) + "&observation=" + encodeURIComponent(returned.id)}>{date(returned.createdAt)} 的验收退回</a>。原登记依据：</>}{origin.isError || timing.isError ? "定时来源暂不可读。" : ""}<BriefText projectId={projectId} text={evidence || "登记时没有写来源。"} />
    {" · "}{author ? <><TaskActor projectId={projectId} actor={author} me={me} fallback="登记成员（名称未登记）" />登记</> : history.isPending ? "正在读取登记者…" : "登记者未读到"}</>;
}

const actions: Record<LeaderWorkPhase, string> = {
  rework: "返工并重新交付", unassigned: "安排人接手", awaiting_assignment: "确认接手", ready: "开始执行", running: "完成本次工作",
  awaiting_delivery: "交出成果", awaiting_acceptance: "验收本次成果", awaiting_close: "关闭任务", awaiting_release: "发布成果",
  awaiting_prerequisite: "完成前置任务", blocked: "处理阻碍", unknown: "核对进展", closed: "关闭任务", cancelled: "取消任务",
};

function CurrentAction({ projectId, leader, reader, me }: { projectId: string; leader: LeaderWorkTask; reader?: TaskReaderState | null | undefined; me: string }) {
  if (reader?.kind === "opinion" || reader?.kind === "acceptance") return <>等<TaskActor projectId={projectId} actor={reader.consumer} me={me} fallback="指定使用者" />{reader.kind === "opinion" ? "给意见" : "验收这份成果"}</>;
  if (reader?.kind === "followed") return <>后续任务<a className={link} href={taskSectionHref(projectId, reader.nextTask.id)}>{reader.nextTask.title}</a>，{reader.nextTask.state === "done" ? "回看已完成" : reader.nextTask.state === "cancelled" ? "已取消，等负责方跟进" : <>等<RoleName projectId={projectId} roleId={reader.nextTask.owner} />跟进</>}</>;
  const action = leader.phase === "rework" ? actions.rework : reader?.kind === "answered" ? "处理已收到的意见" : reader?.kind === "missing-question" ? "补充要决定的问题"
    : reader?.kind === "waiting-precondition" ? "准备验收条件" : reader?.kind === "waiting-delivery" ? "交出本次成果" : actions[leader.phase] ?? "核对进展";
  if (leader.phase === "unassigned" && action === actions.unassigned && leader.sessionLine) {
    const { sessionId, state } = leader.sessionLine;
    const session = <SessionLabel projectId={projectId} id={`owned:${sessionId}`} />;
    if (state === "suspended") return <>{session}的队伍已暂停，等恢复后接手</>;
    if (state === "starting") return <>已轮到{session}，等确认接手</>;
    return <>已排队，等{session}按顺序接手</>;
  }
  const held = leader.assignment;
  const party = leader.phase === "rework" && held && held.state !== "released" && held.taskRevisionId === leader.currentRevisionId ? <SessionLabel projectId={projectId} id={`${held.targetKind}:${held.targetId}`} />
    : leader.responsible.kind === "role" && leader.responsible.id ? <RoleName projectId={projectId} roleId={leader.responsible.id} />
    : leader.responsible.kind === "consumer" ? <TaskActor projectId={projectId} actor={leader.responsible.id} me={me} fallback="指定验收者" />
    : <ResponsibleName projectId={projectId} item={leader} />;
  return <>{leader.phase === "unassigned" && "还没人接，"}等{party}{action}</>;
}

function reportHref(projectId: string, evidence: string) {
  const path = evidence.match(/\/p\/([\da-f-]+)\/documents\/([\da-f-]+)\?revision=([\da-f-]+)/i);
  return path?.[1] === projectId && [path[2], path[3]].every(value => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value ?? ""))
    ? href(projectId, "document", path[2]!, path[3]!) : null;
}

export function TaskBrief({ projectId, detail, leader, state, reader, me }: { projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null;
  state: ReadState; reader?: TaskReaderState | null | undefined; me: string }) {
  const { delivery, use } = latestDeliveryUse(detail.deliveries ?? [], detail.observations ?? []);
  const report = use && reportHref(projectId, use.evidence);
  const observation = use && taskSectionHref(projectId, detail.task.id, {tab: "delivery"}) + "&observation=" + encodeURIComponent(use.id);
  const timing = leader?.timing;
  const duration = timing?.current.elapsedMs;
  const terminal = detail.task.state === "done" || detail.task.state === "cancelled";
  return <section data-task-brief="" aria-label="当前进展" className="space-y-1 rounded-lg border border-border bg-raised px-4 py-3 [overflow-wrap:anywhere]">
    <p className="text-body font-semibold">{terminal ? detail.task.state === "cancelled" ? "已取消" : <>已完成，{timing?.publication.source === "explicit" && timing.publication.at ? date(timing.publication.at) + " 上线" : "上线时间未登记"}</>
      : state !== "ready" ? state === "failed" ? "当前工作安排暂不可读" : "正在核对当前进展…" : !leader ? "当前工作安排未登记"
      : <><CurrentAction projectId={projectId} leader={leader} reader={reader} me={me} />，{duration == null ? "等待时间未记录" : "已等 " + timingDuration(duration)}</>}</p>
    {use && <p className="text-label text-text-secondary">上次验收{use.result === "failed" ? "没通过" : use.result === "used" ? "已采用" : "未采用"}{use.reason && <>，<BriefText projectId={projectId} text={firstSentence(use.reason.replace(/^打回原因[:：][^\n]+\n/, ""))} /></>}
      {" "}<a className={link} href={report ?? observation!}>{report ? "看验收报告" : "看验收记录"}</a></p>}
    {!use && delivery && <p className="text-label text-text-secondary">{delivery.technicalResult === "failed" ? <>上次交付的技术检查没通过{delivery.technicalEvidence && <>，<BriefText projectId={projectId} text={firstSentence(delivery.technicalEvidence)} /></>}</> : "已交付，尚无本次验收结论"} · <a className={link} href={taskSectionHref(projectId, detail.task.id, {tab: "delivery"})}>看交付记录</a></p>}
  </section>;
}
