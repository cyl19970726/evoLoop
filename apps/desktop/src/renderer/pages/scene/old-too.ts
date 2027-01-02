/**
 * The half sentence after 检查没过 where every test that failed also failed on the old code (design §八, 146). The service gives it only where that
 * is known of every one of them: left out, nothing is said — never that the old code was fine.
 */
import type { SceneCheck, SceneCommand } from "@evoloop/contracts/scene";

export function oldToo(check: SceneCheck | null): string | null {
  // Of code that has changed since, it says nothing.
  if (!check || check.passed !== false || check.staleSinceChange || !check.failedOnOldToo) return null;
  return words(check.failedOnOldToo.count);
}
const words = (count: number) => `旧代码上跑，这 ${count} 条也没过`;

export interface OldToo { words: string; names: string[]; count: number }
/** What is said of one command: only where the service names it, by the number its line carries. Never found by the words of the command: the one run
 * on the old code has the same. */
export function oldTooOf(check: SceneCheck | null, run: SceneCommand): OldToo | null {
  const mine = oldToo(check) && run.nativeItemId ? check!.failedOnOldToo!.runs?.find(each => each.nativeItemId === run.nativeItemId) : undefined;
  return mine ? { words: words(mine.count), names: mine.names, count: mine.count } : null;
}
