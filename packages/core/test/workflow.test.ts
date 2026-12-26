import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import type {
  BasisDecision, BasisSet, Document, DocumentDecision, DocumentRevision, Impact, Operation,
  OutboxEvent, Principal, Project, RuntimeRunRecord, Task, TaskDocumentLink, TaskRevision,
  Goal, GoalRevision, Stage, StageRevision, StageReview, TaskProposal, TaskJudgement, Delivery, ConsumerObservation, TaskClosure,
  DiscussionRecord, DiscussionEvent,
} from "@evoloop/contracts";
import type { Reader, Transaction, UnitOfWork } from "@evoloop/contracts/ports";
import type { CognitiveClosureFact, WaitingHandoffFact, ChildHandoffFact, RunDeliveryFacts } from "@evoloop/contracts/ports";
import { DomainError, WorkflowService } from "../src/index.ts";
import { taskInputSignature } from "../src/task-input.ts";
import type { RoleRecord, RoleRevision, RoleState, RoleTrialReview, RoleHandoff, RoleSessionBinding } from "@evoloop/contracts/roles";
import type { RoleRuntimeRevision } from "@evoloop/contracts/role-skills";
import type { ScheduleDefinition, ScheduleRevision, Occurrence } from "@evoloop/contracts/scheduling";
import { taskOpinionPrompt } from "@evoloop/contracts";
/** A `used` observation names every condition (one here: each fixture writes a single-line acceptance). */
const allPassed = [{ number: 1, result: "passed" as const }];

