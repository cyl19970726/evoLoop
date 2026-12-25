import { z } from "zod";
import { deliveryPartsSchema } from "./task-parts.js";

const id = z.uuid();
const text = z.string().trim().min(1).max(4000);
const title = z.string().trim().min(1).max(240);
const version = z.number().int().positive();
const common = { projectId: id, operationId: id };
// Milestone fields of a stage (migration 118): a short name for one table row, a due date (calendar day, may be unset), how to check it, and which
// verification-ladder levels (M0, M0.5, M1, ...) it supplies evidence for.
const shortName = z.string().trim().min(1).max(40);
const dueOn = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "dueOn must be a real calendar date");
const ladderKeys = z.array(z.string().regex(/^M[0-9]+(?:\.[0-9]+)?$/)).max(10).refine(keys => new Set(keys).size === keys.length, "ladderKeys must be unique");
const conditionNumber = z.number().int().positive();
/** What was actually seen when the condition was tried. Required for `passed` and `failed` on a Task with acceptance items. */
const conditionSeen = z.string().trim().min(1).max(600).optional();
const conditionResultSchema = z.discriminatedUnion("result", [
  z.strictObject({ number: conditionNumber, result: z.literal("passed"), seen: conditionSeen }),
  z.strictObject({ number: conditionNumber, result: z.literal("failed"), reason: z.string().trim().min(1).max(400).regex(/^[^\r\n]+$/), seen: conditionSeen }),
  z.strictObject({ number: conditionNumber, result: z.literal("notChecked"), seen: conditionSeen }),
]);
export type ConditionResult = z.infer<typeof conditionResultSchema>;

export interface ConditionReview {
  taskRevisionId: string;
  /** New reviews use the shared layout that separates conditions from notes. Older records omit this. */
  format?: "perCondition";
  /** The author must change something that is not one of the conditions (see `observation.record`). */
  outsideConditions?: true;
  results: (ConditionResult & { condition: string })[];
  /**
   * The kind of credential that recorded it (not the declared `observerKind`): only a person's own record of their use closes a Task
   * with conditions left unchecked. Older records omit this and fall back to `observerKind`.
   */
  recordedBy?: "human" | "agent";
}

