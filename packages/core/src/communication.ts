import type { Reader } from "@evoloop/contracts/ports";
import { DomainError } from "@evoloop/contracts/ports";

export type CommunicationClass = "central" | "scheduler" | "member";
export interface CommunicationRequest {
  projectId: string;
  sender: string;
  origin?: "hub" | null | undefined;
  sessionId?: string | undefined;
  receiver?: string | null | undefined;
  taskId?: string | null | undefined;
  action: "message" | "dispatch" | "manual";
}
export type CommunicationCheck = (reader: Reader, request: CommunicationRequest) => Promise<void>;

export function communicationDenied(taskId?: string | null): never {
  throw new DomainError("COMMUNICATION_TASK_REQUIRED", "规则三（其余走任务）：请建任务交 Leader 安排。" +
    (taskId ? `如需在任务 ${taskId} 内直接交谈，请核对任务仍开放且双方均为当前参与者。` : "如双方同属一个未关闭任务，请随消息附上该任务及其固定修订。"));
}

/** A route decides who may communicate. Callers still check command, project, Session and runtime authority. */
export async function communicationRule(reader: Reader, request: CommunicationRequest, facts: {
  senderClass: CommunicationClass | null;
  receiverClass: CommunicationClass | null;
  explicitMessageGrant: boolean;
}) {
  if (request.action === "message" && facts.explicitMessageGrant) return "explicit";
  if (request.origin === "hub" || !facts.senderClass) return communicationDenied(request.taskId);
  if (facts.senderClass === "central" || facts.senderClass === "scheduler") return "central";
  if (request.action === "message" && facts.receiverClass === "central") return "central";
  if (request.action === "message" && request.taskId && request.receiver && facts.receiverClass) {
    const participants = await reader.openTaskCommunicationParticipants?.(request.taskId) ?? [];
    const senderParticipates = participants.some(p => p.actorId === request.sender);
    const receiverParticipates = participants.some(p => p.actorId === request.receiver && (!p.sessionId || p.sessionId === request.sessionId));
    if (senderParticipates && receiverParticipates) return "task";
  }
  return communicationDenied(request.taskId);
}
