import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeRunRecord, TaskRevision } from "@evoloop/contracts";
import type { WorkflowService } from "@evoloop/core";
import { RuntimeRunner } from "../src/runtime/runner.js";
import type { DocumentAsset, DocumentPayloadRevision } from "@evoloop/contracts/process-documents";
import type { BlobPayload, BlobRead, BlobStore } from "@evoloop/contracts/sources";
import { MAX_TASK_IMAGES, TASK_IMAGES_FAILED, materializeTaskImages, selectTaskImages, taskImagePath, taskImagesSection } from "../src/runtime/task-images.js";

const projectId = randomUUID();
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const bytes = new Map<string, Uint8Array>();
const asset = (path: string, mediaType = "image/png", body = path): DocumentAsset => {
  const data = new TextEncoder().encode(body); const blobId = randomUUID(); bytes.set(blobId, data);
  return { path, blobId, contentHash: sha(data), size: data.length, mediaType };
};
const doc = (assets: DocumentAsset[]): DocumentPayloadRevision => ({ projectId, documentId: randomUUID(), id: randomUUID(), previousRevisionId: null,
  format: "html", mediaType: "text/html", originalName: "index.html", body: null, payloadRef: null, contentHash: "0".repeat(64),
  entrypoint: "index.html", assetsManifest: assets, author: "a", reason: "r", createdAt: new Date().toISOString() });
const blobs = (tamper = false): BlobStore => ({ read: async (payload: BlobPayload): Promise<BlobRead> => {
  const data = bytes.get(payload.id);
  if (!data) return { status: "unavailable", payload, reason: "missing" };
  return { status: "available", payload, bytes: tamper ? new TextEncoder().encode("changed") : data };
} } as unknown as BlobStore);

test("only an interface Task's visual evidence goes: current first, then target, then its other images; basis images and non-images stay out", () => {
  const visual = doc([asset("target/after.png"), asset("current/before.png"), asset("notes.md", "text/markdown"), asset("current/empty.png", "image/png", ""), asset("logo.png")]);
  const basisDoc = doc([asset("diagram.webp", "image/webp")]);
  const revision = { visualEvidence: { affectsInterface: true, documents: [{ documentId: visual.documentId, revisionId: visual.id }] } } as TaskRevision;
  const picked = selectTaskImages(revision, [basisDoc, visual]);
  assert.deepEqual(picked.map(item => `${item.side}:${item.asset.path}`), ["current:current/before.png", "target:target/after.png", "other:logo.png"]);
  // A Task that does not declare an interface change sends no pictures, whatever its documents hold.
  assert.deepEqual(selectTaskImages({ visualEvidence: { affectsInterface: false, documents: [{ documentId: visual.documentId, revisionId: visual.id }] } } as TaskRevision, [visual]), []);
  assert.deepEqual(selectTaskImages({} as TaskRevision, [visual]), []);
  const many = doc(Array.from({ length: 9 }, (_, i) => asset(`current/shot-${i}.png`)));
  assert.equal(selectTaskImages({ visualEvidence: { affectsInterface: true, documents: [{ documentId: many.documentId, revisionId: many.id }] } } as TaskRevision, [many]).length, MAX_TASK_IMAGES);
});

