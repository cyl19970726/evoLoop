import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import { taskVisualSide, type TaskRevision } from "@evoloop/contracts";
import type { DocumentAsset, DocumentPayloadRevision } from "@evoloop/contracts/process-documents";
import type { BlobStore } from "@evoloop/contracts/sources";

/**
 * Pictures that go with a Task Run's first message, so the executor sees them without fetching anything: the current and target pictures
 * of the fixed visual evidence of a Task that declares it changes the interface. Nothing else: images inside reports, plans or prototypes of
 * the basis stay in their documents, and a Task that does not declare an interface change sends none.
 *
 * Each picture is kept once per project by its content hash and handed to the runtime as a local image. The message section is worked out
 * from the fixed material and whether the runtime takes images, never from whether a file could be written this time, so a Run prepared
 * twice gets the same text and the same input hash. When anything about the pictures fails, the Run still goes out, as text with a fixed
 * note that the pictures did not come along (`TASK_IMAGES_FAILED`).
 */
export const MAX_TASK_IMAGES = 6;
export const MAX_TASK_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const EXTENSIONS: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" };
/** Pictures not used for this long are removed; the sweep runs at most once an hour per project. */
const KEEP_MS = 30 * 24 * 3600 * 1000;
const SWEEP_MS = 3600 * 1000;

export interface TaskImageAsset { documentId: string; revisionId: string; asset: DocumentAsset; side: "current" | "target" | "other" }

/** The section a Run's text gets when its pictures could not be prepared: fixed, so a retry that fails the same way hashes the same. */
export const TASK_IMAGES_FAILED = "\n## 附图\n这个任务有界面对照图，但这次没能随消息带上（取图出错）。请按任务材料里的文档原件看图。\n";

const sideOrder = { current: 0, target: 1, other: 2 } as const;
const sideLabel = { current: "当前截图", target: "目标图", other: "附图" } as const;

/** Which pictures go with the Run, in order, at most MAX_TASK_IMAGES; `revisions` are the fixed visual-evidence revisions. */
export function selectTaskImages(revision: TaskRevision, revisions: readonly DocumentPayloadRevision[]): TaskImageAsset[] {
  if (revision.visualEvidence?.affectsInterface !== true) return [];
  const visual = new Set(revision.visualEvidence.documents.map(ref => `${ref.documentId}:${ref.revisionId}`));
  const found: TaskImageAsset[] = [];
  const seen = new Set<string>();
  for (const document of revisions) {
    if (!visual.has(`${document.documentId}:${document.id}`)) continue;
    for (const asset of document.assetsManifest) {
      if (!IMAGE_TYPES.has(asset.mediaType) || asset.size <= 0 || asset.size > MAX_TASK_IMAGE_BYTES || seen.has(asset.contentHash)) continue;
      seen.add(asset.contentHash);
      found.push({ documentId: document.documentId, revisionId: document.id, asset, side: taskVisualSide(asset) ?? "other" });
    }
  }
  return found.sort((a, b) => sideOrder[a.side] - sideOrder[b.side] || a.documentId.localeCompare(b.documentId) || a.asset.path.localeCompare(b.asset.path))
    .slice(0, MAX_TASK_IMAGES);
}

/** Where a picture is kept: one file per content hash in the project's folder. */
export function taskImagePath(root: string, projectId: string, asset: DocumentAsset): string {
  return join(root, projectId, `${asset.contentHash}${EXTENSIONS[asset.mediaType] ?? extname(asset.path)}`);
}

/** The message section that names each picture. `attached`: whether the runtime takes them with the message, or only the paths help. */
export function taskImagesSection(images: readonly TaskImageAsset[], paths: readonly string[], attached: boolean): string {
  if (!images.length) return "";
  const lead = attached ? `这条消息附上了 ${images.length} 张图，直接看图即可；图也存在下面的本地路径：`
    : `这个任务有 ${images.length} 张界面对照图。这个运行时不能随消息收图，请按下面的本地路径打开看：`;
  return `\n## 附图\n${lead}\n` +
    images.map((image, index) => `${index + 1}. ${sideLabel[image.side]} ${image.asset.path}（文档 ${image.documentId} 修订 ${image.revisionId}，SHA-256 ${image.asset.contentHash}）：${paths[index]}`).join("\n") + "\n";
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const lastSweep = new Map<string, number>();

/**
 * Puts each picture's verified Blob at its content-hash path (owner-only) and returns the paths, in order. A file already there with the
 * manifest's size is reused without reading it again: it was only ever written after its hash was checked. Throws when any picture cannot
 * be had; the caller then sends none.
 */
export async function materializeTaskImages(root: string, projectId: string, images: readonly TaskImageAsset[], blobs: BlobStore): Promise<string[]> {
  if (!isAbsolute(root)) throw new Error("Task image folder must be an absolute path");
  if (!images.length) return [];
  const dir = join(root, projectId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const paths: string[] = [];
  for (const image of images) {
    const file = taskImagePath(root, projectId, image.asset);
    const existing = await stat(file).catch(() => null);
    if (existing?.isFile() && existing.size === image.asset.size) {
      const now = new Date(); await utimes(file, now, now).catch(() => undefined);
    } else {
      const read = await blobs.read({ id: image.asset.blobId, projectId, contentHash: image.asset.contentHash, size: image.asset.size, mediaType: image.asset.mediaType });
      if (read.status !== "available" || read.bytes.length !== image.asset.size || sha256(read.bytes) !== image.asset.contentHash)
        throw new Error(`picture ${image.asset.path} of document ${image.documentId} is not available`);
      // Written beside and renamed, so a reader never sees a partial file at the final path.
      const partial = `${file}.${randomUUID()}.part`;
      await writeFile(partial, read.bytes, { mode: 0o600 });
      await chmod(partial, 0o600);
      await rename(partial, file);
    }
    paths.push(file);
  }
  await sweep(dir);
  return paths;
}

/** Removes pictures nobody used for KEEP_MS, at most once an hour per folder. */
async function sweep(dir: string) {
  const now = Date.now();
  if (now - (lastSweep.get(dir) ?? 0) < SWEEP_MS) return;
  lastSweep.set(dir, now);
  let entries: string[];
  try { entries = await readdir(dir); } catch { return; }
  for (const name of entries) {
    const path = join(dir, name);
    const info = await stat(path).catch(() => null);
    if (info && now - info.mtimeMs > KEEP_MS) await rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}
