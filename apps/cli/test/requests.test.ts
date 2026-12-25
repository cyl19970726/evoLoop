import assert from "node:assert/strict";
import test from "node:test";
import { prepareRequest, requestSchema, requestTypes, RequestInputError } from "../src/requests.ts";

const project = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const operation = "00000000-0000-4000-8000-000000000003";
const target = "00000000-0000-4000-8000-000000000004";
const receipt = "00000000-0000-4000-8000-000000000005";
const revision = "00000000-0000-4000-8000-000000000006";
const sha = "a".repeat(64);

test("registry exposes every bounded named route and target/body requirements", () => {
  const names = (requestTypes() as Array<{ name: string; requiredBodyKeys: string[]; targetId: string | null }>);
  assert.deepEqual(names.map(item => item.name), [
    "document.import", "knowledge.propose", "knowledge.review", "knowledge.publish", "knowledge.reconcile", "knowledge.retract-source",
    "reference.git-register", "reference.formal-decide", "reference.task-decide",
    "work.plan.set", "work.dependencies.set", "work.review.set", "leader.notice.recover",
    "acceptance.assign", "acceptance.read", "acceptance.observe", "acceptance.queue.change", "acceptance.release", "session.retirement.approve",
    "runtime.reconcile", "runtime.recover", "runtime.compact.start", "runtime.compact.reconcile", "ordinary.submit",
  ]);
  assert.ok(names.find(item => item.name === "document.import")?.requiredBodyKeys.includes("command.operationId"));
  assert.equal(names.find(item => item.name === "knowledge.reconcile")?.targetId, "original publish operationId");
  assert.ok(names.find(item => item.name === "reference.task-decide")?.requiredBodyKeys.includes("expectedHeadVersion"));
  assert.equal(names.find(item => item.name === "acceptance.assign")?.targetId,"taskId");
  assert.equal(names.find(item => item.name === "acceptance.read")?.targetId,"relayId");
  assert.equal(names.find(item => item.name === "acceptance.observe")?.targetId,"relayId");
  assert.equal(names.find(item => item.name === "acceptance.release")?.targetId,"relayId");
  assert.equal(names.find(item => item.name === "session.retirement.approve")?.targetId,"sessionId");
});

test("ordinary result intent keeps its original operation and has a direct readback", () => {
  const body = { projectId: project, operationId: operation, submissionId: receipt,
    runId: target, taskId: revision, sessionId: target, taskRevisionId: revision,
    runInputHash: sha, deliveryOperationId: revision,
    deliveryIntent: { artifactRef: "https://example.test/report", artifactRevision: "r1", contentHash: sha,
      technicalResult: "passed", technicalEvidence: "build passed", reason: "ready" } };
  const request = prepareRequest("ordinary.submit", project, body);
  assert.equal(request.path, `/api/projects/${project}/ordinary-runs/submissions`);
  assert.equal(request.operationId, operation);
  assert.deepEqual(request.recovery, { kind: "ordinary", path: `/api/projects/${project}/ordinary-runs/operations/${operation}` });
  assert.throws(() => prepareRequest("ordinary.submit", project, { ...body, projectId: other }), /differs/);
  assert.throws(() => prepareRequest("ordinary.submit", project, { ...body, runInputHash: "bad" }), /runInputHash/);
  const spaced = prepareRequest("ordinary.submit", project, { ...body,
    deliveryIntent: { ...body.deliveryIntent, artifactRef: "  https://example.test/report  " } });
  assert.equal((spaced.body as typeof body).deliveryIntent.artifactRef, "https://example.test/report");
  const documentId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", documentRevision="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const fixed=prepareRequest("ordinary.submit",project,{...body,deliveryIntent:{...body.deliveryIntent,
    artifactRef:`document:${documentId}@${documentRevision}`,artifactRevision:documentRevision}});
  assert.equal((fixed.body as typeof body).deliveryIntent.artifactRef,
    `#/p/${project}/documents/${documentId}?revision=${documentRevision}`);
  // The other pieces are saved in the form the server keeps, or the receipt could never be read back; a request without any carries no empty list.
  const pieces=prepareRequest("ordinary.submit",project,{...body,deliveryIntent:{...body.deliveryIntent,parts:[{kind:"document",name:"装法",
    artifactRef:`document:${documentId}@${documentRevision}`,artifactRevision:documentRevision,contentHash:sha}]}});
  assert.deepEqual((pieces.body as {deliveryIntent:{parts:unknown}}).deliveryIntent.parts,[{kind:"document",name:"装法",
    artifactRef:`#/p/${project}/documents/${documentId}?revision=${documentRevision}`,artifactRevision:documentRevision,contentHash:sha}]);
  assert.equal("parts" in (fixed.body as typeof body).deliveryIntent,false);
  assert.throws(()=>prepareRequest("ordinary.submit",project,{...body,deliveryIntent:{...body.deliveryIntent,
    artifactRef:`document:${documentId}`}}),/ARTIFACT_DOCUMENT_REVISION_REQUIRED/);
  assert.throws(()=>prepareRequest("ordinary.submit",project,{...body,deliveryIntent:{...body.deliveryIntent,
    artifactRef:"https://example.test/report; PR https://example.test/other"}}),/ARTIFACT_REF_AMBIGUOUS/);
});