const projectId = "00000000-0000-4000-8000-000000000001";
const documentId = "00000000-0000-4000-8000-000000000002";
const secondDocumentId = "00000000-0000-4000-8000-000000000003";
const taskA = "00000000-0000-4000-8000-000000000004";
const taskB = "00000000-0000-4000-8000-000000000005";
const ownerRoleId = "00000000-0000-4000-8000-000000000006";
const principal: Principal = { actorId: "owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };

type State = {
  project: Project | null;
  documents: Record<string, Document>;
  documentRevisions: Record<string, DocumentRevision>;
  documentDecisions: DocumentDecision[];
  tasks: Record<string, Task>;
  taskRevisions: Record<string, TaskRevision>;
  bases: Record<string, BasisSet>;
  links: TaskDocumentLink[];
  impacts: Record<string, Impact>;
  basisDecisions: BasisDecision[];
  operations: Record<string, Operation>;
  outbox: OutboxEvent[];
  goals: Record<string, Goal>;
  goalRevisions: GoalRevision[];
  stages: Record<string, Stage>;
  stageRevisions: StageRevision[];
  stageReviews: StageReview[];
  proposals: TaskProposal[];
  judgements: TaskJudgement[];
  deliveries: Delivery[];
  observations: ConsumerObservation[];
  closures: TaskClosure[];
  cognitiveClosureFact: CognitiveClosureFact | null;
  waitingHandoffFact: WaitingHandoffFact | null;
  childHandoffFact: ChildHandoffFact | null;
  discussions: Record<string, DiscussionRecord>;
  discussionEvents: DiscussionEvent[];
  roles: Record<string, RoleRecord>;
  roleRevisions: RoleRevision[];
  roleReviews: RoleTrialReview[];
  roleHandoffs: RoleHandoff[];
  roleBindings: RoleSessionBinding[];
  roleRuntime: RoleRuntimeRevision[];
  schedules: Record<string, ScheduleDefinition>;
  scheduleRevisions: ScheduleRevision[];
  occurrences: Occurrence[];
};

class MemoryUow implements UnitOfWork {
  runtimeRun: RuntimeRunRecord | null = null;
  signedRunSubmitter: string | null = null;
  runDeliveryFacts: RunDeliveryFacts | null = null;
  requests: import("@evoloop/contracts/decision-requests").DecisionRequest[] = [];
  state: State = {
    project: null, documents: {}, documentRevisions: {}, documentDecisions: [], tasks: {},
    taskRevisions: {}, bases: {}, links: [], impacts: {}, basisDecisions: [], operations: {}, outbox: [],
    goals: {}, goalRevisions: [], stages: {}, stageRevisions: [], stageReviews: [], proposals: [], judgements: [], deliveries: [], observations: [], closures: [], cognitiveClosureFact: null, waitingHandoffFact: null, childHandoffFact: null,
    discussions: {}, discussionEvents: [],
    roles: {}, roleRevisions: [], roleReviews: [], roleHandoffs: [], roleBindings: [], roleRuntime: [], schedules: {}, scheduleRevisions: [], occurrences: [],
  };
  async transaction<T>(_projectId: string, action: (tx: Transaction) => Promise<T>): Promise<T> {
    let state = structuredClone(this.state);
    const reader = (): Reader => ({
      getRuntimeSession: async () => null,
      listRuntimeSessions: async () => [],
      getRuntimeRun: async id => this.runtimeRun?.id === id ? this.runtimeRun : null,
      listRuntimeRuns: async taskId => this.runtimeRun?.taskId === taskId ? [this.runtimeRun] : [],
      listRuntimeEvents: async () => [],
      listRuntimeSessionEvents: async () => [],
      getDiscussion: async id => state.discussions[id] ?? null,
      listDiscussions: async (limit, cursor) => {
        const values = Object.values(state.discussions).sort((a, b) => a.id.localeCompare(b.id));
        const start = cursor ? values.findIndex(item => item.id === cursor) + 1 : 0;
        return { items: values.slice(start, start + limit), nextCursor: values[start + limit]?.id ?? null };
      },
      listDiscussionEvents: async id => state.discussionEvents.filter(item => item.discussionId === id).sort((a, b) => a.version - b.version),
      getRole: async id => state.roles[id] ?? null,
      listRoles: async (limit = 50, cursor) => {
        const values = Object.values(state.roles).sort((a, b) => a.id.localeCompare(b.id));
        const start = cursor ? Math.max(0, values.findIndex(item => item.id === cursor) + 1) : 0;
        return { items: values.slice(start, start + limit), nextCursor: values[start + limit]?.id ?? null };
      },
      listRevisions: async id => state.roleRevisions.filter(item => item.roleId === id),
      getLastStandingRevision: async id => state.roleRevisions.filter(item => item.roleId === id && (item.state === "trial" || item.state === "active"))
        .sort((a, b) => a.version - b.version).at(-1) ?? null,
      listReviews: async id => state.roleReviews.filter(item => item.roleId === id),
      listHandoffs: async id => state.roleHandoffs.filter(item => item.roleId === id),
      listSessionBindings: async id => state.roleBindings.filter(item => item.roleId === id),
      getRoleRuntime: async id => state.roleRuntime.filter(item => item.roleId === id).at(-1) ?? null,
      listRoleRuntimeRevisions: async id => state.roleRuntime.filter(item => item.roleId === id),
      getSchedule: async id => state.schedules[id] ?? null,
      listSchedules: async () => Object.values(state.schedules),
      listScheduleRevisions: async id => state.scheduleRevisions.filter(item => item.scheduleId === id),
      listOccurrences: async id => state.occurrences.filter(item => item.scheduleId === id),
      getDocumentPayloadRevision: async (documentId, revisionId) => {
        const item = state.documentRevisions[revisionId];
        return item?.documentId === documentId ? item : null;
      },
      listDocumentAssets: async (documentId, revisionId) => {
        const item = state.documentRevisions[revisionId];
        return item?.documentId === documentId ? item.assetsManifest : [];
      },
      getRegisteredBlob: async () => null,
      getGitSourceRef: async () => null,
      getGoal: async id => state.goals[id] ?? null,
      listGoals: async (limit, cursor) => {
        const values = Object.values(state.goals).sort((a, b) => a.id.localeCompare(b.id));
        const start = cursor ? Math.max(0, values.findIndex(item => item.id === cursor) + 1) : 0;
        return { items: values.slice(start, start + limit), nextCursor: values[start + limit]?.id ?? null };
      },
      listGoalRevisions: async goalId => state.goalRevisions.filter(item => item.id === goalId).sort((a, b) => a.version - b.version),
      getStage: async id => state.stages[id] ?? null,
      listStages: async goalId => Object.values(state.stages).filter(item => !goalId || item.goalId === goalId),
      listStageRevisions: async stageId => state.stageRevisions.filter(item => item.stageId === stageId).sort((a, b) => a.version - b.version),
      listStageReviews: async stageId => state.stageReviews.filter(item => item.stageId === stageId),
      getTaskProposal: async (taskId, revisionId) => {
        const targetId=revisionId ?? state.tasks[taskId]?.currentRevisionId;
        const target=targetId ? state.taskRevisions[targetId] : null;
        return state.proposals.filter(item => item.taskId === taskId && target &&
          (state.taskRevisions[item.taskRevisionId]?.version ?? Infinity) <= target.version).at(-1) ?? null;
      },
      listTaskExternalSnapshot: async () => [],
      listTaskJudgements: async taskId => state.judgements.filter(item => item.taskId === taskId),
      getDelivery: async id => state.deliveries.find(item => item.id === id) ?? null,
      listDeliveries: async taskId => state.deliveries.filter(item => item.taskId === taskId),
      listObservations: async taskId => state.observations.filter(item => item.taskId === taskId),
      listTaskClosures: async taskId => state.closures.filter(item => item.taskId === taskId),
      getCognitiveClosureFact: async id => state.cognitiveClosureFact?.decisionId === id ? state.cognitiveClosureFact : null,
      getWaitingHandoffFact: async id => state.waitingHandoffFact?.inboxId === id ? state.waitingHandoffFact : null,
      getChildHandoffFact: async id => state.childHandoffFact?.dispatchId === id ? state.childHandoffFact : null,
      getProject: async () => state.project,
      getDocument: async (id) => state.documents[id] ?? null,
      getDocumentRevision: async (document, revision) => {
        const found = state.documentRevisions[revision];
        return found?.documentId === document ? found : null;
      },
      hasDocumentAdoption: async (document, revision) => state.documentDecisions.some(
        decision => decision.documentId === document && decision.revisionId === revision),
      listDocuments: async (limit, cursor) => {
        const values = Object.values(state.documents).sort((a, b) => a.id.localeCompare(b.id));
        const start = cursor ? Math.max(0, values.findIndex((item) => item.id === cursor) + 1) : 0;
        const items = values.slice(start, start + limit);
        return { items, nextCursor: values[start + limit]?.id ?? null };
      },
      getTask: async (id) => state.tasks[id] ?? null,
      getTaskRevision: async (task, revision) => {
        const found = state.taskRevisions[revision];
        return found?.taskId === task ? found : null;
      },
      listTaskRevisions: async task => Object.values(state.taskRevisions)
        .filter(item => item.taskId === task).sort((a, b) => a.version - b.version),
      getBasisSet: async (task, revision, id) => {
        const found = state.bases[id];
        return found?.taskId === task && found.taskRevisionId === revision ? found : null;
      },
      listTasks: async (limit, cursor) => {
        const values = Object.values(state.tasks).sort((a, b) => a.id.localeCompare(b.id));
        const start = cursor ? Math.max(0, values.findIndex((item) => item.id === cursor) + 1) : 0;
        const items = values.slice(start, start + limit);
        return { items, nextCursor: values[start + limit]?.id ?? null };
      },
      listLinks: async (task) => state.links.filter((item) => item.taskId === task),
      getImpact: async (id) => state.impacts[id] ?? null,
      listImpacts: async (task) => Object.values(state.impacts).filter((item) => !task || item.taskId === task),
      listBasisDecisions: async (task) => state.basisDecisions.filter((item) => item.taskId === task),
      getOperation: async (id) => state.operations[id] ?? null,
      findTasksUsingDocument: async (document) => Object.values(state.tasks).filter((task) =>
        state.links.some((link) => link.taskId === task.id && link.documentId === document)),
    });
    const tx: Transaction = {
      ...reader(),
      insertDiscussion: async (item, event) => { state.discussions[item.id] = item; state.discussionEvents.push(event); },
      updateDiscussion: async (item, expected, event) => {
        assert.equal(state.discussions[item.id]?.version, expected);
        state.discussions[item.id] = item; state.discussionEvents.push(event);
      },
      createRole: async (item, revision) => { state.roles[item.id] = item; state.roleRevisions.push(revision); },
      advanceRole: async (item, expected, revision) => { assert.equal(state.roles[item.id]?.version, expected); state.roles[item.id] = item; state.roleRevisions.push(revision); },
      addDecision: async () => {},
      addReview: async item => { state.roleReviews.push(item); },
      getHandoff: async id => state.roleHandoffs.find(item => item.id === id) ?? null,
      addHandoff: async item => { state.roleHandoffs.push(item); },
      acknowledgeHandoff: async item => { const index = state.roleHandoffs.findIndex(value => value.id === item.id); assert.notEqual(index, -1); state.roleHandoffs[index] = item; },
      listUnacknowledgedHandoffs: async id => state.roleHandoffs.filter(item => item.roleId === id && item.state === "prepared"),
      listUnfinishedOwnedTasks: async id => Object.values(state.tasks).filter(item => item.owner === id && item.state !== "done" && item.state !== "cancelled"),
      listOpenRuntimeSessions: async () => [],
      addSessionBinding: async item => { state.roleBindings.push(item); },
      addRoleRuntimeRevision: async item => { state.roleRuntime.push(item); },
      insertSchedule: async item => { state.schedules[item.id] = item; state.scheduleRevisions.push(item.revision); },
      updateSchedule: async (item, expected) => { assert.equal(state.schedules[item.id]?.version, expected); state.schedules[item.id] = item; state.scheduleRevisions.push(item.revision); },
      insertDocumentPayloadRevision: async item => { state.documentRevisions[item.id] = item; },
      registerDocumentBlob: async () => {},
      insertGoal: async (item, reason) => { state.goals[item.id] = item; state.goalRevisions.push({ ...item, reason }); },
      updateGoal: async (item, expected, reason) => {
        assert.equal(state.goals[item.id]?.version, expected);
        state.goals[item.id] = item;
        state.goalRevisions.push({ ...item, reason });
      },
      insertStage: async (item, revision) => { state.stages[item.id] = item; state.stageRevisions.push(revision); },
      updateStage: async (item, revision, expected) => {
        assert.equal(state.stages[item.id]?.version, expected);
        state.stages[item.id] = item;
        state.stageRevisions.push(revision);
      },
      insertStageReview: async item => { state.stageReviews.push(item); },
      insertTaskProposal: async item => { state.proposals.push(item); },
      insertTaskJudgement: async item => { state.judgements.push(item); },
      insertDelivery: async item => { state.deliveries.push(item); },
      getSignedRunSubmitter: async () => this.signedRunSubmitter,
      ...(this.runDeliveryFacts ? { getRunDeliveryFacts: async () => this.runDeliveryFacts! } : {}),
      insertObservation: async item => { state.observations.push(item); },
      insertTaskClosure: async item => { state.closures.push(item); },
      decisionRequests: { insertDecisionRequest: async item => { this.requests.push(item); }, getDecisionRequest: async () => null,
        updateDecisionRequest: async () => {}, resolveDecisionRecipient: async () => {}, listOpenDecisionRequests: async () => [] },
      savepoint: async (work) => {
        const before = structuredClone(state);
        try { return await work(); } catch (error) { state = before; throw error; }
      },
      insertProject: async (item) => { state.project = item; },
      insertDocument: async (item) => { state.documents[item.id] = item; },
      insertDocumentRevision: async (item) => { state.documentRevisions[item.id] = item; },
      insertDocumentDecision: async (item) => { state.documentDecisions.push(item); },
      updateDocument: async (item, expected) => {
        assert.equal(state.documents[item.id]?.version, expected);
        state.documents[item.id] = item;
      },
      insertTask: async (item) => { state.tasks[item.id] = item; },
      insertTaskRevision: async (item) => { state.taskRevisions[item.id] = item; },
      insertSealedBasisSet: async (item) => { state.bases[item.id] = item; },
      updateTask: async (item, expected) => {
        assert.equal(state.tasks[item.id]?.version, expected);
        state.tasks[item.id] = item;
      },
      insertLink: async (item) => { state.links.push(item); },
      insertImpact: async (item) => { state.impacts[item.id] = item; },
      resolveImpact: async (id, decisionId) => {
        const item = state.impacts[id]; assert.ok(item);
        state.impacts[id] = { ...item, state: "resolved", decisionId };
      },
      supersedeImpacts: async (task, document) => {
        for (const item of Object.values(state.impacts)) {
          if (item.taskId === task && item.documentId === document && item.state === "pending") {
            state.impacts[item.id] = { ...item, state: "superseded" };
          }
        }
      },
      insertBasisDecision: async (item) => { state.basisDecisions.push(item); },
      insertOperation: async (item) => { state.operations[item.id] = item; },
      appendOutbox: async (item) => { state.outbox.push(item); },
    };
    const result = await action(tx);
    this.state = state;
    return result;
  }
  async read<T>(project: string, action: (reader: Reader) => Promise<T>): Promise<T> {
    return this.transaction(project, (tx) => action(tx));
  }
}

function fixture(extra: Partial<ConstructorParameters<typeof WorkflowService>[0]> = {}) {
  let sequence = 10;
  const uow = new MemoryUow();
  uow.state.roles[ownerRoleId] = { projectId, id: ownerRoleId, state: "active" } as RoleRecord;
  const service = new WorkflowService({
    uow,
    clock: { now: () => "2026-10-20T00:00:00.000Z" },
    ids: { next: () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}` },
    hasher: { hash: (value) => createHash("sha256").update(value).digest("hex") },
    ...extra,
  });
  const operation = () => `10000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`;
  return { uow, service, operation };
}

async function seedTwoTasks(f: ReturnType<typeof fixture>, documentIds = [documentId]) {
  const { service, operation } = f;
  await service.execute(principal, { type: "project.create", projectId, operationId: operation(), title: "Project" });
  for (const id of documentIds) {
    await service.execute(principal, { type: "document.create", projectId, operationId: operation(), documentId: id, title: "Requirement", body: "r1" });
    const document = await service.getDocument(principal, projectId, id);
    await service.execute(principal, { type: "document.adopt", projectId, operationId: operation(), documentId: id, expectedVersion: 1, revisionId: document.current.id, reason: "Accepted" });
  }
  for (const id of [taskA, taskB]) {
    await service.execute(principal, { type: "task.create", projectId, operationId: operation(), taskId: id,
      title: "Task", content: "Do work", acceptance: "r1 acceptance", owner: ownerRoleId, documentIds });
    const basis = await Promise.all(documentIds.map(async (docId) => ({
      documentId: docId, revisionId: (await service.getDocument(principal, projectId, docId)).adopted!.id,
    })));
    await service.execute(principal, { type: "task.start", projectId, operationId: operation(), taskId: id,
      expectedVersion: 1, basis, reason: "Start" });
  }
}

test("fixed basis read checks project authority and revision ownership before shared source validation", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const fixed = await f.service.getTask(principal, projectId, taskA);
  assert.ok(fixed.basis);
  await f.service.validateTaskRevisionBasis(principal, projectId, taskA, fixed.revision.id, fixed.basis.id);
  await assert.rejects(() => f.service.validateTaskRevisionBasis(principal, projectId, taskA,
    fixed.revision.id, "00000000-0000-4000-8000-000000009999"), error =>
      error instanceof DomainError && error.code === "BASIS_UNAVAILABLE");
  await assert.rejects(() => f.service.validateTaskRevisionBasis({ ...principal, projectIds: [] }, projectId,
    taskA, fixed.revision.id, fixed.basis!.id), error =>
      error instanceof DomainError && error.code === "FORBIDDEN");
});

test("reviewed todo update can replace external fixed inputs without rewriting the prior basis", async () => {
  const f = fixture();
  await seedTwoTasks(f, [documentId, secondDocumentId]);
  const old = await f.service.getTask(principal, projectId, taskA);
  assert.ok(old.basis);
  const reopened = await f.service.execute(principal, { type: "task.reopen", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: old.task.version, reason: "New cycle" });
  assert.equal(reopened.status, "applied");
  const current = await f.service.getTask(principal, projectId, taskA);
  const selected = await f.service.getDocument(principal, projectId, secondDocumentId);
  const originalHash = f.uow.state.documentRevisions[selected.adopted!.id]!.contentHash;
  f.uow.state.documentRevisions[selected.adopted!.id]!.contentHash = "0".repeat(64);
  const badOriginal = await f.service.execute(principal, { type: "task.update", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: current.task.version, title: current.task.title, content: current.task.content,
    acceptance: current.task.acceptance, owner: current.task.owner, reason: "Corrupt original must fail",
    basis: [{ documentId: secondDocumentId, revisionId: selected.adopted!.id }] });
  assert.equal(badOriginal.status === "rejected" ? badOriginal.code : null, "BASIS_UNAVAILABLE");
  f.uow.state.documentRevisions[selected.adopted!.id]!.contentHash = originalHash;
  const fixedRevision = f.uow.state.documentRevisions[selected.adopted!.id]!;
  f.uow.state.documentRevisions[selected.adopted!.id] = { ...fixedRevision, body: null,
    payloadRef: "00000000-0000-4000-8000-000000009999" };
  const missingBlob = await f.service.execute(principal, { type: "task.update", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: current.task.version, title: current.task.title, content: current.task.content,
    acceptance: current.task.acceptance, owner: current.task.owner, reason: "Missing registered original must fail",
    basis: [{ documentId: secondDocumentId, revisionId: selected.adopted!.id }] });
  assert.equal(missingBlob.status === "rejected" ? missingBlob.code : null, "BASIS_UNAVAILABLE");
  f.uow.state.documentRevisions[selected.adopted!.id] = fixedRevision;
  const changed = await f.service.execute(principal, { type: "task.update", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: current.task.version, title: current.task.title, content: current.task.content,
    acceptance: current.task.acceptance, owner: current.task.owner, reason: "Use only the reviewed source",
    basis: [{ documentId: secondDocumentId, revisionId: selected.adopted!.id }] });
  assert.equal(changed.status, "applied", JSON.stringify(changed));
  const next = await f.service.getTask(principal, projectId, taskA);
  assert.deepEqual(next.basis?.members.map(item => item.documentId), [next.task.contentDocumentId, secondDocumentId]);
  assert.deepEqual(old.basis.members.map(item => item.documentId), [old.task.contentDocumentId, documentId, secondDocumentId]);
  assert.equal(next.task.contentRevisionId, old.task.contentRevisionId);
});

test("Task creation owns a primary Document and pins each changed body to an immutable revision", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  const created = await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(),
    taskId: taskA, title: "Implement", content: "First plan", acceptance: "Checks pass", owner: ownerRoleId, kind: "implementation" });
  assert.equal(created.status, "applied");
  const initial = await f.service.getTask(principal, projectId, taskA);
  assert.equal(initial.task.state, "todo");
  assert.equal(initial.task.content, "First plan");
  assert.equal(initial.task.kind, "implementation");
  const document = await f.service.getDocument(principal, projectId, initial.task.contentDocumentId);
  assert.equal(document.document.kind, "task");
  assert.equal(document.document.status, "draft");
  assert.equal(document.current.id, initial.revision.contentRevisionId);
  const blocked = await f.service.execute(principal, { type: "document.revise", projectId, operationId: f.operation(),
    documentId: document.document.id, expectedVersion: 1, body: "Bypass", reason: "Attempt" });
  assert.equal(blocked.status === "rejected" ? blocked.code : null, "TASK_CONTENT_OWNED");
  const changed = await f.service.execute(principal, { type: "task.update", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 1, title: "Implement", content: "Second plan", acceptance: "Checks pass",
    owner: ownerRoleId, reason: "Scope clarified" });
  assert.equal(changed.status, "applied");
  const next = await f.service.getTask(principal, projectId, taskA);
  assert.equal(next.task.content, "Second plan");
  assert.notEqual(next.revision.contentRevisionId, initial.revision.contentRevisionId);
  const updatedPrimary = await f.service.getDocument(principal, projectId, next.task.contentDocumentId);
  const primaryEvent = f.uow.state.outbox.find(event => event.operationId === changed.operationId &&
    event.kind === "document" && event.entityId === next.task.contentDocumentId);
  assert.equal(updatedPrimary.document.version, 2);
  assert.equal(primaryEvent?.version, updatedPrimary.document.version);
  assert.equal((await f.service.getTaskRevision(principal, projectId, taskA, initial.revision.id)).revision.content, "First plan");
  assert.equal((await f.service.getDocumentRevision(principal, projectId, document.document.id,
    initial.revision.contentRevisionId)).body, "First plan");
  const started = await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 2, reason: "Approved execution" });
  assert.equal(started.status, "applied");
  const active = await f.service.getTask(principal, projectId, taskA);
  assert.equal(active.task.state, "in_progress");
  assert.deepEqual(active.basis?.members, [{ documentId: active.task.contentDocumentId, revisionId: active.task.contentRevisionId }]);
  assert.equal((await f.service.getDocument(principal, projectId, active.task.contentDocumentId)).document.status, "published");
  const unauthorized: Principal = { ...principal, permissions: ["task", "document", "session"], decisions: false };
  await assert.rejects(f.service.execute(unauthorized, { type: "task.start", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 3, reason: "No review authority" }), error =>
    error instanceof DomainError && error.code === "FORBIDDEN");
  const premature = await f.service.execute(principal, { type: "task.update", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 3, title: "Implement", content: "Third plan", acceptance: "Checks pass",
    owner: ownerRoleId, reason: "New work" });
  assert.equal(premature.status === "rejected" ? premature.code : null, "REOPEN_REQUIRED");
});

test("`used` names every condition; one left unchecked for after the merge is recorded, but the Task closes only on a use that checked them all", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(),
    taskId: taskA, title: "Validate", content: "Check current behavior", acceptance: "1. 页面能打开\n2. 已合并", owner: ownerRoleId });
  await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 1, reason: "Start" });
  const delivery = await f.service.execute(principal, { type: "delivery.record", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 2, artifactRef: "repo/check", artifactRevision: "abc123",
    contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "Fixture passed", reason: "Ready for acceptance" });
  const deliveryId = delivery.status === "applied" ? delivery.revisionId! : "";
  const reviewer: Principal = { actorId: "independent-reviewer", projectIds: [projectId], permissions: ["task", "document", "session"] };
  type Row = { number: number; result: "passed" | "failed" | "notChecked"; reason?: string };
  const observe = (result: "used" | "notUsed", conditionResults?: Row[]) =>
    f.service.execute(reviewer, { type: "observation.record", projectId, operationId: f.operation(), taskId: taskA, deliveryId,
      observer: reviewer.actorId, observerKind: "agent", result, evidence: "Opened it", reason: "Checked",
      ...(conditionResults ? { conditionResults } : {}) });
  const close = () => f.service.execute(principal, { type: "task.close", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 3,
    deliveryId, acceptanceResult: "met", acceptanceEvidence: "Checked", reason: "Close" });
  const code = (outcome: Awaited<ReturnType<typeof observe>>) => outcome.status === "rejected" ? outcome.code : outcome.status;

  // No list: the pass would say nothing about which conditions were looked at.
  assert.equal(code(await observe("used")), "CONDITION_RESULTS_REQUIRED");
  // A failed condition under an overall pass contradicts itself.
  const contradiction = await observe("used", [{ number: 1, result: "passed" }, { number: 2, result: "failed", reason: "没合并" }]);
  assert.equal(code(contradiction), "CONDITION_RESULT_CONTRADICTS");
  assert.match(contradiction.status === "rejected" ? contradiction.message : "", /第 2 条/);
  assert.equal(f.uow.state.observations.length, 0, "nothing was recorded");
  // The candidate passes and the merge cannot be checked yet: the use is recorded (the merge gate merges on it), the Task does not close.
  assert.equal(code(await observe("used", [{ number: 1, result: "passed" }, { number: 2, result: "notChecked" }])), "applied");
  const early = await close();
  assert.equal(code(early), "TASK_CONDITIONS_UNCHECKED");
  assert.match(early.status === "rejected" ? early.message : "", /第 2 条还没核.*再记一次 used/);
  // After the merge the acceptor checks the rest on the same Delivery: every condition passed, and the Task closes.
  assert.equal(code(await observe("used", [{ number: 1, result: "passed" }, { number: 2, result: "passed" }])), "applied");
  assert.equal(code(await close()), "applied");
});

test("a person's own acceptance closes the Task whatever its checklist shows", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: taskA, title: "Validate",
    content: "Check", acceptance: "1. 能打开\n2. 数字对", owner: ownerRoleId, acceptanceTarget: "human", consumer: "real-user" });
  await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 1, reason: "Start" });
  const delivery = await f.service.execute(principal, { type: "delivery.record", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 2,
    artifactRef: "repo/check", artifactRevision: "abc123", contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "ok", reason: "Ready" });
  const deliveryId = delivery.status === "applied" ? delivery.revisionId! : "";
  // The workbench sends every condition, untouched ones as 这次没核: the person chose 用过 and that is their acceptance.
  const human: Principal = { actorId: "real-user", projectIds: [projectId], permissions: ["task", "document", "session"], identityKind: "human" };
  const used = await f.service.execute(human, { type: "observation.record", projectId, operationId: f.operation(), taskId: taskA, deliveryId,
    observer: "real-user", observerKind: "human", result: "used", evidence: "用过了", reason: "本人验收",
    conditionResults: [{ number: 1, result: "notChecked" }, { number: 2, result: "notChecked" }] });
  assert.equal(used.status, "applied", JSON.stringify(used));
  const closed = await f.service.execute(principal, { type: "task.close", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 3,
    deliveryId, acceptanceResult: "met", acceptanceEvidence: "本人用过", reason: "Close" });
  assert.equal(closed.status, "applied", JSON.stringify(closed));
});

test("on a Task without an acceptance mode, the owner's own record closes it whatever the form's user-kind field said", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: taskA, title: "Validate",
    content: "Check", acceptance: "1. 能打开\n2. 数字对", owner: ownerRoleId });
  await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 1, reason: "Start" });
  const delivery = await f.service.execute(principal, { type: "delivery.record", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 2,
    artifactRef: "repo/check", artifactRevision: "abc123", contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "ok", reason: "Ready" });
  const deliveryId = delivery.status === "applied" ? delivery.revisionId! : "";
  // A Task from before acceptance modes: use is required, nobody in particular is named.
  f.uow.state.proposals = f.uow.state.proposals.map(item => item.taskId === taskA ? { ...item, acceptanceMode: null, useRequired: true, consumer: null } : item) as typeof f.uow.state.proposals;
  type Row = { number: number; result: "passed" | "failed" | "notChecked"; reason?: string };
  const record = (as: Principal, kind: "human" | "agent", conditionResults: Row[]) => f.service.execute(as, { type: "observation.record", projectId,
    operationId: f.operation(), taskId: taskA, deliveryId, observer: as.actorId, observerKind: kind, result: "used", evidence: "Opened it", reason: "Checked", conditionResults });
  const close = (version: number) => f.service.execute(principal, { type: "task.close", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: version,
    deliveryId, acceptanceResult: "met", acceptanceEvidence: "本人用过", reason: "Close" });
  const code = (outcome: Awaited<ReturnType<typeof close>>) => outcome.status === "rejected" ? outcome.code : outcome.status;
  // An agent cannot pass for a person: one with decision rights recording "human use" is still held to its checklist.
  assert.equal(code(await record(principal, "human", [{ number: 1, result: "passed" }, { number: 2, result: "failed", reason: "没合并" }])), "CONDITION_RESULT_CONTRADICTS");
  assert.equal(code(await record(principal, "human", [{ number: 1, result: "passed" }, { number: 2, result: "notChecked" }])), "applied");
  assert.equal(f.uow.state.observations.at(-1)?.conditionReview?.recordedBy, "agent");
  assert.equal(code(await close(3)), "TASK_CONDITIONS_UNCHECKED", "a decision-holding agent's \"human\" use does not close it");
  // The older form starts on 智能体使用 with every condition 这次没核; the owner just picks 用过.
  const owner: Principal = { actorId: "real-user", projectIds: [projectId], permissions: ["task", "document", "session"], identityKind: "human", decisions: true };
  const used = await f.service.execute(owner, { type: "observation.record", projectId, operationId: f.operation(), taskId: taskA, deliveryId,
    observer: "real-user", observerKind: "agent", result: "used", evidence: "用过了", reason: "本人验收",
    conditionResults: [{ number: 1, result: "notChecked" }, { number: 2, result: "notChecked" }] });
  assert.equal(used.status, "applied", JSON.stringify(used));
  assert.equal(f.uow.state.observations.at(-1)?.conditionReview?.recordedBy, "human");
  const closed = await close(3);
  assert.equal(closed.status, "applied", JSON.stringify(closed));
});

test("reopen invalidates an earlier delivery before the same Task can close again", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(),
    taskId: taskA, title: "Validate", content: "Check current behavior", acceptance: "Fixture passes", owner: ownerRoleId });
  await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(), taskId: taskA,
    expectedVersion: 1, reason: "Start" });
  const delivery = await f.service.execute(principal, { type: "delivery.record", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 2, artifactRef: "repo/check", artifactRevision: "abc123",
    contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "Fixture passed", reason: "Ready for acceptance" });
  assert.equal(delivery.status, "applied");
  const reviewer: Principal = { actorId: "independent-reviewer", projectIds: [projectId], permissions: ["task", "document", "session"] };
  const use = await f.service.execute(reviewer, { type: "observation.record", projectId, operationId: f.operation(),
    taskId: taskA, deliveryId: delivery.status === "applied" ? delivery.revisionId! : "", observer: reviewer.actorId,
    observerKind: "agent", result: "used", evidence: "Reviewed current fixture", reason: "Independent use", conditionResults: allPassed });
  assert.equal(use.status, "applied");
  const firstClose = await f.service.execute(principal, { type: "task.close", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 3, deliveryId: delivery.status === "applied" ? delivery.revisionId! : "",
    acceptanceResult: "met", acceptanceEvidence: "Criterion checked", reason: "Accepted" });
  assert.equal(firstClose.status, "applied");
  const reopened = await f.service.execute(principal, { type: "task.reopen", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 4, reason: "New requirement" });
  assert.equal(reopened.status, "applied");
  const before = await f.service.getTask(principal, projectId, taskA);
  assert.equal(before.task.state, "todo");
  assert.ok(before.basis, "reopen keeps fixed sources for the next explicit start");
  await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(), taskId: taskA,
    expectedVersion: 5, reason: "Restart" });
  const oldDeliveryId = f.uow.state.deliveries[0]!.id;
  const stale = await f.service.execute(principal, { type: "task.close", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 6, deliveryId: oldDeliveryId,
    acceptanceResult: "met", acceptanceEvidence: "Old evidence", reason: "Attempt" });
  assert.equal(stale.status === "rejected" ? stale.code : null, "STALE_DELIVERY");
});

test("an older signed Run intent can seal its original file reference", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const detail = await f.service.getTask(principal, projectId, taskA);
  const runId = "00000000-0000-4000-8000-000000009001";
  f.uow.runtimeRun = { id: runId, projectId, taskId: taskA, taskRevisionId: detail.revision.id,
    state: "completed", version: 3 } as RuntimeRunRecord;
  f.uow.signedRunSubmitter = "prior-worker";
  const ref = "file:///tmp/older-report.md";
  const result = await f.service.execute(principal, { type: "delivery.record", projectId,
    operationId: f.operation(), taskId: taskA, runId, expectedVersion: detail.task.version,
    artifactRef: ref, artifactRevision: "older-commit", contentHash: "a".repeat(64),
    technicalResult: "passed", technicalEvidence: "Original signed evidence", reason: "Seal prior intent" });
  assert.equal(result.status, "applied", JSON.stringify(result));
  assert.equal(f.uow.state.deliveries.at(-1)?.artifactRef, ref);
  assert.equal(f.uow.state.deliveries.at(-1)?.submittedByActorId, "prior-worker");
});

test("a completed Run with no signed submission is recorded by its fixed recipient in person, nobody else", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const detail = await f.service.getTask(principal, projectId, taskA);
  assert.equal(detail.proposal?.acceptanceMode, "independent_agent", "the origin check applies to this Task");
  const runId = "00000000-0000-4000-8000-000000009003";
  const run = { id: runId, projectId, taskId: taskA, taskRevisionId: detail.revision.id,
    sessionId: "00000000-0000-4000-8000-000000009004", state: "completed", version: 3 } as RuntimeRunRecord;
  f.uow.runtimeRun = run;
  const recipient: Principal = { actorId: "recipient", projectIds: [projectId], permissions: ["task", "document", "session"] };
  const record = (actor: Principal) => f.service.execute(actor, { type: "delivery.record", projectId,
    operationId: f.operation(), taskId: taskA, runId, expectedVersion: detail.task.version,
    artifactRef: "repo/result", artifactRevision: "r1", contentHash: "a".repeat(64),
    technicalResult: "passed", technicalEvidence: "Checks of the completed Run", reason: "Record the missing Delivery" });
  const code = (result: Awaited<ReturnType<typeof record>>) => result.status === "rejected" ? result.code : result.status;
  const facts = { fixedRecipient: "recipient", submissionState: null, managed: false, deliveryId: null, endedAt: null };
  // No facts port: nothing is loosened.
  assert.equal(code(await record(recipient)), "DELIVERY_ORIGIN_UNVERIFIED");
  f.uow.runDeliveryFacts = facts;
  assert.equal(code(await record(principal)), "DELIVERY_ORIGIN_UNVERIFIED", "a reviewer is not the recipient");
  for (const changed of [{ ...facts, submissionState: "blocked" }, { ...facts, submissionState: "rejected" }, { ...facts, managed: true }]) {
    f.uow.runDeliveryFacts = changed;
    assert.equal(code(await record(recipient)), "DELIVERY_ORIGIN_UNVERIFIED", JSON.stringify(changed));
  }
  f.uow.runDeliveryFacts = facts;
  f.uow.runtimeRun = { ...run, stopRequestedAt: "2030-01-01T00:00:00.000Z" };
  assert.equal(code(await record(recipient)), "DELIVERY_ORIGIN_UNVERIFIED", "a stopped Run takes no Delivery this way");
  f.uow.runtimeRun = { ...run, evaluationBinding: { evaluationId: "e", revisionId: "r", caseId: "c", conditionId: "k",
    sourceTaskRevisionId: run.taskRevisionId, actualTaskRevisionId: run.taskRevisionId, attemptId: "a" } };
  const evaluation = await record(recipient);
  assert.equal(code(evaluation), "DELIVERY_EVALUATION_RUN_UNSIGNED", "an evaluation attempt's Run is not recorded afterwards");
  assert.match(evaluation.status === "rejected" ? evaluation.message : "", /评价尝试/);
  f.uow.runtimeRun = run;
  f.uow.runDeliveryFacts = { ...facts, deliveryId: "00000000-0000-4000-8000-000000009005" };
  const again = await record(recipient);
  assert.equal(code(again), "DELIVERY_RUN_ALREADY_RECORDED", "a Run that already has a Delivery is not recorded again this way");
  assert.match(again.status === "rejected" ? again.message ?? "" : "", /00000000-0000-4000-8000-000000009005/);
  f.uow.runDeliveryFacts = facts;
  assert.equal(f.uow.state.deliveries.length, 0);
  const recorded = await record(recipient);
  assert.equal(recorded.status, "applied", JSON.stringify(recorded));
  assert.equal(f.uow.state.deliveries.at(-1)?.submittedByActorId, "recipient");
  assert.equal(f.uow.state.deliveries.at(-1)?.runId, runId);
  assert.equal(f.uow.state.deliveries.at(-1)?.sourceRunVersion, 3);
  assert.equal(f.uow.state.deliveries.at(-1)?.recordedAfterRun, true, "a reader can tell it from a sealed Delivery");
});

test("an older signed Document intent still checks project and exact saved hash", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const detail = await f.service.getTask(principal, projectId, taskA);
  const revisionId = (await f.service.getDocument(principal, projectId, documentId)).current.id;
  const runId = "00000000-0000-4000-8000-000000009002";
  f.uow.runtimeRun = { id: runId, projectId, taskId: taskA, taskRevisionId: detail.revision.id,
    state: "completed", version: 3 } as RuntimeRunRecord;
  f.uow.signedRunSubmitter = "prior-worker";
  const base = { type: "delivery.record" as const, projectId, taskId: taskA, runId,
    expectedVersion: detail.task.version, artifactRevision: revisionId,
    technicalResult: "passed" as const, technicalEvidence: "Older signed report", reason: "Seal" };
  const wrongProject = await f.service.execute(principal, { ...base, operationId: f.operation(),
    artifactRef: `#/p/99999999-9999-4999-8999-999999999999/documents/${documentId}?revision=${revisionId}`,
    contentHash: createHash("sha256").update("r1").digest("hex") });
  assert.equal(wrongProject.status === "rejected" ? wrongProject.code : null, "ARTIFACT_PROJECT_MISMATCH");
  const ref = `document:${documentId}@${revisionId}`;
  const wrongHash = await f.service.execute(principal, { ...base, operationId: f.operation(),
    artifactRef: ref, contentHash: "a".repeat(64) });
  assert.equal(wrongHash.status === "rejected" ? wrongHash.code : null, "ARTIFACT_HASH_MISMATCH");
  assert.equal(f.uow.state.deliveries.length, 0);
  const valid = await f.service.execute(principal, { ...base, operationId: f.operation(),
    artifactRef: ref, contentHash: createHash("sha256").update("r1").digest("hex") });
  assert.equal(valid.status, "applied", JSON.stringify(valid));
  assert.equal(f.uow.state.deliveries.at(-1)?.artifactRef, ref);
});

