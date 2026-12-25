import type { RuntimeSessionRecord } from "@evoloop/contracts";
import type { AcceptanceRoute } from "@evoloop/adapter-postgres/acceptance-queue";

export interface AcceptorDeps {
  /** The routes work for this identity takes once there is some (mergeAcceptanceRoutes). */
  routes(projectId: string, actorId: string): Promise<AcceptanceRoute[]>;
  session(projectId: string, sessionId: string): Promise<RuntimeSessionRecord | null>;
  problems(input: { projectId: string; session: RuntimeSessionRecord; senderActorId: string; receiverActorId: string }): Promise<string[]>;
}
const words: Record<string, string> = {
  SESSION_NOT_READY: "它的会话没开着", SENDER_IDENTITY_UNAVAILABLE: "派活的身份用不了那个会话", RECIPIENT_BINDING_MISSING: "它的会话没有绑定它自己的身份",
  MESSAGE_GRANT_MISSING: "没有让服务给它发活的授权",
};
/** The way work comes to the one who tries pull requests: which Session, and who says it there. */
export const acceptorRoute = async (deps: Pick<AcceptorDeps, "routes">, projectId: string, actorId: string): Promise<AcceptanceRoute | null> =>
  (await deps.routes(projectId, actorId)).find(value => value.projectId === projectId && value.recipient === actorId && value.scope !== "checks") ?? null;
/** Why the one who tries pull requests would not get the work, asked before any Task is registered for it; null when it would. */
export const acceptorUnreachable = (deps: AcceptorDeps) => async (projectId: string, actorId: string): Promise<string | null> => {
  const route = await acceptorRoute(deps, projectId, actorId);
  if (!route) return "没有给它送活的路，团队里没有它的会话，或者没有配派活的身份。";
  const session = await deps.session(projectId, route.sessionId);
  const problems = session ? await deps.problems({ projectId, session, senderActorId: route.sender, receiverActorId: actorId }) : ["SESSION_NOT_READY"];
  return problems.length ? `${problems.map(code => words[code] ?? code).join("；")}。` : null;
};
