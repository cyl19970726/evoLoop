import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

export function useCurrent(first: Snapshot<unknown>, second: Snapshot<unknown>, third: Snapshot<unknown>): Current {
  const reads = [first, second, third], trust = [useTrust(first), useTrust(second), useTrust(third)];
  const held = reads.flatMap((read, index) => read.error?.code === "HTTP_404" || read.error?.code === "FORBIDDEN" ? [] : [{ read, trust: trust[index]! }]);
  return held.some(item => item.trust === "old") ? "old" : held.every(item => item.read.freshness === "current") ? "current" : "checking";
}

/**
 * A press made while the readings are only being compared is held, and done as soon as they are found to be the latest: a moment's reading again
 * turns nothing grey. `on` says what was pressed on; where that is no longer so, or the readings cannot be had, nothing is done. `note` says which.
 */
export function useWhenCurrent<A>(current: Current, on: string, run: (args: A) => void): [note: string | null, press: (args: A) => void] {
  const [held, setHeld] = useState<{ on: string; args: A } | null>(null), [moved, setMoved] = useState(false);
  const latest = useRef(run);
  useLayoutEffect(() => { latest.current = run; });
  useEffect(() => {
    if (!held || current === "checking") return;
    setHeld(null);
    if (current !== "current") return;
    if (held.on === on) latest.current(held.args);
    else setMoved(true);
  }, [held, current, on]);
  const press = (args: A) => {
    setMoved(false);
    if (current === "current") run(args);
    else if (current === "checking") setHeld({ on, args });
  };
  return [held ? "正在核对是不是最新的，对得上就发" : moved ? "刚读回来的和刚才看到的不一样，看一眼再点" : null, press];
}
