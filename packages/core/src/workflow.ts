import { acceptanceConditions, hasDecisionAuthority, onlyUnchecked, pullRequestBinding, pullRequestUrl, taskOpinionHandoff, taskOpinionPrompt, taskOpinionReason } from "@evoloop/contracts";
import type {
  AppliedResult,
  BasisSet,
  Command,
  ConsumerObservation,
  Delivery,
  Goal,
  MergeFactReader,
  Principal,
  RuntimeRunRecord,
  TaskCompletionView,
  Stage,
  StageReview,
  Task,
  TaskClosure,
  TaskProposal,
  TaskRevision,
} from "@evoloop/contracts";
import { DomainError, type Reader } from "@evoloop/contracts/ports";
import { failedDeliveryNext } from "@evoloop/contracts/acceptance-convention";
import { canSignAcceptance } from "@evoloop/contracts/delivery-for-me";
import { ArtifactReferenceError, parseArtifactReference } from "@evoloop/contracts/artifact-reference";
import type { RunDeliveryFacts, Transaction } from "@evoloop/contracts/ports";
import { currentRetentions } from "./runtime/basis.js";
import { canonicalTaskInputJson, taskInputSignature } from "./task-input.js";
import { assertNotRejectedResubmission, assertTaskPullRequest } from "./resubmission-guard.js";
import { assertDeliveryParts, assertPartDocuments, fixedParts } from "./task-parts.js";
import { appendObservationRework } from "./task-dispatch-guard.js";
import { flowRecipients, flowReturnedCommitObservation, flowVerdictRequired, flowVerdictReviewers, refuseWaitingForReviewAsFailure, requireFlowChecksUsed } from "./flow.js";
import { askOwnerForVerdict, withdrawSettledOwnerQuestions } from "./decision-requests/index.js";
import { flowVerdictResult, flowVerdictWords, reviewStepConditions } from "@evoloop/contracts/flow";
import { currentRound, deliveredPullRequest, judgingObservation, requireGoodLiveUse, saysWhatWasSeen, writeWhatWasSeen } from "./live-use.js";

type WorkflowCommand = Extract<
  Command,
  {
    type:
      | "goal.create"
      | "goal.revise"
      | "stage.propose"
      | "stage.accept"
      | "stage.phaseKey.set"
      | "stage.milestone.set"
      | "stage.review"
      | "stage.review.correct"
      | "task.cancel"
      | "task.reopen"
      | "delivery.record"
      | "observation.record"
      | "task.close";
  }
>;
export type WorkflowEffect = {
  kind: string;
  entityId: string;
  version: number;
};
export type WorkflowOutcome = {
  result: AppliedResult;
  effects: WorkflowEffect[];
};
export type MethodResultReview = { taskRevisionId: string; reviewer: string; methodDescription: string; knownSubjects: string[] };
export interface WorkflowContext {
  tx: Transaction;
  command: WorkflowCommand;
  principal: Principal;
  now: string;
  nextId(): string;
  subjectsFor?: (actorId: string) => string[];
  methodResultReview?: MethodResultReview | undefined;
  /** Who a 要使用者定 verdict asks; null or absent: nobody. */
  projectOwner?: string | null;
  personalSubmitter?: string; // Taken from the stored personal response, never from delivery.record input.
  /** The repository read behind the `merged` completion boundary; absent: that boundary cannot be verified, so a Task that declares it cannot close. */
  mergeFacts?: MergeFactReader;
  /** Judge a `task.close` by every check it makes, then stop before anything is written. */
  checkOnly?: boolean;
  /** With `checkOnly` on `task.close`: everything but the record of real use, which is what "handed over" means. */
  handoverCheck?: boolean;
}
const found = <T>(value: T | null, kind: string): T => {
  if (value === null) throw new DomainError("NOT_FOUND", `${kind} not found`);
  return value;
};
const version = (actual: number, expected: number): void => {
  if (actual !== expected)
    throw new DomainError(
      "VERSION_CONFLICT",
      "observed version changed",
      actual,
    );
};
async function releaseOnClosure(tx: Transaction, taskId: string, actorId: string, at: string, reason: string) {
  const prior = await tx.team?.handoff(taskId);
  if (prior?.state === "assigned" || prior?.state === "accepted")
    await tx.team!.append({...prior, version: prior.version + 1, state: "released", actorId, at, note: reason});
}

async function requireCurrentPassedRun(tx: Transaction, delivery: Delivery): Promise<void> {
  if (!delivery.runId) return;
  const run = await tx.getRuntimeRun(delivery.runId);
  if (!run || run.projectId !== delivery.projectId || run.taskId !== delivery.taskId ||
      run.state !== "completed" || !delivery.sourceRunVersion || run.version !== delivery.sourceRunVersion)
    throw new DomainError("DELIVERY_RUN_CHANGED", "这份交付背后的 Run 已经变了，撑不起“技术检查通过”。要重新交付。");
}
/**
 * The fixed recipient of a completed, not stopped, ordinary Run records its Delivery in person, because no signed submission
 * of that Run exists (none was saved while it ran). The recipient is the one ordinary.submit would have accepted.
 * This is a weaker origin than a seal: it proves who records, that the Run completed and that the input did not change, not
 * that the artifact came out of the Run. So it is allowed once per Run: a Run that already has a Delivery (the recipient's
 * first record, sent back or not) cannot be recorded again this way; a new attempt goes through a new Run.
 */
async function recipientRecordsUnsubmittedRun(tx: Transaction, run: RuntimeRunRecord, actorId: string,
  personalSubmitter: string | undefined): Promise<RunDeliveryFacts | null> {
  if (run.state !== "completed" || run.stopRequestedAt || (personalSubmitter !== undefined && personalSubmitter !== actorId)) return null;
  // An evaluation attempt is judged by what it sealed while it ran; a record declared afterwards would be judged as if it were that.
  if (run.evaluationBinding)
    throw new DomainError("DELIVERY_EVALUATION_RUN_UNSIGNED", `Run ${run.id} 是评价尝试的 Run，它的交付只认 Run 里的签名提交，不能在 Run 之后补记。`);
  const facts = await tx.getRunDeliveryFacts?.(run.id);
  if (!facts || facts.managed || facts.submissionState !== null || facts.fixedRecipient !== actorId) return null;
  if (facts.deliveryId)
    throw new DomainError("DELIVERY_RUN_ALREADY_RECORDED", `Run ${run.id} 已经有交付 ${facts.deliveryId}。原承担者在 Run 之后补记，` +
      "每个 Run 只能一次；要再交，按返工开新的 Run，在那个 Run 里用 ordinary.submit 签名提交。");
  return facts;
}
/** What moves a Task on when the Delivery someone points at is not the current revision's. Two ways lead to a current Delivery; neither changes what closing needs. */
function staleDeliveryNext(deliveries: readonly Delivery[], task: Task): string {
  const current = deliveries.filter(item => item.taskRevisionId === task.currentRevisionId).at(-1);
  if (current) return `当前修订的交付是 ${current.id}，请改用它。`;
  return "当前修订还没有交付：由作者用 delivery.record 在当前修订重新登记（可以不开新 Run），约定验收者在新交付上登记 used，再关闭。"
    + "若同一产物因曾被退回而交不上（RESUBMIT_REJECTED_ARTIFACT），由作者改产物，或由需求把验收条件写清形成新修订后再交。";
}

