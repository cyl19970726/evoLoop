import type { ProjectMember, ProjectMembersView } from "@evoloop/contracts/project-configuration";

type NamedMember = Pick<ProjectMember, "actorId" | "displayName" | "identityKind">;

export function browserMembers(projectId: string, members: readonly NamedMember[]): ProjectMembersView {
  return {
    projectId, status: "available", source: "local_identities", identityFile: "unchanged",
    items: members.map(member => ({
      ...member, projectIds: [projectId], sessionIds: [], permissions: [],
      canRead: true, canWrite: false, canReview: false, decisions: false, pending: null,
    })),
  };
}
