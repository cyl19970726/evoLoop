import { z } from "zod";
export * from "./runtime-errors.js";
import type { EvaluationFixedRef } from "./evaluation.js";
import type { ExecutionProfileSnapshot, SessionExecutionProfile } from "./session-recovery.js";
import type { NativeInputEvent } from "./native-input.js";
import type { NativeWorkspacePage, NativeWorkspaceReadOptions, WorkspaceEntry, WorkspaceRuntimeUpdate } from "./session-timeline.js";
import { staffingExceptionSchema } from "./staffing.js";

export const runtimeReconcileSchema = z.strictObject({ expectedVersion: z.number().int().positive(), reason: z.string().trim().min(1).max(4000), turnCursor: z.string().min(1).max(2048).optional() });
export const runtimeCompactionIntentSchema = z.strictObject({
  operationId:z.uuid(), threadId:z.uuid(), expectedSessionVersion:z.number().int().positive(),
  expectedGateVersion:z.number().int().positive(), evidenceRef:z.string().trim().min(1).max(4000),
  reason:z.string().trim().min(1).max(4000),
});
export const preTurnContinueSchema = z.strictObject({
  operationId: z.uuid(), sessionId: z.uuid(), originalOperationId: z.uuid(),
  expectedVersion: z.number().int().positive(), expectedGateVersion: z.number().int().positive(),
  evidenceRef: z.string().trim().min(1).max(4000), reason: z.string().trim().min(1).max(4000),
});
export const messagePreTurnContinueSchema = preTurnContinueSchema.extend({
  expectedMessageVersion: z.number().int().positive(),
});
// Only the coordinator and persistence adapters parse native refusal proofs.
export const preTurnProofSchema = /* @__PURE__ */ createPreTurnProofSchema();
function createPreTurnProofSchema() {
  const hash = z.string().regex(/^[a-f0-9]{64}$/);
  // The pictures part of a Task Run's first message: none, attached, named by path (runtime takes no images), or failed to prepare.
  const pictures = z.strictObject({ hash, kind: z.enum(["none", "attached", "named", "failed"]), count: z.number().int().min(0).max(64) });
  return z.strictObject({
    threadId: z.uuid(), operationId: z.uuid(), requestId: z.number().int().positive(),
    code: z.literal(-32600), inputHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    observedAtUtc: z.string().datetime({ offset: true }),
    status: z.enum(["observed", "approved", "attempting", "consumed"]),
    decisionOperationId: z.uuid().nullable(), reviewerActorId: z.string().min(1).max(240).nullable(),
    evidenceRef: z.string().min(1).max(4000).nullable(),
    decisionReason: z.string().min(1).max(4000).nullable().optional(),
    gateVersionAtApproval: z.number().int().positive().optional(),
    /** What `inputHash` is made of: the Task's own text, which a continuation must repeat exactly, and the pictures part. Absent on proofs
     * recorded before pictures were sent, whose whole input was the Task's text. */
    inputParts: z.strictObject({ bodyHash: hash, pictures }).optional(),
  });
}
export type PreTurnProof = z.infer<typeof preTurnProofSchema>;
export type TaskInputPictures = NonNullable<PreTurnProof["inputParts"]>["pictures"];
/** An approved continuation that went out with the approved Task text but a different pictures part (the pictures were lost, came back, or
 * the runtime no longer takes images): recorded as a `run.continuationInput` event when its one attempt is claimed. */
export interface ContinuationInputChange { approvedInputHash: string; inputHash: string; pictures: TaskInputPictures; reason: string }

