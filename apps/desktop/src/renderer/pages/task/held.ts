/**
 * A press made while the Task's readings are only being compared: what was pressed is fixed as it was, and done once the readings are found to
 * be the latest and everything a press goes by is as it was. Every button of the page holds it this one way.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import type { Current } from "../trust";
import { currentDelivery } from "./model";

/** What a press on a Task's page goes by. */
export interface Situation { state: string; version: number; revision: string; delivery: string; judged: string; used: string; handoff: number }
export function situationOf(detail: TaskDetail): Situation {
  const delivery = currentDelivery(detail)?.id ?? "";
  const ids = (items: ReadonlyArray<{ id: string }>) => items.map(item => item.id).sort().join();
  return { state: detail.task.state, version: detail.task.version, revision: detail.revision.id, delivery,
    // Everybody's, not only the person's own: somebody may have sent it back or accepted it meanwhile.
    judged: ids((detail.observations ?? []).filter(item => item.deliveryId === delivery)),
    used: ids(detail.completion?.liveUse?.records ?? []), handoff: detail.personalHandoff?.version ?? 0 };
}

/** The first of these that is otherwise is the one said. */
const words: ReadonlyArray<[keyof Situation, string]> = [["delivery", "换了新的交付"], ["judged", "这份交付刚有人交过验收或意见"], ["used", "刚有人记了用得怎样"],
  ["handoff", "交接变了"], ["state", "任务的状态变了"], ["revision", "任务改过了"], ["version", "任务刚有改动"]];
export const changed = (before: Situation, after: Situation): string | null => words.find(([key]) => before[key] !== after[key])?.[1] ?? null;

const longestWaitMs = 5000;

/**
 * `args` of `press` is all that will be sent: the words and marks as they were at the press. While `holding`, the page locks them and its buttons.
 * Left before the readings are back, nothing was sent.
 */
export function useWhenCurrent<A>(current: Current, now: Situation, run: (args: A) => void): { holding: boolean; note: string | null; press: (args: A) => void } {
  const [held, setHeld] = useState<{ at: Situation; args: A } | null>(null), [stopped, setStopped] = useState<string | null>(null);
  const latest = useRef(run);
  useLayoutEffect(() => { latest.current = run; });
  useEffect(() => {
    if (!held || current === "checking") return;
    setHeld(null);
    // Not to be had. The button dims, and why is on it for who rests there: that the press did not go is written.
    if (current !== "current") { setStopped("没发出去"); return; }
    const what = changed(held.at, now);
    if (what) setStopped(`没发：${what}`);
    else latest.current(held.args);
  }, [held, current, now]);
  useEffect(() => {
    if (!held) return undefined;
    const timer = setTimeout(() => { setHeld(null); setStopped("没发出去，再点一次"); }, longestWaitMs);
    return () => clearTimeout(timer);
  }, [held]);
  const press = (args: A) => {
    setStopped(null);
    if (current === "current") run(args);
    else if (current === "checking") setHeld({ at: now, args });
  };
  // While a press is held a mark turns where it was made: nothing is written of it.
  return { holding: held !== null, note: held ? null : stopped, press };
}
