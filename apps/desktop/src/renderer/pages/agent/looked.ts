/** What the strip says of another AI looking at what was changed (board 146). Null: nothing of it is news, and the strip says what it would. */
import type { OwnSessionReviewBrief } from "@evoloop/contracts/own-session-review";
import type { AtWork } from "./PlanBar";

export function lookedAtWork(review: OwnSessionReviewBrief | undefined): AtWork | null {
  if (!review) return null;
  const name = review.by.name;
  if (review.state === "waiting" || review.state === "looking") return { state: "command", doing: review.state === "waiting" ? `等 ${name} 来审` : `${name} 在审`, target: "", since: review.startedAt, timed: true };
  // Theirs to answer only while the files are still those that were looked at, and nothing is on its way back to the agent.
  if (review.state !== "done" || !review.open || review.changedSince !== 0 || review.fixing) return null;
  return { state: "waiting", doing: `${name} ${review.open === review.found ? "挑出" : "还有"} ${review.open} 处毛病`, target: "", since: null,
    sub: review.rest === "limit" ? "改了三遍还有，你来定" : "等你看：都让它改，还是一处一处来" };
}
