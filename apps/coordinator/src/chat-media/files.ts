import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm, lstat, readdir, statfs } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Media bytes on disk: `<root>/<projectId>/<id>[.thumb]`. File names come only from UUIDs, never from user input. */
export class MediaFiles {
  constructor(readonly root: string) {
    if (!isAbsolute(root)) throw new Error("media root must be absolute");
  }
  keyOf(projectId: string, id: string, thumb = false): string {
    if (!uuid.test(projectId) || !uuid.test(id)) throw new Error("invalid media identity");
    return `${projectId}/${id}${thumb ? ".thumb" : ""}`;
  }
  pathOf(key: string): string {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}(?:\.thumb)?$/i.test(key)) throw new Error("invalid media key");
    return join(this.root, key);
  }
  private async dir(projectId: string): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    if ((await lstat(this.root)).isSymbolicLink()) throw new Error("media root cannot be a symlink");
    await mkdir(join(this.root, projectId), { recursive: true, mode: 0o700 });
  }
  async put(key: string, bytes: Uint8Array): Promise<void> {
    await this.dir(key.split("/")[0]!);
    const handle = await open(this.pathOf(key), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  }
  /** The same for one that may be there already: whoever reads it has the whole of the one or of the other. */
  async replace(key: string, bytes: Uint8Array): Promise<void> {
    // Under a name of its own first: a try that broke off is cleared away like any file nobody refers to.
    const part = this.keyOf(key.split("/")[0]!, randomUUID());
    try { await this.put(part, bytes); await rename(this.pathOf(part), this.pathOf(key)); } catch (error) { await this.remove([part]); throw error; }
    // Its name as well: the copy it was made from goes once the database says that this one is there.
    const directory = await open(join(this.root, key.split("/")[0]!), constants.O_RDONLY);
    try { await directory.sync(); } finally { await directory.close(); }
  }
  async read(key: string, limit: number): Promise<Buffer> {
    const handle = await open(this.pathOf(key), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error("media file is unsafe or too large");
      return await handle.readFile();
    } finally { await handle.close(); }
  }
  /** Throws unless it is there and can be read, without reading it. */
  async check(key: string): Promise<void> {
    const handle = await open(this.pathOf(key), constants.O_RDONLY | constants.O_NOFOLLOW);
    try { if (!(await handle.stat()).isFile()) throw new Error("media file is unsafe"); } finally { await handle.close(); }
  }
  async remove(keys: string[]): Promise<number> {
    let failed = 0;
    for (const key of keys) {
      try { await rm(this.pathOf(key), { force: true }); } catch { failed++; }
    }
    return failed;
  }
  /** Free bytes on the disk that holds the media root (created if needed). */
  async freeBytes(): Promise<number> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const s = await statfs(this.root);
    return Number(s.bavail) * Number(s.bsize);
  }
  /** Files of one project that are old enough that an in-flight write cannot be among them. */
  async keysOlderThan(projectId: string, ms: number): Promise<string[]> {
    if (!uuid.test(projectId)) throw new Error("invalid media identity");
    let names: string[];
    try { names = await readdir(join(this.root, projectId)); } catch { return []; }
    const out: string[] = [];
    for (const name of names) {
      if (!/^[0-9a-f-]{36}(?:\.thumb)?$/i.test(name)) continue;
      try { const st = await lstat(join(this.root, projectId, name)); if (st.isFile() && Date.now() - st.mtimeMs > ms) out.push(`${projectId}/${name}`); } catch { /* gone meanwhile */ }
    }
    return out;
  }
  /**
   * A copy of an attachment under a name the agent can read, in this Session's own directory in the media root (never in its working
   * tree, where `git add -A` would pick it up). The path is `<root>/<project>/attachments/<session>/<media id>/<name>`. Under that name there
   * is only ever the whole file: a copy that broke off (a full disk, a stopped process) is made again by the next try.
   */
  async placeAttachment(projectId: string, sessionId: string, mediaId: string, name: string, bytes: Uint8Array): Promise<string> {
    if (!uuid.test(projectId) || !uuid.test(sessionId) || !uuid.test(mediaId)) throw new Error("invalid media identity");
    await this.dir(projectId);
    const dir = join(this.root, projectId, "attachments", sessionId, mediaId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const target = join(dir, name), there = await lstat(target).catch(() => null);
    if (there?.isFile() && there.size === bytes.byteLength) return target;
    const part = join(dir, `.${randomUUID()}`);
    try {
      const handle = await open(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      await rename(part, target);
    } catch (error) { await rm(part, { force: true }).catch(() => undefined); throw error; }
    return target;
  }
  async removeSessionAttachments(projectId: string, sessionId: string): Promise<void> {
    if (!uuid.test(projectId) || !uuid.test(sessionId)) return;
    await rm(join(this.root, projectId, "attachments", sessionId), { recursive: true, force: true });
  }
  /** Attachment copies untouched for `ms`: the Turn that used them is long over. Returns how many Session directories were removed. */
  async removeOldAttachmentCopies(ms: number): Promise<number> {
    let removed = 0;
    let projects: string[];
    try { projects = await readdir(this.root); } catch { return 0; }
    for (const project of projects.filter(n => uuid.test(n))) {
      let sessions: string[];
      try { sessions = await readdir(join(this.root, project, "attachments")); } catch { continue; }
      for (const session of sessions.filter(n => uuid.test(n))) {
        const dir = join(this.root, project, "attachments", session);
        try { if (Date.now() - (await lstat(dir)).mtimeMs > ms) { await rm(dir, { recursive: true, force: true }); removed++; } } catch { /* gone meanwhile */ }
      }
    }
    return removed;
  }
}
