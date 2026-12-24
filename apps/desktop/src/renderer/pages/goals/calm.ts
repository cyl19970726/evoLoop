/**
 * New data waits while the reader is busy with what is on the screen: the pointer moving or down, a key just pressed, or the pointer resting on something to press.
 * What has nothing new in it changes nothing at all.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { GoalMap } from "../../../shared/goal-map";

/** Without a movement for this long the hand is off. Resting on something to press it is on it for as long as somebody is there; in a window nobody works in, for this long at most. */
export const handMs = 1_500, aimMs = 10_000;
export const isCalm = (now: number, { movedAt, down, aiming, here }: { movedAt: number; down: boolean; aiming: boolean; /** The window has the keyboard. */ here: boolean }): boolean =>
  !down && !(aiming && here) && now - movedAt >= (aiming ? aimMs : handMs);
export const sameMap = (a: GoalMap, b: GoalMap): boolean => a === b || JSON.stringify([a.goals, a.stages, a.tasks, a.truncated]) === JSON.stringify([b.goals, b.stages, b.tasks, b.truncated]);

export function useCalm(next: GoalMap | null): [GoalMap | null, (region: HTMLElement | null) => (() => void) | undefined] {
  const [shown, setShown] = useState(next), hand = useRef({ movedAt: -Infinity, down: false }), region = useRef<HTMLElement | null>(null);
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
    if (!next || !shown || sameMap(next, shown)) return;
    const look = () => { if (isCalm(performance.now(), { ...hand.current, aiming: !!region.current?.querySelector("button:hover"), here: document.hasFocus() })) { clearInterval(timer); setShown(next); } };
    const timer = setInterval(look, 200); look();
    return () => clearInterval(timer);
  }, [next, shown]);
  return [now, watch];
}