const id = z.uuid();
const boundedText = (max: number) => z.string().trim().min(1).max(max);
const text = boundedText(4000);
const common = { projectId: id, operationId: id };
export const runtimeCommands = [
  z.strictObject({ ...common, type:z.literal("runtime.handoff.record"),runId:id,stage:z.enum(["received","read","adopted","effect"]),evidence:text }),
  z.strictObject({ ...common, type: z.literal("runtime.session.reserve"), sessionId: id, roleId: text, cwd: z.string().min(1).max(1024).regex(/^\//), authorizationScope: text, model: text.optional(), reasoningEffort: boundedText(100).optional(), sandbox: z.literal("danger-full-access").default("danger-full-access"), approvalPolicy: z.literal("never").default("never"),
    /** The written reason for adding this Session although the staffing check has blockers (DEC-038, DEC-055); kept in the reservation event. */
    staffingException: staffingExceptionSchema.optional() }),
  z.strictObject({ ...common, type: z.literal("runtime.session.close"), sessionId: id, expectedVersion: z.number().int().positive(), reason: text }),
  z.strictObject({ ...common, type: z.literal("runtime.run.reserve"), runId: id, taskId: id, sessionId: id, expectedVersion: z.number().int().positive(), input: text,
    evaluation: z.strictObject({ evaluationId: id, revisionId: id, caseId: id, conditionId: id }).optional() }),
  z.strictObject({ ...common, type: z.literal("runtime.run.abandonReadOnly"), runId: id, expectedVersion: z.number().int().positive(), reason: text, evidence: text }),
  z.strictObject({ ...common, type: z.literal("runtime.run.interrupt"), runId: id, reason: text }),
  /** Stop a Run that is no longer wanted (DEC-043): marks it, voids its unsealed signed intent, interrupts it if it runs. */
  z.strictObject({ ...common, type: z.literal("runtime.run.stop"), runId: id, expectedVersion: z.number().int().positive(), reason: text }),
];

export type RuntimeSessionState = "reserved" | "creating" | "ready" | "closing" | "unknown" | "closed";
export type RuntimeRunState = "requested" | "dispatching" | "running" | "completed" | "failed" | "interrupted" | "unknown";
export interface RuntimeSessionRecord {
  /** Set by `list sessions` (the coordinator judges it): whether a Run can start now, and why not. `ready` is the stored lifecycle, not "can take work". Absent: an older server. */
  usable?: boolean; unusable?: Array<{ code: string; reason: string }>;
  projectId: string; id: string; roleId: string; cwd: string; authorizationScope: string;
  model: string | null; sandbox: "read-only" | "workspace-write" | "danger-full-access"; approvalPolicy: "on-request" | "untrusted" | "never";
  /** Native thread/start acknowledgement. Null for historical Sessions without this observation. */
  observedModel?: string | null; observedProvider?: string | null;
  /** The exact model the most recent observed Turn of this Session reported (a Run's or a message's) and when; absent until one was observed. */
  actualModel?: string | null; actualModelAt?: string | null;
  state: RuntimeSessionState; version: number; nativeThreadId: string | null; nativeSessionId: string | null;
  operationId: string; actorId: string; createdAt: string; updatedAt: string;
  /** Persisted native-start permit; null/absent for historical unmanaged Sessions. */
  nativeEnvironmentEpoch?: number | null;
  closeOperationId?: string | null; closeAttemptedAt?: string | null; closeVerifiedAt?: string | null;
  /** Adopted configured profile and its native activation status. */
  executionProfile?: SessionExecutionProfile | null;
  /** Immutable native runtime chosen at reservation; absent rows predate providers and are Codex. */
  runtimeProvider?: RuntimeProvider;
}
export interface RuntimeRunRecord {
  projectId: string; id: string; taskId: string; taskRevisionId: string; basisSetId: string;
  sessionId: string; operationId: string; input: string; inputHash: string;
  state: RuntimeRunState; version: number; nativeTurnId: string | null;
  interruptRequested: boolean; resultSummary: string | null; actorId: string; createdAt: string; updatedAt: string;
  /** Set by runtime.run.stop; no new Run state: a stopped Run still moves through the existing states to a terminal one. */
  stopRequestedAt?: string | null; stopReason?: string | null; stopRequestedBy?: string | null;
  /** The adapter's failure category when the Run failed (quota_exhausted, authentication_failed, …); null otherwise. */
  failureCategory?: string | null;
  /** Immutable native environment used for this original dispatch, never inferred from the current child. */
  nativeEnvironmentEpoch?: number | null;
  evaluationBinding?: { evaluationId: string; revisionId: string; caseId: string; conditionId: string;
    sourceTaskRevisionId: string; actualTaskRevisionId: string; attemptId: string } | null;
  evaluationPacket?: EvaluationPacketBinding | null;
  /** Immutable configured launch profile; this is not provider-reported actual model telemetry. */
  executionProfile?: ExecutionProfileSnapshot | null;
  /** Exact native pre-turn refusal and one-shot reviewed continuation for this original operation. */
  preTurnProof?: PreTurnProof | null;
  /** Provider-reported usage of the bound terminal Turn; null when the provider did not report it. */
  usage?: RuntimeUsage | null;
  /** Provider-reported cost in USD of the bound terminal Turn; never estimated. */
  costUsd?: number | null;
  /** What the runtime reported for this Run's Turn (migration 099): the model that answered, the effort in force, the subagents' models.
   *  A field that was not observed is null; this is never filled from the configured profile. Absent until a Turn was observed. */
  actual?: RunActual | null;
}
/** The observed side of a Run's Turn, kept beside the configured executionProfile. */
export interface RunActual {
  model: string | null;
  /** The effort the runtime reported for the Turn (Codex: the Thread's readback), whether or not one was requested; null when not read. */
  reasoningEffort: string | null;
  subagentModels: string[];
  /** Whether the Run's configured profile asked for an effort (true), left it to the runtime's default (false), or this was not recorded (null/absent).
   *  Kept apart from the reported value: a configured effort is never the reported one. */
  effortRequested?: boolean | null;
}
/** Trusted caller proof that thread/resume explicitly failed before any turn/start call. */
export interface NativeResumeRejection {
  kind: "native_resume_rejected";
  operationId: string;
  code: number;
  category: "rollout_not_found" | "thread_unavailable" | "invalid_params" |
    "method_not_found" | "permission_denied" | "server_rejected";
}
/** Packet bytes live in a controlled Blob; this immutable binding describes the exact native input. */
export interface EvaluationPacketBinding {
  payloadRef: string; contentHash: string; manifestHash: string; builderVersion: string;
  sources: EvaluationFixedRef[];
}
export interface RuntimeRecordEvent {
  projectId: string; id: string; runId: string | null; sessionId: string | null;
  kind: "session.reserved" | "session.creating" | "session.bound" | "session.unknown" | "session.closeRequested" | "session.archiveAttempted" | "session.closed" |
    "run.requested" | "run.continuationInput" | "run.methodPages" | "run.dispatching" | "run.dispatchWithdrawn" | "run.preflightRejected" | "run.dispatchRejected" | "run.bound" | "run.status" | "run.unknown" |
    "turn.effortObserved" | "usage.staleReadingIgnored" | "run.reviewed" | "message.preTurnReviewed" | "run.reconciled" | "run.interruptRequested" | "run.interruptResult" | "run.stopRequested" |
    "session.executionProfile.activationStarted" | "session.executionProfile.active" |
    "session.executionProfile.unknown" | "session.executionProfile.rejected" |
    "runtime.approvalDeclined" | "native.childDiagnostic" | "handoff.received" | "handoff.read" | "handoff.adopted" | "handoff.effect";
  detail: string; nativeTurnId: string | null; cursor: string | null; itemsDigest: string | null;
  actorId: string; createdAt: string;
}

/**
 * Only bounded transport facts may cross the native child diagnostic boundary. Server-side only: marked pure so that a bundle which does not
 * use them (the workbench's first load) leaves them out.
 */
const nativeDiagnosticUtc = /* @__PURE__ */ z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
/** `line_limit`: a native line passed our own size bound and this side cut the connection; `protocol_error`: the child sent something invalid. */
const nativeStopReason = /* @__PURE__ */ z.enum(["adapter_closed", "stdout_closed", "stdin_error", "process_exited", "spawn_error", "line_limit", "protocol_error"]);
export const nativeChildDiagnosticSchema = /* @__PURE__ */ z.strictObject({
  startId: z.uuid(), pid: z.number().int().positive().refine(Number.isSafeInteger).nullable(),
  startedAtUtc: nativeDiagnosticUtc, observedAtUtc: nativeDiagnosticUtc,
  firstLossAtUtc: nativeDiagnosticUtc, firstLossReason: nativeStopReason,
  stopReason: nativeStopReason, exitObserved: z.boolean(), exitedAtUtc: nativeDiagnosticUtc.nullable(),
  exitCode: z.number().int().nonnegative().refine(Number.isSafeInteger).nullable(),
  exitSignal: z.string().regex(/^SIG[A-Z0-9]{1,20}$/).nullable(), nativeTurnOutcome: z.literal("unknown"),
}).refine(value => value.exitObserved ? value.exitedAtUtc !== null :
  value.exitedAtUtc === null && value.exitCode === null && value.exitSignal === null);
export type NativeChildDiagnosticRecord = z.infer<typeof nativeChildDiagnosticSchema>;

/** Why a message waits when the native conversation cannot be read back. Own Sessions act on it. */
export const UNREADABLE_THREAD = "Owned native Thread could not be read";

/** A runtime session is a project-owned binding, never an arbitrary native thread ID. */
export interface RuntimeBinding {
  sessionId: string;
  roleId: string;
  projectId: string;
  nativeThreadId: string;
  nativeSessionId: string;
  cwd: string;
  authorizationScope: string;
  owner: RuntimeOwner;
  observedModel?: string | null; observedProvider?: string | null;
  /** Persisted Session profile for an exact native resume; omitted only for legacy read-only inspection. */
  resumeProfile?: { actorId: string; model: string | null; reasoningEffort?: string | null; sandbox: "read-only" | "workspace-write" | "danger-full-access";
    approvalPolicy: "on-request" | "untrusted" | "never"; executionProfileRevisionId?: string;
    /** `SessionExecutionProfile.earlierModels`: until a Turn has begun with `model`, the runtime may still name one of these for the Thread. */
    earlierModels?: readonly string[] };
}

export interface RuntimeSessionSpec {
  /** Trusted reservation actor; not sent as user-editable native input. */
  actorId?: string;
  sessionId: string;
  roleId: string;
  projectId: string;
  cwd: string;
  authorizationScope: string;
  model?: string;
  reasoningEffort?: string | null;
  executionProfileRevisionId?: string;
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  approvalPolicy: "on-request" | "untrusted" | "never";
  /** Runtime the Session was reserved for; absent means codex. Routes creation when one service drives both. */
  provider?: RuntimeProvider;
}

export interface RuntimeTurn {
  id: string;
  status: string;
  /** Native settled timestamp in canonical UTC; null while history has not proved completion. */
  completedAtUtc?: string | null;
  /** Classified native failure metadata; never raw provider text or session material. */
  error?: RuntimeTurnFailure;
  /** Provider-reported usage for this Turn when the provider reports it per Turn. */
  usage?: RuntimeUsage | null;
  /** Effort the Thread reported right after turn/start, when the Run carried one; null when it could not be read back. */
  observedReasoningEffort?: string | null;
  /** Provider-reported cost in USD for this Turn; absent when the provider reports none. */
  costUsd?: number | null;
  /** The exact model ID the runtime reported answering this Turn (Claude: the main thread's assistant messages; Codex: the Thread read back
   *  after turn/start); null when it could not be read; absent when the adapter observes none. Never the configured value. */
  observedModel?: string | null;
  /** Exact model IDs the Turn's subagents answered with (a child's own messages); empty or absent when none were observed. */
  subagentModels?: string[];
  /** What the native runtime reported loading for this Turn; absent when the adapter observes none. */
  observedCapabilities?: RuntimeObservedCapabilities | null;
}

/**
 * What one Claude Turn loads besides the runtime's own discovery, computed from the Role's skill selection.
 * Each source the Role uses becomes one local plugin whose `skills/<name>` entries link to the original skill
 * directories, so a Turn always reads the skills as they are on disk. This is a context selection, not a
 * security boundary: a Session with full access can still read any file.
 */
export interface RuntimeSkillPlan {
  /** sha256 over the plugins, their links, `off` and `builtin`; the same plan always yields the same hash. */
  planHash: string;
  plugins: Array<{
    /** Plugin name the runtime qualifies skill names with (`<name>:<skill>`). */
    name: "evoloop" | "project" | "personal";
    /** Absolute directory holding `.claude-plugin/plugin.json` and `skills/<skill>` links. */
    root: string;
    skills: Array<{ name: string; target: string }>;
  }>;
  /** Names the runtime discovers by itself (built-ins, project `.claude/skills`) that this plan turns off. */
  off: string[];
  /** false turns off the skills bundled with the runtime. */
  builtin: boolean;
}

/** A runtime's own discovery for one work directory. Bounded names and metadata; never skill bodies. */
export interface RuntimeCapabilityListing {
  skills: Array<{ name: string; path: string; scope: "user" | "repo" | "system" | "admin"; enabled: boolean;
    description: string | null; pluginId: string | null }>;
  /** Installed plugins; null when the list could not be read (see errors). */
  plugins: Array<{ name: string; enabled: boolean }> | null;
  /** Configured MCP servers and their auth state; null when the list could not be read. */
  mcpServers: Array<{ name: string; auth: string | null }> | null;
  /** Methods whose list could not be read. */
  errors: string[];
}

/** Bounded native report of what one Turn loaded. Names only, never skill bodies or paths. */
export interface RuntimeObservedCapabilities {
  /** claude.init: the session init message of the Turn process. */
  source: "claude.init";
  observedAtUtc: string;
  /** Skill plan the adapter supplied for this Turn; null when none was configured. */
  planHash: string | null;
  /** Skill names the runtime reported loading, after the plan's filters. */
  discoveredSkills: string[];
  /** Plan skills as the runtime names them (`<plugin>:<skill>`); null when no plan was supplied. */
  allowedSkills: string[] | null;
  /** Plan skills the runtime did not report; non-empty means the Turn ran without them. */
  missingSkills: string[];
  plugins: string[];
  /** Plugin load errors as category only (e.g. path-not-found); messages are not kept. */
  pluginErrors: string[];
  /**
   * MCP server names the runtime reported. evoLoop gives a Session none, so any entry is a server it did not
   * configure (for example an account connector) and the Turn could reach its tools.
   */
  mcpServers: string[];
  /** project: the runtime read project settings (hooks, CLAUDE.md, project skills); explicit: only what the adapter passed. */
  contextMode: "project" | "explicit";
  /** Project instruction file the adapter passed in explicit mode; null when none or in project mode. */
  instructions: { file: "AGENTS.md" | "CLAUDE.md"; contentHash: string; truncated: boolean } | null;
}

/** Provider-reported token usage. Null fields were not reported, never zero by inference. */
export interface RuntimeUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadInputTokens?: number | null;
  cacheCreationInputTokens?: number | null;
}

