/**
 * A menu beside a box one writes in. Once something is chosen in it the writing goes on in the box, the cursor where it was; shut with nothing
 * chosen, the focus goes back to the menu's button, as a menu's does. Left to itself it goes to the button both ways, and the Enter that was
 * to send the words opens the menu again.
 */
import { useRef, type RefObject } from "react";

export function useBackToBox(box: RefObject<HTMLTextAreaElement | null>): { chosen(): void; onCloseAutoFocus(event: Event): void } {
  const chose = useRef(false);
  return {
    chosen: () => { chose.current = true; },
    onCloseAutoFocus: event => {
      if (!chose.current) return;
      chose.current = false;
      event.preventDefault();
      box.current?.focus();
    },
  };
}
