/**
 * Typing on an agent's page goes into its box. The box has the focus from the start and gets it back whenever nothing else needs it, so an input
 * method is already composing there when the first key comes. A key that still arrives elsewhere moves the focus before its letter is put in.
 */
import { useEffect, type RefObject } from "react";

const layers = "[role=dialog],[role=alertdialog],[role=menu]";
const takesTyping = "input,textarea,select,[contenteditable=true]";
const chat = '[role=region][aria-label="对话"]';
/** How far each of these keys moves the chat, given how much of it is in sight. */
const moves: Record<string, (view: number, back: boolean) => number> = {
  ArrowUp: () => -40, ArrowDown: () => 40, PageUp: view => -0.9 * view, PageDown: view => 0.9 * view,
  Home: () => -1e9, End: () => 1e9, " ": (view, back) => (back ? -0.9 : 0.9) * view,
};

export function useTyping(box: RefObject<HTMLTextAreaElement | null>): void {
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    /** A box, a menu, a dialog or a question's card has the focus: it keeps it. */
    const held = () => { const at = document.activeElement; return !!at && at !== document.body && (at.matches(takesTyping) || !!at.closest(`${layers},[data-takes-keys]`)); };
    // Words marked to be copied stay marked: focusing the box would take the marking away.
    const give = () => { if (!held() && !document.querySelector(layers) && !window.getSelection()?.toString()) element.focus({ preventScroll: true }); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    // After a press on the chat the person is reading it. The box keeps the focus, so an input method is still composing there when typing
    // begins, but it shows no cursor and the keys that scroll move the chat.
    const writing = () => { delete element.dataset.reading; };
    const read = (event: KeyboardEvent) => {
      if (element.dataset.reading === undefined || ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
      const move = event.isComposing || event.ctrlKey || event.metaKey || event.altKey ? undefined : moves[event.key];
      const list = document.querySelector<HTMLElement>(chat);
      if (move && list) { event.preventDefault(); event.stopPropagation(); list.scrollBy({ top: move(list.clientHeight, event.shiftKey) }); return; }
      writing();
      // Enter here brings the cursor back and sends nothing that is out of sight.
      if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); }
    };
    // By the pointer only: somebody moving by Tab stays where they went.
    const pressed = (event: MouseEvent) => {
      if (event.detail === 0) return;
      // A press on something that does a thing is not reading.
      const on = event.target instanceof Element ? event.target : null;
      const reading = !!on?.closest(chat) && !on.closest("button,a,summary,label,[role=button]");
      writing();
      clearTimeout(timer);
      // Only from where the press left it. On a busy machine a key can come first (Esc shuts the large view and the picture has the focus
      // again), and what it gave the focus to keeps it.
      const at = document.activeElement;
      timer = setTimeout(() => {
        if (document.activeElement === at || document.activeElement === document.body) give();
        if (reading && document.activeElement === element) element.dataset.reading = "";
      });
    };
    // The box takes the focus back a moment after a press. On a busy machine that moment can come after the next press, and focus taken then
    // takes away what is being marked: what still waits is let go, and this press brings its own.
    const again = () => clearTimeout(timer);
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
    element.addEventListener("keydown", read); element.addEventListener("input", writing); element.addEventListener("blur", writing);
    document.addEventListener("pointerdown", again);
    document.addEventListener("click", pressed); document.addEventListener("focusout", left); document.addEventListener("keydown", typed);
    return () => {
      clearTimeout(timer); element.removeEventListener("keydown", read); element.removeEventListener("input", writing); element.removeEventListener("blur", writing);
      document.removeEventListener("pointerdown", again);
      document.removeEventListener("click", pressed); document.removeEventListener("focusout", left); document.removeEventListener("keydown", typed);
    };
  }, [box]);
}