/**
 * The four classes a person acts on. Quota/auth needs the account owner (top up or re-authorize), a long context is
 * compacted by the runtime itself, a lost connection usually clears by itself, and the rest needs a look at the original error.
 */
export type NativeFailureClass = "quota_or_auth" | "context_too_long" | "connection" | "other";
/** Null when there is no native error: no category, or one of the two that say the Turn never began (NEVER_STARTED_ and REFUSED_AT_START_FAILURE_CATEGORY). */
export const nativeFailureClass = (category: string | null | undefined): NativeFailureClass | null =>
  !category || category === "never_started" || category === "refused_at_start" ? null
    : category === "quota_exhausted" || category === "authentication_failed" ? "quota_or_auth"
    : category === "context_window_exceeded" ? "context_too_long"
    : category === "connection_lost" || category === "provider_unavailable" ? "connection" : "other";

export interface RuntimeTurnFailure {
  /** Absolute reset reported by this quota failure, when available. */
  quotaResetAt?: string | null;
  quotaResetText?: string | null;
  /** context_window_exceeded: the same Session may be retried; the native runtime compacts before its next Turn. */
  category: "unsupported_model" | "rate_limited" | "provider_rejected" | "provider_unavailable" |
    "context_window_exceeded" | "budget_exceeded" | "authentication_failed" | "quota_exhausted" | "connection_lost" | "native_failure";
  providerCode: string | null;
  httpStatus: number | null;
  summary: string;
}