test("new Task defaults to independent use; a registrar cannot make the submitter an independent consumer", async () => {
  const f = fixture();
  const executor: Principal = {actorId:"executor",projectIds:[projectId],permissions:["task","document","session"]};
  const reviewer: Principal = {actorId:"reviewer",projectIds:[projectId],permissions:["task","document","session","management"],decisions:true};
  await f.service.execute(principal,{type:"project.create",projectId,operationId:f.operation(),title:"Project"});
  const create={type:"task.create" as const,projectId,operationId:f.operation(),taskId:taskA,
    title:"Independent Task",content:"Deliver evidence",acceptance:"Different actor uses result",owner:ownerRoleId};
  const first=await f.service.execute(principal,create);
  assert.equal(first.status,"applied");
  assert.deepEqual(await f.service.execute(principal,create),first,"same legacy-shaped command replays by original operation ID");
  const detail=await f.service.getTask(principal,projectId,taskA);
  assert.equal(detail.proposal?.acceptanceMode,"independent_agent");
  assert.equal(detail.proposal?.useRequired,true);
  await f.service.execute(principal,{type:"task.start",projectId,operationId:f.operation(),taskId:taskA,expectedVersion:1,reason:"Start"});
  const saved=await f.service.execute(principal,{type:"delivery.record",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:2,artifactRef:"repo/result",artifactRevision:"r1",contentHash:"a".repeat(64),
    technicalResult:"passed",technicalEvidence:"Checks passed",reason:"Registered by Lead"});
  assert.equal(saved.status,"applied");
  const deliveryId=saved.status==="applied"?saved.revisionId!:"";
  const use=(actor:Principal,kind:"agent"|"human",result:"used"|"failed"="used")=>f.service.execute(actor,{
    type:"observation.record",projectId,operationId:f.operation(),taskId:taskA,deliveryId,
    observer:actor.actorId,observerKind:kind,result,evidence:"Read current artifact",reason:"Checked",...(result==="used"?{conditionResults:allPassed}:{})});
  // A Run delivery without its signed submitter cannot claim independent acceptance.
  f.uow.state.deliveries[0]={...f.uow.state.deliveries[0]!,submittedByActorId:null};
  const unproven=await use(reviewer,"agent");
  assert.equal(unproven.status==="rejected"?unproven.code:null,"SELF_ACCEPTANCE");
  // The trusted sealer binds the actual submitter, distinct from the Lead who registered the Delivery.
  f.uow.state.deliveries[0]={...f.uow.state.deliveries[0]!,submittedByActorId:executor.actorId};
  const self=await use(executor,"agent");
  assert.equal(self.status==="rejected"?self.code:null,"SELF_ACCEPTANCE");
  const fakeHuman=await use(reviewer,"human");
  assert.equal(fakeHuman.status==="rejected"?fakeHuman.code:null,"INDEPENDENT_OBSERVER_REQUIRED");
  assert.equal((await use(reviewer,"agent")).status,"applied");
  const later=await f.service.execute(principal,{type:"delivery.record",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:3,artifactRef:"repo/result",artifactRevision:"r2",contentHash:"b".repeat(64),
    technicalResult:"passed",technicalEvidence:"New checks passed",reason:"New current Delivery"});
  assert.equal(later.status,"applied");
  const laterId=later.status==="applied"?later.revisionId!:"";
  const stale=await f.service.execute(principal,{type:"task.close",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:4,deliveryId,acceptanceResult:"met",acceptanceEvidence:"Old use",reason:"Close"});
  assert.equal(stale.status==="rejected"?stale.code:null,"STALE_DELIVERY");
  const noNewUse=await f.service.execute(principal,{type:"task.close",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:4,deliveryId:laterId,acceptanceResult:"met",acceptanceEvidence:"Old use",reason:"Close"});
  assert.equal(noNewUse.status==="rejected"?noNewUse.code:null,"USE_NOT_OBSERVED");
  f.uow.state.deliveries[1]={...f.uow.state.deliveries[1]!,submittedByActorId:executor.actorId};
  assert.equal((await f.service.execute(reviewer,{type:"observation.record",projectId,operationId:f.operation(),taskId:taskA,
    deliveryId:laterId,observer:reviewer.actorId,observerKind:"agent",result:"used",evidence:"Used r2",reason:"Current review",conditionResults:allPassed})).status,"applied");
  const closed=await f.service.execute(principal,{type:"task.close",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:4,deliveryId:laterId,acceptanceResult:"met",acceptanceEvidence:"Independent review passed",reason:"Close"});
  assert.equal(closed.status,"applied");
});

test("closure uses the latest persisted observation and enforces the declared consumer only after that", async () => {
  const f=fixture();
  const reviewer:Principal={actorId:"reviewer",projectIds:[projectId],permissions:["task","document","session"],identityKind:"agent"};
  const unauthorizedObserver:Principal={...reviewer,actorId:"another-reviewer"};
  await f.service.execute(principal,{type:"project.create",projectId,operationId:f.operation(),title:"Project"});
  assert.equal((await f.service.execute(principal,{type:"task.create",projectId,operationId:f.operation(),taskId:taskA,
    title:"Independent Task",content:"Deliver evidence",acceptance:"Different actor uses result",owner:ownerRoleId,
    consumer:reviewer.actorId,acceptanceTarget:"named_agent"})).status,"applied");
  assert.equal((await f.service.execute(principal,{type:"task.start",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:1,reason:"Start"})).status,"applied");
  const delivered=await f.service.execute(principal,{type:"delivery.record",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:2,artifactRef:"repo/result",artifactRevision:"r1",contentHash:"a".repeat(64),
    technicalResult:"passed",technicalEvidence:"Checks passed",reason:"Registered by Lead"});
  assert.equal(delivered.status,"applied");
  const deliveryId=delivered.status==="applied"?delivered.revisionId!:"";
  const recordUse=()=>f.service.execute(reviewer,{
    type:"observation.record",projectId,operationId:f.operation(),taskId:taskA,deliveryId,
    observer:reviewer.actorId,observerKind:"agent",result:"used",evidence:"Read current artifact",reason:"Checked",conditionResults:allPassed});
  assert.equal((await recordUse()).status,"applied");
  f.uow.state.observations.at(-1)!.createdAt="2026-10-20T00:02:00.000Z";
  const rejected=await f.service.execute(unauthorizedObserver,{type:"observation.record",projectId,operationId:f.operation(),taskId:taskA,
    deliveryId,observer:"another-reviewer",observerKind:"agent",result:"failed",evidence:"Rejected counterexample",reason:"Only the declared consumer may observe"});
  assert.equal(rejected.status==="rejected"?rejected.code:null,"CONSUMER_MISMATCH");
  assert.equal(f.uow.state.observations.length,1);
  // Persist a later observation from the declared consumer, with an earlier timestamp to model a service clock rollback.
  f.uow.state.observations.push({projectId,id:"00000000-0000-4000-8000-000000009901",taskId:taskA,deliveryId,
    observer:reviewer.actorId,observerKind:"agent",result:"failed",evidence:"Later review failed",reason:"Found a defect",
    actorId:reviewer.actorId,createdAt:"2026-10-20T00:01:00.000Z"});
  const close=()=>f.service.execute(principal,{type:"task.close",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:3,deliveryId,acceptanceResult:"met",acceptanceEvidence:"Independent review passed",reason:"Close"});
  const blocked=await close();
  assert.equal(blocked.status==="rejected"?blocked.code:null,"USE_NOT_OBSERVED");
  // A newer persisted observation by the declared consumer again makes closure valid even when its time is earlier.
  assert.equal((await recordUse()).status,"applied");
  assert.equal(f.uow.state.observations.at(-1)!.createdAt,"2026-10-20T00:00:00.000Z");
  // Directly persist a historical observation from a Task that predates its acceptance policy; this did not pass through observation.record.
  f.uow.state.observations.push({projectId,id:"00000000-0000-4000-8000-000000009902",taskId:taskA,deliveryId,
    observer:"legacy-observer",observerKind:"agent",result:"failed",evidence:"Historical review failed",reason:"Retained historical evidence",
    actorId:"legacy-observer",createdAt:"2026-10-19T00:00:00.000Z"});
  const historicalBlocked=await close();
  assert.equal(historicalBlocked.status==="rejected"?historicalBlocked.code:null,"USE_NOT_OBSERVED");
  assert.equal((await recordUse()).status,"applied");
  assert.equal((await close()).status,"applied");
});

test("human-required use needs the configured human principal; a reviewer can close after genuine use", async () => {
  const f=fixture();
  await f.service.execute(principal,{type:"project.create",projectId,operationId:f.operation(),title:"Project"});
  const created=await f.service.execute(principal,{type:"task.create",projectId,operationId:f.operation(),taskId:taskA,
    title:"Human check",content:"Deliver",acceptance:"User confirms",owner:ownerRoleId,
    acceptanceTarget:"human",consumer:"real-user"});
  assert.equal(created.status,"applied");
  await f.service.execute(principal,{type:"task.start",projectId,operationId:f.operation(),taskId:taskA,expectedVersion:1,reason:"Start"});
  const saved=await f.service.execute(principal,{type:"delivery.record",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:2,artifactRef:"repo/result",artifactRevision:"r1",contentHash:"b".repeat(64),
    technicalResult:"passed",technicalEvidence:"Checks passed",reason:"Ready"});
  const deliveryId=saved.status==="applied"?saved.revisionId!:"";
  const observation=(actor:Principal)=>f.service.execute(actor,{type:"observation.record",projectId,operationId:f.operation(),
    taskId:taskA,deliveryId,observer:"real-user",observerKind:"human",result:"used",evidence:"Used result",reason:"Confirmed",conditionResults:allPassed});
  const fake=await observation({...principal,actorId:"real-user"});
  assert.equal(fake.status==="rejected"?fake.code:null,"TRUSTED_HUMAN_REQUIRED");
  const premature=await f.service.execute(principal,{type:"task.close",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:3,deliveryId,acceptanceResult:"met",acceptanceEvidence:"Claimed",reason:"Close"});
  assert.equal(premature.status==="rejected"?premature.code:null,"USE_NOT_OBSERVED");
  const human:Principal={actorId:"real-user",projectIds:[projectId],permissions:["task","document","session"],identityKind:"human"};
  assert.equal((await observation(human)).status,"applied");
  const closed=await f.service.execute(principal,{type:"task.close",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:3,deliveryId,acceptanceResult:"met",acceptanceEvidence:"Human use recorded",reason:"Close"});
  assert.equal(closed.status,"applied");
});

