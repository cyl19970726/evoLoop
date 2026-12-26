/**
 * The words just sent from the box rise out of it, once, where they first show: on their way, or already in the record. Drawn again, come back
 * to, or read again, they stay put.
 */
import { useEffect, useState } from "react";
import "./rise.css";

interface Sent { operationId: string; words: string; at: number }
/** Those not drawn yet. Words that never show are forgotten after a moment. */
let waiting: Sent[] = [];
const moment = 3000;

export function sentFromBox(operationId: string, words: string, now = Date.now()): void {
  waiting = [...waiting.filter(item => now - item.at < moment), { operationId, words, at: now }];
}
/** `said`: when the record says the words were said, which tells an earlier line of the same words from these. */
export type Which = { operationId: string } | { words: string; said: string | null };
export function peekSent(which: Which, now = Date.now()): number {
  return waiting.findIndex(item => now - item.at < moment && ("operationId" in which ? item.operationId === which.operationId
    : item.words === which.words && !!which.said && Date.parse(which.said) > item.at - 5000));
}
export const forgetSent = (index: number): void => { waiting = waiting.filter((_, at) => at !== index); };

/** `rising` until the motion is over. Null: not the words of a person's own box. */
export function useRise(which: Which | null): { rising: boolean; risen(): void } {
  const [rising, setRising] = useState(() => !!which && peekSent(which) >= 0);
  useEffect(() => {
    const index = which ? peekSent(which) : -1;
    if (index >= 0) forgetSent(index);
  }, []);
  return { rising, risen: () => setRising(false) };
}