/**
 * `summary` of a `quota_exhausted` failure that came while the engine had the conversation summed up. In the first Turn with another model that is the work of
 * the one before it: that one's quota is spent then, and the new one has done nothing yet.
 */
export const QUOTA_SPENT_SUMMING_UP = "Model provider quota or balance exhausted while the conversation was being summed up";

/** Outcome of one smallest request to a provider outside every Session: it answered, it refused (why), or the try itself did not finish. */
export type ProviderProbeResult = { outcome: "passed" } | { outcome: "refused"; failure: RuntimeTurnFailure } | { outcome: "error"; detail: string };

/**
 * One Turn outside every Session, to see what the engine can do (DEC-075). Same model and same rights as a Session of the Role; `cwd` is an
 * empty directory made for it. `skills` is what the Role's Sessions load, in the form this engine takes it.
 */
export interface CapabilityTrialTurn {
  model: string | null;
  cwd: string;
  prompt: string;
  /** What the engine's own question is answered with, at once and by the system. Null: a question gets no answer. */
  questionReply: string | null;
  skills: { codexConfig?: Record<string, unknown>; claudePlan?: RuntimeSkillPlan };
  /** A question and no trial of the engine: the model is told only this, in place of all the engine tells it, and has no right to change anything. */
  plain?: { instructions: string };
  /**
   * Somebody who looks at a copy of what a Session changed and tries it out: told this beside all the engine tells, and free to change that copy (`cwd`)
   * and nothing else. That is kept by the cage the engine as a whole was started in, not by the engine.
   * `step`: told of each thing it does as it goes, a command once when it begins and once when it is over, with the same `id`; as the engine gave it, credentials and all.
   * `shown`: the lines of a file it was given to read, when it is not a command that read them; `cwd`: where a command ran, null when that is not known.
   */
  review?: { instructions: string; step?: (entry: WorkspaceEntry, more?: { shown?: { file: string; from: number; to: number }; cwd?: string | null }) => void };
  /** How long it may take; the engine's own limit for a trial when it is not given. */
  timeoutMs?: number;
  /** Give up at once. The Turn ends as `error`, and no process of its own is left when the call returns. */
  signal?: AbortSignal;
}
/** Only `answered` says something about the engine; `refused` and `error` are about the account, the service or the try itself. */
export type CapabilityTrialTurnResult =
  /** `text`: all it said; of a review what it said last. `looked`, of a review: how many files it read by name, and how many commands it ran. */
  | { outcome: "answered"; text: string; asked: boolean; usage: RuntimeUsage | null; looked?: { files: number; commands: number } }
  | { outcome: "refused"; failure: RuntimeTurnFailure; usage: RuntimeUsage | null }
  | { outcome: "error"; detail: string; usage: RuntimeUsage | null };