test("an agent reviewer cannot downgrade human acceptance or replace its consumer", async () => {
  const f=fixture();
  await f.service.execute(principal,{type:"project.create",projectId,operationId:f.operation(),title:"Project"});
  const created=await f.service.execute(principal,{type:"task.create",projectId,operationId:f.operation(),taskId:taskA,
    title:"Human check",content:"Deliver",acceptance:"User confirms",owner:ownerRoleId,
    acceptanceTarget:"human",consumer:"real-user"});
  assert.equal(created.status,"applied");
  const update=(changes: {acceptanceTarget?: null; consumer?: string}) => f.service.execute(principal,{
    type:"task.update",projectId,operationId:f.operation(),taskId:taskA,expectedVersion:1,
    title:"Human check",content:"Deliver",acceptance:"User confirms",owner:ownerRoleId,
    reason:"Change acceptance",...changes});
  const downgraded=await update({acceptanceTarget:null});
  assert.equal(downgraded.status==="rejected"?downgraded.code:null,"TRUSTED_HUMAN_REQUIRED");
  const replaced=await update({consumer:"another-user"});
  assert.equal(replaced.status==="rejected"?replaced.code:null,"TRUSTED_HUMAN_REQUIRED");
  assert.equal((await f.service.getTask(principal,projectId,taskA)).proposal?.consumer,"real-user");
  const human:Principal={actorId:"real-user",projectIds:[projectId],permissions:["task","document","session","management"],decisions:true,identityKind:"human"};
  const released=await f.service.execute(human,{type:"task.update",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:1,title:"Human check",content:"Deliver",acceptance:"User confirms",owner:ownerRoleId,
    acceptanceTarget:null,consumer:null,reason:"Human chose independent Agent review"});
  assert.equal(released.status,"applied");
  const policy=(await f.service.getTask(principal,projectId,taskA)).proposal;
  assert.equal(policy?.acceptanceMode,"independent_agent");
  assert.equal(policy?.consumer,"");
});

test("acceptance policy is part of the fixed Task input at each revision", async () => {
  const f=fixture();
  await f.service.execute(principal,{type:"project.create",projectId,operationId:f.operation(),title:"Project"});
  await f.service.execute(principal,{type:"task.create",projectId,operationId:f.operation(),taskId:taskA,
    title:"Review output",content:"Deliver",acceptance:"Use result",owner:ownerRoleId});
  await f.service.execute(principal,{type:"task.start",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:1,reason:"Start"});
  const first=(await f.service.getTask(principal,projectId,taskA)).revision.id;
  const original=await f.uow.read(projectId,reader=>taskInputSignature(reader,f.uow.state.tasks[taskA]!,first));
  assert.deepEqual(original.acceptancePolicy,{mode:"independent_agent",consumer:"",useRequired:true});
  await f.service.execute(principal,{type:"task.reopen",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:2,reason:"Change acceptance"});
  const changed=await f.service.execute(principal,{type:"task.update",projectId,operationId:f.operation(),taskId:taskA,
    expectedVersion:3,title:"Review output",content:"Deliver",acceptance:"Use result",owner:ownerRoleId,
    acceptanceTarget:"human",consumer:"real-user",reason:"Human acceptance now required"});
  assert.equal(changed.status,"applied");
  const current=await f.uow.read(projectId,reader=>taskInputSignature(reader,f.uow.state.tasks[taskA]!));
  assert.deepEqual(current.acceptancePolicy,{mode:"human_required",consumer:"real-user",useRequired:true});
  assert.notDeepEqual(current,original);
  const historical=await f.uow.read(projectId,reader=>taskInputSignature(reader,f.uow.state.tasks[taskA]!,first));
  assert.deepEqual(historical,original,"the old revision keeps its original acceptance contract");
});

test("a settled cognition decision closes only its current Task revision; waiting needs a real handoff", async () => {
  const prepare = async () => {
    const f = fixture();
    await f.service.execute(principal, {type:"project.create",projectId,operationId:f.operation(),title:"Project"});
    await f.service.execute(principal, {type:"task.create",projectId,operationId:f.operation(),taskId:taskA,
      title:"Review event",content:"Read fixed source",acceptance:"Record grounded choice",owner:ownerRoleId});
    // Historical cognition Tasks retain their signed Decision path rather than acquiring a new use contract.
    f.uow.state.proposals[0] = {...f.uow.state.proposals[0]!,acceptanceMode:null,useRequired:false};
    await f.service.execute(principal, {type:"task.start",projectId,operationId:f.operation(),taskId:taskA,
      expectedVersion:1,reason:"Start review"});
    const task=(await f.service.getTask(principal,projectId,taskA)).task;
    const decisionId=f.operation(),sourceInboxId=f.operation(),sourceEventId=f.operation(),loopId=f.operation();
    f.uow.state.cognitiveClosureFact={projectId,decisionId,actorId:"signed-cognition",kind:"no_action",
      taskId:taskA,taskRevisionId:task.currentRevisionId,runId:f.operation(),runState:"completed",dispatchId:f.operation(),
      loopId,sourceInboxId,sourceEventId,sourceTaskId:null,sourceTaskIsCognition:false,outcome:"no_action",purpose:"cognition",
      recipientRoleId:"cognition",cognitiveRoleId:"cognition",loopState:"active",decidedAtUtc:"2026-10-23T00:00:00.000Z"};
    const close=(extra:Record<string,unknown>={})=>f.service.execute(principal,{type:"task.close",projectId,
      operationId:f.operation(),taskId:taskA,expectedVersion:task.version,decisionId,acceptanceResult:"met",
      acceptanceEvidence:"Reviewed fixed source and signed no further action",reason:"Acceptance reviewed",...extra} as never);
    return {f,task,decisionId,sourceInboxId,sourceEventId,loopId,close};
  };
  const simple=await prepare();
  assert.equal((await simple.close({deliveryId:simple.f.operation()})).status,"rejected");
  assert.equal((await simple.close({waitingInboxId:simple.f.operation()})).status,"rejected");
  const closed=await simple.close();
  assert.equal(closed.status,"applied");
  assert.equal(simple.f.uow.state.closures[0]?.decisionId,simple.decisionId);
  assert.equal(simple.f.uow.state.closures[0]?.deliveryId,null);
  assert.equal((await simple.f.service.getTask(principal,projectId,taskA)).task.state,"done");

  const waiting=await prepare();
  const sourceTaskId=taskB,waitingInboxId=waiting.f.operation();
  waiting.f.uow.state.cognitiveClosureFact={...waiting.f.uow.state.cognitiveClosureFact!,kind:"waiting",outcome:"waiting",sourceTaskId};
  const without=await waiting.close();
  assert.equal(without.status==="rejected"?without.code:null,"WAITING_HANDOFF_REQUIRED");
  waiting.f.uow.state.tasks[sourceTaskId]={...waiting.task,id:sourceTaskId};
  waiting.f.uow.state.cognitiveClosureFact={...waiting.f.uow.state.cognitiveClosureFact!,sourceTaskIsCognition:true};
  assert.equal((await waiting.close({waitingInboxId})).status,"rejected");
  waiting.f.uow.state.cognitiveClosureFact={...waiting.f.uow.state.cognitiveClosureFact!,sourceTaskIsCognition:false};
  waiting.f.uow.state.waitingHandoffFact={projectId,inboxId:waitingInboxId,loopId:waiting.loopId,
    sourceEventId:waiting.sourceEventId,recipientRoleId:"cognition",disposition:"waiting",actorId:"signed-cognition"};
  const accepted=await waiting.close({waitingInboxId});
  assert.equal(accepted.status,"applied");
  assert.equal(waiting.f.uow.state.closures[0]?.sourceTaskId,sourceTaskId);
  assert.equal(waiting.f.uow.state.closures[0]?.waitingInboxId,waitingInboxId);

  const bootstrap=await prepare();
  const childDispatchId=bootstrap.f.operation();
  bootstrap.f.uow.state.cognitiveClosureFact={...bootstrap.f.uow.state.cognitiveClosureFact!,kind:"waiting",outcome:"waiting"};
  bootstrap.f.uow.state.childHandoffFact={projectId,dispatchId:childDispatchId,taskId:taskB,loopId:bootstrap.loopId,
    sourceEventId:bootstrap.sourceEventId,parentDispatchId:bootstrap.f.uow.state.cognitiveClosureFact!.dispatchId,
    recipientRoleId:"builder",cognitiveRoleId:"cognition",requestedBy:"signed-cognition",
    requestedAtUtc:"2026-10-22T23:59:59.000Z",sourceInboxId:bootstrap.f.operation()};
  assert.equal((await bootstrap.close()).status,"rejected");
  assert.equal((await bootstrap.close({waitingInboxId:bootstrap.f.operation(),handoffDispatchId:childDispatchId})).status,"rejected");
  assert.equal((await bootstrap.close({handoffDispatchId:bootstrap.f.operation()})).status,"rejected");
  bootstrap.f.uow.state.childHandoffFact={...bootstrap.f.uow.state.childHandoffFact,requestedAtUtc:"2026-10-23T00:00:01.000Z"};
  assert.equal((await bootstrap.close({handoffDispatchId:childDispatchId})).status,"rejected");
  bootstrap.f.uow.state.childHandoffFact={...bootstrap.f.uow.state.childHandoffFact,requestedAtUtc:"2026-10-22T23:59:59.000Z",requestedBy:"other-worker"};
  assert.equal((await bootstrap.close({handoffDispatchId:childDispatchId})).status,"rejected");
  bootstrap.f.uow.state.childHandoffFact={...bootstrap.f.uow.state.childHandoffFact,requestedBy:"signed-cognition",sourceEventId:bootstrap.f.operation()};
  assert.equal((await bootstrap.close({handoffDispatchId:childDispatchId})).status,"rejected");
  bootstrap.f.uow.state.childHandoffFact={...bootstrap.f.uow.state.childHandoffFact,sourceEventId:bootstrap.sourceEventId,parentDispatchId:bootstrap.f.operation()};
  assert.equal((await bootstrap.close({handoffDispatchId:childDispatchId})).status,"rejected");
  bootstrap.f.uow.state.childHandoffFact={...bootstrap.f.uow.state.childHandoffFact,parentDispatchId:bootstrap.f.uow.state.cognitiveClosureFact!.dispatchId,recipientRoleId:"cognition"};
  assert.equal((await bootstrap.close({handoffDispatchId:childDispatchId})).status,"rejected");
  bootstrap.f.uow.state.childHandoffFact={...bootstrap.f.uow.state.childHandoffFact,recipientRoleId:"builder"};
  bootstrap.f.uow.state.childHandoffFact={...bootstrap.f.uow.state.childHandoffFact,
    requestedBy:"controller",requestedAtUtc:"2026-10-23T00:00:01.000Z",
    division:{bindingId:bootstrap.f.operation(),waitingDecisionId:bootstrap.f.operation(),acknowledgedRunId:bootstrap.f.operation()}};
  assert.equal((await bootstrap.close({handoffDispatchId:childDispatchId})).status,"rejected");
  bootstrap.f.uow.state.childHandoffFact={...bootstrap.f.uow.state.childHandoffFact,
    division:{...bootstrap.f.uow.state.childHandoffFact.division!,waitingDecisionId:bootstrap.decisionId}};
  assert.equal((await bootstrap.close({handoffDispatchId:childDispatchId})).status,"applied");

  const ordinary=await prepare();
  const ordinaryChild=ordinary.f.operation();
  ordinary.f.uow.state.cognitiveClosureFact={...ordinary.f.uow.state.cognitiveClosureFact!,kind:"waiting",outcome:"waiting"};
  ordinary.f.uow.state.childHandoffFact={projectId,dispatchId:ordinaryChild,taskId:taskB,loopId:ordinary.loopId,
    sourceEventId:ordinary.sourceEventId,parentDispatchId:ordinary.f.uow.state.cognitiveClosureFact!.dispatchId,
    recipientRoleId:"builder",cognitiveRoleId:"cognition",requestedBy:"controller",
    requestedAtUtc:"2026-10-23T00:00:01.000Z",sourceInboxId:ordinary.f.operation()};
  assert.equal((await ordinary.close({handoffDispatchId:ordinaryChild})).status,"rejected");

  const direct=await prepare();
  const directChild=direct.f.operation();
  direct.f.uow.state.cognitiveClosureFact={...direct.f.uow.state.cognitiveClosureFact!,kind:"waiting",outcome:"waiting"};
  direct.f.uow.state.childHandoffFact={projectId,dispatchId:directChild,taskId:taskB,loopId:direct.loopId,
    sourceEventId:direct.sourceEventId,parentDispatchId:direct.f.uow.state.cognitiveClosureFact!.dispatchId,
    recipientRoleId:"builder",cognitiveRoleId:"cognition",requestedBy:"signed-cognition",
    requestedAtUtc:"2026-10-22T23:59:59.000Z",sourceInboxId:direct.f.operation()};
  assert.equal((await direct.close({handoffDispatchId:directChild})).status,"applied");
  assert.equal(bootstrap.f.uow.state.closures[0]?.sourceTaskId,null);
  assert.equal(bootstrap.f.uow.state.closures[0]?.handoffTaskId,taskB);
  assert.equal(bootstrap.f.uow.state.closures[0]?.handoffDispatchId,childDispatchId);

  const stopped=await prepare();
  stopped.f.uow.state.cognitiveClosureFact={...stopped.f.uow.state.cognitiveClosureFact!,kind:"stop",outcome:"no_action",loopState:"stopped"};
  assert.equal((await stopped.close()).status,"applied");
  const unstopped=await prepare();
  unstopped.f.uow.state.cognitiveClosureFact={...unstopped.f.uow.state.cognitiveClosureFact!,kind:"stop",outcome:"no_action",loopState:"active"};
  assert.equal((await unstopped.close()).status,"rejected");

  const stale=await prepare();
  stale.f.uow.state.cognitiveClosureFact={...stale.f.uow.state.cognitiveClosureFact!,taskRevisionId:stale.f.operation()};
  assert.equal((await stale.close()).status,"rejected");
  const failed=await prepare();
  failed.f.uow.state.cognitiveClosureFact={...failed.f.uow.state.cognitiveClosureFact!,kind:"failed",outcome:"failed"};
  assert.equal((await failed.close()).status,"rejected");
  const consumer=await prepare();
  consumer.f.uow.state.proposals.push({projectId,taskId:taskA,taskRevisionId:consumer.task.currentRevisionId,
    stageId:null,consumer:"human",useRequired:true,evidence:"Use",stopCondition:"Use",createdAt:"2026-10-23T00:00:00.000Z"});
  const noUse=await consumer.close();
  assert.equal(noUse.status==="rejected"?noUse.code:null,"USE_NOT_OBSERVED");
});

test("starting a migrated todo Task without basis input retains its fixed legacy sources", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  await f.service.execute(principal, { type: "document.create", projectId, operationId: f.operation(),
    documentId, title: "Requirement", body: "fixed r1" });
  const source = await f.service.getDocument(principal, projectId, documentId);
  await f.service.execute(principal, { type: "document.publish", projectId, operationId: f.operation(),
    documentId, expectedVersion: 1, revisionId: source.current.id, reason: "Publish source" });
  await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(),
    taskId: taskA, title: "Legacy task", content: "Fixed task text", acceptance: "Pass", owner: ownerRoleId, documentIds: [documentId] });
  const current = await f.service.getTask(principal, projectId, taskA);
  const legacyBasisId = "00000000-0000-4000-8000-000000000099";
  f.uow.state.taskRevisions[current.revision.id] = { ...current.revision, state: "ready", basisSetId: legacyBasisId };
  f.uow.state.bases[legacyBasisId] = { projectId, taskId: taskA, taskRevisionId: current.revision.id,
    id: legacyBasisId, members: [{ documentId, revisionId: source.current.id }], sealed: true };
  const started = await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 1, reason: "Explicit new start" });
  assert.equal(started.status, "applied");
  const active = await f.service.getTask(principal, projectId, taskA);
  assert.equal(active.basis?.members.length, 2);
  assert.deepEqual(active.basis?.members.find(item => item.documentId === documentId),
    { documentId, revisionId: source.current.id });
  assert.deepEqual(active.basis?.members.find(item => item.documentId === active.task.contentDocumentId),
    { documentId: active.task.contentDocumentId, revisionId: active.task.contentRevisionId });
});

test("reopen and body update keep the prior published primary while inheriting external sources", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const initial = await f.service.getTask(principal, projectId, taskA);
  const primaryId = initial.task.contentDocumentId;
  const published = await f.service.getDocument(principal, projectId, primaryId);
  assert.equal(published.document.status, "published");
  const reopened = await f.service.execute(principal, { type: "task.reopen", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 2, reason: "Replan" });
  assert.equal(reopened.status, "applied");
  const todo = await f.service.getTask(principal, projectId, taskA);
  assert.equal(todo.basis?.members.find(item => item.documentId === documentId)?.revisionId,
    initial.basis?.members.find(item => item.documentId === documentId)?.revisionId);
  const updated = await f.service.execute(principal, { type: "task.update", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 3, title: "Task", content: "Revised body", acceptance: "r1 acceptance",
    owner: ownerRoleId, reason: "Replan body" });
  assert.equal(updated.status, "applied");
  const candidate = await f.service.getDocument(principal, projectId, primaryId);
  assert.equal(candidate.document.status, "published", "a new candidate does not unpublish the earlier revision");
  assert.equal(candidate.adopted?.id, published.adopted?.id);
  assert.notEqual(candidate.current.id, candidate.adopted?.id);
  const restarted = await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 4, reason: "Review revised body" });
  assert.equal(restarted.status, "applied");
  const active = await f.service.getTask(principal, projectId, taskA);
  assert.equal(active.basis?.members.find(item => item.documentId === documentId)?.revisionId,
    initial.basis?.members.find(item => item.documentId === documentId)?.revisionId);
  assert.equal(active.basis?.members.find(item => item.documentId === primaryId)?.revisionId, active.task.contentRevisionId);
  assert.equal((await f.service.getDocument(principal, projectId, primaryId)).adopted?.id, active.task.contentRevisionId);
});

