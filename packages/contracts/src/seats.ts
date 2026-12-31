import type { RecoveryHold, SessionStop } from "./session-messages.js";
import { z } from "zod";
import type { DirectInputState } from "./direct-input.js";
import { messageTaskContext, type MessageTaskContext, type SessionSendBlockCode } from "./session-messages.js";
import { attachmentIds, type SessionMediaRecord, type TimelineMediaRef } from "./session-media.js";
import type { SessionTrouble } from "./session-observation.js";
import type { SessionKey } from "./session-work.js";

/**
 * Agent seats (DEC-072: the chat follows the agent, the Session follows the work). A seat is one resident agent of a Role; it
 * has a current main Session, and an append-only list of who held it. See docs/architecture/agent-seats.md.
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
/** `messageId` is also the ID of the message (or interjection) the words first become, so the timeline entry can be matched.
 * `attachmentIds`: pictures and files uploaded to the seat's current Session; the engine has them in the order of their upload. */
export const seatSendRequest = z.strictObject({ operationId: id, messageId: id,
  content: z.string().trim().min(1).max(16000), context: messageTaskContext.optional(),
  whenBusy: z.enum(["interject", "queue"]).default("interject"), attachmentIds: attachmentIds.optional() });
export const seatMessageCancelRequest = z.strictObject({ operationId: id,
  expectedVersion: z.number().int().positive(), reason: why });
export const seatPlanApplyRequest = z.strictObject({ operationId: id, hash: z.string().regex(/^[a-f0-9]{64}$/) });
export type SeatRegisterRequest = z.infer<typeof seatRegisterRequest>;
export type SeatAssignRequest = z.infer<typeof seatAssignRequest>;
export type SeatSendRequest = z.infer<typeof seatSendRequest>;

/** Refusals that save nothing. A missing seat or message is NOT_FOUND; a missing right is FORBIDDEN. `SEAT_FOLLOWS_TEAM`: the
 * seat is a team.yml member, so its main Session changes only by editing the member's sessionId and applying the team. */
export const seatErrorCodes = ["SEAT_NAME_TAKEN", "SEAT_ROLE_MISMATCH", "SEAT_SESSION_TAKEN", "SEAT_SESSION_UNUSABLE",
  "SEAT_CHANGED", "SEAT_MESSAGE_CONFLICT", "SEAT_MESSAGE_NOT_HELD", "SEAT_PLAN_CHANGED", "SEAT_FOLLOWS_TEAM"] as const;
export type SeatErrorCode = typeof seatErrorCodes[number];

/** `register`/`assign`: by the seat commands. `team`: a later team.yml moved the member. `history`: read from old team revisions. */
export type SeatTenureSource = "register" | "assign" | "team" | "history";
export interface SeatTenure {
  seq: number; sessionId: string; startedAt: string; by: string; reason: string;
  source: SeatTenureSource; teamVersion: number | null;
}

/** Why words for a seat are kept by the service and not yet in any Session. */
export type SeatHoldCode = SessionSendBlockCode | "SEAT_NO_SESSION" | "SESSION_MESSAGES_UNAVAILABLE" |
  "MESSAGE_GRANT_MISSING" | "MESSAGE_ROUTE_DENIED" | "SENDER_UNAVAILABLE" | "EARLIER_MESSAGE_HELD" | "RECIPIENT_UNIDENTIFIED" |
  "TASK_MISMATCH" | "REVIEW_NOMINATION_INVALID" | "MESSAGE_ID_TAKEN" | "DELIVERY_REFUSED" | "RECOVERY_BLOCKED" | "RECOVERY_IN_PROGRESS" | "PROVIDER_HELD" | "TURN_UNSETTLED" |
  SeatAttachmentCode;
