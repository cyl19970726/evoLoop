import { repositoryRegistrationProblem } from "@evoloop/adapter-git-documents";
import { idSchema } from "@evoloop/contracts";
import { loadIntegrations, schedulingGrantsFor } from "../configuration.js";
import { localProjectConfiguration } from "../project-configuration/local.js";
import type { ServerOptions, Shared } from "./shared.js";

/** What the web server is given of the private configuration: what is set, who is in the project, and which grants there are. */
export const configurationRoutes = ({ uow, clock, runner, integrations, loadedAtStart, knowledge, credentials, currentIdentity }:
  Pick<Shared, "uow" | "clock" | "runner" | "integrations" | "loadedAtStart" | "knowledge" | "credentials" | "currentIdentity">) => ({
  sourceConfiguration: principal => ({
    // gitForPrincipal refuses the whole list on one bad entry, so then no fixed Git source is readable anywhere.
    git: !repositoryRegistrationProblem(integrations.repositories) && integrations.repositories.some(repository => !principal || principal.projectIds.includes(repository.projectId)),
    wiki: !!knowledge?.enabled && knowledge.projectIds.some(projectId => !principal || principal.projectIds.includes(projectId)),
  }),
  // Hub mode (#219) will supply members from Hub accounts; this coordinator answers from its own identity file.
  projectConfiguration: localProjectConfiguration({
    memberNames: (projectId, members) => uow.read(projectId, async reader => {
      const names = new Map((await reader.listMemberNames!()).map(name => [name.memberId, name]));
      return Promise.all(members.map(async member => {
        const binding = member.displayBinding;
        const roleId = binding?.kind === "role" ? binding.id : binding && idSchema.safeParse(binding.id).success && (await reader.getRuntimeSession(binding.id))?.roleId;
        const role = roleId && idSchema.safeParse(roleId).success && await reader.getRole(roleId);
        const name = names.get(member.actorId);
        return { ...member, displayName: name?.displayName ?? null, nameVersion: name?.version ?? 0,
          roleTitle: role ? role.proposal.title : null };
      }));
    }), loaded: loadedAtStart, identities: credentials,
    current: () => loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE), currentIdentities: currentIdentity,
    // `documents` is always passed to this server below.
    facts: () => ({ runtimeAvailable: runner?.status().available === true, documents: true }), now: clock.now }),
  hasRuntimeGrant: async scope => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).hasRuntimeGrant(scope),
  runtimeGrants: (projectId, actorId) => loadedAtStart.team.runtime?.enabled ? loadedAtStart.team.runtime.grants.filter(g => g.projectId === projectId && g.actorId === actorId) : [],
  schedulingGrants: (projectId, actorId) => schedulingGrantsFor(loadedAtStart.scheduling, projectId, actorId),
}) satisfies Partial<ServerOptions>;