test("omitted basis rejects changed inherited sources; explicit empty basis deliberately removes them", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const before = await f.service.getDocument(principal, projectId, documentId);
  await f.service.execute(principal, { type: "document.revise", projectId, operationId: f.operation(),
    documentId, expectedVersion: before.document.version, body: "r2", reason: "Source changed" });
  const candidate = await f.service.getDocument(principal, projectId, documentId);
  await f.service.execute(principal, { type: "document.publish", projectId, operationId: f.operation(),
    documentId, expectedVersion: candidate.document.version, revisionId: candidate.current.id, reason: "Publish change" });
  await f.service.execute(principal, { type: "task.reopen", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 2, reason: "Replan after source change" });
  const inherited = await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 3, reason: "Try old source" });
  assert.equal(inherited.status === "rejected" ? inherited.code : null, "BASIS_CHANGED");
  assert.equal((await f.service.getTask(principal, projectId, taskA)).task.state, "todo");
  const explicit = await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(),
    taskId: taskA, expectedVersion: 3, basis: [], reason: "Explicitly omit changed source" });
  assert.equal(explicit.status, "applied");
  const active = await f.service.getTask(principal, projectId, taskA);
  assert.deepEqual(active.basis?.members, [{ documentId: active.task.contentDocumentId,
    revisionId: active.task.contentRevisionId }]);
});

test("explicit stage reassignment needs review and a complete active-stage proposal", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  const goalId = "00000000-0000-4000-8000-000000000081";
  const stageId = "00000000-0000-4000-8000-000000000082";
  await f.service.execute(principal, { type: "goal.create", projectId, operationId: f.operation(), goalId,
    outcome: "Checked result", constraints: "Keep history", consumer: "owner", authority: "local",
    scope: "project", owner: "owner" });
  await f.service.execute(principal, { type: "stage.propose", shortName: "S", checkMethod: "Check", projectId, operationId: f.operation(), stageId,
    goalId, deliverable: "Result", learningQuestion: "Useful?", reason: "Plan" });
  await f.service.execute(principal, { type: "stage.accept", projectId, operationId: f.operation(), stageId,
    expectedVersion: 1, reason: "Approve" });
  await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: taskA,
    title: "Task", content: "Body", acceptance: "Check", owner: ownerRoleId });
  const command = { type: "task.update" as const, projectId, operationId: f.operation(), taskId: taskA,
    expectedVersion: 1, title: "Task", content: "Body", acceptance: "Check", owner: ownerRoleId,
    stageId, reason: "Bind stage" };
  const writer: Principal = { actorId: "writer", projectIds: [projectId], permissions: ["task", "document", "session"] };
  await assert.rejects(f.service.execute(writer, command), error =>
    error instanceof DomainError && error.code === "FORBIDDEN");
  const incomplete = await f.service.execute(principal, command);
  assert.equal(incomplete.status === "rejected" ? incomplete.code : null, "INCOMPLETE_PROPOSAL");
  assert.equal((await f.service.getTask(principal, projectId, taskA)).task.version, 1);
  const complete = await f.service.execute(principal, { ...command, operationId: f.operation(),
    consumer: "owner", evidence: "Observed need", stopCondition: "Checked result" });
  assert.equal(complete.status, "applied");
  assert.equal((await f.service.getTask(principal, projectId, taskA)).proposal?.stageId, stageId);
});

test("adoption creates pending impacts; decisions keep sealed old basis and rebuild other pending impacts", async () => {
  const f = fixture();
  await seedTwoTasks(f, [documentId, secondDocumentId]);
  const oldA = await f.service.getTask(principal, projectId, taskA);
  const oldRevisionId = oldA.revision.id;
  for (const id of [documentId, secondDocumentId]) {
    const before = await f.service.getDocument(principal, projectId, id);
    await f.service.execute(principal, { type: "document.revise", projectId, operationId: f.operation(), documentId: id,
      expectedVersion: before.document.version, body: "r2", reason: "Correction" });
    const candidate = await f.service.getDocument(principal, projectId, id);
    await f.service.execute(principal, { type: "document.adopt", projectId, operationId: f.operation(), documentId: id,
      expectedVersion: candidate.document.version, revisionId: candidate.current.id, reason: "Accepted correction" });
  }
  const initial = (await f.service.listImpacts(principal, projectId)).filter((item) => item.taskId === taskA && item.state === "pending");
  assert.equal(initial.length, 2);
  const first = initial.find((item) => item.documentId === documentId)!;
  const second = initial.find((item) => item.documentId === secondDocumentId)!;
  const adopt = await f.service.execute(principal, { type: "task.reviewBasis", projectId, operationId: f.operation(), taskId: taskA,
    expectedVersion: 2, impactId: first.id, decision: "adopt", reason: "Apply correction", acceptance: "r2 acceptance" });
  assert.equal(adopt.status, "applied");
  const updated = await f.service.getTask(principal, projectId, taskA);
  assert.equal(updated.task.version, 3);
  assert.equal(updated.task.acceptance, "r2 acceptance");
  assert.equal(updated.basis?.members.find((item) => item.documentId === documentId)?.revisionId, first.toRevisionId);
  assert.equal((await f.service.getTaskRevision(principal, projectId, taskA, oldRevisionId)).basis?.members.find((item) => item.documentId === documentId)?.revisionId, first.fromRevisionId);
  assert.equal((await f.service.listImpacts(principal, projectId)).find((item) => item.id === second.id)?.state, "superseded");
  assert.ok(f.uow.state.outbox.some((item) => item.kind === "impact.superseded" && item.entityId === second.id && item.version === 2));
  const rebuilt = (await f.service.listImpacts(principal, projectId)).find((item) => item.taskId === taskA && item.documentId === secondDocumentId && item.state === "pending")!;
  assert.equal(rebuilt.taskRevisionId, updated.revision.id);
  const stale = await f.service.execute(principal, { type: "task.reviewBasis", projectId, operationId: f.operation(), taskId: taskA,
    expectedVersion: 3, impactId: second.id, decision: "retain", reason: "Still applies" });
  assert.deepEqual({ status: stale.status, code: stale.status === "rejected" ? stale.code : null }, { status: "rejected", code: "STALE_IMPACT" });
  const retain = await f.service.execute(principal, { type: "task.reviewBasis", projectId, operationId: f.operation(), taskId: taskA,
    expectedVersion: 3, impactId: rebuilt.id, decision: "retain", reason: "Old scope still applies" });
  assert.equal(retain.status, "applied");
  assert.equal((await f.service.getTask(principal, projectId, taskA)).basis?.members.find((item) => item.documentId === secondDocumentId)?.revisionId, second.fromRevisionId);
});

test("basis review normalizes a legacy active revision without rewriting the old revision", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const before = await f.service.getTask(principal, projectId, taskA);
  f.uow.state.taskRevisions[before.revision.id] = { ...before.revision, state: "active" };
  const source = await f.service.getDocument(principal, projectId, documentId);
  await f.service.execute(principal, { type: "document.revise", projectId, operationId: f.operation(),
    documentId, expectedVersion: source.document.version, body: "r2", reason: "New source revision" });
  const candidate = await f.service.getDocument(principal, projectId, documentId);
  await f.service.execute(principal, { type: "document.publish", projectId, operationId: f.operation(),
    documentId, expectedVersion: candidate.document.version, revisionId: candidate.current.id, reason: "Publish source" });
  const impact = (await f.service.listImpacts(principal, projectId)).find(item => item.taskId === taskA && item.state === "pending");
  assert.ok(impact);
  const reviewed = await f.service.execute(principal, { type: "task.reviewBasis", projectId,
    operationId: f.operation(), taskId: taskA, expectedVersion: 2, impactId: impact.id,
    decision: "adopt", reason: "Reviewed changed source" });
  assert.equal(reviewed.status, "applied");
  const after = await f.service.getTask(principal, projectId, taskA);
  assert.equal(after.revision.state, "in_progress");
  assert.equal((await f.service.getTaskRevision(principal, projectId, taskA, before.revision.id)).revision.state, "active");
});

test("adopting a newer document revision emits supersession for the previous pending impact", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const adoptNext = async (body: string) => {
    const previous = await f.service.getDocument(principal, projectId, documentId);
    await f.service.execute(principal, { type: "document.revise", projectId, operationId: f.operation(), documentId,
      expectedVersion: previous.document.version, body, reason: "Correction" });
    const candidate = await f.service.getDocument(principal, projectId, documentId);
    return f.service.execute(principal, { type: "document.adopt", projectId, operationId: f.operation(), documentId,
      expectedVersion: candidate.document.version, revisionId: candidate.current.id, reason: "Accepted" });
  };
  const first = await adoptNext("r2");
  assert.equal(first.status, "applied");
  const old = (await f.service.listImpacts(principal, projectId)).filter((item) => item.state === "pending");
  assert.equal(old.length, 2);
  const second = await adoptNext("r3");
  assert.equal(second.status, "applied");
  for (const impact of old) {
    assert.equal((await f.service.listImpacts(principal, projectId)).find((item) => item.id === impact.id)?.state, "superseded");
    assert.equal(f.uow.state.outbox.filter((item) => item.kind === "impact.superseded" && item.entityId === impact.id && item.version === 2).length, 1);
  }
  assert.equal((await f.service.listImpacts(principal, projectId)).filter((item) => item.state === "pending").length, 2);
});

test("a Role whose revision is pending takes new work by the one accepted last; one never accepted, or on its way out, does not", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  const take = async (...history: RoleState[]) => {
    const roleId = randomUUID();
    f.uow.state.roles[roleId] = { projectId, id: roleId, version: history.length, state: history.at(-1)! } as RoleRecord;
    f.uow.state.roleRevisions.push(...history.map((state, index) => ({ projectId, roleId, id: randomUUID(), version: index + 1, state }) as RoleRevision));
    const result = await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: randomUUID(), title: "New work", content: "# New work", acceptance: "done", owner: roleId, documentIds: [] });
    const scheduled = await f.service.execute(principal, { type: "schedule.create", projectId, operationId: f.operation(), scheduleId: randomUUID(), revisionId: randomUUID(), timezone: "UTC",
      rule: { kind: "daily", localTime: "08:00" }, misfire: { kind: "latest" }, overlap: "skip", template: { title: "New work", content: "# New work", acceptance: "done", owner: roleId },
      authorization: { scopeId: "scope:new-work", roleId, authorizedBy: principal.actorId, expiresAtUtc: null }, watermarkUtc: "2026-10-20T00:00:00.000Z", state: "active", reason: "test" });
    const [task, schedule] = [result, scheduled].map(item => item.status === "rejected" ? item.code : item.status);
    assert.equal(schedule, task, "a Schedule of its own goes by the same");
    return task;
  };
  assert.deepEqual([await take("candidate", "trial", "candidate"), await take("candidate", "trial", "active", "candidate"), await take("candidate", "trial", "candidate", "deferred")], ["applied", "applied", "applied"]);
  assert.deepEqual([await take("candidate", "trial"), await take("candidate", "trial", "active")], ["applied", "applied"]);
  for (const history of [["candidate"], ["candidate", "deferred"], ["candidate", "rejected"], ["candidate", "trial", "retirement-pending"], ["candidate", "trial", "active", "retirement-pending", "retired"]] as RoleState[][])
    assert.equal(await take(...history), "TASK_OWNER_ROLE_REQUIRED", history.join(" → "));
});

test("which Role may own a research Task that ends in a decision goes by what was accepted last, not by a revision that is only proposed", async () => {
  const f = fixture(), stageId = randomUUID();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  f.uow.state.stages[stageId] = { projectId, id: stageId, version: 1, state: "active" } as Stage;
  const owned = async (...history: [RoleState, "cognition" | "product"][]) => {
    const roleId = randomUUID(), [state, templateKey] = history.at(-1)!;
    f.uow.state.roles[roleId] = { projectId, id: roleId, version: history.length, state, proposal: { templateKey } } as RoleRecord;
    f.uow.state.roleRevisions.push(...history.map(([at, key], index) => ({ projectId, roleId, id: randomUUID(), version: index + 1, state: at, proposal: { templateKey: key } }) as RoleRevision));
    const result = await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: randomUUID(), title: "Study", content: "# Study", acceptance: "decided", owner: roleId, consumer: roleId,
      kind: "research", stageId, evidence: "seen", stopCondition: "decided", acceptanceTarget: "decision", documentIds: [] });
    return result.status === "rejected" ? result.code : result.status;
  };
  assert.equal(await owned(["trial", "cognition"]), "applied");
  assert.equal(await owned(["trial", "cognition"], ["candidate", "product"]), "applied", "it is still what it was");
  assert.equal(await owned(["trial", "product"]), "ACCEPTANCE_POLICY");
  assert.equal(await owned(["trial", "product"], ["candidate", "cognition"]), "ACCEPTANCE_POLICY", "nobody has accepted it as that yet");
});

test("candidate revision, duplicate operation and UTF-8 byte cap are enforced without side effects", async () => {
  const f = fixture();
  await seedTwoTasks(f);
  const before = await f.service.getDocument(principal, projectId, documentId);
  const candidate = await f.service.execute(principal, { type: "document.revise", projectId, operationId: f.operation(),
    documentId, expectedVersion: before.document.version, body: "r2", reason: "New request" });
  assert.equal(candidate.status, "applied");
  const proposal = "00000000-0000-4000-8000-000000000006";
  await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: proposal,
    title: "New task", content: "Do work", acceptance: "Check", owner: ownerRoleId, documentIds: [documentId] });
  const outboxBefore = f.uow.state.outbox.length;
  const invalid = await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(), taskId: proposal,
    expectedVersion: 1, basis: [{ documentId, revisionId: candidate.status === "applied" ? candidate.revisionId! : "" }], reason: "Try" });
  assert.equal(invalid.status === "rejected" ? invalid.code : "applied", "BASIS_UNAVAILABLE");
  const falseRetention = await f.service.execute(principal, { type: "task.start", projectId,
    operationId: f.operation(), taskId: proposal, expectedVersion: 1,
    basis: [{ documentId, revisionId: candidate.status === "applied" ? candidate.revisionId! : "" }],
    retentions: [{ documentId, revisionId: candidate.status === "applied" ? candidate.revisionId! : "",
      observedAdoptedRevisionId: before.adopted!.id, reason: "Try treating a draft as an old approved source" }],
    reason: "Draft must not be retained" });
  assert.equal(falseRetention.status === "rejected" ? falseRetention.code : "applied", "BASIS_UNAVAILABLE");
  assert.equal((await f.service.getTask(principal, projectId, proposal)).task.state, "todo");
  assert.equal(f.uow.state.outbox.length, outboxBefore);
  const overBytes = "好".repeat(23000);
  const oversize = await f.service.execute(principal, { type: "document.revise", projectId, operationId: f.operation(), documentId,
    expectedVersion: 3, body: overBytes, reason: "Oversize" });
  assert.equal(oversize.status, "rejected");
  assert.equal((await f.service.getDocument(principal, projectId, documentId)).document.version, 3);
  const opId = f.operation();
  const cmd = { type: "document.adopt" as const, projectId, operationId: opId, documentId, expectedVersion: 3,
    revisionId: candidate.status === "applied" ? candidate.revisionId! : "", reason: "Adopt" };
  const first = await f.service.execute(principal, cmd);
  assert.deepEqual(await f.service.execute(principal, { ...cmd }), first);
  assert.equal(f.uow.state.documentDecisions.length, 4);
  await assert.rejects(f.service.execute(principal, { ...cmd, reason: "Different" }),
    (error: unknown) => error instanceof DomainError && error.code === "OPERATION_REUSED");
  assert.ok(f.uow.state.outbox.every((item) => !JSON.stringify(item).includes("r2")));
});

test("read permission and operation ownership are checked on every query", async () => {
  const f = fixture();
  const operationId = f.operation();
  await f.service.execute(principal, { type: "project.create", projectId, operationId, title: "Project" });
  const other: Principal = { actorId: "other", projectIds: [projectId], permissions: [] };
  await assert.rejects(f.service.getOperation(other, projectId, operationId),
    (error: unknown) => error instanceof DomainError && error.code === "FORBIDDEN");
  assert.equal(await f.service.getOperation(principal, projectId, f.operation()), null);
  await assert.rejects(f.service.getProject({ ...principal, projectIds: [] }, projectId),
    (error: unknown) => error instanceof DomainError && error.code === "FORBIDDEN");
});

// ---- Task b5993311: completion boundary ----
const head = "a".repeat(40), pr = "https://github.com/owner/repo/pull/12";
type FactState = { value: import("@evoloop/contracts").MergeFact };
async function deliveredTask(f: ReturnType<typeof fixture>, boundary: "delivered" | "merged" | undefined, artifactRef = pr, revision = head) {
  const executor: Principal = { actorId: "executor", projectIds: [projectId], permissions: ["task", "document", "session"] };
  const reviewer: Principal = { actorId: "reviewer", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  const created = await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: taskA,
    title: "Boundary", content: "Deliver", acceptance: "Used and merged", owner: ownerRoleId, ...(boundary ? { completionBoundary: boundary } : {}) });
  assert.equal(created.status, "applied");
  await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 1, reason: "Start" });
  const saved = await f.service.execute(principal, { type: "delivery.record", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 2,
    artifactRef, artifactRevision: revision, contentHash: "c".repeat(64), technicalResult: "passed", technicalEvidence: "CI green", reason: "Delivered" });
  const deliveryId = saved.status === "applied" ? saved.revisionId! : "";
  f.uow.state.deliveries[0] = { ...f.uow.state.deliveries[0]!, submittedByActorId: executor.actorId };
  assert.equal((await f.service.execute(reviewer, { type: "observation.record", projectId, operationId: f.operation(), taskId: taskA, deliveryId,
    observer: reviewer.actorId, observerKind: "agent", result: "used", evidence: "Used it", reason: "Checked", conditionResults: allPassed })).status, "applied");
  const close = (reason = "Close") => f.service.execute(principal, { type: "task.close", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 3, deliveryId,
    acceptanceResult: "met", acceptanceEvidence: "Independent review passed", reason });
  return { close };
}

