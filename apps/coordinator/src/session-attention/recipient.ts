import { mayAccessSession, type AuthConfig } from "@evoloop/contracts";
import { DomainError, type Reader } from "@evoloop/contracts/ports";
import type { loadIntegrations } from "../configuration.js";
import { lineRecipientBinding } from "../session-line/recipient.js";
import { resolveSenderClass } from "../session-messages/sender.js";
import type { StallExplanation } from "@evoloop/adapter-postgres/session-attention";
import type { AttentionItem, AttentionRecipient } from "./pump.js";

type Configuration = Awaited<ReturnType<typeof loadIntegrations>>;

export async function requirementsAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string, sessionId: string): Promise<AttentionRecipient | null> {
  const session = await reader.getRuntimeSession(sessionId);
  if (!session || session.projectId !== projectId || session.state !== "ready" || !session.nativeThreadId || !session.nativeSessionId) return null;
  const liveSessions = await reader.countLiveSessionsForRole?.(session.roleId);
  const { actorId } = lineRecipientBinding(session, {
    materialCli: config.runtime?.enabled ? config.runtime.materialCli : [],
    roleActors: config.residentQueue?.enabled ? config.residentQueue.roleActors : [], own: config.ownSessionActors,
  }, liveSessions ?? 0);
  if (!actorId || !identities.some(identity => identity.actorId === actorId && mayAccessSession(identity, projectId, sessionId))) return null;
  const notice = config.leaderResultNotices?.enabled ? config.leaderResultNotices.targets.find(target => target.projectId === projectId) : undefined;
  return resolveSenderClass(identities, notice, projectId, actorId).kind === "requirements" ? { sessionId, actorId } : null;
}

/** The project's Leader, as the notice configuration names it: the one who arranges work and can hand a stuck Session to somebody. */
export async function leaderAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string): Promise<AttentionRecipient | null> {
  const target = config.leaderResultNotices?.enabled ? config.leaderResultNotices.targets.find(value => value.projectId === projectId) : undefined;
  if (!target) return null;
  const session = await reader.getRuntimeSession(target.sessionId);
  if (!session || session.projectId !== projectId || session.state !== "ready" || !session.nativeThreadId || !session.nativeSessionId) return null;
  return identities.some(identity => identity.actorId === target.receiverActorId && mayAccessSession(identity, projectId, target.sessionId))
    ? { sessionId: target.sessionId, actorId: target.receiverActorId } : null;
}

/**
 * Who hears of a stuck Session when the project has no managed requirements Session (its requirements identity works from outside the
 * instance, where no message can reach it): the Leader. A reason instead of a recipient means that nobody is told now; the item stays
 * open, the owner still sees it on Today, and the question is asked again every round.
 */
export async function standInAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  item: Pick<AttentionItem, "projectId" | "sessionId" | "taskId">, explained: StallExplanation | null): Promise<AttentionRecipient | string> {
  // Such an item already reaches the Leader as a notice (migration 111).
  if (item.taskId) return "LEADER_NOTICE: 没有受管的需求会话；统筹另外收到这条的通知";
  const leader = await leaderAttentionRecipient(reader, config, identities, item.projectId);
  if (!leader) return "NO_REQUIREMENTS_SESSION: 没有绑定受管会话且可读取该会话的项目需求身份，也没有可用的统筹会话";
  if (leader.sessionId === item.sessionId) return "LEADER_ITSELF_STUCK: 卡住的就是统筹会话，发给它也读不到；项目所有者在今天页能看到";
  if (explained === "PROVIDER_HELD") return "PROVIDER_HELD: 模型服务暂停中，暂停自己有提醒；放行后仍卡住再告诉统筹";
  if (explained === "PROVIDER_JUST_RELEASED") return "PROVIDER_JUST_RELEASED: 模型服务刚放行，会话正在接回排队的事；过了卡住时限仍不动再告诉统筹";
  // A spent quota is the operations on-call's: with the alert outlet on, it hears it there (ops-alerts, `session_quota_block`). The Leader is not told,
  // so nobody turns it into a decision request for the owner. Without an outlet the Leader is still told, as before.
  if (explained === "QUOTA_BLOCKED" && config.alerts?.enabled) return "QUOTA_ON_CALL: 模型额度用完挡住了会话，已经由告警出口发给运营值守；不告诉统筹，也不开决定请求";
  if (explained === "RATE_LIMITED") return "RATE_LIMITED: 模型服务暂时没有容量，原消息到点自动重发；重试用完仍不动再告诉统筹";
  if (explained === "SESSION_ASKING") return "SESSION_ASKING: 会话在等使用者回答它的提问（在要你决定里），不是卡住；到时限没人答会自动让它接着做，不要停掉这一回合";
  if (explained === "SESSION_WORKING") return "SESSION_WORKING: 会话正在做前一件事，消息在正常排队；等太久再告诉统筹";
  return leader;
}

/** Reuse the discovery rule immediately before a fresh notification is written. */
export async function requireAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string, expected: AttentionRecipient): Promise<void> {
  const leader = await leaderAttentionRecipient(reader, config, identities, projectId);
  if (leader?.sessionId === expected.sessionId && leader.actorId === expected.actorId) return;
  await requireRequirementsAttentionRecipient(reader, config, identities, projectId, expected);
}

/** Reuse the discovery rule immediately before a fresh notification is written. */
export async function requireRequirementsAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string, expected: AttentionRecipient): Promise<void> {
  const current = await requirementsAttentionRecipient(reader, config, identities, projectId, expected.sessionId);
  if (current?.actorId !== expected.actorId) {
    throw new DomainError("ATTENTION_RECIPIENT_UNAVAILABLE", "原需求身份、当前会话绑定或会话读取资格不可确认");
  }
}