/** Bounded native evidence for one maintenance compaction on an owned Thread. */
export interface RuntimeCompactionObservation {
  threadId: string;
  threadStatus: string;
  model: string | null;
  reasoningEffort: string | null;
  latestTurnId: string | null;
  latestTurnStatus: string | null;
  latestTurnCompletedAtUtc: string | null;
  compactionItemId: string | null;
  compactionItemCompleted: boolean;
  tokenUsage: { inputTokens: number | null; outputTokens: number | null } | null;
}

export interface RuntimePage<T> {
  data: T[];
  nextCursor: string | null;
}

/** Read-only observed work. Null means the native history did not provide the fact. */
export interface RuntimeWorkItem {
  id: string;
  kind: "command" | "tool" | "file_change" | "message" | "web_search" | "artifact";
  name: string | null;
  status: string | null;
  exitCode: number | null;
  text: string | null;
  output: string | null;
  error: string | null;
  artifactRefs: string[];
  startedAtUtc: string | null;
  completedAtUtc: string | null;
  durationMs: number | null;
  truncated: boolean;
}
export interface RuntimeWorkPage extends RuntimePage<RuntimeWorkItem> {
  unsupportedCount: number;
  truncated: boolean;
}
export interface RuntimeWorkTrace {
  runId: string;
  nativeTurnId: string;
  source: "owned-native-history";
  observedAt: string;
  turn: RuntimeTurn | null;
  turnMetadata: { status: "found" | "partial" | "not_found"; nextTurnCursor: string | null };
  items: RuntimeWorkItem[];
  unsupportedCount: number;
  truncated: boolean;
  nextCursor: string | null;
  completeness: "complete" | "partial";
  limits: { maxPages: number; maxItems: number; maxFieldChars: number };
}
export interface RuntimeReconcilePartial {
  status: "partial"; changed: false; projectId: string; runId: string; nativeTurnId: string;
  expectedVersion: number; nextTurnCursor: string; reason: string;
}

