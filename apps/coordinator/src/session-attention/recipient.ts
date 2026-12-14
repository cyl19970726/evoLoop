import { mayAccessSession, type AuthConfig } from "@evoloop/contracts";
import { DomainError, type Reader } from "@evoloop/contracts/ports";
import type { loadIntegrations } from "../configuration.js";
import { lineRecipientBinding } from "../session-line/recipient.js";
import { resolveSenderClass } from "../session-messages/sender.js";
import type { AttentionRecipient } from "./pump.js";

type Configuration = Awaited<ReturnType<typeof loadIntegrations>>;

export async function requirementsAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string, sessionId: string): Promise<AttentionRecipient | null> {
  const session = await reader.getRuntimeSession(sessionId);
  if (!session || session.projectId !== projectId || session.state !== "ready" || !session.nativeThreadId || !session.nativeSessionId) return null;
  const liveSessions = await reader.countLiveSessionsForRole?.(session.roleId);
  const { actorId } = lineRecipientBinding(session, {
    materialCli: config.runtime?.enabled ? config.runtime.materialCli : [],
    roleActors: config.residentQueue?.enabled ? config.residentQueue.roleActors : [],
  }, liveSessions ?? 0);
  if (!actorId || !identities.some(identity => identity.actorId === actorId && mayAccessSession(identity, projectId, sessionId))) return null;
  const notice = config.leaderResultNotices?.enabled ? config.leaderResultNotices.targets.find(target => target.projectId === projectId) : undefined;
  return resolveSenderClass(identities, notice, projectId, actorId).kind === "requirements" ? { sessionId, actorId } : null;
}

/** Reuse the discovery rule immediately before a fresh notification is written. */
export async function requireRequirementsAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string, expected: AttentionRecipient): Promise<void> {
  const current = await requirementsAttentionRecipient(reader, config, identities, projectId, expected.sessionId);
  if (current?.actorId !== expected.actorId) {
    throw new DomainError("ATTENTION_RECIPIENT_UNAVAILABLE", "原需求身份、当前会话绑定或会话读取资格不可确认");
  }
}
