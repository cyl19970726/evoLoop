import type { FlowStepState } from "./flow.js";
import type { TaskReaderState } from "./task-opinion.js";
import { z } from "zod";
import type { DocumentKind, DocumentStatus, TaskKind, TaskState } from "./index.js";

const id = z.uuid();
const note = z.string().trim().min(1).max(4000);
const timestamp = z.iso.datetime({ offset: true });

export const leaderWorkPlanCommandSchema = z.strictObject({
  projectId: id,
  operationId: id,
  taskId: id,
  expectedTaskVersion: z.number().int().positive(),
  expectedPlanVersion: z.number().int().nonnegative(),
  plannedStartAt: timestamp.nullable(),
  dueAt: timestamp.nullable(),
  priority: z.number().int().min(1).max(4).nullable(),
  reason: note,
}).superRefine((value, ctx) => {
  if (value.plannedStartAt && value.dueAt && Date.parse(value.plannedStartAt) > Date.parse(value.dueAt))
    ctx.addIssue({ code: "custom", path: ["dueAt"], message: "dueAt must not precede plannedStartAt" });
});

export const leaderWorkDependenciesCommandSchema = z.strictObject({
  projectId: id,
  operationId: id,
  taskId: id,
  expectedTaskVersion: z.number().int().positive(),
  expectedDependencyVersion: z.number().int().nonnegative(),
  dependsOnTaskIds: z.array(id).max(100).refine(ids => new Set(ids).size === ids.length, "duplicate Task IDs"),
  reason: note,
});
export const leaderWorkReviewCommandSchema = z.strictObject({
  projectId: id,
  operationId: id,
  taskId: id,
  expectedTaskVersion: z.number().int().positive(),
  expectedTaskRevisionId: id,
  expectedWorkChangeSequence: z.number().int().nonnegative(),
  decision: z.enum(["acknowledged", "deferred"]),
  reason: note,
});
export type LeaderWorkPlanCommand = z.infer<typeof leaderWorkPlanCommandSchema>;
export type LeaderWorkDependenciesCommand = z.infer<typeof leaderWorkDependenciesCommandSchema>;
export type LeaderWorkReviewCommand = z.infer<typeof leaderWorkReviewCommandSchema>;

export type LeaderWorkPhase =
  | "unknown"
  | "rework"
  | "blocked"
  | "awaiting_delivery"
  | "awaiting_acceptance"
  /**
   * The declared consumer already signed `used` for the current Delivery, so these Tasks are no longer awaiting acceptance (defect b1f5d4c7). What is left is
   * a different, mutually exclusive wait: for the Task to be closed, for a release/publication, or for another open Task. A conclusion is not closure.
   */
  | "awaiting_close"
  /** Handed over (accepted, and merged when it delivered a PR); waits for the named person to really use it. Not the executor's turn. */
  | "awaiting_live_use"
  | "awaiting_release"
  | "awaiting_prerequisite"
  | "ready"
  | "awaiting_assignment"
  | "running"
  | "unassigned"
  | "closed"
  | "cancelled";

export interface LeaderWorkDependency {
  taskId: string;
  title: string;
  state: TaskState;
  currentRevisionId: string;
  acceptanceSatisfied: boolean;
  /** The prerequisite was really used and found bad, and is not handed over again yet. */
  liveUseFailed?: true;
  actorId?: string | null;
  reason?: string | null;
  createdAt?: string | null;
}

export interface LeaderWorkAssignment {
  state: "assigned" | "accepted" | "released";
  targetKind: "owned" | "external";
  targetId: string;
  recipientActorId: string | null;
  /** The Task revision the assignment is fixed to. When it is not the Task's current revision the assignment must be
   * made again; older servers omit it, and then nothing is concluded. */
  taskRevisionId?: string;
  notice?: import("./session-assignments.js").AssignmentNotice;
}

export interface LeaderWorkRunFact {
  runId: string;
  state: "requested" | "dispatching" | "running" | "unknown" | "completed" | "failed" | "interrupted";
  /** The Session that ran it: the Task may have been given to another since. Absent from a service of before. */
  sessionId?: string;
  /** The Run was stopped on request (runtime.run.stop); its failed/interrupted end is not work to redo. */
  stopped?: { at: string; reason: string | null };
}

export interface LeaderWorkDeliveryFact {
  deliveryId: string;
  taskRevisionId: string;
  technicalResult: "passed" | "failed";
  consumer: string | null;
  useRequired: boolean;
  observationResult: "used" | "failed" | "notUsed" | null;
  observationActorId: string | null;
  observationKind: "human" | "agent" | null;
  /** Who may sign for it (`canSignAcceptance`); null when the Task declares nothing, absent from a service older than this field. */
  acceptanceMode?: import("./index.js").AcceptanceMode | null;
  /** A legacy or queue consumer whose earlier use was superseded by a later observer on this delivery. */
  resignConsumer?: string;
}

