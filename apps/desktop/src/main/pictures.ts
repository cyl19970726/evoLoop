/**
 * The pictures of a Task: the attachments of the documents its current revision fixes, read as this identity, checked against the hash the
 * revision's own list gives each one, and kept in this identity's copy. A fixed revision never changes, so its list and each picture are read
 * once. Only those that will be shown are asked for, one by one.
 */
import { createHash } from "node:crypto";
import { MEDIA_LIMITS } from "@evoloop/contracts/session-media";
import type { DocumentRevision, TaskDetail } from "@evoloop/contracts";
import type { DocumentAsset } from "@evoloop/contracts/process-documents";
import type { Reply, TaskPicture, TaskPictures } from "../shared/bridge";
import { failureOf, projectPath, ServiceError, type Api } from "./api";
import type { Store } from "./store";

/** No more than this is read and handed to a page for one Task, by the sizes the lists give. Under what a copy keeps, so a Task never pushes out its own. */
const mostPictures = 30, mostBytes = 32 * 1024 * 1024;
const shownTypes: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]);
/** Asked for at once. */
const atOnce = 4;

/** `GET …/documents/:id/revisions`, newest first, and `GET …/revisions/:id/assets/:blobId`. */
interface Revisions { items: Array<Pick<DocumentRevision, "id" | "assetsManifest">>; nextCursor?: string | null }
interface Asset { base64: string }
type Listed = Pick<DocumentAsset, "blobId" | "path" | "contentHash" | "size" | "mediaType">;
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
const space = (char: string | undefined) => char !== undefined && " \t\r\n".includes(char);
/**
 * Whether the first element is `<svg`, past what may stand before it: declarations, comments, a doctype. Read once, front to back: a pattern that
 * tries again from where it has been takes for ever on a file made for it, and this runs where the whole application would wait for it.
 */
function opensAsSvg(text: string): boolean {
  let at = 0;
  const past = (end: string, from: number) => { const found = text.indexOf(end, from); if (found >= 0) at = found + end.length; return found >= 0; };
  for (;;) {
    while (space(text[at])) at++;
    if (text.startsWith("<!--", at)) { if (!past("-->", at + 4)) return false; }
    else if (text.startsWith("<?", at)) { if (!past("?>", at + 2)) return false; }
    else if (text.startsWith("<!", at)) {
      // A doctype ends at the first `>` outside quotes and outside its own `[ ]`.
      let quote = "", inside = 0;
      for (at += 2; at < text.length; at++) {
        const char = text[at]!;
        if (quote) { if (char === quote) quote = ""; }
        else if (char === '"' || char === "'") quote = char;
        else if (char === "[") inside++;
        else if (char === "]") inside--;
        else if (char === ">" && inside <= 0) break;
      }
      if (at++ >= text.length) return false;
    }
    else return text.slice(at, at + 4).toLowerCase() === "<svg" && (space(text[at + 4]) || text[at + 4] === ">" || text[at + 4] === "/");
  }
}

