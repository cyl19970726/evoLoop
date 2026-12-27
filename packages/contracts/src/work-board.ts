/** The scheduling event stream and the work board (DEC-045 Q2). Metadata only: no message text, no Task or Run bodies. */
export type SchedEventCategory = "notice" | "task" | "message" | "acceptance";
export type SchedSubjectKind = "notice" | "packet" | "task" | "queue_entry" | "run" | "delivery" | "message" | "input" | "relay" | "observation" | "closure" | "review" | "mark";

export interface SchedEvent {
  /** Increasing; the cursor of the stream. Gaps between two events of one project are normal. */
  seq: number;
  at: string;
  category: SchedEventCategory;
  /** e.g. task.queued, task.turn, notice.sent, message.inserted, acceptance.observed. */
  kind: string;
  /** From whom to whom: an actor ID, `leader`, or `system` (a platform part). */
  from: string | null;
  to: string | null;
  sessionId: string | null;
  subject: { kind: SchedSubjectKind; id: string; /** The Task's current title when the event is about a Task. */ title: string | null; /** API path that opens the subject (or its Task). */ link: string | null };
  taskId: string | null;
  /** The state before and after the change (a queue position for task.reordered; the method for notice.sent). */
  prior: string | null;
  next: string | null;
}

export interface SchedEventsPage {
  items: SchedEvent[];
  /** Pass as `after` to continue; the last seq returned, or the head when nothing is new. */
  cursor: number;
  /** The newest seq of the project (0 when none). */
  head: number;
  /** The cursor is at or below what retention purged, or ahead of the head: read the snapshot again, then continue from its `eventSeq`. */
  resetRequired: boolean;
  /** More events wait behind this page. */
  more: boolean;
}

export const schedEventRetentionDays = 30;

export interface WorkBoardWork { kind: "run" | "message" | "input"; id: string; taskId: string | null; taskTitle: string | null; startedAt: string | null; elapsedSeconds: number | null }
export interface WorkBoardQueueItem { entryId: string; taskId: string; taskTitle: string | null; position: number; state: string; holdCode: string | null; source: string | null; addedAt: string; waitedSeconds: number }
export const IDLE_MESSAGE_WAIT_MINUTES = 30;
export interface WorkBoardSession {
  sessionId: string; roleId: string; roleTitle: string | null; state: string; provider: string | null;
  /** Running now: the Run, or the message / direct input whose Turn is running; null when idle. */
  current: WorkBoardWork | null;
  queue: WorkBoardQueueItem[];
  /** Queued ordinary messages waiting for this Session. */
  queuedMessages: number;
  /** Oldest queued message when the Session is ready, has no active Turn and the message has waited over the threshold. */
  overdueMessage?: { messageId: string; queuedAt: string };
  health: { recoveryGate: string; gateCause: string | null; providerHeld: boolean };
  /**
   * Whether a Run can start on this Session now. Set by the coordinator (it needs the private configuration the database does not hold); absent when it
   * could not be judged. `false` carries the reasons (no business identity, no native thread, not ready): such a Session is not in the dispatchable list.
   */
  usable?: boolean;
  unusable?: Array<{ code: string; reason: string }>;
}
/** `squad`: its leader hands this one out, not the Leader (组). Absent: the Leader does. */
export interface WorkBoardWaitingTask { taskId: string; title: string | null; state: string; since: string; squad?: string }
/**
 * A recovery gate that has been blocked (phase blocked: waiting for someone to resume it; retrying, reworking, message_pending and awaiting_acceptance are normal waits and are not flagged) for GATE_ATTENTION_MINUTES with messages queued behind it (defect d6dd0a1e: a gate stayed closed for 20 hours
 * with nothing to say so). The item is computed on every read from the gate and the queue, so it is there exactly while the gate is closed and
 * something waits, and it disappears when the gate reopens. `id` is the Session; `waitingOn` is who last decided for this gate (who can resume
 * it), or null when nobody has decided yet: then any reviewer can run runtime.session.recovery.resume.
 */
export const GATE_ATTENTION_MINUTES = 30;
export interface WorkBoardLeaderItem {
  kind: "notice" | "decision" | "blocked_packet" | "recovery_gate" | "personal_handoff"; id: string; taskId: string | null; title: string | null; state: string; since: string;
  executionLoss?: boolean;
  /** Of a notice or a packet that went to a squad's leader: that squad. Among what waits for the Leader: a stopped packet, and what was sent to a leader who is it no longer; the leader of now can settle neither. */
  squad?: string;
  waitingOn?: { kind: "actor" | "reviewer"; id: string | null } | null;
}
/** A squad that has a leader (`lead`: that member's name). */
export interface WorkBoardSquad { name: string; title: string | null; lead: string; waiting: WorkBoardLeaderItem[]; /** How many wait; the list is capped. */ count: number }
export interface WorkBoardNode { id: string; kind: "session" | "leader" | "packets"; label: string }
export interface WorkBoardInFlight { kind: "queue_entry" | "run" | "message" | "packet" | "acceptance"; id: string; title: string | null; state: string; sessionId: string | null }
export interface WorkBoardSnapshot {
  projectId: string; observedAt: string;
  /** The newest event seq when the snapshot was read: continue the stream `after` it. */
  eventSeq: number;
  sessions: WorkBoardSession[];
  /** Ready (todo) Tasks that are in no Session's line and have no assignment. */
  readyNotQueued: WorkBoardWaitingTask[];
  /** What waits for the Leader's decision. */
  awaitingLeader: WorkBoardLeaderItem[];
  /** The squads that have a leader, and what waits for that leader's decision, oldest first, at most 30 each. Absent without such a squad. */
  squads?: WorkBoardSquad[];
  /** For the page: the nodes, what is in flight and how many there are per step. */
  graph: { nodes: WorkBoardNode[]; inFlight: WorkBoardInFlight[]; counts: Record<string, number> };
}

