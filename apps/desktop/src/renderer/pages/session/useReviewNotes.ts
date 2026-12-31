/** The lines of the conversation that say another AI has looked at the changes (board 146). The service tells of the last review only, so those
 * seen since the application was started are kept here; one that was over and done with before that is not told of. */
import { useMemo } from "react";
import type { OwnSessionReviewBrief } from "@evoloop/contracts/own-session-review";
import type { Receipt } from "../agent/rows";

const seen = new Map<string, Map<string, Receipt>>();

export function reviewNote(review: OwnSessionReviewBrief, again: boolean): Receipt | null {
  if (review.state !== "done" || !review.endedAt) return null;
  const came = review.found ? `挑出 ${review.found} 处` : "没挑出毛病";
  return { id: `review:${review.id}`, at: review.endedAt, question: "", answer: "",
    noted: { words: `${review.by.name} ${again || (review.round ?? 1) > 1 ? "又审一遍" : "审完"}，${came}`, found: review.found } };
}

export function useReviewNotes(sessionId: string, review: OwnSessionReviewBrief | undefined): readonly Receipt[] | undefined {
  const key = review ? `${review.id} ${review.state} ${review.found}` : "";
  return useMemo(() => {
    let kept = seen.get(sessionId);
    const note = review && reviewNote(review, !!kept && [...kept.keys()].some(id => id !== review.id));
    if (note) {
      if (!kept) seen.set(sessionId, kept = new Map());
      // Said once how it was said first: that it was "again" is not known any better later.
      kept.set(review.id, { ...note, noted: { ...note.noted!, words: kept.get(review.id)?.noted?.words ?? note.noted!.words } });
    }
    return kept && [...kept.values()];
  }, [sessionId, key]); // eslint-disable-line react-hooks/exhaustive-deps
}
