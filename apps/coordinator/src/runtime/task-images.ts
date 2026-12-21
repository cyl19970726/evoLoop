import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { taskVisualSide, type BasisSet, type TaskRevision } from "@evoloop/contracts";
import type { DocumentAsset, DocumentPayloadRevision } from "@evoloop/contracts/process-documents";
import type { BlobStore } from "@evoloop/contracts/sources";

/**
 * Pictures that go with a Task Run's first message, so the executor sees them without fetching anything: the current/target
 * pictures of the revision's fixed visual evidence first, then other images in the fixed basis documents. Each is copied from
 * its verified Blob into a per-Run folder and handed to the runtime as a local image; the message text lists the same files with
 * their document, revision and SHA-256, so the input hash covers which pictures were sent and a runtime without image input
 * still has the paths.
 */
export const MAX_TASK_IMAGES = 6;
export const MAX_TASK_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/** Per-Run folders are removed after this long. */
const KEEP_MS = 30 * 24 * 3600 * 1000;

export interface TaskImageAsset { documentId: string; revisionId: string; asset: DocumentAsset; side: "current" | "target" | "other" }
export interface TaskImages { paths: string[]; section: string }

const sideOrder = { current: 0, target: 1, other: 2 } as const;
const sideLabel = { current: "当前截图", target: "目标图", other: "附图" } as const;

/** Which pictures go with the Run, in order, at most MAX_TASK_IMAGES. Revisions are the fixed ones the Run already verified. */
export function selectTaskImages(revision: TaskRevision, basis: BasisSet, revisions: readonly DocumentPayloadRevision[]): TaskImageAsset[] {
  const visual = new Set((revision.visualEvidence?.documents ?? []).map(ref => `${ref.documentId}:${ref.revisionId}`));
  const inBasis = new Set(basis.members.map(ref => `${ref.documentId}:${ref.revisionId}`));
  const found: TaskImageAsset[] = [];
  const seen = new Set<string>();
  for (const document of revisions) {
    const key = `${document.documentId}:${document.id}`;
    if (!visual.has(key) && !inBasis.has(key)) continue;
    for (const asset of document.assetsManifest) {
      if (!IMAGE_TYPES.has(asset.mediaType) || asset.size <= 0 || asset.size > MAX_TASK_IMAGE_BYTES || seen.has(asset.contentHash)) continue;
      const side = visual.has(key) ? taskVisualSide(asset) ?? "other" : "other";
      seen.add(asset.contentHash);
      found.push({ documentId: document.documentId, revisionId: document.id, asset, side });
    }
  }
  return found.sort((a, b) => sideOrder[a.side] - sideOrder[b.side] || (visual.has(`${b.documentId}:${b.revisionId}`) ? 1 : 0) -
    (visual.has(`${a.documentId}:${a.revisionId}`) ? 1 : 0) || a.documentId.localeCompare(b.documentId) || a.asset.path.localeCompare(b.asset.path))
    .slice(0, MAX_TASK_IMAGES);
}

const safeFileName = (path: string) => basename(path).replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) || "image";
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The message section that names each attached picture. Deterministic for the same pictures and folder. */
export function taskImagesSection(images: readonly TaskImageAsset[], paths: readonly string[]): string {
  if (!images.length) return "";
  return `\n## 附图\n这条消息附上了 ${images.length} 张图，直接看图即可；图也存在下面的本地路径：\n` +
    images.map((image, index) => `${index + 1}. ${sideLabel[image.side]} ${image.asset.path}（文档 ${image.documentId} 修订 ${image.revisionId}，SHA-256 ${image.asset.contentHash}）：${paths[index]}`).join("\n") + "\n";
}

/**
 * Copies each picture's verified Blob into `<root>/<projectId>/<runId>/` (owner-only) and returns the files and the message section.
 * A picture whose Blob is unavailable or does not match its manifest is left out, never replaced.
 */
export async function materializeTaskImages(root: string, projectId: string, runId: string, images: readonly TaskImageAsset[],
  blobs: BlobStore): Promise<TaskImages> {
  if (!isAbsolute(root)) throw new Error("Task image folder must be an absolute path");
  if (!images.length) return { paths: [], section: "" };
  const dir = join(root, projectId, runId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await pruneOld(join(root, projectId), runId);
  const kept: TaskImageAsset[] = [], paths: string[] = [];
  for (const [index, image] of images.entries()) {
    const file = join(dir, `${index + 1}-${image.side}-${safeFileName(image.asset.path)}`);
    const existing = await readFile(file).catch(() => null);
    if (!existing || sha256(existing) !== image.asset.contentHash) {
      const read = await blobs.read({ id: image.asset.blobId, projectId, contentHash: image.asset.contentHash, size: image.asset.size, mediaType: image.asset.mediaType });
      if (read.status !== "available" || read.bytes.length !== image.asset.size || sha256(read.bytes) !== image.asset.contentHash) continue;
      await writeFile(file, read.bytes, { mode: 0o600 });
      await chmod(file, 0o600);
    }
    kept.push(image); paths.push(file);
  }
  return { paths, section: taskImagesSection(kept, paths) };
}

async function pruneOld(projectDir: string, keep: string) {
  let entries: string[];
  try { entries = await readdir(projectDir); } catch { return; }
  const now = Date.now();
  for (const name of entries) {
    if (name === keep) continue;
    const path = join(projectDir, name);
    const info = await stat(path).catch(() => null);
    if (info?.isDirectory() && now - info.mtimeMs > KEEP_MS) await rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}