const result = (
  operationId: string,
  entityId: string,
  revisionId?: string,
  objectVersion?: number,
): WorkflowOutcome => ({
  result: {
    status: "applied",
    operationId,
    entityId,
    ...(revisionId ? { revisionId } : {}),
    ...(objectVersion ? { version: objectVersion } : {}),
  },
  effects: [{ kind: "workflow", entityId, version: objectVersion ?? 1 }],
});

/**
 * A closed Task whose method is new or still on trial asks the configured identity to look at the result once (待我决定). An approved
 * method, a Task with no method, and a closer who is that identity ask nobody. The answer is evidence for the next review of the method.
 */
async function askToLookAtResult(tx: Transaction, task: Task, principal: Principal, now: string, nextId: () => string,
  review: WorkflowContext["methodResultReview"], subjectsFor: WorkflowContext["subjectsFor"]): Promise<void> {
  if (!review || review.taskRevisionId !== task.currentRevisionId || !tx.decisionRequests) return;
  const subjects = subjectsFor?.(review.reviewer) ?? [];
  const pendingSubjects = review.knownSubjects.length ? review.knownSubjects : null;
  await tx.decisionRequests.insertDecisionRequest({ projectId: task.projectId, id: nextId(),
    requestedBy: principal.actorId, requesterSubject: principal.decisionSubject ?? null, requestedFrom: review.reviewer,
    recipientSubjects: subjects.length ? subjects : pendingSubjects, taskId: task.id,
    subject: `看一眼结果：${task.title}`.slice(0, 240),
    question: `这项任务已验收并关闭。${review.methodDescription}，请你像平时使用那样看一眼结果：它做成了任务目的里的那件事吗？不是的话，在理由里写哪里不对，这会写进这一类事的方法。`,
    options: ["是我要的", "不是我要的"], readerBrief: null, state: subjects.length ? "open" : "pending_recipient",
    answer: null, answerReason: null, answeredBy: null, answeredAt: null, withdrawnReason: null,
    version: 1, createdAt: now, updatedAt: now, sessionId: null, turnId: null, expiresAt: null, defaultAnswer: null, category: null,
    expiredAt: null, expiryNote: null });
}

/** The reason saved on an unconfirmed assignment released because its Task ended. */
export const TASK_ENDED_RELEASE = "任务已结束";

async function newTaskRevision(
  tx: Transaction,
  task: Task,
  actorId: string,
  now: string,
  nextId: () => string,
  state: Task["state"],
  reason: string,
  changes: Partial<Pick<Task, "title" | "content" | "acceptance" | "owner" | "kind">> = {},
  retainBasis = true,
): Promise<TaskRevision> {
  const previous = found(
    await tx.getTaskRevision(task.id, task.currentRevisionId),
    "task revision",
  );
  const id = nextId();
  const basisSetId = retainBasis && previous.basisSetId ? nextId() : null;
  const revision: TaskRevision = {
    ...previous,
    ...changes,
    id,
    version: task.version + 1,
    state,
    basisSetId,
    actorId,
    reason,
    createdAt: now,
  };
  // Every way a Task ends comes here. An assignment nobody confirmed is released with it, before the revision is written; a
  // confirmed one stays, as the record of who did the work.
  if (state === "done" || state === "cancelled") {
    const assignment = await tx.sessionAssignments?.getTaskSessionAssignment(task.id);
    if (assignment?.state === "assigned")
      await tx.sessionAssignments!.saveTaskSessionAssignment({ ...assignment, version: assignment.version + 1, state: "released",
        actorId, reason: TASK_ENDED_RELEASE, updatedAt: now }, assignment.version);
  }
  await tx.insertTaskRevision(revision);
  if (previous.basisSetId && basisSetId) {
    const old = found(
      await tx.getBasisSet(task.id, previous.id, previous.basisSetId),
      "basis set",
    );
    const retentions = await currentRetentions(tx, old);
    const copy: BasisSet = {
      projectId: old.projectId, taskId: old.taskId, taskRevisionId: id, id: basisSetId,
      sealed: true, members: old.members.map((x) => ({ ...x })),
      ...(retentions ? { retentions } : {}),
    };
    await tx.insertSealedBasisSet(copy);
  }
  await tx.updateTask(
    {
      ...task,
      ...changes,
      version: revision.version,
      currentRevisionId: id,
      state,
    },
    task.version,
  );
  return revision;
}

/**
 * The `merged` boundary (Task b5993311): the Delivery must name a PR number and its head commit, and the repository must show that PR merged into the main
 * line. What the closer says about it is never read; only `mergeFacts` is.
 */
type PrDelivery = Pick<Delivery, "artifactRef" | "artifactRevision">;

function mergeTarget(latest: PrDelivery | undefined, boundUrl: string | null) {
  if (!latest) return null;
  const url = pullRequestUrl(latest.artifactRef);
  if (!url || url !== boundUrl || !/^[a-f0-9]{40}$/i.test(latest.artifactRevision)) return null;
  const {host, pathname} = new URL(url);
  const repository = host + pathname.slice(0, pathname.lastIndexOf("/pull/"));
  return {repository, pullRequest: Number(pathname.split("/").at(-1)), head: latest.artifactRevision.toLowerCase()};
}

export async function requireMerged(projectId: string, deliveries: readonly PrDelivery[], mergeFacts: MergeFactReader | undefined):
  Promise<{ pullRequest: number; head: string; mainCommit: string }> {
  const binding = pullRequestBinding(deliveries);
  if (binding.problem) throw new DomainError(binding.conflict ? "TASK_PR_MISMATCH" : "MERGE_NOT_VERIFIABLE", binding.problem);
  const target = mergeTarget(deliveries.at(-1), binding.url);
  if (!target) throw new DomainError("MERGE_NOT_VERIFIABLE", "最新交付缺少可核对的绑定 PR 地址或完整提交。");
  const {pullRequest, head} = target;
  const fact = mergeFacts ? await mergeFacts({projectId, ...target}) : { state: "unreadable" as const, detail: "no repository reader is configured for this service" };
  if (fact.state === "merged") return { pullRequest, head, mainCommit: fact.mainCommit };
  if (fact.state === "unreadable")
    throw new DomainError("MERGE_FACT_UNREADABLE", `PR #${pullRequest}（头提交 ${head.slice(0, 8)}）合没合并读不到，任务现在关不了：${fact.detail}`);
  throw new DomainError("MERGE_NOT_VERIFIED", `仓库里看到 PR #${pullRequest}（头提交 ${head.slice(0, 8)}）还没有合并进主干，任务现在关不了：${fact.detail}。自己说“已合并”不算：合并以后，等仓库读到了再关。`);
}

/** For `used`: the PR Deliveries, plus the latest one whatever it names, so a report after a PR is refused and one before it is not. */
const prDeliveries = <T extends PrDelivery>(deliveries: readonly T[]): T[] =>
  deliveries.filter((delivery, i) => i === deliveries.length - 1 || deliveredPullRequest([delivery]));

/** What a `used` Task must have on the main line: the current round's PR Deliveries, or none when the round delivered no PR. */
export async function usedMergeDeliveries<T extends PrDelivery & { id: string }>(reader: Reader, taskId: string, deliveries: readonly T[]): Promise<T[]> {
  const round = await currentRound(reader, taskId, deliveries);
  // Right after a send-back the round is empty: the Delivery sent back still stands for what there is to read.
  const current = round.length ? round : deliveries.slice(-1);
  return deliveredPullRequest(current) ? prDeliveries(current) : [];
}

