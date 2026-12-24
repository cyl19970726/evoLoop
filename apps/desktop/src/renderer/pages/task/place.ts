/** Which attachment a place in the body names. */
import type { TaskPicture } from "../../../shared/bridge";

/** An address of its own (`https:`, `data:`, `//host`): nothing is loaded from it. */
export const external = (src: string): boolean => /^([a-z][a-z0-9+.-]+:|\/\/)/i.test(src);

const plain = (src: string): string => {
  const path = src.replace(/[?#].*$/s, "").replace(/^(\.?\/)+/, "");
  try { return decodeURIComponent(path); } catch { return path; }
};
const nameOf = (path: string): string => path.split("/").at(-1)!;

/** By its whole path, else by its file name when only one has it; what the Task was registered with goes first. Null: not told apart or not there. */
export function pictureFor<T extends Pick<TaskPicture, "path" | "evidence">>(src: string, pictures: readonly T[]): T | null {
  const wanted = plain(src);
  const first = (found: T[]) => found.find(item => item.evidence) ?? found[0] ?? null;
  const whole = pictures.filter(item => item.path === wanted);
  if (whole.length) return first(whole);
  if (wanted.includes("/")) return null;
  const named = pictures.filter(item => nameOf(item.path) === wanted);
  return new Set(named.map(item => item.path)).size === 1 ? first(named) : null;
}
