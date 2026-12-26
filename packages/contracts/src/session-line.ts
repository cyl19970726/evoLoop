import { z } from "zod";

const id = z.uuid();
const note = z.string().trim().min(1).max(4000);
const version = z.number().int().positive();
const base = { projectId: id, operationId: id };

/**
 * Session line (DEC-045 Q1). The Leader appends, moves one step and removes; the line pump drives the entry at the head
 * through advance/suspend/withdraw. Every command needs review authority.
 */
export const sessionLineCommands = [
  z.strictObject({ ...base, type: z.literal("line.append"), sessionId: id, taskId: id, expectedTaskVersion: version,
    source: z.enum(["leader", "schedule", "task_timing"]).default("leader"), scheduleId: id.optional(), reason: note }),
  z.strictObject({ ...base, type: z.literal("line.move"), entryId: id, expectedVersion: version, direction: z.enum(["forward", "back"]) }),
  z.strictObject({ ...base, type: z.literal("line.remove"), entryId: id, expectedVersion: version, reason: note }),
  z.strictObject({ ...base, type: z.literal("line.resume"), entryId: id, expectedVersion: version, reason: note }),
  // The pump's steps for the entry at the head. Operation ids are fixed by the entry and the attempt so every step replays safely.
  z.strictObject({ ...base, type: z.literal("line.begin"), entryId: id, expectedVersion: version,
    assignOperationId: id, startOperationId: id, reassignOperationId: id, reserveOperationId: id, messageId: id }),
  // A refusal that only meant "wait" is journalled under its operation id: retrying registers fresh ids for the same step.
  z.strictObject({ ...base, type: z.literal("line.retry"), entryId: id, expectedVersion: version,
    assignOperationId: id, startOperationId: id, reassignOperationId: id, reserveOperationId: id }),
  z.strictObject({ ...base, type: z.literal("line.runEnded"), entryId: id, expectedVersion: version, runState: z.enum(["completed", "failed", "interrupted"]) }),
  z.strictObject({ ...base, type: z.literal("line.advance"), entryId: id, expectedVersion: version, to: z.enum(["confirm", "start"]) }),
  z.strictObject({ ...base, type: z.literal("line.started"), entryId: id, expectedVersion: version, runId: id }),
  z.strictObject({ ...base, type: z.literal("line.suspend"), entryId: id, expectedVersion: version,
    code: z.string().trim().min(1).max(100), reason: note }),
  z.strictObject({ ...base, type: z.literal("line.withdrawReturned"), entryId: id, expectedVersion: version, reason: note }),
] as const;
export type SessionLineCommand = z.infer<(typeof sessionLineCommands)[number]>;

export type SessionLineEntryState = "queued" | "suspended" | "starting" | "started" | "withdrawn";
export type SessionLineStep = "assign" | "confirm" | "start";
export interface SessionLine { projectId: string; sessionId: string; controllerActorId: string; version: number; createdAt: string; updatedAt: string }
export interface SessionLineEntry {
  pinnedActorId?: string | null;
  projectId: string; id: string; sessionId: string; taskId: string; position: number; state: SessionLineEntryState;
  step: SessionLineStep | null; attempt: number; stepTry: number;
  assignOperationId: string | null; startOperationId: string | null; reassignOperationId: string | null; reserveOperationId: string | null; messageId: string | null;
  suspendReason: string | null; withdrawnReason: string | null;
  source: "leader" | "schedule" | "rework" | "task_timing"; sourceActorId: string; scheduleId: string | null;
  /** Internal rework entries cite the exact failed/unused observation and Delivery that created them. */
  reworkObservationId: string | null; reworkDeliveryId: string | null; releaseRule: "run_end";
  /** Set instead of `reworkObservationId` when a `bad` record of real use sent the Delivery back (migration 200). */
  reworkLiveUseId?: string | null;
  runId: string | null; runEndedAt: string | null; version: number; appendedAt: string; updatedAt: string;
}
export interface SessionLineEvent {
  projectId: string; seq: number; sessionId: string; entryId: string | null; taskId: string | null; kind: string;
  detail: Record<string, unknown>; actorId: string; at: string;
}
export interface SessionLineReader {
  getSessionLine(sessionId: string): Promise<SessionLine | null>;
  listSessionLineEntries(sessionId: string, includeEnded?: boolean): Promise<SessionLineEntry[]>;
  /** Only what the pump still has to act on: queued, suspended and starting entries, plus started ones whose Run end is not yet recorded. */
  listUnfinishedSessionLineEntries(sessionId: string): Promise<SessionLineEntry[]>;
  getSessionLineEntry(entryId: string): Promise<SessionLineEntry | null>;
  listSessionLines(): Promise<SessionLine[]>;
  /** The Session has a Run that has not ended (requested, dispatching, running or unknown). */
  sessionHasLiveRun(sessionId: string): Promise<boolean>;
  /** A message queued for the Session was created before this time, and nothing holds it back but what passes by itself. */
  hasOlderQueuedMessage(sessionId: string, before: string): Promise<boolean>;
  /** How long, between these times, nothing could reach the Session: its provider was paused or the instance wound down. In milliseconds. */
  sessionPausedMs(sessionId: string, from: string, until: string): Promise<number>;
  listSessionLineEvents(afterSeq: number, limit: number, sessionId?: string): Promise<SessionLineEvent[]>;
  /** The live entry (queued, suspended or starting) holding this Task, if any. */
  getLiveSessionLineEntryForTask(taskId: string): Promise<SessionLineEntry | null>;
  /** The message is the confirmation request, of any attempt, of an entry of this Task that has left this Session's line. */
  isWithdrawnEntryRequest(sessionId: string, taskId: string, messageId: string): Promise<boolean>;
  /** How each of these Runs was taken into a line, by run id; a Run no entry names is absent. */
  listRunDispatches?(runIds: string[]): Promise<Map<string, import("./session-timeline.js").RunDispatch>>;
}
export interface SessionLineTransaction extends SessionLineReader {
  insertSessionLine(value: SessionLine): Promise<void>;
  touchSessionLine(sessionId: string, expectedVersion: number, at: string): Promise<void>;
  /** Append at the tail (position = last + 1). */
  insertSessionLineEntry(value: Omit<SessionLineEntry, "position">): Promise<SessionLineEntry>;
  updateSessionLineEntry(value: SessionLineEntry, expectedVersion: number): Promise<void>;
  /** Exchange positions with the nearest neighbour that has not ended; false at the end of the line. */
  swapSessionLineEntry(entryId: string, direction: "forward" | "back", at: string): Promise<boolean>;
  appendSessionLineEvent(value: Omit<SessionLineEvent, "seq">): Promise<void>;
  /** QUEUED_IN_SESSION_LINE unless the call is one of the entry's own registered line operations. */
  assertNotQueuedInLine(taskId: string, operationId: string): Promise<void>;
}
