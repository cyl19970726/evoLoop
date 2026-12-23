/**
 * Typing on an agent's page goes into its box. The box has the focus from the start and gets it back whenever nothing else needs it, so an input
 * method is already composing there when the first key comes. A key that still arrives elsewhere moves the focus before its letter is put in.
 */
import { useEffect, type RefObject } from "react";

const layers = "[role=dialog],[role=alertdialog],[role=menu]";
const takesTyping = "input,textarea,select,[contenteditable=true]";

export function useTyping(box: RefObject<HTMLTextAreaElement | null>): void {
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    /** A box, a menu, a dialog or a question's card has the focus: it keeps it. */
    const held = () => { const at = document.activeElement; return !!at && at !== document.body && (at.matches(takesTyping) || !!at.closest(`${layers},[data-takes-keys]`)); };
    // Words marked to be copied stay marked: focusing the box would take the marking away.
    const give = () => { if (!held() && !document.querySelector(layers) && !window.getSelection()?.toString()) element.focus({ preventScroll: true }); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(timer); timer = setTimeout(give); };
    // By the pointer only: somebody moving by Tab stays where they went.
    const pressed = (event: MouseEvent) => { if (event.detail > 0) later(); };
    // What had the focus is gone from the page: a card that was answered, a button that did its work.
    const left = (event: FocusEvent) => { if (!event.relatedTarget) setTimeout(() => { if (document.activeElement === document.body) give(); }); };
    const typed = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!(event.key.length === 1 && event.key !== " " || event.isComposing || event.keyCode === 229)) return;
      const at = document.activeElement;
      if (at?.matches(takesTyping) || at?.closest(layers) || document.querySelector(layers) || at?.closest("[data-takes-keys]") && /^[1-9]$/.test(event.key)) return;
      element.focus({ preventScroll: true });
    };
    element.focus({ preventScroll: true });
    document.addEventListener("click", pressed); document.addEventListener("focusout", left); document.addEventListener("keydown", typed);
    return () => { clearTimeout(timer); document.removeEventListener("click", pressed); document.removeEventListener("focusout", left); document.removeEventListener("keydown", typed); };
  }, [box]);
}
