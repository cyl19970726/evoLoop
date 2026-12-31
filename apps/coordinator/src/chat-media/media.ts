import { createHash, randomUUID } from "node:crypto";
import { chmod, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join } from "node:path";
import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError, type UnitOfWork } from "@evoloop/contracts/ports";
import type { RuntimeEvent, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import { MEDIA_LIMITS, attachmentUpload, toMediaRef, type FileReadResult, type MediaOrigin, type SessionMediaRecord, type TimelineMediaRef } from "@evoloop/contracts/session-media";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { MediaRow, PgSessionMedia } from "@evoloop/adapter-postgres/chat-media";
import { sniffImage, type Thumbnailer } from "./images.js";
import type { MediaFiles } from "./files.js";
import { ReadRefusal, inside, readRegularFile } from "./safe-read.js";

const object = (v: unknown): Record<string, unknown> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const sourceKeyOf = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
const imageExt = /\.(?:png|jpe?g|gif|webp)$/i;

/** Local image references in an agent's reply: Markdown images and bare absolute paths. External URLs are never returned. */
export function localImageRefs(text: string, cwd: string): string[] {
  const found = new Set<string>();
  const add = (raw: string) => {
    let p = raw.trim().replace(/^<|>$/g, "");
    if (/^[a-z][a-z0-9+.-]*:/i.test(p) && !p.startsWith("file://")) return;
    if (p.startsWith("file://")) p = decodeURIComponent(p.slice(7));
    if (!imageExt.test(p.split(/[?#]/)[0]!)) return;
    p = p.split(/[?#]/)[0]!;
    found.add(p.startsWith("/") ? p : join(cwd, p));
  };
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g)) add(m[1]!);
  for (const m of text.matchAll(/(?:^|[\s("'`])(\/[^\s"'`)<>]+\.(?:png|jpe?g|gif|webp))(?![\w/-]|\.\w)/gi)) add(m[1]!);
  return [...found].slice(0, 8);
}
const safeName = (name: string) => {
  const cleaned = name.replace(/[\u0000-\u001f/\\:*?"<>|]/g, "_").replace(/^\.+/, "").trim().slice(0, 100);
  return cleaned || "file";
};

/** Names the one that is missing: nothing is sent, and the sender has to know which to add again. */
export const mediaMissing = (name: string, reason?: string | null) =>
  new DomainError("MEDIA_NOT_STORED", `带的「${name}」${reason ? `没有留下：${reason}` : "已经不在了"}。这句没有送，重新贴一次再发。`);
/** `cause` is for the log: what the file system said is not for whoever sent it. */
export const mediaUnreadable = (name: string, cause: unknown) =>
  Object.assign(new DomainError("MEDIA_NOT_STORED", `带的「${name}」现在读不出来。这句没有送，重新贴一次再发。`), { cause });

export interface MediaServiceDeps {
  store: PgSessionMedia; files: MediaFiles; uow: UnitOfWork; canWrite: () => boolean;
  /** Where a Session given `cwd` is at work now (`SceneService.directory`): a file is read where the right pane lists it. Absent (some tests): `cwd`. */
  directory?(projectId: string, sessionId: string, cwd: string): Promise<string>;
  thumbnail?: Thumbnailer; log?: (message: string) => void;
  /** Free bytes on the disk the media root is on; default: asked of the file system. */
  freeBytes?: () => Promise<number>;
  limits?: { totalBytes?: number; minFreeBytes?: number };
}
export interface PreparedAttachments { imagePaths: string[]; note: string; ids: string[] }
/** Attachment copies and files nobody refers to are removed once they are this old. */
const ATTACHMENT_COPY_MS = 30 * 24 * 3600 * 1000, ORPHAN_MIN_AGE_MS = 3600 * 1000;

export class SessionMediaService {
  private readonly chains = new Map<string, Promise<void>>();
  private lockTail: Promise<void> = Promise.resolve();
  constructor(private readonly deps: MediaServiceDeps) {}

  /** One write decision at a time: the size checks, the file and the row happen together, so two uploads cannot both pass a check that only one fits. */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const before = this.lockTail;
    let release!: () => void;
    this.lockTail = new Promise<void>(resolve => { release = resolve; });
    await before;
    try { return await fn(); } finally { release(); }
  }

  private async session(principal: Principal, projectId: string, sessionId: string): Promise<RuntimeSessionRecord> {
    if (!hasPermission(principal, projectId, "session") || !mayAccessSession(principal, projectId, sessionId))
      throw new DomainError("FORBIDDEN", "读取这个 Session 的图片和附件需要它的 Session 权限");
    return this.record(projectId, sessionId);
  }
  private async record(projectId: string, sessionId: string): Promise<RuntimeSessionRecord> {
    const session = await this.deps.uow.read(projectId, r => r.getRuntimeSession(sessionId));
    if (!session || session.projectId !== projectId) throw new DomainError("NOT_FOUND", "Session 不存在");
    return session;
  }

  /** Stores bytes (or records why not) for one source. Never throws for a bad source: the row says what happened. A reader that is not the writer cannot store anything. */
  async ingestBytes(projectId: string, sessionId: string, a: {
    origin: MediaOrigin; name: string; bytes: Buffer | null; refusal?: string; turnId: string | null; itemId: string | null;
    sourceKey: string; actorId: string | null; declaredType?: string | undefined; asFile?: boolean;
  }): Promise<MediaRow> {
    if (!this.deps.canWrite()) throw new DomainError("FORBIDDEN", "当前实例不是写入方，不能保存图片或附件");
    const id = randomUUID();
    const base = { projectId, id, sessionId, origin: a.origin, name: a.name.slice(0, 200), turnId: a.turnId, itemId: a.itemId, sourceKey: a.sourceKey, actorId: a.actorId };
    const skip = async (kind: "image" | "file", reason: string) => (await this.deps.store.insert({ ...base, kind, state: "skipped", mediaType: null, byteSize: null,
      width: null, height: null, contentHash: null, storageKey: null, thumbKey: null, thumbByteSize: null, reason })).row;
    if (!a.bytes) return skip("image", a.refusal ?? "没有读到内容");
    const info = a.asFile ? null : sniffImage(a.bytes);
    const kind = info ? "image" : "file";
    if (!info && a.origin !== "upload") return skip("image", "这个文件不是图片（按文件头判断），没有保存");
    const limit = kind === "image" ? MEDIA_LIMITS.imageBytes : MEDIA_LIMITS.fileBytes;
    if (a.bytes.length > limit) return skip(kind, `超过 ${Math.round(limit / 1048576)} MB 上限（${a.bytes.length} 字节），没有保存`);
    const bytes = a.bytes;
    const hash = createHash("sha256").update(bytes).digest("hex");
    const refuse = (code: string, message: string) => { if (a.origin === "upload") throw new DomainError(code, message); return skip(kind, `${message.replace(/，先清理再传$/, "")}，没有保存`); };
    return this.exclusive(async () => {
      const used = await this.deps.store.sessionBytes(projectId, sessionId);
      if (used + bytes.length > MEDIA_LIMITS.sessionBytes) return refuse("MEDIA_QUOTA", "这个 Session 的图片和附件已达 256 MB 上限，先清理再传");
      // The same bytes are kept once: a row that finds them already stored points at that file.
      const same = await this.deps.store.findStoredByHash(projectId, hash, kind);
      let key: string, thumbKey: string | null = null, thumbSize: number | null = null, wrote = false;
      if (same) { key = same.storageKey; thumbKey = same.thumbKey; thumbSize = same.thumbByteSize; }
      else {
        const totalLimit = this.deps.limits?.totalBytes ?? MEDIA_LIMITS.totalBytes;
        if (await this.deps.store.totalBytes() + bytes.length > totalLimit)
          return refuse("MEDIA_QUOTA", `整个实例的图片和附件已达 ${Math.round(totalLimit / 1048576)} MB 上限，先清理再传`);
        const free = await (this.deps.freeBytes?.() ?? this.deps.files.freeBytes());
        const floor = this.deps.limits?.minFreeBytes ?? MEDIA_LIMITS.minFreeBytes;
        if (free - bytes.length < floor) return refuse("MEDIA_DISK_LOW", "磁盘剩余空间不足，暂时不保存图片和附件，先清理磁盘");
        key = this.deps.files.keyOf(projectId, id);
        await this.deps.files.put(key, bytes);
        wrote = true;
        if (info && Math.max(info.width ?? 0, info.height ?? 0) > MEDIA_LIMITS.thumbnailEdge && this.deps.thumbnail) {
          const tk = this.deps.files.keyOf(projectId, id, true);
          try {
            if (await this.deps.thumbnail(this.deps.files.pathOf(key), this.deps.files.pathOf(tk), MEDIA_LIMITS.thumbnailEdge)) {
              const st = await stat(this.deps.files.pathOf(tk));
              if (st.isFile() && st.size > 0) { thumbKey = tk; thumbSize = st.size; await chmod(this.deps.files.pathOf(tk), 0o600); }
            }
          } catch { /* no thumbnail: the original is served instead */ }
        }
      }
      try {
        const { row, created } = await this.deps.store.insert({ ...base, kind, state: "stored", mediaType: info?.type ?? "application/octet-stream",
          byteSize: bytes.length, width: info?.width ?? null, height: info?.height ?? null, contentHash: hash, storageKey: key, thumbKey, thumbByteSize: thumbSize, reason: null });
        // The source was already stored by an earlier call: this one's new file is not needed.
        if (!created && wrote) await this.deps.files.remove([key, ...(thumbKey ? [thumbKey] : [])]);
        return row;
      } catch (error) {
        // No row refers to a file written for this call: it must not stay behind.
        if (wrote) await this.deps.files.remove([key, ...(thumbKey ? [thumbKey] : [])]);
        throw error;
      }
    });
  }

  /** One local file as a medium of a Session. `restrictToCwd` for text the agent wrote; an image it viewed itself is not restricted. */
  async ingestPath(projectId: string, sessionId: string, a: { origin: MediaOrigin; path: string; cwd: string; restrictToCwd: boolean;
    turnId: string | null; itemId: string | null; actorId?: string | null }): Promise<MediaRow> {
    const name = basename(a.path);
    const common = { origin: a.origin, name, turnId: a.turnId, itemId: a.itemId, sourceKey: sourceKeyOf(a.path), actorId: a.actorId ?? null };
    try {
      const read = await readRegularFile(a.path, a.restrictToCwd ? a.cwd : null, MEDIA_LIMITS.imageBytes, "refuse");
      return await this.ingestBytes(projectId, sessionId, { ...common, bytes: read.bytes });
    } catch (error) {
      const reason = error instanceof ReadRefusal ? (error.code === "NOT_FOUND" ? "原件已经不存在，没能保存" :
        error.code === "OUTSIDE_ROOT" ? "图片在 Session 工作目录之外，没有保存" :
        error.code === "TOO_LARGE" ? `超过 ${Math.round(MEDIA_LIMITS.imageBytes / 1048576)} MB 上限，没有保存` : error.message) : "读取图片失败，没有保存";
      return this.ingestBytes(projectId, sessionId, { ...common, bytes: null, refusal: reason });
    }
  }

  /**
   * A picture from outside the Session's directory that this Turn has kept, and that has not been written since. Words that name it again would
   * be refused it for where it lies, which says that it was not kept while it is on the page above. One inside is taken in as ever.
   */
  private async keptAsItIs(projectId: string, sessionId: string, turnId: string, path: string, cwd: string): Promise<boolean> {
    const at = await this.deps.store.keptInTurn(projectId, sessionId, turnId, sourceKeyOf(path));
    if (!at) return false;
    try { return !inside(await realpath(cwd), await realpath(path)) && (await stat(path)).mtimeMs <= Date.parse(at); } catch { return false; }
  }

  /** Runtime events: a viewed image, one the agent drew (kept as viewed: the engine saved it, the agent did not name it) and local images named in a finished reply. Work is queued per Session. */
  onRuntimeEvent(event: RuntimeEvent): void {
    if (event.method !== "item/completed" || !event.projectId || !event.sessionId) return;
    const projectId = event.projectId, sessionId = event.sessionId;
    const params = object(event.params), item = object(params?.item);
    const turnId = event.turnId ?? (typeof params?.turnId === "string" ? params.turnId : null);
    if (!item || typeof item.id !== "string" || !turnId) return;
    const itemId = item.id;
    let work: ((cwd: string) => Promise<void>) | null = null;
    const path = item.type === "imageView" ? item.path : item.type === "imageGeneration" ? item.savedPath : null;
    if (typeof path === "string" && path)
      work = async cwd => { await this.ingestPath(projectId, sessionId, { origin: "viewed", path, cwd, restrictToCwd: false, turnId, itemId }); };
    else if (item.type === "agentMessage" && typeof item.text === "string" && item.text)
      work = async cwd => {
        for (const p of localImageRefs(item.text as string, cwd))
          if (!await this.keptAsItIs(projectId, sessionId, turnId, p, cwd)) await this.ingestPath(projectId, sessionId, { origin: "reply", path: p, cwd, restrictToCwd: true, turnId, itemId });
      };
    if (!work) return;
    const run = work, key = `${projectId}:${sessionId}`;
    const next = (this.chains.get(key) ?? Promise.resolve()).then(async () => {
      const session = await this.record(projectId, sessionId);
      await run(session.cwd);
    }).catch(error => this.deps.log?.(`media ingest failed: ${error instanceof Error ? error.message : String(error)}`));
    this.chains.set(key, next);
    void next.finally(() => { if (this.chains.get(key) === next) this.chains.delete(key); });
  }
  /** Resolves when every queued ingest has finished (tests). */
  async idle(): Promise<void> { while (this.chains.size) await Promise.all([...this.chains.values()]); }

  async upload(principal: Principal, projectId: string, sessionId: string, body: unknown): Promise<SessionMediaRecord> {
    await this.session(principal, projectId, sessionId);
    if (!this.deps.canWrite()) throw new DomainError("FORBIDDEN", "当前实例不是写入方，不能上传");
    const input = attachmentUpload.parse(body);
    const bytes = Buffer.from(input.dataBase64, "base64");
    if (!bytes.length) throw new DomainError("MEDIA_EMPTY", "上传的文件是空的");
    const row = await this.ingestBytes(projectId, sessionId, { origin: "upload", name: input.name, bytes, turnId: null, itemId: null,
      sourceKey: randomUUID(), actorId: principal.actorId, declaredType: input.mediaType });
    if (row.state === "skipped") throw new DomainError("MEDIA_REFUSED", row.reason ?? "没有保存");
    return this.publicRow(row);
  }
  private publicRow({ storageKey: _a, thumbKey: _b, contentHash: _c, ...rest }: MediaRow): SessionMediaRecord { return rest; }

  async list(principal: Principal, projectId: string, sessionId: string, limit = 100): Promise<SessionMediaRecord[]> {
    await this.session(principal, projectId, sessionId);
    return (await this.deps.store.list(projectId, sessionId, Math.min(limit, 200))).map(r => this.publicRow(r));
  }
  async meta(principal: Principal, projectId: string, sessionId: string, mediaId: string): Promise<SessionMediaRecord> {
    await this.session(principal, projectId, sessionId);
    const row = await this.deps.store.get(projectId, sessionId, mediaId);
    if (!row) throw new DomainError("NOT_FOUND", "这个图片或附件不存在，或不属于这个 Session");
    return this.publicRow(row);
  }
  /** The same of one that this identity uploaded, by its ID alone: which Session it went into is looked up. */
  async uploadedBytes(principal: Principal, projectId: string, mediaId: string, variant: "thumb" | "original") {
    const sessionId = await this.deps.store.uploadedTo(projectId, mediaId, principal.actorId);
    return sessionId ? this.bytes(principal, projectId, sessionId, mediaId, variant) : null;
  }
  /** Bytes for the read API. `fallback` is true when a thumbnail was asked for but the original is served. */
  async bytes(principal: Principal, projectId: string, sessionId: string, mediaId: string, variant: "thumb" | "original"):
    Promise<{ bytes: Buffer; mediaType: string; name: string; kind: "image" | "file"; fallback: boolean }> {
    await this.session(principal, projectId, sessionId);
    const row = await this.deps.store.get(projectId, sessionId, mediaId);
    if (!row) throw new DomainError("NOT_FOUND", "这个图片或附件不存在，或不属于这个 Session");
    if (row.state !== "stored" || !row.storageKey) throw new DomainError("MEDIA_NOT_STORED", row.reason ?? "这一项没有保存");
    const useThumb = variant === "thumb" && !!row.thumbKey;
    const bytes = await this.deps.files.read(useThumb ? row.thumbKey! : row.storageKey, MEDIA_LIMITS.fileBytes);
    const big = Math.max(row.width ?? 0, row.height ?? 0) > MEDIA_LIMITS.thumbnailEdge;
    return { bytes, mediaType: row.mediaType ?? "application/octet-stream", name: row.name, kind: row.kind, fallback: variant === "thumb" && !useThumb && big };
  }

  /**
   * Adds `media` to the entries that produced stored files, and to the words that carry some: `said` names, per entry, the ID its words
   * were saved with. Callers pass only entries the reader may see in full.
   */
  async decorate(projectId: string, sessionId: string, entries: WorkspaceEntry[], said?: ReadonlyMap<string, string>): Promise<WorkspaceEntry[]> {
    const carried = await this.deps.store.attached(projectId, sessionId, [...new Set(entries.flatMap(e => said?.get(e.id) ?? []))]);
    if (carried.size) entries = entries.map(e => {
      const rows = carried.get(said?.get(e.id) ?? "");
      return rows ? { ...e, media: rows.map(toMediaRef) } : e;
    });
    const turns = [...new Set(entries.flatMap(e => e.turnId ? [e.turnId] : []))];
    if (!turns.length) return entries;
    const rows = await this.deps.store.forTurns(projectId, sessionId, turns);
    if (!rows.length) return entries;
    const byItem = new Map<string, TimelineMediaRef[]>();
    for (const r of rows) {
      const k = `${r.turnId}\u0000${r.itemId}`;
      byItem.set(k, [...(byItem.get(k) ?? []), toMediaRef(r)]);
    }
    return entries.map(e => {
      const media = e.turnId && e.nativeItemId ? byItem.get(`${e.turnId}\u0000${e.nativeItemId}`) : undefined;
      return media ? { ...e, media } : e;
    });
  }

  async readFile(principal: Principal, projectId: string, sessionId: string, path: string): Promise<FileReadResult> {
    const { cwd } = await this.session(principal, projectId, sessionId), at = await this.deps.directory?.(projectId, sessionId, cwd) ?? cwd;
    try {
      // Never from the other one when it is not in this one: a file deleted there would come back with what it had. A full path says itself which it means.
      const read = await readRegularFile(path, isAbsolute(path) && !inside(at, path) ? cwd : at, MEDIA_LIMITS.imageBytes, "truncate");
      const info = sniffImage(read.bytes);
      if (info) {
        if (read.truncated) throw new DomainError("TOO_LARGE", `图片有 ${read.size} 字节，超过 ${MEDIA_LIMITS.imageBytes} 字节上限`);
        // A coordinator that does not hold the write lease reads only: the image is reported but not stored.
        if (!this.deps.canWrite()) return { kind: "binary", path, byteSize: read.size, mediaType: info.type };
        const row = await this.ingestBytes(projectId, sessionId, { origin: "file_read", name: basename(read.realPath), bytes: read.bytes, turnId: null, itemId: null,
          sourceKey: `${sourceKeyOf(read.realPath)}:${createHash("sha256").update(read.bytes).digest("hex").slice(0, 16)}`, actorId: principal.actorId });
        if (row.state !== "stored") throw new DomainError("MEDIA_REFUSED", row.reason ?? "没有保存");
        return { kind: "image", path, byteSize: read.size, mediaId: row.id, width: row.width, height: row.height };
      }
      if (read.bytes.subarray(0, 8000).includes(0)) return { kind: "binary", path, byteSize: read.size, mediaType: null };
      const text = read.bytes.subarray(0, MEDIA_LIMITS.textReadBytes).toString("utf8");
      const html = [".html", ".htm"].includes(extname(read.realPath).toLowerCase()) || /^\s*<(?:!doctype html|html)/i.test(text.slice(0, 200));
      return { kind: html ? "html" : "text", path, byteSize: read.size, text, truncated: read.size > MEDIA_LIMITS.textReadBytes };
    } catch (error) {
      if (error instanceof ReadRefusal)
        throw new DomainError(error.code === "OUTSIDE_ROOT" ? "FORBIDDEN" : error.code === "NOT_FOUND" ? "NOT_FOUND" : "FILE_READ_REFUSED", error.message);
      throw error;
    }
  }

  /**
   * Checks the attachments of one input before anything is reserved or written: they exist, belong to this Session, are stored, and the runtime
   * takes images. Writes nothing.
   */
  async checkInputs(projectId: string, sessionId: string, ids: string[] | undefined, supportsImages: boolean, runtimeLabel: string): Promise<{ ids: string[] }> {
    if (!ids?.length) return { ids: [] };
    const unique = [...new Set(ids)];
    const rows = await this.deps.store.getMany(projectId, sessionId, unique);
    if (rows.length !== unique.length) throw new DomainError("NOT_FOUND", "有附件不存在，或不属于这个 Session");
    const gone = rows.find(r => r.state !== "stored" || !r.storageKey);
    if (gone) throw mediaMissing(gone.name, gone.reason);
    if (!supportsImages && rows.some(r => r.kind === "image"))
      throw new DomainError("IMAGE_INPUT_UNSUPPORTED", `这个会话的引擎（${runtimeLabel}）看不了图，这句没有送。去掉图再发，或换一个看得了图的会话。`);
    return { ids: unique };
  }
  /**
   * Makes the attachments of an input ready to send, after the input was reserved and its authorization checked: images become image input
   * (the caller passes `imagePaths` to the runtime); other files are copied into this Session's own directory in the media root (not the working
   * tree) and named in `note`, which the caller appends to the text.
   */
  async placeInputs(projectId: string, sessionId: string, ids: string[]): Promise<PreparedAttachments> {
    if (!ids.length) return { imagePaths: [], note: "", ids: [] };
    const rows = await this.deps.store.getMany(projectId, sessionId, ids);
    const gone = rows.find(r => r.state !== "stored" || !r.storageKey);
    if (gone) throw mediaMissing(gone.name, gone.reason);
    if (rows.length !== ids.length) throw new DomainError("MEDIA_NOT_STORED", "带的图或文件有一项已经不在了，没有送。");
    const imagePaths: string[] = [], lines: string[] = [];
    for (const r of rows) {
      const lost = (error: NodeJS.ErrnoException): never => { throw error.code === "ENOENT" ? mediaMissing(r.name) : mediaUnreadable(r.name, error); };
      // The engine opens a picture by its path: one it cannot open would be its error, or a picture nobody misses.
      if (r.kind === "image") {
        await this.deps.files.check(r.storageKey!).catch(lost);
        imagePaths.push(this.deps.files.pathOf(r.storageKey!)); continue;
      }
      const bytes = await this.deps.files.read(r.storageKey!, MEDIA_LIMITS.fileBytes).catch(lost);
      const target = await this.deps.files.placeAttachment(projectId, sessionId, r.id, safeName(r.name), bytes)
        .catch((error: unknown) => { throw mediaUnreadable(r.name, error); });
      lines.push(`[附件 ${r.name} 已放在 ${target}]`);
    }
    return { imagePaths, note: lines.length ? `\n\n${lines.join("\n")}` : "", ids };
  }
  /** The attachments an input named (saved with it), to refuse a retry that names others; for a queued message, what goes with it. */
  async inputAttachmentIds(projectId: string, inputId: string): Promise<string[]> { return this.deps.store.inputAttachments(projectId, inputId); }
  async consumed(projectId: string, ids: string[], inputId: string): Promise<void> { await this.deps.store.markConsumed(projectId, ids, inputId); }

  /** A deleted Session loses all its media at once. */
  async purgeSession(projectId: string, sessionId: string): Promise<number> {
    const keys = await this.deps.store.purgeSession(projectId, sessionId);
    await this.deps.files.remove(keys);
    await this.deps.files.removeSessionAttachments(projectId, sessionId);
    return keys.length;
  }
  /**
   * Retention sweep (see the design page): closed Sessions after `closedDays`, unused uploads after `unusedDays`; then files no row refers to
   * (a write that failed half way, a row that was removed) once they are an hour old, and attachment copies untouched for 30 days.
   */
  async sweep(closedDays: number, unusedDays: number): Promise<number> {
    const { keys, rows } = await this.deps.store.expire(closedDays, unusedDays);
    let failed = await this.deps.files.remove(keys);
    for (const projectId of await this.deps.store.projectIds()) {
      const old = await this.deps.files.keysOlderThan(projectId, ORPHAN_MIN_AGE_MS);
      if (!old.length) continue;
      const kept = await this.deps.store.storedKeys(projectId);
      // Looked at once more: one that is written again meanwhile, for a Session that is being made, is not old any longer.
      const orphans = old.some(k => !kept.has(k)) ? (await this.deps.files.keysOlderThan(projectId, ORPHAN_MIN_AGE_MS)).filter(k => old.includes(k) && !kept.has(k)) : [];
      if (orphans.length) { failed += await this.deps.files.remove(orphans); this.deps.log?.(`media sweep removed ${orphans.length} files no row refers to`); }
    }
    await this.deps.files.removeOldAttachmentCopies(ATTACHMENT_COPY_MS);
    if (failed) this.deps.log?.(`media sweep could not remove ${failed} files`);
    return rows;
  }
}
