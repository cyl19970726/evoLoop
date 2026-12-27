import { z } from "zod";
import { attachmentIds } from "./session-media.js";
import { messageTaskContext, type MessageTaskContext, type SessionMessageDispatchGrant } from "./session-messages.js";

export interface DirectInputGrant extends SessionMessageDispatchGrant {
  canSteer: boolean;
  canStart: boolean;
}

/** One user submission. A steer is attached to the original Run or message processing. */
export const directInputCommand = z.strictObject({
  inputId: z.uuid(), operationId: z.uuid(),
  content: z.string().trim().min(1).max(16000),
  context: messageTaskContext.optional(),
  expectedTurnId: z.string().trim().min(1).max(256).nullable(),
  /** Attachments uploaded to this Session (images go to the runtime as image input; other files into the workdir). */
  attachmentIds: attachmentIds.optional(),
  /**
   * Make this steer carry a queued ordinary message of the same sender and Session ("say it now"): the message keeps its place in the queue until the
   * runtime accepts the steer, which cancels it in the same transaction; a refusal leaves it queued and nothing else is saved. Same text as the message.
   */
  fromMessageId: z.uuid().optional(),
});
export type DirectInputCommand = z.infer<typeof directInputCommand>;
export type DirectInputState = "pending" | "attempted" | "accepted" | "rejected" | "unknown";
export type DirectInputSource = { kind: "run" | "message"; id: string; processingId: string | null };
export interface DirectInputRecord {
  projectId: string; sessionId: string; inputId: string; operationId: string;
  actorId: string; content: string; mode: "steer" | "start";
  context?: MessageTaskContext;
  senderOrigin?: "hub";
  source: DirectInputSource; expectedTurnId: string | null; actualTurnId: string | null;
  nativeItemId: string | null; state: DirectInputState; reason: string | null;
  version: number; createdAt: string; updatedAt: string;
  /** The queued ordinary message this steer carries (an interjection); it is cancelled when the steer is accepted. Absent for an ordinary input. */
  fromMessageId?: string | null;
  /** Set on a refused steer whose text was saved as one queued ordinary message: that message has the same ID as the input. */
  queuedMessageId?: string | null;
}
/** Public receipt never contains native tool output or private model reasoning. */
export type DirectInputReceipt = Omit<DirectInputRecord, "content">;
export const publicDirectInput = ({content: _content, ...receipt}: DirectInputRecord): DirectInputReceipt => receipt;
export interface DirectInputCapability {
  available: boolean; mode: "steer" | "start" | null; expectedTurnId: string | null;
  reasonCode: string; observedAt: string;
  /** Only when the reason is that the Session is stopped or recovering: offer the release exactly when true. */
  canRelease?: boolean;
  /** Then also: it gets going again without anybody doing anything (RecoveryHold). */
  recovers?: true;
  /** And what the model service is paused for (RecoveryHold). */
  pausedFor?: "quota" | "login";
  /** Which authorization or condition is missing, in words, when the grant is the reason. */
  detail?: string;
}
