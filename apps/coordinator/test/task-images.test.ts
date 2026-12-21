import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BasisSet, TaskRevision } from "@evoloop/contracts";
import type { DocumentAsset, DocumentPayloadRevision } from "@evoloop/contracts/process-documents";
import type { BlobPayload, BlobRead, BlobStore } from "@evoloop/contracts/sources";
import { MAX_TASK_IMAGES, materializeTaskImages, selectTaskImages, taskImagesSection } from "../src/runtime/task-images.js";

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

test("current pictures come first, then target, then other images of the fixed basis; non-images and documents outside the Run are left out", () => {
  const visual = doc([asset("target/after.png"), asset("current/before.png"), asset("notes.md", "text/markdown"), asset("current/empty.png", "image/png", "")]);
  const other = doc([asset("diagram.webp", "image/webp")]);
  const outside = doc([asset("current/elsewhere.png")]);
  const revision = { visualEvidence: { affectsInterface: true, documents: [{ documentId: visual.documentId, revisionId: visual.id }] } } as TaskRevision;
  const basis = { members: [{ documentId: other.documentId, revisionId: other.id }] } as unknown as BasisSet;
  const picked = selectTaskImages(revision, basis, [other, visual, outside]);
  assert.deepEqual(picked.map(item => `${item.side}:${item.asset.path}`), ["current:current/before.png", "target:target/after.png", "other:diagram.webp"]);
  const many = doc(Array.from({ length: 9 }, (_, i) => asset(`shot-${i}.png`)));
  assert.equal(selectTaskImages({} as TaskRevision, { members: [{ documentId: many.documentId, revisionId: many.id }] } as unknown as BasisSet, [many]).length, MAX_TASK_IMAGES);
});

test("pictures are copied from verified Blobs into the Run's folder, owner-only, and named in the message", async () => {
  const root = await mkdtemp(join(tmpdir(), "task-images-"));
  try {
    const visual = doc([asset("current/before.png"), asset("target/after.png")]);
    const revision = { visualEvidence: { affectsInterface: true, documents: [{ documentId: visual.documentId, revisionId: visual.id }] } } as TaskRevision;
    const picked = selectTaskImages(revision, { members: [] } as unknown as BasisSet, [visual]);
    const runId = randomUUID();
    const first = await materializeTaskImages(root, projectId, runId, picked, blobs());
    assert.equal(first.paths.length, 2);
    assert.ok(first.paths.every(path => path.startsWith(join(root, projectId, runId))));
    assert.equal(sha(await readFile(first.paths[0]!)), picked[0]!.asset.contentHash);
    assert.equal((await stat(first.paths[0]!)).mode & 0o777, 0o600);
    assert.match(first.section, /## 附图/);
    assert.match(first.section, new RegExp(`当前截图 current/before.png（文档 ${visual.documentId} 修订 ${visual.id}，SHA-256 ${picked[0]!.asset.contentHash}）`));
    const again = await materializeTaskImages(root, projectId, runId, picked, blobs());
    assert.equal(again.section, first.section, "the same pictures give the same text, so a reviewed continuation hashes the same");
    const tampered = await materializeTaskImages(root, projectId, randomUUID(), picked, blobs(true));
    assert.deepEqual(tampered, { paths: [], section: "" }, "a Blob that does not match its manifest is left out, never sent");
    assert.equal(taskImagesSection([], []), "");
  } finally { await rm(root, { recursive: true, force: true }); }
});
