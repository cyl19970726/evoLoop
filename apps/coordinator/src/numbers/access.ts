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

/**
 * Everybody else is answered as if there were no such command, so this says no and never why. Only the owner and the Leader are told that the section is
 * written wrongly: it is theirs to have it corrected.
 */
export function numbersAccess(deps: NumbersAccessDeps): (principal: Principal, projectId: string) => Promise<boolean> {
  return async (principal, projectId) => {
    // A Hub account may carry the name of an identity of this machine and is not it.
    if (principal.origin === "hub") return false;
    let settings: NumbersSettings;
    // Whose project it is stands in the same file.
    try { settings = await deps.configuration(); } catch (error) { if (error instanceof ConfigurationRefused) return false; throw error; }
    const { actorId } = principal;
    const notices = orWithout(() => settings.leaderResultNotices?.targets.find(target => target.projectId === projectId), undefined);
    const theirs = settings.projectOwners.some(owner => owner.projectId === projectId && owner.actorId === actorId) ||
      resolveSenderClass(await deps.identities(), notices, projectId, actorId).kind === "leader";
    const entry = theirs ? settings.numbers.find(value => value.projectId === projectId)
      : orWithout(() => settings.numbers, []).find(value => value.projectId === projectId);
    if (!entry) return false;
    // An identity several groups share speaks for each of them, whoever wrote its name down.
    return theirs || entry.readerActorIds.includes(actorId) && await deps.groupsServedBy(projectId, actorId) < 2;
  };
}
