import { z } from "zod";

/** Limits shared by the coordinator, the adapter and the tests (design: docs/architecture/chat-media-diff-preview.md §2). */
export const MEDIA_LIMITS = {
  imageBytes: 10 * 1024 * 1024,
  fileBytes: 20 * 1024 * 1024,
  sessionBytes: 256 * 1024 * 1024,
  /** All media of the instance together. */
  totalBytes: 8 * 1024 * 1024 * 1024,
  /** Nothing new is written when the disk holding the media root has less than this free. */
  minFreeBytes: 2 * 1024 * 1024 * 1024,
  attachmentsPerInput: 8,
  thumbnailEdge: 320,
  textReadBytes: 1024 * 1024,
} as const;

export type MediaOrigin = "viewed" | "reply" | "upload" | "file_read";
export type MediaKind = "image" | "file";
export type MediaState = "stored" | "skipped";
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** What a reader sees of one stored or refused medium. A skipped medium carries a human reason, never bytes. */
export interface SessionMediaRecord {
  projectId: string; id: string; sessionId: string;
  origin: MediaOrigin; kind: MediaKind; state: MediaState;
  name: string; mediaType: string | null; byteSize: number | null; width: number | null; height: number | null;
  hasThumbnail: boolean; reason: string | null;
  turnId: string | null; itemId: string | null; actorId: string | null; createdAt: string;
}
/** The reference a timeline entry carries; bytes come from the media read API. */
export interface TimelineMediaRef {
  mediaId: string; kind: MediaKind; state: MediaState; name: string;
  width: number | null; height: number | null; byteSize: number | null; reason: string | null;
}
export const toMediaRef = (r: SessionMediaRecord): TimelineMediaRef =>
  ({ mediaId: r.id, kind: r.kind, state: r.state, name: r.name, width: r.width, height: r.height, byteSize: r.byteSize, reason: r.reason });

export const attachmentUpload = z.strictObject({
  name: z.string().trim().min(1).max(200),
  mediaType: z.string().trim().min(1).max(100).optional(),
  /** Base64 of the file; the server judges the type by content, not by this label. */
  dataBase64: z.string().min(1).max(Math.ceil(MEDIA_LIMITS.fileBytes * 4 / 3) + 8),
});
export type AttachmentUpload = z.infer<typeof attachmentUpload>;
export const attachmentIds = z.array(z.uuid()).max(MEDIA_LIMITS.attachmentsPerInput);

export type FileReadKind = "text" | "html" | "image" | "binary";
export type FileReadResult =
  | { kind: "text" | "html"; path: string; byteSize: number; text: string; truncated: boolean }
  | { kind: "image"; path: string; byteSize: number; mediaId: string; width: number | null; height: number | null }
  | { kind: "binary"; path: string; byteSize: number; mediaType: string | null };

/** Header the thumbnail route sets when no thumbnail could be made and the original is served instead. */
export const THUMBNAIL_FALLBACK_HEADER = "x-evoloop-thumbnail";
