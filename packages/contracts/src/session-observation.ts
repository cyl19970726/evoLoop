import type { SessionKey, SessionTarget, SessionCapabilities, ObservationMetadata, ObservationSource } from "./session-work.js";
import type { SessionProfileRecord, TaskSessionAssignment } from "./session-assignments.js";
import type { SessionIdentity } from "./session-identity.js";

export interface ObservedRole {
  id: string;
  title: string;
  state: string;
  roleClass: "system" | "business" | null;
  templateKey: string | null;
  responsibility: string;
}
export interface ObservedTask {
  id: string;
  title: string;
  state: string;
  revisionId: string;
  owner: string;
  relation: "claimed" | "run" | "assigned" | "accepted" | "role-responsibility";
  source: ObservationSource;
}
export interface ObservedRun {
  id: string;
  taskId: string;
  state: string;
  updatedAt: string;
  source: ObservationSource;
  /** How a Session line took this Run in; null when no entry names it (older data). Absent from an older server. */
  dispatch?: import("./session-timeline.js").RunDispatch | null;
}
/** Whether a Run can start on a Session now, with the reasons when it cannot (coordinator-judged; see apps/coordinator/src/runtime/session-usability.ts). */
export interface SessionDispatch { usable: boolean; reasons: Array<{ code: string; reason: string }> }
/** Something is wrong with how the engine works in this Session now, as the running service has seen it (docs/architecture/codex-integration.md). */
export interface SessionTrouble {
  kind: "model_unknown" | "compacting_in_circles";
  since: string;
  /** One whole sentence for a person. Show it as it is. */
  words: string;
  /** `model_unknown`: the model the engine does not know. */
  model?: string;
  /** `compacting_in_circles`: how many compactions in a row left the window this full, and how full after the last one. */
  times?: number; percent?: number;
}
export interface ObservedSession {
  key: SessionKey;
  /** Set by the coordinator for an owned Session. A failed judgement is `usable: false` with USABILITY_UNKNOWN, never absent-as-ready; absent only means an older server that does not judge. */
  dispatch?: SessionDispatch;
  target: SessionTarget;
  aliases: SessionTarget[];
  title: string;
  profile: SessionProfileRecord | null;
  identity: SessionIdentity | null;
  kind: "owned" | "external";
  roles: ObservedRole[];
  membership: "current" | "historical" | "unclassified";
  membershipReason: string;
  /** The runtime a project-run Session is bound to and its configured (else last observed) model; null for an external agent. */
  runtime?: { provider: "codex" | "claude"; model: string | null } | null;
  runtimeState: string | null;
  /** Unknown external status is null, never a fabricated idle/ready state. */
  busy: boolean | null;
  /** Owned Session only: it asked the reader a question that is still unanswered (read-only; absent when unknown). */
  awaitingReader?: boolean;
  /** Absent when there is none. `compacting_in_circles` comes first. */
  troubles?: SessionTrouble[];
  currentTask: ObservedTask | null;
  latestBusinessRun: ObservedRun | null;
  lastProgressAt: string | null;
  capabilities: SessionCapabilities;
  source: ObservationSource;
  metadata: ObservationMetadata;
}
export interface SessionDirectory {
  items: ObservedSession[];
  nextCursor: string | null;
  /** Boundary from the same read snapshot, not the last event displayed. */
  observationCursor: string;
  metadata: ObservationMetadata;
  totals: { current: number; historical: number; unclassified: number };
  /** Project-wide aggregates, independent of the currently loaded directory page. */
  attention: { unansweredQuestions: number; pendingMessages: number; pendingAcceptance: number | null; unclassifiedSessions: number };
}
/**
 * A business step of a Task this Session took on, for the conversation timeline (Task 13518ac6). Read from the records of the
 * tasks it accepted, from the acceptance onward; it says what the records say, not that this Session did the step.
 */
export type BusinessNode =
  | { kind: "accepted"; taskId: string; title: string; /** Who dispatched it (the earlier assignment record's actor); null when no such record. */ by: string | null; method: "direct" | "lead-observed" | null }
  | { kind: "delivered"; taskId: string; title: string; deliveryId: string; /** 1-based, in the order the Task's deliveries were made. */ number: number;
      artifact: { kind: "pr" | "document" | "other"; label: string }; technicalResult: "passed" | "failed"; by: string }
  | { kind: "observed"; taskId: string; title: string; deliveryId: string; deliveryNumber: number; result: "used" | "failed" | "notUsed"; observer: string;
      /** The first sentence of the recorded reason; null when the record has none. */ reason: string | null }
  | { kind: "closed"; taskId: string; title: string; cancelled: boolean; by: string };