export type LeaderWorkTimingStage = "unassigned" | "awaiting_ack" | "awaiting_run" |
  "run_reserved" | "running" | "awaiting_submission" | "awaiting_delivery" |
  "awaiting_acceptance" | "awaiting_live_use" | "awaiting_publication" | "rework" | "blocked" | "closed" | "cancelled" | "unknown";
export interface LeaderWorkTimingSource { kind: string; id: string }
export interface LeaderWorkWaitingFor {
  kind: "session" | "consumer" | "leader" | "role" | "publisher" | "user" | "task" | "unknown";
  id: string | null;
}
export interface LeaderWorkTimingInterval {
  stage: LeaderWorkTimingStage;
  startedAt: string | null;
  endedAt: string | null;
  source: LeaderWorkTimingSource | null;
  waitingFor: LeaderWorkWaitingFor;
}
/** Read-only Task timeline. Null times and unknown sources are gaps, never zero elapsed time. */
export interface LeaderWorkTaskTiming {
  /** Creation and entry to todo are one Task action; this does not assert code publication. */
  createdAt: string | null;
  publication: { at: string | null; source: "unknown" | "explicit" };
  /** May show an explicit publication wait after Task closure; closed round duration remains fixed. */
  current: LeaderWorkTimingInterval & { elapsedMs: number | null };
  rounds: Array<{
    number: number; startedAt: string | null; endedAt: string | null;
    elapsedMs: number | null; intervals: LeaderWorkTimingInterval[];
  }>;
  latestEffectiveProgress: { kind: string; sourceId: string; at: string } | null;
  /** Native current Turn activity, only when its source binds this exact Task and Run. */
  executionActivity: {
    runId: string; kind: "native_turn"; at: string; observedAt: string;
    freshness: "live" | "stale" | "unknown";
  } | null;
  observedAt: string;
}

/** A step of the Task's Flow on its current Delivery. `decision`: the request a 要使用者定 verdict raised, and whether the owner has answered it. */
export type LeaderWorkFlowStep = FlowStepState & {
  decision?: { requestId: string; state: "open" | "answered" | "withdrawn" | "expired" | "pending_recipient"; requestedFrom: string } | null;
};