export const workflowCommands = [
  z.strictObject({
    ...common,
    type: z.literal("goal.create"),
    goalId: id,
    outcome: text,
    constraints: text,
    consumer: text,
    authority: text,
    scope: text,
    owner: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("goal.revise"),
    goalId: id,
    expectedVersion: version,
    outcome: text,
    constraints: text,
    consumer: text,
    authority: text,
    scope: text,
    owner: text,
    reason: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("stage.propose"),
    stageId: id,
    goalId: id,
    deliverable: text,
    learningQuestion: text,
    // Required from migration 118: no stage is proposed without a table-row name and a way to check it.
    shortName,
    checkMethod: text,
    dueOn: dueOn.nullable().optional(),
    ladderKeys: ladderKeys.optional(),
    reason: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("stage.milestone.set"),
    stageId: id,
    // The milestone row's own optimistic version: 0 when the stage has no row yet, otherwise the version read back.
    expectedVersion: z.number().int().min(0),
    shortName,
    checkMethod: text,
    dueOn: dueOn.nullable(),
    ladderKeys,
    reason: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("stage.phaseKey.set"),
    stageId: id,
    // Links the stage to a roadmap phase (M1, M0.5, …) for the overview's milestones; null clears the link. Review permission.
    phaseKey: z.string().regex(/^M[0-9]+(?:\.[0-9]+)?$/).nullable(),
    reason: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("stage.accept"),
    stageId: id,
    expectedVersion: version,
    reason: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("task.start"),
    taskId: id,
    expectedVersion: version,
    reason: text,
    basis: z.array(z.strictObject({ documentId: id, revisionId: id })).max(19).optional(),
    retentions: z.array(z.strictObject({ documentId: id, revisionId: id,
      observedAdoptedRevisionId: id, reason: text })).max(19).optional(),
  }),
  z.strictObject({
    ...common,
    type: z.literal("task.cancel"),
    taskId: id,
    expectedVersion: version,
    reason: text,
  }),
  z.strictObject({ ...common, type: z.literal("task.reopen"), taskId: id, expectedVersion: version, reason: text }),
  z.strictObject({
    ...common,
    type: z.literal("delivery.record"),
    taskId: id,
    runId: id.optional(),
    expectedVersion: version,
    artifactRef: text,
    artifactRevision: text,
    contentHash: z.string().regex(/^[a-f0-9]{64}$/i),
    technicalResult: z.enum(["passed", "failed"]),
    technicalEvidence: text,
    reason: text,
    parts: deliveryPartsSchema.optional(),
  }),
  z.strictObject({
    ...common,
    type: z.literal("observation.record"),
    taskId: id,
    deliveryId: id,
    acceptanceBaseline: z.strictObject({ taskRevisionId: id, expectedVersion: version }).optional()
      .describe("Only for formal acceptance by the declared human (human_required) on a technically passed Delivery. Omit for independent agent acceptance and opinion requests."),
    opinionBaseline: z.strictObject({ taskRevisionId: id, expectedVersion: version }).optional()
      .describe("Only for the declared human's response (result: used) to a Task that requests an opinion with a question. Omit for formal acceptance and independent agent acceptance."),
    conditionResults: z.array(conditionResultSchema).min(1).max(1000).optional()
      .describe("Every condition of the Delivery's Task revision, in order from 1. Required with result used (except an opinion or a verdict). An agent's used may not have a failed condition. A condition only checkable after the merge may be notChecked; the Task then closes only after another used with every condition passed."),
    outsideConditions: z.literal(true).optional()
      .describe("Only with conditionResults and result failed or notUsed: the author must change something that is not one of the conditions; say what in reason. The Delivery goes back for rework even when no condition failed and some are notChecked."),
    observer: text,
    observerKind: z.enum(["human", "agent"]),
    result: z.enum(["used", "failed", "notUsed"]),
    /**
     * A reviewer's named verdict on this Delivery's commit, for a Task pinned to a Flow with an `accept: verdict` step
     * the reviewer is a member of: pass (通过, result used), changes (要改) or reject (不通过) (result failed: rework to the
     * author), owner (要使用者定, result notUsed: no rework, the Leader is told at once and the Task waits).
     */
    verdict: z.enum(["pass", "changes", "reject", "owner"]).optional(),
    evidence: text,
    reason: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("task.close"),
    taskId: id,
    expectedVersion: version,
    deliveryId: id.optional(),
    decisionId: id.optional(),
    waitingInboxId: id.optional(),
    handoffDispatchId: id.optional(),
    acceptanceResult: z.enum(["met", "unmet"]),
    acceptanceEvidence: text,
    reason: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("stage.review"),
    stageId: id,
    expectedVersion: version,
    adopted: text,
    rejected: text,
    gap: text,
    nextChoice: z.enum(["continue", "newTask", "research", "stop"]),
    evidence: text,
    reason: text,
  }),
  z.strictObject({
    ...common,
    type: z.literal("stage.review.correct"),
    stageId: id,
    expectedVersion: version,
    supersedesReviewId: id,
    adopted: text,
    rejected: text,
    gap: text,
    nextChoice: z.enum(["continue", "newTask", "research", "stop"]),
    evidence: text,
    reason: text,
  }),
] as const;

