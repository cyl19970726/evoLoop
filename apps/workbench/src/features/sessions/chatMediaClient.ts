// Reads for what a conversation shows besides words (agent-chat canvas row 4: ChatImages, ChatFigure, ChatDev): the images it saw or made and the
// ones the reader attaches, a round's changes, the pull requests it names and the pages it published. Design of the service side:
// docs/architecture/chat-media-diff-preview.md. Images need the reader's own sign-in, so they are fetched as bytes and shown from a local address.
import type { SessionMediaRecord } from "@evoloop/contracts/session-media";
import type { TurnDiffRead } from "@evoloop/contracts/turn-diffs";
import type { PullRequestStatus } from "@evoloop/contracts/pull-requests";
import type { PublishedPageLink } from "@evoloop/contracts/published-pages";
import type { SessionTurnChanges } from "@evoloop/contracts/session-timeline";
import { ApiError, request } from "../../shared/api";
import { requestAuth } from "../../shared/identity";

const part = encodeURIComponent;
const sessionPath = (projectId: string, sessionId: string) => `/api/projects/${part(projectId)}/sessions/${part(sessionId)}`;

// ── images ──
/** Local addresses of images already fetched, per medium and size; kept for the page's life (an image does not change under its ID). */
const blobs = new Map<string, Promise<string>>();

/** A local address for one stored image (`thumb` is about 320 on its long side; the service falls back to the original where it cannot make one). */
export function mediaAddress(projectId: string, sessionId: string, mediaId: string, variant: "thumb" | "original"): Promise<string> {
  const key = `${projectId}\0${mediaId}\0${variant}`;
  const known = blobs.get(key);
  if (known) return known;
  const read = (async () => {
    const auth = requestAuth("", "GET");
    const response = await fetch(`${sessionPath(projectId, sessionId)}/media/${part(mediaId)}?variant=${variant}`, { headers: auth.headers, credentials: auth.credentials });
    if (!response.ok) {
      let message = `读图失败（${response.status}）`;
      try { const body = await response.json() as { message?: unknown }; if (typeof body.message === "string") message = body.message; } catch { /* not JSON */ }
      throw new ApiError(response.status, message);
    }
    return URL.createObjectURL(await response.blob());
  })();
  blobs.set(key, read);
  read.catch(() => blobs.delete(key));
  return read;
}

/** The words for a size in bytes, as the page writes them elsewhere (38 KB). */
export function byteText(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "";
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ── attachments ──
export const attachmentCodes: Readonly<Record<string, string>> = {
  MEDIA_QUOTA: "这个智能体存的图和文件已经到上限了",
  MEDIA_DISK_LOW: "实例所在的磁盘快满了，先不收新文件",
  MEDIA_TOO_LARGE: "文件太大：图片最多 10 MB，其他文件最多 20 MB",
  FORBIDDEN: "你现在的身份不能给它传文件",
};

/** Reads a file as base64 (the upload carries it in JSON). */
function base64Of(file: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => { const text = String(reader.result ?? ""); done(text.slice(text.indexOf(",") + 1)); };
    reader.onerror = () => fail(new Error("读不了这个文件"));
    reader.readAsDataURL(file);
  });
}

/**
 * Uploads one file to the agent's Session and answers its record; `progress` gets 0–1 as the bytes go out. A refusal is an ApiError with the
 * service's code in `detail`; an abort rejects with an AbortError.
 */
export async function uploadAttachment(projectId: string, sessionId: string, file: File, name: string, progress: (share: number) => void, signal: AbortSignal): Promise<SessionMediaRecord> {
  const dataBase64 = await base64Of(file);
  if (signal.aborted) throw new DOMException("aborted", "AbortError");
  const body = JSON.stringify({ name, ...(file.type ? { mediaType: file.type } : {}), dataBase64 });
  return new Promise((done, fail) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${sessionPath(projectId, sessionId)}/attachments`);
    const auth = requestAuth("", "POST");
    for (const [key, value] of Object.entries(auth.headers)) xhr.setRequestHeader(key, value);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.withCredentials = auth.credentials === "include";
    xhr.upload.onprogress = event => { if (event.lengthComputable) progress(event.loaded / event.total); };
    xhr.onload = () => {
      let parsed: unknown = null;
      try { parsed = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && parsed && typeof parsed === "object" && typeof (parsed as SessionMediaRecord).id === "string") return done(parsed as SessionMediaRecord);
      const raw = (parsed ?? {}) as { code?: unknown; message?: unknown };
      const code = typeof raw.code === "string" ? raw.code : null;
      fail(new ApiError(xhr.status, code && attachmentCodes[code] ? attachmentCodes[code]! : typeof raw.message === "string" ? raw.message : `没传上（${xhr.status}）`, parsed));
    };
    xhr.onerror = () => fail(new ApiError(0, "连接断了，没传上"));
    xhr.onabort = () => fail(new DOMException("aborted", "AbortError"));
    signal.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

// ── a round's changes, pull requests, published pages ──
export function chatDevClient(projectId: string) {
  return {
    turnDiff: (sessionId: string, turnId: string, signal?: AbortSignal) =>
      request<TurnDiffRead>("", `${sessionPath(projectId, sessionId)}/turns/${part(turnId)}/diff`, 15000, { signal }),
    /** A round's own file-change steps (the older read, used when the round's diff was not recorded). */
    turnChanges: (sessionKey: string, turnId: string, signal?: AbortSignal) =>
      request<SessionTurnChanges>("", `/api/projects/${part(projectId)}/session-work/${part(sessionKey)}/turns/${part(turnId)}/changes`, 15000, { signal }),
    /** One pull request this project's deliveries name; 404 when none names it (the card is then left out). */
    pullRequest: (number: number, signal?: AbortSignal) =>
      request<PullRequestStatus>("", `/api/projects/${part(projectId)}/pull-requests/${number}`, 20000, { signal }),
    pageLink: (sessionId: string, pageId: string) =>
      request<PublishedPageLink>("", `${sessionPath(projectId, sessionId)}/pages/${part(pageId)}/link`, 15000, { method: "POST" }),
  };
}

/** The pull request numbers a reply names (`#742`, `PR 742`, `…/pull/742`), first two, in order. */
export function pullRequestNumbers(body: string): number[] {
  const found: number[] = [];
  for (const match of body.matchAll(/\/pull\/(\d{1,7})(?!\d)|(?:\bPR\s*#?|(?<![\w&/#])#)(\d{1,7})(?!\d)/gi)) {
    const number = Number(match[1] ?? match[2]);
    if (number > 0 && !found.includes(number)) found.push(number);
    if (found.length === 2) break;
  }
  return found;
}
