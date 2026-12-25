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

/**
 * Whether what a press goes by is the service's latest, over all the readings it rests on. `old`: one of them could not be read again or is from
 * before; `checking`: one is being read. A reading this service or this identity does not have (not found, forbidden) holds nothing back.
 */
export type Current = "current" | "checking" | "old";
/** The service has no such thing, or not for this identity. It says `NOT_FOUND`; a route it does not have at all answers a bare 404. */
export const notThere = (read: Snapshot<unknown>): boolean => ["NOT_FOUND", "HTTP_404", "FORBIDDEN"].includes(read.error?.code ?? "");

export function useCurrent(first: Snapshot<unknown>, second: Snapshot<unknown>, third: Snapshot<unknown>): Current {
  const reads = [first, second, third], trust = [useTrust(first), useTrust(second), useTrust(third)];
  const held = reads.flatMap((read, index) => notThere(read) ? [] : [{ read, trust: trust[index]! }]);
  return held.some(item => item.trust === "old") ? "old" : held.every(item => item.read.freshness === "current") ? "current" : "checking";
}
