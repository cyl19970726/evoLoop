import { useState } from "react";

/** True once `ready` has been true for `key` (the agent being shown), and stays: a later read, retry or refresh takes nothing back from the reader. */
export function useDrawn(key: string, ready: boolean): boolean {
  const [drawn, setDrawn] = useState<string | null>(null);
  if (ready && drawn !== key) setDrawn(key);
  return ready || drawn === key;
}