test("rejected Leader notice recovery requires fresh fixed IDs and manual readback", () => {
  const body={expectedOperationId:operation,newNoticeId:revision,newMessageId:other,
    newOperationId:receipt,reason:"Confirmed recorded SESSION_NOT_READY rejection; resume after receiver recovery"};
  const prepared=prepareRequest("leader.notice.recover",project,body,target,receipt);
  assert.equal(prepared.path,`/api/projects/${project}/work-management/notices/${target}/recover`);
  assert.equal(prepared.operationId,null);
  assert.equal(prepared.confirmation,"leader-notice-recovery");
  assert.deepEqual(prepared.recovery,{kind:"manual",path:`/api/projects/${project}/work-management/notices/${target}`});
  assert.throws(()=>prepareRequest("leader.notice.recover",project,body,target),/--receipt/);
  assert.throws(()=>prepareRequest("leader.notice.recover",project,{...body,newMessageId:revision},target,receipt),/distinct/);
});

test("leader.notice.recover recovers a blocked packet by its id with only a reason; the notice form is unchanged", () => {
  const body={reason:"Recovery gate reviewed; the Leader Session is usable again"};
  const prepared=prepareRequest("leader.notice.recover",project,body,target,receipt);
  assert.equal(prepared.path,`/api/projects/${project}/leader-notice-packets/${target}/recover`);
  assert.equal(prepared.confirmation,"leader-packet-recovery");
  assert.deepEqual(prepared.recovery,{kind:"manual",path:`/api/projects/${project}/leader-notice-packets/${target}`});
  assert.throws(()=>prepareRequest("leader.notice.recover",project,body,target),/--receipt/);
  assert.throws(()=>prepareRequest("leader.notice.recover",project,{reason:body.reason,newNoticeId:revision},target,receipt));
  assert.throws(()=>prepareRequest("leader.notice.recover",project,{},target,receipt),/reason/);
});

test("request schema exposes exact enums and nested required fields from shared contracts", () => {
  const candidate = requestSchema("knowledge.propose") as any;
  assert.ok(candidate.required.includes("sources"));
  assert.deepEqual(candidate.properties.pageType.enum, ["topic", "concept", "analysis", "decision"]);
  assert.deepEqual(candidate.properties.epistemicStatus.enum, ["observation", "inference", "hypothesis", "adopted", "disputed", "superseded"]);
  assert.ok(candidate.properties.sources.items.required.includes("documentId"));
  assert.ok(candidate.properties.sources.items.required.includes("revisionId"));
  const knowledgeReview = requestSchema("knowledge.review") as any;
  assert.deepEqual(knowledgeReview.properties.decision.enum, ["accept", "reject"]);
  const imported = requestSchema("document.import") as any;
  assert.ok(imported.required.includes("command"));
  assert.ok(imported.properties.command.properties.source.anyOf || imported.properties.command.properties.source.oneOf);
  const reference = requestSchema("reference.task-decide") as any;
  assert.ok(reference.required.includes("expectedHeadVersion"));
  assert.ok(!reference.required.includes("projectId"));
  assert.ok(!reference.required.includes("actorId"));
  assert.ok(!reference.required.includes("taskId"));
  const runtime = requestSchema("runtime.reconcile") as any;
  assert.deepEqual(runtime.required, ["expectedVersion", "reason"]);
  const plan = requestSchema("work.plan.set") as any;
  assert.ok(plan.required.includes("expectedPlanVersion"));
  assert.ok(!plan.required.includes("taskId"));
  const dependencies = requestSchema("work.dependencies.set") as any;
  assert.ok(dependencies.required.includes("dependsOnTaskIds"));
  const workReview = requestSchema("work.review.set") as any;
  assert.ok(workReview.required.includes("expectedTaskRevisionId"));
  assert.ok(workReview.required.includes("expectedWorkChangeSequence"));
  assert.deepEqual(workReview.properties.decision.enum, ["acknowledged", "deferred"]);
});