test("a `merged` Task closes only on the repository's merge fact: refused while unmerged (readable), a closer's claim counts for nothing, accepted once merged", async () => {
  const fact: FactState = { value: { state: "not_merged", mainCommit: "b".repeat(40), detail: "头提交不在主干上" } };
  const f = fixture({ mergeFacts: async () => fact.value });
  const { close } = await deliveredTask(f, "merged");
  const refused = await close();
  assert.equal(refused.status === "rejected" ? refused.code : null, "MERGE_NOT_VERIFIED");
  const message = refused.status === "rejected" ? refused.message : "";
  assert.match(message, /PR #12/); assert.match(message, /aaaaaaaa/); assert.match(message, /还没有合并进主干/);
  // The closer says it was merged, in the reason and in the evidence: nothing reads it.
  const claimed = await f.service.execute(principal, { type: "task.close", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 3,
    deliveryId: f.uow.state.deliveries[0]!.id, acceptanceResult: "met", acceptanceEvidence: "已合并，PR 已经合进主干", reason: "PR #12 已合并" });
  assert.equal(claimed.status === "rejected" ? claimed.code : null, "MERGE_NOT_VERIFIED", "a self-reported merge is refused");
  // The repository cannot be read: refused too, and it says why.
  fact.value = { state: "unreadable", detail: "仓库里没有头提交" };
  const unread = await close();
  assert.equal(unread.status === "rejected" ? unread.code : null, "MERGE_FACT_UNREADABLE");
  assert.match(unread.status === "rejected" ? unread.message : "", /仓库里没有头提交/);
  // Merged: the same Delivery now closes.
  fact.value = { state: "merged", mainCommit: "b".repeat(40), via: "ancestor", detail: "头提交已在主干上" };
  assert.equal((await close()).status, "applied");
  assert.equal(f.uow.state.closures.length, 1);
});

test("a `merged` Task whose Delivery does not name a PR number and a full head cannot be checked, so it cannot close", async () => {
  const f = fixture({ mergeFacts: async () => ({ state: "merged", mainCommit: "b".repeat(40), via: "ancestor", detail: "x" }) });
  const { close } = await deliveredTask(f, "merged");
  // Historical deliveries predate write-time validation.
  f.uow.state.deliveries[0] = { ...f.uow.state.deliveries[0]!, artifactRef: "repo/result", artifactRevision: "r1" };
  const refused = await close();
  assert.equal(refused.status === "rejected" ? refused.code : null, "MERGE_NOT_VERIFIABLE");
  const none = fixture(); // no repository reader at all
  const { close: closeNone } = await deliveredTask(none, "merged");
  const unread = await closeNone();
  assert.equal(unread.status === "rejected" ? unread.code : null, "MERGE_FACT_UNREADABLE", "without a repository reader a `merged` Task cannot close");
});

test("`delivered` and a Task made before the field existed close as before, with no repository read", async () => {
  let reads = 0;
  for (const boundary of ["delivered", undefined] as const) {
    const f = fixture({ mergeFacts: async () => { reads++; return { state: "not_merged", mainCommit: null, detail: "x" }; } });
    const { close } = await deliveredTask(f, boundary, "repo/result", "r1");
    assert.equal((await close()).status, "applied", String(boundary));
  }
  assert.equal(reads, 0);
});

test("once the release requires it, a delivery Task must declare a completion boundary; either value is accepted and is kept across revisions", async () => {
  const f = fixture({ requireCompletionBoundary: true });
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  const base = { type: "task.create" as const, projectId, title: "T", content: "Deliver", acceptance: "Used", owner: ownerRoleId };
  const refused = await f.service.execute(principal, { ...base, operationId: f.operation(), taskId: taskA });
  assert.equal(refused.status === "rejected" ? refused.code : null, "COMPLETION_BOUNDARY_REQUIRED");
  assert.match(refused.status === "rejected" ? refused.message : "", /completionBoundary/);
  assert.equal((await f.service.execute(principal, { ...base, operationId: f.operation(), taskId: taskA, completionBoundary: "merged" })).status, "applied");
  assert.equal((await f.service.execute(principal, { ...base, operationId: f.operation(), taskId: taskB, completionBoundary: "delivered" })).status, "applied");
  assert.equal((await f.service.getTask(principal, projectId, taskA)).proposal?.completionBoundary, "merged");
  // A later revision keeps the boundary.
  assert.equal((await f.service.execute(principal, { type: "task.update", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 1, title: "T2", content: "Deliver", acceptance: "Used", owner: ownerRoleId, reason: "Rename" })).status, "applied");
  assert.equal((await f.service.getTask(principal, projectId, taskA)).proposal?.completionBoundary, "merged");
  // Not enforced where the host has not turned it on (tests and older hosts).
  const off = fixture();
  await off.service.execute(principal, { type: "project.create", projectId, operationId: off.operation(), title: "Project" });
  assert.equal((await off.service.execute(principal, { ...base, operationId: off.operation(), taskId: taskA })).status, "applied");
});

test("a Task reads back its boundary and whether it is met now, from the repository", async () => {
  const fact: FactState = { value: { state: "not_merged", mainCommit: "b".repeat(40), detail: "不在主干上" } };
  const f = fixture({ mergeFacts: async () => fact.value });
  await deliveredTask(f, "merged");
  let completion = (await f.service.getTask(principal, projectId, taskA)).completion;
  assert.deepEqual([completion?.boundary, completion?.met, completion?.pullRequest, completion?.head], ["merged", false, 12, head]);
  assert.match(completion?.reason ?? "", /还没有合并/);
  fact.value = { state: "merged", mainCommit: "b".repeat(40), via: "merge_commit", detail: "合并提交 bbbbbbbb" };
  completion = (await f.service.getTask(principal, projectId, taskA)).completion;
  assert.equal(completion?.met, true);
  fact.value = { state: "unreadable", detail: "读不到" };
  assert.equal((await f.service.getTask(principal, projectId, taskA)).completion?.met, null, "unreadable is neither met nor unmet");
  const delivered = fixture(); await deliveredTask(delivered, "delivered", "repo/result", "r1");
  assert.equal((await delivered.service.getTask(principal, projectId, taskA)).completion?.boundary, "delivered");
  const legacy = fixture(); await deliveredTask(legacy, undefined, "repo/result", "r1");
  assert.equal((await legacy.service.getTask(principal, projectId, taskA)).completion, undefined, "a Task that declared nothing shows nothing");
});

const methods = (reviewer: string | null = "user") => ({ taskMethods: {
  describe: async (name: string) => name === "method-trial" ? { name, title: "照原型改界面", maturity: "trial" as const }
    : name === "method-approved" ? { name, title: "定时工作", maturity: "approved" as const } : null,
  resultReviewer: () => reviewer } });

test("a Task's method must be a readable method skill or `new`; it rides every later revision and changes only while todo", async () => {
  const f = fixture(methods());
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  const create = (method: string | null | undefined, taskId = taskA) => f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId,
    title: "今天页改成日报", content: "让使用者早上一眼看到昨天做成了什么", acceptance: "读得出来", owner: ownerRoleId, ...(method === undefined ? {} : { method }) });
  const unknown = await create("method-missing");
  assert.equal(unknown.status === "rejected" ? unknown.code : null, "TASK_METHOD_UNKNOWN");
  assert.match(unknown.status === "rejected" ? unknown.message : "", /method-missing.*没做过的一类事写 new/);
  assert.equal((await create("method-trial")).status, "applied");
  const revision = async () => (await f.service.getTask(principal, projectId, taskA)).revision!;
  assert.equal((await revision()).method, "method-trial");
  const update = (version: number, method?: string | null) => f.service.execute(principal, { type: "task.update", projectId, operationId: f.operation(), taskId: taskA,
    expectedVersion: version, title: "今天页改成日报", content: "让使用者早上一眼看到昨天做成了什么", acceptance: "读得出来", owner: ownerRoleId,
    consumer: null, reason: "Edit", ...(method === undefined ? {} : { method }) });
  assert.equal((await update(1)).status, "applied");
  assert.equal((await revision()).method, "method-trial", "an update that does not mention the method keeps it");
  assert.equal((await update(2, "new")).status, "applied");
  assert.equal((await revision()).method, "new");
  assert.equal((await f.service.execute(principal, { type: "task.start", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: 3, reason: "Start" })).status, "applied");
  assert.equal((await revision()).method, "new", "starting keeps the method");
  const late = await update(4, "method-approved");
  assert.equal(late.status === "rejected" ? late.code : null, "REOPEN_REQUIRED");
  const plain = fixture();
  await plain.service.execute(principal, { type: "project.create", projectId, operationId: plain.operation(), title: "Project" });
  assert.equal((await plain.service.execute(principal, { type: "task.create", projectId, operationId: plain.operation(), taskId: taskA, title: "T", content: "C",
    acceptance: "A", owner: ownerRoleId })).status, "applied");
  assert.equal((await plain.service.getTask(principal, projectId, taskA)).revision!.method, undefined, "a Task that names no method stores none");
});

test("a Task that changes what users see is created, or made one, only with method-prototype-ui; an old one keeps working until its method is set", async () => {
  const known = { taskMethods: { describe: async (name: string) => ["method-prototype-ui", "method-approved"].includes(name)
    ? { name, title: name, maturity: "approved" as const } : null, resultReviewer: () => null } };
  const f = fixture({ ...known, requireInterfaceMethod: true });
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  await f.service.execute(principal, { type: "document.create", projectId, operationId: f.operation(), documentId, title: "原型", body: "r1" });
  const doc = await f.service.getDocument(principal, projectId, documentId);
  const picture = (path: string) => ({ path, blobId: `00000000-0000-4000-8000-0000000009${path.length}`, contentHash: "c".repeat(64), size: 10, mediaType: "image/png" });
  f.uow.state.documentRevisions[doc.current.id]!.assetsManifest = [picture("current/home.png"), picture("target/home.png")];
  await f.service.execute(principal, { type: "document.adopt", projectId, operationId: f.operation(), documentId, expectedVersion: 1, revisionId: doc.current.id, reason: "Accepted" });
  const create = (taskId: string, extra: Record<string, unknown>) => f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId,
    title: "今天页改成日报", content: "照原型改", acceptance: "像原型", owner: ownerRoleId, documentIds: [documentId], ...extra });
  const code = (result: Awaited<ReturnType<typeof create>>) => result.status === "rejected" ? result.code : null;
  const message = (result: Awaited<ReturnType<typeof create>>) => result.status === "rejected" ? result.message : "";
  const noneOperation = f.operation();
  const none = await f.service.execute(principal, { type: "task.create", projectId, operationId: noneOperation, taskId: taskA,
    title: "今天页改成日报", content: "照原型改", acceptance: "像原型", owner: ownerRoleId, documentIds: [documentId], affectsInterface: true });
  assert.equal(code(none), "TASK_INTERFACE_METHOD_REQUIRED");
  assert.match(message(none), /method: method-prototype-ui.*现在没有写方法/);
  // Refused at create there is no Task to update: the hint is the same create with the method, and following it works.
  assert.match(message(none), /任务没有建出来。补法：在原 task\.create 里补上 method: method-prototype-ui，换一个新的 operationId 重新提交/);
  assert.doesNotMatch(message(none), /task\.update/);
  assert.equal(f.uow.state.tasks[taskA], undefined, "nothing was made");
  const other = await create(taskA, { affectsInterface: true, method: "method-approved" });
  assert.match(message(other), /现在写的是 method-approved/);
  assert.equal(code(await create(taskA, { affectsInterface: true, method: "new" })), "TASK_INTERFACE_METHOD_REQUIRED");
  const followed = await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: taskA,
    title: "今天页改成日报", content: "照原型改", acceptance: "像原型", owner: ownerRoleId, documentIds: [documentId], affectsInterface: true, method: "method-prototype-ui" });
  assert.equal(followed.status, "applied", `the same create with the method and a new operation id: ${JSON.stringify(followed)}`);
  assert.equal((await create(taskB, { affectsInterface: false })).status, "applied", "a Task that does not change what users see needs no method");
  const update = (taskId: string, version: number, extra: Record<string, unknown> = {}) => f.service.execute(principal, { type: "task.update", projectId,
    operationId: f.operation(), taskId, expectedVersion: version, title: "今天页改成日报", content: "照原型改", acceptance: "像原型", owner: ownerRoleId,
    consumer: null, reason: "Edit", ...extra });
  assert.equal((await update(taskA, 1)).status, "applied", "an update that does not touch the method keeps it");
  const switched = await update(taskA, 2, { method: "new" });
  assert.equal(code(switched), "TASK_INTERFACE_METHOD_REQUIRED");
  assert.match(message(switched), /补法：task\.update 写上 method: method-prototype-ui（已开工的任务先 task\.reopen 退回待办）/);
  assert.doesNotMatch(message(switched), /task\.create/);
  const turned = await update(taskB, 1, { affectsInterface: true, documentIds: [documentId] });
  assert.equal(code(turned), "TASK_INTERFACE_METHOD_REQUIRED", "turning a Task into an interface Task needs the method in the same revision");
  assert.match(message(turned), /补法：task\.update 写上 method: method-prototype-ui/);
  assert.equal((await update(taskB, 1, { affectsInterface: true, documentIds: [documentId], method: "method-prototype-ui" })).status, "applied", "following the hint works");
  // An interface Task made before the rule and already started: revisions that touch neither the method nor the interface flag go on as
  // before; adding the method changes the Task's input, so like any method change it needs the Task back in todo.
  const old = fixture(known);
  await old.service.execute(principal, { type: "project.create", projectId, operationId: old.operation(), title: "Project" });
  await old.service.execute(principal, { type: "document.create", projectId, operationId: old.operation(), documentId, title: "原型", body: "r1" });
  const oldDoc = await old.service.getDocument(principal, projectId, documentId);
  old.uow.state.documentRevisions[oldDoc.current.id]!.assetsManifest = [picture("current/home.png"), picture("target/home.png")];
  await old.service.execute(principal, { type: "document.adopt", projectId, operationId: old.operation(), documentId, expectedVersion: 1, revisionId: oldDoc.current.id, reason: "Accepted" });
  assert.equal((await old.service.execute(principal, { type: "task.create", projectId, operationId: old.operation(), taskId: taskA, title: "旧任务", content: "照原型改",
    acceptance: "像原型", owner: ownerRoleId, documentIds: [documentId], affectsInterface: true })).status, "applied", "off: the old rule");
  (old.service as unknown as { deps: { requireInterfaceMethod?: boolean } }).deps.requireInterfaceMethod = true;
  const oldUpdate = (version: number, extra: Record<string, unknown> = {}) => old.service.execute(principal, { type: "task.update", projectId, operationId: old.operation(), taskId: taskA,
    expectedVersion: version, title: "旧任务改了标题", content: "照原型改", acceptance: "像原型，日报在最上面", owner: ownerRoleId, reason: "Edit", ...extra });
  // In todo, the workbench edits title and acceptance: saved, the method still empty, the pinned pictures unchanged.
  const before = (await old.service.getTask(principal, projectId, taskA)).revision!;
  const edited = await oldUpdate(1);
  assert.equal(edited.status, "applied", `a revision that sets neither is not refused, so the workbench forms keep working: ${JSON.stringify(edited)}`);
  const after = (await old.service.getTask(principal, projectId, taskA)).revision!;
  assert.deepEqual([after.title, after.acceptance, after.method ?? null], ["旧任务改了标题", "像原型，日报在最上面", null]);
  assert.deepEqual(after.visualEvidence, before.visualEvidence, "the pinned pictures are unchanged");
  assert.equal((await old.service.execute(principal, { type: "task.start", projectId, operationId: old.operation(), taskId: taskA, expectedVersion: 2, reason: "Start" })).status, "applied");
  assert.equal((await oldUpdate(3)).status, "applied", "started, a revision that sets neither still goes through");
  const started = await oldUpdate(4, { method: "method-prototype-ui" });
  assert.equal(code(started), "REOPEN_REQUIRED", "a Run under the old input could no longer be delivered");
  assert.match(message(started), /先 task\.reopen，再用 task\.update 写 method: method-prototype-ui/);
  const wrong = await oldUpdate(4, { method: "method-approved" });
  assert.equal(code(wrong), "TASK_INTERFACE_METHOD_REQUIRED");
  assert.match(message(wrong), /已开工的任务先 task\.reopen 退回待办/);
  assert.equal((await old.service.execute(principal, { type: "task.reopen", projectId, operationId: old.operation(), taskId: taskA, expectedVersion: 4, reason: "补方法" })).status, "applied");
  assert.equal((await oldUpdate(5, { method: "method-prototype-ui" })).status, "applied", "back in todo it takes the method, as the hint says");
  assert.equal((await old.service.getTask(principal, projectId, taskA)).revision!.method, "method-prototype-ui");
});

/** Method pages as the service reads them: 改软件 asks for a PR, 写手册 for a document, the other names nothing, the last one is misspelt. */
const pages: Record<string, { title: string; parts?: ("pull_request" | "document" | "prototype" | "link")[]; unknownParts?: string[] }> = {
  "method-change-software": { title: "改软件", parts: ["pull_request"] }, "method-manual": { title: "写手册", parts: ["document"] },
  "method-prototype-ui": { title: "照原型改界面" }, "method-plain": { title: "定时工作" }, "method-misspelt": { title: "写错了", parts: ["pull_request"], unknownParts: ["截屏"] } };
