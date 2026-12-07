import { taskSectionHref } from "../../shared/taskNavigation";
import type { ReactNode } from "react";
import type { TaskDetail, TaskReaderState } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { Icon } from "@evoloop/ui";
import { BriefText, TaskActor } from "./TaskActor";
import { TaskSource, whyParagraph } from "./TaskBrief";
import { phaseStatus, taskStateStatus } from "../../shared/taskStatus";
import { RoleName, SessionName } from "../../shared/ui/RecordName";
import { readerNextText } from "../../shared/workPresentation";
import { milestoneDetailHref } from "../stages";
import type { DocumentRead } from "./taskDocuments";
import { useRevisions } from "./TaskHistoryTab";
import { useAssignmentHistory } from "./TaskRuntimeTab";
import { noStageText } from "./TaskNow";
import { TaskVisuals } from "./TaskVisuals";
import type { ReadState } from "./taskFactsPresentation";

const uuid = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const prose = (text: string) => text.replace(uuid, "关联记录");

function Row({ title, children }: { title: string; children: ReactNode }) {
  return <section className="grid min-w-0 gap-1 border-b border-border py-2.5 last:border-b-0 sm:grid-cols-[7em_minmax(0,1fr)] sm:gap-4">
    <h2 className="text-label font-semibold text-text-secondary">{title}</h2><div className="min-w-0">{children}</div>
  </section>;
}