/** One current Task projection. Facts remain authoritative in the Task and related records. */
export interface LeaderWorkTask {
  kind: "task";
  taskId: string;
  version: number;
  currentRevisionId: string;
  workChangeSequence: number;
  title: string;
  taskKind: TaskKind | null;
  taskState: TaskState;
  /** The Task's owner Role id, as the Task list names it; read-only, absent from an older service. */
  owner?: string | null;
  phase: LeaderWorkPhase;
  nextAction: string;
  /** Current human-facing work, separate from the formal phase and signature. */
  reader?: TaskReaderState | null;
  responsible: {
    kind: "role" | "session" | "consumer" | "leader" | "publisher" | "user" | "task" | "unknown";
    id: string | null;
    label: string;
  };
  assignment: LeaderWorkAssignment | null;
  personalHandoff?: Pick<import("./team.js").Handoff, "state" | "recipientActorId" | "version" | "taskRevisionId"> & { reviewBy?: string };
  /** Current entry in a managed Session's line, including the wait before formal assignment. */
  sessionLine?: { sessionId: string; position?: number; state: "queued" | "starting" | "suspended" } | null;
  /** For a `used` Task: who is to really use it, by when and where (task.liveUse.plan); absent when nothing is agreed. */
  liveUse?: import("./live-use.js").LiveUsePlan;
  /** For `awaiting_prerequisite`: the open Task this one waits for and its current state; null in every other phase. */
  waitingTask?: { taskId: string; state: string } | null;
  /** For `rework` that comes from the declared consumer's latest answer for the current Delivery: that answer (`notUsed` or `failed`); null in every other case (defect a29100df). */
  consumerAnswer?: "notUsed" | "failed" | null;
  /**
   * Somebody sent its newest Delivery back, of whichever revision: by a `bad` use, in trying it, or by a step its Flow requires. Every Run begins a new
   * revision, so this stays true while it is made again, and ends with the next Delivery. `phase` `rework` is wider: a Run that broke off, a failed check.
   * False unless the Task is `in_progress`; null: the database is from before migration 200; absent: the service is older. Ask `wasSentBack` (came-to-nothing.ts).
   */
  sentBack?: boolean | null;
  /**
   * A Session of a person's own had it, and it is for the lead now: `merged`, its pull request was merged with nothing handed in that can be closed;
   * `stuck`, the Session cannot go on. `at`: since when; null: not known. Merged is a fact and stays, whatever is written on the Task afterwards; stuck is
   * what the service last wrote on this revision. Null: neither, or somebody else has it since; absent: the service is older.
   */
  ownSessionLeft?: { why: "merged" | "stuck"; at: string | null } | null;
  /** The Task's declared acceptance convention (DEC-042); null when it declared nothing. `readiness` is null until a delivery exists. */
  acceptanceConvention?: {
    acceptanceTarget: "human" | "leader" | "business_session" | "named_agent" | null;
    acceptancePrecondition: "none" | "refresh" | "release" | "migration" | "config_restart" | null;
    readiness: "ready" | "waiting_precondition" | null;
    /** Set for `named_agent`: the business identity that accepts directly. */
    namedAgent: string | null;
    /** Who marked the current delivery's precondition met, on what evidence and when; null when not marked (or no delivery yet). */
    preconditionMark: { markId: string; actorId: string; evidence: string; markedAt: string; satisfiedAt: string | null } | null;
    /** Marks that were withdrawn for this delivery, oldest first: who marked them, on what evidence, and who withdrew them, when and why. */
    preconditionVoided: Array<{ markId: string; actorId: string; evidence: string; markedAt: string; satisfiedAt: string | null; voidedBy: string; voidedAt: string; voidReason: string }>;
  } | null;
  /**
   * Where the current Delivery stands in the Task's Flow, step by step: the same answer closing asks for. While a required
   * step has not passed, the phase is `awaiting_acceptance` (or `rework`), never `awaiting_close`. Null: no Flow or no Delivery yet.
   */
  flowSteps?: LeaderWorkFlowStep[] | null;
  latestRun: LeaderWorkRunFact | null;
  delivery: LeaderWorkDeliveryFact | null;
  pendingImpactCount: number;
  queueHold: string | null;
  goal: { goalId: string; outcome: string } | null;
  /** The Task's stage, read from its `task_stage` ownership row (never from the Task proposal). `shortName` is the stage's short name, or the first line of its deliverable when none was written. */
  stage: { stageId: string; deliverable: string; shortName: string; dueOn: string | null } | null;
  /** Ownership: a stage, explicitly none (with the reason), or no record at all. Absent only from a service older than this field: the page then shows nothing about it. */
  stageOwnership?: { state: "stage" | "none" | "unassigned"; reason: string | null };
  plan: {
    plannedStartAt: string | null; dueAt: string | null; priority: number | null;
    version?: number; actorId?: string | null; updatedAt?: string | null;
  } | null;
  dependencies: LeaderWorkDependency[];
  dependencyVersion: number;
  review: {
    reviewId: string; decision: "acknowledged" | "deferred";
    actorId: string; reason: string; operationId: string; reviewedChangeSequence: number; at: string;
  } | null;
  dates: {
    createdAt: string;
    businessChangedAt: string;
    startedAt: string | null;
    completedAt: string | null;
    observedAt: string;
  };
  /** Latest directly attributable business event. Never a rename of businessChangedAt. */
  latestProgress?: {
    sequence: number;
    entityKind: LeaderWorkChange["entityKind"];
    entityId: string;
    eventName: string;
    changedAt: string;
  } | null;
  timing: LeaderWorkTaskTiming;
  /** Stable identity for a reviewed action on this exact observed Task version. */
  actionKey: string;
}

export interface LeaderWorkDocumentReference {
  taskId: string;
  title: string;
  state: TaskState;
  relations: Array<"content" | "link" | "basis" | "delivery" | "origin" | "observation">;
  stage?: { id: string; title: string } | null;
  /** Fixed revision cited by the latest observation or delivery for this document and task. */
  reportRevisionId?: string | null;
}

/** A process Document's lifecycle projection, never a substitute for adopting a fixed revision. */
export interface LeaderWorkDocument {
  kind: "document";
  documentId: string;
  version: number;
  title: string;
  documentKind: DocumentKind | null;
  author?: string;
  status: DocumentStatus;
  currentRevisionId: string;
  adoptedRevisionId: string | null;
  nextAction: string;
  dates: {
    createdAt: string;
    currentRevisionAt: string;
    adoptedAt: string | null;
    changedAt: string | null;
    observedAt: string;
  };
  references: LeaderWorkDocumentReference[];
  actionKey: string;
}

export interface LeaderWorkChange {
  sequence: number;
  entityKind: "task" | "document" | "assignment" | "personal_handoff" | "delivery" | "observation" |
    "closure" | "run" | "submission" | "impact" | "queue" | "plan" | "dependency" | "review";
  entityId: string;
  taskId: string | null;
  documentId: string | null;
  version: number | null;
  changedAt: string;
}

export interface LeaderWorkPage<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
  counts: Record<string, number>;
  changeSequence: number;
  observedAt: string;
  partial: boolean;
}

export interface LeaderWorkChangesPage {
  items: LeaderWorkChange[];
  nextCursor: string | null;
  changeSequence: number;
  observedAt: string;
}