/** What the words carry cannot go: a picture or file is not there any more, or the engine takes no pictures. */
export type SeatAttachmentCode = "MEDIA_NOT_STORED" | "IMAGE_INPUT_UNSUPPORTED";
export interface SeatBlock {
  code: SeatHoldCode;
  /** Only on a block that comes from a stopped or recovering Session: offer the release exactly when true. */
  canRelease?: boolean;
  /** It gets going again without anybody doing anything (RecoveryHold). */
  recovers?: true;
  /** What the model service is paused for (RecoveryHold). */
  pausedFor?: "quota" | "login";
  /** In plain words. */
  reason: string;
  /** What someone can do about it, each one sentence. */
  actions: string[];
}
/** Why words already in the Session's queue are not being read yet. */
export type SeatWaitCode = "SESSION_BUSY" | "STEER_UNSUPPORTED" | "STEER_NOT_GRANTED" | "PROVIDER_HELD" | "RECOVERY_BLOCKED" | "RECOVERY_IN_PROGRESS" |
  "TURN_UNSETTLED" | "RATE_LIMITED" | "COMMANDS_STILL_RUNNING" | SeatAttachmentCode;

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
  /**
   * The model service had no room for what its current Session was asked, and the service asks again by itself at this time. Absent: nothing waits for that
   * (also once the tries are used up), its Session is at work (nothing is sent before it ends), the time has come, somebody has to act first, or the service is older.
   */
  retryAt?: string;
  /** Whether the engine of its current Session takes pictures; absent while that is not known. Files go to every engine. */
  takesImages?: boolean;
  /** Of its current Session; absent when there is none. */
  troubles?: SessionTrouble[];
}

