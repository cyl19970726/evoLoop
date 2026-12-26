import type { RoleReader } from "@evoloop/contracts/roles";
import { takesNewWork } from "@evoloop/core/roles";

export interface RoleActorDeps {
  /** Read each time: the private file may change while the service runs. */
  configuration(): Promise<{ enabled: boolean; roleActors: { projectId: string; actorId: string; roleId: string }[] } | undefined>;
  projectWriter(projectId: string, actorId: string): Promise<boolean>;
  role<T>(projectId: string, read: (reader: Pick<RoleReader, "getRole" | "getLastStandingRevision">) => Promise<T>): Promise<T>;
}
/** Whether an identity acts for a Role: named for it in the private file, let to write in the project, and the Role takes new work. */
export const roleActorCheck = (deps: RoleActorDeps) => async (projectId: string, actorId: string, roleId: string): Promise<boolean> => {
  const config = await deps.configuration();
  if (!config?.enabled) return false;
  if (!config.roleActors.some(x => x.projectId === projectId && x.actorId === actorId && x.roleId === roleId) ||
    !await deps.projectWriter(projectId, actorId)) return false;
  return deps.role(projectId, async reader => takesNewWork(await reader.getRole(roleId), reader));
};
