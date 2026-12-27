import type { Pool } from "pg";
import { standingRevisionSql } from "@evoloop/adapter-postgres/roles";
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
/** Whether a ready Session is bound to this Role, and the Role stands: what it takes to claim from the queue. */
export async function boundReadySession(client: Pick<Pool, "query">, projectId: string, roleId: string, sessionId: string): Promise<boolean> {
  const found = await client.query(`SELECT 1 FROM role_session_binding b JOIN role_definition role ON role.project_id=b.project_id AND role.role_id=b.role_id
    ${standingRevisionSql("role", "standing")}
    JOIN runtime_session s ON s.project_id=b.project_id AND s.session_id=b.session_id
    WHERE b.project_id=$1 AND b.role_id=$2 AND b.session_id=$3 AND s.role_id=$2::text AND s.state='ready' LIMIT 1`, [projectId, roleId, sessionId]);
  return found.rows.length > 0;
}
/** False only for a registered Role that does not stand; a Session may also name one that is not registered here. */
export async function roleMayRun(client: Pick<Pool, "query">, projectId: string, roleId: string): Promise<boolean> {
  const { rows: [found] } = await client.query(`SELECT EXISTS (SELECT 1 FROM role_definition role ${standingRevisionSql("role", "standing")}
      WHERE role.project_id=$1 AND role.role_id::text=$2) AS stands,
    EXISTS (SELECT 1 FROM role_definition WHERE project_id=$1 AND role_id::text=$2) AS registered`, [projectId, roleId]);
  return found.stands || !found.registered;
}
