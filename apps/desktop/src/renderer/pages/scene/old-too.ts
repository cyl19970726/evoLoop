/**
 * The half sentence after 检查没过 where every test that failed also failed on the old code (design §八, 146). The service gives it only where that
 * is known of every one of them: left out, nothing is said — never that the old code was fine.
 */
import type { SceneCheck } from "@evoloop/contracts/scene";

export function oldToo(check: SceneCheck | null): string | null {
  // Of code that has changed since, it says nothing.
  if (!check || check.passed !== false || check.staleSinceChange || !check.failedOnOldToo) return null;
  return `旧代码上跑，这 ${check.failedOnOldToo.count} 条也没过`;
}
