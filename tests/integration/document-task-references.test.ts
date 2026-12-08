// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";
import { PostgresUnitOfWork, migrate } from "@evoloop/adapter-postgres";
import { WorkflowService } from "@evoloop/core";
import type { CommandResult, Principal } from "@evoloop/contracts";
import type { Reader, UnitOfWork } from "@evoloop/contracts/ports";
import { readLeaderWorkDocuments } from "../../packages/adapter-postgres/src/work-index.js";
import { buildServer } from "../../apps/coordinator/src/server.js";

const database = process.env.TEST_DATABASE_URL;
let databaseName = "";
try {
  const parsed = new URL(database ?? "");
  if (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") databaseName = decodeURIComponent(parsed.pathname.slice(1));
} catch { /* An invalid URL cannot pass the dedicated test database check. */ }
if (!/^evoloop(?:_[a-z0-9]+)*_test$/.test(databaseName))
  throw new Error("Use a dedicated evoloop_*_test database");

test("document reverse Task lookup returns current exact references in UUID pages", async t => {
  const schema = `document_task_refs_${randomUUID().replaceAll("-", "")}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  const projectId = randomUUID(), sourceDocumentId = randomUUID();
  const owner: Principal = { actorId: "document-reference-owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const readOnly: Principal = { actorId: "document-reference-reader", projectIds: [projectId], permissions: [] };
  const writer: Principal = { actorId: "document-reference-writer", projectIds: [projectId], permissions: ["task", "document", "session"] };
  const ownerToken = randomUUID() + randomUUID(), readerToken = randomUUID() + randomUUID(), writerToken = randomUUID() + randomUUID();
  const service = new WorkflowService({ uow: new PostgresUnitOfWork(pool),
    clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    hasher: { hash: value => createHash("sha256").update(value).digest("hex") } });
  const app = await buildServer({ service, credentials: [{ token: ownerToken, ...owner }, { token: readerToken, ...readOnly },
    { token: writerToken, ...writer }] });
  t.after(async () => {
    await app.close(); await pool.end();
    const admin = new pg.Client({ connectionString: database }); await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const send = async (command: Record<string, unknown>) => {
    const response = await app.inject({ method: "POST", url: "/api/commands", headers: { authorization: `Bearer ${ownerToken}` },
      payload: { projectId, operationId: randomUUID(), ...command } });
    assert.equal(response.statusCode, 200, response.body);
    const result = response.json() as CommandResult;
    assert.equal(result.status, "applied", JSON.stringify(result));
    return result as Extract<CommandResult, { status: "applied" }>;
  };
  await send({ type: "project.create", title: "Document task references" });
  const ownerRoleId=fixtureRoleId(owner.actorId);
  await seedFixtureRole(pool,projectId,ownerRoleId);
  const source = await send({ type: "document.create", documentId: sourceDocumentId, title: "Shared source", body: "private source body" });
  await send({ type: "document.adopt", documentId: sourceDocumentId, expectedVersion: 1,
    revisionId: source.revisionId, reason: "Publish the fixed source for basis use" });

  const ids: string[] = [];
  for (let index = 0; index < 51; index++) {
    const taskId = randomUUID(); ids.push(taskId);
    await send({ type: "task.create", taskId, title: `Reference ${index}`, content: `task body ${index}\n关闭后下一步：无`,
      acceptance: "Current reference appears", owner: ownerRoleId, documentIds: [sourceDocumentId] });
    if (index === 0) {
      await send({ type: "task.start", taskId, expectedVersion: 1,
        basis: [{ documentId: sourceDocumentId, revisionId: source.revisionId }], reason: "Set current fixed basis" });
    }
  }

  const historyOnlyBasisTaskId = randomUUID();
  ids.push(historyOnlyBasisTaskId);
  await send({ type: "task.create", taskId: historyOnlyBasisTaskId, title: "Historical basis only", content: "history body\n关闭后下一步：无",
    acceptance: "Historical basis is excluded", owner: ownerRoleId, documentIds: [sourceDocumentId] });
  await send({ type: "task.start", taskId: historyOnlyBasisTaskId, expectedVersion: 1,
    basis: [{ documentId: sourceDocumentId, revisionId: source.revisionId }], reason: "Set historical basis" });
  await send({ type: "task.cancel", taskId: historyOnlyBasisTaskId, expectedVersion: 2, reason: "End old revision" });
  await send({ type: "task.reopen", taskId: historyOnlyBasisTaskId, expectedVersion: 3, reason: "Return to todo" });
  await send({ type: "task.update", taskId: historyOnlyBasisTaskId, expectedVersion: 4, title: "Historical basis only",
    content: "history body", acceptance: "Historical basis is excluded", owner: ownerRoleId,
    basis: [], reason: "Drop old source from current revision" });

  const contentTaskId = randomUUID();
  await send({ type: "task.create", taskId: contentTaskId, title: "Primary content match", content: "unique private task body\n关闭后下一步：无",
    acceptance: "Primary document is discoverable", owner: ownerRoleId });
  const contentTask = await service.getTask(owner, projectId, contentTaskId);
  const endpoint = (documentId: string) => `/api/projects/${projectId}/documents/${documentId}/tasks`;
  const headers = { authorization: `Bearer ${readerToken}` };

  const first = await app.inject({ url: `${endpoint(sourceDocumentId)}?limit=50`, headers });
  assert.equal(first.statusCode, 200, first.body);
  const firstPage = first.json() as { items: Array<Record<string, unknown>>; nextCursor: string | null };
  assert.equal(firstPage.items.length, 50);
  assert.ok(firstPage.nextCursor);
  assert.deepEqual(firstPage.items.map(item => item.id), [...ids].sort().slice(0, 50));
  for (const item of firstPage.items) assert.equal("content" in item, false);

  const second = await app.inject({ url: `${endpoint(sourceDocumentId)}?limit=50&cursor=${firstPage.nextCursor}`, headers });
  assert.equal(second.statusCode, 200, second.body);
  const secondPage = second.json() as { items: Array<Record<string, unknown>>; nextCursor: string | null };
  assert.equal(secondPage.items.length, 2);
  assert.equal(secondPage.nextCursor, null);
  const allItems = [...firstPage.items, ...secondPage.items];
  assert.deepEqual(allItems.map(item => item.id), [...ids].sort());
  assert.equal(new Set(allItems.map(item => item.id)).size, 52);
  assert.deepEqual(allItems.find(item => item.id === ids[0])?.relations, ["basis", "link"]);
  assert.deepEqual(allItems.find(item => item.id === historyOnlyBasisTaskId)?.relations, ["link"]);

  const content = await app.inject({ url: endpoint(contentTask.task.contentDocumentId), headers });
  assert.equal(content.statusCode, 200, content.body);
  assert.deepEqual(content.json(), { items: [{ projectId, id: contentTaskId, title: "Primary content match",
    state: "todo", owner: ownerRoleId, kind: null, version: 1, currentRevisionId: contentTask.task.currentRevisionId,
    relations: ["content"] }], nextCursor: null });
  assert.equal(JSON.stringify(content.json()).includes("unique private task body"), false);

  for (const url of [`${endpoint(sourceDocumentId)}?limit=0`, `${endpoint(sourceDocumentId)}?limit=101`,
    `${endpoint(sourceDocumentId)}?cursor=not-a-uuid`]) {
    assert.equal((await app.inject({ url, headers })).statusCode, 400, url);
  }
  const wrongProject = await app.inject({ url: `/api/projects/${randomUUID()}/documents/${sourceDocumentId}/tasks`, headers });
  assert.equal(wrongProject.statusCode, 403);
  const missingDocument = await app.inject({ url: endpoint(randomUUID()), headers });
  assert.equal(missingDocument.statusCode, 404);
  const memberRead = await app.inject({ url: endpoint(sourceDocumentId), headers: { authorization: `Bearer ${writerToken}` } });
  assert.equal(memberRead.statusCode, 200, "project membership is enough to read reverse references");
  const isolatedService = new WorkflowService({
    uow: { read: (id, action) => new PostgresUnitOfWork(pool).read(id, reader => action(new Proxy(reader, {
      get(target, key, receiver) { return key === "listDocumentTaskReferences" ? undefined : Reflect.get(target, key, receiver); },
    }) as Reader)) } as UnitOfWork,
    clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
    hasher: { hash: value => createHash("sha256").update(value).digest("hex") },
  });
  await assert.rejects(() => isolatedService.listDocumentTaskReferences(owner, projectId, sourceDocumentId),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "UNSUPPORTED_QUERY");
  // The directory also attaches reports named only by a delivery or by an acceptance observation.
  const deliveryId = randomUUID(), reportId = randomUUID(), looseId = randomUUID(), linkedId = randomUUID();
  const report = await send({ type: "document.create", documentId: reportId, kind: "report", title: "Review evidence", body: "Evidence" });
  await send({ type: "document.create", documentId: linkedId, kind: "report", title: "Linked report", body: "Evidence" });
  const loose = await send({ type: "document.create", documentId: looseId, kind: "report", title: "Review evidence", body: "Other evidence" });
  await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,artifact_revision,content_hash,
    technical_result,technical_evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,'passed','checked','delivery','author',now())`,
    [projectId, deliveryId, contentTaskId, contentTask.task.currentRevisionId, `document:${sourceDocumentId}@${source.revisionId}`, source.revisionId, "a".repeat(64)]);
  const labeledId = randomUUID(), authorReportId = randomUUID();
  const labeled = await send({ type: "document.create", documentId: labeledId, kind: "report", title: "Acceptance report", body: "Findings" });
  const authorReport = await send({ type: "document.create", documentId: authorReportId, kind: "report", title: "Author report", body: "Checks" });
  // The PR is the delivered artifact. Its supporting document is cited only in the technical evidence.
  await pool.query(`INSERT INTO delivery(project_id,delivery_id,task_id,task_revision_id,artifact_ref,artifact_revision,content_hash,
    technical_result,technical_evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,'passed',$8,'delivery','author',now())`,
    [projectId, randomUUID(), contentTaskId, contentTask.task.currentRevisionId, "https://example.test/pull/1", "a".repeat(40), "b".repeat(64),
      `固定报告 http://localhost/p/${projectId}/documents/${authorReportId}?revision=${authorReport.revisionId}，SHA-256 ${"c".repeat(64)}`]);
  const splitId = randomUUID();
  const split = await send({ type: "document.create", documentId: splitId, kind: "report", title: "Separate report labels", body: "Checks" });
  const punctuated = [];
  for (const suffix of ["（HTML 原件）", "。", "，下一份", "”", "「报告」"]) {
    const id = randomUUID();
    const doc = await send({ type: "document.create", documentId: id, kind: "report", title: "Pinned report", body: "Evidence" });
    punctuated.push({ id, revision: doc.revisionId, url: `http://localhost/p/${projectId}/documents/${id}?revision=${doc.revisionId}${suffix}` });
  }
  const evidence = [`报告文档编号：${splitId}\n已复核候选。报告固定修订 ${split.revisionId} 已读回。`,
    `报告文档编号：${looseId}`, ...punctuated.map(doc => doc.url), `报告文档 ${reportId}@${report.revisionId}`,
    `报告文档编号：${labeledId}，固定修订 ${labeled.revisionId}`,
    `报告文档编号：${looseId}，固定修订 ${labeled.revisionId}`,
    `http://localhost/p/${projectId}/documents/${reportId}?revision=${report.revisionId}`,
    `/p/${randomUUID()}/documents/${looseId}?revision=${loose.revisionId}`,
    `/p/${projectId}/documents/${looseId}?revision=${loose.revisionId}a（HTML）`,
    `document:${looseId}@${report.revisionId}`].join("\n");
  await pool.query(`INSERT INTO consumer_observation(project_id,observation_id,task_id,delivery_id,observer,observer_kind,result,
    evidence,reason,actor_id,created_at) VALUES($1,$2,$3,$4,'reviewer','agent','used',$5,$6,'reviewer',now())`,
    [projectId, randomUUID(), contentTaskId, deliveryId, evidence, `测试见 /p/${projectId}/documents/${linkedId}`]);
  const directory = await readLeaderWorkDocuments(pool, projectId, { view: "documents", limit: 100 });
  for (const { id, revision } of [...punctuated, { id: splitId, revision: split.revisionId }]) {
    assert.deepEqual(directory.items.find(doc => doc.documentId === id)?.references, [{
      taskId: contentTaskId, title: contentTask.task.title, state: "todo",
      relations: ["observation"], reportRevisionId: revision, stage: null,
    }]);
  }
  const cited = directory.items.find(doc => doc.documentId === reportId)!;
  for (const [id, revision, relation] of [[labeledId, labeled.revisionId, "observation"], [authorReportId, authorReport.revisionId, "delivery"]]) {
    const refs = directory.items.find(doc => doc.documentId === id)?.references;
    assert.deepEqual(refs, [{ taskId: contentTaskId, title: contentTask.task.title, state: "todo",
      relations: [relation], reportRevisionId: revision, stage: null }], relation);
  }
  assert.equal(cited.author, owner.actorId);
  assert.deepEqual(cited.references, [{ taskId: contentTaskId, title: contentTask.task.title, state: "todo",
    relations: ["observation"], reportRevisionId: report.revisionId, stage: null }]);
  assert.deepEqual(directory.items.find(doc => doc.documentId === looseId)?.references, []);
  assert.equal(directory.items.find(doc => doc.documentId === linkedId)?.references[0]?.taskId, contentTaskId);
  assert.equal(directory.items.find(doc => doc.documentId === sourceDocumentId)?.references
    .find(ref => ref.taskId === contentTaskId)?.reportRevisionId, source.revisionId);


});
