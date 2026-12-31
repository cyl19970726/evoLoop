import type { SessionKey } from './session-work.js';
import type { TimelineMediaRef } from './session-media.js';
import type { TurnDiffSummary } from './turn-diffs.js';
import type { PublishedPageRef } from './published-pages.js';

export type WorkspacePhase = 'commentary' | 'partial_answer' | 'final_answer' | 'unknown';
export type WorkspaceState = 'pending' | 'running' | 'completed' | 'failed' | 'interrupted' | 'declined' | 'unknown';
export interface WorkspaceAuthor {
  kind: 'actor' | 'session' | 'native' | 'system';
  id: string | null;
  label: string;
}
/**
 * How the Session's line took a Run in (session_line_entry, matched by run id). `viaController` is true when the actor is the
 * line's controller (the Leader); a person or another identity who queued it for the line is a different actor. Absent when no
 * entry names the Run (older data): the reader then says the source is waiting to be checked, never a guess.
 */
export interface RunDispatch {
  source: 'leader' | 'schedule' | 'rework' | 'task_timing';
  actorId: string;
  viaController: boolean;
  scheduleId: string | null;
  scheduleTitle: string | null;
  reworkObservationId: string | null;
  reworkDeliveryId: string | null;
}
export interface WorkspaceOrigin {
  kind: 'run' | 'message' | 'native';
  id: string;
  taskId: string | null;
  taskRevisionId: string | null;
  initiatingActorId: string | null;
  /** For a Run origin: the line entry that dispatched it. Null: no entry names this Run. */
  dispatch?: RunDispatch | null;
}
export interface WorkspaceOrderAnchor {
  kind: 'timeline-position' | 'native-item' | 'turn-boundary' | 'saved-message' | 'live-item';
  /** A source key also exists when the native notification has no Item ID. */
  key: string;
  position: number | null;
  /** Read projection or connection generation, never a promise of native event replay. */
  generation: string | null;
}
export interface WorkspaceEntryBase {
  /** Stable source identity; neither display text nor an observed timestamp. */
  id: string;
  turnId: string | null;
  nativeItemId: string | null;
  nativeKind: string | null;
  author: WorkspaceAuthor;
  origin: WorkspaceOrigin | null;
  occurredAt: string | null;
  /**
   * When saved words entered the Session (service clock, milliseconds). On the words themselves, their own time; on the steps
   * and reply of a Turn, the time of the message that started it or of the words a seat later said into it. Absent when no
   * saved words are behind it, and on live frames. A seat's chat places entries by it (`seatEntryTime`), not by the Turn's
   * start, which some runtimes report to the second only.
   */
  sentAt?: string;
  observedAt: string;
  freshness: 'persisted' | 'live' | 'stale';
  truncated: boolean;
  order?: WorkspaceOrderAnchor;
  /** Images and files this Item produced or carried, stored in the instance (media read API). Absent when none. */
  media?: TimelineMediaRef[];
}
export interface WorkspaceMessage extends WorkspaceEntryBase {
  kind: 'message';
  role: 'input' | 'assistant';
  phase: WorkspacePhase;
  body: string;
  clientId: string | null;
  state: WorkspaceState;
  /** Not what its sender said: the service wrote it so that an own Session goes on, now that its helpers are over. The author is `system`. */
  said?: 'helpers_done';
  /** Why a saved, still pending message is waiting (for example a missing message grant); absent when nothing blocks it. */
  blockedReason?: string | null;
  /** Machine-readable lead of `blockedReason` (for example RUNTIME_NOT_READY, SESSION_BUSY, MESSAGE_GRANT_MISSING, DRAINING); null for a free-text reason. */
  blockedCode?: string | null;
  /** On a pending message the provider had no room for: it is sent again by itself then, and not before. */
  retryAt?: string;
  /**
   * What became of a saved message once it ended: `replied`, `completed_without_reply` (the Session finished its Turn and said nothing back),
   * `failed`, `cancelled`, or `interjected` (a queued message that was said into the running Turn instead; it left the queue by that, not by being withdrawn). `state` says only `completed` for both of the first two. Absent while the message is pending or running.
   */
  outcome?: 'replied' | 'completed_without_reply' | 'failed' | 'cancelled' | 'interjected';
  /** For a failed message: the native failure category and the saved reason, when the processing record holds them. */
  failureReason?: string | null;
  /** The body and sender come from the unique saved message. Its native Item binding still needs proof. */
  inputBinding?: 'unchecked';
  /** Explicit dispatch marker, retained without exposing the generated input envelope. */
  inputReference?: { kind: 'operation-marker'; source: 'run' | 'message'; operationId: string };
}
/** One file of a file-change step (a `fileChange` Item) with the lines it added and removed. */
export interface WorkspaceFileChange {
  /** Project-relative path; null when the file lies outside the project folder or its name looks like a secret. */
  path: string | null;
  kind: 'add' | 'update' | 'delete' | 'unknown';
  /** For a rename: the new project-relative path, when it can be shown. */
  movedTo?: string | null;
  added: number;
  removed: number;
  /** Only with original tool detail: the unified diff, cut at a byte limit. */
  diff?: string;
  diffTruncated?: boolean;
}
export interface WorkspaceFileChangeTotals { files: number; added: number; removed: number }
/** What a web-search step searched for or opened. `url` has no query string or fragment. */
export interface WorkspaceWebSearch {
  action: 'search' | 'open_page' | 'find_in_page' | 'other';
  query: string | null;
  queries?: string[];
  url?: string | null;
  pattern?: string | null;
}
/** How much of a command the terminal's list shows. */
export const COMMAND_TEXT = 2_000;
export interface WorkspaceTool extends WorkspaceEntryBase {
  kind: 'tool';
  name: string;
  summary: string;
  /** Bounded preview for readers authorized to read this Session's original tool details. */
  preview?: string;
  /**
   * How the command starts as it was written, for the same readers and only when `preview` is not the command itself: it leaves out a text given to it, makes one line of several, is cut, tells
   * a path by its last name, or the command ran in another directory than the Session's. Tells two such commands apart; never one line, so it is not offered to be run again.
   */
  commandStart?: string;
  /** The command as it was written, without credentials; it may be longer than `COMMAND_TEXT`, and is cut to that where it is listed. `commandTextCut`: there was more already. Only where it was asked for (`NativeWorkspaceReadOptions.commandTexts`), for the terminal's list (`SceneCommand.text`): no page of a conversation carries it. */
  commandText?: string;
  commandTextCut?: true;
  state: WorkspaceState;
  durationMs: number | null;
  exitCode: number | null;
  detailAvailable: boolean;
  detailReason: string | null;
  detail?: { input: string | null; output: string | null; error: string | null; resources: string[] };
  /** A file-change step, or a command that patched files before it went on (`nativeKind` stays `commandExecution`): its files with line counts (at most 200; `filesTruncated` says more were changed). Absent for other tools. */
  files?: WorkspaceFileChange[];
  filesTruncated?: boolean;
  /** Totals over every changed file of the step, including those beyond the listed ones. */
  changeTotals?: WorkspaceFileChangeTotals;
  /** A command with a patch in it that did not go in: `failed`, it changed nothing; `incomplete`, of several files or patches some may have been changed. The exit code may be that of another command on the line. */
  patch?: 'failed' | 'incomplete';
  /**
   * A change the model is still writing: none of it has been done, so its time is not a time the agent changed anything. The step that does it has the
   * same id and comes without this. Once `state` is an ended one it was given up and never done, and is shown nowhere.
   */
  onlyWritten?: true;
  /** A web-search step: what was searched or opened. */
  search?: WorkspaceWebSearch;
  /** A command that is still running or has just run: the end of its output so far, redacted, for readers who may read this Session's tool previews. */
  outputTail?: string;
  outputTruncated?: boolean;
}
export interface WorkspaceRecord extends WorkspaceEntryBase {
  kind: 'plan' | 'question' | 'artifact' | 'notice';
  label: string;
  body: string;
  state: WorkspaceState;
  /** Basename of an imageView Item for readers authorized to read original tool details. */
  imageName?: string;
  /** A picture the agent had drawn did not come off (`state` is `failed`): why, and when the allowance is back, as far as the native source says. */
  drawFailure?: { reason: 'usage_limit' | 'unreported'; resetsAt: string | null };
  /** A native input notice that supersedes an earlier attribution for the same Item. */
  inputBindingIssue?: 'multiple-sources' | 'duplicate' | 'conflict' | 'compacted';
  /** A page the Session published ("it drew this"); the entry's label is `Page`. */
  page?: PublishedPageRef;
}
/**
 * One native reasoning record of a Turn: a Codex `reasoning` Item or one Claude thinking block, in native order.
 * The body is only what the native record holds in readable form. Encrypted, redacted or omitted reasoning stays
 * `readable: false` with an empty body; nothing is inferred from the answer. Readers need project read access, and
 * these entries never enter Leader notices or notice packages.
 */
