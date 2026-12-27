// Who may ask for the numbers of a project: its owner, its Leader and whoever the private `numbers` section names (docs/architecture/contracts.md, 改前改后的数).
import type { AuthConfig, Principal } from "@evoloop/contracts";
import type { loadIntegrations } from "../configuration.js";
import { ConfigurationRefused, orWithout } from "../configuration-sections.js";
import { resolveSenderClass, type SenderKind } from "../session-messages/sender.js";
import type { OwnPeople } from "./first-reply.js";

type Settings = Awaited<ReturnType<typeof loadIntegrations>>;
export type NumbersSettings = Pick<Settings, "numbers" | "projectOwners" | "leaderResultNotices">;
export interface NumbersAccessDeps {
  configuration(): Promise<NumbersSettings>;
  identities(): Promise<AuthConfig>;
  /** How many groups this identity is the assistant of. */
  groupsServedBy(projectId: string, actorId: string): Promise<number>;
}

const owns = (settings: NumbersSettings, projectId: string, actorId: string) => settings.projectOwners.some(owner => owner.projectId === projectId && owner.actorId === actorId);
async function classIn(settings: NumbersSettings, deps: Pick<NumbersAccessDeps, "identities">, projectId: string, actorId: string): Promise<SenderKind> {
  const notices = orWithout(() => settings.leaderResultNotices?.targets.find(target => target.projectId === projectId), undefined);
  // An identity file that cannot be read now names no Leader. It is no reason to say more here than elsewhere.
  const identities = await deps.identities().catch(() => null);
  return identities ? resolveSenderClass(identities, notices, projectId, actorId).kind : "unknown";
}
/** Who stopped a Turn: the user or the Leader, by hand; another agent; or an identity nothing is written down about. */
export type StoppedBy = "hand" | "agent" | "unknown";
export const whoStopped = (deps: Pick<NumbersAccessDeps, "configuration" | "identities">) => async (projectId: string, actorId: string): Promise<StoppedBy> => {
  const settings = await deps.configuration();
  if (owns(settings, projectId, actorId)) return "hand";
  const kind = await classIn(settings, deps, projectId, actorId);
  return kind === "user" || kind === "leader" ? "hand" : kind === "session" || kind === "requirements" ? "agent" : "unknown";
};

/** Our own people in each group, as the harness of the groups has them; null: that part of the configuration is written wrongly. */
export const ownPeople = (configuration: () => Promise<Pick<Settings, "groupHarness" | "groupHarnessError">>) => async (projectId: string): Promise<OwnPeople | null> => {
  const settings = await configuration();
  if (settings.groupHarnessError) return null;
  return new Map((settings.groupHarness ?? []).filter(entry => entry.projectId === projectId).flatMap(entry => entry.groups.map(group => [group.groupId, group.owners] as const)));
};

/** Who signs in the Session of each group; null: it cannot be told now. */
export async function signersOf(groupSessions: readonly string[], signer: (sessionId: string) => Promise<string | null>): Promise<Array<string | null>> {
  const signers: Array<string | null> = [];
  for (const sessionId of groupSessions) signers.push(await signer(sessionId).catch(() => null));
  return signers;
}
/**
 * How many groups `actorId` signs for. Whoever reserved a Session is not who signs in it. A Session whose signer cannot be told now may be anybody's, so it
 * counts for everybody.
 */
export async function groupsSignedBy(groupSessions: readonly string[], signer: (sessionId: string) => Promise<string | null>, actorId: string): Promise<number> {
  return (await signersOf(groupSessions, signer)).filter(signs => signs === null || signs === actorId).length;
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
    if (owns(settings, projectId, actorId) || await classIn(settings, deps, projectId, actorId) === "leader") return !!settings.numbers;
    // An identity several groups share speaks for each of them, whoever wrote its name down.
    return !!entry?.readerActorIds.includes(actorId) && await deps.groupsServedBy(projectId, actorId) < 2;
  };
}
