import { mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError, type Reader } from "@evoloop/contracts/ports";
import { sessionSendBlock } from "@evoloop/contracts/session-messages";

/** What a message to an owned Session needs before it is saved: a ready, bound Session the sender may reach. */
export async function assertOwnedMessageRecipient(reader: Reader, principal: Principal, projectId: string, sessionId: string): Promise<void> {
  const session = await reader.getRuntimeSession(sessionId);
  if (!session) throw new DomainError("NOT_FOUND", "Session not found");
  if (session.state !== "ready" || !session.nativeThreadId || !session.nativeSessionId)
    throw new DomainError("SESSION_NOT_READY", sessionSendBlock(session.state, !!session.nativeThreadId && !!session.nativeSessionId)?.reason ??
      "owned recipient must be a ready bound Session");
  if (!mayAccessSession(principal, projectId, session.id))
    throw new DomainError("FORBIDDEN", "This identity is not granted access to that Session");
}
