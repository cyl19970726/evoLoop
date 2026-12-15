import { constants } from "node:fs";
import { mkdir, open, rm, lstat } from "node:fs/promises";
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
  async read(key: string, limit: number): Promise<Buffer> {
    const handle = await open(this.pathOf(key), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error("media file is unsafe or too large");
      return await handle.readFile();
    } finally { await handle.close(); }
  }
  async remove(keys: string[]): Promise<number> {
    let failed = 0;
    for (const key of keys) {
      try { await rm(this.pathOf(key), { force: true }); } catch { failed++; }
    }
    return failed;
  }
}
