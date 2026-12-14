import { z } from "zod";

const id = z.uuid();
const name = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const actor = z.string().trim().min(1).max(240);
const reason = z.string().trim().min(1).max(4000);
const version = z.number().int().positive();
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
export const teamCommands = [
  z.strictObject({ ...base, type: z.literal("team.configure"), expectedVersion: z.number().int().nonnegative(), spec: teamSchema.nullable(), reason }),
  z.strictObject({ ...base, type: z.literal("team.dispatch"), expectedTeamVersion: version, to: name, taskId: id, expectedTaskVersion: version, reason }),
  z.strictObject({ ...base, type: z.literal("task.handoff.respond"), taskId: id, expectedVersion: version,
    action: z.enum(["accept", "return", "submit"]), evidence: reason }),
  z.strictObject({ ...base, type: z.literal("task.handoff.approve"), taskId: id, expectedVersion: version, reason }),
  z.strictObject({ ...base, type: z.literal("task.handoff.sendBack"), taskId: id, expectedVersion: version, conditionNumber: version, reason }),
  z.strictObject({ ...base, type: z.literal("task.handoff.release"), taskId: id, expectedVersion: version, reason }),
] as const;
export type TeamCommand = z.infer<(typeof teamCommands)[number]>;
export interface TeamRevision {
  projectId: string; version: number; spec: Team | null; actorId: string; reason: string; at: string;
}
export interface Handoff {
  projectId: string; taskId: string; taskRevisionId: string; version: number; teamVersion: number;
  recipientActorId: string; assignedBy: string; actorId: string; at: string; note: string;
  state: "assigned" | "accepted" | "returned" | "submitted" | "released" | "reviewed";
  deliveryId?: string;
}
export interface TeamReader {
  current(): Promise<TeamRevision | null>;
  handoff(taskId: string): Promise<Handoff | null>;
  history(taskId: string, before: number | null, limit: number): Promise<Handoff[]>;
  inbox(actorId: string, after: string | null, limit: number): Promise<Array<Handoff & { title: string; stale: boolean }>>;
}
export interface TeamTransaction extends TeamReader {
  isPendingReview(taskId: string, version: number): Promise<boolean>;
  hasResidentEntry(taskId: string): Promise<boolean>;
  configure(revision: TeamRevision): Promise<void>;
  append(handoff: Handoff): Promise<void>;
}
