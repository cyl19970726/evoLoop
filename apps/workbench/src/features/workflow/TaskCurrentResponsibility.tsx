import type { TaskReaderState } from "@evoloop/contracts";
import type { LeaderWorkPhase, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { waitingForReassignment } from "../../shared/taskGroups";
import { taskSectionHref } from "../../shared/taskNavigation";
import { timingDuration } from "../../shared/taskTiming";
import { plainNames } from "../../shared/actorNames";
import { nameOnly } from "../../shared/workPresentation";
import { ResponsibleName, useRoleName } from "../../shared/ui/RecordName";
import { date } from "../../shared/ui/shared";
import { personalWork } from "./taskExperience";
import { SessionLabel, TaskActor } from "./TaskActor";

const link = "text-primary hover:underline";

const actions: Record<LeaderWorkPhase, string> = {
  rework: "返工并重新交付", unassigned: "安排人接手", awaiting_assignment: "确认接手", ready: "开始执行", running: "完成本次工作",
  awaiting_delivery: "交出成果", awaiting_acceptance: "验收本次成果", awaiting_live_use: "真用一次", awaiting_close: "关闭任务", awaiting_release: "发布成果",
  awaiting_prerequisite: "完成前置任务", blocked: "处理阻碍", unknown: "核对进展", closed: "关闭任务", cancelled: "取消任务",
};

/** A duty by its name, with a working identity's English name said in words: a duty named Leader reads 统筹 (shared/readerNames.ts). */
function DutyName({ projectId, roleId }: { projectId: string; roleId: string }) {
  return <>{plainNames(nameOnly("职责", useRoleName(projectId, roleId)))}</>;
}

function CurrentAction({ projectId, leader, reader, me }: { projectId: string; leader: LeaderWorkTask; reader?: TaskReaderState | null | undefined; me: string }) {
  const reply = leader.personalHandoff;
  if (reply?.reviewBy) return <>等<TaskActor projectId={projectId} actor={reply.reviewBy} me={me} />{reply.state === "submitted" ? "核对提交的证据" : "核对退回原因并重新安排"}</>;
  const person = personalWork(leader);
  if (person?.stale) return <>任务已改版，先退回或撤销原交接</>;
  if (person && (leader.phase === "awaiting_assignment" || leader.phase === "ready"))
    return <>等<TaskActor projectId={projectId} actor={person.recipientActorId} me={me} />{person.state === "assigned" ? "确认接手" : "提交证据"}</>;
  if (reader?.kind === "opinion" || reader?.kind === "acceptance") return <>等<TaskActor projectId={projectId} actor={reader.consumer} me={me} fallback="指定使用者" />{reader.kind === "opinion" ? "给意见" : "验收这份成果"}</>;
  if (reader?.kind === "followed") return <>后续任务<a className={link} href={taskSectionHref(projectId, reader.nextTask.id)}>{plainNames(reader.nextTask.title)}</a>，{reader.nextTask.state === "done" ? "回看已完成" : reader.nextTask.state === "cancelled" ? "已取消，等负责方跟进" : <>等<DutyName projectId={projectId} roleId={reader.nextTask.owner} />跟进</>}</>;
  if (waitingForReassignment(leader))
    return <>这一版还没派，<ReassignmentParty projectId={projectId} leader={leader} waiting /></>;
  const action = leader.phase === "rework" ? actions.rework : reader?.kind === "answered" ? "处理已收到的意见" : reader?.kind === "missing-question" ? "补充要决定的问题"
    : reader?.kind === "waiting-precondition" ? "准备验收条件" : reader?.kind === "waiting-delivery" ? "交出本次成果" : actions[leader.phase] ?? "核对进展";
  if (leader.phase === "unassigned" && action === actions.unassigned && leader.sessionLine) {
    const { sessionId, state } = leader.sessionLine;
    const session = <SessionLabel projectId={projectId} id={`owned:${sessionId}`} />;
    if (state === "suspended") return <>{session}的队伍已暂停，等恢复后接手</>;
    if (state === "starting") return <>已轮到{session}，等确认接手</>;
    if (leader.sessionLine.position) return <>定时到点，排在{session}队伍第 {leader.sessionLine.position} 位</>;
    return <>已排队，等{session}按顺序接手</>;
  }
  const held = leader.assignment;
  const reworkAssignment = leader.phase === "rework" && held && held.state !== "released" && held.taskRevisionId === leader.currentRevisionId ? held : null;
  if (!reworkAssignment && (leader.responsible.kind === "unknown" || !leader.responsible.id && leader.responsible.kind !== "leader")) return <>下一责任未登记</>;
  const party = reworkAssignment ? <SessionLabel projectId={projectId} id={`${reworkAssignment.targetKind}:${reworkAssignment.targetId}`} />
    : leader.responsible.kind === "role" && leader.responsible.id ? <DutyName projectId={projectId} roleId={leader.responsible.id} />
    : leader.responsible.kind === "leader" ? "统筹"
    : leader.responsible.kind === "consumer" ? <TaskActor projectId={projectId} actor={leader.responsible.id} me={me} fallback="指定验收者" />
    : <ResponsibleName projectId={projectId} item={leader} />;
  return <>{leader.phase === "unassigned" && "还没人接，"}等{party}{action}</>;
}

export function ReassignmentParty({ projectId, leader, waiting = false }: {
  projectId: string; leader: LeaderWorkTask; waiting?: boolean;
}) {
  const { kind, id } = leader.responsible;
  const party = kind === "leader" ? "统筹" : kind === "role" && id ? <DutyName projectId={projectId} roleId={id} /> : null;
  if (!party) return "安排人未登记";
  return waiting ? <>等{party}重新安排</> : party;
}

export function TaskCurrentResponsibility({ projectId, leader, reader = leader.reader, me }: {
  projectId: string; leader: LeaderWorkTask; reader?: TaskReaderState | null | undefined; me: string;
}) {
  const duration = leader.timing?.current.elapsedMs;
  return <span data-task-responsibility="" className="[text-autospace:normal]"><CurrentAction projectId={projectId} leader={leader} reader={reader} me={me} />，{duration == null ? "等待时间未记录" : "已等 " + timingDuration(duration)}</span>;
}

/** The same line for a closed task, as the task page and the task list both say it. */
export function closedTaskLine(state: "done" | "cancelled", timing: LeaderWorkTask["timing"] | null | undefined): string {
  if (state === "cancelled") return "已取消";
  return `已完成，${timing?.publication.source === "explicit" && timing.publication.at ? date(timing.publication.at) + " 上线" : "上线时间未登记"}`;
}
