/**
 * Pictures and files that go with words said to a seat. Pure: which of them the box takes and why not, what a pasted one is called, what has to go
 * up again after the seat changed its main Session, and what came back.
 */
import { MEDIA_LIMITS, type ImageType } from "@evoloop/contracts/session-media";
import type { SessionKey } from "@evoloop/contracts/session-work";

/** One that has gone up. Words name it by `mediaId`, and only in the Session it went to. */
export interface Attached { mediaId: string; sessionId: string; kind: "image" | "file"; name: string; byteSize: number | null; width: number | null; height: number | null }
/** What goes with the first words of a new session is in no Session yet: its `sessionId` is empty, and it is read under this. */
export const firstUploads = "first-words";
export const mediaFrom = (sessionId: string | null): SessionKey => sessionId ? `owned:${sessionId}` : firstUploads;

/** One hanging on a box. Its bytes are not here: the page holds them in memory until it is sent or taken off. */
export interface Hanging extends Attached { uploadedAt: string }

const at = (bytes: Uint8Array, offset: number, text: string): boolean => [...text].every((letter, index) => bytes[offset + index] === letter.charCodeAt(0));
/** Whether these are a picture an engine looks at: by the header, as the service judges it (coordinator, chat-media/images.ts), never by name or label. */
export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && at(bytes, 1, "PNG\r\n\x1a\n")) return "image/png";
  if (bytes.length >= 10 && (at(bytes, 0, "GIF87a") || at(bytes, 0, "GIF89a"))) return "image/gif";
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 16 && at(bytes, 0, "RIFF") && at(bytes, 8, "WEBP")) return "image/webp";
  return null;
}

/** One thing pasted, dropped or chosen. */
export interface Offered { byteSize: number; folder: boolean; image: boolean }
export interface BoxNow {
  /** How many hang on it already. */
  hanging: number;
  /** Of the seat; not known: a picture goes on, and it is seen when the words are sent. */
  takesImages: boolean | null | undefined;
  /** Why nothing at all can go on. */
  closed: "offline" | "old-service" | "new-session" | null;
}
/** One message takes no more: said of the one that would be too many, and of a box that has ended up with more. */
export const mostAtOnce = `一次最多 ${MEDIA_LIMITS.attachmentsPerInput} 个`;
const closedSaid = { offline: "现在离线", "old-service": "这个服务收不了图", "new-session": "第一句带不了图" } as const;
const megabytes = (bytes: number): string => `${Math.ceil(bytes / 1048576 * 10) / 10} MB`;
/** For each of them, in the order given: null when it goes on the box, else the few words said of it. */
export function refused(offered: readonly Offered[], box: BoxNow): (string | null)[] {
  let hanging = box.hanging;
  return offered.map(item => {
    const limit = item.image ? MEDIA_LIMITS.imageBytes : MEDIA_LIMITS.fileBytes;
    const why = box.closed ? closedSaid[box.closed] : item.folder ? "文件夹带不了" : item.byteSize === 0 ? "空的" : item.image && box.takesImages === false ? "它看不了图"
      : item.byteSize > limit ? `${megabytes(item.byteSize)}，最多 ${megabytes(limit)}`
      : hanging >= MEDIA_LIMITS.attachmentsPerInput ? mostAtOnce : null;
    if (why === null) hanging += 1;
    return why;
  });
}

/**
 * Copied out of a sheet or a web page, the clipboard often holds words and a picture of them: the words are what was meant. Copied as files
 * in a file manager, it holds the files and their names as words: the files were meant.
 */
export function pasteAttaches(text: string, names: readonly string[]): boolean {
  const known = new Set(names.map(name => name.normalize("NFC")));
  return known.size > 0 && text.split(/[\r\n]+/).every(line => !line || known.has(line.normalize("NFC")));
}

const ending: Record<ImageType, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const two = (value: number): string => String(value).padStart(2, "0");
/**
 * A pasted screenshot has no name worth keeping (the browser calls every one `image.png`): it is named by the minute, and a further one of the same
 * minute by a number too. Any other name is the file's own. `taken`: the names already on the box.
 */
