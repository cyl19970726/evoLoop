import { hasDecisionAuthority, hasPermission, isProjectMember, mayAccessSession, type AuthConfig, type Principal } from "@evoloop/contracts";
import type { ProjectEventRow } from "@evoloop/adapter-postgres/project-events";
import { authenticate } from "../auth.js";

/**
 * The rule of the read each event points to, as far as the row alone can tell. A few reads ask for more (the author of a message, decision
 * authority on a Role proposal), so a member may get the ID of something it cannot open; the event says nothing else about it.
 */
export function maySee(principal: Principal, projectId: string, { event, audience, openedBy }: ProjectEventRow): boolean {
  if (!isProjectMember(principal, projectId)) return false;
  if (audienceOfOwn(principal, openedBy) === false) return false;
  if (event.kind === "object.changed" && event.objectType === "direct_input") return event.sessionId !== null && mayAccessSession(principal, projectId, event.sessionId);
  if (event.kind !== "decision.changed") return true;
  if (event.decisionType === "session_question") return event.sessionId !== null && mayAccessSession(principal, projectId, event.sessionId);
  return (audience ?? []).includes(principal.actorId) || hasDecisionAuthority(principal, projectId, "task");
}
/** What is about an own Session is for who opened it, and nobody else, whatever their permissions. */
export const audienceOfOwn = (principal: Principal, openedBy: string | null | undefined): boolean => openedBy === null || openedBy === undefined || openedBy === principal.actorId;
/** Chat frames need the Session's full record, the same rule as the native part of its timeline. */
export const maySeeChat = (principal: Principal, projectId: string, sessionId?: string): boolean =>
  hasPermission(principal, projectId, "session") && (sessionId === undefined || mayAccessSession(principal, projectId, sessionId));

/**
 * What a connection may do now: what it was admitted with, narrowed by the credential file as it stands. The file never widens it, because the
 * rest of the API keeps the credentials it started with. Null: the credential is gone.
 */
export function currentAccess(admitted: Principal, authorization: string | undefined, credentials: AuthConfig): Principal | null {
  const now = authenticate(authorization, credentials);
  if (!now || now.actorId !== admitted.actorId || now.identityKind !== admitted.identityKind) return null;
  const mine = admitted.sessionIds?.length ? admitted.sessionIds : null, theirs = now.sessionIds?.length ? now.sessionIds : null;
  const sessionIds = mine && theirs ? mine.filter(id => theirs.includes(id)) : mine ?? theirs;
  return { ...admitted, projectIds: admitted.projectIds.filter(id => now.projectIds.includes(id)),
    // An empty list means "every Session", so two lists with nothing in common must take the permission itself away.
    permissions: admitted.permissions.filter(p => now.permissions.includes(p) && !(p === "session" && sessionIds?.length === 0)),
    decisions: admitted.decisions === true && now.decisions === true, sessionIds: sessionIds ?? undefined };
}
/** Everything the stream's filters depend on. */
export const accessKey = (p: Principal, projectId: string): string => JSON.stringify([isProjectMember(p, projectId), [...p.permissions].sort(),
  hasDecisionAuthority(p, projectId, "task"), [...p.sessionIds ?? []].sort()]);
