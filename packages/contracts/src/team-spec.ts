import { z } from "zod";

// The team manifest (`team.yml`): who is on the team and who may reach whom. Its own module so the workbench's first
// load, which imports ./team.ts for the dispatch and handoff commands, does not carry it (see ./manifests.ts).
const id = z.uuid();
const name = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const actor = z.string().trim().min(1).max(240);
const reason = z.string().trim().min(1).max(4000);
const base = { projectId: id, operationId: id };
const member = z.strictObject({ name, roleId: id, actorId: actor, sessionId: id.optional() });
const via = z.enum(["direct", "task", "deny"]);
const route = z.strictObject({ from: name, to: name, via });
const roleRoute = z.strictObject({ fromRoleId: id, toRoleId: id, via });

/** Names distinguish two instances of the same Role. No wildcard, transitive or reverse grants. */
export const teamSchema = z.strictObject({
  members: z.array(member).min(1).max(200), routes: z.array(route).max(2000),
  roleRoutes: z.array(roleRoute).max(2000).optional(),
}).superRefine(({ members, routes, roleRoutes }, ctx) => {
  const names = new Set(members.map(m => m.name));
  for (const key of ["name", "actorId", "sessionId"] as const) {
    const values = members.map(m => m[key]).filter(v => v !== undefined);
    if (new Set(values).size !== values.length)
      ctx.addIssue({ code: "custom", path: ["members"], message: "Duplicate " + key });
  }
  const roles = new Set(members.map(m => m.roleId));
  const pairs = new Set<string>();
  roleRoutes?.forEach(({ fromRoleId, toRoleId }, i) => {
    const key = fromRoleId + ":" + toRoleId;
    if (!roles.has(fromRoleId) || !roles.has(toRoleId) || pairs.has(key))
      ctx.addIssue({ code: "custom", path: ["roleRoutes", i], message: "Use registered Role IDs and one rule per direction" });
    pairs.add(key);
  });
  const seen = new Set<string>();
  routes.forEach(({ from, to }, i) => {
    const key = from + ":" + to;
    if (from === to || !names.has(from) || !names.has(to) || seen.has(key))
      ctx.addIssue({ code: "custom", path: ["routes", i], message: "Use two different registered names and one rule per direction" });
    seen.add(key);
  });
});
export type Team = z.infer<typeof teamSchema>;
export type Member = Team["members"][number];
/** Written from `team.yml`; parsed through `manifestCommandSchema`, not the shared `commandSchema` (see ./manifests.ts). */
export const teamConfigureCommandSchema = z.strictObject({ ...base, type: z.literal("team.configure"),
  expectedVersion: z.number().int().nonnegative(), spec: teamSchema.nullable(), reason });
export type TeamConfigureCommand = z.infer<typeof teamConfigureCommandSchema>;
