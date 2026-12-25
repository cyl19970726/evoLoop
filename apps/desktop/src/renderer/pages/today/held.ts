/**
 * Whether the person is among the cards: the pointer over them, or the keyboard in them, until both have been away for a while. Where a press
 * of the pointer left the focus is not the keyboard being there.
 */
import { useCallback, useState } from "react";

const away = 2_000, every = 200;

export function useHeld(): [boolean, (region: HTMLElement | null) => (() => void) | undefined] {
  const [held, setHeld] = useState(false);
  const watch = useCallback((region: HTMLElement | null) => {
    if (!region) return undefined;
    let timer: ReturnType<typeof setInterval> | undefined, seen = 0;
    // Looked at again and again: a card that goes takes its focus with it and says nothing.
    const look = () => {
      if (region.matches(":hover") || region.querySelector(":focus-visible")) seen = Date.now();
      else if (Date.now() - seen >= away) { clearInterval(timer); timer = undefined; setHeld(false); }
    };
    const enter = () => { seen = Date.now(); setHeld(true); timer ??= setInterval(look, every); };
    const events = ["pointerover", "pointerdown", "keydown", "focusin"] as const;
    for (const name of events) region.addEventListener(name, enter);
    return () => { clearInterval(timer); for (const name of events) region.removeEventListener(name, enter); };
  }, []);
  return [held, watch];
}
