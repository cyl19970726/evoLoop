import { z } from "zod";
import { capabilityNeedsSchema } from "./capabilities.js";

// The operating part of `role.yml`: which business skills the Role's Sessions read, which engineering action
// categories its members may be granted, and which runtime and models it runs on. Kept apart from the Role proposal
// (`role.propose`/`role.revise`), which is the Role's responsibility and is decided; these are set by management like
// team.yml and flows. Identities, tokens, work directories and repositories stay in the private file on purpose.
// Its own module, parsed through `manifestCommandSchema`, so the workbench's first load does not carry it.
const id = z.uuid();

/** Engineering action categories (the action types of the private `residentQueue.actionGrants`). */
export const roleActionCategories = ["worktree.write", "git.commit", "git.push", "pr.create", "pr.review", "pr.merge", "deployment"] as const;
export type RoleActionCategory = typeof roleActionCategories[number];
const unique = <T>(values: T[]) => new Set(values).size === values.length;

export const roleSettingsSpecSchema = z.strictObject({
  /** Business skills by name (`.agents/skills/<name>/SKILL.md` of the source checkout); replaces the private `runtime.roleSkills` entry. */
  skills: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).min(1).max(12).refine(unique, "Skills must be unique").optional(),
  /**
   * The categories a member of this Role may be granted. A private action grant to a member whose Role does not list
   * its category is not used. It never grants anything by itself: the grant (identity, repository, worktree) stays private.
   */
  can: z.array(z.enum(roleActionCategories)).max(roleActionCategories.length).refine(unique, "Categories must be unique").optional(),
  runtime: z.strictObject({
    /** The runtime the Role is bound to at its first Session; a Session of another runtime is refused. */
    provider: z.enum(["codex", "claude"]).optional(),
    /** Models the Role's Sessions may use; replaces the models of the private runtime grants of this Role. */
    models: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/)).min(1).max(12).refine(unique, "Models must be unique").optional(),
  }).refine(r => r.provider !== undefined || r.models !== undefined, "Name a provider or models").optional(),
  /** What every piece of this Role's work needs of whoever does it (DEC-075); a Task may add to it. Not written: nothing is checked. */
  needs: capabilityNeedsSchema.refine(unique, "Capabilities must be unique").optional(),
}).refine(s => s.skills !== undefined || s.can !== undefined || s.runtime !== undefined || s.needs !== undefined, "Set skills, can, runtime or needs");
export type RoleSettingsSpec = z.infer<typeof roleSettingsSpecSchema>;
export const roleSkillPath = (name: string) => `.agents/skills/${name}/SKILL.md`;

/** Written from the `skills`, `can`, `runtime` and `needs` of `role.yml`; `spec: null` clears them and the private file applies again. */
export const roleSettingsCommandSchema = z.strictObject({
  projectId: id, operationId: id, type: z.literal("role.settings.configure"), roleId: id,
  expectedVersion: z.number().int().min(0), spec: roleSettingsSpecSchema.nullable(), reason: z.string().trim().min(1).max(4000),
});
export type RoleSettingsCommand = z.infer<typeof roleSettingsCommandSchema>;

export interface RoleSettingsRevision {
  projectId: string; roleId: string; version: number; spec: RoleSettingsSpec | null; actorId: string; reason: string; at: string;
}
export interface RoleSettingsReader {
  /** The latest revision of every Role that has one, cleared ones included (spec null). */
  current(): Promise<RoleSettingsRevision[]>;
}
export interface RoleSettingsTransaction extends RoleSettingsReader {
  get(roleId: string): Promise<RoleSettingsRevision | null>;
  configure(revision: RoleSettingsRevision): Promise<void>;
}
