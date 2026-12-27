// The applied settings of role.yml (skills, can, runtime) decide, for their Role, the private file's business skill
// paths, the models of its runtime grants and which engineering action grants its members may use. Roles without
// settings keep the file. Identities, work directories, repositories and tokens are never taken from here.
import type { Pool } from "pg";
import { roleSettingsSpecSchema, roleSkillPath, type RoleSettingsSpec } from "@evoloop/contracts/role-settings";
import { unreadableParts } from "@evoloop/contracts/team-spec";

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

/** A Role whose latest settings this version cannot read, as a newer one may have written them. `narrows`: a `can` stands in them. `retired`: it is retired or was rejected. */
export interface UnreadableRole { projectId: string; roleId: string; version: number; part: string; narrows: boolean; retired?: true }

/** The projects whose team or a Role of it has settings this version cannot read. Not a Role that is retired or was rejected: it is given no work, and this version could not clear them. */
export const unreadableProjects = (teams: ReadonlyArray<{ projectId: string }>, roles: readonly UnreadableRole[]): string[] =>
  [...new Set([...teams, ...roles.filter(role => !role.retired)].map(part => part.projectId))];

/** Where the settings of each Role come from, as the service's log says it: what cannot be read apart, and never as one that uses the private file. */
export function roleSourceLines(roles: readonly RoleComposition[], unreadable: readonly UnreadableRole[]): { warnings: string[]; summary: string } {
  const key = (r: { projectId: string; roleId: string }) => `${r.projectId}/${r.roleId}`, unread = new Set(unreadable.map(key));
  const read = roles.filter(r => !unread.has(key(r))).map(r => `${key(r)}:${Object.keys(r.settings).sort().join("+")}`).sort();
  const apart = unread.size ? ", except those named above whose settings cannot be read" : "";
  return {
    warnings: unreadable.map(u => `Role settings for project ${u.projectId}, Role ${u.roleId}: revision ${u.version} has a part this version cannot read (${u.part}); ` +
      "until the service runs on a version that can read it, its skills and models come from the private file" +
      (u.narrows ? ", and its `can` lets no action grant through." : ". It declares no `can`: its action grants stay as they are.")),
    summary: read.length ? `Role settings from role.yml (project/Role: fields): ${read.join(", ")}; other Roles use the private file${apart}.`
      : `Role settings: every Role uses the private integrations file for skills, models and action grants${apart}.`,
  };
}

/**
 * The current settings of every Role that has them, read for the coordinator's snapshot. Of settings it cannot read, the private file stands for
 * the skills and models; their `can` narrowed something, so it lets nothing through until they can be read again. Nothing older stands in.
 */
export async function readRoleCompositions(pool: Pool, unreadable?: UnreadableRole[]): Promise<RoleComposition[]> {
  const { rows } = await pool.query<{ project_id: string; role_id: string; version: number; spec: unknown; state: string }>(
    "SELECT c.project_id, c.role_id, c.version, c.spec, d.state FROM role_settings_current c JOIN role_definition d ON d.project_id=c.project_id AND d.role_id=c.role_id WHERE c.spec IS NOT NULL");
  return rows.flatMap(r => {
    const parsed = roleSettingsSpecSchema.safeParse(r.spec), role = { projectId: r.project_id, roleId: r.role_id };
    if (parsed.success) return [{ ...role, settings: parsed.data }];
    const narrows = (r.spec as { can?: unknown } | null)?.can !== undefined;
    unreadable?.push({ ...role, version: r.version, part: unreadableParts(parsed.error), narrows, ...(r.state === "retired" || r.state === "rejected" ? { retired: true as const } : {}) });
    return narrows ? [{ ...role, settings: { can: [] } }] : [];
  });
}
