import { communicationRule, type CommunicationClass, type CommunicationRequest } from "@evoloop/core";
import type { AuthConfig } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import { DomainError } from "@evoloop/contracts/ports";
import type { RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { SessionMessageDispatchGrant } from "@evoloop/contracts/session-messages";
import { isProjectWriter } from "../auth.js";
import type { loadIntegrations } from "../configuration.js";
import { scheduleGrantCredential } from "../scheduling/pump.js";
import { ConfigurationSectionClosed, orWithout } from "../configuration-sections.js";
import { lineRecipientBinding, lineRecipientConfig } from "../session-line/recipient.js";
import { resolveSenderClass } from "./sender.js";
import { findDispatchGrant } from "./send-authority.js";

type Settings = Awaited<ReturnType<typeof loadIntegrations>>;
export type OrdinaryGrantResolver = (reader: Reader, request: CommunicationRequest, session: RuntimeSessionRecord) => Promise<SessionMessageDispatchGrant>;

/** Whether it could be the scheduler, for all that can be read now. False as soon as `scheduling` can be. */
function mayBeScheduler(config: Settings, identities: AuthConfig, projectId: string, actorId: string): boolean {
  return orWithout(() => { void config.scheduling; return false; }, true) &&
    !!(scheduleGrantCredential(identities, {projectId, actorId}, "management") || scheduleGrantCredential(identities, {projectId, actorId}, "task"));
}
function identityClass(config: Settings, identities: AuthConfig, projectId: string, actorId?: string | null): CommunicationClass | null {
  if (!actorId) return null;
  const entry = identities.find(e => e.actorId === actorId && e.projectIds.includes(projectId));
  if (!entry) return null;
  const notice = config.leaderResultNotices?.enabled ? config.leaderResultNotices.targets.find(t => t.projectId === projectId) : undefined;
  const { kind } = resolveSenderClass(identities, notice, projectId, actorId);
  if (kind === "leader" || kind === "requirements" ||
      (kind === "user" && config.projectOwners.some(o => o.projectId === projectId && o.actorId === actorId))) return "central";
  // As a member it may do less than as the scheduler.
  const scheduling = orWithout(() => config.scheduling, undefined);
  if (kind === "system") return "scheduler";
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
    const signer = async (target: RuntimeSessionRecord) => lineRecipientBinding(target, lineRecipientConfig(config), await reader.countLiveSessionsForRole?.(target.roleId) ?? 0).actorId ?? null;
    let receiver = request.receiver;
    if (session) {
      const business = await signer(session);
      receiver = business ?? explicit?.receiverActorId;
      if ((request.receiver && receiver !== request.receiver) || (explicit && receiver !== explicit.receiverActorId))
        throw new DomainError("SESSION_BINDING_CHANGED", "接收会话的签署身份已变化，请重新核对接收人。");
    }
    if (action === "message" && (!receiver || !isProjectWriter(identities, projectId, receiver) ||
        sender === receiver || request.origin !== "hub" && !isProjectWriter(identities, projectId, sender)))
      throw new DomainError("MESSAGE_GRANT_MISSING", "发送人或接收人的项目身份、会话绑定不可用，请核对后通过任务联系 Leader。");
    // A grant of its own needs no class: it holds also while the section that names the Leader is wrong.
    const senderClass = explicit ? null : identityClass(config, identities, projectId, sender);
    const refusedAsMember = (error: unknown): never => {
      // A member may not, the scheduler might: which of the two it is cannot be read, so that is no refusal, and nobody keeps it as one.
      if (error instanceof DomainError && error.code === "COMMUNICATION_TASK_REQUIRED" && senderClass === "member" && mayBeScheduler(config, identities, projectId, sender))
        throw new ConfigurationSectionClosed("scheduling");
      throw error;
    };
    await communicationRule(reader, {...request, receiver}, {
      senderClass, receiverClass: explicit ? null : identityClass(config, identities, projectId, receiver),
      explicitMessageGrant: !!explicit,
      ...(config.teamTaskChannels?.get(projectId)
        ? { taskChannel: (from: string, to: string) => !!config.teamTaskChannels?.get(projectId)?.has(from + "\n" + to) } : {}),
      sessionSigner: async id => {
        const target = id === session?.id ? session : await reader.getRuntimeSession(id);
        return target && target.projectId === projectId ? signer(target) : null;
      },
      identityDiagnostic: !explicit && config.leaderResultNotices?.enabled && config.leaderResultNotices.targets.some(n =>
        n.projectId === projectId && (n.receiverActorId === sender || n.receiverActorId === receiver) &&
        identities.some(e => e.projectIds.includes(projectId) && e.actorId === n.receiverActorId && e.senderClass === "session"))
        ? "项目身份已声明为业务会话，与 Leader 通知收件登记冲突；按已声明的业务职责检查。" : undefined,
    }).catch(refusedAsMember);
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
