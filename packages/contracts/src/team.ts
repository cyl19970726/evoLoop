import { z } from "zod";

const id = z.uuid();
const name = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const reason = z.string().trim().min(1).max(4000);
const version = z.number().int().positive();
const base = { projectId: id, operationId: id };
export type { Team, Member } from "./team-spec.js";
export const teamCommands = [
  z.strictObject({ ...base, type: z.literal("team.dispatch"), expectedTeamVersion: version, to: name, taskId: id, expectedTaskVersion: version, reason }),
  z.strictObject({ ...base, type: z.literal("task.handoff.respond"), taskId: id, expectedVersion: version,
    action: z.enum(["accept", "return", "submit"]), evidence: reason }),
  z.strictObject({ ...base, type: z.literal("task.handoff.approve"), taskId: id, expectedVersion: version, reason }),
  z.strictObject({ ...base, type: z.literal("task.handoff.sendBack"), taskId: id, expectedVersion: version, conditionNumber: version, reason }),
  z.strictObject({ ...base, type: z.literal("task.handoff.release"), taskId: id, expectedVersion: version, reason }),
] as const;
export type TeamCommand = z.infer<(typeof teamCommands)[number]> | import("./team-spec.js").TeamConfigureCommand;
export interface TeamRevision {
  projectId: string; version: number; spec: import("./team-spec.js").Team | null; actorId: string; reason: string; at: string;
}
export interface Handoff {
  projectId: string; taskId: string; taskRevisionId: string; version: number; teamVersion: number;
  recipientActorId: string; assignedBy: string; actorId: string; at: string; note: string;
  state: "assigned" | "accepted" | "returned" | "submitted" | "released" | "reviewed";
  deliveryId?: string;
}
export interface TeamReader {
  /** The latest revision. Throws `TEAM_UNREADABLE` when a newer version wrote it in a way this one cannot read: never answered as a cleared team. */
  current(): Promise<TeamRevision | null>;
  /** Only the latest revision's number, whether or not this version can read what it says. */
  version(): Promise<number | null>;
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
