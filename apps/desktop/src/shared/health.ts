/** What the agents run on, as the service tells it of the computer it is on. Null: this service does not say. */
export interface HostHealth {
  /** `minimumBytes`: below it the service starts no release. Null: not known. */
  disk: { freeBytes: number | null; minimumBytes: number | null } | null;
  /** `none`: the service was not told where one is written down, and there may well be one. `never`: none was good. `unknown`: that cannot be read. */
  backup: { state: "ok" | "none" | "never" | "unknown"; lastGoodAt: string | null } | null;
}

/** One is made each day: a day, and two hours for one that is late. */
const backupOldMs = 26 * 3_600_000;
/** `readAt`: when the service said so. One it has made since is not known here, and is not missing for that. */
export const backupIsOld = (lastGoodAt: string, readAt: number): boolean => readAt - Date.parse(lastGoodAt) > backupOldMs;

/** Rounded down, never up: 9.9 GB is not the 10 it has to be. `fine`: to a tenth, for what stands beside another it is close to. */
export function gigabytes(bytes: number, fine = bytes < 10 * 1024 ** 3): string {
  const all = bytes / 1024 ** 3;
  return `${fine ? Math.floor(all * 10) / 10 : Math.floor(all)} GB`;
}
