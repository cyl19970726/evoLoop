// The applied settings of role.yml (skills, can, runtime) decide, for their Role, the private file's business skill
// paths, the models of its runtime grants and which engineering action grants its members may use. Roles without
// settings keep the file. Identities, work directories, repositories and tokens are never taken from here.
import type { Pool } from "pg";
import { roleSettingsSpecSchema, roleSkillPath, type RoleSettingsSpec } from "@evoloop/contracts/role-settings";

export interface RoleComposition { projectId: string; roleId: string; settings: RoleSettingsSpec }

interface ComposableRuntime {
  roleSkills: Array<{ projectId: string; roleId: string; paths: string[]; builtinSkills: string[] }>;
  grants: Array<{ projectId: string; roleId: string; model?: string | undefined; models?: string[] | undefined }>;
}
interface ComposableConfig {
  runtime?: ComposableRuntime | undefined;
  residentQueue?: { roleActors: Array<{ projectId: string; roleId: string; actorId: string }>;
    actionGrants: Array<{ projectId: string; actorId: string; actionType: string }> } | undefined;
}

/**
 * @param memberRoles the Roles an actor holds in a project (team members), besides the Role actors of the file.
 * @param unreadable the projects whose team this version cannot read: there an actor with no known Role may be one that a `can` narrows.
 */
export function composeRoles<C extends ComposableConfig>(config: C, roles: readonly RoleComposition[],
  memberRoles: ReadonlyArray<{ projectId: string; actorId: string; roleId: string }> = [], unreadable: ReadonlySet<string> = new Set()): C {
  if (!roles.length) return config;
  const settingsOf = new Map(roles.map(r => [r.projectId + "\n" + r.roleId, r.settings]));
  const at = (projectId: string, roleId: string) => settingsOf.get(projectId + "\n" + roleId);
  let runtime = config.runtime;
  if (runtime) {
    const declared = roles.filter(r => r.settings.skills);
    const roleSkills = [...runtime.roleSkills.filter(s => !at(s.projectId, s.roleId)?.skills),
      ...declared.map(r => ({ projectId: r.projectId, roleId: r.roleId, paths: r.settings.skills!.map(roleSkillPath), builtinSkills: [] }))];
    const grants = runtime.grants.map(g => {
      const models = at(g.projectId, g.roleId)?.runtime?.models;
      return models ? { ...g, model: undefined, models: [...models] } : g;
    });
    runtime = { ...runtime, roleSkills, grants };
  }
  let residentQueue = config.residentQueue;
  if (residentQueue) {
    const held = new Map<string, Set<string>>();
    for (const r of [...residentQueue.roleActors, ...memberRoles])
      held.set(r.projectId + "\n" + r.actorId, (held.get(r.projectId + "\n" + r.actorId) ?? new Set()).add(r.roleId));
    // A grant stays usable while one of the actor's Roles declares no `can` or lists its category; an actor with no
    // known Role keeps the file's grants, except where the team that would name it cannot be read and a Role declares a `can`.
    const narrowed = new Set(roles.filter(r => r.settings.can && unreadable.has(r.projectId)).map(r => r.projectId));
    const allowed = (g: { projectId: string; actorId: string; actionType: string }) => {
      const mine = [...held.get(g.projectId + "\n" + g.actorId) ?? []];
      return !mine.length ? !narrowed.has(g.projectId) : mine.some(roleId => {
        const can = at(g.projectId, roleId)?.can;
        return !can || (can as readonly string[]).includes(g.actionType);
      });
    };
    residentQueue = { ...residentQueue, actionGrants: residentQueue.actionGrants.filter(allowed) };
  }
  return { ...config, ...(runtime ? { runtime } : {}), ...(residentQueue ? { residentQueue } : {}) };
}

/** The current settings of every Role that has them, read for the coordinator's snapshot. */
export async function readRoleCompositions(pool: Pool): Promise<RoleComposition[]> {
  const { rows } = await pool.query<{ project_id: string; role_id: string; spec: unknown }>(
    "SELECT project_id, role_id, spec FROM role_settings_current WHERE spec IS NOT NULL");
  return rows.flatMap(r => {
    const parsed = roleSettingsSpecSchema.safeParse(r.spec);
    return parsed.success ? [{ projectId: r.project_id, roleId: r.role_id, settings: parsed.data }] : [];
  });
}
