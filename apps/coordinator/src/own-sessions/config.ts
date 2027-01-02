import { isAbsolute, resolve, sep } from "node:path";
import { z } from "zod";

/**
 * Private configuration of the owner's own Sessions, written at install with the owner's consent. A mistake here turns the
 * feature off and is reported; the rest of the integrations file still loads.
 */
const absolute = z.string().min(1).max(1024).refine(value => isAbsolute(value) && resolve(value) === value, "must be a normalized absolute path");
const inside = (parent: string, child: string) => child === parent || child.startsWith(parent + sep);
const unique = <T,>(values: readonly T[], key: (value: T) => string) => new Set(values.map(key)).size === values.length;

const repository = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/), name: z.string().trim().min(1).max(100), path: absolute,
  defaultBranch: z.string().min(1).max(250).refine(value => !value.startsWith("-"), "a branch name cannot start with -"),
  /** Run once in a new worktree, as an argument list without a shell. */
  prepare: z.array(z.string().min(1).max(4000)).min(1).max(40).optional(),
});
const model = z.strictObject({ model: z.string().min(1).max(200), name: z.string().trim().min(1).max(100),
  runtime: z.enum(["codex", "claude"]), default: z.boolean().optional(),
  /** When it looks at what another changed: how hard it thinks, and how long it may take. Left out: as hard as its engine has it think by itself, and 20 minutes. */
  review: z.strictObject({ effort: z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]).optional(), minutes: z.number().int().min(5).max(60).optional() }).optional(),
}).refine(value => value.runtime !== "claude" || value.review?.effort !== "minimal", { path: ["review", "effort"], message: "Claude has no such effort" });
const project = z.strictObject({
  projectId: z.uuid(),
  /** The identity that receives the owner's words in these Sessions: one of the identity file, not the owner. */
  actorId: z.string().trim().min(1).max(100),
  /**
   * The owner, for a project `projectOwners` does not name: a person of the identity file who may decide on Sessions and management.
   * It counts for Sessions of one's own, their terminals and their preview tunnel, and nowhere else. Where `projectOwners` names the
   * project too, both must name the same identity.
   */
  ownerActorId: z.string().trim().min(1).max(100).optional(),
  /** Where the service makes worktrees; not inside any repository. */
  root: absolute,
  repositories: z.array(repository).max(50).refine(values => unique(values, v => v.id), "repository ids must be unique"),
  models: z.array(model).min(1).max(40).refine(values => unique(values, v => v.model), "models must be unique"),
  /**
   * Who tries what the pull requests of these Sessions change: an agent identity of the project that signs for itself, not the one
   * above. Left out, a pull request is only shown: no Task is registered, nobody is asked anything, nothing is said to the Session.
   */
  acceptorActorId: z.string().trim().min(1).max(100).optional(),
  terminal: z.boolean().default(false),
  maxOpen: z.number().int().min(1).max(50).default(8),
}).superRefine((value, context) => {
  if (value.repositories.some(r => inside(r.path, value.root) || inside(value.root, r.path)))
    context.addIssue({ code: "custom", path: ["root"], message: "root must be outside every repository, and hold none" });
});
export const ownSessionsConfigurationSchema = z.strictObject({
  projects: z.array(project).max(50).refine(values => unique(values, v => v.projectId), "one entry per project"),
});
export type OwnSessionsProject = z.output<typeof project>;
export type OwnSessionsConfiguration = z.output<typeof ownSessionsConfigurationSchema>;
