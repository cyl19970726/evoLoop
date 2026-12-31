import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DomainError } from "@evoloop/contracts/ports";
import type { SeatMediaKept } from "@evoloop/contracts/seats";
import { MEDIA_LIMITS, attachmentUpload, type SessionMediaRecord, type TimelineMediaRef } from "@evoloop/contracts/session-media";
import { sniffImage, type Thumbnailer } from "./images.js";
import type { MediaFiles } from "./files.js";
import { mediaMissing, mediaUnreadable } from "./media.js";

/** One uploaded before there is a Session, as it is written beside its bytes. */
interface Waiting {
  id: string; projectId: string; actorId: string; kind: "image" | "file"; name: string; mediaType: string; byteSize: number;
  width: number | null; height: number | null; contentHash: string; thumbByteSize: number | null; createdAt: string;
}
/** What goes with the first words of an own Session that is being made. */
interface Held { ids: string[]; at: string }
export interface WaitingUploadsDeps {
  /** Where they lie until there is a Session: a directory of its own inside the media root. */
  waiting: MediaFiles;
  /** Where the media of Sessions are. */
  files: MediaFiles;
  now(): string; canWrite(): boolean;
  /** Bytes the media of every Session take together. */
  storedBytes(): Promise<number>;
  thumbnail?: Thumbnailer; freeBytes?: () => Promise<number>;
  limits?: { projectBytes?: number; totalBytes?: number; minFreeBytes?: number };
}
const UNUSED_MS = 24 * 3600 * 1000, JUST_HELD_MS = 3600 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refuse = (code: string, message: string): never => { throw new DomainError(code, message); };
const gone = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === "ENOENT";

/**
 * Pictures and files for the first words of an own Session, from before there is one (docs/architecture/own-sessions.md §5). `session_media` belongs to a
 * Session, so until there is one they are kept as files, each with what is known of it beside it, and handed over under the same IDs.
 */
