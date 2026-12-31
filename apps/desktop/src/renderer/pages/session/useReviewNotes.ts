/** The lines of the conversation that say another AI has looked at the changes (board 146). The service tells of the last review only, so those
 * seen since the application was started are kept here; one that was over and done with before that is not told of. */
import { useMemo } from "react";
import type { OwnSessionReviewBrief } from "@evoloop/contracts/own-session-review";
import type { Receipt } from "../agent/rows";

const seen = new Map<string, Map<string, Receipt>>();

export function reviewNote(review: OwnSessionReviewBrief, again: boolean): Receipt | null {
  if (review.state !== "done" || !review.endedAt) return null;
  // Not `found`: places the owner had set aside the time before are counted in it, though nothing new was named. `open` is what is to be answered; where
  // that is none and something was found, which of the two it was cannot be told from here.
  const came = review.open ? `挑出 ${review.open} 处` : review.found ? "没有要改的" : "没挑出毛病";
  return { id: `review:${review.id}`, at: review.endedAt, question: "", answer: "",
    noted: { words: `${review.by.name} ${again || (review.round ?? 1) > 1 ? "又审一遍" : "审完"}，${came}`, found: review.open } };
}

export function useReviewNotes(sessionId: string, review: OwnSessionReviewBrief | undefined): readonly Receipt[] | undefined {
  const key = review ? `${review.id} ${review.state}` : "";
  return useMemo(() => {
    let kept = seen.get(sessionId);
    const note = review && reviewNote(review, !!kept && [...kept.keys()].some(id => id !== review.id));
    if (note) {
      if (!kept) seen.set(sessionId, kept = new Map());
      // Said once, as it was seen first: what the owner sets aside later does not change what the look came to.
      if (!kept.has(review!.id)) kept.set(review!.id, note);
    }
    return kept && [...kept.values()];
  }, [sessionId, key]); // eslint-disable-line react-hooks/exhaustive-deps
}
