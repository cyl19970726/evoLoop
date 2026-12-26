/**
 * The project event stream (DEC-076): GET /api/projects/:projectId/events/stream?after=SEQ, Server-Sent Events.
 * How a client uses it: docs/architecture/project-events.md.
 *
 * Two classes of frame, and the class decides everything else:
 *  - stored frames (`seq` is a number, also the SSE `id`): a row in project_event, written in the same transaction as the change it reports.
 *    They say WHICH object changed and its version now, never its title or text. Resumable for `projectEventRetentionDays`.
 *  - live frames (no `seq`, no SSE `id`): chat text and steps, from this service process's memory only. Never resumable: after a gap, read the
 *    Session's timeline again.
 */
import type { SceneChangedFrame } from "./scene.js";
import type { WorkspaceMessage, WorkspaceReasoning, WorkspaceRecord, WorkspaceTool, WorkspaceTurn } from "./session-timeline.js";
import type { SessionKey } from "./session-work.js";

/** Raised when an old client could misread a frame. A client that does not know the number stops and says so; unknown `kind`s are ignored. */
export const projectEventProtocol = 1;
export const projectEventRetentionDays = 7;
/** A `beat` is sent this often. A client that has received nothing for three beats treats the connection as dead and reconnects. */
export const projectEventBeatSeconds = 15;

export const projectObjectTypes = ["task", "document", "goal", "stage", "role", "discussion", "message", "direct_input", "run", "session", "seat"] as const;
export type ProjectObjectType = (typeof projectObjectTypes)[number];

interface StoredFrame {
  /** Increasing within the project. Gaps are normal (other projects, rolled back work, events this identity may not see): never a lost event. */
  seq: number;
  /** When the transaction that made the change began, service clock. */
  at: string;
}

/** A project object changed: drop the local copy that is older than `revision` and read it again when it is needed. */
export interface ObjectChangedEvent extends StoredFrame {
  kind: "object.changed";
  objectType: ProjectObjectType;
  objectId: string;
  /** The object's `version` when the transaction committed; null when only something that belongs to it changed. One event per transaction. */
  revision: number | null;
  /** The Session a message, direct input or Run belongs to; a seat's current main one when the seat's own row changed; null for the others. */
  sessionId: string | null;
  /** The seat that has this Session as its main one when the frame is read or sent; null when none has. */
  seatId: string | null;
}

/** Something that may wait for a person's decision was raised, answered, withdrawn or expired: read decisions-for-me again. */
export interface DecisionChangedEvent extends StoredFrame {
  kind: "decision.changed";
  /** `decision_request`: a structured request; `session_question`: a question a Turn is waiting on. */
  decisionType: "decision_request" | "session_question";
  objectId: string;
  revision: number;
  /** The record's own state, for example open, answered, withdrawn, expired; pending, resolved. */
  state: string;
  sessionId: string | null;
  seatId: string | null;
}

/**
 * closed: ended. starting: reserved or being created. unknown: its state could not be confirmed. blocked: the recovery gate waits for someone.
 * working: a Run or a message Turn is active. idle: ready with nothing running. Checked in this order; the first that holds is the state.
 */
export type ProjectSessionState = "closed" | "starting" | "unknown" | "blocked" | "working" | "idle";
/** Also sent with the state it already had, when something else its readers show has changed (`troubles`, session-observation.ts). */
export interface SessionStateEvent extends StoredFrame {
  kind: "session.state";
  sessionId: string;
  sessionKey: SessionKey;
  seatId: string | null;
  state: ProjectSessionState;
}

export type StoredProjectEvent = ObjectChangedEvent | DecisionChangedEvent | SessionStateEvent;

interface LiveChatFrame {
  at: string;
  sessionId: string;
  sessionKey: SessionKey;
  seatId: string | null;
}

/** More text of an entry that is still being written. */
export interface ChatDeltaEvent extends LiveChatFrame {
  kind: "chat.delta";
  turnId: string;
  /** `WorkspaceEntry.id` of the entry the text belongs to. */
  entryId: string;
  /** `text`: an answer; `reasoning`: readable thinking. */
  channel: "text" | "reasoning";
  /**
   * Length (UTF-16 code units, JavaScript `string.length`) of the entry's body before this delta. Append only when it equals the length on screen.
   * Smaller: already shown, ignore. Larger, or an unknown entry: a piece is missing, read the timeline.
   */
  offset: number;
  text: string;
}

/** An entry started, changed or ended. Replace the entry with the same id as a whole; the body is the whole body so far. */
export interface ChatItemEvent extends LiveChatFrame {
  kind: "chat.item";
  turnId: string | null;
  /** Projected for this reader exactly as the timeline read projects it. A person's input is never sent here (see `message` and `direct_input`). */
  entry: (WorkspaceMessage & { role: "assistant" }) | WorkspaceReasoning | WorkspaceTool | WorkspaceRecord;
}

/** A Turn started or ended. Replace the Turn with the same id. */
export interface ChatTurnEvent extends LiveChatFrame {
  kind: "chat.turn";
  turn: WorkspaceTurn;
}

/** The live record of this Session broke off (its runtime reconnected). Keep the screen, mark it as being checked, read its timeline. */
export interface ChatResetEvent extends LiveChatFrame {
  kind: "chat.reset";
}

export type LiveProjectEvent = ChatDeltaEvent | ChatItemEvent | ChatTurnEvent | ChatResetEvent | SceneChangedFrame;

/** Catching up is done; what follows is live. The unfinished entries of running Turns follow at once as `chat.item`. */
export interface StreamReadyFrame {
  kind: "ready";
  protocol: number;
  /** Everything up to this seq has been handled for this connection: save it as the position. */
  head: number;
  /** Changes with every start of the service. */
  instanceId: string;
  /** False: this identity gets no `chat.*` frame at all; it reads the ordinary conversation through the timeline. */
  chat: boolean;
  /** False: the service can only be read just now, and is putting that right by itself. Absent: an older service, which can be written to. */
  writable?: boolean;
  at: string;
}

/** Sent every `projectEventBeatSeconds`, and at once when `writable` changes (as in `ready`). `head` moves on even when every new event was one this identity may not see: save it as the position. */
export interface StreamBeatFrame { kind: "beat"; head: number; writable?: boolean; at: string }

/** The position cannot be continued. Save `head`, mark every local copy as stale and read again. The connection stays open. */
export interface StreamResetFrame {
  kind: "reset";
  /** `expired`: older than what is kept. `ahead`: newer than anything the service has (its database was restored). */
  reason: "expired" | "ahead";
  head: number;
  at: string;
}

export const projectStreamCloseCodes = ["UNAUTHENTICATED", "FORBIDDEN", "PERMISSIONS_CHANGED", "SLOW_CONSUMER", "SHUTTING_DOWN", "STREAM_FAILED"] as const;
export type ProjectStreamCloseCode = (typeof projectStreamCloseCodes)[number];
/** The last frame before the service ends the stream itself. A dropped network connection ends without one. */
export interface StreamClosedFrame {
  kind: "closed";
  code: ProjectStreamCloseCode;
  /** False: do not reconnect with this credential. */
  retry: boolean;
  at: string;
}

/** The SSE `event:` name is the `kind`; `data:` is this object on one line. */
export type ProjectStreamFrame = StoredProjectEvent | LiveProjectEvent | StreamReadyFrame | StreamBeatFrame | StreamResetFrame | StreamClosedFrame;
export type ProjectStreamKind = ProjectStreamFrame["kind"];
