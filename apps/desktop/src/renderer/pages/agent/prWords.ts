/** What the strip says of a pull request that was asked for and is not there as it was to be. Why is said at the foot of 改动. */
import type { OwnSessionPullRequestFailed } from "@evoloop/contracts/own-sessions";

export function notOpened(failed: OwnSessionPullRequestFailed | undefined): string | null {
  if (!failed) return null;
  // GitHub has not answered: it may be there all the same.
  if (!failed.known) return failed.what === "open" ? "还不知道 PR 开成没有" : "还不知道 PR 更新没有";
  return failed.what === "open" ? "没开成 PR" : "PR 没更新成";
}