export interface WorkspaceReasoning extends WorkspaceEntryBase {
  kind: 'reasoning';
  /** summary: provider reasoning summary; raw: readable native reasoning text; thinking: Claude thinking text; none: nothing readable. */
  source: 'summary' | 'raw' | 'thinking' | 'none';
  readable: boolean;
  body: string;
  /** Why nothing readable is shown, for example encrypted or omitted reasoning. Null when readable. */
  unavailableReason: string | null;
  state: WorkspaceState;
}
export type WorkspaceEntry = WorkspaceMessage | WorkspaceTool | WorkspaceRecord | WorkspaceReasoning;
/** Tokens the native source reported for one Turn. Null fields were not reported, never zero by inference. */
export interface WorkspaceTurnUsage {
  outputTokens: number | null;
  /** Reasoning or thinking tokens, already counted inside outputTokens. */
  reasoningOutputTokens: number | null;
  /** Where the numbers come from, so a reader can check them against the native record. */
  source: 'codex-token-usage' | 'claude-result';
  /** False when the numbers cannot be proved for the whole Turn (for example its start was not observed); they are then null. */
  complete?: boolean;
}
/** Why a Turn failed or was interrupted, as the native record states it. */
export interface WorkspaceTurnFailure {
  /** The classified category (quota_exhausted, authentication_failed, rate_limited, provider_unavailable, provider_rejected, connection_lost, context_window_exceeded, unsupported_model, native_failure) or `unreported`. */
  category: string;
  /** One plain sentence for the category. */
  summary: string;
  /** The native error message, bounded and with credentials removed; null when the native record has none. */
  message: string | null;
  httpStatus: number | null;
  providerCode: string | null;
}
/** The file changes one Turn's own patch steps made, without their diffs: enough to draw a summary line. */
export interface WorkspaceTurnChanges {
  files: number;
  added: number;
  removed: number;
  /** True when a step listed fewer files than it changed or a diff was cut. */
  truncated: boolean;
  /** False when some of the Turn's steps were not part of this read, so the numbers may be lower than the Turn's. */
  complete: boolean;
}
/** The per-Turn read of file changes (`GET .../turns/:turnId/changes`). */
export interface SessionTurnChanges {
  sessionKey: SessionKey;
  turnId: string;
  files: WorkspaceFileChange[];
  totals: WorkspaceFileChangeTotals;
  truncated: boolean;
  /** `patch-steps`: only files the agent changed through its own file-change steps in this Turn. Changes made by shell commands, pulls or merges are not seen. */
  scope: 'patch-steps';
  limitations: string[];
  observedAt: string;
}
export interface WorkspaceTurn {
  id: string;
  state: WorkspaceState;
  startedAt: string | null;
  /** As on an entry: when the words this Turn answers entered the Session. */
  sentAt?: string;
  completedAt: string | null;
  origin: WorkspaceOrigin | null;
  order?: WorkspaceOrderAnchor;
  /** Per-Turn native token usage when the source reported it; absent or null when unknown. */
  usage?: WorkspaceTurnUsage | null;
  /** What this Turn's own edits changed, when its diff was recorded (read the files from the per-Turn diff API). */
  diffSummary?: TurnDiffSummary;
  /** Present on a failed Turn (and an interrupted one that reports an error). `unreported` says the native record gave no reason. */
  failure?: WorkspaceTurnFailure | null;
  /** Summary of this Turn's own file-change steps; absent when the Turn changed no files or the read did not include its steps. */
  changes?: WorkspaceTurnChanges | null;
}
export interface NativeWorkspacePage {
  entries: WorkspaceEntry[];
  turns: WorkspaceTurn[];
  nextCursor: string | null;
  observedAt: string;
  historyMode: 'legacy' | 'paginated' | 'unknown';
  method: 'timeline' | 'items' | 'turns-full';
  partial: boolean;
  /** Complete Item enumeration, independent of public text preview truncation. */
  itemEnumerationComplete?: boolean;
  limitations: string[];
  unsupportedKinds: string[];
}
export interface NativeWorkspaceReadOptions {
  cursor?: string;
  limit?: number;
  turnId?: string;
  itemId?: string;
  /** The coordinator must separately authorize original tool evidence. */
  detail?: boolean;
  /** The commands as they were written come along (`WorkspaceTool.commandText`). */
  commandTexts?: true;
}
export type WorkspaceRuntimeUpdate = {
  projectId: string;
  sessionId: string;
  threadId: string;
  turnId: string | null;
  observedAt: string;
} & ({ kind: 'entry'; entry: WorkspaceEntry } |
  { kind: 'text-delta'; itemId: string; delta: string; truncated?: boolean } |
  /** More output of a running command. The coordinator keeps only the end of it and removes credentials before any reader sees it. */
  { kind: 'output-delta'; itemId: string; delta: string; truncated?: boolean } |
  /** More readable reasoning text: `summary` is the provider's summary text, `raw` the native reasoning text, `thinking` Claude's. */
  { kind: 'reasoning-delta'; itemId: string; delta: string; source: 'summary' | 'raw' | 'thinking'; truncated?: boolean } |
  { kind: 'turn'; turn: WorkspaceTurn } |
  { kind: 'reset'; reason: string });
export interface WorkspaceLiveRead {
  cursor: string;
  resetRequired: boolean;
  entries: WorkspaceEntry[];
  turns: WorkspaceTurn[];
  freshness: 'live' | 'stale' | 'unavailable';
  limitations: string[];
  /** A current scoped start notification, never inferred from historical Turn status. */
  activeTurnId?: string | null;
}
export interface SessionTimelinePage {
  sessionKey: SessionKey;
  sessionTitle: string;
  entries: WorkspaceEntry[];
  pending: WorkspaceMessage[];
  turns: WorkspaceTurn[];
  /** Independently advancing native history and business message positions. */
  nextCursor: string | null;
  messagesCursor: string | null;
  observedAt: string;
  partial: boolean;
  limitations: string[];
  /** Present only when the native record cannot be opened and waiting will not change that: the Session's work directory was
   * removed. A read that failed for now (connection, runtime) does not carry it; neither does a closed Session. A client keys
   * on this, never on the words in `limitations`. */
  recordGone?: true;
  unsupportedKinds: string[];
  live: WorkspaceLiveRead;
  capabilities: { history: boolean; live: boolean; originalToolDetail: boolean; reason: string | null };
}
