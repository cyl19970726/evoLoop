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
const tooMany = "图太多，这张没取。", notRead = "这张图还没读到。";

export interface PictureDeps {
  api: Api;
  store: Store;
  projectId: string;
  mayRead(): boolean;
  /** Signed out or closed while it was being read: nothing more is written. */
  closed(): boolean;
  onUnauthenticated(code: string): void;
}

type Picture = { path: string; mediaType: string; bytes: Uint8Array | null; problem: string | null };
/** `unread`: some of it could not be read now; `problem`: why. `unlisted`: not even the names of its files are known. */
interface OfRevision { pictures: Picture[]; unread: boolean; unlisted?: boolean; problem: string | null }

/**
 * The pictures of one revision's attachments: each either with its bytes, or with why it is not shown. Each stands for itself: one that is wrong,
 * not a picture or not read does not take the others with it.
 */
async function ofRevision(deps: PictureDeps, ref: Fixed): Promise<OfRevision> {
  const { store, api } = deps;
  const kept = store.resource("pictureList", ref.revisionId)?.body as { files: Listed[] } | undefined;
  const without = (file: Listed, problem: string): Picture => ({ path: file.path, mediaType: file.mediaType, bytes: null, problem });
  /** These bytes are the file the revision lists. */
  const intact = (file: Listed, bytes: Uint8Array | null): bytes is Uint8Array => !!bytes && bytes.length === file.size && hashOf(bytes) === file.contentHash;
  const judged = (file: Listed, bytes: Uint8Array | null): Picture => {
    if (file.size > MEDIA_LIMITS.imageBytes) return without(file, tooLarge);
    if (!intact(file, bytes)) return without(file, wrong);
    return pictureType(bytes) === file.mediaType ? { ...without(file, ""), bytes, problem: null } : without(file, notShown);
  };
  // Checked again as it leaves the disk. One that is gone or damaged there is read from the service anew.
  const here = (kept?.files ?? []).map(file => ({ file, bytes: file.size > MEDIA_LIMITS.imageBytes ? null : store.picture(file.contentHash) }));
  const all = here.every(({ file, bytes }) => file.size > MEDIA_LIMITS.imageBytes || intact(file, bytes));
  if (kept && all) return { pictures: here.map(({ file, bytes }) => judged(file, bytes)), unread: false, problem: null };
  // What is here is shown also when the rest cannot be read now.
  const partly = (problem: string | null): OfRevision => ({ unread: true, unlisted: !kept, problem,
    pictures: here.map(({ file, bytes }) => file.size > MEDIA_LIMITS.imageBytes || intact(file, bytes) ? judged(file, bytes) : without(file, notRead)) });
  if (!deps.mayRead()) return partly(null);
  let original: Original;
  try { original = await api.read<Original>(projectPath(deps.projectId, `/documents/${ref.documentId}/revisions/${ref.revisionId}/original`)); }
  catch (error) {
    if (error instanceof ServiceError && error.status === 401) throw error;
    return partly(failureOf(error).message);
  }
  const files: Listed[] = original.revision.assetsManifest.filter(asset => asset.mediaType.startsWith("image/"))
    .map(({ path, contentHash, size, mediaType }) => ({ path, contentHash, size, mediaType }));
  if (original.status !== "available") return { unread: false, problem: null,
    pictures: files.map(file => without(file, original.reason === "hash_mismatch" ? wrong : "服务读不出这张图。")) };
  const sent = new Map((original.assets ?? []).map(asset => [asset.path, asset.base64]));
  const read = files.map(file => { const base64 = sent.get(file.path); return { file, bytes: base64 === undefined ? null : new Uint8Array(Buffer.from(base64, "base64")) }; });
  if (!deps.closed()) {
    // Kept when it is the listed file, shown or not: only one that came wrong, which may have been spoilt on the way, is asked for again.
    for (const { file, bytes } of read) if (file.size <= MEDIA_LIMITS.imageBytes && intact(file, bytes)) store.putPicture(file.contentHash, bytes);
    store.putResource("pictureList", ref.revisionId, { body: { files }, version: null, stale: false });
  }
  return { pictures: read.map(({ file, bytes }) => judged(file, bytes)), unread: false, problem: null };
}

export async function taskPictures(deps: PictureDeps, taskId: string): Promise<Reply<TaskPictures>> {
  try {
    // What the page shows is what is kept here; only a Task never kept is asked for.
    const detail = deps.store.resource("task", taskId)?.body as TaskDetail | undefined
      ?? (deps.mayRead() ? await deps.api.read<TaskDetail>(projectPath(deps.projectId, `/tasks/${taskId}`)) : null);
    if (!detail) return { ok: true, value: { pictures: [], unread: true, unlisted: true, problem: null } };
    const pictures: TaskPicture[] = [];
    let unread = false, unlisted = false, problem: string | null = null, shown = 0, bytes = 0;
    for (const ref of fixedDocuments(detail)) {
      const found = await ofRevision(deps, ref);
      unread ||= found.unread; unlisted ||= found.unlisted === true; problem ??= found.problem;
      for (const item of found.pictures) {
        // Past the limit it is still named, so that its place in the words says why it is empty.
        const over = !!item.bytes && (shown === mostPictures || bytes + item.bytes.length > mostBytes);
        if (item.bytes && !over) { shown++; bytes += item.bytes.length; }
        pictures.push({ ...item, ...over ? { bytes: null, problem: tooMany } : {}, evidence: ref.evidence, side: sideOf(item.path) });
      }
    }
    return { ok: true, value: { pictures, unread, unlisted, problem } };
  } catch (error) {
    if (error instanceof ServiceError && error.status === 401) deps.onUnauthenticated(error.code);
    return { ok: false, error: failureOf(error) };
  }
}
