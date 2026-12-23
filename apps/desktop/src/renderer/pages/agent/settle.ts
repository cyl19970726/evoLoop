/**
 * A card that has just come up, or has just been moved by something else, takes no press for a moment: the second press of a double one,
 * or one aimed just before it moved, would choose something for the person. What the person scrolls themselves does not count, and a key on
 * a focused button is not a press of the pointer.
 */
import { useCallback } from "react";

const still = 500;
/** Half a button: moved by less, what was aimed at is still under the pointer. */
const far = 16;
interface Seen { top: number; left: number; height: number; timer: ReturnType<typeof setTimeout> | undefined }
const cards = new Map<HTMLElement, Seen>();

const where = (card: HTMLElement) => { const { top, left, height } = card.getBoundingClientRect(); return { top, left, height }; };
function unsettle(card: HTMLElement, seen: Seen): void {
  clearTimeout(seen.timer);
  card.setAttribute("data-settling", "");
  seen.timer = setTimeout(() => card.removeAttribute("data-settling"), still);
}
function look(): void {
  for (const [card, seen] of cards) {
    const now = where(card);
    if (Math.abs(now.top - seen.top) < far && Math.abs(now.left - seen.left) < far && Math.abs(now.height - seen.height) < far) continue;
    Object.assign(seen, now);
    unsettle(card, seen);
  }
}
/** The person moved the page: where things are now is where they are. */
const scrolled = () => { for (const [card, seen] of cards) Object.assign(seen, where(card)); };
const pressed = (event: Event) => {
  if ((event as MouseEvent).detail === 0) return;
  // Looked at once more: it may have moved in the instant before this press.
  look();
  if ((event.currentTarget as HTMLElement).hasAttribute("data-settling")) { event.preventDefault(); event.stopPropagation(); }
};

let watching: { changes: MutationObserver; sizes: ResizeObserver } | null = null;
function watch() {
  if (watching) return watching;
  const changes = new MutationObserver(look), sizes = new ResizeObserver(look);
  changes.observe(document.body, { subtree: true, childList: true, characterData: true });
  document.addEventListener("scroll", scrolled, { capture: true, passive: true });
  // A picture that arrives takes room without changing what is on the page.
  document.addEventListener("load", look, true);
  window.addEventListener("resize", look);
  return watching = { changes, sizes };
}

/** A ref for a card with things to press. */
export function useSettles(): (card: HTMLElement | null) => (() => void) | undefined {
  return useCallback((card: HTMLElement | null) => {
    if (!card) return undefined;
    const { sizes } = watch(), seen: Seen = { ...where(card), timer: undefined };
    cards.set(card, seen);
    unsettle(card, seen);
    sizes.observe(card);
    card.addEventListener("click", pressed, true);
    return () => { clearTimeout(seen.timer); cards.delete(card); sizes.unobserve(card); card.removeEventListener("click", pressed, true); };
  }, []);
}
