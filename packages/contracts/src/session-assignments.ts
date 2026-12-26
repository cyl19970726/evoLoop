import { z } from "zod";
import { sessionTargetSchema, type SessionTarget } from "./session-work.js";
import { sessionIdentityCommand, type SessionIdentity, type IdentityColor, type IdentityMark } from "./session-identity.js";

const id = z.uuid();
const note = z.string().trim().min(1).max(4000);
const version = z.number().int().nonnegative();
const base = { projectId: id, operationId: id };

export const sessionAssignmentCommands = [
  sessionIdentityCommand,
  z.strictObject({ ...base, type: z.literal("session.profile.set"), target: sessionTargetSchema,
    expectedVersion: version, displayName: z.string().trim().min(1).max(240), purpose: z.string().trim().max(4000),
    membership: z.enum(["current", "historical", "unclassified"]), tenure: z.enum(["resident", "temporary", "unknown"]), reason: note }),
  z.strictObject({ ...base, type: z.literal("task.assignment.set"), taskId: id, expectedTaskVersion: z.number().int().positive(),
    target: sessionTargetSchema, recipientActorId: z.string().trim().min(1).max(240).nullable(), expectedVersion: version, reason: note }),
  z.strictObject({ ...base, type: z.literal("task.assignment.acknowledge"), taskId: id,
    expectedVersion: z.number().int().positive(), expectedTaskVersion: z.number().int().positive(),
    evidence: note, sourceRef: z.string().trim().min(1).max(4000).nullable().optional(),
    // Execution confirmation (DEC-045 Q1, lifecycle IT-2): confirm with a short plan, or return naming what is missing.
    verdict: z.enum(["confirm", "return"]).optional(), plan: z.string().trim().min(1).max(4000).optional(),
    missing: z.array(z.string().trim().min(1).max(1000)).max(20).optional(), expectedRevisionId: z.uuid().optional() }),
  z.strictObject({ ...base, type: z.literal("task.assignment.observeAcceptance"), taskId: id,
    expectedVersion: z.number().int().positive(), expectedTaskVersion: z.number().int().positive(),
    evidence: note, sourceRef: z.string().trim().min(1).max(4000).nullable().optional() }),
  z.strictObject({ ...base, type: z.literal("task.assignment.release"), taskId: id,
    expectedVersion: z.number().int().positive(), reason: note }),
] as const;
export type SessionAssignmentCommand = z.infer<(typeof sessionAssignmentCommands)[number]>;
export interface SessionProfileRecord {
  projectId: string; target: SessionTarget; version: number; displayName: string | null; purpose: string | null;
  membership: "current" | "historical" | "unclassified" | null; tenure: "resident" | "temporary" | "unknown" | null;
  identityColor?: IdentityColor | null; identityMark?: IdentityMark | null;
  actorId: string; reason: string; updatedAt: string;
}
/** Whether whoever was assigned the Task was told of it. Worked out when it is read, saved nowhere. */
export interface AssignmentNotice {
  /** none: nobody was told. undelivered: what tells them still waits, failed, or may never have begun. delivered: the Turn that tells them began; not confirmed yet. confirmed: they took it on. A Delivery sent back since is to be told anew. */
  state: "none" | "undelivered" | "delivered" | "confirmed";
  /** The state in words, for whoever reads the answer as it is. Not to be compared: that is what `state` is for. */
  words: string;
  /** What tells them: the notice of a direct assignment, the Session line's request for confirmation, or a Run. */
  by: "message" | "line" | "run" | null;
  messageId: string | null;
  /** For none and undelivered: why, in words. For delivered: only why the Session line stopped waiting, or that the outcome of that Turn is not known. */
  reason: string | null;
}
export interface TaskSessionAssignment {
  projectId: string; taskId: string; version: number; taskRevisionId: string; target: SessionTarget;
  recipientActorId: string | null; state: "assigned" | "accepted" | "released";
  ack: { method: "direct" | "lead-observed"; actorId: string | null; observerActorId: string;
    evidence: string; sourceRef: string | null; at: string } | null;
  actorId: string; reason: string; updatedAt: string;
  /** Only where a person or an agent reads the assignment; never on a released one. */
  notice?: AssignmentNotice;
}
export interface AssignmentConfirmation {
  projectId: string; taskId: string; assignmentVersion: number; verdict: "confirm" | "return"; plan: string | null;
  missing: string[]; expectedRevisionId: string; actorId: string; at: string;
}
export interface SessionAssignmentPage<T> { items: T[]; nextCursor: string | null }
export interface SessionAssignmentReader {
  getSessionIdentity(target: SessionTarget): Promise<SessionIdentity | null>;
  getSessionProfile(target: SessionTarget): Promise<SessionProfileRecord | null>;
  listSessionProfileHistory(target: SessionTarget, limit: number, cursor?: string): Promise<SessionAssignmentPage<SessionProfileRecord>>;
  getTaskSessionAssignment(taskId: string): Promise<TaskSessionAssignment | null>;
  listTaskSessionAssignments(target: SessionTarget, limit: number, cursor?: string): Promise<SessionAssignmentPage<TaskSessionAssignment>>;
  listTaskSessionAssignmentHistory(taskId: string, limit: number, cursor?: string): Promise<SessionAssignmentPage<TaskSessionAssignment>>;
  getAssignmentConfirmation(taskId: string, assignmentVersion: number): Promise<AssignmentConfirmation | null>;
  /** By Task; asked once for all of them. A Task without an assignment in force is not in it. */
  readAssignmentNotices?(taskIds: string[]): Promise<Map<string, AssignmentNotice>>;
}
export interface SessionAssignmentTransaction extends SessionAssignmentReader {
  saveSessionIdentity(value: SessionIdentity, expectedVersion: number): Promise<void>;
  saveSessionProfile(value: SessionProfileRecord, expectedVersion: number): Promise<void>;
  saveTaskSessionAssignment(value: TaskSessionAssignment, expectedVersion: number): Promise<void>;
  /** Refuse reassignment/release while an unresolved Run or active queue claim owns the Task. */
  assertTaskAssignmentMovable(taskId: string): Promise<void>;
  saveAssignmentConfirmation(value: AssignmentConfirmation): Promise<void>;
}
