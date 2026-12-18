import { z } from "zod";

// The team manifest (`team.yml`): who is on the team and who may reach whom. Its own module so the workbench's first
// load, which imports ./team.ts for the dispatch and handoff commands, does not carry it (see ./manifests.ts).
const id = z.uuid();
const name = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const actor = z.string().trim().min(1).max(240);
const reason = z.string().trim().min(1).max(4000);
const base = { projectId: id, operationId: id };
/**
 * `primary`: for a Role several members share, the member whose identity is the Role's resident-queue actor. A Role
 * with one member identity needs no mark; a shared Role without one keeps the private `residentQueue.roleActors` entry.
 */
const member = z.strictObject({ name, roleId: id, actorId: actor, sessionId: id.optional(), primary: z.boolean().optional() });
const via = z.enum(["direct", "task", "deny"]);
const route = z.strictObject({ from: name, to: name, via });
const roleRoute = z.strictObject({ fromRoleId: id, toRoleId: id, via });
/**
 * Who may message whom directly (DEC-045 messages and steering). Replaces the private `sessionMessages.grants` and
 * `directInputs.grants` of the project once present.
 * - `between` + `within: task`: these members message each other only inside a Task both take part in;
 *   `within: project`: at any time (an explicit grant each way).
 * - `from` + `to`: each sender (a member name, or an identity that is not a member, such as the owner) may message the
 *   `to` member's Session at any time; `steer` adds interrupting its running turn, `start` starting a turn on it.
 */
const channel = z.union([
  z.strictObject({ between: z.array(name).min(2).max(50), within: z.enum(["task", "project"]) }),
  z.strictObject({ from: z.array(actor).min(1).max(50), to: name, steer: z.boolean().default(false), start: z.boolean().default(false) }),
]);
/**
 * Who receives the project's result-notice packets, sent by which identity, and which: `all` (immediate notices at
 * once, digest notices batched) or `immediate` (only immediate notices; the rest stay for the daily summary).
 * Replaces the private `leaderResultNotices.targets` entry of the project once present.
 */
const notices = z.strictObject({ to: name, sender: actor, level: z.enum(["all", "immediate"]).default("all") });

/** Names distinguish two instances of the same Role. No wildcard, transitive or reverse grants. */
export const teamSchema = z.strictObject({
  members: z.array(member).min(1).max(200), routes: z.array(route).max(2000),
  roleRoutes: z.array(roleRoute).max(2000).optional(),
  channels: z.array(channel).max(200).optional(),
  notices: notices.optional(),
}).superRefine(({ members, routes, roleRoutes, channels, notices }, ctx) => {
  const names = new Set(members.map(m => m.name));
  for (const key of ["name", "sessionId"] as const) {
    const values = members.map(m => m[key]).filter(v => v !== undefined);
    if (new Set(values).size !== values.length)
      ctx.addIssue({ code: "custom", path: ["members"], message: "Duplicate " + key });
  }
  // One identity may sign for several seats of one Role (two check Sessions, say): each such member is its own seat,
  // so each needs its own Session. Any other repeat of an identity is a mistake.
  const byActor = new Map<string, z.infer<typeof member>[]>();
  for (const m of members) byActor.set(m.actorId, [...byActor.get(m.actorId) ?? [], m]);
  for (const [actorId, seats] of byActor) if (seats.length > 1 &&
      (new Set(seats.map(m => m.roleId)).size > 1 || seats.some(m => !m.sessionId)))
    ctx.addIssue({ code: "custom", path: ["members"], message: `Identity ${actorId} is on several members: give them one Role and a Session each` });
  const roles = new Set(members.map(m => m.roleId));
  const primaries = members.filter(m => m.primary).map(m => m.roleId);
  if (new Set(primaries).size !== primaries.length)
    ctx.addIssue({ code: "custom", path: ["members"], message: "Mark at most one primary member per Role" });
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
  const byName = new Map(members.map(m => [m.name, m]));
  const bound = (memberName: string) => !!byName.get(memberName)?.sessionId;
  channels?.forEach((c, i) => {
    if ("between" in c) {
      if (c.between.some(n => !names.has(n)) || new Set(c.between).size !== c.between.length)
        ctx.addIssue({ code: "custom", path: ["channels", i, "between"], message: "Use distinct registered member names" });
    } else {
      if (!bound(c.to)) ctx.addIssue({ code: "custom", path: ["channels", i, "to"], message: "Use a member bound to a Session" });
      const target = byName.get(c.to)?.actorId;
      if (c.from.some(f => f === c.to || f === target) || new Set(c.from).size !== c.from.length)
        ctx.addIssue({ code: "custom", path: ["channels", i, "from"], message: "Use distinct senders other than the receiver" });
    }
  });
  if (notices && (!bound(notices.to) || byName.get(notices.to)?.actorId === notices.sender))
    ctx.addIssue({ code: "custom", path: ["notices"], message: "Send notices to a member bound to a Session, from another identity" });
});
export type Team = z.infer<typeof teamSchema>;
export type Member = Team["members"][number];
/** Written from `team.yml`; parsed through `manifestCommandSchema`, not the shared `commandSchema` (see ./manifests.ts). */
export const teamConfigureCommandSchema = z.strictObject({ ...base, type: z.literal("team.configure"),
  expectedVersion: z.number().int().nonnegative(), spec: teamSchema.nullable(), reason });
export type TeamConfigureCommand = z.infer<typeof teamConfigureCommandSchema>;
