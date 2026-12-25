import { hasDecisionAuthority, principalFromAuthEntry, type AuthConfig } from "@evoloop/contracts";
import type { OwnSessionsConfiguration, OwnSessionsProject } from "./config.js";

/** Who the owner is for Sessions of one's own, their terminals and their preview tunnel. Everything in the feature asks here. */
type ProjectOwners = ReadonlyArray<{ projectId: string; actorId: string }>;

/** `projectOwners` where it names the project, else the entry's `ownerActorId`; null when neither does. */
export const ownSessionOwner = (projectId: string, project: OwnSessionsProject | undefined, projectOwners: ProjectOwners): string | null =>
  projectOwners.find(value => value.projectId === projectId)?.actorId ?? project?.ownerActorId ?? null;

/** What is wrong when the two name different people: the feature is off then, rather than one of them silently winning. */
export const ownerConflict = (config: OwnSessionsConfiguration, projectOwners: ProjectOwners): string | null =>
  config.projects.some(project => project.ownerActorId !== undefined && ownSessionOwner(project.projectId, project, projectOwners) !== project.ownerActorId)
    ? "Invalid ownSessions configuration, own Sessions are off: ownerActorId and projectOwners name different identities for a project" : null;

/** Why the configured `ownerActorId` cannot own them; null when it can, or none is configured. */
export function ownerFault(projectId: string, project: OwnSessionsProject | undefined, identities: AuthConfig): string | null {
  if (project?.ownerActorId === undefined) return null;
  const entries = identities.filter(entry => entry.actorId === project.ownerActorId && entry.projectIds.includes(projectId));
  // Every token of theirs: one that may not decide opens a Session whose words then stay queued.
  const fit = entries.length > 0 && entries.every(entry => {
    const principal = principalFromAuthEntry(entry);
    return principal.identityKind === "human" && hasDecisionAuthority(principal, projectId, "session") && hasDecisionAuthority(principal, projectId, "management");
  });
  return fit ? null : "配置里的 ownerActorId 不对：要是本项目的人类身份，它的每一把令牌都有会话和管理决定权限。";
}
