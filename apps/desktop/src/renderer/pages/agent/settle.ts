/**
 * A card that has just come up, or whose buttons have just been moved by something else, takes no press for a moment: the second press of a double one,
 * or one aimed just before it moved, would choose something for the person. What the person scrolls themselves does not count, and a key on
 * a focused button is not a press of the pointer.
 */
import { useCallback } from "react";

const still = 500;
/** Half a button: moved by less, what was aimed at is still under the pointer. */
const far = 16;
interface Place { top: number; left: number; height: number }
/** `at`: where the card and each thing in it to press were last taken to be. */
interface Seen { at: Map<Element, Place>; timer: ReturnType<typeof setTimeout> | undefined }
const cards = new Map<HTMLElement, Seen>();

// A card can stand still while what is in it moves: a line that arrives above the options, in a card with room to spare. What is not shown
// has no place.
const where = (card: HTMLElement) => new Map<Element, Place>([card, ...card.querySelectorAll("button, summary")].filter(element => element.getClientRects().length > 0).map(element => {
  const { top, left, height } = element.getBoundingClientRect();
  return [element, { top, left, height }];
}));
function unsettle(card: HTMLElement, seen: Seen): void {
  clearTimeout(seen.timer);
  card.setAttribute("data-settling", "");
  seen.timer = setTimeout(() => card.removeAttribute("data-settling"), still);
}
function look(): void {
  for (const [card, seen] of cards) {
    const now = where(card);
    const moved = [...now].some(([element, is]) => {
      const was = seen.at.get(element);
      return !!was && (Math.abs(is.top - was.top) >= far || Math.abs(is.left - was.left) >= far || Math.abs(is.height - was.height) >= far);
    });
    // One that is new is measured from here; the others keep where they were, so that small steps add up.
    if (!moved) { seen.at = new Map([...now].map(([element, is]) => [element, seen.at.get(element) ?? is])); continue; }
    seen.at = now;
    unsettle(card, seen);
  }
}
/** The person moved the page: where things are now is where they are. */
const scrolled = () => { for (const [card, seen] of cards) seen.at = where(card); };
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
    const { sizes } = watch(), seen: Seen = { at: where(card), timer: undefined };
    cards.set(card, seen);
    unsettle(card, seen);
    sizes.observe(card);
    card.addEventListener("click", pressed, true);
    return () => { clearTimeout(seen.timer); cards.delete(card); sizes.unobserve(card); card.removeEventListener("click", pressed, true); };
  }, []);
}
