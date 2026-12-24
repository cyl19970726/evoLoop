/**
 * The pictures of a Task: the attachments of the documents its current revision fixes, read as this identity, checked against the hash the
 * revision's own list gives each one, and kept in this identity's copy. A fixed revision never changes, so one that was read whole is not read again.
 */
import { createHash } from "node:crypto";
import { MEDIA_LIMITS } from "@evoloop/contracts/session-media";
import type { DocumentRevision, TaskDetail } from "@evoloop/contracts";
import type { DocumentAsset } from "@evoloop/contracts/process-documents";
import type { Reply, TaskPicture, TaskPictures } from "../shared/bridge";
import { failureOf, projectPath, ServiceError, type Api } from "./api";
import type { Store } from "./store";

/** No more than this is handed to a page for one Task. */
const mostPictures = 30, mostBytes = 32 * 1024 * 1024;

/** `GET …/revisions/:id/original`. */
interface Original { status: "available" | "unavailable"; reason?: string; assets?: Array<{ path: string; base64: string }>; revision: Pick<DocumentRevision, "assetsManifest"> }
type Listed = Pick<DocumentAsset, "path" | "contentHash" | "size" | "mediaType">;
interface Fixed { documentId: string; revisionId: string; evidence: boolean }

/** The documents this revision of the Task fixes: what it was shown with, and what its sealed basis holds. */
export function fixedDocuments(detail: TaskDetail): Fixed[] {
  const found = new Map<string, Fixed>(), { revision, basis } = detail;
  const add = (documentId: string, revisionId: string, evidence: boolean) => {
    // The body itself is a document too, and carries no attachments.
    if (documentId === revision.contentDocumentId) return;
    const key = `${documentId} ${revisionId}`;
    found.set(key, { documentId, revisionId, evidence: evidence || found.get(key)?.evidence === true });
  };
  for (const ref of revision.visualEvidence?.documents ?? []) add(ref.documentId, ref.revisionId, true);
  if (basis && basis.id === revision.basisSetId) for (const ref of basis.members) add(ref.documentId, ref.revisionId, false);
  return [...found.values()];
}

