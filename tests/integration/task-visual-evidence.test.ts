import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalBlobStore } from "@evoloop/adapter-local-blobs";
import { PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { WorkflowService } from "@evoloop/core";
import { importDocumentPayload } from "@evoloop/core/documents";
import { opinionFixture } from "./task-opinion-fixture.js";
import { fixtureRoleId } from "./role-fixture.test.js";

test("interface defects pin both published sides; ordinary edits preserve fixed evidence and undeclared history", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const root = await mkdtemp(join(tmpdir(), "task-visuals-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const uow = new PostgresUnitOfWork(f.pool);
  const blobs = new LocalBlobStore(root, async () => true, async p => !!await uow.read(p.projectId, r => r.getRegisteredBlob(p.id)));
  const hash = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
  const deps = { uow, blobs, hashText: hash, nextId: randomUUID, now: () => new Date().toISOString() };
  const documentId = randomUUID();
  async function material(paths: string[], entrypoint: string, expectedVersion?: number) {
    const payloadRef = randomUUID(), revisionId = randomUUID();
    const html = Buffer.from("<h1>任务状态</h1>"), image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII=", "base64");
    const bytes = new Map([[payloadRef, html]]);
    const assets = paths.map(path => {
      const blobId = randomUUID(); bytes.set(blobId, image);
      return { path, blobId, contentHash: hash(image), size: image.length, mediaType: "image/png" };
    });
    const result = await importDocumentPayload(deps, f.reviewer, { projectId: f.projectId, operationId: randomUUID(), documentId,
      revisionId, originalName: entrypoint, author: f.reviewer.actorId, reason: "测试材料",
      ...(expectedVersion ? { mode: "revise", expectedVersion } : { mode: "create", title: "界面对照" }),
      format: "html", mediaType: "text/html", source: { storage: "blob", payloadRef, contentHash: hash(html), size: html.length, entrypoint, assets } }, bytes);
    assert.equal(result.status, "applied", JSON.stringify(result));
    return revisionId;
  }
  const taskId = randomUUID();
  const fields = { title: "修复状态显示", kind: "defect", owner: fixtureRoleId(f.reviewer.actorId), acceptance: "能读到状态", content: "关闭后下一步：无" };
  const strict = new WorkflowService({ uow, requireInterfaceDeclaration: true,
    clock: { now: deps.now }, ids: { next: randomUUID }, hasher: { hash } });
  const undeclared = await strict.execute(f.reviewer, { ...fields, kind: "defect", type: "task.create",
    projectId: f.projectId, taskId, operationId: randomUUID() });
  assert.equal(undeclared.status, "rejected");
  assert.equal(undeclared.code, "TASK_INTERFACE_DECLARATION_REQUIRED");
  const create = { type: "task.create", ...fields, taskId, noStage: true, noStageReason: "隔离样本", affectsInterface: true, documentIds: [documentId] };
  const publish = (revisionId: string, expectedVersion: number) => f.applied({ type: "document.adopt", documentId, revisionId, expectedVersion, reason: "发布固定材料" });
  async function missing(command: typeof create | Record<string, unknown>, pattern: RegExp) {
    const result = await f.issue(f.reviewer, command);
    assert.equal(result.status, "rejected", JSON.stringify(result));
    assert.equal(result.code, "TASK_VISUAL_EVIDENCE_REQUIRED"); assert.match(result.message, pattern);
  }
  const only = await material(["current/view.png"], "index.html");
  await missing(create, /当前截图.*目标图/);
  await publish(only, 1);
  await missing(create, /目标图/);
  const both = await material(["current/view.png", "target/view.png"], "index.html", 2);
  await publish(both, 3);
  const operationId = randomUUID();
  const saved = await f.applied({ ...create, operationId });
  assert.deepEqual(await f.applied({ ...create, operationId }), saved);
  const snapshot = (revisionId: string) => ({ affectsInterface: true, documents: [{ documentId, revisionId }] });
  assert.deepEqual((await f.task(taskId)).revision.visualEvidence, snapshot(both));
  const targetOnly = await material([], "target.html", 4);
  await publish(targetOnly, 5);
  const edit = { type: "task.update", ...fields, taskId, expectedVersion: 1, reason: "文字修订" };
  await missing({ ...edit, documentIds: [documentId] }, /当前截图/);
  await f.applied(edit);
  assert.deepEqual((await f.task(taskId)).revision.visualEvidence, snapshot(both));
  const proto = await material(["current/view.png"], "target.html", 6);
  await publish(proto, 7);
  await f.applied({ ...edit, expectedVersion: 2, documentIds: [documentId] });
  assert.deepEqual((await f.task(taskId)).revision.visualEvidence, snapshot(proto));
  const backend = randomUUID(), legacy = randomUUID();
  await f.applied({ ...create, taskId: backend, affectsInterface: false, documentIds: [] });
  assert.deepEqual((await f.task(backend)).revision.visualEvidence, { affectsInterface: false, documents: [] });
  await f.applied({ type: "task.create", ...fields, taskId: legacy });
  await f.applied({ ...edit, taskId: legacy });
  assert.equal((await f.task(legacy)).revision.visualEvidence, undefined);
});