export class WaitingUploads {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly deps: WaitingUploadsDeps) {}

  /** One at a time: what is counted, held and cleared away is not changed by another meanwhile. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work);
    this.tail = next.catch(() => undefined);
    return next;
  }
  private path(projectId: string, id: string, ending: "json" | "held"): string {
    if (!uuid.test(projectId) || !uuid.test(id)) throw new Error("invalid media identity");
    return join(this.deps.waiting.root, projectId, `${id}.${ending}`);
  }
  /** Null only when it is not there: one that cannot be read now is not said to be gone. */
  private async parsed<T>(path: string): Promise<T | null> {
    try { return JSON.parse(await readFile(path, "utf8")) as T; } catch (error) { if (gone(error)) return null; throw error; }
  }
  private async write(path: string, value: unknown): Promise<void> {
    const part = `${path}.${randomUUID()}.part`;
    try { await writeFile(part, JSON.stringify(value), { mode: 0o600, flag: "wx" }); await rename(part, path); }
    catch (error) { await rm(part, { force: true }).catch(() => undefined); throw error; }
  }
  private async names(projectId: string): Promise<string[]> {
    try { return await readdir(join(this.deps.waiting.root, projectId)); } catch (error) { if (gone(error)) return []; throw error; }
  }
  private async projects(): Promise<string[]> {
    try { return (await readdir(this.deps.waiting.root)).filter(name => uuid.test(name)); } catch (error) { if (gone(error)) return []; throw error; }
  }
  private async bytesOf(projectId: string): Promise<number> {
    const sizes = await Promise.all((await this.names(projectId)).map(name => lstat(join(this.deps.waiting.root, projectId, name)).then(value => value.isFile() ? value.size : 0, () => 0)));
    return sizes.reduce((sum, size) => sum + size, 0);
  }

  /** Taken in as an upload to a Session is (`SessionMediaService.upload`), with the same limits and refusals. */
  async upload(projectId: string, actorId: string, body: unknown): Promise<Omit<SessionMediaRecord, "sessionId"> & { sessionId: null }> {
    if (!this.deps.canWrite()) refuse("FORBIDDEN", "当前实例不是写入方，不能上传");
    const input = attachmentUpload.parse(body), bytes = Buffer.from(input.dataBase64, "base64");
    if (!bytes.length) refuse("MEDIA_EMPTY", "上传的文件是空的");
    const info = sniffImage(bytes), limit = info ? MEDIA_LIMITS.imageBytes : MEDIA_LIMITS.fileBytes;
    if (bytes.length > limit) refuse("MEDIA_REFUSED", `超过 ${Math.round(limit / 1048576)} MB 上限（${bytes.length} 字节），没有保存`);
    const { waiting } = this.deps, id = randomUUID(), key = waiting.keyOf(projectId, id), thumbKey = waiting.keyOf(projectId, id, true);
    return this.exclusive(async () => {
      if (await this.bytesOf(projectId) + bytes.length > (this.deps.limits?.projectBytes ?? MEDIA_LIMITS.sessionBytes))
        refuse("MEDIA_QUOTA", "还没发出去的图片和附件已达 256 MB 上限，先发掉一些再传");
      const total = this.deps.limits?.totalBytes ?? MEDIA_LIMITS.totalBytes, held = await Promise.all((await this.projects()).map(value => this.bytesOf(value)));
      if (await this.deps.storedBytes() + held.reduce((sum, size) => sum + size, 0) + bytes.length > total)
        refuse("MEDIA_QUOTA", `整个实例的图片和附件已达 ${Math.round(total / 1048576)} MB 上限，先清理再传`);
      if (await (this.deps.freeBytes?.() ?? waiting.freeBytes()) - bytes.length < (this.deps.limits?.minFreeBytes ?? MEDIA_LIMITS.minFreeBytes))
        refuse("MEDIA_DISK_LOW", "磁盘剩余空间不足，暂时不保存图片和附件，先清理磁盘");
      try {
        await waiting.put(key, bytes);
        const thumbByteSize = info && Math.max(info.width ?? 0, info.height ?? 0) > MEDIA_LIMITS.thumbnailEdge ? await this.thumbnail(key, thumbKey) : null;
        const record: Waiting = { id, projectId, actorId, kind: info ? "image" : "file", name: input.name.slice(0, 200), mediaType: info?.type ?? "application/octet-stream",
          byteSize: bytes.length, width: info?.width ?? null, height: info?.height ?? null, contentHash: createHash("sha256").update(bytes).digest("hex"),
          thumbByteSize, createdAt: this.deps.now() };
        // Last: what is not written beside its bytes is not there for anybody.
        await this.write(this.path(projectId, id, "json"), record);
        return { projectId, id, sessionId: null, origin: "upload", kind: record.kind, state: "stored", name: record.name, mediaType: record.mediaType, byteSize: record.byteSize,
          width: record.width, height: record.height, hasThumbnail: thumbByteSize !== null, reason: null, turnId: null, itemId: null, actorId, createdAt: record.createdAt };
      } catch (error) { await waiting.remove([key, thumbKey]); throw error; }
    });
  }
  private async thumbnail(key: string, thumbKey: string): Promise<number | null> {
    const { waiting, thumbnail } = this.deps, at = waiting.pathOf(thumbKey);
    try {
      if (!thumbnail || !await thumbnail(waiting.pathOf(key), at, MEDIA_LIMITS.thumbnailEdge)) return null;
      const made = await lstat(at);
      if (!made.isFile() || !made.size) return null;
      await chmod(at, 0o600);
      return made.size;
    } catch { return null; }
  }
  private async record(projectId: string, id: string): Promise<Waiting | null> { return this.parsed<Waiting>(this.path(projectId, id, "json")); }

  /** For whoever uploaded it; null for everybody else, and once it is no longer kept here. */
  async bytes(projectId: string, actorId: string, id: string, variant: "thumb" | "original"):
    Promise<{ bytes: Buffer; mediaType: string; name: string; kind: "image" | "file"; fallback: boolean } | null> {
    const found = await this.record(projectId, id);
    if (!found || found.actorId !== actorId) return null;
    const { waiting } = this.deps, thumb = variant === "thumb" && found.thumbByteSize !== null;
    try {
      return { bytes: await waiting.read(waiting.keyOf(projectId, id, thumb), MEDIA_LIMITS.fileBytes), mediaType: found.mediaType, name: found.name, kind: found.kind,
        fallback: variant === "thumb" && !thumb && Math.max(found.width ?? 0, found.height ?? 0) > MEDIA_LIMITS.thumbnailEdge };
    } catch (error) { if (gone(error)) return null; throw error; }
  }

  /**
   * Keeps these for the first words of the own Session of this ID, for as long as it takes to make it. Refused when one is not there, or is somebody
   * else's, and a picture for an engine that takes none: then nothing is kept.
   */
  async hold(projectId: string, actorId: string, ownSessionId: string, ids: readonly string[], takesImages: boolean | null): Promise<void> {
    const unique = [...new Set(ids)];
    if (!unique.length) return;
    await this.exclusive(async () => {
      for (const id of unique) {
        const found = await this.record(projectId, id);
        if (!found || found.actorId !== actorId) return refuse("NOT_FOUND", "有一张图或一个文件已经不在了。重新加一次再发。");
        if (found.kind === "image" && takesImages === false) refuse("IMAGE_INPUT_UNSUPPORTED", "这个模型看不了图，会话没有开。去掉图再发，或者换一个看得了图的。");
        await this.deps.waiting.check(this.deps.waiting.keyOf(projectId, id)).catch(error => { throw gone(error) ? mediaMissing(found.name) : mediaUnreadable(found.name, error); });
      }
      await this.write(this.path(projectId, ownSessionId, "held"), { ids: unique, at: this.deps.now() } satisfies Held);
    });
  }
  async release(projectId: string, ownSessionId: string): Promise<void> { await rm(this.path(projectId, ownSessionId, "held"), { force: true }); }
  /** What is kept for it, in the order it was uploaded; empty when nothing is. */
  private async kept(projectId: string, ownSessionId: string): Promise<Waiting[]> {
    const held = await this.parsed<Held>(this.path(projectId, ownSessionId, "held"));
    const found = await Promise.all((held?.ids ?? []).map(async id => await this.record(projectId, id) ?? refuse("MEDIA_NOT_STORED", "带的图或文件有一项已经不在了")));
    return found.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }
  /** As the page shows them with the words. */
  async shown(projectId: string, ownSessionId: string): Promise<TimelineMediaRef[]> {
    return (await this.kept(projectId, ownSessionId).catch(() => [])).map(({ id, kind, name, width, height, byteSize }) =>
      ({ mediaId: id, kind, state: "stored", name, width, height, byteSize, reason: null }));
  }
  /**
   * Puts the bytes where those of Sessions are, and says what is to be written of them with the Session. Done again it writes the same files again: a
   * copy that broke off is not taken for a whole one, and one that no Session came to use is cleared away with the other files nobody refers to.
   */
  async place(projectId: string, ownSessionId: string): Promise<SeatMediaKept[]> {
    const { waiting, files } = this.deps, out: SeatMediaKept[] = [];
    for (const item of await this.kept(projectId, ownSessionId)) {
      const copy = async (thumb: boolean) => {
        const key = files.keyOf(projectId, item.id, thumb), bytes = await waiting.read(waiting.keyOf(projectId, item.id, thumb), MEDIA_LIMITS.fileBytes);
        await files.remove([key]);
        await files.put(key, bytes);
        return key;
      };
      try {
        const storageKey = await copy(false), thumbKey = item.thumbByteSize === null ? null : await copy(true);
        out.push({ id: item.id, kind: item.kind, name: item.name, mediaType: item.mediaType, byteSize: item.byteSize, width: item.width, height: item.height,
          contentHash: item.contentHash, storageKey, thumbKey, thumbByteSize: item.thumbByteSize, actorId: item.actorId, createdAt: item.createdAt });
      } catch (error) { throw gone(error) ? mediaMissing(item.name) : mediaUnreadable(item.name, error); }
    }
    return out;
  }

  /** Clears away what nobody sent for a day, and what was kept for a Session that no longer needs it. */
  async sweep(needed: (projectId: string, ownSessionId: string) => Promise<boolean>): Promise<number> {
    let removed = 0;
    for (const projectId of await this.projects()) removed += await this.exclusive(async () => {
      const old = async (name: string, ms: number) => { const at = await lstat(join(this.deps.waiting.root, projectId, name)).catch(() => null); return !!at && Date.now() - at.mtimeMs > ms; };
      const names = await this.names(projectId), keep = new Set<string>();
      for (const name of names.filter(value => value.endsWith(".held"))) {
        const id = name.slice(0, -".held".length);
        // One written just now may be for a Session whose record is only being written.
        if (!uuid.test(id) || await old(name, JUST_HELD_MS) && !await needed(projectId, id)) { await rm(join(this.deps.waiting.root, projectId, name), { force: true }); continue; }
        for (const held of (await this.parsed<Held>(this.path(projectId, id, "held")))?.ids ?? []) keep.add(held);
      }
      let count = 0;
      for (const name of names) {
        const id = name.split(".")[0]!;
        if (name.endsWith(".held") || keep.has(id) || !await old(name, UNUSED_MS)) continue;
        await rm(join(this.deps.waiting.root, projectId, name), { force: true });
        if (name === id) count++;
      }
      return count;
    });
    return removed;
  }
}
