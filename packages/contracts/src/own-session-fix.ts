import { z } from "zod";
import { ownSessionReviewFixLead } from "./own-session-review.js";

/** The Session is asked to make the checks of its pull request pass, or to take in the main line it conflicts with (docs/architecture/own-sessions.md, 让它去修). */
export const ownSessionPullRequestFixRequest = /* @__PURE__ */ z.strictObject({ operationId: /* @__PURE__ */ z.uuid(), what: /* @__PURE__ */ z.enum(["checks", "conflict"]) });
export type OwnSessionPullRequestFixRequest = z.infer<typeof ownSessionPullRequestFixRequest>;
/** `changing`: the Session is at it; `checking`: it pushed, and GitHub looks at that; `over`: nothing more comes by itself. */
export type OwnSessionPullRequestFixState = "changing" | "checking" | "over";
/** Why it goes no further by itself: nothing new was pushed; the owner stopped it; its Turn broke off; three runs of the checks and something is still wrong;
 * the Session was put aside or ended, or somebody else tells it by now; no check began a quarter of an hour after the push. */
export type OwnSessionPullRequestFixRest = "unchanged" | "stopped" | "failed" | "limit" | "gone" | "unseen";
export interface OwnSessionPullRequestFix {
  what: "checks" | "conflict";
  state: OwnSessionPullRequestFixState;
  /** Which run of the checks comes of it, 2 or 3, and of which commit: null until that is pushed, which may be while it is still `changing`. Shown with `checks` only while they are of the same `head`. */
  round: number; head: string | null;
  /** Null while something still comes, and when it came to a good end. */
  rest: OwnSessionPullRequestFixRest | null;
}
/** How the words begin that the service writes for its owner: a conversation shows them as the button that was pressed. */
export const ownSessionChecksFixLead = "这个 PR 有检查没过，请你去修：", ownSessionConflictFixLead = "这个 PR 和主线冲突了，请你解决。";
/** All of them. What begins with one of these is no words of the owner's own. */
export const ownSessionWrittenFor: readonly string[] = [ownSessionReviewFixLead, ownSessionChecksFixLead, ownSessionConflictFixLead].map(lead => `${lead}\n`);
