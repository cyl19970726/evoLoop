// An agent's own colour and mark (the identity it keeps across clients), for the pages that draw every agent as itself: 团队 and its rail, as the team
// drawing does (canvas board Team, 2026-12-11). The saved identity first; an agent read before it had one gets the same stable fallback the service uses.
import { fallbackSessionIdentity, type IdentityColor, type IdentityMark } from "@evoloop/contracts/session-identity";
import type { ObservedSession } from "@evoloop/contracts/session-observation";

export interface IdentityLook { color: IdentityColor; mark: IdentityMark }

export function identityLook(session: Pick<ObservedSession, "key" | "identity">): IdentityLook {
  if (session.identity) return { color: session.identity.color, mark: session.identity.mark };
  const split = session.key.indexOf(":"), kind = session.key.slice(0, split), id = session.key.slice(split + 1);
  return fallbackSessionIdentity(kind === "external" ? { kind: "external", linkId: id } : { kind: "owned", sessionId: id });
}