async function pieces(extra: Partial<ConstructorParameters<typeof WorkflowService>[0]> = {}) {
  const asked: string[] = [], f = fixture({ requireInterfaceMethod: true, taskMethods: { describe: async (name: string) => { asked.push(name); return pages[name] ? { name, maturity: "trial" as const, ...pages[name] } : null; }, resultReviewer: () => null }, ...extra });
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  await f.service.execute(principal, { type: "document.create", projectId, operationId: f.operation(), documentId, title: "画稿", body: "r1" });
  const doc = await f.service.getDocument(principal, projectId, documentId);
  const picture = (path: string) => ({ path, blobId: `00000000-0000-4000-8000-0000000009${path.length}`, contentHash: "c".repeat(64), size: 10, mediaType: "image/png" });
  f.uow.state.documentRevisions[doc.current.id]!.assetsManifest = [picture("current/home.png"), picture("target/home.png")];
  await f.service.execute(principal, { type: "document.adopt", projectId, operationId: f.operation(), documentId, expectedVersion: 1, revisionId: doc.current.id, reason: "Accepted" });
  const words = { title: "搜索搜不到", content: "让人搜得到", acceptance: "搜得到", owner: ownerRoleId };
  const run = (data: Record<string, unknown>) => f.service.execute(principal, { projectId, operationId: f.operation(), ...data } as never);
  const create = (more: Record<string, unknown>, taskId = taskA) => run({ type: "task.create", taskId, ...words, ...more });
  const detail = () => f.service.getTask(principal, projectId, taskA);
  const update = async (more: Record<string, unknown>) => run({ type: "task.update", taskId: taskA, expectedVersion: (await detail()).task.version, ...words, reason: "Edit", ...more });
  const parts = async () => (await detail()).proposal?.parts;
  const ok = (result: { status: string }) => assert.equal(result.status, "applied", JSON.stringify(result));
  const refused = (code: string, result: Awaited<ReturnType<typeof run>>) => { assert.equal(result.status === "rejected" ? result.code : result.status, code, JSON.stringify(result)); return result.status === "rejected" ? result.message : ""; };
  return { f, asked, run, create, update, parts, detail, ok, refused };
}
const prOfPage = { kind: "pull_request", name: "PR", fromMethod: true }, drawingOfPage = { kind: "prototype", name: "画稿", fromMethod: true };

test("a Task takes the pieces its method page names; a page that names none, and `new`, give none", async () => {
  const t = await pieces();
  t.ok(await t.create({ method: "method-change-software" }));
  assert.deepEqual(await t.parts(), [prOfPage]);
  for (const method of ["method-plain", "method-prototype-ui", "new", null]) {
    const bare = await pieces();
    bare.ok(await bare.create({ method }));
    assert.equal(await bare.parts(), undefined, `${method}`);
  }
  // Whoever registers cannot write the mark, and a PR the page did not ask for does not get it.
  await assert.rejects(t.create({ method: "method-plain", parts: [prOfPage] }, taskB), /Unrecognized key: \\"fromMethod\\"|unrecognized_keys/);
  const own = await pieces();
  own.ok(await own.create({ method: "method-plain", parts: [{ kind: "pull_request" }] }));
  assert.deepEqual(await own.parts(), [{ kind: "pull_request", name: "PR" }]);
});

test("a list written out is the whole list: a default left off it is refused with the lines to copy, and `without` keeps the reason", async () => {
  const t = await pieces();
  const message = t.refused("TASK_PARTS_INVALID", await t.create({ method: "method-change-software", parts: [{ kind: "document", name: "装法说明" }] }));
  assert.match(message, /方法「改软件」默认要PR，parts 里没写。要PR就加上 \{"kind":"pull_request"\}；不要，也写上，带原因：\{"kind":"pull_request","without":"为什么不要"\}/);
  t.refused("TASK_PARTS_INVALID", await t.create({ method: "method-change-software", parts: [] }));
  t.ok(await t.create({ method: "method-change-software", parts: [{ kind: "document", name: "装法说明" }, { kind: "pull_request", without: "只改说明" }] }));
  assert.deepEqual(await t.parts(), [{ kind: "document", name: "装法说明" }, { ...prOfPage, without: "只改说明" }], "taken away, with the reason, and still the page's");
  t.ok(await t.update({ parts: [{ kind: "pull_request" }, { kind: "document", name: "装法说明" }] }));
  assert.deepEqual(await t.parts(), [prOfPage, { kind: "document", name: "装法说明" }]);
  t.refused("TASK_PARTS_INVALID", await t.update({ parts: [{ kind: "document", name: "装法说明" }] }));
  // Two of the kind a page asks for: one is the page's.
  const manual = await pieces();
  manual.ok(await manual.create({ method: "method-manual", parts: [{ kind: "document", name: "装法" }, { kind: "document", name: "退回" }] }));
  assert.deepEqual(await manual.parts(), [{ kind: "document", name: "装法", fromMethod: true }, { kind: "document", name: "退回" }]);
  // Eight is what a Delivery can carry; the page's own does not go past it.
  const eight = Array.from({ length: 8 }, (_, index) => ({ kind: "document", name: `第 ${index + 1} 份` })), full = await pieces();
  full.ok(await full.create({ method: "method-plain", parts: eight }));
  assert.match(full.refused("TASK_PARTS_INVALID", await full.update({ method: "method-change-software" })), /有 9 样，最多 8 样/);
});

test("the pieces are worked out again only when the method, the list or 改不改页面 changes", async () => {
  const t = await pieces();
  t.ok(await t.create({ method: "method-change-software", parts: [{ kind: "pull_request" }, { kind: "document", name: "装法说明" }] }));
  const agreed = [prOfPage, { kind: "document", name: "装法说明" }];
  t.asked.length = 0;
  t.ok(await t.update({ title: "搜索搜得到" }));
  assert.deepEqual([await t.parts(), t.asked], [agreed, []], "a new title keeps the list and does not read the page");
  // The page has changed since: the Task keeps what it was registered with.
  pages["method-change-software"]!.parts = ["pull_request", "link"];
  try {
    t.ok(await t.update({ acceptance: "搜得到，也点得开" }));
    t.ok(await t.update({ parts: [{ kind: "pull_request" }, { kind: "document", name: "装法说明" }] }));
    assert.deepEqual(await t.parts(), agreed, "the same list again is no change");
    assert.match(t.refused("TASK_PARTS_INVALID", await t.update({ parts: [{ kind: "pull_request" }] })), /默认要链接/);
    pages["method-change-software"]!.parts = ["document"];
    t.ok(await t.update({ parts: [{ kind: "pull_request" }, { kind: "document", name: "装法" }] }));
    assert.deepEqual(await t.parts(), [prOfPage, { kind: "document", name: "装法", fromMethod: true }], "what the page asked for when the Task was registered stays the page's");
    t.ok(await t.update({ method: "method-plain", parts: [{ kind: "pull_request" }, { kind: "document", name: "装法说明" }] }));
    assert.deepEqual(await t.parts(), [{ kind: "pull_request", name: "PR" }, { kind: "document", name: "装法说明" }], "under another page the same PR is somebody's own");
  } finally { pages["method-change-software"]!.parts = ["pull_request"]; }
  // Another method: what the old page asked for goes, what somebody asked for stays.
  t.ok(await t.update({ method: "method-change-software", parts: agreed.map(({ kind, name }) => ({ kind, name })) }));
  t.ok(await t.update({ method: "method-plain" }));
  assert.deepEqual(await t.parts(), [{ kind: "document", name: "装法说明" }]);
  t.ok(await t.update({ method: "method-change-software" }));
  assert.deepEqual(await t.parts(), agreed);
  // A Task registered before its page named anything does not gain a piece by being renamed.
  const old = await pieces(), known = pages["method-change-software"]!.parts!;
  delete pages["method-change-software"]!.parts;
  try { old.ok(await old.create({ method: "method-change-software" })); } finally { pages["method-change-software"]!.parts = known; }
  old.ok(await old.update({ title: "换个标题" }));
  assert.equal(await old.parts(), undefined);
});

test("a Task that changes what users see takes the drawing with its page's pieces, and may then follow another method; the pictures are required all the same", async () => {
  const t = await pieces(), page = { affectsInterface: true, documentIds: [documentId] };
  t.refused("TASK_VISUAL_EVIDENCE_REQUIRED", await t.create({ method: "method-change-software", affectsInterface: true }));
  // Without a drawing among the pieces the rule is what it was, words and all.
  for (const more of [{ method: "method-plain" }, { method: "method-plain", parts: [{ kind: "pull_request" }] }, {}])
    assert.match(t.refused("TASK_INTERFACE_METHOD_REQUIRED", await t.create({ ...page, ...more })), /必须写 method: method-prototype-ui/);
  // One thing to put right is said as one: taking the other method as well would lose the page 改软件 and its PR.
  const once = (message: string) => { assert.doesNotMatch(message, /要补|必须写 method/); return message; };
  assert.match(once(t.refused("TASK_PARTS_INVALID", await t.create({ ...page, method: "method-change-software", parts: [{ kind: "pull_request" }] }))), /画稿拿不掉，加上 \{"kind":"prototype"\}/);
  once(t.refused("TASK_PARTS_INVALID", await t.create({ ...page, method: "method-change-software", parts: [{ kind: "pull_request" }, { kind: "prototype", without: "小毛病" }] })));
  once(t.refused("TASK_METHOD_PARTS_UNKNOWN", await t.create({ ...page, method: "method-misspelt" })));
  for (const more of [{}, { parts: [{ kind: "pull_request" }] }]) once(t.refused("TASK_METHOD_UNKNOWN", await t.create({ ...page, ...more, method: "method-change-softwre" })));
  t.ok(await t.create({ ...page, method: "method-change-software" }));
  assert.deepEqual(await t.parts(), [prOfPage, drawingOfPage]);
  assert.equal((await t.detail()).revision!.visualEvidence?.affectsInterface, true);
  t.refused("TASK_PARTS_INVALID", await t.update({ parts: [{ kind: "pull_request" }] }));
  // Not a page after all: the drawing that came by itself goes; and it comes back with the page.
  t.ok(await t.update({ affectsInterface: false }));
  assert.deepEqual(await t.parts(), [prOfPage]);
  t.ok(await t.update(page));
  assert.deepEqual(await t.parts(), [prOfPage, drawingOfPage]);
  // A drawing somebody wrote is enough under a page that names nothing, and it cannot be taken off again.
  const own = await pieces();
  own.ok(await own.create({ ...page, method: "method-plain", parts: [{ kind: "prototype" }] }));
  assert.deepEqual(await own.parts(), [{ kind: "prototype", name: "画稿" }]);
  own.refused("TASK_INTERFACE_METHOD_REQUIRED", await own.update({ parts: [] }));
  own.ok(await own.update({ title: "换个标题" }));
  // Two drawings: the page's is the one that was, wherever it stands; not a page any more, the other one stays.
  const two = await pieces(), names = (list: string[]) => ({ parts: [{ kind: "pull_request" }, ...list.map(name => ({ kind: "prototype", name }))] });
  two.ok(await two.create({ ...page, method: "method-change-software", ...names(["首页", "设置页"]) }));
  const marked = async () => (await two.parts())!.filter(part => part.fromMethod).map(part => part.name);
  assert.deepEqual(await marked(), ["PR", "首页"]); two.ok(await two.update(names(["设置页", "首页"]))); assert.deepEqual(await marked(), ["PR", "首页"]);
  two.ok(await two.update({ affectsInterface: false })); assert.deepEqual(await two.parts(), [prOfPage, { kind: "prototype", name: "设置页" }]);
  // Written while the Task stops changing what users see: the page did not ask for that one.
  const asked = await pieces(); asked.ok(await asked.create({ ...page, method: "method-change-software" }));
  asked.ok(await asked.update({ affectsInterface: false, parts: [{ kind: "pull_request" }, { kind: "prototype" }] })); assert.deepEqual(await asked.parts(), [prOfPage, { kind: "prototype", name: "画稿" }]);
  // What somebody wrote before a page asked for its kind is still there when the page goes, whatever happened in between.
  const kept = async (first: Record<string, unknown>, steps: Record<string, unknown>[], name: string) => {
    const task = await pieces(); task.ok(await task.create(first)); for (const step of steps) task.ok(await task.update(step));
    assert.deepEqual((await task.parts())?.filter(part => part.name === name).map(part => part.fromMethod), [undefined], JSON.stringify(steps)); return (await task.parts())!.map(part => part.name); };
  const software = { ...page, method: "method-change-software" }, off = { affectsInterface: false }, both = names(["首页", "设置页"]);
  assert.deepEqual(await kept({ parts: [{ kind: "pull_request" }] }, [{ method: "method-change-software" }, { method: null }], "PR"), ["PR"]);
  assert.deepEqual(await kept({ method: "method-change-software", ...names(["流程图"]) }, [page, off], "流程图"), ["PR", "流程图"]);
  assert.deepEqual(await kept({ ...software, ...both }, [off, page, off], "设置页"), ["PR", "设置页"]);
  assert.deepEqual(await kept({ ...software, ...both }, [names(["设置页", "主页"]), off], "设置页"), ["PR", "设置页"]);
  assert.deepEqual(await kept({ ...software, ...both }, [names(["设置页"]), off], "设置页"), ["PR", "设置页"]);
  // An interface Task from before the rule: a title goes through and adds nothing.
  const old = await pieces({ requireInterfaceMethod: false });
  old.ok(await old.create(page));
  (old.f.service as unknown as { deps: { requireInterfaceMethod?: boolean } }).deps.requireInterfaceMethod = true;
  old.ok(await old.update({ title: "换个标题" }));
  assert.equal(await old.parts(), undefined);
});

test("a Task a Flow takes over brings no drawing by itself, and is told so", async () => {
  const flows = { current: async () => [{ name: "code-change", version: 1, teamVersion: 1, spec: { for: { taskKind: ["defect"] }, checks: [{ id: "check", to: ["check"], required: true }] } }],
    get: async () => null, stepActors: async () => ["checker"], boundStepActors: async () => ["checker"], pick: async () => "checker" };
  const t = await pieces(), transaction = t.f.uow.transaction.bind(t.f.uow), page = { affectsInterface: true, documentIds: [documentId], kind: "defect" };
  t.f.uow.transaction = (project, action) => transaction(project, tx => action(Object.assign(tx, { flows }) as never));
  assert.match(t.refused("TASK_INTERFACE_METHOD_REQUIRED", await t.create({ ...page, method: "method-change-software" })), /由流转 code-change 接走，带不了几样东西，所以画稿不会自动带上/);
  assert.match(t.refused("TASK_PARTS_UNSUPPORTED", await t.create({ ...page, method: "method-change-software", parts: [{ kind: "pull_request" }, { kind: "prototype" }] })), /由流转 code-change 接走/);
  t.ok(await t.create({ ...page, method: "method-prototype-ui" }));
  // Turned into one that changes a page afterwards: the same words.
  const run = (data: Record<string, unknown>) => t.run({ taskId: taskB, title: "搜索搜不到", content: "让人搜得到", acceptance: "搜得到", owner: ownerRoleId, ...data });
  t.ok(await run({ type: "task.create", method: "method-change-software", kind: "defect", affectsInterface: false }));
  assert.match(t.refused("TASK_INTERFACE_METHOD_REQUIRED", await run({ type: "task.update", expectedVersion: 1, reason: "改页面", ...page })), /由流转 code-change 接走/);
});

test("a page whose `parts` names no kind of piece registers nothing, and does not stop a Task already registered with it", async () => {
  const t = await pieces();
  assert.match(t.refused("TASK_METHOD_PARTS_UNKNOWN", await t.create({ method: "method-misspelt" })), /方法「写错了」那一页的 parts 写了不认得的零件：截屏。只认 PR、画稿、文档、链接/);
  t.ok(await t.create({ method: "method-change-software" }));
  pages["method-change-software"]!.unknownParts = ["截屏"];
  try { t.ok(await t.update({ title: "换个标题" })); t.refused("TASK_METHOD_PARTS_UNKNOWN", await t.update({ parts: [{ kind: "pull_request" }, { kind: "link" }] })); }
  finally { delete pages["method-change-software"]!.unknownParts; }
  // `merged` with a page that asks for no PR could never be handed in.
  assert.match(t.refused("TASK_PARTS_INVALID", await t.create({ method: "method-manual", completionBoundary: "merged" }, taskB)), /永远交不成/);
  t.ok(await t.update({ completionBoundary: "merged" }));
});

test("closing a Task whose method is new or on trial asks the configured identity to look once; approved, no method, or the closer being that identity asks nobody", async () => {
  async function closeWith(method: string | undefined, reviewer: string | null = "user") {
    const f = fixture(methods(reviewer));
    const { close } = await deliveredTask(f, "delivered", "repo/result", "r1");
    if (method) {
      const id = f.uow.state.tasks[taskA]!.currentRevisionId;
      f.uow.state.taskRevisions[id] = { ...f.uow.state.taskRevisions[id]!, method };
    }
    assert.equal((await close()).status, "applied");
    return f.uow.requests;
  }
  const trial = await closeWith("method-trial");
  assert.equal(trial.length, 1);
  assert.equal(trial[0]!.requestedFrom, "user"); assert.equal(trial[0]!.requestedBy, principal.actorId); assert.equal(trial[0]!.taskId, taskA);
  assert.equal(trial[0]!.subject, "看一眼结果：Boundary");
  assert.match(trial[0]!.question, /按试行中的方法「照原型改界面」做的/);
  assert.deepEqual(trial[0]!.options, ["是我要的", "不是我要的"]);
  const fresh = await closeWith("new");
  assert.match(fresh[0]!.question, /这类事以前没做过，没有现成方法/);
  assert.equal((await closeWith("method-approved")).length, 0, "an approved method asks nobody");
  assert.equal((await closeWith(undefined)).length, 0, "a Task with no method asks nobody");
  assert.equal((await closeWith("method-trial", null)).length, 0, "no configured identity: nobody is asked");
  assert.equal((await closeWith("method-trial", principal.actorId)).length, 0, "the closer is not asked to look at their own closure");
});