/** The number of the PR a Delivery's artifact names (`https://github.com/<owner>/<repo>/pull/483`, `…/pull/483/files`, or `#483`), or null. */
export function pullRequestNumber(artifactRef: string): number | null {
  const match = /\/pull\/(\d{1,9})(?:[/?#]|$)/.exec(artifactRef) ?? /^#(\d{1,9})$/.exec(artifactRef.trim());
  return match ? Number(match[1]) : null;
}

/** The completion boundary of a Task as it reads back: declared, and met or not met now. `merged` asks the repository (`mergeFacts`); nothing is cached or taken on trust. */
export async function completionView(projectId: string, boundary: "delivered" | "merged", deliveries: readonly PrDelivery[],
  mergeFacts: MergeFactReader | undefined): Promise<TaskCompletionView> {
  if (boundary === "delivered") return { boundary, met: null, pullRequest: null, head: null, fact: null, reason: "边界是 delivered：交付通过技术检查并被使用后即可关闭，不要求 PR 已合并" };
  const latest = deliveries.at(-1);
  const binding = pullRequestBinding(deliveries);
  if (binding.problem) return { boundary, met: null, pullRequest: null, head: null, fact: null, reason: binding.problem };
  if (!latest) return { boundary, met: false, pullRequest: null, head: null, fact: null, reason: "边界是 merged：还没有交付，没有可核对的 PR" };
  const pullRequest = pullRequestNumber(latest.artifactRef), head = latest.artifactRevision.trim().toLowerCase();
  const target = mergeTarget(latest, binding.url);
  if (!target)
    return { boundary, met: null, pullRequest, head: head || null, fact: null, reason: "边界是 merged：最新交付没有写明 PR 号（…/pull/N）和完整头提交，系统无法核对合并" };
  const fact = mergeFacts ? await mergeFacts({projectId, ...target}) : { state: "unreadable" as const, detail: "服务没有配置仓库读取" };
  if (fact.state === "merged") return { boundary, met: true, pullRequest, head, fact, reason: `边界是 merged：PR #${pullRequest} 已合并进主干（${fact.detail}）` };
  if (fact.state === "not_merged") return { boundary, met: false, pullRequest, head, fact, reason: `边界是 merged：PR #${pullRequest} 还没有合并进主干（${fact.detail}）` };
  return { boundary, met: null, pullRequest, head, fact, reason: `边界是 merged：PR #${pullRequest} 的合并状态读不到，不能判断（${fact.detail}）` };
}

export async function applyWorkflow({
  tx,
  command: c,
  principal,
  now,
  nextId,
  personalSubmitter,
  mergeFacts,
  checkOnly,
  subjectsFor,
  methodResultReview,
  projectOwner,
  handoverCheck,
}: WorkflowContext): Promise<WorkflowOutcome> {
  const actorId = principal.actorId;
  switch (c.type) {
    case "goal.create": {
      if (await tx.getGoal(c.goalId))
        throw new DomainError("ALREADY_EXISTS", "goal exists");
      const goal: Goal = {
        projectId: c.projectId,
        id: c.goalId,
        version: 1,
        outcome: c.outcome,
        constraints: c.constraints,
        consumer: c.consumer,
        authority: c.authority,
        scope: c.scope,
        owner: c.owner,
        createdAt: now,
        actorId,
      };
      await tx.insertGoal(goal, "Initial goal");
      return result(c.operationId, goal.id, undefined, 1);
    }
    case "goal.revise": {
      const old = found(await tx.getGoal(c.goalId), "goal");
      version(old.version, c.expectedVersion);
      const goal: Goal = {
        ...old,
        version: old.version + 1,
        outcome: c.outcome,
        constraints: c.constraints,
        consumer: c.consumer,
        authority: c.authority,
        scope: c.scope,
        owner: c.owner,
        actorId,
        createdAt: now,
      };
      await tx.updateGoal(goal, old.version, c.reason);
      return result(c.operationId, goal.id, undefined, goal.version);
    }
    case "stage.propose": {
      found(await tx.getGoal(c.goalId), "goal");
      if (await tx.getStage(c.stageId))
        throw new DomainError("ALREADY_EXISTS", "stage exists");
      const stage: Stage = {
        projectId: c.projectId,
        id: c.stageId,
        goalId: c.goalId,
        version: 1,
        deliverable: c.deliverable,
        learningQuestion: c.learningQuestion,
        state: "proposed",
        createdAt: now,
        actorId,
      };
      const revision = {
        projectId: c.projectId,
        stageId: stage.id,
        id: nextId(),
        version: 1,
        state: stage.state,
        deliverable: stage.deliverable,
        learningQuestion: stage.learningQuestion,
        actorId,
        reason: c.reason,
        createdAt: now,
      };
      await tx.insertStage(stage, revision);
      // The milestone fields live in the side table; a store without it (an old in-memory fixture) keeps the stage alone.
      await tx.putStageMilestone?.({ projectId: c.projectId, stageId: stage.id, version: 1, shortName: c.shortName, dueOn: c.dueOn ?? null,
        checkMethod: c.checkMethod, ladderKeys: c.ladderKeys ?? [], actorId, reason: c.reason, updatedAt: now }, 0);
      return result(c.operationId, stage.id, revision.id, 1);
    }
    case "stage.milestone.set": {
      const stage = found(await tx.getStage(c.stageId), "stage");
      if (!tx.getStageMilestone || !tx.putStageMilestone) throw new DomainError("MILESTONE_UNAVAILABLE", "stage milestone fields are not available in this store");
      const current = await tx.getStageMilestone(c.stageId);
      version(current?.version ?? 0, c.expectedVersion);
      if (stage.state === "reviewed" && (current?.dueOn ?? null) !== c.dueOn)
        throw new DomainError("STAGE_REVIEWED", "a reviewed stage keeps the due date it was reviewed with");
      // dueOn and checkMethod are what acceptance agreed to, so once the stage is no longer only proposed they need decision authority; shortName and ladderKeys do not.
      if (stage.state !== "proposed" && ((current?.dueOn ?? null) !== c.dueOn || (current?.checkMethod ?? null) !== c.checkMethod) &&
        !hasDecisionAuthority(principal, c.projectId, "task"))
        throw new DomainError("FORBIDDEN", "changing the due date or the check method of an accepted stage requires Task decision authority");
      await tx.putStageMilestone({ projectId: c.projectId, stageId: c.stageId, version: (current?.version ?? 0) + 1, shortName: c.shortName, dueOn: c.dueOn,
        checkMethod: c.checkMethod, ladderKeys: c.ladderKeys, actorId, reason: c.reason, updatedAt: now }, current?.version ?? 0);
      return result(c.operationId, c.stageId, undefined, (current?.version ?? 0) + 1);
    }
    case "stage.phaseKey.set": {
      found(await tx.getStage(c.stageId), "stage");
      if (!tx.setStagePhaseKey) throw new DomainError("PHASE_KEY_UNAVAILABLE", "stage phase links are not available in this store");
      await tx.setStagePhaseKey({ stageId: c.stageId, phaseKey: c.phaseKey, actorId, reason: c.reason, at: now });
      return result(c.operationId, c.stageId);
    }
    case "stage.accept": {
      const stage = found(await tx.getStage(c.stageId), "stage");
      version(stage.version, c.expectedVersion);
      if (stage.state !== "proposed")
        throw new DomainError("INVALID_STATE", "stage is not proposed");
      const next = {
        ...stage,
        version: stage.version + 1,
        state: "active" as const,
        actorId,
        createdAt: now,
      };
      const revision = {
        projectId: c.projectId,
        stageId: stage.id,
        id: nextId(),
        version: next.version,
        state: next.state,
        deliverable: next.deliverable,
        learningQuestion: next.learningQuestion,
        actorId,
        reason: c.reason,
        createdAt: now,
      };
      await tx.updateStage(next, revision, stage.version);
      return result(c.operationId, stage.id, revision.id, next.version);
    }
    case "stage.review": {
      const stage = found(await tx.getStage(c.stageId), "stage");
      version(stage.version, c.expectedVersion);
      if (stage.state !== "active")
        throw new DomainError("INVALID_STATE", "stage is not active");
      const review: StageReview = {
        projectId: c.projectId,
        id: nextId(),
        stageId: stage.id,
        stageVersion: stage.version,
        supersedesReviewId: null,
        adopted: c.adopted,
        rejected: c.rejected,
        gap: c.gap,
        nextChoice: c.nextChoice,
        evidence: c.evidence,
        reason: c.reason,
        actorId,
        createdAt: now,
      };
      await tx.insertStageReview(review);
      const next = {
        ...stage,
        version: stage.version + 1,
        state: "reviewed" as const,
        actorId,
        createdAt: now,
      };
      const revision = {
        projectId: c.projectId,
        stageId: stage.id,
        id: nextId(),
        version: next.version,
        state: next.state,
        deliverable: next.deliverable,
        learningQuestion: next.learningQuestion,
        actorId,
        reason: c.reason,
        createdAt: now,
      };
      await tx.updateStage(next, revision, stage.version);
      return result(c.operationId, stage.id, review.id, next.version);
    }
    case "stage.review.correct": {
      const stage = found(await tx.getStage(c.stageId), "stage");
      version(stage.version, c.expectedVersion);
      if (stage.state !== "reviewed")
        throw new DomainError("INVALID_STATE", "only a reviewed stage can be corrected");
      const reviews = await tx.listStageReviews(stage.id);
      const latest = reviews.reduce<StageReview | null>((best, item) =>
        best === null || item.stageVersion > best.stageVersion ? item : best, null);
      if (!latest || latest.stageVersion !== stage.version - 1 || latest.id !== c.supersedesReviewId)
        throw new DomainError("REVIEW_TARGET_CHANGED", "correction must supersede the latest review of this stage");
      const review: StageReview = {
        projectId: c.projectId,
        id: nextId(),
        stageId: stage.id,
        stageVersion: stage.version,
        supersedesReviewId: latest.id,
        adopted: c.adopted,
        rejected: c.rejected,
        gap: c.gap,
        nextChoice: c.nextChoice,
        evidence: c.evidence,
        reason: c.reason,
        actorId,
        createdAt: now,
      };
      await tx.insertStageReview(review);
      const next: Stage = { ...stage, version: stage.version + 1, actorId, createdAt: now };
      const revision = {
        projectId: c.projectId,
        stageId: stage.id,
        id: nextId(),
        version: next.version,
        state: "reviewed" as const,
        deliverable: next.deliverable,
        learningQuestion: next.learningQuestion,
        actorId,
        reason: c.reason,
        createdAt: now,
      };
      await tx.updateStage(next, revision, stage.version);
      return result(c.operationId, stage.id, review.id, next.version);
    }
    case "task.cancel":
    case "task.reopen": {
      const task = found(await tx.getTask(c.taskId), "task");
      version(task.version, c.expectedVersion);
      if (c.type === "task.cancel" && (task.state === "done" || task.state === "cancelled"))
        throw new DomainError("INVALID_STATE", "task is already closed");
      if (c.type === "task.reopen" && task.state === "todo")
        throw new DomainError("INVALID_STATE", "task is already todo");
      if ((await tx.listRuntimeRuns(task.id)).some(run => ["requested", "dispatching", "running", "unknown"].includes(run.state)))
        throw new DomainError("TASK_BUSY", "resolve the current or uncertain run before changing lifecycle");
      if (c.type === "task.cancel") await releaseOnClosure(tx, task.id, actorId, now, c.reason);
      const next = c.type === "task.cancel" ? "cancelled" : "todo";
      const revision = await newTaskRevision(tx, task, actorId, now, nextId, next, c.reason);
      for (const impact of (await tx.listImpacts(task.id)).filter(item => item.state === "pending"))
        await tx.supersedeImpacts(task.id, impact.documentId);
      return result(c.operationId, task.id, revision.id, revision.version);
    }
    case "delivery.record": {
      const task = found(await tx.getTask(c.taskId), "task");
      version(task.version, c.expectedVersion);
      if (task.state !== "in_progress") throw new DomainError("INVALID_STATE", "task must be in progress to deliver");
      if ((await tx.listRuntimeRuns(task.id)).some(run => ["requested", "dispatching", "running", "unknown"].includes(run.state)))
        throw new DomainError("TASK_BUSY", "resolve the current or uncertain run before recording delivery");
      // A delivery that repeats an artifact the consumer already sent back, against an unchanged Task, is refused (Task 399fdac2).
      await assertTaskPullRequest(tx, task.id, c);
      await assertDeliveryParts(tx, task, c);
      await assertNotRejectedResubmission(tx, task.id, c);
      const proposal = await tx.getTaskProposal(task.id);
      let submittedByActorId: string | null = personalSubmitter ?? actorId;
      let sourceRunVersion: number | null = null;
      let recordedByRecipient = false;
      let sourceRunEndedAt: string | null = null;
      if (c.runId) {
        const run = found(await tx.getRuntimeRun(c.runId), "source Run");
        if (run.projectId !== c.projectId || run.taskId !== task.id)
          throw new DomainError("DELIVERY_RUN_MISMATCH", "Source Run does not belong to this project's Task");
        if (!["completed", "failed", "interrupted"].includes(run.state))
          throw new DomainError("DELIVERY_RUN_UNSETTLED", "Source Run must have a confirmed terminal state");
        if (c.technicalResult === "passed" && run.state !== "completed")
          throw new DomainError("DELIVERY_RUN_FAILED", "a failed or interrupted source Run cannot support a passed Delivery");
        const executedInput = await taskInputSignature(tx, task, run.taskRevisionId);
        const currentInput = await taskInputSignature(tx, task);
        if (canonicalTaskInputJson(executedInput) !== canonicalTaskInputJson(currentInput))
          throw new DomainError("DELIVERY_INPUT_CHANGED", "Task business input changed since the source Run");
        submittedByActorId = await tx.getSignedRunSubmitter?.(run.id, task.id, run.taskRevisionId,
          actorId, c.operationId, c.expectedVersion, {artifactRef:c.artifactRef,artifactRevision:c.artifactRevision,
            contentHash:c.contentHash,technicalResult:c.technicalResult,
            technicalEvidence:c.technicalEvidence,reason:c.reason,...(c.parts && {parts:c.parts})}) ?? null;
        // A completed Run whose recipient never saved a signed submission (ordinary.submit closes when the Run ends): only that
        // fixed recipient, in person, may record it. Anyone else, and any Run with a submission of its own, still needs the seal.
        const late = proposal?.acceptanceMode && !submittedByActorId
          ? await recipientRecordsUnsubmittedRun(tx, run, actorId, personalSubmitter) : null;
        if (late) {
          submittedByActorId = actorId;
          recordedByRecipient = true;
          // When the Run ended: the server time of its last terminal run.status event, written when its Turn settled. Not
          // updatedAt, which a reviewer's reconciliation moves; only a Run without such an event (older records) falls back to it.
          sourceRunEndedAt = late.endedAt ?? run.updatedAt;
        }
        if (proposal?.acceptanceMode && !submittedByActorId)
          throw new DomainError("DELIVERY_ORIGIN_UNVERIFIED", "new acceptance requires the signed Run submitter, " +
            "or, for a completed Run with no signed submission at all, its fixed recipient in person");
        sourceRunVersion = run.version;
      }
      // Keep signed bytes for exact sealing, including older file references.
      // Internal project routes remain verifiable even if signed before this validator.
      // The recipient's own record has no signed bytes: its artifact is checked like any unsigned Delivery.
      const signedIntent = !!c.runId && !!submittedByActorId && !recordedByRecipient;
      const internalRef = /^document:/i.test(c.artifactRef) || /#\/p\//i.test(c.artifactRef);
      let artifact: ReturnType<typeof parseArtifactReference> | null = null;
      if (!signedIntent || internalRef) {
        try { artifact = parseArtifactReference(c.artifactRef,c.artifactRevision,c.projectId,false); }
        catch (error) {
          if (error instanceof ArtifactReferenceError) throw new DomainError(error.code,error.message);
          throw error;
        }
        if (artifact.kind === 'document') {
          const original = await tx.getDocumentRevision(artifact.documentId,artifact.revisionId);
          if (!original || original.projectId !== c.projectId)
            throw new DomainError('ARTIFACT_DOCUMENT_NOT_FOUND','Read the exact Document revision in this project before Delivery');
          if (original.contentHash.toLowerCase() !== c.contentHash.toLowerCase())
            throw new DomainError('ARTIFACT_HASH_MISMATCH','contentHash must equal the saved Document revision SHA-256');
          // The one cheap tie to the Run's output a later record has: the Document revision existed when the Run ended.
          // A revision written after that is not this Run's result. (Repository commits and outside addresses get no such check.)
          if (recordedByRecipient && sourceRunEndedAt && Date.parse(original.createdAt) > Date.parse(sourceRunEndedAt))
            throw new DomainError('DELIVERY_ARTIFACT_AFTER_RUN', `Document 修订 ${artifact.revisionId} 写于 ${original.createdAt}，` +
              `晚于 Run ${c.runId} 结束（${sourceRunEndedAt}）。Run 之后补记只能交这个 Run 结束前已有的修订；新写的产物要按返工开新的 Run 交。`);
        }
      }
      if (c.parts) await assertPartDocuments(c.parts, c.projectId, async (documentId, revisionId) => {
        const original = await tx.getDocumentRevision(documentId, revisionId);
        return original?.projectId === c.projectId ? original : null;
      }, recordedByRecipient ? sourceRunEndedAt : null);
      const revision = await newTaskRevision(tx, task, actorId, now, nextId, "in_progress", c.reason);
      const delivery: Delivery = { projectId: c.projectId, id: nextId(), taskId: task.id,
        taskRevisionId: revision.id, runId: c.runId ?? null, sourceRunVersion,
        submittedByActorId,
        artifactRef: signedIntent ? c.artifactRef : artifact?.artifactRef ?? c.artifactRef,
        artifactRevision: c.artifactRevision,
        contentHash: c.contentHash, technicalResult: c.technicalResult,
        technicalEvidence: c.technicalEvidence, reason: c.reason, actorId, createdAt: now,
        ...(c.parts && { parts: signedIntent ? c.parts : fixedParts(c.parts, c.projectId) }),
        ...(recordedByRecipient && { recordedAfterRun: true }) };
      await tx.insertDelivery(delivery);
      const delivered = result(c.operationId, task.id, delivery.id, revision.version);
      // The same commit delivered again after a 要改 / 不通过 verdict on it: back to the author, as that verdict asked.
      const returned = delivery.technicalResult === "passed" ? await flowReturnedCommitObservation(tx, await tx.getTaskProposal(task.id), delivery) : null;
      const verdict = returned && (await tx.listObservations(task.id)).find(o => o.id === returned.id);
      const rework = verdict ? await appendObservationRework({ tx, task: found(await tx.getTask(task.id), "task"), delivery,
        observation: verdict, now, nextId }) : null;
      if (rework) delivered.effects.push({ kind: "line.append", entityId: rework.id, version: rework.version });
      return delivered;
    }
    case "observation.record": {
      const delivery = found(await tx.getDelivery(c.deliveryId), "delivery");
      if (delivery.taskId !== c.taskId) throw new DomainError("WRONG_DELIVERY", "delivery belongs to another task");
      const task = found(await tx.getTask(c.taskId), "task");
      if (task.state !== "in_progress") throw new DomainError("INVALID_STATE", "consumer observation requires in-progress task");
      const proposal = await tx.getTaskProposal(task.id);
      if ((proposal?.completionBoundary === "merged" || proposal?.completionBoundary === "used") && c.result === "used" &&
          (delivery.taskRevisionId !== task.currentRevisionId || (await tx.listDeliveries(task.id)).at(-1)?.id !== delivery.id))
        throw new DomainError("STALE_DELIVERY", "请在当前任务修订的最新交付上核对 PR 和完整提交后登记验收。" + staleDeliveryNext(await tx.listDeliveries(task.id), task));
      if (proposal?.acceptanceMode && c.result === "used" && delivery.technicalResult === "passed")
        await requireCurrentPassedRun(tx, delivery);
      // A verdict comes from a member of the pinned Flow's `accept: verdict` step, on this Delivery's commit.
      const reviewers = c.verdict ? await flowVerdictReviewers(tx, proposal, delivery) : [];
      if (c.verdict) {
        if (c.observerKind !== "agent" || c.observer !== actorId || !reviewers.includes(actorId))
          throw new DomainError("VERDICT_NOT_REVIEWER", "只有本任务所钉流转里 accept: verdict 那一步的成员（不含作者）能给这份交付下结论。");
        if (flowVerdictResult[c.verdict] !== c.result)
          throw new DomainError("VERDICT_RESULT_MISMATCH", `结论 ${flowVerdictWords[c.verdict]} 对应的 result 是 ${flowVerdictResult[c.verdict]}。`);
        // As the gate reads a line: only 通过 needs a technically passed Delivery.
        if (c.verdict === "pass" && delivery.technicalResult !== "passed")
          throw new DomainError("TECHNICAL_CHECK_FAILED", "“通过”只能给技术检查通过的交付。");
      } else if (await flowVerdictRequired(tx, proposal, delivery.id, c.observer))
        throw new DomainError("VERDICT_REQUIRED", "这一步要给结论：记观察时带 verdict（pass 配 result used，changes 或 reject 配 failed，owner 配 notUsed）。");
      // A pinned Task is also checked by the members its Flow queued for this Delivery.
      if (proposal?.acceptanceMode && proposal.consumer && c.observer !== proposal.consumer && !reviewers.includes(c.observer) &&
          !(await flowRecipients(tx, proposal, delivery.id)).includes(c.observer))
        throw new DomainError("CONSUMER_MISMATCH", "observation must come from the declared consumer actor");
      const maySign = canSignAcceptance(proposal?.acceptanceMode, proposal?.consumer, { actorId, human: principal.identityKind === "human" });
      if (proposal?.acceptanceMode === "independent_agent") {
        if (!maySign || c.observerKind !== "agent" || c.observer !== actorId)
          throw new DomainError("INDEPENDENT_OBSERVER_REQUIRED", "independent acceptance requires the actual agent actor");
        if (c.result === "used" && (!delivery.submittedByActorId || delivery.submittedByActorId === actorId))
          throw new DomainError("SELF_ACCEPTANCE", "the submission actor cannot accept their own delivery");
      }
      if (proposal?.acceptanceMode === "human_required" &&
        (!maySign || c.observerKind !== "human" || c.observer !== actorId))
        throw new DomainError("TRUSTED_HUMAN_REQUIRED", "human-required acceptance needs the declared human's credential");
      if (c.observerKind === "agent" && c.observer !== actorId)
        throw new DomainError("OBSERVER_MISMATCH", "agent use must be reported by that agent");
      if (c.observerKind === "human" && !proposal?.acceptanceMode &&
        !hasDecisionAuthority(principal, c.projectId, "task"))
        throw new DomainError("ATTESTATION_REQUIRED", "external human use requires reviewer attestation");
      const opinionRequested = proposal?.acceptancePurpose === "opinion";
      const hasOpinionPrompt = opinionRequested && !!taskOpinionPrompt(task.content);
      if (opinionRequested && !c.opinionBaseline && !c.acceptanceBaseline)
        throw new DomainError("TASK_OPINION_BASELINE_REQUIRED", "Include the current Task revision and version when recording this opinion");
      const baseline = c.opinionBaseline ?? c.acceptanceBaseline;
      if (baseline) {
        version(task.version, baseline.expectedVersion);
        const latest = (await tx.listDeliveries(task.id)).at(-1);
        if (task.currentRevisionId !== baseline.taskRevisionId ||
            latest?.id !== delivery.id || delivery.taskRevisionId !== task.currentRevisionId)
          throw new DomainError("VERSION_CONFLICT", "The Task revision or current Delivery has changed", task.version);
        if (c.opinionBaseline && (!hasOpinionPrompt || c.result !== "used")) {
          const reason = !opinionRequested ? "本任务没有征求意见，请去掉 opinionBaseline 后按当前验收方式重新提交。"
            : !hasOpinionPrompt ? "本任务尚未写明要回答的问题，请在任务补齐问题后再用 opinionBaseline 提交。"
              : "opinionBaseline 用于提交本人的意见（result: used），请在实际回答后按该结果重新提交。";
          throw new DomainError("TASK_OPINION_UNAVAILABLE", reason);
        }
        if (c.acceptanceBaseline && (c.opinionBaseline || proposal?.acceptanceMode !== "human_required" ||
            opinionRequested || delivery.technicalResult !== "passed")) {
          const reason = c.opinionBaseline ? "acceptanceBaseline 与 opinionBaseline 不能同用，请按本任务的用途只填写适用的字段。"
            : proposal?.acceptanceMode === "independent_agent"
              ? `本任务由智能体 ${proposal.consumer ?? actorId} ${proposal.acceptanceTarget === "leader" || proposal.acceptanceTarget === "business_session" ? "验收" : "直接验收"}，acceptanceBaseline 只用于具名人工验收，请去掉该字段后重新提交。`
            : proposal?.acceptanceMode !== "human_required"
              ? "本任务没有具名人工验收，acceptanceBaseline 不适用，请去掉该字段后按当前验收方式重新提交。"
            : opinionRequested ? "本任务征求意见，请用 opinionBaseline 代替 acceptanceBaseline 后重新提交。"
              : "当前交付的技术检查未通过，无法使用 acceptanceBaseline，请等技术检查通过的当前交付后再提交正式验收。";
          throw new DomainError("TASK_ACCEPTANCE_UNAVAILABLE", reason);
        }
        const handoff = taskOpinionHandoff(task.id, task.currentRevisionId, await tx.attention?.getFollowUp(task.id), delivery.createdAt);
        if (handoff) {
          const next = await tx.getTask(handoff.nextTaskId);
          const evidence = await tx.getTaskRevision(handoff.evidence.taskId, handoff.evidence.revisionId);
          if (next && evidence && (evidence.state === "done" ||
              (next.id === evidence.taskId && next.state !== "done" && next.state !== "cancelled")))
            throw new DomainError("VERSION_CONFLICT", "The current follow-up has already moved on to another Task", task.version);
        }
        if (proposal?.acceptancePrecondition && proposal.acceptancePrecondition !== "none" && !await tx.getPreconditionMark(delivery.id))
          throw new DomainError(c.opinionBaseline ? "TASK_OPINION_PRECONDITION" : "TASK_ACCEPTANCE_PRECONDITION",
            "The current Delivery is still waiting for its acceptance precondition");
        if (c.opinionBaseline && (await tx.listObservations(task.id)).some(item => item.deliveryId === delivery.id &&
          item.observerKind === "human" && item.observer === actorId && item.actorId === actorId && item.result === "used"))
          throw new DomainError("TASK_OPINION_ALREADY_RECORDED", "The declared human already responded to the current Delivery");
      }
      let conditionReview: ConsumerObservation["conditionReview"];
      if (c.outsideConditions && (!c.conditionResults || c.result === "used"))
        throw new DomainError("CONDITION_RESULT_CONTRADICTS",
          "outsideConditions 表示条件之外还有作者要改的问题，只和 conditionResults 以及 failed 或 notUsed 一起用。");
      if (c.conditionResults) {
        if (opinionRequested || c.opinionBaseline)
          throw new DomainError("CONDITION_REVIEW_UNAVAILABLE", "A response to an opinion request has no acceptance checklist");
        const reviewed = found(await tx.getTaskRevision(task.id, delivery.taskRevisionId), "delivery task revision");
        const conditions = acceptanceConditions(reviewed.acceptance);
        if (conditions.length !== c.conditionResults.length || c.conditionResults.some((item, i) => item.number !== i + 1))
          throw new DomainError("CONDITION_RESULTS_MISMATCH", "Record each condition in order from the Delivery's Task revision");
        // A Task with acceptance items keeps what was seen, passes included. A person's own record stands as given.
        if (proposal?.acceptanceItems && principal.identityKind !== "human") {
          const unsaid = c.conditionResults.filter(item => item.result !== "notChecked" && !saysWhatWasSeen(item.seen)).map(item => item.number);
          if (unsaid.length) throw new DomainError("CONDITION_SEEN_REQUIRED",
            `第 ${unsaid.join("、")} 条没写实际看到了什么。每条 passed 或 failed 都在 seen 里${writeWhatWasSeen}`);
        }
        if (!c.verdict) refuseWaitingForReviewAsFailure(proposal, reviewed.acceptance, c.conditionResults);
        conditionReview = { taskRevisionId: reviewed.id, format: "perCondition",
          ...(c.outsideConditions ? { outsideConditions: true as const } : {}),
          results: c.conditionResults.map((item, i) => ({ ...item, condition: conditions[i]! })),
          recordedBy: principal.identityKind === "human" ? "human" : "agent" };
        if (!c.verdict && !c.outsideConditions && !proposal?.flowName && c.result === "failed" && onlyUnchecked(c.conditionResults))
          throw new DomainError("CONDITION_RESULT_CONTRADICTS",
            "整体记了 failed，逐条里却没有一条是 failed，只有没核到的。要作者改：把没做到的那一条记 failed 并写原因，系统会自动交回作者返工。要改的问题不在这些条件里：加 outsideConditions: true，问题写进 reason，同样交回作者返工。只是还没核到（等架构审核、合并或别的证据）：整体记 notUsed，不返工，证据到了再对同一份交付登记。");
      }
      // `used` says which conditions were looked at: it names each condition of the Delivery's Task revision. One that can only be checked
      // after the merge (or another later fact) may stay notChecked here, so the merge gate can still merge on this use; the Task then
      // does not close on it (`task.close`). An agent's `used` with a failed condition contradicts itself and is refused; a
      // person's word (a human credential, whatever `observerKind` says) stands as given. An opinion has no checklist; a review step's
      // verdict is its own record.
      if (c.result === "used" && !c.verdict && !opinionRequested && !c.opinionBaseline) {
        const reviewed = found(await tx.getTaskRevision(task.id, delivery.taskRevisionId), "delivery task revision");
        if (acceptanceConditions(reviewed.acceptance).length) {
          if (!c.conditionResults)
            throw new DomainError("CONDITION_RESULTS_REQUIRED", "记 used（用过、通过）要逐条写出每一条验收条件的结果：conditionResults，按交付对应的任务修订里的顺序，每条 passed、failed 或 notChecked。" +
              "合并后才能核的条目这次记 notChecked；任务要等这些条目核过、再记一次全部通过的 used 才能关闭。");
          const failed = c.conditionResults.filter(item => item.result === "failed").map(item => item.number);
          if (failed.length && principal.identityKind !== "human")
            throw new DomainError("CONDITION_RESULT_CONTRADICTS", `整体记了 used，第 ${failed.join("、")} 条却记了 failed。没做到就整体记 failed，作者会收到返工；` +
              "那一条其实做到了就改记 passed。");
        }
      }
      const observation: ConsumerObservation = { projectId: c.projectId, id: nextId(), taskId: task.id,
        deliveryId: delivery.id, observer: c.observer, observerKind: c.observerKind, result: c.result,
        evidence: c.evidence, reason: c.opinionBaseline ? taskOpinionReason : c.reason, actorId, createdAt: now,
        ...(conditionReview ? { conditionReview } : {}), ...(c.verdict ? { reviewVerdict: c.verdict } : {}) };
      const earlier = c.verdict ? await tx.listObservations(task.id) : [];
      await tx.insertObservation(observation);
      const rework = await appendObservationRework({ tx, task, delivery, observation, now, nextId });
      const outcome = result(c.operationId, task.id, observation.id, task.version);
      if (rework) outcome.effects.push({ kind: "line.append", entityId: rework.id, version: rework.version });
      if (c.verdict) outcome.effects.push(...await withdrawSettledOwnerQuestions(tx, earlier, now));
      if (c.verdict === "owner") {
        const step = (await tx.flows!.deliverySteps(delivery.id)).find(item => item.verdict && item.actorId === actorId);
        const asked = await askOwnerForVerdict(tx, principal, task, observation, projectOwner ?? null,
          projectOwner ? subjectsFor?.(projectOwner) ?? [] : [], step?.sessionId ?? null);
        if (asked) outcome.effects.push(asked);
      }
      return outcome;
    }
    case "task.close": {
      const task = found(await tx.getTask(c.taskId), "task");
      version(task.version, c.expectedVersion);
      if (task.state !== "in_progress") throw new DomainError("INVALID_STATE", "task must be in progress");
      if ((await tx.listRuntimeRuns(task.id)).some(run => ["requested", "dispatching", "running", "unknown"].includes(run.state)))
        throw new DomainError("TASK_BUSY", "还有没结束或结果不明的 Run，先处理掉再关。");
      if (c.acceptanceResult !== "met") throw new DomainError("ACCEPTANCE_UNMET", "task acceptance must be met before closure");
      if (!!c.deliveryId === !!c.decisionId) throw new DomainError("CLOSURE_EVIDENCE_REQUIRED", "choose exactly one Delivery or settled cognition Decision");
      const proposal = await tx.getTaskProposal(task.id);
      let closureEvidence: Pick<TaskClosure,"deliveryId"|"decisionId"|"sourceInboxId"|"sourceEventId"|"sourceTaskId"|"waitingInboxId"|"handoffDispatchId"|"handoffTaskId">;
      if (c.deliveryId) {
        if (c.waitingInboxId || c.handoffDispatchId) throw new DomainError("CLOSURE_EVIDENCE_REQUIRED", "Delivery closure cannot cite a cognition handoff");
        const deliveries = await tx.listDeliveries(task.id);
        const latest = deliveries.at(-1);
        if (!latest || latest.id !== c.deliveryId || latest.taskRevisionId !== task.currentRevisionId)
          throw new DomainError("STALE_DELIVERY", "只能按当前这一版任务的最新交付关闭。" + staleDeliveryNext(deliveries, task));
        if (latest.technicalResult !== "passed")
          throw new DomainError("TECHNICAL_CHECK_FAILED", "最新的交付没有通过技术检查。" + failedDeliveryNext);
        if (proposal?.acceptanceMode) await requireCurrentPassedRun(tx, latest);
        const queueAcceptance = await tx.getClaimedQueueAcceptanceForTask?.(task.id) ?? null;
        if (queueAcceptance && latest.runId !== queueAcceptance.runId)
          throw new DomainError("QUEUE_RUN_MISMATCH", "要用队列里这次认领对应的那份交付关闭。");
        if (proposal?.flowName) {
          // A pinned Task closes when every required check of its Flow revision used this Delivery; that replaces the single consumer.
          await requireFlowChecksUsed(tx, proposal, latest);
          // Each required check that passed on plain use passed on its member's latest `used`; a condition left unchecked there (one the
          // Flow's review step answers excepted) keeps the Task open, as it does for a Task with a single consumer.
          const steps = await tx.flows!.deliverySteps(latest.id);
          const all = await tx.listObservations(task.id);
          // Only a condition that asks for the verdict alone is the review step's to answer whole. The stored numbers (every condition that
          // asks for the verdict; on proposals before 12-22 the same) are narrowed by the current wording rule, so an old proposal gets
          // no pass for a condition that also asks the check seat for something.
          const acceptance = found(await tx.getTaskRevision(task.id, latest.taskRevisionId), "delivery task revision").acceptance;
          const alone = new Set(reviewStepConditions(acceptance));
          const answeredByReview = new Set((proposal.flowReviewConditions ?? []).filter(n => alone.has(n)));
          const unchecked = [...new Set(steps.filter(step => step.required && !step.verdict)
            .flatMap(step => uncheckedConditions(all.find(item => item.id === step.observationId), answeredByReview)))].sort((a, b) => a - b);
          if (unchecked.length) throw new DomainError("TASK_CONDITIONS_UNCHECKED", `检查步的验收记录里第 ${unchecked.join("、")} 条还没核，任务不能据此关闭。` +
            `等这些条目能核了（比如合并、发布之后），由那一步的成员对同一份交付再记一次 used，每一条都记 passed，再关闭。` +
            (answeredByReview.size ? `第 ${[...answeredByReview].join("、")} 条由架构审核步给结论，不在此列。` : ""));
          if (queueAcceptance) {
            const claimed = (await tx.listObservations(task.id)).filter(x => x.deliveryId === latest.id && x.observer === queueAcceptance.consumerId).at(-1);
            if (claimed?.result !== "used") throw new DomainError("USE_NOT_OBSERVED", "指定的验收人还没有对当前这份交付记过“用过、通过”。");
          }
        } else if (proposal?.useRequired || proposal?.acceptanceMode) {
          // listObservations preserves the service's persistent write order. Evaluate every permitted
          // observer's latest observation first, then require that the decisive used signer is the
          // declared consumer; a later failed or notUsed observation must not be filtered away.
          const recorded = (await tx.listObservations(task.id)).filter(x => x.deliveryId === latest.id);
          // A handed-over `used` Delivery is judged as its handover is: a later "could not check" takes nothing back.
          const observed = proposal?.completionBoundary === "used" && await tx.liveUse?.getHandover(latest.id)
            ? judgingObservation(recorded, proposal.flowName) : recorded.at(-1);
          if (observed?.result !== "used" ||
              (proposal.consumer && observed.observer !== proposal.consumer) ||
              (queueAcceptance && observed.observer !== queueAcceptance.consumerId))
            throw new DomainError("USE_NOT_OBSERVED", "指定的验收人还没有对当前这份交付记过“用过、通过”。");
          if (proposal?.acceptanceMode === "independent_agent" &&
            (!latest.submittedByActorId || observed.observerKind !== "agent" || observed.actorId !== observed.observer ||
              observed.actorId === latest.submittedByActorId))
            throw new DomainError("SELF_ACCEPTANCE", "这份交付还缺一个不是作者本人的智能体来验收。");
          if (proposal?.acceptanceMode === "human_required" &&
            (observed.observerKind !== "human" || observed.actorId !== proposal.consumer || observed.observer !== proposal.consumer))
            throw new DomainError("TRUSTED_HUMAN_REQUIRED", "这份交付还缺指定的那个人本人来验收。");
          // A use that left conditions unchecked (the merge, a release) let the gate merge; the Task closes only on a use that checked them all.
          // A person's own acceptance (recorded with a human credential) is their word, whatever its checklist shows.
          const unchecked = uncheckedConditions(observed, new Set());
          if (unchecked.length)
            throw new DomainError("TASK_CONDITIONS_UNCHECKED", `验收记录里第 ${unchecked.join("、")} 条还没核，任务不能据此关闭。` +
              "等这些条目能核了（比如合并、发布之后），由验收者对同一份交付再记一次 used，每一条都记 passed，再关闭。");
        }
        // The completion boundary comes after the delivery and use checks: `merged` adds one condition, it replaces none.
        if (proposal?.completionBoundary === "merged") await requireMerged(c.projectId, deliveries, mergeFacts);
        // `used` (DEC-073): merged when the Task ever delivered a PR, then a good record of real use. The handover check is this
        // same rule without that last step.
        if (proposal?.completionBoundary === "used") {
          const toMerge = await usedMergeDeliveries(tx, task.id, deliveries);
          if (toMerge.length) await requireMerged(c.projectId, toMerge, mergeFacts);
          if (!handoverCheck) await requireGoodLiveUse(tx, task.id, latest.id);
        }
        closureEvidence = {deliveryId:latest.id,decisionId:null,sourceInboxId:null,sourceEventId:null,sourceTaskId:null,waitingInboxId:null,handoffDispatchId:null,handoffTaskId:null};
      } else {
        if (proposal?.useRequired || proposal?.acceptanceMode) throw new DomainError("USE_NOT_OBSERVED", "a cognition decision cannot replace required consumer use");
        if (proposal?.completionBoundary === "used") throw new DomainError("LIVE_USE_MISSING", "这件任务要真用过才算完成，凭决定关闭替代不了真用记录。");
        const fact = await tx.getCognitiveClosureFact?.(c.decisionId!);
        if (!fact || fact.projectId !== c.projectId || fact.taskId !== task.id || fact.taskRevisionId !== task.currentRevisionId ||
          fact.purpose !== "cognition" || fact.recipientRoleId !== fact.cognitiveRoleId ||
          !["completed","failed","interrupted"].includes(fact.runState) ||
          !(fact.kind === "no_action" && fact.outcome === "no_action" ||
            fact.kind === "stop" && fact.outcome === "no_action" && fact.loopState === "stopped" ||
            fact.kind === "waiting" && fact.outcome === "waiting"))
          throw new DomainError("DECISION_UNSETTLED", "close requires a settled, signed cognition Decision for this fixed Task revision");
        let waitingInboxId: string | null = null;
        let handoffDispatchId: string | null = null;
        let handoffTaskId: string | null = null;
        if (fact.kind === "waiting") {
          if (!!c.waitingInboxId === !!c.handoffDispatchId)
            throw new DomainError("WAITING_HANDOFF_REQUIRED", "waiting requires exactly one signed source Inbox disposition or child business dispatch");
          if (c.waitingInboxId) {
            if (!fact.sourceTaskId || fact.sourceTaskId === task.id || fact.sourceTaskIsCognition || !await tx.getTask(fact.sourceTaskId))
              throw new DomainError("WAITING_HANDOFF_REQUIRED", "waiting needs a discoverable source business Task; cognition Tasks are not business handoffs");
            const waiting = await tx.getWaitingHandoffFact?.(c.waitingInboxId);
            if (!waiting || waiting.projectId !== c.projectId || waiting.loopId !== fact.loopId ||
              waiting.sourceEventId !== fact.sourceEventId || waiting.recipientRoleId !== fact.cognitiveRoleId ||
              waiting.disposition !== "waiting" || waiting.actorId !== fact.actorId)
              throw new DomainError("WAITING_HANDOFF_REQUIRED", "waiting needs a signed same-source Inbox disposition by the cognition worker");
            waitingInboxId = waiting.inboxId;
          } else {
            const child = await tx.getChildHandoffFact?.(c.handoffDispatchId!);
            if (!child || child.projectId !== c.projectId || child.parentDispatchId !== fact.dispatchId ||
              child.loopId !== fact.loopId || child.sourceEventId !== fact.sourceEventId ||
              child.recipientRoleId === fact.cognitiveRoleId ||
              child.cognitiveRoleId !== fact.cognitiveRoleId || child.taskId === task.id ||
              (child.division ? child.division.waitingDecisionId !== fact.decisionId :
                child.requestedBy !== fact.actorId || !Number.isFinite(Date.parse(child.requestedAtUtc)) ||
                Date.parse(child.requestedAtUtc) > Date.parse(fact.decidedAtUtc)))
              throw new DomainError("WAITING_HANDOFF_REQUIRED", "waiting needs an exact signed business handoff for this cognition decision");
            handoffDispatchId = child.dispatchId;
            handoffTaskId = child.taskId;
          }
        } else if (c.waitingInboxId || c.handoffDispatchId) throw new DomainError("WAITING_HANDOFF_UNEXPECTED", "only waiting decisions may cite a handoff");
        closureEvidence = {deliveryId:null,decisionId:fact.decisionId,sourceInboxId:fact.sourceInboxId,
          sourceEventId:fact.sourceEventId,sourceTaskId:fact.sourceTaskId,waitingInboxId,handoffDispatchId,handoffTaskId};
      }
      if (checkOnly) return result(c.operationId, task.id, undefined, task.version);
      const revision = await newTaskRevision(tx, task, actorId, now, nextId, "done", c.reason);
      const closure: TaskClosure = { projectId: c.projectId, id: nextId(), taskId: task.id,
        taskRevisionId: revision.id, ...closureEvidence, acceptanceResult: "met",
        acceptanceEvidence: c.acceptanceEvidence, reason: c.reason, actorId, createdAt: now };
      await tx.insertTaskClosure(closure);
      await releaseOnClosure(tx, task.id, actorId, now, c.reason);
      await askToLookAtResult(tx, task, principal, now, nextId, methodResultReview, subjectsFor);
      return result(c.operationId, task.id, revision.id, revision.version);
    }
  }
}

/**
 * Conditions a `used` left unchecked, which keep its Task open. None for a person's own record (a human credential recorded it; records
 * from before `recordedBy` go by the declared kind) or a record without a checklist (no rule reaches back).
 */
function uncheckedConditions(observation: ConsumerObservation | undefined, except: ReadonlySet<number>): number[] {
  const review = observation?.conditionReview;
  if (!observation || !review) return [];
  if ((review.recordedBy ?? observation.observerKind) === "human") return [];
  return review.results.filter(item => item.result === "notChecked" && !except.has(item.number)).map(item => item.number);
}