export interface SessionActivity {
  id: string;
  sequence: string;
  sessionKey: SessionKey;
  kind: string;
  summary: string;
  occurredAt: string | null;
  recordedAt: string;
  /** Persisted source actor; association with this Session does not make it the author. */
  actorId: string | null;
  /** Related Task context, not proof that this Session performed the activity. */
  taskId: string | null;
  importance: "important" | "detail";
  source: ObservationSource;
  /** Present on the items of a business-node read (`history` with `business`). */
  node?: BusinessNode;
}
export interface SessionQueueItem {
  queueId: string;
  entryId: string;
  taskId: string;
  taskTitle: string;
  position: number;
  state: string;
  holdCode: string | null;
  holdReason: string | null;
  dependsOn: string[];
  source: ObservationSource;
}
export interface SessionResult {
  deliveryId: string;
  taskId: string;
  taskTitle: string;
  technicalResult: string;
  artifactRef: string;
  artifactRevision: string;
  contentHash: string;
  submittedAt: string;
  latestUse: { result: string; observer: string; observerKind: string; createdAt: string; source: ObservationSource } | null;
  source: ObservationSource;
}
export interface SessionQuestion {
  discussionId: string;
  taskId: string;
  taskRevisionId: string;
  questionEventId: string;
  recipientActorId: string;
  answered: boolean;
  source: ObservationSource;
}
export interface ObservedResource {
  value: number | string | null;
  unit: string;
  source: string | null;
  scope: "session" | "run" | "runtime-process";
  observedAt: string | null;
  interval: { from: string; to: string } | null;
  unavailableReason: string | null;
}
/** A human-facing projection; native RPC and connection identifiers stay private. */
export interface NativeInputView {
  id: string; sessionId: string; version: number; turnId: string | null; itemId: string | null;
  questions: import("./native-input.js").NativeInputQuestion[];
  isBlocking: boolean; state: import("./native-input.js").NativeInputRecord["state"];
  source: import("./native-input.js").NativeInputSource | null; canReply: boolean; reason: string | null;
  response: import("./native-input.js").NativeInputResponse | null; createdAt: string; updatedAt: string;
  /**
   * Set for a reader who is not a person: a seat's question is put to the people of the project, so what it asks and what was answered
   * stay with them. Each question then keeps only its id, headed "等使用者回答" with this sentence as its text and no options; the response keeps its
   * state and times with no answers.
   */
  withheld?: string;
}
export interface SessionSnapshot {
  nativeObservation?: Omit<import("./native-observation.js").NativeObservationRecord, "connectionId"> | null;
  nativeInputRequests?: NativeInputView[];
  session: ObservedSession;
  observationCursor: string;
  currentWork: ObservedTask | null;
  assignments: Array<{ assignment: TaskSessionAssignment; task: ObservedTask; stale: boolean }>;
  /** Role ownership alone does not establish that this particular Session accepted the Task. */
  roleTasks: ObservedTask[];
  queue: SessionQueueItem[];
  results: SessionResult[];
  questions: SessionQuestion[];
  activity: SessionActivity[];
  resources: {
    configuredModel: ObservedResource;
    actualModel: ObservedResource;
    inputTokens: ObservedResource;
    outputTokens: ObservedResource;
    cost: ObservedResource;
    processMemory: ObservedResource;
  };
  metadata: ObservationMetadata;
}
export interface SessionActivityPage {
  items: SessionActivity[];
  nextCursor: string | null;
  metadata: ObservationMetadata;
}
export interface SessionObservationChange {
  id: string;
  sequence: string;
  operation: "invalidate";
  /** Empty means refresh the loaded directory; identity/lifecycle may have changed. */
  sessionKeys: SessionKey[];
  source: ObservationSource;
  recordedAt: string;
}
export interface SessionChanges {
  items: SessionObservationChange[];
  nextCursor: string;
  hasMore: boolean;
  resetRequired: boolean;
  metadata: ObservationMetadata;
}
export interface SessionObservationReader {
  directory(options: { limit: number; cursor?: string; search?: string; membership?: string }): Promise<SessionDirectory>;
  snapshot(key: SessionKey): Promise<SessionSnapshot | null>;
  history(key: SessionKey, options: { limit: number; cursor?: string; taskId?: string; importance?: "important" | "all"; business?: boolean; since?: string }): Promise<SessionActivityPage | null>;
  changes(options: { cursor: string; limit: number; key?: SessionKey }): Promise<SessionChanges>;
}