test("a merge Task accepts a new delivery for its bound PR without changing its business input", async () => {
  const f = fixture({ mergeFacts: async () => ({ state: "merged", mainCommit: head, via: "ancestor", detail: "merged" }) });
  await deliveredTask(f, "merged");
  const before = await f.service.getTask(principal, projectId, taskA);
  const submit = (artifactRef: string, artifactRevision: string) => f.service.execute(principal, {
    type: "delivery.record", projectId, operationId: f.operation(), taskId: taskA, expectedVersion: before.task.version,
    artifactRef, artifactRevision, contentHash: "d".repeat(64), technicalResult: "passed", technicalEvidence: "Candidate checks passed", reason: "Reworked",
  });
  const nextHead = "b".repeat(40);
  for (const [ref, revision, code] of [[pr.replace("/12", "/13"), nextHead, "TASK_PR_MISMATCH"],
    [pr.replace("/repo/", "/other/"), nextHead, "TASK_PR_MISMATCH"], [pr, "bbbbbbbb", "MERGE_NOT_VERIFIABLE"]] as const) {
    const outcome = await submit(ref, revision);
    assert.equal(outcome.status === "rejected" && outcome.code, code);
  }
  assert.equal((await submit(pr, nextHead)).status, "applied");
  const after = await f.service.getTask(principal, projectId, taskA);
  assert.equal(after.task.contentRevisionId, before.task.contentRevisionId);
  assert.equal(after.task.state, "in_progress");
  assert.deepEqual(after.deliveries?.map(d => d.artifactRevision), [head, nextHead]);
  assert.equal(after.completion?.pullRequest, 12);
  assert.equal(after.completion?.head, nextHead);
  const deliveryId = after.deliveries!.at(-1)!.id;
  const close = () => f.service.execute(principal, { type: "task.close", projectId, operationId: f.operation(), taskId: taskA,
    expectedVersion: after.task.version, deliveryId, acceptanceResult: "met", acceptanceEvidence: "Checked", reason: "Done" });
  const premature = await close();
  assert.equal(premature.status === "rejected" && premature.code, "USE_NOT_OBSERVED");
  const observer = { ...principal, actorId: "reviewer" };
  const observe = (id: string) => f.service.execute(observer, { type: "observation.record", projectId, operationId: f.operation(), taskId: taskA,
    deliveryId: id, observer: observer.actorId, observerKind: "agent", result: "used", evidence: "Verified candidate", reason: "Passed", conditionResults: allPassed });
  const stale = await observe(before.deliveries![0]!.id);
  assert.equal(stale.status === "rejected" && stale.code, "STALE_DELIVERY");
  assert.equal((await observe(deliveryId)).status, "applied");
  assert.equal((await close()).status, "applied");
});

test("release before acceptance conflicts with merged completion on create and update", async () => {
  const f = fixture();
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  const fields = { projectId, taskId: taskA, title: "Candidate", content: "Scope", acceptance: "Checked", owner: ownerRoleId };
  const conflict = await f.service.execute(principal, { ...fields, type: "task.create", operationId: f.operation(), completionBoundary: "merged", acceptancePrecondition: "release" });
  assert.equal(conflict.status === "rejected" && conflict.code, "ACCEPTANCE_PRECONDITION_CONFLICT");
  assert.match(conflict.status === "rejected" ? conflict.message : "", /release.*发布/);
  assert.equal((await f.service.execute(principal, { ...fields, type: "task.create", operationId: f.operation(), completionBoundary: "merged" })).status, "applied");
  const update = await f.service.execute(principal, { ...fields, type: "task.update", operationId: f.operation(), expectedVersion: 1,
    acceptancePrecondition: "release", reason: "Change precondition" });
  assert.equal(update.status === "rejected" && update.code, "ACCEPTANCE_PRECONDITION_CONFLICT");
  assert.equal((await f.service.execute(principal, { ...fields, taskId: taskB, type: "task.create", operationId: f.operation(),
    completionBoundary: "delivered", acceptancePrecondition: "release" })).status, "applied");
});

test("inconsistent historical PR identities block redelivery, completion readback and closure", async () => {
  const f = fixture({mergeFacts: async () => { throw new Error("unbound mirror must not be read"); }});
  const {close} = await deliveredTask(f, "merged");
  const latest = f.uow.state.deliveries[0]!;
  f.uow.state.deliveries.unshift({...latest, id: f.operation(), artifactRef: pr.replace("owner/repo", "other/repo") + "/files#diff-abcd"});
  const completion = (await f.service.getTask(principal, projectId, taskA)).completion;
  assert.equal(completion?.met, null);
  assert.match(completion!.reason, /历史交付/);
  const result = await close();
  assert.equal(result.status === "rejected" && result.code, "TASK_PR_MISMATCH");
  const next = await f.service.execute(principal, {type: "delivery.record", projectId, taskId: taskA, expectedVersion: 3,
    operationId: f.operation(), artifactRef: pr, artifactRevision: "e".repeat(40), technicalResult: "passed",
    contentHash: "d".repeat(64), technicalEvidence: "new candidate", reason: "try redelivery"});
  assert.equal(next.status === "rejected" && next.code, "TASK_PR_MISMATCH");
});

test("an unresolved passed historical delivery cannot bind a new repository by its next submission", async () => {
  const f = fixture({ mergeFacts: async () => { throw new Error("unbound mirror must not be read"); } });
  const {close} = await deliveredTask(f, "merged");
  const latest = f.uow.state.deliveries[0]!;
  f.uow.state.deliveries.unshift({...latest, id: f.operation(), artifactRef: "#12"});
  const detail = await f.service.getTask(principal, projectId, taskA);
  assert.equal(detail.completion?.met, null);
  assert.match(detail.completion!.reason, /核对任务绑定/);
  const closed = await close();
  assert.equal(closed.status === "rejected" && closed.code, "MERGE_NOT_VERIFIABLE");
  const attempted = await f.service.execute(principal, {type: "delivery.record", projectId, taskId: taskA,
    operationId: f.operation(), expectedVersion: detail.task.version, artifactRef: pr, artifactRevision: head,
    contentHash: "e".repeat(64), technicalResult: "passed", technicalEvidence: "candidate", reason: "resubmit"});
  assert.equal(attempted.status === "rejected" && attempted.code, "TASK_PR_MISMATCH");
});

/** As the coordinator runs it: it can look up who is a person. Commands come in through the command entry (`written`) unless said otherwise. */
function signable() {
  const f = fixture({ isHumanActor: async (_project, actorId) => actorId === "real-user" || actorId === "other-user" });
  const run = (as: Principal, command: Record<string, unknown>, written = true) =>
    f.service.execute(as, { projectId, operationId: f.operation(), ...command } as never, [], undefined, undefined, written);
  const create = (fields: Record<string, unknown>, written = true) => run(principal, { type: "task.create", taskId: taskA, title: "Check", content: "Deliver",
    acceptance: "It works", owner: ownerRoleId, ...fields }, written);
  const update = (expectedVersion: number, fields: Record<string, unknown>, as: Principal = principal) => run(as, { type: "task.update", taskId: taskA, expectedVersion,
    title: "Check", content: "Deliver", acceptance: "It works", owner: ownerRoleId, reason: "Change", ...fields });
  const project = () => run(principal, { type: "project.create", title: "Project" });
  return { ...f, run, create, update, project };
}
const refusal = (result: Awaited<ReturnType<ReturnType<typeof signable>["create"]>>) =>
  result.status === "rejected" ? { code: result.code, message: result.message } : { code: result.status, message: "" };
const realUser: Principal = { actorId: "real-user", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true, identityKind: "human" };

test("task.create refuses a person named to accept what only an agent may sign for, and gives the lines to write instead", async () => {
  const f = signable();
  await f.project();
  for (const target of [undefined, "leader", "business_session", "named_agent"]) {
    const refused = refusal(await f.create({ consumer: "real-user", ...(target && { acceptanceTarget: target }) }));
    assert.equal(refused.code, "ACCEPTANCE_UNSIGNABLE", String(target));
    assert.match(refused.message, /real-user.*真人/);
    assert.ok(refused.message.includes(`"acceptanceTarget": "human",\n"acceptancePurpose": "acceptance"`), refused.message);
  }
  assert.equal(f.uow.state.tasks[taskA], undefined, "nothing is saved");
  // The two lines copied as they stand are enough.
  assert.equal(refusal(await f.create({ consumer: "real-user", acceptanceTarget: "human", acceptancePurpose: "acceptance" })).code, "applied");
});

test("task.create refuses a person asked without saying for what, also when nothing else is wrong", async () => {
  const f = signable();
  await f.project();
  const refused = refusal(await f.create({ consumer: "real-user", acceptanceTarget: "human" }));
  assert.equal(refused.code, "ACCEPTANCE_UNSIGNABLE");
  assert.match(refused.message, /没写请他做什么/);
  assert.ok(refused.message.includes(`"acceptanceTarget": "human",\n"acceptancePurpose": "acceptance"`), refused.message);
  // Asking for an opinion instead takes a question at the head of the body: the block is given in the form that is read.
  const named = refusal(await f.create({ consumer: "real-user" })).message;
  for (const message of [refused.message, named]) {
    // Copied to the letter, up to where the body goes on: the blank line after the question is part of it, and one can see it is there.
    const [, block] = /(## 请你给意见\n[^]+)（原来的正文接在这里）\n/.exec(message) ?? [];
    assert.ok(block && taskOpinionPrompt(`${block}Deliver`), message);
  }
  assert.equal(refusal(await f.create({ consumer: "real-user", acceptanceTarget: "human", acceptancePurpose: "opinion" })).code, "applied");
});

test("an acceptance nobody could give is told together with the other things to fix", async () => {
  const f = fixture({ isHumanActor: async (_project, actorId) => actorId === "real-user", requireCompletionBoundary: true, requireInterfaceDeclaration: true });
  await f.service.execute(principal, { type: "project.create", projectId, operationId: f.operation(), title: "Project" });
  const refused = refusal(await f.service.execute(principal, { type: "task.create", projectId, operationId: f.operation(), taskId: taskA, title: "Check",
    content: "Deliver", acceptance: "It works", owner: ownerRoleId, consumer: "real-user" }, [], undefined, undefined, true));
  assert.match(refused.message, /有 3 处要补/);
  for (const code of ["TASK_INTERFACE_DECLARATION_REQUIRED", "ACCEPTANCE_UNSIGNABLE", "COMPLETION_BOUNDARY_REQUIRED"]) assert.ok(refused.message.includes(`[${code}]`), refused.message);
});

test("an agent consumer, one nobody can place, none at all and a decision-only Task are registered as before", async () => {
  for (const fields of [{ consumer: "dev-check", acceptanceTarget: "named_agent" }, { consumer: "nobody-knows" }, {}]) {
    const f = signable();
    await f.project();
    assert.equal(refusal(await f.create(fields)).code, "applied", JSON.stringify(fields));
  }
  // The coordinator's own Tasks (a defect card, a trial review) are not refused: nobody would see it, and the Task would be lost.
  const own = signable();
  await own.project();
  assert.equal(refusal(await own.create({ consumer: "real-user" }, false)).code, "applied");
  // A host that cannot tell who is a person refuses nothing.
  const old = fixture();
  await old.service.execute(principal, { type: "project.create", projectId, operationId: old.operation(), title: "Project" });
  assert.equal(refusal(await old.service.execute(principal, { type: "task.create", projectId, operationId: old.operation(), taskId: taskA, title: "Check",
    content: "Deliver", acceptance: "It works", owner: ownerRoleId, consumer: "real-user" }, [], undefined, undefined, true)).code, "applied");
});

test("a Task a Flow takes over is not refused for the person it names", async () => {
  const flows = { current: async () => [{ name: "code-change", version: 1, teamVersion: 1, spec: { for: { taskKind: ["defect"] }, checks: [{ id: "check", to: ["check"], required: true }] } }],
    get: async () => null, stepActors: async () => ["real-user"], boundStepActors: async () => ["real-user"], pick: async () => "real-user" };
  const f = signable();
  await f.project();
  const transaction = f.uow.transaction.bind(f.uow);
  f.uow.transaction = (project, action) => transaction(project, tx => action(Object.assign(tx, { flows }) as never));
  assert.equal(refusal(await f.create({ consumer: "real-user", kind: "research" })).code, "ACCEPTANCE_UNSIGNABLE", "a kind the Flow does not claim");
  assert.equal(refusal(await f.create({ consumer: "real-user", kind: "defect" })).code, "applied");
  assert.equal(f.uow.state.proposals.at(-1)?.flowName, "code-change");
});

test("task.update looks at who accepts only when that changes", async () => {
  const f = signable();
  await f.project();
  // A Task written before the rule, wrong in the first way.
  assert.equal(refusal(await f.create({ consumer: "real-user" }, false)).code, "applied");
  assert.equal(refusal(await f.update(1, { title: "Another title" })).code, "applied", "its title can still be changed");
  assert.equal(refusal(await f.update(2, { consumer: "real-user", acceptanceTarget: null })).code, "applied", "written again as it was");
  const other = refusal(await f.update(3, { consumer: "other-user" }));
  assert.equal(other.code, "ACCEPTANCE_UNSIGNABLE");
  assert.match(other.message, /other-user/);
  // Half of the two lines is still an acceptance that says nothing.
  assert.match(refusal(await f.update(3, { acceptanceTarget: "human" })).message, /没写请他做什么/);
  assert.equal(refusal(await f.update(3, { acceptanceTarget: "human", acceptancePurpose: "acceptance" })).code, "applied");
  assert.equal(refusal(await f.update(4, { title: "Third title" })).code, "applied");
  // Taking the purpose off again, or handing it to an agent while still naming the person, is refused; naming nobody is not.
  assert.equal(refusal(await f.update(5, { acceptancePurpose: null })).code, "ACCEPTANCE_UNSIGNABLE");
  assert.equal(refusal(await f.update(5, { acceptanceTarget: null }, realUser)).code, "ACCEPTANCE_UNSIGNABLE");
  assert.equal(refusal(await f.update(5, { acceptanceTarget: null, consumer: null }, realUser)).code, "applied");
});

test("task.update looks again when one agent target takes the place of another, also on a Task a Flow has let go of", async () => {
  const f = signable();
  await f.project();
  assert.equal(refusal(await f.create({ consumer: "real-user" }, false)).code, "applied");
  for (const [n, acceptanceTarget] of ["leader", "business_session", "named_agent"].entries())
    assert.equal(refusal(await f.update(1, { acceptanceTarget })).code, "ACCEPTANCE_UNSIGNABLE", `${n} ${acceptanceTarget}`);
  assert.equal(refusal(await f.update(1, { title: "Another title" })).code, "applied");

  const flows = { current: async () => [{ name: "code-change", version: 1, teamVersion: 1, spec: { for: { taskKind: ["defect"] }, checks: [{ id: "check", to: ["check"], required: true }] } }],
    get: async () => null, stepActors: async () => ["real-user"], boundStepActors: async () => ["real-user"], pick: async () => "real-user" };
  const g = signable();
  await g.project();
  const transaction = g.uow.transaction.bind(g.uow);
  g.uow.transaction = (project, action) => transaction(project, tx => action(Object.assign(tx, { flows }) as never));
  assert.equal(refusal(await g.create({ consumer: "real-user", kind: "defect" })).code, "applied");
  assert.equal(refusal(await g.update(1, { kind: "defect", acceptanceTarget: "leader" })).code, "ACCEPTANCE_UNSIGNABLE", "naming another target lets go of the Flow and leaves a person no one can sign for");
});

test("an old Task that asks a person without saying for what can still be edited, and mended with one field", async () => {
  const f = signable();
  await f.project();
  assert.equal(refusal(await f.create({ consumer: "real-user", acceptanceTarget: "human" }, false)).code, "applied");
  assert.equal(refusal(await f.update(1, { content: "Deliver this" })).code, "applied");
  assert.equal(refusal(await f.update(2, { acceptancePurpose: "acceptance" })).code, "applied");
  assert.equal(f.uow.state.proposals.at(-1)?.acceptancePurpose, "acceptance");
});

test("the service tells a schedule who is a person as well", async () => {
  const f = signable();
  await f.project();
  const schedule = (consumer: string) => f.run(principal, { type: "schedule.create", scheduleId: "00000000-0000-4000-8000-000000000970", revisionId: "00000000-0000-4000-8000-000000000971", timezone: "UTC",
    rule: { kind: "daily", localTime: "09:00" }, misfire: { kind: "skip" }, overlap: "skip", watermarkUtc: "2026-10-20T00:00:00.000Z", state: "active", reason: "Daily",
    template: { title: "Daily", content: "Review", acceptance: "Evidence", owner: ownerRoleId, consumer },
    authorization: { scopeId: "scope:daily", roleId: ownerRoleId, authorizedBy: principal.actorId, expiresAtUtc: null } });
  assert.equal(refusal(await schedule("real-user")).code, "ACCEPTANCE_UNSIGNABLE");
  assert.equal(refusal(await schedule("dev-check")).code, "applied");
});

test("a person cannot sign for a Task an agent is to accept by saying an agent looked", async () => {
  const f = signable();
  await f.project();
  await f.create({ consumer: "real-user" }, false);
  await f.run(principal, { type: "task.start", taskId: taskA, expectedVersion: 1, reason: "Start" });
  const delivery = await f.run(principal, { type: "delivery.record", taskId: taskA, expectedVersion: 2, artifactRef: "repo/check", artifactRevision: "abc123",
    contentHash: "a".repeat(64), technicalResult: "passed", technicalEvidence: "Fixture passed", reason: "Ready" });
  for (const observerKind of ["agent", "human"])
    assert.equal(refusal(await f.run(realUser, { type: "observation.record", taskId: taskA, deliveryId: delivery.status === "applied" ? delivery.revisionId! : "",
      observer: "real-user", observerKind, result: "notUsed", evidence: "Opened it", reason: "Checked" })).code, "INDEPENDENT_OBSERVER_REQUIRED", observerKind);
});
