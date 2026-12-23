import { z } from "zod";
import { messageTaskContext, type MessageTaskContext, type SessionSendBlockCode } from "./session-messages.js";
import type { SessionKey } from "./session-work.js";

/**
 * Agent seats (DEC-072: the chat follows the agent, the Session follows the work). A seat is one resident agent of a Role; it
 * has a current main Session, and an append-only list of who held it. Interface only so far: see docs/architecture/agent-seats.md.
 */
const id = z.uuid();
const why = z.string().trim().min(1).max(4000);

/** The same form as a `team.yml` member name fits; a Chinese name is also allowed for a seat registered by hand. */
export const seatName = z.string().trim().min(1).max(63);

export const seatRegisterRequest = z.strictObject({ operationId: id, seatId: id, roleId: id, name: seatName,
  sessionId: id.optional(), reason: why });
/** `expectedSeq` is the tenure number the caller read (0: the seat never had a Session). */
export const seatAssignRequest = z.strictObject({ operationId: id, sessionId: id,
  expectedSeq: z.number().int().nonnegative(), reason: why });
/** `messageId` is also the ID of the message (or interjection) the words first become, so the timeline entry can be matched. */
export const seatSendRequest = z.strictObject({ operationId: id, messageId: id,
  content: z.string().trim().min(1).max(16000), context: messageTaskContext.optional(),
  whenBusy: z.enum(["interject", "queue"]).default("interject") });
export const seatMessageCancelRequest = z.strictObject({ operationId: id,
  expectedVersion: z.number().int().positive(), reason: why });
export const seatPlanApplyRequest = z.strictObject({ operationId: id, hash: z.string().regex(/^[a-f0-9]{64}$/) });
export type SeatRegisterRequest = z.infer<typeof seatRegisterRequest>;
export type SeatAssignRequest = z.infer<typeof seatAssignRequest>;
export type SeatSendRequest = z.infer<typeof seatSendRequest>;

/** Refusals that save nothing. A missing seat or message is NOT_FOUND; a missing right is FORBIDDEN. */
export const seatErrorCodes = ["SEAT_NAME_TAKEN", "SEAT_ROLE_MISMATCH", "SEAT_SESSION_TAKEN", "SEAT_SESSION_UNUSABLE",
  "SEAT_CHANGED", "SEAT_MESSAGE_CONFLICT", "SEAT_MESSAGE_NOT_HELD", "SEAT_PLAN_CHANGED"] as const;
export type SeatErrorCode = typeof seatErrorCodes[number];

/** `register`/`assign`: by the seat commands. `team`: a later team.yml moved the member. `history`: read from old team revisions. */
export type SeatTenureSource = "register" | "assign" | "team" | "history";
export interface SeatTenure {
  seq: number; sessionId: string; startedAt: string; by: string; reason: string;
  source: SeatTenureSource; teamVersion: number | null;
}

/** Why words for a seat are kept by the service and not yet in any Session. */
export type SeatHoldCode = SessionSendBlockCode | "SEAT_NO_SESSION" | "SESSION_MESSAGES_UNAVAILABLE" |
  "MESSAGE_GRANT_MISSING" | "MESSAGE_ROUTE_DENIED" | "SENDER_UNAVAILABLE" | "EARLIER_MESSAGE_HELD";
export interface SeatBlock {
  code: SeatHoldCode;
  /** In plain words. */
  reason: string;
  /** What someone can do about it, each one sentence. */
  actions: string[];
}
/** Why words already in the Session's queue are not being read yet. */
export type SeatWaitCode = "SESSION_BUSY" | "STEER_UNSUPPORTED" | "STEER_NOT_GRANTED" | "PROVIDER_HELD";

export interface Seat {
  projectId: string; seatId: string; roleId: string; name: string;
  createdBy: string; createdAt: string;
  current: SeatTenure | null;
}
export interface SeatSummary extends Seat {
  roleName: string;
  sessionKey: SessionKey | null;
  /** Null: the current Session takes messages now. */
  blocked: SeatBlock | null;
  heldCount: number;
  /** Set only when the applied team.yml names another Session for this member than the seat's current one. */
  teamSessionId: string | null;
}

