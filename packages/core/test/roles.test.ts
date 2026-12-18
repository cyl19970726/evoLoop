import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Principal } from "@evoloop/contracts";
import type { RoleCommand, RoleProposal, RoleTransaction } from "@evoloop/contracts/roles";
import { applyRole, RoleRuleError } from "../src/roles/index.js";

const projectId = randomUUID(), roleId = randomUUID(), taskId = randomUUID();
const principal: Principal = { actorId: "manager", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
const nowUtc = "2026-10-20T09:00:00.000Z";
const proposal: RoleProposal = {
  title: "Release stewardship", goal: "Own release health", independentResponsibility: "Judge readiness across releases", ownerScope: "this project releases",
  inputs: ["release plan"], writableAssets: ["release notes"], deliverables: ["release decision"], triggers: ["candidate release"], workflow: "Inspect, test and review", handoffBoundary: "handoff to product owner",
  evidence: [
    { kind: "rework", observation: "three repeated release failures", sourceRef: "task:failures", observedAtUtc: nowUtc },
    { kind: "effect", observation: "release blocked users", sourceRef: "review:consumer", observedAtUtc: nowUtc },
    { kind: "cost", observation: "six hours of recovery", sourceRef: "run:cost", observedAtUtc: nowUtc },
  ],
  alternatives: ["method", "knowledge", "another-instance", "temporary-assignment"].map(kind => ({ kind: kind as RoleProposal["alternatives"][number]["kind"], assessment: `${kind} does not own ongoing release judgement`, estimatedCost: "one day" })),
  firstTaskId: taskId, baseline: "three failures per month", expectedEffect: "fewer failures", costLimit: "two hours per release", trialDays: 14, reviewAtUtc: "2026-10-27T09:00:00.000Z", exitCriteria: "retire if no improvement",
};
const command = (overrides: Partial<Extract<RoleCommand, { type: "role.propose" }>> = {}): RoleCommand => ({ type: "role.propose", projectId, operationId: randomUUID(), roleId, proposal, ...overrides });
const tx = { getTask: async () => ({ id: taskId, owner: "manager", version: 1, state: "proposed" }), createRole: async () => {} } as unknown as RoleTransaction;

test("role proposal requires observed evidence, all alternatives and bounded trial", async () => {
  const context = { nowUtc, nextId: randomUUID };
  await assert.rejects(() => applyRole(tx, principal, command({ proposal: { ...proposal, evidence: [] } }), context), (error: unknown) => error instanceof RoleRuleError && error.code === "INVALID_COMMAND");
  await assert.rejects(() => applyRole(tx, principal, command({ proposal: { ...proposal, alternatives: proposal.alternatives.slice(0, 3) } }), context), (error: unknown) => error instanceof RoleRuleError && error.code === "INVALID_COMMAND");
  await assert.rejects(() => applyRole(tx, principal, command({ proposal: { ...proposal, reviewAtUtc: "2026-11-20T09:00:00.000Z" } }), context), (error: unknown) => error instanceof RoleRuleError && error.code === "INVALID_TRIAL");
  assert.equal((await applyRole(tx, principal, command(), context)).version, 1);
});

test("module writers cannot propose; project management can propose and decide", async () => {
  const writer = { ...principal, permissions: ["task", "document", "session"] as Principal["permissions"], decisions: false };
  await assert.rejects(() => applyRole(tx, writer, command(), { nowUtc, nextId: randomUUID }), (error: unknown) => error instanceof RoleRuleError && error.code === "FORBIDDEN");
  assert.equal((await applyRole(tx, principal, command(), { nowUtc, nextId: randomUUID })).version, 1);
  await assert.rejects(() => applyRole(tx, { ...principal, projectIds: [] }, command(), { nowUtc, nextId: randomUUID }), (error: unknown) => error instanceof RoleRuleError && error.code === "FORBIDDEN");
});

test("reviewer classification appends a Role revision with CAS and keeps proposal evidence", async () => {
  let current: any = { projectId, id: roleId, version: 2, currentRevisionId: randomUUID(), state: "active",
    proposal, proposedBy: "manager", createdAtUtc: nowUtc, trialStartedAtUtc: nowUtc,
    reviewAtUtc: proposal.reviewAtUtc, mergeTargetRoleId: null };
  const history: any[] = [];
  const store = { getRole: async () => current, advanceRole: async (value: typeof current, _expected: number, revision: unknown) => {
    current=value; history.push(revision);
  } } as unknown as RoleTransaction;
  const classify: RoleCommand={type:"role.classify",projectId,operationId:randomUUID(),roleId,
    expectedVersion:2,roleClass:"business",reason:"reviewed responsibility"};
  const result=await applyRole(store,principal,classify,{nowUtc,nextId:randomUUID});
  assert.equal(result.version,3);
  assert.equal(current.proposal.roleClass,"business");
  assert.deepEqual(history[0].proposal.evidence,proposal.evidence);
  await assert.rejects(()=>applyRole(store,principal,classify,{nowUtc,nextId:randomUUID}),
    (error:unknown)=>error instanceof RoleRuleError&&error.code==="VERSION_CONFLICT");
});

test("class change rejects an inherited incompatible template until explicitly cleared", async () => {
  const originalProposal: RoleProposal = { ...proposal, roleClass: "system", templateKey: "lead" };
  let current: any = { projectId, id: roleId, version: 2, currentRevisionId: randomUUID(), state: "active",
    proposal: originalProposal, proposedBy: "manager", createdAtUtc: nowUtc, trialStartedAtUtc: nowUtc,
    reviewAtUtc: proposal.reviewAtUtc, mergeTargetRoleId: null };
  const originalRevisionId = current.currentRevisionId;
  const history: any[] = [];
  const store = { getRole: async () => current, advanceRole: async (value: typeof current, _expected: number, revision: unknown) => {
    current=value; history.push(revision);
  } } as unknown as RoleTransaction;
  const change: RoleCommand={type:"role.classify",projectId,operationId:randomUUID(),roleId,
    expectedVersion:2,roleClass:"business",reason:"responsibility review"};
  await assert.rejects(()=>applyRole(store,principal,change,{nowUtc,nextId:randomUUID}),
    (error:unknown)=>error instanceof RoleRuleError&&error.code==="INVALID_CLASS");
  assert.equal(current.version,2);
  assert.equal(current.currentRevisionId,originalRevisionId);
  assert.equal(history.length,0);
  const applied=await applyRole(store,principal,{...change,templateKey:null},{nowUtc,nextId:randomUUID});
  assert.equal(applied.version,3);
  assert.equal(current.proposal.roleClass,"business");
  assert.equal(current.proposal.templateKey,undefined);
  assert.deepEqual(history[0].proposal.evidence,originalProposal.evidence);
  assert.equal(originalProposal.roleClass,"system");
  assert.equal(originalProposal.templateKey,"lead");
});

test("proposal cannot associate a template without a matching class", async () => {
  const context={nowUtc,nextId:randomUUID};
  for (const invalid of [{...proposal,templateKey:"lead" as const},
    {...proposal,roleClass:"business" as const,templateKey:"lead" as const}]) {
    await assert.rejects(()=>applyRole(tx,principal,command({proposal:invalid}),context),
      (error:unknown)=>error instanceof RoleRuleError&&error.code==="INVALID_CLASS");
  }
});

test("role.revise appends one candidate revision to the same Role and touches nothing else", async () => {
  const writer = { ...principal, permissions: ["task", "document", "session"] as Principal["permissions"] };
  let current: any = { projectId, id: roleId, version: 3, currentRevisionId: randomUUID(), state: "trial", proposal, proposedBy: "manager",
    createdAtUtc: "2026-10-01T00:00:00.000Z", trialStartedAtUtc: "2026-10-02T00:00:00.000Z", reviewAtUtc: proposal.reviewAtUtc, mergeTargetRoleId: null };
  const advanced: Array<{ expected: number; revision: any }> = [];
  let created = 0;
  const store = { getRole: async () => current, getTask: async () => ({ id: taskId, owner: "manager", version: 1, state: "in_progress" }),
    createRole: async () => { created += 1; }, advanceRole: async (value: any, expected: number, revision: any) => { current = value; advanced.push({ expected, revision }); } } as unknown as RoleTransaction;
  const revised: RoleProposal = { ...proposal, title: "Release stewardship v2", goal: "Own release and rollback health" };
  const revise = (overrides: Record<string, unknown> = {}) => ({ type: "role.revise", projectId, operationId: randomUUID(), roleId, expectedVersion: 3, proposal: revised, ...overrides }) as RoleCommand;
  const before = current;
  // Like every Role command except role.propose, a revision needs review permission; a writer alone is refused.
  await assert.rejects(() => applyRole(store, writer, revise(), { nowUtc, nextId: randomUUID }), (error: unknown) => error instanceof RoleRuleError && error.code === "FORBIDDEN");
  assert.equal(advanced.length, 0);
  const result = await applyRole(store, principal, revise({ reason: "tighten scope" }), { nowUtc, nextId: randomUUID });
  assert.equal(created, 0, "no new Role row");
  assert.deepEqual([result.entityId, result.version], [roleId, 4]);
  assert.deepEqual([current.id, current.version, current.state, current.proposal.title, current.reviewAtUtc], [roleId, 4, "candidate", "Release stewardship v2", revised.reviewAtUtc]);
  assert.equal(current.trialStartedAtUtc, before.trialStartedAtUtc, "the earlier trial start is kept");
  assert.equal(current.createdAtUtc, before.createdAtUtc);
  assert.equal(current.proposedBy, before.proposedBy);
  assert.equal(advanced.length, 1);
  assert.equal(advanced[0]!.expected, 3, "compare-and-set on the version the caller saw");
  assert.deepEqual([advanced[0]!.revision.version, advanced[0]!.revision.state, advanced[0]!.revision.reason, advanced[0]!.revision.id === before.currentRevisionId], [4, "candidate", "tighten scope", false]);
  assert.equal(advanced[0]!.revision.proposal.goal, "Own release and rollback health");
  assert.equal(result.revisionId, current.currentRevisionId);
  // Without a reason the revision says what it is.
  current = { ...before, version: 3 };
  await applyRole(store, principal, revise(), { nowUtc, nextId: randomUUID });
  assert.equal(advanced[1]!.revision.reason, "revised proposal");
});

test("role.revise refuses a stale version, a missing Role, a closed Role, and a proposal that fails the propose rules", async () => {
  const base: any = { projectId, id: roleId, version: 3, currentRevisionId: randomUUID(), state: "trial", proposal, proposedBy: "manager",
    createdAtUtc: nowUtc, trialStartedAtUtc: nowUtc, reviewAtUtc: proposal.reviewAtUtc, mergeTargetRoleId: null };
  let role: any = base, firstTask: any = { id: taskId, owner: "manager", version: 1, state: "todo" }, advanced = 0;
  const store = { getRole: async () => role, getTask: async () => firstTask, advanceRole: async () => { advanced += 1; } } as unknown as RoleTransaction;
  const revise = (overrides: Record<string, unknown> = {}) => ({ type: "role.revise", projectId, operationId: randomUUID(), roleId, expectedVersion: 3, proposal, ...overrides }) as RoleCommand;
  const rejects = async (command: RoleCommand, code: string, version?: number) => assert.rejects(() => applyRole(store, principal, command, { nowUtc, nextId: randomUUID }),
    (error: unknown) => error instanceof RoleRuleError && error.code === code && (version === undefined || error.currentVersion === version), code);
  await rejects(revise({ expectedVersion: 2 }), "VERSION_CONFLICT", 3);
  role = null; await rejects(revise(), "NOT_FOUND");
  for (const state of ["retired", "rejected", "deferred", "retirement-pending"]) { role = { ...base, state }; await rejects(revise(), "INVALID_STATE"); }
  role = base;
  for (const state of ["done", "cancelled"]) { firstTask = { ...firstTask, state }; await rejects(revise(), "INVALID_FIRST_TASK"); }
  firstTask = null; await rejects(revise(), "INVALID_FIRST_TASK");
  firstTask = { id: taskId, owner: "manager", version: 1, state: "todo" };
  await rejects(revise({ proposal: { ...proposal, reviewAtUtc: "2026-10-19T09:00:00.000Z" } }), "INVALID_TRIAL");
  await rejects(revise({ proposal: { ...proposal, reviewAtUtc: "2027-01-01T09:00:00.000Z" } }), "INVALID_TRIAL");
  await rejects(revise({ proposal: { ...proposal, templateKey: "lead" } }), "INVALID_CLASS");
  await rejects(revise({ proposal: { ...proposal, templateKey: "lead", roleClass: "business" } }), "INVALID_CLASS");
  await rejects(revise({ proposal: { ...proposal, evidence: [] } }), "INVALID_COMMAND");
  await rejects(revise({ extra: true }), "INVALID_COMMAND");
  await assert.rejects(() => applyRole(store, { ...principal, projectIds: [] }, revise(), { nowUtc, nextId: randomUUID }), (error: unknown) => error instanceof RoleRuleError && error.code === "FORBIDDEN");
  assert.equal(advanced, 0, "nothing was written by any refused revision");
  // A candidate, trial or active Role can be revised.
  for (const state of ["candidate", "trial", "active"]) { role = { ...base, state }; await applyRole(store, principal, revise(), { nowUtc, nextId: randomUUID }); }
  assert.equal(advanced, 3);
});

test("the bootstrapped first Role is revised without a first Task; every other Role still names one", async () => {
  const { firstTaskId: _first, ...rest } = proposal;
  const bootstrapped = { ...rest, templateKey: "lead" as const, roleClass: "system" as const };
  let role: any = { projectId, id: roleId, version: 5, currentRevisionId: randomUUID(), state: "active", proposal: { ...bootstrapped, title: "Leader" },
    proposedBy: "owner", createdAtUtc: nowUtc, trialStartedAtUtc: nowUtc, reviewAtUtc: proposal.reviewAtUtc, mergeTargetRoleId: null };
  let taskReads = 0;
  const store = { getRole: async () => role, getTask: async () => { taskReads += 1; return null; },
    advanceRole: async (value: any) => { role = value; } } as unknown as RoleTransaction;
  const revise = (next: Record<string, unknown>) => ({ type: "role.revise", projectId, operationId: randomUUID(), roleId, expectedVersion: role.version,
    proposal: next, reason: "rewrite the Leader's duties" }) as RoleCommand;
  const result = await applyRole(store, principal, revise({ ...bootstrapped, title: "Leader", goal: "Arrange the work; let the Flow dispatch checks" }), { nowUtc, nextId: randomUUID });
  assert.deepEqual([result.version, role.state, role.proposal.goal, "firstTaskId" in role.proposal, taskReads],
    [6, "candidate", "Arrange the work; let the Flow dispatch checks", false, 0]);
  // The shape rules still apply to it.
  await assert.rejects(() => applyRole(store, principal, revise({ ...bootstrapped, reviewAtUtc: "2026-10-19T09:00:00.000Z" }), { nowUtc, nextId: randomUUID }),
    (error: unknown) => error instanceof RoleRuleError && error.code === "INVALID_TRIAL");
  // Without a first Task the revision stays the system Lead: it cannot turn the Leader into a business Role.
  for (const changed of [{ ...bootstrapped, roleClass: "business" }, { ...bootstrapped, templateKey: "architecture", roleClass: "business" },
    { ...bootstrapped, templateKey: undefined, roleClass: undefined }])
    await assert.rejects(() => applyRole(store, principal, revise(changed), { nowUtc, nextId: randomUUID }),
      (error: unknown) => error instanceof RoleRuleError && error.code === "INVALID_BOOTSTRAP_ROLE");
  // An empty firstTaskId is not a Task id: the command itself is refused.
  await assert.rejects(() => applyRole(store, principal, revise({ ...bootstrapped, roleClass: "business", firstTaskId: "" }), { nowUtc, nextId: randomUUID }),
    (error: unknown) => error instanceof RoleRuleError && error.code === "INVALID_COMMAND");
  // A Role that has a first Task cannot drop it in a revision.
  role = { ...role, proposal };
  await assert.rejects(() => applyRole(store, principal, revise(bootstrapped), { nowUtc, nextId: randomUUID }),
    (error: unknown) => error instanceof RoleRuleError && error.code === "FIRST_TASK_REQUIRED");
});

test("rejecting a revision returns a once-accepted Role to its last accepted state; a first proposal still closes", async () => {
  const accepted: RoleProposal = { ...proposal, title: "Accepted text" };
  const live: any = { projectId, id: roleId, version: 4, currentRevisionId: randomUUID(), state: "candidate", proposal: { ...proposal, title: "Pending text" },
    proposedBy: "manager", createdAtUtc: nowUtc, trialStartedAtUtc: "2026-10-10T00:00:00.000Z", reviewAtUtc: "2026-10-30T09:00:00.000Z", mergeTargetRoleId: null };
  const history = [
    { version: 1, state: "candidate", proposal: accepted, reviewAtUtc: proposal.reviewAtUtc },
    { version: 2, state: "trial", proposal: accepted, reviewAtUtc: proposal.reviewAtUtc },
    { version: 3, state: "active", proposal: { ...accepted, roleClass: "business" }, reviewAtUtc: "2026-10-28T09:00:00.000Z" },
    { version: 4, state: "candidate", proposal: live.proposal, reviewAtUtc: live.reviewAtUtc },
  ].map(item => ({ projectId, roleId, id: randomUUID(), actorId: "manager", reason: "r", createdAtUtc: nowUtc, mergeTargetRoleId: null, ...item }));
  let current: any = live, reads = 0;
  const decisions: any[] = [];
  const store = { getRole: async () => current,
    getLastStandingRevision: async () => { reads += 1; return history.filter(item => item.state === "trial" || item.state === "active").at(-1) ?? null; },
    advanceRole: async (value: any) => { current = value; }, addDecision: async (value: any) => { decisions.push(value); } } as unknown as RoleTransaction;
  const decide = (decision: "reject" | "defer" | "accept-trial", expectedVersion = 4) =>
    ({ type: "role.decide", projectId, operationId: randomUUID(), roleId, expectedVersion, decision, reason: "decided" }) as RoleCommand;

  await applyRole(store, principal, decide("reject"), { nowUtc, nextId: randomUUID });
  assert.deepEqual([current.version, current.state, current.proposal, current.reviewAtUtc, current.trialStartedAtUtc],
    [5, "active", history[2]!.proposal, "2026-10-28T09:00:00.000Z", live.trialStartedAtUtc]);
  assert.equal(decisions[0].decision, "reject");
  assert.equal(decisions[0].revisionId, current.currentRevisionId);

  current = live;
  await applyRole(store, principal, decide("defer"), { nowUtc, nextId: randomUUID });
  assert.deepEqual([current.state, current.proposal.title], ["deferred", "Pending text"], "a deferred revision stays pending");
  assert.equal(reads, 1, "only a reject reads the history");

  current = { ...live, trialStartedAtUtc: null };
  await applyRole(store, principal, decide("reject"), { nowUtc, nextId: randomUUID });
  assert.deepEqual([current.state, current.proposal.title], ["rejected", "Pending text"], "a never-accepted proposal is closed");
  assert.equal(reads, 1);
});
