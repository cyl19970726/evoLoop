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
 * before; `checking`: one is being read. A reading this service or this identity does not have (`404`, forbidden) holds nothing back.
 */
export type Current = "current" | "checking" | "old";
/** Why a button stands grey while the readings are compared with the service. */
export const comparing = "正在核对是不是最新的";
export function useCurrent(first: Snapshot<unknown>, second: Snapshot<unknown>, third: Snapshot<unknown>): Current {
  const reads = [first, second, third], trust = [useTrust(first), useTrust(second), useTrust(third)];
  const held = reads.flatMap((read, index) => read.error?.code === "HTTP_404" || read.error?.code === "FORBIDDEN" ? [] : [{ read, trust: trust[index]! }]);
  return held.some(item => item.trust === "old") ? "old" : held.every(item => item.read.freshness === "current") ? "current" : "checking";
}