export interface WorkBoardFirstProcessedMessageWait {
  observedThrough: string;
  /** First retained transitions from queued to processing in the window, including missing enqueue evidence. */
  count: number;
  queuedInWindow: number;
  queuedBeforeWindow: number;
  missingEnqueue: number;
  /** First retained transitions out of the queue were cancellations in this window, including carry-in. */
  cancelledBeforeProcessing: number;
  longest: {
    waitSeconds: number;
    queued: Pick<SchedEvent, "seq" | "at">;
    processing: Pick<SchedEvent, "seq" | "at">;
  } | null;
}

export interface WorkBoardMessageWaitAtCutoff {
  waitSeconds: number;
  queued: Pick<SchedEvent, "seq" | "at">;
  cutoffAt: string;
}

export interface WorkBoardMessageQueueAtCutoff {
  /** Queued messages still awaiting their recipient at the cutoff, including carry-in. Null when unavailable. */
  waitingAtEnd: number | null;
  /** Longest of the waitingAtEnd samples, measured through the observed cutoff. */
  longestWaitingAtEnd: WorkBoardMessageWaitAtCutoff | null;
  /** Queued messages superseded before the cutoff whose sender had yet to confirm or cancel them. */
  awaitingSenderDispositionAtEnd: number | null;
  /** Original event-only count and longest wait for enqueues with no processing or cancellation before the cutoff. */
  withoutQueueExitAtEnd: { count: number; longest: WorkBoardMessageWaitAtCutoff | null } | null;
}

/** Ordinary message waits identified from retained queue transitions. */
export interface WorkBoardMessageQueueWait extends WorkBoardMessageQueueAtCutoff {
  /** Samples with both enqueue and first processing in the window. */
  count: number;
  longest: {
    waitSeconds: number;
    queued: Pick<SchedEvent, "seq" | "at">;
    processing: Pick<SchedEvent, "seq" | "at">;
  } | null;
  cancelledBeforeProcessing: number;
  /** Leaving the queue with no enqueue visible in this window, including waits that began before it. */
  withoutEnqueueInWindow: { processing: number; cancelled: number };
  /** Queue waits whose first processing fell in the window, including carry-in. Null for an unobserved window. */
  firstProcessedInWindow: WorkBoardFirstProcessedMessageWait | null;
}

export interface WorkBoardRecoveryDecision {
  id: string;
  sessionId: string;
  causeId: string;
  kind: "resume" | "retry_failed";
  actorId: string;
  at: string;
  link: string;
}

export type WorkBoardRecoveryStart =
  | { kind: "event"; seq: number; at: string }
  | { kind: "gate"; version: number; at: string; link: string };

/** A closed Session's verified end, or an explicitly unknown close time for older records. */
export interface WorkBoardSessionClosure {
  at: string | null;
  operationId: string | null;
  eventId: string | null;
  link: string;
  eventsLink: string;
}

/** Evidence paired by Session and cause. Missing starts carry no duration. */
export interface WorkBoardRecoveryEpisode {
  sessionId: string;
  roleTitle: string | null;
  causeId: string | null;
  start: WorkBoardRecoveryStart | null;
  recovery: WorkBoardRecoveryDecision | null;
  closure?: WorkBoardSessionClosure;
}

export interface WorkBoardRecoveryBlocking {
  /** Future time in a requested window is never counted. */
  observedThrough: string;
  truncated: boolean;
  intervals: Array<WorkBoardRecoveryEpisode & {
    start: WorkBoardRecoveryStart;
    from: string;
    to: string;
    seconds: number;
    waitingAtEnd: boolean;
  }>;
  missingStarts: WorkBoardRecoveryEpisode[];
  /** A closed Session with no evidenced close time or recovery end. */
  missingEnds: WorkBoardRecoveryEpisode[];
  sessions: Array<{ sessionId: string; roleTitle: string | null; blockedSeconds: number }>;
  /** Sum of per-Session time, after merging overlaps within each Session. */
  sessionSeconds: number | null;
  /** Elapsed time with at least one confirmed blocked Session. */
  unionSeconds: number | null;
  peakSessions: number | null;
  longest: { from: string; to: string; seconds: number; sessionIds: string[] } | null;
}

/** Work-board measures. Durations in seconds. */
export interface WorkBoardMetrics {
  from: string; to: string; events: number;
  /** From a Task joining a line (task.queued) to its turn (task.turn), by who added it. */
  queueWait: Array<{ source: string; count: number; medianSeconds: number | null; p95Seconds: number | null }>;
  messageQueueWait: WorkBoardMessageQueueWait;
  /** Per Session: seconds with nothing running while something was queued (an entry waiting or a message queued) against the whole window. */
  sessionIdle: Array<{ sessionId: string; idleWithWorkSeconds: number; windowSeconds: number }>;
  /** From a notice being created to its packet being sent (opening a Turn or going into one) or the notice itself being sent. */
  noticeIntake: { count: number; medianSeconds: number | null; p95Seconds: number | null };
  recoveryBlocking: WorkBoardRecoveryBlocking;
}
