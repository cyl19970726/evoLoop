import { constants } from "node:fs";
import { lstat, open, realpath, stat as statPath } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";

/** A refusal whose message is for people: it says why, without exposing anything outside the allowed root. */
export class ReadRefusal extends Error {
  constructor(readonly code: "OUTSIDE_ROOT" | "NOT_FOUND" | "NOT_REGULAR" | "TOO_LARGE" | "UNREADABLE", message: string) { super(message); }
}
export interface SafeRead { realPath: string; size: number; bytes: Buffer; truncated: boolean }
export const inside = (root: string, p: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * Reads one regular file. With `root`, the path must resolve (after every symlink) to a place inside `root`; without it the caller already
 * has the right to the path (an image the agent itself viewed).
 * Order matters: the resolved path is `stat`ed first and anything that is not a regular file (a named pipe, a device, a directory) is refused
 * before `open`, because opening a pipe for reading blocks until a writer appears. `open` then also carries O_NONBLOCK so a pipe swapped in
 * after that check cannot hold the thread, and O_NOFOLLOW, which only covers the LAST path component (earlier components were resolved by
 * `realpath` above). After the open the same file is checked three ways: `fstat` says it is a regular file, `lstat` of the path and a second
 * `realpath` still give the same device and inode, and the second `realpath` is still inside `root`. A swap of a directory component between
 * the first `realpath` and the `open` is caught by that second check; a swap after it, in the window of a few microseconds, is not.
 * `overflow`: "truncate" returns the first `limit` bytes with `truncated`; "refuse" throws TOO_LARGE.
 */
export async function readRegularFile(path: string, root: string | null, limit: number, overflow: "truncate" | "refuse"): Promise<SafeRead> {
  let realRoot: string | null = null;
  if (root) {
    try { realRoot = await realpath(root); } catch { throw new ReadRefusal("UNREADABLE", "Session 的工作目录现在读不到"); }
  }
  const candidate = isAbsolute(path) ? path : realRoot ? join(realRoot, path) : null;
  if (!candidate) throw new ReadRefusal("NOT_FOUND", "路径必须是绝对路径");
  let real: string;
  try { real = await realpath(candidate); }
  catch { throw new ReadRefusal("NOT_FOUND", "文件不存在"); }
  if (realRoot && !inside(realRoot, real))
    throw new ReadRefusal("OUTSIDE_ROOT", "这个路径解析后在 Session 工作目录之外（可能是符号链接或 .. 指向了外面），不能读取");
  try {
    if (!(await statPath(real)).isFile()) throw new ReadRefusal("NOT_REGULAR", "不是普通文件（目录、设备或管道不读）");
  } catch (error) {
    if (error instanceof ReadRefusal) throw error;
    throw new ReadRefusal("NOT_FOUND", "文件不存在");
  }
  let handle;
  try { handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch { throw new ReadRefusal("UNREADABLE", "文件打不开（没有读取权限，或它刚被替换）"); }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new ReadRefusal("NOT_REGULAR", "不是普通文件（目录、设备或管道不读）");
    const again = await lstat(real);
    if (again.dev !== stat.dev || again.ino !== stat.ino) throw new ReadRefusal("UNREADABLE", "文件在检查和读取之间被替换，已拒绝");
    let after: string;
    try { after = await realpath(candidate); } catch { throw new ReadRefusal("UNREADABLE", "文件在检查和读取之间被移走，已拒绝"); }
    if (after !== real || (realRoot && !inside(realRoot, after))) throw new ReadRefusal("UNREADABLE", "路径在检查和读取之间指向了别处，已拒绝");
    if (stat.size > limit && overflow === "refuse") throw new ReadRefusal("TOO_LARGE", `文件有 ${stat.size} 字节，超过上限 ${limit} 字节`);
    const want = Math.min(stat.size, limit);
    const bytes = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await handle.read(bytes, got, want - got, got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    return { realPath: real, size: stat.size, bytes: bytes.subarray(0, got), truncated: stat.size > limit };
  } finally { await handle.close(); }
}