test("pictures are kept once by content hash, owner-only, reused without reading again; the text depends only on the pictures and the runtime", async () => {
  const root = await mkdtemp(join(tmpdir(), "task-images-"));
  try {
    const visual = doc([asset("current/before.png"), asset("target/after.png")]);
    const revision = { visualEvidence: { affectsInterface: true, documents: [{ documentId: visual.documentId, revisionId: visual.id }] } } as TaskRevision;
    const picked = selectTaskImages(revision, [visual]);
    const paths = await materializeTaskImages(root, projectId, picked, blobs());
    assert.deepEqual(paths, picked.map(image => taskImagePath(root, projectId, image.asset)));
    assert.ok(paths[0]!.endsWith(`${picked[0]!.asset.contentHash}.png`));
    assert.equal(sha(await readFile(paths[0]!)), picked[0]!.asset.contentHash);
    assert.equal((await stat(paths[0]!)).mode & 0o777, 0o600);
    // Already there: a store that cannot read anything does not matter.
    let reads = 0;
    const counting = { read: async () => { reads++; throw new Error("database is down"); } } as unknown as BlobStore;
    assert.deepEqual(await materializeTaskImages(root, projectId, picked, counting), paths);
    assert.equal(reads, 0);
    const attached = taskImagesSection(picked, paths, true), pathsOnly = taskImagesSection(picked, paths, false);
    assert.match(attached, /附上了 2 张图/);
    assert.match(attached, new RegExp(`当前截图 current/before.png（文档 ${visual.documentId} 修订 ${visual.id}，SHA-256 ${picked[0]!.asset.contentHash}）`));
    assert.match(pathsOnly, /不能随消息收图，请按下面的本地路径打开/);
    assert.doesNotMatch(pathsOnly, /附上了/);
    assert.equal(taskImagesSection([], [], true), "");
    // A Blob that does not match its manifest, or a store that fails: the caller sends none.
    const fresh = await mkdtemp(join(tmpdir(), "task-images-"));
    try {
      await assert.rejects(materializeTaskImages(fresh, projectId, picked, blobs(true)), /not available/);
      await assert.rejects(materializeTaskImages(fresh, projectId, picked, counting), /database is down/);
    } finally { await rm(fresh, { recursive: true, force: true }); }
    assert.match(TASK_IMAGES_FAILED, /没能随消息带上/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the Run goes out as text with a fixed note when its pictures fail, and the failure is recorded, never refusing the dispatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "task-images-"));
  try {
    const visual = doc([asset("current/before.png"), asset("target/after.png")]);
    const revision = { visualEvidence: { affectsInterface: true, documents: [{ documentId: visual.documentId, revisionId: visual.id }] } } as TaskRevision;
    const run = { id: randomUUID(), projectId, sessionId: randomUUID() } as RuntimeRunRecord;
    const make = (store: BlobStore | (() => never), readDoc: () => Promise<DocumentPayloadRevision>) => new RuntimeRunner({
      runtimeFactory: () => ({}) as never, workflow: { getDocumentPayloadRevision: readDoc } as unknown as WorkflowService,
      trusted: {} as never, principals: [], canWrite: () => true, allowedCwd: async () => true, hasGrant: () => true,
      taskImageRoot: root, blobsForPrincipal: async () => typeof store === "function" ? store() : store,
    } as never) as unknown as { taskImages(...args: unknown[]): Promise<{ paths: string[]; section: string; texts: string[] }>; faults: Map<string, { phase: string }> };
    const call = (runner: ReturnType<typeof make>, takes: boolean) => runner.taskImages({ actorId: "a" }, run, revision, [], takes);
    // Disk or database trouble: the attachment store throws.
    const broken = make(() => { throw new Error("connection terminated"); }, async () => visual);
    const failed = await call(broken, true);
    assert.deepEqual([failed.paths, failed.section], [[], TASK_IMAGES_FAILED]);
    assert.deepEqual([...broken.faults.values()].map(fault => fault.phase), ["task_images"]);
    // A visual document that cannot be read fails the same way, with the same text.
    assert.deepEqual(await call(make(blobs(), async () => { throw new Error("read failed"); }), true), { ...failed, texts: [TASK_IMAGES_FAILED, ""] });
    // Working: attached for a runtime that takes images; for one that does not, the same files are named but none attached.
    const working = make(blobs(), async () => visual);
    const sent = await call(working, true), named = await call(working, false);
    assert.equal(sent.paths.length, 2);
    assert.match(sent.section, /附上了 2 张图/);
    assert.deepEqual(named.paths, []);
    assert.match(named.section, /请按下面的本地路径打开/);
    for (const path of sent.paths) assert.ok(named.section.includes(path), "the paths it names exist");
    assert.equal((await call(working, true)).section, sent.section, "prepared again: the same text, so the same input hash");
    // A continuation recorded with any of these texts finds its own among them, however the pictures fare now.
    assert.deepEqual(sent.texts, [TASK_IMAGES_FAILED, "", sent.section, named.section]);
    const brokenNow = await call(make(() => { throw new Error("connection terminated"); }, async () => visual), true);
    assert.equal(brokenNow.section, TASK_IMAGES_FAILED);
    assert.ok(brokenNow.texts.includes(sent.section) && brokenNow.texts.includes(named.section), "the texts a first attempt may have had are still offered");
  } finally { await rm(root, { recursive: true, force: true }); }
});
