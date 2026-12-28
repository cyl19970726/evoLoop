/**
 * New data waits while the reader is busy with what is on the screen: the pointer moving or down, a key just pressed, or the pointer resting on something to press.
 * What has nothing new in it changes nothing at all.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { GoalMap } from "../../../shared/goal-map";

/** New data that waits longer than this is told of: what is on the screen is no longer how it is. */
const toldMs = 2_000;
/** Without a movement for this long the hand is off; resting on something to press, for this long at most. What moved then takes no press for a moment (mover.ts, TaskList.tsx). */
export const handMs = 1_500, aimMs = 10_000;
export const isCalm = (now: number, { movedAt, down, aiming }: { movedAt: number; down: boolean; aiming: boolean }): boolean => !down && now - movedAt >= (aiming ? aimMs : handMs);
export const sameMap = (a: GoalMap, b: GoalMap): boolean => a === b || JSON.stringify([a.goals, a.stages, a.tasks, a.truncated, a.today, a.measures]) === JSON.stringify([b.goals, b.stages, b.tasks, b.truncated, b.today, b.measures]);

/** What to show, what to watch, and until when it was so, while newer data waits. */
export function useCalm(next: GoalMap | null): [shown: GoalMap | null, watch: (region: HTMLElement | null) => (() => void) | undefined, until: string | null] {
  const [shown, setShown] = useState(next), hand = useRef({ movedAt: -Infinity, down: false }), region = useRef<HTMLElement | null>(null);
  const [until, setUntil] = useState<string | null>(null), sure = useRef(next?.asOf ?? null), since = useRef<number | null>(null);
  const watch = useCallback((element: HTMLElement | null) => {
    region.current = element;
    if (!element) return undefined;
    const moved = () => { hand.current.movedAt = performance.now(); }, down = () => { moved(); hand.current.down = true; }, up = () => { hand.current.down = false; };
    for (const name of ["pointermove", "wheel", "keydown"] as const) element.addEventListener(name, moved, { passive: true });
    element.addEventListener("pointerdown", down); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
    return () => {
      region.current = null; hand.current.down = false;
      for (const name of ["pointermove", "wheel", "keydown"] as const) element.removeEventListener(name, moved);
      element.removeEventListener("pointerdown", down); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
    };
  }, []);
  // Nothing to look at, or nothing any more (no permission): at once.
  const now = !next || !shown ? next : shown;
  if (now !== shown) setShown(now);
  useEffect(() => {
    if (!next || !shown || sameMap(next, shown)) { sure.current = next?.asOf ?? null; since.current = null; setUntil(null); return; }
    // Counted from the first that waits: more may come in while it does.
    since.current ??= performance.now();
    const look = () => { if (isCalm(performance.now(), { ...hand.current, aiming: !!region.current?.querySelector("button:hover") })) { clearInterval(timer); setShown(next); setUntil(null); } }, tell = setTimeout(() => setUntil(sure.current), since.current + toldMs - performance.now());
    const timer = setInterval(look, 200); look();
    return () => { clearInterval(timer); clearTimeout(tell); };
  }, [next, shown]);
  return [now, watch, now === next ? null : until];
}
