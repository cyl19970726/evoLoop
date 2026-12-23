import { useState } from "react";
import type { Snapshot } from "../../shared/bridge";

/**
 * Whether "there is nothing" may be said from a reading. `old`: the last try to read it failed, or there is no connection, and it stays so while
 * it is tried again. `unknown`: not compared with the service yet. `checking` alone says neither.
 */
export function useTrust(read: Snapshot<unknown>): "fresh" | "old" | "unknown" {
  const [known, setKnown] = useState<"fresh" | "old" | "unknown">("unknown");
  const next = read.freshness === "current" ? "fresh" : read.freshness === "failed" || read.freshness === "saved" ? "old" : known;
  if (next !== known) setKnown(next);
  return next;
}