export interface Goal {
  projectId: string;
  id: string;
  version: number;
  outcome: string;
  constraints: string;
  consumer: string;
  authority: string;
  scope: string;
  owner: string;
  createdAt: string;
  actorId: string;
}
export interface GoalRevision extends Goal {
  reason: string;
}
export interface Stage {
  projectId: string;
  id: string;
  goalId: string;
  version: number;
  deliverable: string;
  learningQuestion: string;
  state: "proposed" | "active" | "reviewed";
  createdAt: string;
  actorId: string;
}
/** The four milestone fields of a stage (side table `stage_milestone`; `project_stage` and its revisions are untouched). */
export interface StageMilestone {
  projectId: string;
  stageId: string;
  version: number;
  shortName: string | null;
  dueOn: string | null;
  checkMethod: string | null;
  ladderKeys: string[];
  actorId: string;
  reason: string;
  updatedAt: string;
}
/** A Task's stage ownership (side table `task_stage`): a stage, or an explicit "not part of any stage" with its reason. No row means unassigned. */
export interface TaskStageLink {
  projectId: string;
  taskId: string;
  version: number;
  stageId: string | null;
  noStageReason: string | null;
  actorId: string;
  reason: string;
  updatedAt: string;
}
export interface StageRevision {
  projectId: string;
  stageId: string;
  id: string;
  version: number;
  state: Stage["state"];
  deliverable: string;
  learningQuestion: string;
  actorId: string;
  reason: string;
  createdAt: string;
}
export interface StageReview {
  projectId: string;
  id: string;
  stageId: string;
  stageVersion: number;
  supersedesReviewId: string | null;
  adopted: string;
  rejected: string;
  gap: string;
  nextChoice: "continue" | "newTask" | "research" | "stop";
  evidence: string;
  reason: string;
  actorId: string;
  createdAt: string;
}
export type AcceptanceMode = "independent_agent" | "human_required";
export interface TaskProposal {
  projectId: string;
  taskId: string;
  taskRevisionId: string;
  stageId: string | null;
  consumer: string;
  useRequired: boolean;
  /** Null is the historical contract; new Tasks always set an explicit mode. */
  acceptanceMode?: AcceptanceMode | null;
  /** Explicitly permits Leader acceptance; historical null requires a concrete arrangement decision. */
  /** `named_agent`: the declared consumer (a business identity, not a managed Session) accepts directly; no relay is arranged. */
  acceptanceTarget?: "human" | "leader" | "business_session" | "named_agent" | null;
  /** The author’s explicit purpose for the named human on this revision. Null preserves an undeclared historical purpose. */
  acceptancePurpose?: import("./task-opinion.js").AcceptancePurpose | null;
  /** What must happen before the delivery can be checked at its real entrance. Null: not declared. */
  acceptancePrecondition?: "none" | "refresh" | "release" | "migration" | "config_restart" | null;
  /**
   * When the Task may close (Task b5993311). `delivered`: a passed, used Delivery is enough (the behaviour before this field). `merged`: the PR the Delivery names must also be
   * merged into the main line, as the repository itself shows (`CompletionFacts`); the closer's own statement counts for nothing. Null: declared nothing (a Task made before
   * the field existed), which closes as `delivered`. `used` (DEC-073): handed over (and merged, when the Task delivered a PR) and a good record of real use.
   */
  completionBoundary?: CompletionBoundary | null;
  /** The acceptance conditions as written (how to try, what to see); `acceptance` is their rendering. Absent: a free-text acceptance. */
  acceptanceItems?: import("./live-use.js").AcceptanceItem[];
  notPass?: string;
  /** What this Task needs of whoever does it, on top of what the Role needs (DEC-075). Absent: nothing added. */
  needs?: import("./capabilities.js").Capability[];
  /** The pieces this Task hands in (migration 216). Absent: one thing, whatever the Delivery names. */
  parts?: import("./task-parts.js").TaskPart[];
  taskSize?: import("./live-use.js").TaskSize;
  /** The Flow revision this Task was registered under (kind: Flow). Absent: the Task declared its own acceptance or no Flow claimed its kind. */
  flowName?: string;
  flowVersion?: number;
  /**
   * Present when the creator named a consumer the Flow took over (migration 185): what was written before the Flow
   * rewrote the acceptance to its own seat. Carried with the pin by later revisions.
   */
  flowAdoptedFrom?: { consumer: string; acceptanceTarget: "named_agent" | "business_session" | null };
  /**
   * The numbered acceptance conditions that ask for the architecture reviewer's verdict (migration 187). The pinned
   * Flow's `accept: verdict` step guarantees them: it applies to this Task without a nomination, and the check seat leaves them.
   */
  flowReviewConditions?: number[];
  /** On the revision that dropped a pin (migration 185): the Flow revision the Task left. */
  flowReleasedFrom?: { flowName: string; flowVersion: number };
  evidence: string;
  stopCondition: string;
  createdAt: string;
}
export type CompletionBoundary = "delivered" | "merged" | "used";
/** What the repository says about the PR a Delivery names, read when a Task closes or is read back. Never taken from the closer. */
export type MergeFact =
  | { state: "merged"; mainCommit: string; via: "ancestor" | "merge_commit"; detail: string }
  | { state: "not_merged"; mainCommit: string | null; detail: string }
  | { state: "unreadable"; detail: string };