test("local request validation emits specific INVALID_INPUT instead of generic errors", () => {
  for (const check of [
    () => requestSchema("absent"),
    () => prepareRequest("knowledge.propose", project, { operationId: operation }),
    () => prepareRequest("knowledge.review", project, { candidateRevision: revision, contentHash: sha,
      expectedRevision: null, decision: "maybe", reason: "Checked" }, target, receipt),
  ]) assert.throws(check, error => error instanceof RequestInputError && error.code === "INVALID_INPUT" && error.message.length > 10);
});

test("project and route IDs cannot be changed by the body", () => {
  assert.throws(() => prepareRequest("unknown", project, {}), /Unsupported request/);
  assert.throws(() => prepareRequest("knowledge.publish", project, { projectId: other, operationId: operation }, target), /differs/);
  assert.throws(() => prepareRequest("document.import", project, { command: { projectId: other }, uploads: [] }), /differs/);
  assert.throws(() => prepareRequest("reference.task-decide", project, { operationId: operation, taskId: other }, target), /differs/);
  assert.throws(() => prepareRequest("runtime.reconcile", project, { expectedVersion: 1, reason: "Check", operationId: operation }, target, receipt), /no server operationId/);
});

test("journal-backed requests carry the exact server operation and core recovery path", () => {
  const body = { command: { projectId: project, operationId: operation, documentId: target, revisionId: revision,
    mode: "create", title: "Imported", format: "markdown", mediaType: "text/markdown", originalName: "sample.md",
    author: "requesting-actor", reason: "Import", source: { storage: "inline", body: "Fixed text" } }, uploads: [] };
  const imported = prepareRequest("document.import", project, body);
  assert.equal(imported.body, body, "the registry does not silently rewrite upload data");
  assert.equal(imported.path, `/api/projects/${project}/documents/import`);
  assert.deepEqual({ id: imported.id, operationId: imported.operationId, recovery: imported.recovery, confirmation: imported.confirmation },
    { id: operation, operationId: operation, recovery: { kind: "core", path: `/api/projects/${project}/operations/${operation}` }, confirmation: "command" });
  const git = prepareRequest("reference.git-register", project, { operationId: operation, referenceId: target,
    repositoryId: "source-repo", path: "docs/accepted.md", commit: "a".repeat(40), contentHash: sha });
  assert.equal(git.path, `/api/projects/${project}/references/git`);
  assert.equal(git.operationId, operation);
  const plan = prepareRequest("work.plan.set", project, { operationId: operation, expectedTaskVersion: 2,
    expectedPlanVersion: 0, plannedStartAt: null, dueAt: null, priority: 1, reason: "Order this work" }, target);
  assert.equal(plan.path, `/api/projects/${project}/work-management/tasks/${target}/plan`);
  assert.equal(plan.method, "PUT");
  assert.deepEqual(plan.recovery, { kind: "core", path: `/api/projects/${project}/operations/${operation}` });
  const dependencies = prepareRequest("work.dependencies.set", project, { operationId: operation, expectedTaskVersion: 2,
    expectedDependencyVersion: 0, dependsOnTaskIds: [], reason: "Order dependencies" }, target);
  assert.equal(dependencies.method, "PUT");
  const preparedReview = prepareRequest("work.review.set", project, { operationId: operation, expectedTaskVersion: 2,
    expectedTaskRevisionId: revision, expectedWorkChangeSequence: 12,
    decision: "deferred", reason: "Revisit after the dependency settles" }, target);
  assert.equal(preparedReview.path, `/api/projects/${project}/work-management/tasks/${target}/review`);
  assert.equal(preparedReview.method, "PUT");
  assert.throws(() => prepareRequest("knowledge.publish", project, { operationId: operation }, target, receipt), /not --receipt/);
});