/** A queued message that stayed where it was at a change of main Session, and why. */
export type SeatLeftReason = "IN_PROGRESS" | "SUPERSEDED" | "INTERJECTING" | "SYSTEM_OWNED";
export interface SeatTransfer {
  fromMessageId: string;
  /** The new message in the new main Session; null when it was left. */
  toMessageId: string | null;
  leftReason: SeatLeftReason | null;
}
/** `recipient`: the service cannot tell which identity the new Session receives messages as, so none can be delivered to it. */
export type SeatGrantKind = "message" | "steer" | "start" | "notices" | "session-access" | "recipient";
/** Something the previous Session had and the new one does not. Listed only: nothing is added by the change. */
export interface SeatGrantGap {
  kind: SeatGrantKind; /** Null for `recipient`. */ actorId: string | null; source: "team" | "private" | "identity";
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
  /** Where a later stretch of this same Session, in this seat or another, begins; null if there is none. */
  againFrom: string | null;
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
 * When an entry counts as said, for `inSeatSegment`: the time its words entered the Session; without saved words behind it,
 * the start of its Turn (so a reply that finishes after the change stays with the question), else its own time.
 * Use it together with `inSeatSegment`, always as a pair: a client does not compare times itself.
 */
export function seatEntryTime(entry: { sentAt?: string; occurredAt: string | null },
  turn?: { sentAt?: string; startedAt: string | null } | null): string | null {
  return entry.sentAt ?? turn?.sentAt ?? turn?.startedAt ?? entry.occurredAt;
}
/**
 * Whether something at `at` (from `seatEntryTime`) belongs to the segment. No time at all: keep it. A time with no fraction
 * may have been cut to the second by the runtime, so it stands for that whole second: a segment keeps it when the two
 * overlap, and where a later stretch of the same Session begins within that second, the later one alone keeps it.
 * `at` comes from `seatEntryTime`; use the two as a pair and do not compare times yourself. A segment from a service
 * that does not yet send `againFrom` counts as having none.
 */
export function inSeatSegment(segment: Pick<SeatSegment, "from" | "to" | "againFrom">, at: string | null): boolean {
  if (at === null) return true;
  const time = Date.parse(at), latest = time % 1000 === 0 ? time + 999 : time;
  if (segment.from !== null && latest < Date.parse(segment.from)) return false;
  if (segment.to !== null && time >= Date.parse(segment.to)) return false;
  return segment.againFrom == null || latest < Date.parse(segment.againFrom);
}

export interface SeatSuccessionPreview {
  expectedSeq: number; sessionKey: SessionKey;
  transfers: Array<Pick<SeatTransfer, "fromMessageId" | "leftReason">>;
  missingGrants: SeatGrantGap[];
}

/** Stored rows and the store a transaction offers (adapter-postgres). */
export interface SeatRecord {
  projectId: string; seatId: string; roleId: string; name: string; currentSeq: number; currentSessionId: string | null;
  operationId: string; createdReason: string | null; createdBy: string; createdAt: string;
  /** Present on the seat of an own Session (own-sessions.ts): not a team member, and only its creator writes to it. */
  kind?: "own";
}
export interface SeatTenureRecord extends SeatTenure {
  seatId: string; operationId: string; transfers: SeatTransfer[]; missingGrants: SeatGrantGap[];
  /** Where the next stretch of the same Session, in this seat or another, begins. */
  againAt: string | null;
  /** When the Session, before this tenure, stopped being another seat's main Session; null if it never was one. */
  freeFrom: string | null;
}
export interface SeatMessageRecord {
  projectId: string; seatId: string; messageId: string; operationId: string; senderActorId: string; senderOrigin: "hub" | null;
  content: string; context: MessageTaskContext | null; whenBusy: "interject" | "queue";
  state: SeatMessage["state"]; delivery: SeatMessage["delivery"];
  sessionId: string | null; sessionMessageId: string | null; held: SeatBlock | null; waitCode: SeatWaitCode | null;
  orderedAt: string; version: number; createdAt: string; updatedAt: string;
}
export interface SeatSessionChange {
  seatId: string; sessionId: string; at: string; actorId: string; reason: string; source: SeatTenureSource;
  teamVersion: number | null; operationId: string; missingGrants: SeatGrantGap[];
}
export interface SeatReader {
  list(): Promise<SeatRecord[]>;
  get(seatId: string): Promise<SeatRecord | null>;
  byOperation(operationId: string): Promise<SeatRecord | null>;
  /** Newest first. */
  tenures(seatId: string, beforeSeq: number | null, limit: number): Promise<SeatTenureRecord[]>;
  tenureByOperation(operationId: string): Promise<SeatTenureRecord | null>;
  /** The Session's unprocessed messages in their order; `leftReason` null: it moves with a change of main Session. */
  unprocessed(sessionId: string): Promise<Array<{ messageId: string; leftReason: SeatLeftReason | null }>>;
  message(messageId: string): Promise<SeatMessageRecord | null>;
  messageByOperation(operationId: string): Promise<SeatMessageRecord | null>;
  /** In their order; `seatId` null: every seat of the project. */
  heldMessages(seatId: string | null): Promise<SeatMessageRecord[]>;
  /** What goes with the words of this ID, in the order of upload. */
  attachments(wordsId: string): Promise<SessionMediaRecord[]>;
  /** What the record of an interjection says now; `queued`: it was refused and its words became an ordinary message. */
  interjection(sessionId: string, inputId: string): Promise<{ state: DirectInputState; queued: boolean } | null>;
  /** Per Turn of a Session, when a seat last said words into it that the runtime accepted. */
  interjectedAt(sessionId: string, turnIds: string[]): Promise<Map<string, string>>;
  /** A Turn is under way for certain: unlike `busy`, a Turn whose outcome is unknown does not count. */
  running(sessionId: string): Promise<boolean>;
  /** Why the Session starts no new Turn now; `held` null when its own gate is open. `readOnly`: this service can only be read, and opens nothing by itself. */
  stop(sessionId: string, readOnly?: boolean): Promise<SessionStop>;
  /** A Turn that ended without a completion time and is still being checked; null otherwise. */
  unsettled(sessionId: string): Promise<RecoveryHold | null>;
  /** The first message of this Session that waits to be sent again because the model service had no room, with its saved reason now. */
  retrying(sessionId: string): Promise<{ blockedReason: string | null; retryAt: string } | null>;
  /** The seat's Role has a ready, unused Session on another model service that nothing stops. */
  otherProvider(sessionId: string): Promise<boolean>;
  /** Words counted as interjected whose record does not say the runtime took them, in order; `seatId` null: every seat. */
  unconfirmedInterjections(seatId: string | null): Promise<SeatMessageRecord[]>;
  /** Work of a Task done in this Session between the two times, newest first. */
  work(sessionId: string, from: string | null, to: string | null, before: string | null, limit: number): Promise<SeatWorkItem[]>;
  /** Every applied team.yml, oldest first. */
  /** Every team revision, oldest first. One this version cannot read keeps its place, with `unreadable` naming the part (team-spec.ts, readTeam). */
  teamHistory(): Promise<Array<{ version: number; spec: import("./team-spec.js").Team | null; unreadable: string | null; actorId: string; reason: string; at: string }>>;
  liveSessions(): Promise<Array<{ sessionId: string; roleId: string; state: string }>>;
  /** A Turn is under way in the Session (a message or a Run). */
  busy(sessionId: string): Promise<boolean>;
}
/** A picture or file that was uploaded before its Session was there, with its bytes already where those of Sessions are. */
export interface SeatMediaKept {
  id: string; kind: SessionMediaRecord["kind"]; name: string; mediaType: string; byteSize: number; width: number | null; height: number | null;
  contentHash: string; storageKey: string; thumbKey: string | null; thumbByteSize: number | null; actorId: string; createdAt: string;
}
export interface SeatTransaction extends SeatReader {
  insert(seat: SeatRecord): Promise<void>;
  /** Of these pictures and files, the ones uploaded to this Session; they stay as they are until this transaction ends. */
  media(sessionId: string, mediaIds: string[]): Promise<SessionMediaRecord[]>;
  /** Writes these as uploads to this Session, under the IDs they have; one that is there already, whatever Session has it, stays as it is. */
  keepMedia(sessionId: string, media: readonly SeatMediaKept[]): Promise<void>;
  /** What goes with the words of this ID, whatever they become under it: an interjection, a queued message, words kept here. */
  attach(wordsId: string, mediaIds: string[]): Promise<void>;
  /** The same words have a new ID: what goes with them follows, into the Session they are meant for now. The old ID keeps its own. */
  carryAttachments(fromId: string, toId: string, sessionId: string): Promise<void>;
  /** Moves the predecessor's unprocessed messages into the seat's held ones, appends the tenure and sets the main Session. */
  changeSession(change: SeatSessionChange): Promise<SeatTransfer[]>;
  /** A tenure of the past, read from team history; no messages move. `main`: it is the current one. */
  appendHistory(change: SeatSessionChange, main: boolean): Promise<void>;
  insertMessage(message: SeatMessageRecord): Promise<void>;
  updateMessage(message: SeatMessageRecord, expectedVersion: number): Promise<void>;
  /** After team.yml is applied: seats whose member names another Session follow it. Returns what could not follow. */
  followTeam(input: { spec: import("./team-spec.js").Team; version: number; actorId: string; at: string; operationId: string; reason: string }): Promise<string[]>;
}

/** A picture or file that goes with the words. Its bytes are read from `sessionId`, which changes when the words change Session. */
export interface SeatMessageAttachment extends TimelineMediaRef { sessionId: string; hasThumbnail: boolean }
/** Words sent to a seat. `sent`: they are in a Session; how they fare there is read from that Session's timeline. */
export interface SeatMessage {
  projectId: string; seatId: string; messageId: string; senderActorId: string;
  content: string; context: MessageTaskContext | null;
  /** In the order the engine has them. Absent when the words carry none. */
  attachments?: SeatMessageAttachment[];
  state: "held" | "sent" | "cancelled";
  delivery: "interjected" | "posted" | null;
  sessionKey: SessionKey | null;
  /** Equals `messageId` unless the words were moved to another Session after first being queued. */
  sessionMessageId: string | null;
  held: SeatBlock | null;
  waiting: { code: SeatWaitCode; reason: string; canRelease?: boolean; recovers?: true; pausedFor?: "quota" | "login" } | null;
  /** An interjection this process is delivering right now: neither confirmed nor unconfirmed yet. `delivery` is null. */
  sending: boolean;
  /** An interjection nothing has confirmed: the agent may or may not have the words. `delivery` is then null. The service
   * never sends them again by itself; the sender decides, and sends them as a new message. */
  unconfirmed: { code: "DELIVERY_UNCONFIRMED"; reason: string; actions: string[] } | null;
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
  /** Team revisions this version cannot read: main Sessions that changed in them are not in the past shown here. Absent when there are none. */
  unreadableTeam?: Array<{ version: number; part: string }>;
  hash: string;
}