/** A queued message that stayed where it was at a change of main Session, and why. */
export type SeatLeftReason = "IN_PROGRESS" | "SUPERSEDED" | "INTERJECTING" | "SYSTEM_OWNED";
export interface SeatTransfer {
  fromMessageId: string;
  /** The new message in the new main Session; null when it was left. */
  toMessageId: string | null;
  leftReason: SeatLeftReason | null;
}
export type SeatGrantKind = "message" | "steer" | "start" | "notices" | "session-access";
/** Something the previous Session had and the new one does not. Listed only: nothing is added by the change. */
export interface SeatGrantGap {
  kind: SeatGrantKind; actorId: string; source: "team" | "private" | "identity";
  /** The exact change that someone with the right would make. */
  fix: string;
}
export interface SeatHandover {
  at: string; by: string; reason: string;
  /** Null on the first tenure of a seat. */
  fromSessionKey: SessionKey | null; toSessionKey: SessionKey;
  transfers: SeatTransfer[]; missingGrants: SeatGrantGap[];
}
/**
 * One stretch of a seat's chat: read the Session's own timeline (`session-work/:key/timeline`) and show what `inSeatSegment`
 * keeps. `handover` is set on the segment a change of main Session started: the client draws one line under its oldest entry.
 */
export interface SeatSegment {
  seq: number; sessionKey: SessionKey;
  from: string | null; to: string | null;
  handover: SeatHandover | null;
}
export interface SeatDetail {
  seat: SeatSummary;
  /** Newest first. */
  segments: SeatSegment[];
  /** Pass as `beforeSeq` for older segments; null when these reach the first one. */
  olderSeq: number | null;
}
/**
 * Whether something at `at` belongs to the segment. `at` is the start time of the entry's Turn, so a reply that finishes after
 * the change stays with the question; an entry without a Turn uses its own time. No time at all: keep it.
 */
export function inSeatSegment(segment: Pick<SeatSegment, "from" | "to">, at: string | null): boolean {
  if (at === null) return true;
  const time = Date.parse(at);
  return (segment.from === null || time >= Date.parse(segment.from)) && (segment.to === null || time < Date.parse(segment.to));
}

export interface SeatSuccessionPreview {
  expectedSeq: number; sessionKey: SessionKey;
  transfers: Array<Pick<SeatTransfer, "fromMessageId" | "leftReason">>;
  missingGrants: SeatGrantGap[];
}

/** Words sent to a seat. `sent`: they are in a Session; how they fare there is read from that Session's timeline. */
export interface SeatMessage {
  projectId: string; seatId: string; messageId: string; senderActorId: string;
  content: string; context: MessageTaskContext | null;
  state: "held" | "sent" | "cancelled";
  delivery: "interjected" | "posted" | null;
  sessionKey: SessionKey | null;
  /** Equals `messageId` unless the words were moved to another Session after first being queued. */
  sessionMessageId: string | null;
  held: SeatBlock | null;
  waiting: { code: SeatWaitCode; reason: string } | null;
  version: number; createdAt: string; updatedAt: string;
}

/** One piece of work done in a segment: the client folds the Turns of a Task into one card. */
export interface SeatWorkItem {
  kind: "run" | "message"; id: string; turnId: string | null;
  taskId: string; taskRevisionId: string; taskTitle: string; taskState: string;
  /** The Run's or the message's own state. */
  state: string; at: string;
}
export interface SeatWorkPage { items: SeatWorkItem[]; nextCursor: string | null }

export interface SeatPlanEntry {
  name: string; roleId: string;
  /** Oldest first; the last one would be the current main Session. Empty: registered without a Session. */
  tenures: Array<Pick<SeatTenure, "sessionId" | "startedAt" | "by" | "reason" | "teamVersion">>;
  status: "new" | "registered" | "conflict";
  problem: string | null;
}
/** A preview from the applied team.yml and its history; nothing is written until the same `hash` is applied. */
export interface SeatPlan {
  teamVersion: number | null;
  seats: SeatPlanEntry[];
  /** Ready Sessions no seat would hold: register them by hand if they are resident agents. */
  unseatedSessions: Array<{ sessionId: string; roleId: string; state: string }>;
  hash: string;
}