const starts = (bytes: Uint8Array, at: number, text: string) => [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));
/** What the bytes themselves say they are. Null: not one of the pictures that are shown. */
export function pictureType(bytes: Uint8Array): string | null {
  if (starts(bytes, 0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (starts(bytes, 0, "\xff\xd8\xff")) return "image/jpeg";
  if (starts(bytes, 0, "GIF87a") || starts(bytes, 0, "GIF89a")) return "image/gif";
  if (starts(bytes, 0, "RIFF") && starts(bytes, 8, "WEBP")) return "image/webp";
  // Shown only through an image element, where its scripts do not run and nothing it points at is loaded.
  const head = Buffer.from(bytes.subarray(0, 1024)).toString("utf8").replace(/^\ufeff/, "");
  return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!DOCTYPE\s+svg[^>]*>\s*)*<svg[\s>/]/i.test(head) ? "image/svg+xml" : null;
}
/** As the service names them (`taskVisualSide`), for a drawing too. */
const sideOf = (path: string): TaskPicture["side"] => path.startsWith("current/") ? "current" : path.startsWith("target/") ? "target" : null;
const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const wrong = "这张图和登记的对不上，没有显示。", notShown = "这个附件不是能显示的图片。", tooLarge = "这张图太大，没有显示。";

export interface PictureDeps {
  api: Api;
  store: Store;
  projectId: string;
  mayRead(): boolean;
  /** Signed out or closed while it was being read: nothing more is written. */
  closed(): boolean;
  onUnauthenticated(code: string): void;
}

/** The pictures of one revision's attachments: each either with its bytes, or with why it is not shown. Null: not on this computer and not readable now. */
async function ofRevision(deps: PictureDeps, ref: Fixed): Promise<Array<{ path: string; mediaType: string; bytes: Uint8Array | null; problem: string | null }> | null> {
  const { store, api } = deps;
  const kept = store.resource("pictureList", ref.revisionId)?.body as { files: Listed[] } | undefined;
  const judged = (file: Listed, bytes: Uint8Array | null) => {
    if (file.size > MEDIA_LIMITS.imageBytes) return { path: file.path, mediaType: file.mediaType, bytes: null, problem: tooLarge };
    if (!bytes || bytes.length !== file.size || hashOf(bytes) !== file.contentHash) return { path: file.path, mediaType: file.mediaType, bytes: null, problem: wrong };
    if (pictureType(bytes) !== file.mediaType) return { path: file.path, mediaType: file.mediaType, bytes: null, problem: notShown };
    return { path: file.path, mediaType: file.mediaType, bytes, problem: null };
  };
  if (kept) {
    const found = kept.files.map(file => ({ file, bytes: file.size > MEDIA_LIMITS.imageBytes ? null : store.picture(file.contentHash) }));
    // Checked again as it leaves the disk. One that is gone or damaged there is read from the service anew.
    if (found.every(({ file, bytes }) => file.size > MEDIA_LIMITS.imageBytes || bytes !== null && hashOf(bytes) === file.contentHash))
      return found.map(({ file, bytes }) => judged(file, bytes));
  }
  if (!deps.mayRead()) return null;
  const original = await api.read<Original>(projectPath(deps.projectId, `/documents/${ref.documentId}/revisions/${ref.revisionId}/original`));
  const files: Listed[] = original.revision.assetsManifest.filter(asset => asset.mediaType.startsWith("image/"))
    .map(({ path, contentHash, size, mediaType }) => ({ path, contentHash, size, mediaType }));
  if (original.status !== "available") return files.map(file => ({ path: file.path, mediaType: file.mediaType, bytes: null, problem: original.reason === "hash_mismatch" ? wrong : "服务读不出这张图。" }));
  const sent = new Map((original.assets ?? []).map(asset => [asset.path, asset.base64]));
  const all = files.map(file => { const base64 = sent.get(file.path); return { file, ...judged(file, base64 === undefined ? null : new Uint8Array(Buffer.from(base64, "base64"))) }; });
  if (!deps.closed()) {
    for (const { file, bytes } of all) if (bytes) store.putPicture(file.contentHash, bytes);
    // A wrong one may have been spoilt on the way: asked for again next time.
    if (all.every(item => item.problem !== wrong)) store.putResource("pictureList", ref.revisionId, { body: { files }, version: null, stale: false });
  }
  return all.map(({ file: _file, ...picture }) => picture);
}

export async function taskPictures(deps: PictureDeps, taskId: string): Promise<Reply<TaskPictures>> {
  try {
    // What the page shows is what is kept here; only a Task never kept is asked for.
    const detail = deps.store.resource("task", taskId)?.body as TaskDetail | undefined
      ?? (deps.mayRead() ? await deps.api.read<TaskDetail>(projectPath(deps.projectId, `/tasks/${taskId}`)) : null);
    if (!detail) return { ok: true, value: { pictures: [], unread: true, problem: null } };
    const pictures: TaskPicture[] = [];
    let unread = false, problem: string | null = null, bytes = 0;
    for (const ref of fixedDocuments(detail).slice(0, 20)) {
      let found: Awaited<ReturnType<typeof ofRevision>>;
      try { found = await ofRevision(deps, ref); }
      catch (error) {
        if (error instanceof ServiceError && error.status === 401) throw error;
        unread = true; problem = failureOf(error).message;
        continue;
      }
      if (!found) { unread = true; continue; }
      for (const item of found) {
        if (pictures.length === mostPictures) break;
        const over = item.bytes && bytes + item.bytes.length > mostBytes;
        bytes += over ? 0 : item.bytes?.length ?? 0;
        pictures.push({ ...item, ...over ? { bytes: null, problem: "这件任务的图太多，这张没有显示。" } : {}, evidence: ref.evidence,
          side: sideOf(item.path) });
      }
    }
    return { ok: true, value: { pictures, unread, problem } };
  } catch (error) {
    if (error instanceof ServiceError && error.status === 401) deps.onUnauthenticated(error.code);
    return { ok: false, error: failureOf(error) };
  }
}
