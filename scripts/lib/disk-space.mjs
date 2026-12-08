import { statfsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { GIB, minimumFreeBytes } from "../../packages/contracts/src/host-disk-space.ts";

// A target that has not been created yet uses the volume of its nearest existing parent.
export function availableDiskBytes(path) {
  const target = resolve(path);
  try {
    const { bavail, bsize } = statfsSync(target);
    return bavail * bsize;
  } catch (error) {
    const parent = dirname(target);
    if (error.code === "ENOENT" && parent !== target) return availableDiskBytes(parent);
    throw error;
  }
}

export function requireDiskSpace(action, availableBytes, setting) {
  const minimum = minimumFreeBytes(setting);
  if (availableBytes < minimum) {
    const gib = bytes => (bytes / GIB).toFixed(2);
    throw new Error(`磁盘空间不足，${action}尚未开始。剩余 ${gib(availableBytes)} GiB，最低需要 ${gib(minimum)} GiB。请清理已合并的干净工作树，或请发布维护者清理过期发布目录后重试。`);
  }
}
