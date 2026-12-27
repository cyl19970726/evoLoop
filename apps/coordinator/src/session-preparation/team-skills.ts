import type { Principal } from "@evoloop/contracts";
import { isOwnSessionScope } from "@evoloop/contracts/own-session-store";
import { defaultRoleSkillSelection, skillReferenceMatches, type TeamSkillsView } from "@evoloop/contracts/role-skills";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { WorkflowService } from "@evoloop/core";
import { codexReads } from "./role-runtime-view.js";
import { decideDiscovered, discoverSkills } from "./role-skills.js";
import { currentSkillCommit } from "./skills.js";

/**
 * Which skills were given by name to each usable Role, and which of those are not there: the business skills of its settings and what its runtime
 * selection adds. `roleRuntimeView` says all that one Role's Sessions load and asks the running engine for it; this is for a page about all of them.
 */
export interface TeamSkillsDeps {
  service: Pick<WorkflowService, "listRoles" | "listRoleRuntimeRevisions" | "listRuntimeSessions">;
  /** The settings are held for some seconds: whoever reads because they changed would be told the old ones, and nothing says it once more. */
  fresh(): Promise<void>;
  skillRoots(projectId: string, roleId: string): Promise<{ businessRoot: string; businessPaths: readonly string[] }>;
  home: string;
}

const given = new Set(["business", "added"]);
/** Said to be missing only when it was looked for where it would be: `pdf` may come with the engine, and `project:x` needs a work directory. */
const placeOf = /^(evoloop|project|personal):(.+)$/;

export async function teamSkills({ service, fresh, skillRoots, home }: TeamSkillsDeps, principal: Principal, projectId: string): Promise<TeamSkillsView> {
  await fresh();
  const roles: RoleRecord[] = [];
  for (let after: string | undefined; ;) {
    const page = await service.listRoles(principal, projectId, 100, after);
    roles.push(...page.items.filter(role => role.state !== "retired" && role.state !== "rejected"));
    if (!page.nextCursor) break;
    after = page.nextCursor;
  }
  const sessions = (await service.listRuntimeSessions(principal, projectId)).filter(session => !isOwnSessionScope(session.authorizationScope))
    .sort((a, b) => Number(a.state === "closed") - Number(b.state === "closed") || b.updatedAt.localeCompare(a.updatedAt));
  const items: TeamSkillsView["items"] = [];
  let commit: Promise<string | null> | null = null;
  // One after another: a reading for a page, beside the work of the service.
  for (const { id } of roles) {
    const runs = (await service.listRoleRuntimeRevisions(principal, projectId, id)).at(-1), selection = runs?.skills ?? defaultRoleSkillSelection();
    const roots = await skillRoots(projectId, id), cwd = selection.add.length ? sessions.find(session => session.roleId === id)?.cwd ?? null : null;
    commit ??= currentSkillCommit(roots.businessRoot).catch(() => null);
    const found = await discoverSkills({ ...roots, cwd, home: selection.add.length ? home : null }), skills = runs?.provider === "codex" ? found.skills.filter(codexReads) : found.skills;
    const business = roots.businessPaths.map(path => path.split("/").at(-2)!).filter(name => !skills.some(skill => skill.source === "evoloop" && (skill.name === name || skill.location === `.agents/skills/${name}`)));
    const added = selection.add.filter(reference => !skills.some(skill => skillReferenceMatches(reference, skill)))
      .flatMap(reference => { const place = placeOf.exec(reference); return place && (place[1] !== "project" || cwd) ? [place[2]!] : []; });
    items.push({ roleId: id, missing: [...new Set([...business, ...added])],
      skills: skills.filter(skill => given.has(decideDiscovered(skill, selection).reason)).map(({ name, source, description, contentHash }) => ({ name, source, description, contentHash })) });
  }
  return { commit: await (commit ?? null), items };
}