export interface RuntimeEvent {
  method: string;
  /** Added only by the adapter after matching its registered owned binding. */
  projectId?: string;
  sessionId?: string;
  threadId?: string;
  turnId?: string;
  params: unknown;
}

export interface RuntimeApprovalRequest {
  id: string | number;
  method: string;
  projectId?: string;
  sessionId?: string;
  threadId?: string;
  turnId?: string;
  params: unknown;
}

/** Model choices the native runtime reports for the current login. */
export interface RuntimeModelList {
  status: "available" | "empty" | "unavailable";
  models: string[];
  options: Array<{ model: string; supportedReasoningEfforts: string[]; defaultReasoningEffort: string | null; /** The catalog's display name for the model, when it gives one. */ displayName?: string | null;
    /** The full name of the model `model` stands for, where that is a short one. */ resolvedModel?: string }>;
  error: string | null;
  observedAtUtc: string;
}

/**
 * Minimum history item vocabulary the coordinator reads from `listItems`. Adapters map their
 * native items into these shapes; any other item type passes through and is treated as opaque.
 * The durable `[evoloop-run-operation:<id>]` marker is read from the first `userMessage` text.
 */
export type RuntimeHistoryItem =
  | { id: string; type: "userMessage"; content: Array<{ type: "text"; text: string }> }
  | { id: string; type: "agentMessage"; text: string; phase?: "final_answer" | "commentary" | null }
  | { id: string; type: string; [key: string]: unknown };

