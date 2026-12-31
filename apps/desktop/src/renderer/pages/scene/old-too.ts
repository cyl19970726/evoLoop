/**
 * The half sentence after 检查没过 where every test that failed also failed on the old code (design §八, 146). The service gives it only where that
 * is known of every one of them: left out, nothing is said — never that the old code was fine.
 */
import type { SceneCheck, SceneCommand } from "@evoloop/contracts/scene";

export function oldToo(check: SceneCheck | null): string | null {
  // Of code that has changed since, it says nothing.
  if (!check || check.passed !== false || check.staleSinceChange || !check.failedOnOldToo) return null;
  return `旧代码上跑，这 ${check.failedOnOldToo.count} 条也没过`;
}

const literally = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * The run that sentence belongs to: the last that failed whose line holds each command of the check as written, ending there — `npm test` is not
 * `npm test -- login`. Null where none is told apart so.
 */
export function checkedRun(commands: readonly SceneCommand[], check: SceneCheck): SceneCommand | null {
  const parts = check.command.split(" && ").map(part => new RegExp(`(^|[\\s;&|(])${part.split(" ").map(literally).join("\\s+")}(?=[ \\t]*($|[\\r\\n|&;<>)]|\\d>))`));
  return commands.findLast(run => run.check === false && run.state !== "running" && parts.every(part => part.test(run.command))) ?? null;
}
