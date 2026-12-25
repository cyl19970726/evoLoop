import type { Principal, Task } from "@evoloop/contracts";
import { DomainError, PersistenceRejectedError, type Reader, type Transaction } from "@evoloop/contracts/ports";
import type { SessionAssignmentCommand, TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import type { SessionMessageRecord } from "@evoloop/contracts/session-messages";
import type { CommunicationCheck } from "../communication.js";
import { assertOwnedMessageRecipient } from "../session-messages/recipient.js";
import { TASK_ENDED_RELEASE } from "../workflow.js";

/** The pump refuses to send a notice with this code and cancels it (see `isStaleAssignmentNotice`). */
export const ASSIGNMENT_NOTICE_STALE = "ASSIGNMENT_NOTICE_STALE";
export const STALE_NOTICE_REASON = `${ASSIGNMENT_NOTICE_STALE}: 分派或任务在送出前变了，这条分派通知不再送出`;
/** Added to the receipt of a Task change that withdrew a notice. */
export const noticeWithdrawnLine = (assignmentVersion: number) =>
  `刚才那条分派通知还没送到，任务改了，已作废。要重新派：task.assignment.set，expectedVersion ${assignmentVersion}。`;
/** The commands whose receipt says a notice was withdrawn; others say nothing (a delivery must not read as "assign again"). */
export const NOTICE_WITHDRAWAL_TOLD = new Set(["task.update", "task.start", "task.reopen", "task.reviewBasis"]);

const REASON_LIMIT = 1000;

/**
 * The notice is the message written under the assignment command's own operation id, so the journal entry of that id says what
 * it is, and its result version is the assignment version it asks about. Null: the message is not an assignment notice.
 */
export async function isAssignmentNotice(reader: Reader, message: Pick<SessionMessageRecord, "operationId">): Promise<{ version: number } | null> {
  const operation = await reader.getOperation(message.operationId);
  if (operation?.commandType !== "task.assignment.set" || operation.result.status !== "applied") return null;
  return { version: operation.result.version ?? 0 };
}

/**
 * A notice that would ask for what can no longer be done: the Task ended; there is no assignment or it was released; it moved to
 * another Session; it points at an old Task revision; the Task waits in a Session line (whose request asks instead); or it is no
 * longer the version the notice names. A notice the provider refused once (retryAt) is spared the last check when the Session has
 * confirmed: that moved the version by one, and the resent notice is what wakes it to go on. Not confirmed and another version:
 * it was assigned again meanwhile, and the newer notice asks.
 */
export async function isStaleAssignmentNotice(reader: Reader, item: SessionMessageRecord): Promise<boolean> {
  if (item.target.kind !== "owned" || !item.context) return false;
  const notice = await isAssignmentNotice(reader, item);
  if (!notice) return false;
  const task = await reader.getTask(item.context.taskId);
  const assignment = await reader.sessionAssignments?.getTaskSessionAssignment(item.context.taskId);
  if (!task || task.state === "done" || task.state === "cancelled") return true;
  if (!assignment || assignment.state === "released") return true;
  if (assignment.target.kind !== "owned" || assignment.target.sessionId !== item.target.sessionId) return true;
  if (assignment.taskRevisionId !== task.currentRevisionId) return true;
  if (await reader.sessionLines?.getLiveSessionLineEntryForTask(task.id)) return true;
  return !(item.retryAt && assignment.state === "accepted") && assignment.version !== notice.version;
}

/**
 * The assignment as everybody reads it. A Task that ended releases an assignment nobody confirmed; rows from before that was so
 * still say assigned. They stay as they are and are read as released.
 */
export function assignmentAsRead(assignment: TaskSessionAssignment | null, task: Pick<Task, "state"> | null): TaskSessionAssignment | null {
  return assignment?.state === "assigned" && (task?.state === "done" || task?.state === "cancelled")
    ? { ...assignment, state: "released", reason: TASK_ENDED_RELEASE } : assignment;
}
/** The same, with whether the Session was told of it. */
export async function readTaskAssignment(reader: Reader, task: Pick<Task, "id" | "state">): Promise<TaskSessionAssignment | null> {
  const store = reader.sessionAssignments;
  const assignment = assignmentAsRead(await store?.getTaskSessionAssignment(task.id) ?? null, task);
  if (!assignment || assignment.state === "released") return assignment;
  const notice = (await store?.readAssignmentNotices?.([task.id]))?.get(task.id);
  return notice ? { ...assignment, notice } : assignment;
}

function noticeText(task: Task, assignment: TaskSessionAssignment, sender: string): string {
  const reason = assignment.reason.length > REASON_LIMIT
    ? `${assignment.reason.slice(0, REASON_LIMIT)}……（只放了前 ${REASON_LIMIT} 字，全文用 evoloop work assignment ${task.id} --project ${task.projectId} 看）`
    : assignment.reason;
  const started = task.state === "in_progress";
  const acknowledge = JSON.stringify({ type: "task.assignment.acknowledge", projectId: task.projectId, operationId: "换成新的 UUID",
    taskId: task.id, expectedVersion: assignment.version, expectedTaskVersion: task.version, verdict: "confirm",
    plan: "一两句怎么做", expectedRevisionId: "第 1 步读到的 revision.id", evidence: "读了哪些依据" });
  return [
    `任务「${task.title}」（${task.id}）派给你了，派的人：${sender}。`,
    `为什么派给你：${reason}`,
    `1. 先读任务：evoloop task ${task.id} --project ${task.projectId}。返回里的 revision.id 就是下面要写的 expectedRevisionId。`,
    "2. 能做，就把下面存成文件，运行 evoloop command run FILE：",
    `\`${acknowledge}\``,
    "3. 缺东西做不了：同一条命令，verdict 写 return，去掉 plan，加 \"missing\":[\"缺什么\"]。",
    started ? "4. 确认后就动手，做完按任务的验收交付。不用等下一条消息。" : "4. 任务还没开始，这次只确认，先不要动手。",
    started ? "如果分派已经是你确认过的，跳过 2、3，接着做。" : "如果分派已经是你确认过的，不用再做什么。",
  ].join("\n");
}

/** Why a notice could not be saved, and what the assigner does next. */
function refusal(error: DomainError | PersistenceRejectedError): [string, string] {
  const code = error instanceof DomainError ? error.code : "STORAGE_REJECTED";
  if (code === "SESSION_NOT_READY") return ["会话还没真正开过（没有原生对话）", "先把会话开起来，再派一次"];
  if (code === "SESSION_MESSAGES_UNAVAILABLE" || code === "MESSAGE_GRANT_MISSING")
    return [`没启用会话消息，或某一方不在项目身份里（${error.message}）`, "查实例设置"];
  if (code === "COMMUNICATION_TASK_REQUIRED") return ["规则不让两方直接说话（COMMUNICATION_TASK_REQUIRED）", "查 team.yml 的通道，或改用 line.append"];
  if (code === "FORBIDDEN") return ["派的人没有这个会话的权限", "换有权限的人派"];
  return [`保存失败（${code}：${error.message}）`, "按原错误处理，再派一次"];
}
const notTold = (why: string, next: string) => `没有通知到：${why}。下一步：${next}。`;

export interface AssignmentNoticeDeps { nextId(): string; communicationCheck?: CommunicationCheck | undefined }
export interface AssignmentNoticeOutcome { notices: string[]; effects: { kind: string; entityId: string; version: number }[] }

/**
 * Tell the Session it was assigned the Task, in the transaction of the `task.assignment.set` that was just applied. The message is
 * one more queued Session message, under the command's operation id. What cannot be told is said in the receipt; the
 * assignment stands. Only a domain or storage refusal is turned into words; anything else fails the command as before.
 */
export async function notifyAssignment(tx: Transaction, principal: Principal,
  command: Extract<SessionAssignmentCommand, { type: "task.assignment.set" }>, now: string, deps: AssignmentNoticeDeps): Promise<AssignmentNoticeOutcome> {
  const none: AssignmentNoticeOutcome = { notices: [], effects: [] };
  // The Session line asks for its own confirmation.
  if (await tx.sessionLines?.getLiveSessionLineEntryForTask(command.taskId)) return none;
  const skipped = (why: string, next: string): AssignmentNoticeOutcome => ({ notices: [notTold(why, next)], effects: [] });
  if (await tx.team?.hasResidentEntry(command.taskId)) return skipped("在常驻队列里排着", "不用管，轮到会开 Run");
  if (command.target.kind !== "owned")
    return skipped("接手方在外部", "你去告诉对方；对方接了，用 task.assignment.observeAcceptance 记下");
  if (!command.recipientActorId) return skipped("没写接手人（recipientActorId 空）", "写上再派一次；不写，对方没法确认");
  if (command.recipientActorId === principal.actorId) return skipped("派给自己", "自己做就行");
  const sessionId = command.target.sessionId, recipient = command.recipientActorId;
  try {
    return await tx.savepoint(async () => {
      await assertOwnedMessageRecipient(tx, principal, command.projectId, sessionId);
      await deps.communicationCheck?.(tx, { projectId: command.projectId, sender: principal.actorId, origin: principal.origin,
        sessionId, receiver: recipient, taskId: command.taskId, action: "message" });
      const store = tx.sessionMessages;
      if (!store) throw new DomainError("SESSION_MESSAGES_UNAVAILABLE", "message persistence is not configured");
      const task = await tx.getTask(command.taskId);
      const assignment = await tx.sessionAssignments?.getTaskSessionAssignment(command.taskId);
      if (!task || !assignment) throw new DomainError("NOT_FOUND", "Task or assignment not found");
      const item: SessionMessageRecord = { projectId: command.projectId, id: deps.nextId(), operationId: command.operationId,
        target: { kind: "owned", sessionId }, senderActorId: principal.actorId,
        ...(principal.origin === "hub" ? { senderOrigin: "hub" as const } : {}),
        content: noticeText(task, assignment, principal.actorId),
        context: { taskId: task.id, taskRevisionId: task.currentRevisionId }, replyToMessageId: null, state: "queued",
        version: 1, blockedReason: null, readReceipt: null, createdAt: now, updatedAt: now };
      await store.insertSessionMessage(item);
      const notices = [`已通知会话 ${sessionId}（接手人 ${recipient}），消息 ${item.id}。不用再另发消息。对方确认后就在这一轮里做；要按 Run 做，改用 line.append。`];
      if (task.state === "todo") notices.push("任务还没开始，对方只会确认。要对方动手，先 task.start，再派一次。");
      return { notices, effects: [{ kind: "session.message", entityId: item.id, version: 1 }] };
    });
  } catch (error) {
    if (error instanceof DomainError || error instanceof PersistenceRejectedError) return skipped(...refusal(error));
    throw error;
  }
}