export const runtimeProviders = ["codex", "claude"] as const;
export type RuntimeProvider = typeof runtimeProviders[number];
export type RuntimeOwner = "evoloop-codex-app-server" | "evoloop-claude-agent-sdk";
const ownerByProvider = { codex: "evoloop-codex-app-server", claude: "evoloop-claude-agent-sdk" } as const satisfies Record<RuntimeProvider, RuntimeOwner>;
export const runtimeProviderSchema = z.enum(runtimeProviders);
/** The binding owner written by the adapter for one provider. */
export const ownerOf = (provider: RuntimeProvider): RuntimeOwner => ownerByProvider[provider];
/** Provider for a binding owner; null for a foreign owner string. */
export function providerOfOwner(owner: unknown): RuntimeProvider | null {
  for (const provider of runtimeProviders) if (ownerByProvider[provider] === owner) return provider;
  return null;
}
/** Persisted Session provider; rows that predate providers are Codex. */
export const sessionProvider = (session: { runtimeProvider?: RuntimeProvider | null }): RuntimeProvider =>
  session.runtimeProvider ?? "codex";
/** True when the binding was written by the adapter of the Session's own provider. */
export const bindingMatchesSession = (binding: { owner: unknown }, session: { runtimeProvider?: RuntimeProvider | null }): boolean =>
  binding.owner === ownerOf(sessionProvider(session));

/**
 * What one adapter can promise. The coordinator reads these declarations instead of
 * assuming a provider; an absent capability is unsupported, never silently emulated.
 */
export interface RuntimeCapabilities {
  provider: RuntimeProvider;
  /** shared: one child serves every Session, so one transport loss affects all in-flight Turns. */
  process: "shared" | "per_turn";
  delivery: {
    /** Input can be added to an active Turn. */
    midTurnInput: boolean;
    /** An idle owned Turn can be started without waiting for the ordinary message queue. */
    idleTurnStart: boolean;
    /** The caller's operation key is echoed in native history, so Turn correlation needs no text marker. */
    callerAssignedTurnKey: boolean;
    /** The caller can choose the native Session ID before creation. */
    callerAssignedSessionId: boolean;
    /** A Turn can take image input (Codex `localImage`). Absent means unsupported. */
    imageInput?: boolean;
  };
  /** Outcome classes this adapter can return for a native start besides Unknown. */
  errors: { notSent: boolean; rejected: boolean };
  compaction: {
    /** The native runtime compacts by itself before the context window overflows. */
    autoCompacts: boolean;
    /** How an owner-requested compaction is triggered, if at all. */
    mode: "owned_request" | "unavailable";
  };
  history: { workTrace: boolean; workspace: boolean };
  naming: boolean;
  /** native: the provider archives the Thread; adapter_ledger: the adapter durably refuses further Turns; the native transcript is kept. */
  archive: "native" | "adapter_ledger" | "unavailable";
  nativeInput: boolean;
  executionProfileActivation: boolean;
  modelList: boolean;
  usage: "per_turn" | "unavailable";
  cost: boolean;
}

