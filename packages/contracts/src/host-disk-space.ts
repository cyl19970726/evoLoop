export const GIB = 1024 ** 3;

export type HostDiskSpace = { availableBytes: number | null; minimumBytes: number };

export function minimumFreeBytes(setting: string | undefined): number {
  const bytes = Number(setting ?? "5") * GIB;
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > Number.MAX_SAFE_INTEGER) {
    throw new Error("EVOLOOP_MIN_FREE_GIB must be a positive disk space threshold in GiB");
  }
  return Math.ceil(bytes);
}