/** What the bytes themselves say they are. Null: not one of the pictures that are shown. */
export function pictureType(bytes: Uint8Array): string | null {
  if (starts(bytes, 0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (starts(bytes, 0, "\xff\xd8\xff")) return "image/jpeg";
  if (starts(bytes, 0, "GIF87a") || starts(bytes, 0, "GIF89a")) return "image/gif";
  if (starts(bytes, 0, "RIFF") && starts(bytes, 8, "WEBP")) return "image/webp";
  // Shown only through an image element, where its scripts do not run and nothing it points at is loaded. A drawing may open with long comments.
  return opensAsSvg(new TextDecoder().decode(bytes)) ? "image/svg+xml" : null;
}
/** As the service names them (`taskVisualSide`), for a drawing too. */
const sideOf = (path: string): TaskPicture["side"] => path.startsWith("current/") ? "current" : path.startsWith("target/") ? "target" : null;
const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const wrong = "这张图和登记的对不上，没有显示。", notShown = "这个附件不是能显示的图片。", tooLarge = "这张图太大，没有显示。";
const tooMany = "图太多，这张没取。", notRead = "这张图还没读到。", unreadable = "服务读不出这张图。";

export interface PictureDeps {
  api: Api;
  store: Store;
  projectId: string;
  mayRead(): boolean;
  /** Signed out or closed while it was being read: nothing more is written. */
  closed(): boolean;
  onUnauthenticated(code: string): void;
}

/** The names of one revision's pictures: kept here, or read now. `files` null: not known, and `problem` says why when the service said. */
async function listOf(deps: PictureDeps, ref: Fixed): Promise<{ files: Listed[] | null; problem: string | null }> {
  const kept = deps.store.resource("pictureList", ref.revisionId)?.body as { files: Listed[] } | undefined;
  // A list kept without the names to ask by is read again.
  if (kept?.files.every(file => file.blobId)) return { files: kept.files, problem: null };
  if (!deps.mayRead()) return { files: null, problem: null };
  try {
    for (let cursor: string | null | undefined, page = 0; page < 20; page++) {
      const found: Revisions = await deps.api.read<Revisions>(projectPath(deps.projectId, `/documents/${ref.documentId}/revisions?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`));
      const revision = found.items.find(item => item.id === ref.revisionId);
      if (revision) {
        const files = revision.assetsManifest.filter(asset => asset.mediaType.startsWith("image/"))
          .map(({ blobId, path, contentHash, size, mediaType }) => ({ blobId, path, contentHash, size, mediaType }));
        if (!deps.closed()) deps.store.putResource("pictureList", ref.revisionId, { body: { files }, version: null, stale: false });
        return { files, problem: null };
      }
      if (!(cursor = found.nextCursor)) break;
    }
    return { files: null, problem: unreadable };
  } catch (error) {
    if (error instanceof ServiceError && error.status === 401) throw error;
    return { files: null, problem: failureOf(error).message };
  }
}

/** One picture that will be shown if it is what the list says: with its bytes, or with why not. */
interface Wanted { ref: Fixed; file: Listed; bytes: Uint8Array | null; problem: string | null }

export function taskPictures(deps: PictureDeps, taskId: string): Promise<Reply<TaskPictures>> {
  return picturesOf(deps, async () => {
    // What the page shows is what is kept here; only a Task never kept is asked for.
    const detail = deps.store.resource("task", taskId)?.body as TaskDetail | undefined
      ?? (deps.mayRead() ? await deps.api.read<TaskDetail>(projectPath(deps.projectId, `/tasks/${taskId}`)) : null);
    return detail ? fixedDocuments(detail) : null;
  });
}

/** The attachments of one fixed revision of a Document: what was handed in places its own pictures, never a Task's of the same name. */
export const documentPictures = (deps: PictureDeps, documentId: string, revisionId: string): Promise<Reply<TaskPictures>> =>
  picturesOf(deps, async () => [{ documentId, revisionId, evidence: false }]);

/** `of` null: which documents they are is not known. */
async function picturesOf(deps: PictureDeps, of: () => Promise<Fixed[] | null>): Promise<Reply<TaskPictures>> {
  try {
    const { store, api } = deps;
    const refs = await of();
    if (!refs) return { ok: true, value: { pictures: [], unread: true, unlisted: true, problem: null } };
    const pictures: TaskPicture[] = [], wanted: Array<Wanted & { at: number }> = [];
    let unread = false, unlisted = false, problem: string | null = null, count = 0, total = 0;
    for (const ref of refs) {
      const list = await listOf(deps, ref);
      if (!list.files) { unread = unlisted = true; problem ??= list.problem; continue; }
      for (const file of list.files) {
        // Past a limit it is still named, so that its place in the words says why it is empty.
        const why = !shownTypes.has(file.mediaType) ? notShown : file.size > MEDIA_LIMITS.imageBytes ? tooLarge
          : count === mostPictures || total + file.size > mostBytes ? tooMany : null;
        if (!why) { count++; total += file.size; wanted.push({ ref, file, bytes: null, problem: null, at: pictures.length }); }
        pictures.push({ path: file.path, mediaType: file.mediaType, bytes: null, problem: why, evidence: ref.evidence, side: sideOf(file.path) });
      }
    }
    /** These bytes are the file the revision lists. */
    const intact = (file: Listed, bytes: Uint8Array | null): bytes is Uint8Array => !!bytes && bytes.length === file.size && hashOf(bytes) === file.contentHash;
    const judge = (item: Wanted, bytes: Uint8Array | null) => {
      if (!intact(item.file, bytes)) item.problem = wrong;
      else if (pictureType(bytes) === item.file.mediaType) item.bytes = bytes;
      else item.problem = notShown;
    };
    // All that is here is taken up first, so that none of it goes to make room for the rest. Checked again as it leaves the disk.
    const missing = wanted.filter(item => {
      const here = store.picture(item.file.contentHash);
      if (!intact(item.file, here)) return true;
      judge(item, here);
      return false;
    });
    const ask = async (item: Wanted) => {
      if (!deps.mayRead()) { item.problem = notRead; unread = true; return; }
      try {
        const answer = await api.read<Asset>(projectPath(deps.projectId, `/documents/${item.ref.documentId}/revisions/${item.ref.revisionId}/assets/${item.file.blobId}`));
        const bytes = new Uint8Array(Buffer.from(answer.base64, "base64"));
        // Kept when it is the listed file, shown or not: only one that came wrong, which may have been spoilt on the way, is asked for again.
        if (intact(item.file, bytes) && !deps.closed()) store.putPicture(item.file.contentHash, bytes);
        judge(item, bytes);
      } catch (error) {
        if (error instanceof ServiceError && error.status === 401) throw error;
        // The service has it and cannot give it, or it could not be asked: either way the others stand.
        if (error instanceof ServiceError && error.code === "ORIGINAL_UNAVAILABLE") item.problem = /hash mismatch/i.test(error.message) ? wrong : unreadable;
        else { item.problem = notRead; unread = true; problem ??= failureOf(error).message; }
      }
    };
    for (let from = 0; from < missing.length; from += atOnce) await Promise.all(missing.slice(from, from + atOnce).map(ask));
    for (const { at, bytes, problem: why } of wanted) pictures[at] = { ...pictures[at]!, bytes, problem: why };
    return { ok: true, value: { pictures, unread, unlisted, problem } };
  } catch (error) {
    if (error instanceof ServiceError && error.status === 401) deps.onUnauthenticated(error.code);
    return { ok: false, error: failureOf(error) };
  }
}