/** One helper a Session's engine opened for it, and what it was last given to do. The times are milliseconds. */
export interface RuntimeHelper {
  id: string;
  /** The first words it was given, cut short; null when none were heard. */
  asked: string | null;
  state: "working" | "done" | "failed" | "stopped";
  startedAt: number; endedAt: number | null;
  /** Why it failed, as the engine says it. */
  problem: string | null;
  /** It is over, and the Session's model has not worked since with that before it. */
  unread: boolean;
  /** It was asked from here to stop, whatever became of that. */
  rested: boolean;
  /** The command it runs now, in one line without credentials, and since when. Null when it runs none, and once it is over. */
  runs: { command: string; startedAt: number } | null;
}
/** What `listItems` adds to the items, only when asked. */
export interface ListItemsOptions { commandTimes?: boolean }
export interface RuntimePort {
  /** Declared adapter capabilities. Optional only for legacy test doubles; real adapters declare them. */
  capabilities?(): RuntimeCapabilities;
  /** Model choices for the current native login. */
  listModels?(): Promise<RuntimeModelList>;
  /** What the runtime discovers for a work directory, read on demand without starting a Session. */
  listCapabilities?(cwd: string, options?: { skillsOnly?: boolean }): Promise<RuntimeCapabilityListing>;
  /** Handles belong to one owned stdio connection, never to a replacement process. */
  nativeInputConnectionId?(): string | null;
  onNativeInput?(listener: (event: NativeInputEvent) => void | Promise<void>): () => void;
  hasPendingInput?(id: string, connectionId: string): boolean;
  /** One entry per question. An empty list answers that question with nothing (nobody answered); it is never filled in with an option. */
  respondToInput?(id: string, connectionId: string, answers: Record<string, string[]>): Promise<void>;
  create(spec: RuntimeSessionSpec): Promise<RuntimeBinding>;
  /** Resume the owned Thread with the current versioned execution profile. */
  resume(binding: RuntimeBinding, spec: RuntimeSessionSpec): Promise<RuntimeBinding>;
  inspect(binding: RuntimeBinding): Promise<unknown>;
  /** Only the existing owner connection may issue this once for a durable operation. */
  compactThread?(binding: RuntimeBinding, baselineTurnId: string,
    beforeSend: (requestId: number) => Promise<void>, afterAccepted?: (connectionId: string) => Promise<void>): Promise<string | null>;
  observeCompaction?(binding: RuntimeBinding, targetTurnId?: string): Promise<RuntimeCompactionObservation>;
  /** Read the exact owned Thread's native title; null means no title is set. */
  readThreadName?(binding: RuntimeBinding): Promise<string | null>;
  /** Name metadata only; this must never start a model Turn. */
  setThreadName?(binding: RuntimeBinding, name: string): Promise<void>;
  listTurns(binding: RuntimeBinding, cursor?: string): Promise<RuntimePage<RuntimeTurn>>;
  /**
   * Read the model and effort the Thread reports for this exact Turn, when it is still the Thread's latest one. A second chance for a Turn whose start-time
   * readback was missed (the history store was not yet attached): null for either value means "could not be read", never a guess. Read only.
   */
  observeTurnEffort?(binding: RuntimeBinding, turnId: string): Promise<{ reasoningEffort: string | null; model: string | null }>;
  /**
   * The Turn's items as the runtime gives them. `commandTimes` asks for each command item's start and end where the runtime records them
   * (`startedAtMs`, `completedAtMs`); without it the items are exactly as stored, so digests over them stay the same across versions.
   */
  listItems(binding: RuntimeBinding, turnId: string, cursor?: string, options?: ListItemsOptions): Promise<RuntimePage<unknown>>;
  /** Optional classified trace capability. Absence means unsupported, never an empty complete trace. */
  readWorkPage?(binding: RuntimeBinding, turnId: string, cursor?: string): Promise<RuntimeWorkPage>;
  /** Source-ordered, permission-neutral display facts. Never resumes or starts work. */
  readWorkspaceHistory?(binding: RuntimeBinding, options?: NativeWorkspaceReadOptions): Promise<NativeWorkspacePage>;
  /** Public display updates from this same native owner connection, not a replay log. */
  onWorkspaceUpdate?(listener: (event: WorkspaceRuntimeUpdate) => void): () => void;
  /** `extra.images`: absolute paths of local pictures sent with the text. Only for a runtime that declares `delivery.imageInput`; an adapter without it refuses images as not sent rather than dropping them. */
  startTurn(binding: RuntimeBinding, input: string, operationId: string,
    executionProfile?: ExecutionProfileSnapshot | null, extra?: { images?: string[] }): Promise<RuntimeTurn>;
  interruptTurn(binding: RuntimeBinding, turnId: string): Promise<void>;
  /**
   * Stops the helpers a Thread opened, which outlive its Turn in an engine that has this; says whether none is at work any more. `interruptTurn` asks
   * them too and does not wait. True for a Thread the engine does not run. While the Thread runs a Turn none is asked, for they are that one's: with
   * `besideTurn` those at work now are asked all the same, and only they are waited for.
   */
  stopHelpers?(nativeThreadId: string, within?: number, besideTurn?: boolean): Promise<boolean>;
  /** Whether a helper of this Session is at work, as far as was heard on the connection of now. */
  helpersAtWork?(sessionId: string): boolean;
  /** The helpers of this Session, as they came: those at work, and those that are over until it next begins a Turn with none at work. */
  helpers?(sessionId: string): RuntimeHelper[];
  /** Told when one of them begins or is over. */
  onHelpers?(listener: (session: { projectId: string; sessionId: string }) => void): () => void;
  /** When each command of those helpers ran, `null` for one that still does. The engine leaves the command of one that is stopped at work. */
  helperCommands?(nativeThreadId: string): Array<[number, number | null]>;
  /** Optional native archive; an acknowledgement alone never proves archival. */
  archiveThread?(binding: RuntimeBinding): Promise<void>;
  /** True only after the exact owned identity appears in native archived history. */
  isThreadArchived?(binding: RuntimeBinding): Promise<boolean>;
  /** True only when the exact owned identity appears in the native unarchived listing (the counterpart of isThreadArchived; used to tell "gone" from "unreadable"). */
  isThreadListed?(binding: RuntimeBinding): Promise<boolean>;
  onEvent(listener: (event: RuntimeEvent) => void): () => void;
  onApprovalRequest(listener: (request: RuntimeApprovalRequest) => void | Promise<void>): () => void;
  close(): Promise<void>;
}