test("knowledge routes distinguish candidate, publish and manual decision recovery", () => {
  const candidateBody = { operationId: operation, knowledgeId: target, candidateId: receipt,
    candidateRevision: revision, expectedRevision: null, title: "Finding", body: "Claim with source",
    pageType: "analysis", epistemicStatus: "inference", sources: [{ documentId: target, revisionId: revision, fragment: null }] };
  const proposed = prepareRequest("knowledge.propose", project, candidateBody);
  assert.equal(proposed.confirmation, "candidate");
  assert.deepEqual(proposed.recovery, { kind: "candidate", path: `/api/projects/${project}/knowledge/candidates/${receipt}` });
  const reviewRequest = prepareRequest("knowledge.review", project, { candidateRevision: revision, contentHash: sha,
    expectedRevision: null, decision: "accept", reason: "Checked" }, target, receipt);
  assert.equal(reviewRequest.id, receipt);
  assert.equal(reviewRequest.operationId, null);
  assert.equal(reviewRequest.targetId, target);
  assert.equal(reviewRequest.confirmation, "review");
  assert.equal(reviewRequest.recovery.kind, "manual", "candidate state cannot prove the lost review reply");
  const published = prepareRequest("knowledge.publish", project, { operationId: operation }, target);
  assert.deepEqual(published.recovery, { kind: "publish", path: `/api/projects/${project}/knowledge/operations/${operation}/reconcile` });
  const reconciled = prepareRequest("knowledge.reconcile", project, {}, operation, receipt);
  assert.equal(reconciled.id, receipt);
  assert.equal(reconciled.operationId, operation, "the target is the existing publish ID, not a new server operation");
  assert.equal(reconciled.path, `/api/projects/${project}/knowledge/operations/${operation}/reconcile`);
  assert.equal(reconciled.confirmation, "publish-reconcile");
  assert.throws(() => prepareRequest("knowledge.reconcile", project, {}, operation), /--receipt/);
  const retracted = prepareRequest("knowledge.retract-source", project, { operationId: operation }, target);
  assert.equal(retracted.path, `/api/projects/${project}/knowledge/sources/${target}/retract`);
  assert.equal(retracted.recovery.kind, "manual");
});

test("runtime observation requests need local receipts and never invent server operation IDs", () => {
  const run = prepareRequest("runtime.reconcile", project, { expectedVersion: 2, reason: "Read same native Turn" }, target, receipt);
  assert.equal(run.id, receipt);
  assert.equal(run.operationId, null);
  assert.equal(run.targetId, target);
  assert.equal(run.confirmation, "runtime-reconcile");
  assert.deepEqual(run.recovery, { kind: "manual", path: `/api/projects/${project}/runtime/runs/${target}/events` });
  const recover = prepareRequest("runtime.recover", project, {}, undefined, receipt);
  assert.equal(recover.operationId, null);
  assert.equal(recover.path, `/api/projects/${project}/runtime/recover`);
  assert.equal(recover.confirmation, "runtime-recover");
  assert.throws(() => prepareRequest("runtime.recover", project, {}), /--receipt/);
  assert.throws(() => prepareRequest("runtime.recover", project, { operationId: operation }, undefined, receipt), /no server operationId/);
});


test("acceptance queue changes pin the delivery and preserve the operation for readback", () => {
  const body = {projectId:project,deliveryId:target,operationId:operation,expectedVersion:1,action:"first",reason:"Priority"};
  const intent = prepareRequest("acceptance.queue.change",project,body,target);
  assert.equal(intent.path,`/api/projects/${project}/acceptance-queue/${target}/change`);
  assert.equal(intent.operationId,operation);
  assert.deepEqual(intent.recovery,{kind:"manual",path:`/api/projects/${project}/acceptance-queue/${target}`});
  assert.throws(()=>prepareRequest("acceptance.queue.change",project,body,other),RequestInputError);
});
