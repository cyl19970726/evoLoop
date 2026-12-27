// Who may ask for the numbers of a project: its owner, its Leader and whoever the private `numbers` section names (docs/architecture/contracts.md, 改前改后的数).
import type { AuthConfig, Principal } from "@evoloop/contracts";
import type { loadIntegrations } from "../configuration.js";
import { ConfigurationRefused, orWithout } from "../configuration-sections.js";
import { resolveSenderClass } from "../session-messages/sender.js";

export type NumbersSettings = Pick<Awaited<ReturnType<typeof loadIntegrations>>, "numbers" | "projectOwners" | "leaderResultNotices">;
export interface NumbersAccessDeps {
  configuration(): Promise<NumbersSettings>;
  identities(): Promise<AuthConfig>;
  /** How many groups this identity is the assistant of. */
  groupsServedBy(projectId: string, actorId: string): Promise<number>;
}

async function ownerOrLeaderIn(settings: NumbersSettings, deps: Pick<NumbersAccessDeps, "identities">, projectId: string, actorId: string): Promise<boolean> {
  if (settings.projectOwners.some(owner => owner.projectId === projectId && owner.actorId === actorId)) return true;
  const notices = orWithout(() => settings.leaderResultNotices?.targets.find(target => target.projectId === projectId), undefined);
  // An identity file that cannot be read now names no Leader. It is no reason to say more here than elsewhere.
  const identities = await deps.identities().catch(() => null);
  return !!identities && resolveSenderClass(identities, notices, projectId, actorId).kind === "leader";
}
/** Whether what this identity stopped was stopped by hand: by the project's owner, or its Leader. */
export const ownerOrLeader = (deps: Pick<NumbersAccessDeps, "configuration" | "identities">) => async (projectId: string, actorId: string): Promise<boolean> =>
  ownerOrLeaderIn(await deps.configuration(), deps, projectId, actorId);

/**
 * How many groups `actorId` signs for. Whoever reserved a Session is not who signs in it. A Session whose signer cannot be told now may be anybody's, so it
 * counts for everybody.
 */
export async function groupsSignedBy(groupSessions: readonly string[], signer: (sessionId: string) => Promise<string | null>, actorId: string): Promise<number> {
  let groups = 0;
  for (const sessionId of groupSessions) { const signs = await signer(sessionId).catch(() => null); if (signs === null || signs === actorId) groups++; }
  return groups;
}

/**
 * Everybody else is answered as if nothing were at this address, so this says no and never why. Only the owner and the Leader are told that the section is
 * written wrongly: it is theirs to have it corrected.
 */
export function numbersAccess(deps: NumbersAccessDeps): (principal: Principal, projectId: string) => Promise<boolean> {
  return async (principal, projectId) => {
    // A Hub account may carry the name of an identity of this machine and is not it.
    if (principal.origin === "hub") return false;
    let settings: NumbersSettings;
    // Whose project it is stands in the same file.
    try { settings = await deps.configuration(); } catch (error) { if (error instanceof ConfigurationRefused) return false; throw error; }
    const { actorId } = principal, section = orWithout<NumbersSettings["numbers"] | null>(() => settings.numbers, null);
    const entry = section?.find(value => value.projectId === projectId);
    if (section && !entry) return false;
    // Read once more: closed, it says so itself.
    if (await ownerOrLeaderIn(settings, deps, projectId, actorId)) return !!settings.numbers;
    // An identity several groups share speaks for each of them, whoever wrote its name down.
    return !!entry?.readerActorIds.includes(actorId) && await deps.groupsServedBy(projectId, actorId) < 2;
  };
}