/**
 * What a Task reads back about its completion boundary: the declared boundary, and whether it is met now. `met` is true/false for `merged` (from the repository's own
 * answer, never the closer's), null where there is nothing to judge (`delivered`, or declared nothing). `reason` says why in words.
 */
export interface TaskCompletionView {
  boundary: CompletionBoundary | null;
  met: boolean | null;
  pullRequest: number | null;
  head: string | null;
  fact: MergeFact | null;
  /** The last delivery and its repository evidence when the current revision awaits a new delivery. */
  previousDelivery?: { id: string; taskRevisionId: string; head: string | null; fact: MergeFact | null; reason: string };
  reason: string;
  /** Only for `used`: the handover in force, null before it. */
  handedOver?: import("./live-use.js").TaskHandover | null;
  liveUse?: { plan: import("./live-use.js").LiveUsePlan | null; records: import("./live-use.js").LiveUseRecord[] };
}
/** The repository read behind the `merged` boundary; supplied by the host (the coordinator reads the project's registered repository). */
export type MergeFactReader = (input: { projectId: string; repository: string; pullRequest: number; head: string }) => Promise<MergeFact>;
export interface TaskJudgement {
  projectId: string;
  id: string;
  taskId: string;
  taskRevisionId: string;
  decision: "approve" | "needsEvidence" | "defer" | "reject";
  reason: string;
  evidence: string;
  relookCondition: string | null;
  actorId: string;
  createdAt: string;
}
export interface Delivery {
  projectId: string;
  id: string;
  taskId: string;
  taskRevisionId: string;
  /** Explicitly declared source Run; null for deliveries registered without one. */
  runId: string | null;
  /** Terminal source Run version at recording; null for historical or Run-free Delivery. */
  sourceRunVersion?: number | null;
  /** Trusted submission signer. Null for historical or manually registered Run deliveries. */
  submittedByActorId?: string | null;
  /**
   * True: the Run's fixed recipient recorded this Delivery after the Run had completed, with no signed submission. Its artifact
   * and result were declared after the Run, not sealed from it while it ran (docs/architecture/contracts.md). Absent: not so.
   */
  recordedAfterRun?: boolean;
  /** The main piece. */
  artifactRef: string;
  artifactRevision: string;
  contentHash: string;
  /** The pieces handed in beside it (migration 216). Absent: only the main piece. */
  parts?: import("./task-parts.js").DeliveryPart[];
  technicalResult: "passed" | "failed";
  technicalEvidence: string;
  reason: string;
  actorId: string;
  createdAt: string;
}
export interface ConsumerObservation {
  projectId: string;
  id: string;
  taskId: string;
  deliveryId: string;
  observer: string;
  observerKind: "human" | "agent";
  result: "used" | "failed" | "notUsed";
  evidence: string;
  reason: string;
  actorId: string;
  /** The wording resolved by the service from the fixed Delivery revision. Older observations omit this field. */
  conditionReview?: ConditionReview;
  /** A Flow review verdict on the Delivery's commit (see `observation.record`). */
  reviewVerdict?: "pass" | "changes" | "reject" | "owner";
  /** The same value under the name `observation.record` takes it by, so that what was written is found where it was written. */
  verdict?: "pass" | "changes" | "reject" | "owner";
  createdAt: string;
}
export interface TaskClosure {
  projectId: string;
  id: string;
  taskId: string;
  taskRevisionId: string;
  deliveryId: string | null;
  decisionId: string | null;
  sourceInboxId: string | null;
  sourceEventId: string | null;
  sourceTaskId: string | null;
  waitingInboxId: string | null;
  handoffDispatchId: string | null;
  handoffTaskId: string | null;
  acceptanceResult: "met";
  acceptanceEvidence: string;
  reason: string;
  actorId: string;
  createdAt: string;
}