function afterClose(content: string) {
  const lines = content.replace(/(?:^`{3}[^\n]*\n)[\s\S]*?^`{3}\s*$/gm, "").split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const match = /^\s*(?:#{1,6}\s+|[-*+]\s+)?(?:\*\*|__)?关闭后下一步(?:\*\*|__)?\s*[:：]?\s*(?:\*\*)?(.*)$/.exec(line);
    if (match) return prose(match[1]?.trim() || lines.slice(i + 1).find(s => s.trim())?.trim() || "未登记");
  }
  return "未登记";
}

function Relay({ projectId, detail, leader, actorId, reader, responsible, canRespond }: {
  projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; actorId: string;
  reader?: TaskReaderState | null; responsible: ReactNode; canRespond: boolean;
}) {
  const history = useRevisions(projectId, detail.task.id, detail.task.version);
  const assignments = useAssignmentHistory(projectId, detail.task.id);
  const author = history.data?.find(row => row.revision.version === 1)?.revision.actorId ?? (detail.revision.version === 1 ? detail.revision.actorId : null);
  const dispatch = assignments.data?.items.filter(row => row.state === "assigned" && row.taskId === detail.task.id && row.projectId === projectId).sort((a,b) => b.version-a.version)[0];
  const closure = detail.task.state === "done" ? detail.closures?.at(-1) : null;
  const delivery = closure?.deliveryId ? detail.deliveries?.find(item => item.id === closure.deliveryId)
    : detail.deliveries?.filter(item => item.taskRevisionId === detail.revision.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const observation = delivery && detail.observations?.filter(item => item.deliveryId === delivery.id).sort((a,b) => b.createdAt.localeCompare(a.createdAt))[0];
  const holder = leader?.assignment;
  const executor = delivery?.submittedByActorId ? <TaskActor projectId={projectId} actor={delivery.submittedByActorId} me={actorId} fallback="提交者" />
    : holder && holder.state !== "released" ? <SessionName projectId={projectId} sessionKey={`${holder.targetKind}:${holder.targetId}`} />
    : "尚无承接记录";
  const waiting = leader?.phase === "awaiting_prerequisite" && leader.waitingTask
    ? leader.dependencies.find(item => item.taskId === leader.waitingTask!.taskId) : null;
  const steps: Array<[string, ReactNode]> = [
    ["提出", author ? <TaskActor projectId={projectId} actor={author} me={actorId} /> : history.isPending ? "读取中…" : history.isError ? "暂不可读" : "未登记"],
    ["分派", dispatch ? <TaskActor projectId={projectId} actor={dispatch.actorId} me={actorId} /> : assignments.isPending ? "读取中…" : assignments.isError ? "暂不可读" : "未登记"], ["执行", executor],
    ["验收", <TaskActor projectId={projectId} actor={observation?.observer || detail.proposal?.consumer || leader?.delivery?.consumer} me={actorId} fallback="指定验收者" />], ["关闭后", reader?.kind === "followed"
      ? <RoleName projectId={projectId} roleId={reader.nextTask.owner} /> : <BriefText projectId={projectId} text={afterClose(detail.task.content)} />],
  ];
  const activeStep = reader?.kind === "followed" ? "关闭后" : reader?.kind === "acceptance" ? "验收"
    : leader?.phase === "awaiting_acceptance" && !reader ? "验收"
    : leader?.phase === "running" || leader?.phase === "awaiting_delivery" || leader?.phase === "rework" ? "执行"
    : leader?.phase === "unassigned" || leader?.phase === "awaiting_assignment" ? "分派" : null;
  return <div className="space-y-2">
    <p className="text-label font-semibold">{leader ? phaseStatus[leader.phase].label : taskStateStatus[detail.task.state].label}
      {" · "}{reader ? <BriefText projectId={projectId} text={readerNextText(reader, actorId, canRespond) ?? ""} /> : responsible}{waiting && <> · 等 <a className="text-primary hover:underline" href={taskSectionHref(projectId, waiting.taskId)}>{prose(waiting.title)}</a></>}</p>
    <ol aria-label="任务接力" className="flex min-w-0 flex-wrap gap-x-1.5 gap-y-2 text-label">
      {steps.map(([label, value], i) => <li key={label} aria-current={label === activeStep ? "step" : undefined}
        className="flex min-w-0 max-w-full items-center gap-1.5">
        {i > 0 && <Icon name="arrow-right" size={14} className="shrink-0 text-muted-foreground" />}
        <span className={label === activeStep ? "border-l-2 border-primary pl-1.5" : undefined}>
          <small className="block text-caption text-muted-foreground">{label}</small>{value}</span>
      </li>)}
    </ol>
  </div>;
}

export function TaskIntro({ projectId, detail, leader, state, reads, actorId, reader, responsible, canRespond, conditions }: {
  projectId: string; detail: TaskDetail; leader: LeaderWorkTask | null; state: ReadState; reads: Record<string, DocumentRead>;
  actorId: string; reader?: TaskReaderState | null; responsible: ReactNode; canRespond: boolean; conditions: ReactNode;
}) {
  const stage = leader?.stage, ownership = leader?.stageOwnership;
  const unknown = state === "failed" ? "暂不可读" : state !== "ready" ? "读取中…" : "未登记";
  return <div data-task-intro="" className="min-w-0 rounded-lg border border-border bg-raised px-3.5 text-label [overflow-wrap:anywhere]">
    <Row title="为什么做"><p className="line-clamp-2"><BriefText projectId={projectId} text={whyParagraph(detail.task.content)} /></p></Row>
    <Row title="怎么来的"><TaskSource projectId={projectId} detail={detail} me={actorId} rework={leader?.phase === "rework"} /></Row>
    <Row title="在目标中的位置"><ol aria-label="目标、里程碑和本任务" className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <li>目标 · {leader?.goal?.outcome ? prose(leader.goal.outcome) : unknown}</li>
      <li>› {ownership?.state === "none" ? prose(noStageText(ownership.reason)) : stage && ownership?.state !== "unassigned"
        ? <a className="text-primary hover:underline" href={milestoneDetailHref(projectId, stage.stageId)}>{prose(stage.shortName || stage.deliverable)}</a> : `里程碑 · ${unknown}`}</li>
      <li aria-current="page">› 本任务</li></ol></Row>
    <Row title="现在和目标"><TaskVisuals projectId={projectId} detail={detail} reads={reads} /></Row>
    {conditions}
    <Row title="谁交给谁"><Relay {...{projectId, detail, leader, actorId, reader, responsible, canRespond}} /></Row>
  </div>;
}
