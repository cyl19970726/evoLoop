import { useState } from "react";

/** True once `ready` has been true for `key` (the agent being shown), and stays: a later read, retry or refresh takes nothing back from the reader. */
export function useDrawn(key: string, ready: boolean): boolean {
  const [drawn, setDrawn] = useState<string | null>(null);
  if (ready && drawn !== key) setDrawn(key);
  return ready || drawn === key;
}

/**
 * A card's read has answered: there is something to show, or it failed while being watched. A failure kept from before does not count: the card that
 * opens reads again, and grows when that read is in.
 */
export const answered = (read: { data: unknown; isError: boolean; isFetchedAfterMount: boolean }): boolean =>
  read.data !== undefined || read.isError && read.isFetchedAfterMount;
