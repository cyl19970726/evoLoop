/** What the strip says of another AI looking at what was changed (board 146). Null: nothing of it is news, and the strip says what it would. */
import type { OwnSessionReviewBrief } from "@evoloop/contracts/own-session-review";
import type { AtWork } from "./PlanBar";

/** Why what was sent back is not looked at again by itself: the second line says so instead. */
const after = { limit: "改了三遍还有，你来定", unchanged: "发回去过，它没改，等你看", stopped: "发回去的那一轮停了，等你看", failed: "发回去的那一轮没做成，等你看" };

export function lookedAtWork(review: OwnSessionReviewBrief | undefined): AtWork | null {
  if (!review) return null;
  const name = review.by.name;
  if (review.state === "waiting" || review.state === "looking") return { state: "command", doing: review.state === "waiting" ? `等 ${name} 来审` : `${name} 在审`, target: "", since: review.startedAt, timed: true };
  // Theirs to answer only while the files are still those that were looked at, and nothing is on its way back to the agent. One begun after it that came
  // to nothing takes none of the places back; who named them is then not the one named here.
  if (!review.open || review.changedSince !== 0 || review.fixing) return null;
  const found = review.state !== "done" ? "还有" : `${name} ${review.open === review.found ? "挑出" : "还有"}`;
  return { state: "waiting", doing: `${found} ${review.open} 处毛病`, target: "", since: null,
    sub: review.rest ? after[review.rest] : "等你看：都让它改，还是一处一处来" };
}
