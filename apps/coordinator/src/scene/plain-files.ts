import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm, utimes } from "node:fs/promises";
import { join } from "node:path";

// Files the service keeps where a Session can write as well: the git directory of its repository, and what is copied out of there. An engine may be kept
// from the rest of the computer when the service is not, so the service must not read or write somewhere else on its behalf: a link put at one of these
// names is not followed. Only the name itself is looked at; the directories above it are git's, or the service's own.

const notPlain = (path: string) => Object.assign(new Error(`${path} is not a file of its own`), { code: "ENOTPLAIN" });
/** The file at this name with its times, all of one moment. A link, a pipe or a directory there is refused; ENOENT when nothing is. */
export async function readPlain(path: string): Promise<{ bytes: Buffer; atime: Date; mtimeMs: number }> {
  // Without waiting for the other end of a pipe.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((error: NodeJS.ErrnoException) => { throw error.code === "ELOOP" || error.code === "ENXIO" ? notPlain(path) : error; });
  try {
    const info = await file.stat();
    if (!info.isFile()) throw notPlain(path);
    return { bytes: await file.readFile(), atime: info.atime, mtimeMs: info.mtimeMs };
  } finally { await file.close(); }
}
/** Puts a new file in the place of whatever has this name: a link there is replaced, and what it leads to is left alone. `times` are for a copy that keeps them. */
export async function writePlain(path: string, content: string | Uint8Array, times?: { atime: Date; mtime: Date }): Promise<void> {
  const fresh = `${path}.${randomUUID()}`;
  try {
    const file = await open(fresh, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await file.writeFile(content); } finally { await file.close(); }
    if (times) await utimes(fresh, times.atime, times.mtime);
    await rename(fresh, path);
  } catch (error) { await rm(fresh, { force: true }); throw error; }
}
/** Whether this name is a directory and not a link to one; false when nothing is there. */
export const plainDirectory = (path: string): Promise<boolean> =>
  lstat(path).then(info => info.isDirectory(), (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });
/** Makes the directories one below the other. One that is a link, or anything else, is refused. */
export async function makePlain(top: string, ...names: string[]): Promise<string> {
  let at = top;
  for (const name of names) {
    at = join(at, name);
    await mkdir(at).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    if (!await plainDirectory(at)) throw notPlain(at);
  }
  return at;
}
