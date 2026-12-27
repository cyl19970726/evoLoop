// Who may ask for the numbers of a project: its owner, its Leader and whoever the private `numbers` section names (docs/architecture/contracts.md, 改前改后的数).
import { isProjectMember, type AuthConfig, type Principal } from "@evoloop/contracts";
import { whyShutOut, type loadIntegrations } from "../configuration.js";
import { ConfigurationRefused, orWithout, type SectionProblem } from "../configuration-sections.js";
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
const classOf = (settings: NumbersSettings, identities: AuthConfig, projectId: string, actorId: string): SenderKind =>
  resolveSenderClass(identities, orWithout(() => settings.leaderResultNotices?.targets.find(target => target.projectId === projectId), undefined), projectId, actorId).kind;
async function classIn(settings: NumbersSettings, deps: Pick<NumbersAccessDeps, "identities">, projectId: string, actorId: string): Promise<SenderKind> {
  // An identity file that cannot be read now names no Leader. It is no reason to say more here than elsewhere.
  const identities = await deps.identities().catch(() => null);
  return identities ? classOf(settings, identities, projectId, actorId) : "unknown";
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
 * Who signs in the Session of each group (null: nobody can tell), for what /health says of the configuration: asked now and then and kept here, so that asking
 * /health asks no database and never waits for one. What cannot be asked now stays as it was last.
 */
export class GroupSigners {
  private readonly kept = new Map<string, ReadonlyArray<string | null>>();
  private looking = false;
  constructor(private readonly deps: { projects(): Promise<readonly string[]>; groupSessions(projectId: string): Promise<readonly string[]>; signer(projectId: string, sessionId: string): Promise<string | null> }) {}
  /** Nothing, as long as it was never answered. */
  readonly of = (projectId: string): ReadonlyArray<string | null> => this.kept.get(projectId) ?? [];
  /** One round; none while the one before still waits for its answer. */
  async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      for (const projectId of await this.deps.projects().catch(() => [])) await this.ask(projectId).then(signers => { this.kept.set(projectId, signers); }, () => { /* The next round asks again. */ });
    } finally { this.looking = false; }
  }
  private async ask(projectId: string): Promise<Array<string | null>> {
    const signers: Array<string | null> = [];
    for (const sessionId of await this.deps.groupSessions(projectId)) signers.push(await this.deps.signer(projectId, sessionId));
    return signers;
  }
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

/**
 * Somebody named here who may not ask all the same, for what /health says of the configuration. The owner and the Leader are let in without being named, for
 * however many groups they sign: of them it is said only when nobody can be that name.
 */
export function numbersReaderProblems(settings: NumbersSettings, people: AuthConfig, signers: (projectId: string) => ReadonlyArray<string | null>): SectionProblem[] {
  const wrong = orWithout<NumbersSettings["numbers"]>(() => settings.numbers, []).flatMap(({ projectId, readerActorIds }, at) => readerActorIds.flatMap((actorId, n) => {
    const anyway = owns(settings, projectId, actorId) || classOf(settings, people, projectId, actorId) === "leader";
    const why = whyShutOut(actorId, people, person => isProjectMember(person, projectId), "", anyway ? [] : signers(projectId));
    return why ? [`${at}.readerActorIds.${n}: ${why}`] : [];
  }));
  return wrong.length ? [{ section: "numbers", state: "partly", detail: wrong.join("; ") }] : [];
}
/** Where somebody is named who is shut out for speaking for several groups: of these projects it has to be known who signs. */
export const projectsNamingReaders = (settings: Pick<Settings, "groupHarness" | "numbers">): string[] => [...new Set([
  ...(settings.groupHarness ?? []).filter(entry => entry.enabled && entry.findReaderActorIds.length), ...orWithout<NumbersSettings["numbers"]>(() => settings.numbers, []).filter(entry => entry.readerActorIds.length),
].map(entry => entry.projectId))];
