import { communicationRule, type CommunicationClass, type CommunicationRequest } from "@evoloop/core";
import type { AuthConfig } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import { DomainError } from "@evoloop/contracts/ports";
import type { RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { SessionMessageDispatchGrant } from "@evoloop/contracts/session-messages";
import { isProjectWriter } from "../auth.js";
import type { loadIntegrations } from "../configuration.js";
import { scheduleGrantCredential } from "../scheduling/pump.js";
import { lineRecipientBinding } from "../session-line/recipient.js";
import { findDispatchGrant } from "./send-authority.js";

type Settings = Awaited<ReturnType<typeof loadIntegrations>>;
export type OrdinaryGrantResolver = (reader: Reader, request: CommunicationRequest, session: RuntimeSessionRecord) => Promise<SessionMessageDispatchGrant>;

function identityClass(config: Settings, identities: AuthConfig, projectId: string, actorId?: string | null): CommunicationClass | null {
  if (!actorId) return null;
  const entry = identities.find(e => e.actorId === actorId && e.projectIds.includes(projectId));
  if (!entry) return null;
  const notice = config.leaderResultNotices?.enabled && config.leaderResultNotices.targets.find(t => t.projectId === projectId);
  if (entry.senderClass === "leader" || entry.senderClass === "requirements" || notice && notice.receiverActorId === actorId ||
      entry.identityKind === "human" && config.projectOwners.some(o => o.projectId === projectId && o.actorId === actorId)) return "central";
  const scheduling = config.scheduling;
  if (notice && notice.senderActorId === actorId) return "scheduler";
  if (scheduling?.enabled) {
    const matches = (grant: { projectId: string; actorId: string }) => grant.projectId === projectId && grant.actorId === actorId;
    if (scheduling.grants.some(matches) && scheduleGrantCredential(identities, {projectId, actorId}, "management") ||
        scheduling.taskTimingGrants.some(matches) && scheduleGrantCredential(identities, {projectId, actorId}, "task")) return "scheduler";
  }
  return "member";
}

export function createCommunicationAuthority(configuration: () => Promise<Settings>, credentials: () => Promise<AuthConfig>) {
  async function resolve(reader: Reader, request: CommunicationRequest, session?: RuntimeSessionRecord) {
    const { projectId, sender, action } = request;
    const [config, identities] = await Promise.all([configuration(), credentials()]);
    if (session && (session.projectId !== projectId || request.sessionId && request.sessionId !== session.id))
      throw new DomainError("PROJECT_SCOPE", "消息目标与项目或会话不匹配。");
    const messages = config.sessionMessages;
    if (action === "message" && !messages?.enabled)
      throw new DomainError("MESSAGE_GRANT_MISSING", "本实例尚未启用普通会话消息。");
    const explicit = action === "message" && messages?.enabled && session
      ? findDispatchGrant(messages, { projectId, senderActorId: sender, senderOrigin: request.origin }, session) : undefined;
    let receiver = request.receiver;
    if (session) {
      const materialCli = config.runtime?.enabled ? config.runtime.materialCli : [];
      const liveCount = await reader.countLiveSessionsForRole?.(session.roleId) ?? 0;
      const bound = lineRecipientBinding(session, {
        materialCli, roleActors: config.residentQueue?.enabled ? config.residentQueue.roleActors : [],
      }, liveCount);
      const business = bound.actorId;
      receiver = business ?? explicit?.receiverActorId;
      if ((request.receiver && receiver !== request.receiver) || (explicit && receiver !== explicit.receiverActorId))
        throw new DomainError("SESSION_BINDING_CHANGED", "接收会话的签署身份已变化，请重新核对接收人。");
    }
    if (action === "message" && (!receiver || !isProjectWriter(identities, projectId, receiver) ||
        sender === receiver || request.origin !== "hub" && !isProjectWriter(identities, projectId, sender)))
      throw new DomainError("MESSAGE_GRANT_MISSING", "发送人或接收人的项目身份、会话绑定不可用，请核对后通过任务联系 Leader。");
    await communicationRule(reader, {...request, receiver}, {
      senderClass: identityClass(config, identities, projectId, sender),
      receiverClass: identityClass(config, identities, projectId, receiver),
      explicitMessageGrant: !!explicit,
    });
    return { receiver, explicit };
  }
  const ordinaryGrant: OrdinaryGrantResolver = async (reader, request, session) => {
    const { receiver, explicit } = await resolve(reader, { ...request, sessionId: request.sessionId ?? session.id, action: "message" }, session);
    return explicit ?? { enabled:true, projectId:request.projectId, senderActorId:request.sender,
      receiverActorId:receiver!, sessionId:session.id, receiverRoleId:session.roleId, cwd:session.cwd };
  };
  return { ordinaryGrant, check: async (reader: Reader, request: CommunicationRequest) => {
    const session = request.sessionId ? await reader.getRuntimeSession(request.sessionId) : null;
    if (request.sessionId && !session) throw new DomainError("NOT_FOUND", "Target Session not found");
    await resolve(reader, request, session ?? undefined);
  }};
}