export function pastedName(name: string, type: ImageType | null, when: Date, taken: readonly string[]): string {
  if (!type || name && !/^image\.(png|jpe?g|gif|webp)$/i.test(name)) return name || "文件";
  const stem = `截图 ${two(when.getHours())}-${two(when.getMinutes())}`, tail = `.${ending[type]}`;
  let next = `${stem}${tail}`;
  for (let number = 2; taken.includes(next); number += 1) next = `${stem} (${number})${tail}`;
  return next;
}
/** The service takes a name of at most 200 characters: it is cut before its ending. */
export function fitName(name: string): string {
  const said = name.trim() || "文件";
  if (said.length <= 200) return said;
  const dot = said.lastIndexOf("."), tail = dot > 0 && said.length - dot <= 16 ? said.slice(dot) : "";
  return said.slice(0, 200 - tail.length) + tail;
}

/**
 * After the seat changed its main Session, what hangs on the box is not in the one the words will go to. An engine reads pictures in the order they
 * were uploaded, so from the first one that is elsewhere on, all go up again. `bytes`: they are still in memory. `lost`: elsewhere, and they are not.
 */
export function goUpAgain(hanging: ReadonlyArray<{ sessionId: string; bytes: boolean }>, current: string): { again: number[]; lost: number[] } {
  const first = hanging.findIndex(item => item.sessionId !== current), again: number[] = [], lost: number[] = [];
  if (first < 0) return { again, lost };
  hanging.forEach((item, index) => {
    if (index < first) return;
    if (item.bytes) again.push(index); else if (item.sessionId !== current) lost.push(index);
  });
  return { again, lost };
}
/** The service clears an upload nothing was said with after seven days (docs/architecture/chat-media-diff-preview.md), and one for the first words
 * of a session that was not made after one. */
export const cleared = (uploadedAt: string, now: number, days = 7): boolean => now - Date.parse(uploadedAt) >= days * 24 * 3_600_000;

/** What a service from before pictures says of words that carry some. Its answer closes the sentence with a full stop, and may say more. */
const unknownToService = "请求里带了这个接口不认识的内容";
/** Words that carried these came back: what is said of the bad ones, and which they are. Null: nothing to do with what they carried. */
export function turnedBack(error: { code: string; message: string }, carried: readonly Attached[]): { said: string; bad: string[] } | null {
  if (!carried.length) return null;
  const all = carried.map(item => item.mediaId);
  if (error.message.includes(unknownToService)) return { said: "这个服务收不了图", bad: all };
  if (error.code === "IMAGE_INPUT_UNSUPPORTED") return { said: "它看不了图", bad: carried.filter(item => item.kind === "image").map(item => item.mediaId) };
  // Of one uploaded for first words, which is kept for a day, the service says it is not there.
  if (error.code !== "MEDIA_NOT_STORED" && !(error.code === "NOT_FOUND" && /图|文件|附件/.test(error.message))) return null;
  // The service names the missing one where it knows which.
  const named = new Set([...error.message.matchAll(/「([^」]*)」/g)].map(found => found[1]));
  const bad = carried.filter(item => named.has(item.name)).map(item => item.mediaId);
  return { said: "图没了，重贴", bad: bad.length ? bad : all };
}

/** What hangs on a box is kept beside its draft, so that it is there again after a restart: what the service made of it, not its bytes. */
export const hangingKey = (draftKey: string): string => `media:${draftKey}`;
export const writeHanging = (hanging: readonly Hanging[]): string => hanging.length ? JSON.stringify(hanging) : "";
const whole = (item: Partial<Hanging> | null): item is Hanging => !!item && typeof item.mediaId === "string" && typeof item.sessionId === "string"
  && (item.kind === "image" || item.kind === "file") && typeof item.name === "string" && typeof item.uploadedAt === "string";
export function readHanging(text: string): Hanging[] {
  if (!text) return [];
  try { const read: unknown = JSON.parse(text); return Array.isArray(read) ? read.filter(whole) : []; }
  catch { return []; }
}
