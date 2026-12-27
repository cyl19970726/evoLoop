/**
 * The words just sent from the box, until the motion that brings them up out of it is over. The bubble on its way gives place to the record's
 * well within that motion, so the next one drawn takes it up where the last had got to. Past it, drawn again or read again, they stay put.
 */
export interface Sent { operationId: string; words: string; at: number; drawn?: number }
/** How long the words take to come up; rise.css says the same. */
export const riseFor = 180;
/** Words that never show are forgotten after a moment. */
const moment = 3000;
let kept: Sent[] = [];
const live = (item: Sent, now: number) => item.drawn === undefined ? now - item.at < moment : now - item.drawn < riseFor;

export function sentFromBox(operationId: string, words: string, now = Date.now()): void {
  kept = [...kept.filter(item => live(item, now)), { operationId, words, at: now }];
}
/** `said`: when the record says the words were said, which tells an earlier line of the same words from these. */
export type Which = { operationId: string } | { words: string; said: string | null };
export function findSent(which: Which, now = Date.now()): Sent | null {
  return kept.find(item => live(item, now) && ("operationId" in which ? item.operationId === which.operationId
    : item.words === which.words && !!which.said && Date.parse(which.said) > item.at - 5000)) ?? null;
}
export const over = (sent: Sent): void => { kept = kept.filter(item => item !== sent); };
