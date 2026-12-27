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
  taskRevisionId?: string | undefined;
  action: "message" | "dispatch" | "manual";
  /** The sender leads the squad this Task and this receiver belong to; looked up in the same transaction (requireSquadLead). */
  squadLead?: boolean;
}
export type CommunicationCheck = (reader: Reader, request: CommunicationRequest) => Promise<void>;

export function communicationDenied(taskId?: string | null, diagnostic?: string): never {
  throw new DomainError("COMMUNICATION_TASK_REQUIRED", "规则三（其余走任务）：请建任务交 Leader 安排。" +
    (taskId ? `如需在任务 ${taskId} 内直接交谈，请核对任务仍开放且双方均为当前参与者。` : "如双方同属一个未关闭任务，请随消息附上该任务及其固定修订。") + (diagnostic ? " " + diagnostic : ""));
}

/** A route decides who may communicate. Callers still check command, project, Session and runtime authority. */
export async function communicationRule(reader: Reader, request: CommunicationRequest, facts: {
  senderClass: CommunicationClass | null;
  receiverClass: CommunicationClass | null;
  explicitMessageGrant: boolean;
  sessionSigner?(sessionId: string): Promise<string | null>;
  identityDiagnostic?: string | undefined;
  /**
   * Present when the project's team.yml declares channels, or cannot be read (then no pair may): whether this sender may message this
   * receiver inside a Task both take part in. Absent, any two participants may (the rule before team channels).
   */
  taskChannel?(sender: string, receiver: string): boolean;
}) {
  if (request.taskRevisionId && (!request.taskId || !await reader.getTaskRevision(request.taskId, request.taskRevisionId)))
    throw new DomainError("TASK_REVISION_MISMATCH", "任务和固定修订必须属于当前项目并相互匹配。");
  if (request.action === "message" && facts.explicitMessageGrant) return "explicit";
  if (request.origin === "hub" || !facts.senderClass) return communicationDenied(request.taskId);
  if (facts.senderClass === "central" || facts.senderClass === "scheduler") return "central";
  if (request.action === "dispatch" && request.squadLead) return "squad";
  if (request.action === "message" && facts.receiverClass === "central") return "central";
  if (request.action === "message" && request.taskId && request.receiver && facts.receiverClass) {
    const rows = await reader.openTaskCommunicationParticipants?.(request.taskId) ?? [];
    const participants = await Promise.all(rows.map(async row => ({
      ...row, actorId: row.actorId ?? (row.sessionId && await facts.sessionSigner?.(row.sessionId)),
    })));
    const senderParticipates = participants.some(p => p.actorId === request.sender);
    const receiverParticipates = participants.some(p => p.actorId === request.receiver && (!p.sessionId || p.sessionId === request.sessionId));
    // A Flow checker and the author of the Delivery it checks speak directly about it, whatever the team channels say.
    const roles = (actor: string, session?: string) => new Set(participants.filter(p => p.flowRole && p.actorId === actor &&
      (!session || !p.sessionId || p.sessionId === session)).map(p => p.flowRole));
    const sender = roles(request.sender), receiver = roles(request.receiver, request.sessionId);
    const flowPair = sender.has("checker") && receiver.has("author") || sender.has("author") && receiver.has("checker");
    if (senderParticipates && receiverParticipates && (flowPair || (facts.taskChannel?.(request.sender, request.receiver) ?? true))) return "task";
  }
  return communicationDenied(request.taskId, facts.identityDiagnostic);
}
